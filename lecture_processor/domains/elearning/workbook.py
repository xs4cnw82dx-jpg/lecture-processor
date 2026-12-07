"""Readable results for Excel and CSV: question texts as headings, answer texts as values.

Nothing in these files points to a person: no session or phone id and no time of day, and the
participant number only counts within one download.
"""
from collections import Counter
from datetime import datetime
from itertools import chain, islice
from pathlib import Path

from lecture_processor.domains.elearning import balance, model, reporting

MAX_XLSX_CELLS = 500_000
_EXCEL_COLUMNS = 16_384
_EXCEL_ROWS = 1_048_576

YES, NO = 'Ja', 'Nee'
SIDE_NAMES = {'load': 'Belasting', 'resource': 'Belastbaarheid'}
GROUP_NAMES = {'bio': 'Lichaam', 'psycho': 'Gedachten en gevoel', 'social': 'Omgeving en werk', 'other': 'Overige'}


def _questions(course):
    """Every question in course order, numbered the way people meet them."""
    number = 0
    for module in course.get('modules', []):
        for step in module.get('steps', []):
            for block in step.get('blocks', []):
                if block['type'] not in reporting.ANSWERED_TYPES:
                    continue
                number += 1
                data = block.get('data') or {}
                text = next((found for found in (reporting._local_label(data.get(key), course.get('defaultLanguage', 'nl'))
                                                 for key in ('question', 'statement', 'prompt', 'title', 'instruction')) if found), '')
                yield number, block, text or reporting._local_label(step.get('title'), course.get('defaultLanguage', 'nl')) or 'Vraag'


class _Reader:
    def __init__(self, course):
        self.course = course
        self.language = course.get('defaultLanguage', 'nl')
        self.questions = list(_questions(course))
        self.groups = {group['slug']: group['name'] for group in model.normalize_cohort_groups((course.get('share') or {}).get('groups'))}

    def label(self, value, fallback=''):
        return reporting._local_label(value, self.language) or fallback

    def group(self, row):
        slug = row.get('cohort') or 'default'
        return self.groups.get(slug) or ('Zonder groep' if slug == 'default' else slug)

    def options(self, block, field='options'):
        return {option['id']: self.label(option.get('label'), option['id']) for option in (block.get('data') or {}).get(field, [])}

    def columns(self):
        """One (heading, function) pair per column; the function turns a stored answer into a readable value."""
        for number, block, text in self.questions:
            kind, data = block['type'], block.get('data') or {}
            heading = f'{number}. {text}'
            bid = block['id']
            if kind == 'profile_form':
                options = self.options(block)
                for question in data.get('questions', []):
                    name = f"{number}. {self.label(question.get('label'), 'Vraag')}"
                    yield name, self._profile(bid, question['id'], options)
                    if question.get('multiple'):
                        for option in data.get('options', []):
                            if option.get('question') == question['id']:
                                yield f"{name}: {options[option['id']]}", self._picked(bid, option['id'], question['id'])
            elif kind in ('mcq', 'image_choice', 'ranking', 'hotspot'):
                options = self.options(block, {'ranking': 'items', 'hotspot': 'pins'}.get(kind, 'options'))
                yield heading, self._choices(bid, options, ' > ' if kind == 'ranking' else ', ')
                if kind in ('mcq', 'image_choice') and (block.get('settings') or {}).get('allowMultiple'):
                    for option, name in options.items():
                        yield f'{heading}: {name}', self._picked(bid, option)
            elif kind == 'myth_fact':
                yield heading, lambda row, bid=bid: {'myth': 'Fabel', 'fact': 'Feit'}.get(_answer(row, bid), '')
            elif kind == 'balance_scale':
                yield f'{heading}: belasting', self._balance_total(block, 'load')
                yield f'{heading}: belastbaarheid', self._balance_total(block, 'resource')
                yield f'{heading}: gekozen', self._balance_names(block)
            elif kind == 'mini_plan':
                yield heading, self._plan(bid, self.options(block, 'suggestions'))
            else:
                yield heading, lambda row, bid=bid: _plain(_answer(row, bid))

    @staticmethod
    def _choices(bid, options, joiner):
        def read(row):
            answer = _answer(row, bid)
            return joiner.join(options.get(item, '') for item in (answer if isinstance(answer, list) else [answer]) if options.get(item))
        return read

    @staticmethod
    def _picked(bid, option, question=None):
        def read(row):
            answer = _answer(row, bid)
            if question is not None:
                answer = answer.get(question) if isinstance(answer, dict) else None
            if answer in (None, '', []):
                return ''
            return YES if option in (answer if isinstance(answer, list) else [answer]) else NO
        return read

    @staticmethod
    def _profile(bid, question, options):
        def read(row):
            answer = _answer(row, bid)
            chosen = answer.get(question) if isinstance(answer, dict) else None
            return ', '.join(options.get(item, item) for item in chosen or [])
        return read

    @staticmethod
    def _plan(bid, suggestions):
        def read(row):
            answer = _answer(row, bid)
            if not isinstance(answer, dict):
                return _plain(answer)
            return ', '.join([suggestions[item] for item in answer.get('ids') or [] if item in suggestions] + [str(text) for text in answer.get('custom') or []])
        return read

    def scored(self, block, answer):
        """(key, name, side, group, score) for everything this person gave a score on the balance.

        Older answers with a level from 0 to 3 have become scores of 1, 3 or 5."""
        found = balance.scores(answer)
        for factor in (block.get('data') or {}).get('factors', []):
            if factor['id'] in found['factors']:
                yield (('factor', factor['id']), self.label(factor.get('label'), factor['id']), balance.side_of(factor.get('category')),
                       balance.group_of(factor.get('domain')), found['factors'][factor['id']])
        for own in found['own']:
            yield ('own', own['label'], own['category'], own['domain']), own['label'], own['category'], own['domain'], own['score']

    @staticmethod
    def _balance_total(block, side):
        def read(row):
            answer = _answer(row, block['id'])
            return balance.points(block, answer)[balance.SIDES.index(side)] if isinstance(answer, dict) else ''
        return read

    def _balance_names(self, block):
        return lambda row: ', '.join(f'{name} ({score})' for _, name, _, _, score in self.scored(block, _answer(row, block['id'])))

    def people(self, rows):
        """The heading row and one row per participant."""
        columns = list(self.columns())
        fixed = ['Nr', 'Groep', 'Soort', 'Datum', 'Taal', 'Voltooid', 'Actieve tijd (min)', 'Duidelijkheid (1-5)', 'Betrokkenheid (1-5)', 'Opmerking bij de expeditie']
        yield fixed + [heading for heading, _ in columns]
        for number, row in enumerate(rows, start=1):
            feedback = row.get('pilotFeedback') or {}
            active = sum(reporting.measured_seconds(row).values())
            yield [number, self.group(row), 'Bijeenkomst' if row.get('meeting') else 'Zelfstandig', day(row.get('started_at') or row.get('updated_at')),
                   (row.get('language') or 'nl').upper(), 'n.v.t.' if row.get('meeting') else YES if row.get('completed') else NO,
                   round(active / 60, 1) if active else '', feedback.get('clarity') or '', feedback.get('engagement') or '', feedback.get('comment') or '',
                   ] + [read(row) for _, read in columns]

    def per_question(self, rows):
        yield ['Vraag', 'Antwoord', 'Aantal', 'Percentage', 'Antwoorden op deze vraag']
        for number, block, text in self.questions:
            heading = f'{number}. {text}'
            answers = [answer for answer in (_answer(row, block['id']) for row in rows) if answer not in (None, '', [], {})]
            if block['type'] == 'profile_form':
                for question in block['data'].get('questions', []):
                    chosen = [answer[question['id']] for answer in answers if isinstance(answer, dict) and answer.get(question['id'])]
                    counts = Counter(item for items in chosen for item in items)
                    name = f"{number}. {self.label(question.get('label'), 'Vraag')}"
                    for option in block['data'].get('options', []):
                        if option.get('question') == question['id'] and (not option.get('retired') or counts[option['id']]):
                            yield [name, self.label(option.get('label'), option['id']), counts[option['id']], _share(counts[option['id']], len(chosen)), len(chosen)]
                continue
            if block['type'] == 'scale':
                numbers = [answer for answer in answers if isinstance(answer, (int, float))]
                yield [heading, 'Gemiddelde', round(sum(numbers) / len(numbers), 2) if numbers else '', '', len(numbers)]
                for value, people in sorted(Counter(numbers).items()):
                    yield [heading, str(value), people, _share(people, len(numbers)), len(numbers)]
                continue
            options = ({'myth': 'Fabel', 'fact': 'Feit'} if block['type'] == 'myth_fact'
                       else self.options(block, {'mini_plan': 'suggestions', 'hotspot': 'pins'}.get(block['type'], 'options'))
                       if block['type'] in ('mcq', 'image_choice', 'mini_plan', 'hotspot') else {})
            counts = Counter(item for answer in answers for item in (
                answer.get('ids') or [] if isinstance(answer, dict) else answer if isinstance(answer, list) else [answer]) if isinstance(item, str))
            if block['type'] == 'wordcloud':
                counts = Counter(word.strip().lower() for answer in answers for word in (answer if isinstance(answer, list) else [answer]) if isinstance(word, str) and word.strip())
                options = {word: word for word, _ in counts.most_common(50)}
            for option, name in options.items():
                yield [heading, name, counts[option], _share(counts[option], len(answers)), len(answers)]

    def split(self, rows):
        """Every background answer with the average of every scale question, next to the number of people."""
        scales = [(f'{number}. {text}', block['id']) for number, block, text in self.questions if block['type'] == 'scale']
        yield ['Achtergrondvraag', 'Antwoord', 'Aantal mensen', 'Percentage'] + [cell for heading, _ in scales for cell in ('Gemiddelde: ' + heading, 'Aantal: ' + heading)]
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
        yield ['Vraag', 'Antwoord', 'Begin: aantal', 'Begin: percentage', 'Nu: aantal', 'Nu: percentage']
        by_id = {block['id']: block for _, block, _ in self.questions}
        for number, block, text in self.questions:
            first = by_id.get((block.get('data') or {}).get('checkupOf') or '')
            if not first:
                continue
            totals = []
            for source in (first, block):
                answers = [answer for answer in (_answer(row, source['id']) for row in rows) if answer]
                counts = Counter(item for answer in answers for item in (answer if isinstance(answer, list) else [answer]))
                totals.append((counts, len(answers)))
            for option, name in self.options(block).items():
                yield [f'{number}. {text}', name] + [cell for counts, people in totals for cell in (counts[option], _share(counts[option], people))]

    def scales(self, rows):
        """Every item of a balance with the number of people who gave it a score, their average score and their points together."""
        yield ['Vraag', 'Factor', 'Kant', 'Groep', 'Aantal mensen', 'Percentage', 'Gemiddelde score (1–5)', 'Totaal punten']
        for number, block, text in self.questions:
            if block['type'] != 'balance_scale':
                continue
            # The percentage is of the people who gave this balance at least one score.
            answered = 0
            lines = {('factor', factor['id']): [self.label(factor.get('label'), factor['id']), balance.side_of(factor.get('category')),
                                                balance.group_of(factor.get('domain')), 0, 0]
                     for factor in block['data'].get('factors', [])}
            for row in rows:
                scored = list(self.scored(block, _answer(row, block['id'])))
                answered += bool(scored)
                for key, name, side, group, score in scored:
                    line = lines.setdefault(key, [name, side, group, 0, 0])
                    line[3] += 1
                    line[4] += score
            for name, side, group, people, points in lines.values():
                yield [f'{number}. {text}', name, SIDE_NAMES[side], GROUP_NAMES[group], people, _share(people, answered),
                       round(points / people, 2) if people else '', points]

    def open_answers(self, rows):
        yield ['Vraag', 'Antwoord', 'Groep', 'Datum']
        for number, block, text in self.questions:
            for row in rows:
                answer = _answer(row, block['id'])
                # On a balance only own items with a score count, as in the report.
                own = ([answer] if block['type'] == 'reflection' else (answer.get('custom') or []) if block['type'] == 'mini_plan' and isinstance(answer, dict)
                       else [item['label'] for item in balance.scores(answer)['own']] if block['type'] == 'balance_scale' else [])
                for value in own:
                    if isinstance(value, str) and value.strip():
                        yield [f'{number}. {text}', value, self.group(row), day(row.get('started_at') or row.get('updated_at'))]

    def comments(self, rows):
        titles = {step['id']: (module, step) for module in self.course.get('modules', []) for step in module.get('steps', [])}
        yield ['Station', 'Stap', 'Opmerking', 'Groep', 'Taal', 'Datum']
        for row in rows:
            for note in reporting._step_comments(row):
                module, step = titles.get(note.get('stepId'), ({}, {}))
                yield [note.get('moduleTitle') or self.label(module.get('title')), note.get('stepTitle') or self.label(step.get('title')) or note.get('stepId', ''),
                       note['comment'], self.group(row), (row.get('language') or 'nl').upper(), day(note.get('createdAt'))]


def _answer(row, block_id):
    return (row.get('answers') or {}).get(block_id)


def _plain(answer):
    return ', '.join(str(item) for item in answer) if isinstance(answer, list) else '' if answer is None or isinstance(answer, dict) else answer


def _share(count, total):
    return round(count / total, 3) if total else 0.0


def _is_share_column(header):
    """Only the columns this file names as a share; a question that mentions a percentage keeps its numbers."""
    header = str(header or '').lower()
    return header == 'percentage' or header.endswith(': percentage')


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


def write(course, rows, now, chosen, destination):
    from openpyxl import Workbook

    reader = _Reader(course)
    # These two sheets always have one row per participant. Reject a wide export before
    # constructing it. The writer also counts the actual rows of the optional detail sheets.
    main_width = len(next(reader.people(())))
    technical_width = len(next(reporting._export_rows(course, ())))
    if max(main_width, technical_width) > _EXCEL_COLUMNS or (1 + len(rows)) * (main_width + technical_width) > MAX_XLSX_CELLS:
        raise _too_large()
    book = Workbook(write_only=True)
    try:
        _write_sheets(book, reader, course, rows, now, chosen)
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


def _write_sheets(book, reader, course, rows, now, chosen):
    from openpyxl.cell import Cell, WriteOnlyCell
    from openpyxl.cell.cell import ILLEGAL_CHARACTERS_RE
    from openpyxl.styles import Alignment, Font, PatternFill
    from openpyxl.utils import get_column_letter
    from openpyxl.worksheet.worksheet import Worksheet

    remaining = MAX_XLSX_CELLS
    navy = PatternFill('solid', fgColor='062940')
    white = Font(name='Calibri', size=11, bold=True, color='FFFFFF')
    header_alignment = Alignment(vertical='center', wrap_text=True)

    def charge(width, height=1):
        nonlocal remaining
        remaining -= width * height
        if remaining < 0 or width > _EXCEL_COLUMNS or height > _EXCEL_ROWS:
            raise _too_large()

    def fill(name, lines, *, empty=True, freeze='A2', hidden=False):
        sheet = book.create_sheet(name)
        if hidden:
            sheet.sheet_state = 'hidden'
        sheet.freeze_panes = freeze
        sheet.row_dimensions[1].height = 32
        headers = next(lines)
        width = len(headers)
        charge(width)
        # Excel writes column widths before the first row. Sample at most 199 rows
        # and a bounded number of cells before streaming the rest straight to disk.
        sample = list(islice(lines, min(198, 8192 // max(1, width))))
        widths = [min(46, len(str(label))) for label in headers]
        percentage_columns = {i for i, label in enumerate(headers) if _is_share_column(label)}
        for line in sample:
            for i, value in enumerate(line):
                widths[i] = max(widths[i], min(46, 11 if isinstance(value, datetime) else len(str(value))))
        for i, size in enumerate(widths, 1):
            sheet.column_dimensions[get_column_letter(i)].width = max(10, min(46, size + 3))

        def cell(value):
            if isinstance(value, str):
                written = WriteOnlyCell(sheet, ILLEGAL_CHARACTERS_RE.sub('', value))
                written.data_type = 's'
                return written
            return WriteOnlyCell(sheet, value)

        title = [cell(label) for label in headers]
        for heading in title:
            heading.fill, heading.font, heading.alignment = navy, white, header_alignment
        sheet.append(title)
        count = 1
        for line in chain(sample, lines):
            count += 1
            if count > _EXCEL_ROWS:
                raise _too_large()
            charge(len(line))
            values = []
            for i, value in enumerate(line):
                if isinstance(value, str):
                    value = cell(value)
                elif isinstance(value, datetime):
                    value = cell(value)
                    value.number_format = 'dd-mm-yyyy'
                elif isinstance(value, float) and i in percentage_columns:
                    value = cell(value)
                    value.number_format = '0%'
                values.append(value)
            sheet.append(values)
        if count == 1 and empty:
            charge(1)
            sheet.append(['Nog geen antwoorden'])
            count += 1
        sheet.auto_filter.ref = f'A1:{get_column_letter(width)}{count}'

    def append_summary(source):
        # The small introduction and chart tables need merged cells and column references
        # while being laid out. They share the workbook styles with the streamed sheets.
        charge(source.max_column, source.max_row)
        target = book.create_sheet(source.title)
        target.merged_cells = source.merged_cells
        target.views = source.views
        for key, dim in source.column_dimensions.items():
            target.column_dimensions[key].width = dim.width
        for key, dim in source.row_dimensions.items():
            target.row_dimensions[key].height = dim.height
        for chart in source._charts:
            target.add_chart(chart)
        for line in source.rows:
            target.append([c if isinstance(c, Cell) else None for c in line])

    info = Worksheet(book, 'Uitleg')
    for line in [
        ['Expeditie', str(course.get('title') or '')], ['Gemaakt op', day(now)], ['Keuzes op de pagina', chosen or 'alle deelnemers'], ['Aantal deelnemers', len(rows)], [],
        ['Werkblad', 'Wat staat erin?'],
        ['Deelnemers', 'Eén rij per deelnemer, één kolom per vraag. Bij vragen met meer antwoorden staat er ook een kolom per antwoord met Ja of Nee.'],
        ['Per vraag', 'Hoe vaak elk antwoord is gekozen, en welk percentage van de mensen die de vraag beantwoordden dat is.'],
        ['Uitsplitsing', 'De gemiddelde scores per antwoord op de achtergrondvragen, bijvoorbeeld per opleiding, met het aantal en het percentage mensen per antwoord.'],
        ['Begin en nu', 'Dezelfde vraag aan het begin en aan het eind, als de expeditie zo’n vraag heeft.'],
        ['Weegschaal', 'Per factor: hoeveel mensen er een score van 1 tot 5 aan gaven, welk percentage van de mensen die de weegschaal invulden dat is, hun gemiddelde score en hun punten samen. '
                       'Op het werkblad Deelnemers staat de score van elke keuze tussen haakjes. Antwoorden van vóór de scores van 1 tot 5 '
                       'zijn omgerekend: een beetje telt als 1, gemiddeld als 3 en veel als 5.'],
        ['Open antwoorden', 'Alles wat deelnemers zelf typten.'],
        ['Opmerkingen', 'Opmerkingen van meelezers per stap.'], ['Grafieken & Overzicht', 'Kerncijfers en grafieken.'], [],
        ['Anoniem', 'In dit bestand staan geen namen, telefoons of tijden. Het nummer van een deelnemer geldt alleen in dit bestand.'],
        ['Voltooid', 'Bij een bijeenkomst staat n.v.t., want daar loopt niemand de expeditie zelf door.'],
    ]:
        info.append([ILLEGAL_CHARACTERS_RE.sub('', cell) if isinstance(cell, str) else cell for cell in line])
        for cell in info[info.max_row]:
            cell.alignment = Alignment(vertical='top', wrap_text=True)
            if isinstance(cell.value, str):
                cell.data_type = 's'
    for cell in info['A']:
        cell.font = Font(name='Calibri', size=11, bold=True, color='062940')
    info['B2'].number_format = 'dd-mm-yyyy'
    info.column_dimensions['A'].width = 26
    info.column_dimensions['B'].width = 90

    append_summary(info)
    fill('Deelnemers', reader.people(rows), freeze='C2')
    fill('Per vraag', reader.per_question(rows))
    if any(block['type'] == 'profile_form' for _, block, _ in reader.questions):
        fill('Uitsplitsing', reader.split(rows))
    if any((block.get('data') or {}).get('checkupOf') for _, block, _ in reader.questions):
        fill('Begin en nu', reader.check_ups(rows))
    if any(block['type'] == 'balance_scale' for _, block, _ in reader.questions):
        fill('Weegschaal', reader.scales(rows))
    fill('Open antwoorden', reader.open_answers(rows))
    fill('Opmerkingen', reader.comments(rows), empty=False)
    charts = Worksheet(book, 'Grafieken & Overzicht')
    reporting._add_charts(charts, course, rows, now)
    append_summary(charts)
    fill('Technisch', reporting._export_rows(course, rows), empty=False, hidden=True)
