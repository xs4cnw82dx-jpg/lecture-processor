"""Hourly versions of an Academy course, and what changed from one version to the next.

A version is the course as it stood at the end of an hour in which it was edited. The comparison is
written for authors: it names stations, steps and blocks, shows changed text word by word, and leaves
out what nobody sees, such as revision numbers, review marks, summaries and identifiers.
"""
from __future__ import annotations

from collections import Counter
from datetime import date, datetime, timedelta
import difflib
import html
import json
import re
import zlib

from lecture_processor.domains.elearning.model import FEEDBACK_FIELDS, feedback_default
from lecture_processor.domains.elearning.reporting import ZONE

# An edit day runs from 02:00 to 02:00 Amsterdam time, so work late in the evening counts with its evening.
DAY_STARTS_AT = 2
# What an author writes and sees. Access, sharing, members, leases and counters are never kept in a version.
CONTENT_FIELDS = ('schemaVersion', 'title', 'localizedTitle', 'defaultLanguage', 'enabledLanguages', 'deliveryMode',
                  'theme', 'startPage', 'modules', 'glossary')
LANGUAGES = ('nl', 'de')
_ALL_LANGUAGES = ('nl', 'en', 'de')
COMPLETION_FIELDS = ('summaryTitle', 'summaryIntro', 'summaryPlanHeading', 'summaryClosing', 'takeaway')
PREVIEW_CHARACTERS = 140
# Unchanged text around a change keeps this many words on each side; the rest becomes an ellipsis.
CONTEXT_WORDS = 12

# Derived from other fields, or bookkeeping that authors never see.
_IGNORED = frozenset({'id', '_review', 'provider', 'videoId', 'embedUrl', 'heroVideoEmbedUrl', 'libraryId', 'libraryUpdatedAt', 'slotId',
                      'schemaVersion', 'status', 'postTitle'})
# Plain strings that people read, so they are compared as text.
_TEXT_STRINGS = frozenset({'speakerName', 'value', 'url', 'sourceUrl', 'heroVideoUrl', 'contact', 'authorNotes',
                           'presenterNotes'})
_DRAWINGS = frozenset({'svgMarkup', 'svgMarkupMobile', 'drawingOverrides'})
_ANSWERS = frozenset({'correctAnswer', 'isCorrect'})
_SLIDE_FIELDS = ('layout', 'slideLayout', 'slideRatio', 'titleAlign', 'domain')
# The text that best names a block or a list item in a short preview, in order of preference.
_PREVIEW_FIELDS = ('heading', 'title', 'question', 'statement', 'prompt', 'headline', 'quote', 'label', 'citation',
                   'text', 'body', 'intro', 'caption', 'alt', 'detail', 'description')


def edit_day(ts: float) -> str:
    """The edit day of a moment, as YYYY-MM-DD. Daylight saving time follows the clock on the wall."""
    local = datetime.fromtimestamp(ts, ZONE)
    day = local.date() if local.hour >= DAY_STARTS_AT else local.date() - timedelta(days=1)
    return day.isoformat()


def hour_key(ts: float) -> str:
    """Sort within each edit day by elapsed hours, even when Amsterdam repeats 02:00 in October."""
    return f'{edit_day(ts)}T{int(ts // 3600):08d}'


def edit_week(day: str) -> str:
    year, week, _ = date.fromisoformat(day).isocalendar()
    return f'{year}-W{week:02d}'


def previous_day(day: str) -> str:
    return (date.fromisoformat(day) - timedelta(days=1)).isoformat()


def content(course: dict) -> dict:
    return {key: course[key] for key in CONTENT_FIELDS if key in course}


def _emphasis(data, key):
    """Ranges belong to the displayed field or language. Table cells share one values row in history."""
    formats = data.get('_format') if isinstance(data, dict) else None
    if not isinstance(formats, dict) or not formats:
        return None
    return formats if key == 'values' else formats.get(key)


def _feedback_texts(feedback, source):
    """Omit template wording. A custom original needs an explicit translation, even if it matches the preset."""
    written = {}
    if isinstance(feedback, dict):
        for field in FEEDBACK_FIELDS:
            value = feedback.get(field)
            if isinstance(value, dict):
                texts = {lang: value[lang].strip() for lang in _ALL_LANGUAGES
                         if isinstance(value.get(lang), str) and value[lang].strip()}
                if texts.get(source, '') in ('', feedback_default(field, source)):
                    texts = {lang: text for lang, text in texts.items() if text != feedback_default(field, lang)}
                if isinstance(value.get('_format'), dict) and value['_format']:
                    texts['_format'] = value['_format']
                if texts:
                    written[field] = texts
    return written


def _edited_content(course):
    """Empty feedback fields display the defaults, just like courses saved before the form existed."""
    data = content(course)
    start = data.get('startPage') or {}
    if isinstance(start.get('feedback'), dict):
        data['startPage'] = start.copy()
        written = _feedback_texts(data['startPage'].pop('feedback'), course.get('defaultLanguage', 'nl'))
        if written:
            data['startPage']['feedback'] = written
    return data


def content_changed(before, after):
    """Review flags and readiness alone do not retire an hour. Skip equal subtrees on each autosave."""
    def changed(left, right):
        if left == right:
            return False
        if isinstance(left, dict) and isinstance(right, dict):
            keys = (left.keys() | right.keys()) - {'_review', 'status', 'schemaVersion'}
            return any(key not in left or key not in right or changed(left[key], right[key]) for key in keys)
        if isinstance(left, list) and isinstance(right, list) and len(left) == len(right):
            return any(changed(a, b) for a, b in zip(left, right))
        return True

    return changed(_edited_content(before), _edited_content(after))


def pack(value: dict) -> bytes:
    return zlib.compress(json.dumps(value, ensure_ascii=False, separators=(',', ':')).encode('utf-8'), 9)


def unpack(blob: bytes) -> dict:
    return json.loads(zlib.decompress(bytes(blob)).decode('utf-8'))


_BREAK = re.compile(r'<\s*(?:br|/p|/div|/li|/h[1-6]|/blockquote|/tr)\b[^<>]*>', re.IGNORECASE)
_TAG = re.compile(r'</?[a-zA-Z][^<>]*>')
_SPACE = re.compile(r'[^\S\n]+')


def plain(text: object) -> str:
    """The text a reader sees: markup removed, entities decoded, blank lines and spacing collapsed."""
    if not isinstance(text, str) or not text:
        return ''
    text = html.unescape(_TAG.sub('', _BREAK.sub('\n', text)))
    lines = (_SPACE.sub(' ', line).strip() for line in text.split('\n'))
    return '\n'.join(line for line in lines if line)


_TOKEN = re.compile(r'\s+|[^\s]+')
_WORD = re.compile(r'(\S+)(\s*)')


def words(before: str, after: str) -> list:
    """Word-level changes as [op, text] parts: '=' unchanged, '-' removed, '+' added.

    Both texts can be rebuilt from the parts: the earlier one from '=' and '-', the later one from '=' and '+'.
    """
    old, new = _WORD.findall(before), _WORD.findall(after)
    matcher = difflib.SequenceMatcher(None, [word for word, _ in old], [word for word, _ in new], autojunk=False)
    parts = []

    def add(op, text):
        if not text:
            return
        if parts and parts[-1][0] == op:
            parts[-1][1] += text
        else:
            parts.append([op, text])

    spacing = ('', '')
    for tag, i1, i2, j1, j2 in matcher.get_opcodes():
        if tag == 'equal':
            run = new[j1:j2]
            text = ''.join(word + space for word, space in run[:-1]) + run[-1][0]
            old_space, new_space = old[i2 - 1][1], run[-1][1]
            if old_space == new_space:
                add('=', text + new_space)
            else:
                # The spacing after the last unchanged word differs; each version keeps its own with the change.
                add('=', text)
                spacing = (old_space, new_space)
            continue
        removed = ''.join(word + space for word, space in old[i1:i2])
        added = ''.join(word + space for word, space in new[j1:j2])
        tail = ''
        if removed and added and old[i2 - 1][1] and old[i2 - 1][1] == new[j2 - 1][1]:
            tail = old[i2 - 1][1]
            removed, added = removed[:-len(tail)], added[:-len(tail)]
        add('-', spacing[0] + removed)
        add('+', spacing[1] + added)
        add('=', tail)
        spacing = ('', '')
    return _elide(parts)


def _elide(parts):
    """Long unchanged stretches keep CONTEXT_WORDS words beside each change; an ellipsis stands for the rest."""
    if sum(len(text.split()) for _, text in parts) <= 3 * CONTEXT_WORDS:
        return parts
    result = []
    for index, (op, text) in enumerate(parts):
        tokens = _TOKEN.findall(text)
        found = [position for position, token in enumerate(tokens) if not token.isspace()]
        if op != '=' or len(found) <= 2 * CONTEXT_WORDS:
            result.append([op, text])
            continue
        head = tail = ''
        if index:
            stop = found[CONTEXT_WORDS - 1] + 1
            stop += stop < len(tokens) and tokens[stop].isspace()
            head = ''.join(tokens[:stop])
        if index < len(parts) - 1:
            begin = found[-CONTEXT_WORDS]
            begin -= begin > 0 and tokens[begin - 1].isspace()
            tail = ''.join(tokens[begin:])
        result.append(['=', head + '…' + tail])
    return result


def _is_localized(value) -> bool:
    return isinstance(value, dict) and any(isinstance(value.get(lang), str) for lang in _ALL_LANGUAGES)


def _is_media(value) -> bool:
    return isinstance(value, dict) and value.get('kind') in ('none', 'asset', 'xped') and set(value) <= {'kind', 'assetId', 'staticPath'}


def _is_media_map(value) -> bool:
    return isinstance(value, dict) and bool(value) and all(lang in _ALL_LANGUAGES for lang in value)


def _is_items(*values) -> bool:
    lists = [value for value in values if value is not None]
    return bool(lists) and all(isinstance(value, list) and all(isinstance(item, dict) and item.get('id') for item in value)
                                for value in lists)


def _has_media(ref) -> bool:
    return isinstance(ref, dict) and ref.get('kind') in ('asset', 'xped')


def _lcs(before_ids, after_ids) -> set:
    """The identifiers that keep their order: the longest common subsequence."""
    rows, cols = len(before_ids), len(after_ids)
    table = [[0] * (cols + 1) for _ in range(rows + 1)]
    for i in range(rows - 1, -1, -1):
        for j in range(cols - 1, -1, -1):
            table[i][j] = (table[i + 1][j + 1] + 1 if before_ids[i] == after_ids[j]
                           else max(table[i + 1][j], table[i][j + 1]))
    kept, i, j = set(), 0, 0
    while i < rows and j < cols:
        if before_ids[i] == after_ids[j]:
            kept.add(before_ids[i])
            i, j = i + 1, j + 1
        elif table[i][j + 1] >= table[i + 1][j]:
            # On a tie the item that moved to an earlier place is the one named as moved.
            j += 1
        else:
            i += 1
    return kept


class _Comparison:
    def __init__(self, before, after):
        self.source = after.get('defaultLanguage') if after.get('defaultLanguage') in LANGUAGES else 'nl'
        self.others = [lang for lang in LANGUAGES if lang != self.source]
        # Older versions keep speaker notes as one plain text, in the course's language of that day.
        self.notes_languages = (before.get('defaultLanguage') or 'nl', after.get('defaultLanguage') or 'nl')

    # Text ------------------------------------------------------------------------------------------

    def text(self, value) -> str:
        if isinstance(value, str):
            return plain(value)
        if not _is_localized(value):
            return ''
        return plain(value.get(self.source)) or next((plain(value.get(lang)) for lang in _ALL_LANGUAGES if plain(value.get(lang))), '')

    def source_text(self, value) -> str:
        return plain(value.get(self.source)) if _is_localized(value) else plain(value) if isinstance(value, str) else ''

    def preview(self, item) -> str:
        data = item.get('data') if isinstance(item.get('data'), dict) else item
        found = next((self.text(data[key]) for key in _PREVIEW_FIELDS if self.text(data.get(key))), '')
        if not found:
            found = next((self.text(value) for value in data.values() if _is_localized(value) and self.text(value)), '')
        if not found:
            for value in data.values():
                if _is_items(value) and value:
                    found = self.preview(value[0])
                    if found:
                        break
        found = found.replace('\n', ' ')
        return found if len(found) <= PREVIEW_CHARACTERS else found[:PREVIEW_CHARACTERS - 1].rstrip() + '…'

    def translations(self, before, after, counter):
        for lang in self.others:
            if plain(before.get(lang)) != plain(after.get(lang)) or _emphasis(before, lang) != _emphasis(after, lang):
                counter[lang] += 1

    # Fields ----------------------------------------------------------------------------------------

    def fields(self, before, after, scope, counter, *, skip=()):
        """Rows for the differences between two mappings of authored fields."""
        rows, unseen = [], True
        keys = list(after) + [key for key in before if key not in after]
        for key in keys:
            if key == '_format' or key in _IGNORED or key in skip:
                continue
            old, new = before.get(key), after.get(key)
            if old == new:
                # Shared text stores its ranges beside the field. A word change already gets a text row.
                if key in ('speakerName', 'value', 'values') and _emphasis(before, key) != _emphasis(after, key):
                    rows.append({**scope, 'field': key, 'type': 'format'})
                continue
            if _is_localized(old) or _is_localized(new):
                rows += self.text_change(old or {}, new or {}, {**scope, 'field': key}, counter)
            elif key in _DRAWINGS:
                # Before the media checks: a drawing per language looks like a map of media by language.
                rows.append({**scope, 'type': 'drawing'})
            elif _is_media(old) or _is_media(new):
                was, now = _has_media(old), _has_media(new)
                if was or now:
                    rows.append({**scope, 'type': 'media', 'field': key,
                                 'action': 'changed' if was and now else 'added' if now else 'removed'})
            elif key.endswith(('MediaOverrides', 'mediaOverrides')) or _is_media_map(old) and _is_media_map(new):
                rows.append({**scope, 'type': 'media', 'field': key, 'action': 'changed'})
            elif key in _ANSWERS:
                rows.append({**scope, 'type': 'answer'})
            elif key in _TEXT_STRINGS or key == 'values':
                rows += self.text_change(old, new, {**scope, 'field': key}, counter)
            elif _is_items(old, new):
                rows += self.items(old or [], new or [], {**scope, 'list': key}, counter)
            elif isinstance(old, dict) and isinstance(new, dict):
                rows += self.fields(old, new, {**scope, 'group': key}, counter)
            elif unseen:
                unseen = False
                rows.append({name: value for name, value in scope.items() if name not in ('field', 'group')} | {'type': 'settings'})
        return _unique_settings(rows)

    def text_change(self, old, new, scope, counter):
        if isinstance(old, list) or isinstance(new, list):
            old, new = ' | '.join(map(str, old or [])), ' | '.join(map(str, new or []))
        if isinstance(old, dict) or isinstance(new, dict):
            old, new = old if isinstance(old, dict) else {}, new if isinstance(new, dict) else {}
            self.translations(old, new, counter)
            raw_old, raw_new = old.get(self.source) or '', new.get(self.source) or ''
        else:
            raw_old, raw_new = old or '', new or ''
        before, after = self.source_text(raw_old), self.source_text(raw_new)
        if before != after:
            return [{**scope, 'type': 'text', 'words': words(before, after)}]
        if raw_old != raw_new or _emphasis(old, self.source) != _emphasis(new, self.source):
            return [{**scope, 'type': 'format'}]
        return []

    def items(self, old, new, scope, counter):
        rows = []
        before = {item['id']: (index, item) for index, item in enumerate(old)}
        after = {item['id']: (index, item) for index, item in enumerate(new)}
        for index, item in enumerate(new):
            if item['id'] not in before:
                rows.append({**scope, 'type': 'added', 'target': 'item', 'item': index + 1, 'preview': self.preview(item)})
                continue
            rows += self.fields(before[item['id']][1], item, {**scope, 'item': index + 1}, counter)
        for item_id, (index, item) in before.items():
            if item_id not in after:
                rows.append({**scope, 'type': 'removed', 'target': 'item', 'item': index + 1, 'preview': self.preview(item)})
        kept_old = [item['id'] for item in old if item['id'] in after]
        kept_new = [item['id'] for item in new if item['id'] in before]
        if len(_lcs(kept_old, kept_new)) < len(kept_new):
            rows.append({**scope, 'type': 'order', 'target': 'items'})
        return rows

    # Course ----------------------------------------------------------------------------------------

    def course(self, before, after):
        counter, rows = Counter(), []
        old_title = before.get('localizedTitle') or {before.get('defaultLanguage') or 'nl': before.get('title', '')}
        new_title = after.get('localizedTitle') or {self.source: after.get('title', '')}
        rows += self.text_change(old_title, new_title, {'field': 'title'}, counter)
        for key, setting in (('deliveryMode', 'kind'), ('defaultLanguage', 'language')):
            if (before.get(key) or '') != (after.get(key) or ''):
                rows.append({'type': 'setting', 'setting': setting, 'before': before.get(key) or '', 'after': after.get(key) or ''})
        for key in ('theme', 'glossary'):
            if (before.get(key) or None) != (after.get(key) or None):
                rows.append({'type': 'settings', 'field': key})
        return rows + _translation_rows(counter)

    def start(self, before, after):
        counter = Counter()
        rows = self.fields(before, after, {}, counter, skip=(*COMPLETION_FIELDS, 'feedback'))
        return rows + _translation_rows(counter)

    def completion(self, before, after):
        counter = Counter()
        rows = self.fields({key: before[key] for key in COMPLETION_FIELDS if key in before},
                           {key: after[key] for key in COMPLETION_FIELDS if key in after}, {}, counter)
        return rows + _translation_rows(counter)

    def feedback(self, before, after):
        before, after = _feedback_texts(before, self.source), _feedback_texts(after, self.source)
        counter, rows = Counter(), []
        for field in FEEDBACK_FIELDS:
            old, new = before.get(field, {}), after.get(field, {})
            for lang in self.others:
                # Changing just the original does not also count as editing its preset translation.
                fallback = '' if old.get(self.source) and new.get(self.source) else feedback_default(field, lang)
                if old.get(lang, fallback) != new.get(lang, fallback) or _emphasis(old, lang) != _emphasis(new, lang):
                    counter[lang] += 1
            left, right = old.get(self.source, ''), new.get(self.source, '')
            if left == right and _emphasis(old, self.source) == _emphasis(new, self.source):
                continue
            if left.split() == right.split():
                rows.append({'type': 'format', 'group': 'feedback', 'field': field})
            else:
                rows.append({'type': 'text', 'group': 'feedback', 'field': field, 'words': words(left, right)})
        return rows + _translation_rows(counter)

    # Stations, steps and blocks -------------------------------------------------------------------------

    def block(self, old, new, counter):
        scope = {'block': new.get('type', '')}
        rows = self.fields(old.get('data') or {}, new.get('data') or {}, scope, counter)
        if (old.get('settings') or {}) != (new.get('settings') or {}):
            rows.append({**scope, 'type': 'settings'})
        return _unique_settings(rows)

    def stations(self, before_modules, after_modules):
        before = {module['id']: (index, module) for index, module in enumerate(before_modules) if module.get('id')}
        after = {module['id']: (index, module) for index, module in enumerate(after_modules) if module.get('id')}
        steps_before = {step['id']: (module['id'], index, step) for module in before_modules
                        for index, step in enumerate(module.get('steps') or []) if step.get('id')}
        steps_after = {step['id']: (module['id'], index, step) for module in after_modules
                       for index, step in enumerate(module.get('steps') or []) if step.get('id')}
        blocks_before = {block['id']: step_id for step_id, (_, _, step) in steps_before.items()
                         for block in step.get('blocks') or [] if block.get('id')}
        blocks_after = {block['id']: step_id for step_id, (_, _, step) in steps_after.items()
                        for block in step.get('blocks') or [] if block.get('id')}
        self._places = {'steps_before': steps_before, 'steps_after': steps_after, 'modules_before': before,
                        'modules_after': after, 'blocks_before': blocks_before, 'blocks_after': blocks_after}
        kept = _lcs([key for key in before if key in after], [key for key in after if key in before])
        groups = {}
        for index, module in enumerate(after_modules):
            module_id = module.get('id')
            group = {'kind': 'station', 'id': module_id, 'title': self.text(module.get('title')), 'number': index + 1,
                     'state': '', 'changes': [], 'steps': []}
            if module_id not in before:
                group['state'] = 'added'
                group['changes'].append({'type': 'added', 'target': 'station', 'steps': len(module.get('steps') or [])})
            else:
                old_index, old = before[module_id]
                if module_id not in kept:
                    group['changes'].append({'type': 'moved', 'target': 'station', 'from': old_index + 1, 'to': index + 1})
                group['changes'] += self.station_fields(old, module)
            group['steps'] = self.station_steps(module, before.get(module_id, (0, None))[1])
            groups[module_id] = group
        ordered = [groups[module.get('id')] for module in after_modules]
        for module_id, (index, module) in before.items():
            if module_id in after:
                continue
            ordered.append({'kind': 'station', 'id': module_id, 'title': self.text(module.get('title')), 'number': index + 1,
                            'state': 'removed', 'steps': [self.whole_step(step, 'removed', number)
                                                          for number, step in enumerate(module.get('steps') or [], 1)
                                                          if step.get('id') not in steps_after],
                            'changes': [{'type': 'removed', 'target': 'station', 'steps': len(module.get('steps') or [])}]})
        # A step that moved to another station is also mentioned where it left.
        for step_id, (module_id, _, step) in steps_before.items():
            target = steps_after.get(step_id)
            if target and target[0] != module_id and module_id in groups:
                groups[module_id]['changes'].append({'type': 'moved', 'target': 'step', 'title': self.text(step.get('title')),
                                                     'toStation': self.module_title(target[0], after),
                                                     'toNumber': after[target[0]][0] + 1})
        return [group for group in ordered if group['changes'] or group['steps']]

    def module_title(self, module_id, modules):
        return self.text(modules[module_id][1].get('title'))

    @staticmethod
    def estimate_changes(old, new):
        if old.get('estimatedMinutes') == new.get('estimatedMinutes'):
            return []
        return [{'type': 'setting', 'setting': 'minutes', 'before': old.get('estimatedMinutes'),
                 'after': new.get('estimatedMinutes')}]

    def station_fields(self, old, new):
        counter, rows = Counter(), []
        for key in ('title', 'subtitle', 'milestoneMessage'):
            rows += self.text_change(old.get(key) or {}, new.get(key) or {}, {'field': key}, counter)
        rows += self.estimate_changes(old, new)
        if bool(old.get('visibleToLearners', True)) != bool(new.get('visibleToLearners', True)):
            rows.append({'type': 'setting', 'setting': 'visible', 'before': bool(old.get('visibleToLearners', True)),
                         'after': bool(new.get('visibleToLearners', True))})
        if old.get('domain') != new.get('domain'):
            rows.append({'type': 'settings', 'field': 'domain'})
        return rows + _translation_rows(counter)

    def station_steps(self, module, old_module):
        places = self._places
        steps = module.get('steps') or []
        stayed_old = [step['id'] for step in (old_module or {}).get('steps') or []
                      if places['steps_after'].get(step.get('id'), (None,))[0] == module['id']]
        stayed_new = [step['id'] for step in steps if places['steps_before'].get(step.get('id'), (None,))[0] == module['id']]
        kept = _lcs(stayed_old, stayed_new)
        groups = []
        for index, step in enumerate(steps):
            step_id = step.get('id')
            origin = places['steps_before'].get(step_id)
            if origin is None:
                groups.append(self.whole_step(step, 'added', index + 1))
                continue
            rows = []
            if origin[0] != module['id']:
                rows.append({'type': 'moved', 'target': 'step', 'fromStation': self.module_title(origin[0], places['modules_before']),
                             'fromNumber': places['modules_before'][origin[0]][0] + 1})
            elif step_id not in kept:
                rows.append({'type': 'moved', 'target': 'step', 'from': origin[1] + 1, 'to': index + 1})
            rows += self.step_changes(origin[2], step)
            if rows:
                groups.append({'kind': 'step', 'id': step_id, 'title': self.text(step.get('title')), 'number': index + 1,
                               'state': '', 'changes': rows})
        for index, step in enumerate((old_module or {}).get('steps') or []):
            if step.get('id') not in places['steps_after']:
                groups.append(self.whole_step(step, 'removed', index + 1))
        return groups

    def whole_step(self, step, state, number):
        """A step that was added or removed, with each of its blocks. A block that came from, or went to,
        another step is named as moved, with what changed in it."""
        places, counter = self._places, Counter()
        rows = [{'type': state, 'target': 'step', 'blocks': len(step.get('blocks') or [])}]
        for block in step.get('blocks') or []:
            block_id, kind = block.get('id'), block.get('type', '')
            if state == 'added' and block_id in places['blocks_before']:
                source = places['blocks_before'][block_id]
                previous = self.find_block(source, block_id)
                rows.append({'type': 'moved', 'target': 'block', 'block': kind, 'preview': self.preview(block),
                             'fromStep': self.text(places['steps_before'][source][2].get('title')),
                             'fromNumber': places['steps_before'][source][1] + 1})
                if previous.get('type') == kind:
                    rows += self.block(previous, block, counter)
            elif state == 'removed' and block_id in places['blocks_after']:
                destination = places['steps_after'][places['blocks_after'][block_id]]
                rows.append({'type': 'moved', 'target': 'block', 'block': kind, 'preview': self.preview(block),
                             'toStep': self.text(destination[2].get('title')), 'toNumber': destination[1] + 1})
            else:
                rows.append({'type': state, 'target': 'block', 'block': kind, 'preview': self.preview(block)})
        return {'kind': 'step', 'id': step.get('id'), 'title': self.text(step.get('title')), 'number': number,
                'state': state, 'changes': rows + _translation_rows(counter)}

    def step_changes(self, old, new):
        places, counter, rows = self._places, Counter(), []
        rows += self.text_change(old.get('title') or {}, new.get('title') or {}, {'field': 'title'}, counter)
        rows += self.text_change(old.get('phoneText') or {}, new.get('phoneText') or {}, {'field': 'phoneText'}, counter)
        notes = [{lang: step['presenterNotes']} if isinstance(step.get('presenterNotes'), str) else step.get('presenterNotes') or {}
                 for step, lang in zip((old, new), self.notes_languages)]
        rows += self.text_change(*notes, {'field': 'presenterNotes'}, counter)
        rows += self.text_change(old.get('authorNotes') or '', new.get('authorNotes') or '', {'field': 'authorNotes'}, counter)
        rows += self.estimate_changes(old, new)
        if any(old.get(key) != new.get(key) for key in _SLIDE_FIELDS):
            rows.append({'type': 'settings', 'field': 'slide'})
        if (old.get('branching') or []) != (new.get('branching') or []):
            rows.append({'type': 'settings', 'field': 'branching'})

        old_blocks = {block['id']: block for block in old.get('blocks') or [] if block.get('id')}
        for block in new.get('blocks') or []:
            block_id = block.get('id')
            if block_id not in places['blocks_before']:
                rows.append({'type': 'added', 'target': 'block', 'block': block.get('type', ''), 'preview': self.preview(block)})
                continue
            source_step = places['blocks_before'][block_id]
            previous = old_blocks.get(block_id) or self.find_block(source_step, block_id)
            if previous.get('type') != block.get('type'):
                rows.append({'type': 'removed', 'target': 'block', 'block': previous.get('type', ''), 'preview': self.preview(previous)})
                rows.append({'type': 'added', 'target': 'block', 'block': block.get('type', ''), 'preview': self.preview(block)})
                continue
            if source_step != new['id']:
                rows.append({'type': 'moved', 'target': 'block', 'block': block.get('type', ''), 'preview': self.preview(block),
                             'fromStep': self.text(places['steps_before'][source_step][2].get('title')),
                             'fromNumber': places['steps_before'][source_step][1] + 1})
            rows += self.block(previous, block, counter)
        for block in old.get('blocks') or []:
            target = places['blocks_after'].get(block.get('id'))
            if target is None:
                rows.append({'type': 'removed', 'target': 'block', 'block': block.get('type', ''), 'preview': self.preview(block)})
            elif target != new['id']:
                destination = places['steps_after'][target]
                rows.append({'type': 'moved', 'target': 'block', 'block': block.get('type', ''), 'preview': self.preview(block),
                             'toStep': self.text(destination[2].get('title')), 'toNumber': destination[1] + 1})
        stayed_old = [block['id'] for block in old.get('blocks') or [] if places['blocks_after'].get(block.get('id')) == new['id']]
        stayed_new = [block['id'] for block in new.get('blocks') or [] if places['blocks_before'].get(block.get('id')) == new['id']]
        if len(_lcs(stayed_old, stayed_new)) < len(stayed_new):
            rows.append({'type': 'order', 'target': 'blocks'})
        return rows + _translation_rows(counter)

    def find_block(self, step_id, block_id):
        step = self._places['steps_before'][step_id][2]
        return next(block for block in step.get('blocks') or [] if block.get('id') == block_id)


def _translation_rows(counter):
    return [{'type': 'translation', 'language': lang, 'count': counter[lang]} for lang in LANGUAGES if counter[lang]]


def _unique_settings(rows):
    """One 'settings changed' row per place is enough; text and pictures keep their own rows."""
    seen, result = set(), []
    for row in rows:
        if row['type'] == 'settings' and 'field' not in row:
            key = (row.get('block'), row.get('list'), row.get('item'))
            if key in seen:
                continue
            seen.add(key)
        result.append(row)
    return result


def compare(before: dict, after: dict) -> dict:
    """What changed from one course version to the next, grouped by place: the course, its start page,
    each station with its steps, the closing cards and feedback."""
    comparison = _Comparison(before, after)
    groups = []
    rows = comparison.course(before, after)
    if rows:
        groups.append({'kind': 'course', 'changes': rows})
    old_start, new_start = before.get('startPage') or {}, after.get('startPage') or {}
    rows = comparison.start(old_start, new_start)
    if rows:
        groups.append({'kind': 'start', 'changes': rows})
    groups += comparison.stations(before.get('modules') or [], after.get('modules') or [])
    rows = comparison.completion(old_start, new_start)
    if rows:
        groups.append({'kind': 'completion', 'changes': rows})
    rows = comparison.feedback(old_start.get('feedback') or {}, new_start.get('feedback') or {})
    if rows:
        groups.append({'kind': 'feedback', 'changes': rows})
    return {'groups': groups, 'totals': totals(groups)}


def totals(groups) -> dict:
    changes = steps = 0
    for group in groups:
        changes += len(group.get('changes') or [])
        for step in group.get('steps') or []:
            changes += len(step['changes'])
            steps += 1
    return {'changes': changes, 'steps': steps}


def outline(course: dict) -> dict:
    modules = course.get('modules') or []
    return {'stations': len(modules), 'steps': sum(len(module.get('steps') or []) for module in modules)}
