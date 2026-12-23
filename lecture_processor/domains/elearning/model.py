"""Validation, localization, media parsing, and schema models for xPEDitie Pijn E-Learning."""
from __future__ import annotations

import csv
import hashlib
import io
import math
import re
import secrets
from collections import Counter
from contextvars import ContextVar
from copy import deepcopy
from urllib.parse import parse_qs, urlparse
from xml.etree import ElementTree as ET

# The four groups of a balance item, kept next to VALID_DOMAINS, which stations and callouts also use.
from lecture_processor.domains.elearning.balance import BALANCE_GROUPS as BALANCE_GROUPS, group_of, side_of
from lecture_processor.domains.shared import sanitize_csv_cell, sanitize_csv_row
from lecture_processor.locales import academy as academy_text

SCHEMA_VERSION = 1
SUPPORTED_LANGUAGES = ('nl', 'en', 'de')
VALID_DOMAINS = ('bio', 'psycho', 'social', 'coral', 'general')
MAX_CUSTOM_CATEGORIES = 12
_CATEGORY_ID = re.compile(r'cat_[a-z0-9]{1,32}')
VALID_STATUSES = ('empty', 'draft', 'review', 'ready')
VALID_ROLES = ('owner', 'edit', 'translate')
VALID_THEMES = ('xped-warm-sand', 'xped-clean', 'high-contrast')
VALID_DELIVERY_MODES = ('elearning', 'presentation', 'hybrid')
VALID_STEP_LAYOUTS = ('focused', 'scroll')
VALID_SLIDE_LAYOUTS = ('standard', 'hero-split', 'poll-focus', 'big-stat', 'quote-stage')
# How a slide shares its width between text and picture, and where its title stands.
SLIDE_OPTIONS = {'slideRatio': ('text', 'media'), 'titleAlign': ('center',)}
VALID_IMAGE_LAYOUTS = ('full', 'split-left', 'split-right', 'framed', 'freeform')
VALID_CALLOUT_TONES = ('bio', 'psycho', 'social', 'tip')
VALID_BLOCK_TYPES = (
    'richtext',
    'video',
    'image',
    'audio',
    'callout',
    'story',
    'sources',
    'stat_highlight',
    'mcq',
    'myth_fact',
    'scale',
    'reflection',
    'wordcloud',
    'ranking',
    'hotspot',
    'balance_scale',
    'bps_triad',
    'mini_plan',
    'image_choice',
    'image_cards',
    'profile_form',
    'data_table',
    'statement_flip',
    'custom_visual',
)

MAX_MODULES = 30
MAX_STEPS_PER_MODULE = 40
MAX_BLOCKS_PER_STEP = 25
MAX_OPTIONS = 20
MAX_COHORT_GROUPS = 50
MAX_LINKED_MEETINGS = 500
MEETING_ID_RE = re.compile(r'live-(\d{8})-([a-z0-9]{6})')
MAX_FACTORS = 30
MAX_PICTURES = 4
MAX_PROFILE_QUESTIONS = 8
MAX_STATEMENTS = 12
_COHORT_SLUG_RE = re.compile(r'^[a-zA-Z0-9_.-]{1,48}$')

_ID_RE = re.compile(r'^[a-zA-Z0-9_-]{2,80}$')
_SESSION_ID_RE = re.compile(r'^[a-zA-Z0-9_-]{8,80}$')


def valid_session_id(value: object) -> bool:
    return isinstance(value, str) and bool(_SESSION_ID_RE.fullmatch(value))
_YT_ID_RE = re.compile(r'^[a-zA-Z0-9_-]{11}$')
_VIMEO_ID_RE = re.compile(r'^\d{5,15}$')
_SAFE_XPED_ASSET_RE = re.compile(r'^/static/images/xped/[a-zA-Z0-9_.-]+\.(?:png|svg|webp|jpg)$')
_EMAIL_RE = re.compile(r'^[^@\s]+@[^@\s]+\.[^@\s]+$')
_HEX_COLOR_RE = re.compile(r'^#[0-9a-fA-F]{6}$')
_DOI_RE = re.compile(r'^(?:doi:\s*)?(10\.\d{4,9}/\S+)$', re.IGNORECASE)
VALID_CROP_RATIOS = ('16:9', '4:3', '1:1', '3:4', '21:9')
VALID_IMAGE_ALIGNS = ('left', 'center', 'right')
VALID_CHECK_MODES = ('immediate', 'submit')

BLOCK_LOCATION_LABELS = {
    'richtext': 'Text & Heading',
    'video': 'Video',
    'image': 'Image & Caption',
    'audio': 'Audio Clip',
    'callout': 'Callout Box',
    'story': 'Patient / Case Story',
    'sources': 'Sources & Citations',
    'stat_highlight': 'Stat & Bar Highlight',
    'mcq': 'Multiple Choice',
    'myth_fact': 'Myth vs. Fact',
    'scale': 'Rating Slider',
    'reflection': 'Open Reflection',
    'wordcloud': 'Word Cloud',
    'ranking': 'Priority Ranking',
    'hotspot': 'Interactive Image Hotspots',
    'balance_scale': 'Load vs. Resources Scale',
    'bps_triad': 'Biopsychosocial Explorer',
    'mini_plan': 'Personal Mini-Plan',
    'image_choice': 'Picture Question',
    'image_cards': 'Picture Cards',
    'profile_form': 'About You',
    'data_table': 'Table',
    'statement_flip': 'Turn Statements Around',
    'custom_visual': 'Custom Visual / Animation',
}

# Texts of the start page and the waiting screen that an Academy course can word itself, with their limits. A course
# holds one only once an author has written it; empty is the built-in text in the shown language. The join line marks
# with {address} where the learner should see the joining address.
START_PAGE_OWN_TEXTS = {'routeTitle': 120, 'routeCount': 120, 'highlightsTitle': 120,
                        'scanToJoin': 80, 'anonymousNotice': 120, 'joinLine': 300}
# The words of a balance that an author can write, with their limits (XpedBalance.TEXTS). Like the texts above, a
# block holds one only once it is written; empty is the built-in word.
BALANCE_OWN_TEXTS = {
    'textChooseScore': 200, 'textHint': 200, 'textEmpty': 120, 'textHeavier': 80, 'textEven': 80, 'textLighter': 80,
    'textLoadQuestion': 200, 'textLoadLow': 80, 'textLoadHigh': 80, 'textResourceQuestion': 200,
    'textResourceLow': 80, 'textResourceHigh': 80, 'textAddTile': 80, 'textAdd': 80, 'textAddName': 120,
    'textAddPlaceholder': 120, 'textArea': 120, 'textAddButton': 40, 'textNeedName': 200, 'textNeedScore': 200,
    'textOwnFull': 200, 'textDone': 40, 'textRemove': 40, 'textOther': 80, 'textTipsTitle': 120,
}
FEEDBACK_FIELDS = ('title', 'intro', 'clarity', 'engagement', 'comment', 'thanks')

START_PAGE_TEXT_LOCATIONS = {
    'routeTitle': 'Start Page · Route heading', 'routeCount': 'Start Page · Route length',
    'highlightsTitle': 'Start Page · Highlights heading', 'scanToJoin': 'Waiting Screen · QR code heading',
    'anonymousNotice': 'Waiting Screen · Anonymous notice', 'joinLine': 'Waiting Screen · Join line',
}

FIELD_LOCATION_LABELS = {
    'summaryTitle': 'Title', 'summaryIntro': 'Introduction', 'summaryPlanHeading': 'Mini-plan heading', 'summaryClosing': 'Closing text',
    'heading': 'Heading',
    'body': 'Body text',
    'title': 'Title',
    'subtitle': 'Subtitle',
    'caption': 'Caption',
    'transcript': 'Transcript',
    'alt': 'Image description (alt text)',
    'sideHeading': 'Side panel heading',
    'sideBody': 'Side panel text',
    'description': 'Description',
    'speakerRole': 'Speaker role',
    'quote': 'Quote',
    'question': 'Question',
    'explanation': 'Explanation',
    'statement': 'Statement',
    'mythLabel': 'First answer',
    'factLabel': 'Second answer',
    'sourceLabel': 'Source label',
    'minLabel': 'Low end label',
    'maxLabel': 'High end label',
    'lowLabel': 'Low end label',
    'highLabel': 'High end label',
    'feedback': 'Feedback',
    'prompt': 'Prompt',
    'placeholder': 'Input placeholder',
    'helperNote': 'Helper note',
    'instruction': 'Instruction',
    'intro': 'Introduction',
    'loadLabel': 'Load side label',
    'resourceLabel': 'Resources side label',
    'overloadTip': 'Overload guidance',
    'balancedTip': 'Balanced guidance',
    'bioTitle': 'Biological heading',
    'bioBody': 'Biological explanation',
    'psychoTitle': 'Psychological heading',
    'psychoBody': 'Psychological explanation',
    'socialTitle': 'Social heading',
    'socialBody': 'Social explanation',
    'textChooseScore': 'Explanation above the items',
    'textHint': 'Explanation above the items (classic)',
    'textEmpty': 'Nothing chosen yet',
    'textHeavier': 'More load',
    'textEven': 'In balance',
    'textLighter': 'More resources',
    'textLoadQuestion': 'Question for load',
    'textLoadLow': 'Meaning of 1 for load',
    'textLoadHigh': 'Meaning of 5 for load',
    'textResourceQuestion': 'Question for resources',
    'textResourceLow': 'Meaning of 1 for resources',
    'textResourceHigh': 'Meaning of 5 for resources',
    'textAddTile': 'Button for an own item',
    'textAdd': 'Button for an own item (classic)',
    'textAddName': 'Question for the name',
    'textAddPlaceholder': 'Example in the name field',
    'textArea': 'Question for the category',
    'textAddButton': 'Button to add',
    'textNeedName': 'Notice without a name',
    'textNeedScore': 'Notice without a score',
    'textOwnFull': 'Notice with six own items',
    'textDone': 'Button to close',
    'textRemove': 'Button to remove',
    'textOther': 'Name of the category Other',
    'textTipsTitle': 'Heading above the tips',
    'negativeTitle': 'Heading of the negative side',
    'positiveTitle': 'Heading of the positive side',
    'options': 'Option',
    'items': 'Item',
    'pins': 'Pin',
    'factors': 'Factor',
    'suggestions': 'Suggestion',
    'label': 'Label',
    'detail': 'Detail',
    'citation': 'Reference',
}
# The two sides of a statement that turns around, in place of the names other lists use.
STATEMENT_LOCATION_LABELS = {'label': 'Negative statement', 'detail': 'Positive counterpart'}


class ElearningError(Exception):
    def __init__(self, message: str, status: int = 400, *, code: str = ''):
        super().__init__(message)
        self.status = status
        self.code = code


def new_id(prefix: str = 'el') -> str:
    return f'{prefix}_{secrets.token_urlsafe(8).replace("-", "").replace("_", "")[:12]}'


def identifier(value: object, label: str = 'identifier') -> str:
    raw = str(value or '').strip()
    if not _ID_RE.fullmatch(raw):
        raise ElearningError(f'Invalid {label}.', 400)
    return raw


# Old read paths truncate selected fields, new writes report an oversize field,
# and a teaching-material export preserves the full stored content.
_size_policy = ContextVar('elearning_size_policy', default='read')


# Drawing code the stored course already holds: it was cleaned when it was saved.
_stored_drawings = ContextVar('elearning_stored_drawings', default=frozenset())
# While a course is normalised, where the drawing of a step goes when its own language changes: first the language
# the stored course had, then the course's other languages.
_previous_language = ContextVar('elearning_previous_language', default='')
_other_languages = ContextVar('elearning_other_languages', default=())
# A custom category must belong to this expedition. Other kinds of blocks keep their fixed colour choices.
_course_domains = ContextVar('elearning_course_domains', default=VALID_DOMAINS)


class CourseSizeLimit(ElearningError):
    """The course exceeds a current authoring size limit.

    `field` names where the value stands in what was sent, as a list of keys and positions."""

    def __init__(self, message, status=400, *, limit=0, length=0, source=None, kind='text'):
        super().__init__(message, status, code='size_limit')
        self.limit = limit
        self.length = length
        self.source = source
        self.kind = kind
        self.field = None


def _path_to(raw, exc, skip=()):
    """The keys and positions that lead from `raw` to the value that is too long."""
    def visit(node, path, match, top):
        if match(node):
            return path
        if isinstance(node, dict):
            children = [(key, value) for key, value in node.items() if not (top and key in skip)]
        elif isinstance(node, list):
            children = list(enumerate(node))
        else:
            return None
        for key, value in children:
            found = visit(value, [*path, key], match, False)
            if found is not None:
                return found
        return None

    def as_long(node):
        if exc.kind == 'items':
            return isinstance(node, list) and len(node) == exc.length
        return isinstance(node, str) and len(node.replace('\r\n', '\n').replace('\r', '\n')) == exc.length

    found = None
    if exc.source is not None and isinstance(exc.source, (str, list)):
        found = visit(raw, [], lambda node: node is exc.source, False)
    if found is None and exc.kind != 'drawing':
        found = visit(raw, [], as_long, True)
    return found or []


def _within(prefix, raw, skip, normalize, *args):
    """Run a normalizer and name, on a size error, the place of the long value from here on."""
    try:
        return normalize(*args)
    except CourseSizeLimit as exc:
        if exc.field is None:
            exc.field = _path_to(raw, exc, skip)
        exc.field = [*prefix, *exc.field]
        raise


def _normalize_with_size_policy(raw, policy, academy):
    token = _size_policy.set(policy)
    try:
        return _within([], raw, ('modules',), normalize_expedition_payload, raw, academy)
    finally:
        _size_policy.reset(token)


def drawing_markups(course: object) -> frozenset:
    """Every drawing code a stored course holds."""
    def items(node, key):
        value = node.get(key) if isinstance(node, dict) else None
        return [entry for entry in value if isinstance(entry, dict)] if isinstance(value, list) else []

    found = set()
    for module in items(course, 'modules'):
        for step in items(module, 'steps'):
            for block in items(step, 'blocks'):
                data = block.get('data') if isinstance(block.get('data'), dict) else {}
                codes = [data.get('svgMarkup'), data.get('svgMarkupMobile')]
                codes += [option.get('svgMarkup') for option in items(data, 'options')]
                own = data.get('drawingOverrides') if isinstance(data.get('drawingOverrides'), dict) else {}
                codes += [code for version in own.values() if isinstance(version, dict)
                          for code in (version.get('svgMarkup'), version.get('svgMarkupMobile'))]
                found.update(code for code in codes if isinstance(code, str) and code)
    return frozenset(found)


def _structure_id(item):
    return str(item.get('id') or '').strip()


def _structure_children(item, key):
    children = item.get(key)
    return children if isinstance(children, list) else []


def _structure_items(course):
    for mi, module in enumerate(_structure_children(course, 'modules')):
        yield (mi,), _structure_id(module)
        for si, step in enumerate(_structure_children(module, 'steps')):
            yield (mi, si), _structure_id(step)
            for bi, block in enumerate(_structure_children(step, 'blocks')):
                yield (mi, si, bi), _structure_id(block)


def _valid_structure_id(key):
    return bool(_ID_RE.fullmatch(str(key or '')))


def require_unique_structure(course: dict, stored=None) -> None:
    counts = Counter(key for _, key in _structure_items(course))
    duplicates = {key for key, count in counts.items() if count > 1}
    if not duplicates:
        return
    original = dict(_structure_items(stored or {}))
    previous = Counter(original.values())
    current = dict(_structure_items(course))
    parents = current.copy()
    for slot, key in current.items():
        old = original.get(slot)
        # Repairing an invalid or repeated parent ID in place also renames its children's container.
        if (len(slot) < 3 and slot in original and key not in previous
                and (not _valid_structure_id(old) or previous[old] > max(1, counts[old]))
                and parents.get(slot[:-1]) == original.get(slot[:-1])):
            parents[slot] = old

    def affected(items, containers):
        for slot, key in items.items():
            if key in duplicates:
                parent = containers.get(slot[:-1])
                # A uniquely identified step can move intact. A repeated step needs its station too.
                station = containers[slot[:1]] if len(slot) == 3 and previous[parent] > 1 else None
                yield (key, len(slot), parent, station)

    if Counter(affected(current, parents)) - Counter(affected(original, original)):
        raise ElearningError('Two items have the same ID. Give each station, step and block its own ID.', 400)


UNTITLED_COURSE = {'nl': 'Expeditie zonder titel', 'de': 'Unbenannte Expedition', 'en': 'Untitled Expedition'}


def _has_title(title: object) -> bool:
    if isinstance(title, dict):
        return any(safe_text(title.get(lang), 200).strip() for lang in SUPPORTED_LANGUAGES)
    return bool(safe_text(title, 200).strip())


def _kept_title(raw: dict, stored: object) -> str:
    """The name of a course that arrives without one: the name it had, else the title of its start page, else
    "untitled" in its own language."""
    previous = safe_text(stored.get('title'), 200).strip() if isinstance(stored, dict) else ''
    if previous:
        return previous
    lang = normalize_lang(raw.get('defaultLanguage', 'nl'))
    start = raw.get('startPage') if isinstance(raw.get('startPage'), dict) else {}
    start_title = start.get('title')
    if isinstance(start_title, dict):
        start_title = start_title.get(lang)
    return safe_text(start_title, 200).strip() or UNTITLED_COURSE[lang]


def _merge_legacy_text(stored, incoming):
    """Keep translations from older tabs, excluding marks for words that changed."""
    merged = {**stored, **incoming}
    if '_format' not in incoming and isinstance(stored.get('_format'), dict):
        merged['_format'] = {lang: spans for lang, spans in stored['_format'].items()
                             if merged.get(lang) == stored.get(lang)}
    return merged


def validate_authored_expedition(raw: object, stored: object = None, *, unique_ids=False, keep_title=False,
                                 academy=False) -> dict:
    """Check a save against the authoring limits. Drawing code the stored course already holds is kept as it is.

    With `keep_title` (Academy), a course sent without a name keeps the name it had instead of an English
    placeholder."""
    token = _stored_drawings.set(drawing_markups(stored))
    previous = _previous_language.set(normalize_lang(stored.get('defaultLanguage')) if isinstance(stored, dict) else '')
    try:
        if keep_title and isinstance(raw, dict) and not _has_title(raw.get('title')):
            raw = {**raw, 'title': _kept_title(raw, stored)}
        # Older authoring clients send only the plain course title when editing a step.
        if isinstance(raw, dict) and isinstance(stored, dict) and isinstance(raw.get('title'), str):
            incoming = raw.get('localizedTitle')
            titles = _merge_legacy_text(stored.get('localizedTitle') or {}, incoming if isinstance(incoming, dict) else {})
            raw = {**raw, 'localizedTitle': titles}
        if isinstance(raw, dict) and isinstance(stored, dict):
            raw = _with_stored_notes(raw, stored)
        course = _normalize_with_size_policy(raw, 'write', academy)
        if unique_ids:
            require_unique_structure(course, stored)
        return course
    finally:
        _previous_language.reset(previous)
        _stored_drawings.reset(token)


def _with_stored_notes(raw: dict, stored: dict) -> dict:
    """Editor tabs opened before speaker notes had languages send them as one plain text in the course's language.
    The stored notes in the other languages stay. A step ID used more than once names no single step, so its notes
    are left as sent."""
    def steps(course):
        modules = course.get('modules') if isinstance(course.get('modules'), list) else []
        return [step for module in modules if isinstance(module, dict) for step in _structure_children(module, 'steps')
                if isinstance(step, dict) and isinstance(step.get('id'), str)]

    stored_ids, sent_ids = Counter(step['id'] for step in steps(stored)), Counter(step['id'] for step in steps(raw))
    stored_notes = {step['id']: step['presenterNotes'] for step in steps(stored)
                    if isinstance(step.get('presenterNotes'), dict) and stored_ids[step['id']] == sent_ids[step['id']] == 1}
    if not stored_notes:
        return raw
    lang = normalize_lang(raw.get('defaultLanguage') or stored.get('defaultLanguage'))

    def step_copy(step):
        if isinstance(step, dict) and isinstance(step.get('presenterNotes'), str) and isinstance(step.get('id'), str) \
                and step['id'] in stored_notes:
            return {**step, 'presenterNotes': _merge_legacy_text(stored_notes[step['id']], {lang: step['presenterNotes']})}
        return step

    return {**raw, 'modules': [
        {**module, 'steps': [step_copy(step) for step in module['steps']]}
        if isinstance(module, dict) and isinstance(module.get('steps'), list) else module
        for module in raw['modules']]}


def normalize_stored_for_export(raw: object, *, academy=False) -> dict:
    return _normalize_with_size_policy(raw, 'export', academy)


def _apply_size_limit(value, limit, message, *, truncate_on_read=True, source=None, kind=None):
    if len(value) <= limit:
        return value
    policy = _size_policy.get()
    if policy == 'export':
        return value
    if policy == 'write' or not truncate_on_read:
        raise CourseSizeLimit(message, 400, limit=limit, length=len(value), source=value if source is None else source,
                              kind=kind or ('text' if isinstance(value, str) else 'items'))
    return value[:limit]


def _bounded_items(items: list, limit: int, label: str) -> list:
    return _apply_size_limit(items, limit, f'Use at most {limit} {label}.')


# Half of a character outside the basic plane, which a browser can leave after cutting a text in two.
# It cannot be stored or shown, so it is left out.
_LONE_SURROGATE_RE = re.compile('[\ud800-\udfff]')


def safe_text(value: object, max_len: int = 4000) -> str:
    # A number stays readable as text. A list or an object is no text: people would read its brackets and quotes.
    if value is None or isinstance(value, (list, dict)):
        return ''
    text = _LONE_SURROGATE_RE.sub('', str(value).replace('\r\n', '\n').replace('\r', '\n'))
    return _apply_size_limit(text, max_len, f'Text is {len(text)} characters long. Use at most {max_len}.', source=value)


def safe_email(value: object) -> str:
    raw = str(value or '').strip().lower()
    if not _EMAIL_RE.fullmatch(raw) or len(raw) > 254:
        raise ElearningError('Enter a valid email address.', 400)
    return raw


def normalize_lang(value: object, default: str = 'nl') -> str:
    raw = str(value or '').strip().lower()
    if raw in SUPPORTED_LANGUAGES:
        return raw
    for lang in SUPPORTED_LANGUAGES:
        if raw.startswith(lang + '-') or raw.startswith(lang + '_'):
            return lang
    return default


def _format_spans(text, spans):
    """Allow only nonoverlapping emphasis within the text, at UTF-16 character boundaries."""
    if not text or not isinstance(spans, list):
        return []
    boundaries = {0}
    offset = 0
    for char in text:
        offset += 2 if ord(char) > 0xffff else 1
        boundaries.add(offset)
    clean = []
    previous = 0
    # Each valid run consumes at least one character. Even alternating styles
    # on every character must survive a round trip through the editor.
    for span in spans[:len(text)]:
        if not isinstance(span, dict):
            continue
        start, end, style = span.get('start'), span.get('end'), span.get('style')
        if (type(start) is int and type(end) is int and type(style) is int and 1 <= style <= 7
                and previous <= start < end and start in boundaries and end in boundaries):
            clean.append({'start': start, 'end': end, 'style': style})
            previous = end
    return clean


def normalize_localized(raw: object, max_len: int = 4000, default_lang: str = 'nl') -> dict:
    """Normalize per-language text and optional review and formatting metadata."""
    result: dict = {'nl': '', 'en': '', 'de': ''}
    review: dict[str, bool] = {}
    if isinstance(raw, str):
        result[normalize_lang(default_lang)] = safe_text(raw, max_len)
    elif isinstance(raw, dict):
        for lang in SUPPORTED_LANGUAGES:
            result[lang] = safe_text(raw.get(lang, ''), max_len)
        formats = raw.get('_format')
        if isinstance(formats, dict):
            for lang in SUPPORTED_LANGUAGES:
                if spans := _format_spans(result[lang], formats.get(lang)):
                    result.setdefault('_format', {})[lang] = spans
        raw_review = raw.get('_review')
        if isinstance(raw_review, dict):
            for lang in SUPPORTED_LANGUAGES:
                if raw_review.get(lang):
                    review[lang] = True
    if review:
        result['_review'] = review
    return result


def feedback_default(field, lang):
    if lang not in academy_text.LANGUAGES:
        return ''
    return academy_text.catalog(lang)['activity']['takeHome.feedback' + field.capitalize()]


def _fill_feedback_text(field, loc, source):
    """Include the built-in translation only when it matches the original question."""
    preset = feedback_default(field, source)
    if not str(loc.get(source) or '').strip():
        loc[source] = preset
    if loc[source] == preset:
        for lang in academy_text.LANGUAGES:
            if not str(loc.get(lang) or '').strip():
                loc[lang] = feedback_default(field, lang)
    return loc


def _feedback_fields(raw, source, *, normalize):
    data = raw if isinstance(raw, dict) else {}
    fields = {}
    for field in FEEDBACK_FIELDS:
        loc = data.get(field)
        # An older stored translation must survive without reapplying current authoring limits.
        loc = normalize_localized(loc, 300, source) if normalize or not isinstance(loc, dict) else loc.copy()
        fields[field] = _fill_feedback_text(field, loc, source)
    return fields


def with_feedback_defaults(course):
    """Give older Academy courses the same form as new ones, without writing on read."""
    start = course.get('startPage') or {}
    fields = _feedback_fields(start.get('feedback'), normalize_lang(course.get('defaultLanguage')), normalize=False)
    return {**course, 'startPage': {**start, 'feedback': fields}}


def _review_after_source_edit(key, loc, review):
    """Resetting both texts to their original pair needs no translator review."""
    if review and key.startswith('startPage.feedback.'):
        field = key.split('.')[-1]
        if all(loc.get(lang) == feedback_default(field, lang) for lang in academy_text.LANGUAGES):
            for lang in academy_text.LANGUAGES:
                review.pop(lang, None)


def _plain_text(value: object, default_lang: str) -> object:
    """A plain text field that arrived as a language bundle keeps the text of the course's language."""
    if not isinstance(value, dict):
        return value
    for lang in (normalize_lang(default_lang), *SUPPORTED_LANGUAGES):
        if isinstance(value.get(lang), str) and value[lang].strip():
            return value[lang]
    return ''


def _single_text(value: object, max_len: int, default_lang: str) -> str:
    return safe_text(_plain_text(value, default_lang), max_len)


def _authored_int(value, default):
    """Convert an authored whole number; junk keeps the default, an infinite value is refused."""
    try:
        return int(value)
    except (TypeError, ValueError):
        return default
    except OverflowError:
        raise ElearningError('Use finite numbers in course settings.', 400) from None


def parse_timestamp_seconds(raw: object) -> int | None:
    if raw is None or raw == '':
        return None
    if isinstance(raw, (int, float)):
        if isinstance(raw, float) and not math.isfinite(raw):
            return None
        val = int(raw)
        return val if 0 <= val <= 86400 else None
    text = str(raw).strip().lower()
    # Longer text cannot name a time within one day and could exceed int() limits.
    if not text or len(text) > 16:
        return None
    if text.isdigit():
        val = int(text)
        return val if 0 <= val <= 86400 else None
    match = re.fullmatch(r'(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?', text)
    if match and any(match.groups()):
        h = int(match.group(1) or 0)
        m = int(match.group(2) or 0)
        s = int(match.group(3) or 0)
        total = h * 3600 + m * 60 + s
        return total if 0 <= total <= 86400 else None
    colon = re.fullmatch(r'(\d+):(\d{1,2})(?::(\d{1,2}))?', text)
    if colon:
        parts = [int(p) for p in colon.groups() if p is not None]
        total = parts[0] * 3600 + parts[1] * 60 + parts[2] if len(parts) == 3 else parts[0] * 60 + parts[1]
        return total if 0 <= total <= 86400 else None
    return None


def _parsed_url(url: str):
    """The parts of a link, or None for text that is no address, such as https://[abc."""
    try:
        return urlparse(url)
    except ValueError:
        return None


def parse_video_url(raw_url: object) -> dict:
    """Parse a YouTube or Vimeo URL into a safe embed descriptor."""
    url = safe_text(raw_url, 500).strip()
    if not url:
        return {'provider': '', 'videoId': '', 'embedUrl': '', 'startSeconds': None}
    parsed = _parsed_url(url)
    if parsed is None:
        raise ElearningError('Unsupported video URL. Paste a valid YouTube or Vimeo link.', 400)
    if parsed.scheme not in ('http', 'https'):
        raise ElearningError('Video URL must start with https:// (YouTube or Vimeo).', 400)
    host = (parsed.hostname or '').lower()
    qs = parse_qs(parsed.query)
    start_hint = parse_timestamp_seconds((qs.get('t') or qs.get('start') or [None])[0])

    video_id = ''
    provider = ''
    if host in ('youtu.be', 'www.youtu.be'):
        candidate = parsed.path.strip('/').split('/')[0]
        if _YT_ID_RE.fullmatch(candidate):
            provider, video_id = 'youtube', candidate
    elif host in ('youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtube-nocookie.com', 'www.youtube-nocookie.com'):
        if parsed.path.startswith('/watch'):
            candidate = (qs.get('v') or [''])[0]
        elif parsed.path.startswith(('/embed/', '/shorts/', '/live/')):
            candidate = parsed.path.strip('/').split('/')[1] if len(parsed.path.strip('/').split('/')) > 1 else ''
        else:
            candidate = ''
        if _YT_ID_RE.fullmatch(candidate):
            provider, video_id = 'youtube', candidate
    elif host in ('vimeo.com', 'www.vimeo.com', 'player.vimeo.com'):
        segments = [seg for seg in parsed.path.strip('/').split('/') if seg]
        candidate = segments[-1] if segments else ''
        if _VIMEO_ID_RE.fullmatch(candidate):
            provider, video_id = 'vimeo', candidate

    if not provider or not video_id:
        raise ElearningError('Unsupported video URL. Paste a valid YouTube or Vimeo link.', 400)

    if provider == 'youtube':
        embed_url = f'https://www.youtube-nocookie.com/embed/{video_id}'
    else:
        embed_url = f'https://player.vimeo.com/video/{video_id}'
    return {'provider': provider, 'videoId': video_id, 'embedUrl': embed_url, 'startSeconds': start_hint}


_SVG_NS = '{http://www.w3.org/2000/svg}'
_SVG_TAGS = set(
    'svg g path circle ellipse rect line polyline polygon text tspan defs linearGradient '
    'radialGradient stop clipPath mask title desc animate animateTransform'.split()
)
_SVG_ATTRS = set(
    'id viewBox preserveAspectRatio x y x1 y1 x2 y2 cx cy r rx ry d points width height '
    'fill fill-opacity fill-rule stroke stroke-width stroke-linejoin stroke-linecap '
    'stroke-dasharray stroke-dashoffset stroke-opacity opacity transform clip-path mask '
    'offset stop-color stop-opacity gradientUnits gradientTransform fx fy '
    'font-family font-size font-weight letter-spacing text-anchor dominant-baseline'.split()
)
_SVG_OFFSET = re.compile(r'[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:em|px|%)?')
_SVG_TEXT_EMPHASIS = {'font-style': ('normal', 'italic'), 'text-decoration': ('none', 'underline')}
_SAFE_SVG_FONT_RE = re.compile(r'^[A-Za-z0-9 ,\'"-]+$')
_ANIM_ATTRS = {'attributeName', 'type', 'from', 'to', 'values', 'dur', 'repeatCount', 'keyTimes', 'calcMode', 'keySplines'}
_ANIM_TARGETS = {'opacity', 'fill-opacity', 'stroke-opacity', 'stroke-dashoffset', 'transform',
                 'r', 'rx', 'ry', 'cx', 'cy', 'x', 'y'}
_SPLINE_NUMBER = re.compile(r'[+-]?(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?')
# The longest drawing code a course or the drawings library keeps, counted after cleaning.
MAX_SVG_CHARS = 45000


def course_unavailable(course) -> bool:
    """Missing, being removed, still being copied, or in the trash."""
    return not course or bool(course.get('deleted') or course.get('copying') or course.get('trashedAt'))


def _valid_key_splines(value):
    # Each time interval has two control points, with both coordinates in the unit square.
    for curve in value.strip().removesuffix(';').split(';'):
        parts = re.split(r'\s*,\s*|\s+', curve.strip())
        if len(parts) != 4 or not all(_SPLINE_NUMBER.fullmatch(p) and 0 <= float(p) <= 1 for p in parts):
            return False
    return True


def _drawing_attribute(tag, name, value, academy):
    if tag in ('animate', 'animateTransform'):
        if name == 'calcMode':
            return value in ('linear', 'discrete', 'paced', 'spline')
        if name == 'keySplines':
            return _valid_key_splines(value)
        return name in _ANIM_ATTRS
    if name in _SVG_TEXT_EMPHASIS:
        return academy and tag in ('text', 'tspan') and value in _SVG_TEXT_EMPHASIS[name]
    if name in ('dx', 'dy'):
        return academy and tag in ('text', 'tspan') and _SVG_OFFSET.fullmatch(value)
    return name in _SVG_ATTRS


def sanitize_svg_markup(raw: object, *, academy=False) -> str:
    """Rebuild standalone drawing elements and numeric animation tracks.

    The limit applies to the cleaned code, which is what a course stores. Cleaning can add a few
    characters, so pasted code may be somewhat longer, and stored code is never cut when it is read."""
    if isinstance(raw, str) and raw in _stored_drawings.get():
        return raw
    text = _LONE_SURROGATE_RE.sub('', ('' if raw is None else str(raw)).replace('\r\n', '\n').replace('\r', '\n')).strip()
    if len(text) > 2 * MAX_SVG_CHARS:
        policy = _size_policy.get()
        if policy == 'write':
            raise CourseSizeLimit(f'This drawing has {len(text)} characters. A drawing can have at most {MAX_SVG_CHARS}.', 400,
                                  limit=MAX_SVG_CHARS, length=len(text), source=raw, kind='drawing')
        if policy == 'read':
            return ''
    if not text or '<!' in text:
        return ''
    try:
        source = ET.fromstring(text)
    except (ET.ParseError, ValueError):
        return ''
    if source.tag.removeprefix(_SVG_NS) != 'svg':
        return ''

    def drawing(node, depth):
        tag = node.tag.removeprefix(_SVG_NS)
        if depth > 32 or tag not in _SVG_TAGS:
            return None
        if tag in ('animate', 'animateTransform'):
            if node.get('attributeName') not in _ANIM_TARGETS:
                return None
        clean = ET.Element(tag)
        for name, value in node.attrib.items():
            if not _drawing_attribute(tag, name, value, academy):
                continue
            if name == 'font-family' and not _SAFE_SVG_FONT_RE.fullmatch(value):
                continue
            # Paint servers are confined to fragment references in this drawing.
            if any(c in value for c in '()') and name in ('fill', 'stroke', 'clip-path', 'mask'):
                if not re.fullmatch(r'(?:url\(#[a-zA-Z_][\w.-]*\)|rgba?\([\d .,/%]+\))', value):
                    continue
            clean.set(name, value)
        clean.text = node.text
        for child in node:
            safe_child = drawing(child, depth + 1)
            if safe_child is not None:
                safe_child.tail = child.tail
                clean.append(safe_child)
        return clean

    root = drawing(source, 0)
    root.set('xmlns', _SVG_NS[1:-1])
    clean = ET.tostring(root, encoding='unicode')
    if len(clean) > MAX_SVG_CHARS and _size_policy.get() == 'write':
        raise CourseSizeLimit(f'This drawing has {len(clean)} characters. A drawing can have at most {MAX_SVG_CHARS}.', 400,
                              limit=MAX_SVG_CHARS, length=len(clean), source=raw, kind='drawing')
    return clean


HEX_COLOUR_RE = re.compile(r'^#[0-9a-fA-F]{6}$')
BALANCE_COLOURS = ('loadText', 'loadPan', 'resourceText', 'resourcePan')
# The colour a balance item keeps. Coral and general stay as they are; they count in the group Overige.
FACTOR_DOMAINS = (*VALID_DOMAINS, 'other')
# What a balance item asks and what scores 1 and 5 mean, with the most characters each keeps.
FACTOR_TEXTS = {'question': 200, 'lowLabel': 80, 'highLabel': 80}
# The short code of an Instagram post, as in instagram.com/p/<code>.
INSTAGRAM_POST_RE = re.compile(r'^[A-Za-z0-9_-]{5,64}$')
# The title of that post, copied from the list of posts, so learner pages need not load the list.
POST_TITLE_LIMIT = 80
# How people fill in a balance: a score from 1 to 5 per item (the default), or the classic chips with three levels.
BALANCE_SCALE_STYLES = ('scores', 'classic')


def safe_external_url(raw: object) -> str:
    url = safe_text(raw, 600).strip()
    if not url:
        return ''
    doi_match = _DOI_RE.fullmatch(url)
    if doi_match:
        return 'https://doi.org/' + doi_match.group(1)
    parsed = _parsed_url(url)
    if parsed is None or parsed.scheme not in ('http', 'https') or not parsed.hostname:
        return ''
    return url


def safe_media_ref(raw: object) -> dict:
    """Validate an image/audio reference: uploaded assetId, built-in xPED static path, or empty."""
    if not isinstance(raw, dict):
        return {'kind': 'none', 'assetId': '', 'staticPath': ''}
    kind = str(raw.get('kind') or 'none').strip()
    if kind == 'asset':
        aid = str(raw.get('assetId') or '').strip()
        if aid and _ID_RE.fullmatch(aid):
            return {'kind': 'asset', 'assetId': aid, 'staticPath': ''}
    elif kind == 'xped':
        sp = str(raw.get('staticPath') or '').strip()
        if _SAFE_XPED_ASSET_RE.fullmatch(sp):
            return {'kind': 'xped', 'assetId': '', 'staticPath': sp}
    return {'kind': 'none', 'assetId': '', 'staticPath': ''}


def _normalize_media_overrides(raw: object, kind: str = 'image') -> dict:
    overrides: dict = {}
    if not isinstance(raw, dict):
        return overrides
    for lang in SUPPORTED_LANGUAGES:
        val = raw.get(lang)
        if not val:
            continue
        if kind == 'video' and isinstance(val, str) and val.strip():
            parsed = parse_video_url(val)
            overrides[lang] = {'url': val.strip(), **parsed}
        elif kind == 'video' and isinstance(val, dict) and (url := safe_text(val.get('url')).strip()):
            overrides[lang] = {'url': url, **parse_video_url(url)}
        elif kind in ('image', 'audio') and isinstance(val, dict):
            ref = safe_media_ref(val)
            if ref['kind'] != 'none':
                overrides[lang] = ref
    return overrides


def _library_id(value: object) -> str:
    library_id = str(value or '').strip()
    return library_id if _ID_RE.fullmatch(library_id) else ''


def _drawing_origin(raw: dict, *, academy: bool) -> dict:
    """Keep the original's revision with the slide, also when the course language changes."""
    origin = {}
    if library_id := _library_id(raw.get('libraryId')):
        origin['libraryId'] = library_id
        stamp = raw.get('libraryUpdatedAt')
        if academy and type(stamp) in (float, int) and 0 <= stamp < 1e15:
            origin['libraryUpdatedAt'] = stamp
    return origin


def normalize_drawing_version(raw: object, *, academy=False) -> dict:
    """A slide's drawing for one language: its wide code, an upright code and the library drawing it came from."""
    if not isinstance(raw, dict):
        return {}
    wide = sanitize_svg_markup(raw.get('svgMarkup', ''), academy=academy)
    if not wide:
        return {}
    return {'svgMarkup': wide, 'svgMarkupMobile': sanitize_svg_markup(raw.get('svgMarkupMobile', ''), academy=academy),
            **_drawing_origin(raw, academy=academy)}


# English course text is archived: no drawings for it.
_DRAWING_LANGUAGES = tuple(lang for lang in SUPPORTED_LANGUAGES if lang != 'en')


def _normalize_drawing_overrides(raw: object, default_lang: str, *, academy) -> dict:
    """The drawings a slide shows in particular languages instead of its own drawing. Older slides have none.

    Also for a language the course does not offer now: it comes back when the language is offered again, as its texts
    do, and learners never get a language that is not offered. The course's own language shows the slide's drawing."""
    if not isinstance(raw, dict):
        return {}
    return {lang: version for lang in _DRAWING_LANGUAGES if lang != default_lang
            and (version := normalize_drawing_version(raw.get(lang), academy=academy))}


def _drawing_language_before(default_lang: str) -> str:
    """The language of a slide's drawing before the course's own language changed."""
    candidates = (_previous_language.get(), *_other_languages.get(), *_DRAWING_LANGUAGES)
    return next(lang for lang in candidates if lang in _DRAWING_LANGUAGES and lang != default_lang)


def _switch_drawing_language(norm_data: dict, raw: object, default_lang: str, *, academy) -> None:
    """A slide with a drawing for the course's own language, after that language changed: that drawing becomes the
    slide's drawing, and the drawing before stays as the one for its own language. Nothing is lost, and saving the
    same course again changes nothing more."""
    own = normalize_drawing_version(raw.get(default_lang), academy=academy) if isinstance(raw, dict) else {}
    if not own:
        return
    overrides = norm_data.setdefault('drawingOverrides', {})
    before = _drawing_language_before(default_lang)
    if norm_data['svgMarkup'] and before not in overrides:
        overrides[before] = {'svgMarkup': norm_data['svgMarkup'], 'svgMarkupMobile': norm_data['svgMarkupMobile'],
                             **_drawing_origin(norm_data, academy=academy)}
    norm_data.pop('libraryId', None)
    norm_data.pop('libraryUpdatedAt', None)
    norm_data.update(own)
    if not overrides:
        norm_data.pop('drawingOverrides')


def _object_entries(raw: object) -> list[dict]:
    return [entry for entry in raw if isinstance(entry, dict)] if isinstance(raw, list) else []


def _normalize_option_list(raw: object, default_lang: str, max_items: int = MAX_OPTIONS) -> list[dict]:
    items = raw if isinstance(raw, list) else []
    result = []
    seen = set()
    for entry in _bounded_items(items, max_items, 'items per block'):
        if not isinstance(entry, dict):
            continue
        oid = str(entry.get('id') or '').strip()
        if not _ID_RE.fullmatch(oid) or oid in seen:
            oid = new_id('opt')
        seen.add(oid)
        item = {
            'id': oid,
            'label': normalize_localized(entry.get('label'), 400, default_lang),
        }
        if 'isCorrect' in entry:
            item['isCorrect'] = bool(entry.get('isCorrect'))
        if 'feedback' in entry:
            item['feedback'] = normalize_localized(entry.get('feedback'), 1200, default_lang)
        if 'category' in entry:
            cat = str(entry.get('category') or '').strip()
            if cat in ('load', 'resource', 'bio', 'psycho', 'social'):
                item['category'] = cat
        if 'domain' in entry:
            dom = str(entry.get('domain') or '').strip()
            if dom in VALID_DOMAINS:
                item['domain'] = dom
        if 'weight' in entry:
            item['weight'] = max(1, min(5, _authored_int(entry.get('weight', 1), 1)))
        if 'x' in entry and 'y' in entry:
            try:
                item['x'] = round(min(100.0, max(0.0, float(entry['x']))), 2)
                item['y'] = round(min(100.0, max(0.0, float(entry['y']))), 2)
            except (TypeError, ValueError, OverflowError):
                item['x'], item['y'] = 50.0, 50.0
        if 'detail' in entry:
            item['detail'] = normalize_localized(entry.get('detail'), 1500, default_lang)
        if 'color' in entry:
            col = str(entry.get('color') or '').strip()
            if _HEX_COLOR_RE.fullmatch(col):
                item['color'] = col.upper()
        result.append(item)
    return result


def _has_text(localized: dict) -> bool:
    return any(str(localized.get(lang) or '').strip() for lang in SUPPORTED_LANGUAGES)


def _normalize_factors(raw: object, default_lang: str) -> list[dict]:
    """The items of a balance. Each has a side; an old bio, psycho or social side becomes Belasting, as learners saw it.
    A colour is kept as it was stored, and an item without one gets general, the grey learners saw. Coral, general and
    other count in the group Overige when the scale is drawn (`balance.group_of`). A weight stays stored but no longer
    counts."""
    entries = [entry for entry in (raw if isinstance(raw, list) else []) if isinstance(entry, dict)]
    factors = _normalize_option_list(entries, default_lang, MAX_FACTORS)
    for factor, entry in zip(factors, entries):
        factor['category'] = side_of(entry.get('category'))
        factor['domain'] = entry['domain'] if entry.get('domain') in (*_course_domains.get(), 'other') else 'general'
        for key, limit in FACTOR_TEXTS.items():
            text = normalize_localized(entry.get(key), limit, default_lang)
            if _has_text(text):
                factor[key] = text
        post = entry.get('post').strip() if isinstance(entry.get('post'), str) else ''
        if INSTAGRAM_POST_RE.fullmatch(post):
            factor['post'] = post
            title = normalize_localized(entry.get('postTitle'), POST_TITLE_LIMIT, default_lang)
            if _has_text(title):
                factor['postTitle'] = title
        # People no longer see a hidden factor; earlier answers about it still count.
        if entry.get('hidden'):
            factor['hidden'] = True
    return factors


def _balance_other_colour(data: dict) -> str:
    """The colour of the group Overige. A balance from before the group keeps the grey of its general items
    when all its Overige items were general; otherwise Overige is coral."""
    if data.get('otherColor') in _course_domains.get():
        return data['otherColor']
    factors = [entry for entry in data.get('factors') or [] if isinstance(entry, dict)] if isinstance(data.get('factors'), list) else []
    # A factor without a colour was drawn in the general grey.
    custom = [domain for domain in _course_domains.get() if domain not in VALID_DOMAINS]
    earlier = [entry.get('domain') if entry.get('domain') in FACTOR_DOMAINS else 'general'
               for entry in factors if entry.get('domain') not in custom]
    other = [domain for domain in earlier if group_of(domain) == 'other']
    return 'general' if other and all(domain == 'general' for domain in other) else 'coral'


TAKEAWAY_TITLES = ('course', 'points', 'balance', 'plan', 'plans', 'help', 'answers')


def _normalize_takeaway(raw: dict, default_lang: str) -> dict:
    """What people take home: points to remember and where to find help. Nothing is filled in for the author."""
    points = _normalize_option_list(raw.get('points'), default_lang, 3)
    entries = [entry for entry in raw.get('help') or [] if isinstance(entry, dict)] if isinstance(raw.get('help'), list) else []
    helpers = _normalize_option_list(entries, default_lang, 4)
    for helper, entry in zip(helpers, entries):
        helper['detail'] = normalize_localized(entry.get('detail'), 300, default_lang)
        helper['contact'] = _single_text(entry.get('contact', ''), 160, default_lang).strip()
    titles = raw.get('titles') if isinstance(raw.get('titles'), dict) else {}
    return {'points': points, 'help': helpers, 'note': normalize_localized(raw.get('note'), 300, default_lang),
            'titles': {key: normalize_localized(titles[key], 80, default_lang) for key in TAKEAWAY_TITLES if key in titles}}


def _normalize_pictures(raw: object, default_lang: str, *, academy) -> list[dict]:
    """Choices or cards that each show one picture: an image or a drawing, never both."""
    entries = [entry for entry in (raw if isinstance(raw, list) else []) if isinstance(entry, dict)]
    options = _normalize_option_list(entries, default_lang, MAX_PICTURES)
    for option, entry in zip(options, entries):
        option['detail'] = normalize_localized(entry.get('detail'), 300, default_lang)
        option['alt'] = normalize_localized(entry.get('alt'), 400, default_lang)
        option['media'] = safe_media_ref(entry.get('media'))
        option['svgMarkup'] = sanitize_svg_markup(entry.get('svgMarkup', ''), academy=academy) if option['media']['kind'] == 'none' else ''
    return options


def _normalize_profile(data: dict, default_lang: str) -> dict:
    """Questions about someone's background, answered with buttons only, so nobody can type a name."""
    questions = _normalize_option_list(data.get('questions'), default_lang, MAX_PROFILE_QUESTIONS)
    raw_questions = _object_entries(data.get('questions'))
    for question, entry in zip(questions, raw_questions):
        question['multiple'] = bool(entry.get('multiple', False))
    renamed = {str(entry.get('id') or ''): question['id'] for question, entry in zip(questions, raw_questions)}
    raw_options = [entry for entry in _object_entries(data.get('options')) if str(entry.get('question') or '') in renamed]
    options = _normalize_option_list(raw_options, default_lang, MAX_PROFILE_QUESTIONS * 12)
    for option, entry in zip(options, raw_options):
        option['question'] = renamed[str(entry.get('question') or '')]
        # A choice that people already picked keeps its name in the results after it was removed.
        if entry.get('retired'):
            option['retired'] = True
    return {'questions': questions, 'options': options}


def _normalize_table(data: dict, default_lang: str) -> dict:
    columns = _normalize_option_list(data.get('columns'), default_lang, 5)
    raw_rows = _object_entries(data.get('rows'))
    rows = _normalize_option_list(raw_rows, default_lang, 10)
    for row, entry in zip(rows, raw_rows):
        values = entry.get('values') if isinstance(entry.get('values'), list) else []
        row['values'] = [_single_text(value, 40, default_lang).strip() for value in (values + [''] * len(columns))[:len(columns)]]
        # A cell's emphasis follows its column through moves and removals.
        formats = entry.get('_format')
        if isinstance(formats, dict):
            for col, value in zip(columns, row['values']):
                key = 'cell-' + col['id']
                if spans := _format_spans(value, formats.get(key)):
                    row.setdefault('_format', {})[key] = spans
    return {'columns': columns, 'rows': rows}


def sync_checkups(modules: list[dict], *, choices_only=False) -> None:
    """A check-up repeats the earlier choices. A translation leaves the stored links and settings alone."""
    earlier = {}
    for module in modules:
        for step in module.get('steps', []):
            for block in step.get('blocks', []):
                if block.get('type') != 'image_choice':
                    continue
                block_id = _structure_id(block)
                data = block.get('data') or {}
                first = earlier.get(str(data.get('checkupOf') or ''))
                if first:
                    data['options'] = deepcopy(first['data']['options'])
                    if not choices_only:
                        block['settings']['allowMultiple'] = first['settings']['allowMultiple']
                elif block_id and 'options' in data:
                    if not choices_only:
                        data['checkupOf'] = ''
                    earlier[block_id] = block


def normalize_motion(raw: object) -> dict:
    """Keep only explicit playback choices. A drawing can supply its own timing and repetition."""
    if not isinstance(raw, dict):
        return {}
    motion = {}
    if raw.get('trigger') in ('entry', 'click', 'off'):
        motion['trigger'] = raw['trigger']
    if isinstance(raw.get('loop'), bool):
        motion['loop'] = raw['loop']
    for key, minimum in (('duration', 0.2), ('delay', 0)):
        value = raw.get(key)
        if type(value) is int or (type(value) is float and math.isfinite(value)):
            motion[key] = round(min(60, max(minimum, value)), 2)
    return motion


def normalize_block(raw: object, default_lang: str = 'nl', academy=False) -> dict:
    if not isinstance(raw, dict):
        raise ElearningError('Each block must be an object.', 400)
    btype = str(raw.get('type') or '').strip()
    if btype not in VALID_BLOCK_TYPES:
        raise ElearningError(f'Unsupported block type: {btype}', 400)
    bid = str(raw.get('id') or '').strip()
    if not _ID_RE.fullmatch(bid):
        bid = new_id('blk')
    data = raw.get('data') if isinstance(raw.get('data'), dict) else {}
    settings = raw.get('settings') if isinstance(raw.get('settings'), dict) else {}

    norm_settings = {
        'required': bool(settings.get('required', False)),
        'showPeerResults': bool(settings.get('showPeerResults', False)),
        'allowMultiple': bool(settings.get('allowMultiple', False)),
        'saveToSummary': bool(settings.get('saveToSummary', btype in ('reflection', 'balance_scale', 'mini_plan'))),
        'revealAfterAnswer': bool(settings.get('revealAfterAnswer', False)),
    }

    text_styles = settings.get('textStyles')
    if isinstance(text_styles, dict):
        supported_fields = ('title', 'heading', 'body', 'description', 'sideHeading', 'sideBody',
                            'question', 'subtitle', 'statement', 'prompt', 'intro', 'caption', 'quote')
        styles = {key: text_styles[key] for key in supported_fields
                  if text_styles.get(key) in ('p', 'h2', 'h3')}
        if styles:
            norm_settings['textStyles'] = styles

    norm_data: dict = {}
    if btype == 'richtext':
        norm_data = {
            'heading': normalize_localized(data.get('heading'), 300, default_lang),
            'body': normalize_localized(data.get('body'), 8000, default_lang),
        }
    elif btype == 'video':
        url = safe_text(data.get('url', ''), 500).strip()
        parsed = parse_video_url(url) if url else {'provider': '', 'videoId': '', 'embedUrl': '', 'startSeconds': None}
        start_s = parse_timestamp_seconds(data.get('startSeconds'))
        if start_s is None:
            start_s = parsed['startSeconds']
        end_s = parse_timestamp_seconds(data.get('endSeconds'))
        if start_s is not None and end_s is not None and end_s <= start_s:
            end_s = None
        norm_data = {
            'title': normalize_localized(data.get('title'), 300, default_lang),
            'url': url,
            'provider': parsed['provider'],
            'videoId': parsed['videoId'],
            'embedUrl': parsed['embedUrl'],
            'startSeconds': start_s,
            'endSeconds': end_s,
            'caption': normalize_localized(data.get('caption'), 600, default_lang),
            'transcript': normalize_localized(data.get('transcript'), 6000, default_lang),
            'mediaOverrides': _normalize_media_overrides(data.get('mediaOverrides'), 'video'),
        }
    elif btype == 'image':
        layout = str(data.get('layout') or 'full').strip()
        if layout not in VALID_IMAGE_LAYOUTS:
            layout = 'full'
        align = str(data.get('align') or 'center').strip()
        if align not in VALID_IMAGE_ALIGNS:
            align = 'center'
        try:
            focal_x = round(min(100.0, max(0.0, float(data.get('focalX', 50)))), 1)
            focal_y = round(min(100.0, max(0.0, float(data.get('focalY', 50)))), 1)
        except (TypeError, ValueError, OverflowError):
            focal_x, focal_y = 50.0, 50.0
        try:
            pos_x = round(min(96.0, max(4.0, float(data.get('posX', 50)))), 1)
            pos_y = round(min(94.0, max(6.0, float(data.get('posY', 50)))), 1)
            width_pct = round(min(95.0, max(15.0, float(data.get('widthPct', 38)))), 1)
        except (TypeError, ValueError, OverflowError):
            pos_x, pos_y, width_pct = 50.0, 50.0, 38.0
        norm_data = {
            'media': safe_media_ref(data.get('media')),
            'layout': layout,
            'align': align,
            'focalX': focal_x,
            'focalY': focal_y,
            'posX': pos_x,
            'posY': pos_y,
            'widthPct': width_pct,
            'alt': normalize_localized(data.get('alt'), 400, default_lang),
            'caption': normalize_localized(data.get('caption'), 600, default_lang),
            'sideHeading': normalize_localized(data.get('sideHeading'), 300, default_lang),
            'sideBody': normalize_localized(data.get('sideBody'), 3000, default_lang),
            'sideTextBelow': bool(data.get('sideTextBelow', False)),
            'crop': bool(data.get('crop', False)),
            **({'cropRatio': data['cropRatio']} if data.get('cropRatio') in VALID_CROP_RATIOS else {}),
            **({'cropZoom': min(300, max(100, data['cropZoom']))} if type(data.get('cropZoom')) is int else {}),
            **({'decorative': True} if data.get('decorative') is True else {}),
            'mediaOverrides': _normalize_media_overrides(data.get('mediaOverrides'), 'image'),
        }
    elif btype == 'audio':
        norm_data = {
            'title': normalize_localized(data.get('title'), 300, default_lang),
            'description': normalize_localized(data.get('description'), 1000, default_lang),
            'media': safe_media_ref(data.get('media')),
            'transcript': normalize_localized(data.get('transcript'), 6000, default_lang),
            'mediaOverrides': _normalize_media_overrides(data.get('mediaOverrides'), 'audio'),
        }
    elif btype == 'callout':
        tone = str(data.get('tone') or 'tip').strip()
        if tone not in VALID_CALLOUT_TONES:
            tone = 'tip'
        norm_data = {
            'tone': tone,
            'title': normalize_localized(data.get('title'), 300, default_lang),
            'body': normalize_localized(data.get('body'), 3000, default_lang),
        }
    elif btype == 'story':
        norm_data = {
            'speakerName': _single_text(data.get('speakerName', ''), 120, default_lang),
            'speakerRole': normalize_localized(data.get('speakerRole'), 200, default_lang),
            'quote': normalize_localized(data.get('quote'), 2500, default_lang),
            'media': safe_media_ref(data.get('media')),
        }
        for key, minimum, maximum, default in (
            ('portraitZoom', 50, 250, 100), ('portraitX', -75, 75, 0), ('portraitY', -75, 75, 0)
        ):
            try:
                norm_data[key] = max(minimum, min(maximum, int(data.get(key, default))))
            except (TypeError, ValueError, OverflowError):
                norm_data[key] = default
    elif btype == 'sources':
        raw_items = data.get('items') if isinstance(data.get('items'), list) else []
        items = []
        for entry in _bounded_items(raw_items, 20, 'references per block'):
            if not isinstance(entry, dict):
                continue
            sid = str(entry.get('id') or '').strip()
            if not _ID_RE.fullmatch(sid):
                sid = new_id('src')
            items.append({
                'id': sid,
                'citation': normalize_localized(entry.get('citation'), 800, default_lang),
                'url': safe_external_url(entry.get('url', '')),
            })
        norm_data = {
            'title': normalize_localized(data.get('title'), 200, default_lang),
            'items': items,
        }
    elif btype == 'stat_highlight':
        tone = str(data.get('tone') or 'bio').strip()
        if tone not in VALID_DOMAINS:
            tone = 'bio'
        try:
            pct = round(min(100.0, max(0.0, float(data.get('percent', 37)))), 1)
        except (TypeError, ValueError, OverflowError):
            pct = 37.0
        norm_data = {
            'value': _single_text(data.get('value', '37%'), 24, default_lang).strip() or '37%',
            'percent': pct,
            'tone': tone,
            'headline': normalize_localized(data.get('headline'), 300, default_lang),
            'caption': normalize_localized(data.get('caption'), 1000, default_lang),
            'sourceLabel': normalize_localized(data.get('sourceLabel'), 200, default_lang),
            'sourceUrl': safe_external_url(data.get('sourceUrl', '')),
        }
    elif btype == 'mcq':
        norm_options = _normalize_option_list(data.get('options'), default_lang, MAX_OPTIONS)
        has_correct = any(bool(opt.get('isCorrect')) for opt in norm_options)
        graded = bool(data['graded']) if 'graded' in data else has_correct
        check_mode = str(data.get('checkMode') or '').strip()
        if check_mode not in VALID_CHECK_MODES:
            check_mode = 'submit' if (norm_settings['allowMultiple'] and graded) else 'immediate'
        norm_data = {
            'question': normalize_localized(data.get('question'), 600, default_lang),
            'subtitle': normalize_localized(data.get('subtitle'), 600, default_lang),
            'options': norm_options,
            'graded': graded,
            'checkMode': check_mode,
            'explanation': normalize_localized(data.get('explanation'), 2000, default_lang),
        }
    elif btype == 'myth_fact':
        answer = 'fact' if str(data.get('correctAnswer') or 'myth').strip().lower() == 'fact' else 'myth'
        norm_data = {
            'statement': normalize_localized(data.get('statement'), 600, default_lang),
            'correctAnswer': answer,
            'explanation': normalize_localized(data.get('explanation'), 2500, default_lang),
            'sourceUrl': safe_external_url(data.get('sourceUrl', '')),
            'sourceLabel': normalize_localized(data.get('sourceLabel'), 200, default_lang),
        }
        # A statement's wording may change. Stored answers, branching and the answer key still use myth/fact.
        if academy and data.get('answerPair') in ('truth', 'custom'):
            norm_data['answerPair'] = data['answerPair']
            if data['answerPair'] == 'custom':
                for key in ('mythLabel', 'factLabel'):
                    norm_data[key] = normalize_localized(data.get(key), 80, default_lang)
    elif btype == 'scale':
        min_v = _authored_int(data.get('min', 0), None)
        max_v = _authored_int(data.get('max', 10), None)
        if min_v is None or max_v is None:
            min_v, max_v = 0, 10
        min_v = max(0, min(min_v, 99))
        max_v = max(min_v + 1, min(max_v, 100))
        norm_data = {
            'question': normalize_localized(data.get('question'), 600, default_lang),
            'min': min_v,
            'max': max_v,
            'minLabel': normalize_localized(data.get('minLabel'), 200, default_lang),
            'maxLabel': normalize_localized(data.get('maxLabel'), 200, default_lang),
            'feedback': normalize_localized(data.get('feedback'), 1500, default_lang),
        }
    elif btype == 'reflection':
        norm_data = {
            'prompt': normalize_localized(data.get('prompt'), 800, default_lang),
            'placeholder': normalize_localized(data.get('placeholder'), 300, default_lang),
            'helperNote': normalize_localized(data.get('helperNote'), 600, default_lang),
        }
    elif btype == 'wordcloud':
        max_words = max(1, min(5, _authored_int(data.get('maxWords', 3), 3)))
        norm_data = {
            'question': normalize_localized(data.get('question'), 600, default_lang),
            'placeholder': normalize_localized(data.get('placeholder'), 200, default_lang),
            'maxWords': max_words,
        }
    elif btype == 'ranking':
        norm_data = {
            'question': normalize_localized(data.get('question'), 600, default_lang),
            'items': _normalize_option_list(data.get('items'), default_lang, 12),
        }
    elif btype == 'hotspot':
        mode = 'quiz' if str(data.get('mode') or 'explore').strip() == 'quiz' else 'explore'
        norm_data = {
            'title': normalize_localized(data.get('title'), 400, default_lang),
            'instruction': normalize_localized(data.get('instruction'), 600, default_lang),
            'mode': mode,
            'media': safe_media_ref(data.get('media')),
            'alt': normalize_localized(data.get('alt'), 400, default_lang),
            'pins': _normalize_option_list(data.get('pins'), default_lang, 12),
        }
    elif btype == 'balance_scale':
        norm_data = {
            'title': normalize_localized(data.get('title'), 400, default_lang),
            'intro': normalize_localized(data.get('intro'), 1000, default_lang),
            'loadLabel': normalize_localized(data.get('loadLabel'), 150, default_lang),
            'resourceLabel': normalize_localized(data.get('resourceLabel'), 150, default_lang),
            'factors': _normalize_factors(data.get('factors'), default_lang),
            'otherColor': _balance_other_colour(data),
            'scaleStyle': data['scaleStyle'] if data.get('scaleStyle') in BALANCE_SCALE_STYLES else 'scores',
            'overloadTip': normalize_localized(data.get('overloadTip'), 1200, default_lang),
            'balancedTip': normalize_localized(data.get('balancedTip'), 1200, default_lang),
            'allowLearnerPersonalize': bool(data.get('allowLearnerPersonalize', True)),
        }
        for key, limit in BALANCE_OWN_TEXTS.items():
            if key in data:
                norm_data[key] = normalize_localized(data[key], limit, default_lang)
        # Colours the author chose for parts of the scale; a part without one keeps the xPED colour.
        raw_colours = data.get('colors') if isinstance(data.get('colors'), dict) else {}
        colours = {key: raw_colours[key].lower() for key in BALANCE_COLOURS
                   if isinstance(raw_colours.get(key), str) and HEX_COLOUR_RE.fullmatch(raw_colours[key])}
        if colours:
            norm_data['colors'] = colours
    elif btype == 'bps_triad':
        norm_data = {
            'title': normalize_localized(data.get('title'), 400, default_lang),
            'intro': normalize_localized(data.get('intro'), 1000, default_lang),
            'bioTitle': normalize_localized(data.get('bioTitle'), 150, default_lang),
            'bioBody': normalize_localized(data.get('bioBody'), 2000, default_lang),
            'psychoTitle': normalize_localized(data.get('psychoTitle'), 150, default_lang),
            'psychoBody': normalize_localized(data.get('psychoBody'), 2000, default_lang),
            'socialTitle': normalize_localized(data.get('socialTitle'), 150, default_lang),
            'socialBody': normalize_localized(data.get('socialBody'), 2000, default_lang),
        }
    elif btype == 'mini_plan':
        max_select = max(1, min(5, _authored_int(data.get('maxSelect', 3), 3)))
        norm_data = {
            'title': normalize_localized(data.get('title'), 400, default_lang),
            'intro': normalize_localized(data.get('intro'), 1000, default_lang),
            'suggestions': _normalize_option_list(data.get('suggestions'), default_lang, 15),
            'allowCustom': bool(data.get('allowCustom', True)),
            'maxSelect': max_select,
        }
        if academy and data.get('planVersion') == 2:
            action_ids = {item['id'] for item in norm_data['suggestions']}
            questions, seen = [], set()
            raw_questions = data.get('followUps')
            if isinstance(raw_questions, list):
                for question in _bounded_items(raw_questions, 64, 'follow-up questions per plan'):
                    if not isinstance(question, dict):
                        continue
                    action = question.get('actionId', '')
                    # A deleted action's questions must not become shared questions.
                    if not isinstance(action, str) or (action and action not in action_ids):
                        continue
                    qid = str(question.get('id') or '').strip()
                    if not _ID_RE.fullmatch(qid) or qid in seen:
                        qid = new_id('q')
                    seen.add(qid)
                    questions.append({'id': qid, 'actionId': action,
                                      'label': normalize_localized(question.get('label'), 400, default_lang)})
            norm_data.update(planVersion=2, followUpEnabled=bool(data.get('followUpEnabled', True)), followUps=questions)
    elif btype in ('image_choice', 'image_cards'):
        norm_data = {
            'question' if btype == 'image_choice' else 'title': normalize_localized(
                data.get('question' if btype == 'image_choice' else 'title'), 600, default_lang),
            'options': _normalize_pictures(data.get('options'), default_lang, academy=academy),
        }
        if btype == 'image_choice':
            checkup = str(data.get('checkupOf') or '').strip()
            norm_data.update(
                subtitle=normalize_localized(data.get('subtitle'), 300, default_lang),
                graded=bool(data.get('graded', False)),
                explanation=normalize_localized(data.get('explanation'), 2000, default_lang),
                checkupOf=checkup if _ID_RE.fullmatch(checkup) else '',
            )
    elif btype == 'profile_form':
        norm_data = {
            'title': normalize_localized(data.get('title'), 400, default_lang),
            'intro': normalize_localized(data.get('intro'), 1000, default_lang),
            'media': safe_media_ref(data.get('media')),
            'alt': normalize_localized(data.get('alt'), 400, default_lang),
            **_normalize_profile(data, default_lang),
        }
    elif btype == 'data_table':
        norm_data = {
            'title': normalize_localized(data.get('title'), 400, default_lang),
            'caption': normalize_localized(data.get('caption'), 600, default_lang),
            'bars': bool(data.get('bars', True)),
            'sourceLabel': normalize_localized(data.get('sourceLabel'), 400, default_lang),
            'sourceUrl': safe_external_url(data.get('sourceUrl', '')),
            **_normalize_table(data, default_lang),
        }
    elif btype == 'statement_flip':
        # Each item is a pair: its label is the negative statement, its detail the positive one behind it.
        pairs = [{**entry, 'detail': entry.get('detail')} if isinstance(entry, dict) else entry
                 for entry in (data.get('items') if isinstance(data.get('items'), list) else [])]
        norm_data = {
            'instruction': normalize_localized(data.get('instruction'), 300, default_lang),
            'negativeTitle': normalize_localized(data.get('negativeTitle'), 200, default_lang),
            'positiveTitle': normalize_localized(data.get('positiveTitle'), 200, default_lang),
            'items': [{key: item[key] for key in ('id', 'label', 'detail')}
                      for item in _normalize_option_list(pairs, default_lang, MAX_STATEMENTS)],
        }
    elif btype == 'custom_visual':
        height_mode = str(data.get('height') or 'medium').strip()
        if height_mode not in ('compact', 'medium', 'tall'):
            height_mode = 'medium'
        preset_anim = str(data.get('preset') or 'placeholder').strip()
        if preset_anim not in ('placeholder', 'alarm-dial', 'breathing-circle', 'custom-svg', 'percentage'):
            preset_anim = 'placeholder'
        norm_data = {
            'title': normalize_localized(data.get('title'), 300, default_lang),
            'caption': normalize_localized(data.get('caption'), 600, default_lang),
            'alt': normalize_localized(data.get('alt'), 400, default_lang),
            'agentBrief': _single_text(data.get('agentBrief', ''), 2500, default_lang),
            'slotId': safe_text(data.get('slotId', ''), 80),
            'height': height_mode,
            'preset': preset_anim,
            'svgMarkup': sanitize_svg_markup(data.get('svgMarkup', ''), academy=academy),
            # An upright version for phones, where a wide drawing is too small to read.
            'svgMarkupMobile': sanitize_svg_markup(data.get('svgMarkupMobile', ''), academy=academy),
        }
        # The drawing in the shared library this copy came from, so the editor can say so.
        norm_data.update(_drawing_origin(data, academy=academy))
        # A drawing of its own for a language, for example one with German words for German learners.
        if overrides := _normalize_drawing_overrides(data.get('drawingOverrides'), default_lang, academy=academy):
            norm_data['drawingOverrides'] = overrides
        _switch_drawing_language(norm_data, data.get('drawingOverrides'), default_lang, academy=academy)
        if preset_anim == 'percentage':
            try:
                percentage = float(data.get('percentage', 50))
            except (TypeError, ValueError, OverflowError):
                percentage = 50
            norm_data['percentage'] = round(min(100, max(0, percentage)), 2) if math.isfinite(percentage) else 50
            norm_data['citation'] = normalize_localized(data.get('citation'), 600, default_lang)
            norm_data['sourceUrl'] = safe_external_url(data.get('sourceUrl', ''))

    shared = {'story': 'speakerName', 'stat_highlight': 'value'}.get(btype)
    if academy and shared and isinstance(data.get('_format'), dict):
        if spans := _format_spans(norm_data[shared], data['_format'].get(shared)):
            norm_data['_format'] = {shared: spans}
    if academy and btype in ('stat_highlight', 'custom_visual'):
        if motion := normalize_motion(data.get('motion')):
            norm_data['motion'] = motion
    return {'id': bid, 'type': btype, 'data': norm_data, 'settings': norm_settings}


def slide_options(step: dict) -> dict:
    """The step's beamer options that differ from the defaults."""
    return {key: step[key] for key, choices in SLIDE_OPTIONS.items() if step.get(key) in choices}


def validated_estimate(minutes: object) -> int:
    if isinstance(minutes, bool) or not isinstance(minutes, int) or not 1 <= minutes <= 120:
        raise ElearningError('Choose an estimated time between 1 and 120 minutes.', 400)
    return minutes


def normalize_step(raw: object, default_lang: str = 'nl', academy=False) -> dict:
    if not isinstance(raw, dict):
        raise ElearningError('Each step must be an object.', 400)
    sid = str(raw.get('id') or '').strip()
    if not _ID_RE.fullmatch(sid):
        sid = new_id('stp')
    layout = str(raw.get('layout') or 'focused').strip()
    if layout not in VALID_STEP_LAYOUTS:
        layout = 'focused'
    status = str(raw.get('status') or 'draft').strip()
    if status not in VALID_STATUSES:
        status = 'draft'
    raw_blocks = raw.get('blocks') if isinstance(raw.get('blocks'), list) else []
    _apply_size_limit(raw_blocks, MAX_BLOCKS_PER_STEP, f'A step can hold at most {MAX_BLOCKS_PER_STEP} blocks.',
                      truncate_on_read=False)
    blocks = [_within(['blocks', index], b, (), normalize_block, b, default_lang, academy) for index, b in enumerate(raw_blocks)]

    raw_branching = raw.get('branching') if isinstance(raw.get('branching'), list) else []
    branching = []
    for rule in _bounded_items(raw_branching, 10, 'branching rules per step'):
        # An answer that is no text or number would be read as empty, and empty counts as 0 in a comparison.
        if not isinstance(rule, dict) or isinstance(rule.get('value'), (list, dict)):
            continue
        block_id = str(rule.get('blockId') or '').strip()
        target_step_id = str(rule.get('targetStepId') or '').strip()
        operator = str(rule.get('operator') or 'equals').strip()
        if operator not in ('equals', 'lte', 'gte'):
            operator = 'equals'
        if _ID_RE.fullmatch(block_id) and _ID_RE.fullmatch(target_step_id):
            branching.append({
                'blockId': block_id,
                'operator': operator,
                'value': safe_text(rule.get('value', ''), 120),
                'targetStepId': target_step_id,
            })

    step_doc = {
        'id': sid,
        'title': normalize_localized(raw.get('title'), 300, default_lang),
        'layout': layout,
        'status': status,
        'authorNotes': _single_text(raw.get('authorNotes', ''), 4000, default_lang),
        'blocks': blocks,
        'branching': branching,
    }
    # Step targets are optional and independent of the station's estimate. Keep them through mode changes.
    if academy and raw.get('estimatedMinutes') is not None:
        step_doc['estimatedMinutes'] = validated_estimate(raw['estimatedMinutes'])
    # Speaker notes per language. A plain text, as older courses store it, is in the course's language.
    notes = normalize_localized(raw.get('presenterNotes'), 4000, default_lang)
    if any(str(notes.get(lang) or '').strip() for lang in SUPPORTED_LANGUAGES):
        step_doc['presenterNotes'] = notes
    # What a phone says during this slide; without it the phone shows the first sentences of the step.
    phone_text = normalize_localized(raw.get('phoneText'), 600, default_lang)
    if any(str(phone_text.get(lang) or '').strip() for lang in SUPPORTED_LANGUAGES):
        step_doc['phoneText'] = phone_text
    raw_slide_layout = str(raw.get('slideLayout') or '').strip()
    if raw_slide_layout in VALID_SLIDE_LAYOUTS and raw_slide_layout != 'standard':
        step_doc['slideLayout'] = raw_slide_layout
    step_doc.update(slide_options(raw))
    raw_domain = str(raw.get('domain') or '').strip()
    if raw_domain in _course_domains.get():
        step_doc['domain'] = raw_domain
    return step_doc


def normalize_module(raw: object, default_lang: str = 'nl', academy=False) -> dict:
    if not isinstance(raw, dict):
        raise ElearningError('Each module must be an object.', 400)
    mid = str(raw.get('id') or '').strip()
    if not _ID_RE.fullmatch(mid):
        mid = new_id('mod')
    domain = str(raw.get('domain') or 'general').strip()
    if domain not in _course_domains.get():
        domain = 'general'
    status = str(raw.get('status') or 'empty').strip()
    if status not in VALID_STATUSES:
        status = 'empty'
    minutes = max(1, min(120, _authored_int(raw.get('estimatedMinutes', 5), 5)))
    raw_steps = raw.get('steps') if isinstance(raw.get('steps'), list) else []
    _apply_size_limit(raw_steps, MAX_STEPS_PER_MODULE, f'A module can hold at most {MAX_STEPS_PER_MODULE} steps.',
                      truncate_on_read=False)
    steps = [_within(['steps', index], s, ('blocks',), normalize_step, s, default_lang, academy)
             for index, s in enumerate(raw_steps)]
    return {
        'id': mid,
        'title': normalize_localized(raw.get('title'), 300, default_lang),
        'subtitle': normalize_localized(raw.get('subtitle'), 500, default_lang),
        'domain': domain,
        'estimatedMinutes': minutes,
        'status': status,
        'visibleToLearners': bool(raw.get('visibleToLearners', True)),
        'milestoneMessage': normalize_localized(raw.get('milestoneMessage'), 600, default_lang),
        'steps': steps,
    }


def expedition_categories(theme: dict) -> list[dict]:
    """Names and colours of this Academy expedition, keyed by stable IDs across edits and copies."""
    entries = theme.get('categories') if isinstance(theme, dict) else None
    if not isinstance(entries, list):
        return []
    kept = {}
    custom = []
    for entry in _bounded_items(entries, MAX_CUSTOM_CATEGORIES + len(VALID_DOMAINS), 'categories per expedition'):
        if not isinstance(entry, dict):
            continue
        key = entry.get('id')
        color = entry.get('color')
        if not isinstance(key, str) or key in kept or not isinstance(color, str) or not _HEX_COLOR_RE.fullmatch(color):
            continue
        name = safe_text(entry['name'], 48).strip() if isinstance(entry.get('name'), str) else ''
        if not name:
            continue
        if key not in VALID_DOMAINS:
            if not _CATEGORY_ID.fullmatch(key):
                continue
            custom.append(key)
        kept[key] = {'id': key, 'name': name, 'color': color.lower()}
    allowed = _bounded_items(custom, MAX_CUSTOM_CATEGORIES, 'custom categories per expedition')
    return [entry for key, entry in kept.items() if key in VALID_DOMAINS or key in allowed]


def normalize_expedition_payload(raw: object, academy=False) -> dict:
    if not isinstance(raw, dict):
        raise ElearningError('Expedition payload must be a JSON object.', 400)
    default_lang = normalize_lang(raw.get('defaultLanguage', 'nl'))
    raw_enabled = raw.get('enabledLanguages')
    if isinstance(raw_enabled, list):
        enabled = []
        for lang in raw_enabled:
            norm = normalize_lang(lang, '')
            if norm and norm not in enabled:
                enabled.append(norm)
        if default_lang not in enabled:
            enabled.insert(0, default_lang)
    else:
        enabled = ['nl', 'en', 'de']

    raw_theme = raw.get('theme') if isinstance(raw.get('theme'), dict) else {}
    preset = str(raw_theme.get('preset') or 'xped-warm-sand').strip()
    if preset not in VALID_THEMES:
        preset = 'xped-warm-sand'
    theme = {
        'preset': preset,
        'showRouteMap': bool(raw_theme.get('showRouteMap', True)),
    }
    categories = expedition_categories(raw_theme) if academy else []
    if categories:
        theme['categories'] = categories

    raw_start = raw.get('startPage') if isinstance(raw.get('startPage'), dict) else {}
    raw_highlights = raw_start.get('highlights') if isinstance(raw_start.get('highlights'), list) else []
    highlights = []
    for entry in _bounded_items(raw_highlights, 8, 'start page highlights'):
        if isinstance(entry, dict) and ('text' in entry or 'id' in entry):
            hid = str(entry.get('id') or '').strip()
            if not _ID_RE.fullmatch(hid):
                hid = new_id('hl')
            highlights.append({'id': hid, 'text': normalize_localized(entry.get('text'), 300, default_lang)})
        else:
            highlights.append({'id': new_id('hl'), 'text': normalize_localized(entry, 300, default_lang)})

    hero_video_url = safe_text(raw_start.get('heroVideoUrl', ''), 500).strip()
    hero_video = parse_video_url(hero_video_url) if hero_video_url else {'provider': '', 'videoId': '', 'embedUrl': '', 'startSeconds': None}

    start_page = {
        'eyebrow': normalize_localized(raw_start.get('eyebrow'), 120, default_lang),
        'title': normalize_localized(raw_start.get('title'), 300, default_lang),
        'subtitle': normalize_localized(raw_start.get('subtitle'), 1000, default_lang),
        'heroMedia': safe_media_ref(raw_start.get('heroMedia')),
        'heroMediaOverrides': _normalize_media_overrides(raw_start.get('heroMediaOverrides'), 'image'),
        'heroVideoUrl': hero_video_url,
        'heroVideoEmbedUrl': hero_video['embedUrl'],
        'highlights': highlights,
        'ctaLabel': normalize_localized(raw_start.get('ctaLabel'), 120, default_lang),
    }

    for key in ('summaryTitle', 'summaryIntro', 'summaryPlanHeading', 'summaryClosing'):
        if key in raw_start:
            start_page[key] = normalize_localized(raw_start[key], 1000, default_lang)
    for key, limit in START_PAGE_OWN_TEXTS.items():
        if key in raw_start:
            start_page[key] = normalize_localized(raw_start[key], limit, default_lang)
    if academy:
        start_page['feedback'] = _feedback_fields(raw_start.get('feedback'), default_lang, normalize=True)
    if isinstance(raw_start.get('takeaway'), dict):
        start_page['takeaway'] = _normalize_takeaway(raw_start['takeaway'], default_lang)

    raw_modules = raw.get('modules') if isinstance(raw.get('modules'), list) else []
    _apply_size_limit(raw_modules, MAX_MODULES, f'An expedition can contain at most {MAX_MODULES} modules.',
                      truncate_on_read=False)
    token = _other_languages.set(tuple(lang for lang in enabled if lang != default_lang))
    domains = _course_domains.set(VALID_DOMAINS + tuple(item['id'] for item in categories))
    try:
        modules = [_within(['modules', index], m, ('steps',), normalize_module, m, default_lang, academy)
                   for index, m in enumerate(raw_modules)]
    finally:
        _other_languages.reset(token)
        _course_domains.reset(domains)
    sync_checkups(modules)

    title_raw = raw.get('title')
    if isinstance(title_raw, dict):
        title_loc = normalize_localized(title_raw, 200, default_lang)
        plain_title = title_loc.get(default_lang) or next((title_loc[lang] for lang in SUPPORTED_LANGUAGES if title_loc[lang]), 'Untitled Expedition')
    else:
        plain_title = safe_text(title_raw, 200).strip() or 'Untitled Expedition'
        title_loc = normalize_localized(raw.get('localizedTitle'), 200, default_lang)
        if title_loc[default_lang] != plain_title and '_format' in title_loc:
            title_loc['_format'].pop(default_lang, None)
            if not title_loc['_format']:
                del title_loc['_format']
        title_loc[default_lang] = plain_title

    raw_glossary = raw.get('glossary') if isinstance(raw.get('glossary'), list) else []
    glossary = []
    for entry in _bounded_items(raw_glossary, 30, 'glossary entries'):
        if not isinstance(entry, dict):
            continue
        gid = str(entry.get('id') or '').strip()
        if not _ID_RE.fullmatch(gid):
            gid = new_id('gls')
        nl_t = safe_text(entry.get('nl', ''), 120).strip()
        en_t = safe_text(entry.get('en', ''), 120).strip()
        de_t = safe_text(entry.get('de', ''), 120).strip()
        if nl_t or en_t or de_t:
            glossary.append({'id': gid, 'nl': nl_t, 'en': en_t, 'de': de_t})

    raw_delivery = str(raw.get('deliveryMode') or 'elearning').strip()
    delivery_mode = raw_delivery if raw_delivery in VALID_DELIVERY_MODES else 'elearning'

    return {
        'schemaVersion': SCHEMA_VERSION,
        'title': plain_title,
        'localizedTitle': title_loc,
        'defaultLanguage': default_lang,
        'enabledLanguages': enabled,
        'deliveryMode': delivery_mode,
        'theme': theme,
        'startPage': start_page,
        'modules': modules,
        'glossary': glossary,
    }


def build_default_expedition(title: str = 'xPEDitie Pijn — Nieuw ontwerp', default_lang: str = 'nl') -> dict:
    """Create a clean, blank-first expedition with 1 starter station ready for content."""
    safe_title = safe_text(title, 200).strip() or 'xPEDitie Pijn — Nieuw ontwerp'
    dlang = normalize_lang(default_lang, 'nl')
    intro_by_lang = {
        'nl': 'Welkom op jouw xPEDitie. Voeg hier een warme, heldere introductie toe zodra de inhoud klaar is.',
        'en': 'Welcome to your expedition. Add a warm, clear introduction here once the content is ready.',
        'de': 'Willkommen auf deiner Expedition. Füge hier eine klare Einführung hinzu, sobald der Inhalt steht.',
    }
    station_by_lang = {'nl': 'Station 1', 'en': 'Station 1', 'de': 'Station 1'}
    step_by_lang = {'nl': 'Stap 1', 'en': 'Step 1', 'de': 'Schritt 1'}
    return normalize_expedition_payload({
        'title': safe_title,
        'defaultLanguage': dlang,
        'enabledLanguages': ['nl', 'en', 'de'],
        'theme': {'preset': 'xped-warm-sand', 'showRouteMap': True},
        'startPage': {
            'eyebrow': {dlang: {'nl': 'XPEDITIE PIJN', 'en': 'XPEDITION PAIN', 'de': 'XPEDITION SCHMERZ'}[dlang]},
            'title': {dlang: safe_title},
            'subtitle': {dlang: intro_by_lang[dlang]},
            'heroMedia': {'kind': 'xped', 'staticPath': '/static/images/xped/xped-wandelaar-met-kaart.png'},
            'highlights': [],
            'ctaLabel': {dlang: {'nl': 'Start de xPEDitie', 'en': 'Start the expedition', 'de': 'Expedition starten'}[dlang]},
        },
        'modules': [
            {
                'id': new_id('mod'),
                'title': {dlang: station_by_lang[dlang]},
                'subtitle': {},
                'domain': 'general',
                'estimatedMinutes': 5,
                'status': 'empty',
                'visibleToLearners': True,
                'steps': [
                    {
                        'id': new_id('stp'),
                        'title': {dlang: step_by_lang[dlang]},
                        'layout': 'focused',
                        'status': 'empty',
                        'authorNotes': '',
                        'blocks': [],
                        'branching': [],
                    }
                ],
            }
        ],
    })


# Texts of a list item that are copied from elsewhere in every language, so nobody translates them.
UNTRANSLATED_ITEM_TEXTS = frozenset({'postTitle'})


def presenter_notes(step: dict, default_lang: str = 'nl') -> dict:
    """A step's speaker notes per language. Older courses store one plain text, in the course's language."""
    notes = step.get('presenterNotes')
    if isinstance(notes, dict):
        return notes
    result = {lang: '' for lang in SUPPORTED_LANGUAGES}
    if isinstance(notes, str):
        result[normalize_lang(default_lang)] = notes
    return result


def with_localized_notes(expedition: dict) -> dict:
    """The course with every plain-text speaker note as notes per language, so each language can be written.
    Steps that need no change are shared with `expedition`; it is never changed itself."""
    modules = expedition.get('modules')
    if not isinstance(modules, list) or not any(
            isinstance(step, dict) and isinstance(step.get('presenterNotes'), str)
            for module in modules if isinstance(module, dict) for step in _structure_children(module, 'steps')):
        return expedition
    lang = expedition.get('defaultLanguage', 'nl')

    def step_copy(step):
        if not isinstance(step, dict) or not isinstance(step.get('presenterNotes'), str):
            return step
        return {**step, 'presenterNotes': presenter_notes(step, lang)}

    return {**expedition, 'modules': [
        {**module, 'steps': [step_copy(step) for step in module['steps']]}
        if isinstance(module, dict) and isinstance(module.get('steps'), list) else module
        for module in modules]}


def is_notes_key(field_key: str) -> bool:
    """Whether a translation key names speaker notes, which participants never see."""
    return field_key.endswith('.presenterNotes')


def _walk_localized_fields(expedition: dict, *, notes: bool = True, include_repeated_choices=False):
    """Yield (field_key, location_label, localized_dict) for every translatable text field.

    Speaker notes are included unless `notes` is false. A plain-text note yields a new dict; use
    `with_localized_notes` first to write into it."""
    yield ('startPage.eyebrow', 'Start Page · Eyebrow', expedition['startPage']['eyebrow'])
    yield ('startPage.title', 'Start Page · Title', expedition['startPage']['title'])
    yield ('startPage.subtitle', 'Start Page · Subtitle', expedition['startPage']['subtitle'])
    yield ('startPage.ctaLabel', 'Start Page · Button', expedition['startPage']['ctaLabel'])
    for key in ('summaryTitle', 'summaryIntro', 'summaryPlanHeading', 'summaryClosing'):
        if key in expedition['startPage']:
            yield (f'startPage.{key}', f'Completion · {FIELD_LOCATION_LABELS.get(key, key)}', expedition['startPage'][key])
    feedback = expedition['startPage'].get('feedback') or {}
    for key in FEEDBACK_FIELDS:
        if key in feedback:
            yield (f'startPage.feedback.{key}', f'Completion · Feedback {key}', feedback[key])
    takeaway = expedition['startPage'].get('takeaway') or {}
    for group, label in (('points', 'Point to remember'), ('help', 'Help')):
        for idx, entry in enumerate(takeaway.get(group, [])):
            yield (f"startPage.takeaway.{entry['id']}.label", f'End cards · {label} {idx + 1}', entry['label'])
            if 'detail' in entry:
                yield (f"startPage.takeaway.{entry['id']}.detail", f'End cards · {label} {idx + 1} · Description', entry['detail'])
    if takeaway:
        yield ('startPage.takeaway.note', 'End cards · Help · Note', takeaway['note'])
        for key, title in takeaway['titles'].items():
            yield (f'startPage.takeaway.titles.{key}', f'End cards · {key.capitalize()} · Title', title)
    for idx, hl in enumerate(expedition['startPage'].get('highlights', [])):
        yield (f"startPage.highlights.{hl['id']}", f'Start Page · Highlight {idx + 1}', hl['text'])
    for key, location in START_PAGE_TEXT_LOCATIONS.items():
        if key in expedition['startPage']:
            yield (f'startPage.{key}', location, expedition['startPage'][key])

    for m_idx, mod in enumerate(expedition.get('modules', [])):
        # An old item without an ID has no translation key. Saving it supplies a new ID.
        module_id = _structure_id(mod)
        if not module_id:
            continue
        m_prefix = f'mod.{module_id}'
        m_label = f'Station {m_idx + 1}'
        yield (f'{m_prefix}.title', f'{m_label} · Title', mod['title'])
        yield (f'{m_prefix}.subtitle', f'{m_label} · Subtitle', mod['subtitle'])
        yield (f'{m_prefix}.milestoneMessage', f'{m_label} · Milestone', mod['milestoneMessage'])
        for s_idx, step in enumerate(mod.get('steps', [])):
            step_id = _structure_id(step)
            if not step_id:
                continue
            s_prefix = f'{m_prefix}.stp.{step_id}'
            s_label = f'{m_label} · Step {s_idx + 1}'
            yield (f'{s_prefix}.title', f'{s_label} · Title', step['title'])
            if step.get('phoneText'):
                yield (f'{s_prefix}.phoneText', f'{s_label} · Phone', step['phoneText'])
            for b_idx, blk in enumerate(step.get('blocks', [])):
                block_id = _structure_id(blk)
                if not block_id:
                    continue
                b_prefix = f'{s_prefix}.blk.{block_id}'
                b_name = BLOCK_LOCATION_LABELS.get(blk['type'], blk['type'])
                b_label = f"{s_label} · {b_name} #{b_idx + 1}"
                data = blk.get('data') or {}
                for key, value in data.items():
                    # Translators edit these choices once. Participants may see only the repeat.
                    if key == 'options' and data.get('checkupOf') and not include_repeated_choices:
                        continue
                    # Drawings, films and pictures per language are chosen, not typed.
                    if key in ('drawingOverrides', 'mediaOverrides'):
                        continue
                    f_label = FIELD_LOCATION_LABELS.get(key, key)
                    if isinstance(value, dict) and all(lang in value for lang in SUPPORTED_LANGUAGES):
                        yield (f'{b_prefix}.{key}', f'{b_label} · {f_label}', value)
                    elif isinstance(value, list):
                        for item_idx, item in enumerate(value):
                            if not isinstance(item, dict) or not item.get('id'):
                                continue
                            for subkey, subval in item.items():
                                if subkey in UNTRANSLATED_ITEM_TEXTS:
                                    continue
                                if isinstance(subval, dict) and all(lang in subval for lang in SUPPORTED_LANGUAGES):
                                    sf_label = FIELD_LOCATION_LABELS.get(subkey, subkey)
                                    if blk['type'] == 'statement_flip':
                                        sf_label = STATEMENT_LOCATION_LABELS.get(subkey, sf_label)
                                    if key == 'followUps':
                                        assigned = next((i for i, action in enumerate(data['suggestions'], 1)
                                                         if action['id'] == item.get('actionId')), None)
                                        f_label = f'Action {assigned} · Question' if assigned else 'Shared question'
                                    yield (
                                        f"{b_prefix}.{key}.{item['id']}.{subkey}",
                                        f'{b_label} · {f_label} #{item_idx + 1} · {sf_label}',
                                        subval,
                                    )
            if notes and step.get('presenterNotes'):
                yield (f'{s_prefix}.presenterNotes', f'{s_label} · Speaker notes',
                       presenter_notes(step, expedition.get('defaultLanguage', 'nl')))


def course_cover(expedition: dict) -> dict:
    start = expedition.get('startPage') or {}
    local = safe_media_ref((start.get('heroMediaOverrides') or {}).get(expedition.get('defaultLanguage')))
    return local if local['kind'] != 'none' else safe_media_ref(start.get('heroMedia'))


def _translation_fields(course, *, audience=False, **options):
    """Use one field list in progress, translation files and language release checks.
    Keep the complete walk for versioning and edit conflict checks, even for hidden content.
    """
    fields = _walk_localized_fields(course, **options)
    if not audience:
        yield from fields
        return
    hidden, repeated, omitted = set(), set(), set()
    for mod in course.get('modules') or []:
        mid = _structure_id(mod)
        visible = mod.get('visibleToLearners', True)
        if not visible:
            hidden.add(mid)
        for step in mod.get('steps') or []:
            for block in step.get('blocks') or []:
                bid, data = _structure_id(block), block.get('data') or {}
                if visible and data.get('checkupOf'):
                    repeated.add(data['checkupOf'])
                prefix = f'mod.{mid}.stp.{_structure_id(step)}.blk.{bid}'
                if block.get('type') == 'reflection':
                    omitted.add(prefix + '.helperNote')
                if block.get('type') == 'mini_plan' and not data.get('followUpEnabled'):
                    omitted.add(prefix + '.followUps')
                if block.get('type') == 'profile_form':
                    for option in data.get('options') or []:
                        if option.get('retired'):
                            omitted.add(f"{prefix}.options.{option['id']}")
                if block.get('type') == 'custom_visual' and data.get('preset', 'placeholder') == 'placeholder':
                    omitted.add(prefix)
                for item in data.get('factors') or []:
                    if item.get('hidden'):
                        omitted.add(f"{prefix}.factors.{item['id']}")
    for key, label, value in fields:
        path = key.split('.')
        if path[0] == 'mod':
            # A visible repeated question can use a hidden original's choices.
            if path[1] in hidden and not (len(path) > 6 and path[5] in repeated and path[6] == 'options'):
                continue
            if key in omitted or any('.'.join(path[:n]) in omitted for n in (6, 7, 8)):
                continue
        yield key, label, value


def compute_language_coverage(expedition: dict, *, canonical_source=False, extra_languages=(),
                              include_repeated_choices=False) -> dict:
    """Compute per-language translation counts across all non-empty translatable fields.

    extra_languages adds a language that is not switched on yet, such as one a translator already works on."""
    default_lang = normalize_lang(expedition.get('defaultLanguage', 'nl'))
    enabled = [*(expedition.get('enabledLanguages') or [default_lang]), *extra_languages]
    coverage = {lang: {'translated': 0, 'needsReview': 0, 'total': 0} for lang in enabled if lang in SUPPORTED_LANGUAGES}
    if not coverage:
        coverage[default_lang] = {'translated': 0, 'needsReview': 0, 'total': 0}
    try:
        # Speaker notes are for the presenter; a language is complete for participants without them.
        fields = list(_translation_fields(expedition, notes=False, audience=canonical_source,
                                          include_repeated_choices=include_repeated_choices))
    except (KeyError, TypeError, AttributeError):
        return coverage
    for key, _, loc in fields:
        if not isinstance(loc, dict):
            continue
        has_any = any(str(loc.get(l, '') or '').strip() for l in SUPPORTED_LANGUAGES)
        if not has_any:
            continue
        review_map = loc.get('_review') if isinstance(loc.get('_review'), dict) else {}
        # Clearing an optional Academy label restores its built-in wording in the source language.
        has_default = canonical_source and (key.removeprefix('startPage.') in START_PAGE_OWN_TEXTS
                                            or key.rpartition('.')[2] in BALANCE_OWN_TEXTS)
        for lang, stats in coverage.items():
            stats['total'] += 1
            if str(loc.get(lang, '') or '').strip() or (has_default and lang == default_lang):
                stats['translated'] += 1
                if review_map.get(lang) and not (canonical_source and lang == default_lang):
                    stats['needsReview'] += 1
    return coverage


def _localized_entries(value, path=()):
    if isinstance(value, dict):
        if any(isinstance(value.get(lang), str) for lang in SUPPORTED_LANGUAGES):
            yield path, value
        else:
            for key, child in value.items():
                if isinstance(child, (dict, list)):
                    yield from _localized_entries(child, (*path, key))
    elif isinstance(value, list):
        for child in value:
            yield from _localized_entries(child, path)


def _source_text_counts(items, source):
    counts = {}
    for item in items:
        for path, loc in _localized_entries(item):
            counts.setdefault(path, Counter())[loc.get(source, '')] += 1
    return counts


def _previous_with_repaired_ids(previous, updated, submitted):
    """Use unambiguous repaired IDs to compare translations without modifying the stored course."""
    known_ids = {key for _, key in _structure_items(previous)}
    if all(_valid_structure_id(key) for key in known_ids):
        return previous
    current = dict(_structure_items(updated))
    current_counts = Counter(current.values())
    generated = {current[slot] for slot, key in _structure_items(submitted or {})
                 if slot in current and not _valid_structure_id(key)}
    comparison = deepcopy(previous)
    source = normalize_lang(updated.get('defaultLanguage'))

    def evidence(item):
        # A retained translation or a stable child can identify an item even when its Dutch text or position changed.
        texts = sorted((field, lang, loc[lang]) for field, loc in _localized_entries(item) for lang in SUPPORTED_LANGUAGES
                       if lang != source and isinstance(loc.get(lang), str) and loc[lang])
        child_ids = tuple(sorted(key for child in (_structure_children(item, 'steps') or _structure_children(item, 'blocks'))
                                 if _valid_structure_id(key := _structure_id(child))))
        return item.get('type'), tuple(texts), child_ids

    def align(old_parent, new_parent, level):
        children = ('modules', 'steps', 'blocks')[level]
        old_items = _structure_children(old_parent, children)
        new_items = _structure_children(new_parent, children)
        old_counts = Counter(_structure_id(item) for item in old_items)
        new_by_id = {item['id']: item for item in new_items}
        new_counts = Counter(item['id'] for item in new_items)
        unidentified = Counter(item.get('type') for item in old_items if not _valid_structure_id(_structure_id(item)))
        generated_here = Counter(item.get('type') for item in new_items if item['id'] in generated)
        old_evidence = {}
        new_evidence = {}
        if unidentified:
            for item in old_items:
                old_evidence.setdefault(evidence(item), []).append(item)
            for item in new_items:
                new_evidence.setdefault(evidence(item), []).append(item)
        for index, old_item in enumerate(old_items):
            key = _structure_id(old_item)
            if _valid_structure_id(key):
                if old_counts[key] != 1 or new_counts[key] != 1:
                    continue
                new_item = new_by_id[key]
            else:
                kind = old_item.get('type')
                signature = evidence(old_item)
                matches = new_evidence.get(signature, [])
                if any(signature[1:]) and len(old_evidence[signature]) == 1 and len(matches) == 1:
                    new_item = matches[0]
                elif (index < len(new_items) and unidentified[kind] == generated_here[kind] == 1
                      and new_items[index]['id'] in generated):
                    # The submitted item itself lacked a valid ID. An explicitly identified copy never qualifies.
                    new_item = new_items[index]
                else:
                    continue
                new_id = new_item['id']
                if new_item.get('type') != kind or new_id in known_ids or current_counts[new_id] != 1:
                    continue
                old_item['id'] = new_id
            if level < 2:
                align(old_item, new_item, level + 1)

        for signature, candidates in new_evidence.items():
            originals = old_evidence.get(signature, [])
            anonymous = [item for item in originals if not _valid_structure_id(_structure_id(item))]
            if len(originals) < 2 or not anonymous:
                continue
            candidates = [item for item in candidates if item['id'] not in known_ids and current_counts[item['id']] == 1]
            repaired = {item['id'] for item in candidates if item['id'] in generated} or {item['id'] for item in candidates}
            previous_text = _source_text_counts(anonymous, source)
            replacements = {}
            # With no surviving IDs, A,B becoming A,A proves a source changed, even after reordering.
            # Both copies of A need checking. Simply adding another A leaves every old wording present.
            if len(anonymous) >= 2:
                after = _source_text_counts((item for item in candidates if item['id'] in repaired), source)
                for path, before in previous_text.items():
                    counts = after.get(path, Counter())
                    removed = before - counts
                    if removed:
                        for text in counts - before:
                            replacements[path, text] = next(iter(removed))
            for item in candidates:
                baseline = deepcopy(item)
                for path, loc in _localized_entries(baseline):
                    alternatives = previous_text.get(path)
                    text = loc.get(source, '')
                    if alternatives and text not in alternatives:
                        loc[source] = next(iter(alternatives))
                    elif item['id'] in repaired and (path, text) in replacements:
                        loc[source] = replacements[path, text]
                old_items.append(baseline)

    align(comparison, updated, 0)
    return comparison


def mark_translations_for_review(previous_exp: dict, next_exp: dict, edited_lang: str, *, canonical_source=False, submitted=None) -> dict:
    """When source text changes in edited_lang, flag existing other-language translations for review."""
    if canonical_source:
        previous_exp = _previous_with_repaired_ids(previous_exp, next_exp, submitted)
    prev_map = {k: deepcopy(v) for k, _, v in _walk_localized_fields(previous_exp)}
    safe_lang = normalize_lang(edited_lang)
    source = normalize_lang(next_exp.get('defaultLanguage')) if canonical_source else None
    for key, _, loc in _walk_localized_fields(next_exp):
        old_loc = prev_map.get(key)
        if not old_loc and not source:
            continue
        review = dict((old_loc or loc).get('_review') or {})
        if source:
            review.pop(source, None)
        if old_loc:
            if old_loc.get(safe_lang, '') != loc.get(safe_lang, ''):
                review.pop(safe_lang, None)
            # Academy translations are reviewed against the authored source.
            # LP courses retain their bidirectional review workflow.
            basis = source or safe_lang
            if old_loc.get(basis, '') != loc.get(basis, ''):
                for other in SUPPORTED_LANGUAGES:
                    if other != basis and loc.get(other, '').strip():
                        review[other] = True
                if source:
                    _review_after_source_edit(key, loc, review)
        if review:
            loc['_review'] = review
        else:
            loc.pop('_review', None)
    if canonical_source:
        # Normalization copied the choices before their new review flags were known.
        sync_checkups(next_exp.get('modules', []), choices_only=True)
    return next_exp


def _item_ids(value):
    if isinstance(value, dict):
        yield str(value.get('id') or '')
        value = value.values()
    elif not isinstance(value, list):
        return
    for child in value:
        yield from _item_ids(child)


def _text_keys(expedition):
    """The translation keys that hold text, or None when a text or the structure around it cannot be read."""
    keys = set()
    try:
        for key, _, loc in _walk_localized_fields(expedition):
            texts = [loc.get(lang, '') for lang in SUPPORTED_LANGUAGES]
            if not all(isinstance(text, str) for text in texts) or not isinstance(loc.get('_review') or {}, dict):
                return None
            if any(text.strip() for text in texts):
                keys.add(key)
    except (KeyError, TypeError, AttributeError):
        return None
    return keys


def _keeps_course_sections(stored, repaired):
    """A translation may fill missing fields, but never discard content or a question identifier."""
    start = stored.get('startPage')
    if start is not None and not isinstance(start, dict):
        return False
    feedback = (start or {}).get('feedback')
    if feedback is not None and not isinstance(feedback, dict):
        return False
    items = [stored]
    for key in ('modules', 'steps', 'blocks'):
        children = []
        for parent in items:
            rows = parent.get(key, [])
            if not isinstance(rows, list) or not all(isinstance(row, dict) for row in rows):
                return False
            children.extend(rows)
        items = children
    if any(not isinstance(block.get('data', {}), dict) for block in items):
        return False
    return stored is repaired or set(_item_ids(stored.get('modules'))) <= set(_item_ids(repaired.get('modules')))


def readable_course(expedition: dict) -> tuple[dict, set]:
    """The course itself, or a copy repaired the way a save repairs it when some of its texts cannot be read.

    A damaged or incomplete record can lack its start page, or hold plain text or a number where a field keeps its
    languages. Also returns the ids that only the repaired copy has: no translation file can refer to those."""
    keys = _text_keys(expedition) if isinstance(expedition.get('enabledLanguages', []), list) else None
    drawings = _stored_drawings.set(drawing_markups(expedition))
    try:
        repaired = {**expedition, **normalize_stored_for_export(expedition)}
    except ElearningError:
        # An old video link, for example, is refused in a save but hides no text.
        if keys is None:
            raise ElearningError('Part of this course is damaged, so its texts cannot be read. The course was not changed.', 409) from None
        return expedition, set()
    finally:
        _stored_drawings.reset(drawings)
    made = set(_item_ids(repaired)) - set(_item_ids(expedition))
    if keys is not None and all(made.intersection(key.split('.')) for key in _text_keys(repaired) - keys):
        return expedition, set()
    return repaired, made


def extract_translation_rows(expedition: dict, source_lang: str = 'nl', target_lang: str = 'de', *, canonical_source=False) -> list[dict]:
    expedition, made = readable_course(expedition)
    src = normalize_lang(source_lang, 'nl')
    tgt = normalize_lang(target_lang, 'de')
    can_require_review = not canonical_source or tgt != expedition.get('defaultLanguage', 'nl')
    rows = []
    for key, location, loc in _translation_fields(expedition, audience=canonical_source):
        if made.intersection(key.split('.')):
            continue
        src_text = loc.get(src, '')
        en_text = loc.get('en', '')
        nl_text = loc.get('nl', '')
        tgt_text = loc.get(tgt, '')
        needs_review = can_require_review and bool((loc.get('_review') or {}).get(tgt))
        if not any(str(loc.get(lang) or '').strip() for lang in SUPPORTED_LANGUAGES):
            continue
        status = 'needs_review' if needs_review else ('translated' if tgt_text.strip() else 'untranslated')
        rows.append({
            'key': key,
            'location': location,
            'source': src_text,
            'nl': nl_text,
            'en': en_text,
            'target': tgt_text,
            'status': status,
            **({'notes': True} if is_notes_key(key) else {}),
        })
    return rows


def set_localized_text(loc, lang, value, *, source_lang=None):
    if lang == source_lang and loc.get(lang) != value:
        for other in SUPPORTED_LANGUAGES:
            if other != lang and loc.get(other, '').strip():
                loc.setdefault('_review', {})[other] = True
    if value != loc.get(lang) and isinstance(loc.get('_format'), dict):
        loc['_format'].pop(lang, None)
        if not loc['_format']:
            loc.pop('_format')
    loc[lang] = value
    if isinstance(loc.get('_review'), dict):
        loc['_review'].pop(lang, None)
        if not loc['_review']:
            loc.pop('_review')


def selected_translation_fields(course, keys):
    fields = {}
    for key, _, loc in _walk_localized_fields(course):
        if key in keys:
            if key in fields:
                raise ElearningError('This translation refers to more than one course item. Ask an author to correct the duplicated items.', 409)
            fields[key] = loc
    return fields


def translation_conflicts(course, target, texts, media, originals, *, reviews=None):
    """Compare only submitted fields, inside the transaction that will write them."""
    source = course.get('defaultLanguage', 'nl')
    conflicts = {'text': [], 'media': []}

    if originals is not None and (not isinstance(originals, dict) or any(not isinstance(group, dict) for group in originals.values())):
        raise ElearningError('Reload the translation editor and try saving again.', 400)
    if reviews is not None:
        # A review decision belongs to the exact text the translator saw. Never accept
        # flags for untouched fields, blank translations or the course's source language.
        if not isinstance(reviews, dict) or (reviews and target == source):
            raise ElearningError('Reload the translation editor and try saving again.', 400)
        for key, flagged in reviews.items():
            baseline = (originals or {}).get('text', {}).get(key)
            if (not isinstance(flagged, bool) or not isinstance(texts.get(key), str)
                    or (flagged and not texts[key].strip()) or not isinstance(baseline, dict)
                    or not isinstance(baseline.get('needsReview'), bool)):
                raise ElearningError('Reload the translation editor and try saving again.', 400)

    def check(group, key, current_source, current_target, desired, needs_review=False, *, drawing=False):
        baselines = (originals or {}).get(group) or {}
        baseline = baselines.get(key)

        def already_saved():
            # Only parse SVG here on a potential retry. A normal edit is cleaned once when applied.
            return (_translated_drawing_version(desired, academy=True) if drawing else desired) == current_target

        if isinstance(baseline, dict) and 'source' in baseline and 'target' in baseline:
            same_source = baseline['source'] == current_source or (group == 'text' and source == target and desired == current_source)
            checked = group == 'text' and reviews is not None and key in reviews
            same_review = not checked or baseline['needsReview'] == bool(needs_review)
            saved_review = not checked or reviews[key] == bool(needs_review)
            if same_source and ((baseline['target'] == current_target and same_review) or (saved_review and already_saved())):
                return
        elif originals is None or (drawing and key not in baselines):
            # Older editors sent originals for text and video only. They may fill an empty field or retry the same value.
            if not current_target or (not needs_review and already_saved()):
                return
            if drawing:
                # The older comparison panel would present this drawing as a removed field.
                conflicts.setdefault('legacyDrawing', []).append(key)
                return
        conflicts[group].append(key)

    if texts:
        fields = selected_translation_fields(course, texts)
        for key, value in texts.items():
            if key not in fields:
                conflicts['text'].append(key)
            else:
                loc = fields[key]
                # When an author reverses the pair, the editable text is now the
                # original. The translation beside it may have changed separately.
                baseline = (originals or {}).get('text', {}).get(key)
                if target == source and isinstance(baseline, dict) and 'reference' in baseline:
                    reference = 'de' if source == 'nl' else 'nl'
                    if baseline['reference'] != loc.get(reference, ''):
                        conflicts['text'].append(key)
                        continue
                check('text', key, loc.get(source, ''), loc.get(target, ''), value, (loc.get('_review') or {}).get(target))
    if media:
        start = course.get('startPage') or {}
        assets = {'startPage.heroMedia': ('image', start.get('heroMedia'), start.get('heroMediaOverrides') or {})}
        for module in course.get('modules', []):
            for step in module.get('steps', []):
                for block in step.get('blocks', []):
                    if block['id'] in media:
                        if block['id'] in assets:
                            raise ElearningError('This translation refers to more than one course item. Ask an author to correct the duplicated items.', 409)
                        data = block['data']
                        if block['type'] == 'custom_visual':
                            assets[block['id']] = (block['type'], data, data.get('drawingOverrides') or {})
                            continue
                        assets[block['id']] = (block['type'], data.get('url') if block['type'] == 'video' else data.get('media'),
                                              data.get('mediaOverrides') or {})
        for key, value in media.items():
            if key not in assets:
                conflicts['media'].append(key)
                continue
            kind, original, overrides = assets[key]
            saved = overrides.get(target)
            if kind == 'custom_visual':
                if target == source:
                    continue  # apply_translation_patch rejects overrides for the source language.
                if original.get('preset') != 'custom-svg' or not original.get('svgMarkup'):
                    conflicts['media'].append(key)
                    continue
                # Only the step's explicit wide, phone and library choices belong to the drawing version.
                drawing = {'svgMarkup': original['svgMarkup'], 'svgMarkupMobile': original.get('svgMarkupMobile', '')}
                drawing.update(_drawing_origin(original, academy=True))
                check('media', key, drawing, saved, value, drawing=True)
                continue
            if kind == 'video':
                saved = (saved.get('url') if isinstance(saved, dict) else saved) or None
                desired = (value.get('url') if isinstance(value, dict) else value) or None
            else:
                ref = safe_media_ref(value)
                desired = ref if ref['kind'] != 'none' else None
            check('media', key, original, saved, desired)
    return conflicts


def apply_translation_patch(
    expedition: dict,
    target_lang: str,
    text_updates: dict[str, str],
    media_updates: dict[str, object] | None = None,
    *, canonical_source=False, reviews=None,
) -> dict:
    """Apply localized-only updates for target_lang without mutating structure or other languages."""
    tgt = normalize_lang(target_lang, '')
    if not tgt:
        raise ElearningError('Choose a valid target language (nl, en, or de).', 400)
    stored = expedition
    expedition, _ = readable_course(stored)
    if not _keeps_course_sections(stored, expedition):
        raise ElearningError('Part of this course is damaged. Ask the author to repair it before translating.', 409)
    # Notes stored as one plain text become notes per language only when a translation of them arrives.
    notes_arrive = any(is_notes_key(str(key)) for key in text_updates or {})
    updated = deepcopy(with_localized_notes(expedition) if notes_arrive else expedition)
    # In the Academy the author chooses separately when to offer a translation.
    if not canonical_source and tgt not in updated.get('enabledLanguages', []):
        updated.setdefault('enabledLanguages', ['nl']).append(tgt)

    field_index = {key: loc for key, _, loc in _walk_localized_fields(updated)}
    source = updated.get('defaultLanguage') if canonical_source else None
    for key, raw_value in (text_updates or {}).items():
        if key not in field_index:
            raise ElearningError(f'Unknown translation field: {key}', 400)
        # Reading it as empty would remove the translation that is there.
        if isinstance(raw_value, (list, dict)):
            raise ElearningError('Reload the translation editor and try saving again.', 400)
        loc = field_index[key]
        value = str(raw_value or '').replace('\r\n', '\n').replace('\r', '\n')
        feedback = source and key.startswith('startPage.feedback.')
        if feedback and tgt == source and not value.strip():
            value = feedback_default(key.split('.')[-1], source)
        edited_source = tgt == source and loc.get(tgt) != value
        set_localized_text(loc, tgt, value, source_lang=source)
        if feedback:
            _fill_feedback_text(key.split('.')[-1], loc, source)
            if edited_source:
                _review_after_source_edit(key, loc, loc.get('_review'))
                if not loc.get('_review'):
                    loc.pop('_review', None)
        if canonical_source and reviews and reviews.get(key):
            loc.setdefault('_review', {})[tgt] = True

    if text_updates:
        # Apply each destination field's existing structural limit. Compare
        # only the submitted translations so legacy drafts remain editable.
        canonical = normalize_expedition_payload(updated, academy=canonical_source)
        normalized_fields = {key: loc for key, _, loc in _walk_localized_fields(canonical)}
        for key in text_updates:
            value = field_index[key][tgt]
            normalized = normalized_fields.get(key, {}).get(tgt, '')
            if value != normalized:
                raise ElearningError(f'Translation for {key} exceeds its {len(normalized)} character limit.', 400)
        if canonical_source:
            sync_checkups(updated.get('modules', []), choices_only=True)

    if media_updates:
        block_index = {}
        for mod in updated.get('modules', []):
            for step in mod.get('steps', []):
                for blk in step.get('blocks', []):
                    block_index[blk['id']] = blk
        for target_id, raw_media in media_updates.items():
            if raw_media and not isinstance(raw_media, (str, dict)):
                raise ElearningError('Choose a valid media item.', 400)
            if target_id == 'startPage.heroMedia':
                updated.setdefault('startPage', {})
                overrides = dict(updated['startPage'].get('heroMediaOverrides') or {})
                if not raw_media:
                    overrides.pop(tgt, None)
                else:
                    ref = safe_media_ref(raw_media)
                    if ref['kind'] == 'none':
                        overrides.pop(tgt, None)
                    else:
                        overrides[tgt] = ref
                updated['startPage']['heroMediaOverrides'] = overrides
                continue
            blk = block_index.get(target_id)
            # A drawing per language is for the languages a course is translated into, not for its own language.
            if blk and blk['type'] == 'custom_visual' and tgt != updated.get('defaultLanguage', 'nl'):
                _translate_drawing(blk['data'], tgt, raw_media, academy=canonical_source)
                continue
            if not blk or blk['type'] not in ('video', 'image', 'audio'):
                raise ElearningError(f'Unknown media override target: {target_id}', 400)
            overrides = dict(blk['data'].get('mediaOverrides') or {})
            if not raw_media:
                overrides.pop(tgt, None)
            elif blk['type'] == 'video':
                url = raw_media if isinstance(raw_media, str) else str((raw_media or {}).get('url') or '')
                if not url.strip():
                    overrides.pop(tgt, None)
                else:
                    if len(url.strip()) > 500:
                        raise ElearningError('Use at most 500 characters for a video link.', 400)
                    overrides[tgt] = {'url': url.strip(), **parse_video_url(url)}
            else:
                ref = safe_media_ref(raw_media)
                if ref['kind'] == 'none':
                    overrides.pop(tgt, None)
                else:
                    overrides[tgt] = ref
            blk['data']['mediaOverrides'] = overrides

    return updated


def _translated_drawing_version(raw: object, *, academy) -> dict | None:
    if isinstance(raw, dict) and isinstance(raw.get('svgMarkup'), str) and len(raw['svgMarkup'].strip()) > 2 * MAX_SVG_CHARS:
        raise ElearningError(f'A drawing can have at most {MAX_SVG_CHARS} characters.', 400)
    version = normalize_drawing_version(raw, academy=academy) if raw else {}
    if raw and not version:
        raise ElearningError('This code is not a drawing. Choose another drawing.', 400)
    if any(len(version.get(key, '')) > MAX_SVG_CHARS for key in ('svgMarkup', 'svgMarkupMobile')):
        raise ElearningError(f'A drawing can have at most {MAX_SVG_CHARS} characters.', 400)
    return version or None


def _translate_drawing(data: dict, lang: str, raw: object, *, academy) -> None:
    """Sets or removes a drawing step's own drawing for one language. Without one, the step shows its source drawing."""
    version = _translated_drawing_version(raw, academy=academy)
    overrides = {key: value for key, value in (data.get('drawingOverrides') or {}).items() if key != lang}
    if version:
        overrides[lang] = version
    if overrides:
        data['drawingOverrides'] = overrides
    else:
        data.pop('drawingOverrides', None)


def csv_field_version(text: str) -> str:
    return hashlib.sha256(text.encode('utf-8')).hexdigest()


def translation_rows_to_csv(rows: list[dict], target_lang: str, *, with_versions=False, include_german_source=False) -> str:
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(['field_key', 'location', 'nl', 'en', *(['de'] if include_german_source else []),
                     f'target_{target_lang}', 'status', *(['source_version', 'target_version'] if with_versions else [])])
    for row in rows:
        writer.writerow(sanitize_csv_row([
            row['key'],
            row['location'],
            row.get('nl', ''),
            row.get('en', ''),
            *([row['source']] if include_german_source else []),
            row.get('target', ''),
            row.get('status', ''),
            *([csv_field_version(row['source']), csv_field_version(sanitize_csv_cell(row['target']))] if with_versions else []),
        ]))
    return buf.getvalue()


def csv_to_translation_updates(csv_text: str, target_lang: str, *, require_matching_target=False) -> dict[str, tuple]:
    tgt = normalize_lang(target_lang, '')
    if not tgt:
        raise ElearningError('Invalid target language.', 400)
    stream = io.StringIO(csv_text.lstrip('\ufeff'), newline=None)
    target_col = f'target_{tgt}'
    # Match the column names, never punctuation in someone's translation. Excel can include a separator hint.
    hint = stream.readline().strip().lower()
    start = stream.tell() if hint in ('sep=;', 'sep=,') else 0
    delimiters = (hint[-1],) if start else (',', ';')
    updates = {}
    try:
        for delimiter in delimiters:
            stream.seek(start)
            reader = csv.DictReader(stream, delimiter=delimiter, strict=True)
            try:
                headers = reader.fieldnames or []
            except csv.Error:
                continue  # A fully quoted header can be invalid under the other delimiter.
            if 'field_key' in headers and (target_col in headers or tgt in headers):
                break
        else:
            return {}
        if target_col not in headers:
            # A bare language names a target in older files, but a reference in a sheet with an explicit target.
            if require_matching_target and any(f'target_{lang}' in headers for lang in SUPPORTED_LANGUAGES):
                return {}
            target_col = tgt
        versioned = 'source_version' in headers or 'target_version' in headers
        required = ('field_key', target_col, 'source_version', 'target_version') if versioned else ('field_key', target_col)
        if any(headers.count(name) != 1 for name in required):
            raise csv.Error('Missing or repeated translation column')
        for row in reader:
            if None in row or any(row[name] is None for name in required):
                raise csv.Error('Extra or missing translation cell')
            key = row['field_key'].strip()
            if not key:
                continue
            value = row[target_col]
            source, version = row.get('source_version'), row.get('target_version')
            if versioned and not all(re.fullmatch(r'[0-9a-f]{64}', digest) for digest in (source, version)):
                raise csv.Error('Invalid translation version')
            # A later, unedited row in an older course may share the same key.
            if key not in updates or not version or csv_field_version(value) != version:
                updates[key] = (value, source, version)
    except csv.Error:
        raise ElearningError('This CSV file could not be read. Export a fresh translation file and try again.', 400) from None
    return updates


def collects_responses(share: dict) -> bool:
    if 'collectResponses' in share:
        return share['collectResponses'] is True
    # Older links with pilot, peer or reviewer features enabled remain pilot links.
    return any(share.get(key) is True for key in ('showPeerResults', 'collectPilotFeedback', 'allowStepComments'))


def _slugify_cohort(name: str, used: set[str]) -> str:
    base = re.sub(r'[^a-z0-9]+', '-', name.lower()).strip('-')[:40] or 'groep'
    slug = base
    suffix = 2
    while slug in used or slug == 'default':
        slug = f'{base[:36]}-{suffix}'
        suffix += 1
    return slug


def normalize_cohort_groups(raw: object, *, strict: bool = False) -> list[dict]:
    """Normalize the named groups stored on course.share.groups."""
    if raw is None:
        return []
    if not isinstance(raw, list):
        if strict:
            raise ElearningError('Groups must be a list.', 400)
        return []
    if strict and len(raw) > MAX_COHORT_GROUPS:
        raise ElearningError('You can create at most 50 groups per expedition.', 400)
    groups: list[dict] = []
    seen_slugs: set[str] = set()
    seen_names: set[str] = set()
    for entry in raw[:MAX_COHORT_GROUPS]:
        if not isinstance(entry, dict):
            if strict:
                raise ElearningError('Each group needs a name.', 400)
            continue
        name = safe_text(entry.get('name', ''), 48).strip()
        if not name:
            if strict:
                raise ElearningError('Enter a name for each group.', 400)
            continue
        lowered = name.lower()
        if lowered in seen_names:
            if strict:
                raise ElearningError('Each group must have a unique name.', 400)
            continue
        raw_slug = str(entry.get('slug') or '').strip()
        if raw_slug and _COHORT_SLUG_RE.fullmatch(raw_slug) and raw_slug != 'default' and raw_slug not in seen_slugs:
            slug = raw_slug
        else:
            slug = _slugify_cohort(name, seen_slugs)
        seen_names.add(lowered)
        seen_slugs.add(slug)
        group = {'slug': slug, 'name': name}
        if entry.get('paused') is True:
            group['paused'] = True
        if entry.get('archived'):
            group['archived'] = True
        if entry.get('mergedInto'):
            group['mergedInto'] = str(entry['mergedInto'])
        groups.append(group)
    # A merged group only counts as merged while the other group exists.
    for group in groups:
        if group.get('mergedInto') == group['slug'] or group.get('mergedInto') not in seen_slugs:
            group.pop('mergedInto', None)
    return groups


def normalize_meetings(raw: object, groups: list[dict]) -> dict:
    """Academy meeting assignments. An explicit 'default' overrides a group chosen in the lobby."""
    slugs = {group['slug'] for group in groups}
    slugs.add('default')
    meetings = raw if isinstance(raw, dict) else {}
    return {meeting: slug for meeting, slug in list(meetings.items())[:MAX_LINKED_MEETINGS]
            if isinstance(meeting, str) and MEETING_ID_RE.fullmatch(meeting) and isinstance(slug, str) and slug in slugs}


def response_collection_options(share: dict) -> dict:
    enabled = collects_responses(share)
    return {
        'collectResponses': enabled,
        'collectionVersion': share.get('collectionVersion') or '1',
        'showPeerResults': enabled and bool(share.get('showPeerResults')),
        'collectPilotFeedback': enabled and bool(share.get('collectPilotFeedback')),
        'allowStepComments': enabled and bool(share.get('allowStepComments')),
        'groups': normalize_cohort_groups(share.get('groups')),
    }


def sanitize_public_expedition(expedition: dict) -> dict:
    """Strip internal metadata, author notes, and hidden modules before serving to learners."""
    clean_modules = []
    domains = VALID_DOMAINS + tuple(item['id'] for item in expedition_categories(expedition.get('theme')))
    for mod in expedition.get('modules', []):
        if not mod.get('visibleToLearners', True):
            continue
        clean_steps = []
        for step in mod.get('steps', []):
            blocks = []
            for block in step.get('blocks', []):
                if block.get('type') == 'custom_visual':
                    data = block.get('data') or {}
                    if data.get('preset', 'placeholder') == 'placeholder':
                        continue
                    block = {**block, 'data': {k: v for k, v in data.items() if k not in ('agentBrief', 'slotId')}}
                if block.get('type') == 'mini_plan' and not block['data'].get('followUpEnabled'):
                    block = {**block, 'data': {k: v for k, v in block['data'].items() if k != 'followUps'}}
                blocks.append(deepcopy(block))
            clean_step = {
                'id': step['id'],
                'title': deepcopy(step.get('title', {})),
                'layout': step.get('layout', 'focused'),
                'blocks': blocks,
                'branching': deepcopy(step.get('branching', [])),
            }
            if step.get('domain') in domains:
                clean_step['domain'] = step['domain']
            if step.get('slideLayout') in VALID_SLIDE_LAYOUTS:
                clean_step['slideLayout'] = step['slideLayout']
            clean_step.update(slide_options(step))
            if step.get('phoneText'):
                clean_step['phoneText'] = deepcopy(step['phoneText'])
            clean_steps.append(clean_step)
        clean_modules.append({
            'id': mod['id'],
            'title': deepcopy(mod.get('title', {})),
            'subtitle': deepcopy(mod.get('subtitle', {})),
            'domain': mod.get('domain', 'general'),
            'estimatedMinutes': mod.get('estimatedMinutes', 5),
            'milestoneMessage': deepcopy(mod.get('milestoneMessage', {})),
            'steps': clean_steps,
        })
    share = expedition.get('share') or {}
    return {
        'id': expedition['id'],
        'schemaVersion': expedition.get('schemaVersion', SCHEMA_VERSION),
        'title': expedition.get('title', ''),
        'defaultLanguage': expedition.get('defaultLanguage', 'nl'),
        'enabledLanguages': list(expedition.get('enabledLanguages', ['nl'])),
        'deliveryMode': expedition.get('deliveryMode', 'elearning') if expedition.get('deliveryMode') in VALID_DELIVERY_MODES else 'elearning',
        'theme': deepcopy(expedition.get('theme', {'preset': 'xped-warm-sand', 'showRouteMap': True})),
        'startPage': deepcopy(expedition.get('startPage', {})),
        'modules': clean_modules,
        'shareOptions': response_collection_options(share),
    }


def media_refs(expedition):
    start = expedition.get('startPage', {})
    yield start.get('heroMedia')
    yield from (start.get('heroMediaOverrides') or {}).values()
    for module in expedition.get('modules', []):
        for step in module.get('steps', []):
            for block in step.get('blocks', []):
                data = block.get('data') or {}
                yield data.get('media')
                yield from (data.get('mediaOverrides') or {}).values()
                if block.get('type') in ('image_choice', 'image_cards'):
                    yield from (option.get('media') for option in data.get('options') or [])


def media_ids(expedition):
    return {ref['assetId'] for ref in media_refs(expedition)
            if isinstance(ref, dict) and ref.get('kind') == 'asset' and ref.get('assetId')}
