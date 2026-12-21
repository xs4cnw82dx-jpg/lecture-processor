"""Every drawing in an Academy course also stands in the shared library at /tekeningen.

A slide holds its own copy of a drawing, and may hold one per language. When a course is saved, made or erased, each
of its drawings that the library does not hold yet gets an entry there, in the folder "Uit cursussen" of the drawing's
language: the course's language, or the language a slide's own drawing is for. The entry belongs to its slide: a
later version of that drawing replaces the entry's code, until an author changes the drawing itself in the library.
From then on the entry is the library's own, and the slide's next version gets an entry of its own. A drawing that
an author removed for good never comes back. Entries name no author: an automatic change is signed "xPED".
Lecture Processor courses never reach this code.
"""
from __future__ import annotations

from collections import Counter
from dataclasses import dataclass, field, replace
from functools import cached_property, lru_cache
import hashlib
import json
import logging
import math
from pathlib import Path
import re
import time
from xml.etree import ElementTree as ET

from google.api_core.exceptions import GoogleAPICallError

from lecture_processor.domains.elearning import model
from lecture_processor.services import elearning_service as studio

logger = logging.getLogger(__name__)

DRAWINGS = 'academy_drawings'
FOLDERS = 'academy_drawing_folders'
# One small record per drawing removed for good: the fingerprint of its code, so no course brings it back.
ERASED = 'academy_drawings_erased'
MARKER = 'academy_meta/drawings_from_courses'
COURSES = 'elearning_expeditions'
MAX_DRAWINGS = 500
FOLDER = 'map_uit-cursussen'
FOLDER_NAMES = {'nl': 'Uit cursussen', 'de': 'Aus Kursen'}
# The languages the library sorts drawings and folders into. An entry without a language is Dutch: the library held
# only Dutch drawings before. A new language needs only its code here and its section on the page.
LANGUAGES = ('nl', 'de')
SOURCE = 'nl'
# The library page warns this many drawings before the limit.
NEARLY_FULL = 20
# Automatic changes name no author.
AUTHOR = 'xPED'
# The first few entry ids predate tracking which original was picked on a slide.
GENERATIONS = 3
# The pass over the courses that existed before and the courses to try again: at most this long per visit.
BACKFILL_SECONDS = 8.0
# A pass that stopped without saying so (a restart) may be taken over after this long.
CLAIM_SECONDS = 300
# Courses whose drawings could not all be kept wait in the marker, the newest this many.
PENDING_MAX = 200
_ROOT = Path(__file__).resolve().parents[2]
_HASHES = ['markupHash', 'mobileHash']
_ENTRY_FIELDS = [*_HASHES, 'autoKey', 'language', 'motion', 'deletedAt', 'sourceDrawingId', 'alt', 'updatedBy']
_STORAGE_ERRORS = (GoogleAPICallError, RuntimeError)
# Firestore compares one field with at most 30 values in one query.
_IN_LIMIT = 30
_FILL_BATCH = 50
# Entries written in one transaction, next to the folder and the marker.
_WRITE_BATCH = 200


@lru_cache(maxsize=4)
def starters(root):
    """The list of drawings that come with the Academy, read once per process."""
    folder = Path(root, 'templates', 'xped_starters', 'drawings')
    return folder, json.loads((folder / 'bibliotheek.json').read_text(encoding='utf-8'))


@lru_cache(maxsize=256)
def starter_markup(folder, name):
    return model.sanitize_svg_markup((folder / name).read_text(encoding='utf-8'), academy=True) if name else ''


def language_of(row):
    """The language of a drawing or folder of the library."""
    value = row.get('language') if isinstance(row, dict) else row
    return value if value in LANGUAGES else SOURCE


def auto_folder(lang):
    """The folder "Uit cursussen" of one language. The Dutch one keeps the id it had before there were languages."""
    return FOLDER if lang == SOURCE else f'{FOLDER}-{lang}'


def _folder_made(lang):
    return 'folderMade' if lang == SOURCE else f'folderMade_{lang}'


def fingerprint(markup):
    return hashlib.sha256(markup.encode('utf-8')).hexdigest()[:32] if markup else ''


def hashes(wide, upright):
    """What the library looks a drawing up by: its wide code and its upright code, each on its own."""
    return {'markupHash': fingerprint(wide or ''), 'mobileHash': fingerprint(upright or '')}


# The studio uses the same checks in xped-drawing-colors.js. Only tracks on
# visible shapes survived cleaning, with an actual change over a positive time.
_COORDS = {'x': ('rect', 'text', 'tspan', 'svg'), 'y': ('rect', 'text', 'tspan', 'svg'),
           'r': ('circle',), 'rx': ('rect', 'ellipse'), 'ry': ('rect', 'ellipse'),
           'cx': ('circle', 'ellipse'), 'cy': ('circle', 'ellipse')}
_TRANSFORMS = {'translate': (1, 2), 'scale': (1, 2), 'rotate': (1, 3), 'skewX': (1,), 'skewY': (1,)}
_NUMBER = re.compile(r'[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?')
_DASH_OFFSET = re.compile(r'([+-]?(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?)(px|%)?')


def _plays(parent, track):
    # A clock value with no unit is measured in seconds.
    duration = re.fullmatch(r'([0-9]*\.?[0-9]+)(?:ms|s)?', track.get('dur', '').strip())
    repeat = track.get('repeatCount', '').strip()
    if not duration or not float(duration[1]) > 0:
        return False
    if repeat not in ('', 'indefinite') and (not re.fullmatch(r'[0-9]*\.?[0-9]+', repeat) or not float(repeat) > 0):
        return False
    key = track.get('attributeName')
    opacity = key in ('opacity', 'fill-opacity', 'stroke-opacity')
    transform = track.tag.endswith('animateTransform')
    kind = (track.get('type') or 'translate').strip() if transform else ''
    if transform:
        if key != 'transform' or kind not in _TRANSFORMS:
            return False
        initial = '1' if kind == 'scale' else '0'
    else:
        if not opacity and key != 'stroke-dashoffset' and parent.tag.rpartition('}')[2] not in _COORDS.get(key, ()):
            return False
        initial = parent.get(key) or ('1' if opacity else '0')
    sequence = track.get('values', '').strip()
    values = sequence.removesuffix(';').split(';') if sequence else [track.get('from') or initial, track.get('to', '')]
    mode = track.get('calcMode')
    timing = track.get('keyTimes', '').strip()
    key_times = timing.removesuffix(';').split(';') if timing else []
    # Paced tracks use distances instead of the supplied clock.
    if key_times and mode != 'paced':
        if len(key_times) != len(values) or not all(_NUMBER.fullmatch(part.strip()) for part in key_times):
            return False
        times = list(map(float, key_times))
        if times[0] != 0 or times[-1] > 1 or (mode != 'discrete' and times[-1] != 1):
            return False
        if any(b < a for a, b in zip(times, times[1:])):
            return False
    # Require one curve per explicit interval. Only spline mode needs curves for implicit times.
    if mode == 'spline' or (key_times and 'keySplines' in track.attrib):
        curves = track.get('keySplines', '').strip().removesuffix(';')
        if not curves or len(curves.split(';')) != len(key_times or values) - 1:
            return False
    frames = set()
    for raw in values:
        if key == 'stroke-dashoffset':
            offset = _DASH_OFFSET.fullmatch(raw.strip())
            if not offset or not math.isfinite(distance := float(offset[1])):
                return False
            # A bare distance and its px equivalent are identical. Zero has no unit.
            frames.add((distance, distance != 0 and offset[2] == '%'))
            continue
        parts = re.split(r'\s*,\s*|\s+', raw.strip())
        if len(parts) not in _TRANSFORMS.get(kind, (1,)) or not all(_NUMBER.fullmatch(v) for v in parts):
            return False
        frame = tuple(map(float, parts))
        if not all(map(math.isfinite, frame)):
            return False
        if len(frame) == 1:
            frame += {'scale': frame, 'translate': (0,), 'rotate': (0, 0)}.get(kind, ())
        frames.add(frame)
    return len(frames) > 1


def has_motion(markup):
    """Classify a sanitised drawing independently of the slide's entrance effect."""
    if not markup or '<animate' not in markup or '<!' in markup:
        return False
    try:
        root = ET.fromstring(markup)
    except (ValueError, ET.ParseError):
        return False
    pending = [root]
    while pending:
        parent = pending.pop()
        for node in parent:
            tag = node.tag.rpartition('}')[2]
            if tag in ('animate', 'animateTransform'):
                if _plays(parent, node):
                    return True
            elif tag not in ('defs', 'clipPath', 'mask', 'title', 'desc'):
                pending.append(node)
    return False


def artwork_index(wide, upright):
    return {**hashes(wide, upright), 'isAnimated': has_motion(wide) or has_motion(upright)}


def animated(row):
    if 'isAnimated' in row:
        return row['isAnimated']
    return has_motion(row.get('svgMarkup')) or has_motion(row.get('svgMarkupMobile'))


def hashes_of(row):
    if 'markupHash' in row:
        return {'markupHash': row['markupHash'], 'mobileHash': row.get('mobileHash', '')}
    return hashes(row.get('svgMarkup') or '', row.get('svgMarkupMobile') or '')


def _digest_id(text):
    return 'tek_auto_' + hashlib.sha256(text.encode('utf-8')).hexdigest()[:16]


def auto_id(key, generation=1):
    """The entry of one drawing on one slide: the same for every version, so edits do not pile up."""
    return _digest_id(key if generation == 1 else f'{key}:{generation}')


def _candidates(drawing):
    """Keep the original slots. Beyond those, use a stable slot for this artwork, independent of its SVG."""
    return [*(auto_id(drawing.key, generation) for generation in range(1, GENERATIONS + 1)),
            _digest_id(f'{drawing.key}#{drawing.language}:{drawing.library_id}')]


@lru_cache(maxsize=1)
def _built_in():
    """The drawings that come with the Academy, by the fingerprint of their wide code. An earlier version of an
    improved drawing counts too: courses made before the improvement still hold it."""
    folder, manifest = starters(str(_ROOT))
    found = {}
    for entry in manifest['drawings']:
        prints = hashes(starter_markup(folder, entry['wide']), starter_markup(folder, entry['phone']))
        found.setdefault(prints['markupHash'], set()).add(prints['mobileHash'])
        for name in entry.get('previous') or []:
            found.setdefault(hashes(starter_markup(folder, name), '')['markupHash'], set()).add('')
    return found


def built_in_prints():
    """The fingerprints of the wide code of the drawings that come with the Academy, in every language and version."""
    return _built_in()


@lru_cache(maxsize=1)
def _built_in_versions():
    """The drawings that come with the Academy in each language, and their wide code by fingerprint, also of earlier
    versions: the group of language versions the code belongs to, its language and the fingerprint of the upright code
    that came with it. An earlier version named by its wide file alone matches on its wide code (None)."""
    folder, manifest = starters(str(_ROOT))
    groups, found = {}, {}
    for entry in manifest['drawings']:
        group, lang = entry.get('original') or entry['key'], language_of(entry.get('language'))
        wide, upright = starter_markup(folder, entry['wide']), starter_markup(folder, entry['phone'])
        groups.setdefault(group, {})[lang] = (wide, upright)
        prints = hashes(wide, upright)
        found[prints['markupHash']] = (group, lang, prints['mobileHash'])
        for earlier in entry.get('previous') or []:
            if isinstance(earlier, dict):
                before = hashes(starter_markup(folder, earlier.get('wide', '')), starter_markup(folder, earlier.get('phone', '')))
                found.setdefault(before['markupHash'], (group, lang, before['mobileHash']))
            else:
                found.setdefault(fingerprint(starter_markup(folder, earlier)), (group, lang, None))
    return groups, found


def built_in_version(wide, upright, lang):
    """The version in `lang` of a drawing that comes with the Academy, as a slide holds it, or None.

    A slide whose upright drawing is not the Academy's own keeps its drawings; one without an upright drawing gets none."""
    groups, found = _built_in_versions()
    match = found.get(fingerprint(wide)) if isinstance(wide, str) and wide else None
    if not match:
        return None
    group, own, upright_print = match
    if own == lang or (upright and upright_print is not None and fingerprint(upright) != upright_print):
        return None
    version = groups[group].get(lang)
    return {'svgMarkup': version[0], 'svgMarkupMobile': version[1] if upright else ''} if version else None


def _slide_artwork(course):
    for module in _entries(course, 'modules'):
        if not module.get('visibleToLearners', True):
            continue
        for step in _entries(module, 'steps'):
            for block in _entries(step, 'blocks'):
                data = block.get('data') if isinstance(block.get('data'), dict) else {}
                if block.get('type') == 'custom_visual' and data.get('preset') == 'custom-svg' and _code(data.get('svgMarkup')):
                    yield data


def _has_words(markup):
    """Same rule as the translator's drawing list. Ignore titles, numbers and single letters."""
    for text in re.findall(r'<text\b[^>]*>(.*?)</text>', markup, re.S):
        if re.search(r'[^\W\d_]{2}', re.sub('<[^>]*>', ' ', text)):
            return True
    return False


def drawing_progress(course, target):
    """One translation per visible slide drawing, including its phone variant."""
    ready = total = 0
    if target in LANGUAGES and target != course.get('defaultLanguage', 'nl'):
        for data in _slide_artwork(course):
            wide, upright = data['svgMarkup'], _code(data.get('svgMarkupMobile'))
            own = (data.get('drawingOverrides') or {}).get(target) or {}
            if _code(own.get('svgMarkup')):
                total += 1
                ready += 1
            elif _has_words(wide) or _has_words(upright):
                total += 1
                ready += bool(built_in_version(wide, upright, target))
    return ready, total


def localize(course, languages=None):
    """The copy of a course that learners, phones and the beamer get: a drawing that comes with the Academy shows its
    version in each language of the course, unless the slide holds a drawing of its own for that language."""
    languages = [lang for lang in (languages or course.get('enabledLanguages') or []) if lang in LANGUAGES]
    for data in _slide_artwork(course):
        own = data.get('drawingOverrides') if isinstance(data.get('drawingOverrides'), dict) else {}
        added = {lang: version for lang in languages if lang not in own
                 and (version := built_in_version(data['svgMarkup'], _code(data.get('svgMarkupMobile')), lang))}
        if added:
            data['drawingOverrides'] = {**own, **added}
    return course


def versions_for(prints, lang):
    """The built-in versions in `lang` of the drawings with these fingerprints ('<wide>.<upright>'), for the editor."""
    groups, found = _built_in_versions()
    result = {}
    for key in prints:
        wide, _, upright = str(key).partition('.')
        match = found.get(wide)
        if not match or match[1] == lang or (upright and match[2] is not None and upright != match[2]):
            continue
        version = groups[match[0]].get(lang)
        if version:
            result[key] = {'svgMarkup': version[0], 'svgMarkupMobile': version[1] if upright else ''}
    return result


@dataclass(frozen=True)
class Drawing:
    """One drawing in a course: on a slide, or as the picture of a choice."""
    key: str
    wide: str
    upright: str
    library_id: str
    title: str
    alt: str
    language: str = SOURCE
    motion: dict = field(default_factory=dict)
    previous: Drawing | None = None

    @cached_property
    def prints(self):
        return hashes(self.wide, self.upright)

    @cached_property
    def version(self):
        """Only this exact edit can retry as an adaptation, even if a different pick later uses the same slide."""
        return fingerprint(json.dumps([self.key, self.language, self.library_id, self.prints,
                                       self.motion, self.alt[:400]], sort_keys=True))

    def held_by(self, row, *, erased=False):
        """True when an entry holds this drawing: the same wide code, and the same upright code if this one has it."""
        prints = hashes_of(row)
        return (prints['markupHash'] == self.prints['markupHash']
                and (not self.upright or prints['mobileHash'] == self.prints['mobileHash'])
                and (erased or self.motion == (row.get('motion') or {})))

    def owns(self, row):
        """Switching a course's source language reuses its slide key, but not the other language's library card."""
        if row.get('autoKey') != self.key or language_of(row) != self.language:
            return False
        if 'sourceDrawingId' in row:
            return row['sourceDrawingId'] == self.library_id
        if row.get('updatedBy') not in (None, AUTHOR) and row.get('alt', '') != self.alt[:400]:
            return False  # A description edited in the library before source ids existed.
        # Older cards had no source id. Only claim one for a library pick if its
        # code matches this version or the immediately preceding slide version.
        return (not self.library_id or self.unchanged(row)
                or bool(self.previous and self.previous.unchanged(row)))

    def unchanged(self, row):
        return (hashes_of(row) == self.prints and self.motion == (row.get('motion') or {})
                and self.alt[:400] == row.get('alt', ''))

    def artwork(self):
        return self.wide, self.upright, self.motion, self.language, self.alt


def _entries(node, key):
    value = node.get(key) if isinstance(node, dict) else None
    return [entry for entry in value if isinstance(entry, dict)] if isinstance(value, list) else []


def _text(value, lang):
    if isinstance(value, dict):
        for code in (lang, 'nl', 'de', *value):
            text = value.get(code)
            if isinstance(text, str) and text.strip():
                return text.strip()
        return ''
    return value.strip() if isinstance(value, str) else ''


def _code(value):
    return value if isinstance(value, str) and value.startswith('<svg') else ''


def _course_id(course):
    return str(course.get('id') or course.get('_id') or '')


def _library_id(value):
    try:
        return model.identifier(value, 'drawing') if value else ''
    except model.ElearningError:
        return ''


def course_drawings(course, block_ids=None):
    """Every drawing a course holds, with the title and description its entry starts with."""
    if not isinstance(course, dict):
        return []
    course_id = _course_id(course)
    lang = course.get('defaultLanguage') or 'nl'
    course_language = language_of(lang)
    course_title = _text(course.get('title'), lang)
    found = []
    for module in _entries(course, 'modules'):
        for step in _entries(module, 'steps'):
            step_title = _text(step.get('title'), lang)
            for block in _entries(step, 'blocks'):
                data = block.get('data') if isinstance(block.get('data'), dict) else {}
                block_id = str(block.get('id') or '')
                if not block_id or (block_ids is not None and block_id not in block_ids):
                    continue
                if block.get('type') == 'custom_visual' and data.get('preset') == 'custom-svg' and _code(data.get('svgMarkup')):
                    alt = _text(data.get('alt'), lang)
                    title = _text(data.get('title'), lang) or step_title or alt or course_title
                    motion = model.normalize_motion(data.get('motion'))
                    found.append(Drawing(f'{course_id}:{block_id}', data['svgMarkup'], _code(data.get('svgMarkupMobile')),
                                         _library_id(data.get('libraryId')), title, alt, course_language, motion))
                    # The slide's own drawing for another language goes to that language's section.
                    own = data.get('drawingOverrides') if isinstance(data.get('drawingOverrides'), dict) else {}
                    for other in LANGUAGES:
                        version = own.get(other) if isinstance(own.get(other), dict) else {}
                        if _code(version.get('svgMarkup')):
                            found.append(Drawing(f'{course_id}:{block_id}@{other}', version['svgMarkup'],
                                                 _code(version.get('svgMarkupMobile')), _library_id(version.get('libraryId')),
                                                 _text(data.get('title'), other) or title, _text(data.get('alt'), other) or alt,
                                                 other, motion))
                # The pictures of a picture question can be drawings too.
                for option in _entries(data, 'options'):
                    media = option.get('media') if isinstance(option.get('media'), dict) else {}
                    if not _code(option.get('svgMarkup')) or media.get('kind', 'none') != 'none' or not option.get('id'):
                        continue
                    alt = _text(option.get('alt'), lang)
                    title = _text(option.get('label'), lang) or step_title or alt or course_title
                    found.append(Drawing(f"{course_id}:{block_id}:{option['id']}", option['svgMarkup'], '', '', title, alt,
                                         course_language))
    return found


class _OutOfTime(Exception):
    pass


class _View:
    """What the library holds for some drawings, read in a few requests, then looked up in memory."""

    def __init__(self, db, rows, gone, count=None):
        self.db = db
        self.rows = rows
        self.gone = gone
        self._count = count

    @classmethod
    def around(cls, db, drawings):
        """The entries that may hold these drawings: by id, and by the fingerprint of their code."""
        ids = sorted({*(drawing.library_id for drawing in drawings if drawing.library_id),
                      *(drawing_id for drawing in drawings for drawing_id in _candidates(drawing))})
        found = db.get_many([f'{DRAWINGS}/{drawing_id}' for drawing_id in ids], fields=_ENTRY_FIELDS)
        rows = {path.rpartition('/')[2]: row for path, row in found.items() if row is not None}
        older = [drawing_id for drawing_id, row in rows.items() if 'markupHash' not in row]
        if older:
            # Kept before entries had fingerprints.
            code = db.get_many([f'{DRAWINGS}/{drawing_id}' for drawing_id in older], fields=['svgMarkup', 'svgMarkupMobile'])
            for path, row in code.items():
                rows[path.rpartition('/')[2]].update(hashes_of(row or {}))
        found = db.get_many([f'{ERASED}/{drawing_id}' for drawing_id in ids], fields=_HASHES)
        gone = {path.rpartition('/')[2]: row for path, row in found.items() if row is not None}
        prints = sorted({drawing.prints['markupHash'] for drawing in drawings})
        for start in range(0, len(prints), _IN_LIMIT):
            chunk = prints[start:start + _IN_LIMIT]
            for row in db.list(DRAWINGS, 'markupHash', chunk, 'in', limit=None, fields=_ENTRY_FIELDS):
                rows[row.pop('_id')] = row
            for row in db.list(ERASED, 'markupHash', chunk, 'in', limit=None, fields=_HASHES):
                gone[row.pop('_id')] = row
        return cls(db, rows, gone)

    @classmethod
    def everything(cls, db, deadline):
        """The whole library, for the pass over every course. Entries kept before entries had fingerprints get them."""
        rows = {row.pop('_id'): row for row in db.list(DRAWINGS, limit=None, fields=_ENTRY_FIELDS)}
        older = [drawing_id for drawing_id, row in rows.items() if 'markupHash' not in row]
        for start in range(0, len(older), _FILL_BATCH):
            if start and time.monotonic() > deadline:
                raise _OutOfTime
            for drawing_id, prints in _fill(db, older[start:start + _FILL_BATCH]).items():
                rows[drawing_id].update(prints)
        gone = {row.pop('_id'): row for row in db.list(ERASED, limit=None, fields=_HASHES)}
        return cls(db, rows, gone, count=len(rows))

    def entry(self, drawing_id):
        return self.rows.get(drawing_id)

    def erased(self, drawing_id):
        return drawing_id in self.gone

    def extra_slot(self, drawing, slot):
        """Only needed after all of the slide's original slots were taken or removed."""
        existing = self.entry(slot)
        if existing and slot != drawing.library_id and drawing.owns(existing):
            return slot, existing
        # A previous release used an id derived from the artwork, which changes
        # with every edit. Reuse an existing card before allocating a new one.
        for row in self.db.list(DRAWINGS, 'autoKey', drawing.key, limit=None, fields=_ENTRY_FIELDS):
            drawing_id = row.pop('_id')
            if drawing_id != drawing.library_id and drawing.owns(row):
                self.rows[drawing_id] = row
                return drawing_id, row
        # Taking over even this source's card in the library must leave the
        # slide a stable next slot, also when the old card was purged.
        while slot == drawing.library_id or self.entry(slot) is not None or self.erased(slot):
            slot = _digest_id(slot + ':next')
            if row := self.db.get(f'{DRAWINGS}/{slot}', fields=_ENTRY_FIELDS):
                self.rows[slot] = row
            elif erased := self.db.get(f'{ERASED}/{slot}', fields=_HASHES):
                self.gone[slot] = erased
        return slot, None

    def elsewhere(self, drawing, own_id, *, adapted=False):
        """True when another entry, or a drawing removed for good, holds this drawing."""
        if any(drawing.held_by(row, erased=True) for row in self.gone.values()):
            return True
        return not adapted and any(drawing.held_by(row) for drawing_id, row in self.rows.items()
                                   if drawing_id != own_id and language_of(row) == drawing.language)

    def count(self):
        if self._count is None:
            self._count = self.db.count(DRAWINGS, [])
        return self._count

    def wrote(self, drawing_id, row, added):
        self.rows[drawing_id] = row
        if added and self._count is not None:
            self._count += 1


def _fill(db, drawing_ids):
    """Index earlier drawings without overwriting concurrent edits or changing author timestamps."""
    paths = {f'{DRAWINGS}/{drawing_id}': drawing_id for drawing_id in drawing_ids}

    def fill(unit):
        current = {path: row for path, row in unit.get_many(list(paths)).items() if row is not None}
        for path, row in current.items():
            if 'markupHash' not in row or 'isAnimated' not in row:
                row.update(artwork_index(row.get('svgMarkup'), row.get('svgMarkupMobile')))
                unit.update_fields(path, {**hashes_of(row), 'isAnimated': row['isAnimated']})
        return {paths[path]: {**hashes_of(row), 'isAnimated': animated(row)} for path, row in current.items()}

    return db.atomic(fill)


def index_older_drawings(db, rows):
    """Fetch code once for pre-animation entries, in bounded transactions."""
    older = {row['_id']: row for row in rows if 'isAnimated' not in row}
    ids = list(older)
    for start in range(0, len(ids), _FILL_BATCH):
        for drawing_id, fields in _fill(db, ids[start:start + _FILL_BATCH]).items():
            older[drawing_id].update(fields)


def _plan(view, drawing, adding=0, *, adapted=False, naming=False):
    """Which entry should hold this drawing, or why none should change. `adding` new entries are planned already."""
    built_in = _built_in().get(drawing.prints['markupHash'])
    if not adapted and not drawing.motion and built_in is not None and (not drawing.upright or drawing.prints['mobileHash'] in built_in):
        return None, 'built_in'
    if drawing.library_id:
        picked = view.entry(drawing.library_id)
        if not adapted and picked is not None and drawing.held_by(picked):
            return None, 'picked'
    *slide_ids, extra_id = _candidates(drawing)
    target = own = None
    for drawing_id in slide_ids:
        if drawing_id == drawing.library_id:
            continue  # An author may have picked a previous automatic version as the new original.
        row = view.entry(drawing_id)
        if row is not None and drawing.owns(row):
            target, own = drawing_id, row
            break
        if row is None and not view.erased(drawing_id):
            target = drawing_id
            break
        # Taken over by an author, or removed for good: this slide never uses that entry again.
    if target is None:
        target, own = view.extra_slot(drawing, extra_id)
    if not naming and own is not None and drawing.unchanged(own):
        return None, 'same'
    if view.elsewhere(drawing, target, adapted=adapted):
        return None, 'elsewhere'
    if own is None:
        return (None, 'full') if view.count() + adding >= MAX_DRAWINGS else (target, 'add')
    return target, 'write'


def _write(db, view, plans, course, *, destination=None):
    """Writes planned entries of one course in one transaction. A version older than the entry's is left out."""
    stamp = studio.now()
    lang = course.get('defaultLanguage') or 'nl'
    source = {'id': _course_id(course), 'title': _text(course.get('title'), lang)[:200]}
    revision = int(course.get('revision') or 0)
    paths = [f'{DRAWINGS}/{drawing_id}' for _drawing, drawing_id in plans]
    removed = [f'{ERASED}/{drawing_id}' for _drawing, drawing_id in plans]

    def write(unit):
        current = unit.get_many(paths)
        gone = unit.get_many(removed)
        if destination and destination.get('folder'):
            chosen = unit.get(f"{FOLDERS}/{destination['folder']}")
            if not chosen or chosen.get('deleting') or language_of(chosen) != plans[0][0].language:
                raise model.ElearningError('This folder is unavailable.', 404)
        adding = sorted({drawing.language for (drawing, _drawing_id), path, erased in zip(plans, paths, removed)
                         if current[path] is None and gone[erased] is None})
        folders = {lang: unit.get(f'{FOLDERS}/{auto_folder(lang)}') for lang in adding}
        marker = (unit.get(MARKER) or {}) if any(not row for row in folders.values()) else None
        outcomes, docs, folder_ids = {}, {}, {}
        for lang, folder in folders.items():
            if folder:
                folder_ids[lang] = '' if folder.get('deleting') else auto_folder(lang)
            elif marker.get(_folder_made(lang)):
                # An author removed the folder: new entries stand without one.
                folder_ids[lang] = ''
            else:
                docs[f'{FOLDERS}/{auto_folder(lang)}'] = {'name': FOLDER_NAMES['nl'], 'names': dict(FOLDER_NAMES),
                                                          **({'language': lang} if lang != SOURCE else {}), 'createdAt': stamp}
                marker = {**marker, _folder_made(lang): True}
                docs[MARKER] = marker
                folder_ids[lang] = auto_folder(lang)
        for (drawing, drawing_id), path, erased in zip(plans, paths, removed):
            row = current[path]
            code = {'svgMarkup': drawing.wide, 'svgMarkupMobile': drawing.upright, **drawing.prints,
                    'isAnimated': has_motion(drawing.wide) or has_motion(drawing.upright),
                    'sourceDrawingId': drawing.library_id, 'alt': drawing.alt[:400],
                    'fromCourse': source, 'courseRevision': revision, 'updatedAt': stamp, 'updatedBy': AUTHOR}
            if drawing.motion:
                code['motion'] = drawing.motion
            # The first slide save and its naming request can arrive separately.
            # A delayed/retried name must not undo an intervening manual move or rename.
            details = destination if not row or row.get('updatedBy') in (None, AUTHOR) else None
            if details:
                code.update(details)
            if row is None:
                if gone[erased] is not None:
                    outcomes[drawing_id] = 'removed'
                    continue
                docs[path] = {'title': (drawing.title or source['title'] or 'Tekening')[:80], 'folder': folder_ids[drawing.language],
                              **code, 'autoKey': drawing.key, 'createdAt': stamp,
                              **({'language': drawing.language} if drawing.language != SOURCE else {})}
                outcomes[drawing_id] = 'added'
            elif not drawing.owns(row):
                outcomes[drawing_id] = 'taken'
            elif int(row.get('courseRevision') or 0) > revision:
                # A later save of the course already wrote a newer version.
                outcomes[drawing_id] = 'older'
            elif drawing.unchanged(row) and all(row.get(k) == v for k, v in (details or {}).items()):
                outcomes[drawing_id] = 'same'
            else:
                # The name and folder stay as authors set them, and a removed entry stays removed.
                docs[path] = {**{key: value for key, value in row.items() if key not in ('_id', 'motion')}, **code}
                outcomes[drawing_id] = 'updated'
        for path, doc in docs.items():
            unit.put(path, doc)
        return outcomes, docs

    outcomes, docs = db.atomic(write)
    for drawing_id, outcome in outcomes.items():
        if outcome in ('added', 'updated'):
            view.wrote(drawing_id, docs[f'{DRAWINGS}/{drawing_id}'], outcome == 'added')
    return outcomes


def keep_slide_version(db, course, block_id, language, title='', folder=''):
    """Name the entry saved with this slide, or retry a failed copy. Never adopt the original."""
    drawing = next((art for art in course_drawings(course, {block_id}) if art.language == language
                    and art.key in (f"{_course_id(course)}:{block_id}", f"{_course_id(course)}:{block_id}@{language}")), None)
    if not drawing:
        raise model.ElearningError('Choose a drawing on this slide.', 400)
    details = {key: value for key, value in (('title', title), ('folder', folder)) if value}
    view = _View.around(db, [drawing])
    target, outcome = _plan(view, drawing, adapted=True, naming=bool(details))
    if not target:
        return {'state': 'unchanged' if outcome == 'same' else 'full' if outcome == 'full' else 'failed'}
    result = _write(db, view, [(drawing, target)], course, destination=details)
    if result[target] == 'same':
        return {'state': 'unchanged'}
    if result[target] not in ('added', 'updated') or view.entry(target).get('deletedAt'):
        return {'state': 'failed'}
    return {'state': 'saved', 'id': target}


def _pending_versions(course_id):
    # Keep a large expedition's retry hints outside the shared work queue.
    return f'{MARKER}/versions/{course_id}'


def keep(db, course, before=None, *, strict=False, view=None, block_ids=None, stored=None, adaptations=None):
    """Keeps every drawing of `course` that is new or changed since `before` in the library. Returns how each went.

    With `strict`, a storage failure is raised, so the caller does not go on without the drawings.
    """
    previous = {d.key: d for d in course_drawings(before, block_ids)} if before else {}

    changed = []
    for drawing in course_drawings(course, block_ids):
        prior = previous.get(drawing.key)
        if prior and drawing.artwork() == prior.artwork():
            continue
        if prior and drawing.library_id and drawing.library_id == prior.library_id and drawing.language == prior.language:
            drawing = replace(drawing, previous=prior)
            if adaptations is not None:
                adaptations.add(drawing.version)
        changed.append(drawing)
    tally = Counter()
    if not changed:
        return tally
    try:
        # A recheck has no 'before' snapshot. It must still distinguish an
        # edited description or removed phone image from an unmodified pick.
        pending = set()
        if before is None and int(course.get('revision') or 0) > 1 and any(d.library_id for d in changed):
            pending = set((db.get(_pending_versions(_course_id(course))) or {}).get('versions', ()))
        view = view or _View.around(db, changed)
        plans, adding = [], 0
        for drawing in changed:
            # New entries of this course count against the room that is left, so one course never passes the limit.
            # A change to a picked drawing (even just removing its phone version or changing its
            # description) belongs in its own entry. Picking or duplicating unchanged art still shares it.
            adapted = drawing.previous is not None or (bool(pending) and drawing.version in pending)
            drawing_id, outcome = _plan(view, drawing, adding, adapted=adapted)
            if drawing_id:
                plans.append((drawing, drawing_id))
                adding += outcome == 'add'
            else:
                tally[outcome] += 1
        for start in range(0, len(plans), _WRITE_BATCH):
            outcomes = _write(db, view, plans[start:start + _WRITE_BATCH], course)
            tally.update(outcomes.values())
            # Only committed entries still visible in the library can be offered as a link.
            if stored is not None:
                stored.extend(key for key, outcome in outcomes.items()
                              if outcome in ('added', 'updated') and not view.entry(key).get('deletedAt'))
    except _STORAGE_ERRORS:
        if strict:
            raise
        logger.warning('The drawings of course %s could not be kept in the library now.', _course_id(course), exc_info=True)
        tally['failed'] += 1
    except Exception:
        logger.exception('The drawings of course %s could not be kept in the library.', _course_id(course))
        tally['failed'] += 1
    if tally['full']:
        logger.warning('The drawings library holds %s drawings; %s drawing(s) of course %s were not kept.',
                       MAX_DRAWINGS, tally['full'], _course_id(course))
    if tally['taken']:
        logger.warning('%s drawing(s) of course %s were not kept: every entry for their slide was taken.',
                       tally['taken'], _course_id(course))
    return tally


def _incomplete(tally):
    return bool(tally['failed'] or tally['full'] or tally['taken'])


def keep_saved(db, course, before=None, *, block_ids=None):
    """After a course was saved: the save has succeeded, whatever happens here.

    A course whose drawings could not all be kept is noted, and a later visit to the drawings tries it again.
    """
    stored, adaptations = [], set()
    try:
        tally = keep(db, course, before, block_ids=block_ids, stored=stored, adaptations=adaptations)
    except Exception:
        logger.warning('Keeping the drawings of course %s in the library did not finish.', _course_id(course), exc_info=True)
        tally = Counter(failed=1)
    if _incomplete(tally):
        _remember(db, course, adaptations)
        return {'state': 'full' if tally['full'] else 'failed'}
    if stored:
        return {'state': 'saved', 'id': stored[0]}
    # Unchanged entries, built-ins and intentional removals need no write. In particular,
    # never report a successful library insertion for a drawing that was removed for good.
    return {'state': 'unchanged'} if tally else None


def keep_before_erase(db, course):
    """Before a course is erased for good. A storage failure stops the erase, which a later attempt resumes."""
    return keep(db, course, strict=True)


def _remember(db, course, adaptations):
    course_id = _course_id(course)
    stamp = studio.now()

    def note(unit):
        marker = unit.get(MARKER) or {}
        pending = {**(marker.get('pending') or {}), course_id: stamp}
        waiting = dict(sorted(pending.items(), key=lambda item: item[1])[-PENDING_MAX:])
        if adaptations and course_id in waiting:
            path = _pending_versions(course_id)
            previous = unit.get(path) or {}
            # Multiple saves may fail before the library becomes available.
            # Keep only editions still on the slide, never the SVG or text.
            versions = set(previous.get('versions', ()))
            if versions and previous.get('revision', 0) <= course.get('revision', 0):
                versions.intersection_update(d.version for d in course_drawings(course) if d.library_id)
            unit.put(path, {'versions': sorted(versions | adaptations),
                            'revision': max(previous.get('revision', 0), course.get('revision', 0))})
        for expired in pending.keys() - waiting.keys():
            unit.delete(_pending_versions(expired))
        unit.put(MARKER, {**marker, 'pending': waiting})

    try:
        db.atomic(note)
    except Exception:
        logger.warning('Course %s was not noted for another try; its drawings are kept when they change or when the course '
                       'is erased.', course_id, exc_info=True)


def catch_up(db, *, budget=None):
    """Keeps the drawings that are not kept yet: once those of every course from before, also in the trash, and the
    courses noted after a failure or while the library was full.

    One visit claims the work, so two visits never do it together. A visit spends at most `BACKFILL_SECONDS` and
    remembers what it finished; the next visit continues. Returns True when nothing is left.
    """
    marker = db.get(MARKER) or {}
    if marker.get('backfilledAt') and (not marker.get('pending') or db.count(DRAWINGS, []) >= MAX_DRAWINGS):
        # Everything is kept, or what waits cannot be kept until there is room.
        return True
    stamp = studio.now()

    def claim(unit):
        current = unit.get(MARKER) or {}
        if stamp - float(current.get('passClaimedAt') or 0) < CLAIM_SECONDS:
            return None
        unit.put(MARKER, {**current, 'passClaimedAt': stamp})
        return current

    claimed = db.atomic(claim)
    if claimed is None:
        return False
    deadline = time.monotonic() + (BACKFILL_SECONDS if budget is None else budget)
    done = set(claimed.get('backfillDone') or [])
    backfilled = bool(claimed.get('backfilledAt'))
    pending = dict(claimed.get('pending') or {})
    finished, resolved, retry, behind = [], set(), set(), set()
    try:
        if not backfilled:
            view = _View.everything(db, deadline)
            waiting = [row['_id'] for row in db.list(COURSES, limit=None, fields=['owner_uid']) if row['_id'] not in done]
            for course_id in waiting:
                if finished and time.monotonic() > deadline:
                    break
                course = db.get(f'{COURSES}/{course_id}')
                if course and _incomplete(keep(db, {**course, 'id': course_id}, strict=True, view=view)):
                    retry.add(course_id)
                finished.append(course_id)
            else:
                backfilled = True
        # The courses to try again get this visit's time when the pass over earlier courses left some, or did nothing.
        if backfilled and pending and (not finished or time.monotonic() <= deadline):
            tried = 0
            for course_id in sorted(pending, key=pending.get):
                if tried and time.monotonic() > deadline:
                    break
                tried += 1
                try:
                    course = db.get(f'{COURSES}/{course_id}')
                    tally = keep(db, {**course, 'id': course_id}, strict=True) if course else Counter()
                except Exception:
                    # It goes to the back of the queue, so it never keeps the others waiting.
                    logger.warning('The drawings of course %s could not be kept again; it is tried after the others.',
                                   course_id, exc_info=True)
                    behind.add(course_id)
                    continue
                if tally['full']:
                    break
                if not _incomplete(tally):
                    resolved.add(course_id)
    except _OutOfTime:
        pass
    except Exception:
        logger.warning('Keeping the drawings of earlier courses stopped; a later visit continues.', exc_info=True)

    def record(unit):
        current = unit.get(MARKER) or {}
        marker = {key: value for key, value in current.items() if key not in ('passClaimedAt', 'backfillDone', 'pending')}
        if backfilled:
            marker['backfilledAt'] = current.get('backfilledAt') or studio.now()
        else:
            marker['backfillDone'] = sorted(done | set(finished))
        # A course noted again after this visit read it stays noted.
        waiting = {course_id: noted for course_id, noted in (current.get('pending') or {}).items()
                   if not (course_id in resolved and noted == pending.get(course_id))}
        waiting.update(dict.fromkeys(retry - waiting.keys(), stamp))
        waiting.update({course_id: stamp for course_id in behind if waiting.get(course_id) == pending.get(course_id)})
        if waiting:
            marker['pending'] = dict(sorted(waiting.items(), key=lambda item: item[1])[-PENDING_MAX:])
        for cleared in (current.get('pending') or {}).keys() - marker.get('pending', {}).keys():
            unit.delete(_pending_versions(cleared))
        unit.put(MARKER, marker)

    try:
        db.atomic(record)
    except Exception:
        logger.warning('The progress of keeping earlier drawings was not saved; a later visit continues.', exc_info=True)
        return False
    return backfilled and not (set(pending) - resolved) and not retry


def capacity(count):
    """How full the library is, for the page: '' , 'nearly' or 'full'."""
    state = 'full' if count >= MAX_DRAWINGS else 'nearly' if count >= MAX_DRAWINGS - NEARLY_FULL else ''
    return {'count': count, 'limit': MAX_DRAWINGS, 'state': state}
