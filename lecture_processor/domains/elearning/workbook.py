"""Readable results for Excel and CSV: question texts as headings, answer texts as values.

Nothing in these files points to a person: no session or phone id and no time of day, and the
participant number only counts within one download.
"""
from collections import Counter, defaultdict
from datetime import datetime
from pathlib import Path
from statistics import median

from lecture_processor.domains.elearning import balance, model, reporting
from lecture_processor.locales.academy import catalog

MAX_XLSX_CELLS = 500_000
_EXCEL_COLUMNS = 16_384
_EXCEL_ROWS = 1_048_576


def _questions(course, language, fallback):
    """Every question in course order, numbered the way people meet them."""
    number = 0
    for module in course.get('modules', []):
        for step in module.get('steps', []):
            for block in step.get('blocks', []):
                if block['type'] not in reporting.ANSWERED_TYPES:
                    continue
                number += 1
                data = block.get('data') or {}
                text = next((found for found in (reporting._local_label(data.get(key), language)
                                                 for key in ('question', 'statement', 'prompt', 'title', 'instruction')) if found), '')
                yield number, block, text or reporting._local_label(step.get('title'), language) or fallback


def _choice_keys(answer, options, *, ranked=False):
    """Count a removed choice once per person, except when every position matters."""
    items = answer if isinstance(answer, list) else [answer]
    keys = [item if item in options else None for item in items if isinstance(item, str) and item]
    return keys if ranked else dict.fromkeys(keys).keys()


def _plan_choices(block):
    """Older phones sent the displayed labels. Only an unambiguous label identifies a choice."""
    suggestions = (block.get('data') or {}).get('suggestions', [])
    aliases = {}
    for item in suggestions:
        label = item.get('label') or {}
        names = [label.get(lang) for lang in ('nl', 'de', 'en')] if isinstance(label, dict) else [label]
        for text in names:
            if isinstance(text, str) and text and aliases.setdefault(text, item['id']) != item['id']:
                aliases[text] = None
    aliases.update({item['id']: item['id'] for item in suggestions})
    return aliases


def _plan_fields(answer):
    """Previous live sessions used one custom goal and a list of selected IDs."""
    selected = answer.get('ids') if isinstance(answer.get('ids'), list) else answer.get('selected') or []
    custom = [item for item in answer.get('custom') or [] if isinstance(item, str) and item.strip()]
    goal = answer.get('customGoal')
    if isinstance(goal, str) and goal.strip() and goal not in custom:
        custom.append(goal)
    return [item for item in selected if isinstance(item, str)], custom


class _Reader:
    def __init__(self, course, locale=None):
        self.course = course
        # CSV keeps its original Dutch column names and the primary course language.
        self.language = locale or course.get('defaultLanguage', 'nl')
        self.messages = catalog(locale or 'nl')['workbook']
        self.questions = list(_questions(course, self.language, self.t('workbook.question')))
        self.statements = catalog(self.language if self.language in ('de', 'nl') else 'nl')['shared']
        self.kinds = {block['type'] for _, block, _ in self.questions}
        self.graded = [block for _, block, _ in self.questions if _graded(block)]
        self.plan_choices = {block['id']: _plan_choices(block) for _, block, _ in self.questions
                             if block['type'] == 'mini_plan'}
        self.groups = {group['slug']: group['name'] for group in model.normalize_cohort_groups((course.get('share') or {}).get('groups'))}
        self.categories = {entry['id']: entry['name'] for entry in model.expedition_categories(course.get('theme'))
                           if entry['id'] not in ('general', 'coral')}

    def t(self, key, **values):
        message = self.messages[key]
        return message.format(**values) if values else message

    def label(self, value, fallback=''):
        return reporting._local_label(value, self.language) or fallback

    def group(self, row):
        slug = row.get('cohort') or 'default'
        return self.groups.get(slug) or (self.t('workbook.noGroup') if slug == 'default' else slug)

    def options(self, block, field='options'):
        if block['type'] == 'myth_fact':
            data = block.get('data') or {}
            if data.get('answerPair') == 'truth':
                return {'fact': self.statements['statement.true'], 'myth': self.statements['statement.false']}
            return {key: self.label(data.get(key + 'Label'), self.statements['statement.' + key])
                    for key in ('myth', 'fact')}
        return {option['id']: self.label(option.get('label'), option['id']) for option in (block.get('data') or {}).get(field, [])}

    def columns(self, *, csv=False):
        """One (heading, function) pair per column; the function turns a stored answer into a readable value."""
        for number, block, text in self.questions:
            kind, data = block['type'], block.get('data') or {}
            heading = f'{number}. {text}'
            bid = block['id']
            if kind == 'profile_form':
                options = self.options(block)
                for question in data.get('questions', []):
                    name = f"{number}. {self.label(question.get('label'), self.t('workbook.question'))}"
                    yield name, self._profile(bid, question['id'], options)
                    if question.get('multiple'):
                        for option in data.get('options', []):
                            if option.get('question') == question['id']:
                                yield f"{name}: {options[option['id']]}", self._picked(bid, option['id'], question['id'])
            elif kind in ('mcq', 'image_choice', 'ranking', 'hotspot'):
                options = self.options(block, {'ranking': 'items', 'hotspot': 'pins'}.get(kind, 'options'))
                removed = self.t('workbook.removedChoice') if not csv else ''
                yield heading, self._choices(bid, options, removed, ranked=kind == 'ranking')
                if kind in ('mcq', 'image_choice') and (block.get('settings') or {}).get('allowMultiple'):
                    for option, name in options.items():
                        yield f'{heading}: {name}', self._picked(bid, option)
            elif kind == 'myth_fact':
                yield heading, lambda row, bid=bid, options=self.options(block): options.get(_answer(row, bid), '')
            elif kind == 'balance_scale':
                yield self.t('workbook.loadHeading', heading=heading), self._balance_total(block, 'load', csv=csv)
                yield self.t('workbook.resourceHeading', heading=heading), self._balance_total(block, 'resource', csv=csv)
                yield self.t('workbook.pickedHeading', heading=heading), self._balance_names(block, csv=csv)
            elif kind == 'mini_plan':
                yield heading, self._plan(block, self.options(block, 'suggestions'), csv=csv)
            else:
                yield heading, lambda row, bid=bid: _plain(_answer(row, bid))

    @staticmethod
    def _choices(bid, options, removed, *, ranked):
        joiner = ' > ' if ranked else ', '

        def read(row):
            answer = _answer(row, bid)
            if removed:
                return joiner.join(options.get(item, removed) for item in _choice_keys(answer, options, ranked=ranked))
            return joiner.join(options.get(item, '') for item in (answer if isinstance(answer, list) else [answer]) if options.get(item))
        return read

    def _picked(self, bid, option, question=None):
        def read(row):
            answer = _answer(row, bid)
            if question is not None:
                answer = answer.get(question) if isinstance(answer, dict) else None
            if answer in (None, '', []):
                return ''
            return self.t('workbook.yes') if option in (answer if isinstance(answer, list) else [answer]) else self.t('workbook.no')
        return read

    @staticmethod
    def _profile(bid, question, options):
        def read(row):
            answer = _answer(row, bid)
            chosen = answer.get(question) if isinstance(answer, dict) else None
            return ', '.join(options.get(item, item) for item in chosen or [])
        return read

    def _plan_details(self, block, answer):
        if answer.get('shareDetails') is not True:
            return
        names = self.options(block, 'suggestions')
        names.update({f'own:{i}': text for i, text in enumerate(answer.get('custom') or [])})
        prompts = self.options(block, 'followUps')
        removed = self.t('workbook.removedChoice')
        for item in answer.get('details') or []:
            action = names.get(item['actionId'], removed)
            prompt = prompts.get(item['questionId'], removed)
            yield f'{action} · {prompt}', item['text']

    def _plan(self, block, suggestions, *, csv):
        bid = block['id']

        def read(row):
            answer = _answer(row, bid)
            if isinstance(answer, list) and not csv:
                values, selected = [], set()
                for item in answer:
                    if not isinstance(item, str):
                        continue
                    key = self.plan_choices[bid].get(item)
                    if not key:
                        values.append(item)
                    elif key not in selected:
                        values.append(suggestions[key])
                        selected.add(key)
                return ', '.join(values)
            if not isinstance(answer, dict):
                return _plain(answer)
            if csv:
                selected, custom = answer.get('ids') or [], [str(text) for text in answer.get('custom') or []]
                removed = self.t('workbook.removedChoice') if 'shareDetails' in answer else ''
                summary = ', '.join([suggestions.get(item, removed) for item in selected if item in suggestions or removed] + custom)
                details = [f'{prompt} {text}' for prompt, text in self._plan_details(block, answer)]
                return '\n'.join([summary, *details])
            selected, custom = _plan_fields(answer)
            removed = self.t('workbook.removedChoice')
            return ', '.join([suggestions.get(item, removed) for item in _choice_keys(selected, suggestions)] + custom)
        return read

    def scored(self, block, answer):
        """(key, name, side, group, score) for everything this person gave a score on the balance.

        Older answers with a level from 0 to 3 have become scores of 1, 3 or 5."""
        found = balance.scores(answer, self.categories)
        for factor in (block.get('data') or {}).get('factors', []):
            if factor['id'] in found['factors']:
                yield (('factor', factor['id']), self.label(factor.get('label'), factor['id']), balance.side_of(factor.get('category')),
                       balance.group_of(factor.get('domain'), self.categories), found['factors'].pop(factor['id']))
        for score in found['factors'].values():
            yield ('removed',), self.t('workbook.removedFactor'), None, None, score
        for own in found['own']:
            yield ('own', own['label'], own['category'], own['domain']), own['label'], own['category'], own['domain'], own['score']

    @staticmethod
    def _balance_total(block, side, *, csv):
        def read(row):
            answer = _answer(row, block['id'])
            if not isinstance(answer, dict):
                return ''
            totals = balance.points(block, answer, complete_only=not csv)
            return totals[balance.SIDES.index(side)] if totals and any(totals) else ''
        return read

    def _balance_names(self, block, *, csv):
        return lambda row: ', '.join(f'{name} ({score})' for _, name, side, _, score in self.scored(block, _answer(row, block['id']))
                                    if side or not csv)

    def people(self, rows, metrics=None):
        """One row per participant, preserving the fixed column contract for CSV."""
        t = self.t
        csv = metrics is None
        columns = list(self.columns(csv=csv))
        show_completion = csv or any(not row.get('meeting') for row in rows)
        show_time = csv or metrics.timed
        show_meeting = not csv and bool(metrics.meeting_numbers)
        feedback = [('clarity', t('workbook.clarity')), ('engagement', t('workbook.engagement')), ('comment', t('workbook.feedback'))]
        extras = [(key, title) for key, title in feedback if csv or any((row.get('pilotFeedback') or {}).get(key) for row in rows)]
        fixed = [t('workbook.nr'), t('workbook.group'), t('workbook.mode'), t('workbook.date'), t('workbook.language')]
        if show_completion:
            fixed.append(t('workbook.completed'))
        if show_time:
            fixed.append(t('workbook.minutes'))
        if show_meeting:
            fixed.append(t('workbook.meetingNumber'))
        if not csv and self.graded:
            fixed += [t('workbook.scored'), t('workbook.correct'), t('workbook.accuracy')]
        yield fixed + [title for _, title in extras] + [heading for heading, _ in columns]
        for number, row in enumerate(rows, start=1):
            meeting = row.get('meeting')
            contents = [number, self.group(row), t('workbook.meeting') if meeting else t('workbook.independent'),
                        day(row.get('started_at') or row.get('updated_at')), (row.get('language') or 'nl').upper()]
            if show_completion:
                contents.append(t('workbook.na') if meeting else t('workbook.yes') if row.get('completed') else t('workbook.no'))
            if show_time:
                active = sum(reporting.measured_seconds(row).values()) if csv else metrics.active_seconds(row)
                contents.append(round(active / 60, 1 if csv else 3) if active else '')
            if show_meeting:
                contents.append(metrics.meeting_numbers.get(meeting, ''))
            if not csv and self.graded:
                results = [reporting._grade(block, _answer(row, block['id'])) for block in self.graded]
                contents.extend(_grade_totals(results))
            comments = row.get('pilotFeedback') or {}
            yield contents + [comments.get(key) or '' for key, _ in extras] + [read(row) for _, read in columns]

    def per_question(self, rows):
        t = self.t
        yield [t('workbook.question'), t('workbook.answer'), t('workbook.count'), t('workbook.percentage'), t('workbook.responseCount')]
        for number, block, text in self.questions:
            heading = f'{number}. {text}'
            if block['type'] not in ('profile_form', 'scale', 'myth_fact', 'mcq', 'image_choice', 'mini_plan', 'hotspot'):
                continue
            answers = [answer for answer in (_answer(row, block['id']) for row in rows) if reporting.answer_present(block, answer)]
            if block['type'] == 'profile_form':
                for question in block['data'].get('questions', []):
                    chosen = [answer[question['id']] for answer in answers if isinstance(answer, dict) and answer.get(question['id'])]
                    counts = Counter(item for items in chosen for item in items)
                    name = f"{number}. {self.label(question.get('label'), self.t('workbook.question'))}"
                    for option in block['data'].get('options', []):
                        if option.get('question') == question['id'] and (not option.get('retired') or counts[option['id']]):
                            yield [name, self.label(option.get('label'), option['id']), counts[option['id']], _share(counts[option['id']], len(chosen)), len(chosen)]
                continue
            if block['type'] == 'scale':
                numbers = [answer for answer in answers if type(answer) in (int, float)]
                for value, people in sorted(Counter(numbers).items()):
                    yield [heading, value, people, _share(people, len(numbers)), len(numbers)]
                continue
            field = {'mini_plan': 'suggestions', 'hotspot': 'pins'}.get(block['type'], 'options')
            options = self.options(block, field)
            counts = Counter()
            for answer in answers:
                if block['type'] == 'mini_plan':
                    if isinstance(answer, list):
                        aliases = self.plan_choices[block['id']]
                        counts.update({aliases[item] for item in answer if isinstance(item, str) and aliases.get(item)})
                    elif isinstance(answer, dict):
                        selected, _ = _plan_fields(answer)
                        counts.update(_choice_keys(selected, options))
                else:
                    counts.update(_choice_keys(answer, options))
            if counts[None]:
                options = {**options, None: self.t('workbook.removedChoice')}
            for option, name in options.items():
                yield [heading, name, counts[option], _share(counts[option], len(answers)), len(answers)]

    def split(self, rows):
        """Every background answer with the average of every scale question, next to the number of people."""
        scales = [(f'{number}. {text}', block['id']) for number, block, text in self.questions if block['type'] == 'scale']
        t = self.t
        yield [t('workbook.background'), t('workbook.answer'), t('workbook.peopleCount'), t('workbook.percentage')] + [
            cell for heading, _ in scales for cell in (t('workbook.meanOf', heading=heading), t('workbook.countOf', heading=heading))]
        for number, block, _ in self.questions:
            if block['type'] != 'profile_form':
                continue
            for question in block['data'].get('questions', []):
                # The percentage is of the people who answered this background question.
                answered = sum(1 for row in rows if isinstance(_answer(row, block['id']), dict) and _answer(row, block['id']).get(question['id']))
                for option in block['data'].get('options', []):
                    if option.get('question') != question['id']:
                        continue
                    people = [row for row in rows if isinstance(_answer(row, block['id']), dict) and option['id'] in (_answer(row, block['id']).get(question['id']) or [])]
                    cells = []
                    for _, scale in scales:
                        numbers = [value for value in (_answer(row, scale) for row in people) if isinstance(value, (int, float))]
                        cells += [round(sum(numbers) / len(numbers), 2) if numbers else '', len(numbers)]
                    yield [f"{number}. {self.label(question.get('label'))}", self.label(option.get('label')), len(people), _share(len(people), answered)] + cells

    def check_ups(self, rows):
        t = self.t
        yield [t('workbook.question'), t('workbook.answer'), t('workbook.beforeCount'), t('workbook.beforeShare'),
               t('workbook.afterCount'), t('workbook.afterShare')]
        by_id = {block['id']: block for _, block, _ in self.questions}
        for number, block, text in self.questions:
            first = by_id.get((block.get('data') or {}).get('checkupOf') or '')
            if not first or first['type'] != 'image_choice':
                continue
            totals, options = [], self.options(block)
            for source in (first, block):
                answers = [answer for answer in (_answer(row, source['id']) for row in rows) if answer]
                counts = Counter(item for answer in answers for item in _choice_keys(answer, options))
                totals.append((counts, len(answers)))
            if any(counts[None] for counts, _ in totals):
                options[None] = self.t('workbook.removedChoice')
            for option, name in options.items():
                yield [f'{number}. {text}', name] + [cell for counts, people in totals for cell in (counts[option], _share(counts[option], people))]

    def scales(self, rows):
        """Every item of a balance with the number of people who gave it a score, their average score and their points together."""
        t = self.t
        sides = {'load': t('workbook.load'), 'resource': t('workbook.resource')}
        groups = {'bio': t('workbook.body'), 'psycho': t('workbook.mind'), 'social': t('workbook.social'), 'other': t('workbook.other')}
        groups.update(self.categories)
        yield [t('workbook.question'), t('workbook.factor'), t('workbook.side'), t('workbook.group'), t('workbook.peopleCount'),
               t('workbook.percentage'), t('workbook.meanScore'), t('workbook.totalPoints')]
        for number, block, text in self.questions:
            if block['type'] != 'balance_scale':
                continue
            # The percentage is of the people who gave this balance at least one score.
            answered = 0
            labels = {('factor', factor['id']): (self.label(factor.get('label'), factor['id']),
                                                 balance.side_of(factor.get('category')), balance.group_of(factor.get('domain'), self.categories))
                      for factor in block['data'].get('factors', [])}
            people, ratings, points = Counter(), Counter(), Counter()
            for row in rows:
                scored = list(self.scored(block, _answer(row, block['id'])))
                answered += bool(scored)
                # A participant can give several personal items the same name.
                people.update({item[0] for item in scored})
                for key, name, side, group, score in scored:
                    labels.setdefault(key, (name, side, group))
                    ratings[key] += 1
                    points[key] += score
            for key, (name, side, group) in labels.items():
                yield [f'{number}. {text}', name, sides.get(side), groups.get(group), people[key], _share(people[key], answered),
                       round(points[key] / ratings[key], 2) if ratings[key] else '', points[key]]

    def open_answers(self, rows):
        t = self.t
        yield [t('workbook.question'), t('workbook.answer'), t('workbook.group'), t('workbook.date'), t('workbook.nr')]
        for number, block, text in self.questions:
            if block['type'] not in ('reflection', 'mini_plan', 'balance_scale'):
                continue
            for ordinal, row in enumerate(rows, 1):
                answer = _answer(row, block['id'])
                if block['type'] == 'reflection':
                    own = [answer]
                elif block['type'] == 'balance_scale':
                    own = [item['label'] for item in balance.scores(answer)['own']]
                elif isinstance(answer, dict):
                    _, own = _plan_fields(answer)
                    for prompt, value in self._plan_details(block, answer):
                        yield [f'{number}. {text} · {prompt}', value, self.group(row),
                               day(row.get('started_at') or row.get('updated_at')), ordinal]
                elif isinstance(answer, list) and block['data'].get('allowCustom', True):
                    # An ambiguous suggestion label is still a suggestion, not a written response.
                    own = [item for item in answer if isinstance(item, str) and item not in self.plan_choices[block['id']]]
                else:
                    continue
                for value in own:
                    if isinstance(value, str) and value.strip():
                        yield [f'{number}. {text}', value, self.group(row), day(row.get('started_at') or row.get('updated_at')), ordinal]

    def comments(self, rows):
        titles = {step['id']: (module, step) for module in self.course.get('modules', []) for step in module.get('steps', [])}
        t = self.t
        yield [t('workbook.station'), t('workbook.step'), t('workbook.comment'), t('workbook.group'), t('workbook.language'), t('workbook.date')]
        for row in rows:
            for note in reporting._step_comments(row):
                module, step = titles.get(note.get('stepId'), ({}, {}))
                yield [note.get('moduleTitle') or self.label(module.get('title')), note.get('stepTitle') or self.label(step.get('title')) or note.get('stepId', ''),
                       note['comment'], self.group(row), (row.get('language') or 'nl').upper(), day(note.get('createdAt'))]

    def analysis(self, rows):
        """Map every question to the route and separate answers from correct answers."""
        t = self.t
        names = {
            'profile_form': t('workbook.profile'), 'mcq': t('workbook.choice'), 'image_choice': t('workbook.image'),
            'myth_fact': t('workbook.statement'), 'reflection': t('workbook.reflection'), 'scale': t('workbook.scale'),
            'balance_scale': t('workbook.balance'), 'wordcloud': t('workbook.cloud'), 'ranking': t('workbook.ranking'),
            'mini_plan': t('workbook.plan'), 'hotspot': t('workbook.hotspot'),
        }
        modes = {bool(row.get('meeting')) for row in rows}
        heading = [t('workbook.question'), t('workbook.type'), t('workbook.station'), t('workbook.step'), t('workbook.answered')]
        if len(modes) == 2:
            heading.extend([t('workbook.independent'), t('workbook.meeting')])
        if self.graded:
            heading.extend([t('workbook.scored'), t('workbook.correct'), t('workbook.accuracy'), t('workbook.key')])
        yield heading
        locations = {block['id']: (self.label(module.get('title')), self.label(step.get('title')))
                     for module in self.course.get('modules', []) for step in module.get('steps', [])
                     for block in step.get('blocks', [])}
        for number, block, text in self.questions:
            answers = [row for row in rows if reporting.answer_present(block, _answer(row, block['id']))]
            kind = names[block['type']]
            if block['type'] == 'scale':
                kind += f" ({block['data'].get('min', 0)}–{block['data'].get('max', 10)})"
            line = [f'{number}. {text}', kind, *locations[block['id']], len(answers)]
            if len(modes) == 2:
                at_meeting = sum(bool(row.get('meeting')) for row in answers)
                line.extend([len(answers) - at_meeting, at_meeting])
            if self.graded:
                if _graded(block):
                    grades = [reporting._grade(block, _answer(row, block['id'])) for row in answers]
                    line.extend(_grade_totals(grades))
                    data = block.get('data') or {}
                    if block['type'] == 'myth_fact':
                        line.append(self.options(block).get(data.get('correctAnswer', 'myth')))
                    else:
                        line.append(', '.join(self.label(o.get('label')) for o in data.get('options', []) if o.get('isCorrect')))
                else:
                    line.extend(['', '', '', ''])
            yield line

    def ratings(self, rows):
        t = self.t
        yield [t('workbook.question'), t('workbook.answered'), t('workbook.mean'), t('workbook.median'),
               t('workbook.lowAnswer'), t('workbook.highAnswer'), t('workbook.min'), t('workbook.minLabel'),
               t('workbook.max'), t('workbook.maxLabel')]
        for number, block, text in self.questions:
            if block['type'] != 'scale':
                continue
            data = block.get('data') or {}
            values = [value for row in rows if type(value := _answer(row, block['id'])) in (int, float)]
            stats = [round(sum(values) / len(values), 2), median(values), min(values), max(values)] if values else ['', '', '', '']
            yield [f'{number}. {text}', len(values), *stats, data.get('min'), self.label(data.get('minLabel')),
                   data.get('max'), self.label(data.get('maxLabel'))]

    def words(self, rows):
        """A repeated term is several mentions by one person. Include even the long tail."""
        t = self.t
        yield [t('workbook.question'), t('workbook.word'), t('workbook.mentions'), t('workbook.people'),
               t('workbook.wordShare'), t('workbook.responseCount')]
        for number, block, text in self.questions:
            if block['type'] != 'wordcloud':
                continue
            mentions, participants = Counter(), Counter()
            answered = 0
            for row in rows:
                answer = _answer(row, block['id'])
                terms = answer if isinstance(answer, list) else str(answer or '').split(',')
                words = [model.safe_text(term, 40).strip().lower() for term in terms]
                words = [word for word in words if word]
                if words:
                    answered += 1
                    mentions.update(words)
                    participants.update(set(words))
            for word, count in mentions.most_common():
                yield [f'{number}. {text}', word, count, participants[word], _share(participants[word], answered), answered]

    def rankings(self, rows):
        """The top choice earns as many points as there are choices in this answer."""
        t = self.t
        questions = []
        for number, block, text in self.questions:
            if block['type'] != 'ranking':
                continue
            items = self.options(block, 'items')
            size = len(items)
            points, ranks = Counter(), defaultdict(Counter)
            for row in rows:
                order = _choice_keys(_answer(row, block['id']), items, ranked=True)
                size = max(size, len(order))
                for pos, key in enumerate(order, 1):
                    points[key] += len(order) + 1 - pos
                    ranks[key][pos] += 1
            if None in ranks:
                items[None] = t('workbook.removedChoice')
            questions.append((f'{number}. {text}', items, points, ranks, size))
        width = max((size for _, _, _, _, size in questions), default=0)
        yield [t('workbook.question'), t('workbook.item'), t('workbook.points'), t('workbook.meanRank'),
               t('workbook.ranked'), *[t('workbook.position', n=pos) for pos in range(1, width + 1)]]
        for heading, items, points, ranks, size in questions:
            for key in sorted(items, key=lambda k: -points[k]):
                count = sum(ranks[key].values())
                average = round(sum(pos * n for pos, n in ranks[key].items()) / count, 2) if count else ''
                distribution = [ranks[key][pos] if pos <= size else '' for pos in range(1, width + 1)]
                yield [heading, items[key], points[key], average, count, *distribution]


def _graded(block):
    data = block.get('data') or {}
    if block['type'] not in ('mcq', 'image_choice'):
        return block['type'] == 'myth_fact'
    return bool(data.get('graded', block['type'] == 'mcq') and any(option.get('isCorrect') for option in data.get('options', [])))


def _grade_totals(grades):
    scored = sum(grade is not None for grade in grades)
    correct = sum(grade is True for grade in grades)
    return [scored, correct if scored else '', _share(correct, scored) if scored else '']


def _answer(row, block_id):
    return (row.get('answers') or {}).get(block_id)


def _plain(answer):
    return ', '.join(str(item) for item in answer) if isinstance(answer, list) else '' if answer is None or isinstance(answer, dict) else answer


class Share(float):
    """A numeric share, formatted independently of the caption and its language."""


class Difference(int):
    """Signed seconds between the median active time and a target."""


def _share(count, total):
    return Share(round(count / total, 3) if total else 0.0)


def day(stamp):
    """A real date for Excel, without a time of day."""
    if isinstance(stamp, bool) or not isinstance(stamp, (int, float)) or not stamp:
        return ''
    try:
        return datetime.combine(reporting.local_day(stamp), datetime.min.time())
    except (ValueError, OverflowError, OSError):
        return ''


def csv_rows(course, rows):
    for row in _Reader(course).people(rows):
        yield [cell.date().isoformat() if isinstance(cell, datetime) else cell for cell in row]


def _too_large():
    return model.ElearningError('This workbook is too large. Download the CSV or choose a shorter period.',
                                422, code='workbook_too_large')


def write(course, rows, now, chosen, destination, *, locale='nl', presentation_times=None):
    from openpyxl import Workbook

    reader = _Reader(course, locale)
    # Five fixed participant columns and the technical sheet give a lower bound before
    # computing the metrics. The writer charges every actual column, including optional ones.
    main_width = 5 + sum(1 for _ in reader.columns())
    technical_width = len(next(reporting._export_rows(course, ())))
    if max(main_width, technical_width) > _EXCEL_COLUMNS or (1 + len(rows)) * (main_width + technical_width) > MAX_XLSX_CELLS:
        raise _too_large()
    book = Workbook(write_only=True)
    try:
        _write_sheets(book, reader, course, rows, now, chosen, presentation_times)
        book.save(destination)
    finally:
        # openpyxl deletes its temporary worksheet files on a successful save. Remove
        # any it started before a budget rejection or another interrupted export.
        for sheet in book:
            writer = sheet._writer
            if writer and Path(writer.out).exists():
                if not sheet.closed:
                    sheet.close()
                writer.cleanup()


def _write_sheets(book, reader, course, rows, now, chosen, presentation_times):
    from openpyxl.worksheet.worksheet import Worksheet

    from lecture_processor.domains.elearning.workbook_layout import Tables
    from lecture_processor.domains.elearning.workbook_metrics import Metrics

    t = reader.t
    metrics = Metrics(reader, rows, presentation_times)
    chosen = metrics.filter_caption(chosen)
    tables = Tables(book, MAX_XLSX_CELLS)
    charts = Worksheet(book, t('workbook.overview'))
    reporting._add_charts(charts, course, rows, now, metrics, chosen)
    tables.summary(charts)
    guide = [[t('workbook.sheet'), t('workbook.explanation')], [charts.title, t('workbook.guide.overview')]]

    def add(name, lines, description, freeze='B2', *, required=False):
        if tables.fill(name, lines, freeze=freeze, empty=t('workbook.empty') if required else ''):
            guide.append([name, description])

    if metrics.stations and (rows or metrics.targets or metrics.presentation_plan):
        tables.comparison(metrics)
        notes = [t('workbook.guide.comparison')]
        if metrics.timed and metrics.targets:
            notes.append(t('workbook.guide.targets'))
        if metrics.presentation_times:
            notes.append(t('workbook.guide.presentations'))
        guide.append([t('workbook.comparison'), ' '.join(notes)])
    for name, lines, description, freeze in metrics.sheets():
        add(name, lines, description, freeze)
    add(t('workbook.people'), reader.people(rows, metrics), t('workbook.guide.people'), 'C2', required=True)
    if reader.questions:
        analysis_note = t('workbook.guide.analysis') if reader.graded else t('workbook.guide.simple')
        add(t('workbook.analysis'), reader.analysis(rows), analysis_note)
        add(t('workbook.answers'), reader.per_question(rows), t('workbook.guide.answers'))
    if 'scale' in reader.kinds:
        add(t('workbook.ratings'), reader.ratings(rows), t('workbook.guide.ratings'))
        if 'profile_form' in reader.kinds:
            add(t('workbook.split'), reader.split(rows), t('workbook.guide.split'), 'C2')
    if 'image_choice' in reader.kinds:
        add(t('workbook.check'), reader.check_ups(rows), t('workbook.guide.check'))
    if 'balance_scale' in reader.kinds:
        add(t('workbook.balance'), reader.scales(rows), t('workbook.guide.balance'))
    if 'wordcloud' in reader.kinds:
        add(t('workbook.clouds'), reader.words(rows), t('workbook.guide.clouds'))
    if 'ranking' in reader.kinds:
        add(t('workbook.ranking'), reader.rankings(rows), t('workbook.guide.ranking'))
    add(t('workbook.open'), reader.open_answers(rows), t('workbook.guide.open'))
    add(t('workbook.comments'), reader.comments(rows), t('workbook.guide.comments'))
    if metrics.meetings:
        guide.append([t('workbook.liveTime'), t('workbook.guide.liveTime')])
    guide.append([t('workbook.anonymous'), t('workbook.guide.anonymous')])
    tables.fill(t('workbook.guide'), iter(guide), guide=True)
    tables.fill('Technisch', reporting._export_rows(course, rows), hidden=True)
