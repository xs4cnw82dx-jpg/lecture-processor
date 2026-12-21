"""The Academy's shared drawings: SVG artwork that every author keeps, sorts into folders and places on slides.

A slide gets a copy of a drawing. Changing or removing a drawing here never changes a course that uses it.
Every drawing in a course also gets an entry here by itself (`academy_drawing_library`).

Drawings and folders belong to a language: the page shows a section per language. A drawing can have a linked
version in another language (`linked`, by language), which a slide shows to learners of that language.
"""
import logging
import re

from flask import Blueprint, current_app, jsonify, request
from google.api_core.exceptions import GoogleAPICallError

from lecture_processor.blueprints.academy_language import language
from lecture_processor.domains.elearning import model
from lecture_processor.runtime.container import get_runtime
from lecture_processor.services import academy_drawing_library as library, elearning_service as studio
from lecture_processor.services.academy_drawing_library import (
    DRAWINGS, ERASED, FOLDERS, LANGUAGES, SOURCE, hashes_of, language_of,
    starter_markup as _starter_markup, starters as _starters,
)

logger = logging.getLogger(__name__)
academy_drawings_bp = Blueprint('academy_drawings', __name__, url_prefix='/api/academy')
SEEDED = 'academy_meta/drawings_seeded'
PROMPTS = 'academy_meta/drawing_prompts'
PROMPT_TYPES = ('drawing', 'animation')
MAX_PROMPT = 10_000
MAX_FOLDERS = 60
MAX_SVG = 45000


@academy_drawings_bp.errorhandler(model.ElearningError)
def _declined(error):
    return jsonify(error=str(error), **({'code': error.code} if error.code else {})), error.status


@academy_drawings_bp.errorhandler(GoogleAPICallError)
def _unavailable(_error):
    return jsonify(error='Cloud saving is temporarily unavailable. Please try again in a moment.'), 503


def _author():
    runtime = get_runtime()
    user = studio.identity(runtime, required=True)
    studio._require_author(runtime, user)
    return runtime, user


@academy_drawings_bp.route('/drawing-prompts', methods=['GET', 'PATCH'])
def drawing_prompts():
    """Signed-in collaborators can compose an instruction even without access to the shared library.

    Only store overrides. A reset returns to the built-in prompt for the target language.
    Never store the author's subject, AI reply or composed prompt here.
    """
    runtime = get_runtime()
    user = studio.identity(runtime, required=True)
    if request.method == 'PATCH':
        studio._require_studio_admin(runtime)
        request.max_content_length = 128 * 1024
        patch = studio.payload()
        if not patch or patch.keys() - set(PROMPT_TYPES):
            raise model.ElearningError('Choose a drawing or an animation prompt.', 400)
        for key, value in patch.items():
            if value is not None:
                if not isinstance(value, str) or not value.strip() or len(value) > MAX_PROMPT:
                    raise model.ElearningError(f'Enter a prompt of up to {MAX_PROMPT} characters.', 400)
                patch[key] = value.strip()

        def update(unit):
            prompts = {**(unit.get(PROMPTS) or {}), **patch}
            unit.put(PROMPTS, {k: prompts[k] for k in PROMPT_TYPES if prompts.get(k)})
            return prompts

        row = studio._store(runtime).atomic(update)
    else:
        row = studio._store(runtime).get(PROMPTS) or {}
    response = jsonify(prompts={key: row.get(key) for key in PROMPT_TYPES},
                       editable=studio._is_studio_admin(runtime, user))
    response.cache_control.no_store = True
    return response


def _version(entry):
    """The version of a drawing that comes with the Academy: 1 unless its manifest says it was improved."""
    return int(entry.get('version') or 1)


def _seed(db, user):
    """Adds the drawings that come with the Academy once. Removing one later keeps it removed.

    A drawing whose manifest `version` went up gets its new code once, but only while it is still the Academy's own:
    an author who changed it keeps the change. Its title, folder and description stay as they are."""
    folder, manifest = _starters(current_app.root_path)
    keys = {entry['key'] for entry in manifest['drawings']}
    improved = {entry['key']: _version(entry) for entry in manifest['drawings'] if _version(entry) > 1}
    marker = db.get(SEEDED) or {}
    known = marker.get('versions') or {}
    # Once every drawing was added and brought up to date, a visit only reads the marker: no files, no transaction.
    if keys <= set(marker.get('keys') or []) and all(int(known.get(key) or 1) >= version for key, version in improved.items()):
        return

    def add(unit):
        marker = unit.get(SEEDED) or {}
        done = set(marker.get('keys') or [])
        versions = dict(marker.get('versions') or {})
        missing = [entry for entry in manifest['drawings'] if entry['key'] not in done]
        newer = [entry for entry in manifest['drawings'] if entry['key'] in done and int(versions.get(entry['key']) or 1) < _version(entry)]
        if not missing and not newer:
            return
        needed = {entry['folder'] for entry in missing}
        folders = {entry['key']: entry for entry in manifest['folders']}
        existing = {key: unit.get(f'{FOLDERS}/map_{key}') for key in needed}
        current = {entry['key']: unit.get(f"{DRAWINGS}/tek_{entry['key']}") for entry in newer}
        # A drawing in another language is linked to the Dutch one it translates, while that one is in the library
        # or is added now.
        adding = {entry['key']: entry for entry in missing}
        originals = {entry['original']: unit.get(f"{DRAWINGS}/tek_{entry['original']}")
                     for entry in missing if entry.get('original') and entry['original'] not in adding}
        # A version that an author already made in that language stays the one the original links to.
        made = {drawing_id: unit.get(f'{DRAWINGS}/{drawing_id}') for row in originals.values() if row
                for drawing_id in _linked(row).values()}
        links = {}
        for entry in missing:
            original, lang = entry.get('original'), language_of(entry.get('language'))
            row = originals.get(original)
            other = made.get(_linked(row).get(lang)) if row else None
            if original in adding or (row and not (other and not other.get('deletedAt'))):
                links.setdefault(original, {})[lang] = f"tek_{entry['key']}"
        stamp = studio.now()
        previous_folders = set(marker.get('folders') or [])
        available = {key for key, row in existing.items() if row and not row.get('deleting')}
        for key in needed:
            if not existing[key] and key not in previous_folders:
                unit.put(f'{FOLDERS}/map_{key}', {'name': folders[key]['name'], **_language_field(folders[key].get('language')),
                                                  'createdAt': stamp})
                available.add(key)
        for entry in missing:
            wide, upright = _starter_markup(folder, entry['wide']), _starter_markup(folder, entry['phone'])
            original = entry.get('original')
            linked = dict(links.get(entry['key']) or {})
            if original in links and links[original].get(language_of(entry.get('language'))) == f"tek_{entry['key']}":
                source = adding.get(original) or originals[original]
                linked[language_of(source.get('language'))] = f'tek_{original}'
            unit.put(f"{DRAWINGS}/tek_{entry['key']}", {
                'title': entry['title'], 'folder': f"map_{entry['folder']}" if entry['folder'] in available else '',
                'alt': entry['alt'][:400],
                'svgMarkup': wide, 'svgMarkupMobile': upright, **library.artwork_index(wide, upright),
                **_language_field(entry.get('language')), **({'linked': linked} if linked else {}),
                'builtIn': entry['key'], 'createdAt': stamp, 'updatedAt': stamp, 'updatedBy': 'xPED',
            })
        linked_now = set()
        for entry in newer:
            row = current[entry['key']]
            # Only the Academy's own copy changes; one an author edited, or that is gone, stays as it is.
            if not row or row.get('builtIn') != entry['key'] or row.get('updatedBy') != 'xPED':
                continue
            wide, upright = _starter_markup(folder, entry['wide']), _starter_markup(folder, entry['phone'])
            kept = {name: value for name, value in row.items() if name != '_id'}
            if links.get(entry['key']) and originals.get(entry['key']):
                # Written whole: the links that are added now go into the same write.
                kept['linked'] = {**_linked(row), **links[entry['key']]}
                linked_now.add(entry['key'])
            unit.put(f"{DRAWINGS}/tek_{entry['key']}", {**kept, 'svgMarkup': wide, 'svgMarkupMobile': upright,
                                                       **library.artwork_index(wide, upright), 'updatedAt': stamp})
        for key, row in originals.items():
            if row and links.get(key) and key not in linked_now:
                unit.update_fields(f'{DRAWINGS}/tek_{key}', {'linked': {**_linked(row), **links[key]}})
        versions.update({entry['key']: _version(entry) for entry in missing + newer})
        unit.put(SEEDED, {'keys': sorted(done | {entry['key'] for entry in missing}),
                          'folders': sorted(previous_folders | needed), 'versions': versions})

    db.atomic(add)


def _language_field(lang):
    """Dutch is the language of an entry without one, as before there were languages."""
    lang = language_of(lang)
    return {} if lang == SOURCE else {'language': lang}


def _trash_version(row):
    # Older trash entries have only a timestamp. A new trash cycle always gets a fresh ID.
    # Course saves can update the artwork while it is in the trash.
    return f"{row.get('trashId') or row['deletedAt']}:{row.get('updatedAt', '')}"


def _summary(row):
    """A drawing without its code: enough for the list, which loads the code of a drawing when it is shown or opened."""
    return {
        'id': row['_id'], 'title': row.get('title', ''), 'folder': row.get('folder', ''), 'alt': row.get('alt', ''),
        # Who changed a drawing stays on the server: the library never shows one author's address to the others.
        'updatedAt': row.get('updatedAt'), 'builtIn': bool(row.get('builtIn')),
        'language': language_of(row), 'linked': _linked(row), 'isAnimated': library.animated(row),
        # The code of a drawing that comes with the Academy: a slide shows its versions in other languages by itself.
        'builtInCode': row.get('markupHash') in library.built_in_prints(),
        **({'deletedAt': row['deletedAt'], 'trashVersion': _trash_version(row)} if row.get('deletedAt') else {}),
        # The course a drawing came from by itself, so the library can say so.
        **({'fromCourse': _source(row['fromCourse'])} if isinstance(row.get('fromCourse'), dict) else {}),
    }


def _linked(row):
    linked = row.get('linked') if isinstance(row.get('linked'), dict) else {}
    return {lang: drawing_id for lang, drawing_id in linked.items() if lang in LANGUAGES and isinstance(drawing_id, str)}


def _source(course):
    return {'id': str(course.get('id') or ''), 'title': str(course.get('title') or '')}


def _public(row):
    return {**_summary(row), 'svgMarkup': row.get('svgMarkup', ''), 'svgMarkupMobile': row.get('svgMarkupMobile', ''),
            **({'motion': row['motion']} if row.get('motion') else {})}


SUMMARY_FIELDS = ['title', 'folder', 'alt', 'updatedAt', 'builtIn', 'deletedAt', 'trashId', 'fromCourse', 'language', 'linked',
                  'markupHash', 'isAnimated']
MAX_CODES = 40


@academy_drawings_bp.get('/drawings')
def list_drawings():
    runtime, user = _author()
    db = studio._store(runtime)
    if request.args.get('ids') is not None:
        # The code of the drawings a page shows now, for their pictures.
        ids = [model.identifier(value, 'drawing') for value in request.args['ids'].split(',') if value][:MAX_CODES]
        paths = {f'{DRAWINGS}/{drawing_id}': drawing_id for drawing_id in ids}
        rows = db.get_many(list(paths))
        return jsonify(drawings=[_public({**row, '_id': drawing_id}) for path, drawing_id in paths.items()
                                 if (row := rows.get(path)) is not None])
    _seed(db, user)
    try:
        # The drawings of the courses from before drawings were kept by themselves, and of courses to try again.
        library.catch_up(db)
    except Exception:
        logger.warning('Keeping the drawings of earlier courses did not run; a later visit tries again.', exc_info=True)
    # ?light=1 leaves out the code of every drawing; without it the list keeps its earlier, complete form.
    light = request.args.get('light') == '1'
    rows = db.list(DRAWINGS, limit=None, fields=SUMMARY_FIELDS if light else None)
    if light:
        library.index_older_drawings(db, rows)
    shown = _summary if light else _public
    folders, closing = [], []
    for row in sorted(db.list(FOLDERS, limit=None), key=lambda row: (_folder_label(row).casefold(), row['_id'])):
        target = closing if row.get('deleting') else folders
        target.append(_folder_info(row['_id'], row))
    kept = [row for row in rows if not row.get('deletedAt')]
    for folder in folders:
        folder['count'] = sum(1 for row in kept if row.get('folder') == folder['id'])
    order = lambda row: (str(row.get('title', '')).casefold(), row['_id'])  # noqa: E731
    return jsonify(
        folders=folders, closingFolders=closing,
        # Removed drawings count too, until they are removed for good.
        capacity=library.capacity(len(rows)),
        drawings=[shown(row) for row in sorted(kept, key=order)],
        removed=[shown(row) for row in sorted((row for row in rows if row.get('deletedAt')), key=lambda row: -row['deletedAt'])],
    )


def _folder_label(row):
    """A folder the Academy made has a name in each language until an author renames it."""
    names = row.get('names') if isinstance(row.get('names'), dict) else {}
    return names.get(language()) or row.get('name', '')


def _folder_info(folder_id, row):
    folder = {'id': folder_id, 'name': _folder_label(row)}
    if not row.get('deleting'):
        folder['language'] = language_of(row)
        if row.get('color'):
            folder['color'] = row['color']
    return folder


@academy_drawings_bp.get('/drawings/<drawing_id>')
def get_drawing(drawing_id):
    runtime, _ = _author()
    drawing_id = model.identifier(drawing_id, 'drawing')
    row = studio._store(runtime).get(f'{DRAWINGS}/{drawing_id}')
    if not row:
        raise model.ElearningError('This drawing is unavailable.', 404)
    return jsonify(drawing=_public({**row, '_id': drawing_id}))


@academy_drawings_bp.post('/expeditions/<expedition_id>/drawings/keep')
def keep_course_drawings(expedition_id):
    """Retry a copy or verify it before removal. Only the stored course at this revision supplies artwork."""
    runtime = get_runtime()
    db, course, _, who, _ = studio.access(runtime, expedition_id, 'edit')
    data = studio.payload()
    studio._assert_lease(course, who, data)
    blocks = data.get('blocks')
    if blocks is not None:
        if not isinstance(blocks, list) or not blocks:
            raise model.ElearningError('Choose a block.', 400)
        blocks = {model.identifier(value, 'block') for value in blocks}
    destination = data.get('destination')
    if destination is not None:
        if not isinstance(destination, dict) or not blocks or len(blocks) != 1:
            raise model.ElearningError('Choose one drawing on this slide.', 400)
        title = destination.get('title', '')
        if not isinstance(title, str) or len(title.strip()) > 80:
            raise model.ElearningError('Choose a shorter title.', 400)
        folder = model.identifier(destination['folder'], 'folder') if destination.get('folder') else ''
        result = library.keep_slide_version(db, {**course, 'id': expedition_id}, next(iter(blocks)),
                                            _language(destination), title.strip(), folder)
        return jsonify(drawingRetention=result)
    result = library.keep_saved(db, {**course, 'id': expedition_id}, block_ids=blocks)
    return jsonify(drawingRetention=result or {'state': 'unchanged'})


def _svg(data, key, required):
    raw = data.get(key, '')
    if not isinstance(raw, str):
        raise model.ElearningError('Paste the code of a drawing.', 400)
    raw = raw.strip()
    if len(raw) > MAX_SVG:
        raise model.ElearningError(f'A drawing can have at most {MAX_SVG} characters.', 400)
    clean = model.sanitize_svg_markup(raw, academy=True)
    if raw and not clean:
        raise model.ElearningError('This code is not a drawing. Paste code that starts with <svg and ends with </svg>.', 400)
    if len(clean) > MAX_SVG:
        # Cleaning can add a few characters; a course stores the cleaned code.
        raise model.ElearningError(f'A drawing can have at most {MAX_SVG} characters.', 400)
    if required and not clean:
        raise model.ElearningError('Paste the code of a drawing.', 400)
    return clean, model.svg_removals(raw, academy=True) if raw else []


def _language(data):
    lang = data.get('language') or SOURCE
    if lang not in LANGUAGES:
        raise model.ElearningError('Choose the language of this drawing.', 400)
    return lang


def _fields(unit, data, lang):
    title = data.get('title')
    if not isinstance(title, str) or not title.strip() or len(title.strip()) > 80:
        raise model.ElearningError('Give the drawing a title of 1 to 80 characters.', 400)
    folder = data.get('folder') or ''
    if folder:
        folder = model.identifier(folder, 'folder')
        selected = unit.get(f'{FOLDERS}/{folder}')
        # A folder holds the drawings of one language.
        if not selected or selected.get('deleting') or language_of(selected) != lang:
            raise model.ElearningError('This folder is unavailable.', 404)
    alt = data.get('alt') or ''
    if not isinstance(alt, str) or len(alt) > 400:
        raise model.ElearningError('A description can have at most 400 characters.', 400)
    wide, removed = _svg(data, 'svgMarkup', True)
    upright, removed_upright = _svg(data, 'svgMarkupMobile', False)
    motion = model.normalize_motion(data.get('motion'))
    return {'title': title.strip(), 'folder': folder, 'alt': alt.strip(), 'svgMarkup': wide,
            'svgMarkupMobile': upright, **({'motion': motion} if motion else {}),
            **library.artwork_index(wide, upright)}, sorted(set(removed) | set(removed_upright))


def _slide_entry(unit, data, fields, lang):
    """The entry a slide's drawing already got by itself, when the author now keeps that same drawing here."""
    origin = data.get('fromSlide')
    if not isinstance(origin, dict):
        return None, None
    try:
        key = f"{model.identifier(origin.get('course'), 'course')}:{model.identifier(origin.get('block'), 'block')}"
    except model.ElearningError:
        return None, None
    if origin.get('language') in LANGUAGES:
        # The slide's own drawing for one language.
        key += f"@{origin['language']}"
    # A slide can have retained several different originals. The matching
    # version can be beyond the early slots or follow a permanently removed one.
    candidates = unit.list(DRAWINGS, 'autoKey', key, limit=None, fields=[
        'markupHash', 'mobileHash', 'language', 'deletedAt', 'motion', 'courseRevision'])
    for row in sorted(candidates, key=lambda row: row.get('courseRevision', 0), reverse=True):
        if (language_of(row) != lang or row.get('deletedAt')
                or (row.get('motion') or {}) != (fields.get('motion') or {})):
            continue
        if 'markupHash' in row and hashes_of(row) != hashes_of(fields):
            continue
        current = unit.get(f"{DRAWINGS}/{row['_id']}")
        if current and hashes_of(current) == hashes_of(fields):
            return row['_id'], current
    return None, None


@academy_drawings_bp.post('/drawings')
def create_drawing():
    runtime, user = _author()
    data = studio.payload()
    db = studio._store(runtime)
    drawing_id = model.new_id('tek')
    result = {}

    lang = _language(data)

    def create(unit):
        studio._require_author(runtime, user, unit)
        fields, removed = _fields(unit, data, lang)
        stamp = studio.now()
        adopted, current = _slide_entry(unit, data, fields, lang)
        if adopted:
            # Kept by hand after it was kept by itself: one entry, now with the name and folder the author chose,
            # that a later version of the slide no longer replaces.
            doc = {**{key: value for key, value in current.items() if key not in ('_id', 'autoKey')}, **fields,
                   'updatedAt': stamp, 'updatedBy': studio._verified_member_email(user)}
            unit.put(f'{DRAWINGS}/{adopted}', doc)
            result.update(drawing=_public({**doc, '_id': adopted}), removed=removed)
            return
        if len(unit.list(DRAWINGS, limit=library.MAX_DRAWINGS + 1, fields=['title'])) >= library.MAX_DRAWINGS:
            raise model.ElearningError(f'The library holds at most {library.MAX_DRAWINGS} drawings.', 409, code='library_full')
        doc = {**fields, **_language_field(lang), 'createdAt': stamp, 'updatedAt': stamp,
               'updatedBy': studio._verified_member_email(user)}
        unit.put(f'{DRAWINGS}/{drawing_id}', doc)
        result.update(drawing=_public({**doc, '_id': drawing_id}), removed=removed)

    db.atomic(create)
    return jsonify(result), 201


@academy_drawings_bp.route('/drawings/<drawing_id>', methods=['PUT', 'DELETE'])
def change_drawing(drawing_id):
    runtime, user = _author()
    drawing_id = model.identifier(drawing_id, 'drawing')
    path = f'{DRAWINGS}/{drawing_id}'
    data = studio.payload() if request.method == 'PUT' else {}
    db = studio._store(runtime)
    result = {}

    def change(unit):
        studio._require_author(runtime, user, unit)
        current = unit.get(path)
        if not current:
            raise model.ElearningError('This drawing is unavailable.', 404)
        if request.method == 'DELETE':
            if not current.get('deletedAt'):
                unit.update_fields(path, {'deletedAt': studio.now(), 'deletedBy': studio._verified_member_email(user),
                                          'trashId': model.new_id('trash')})
            result['removed'] = True
            return
        if current.get('deletedAt'):
            raise model.ElearningError('Put this drawing back before you change it.', 409)
        publish = data.get('replaceOriginal') is True
        if publish and (data.get('baseUpdatedAt') is None or data.get('language') != language_of(current)):
            raise model.ElearningError('Check the original drawing before updating it.', 409, code='drawing_changed')
        if _changed_since(current, data.get('baseUpdatedAt')):
            # Someone saved this drawing after the author opened it: keep their version.
            result.update(changed=True, drawing=_summary({**current, '_id': drawing_id}))
            return
        # A slide can explicitly replace the artwork, never the original's name, folder or language links.
        values = {'alt': current.get('alt', ''), **data}
        if publish:
            values.update(title=current['title'], folder=current.get('folder'))
        fields, removed = _fields(unit, values, language_of(current))
        doc = {**current, **fields, 'updatedAt': studio.now(), 'updatedBy': studio._verified_member_email(user)}
        doc.pop('_id', None)
        if publish and not fields.get('motion'):
            doc.pop('motion', None)
        if (publish or hashes_of(current) != hashes_of(fields) or current.get('motion') != doc.get('motion')
                or current.get('alt', '') != doc['alt']):
            # A drawing from a course that an author changes here is the library's own from now on.
            doc.pop('autoKey', None)
        unit.put(path, doc)
        result.update(drawing=_public({**doc, '_id': drawing_id}), removed=removed)

    db.atomic(change)
    if result.get('changed'):
        return jsonify(error='Someone else changed this drawing after you opened it.', code='drawing_changed',
                       drawing=result['drawing']), 409
    return jsonify(result)


@academy_drawings_bp.delete('/drawings/<drawing_id>/purge')
def purge_drawing(drawing_id):
    runtime, _ = _author()
    drawing_id = model.identifier(drawing_id, 'drawing')
    version = studio.payload().get('trashVersion')
    if not isinstance(version, str) or not version:
        raise model.ElearningError('Confirm the drawing in the trash first.', 400)
    path = f'{DRAWINGS}/{drawing_id}'
    erased = f'{ERASED}/{drawing_id}'

    def purge(unit):
        current = unit.get(path)
        if current is None:
            if (unit.get(erased) or {}).get('trashVersion') == version:
                return
            raise model.ElearningError('This drawing is unavailable.', 404)
        if not current.get('deletedAt') or _trash_version(current) != version:
            raise model.ElearningError('The drawing changed after you opened the trash.', 409, code='drawing_trash_changed')
        # Its versions in other languages stay, without the link to this one.
        own = language_of(current)
        versions = {other: unit.get(f'{DRAWINGS}/{other}') for other in _linked(current).values() if other != drawing_id}
        for other, row in versions.items():
            if row and _linked(row).get(own) == drawing_id:
                unit.update_fields(f'{DRAWINGS}/{other}', {'linked': {lang: value for lang, value in _linked(row).items() if lang != own}})
        unit.delete(path)
        unit.put(erased, {**hashes_of(current), 'erasedAt': studio.now(), 'trashVersion': version})

    studio._store(runtime).atomic(purge)
    return jsonify(deleted=True)


def _changed_since(current, base):
    """True when the drawing was saved after the version the author started from. Older pages send no version."""
    if base is None:
        return False
    if isinstance(base, bool) or not isinstance(base, (int, float)):
        raise model.ElearningError('This drawing version is not valid.', 400)
    # Saved times travel as JSON numbers, which keep their exact value both ways.
    return float(current.get('updatedAt') or 0) != float(base)


@academy_drawings_bp.post('/drawings/<drawing_id>/restore')
def restore_drawing(drawing_id):
    runtime, _ = _author()
    path = f"{DRAWINGS}/{model.identifier(drawing_id, 'drawing')}"
    db = studio._store(runtime)
    result = {}

    def restore(unit):
        current = unit.get(path)
        if not current:
            raise model.ElearningError('This drawing is unavailable.', 404)
        doc = {key: value for key, value in current.items() if key not in ('deletedAt', 'deletedBy', 'trashId', '_id')}
        # A drawing whose folder is gone comes back without a folder.
        if doc.get('folder'):
            folder = unit.get(f"{FOLDERS}/{doc['folder']}")
            if not folder or folder.get('deleting'):
                doc['folder'] = ''
        unit.put(path, doc)
        result['drawing'] = _public({**doc, '_id': drawing_id})

    db.atomic(restore)
    return jsonify(result)


@academy_drawings_bp.post('/drawings/<drawing_id>/versions')
def make_version(drawing_id):
    """A drawing in another language, linked to this one: as the author made it (title, code, folder), or a copy.
    A drawing that has a version in that language gets that one back, unless it is removed: then the new one takes its
    place. The editor sends the version when the author saves it, so a version the author did not keep never exists."""
    runtime, user = _author()
    drawing_id = model.identifier(drawing_id, 'drawing')
    data = studio.payload()
    target = _language(data)
    db = studio._store(runtime)
    new_id = model.new_id('tek')
    result = {}

    def make(unit):
        studio._require_author(runtime, user, unit)
        source = unit.get(f'{DRAWINGS}/{drawing_id}')
        if not source or source.get('deletedAt'):
            raise model.ElearningError('This drawing is unavailable.', 404)
        own = language_of(source)
        if own == target:
            raise model.ElearningError('This drawing is already in that language.', 400)
        linked = _linked(source)
        existing = unit.get(f'{DRAWINGS}/{linked[target]}') if linked.get(target) else None
        if existing and not existing.get('deletedAt'):
            if 'svgMarkup' in data:
                # Someone made it in the meantime: the author's version does not replace theirs.
                raise model.ElearningError('This drawing already has a version in that language.', 409, code='version_exists')
            result.update(drawing=_public({**existing, '_id': linked[target]}), existing=True)
            return
        if len(unit.list(DRAWINGS, limit=library.MAX_DRAWINGS + 1, fields=['title'])) >= library.MAX_DRAWINGS:
            raise model.ElearningError(f'The library holds at most {library.MAX_DRAWINGS} drawings.', 409, code='library_full')
        # The folder of the same name in the other language, as the Academy's own folders have.
        folder = f"{source.get('folder')}-{target}" if source.get('folder') else ''
        counterpart = unit.get(f'{FOLDERS}/{folder}') if folder else None
        if not counterpart or counterpart.get('deleting') or language_of(counterpart) != target:
            folder = ''
        stamp = studio.now()
        if 'svgMarkup' in data:
            # The version as the author made it, in the folder they chose, or the counterpart of the drawing's folder.
            doc, removed = _fields(unit, {**data, 'folder': data.get('folder') or ''}, target)
            folder = doc['folder'] or ('' if 'folder' in data else folder)
            result['removed'] = removed
        else:
            doc = {key: source[key] for key in ('title', 'alt', 'svgMarkup', 'svgMarkupMobile', 'motion') if key in source}
        doc.update({**library.artwork_index(doc.get('svgMarkup', ''), doc.get('svgMarkupMobile', '')), 'folder': folder,
                    **_language_field(target), 'linked': {own: drawing_id}, 'createdAt': stamp, 'updatedAt': stamp,
                    'updatedBy': studio._verified_member_email(user)})
        unit.put(f'{DRAWINGS}/{new_id}', doc)
        unit.update_fields(f'{DRAWINGS}/{drawing_id}', {'linked': {**linked, target: new_id}})
        result.update(drawing=_public({**doc, '_id': new_id}))

    db.atomic(make)
    return jsonify(result), 200 if result.get('existing') else 201


@academy_drawings_bp.get('/drawing-versions')
def built_in_versions():
    """The versions in one language of drawings that come with the Academy, by the fingerprints of a slide's codes.
    The editor shows them as learners of that language see them. Only drawings that ship with the Academy."""
    lang = request.args.get('language') or ''
    if lang not in LANGUAGES:
        raise model.ElearningError('Choose a language.', 400)
    prints = [value for value in (request.args.get('prints') or '').split(',') if value][:MAX_CODES]
    return jsonify(versions=library.versions_for(prints, lang))


def _folder_fields(data, *, creating=False):
    fields = {}
    if creating or 'name' in data or 'color' not in data:
        name = data.get('name')
        if not isinstance(name, str) or not name.strip() or len(name.strip()) > 60:
            raise model.ElearningError('Enter a folder name of 1 to 60 characters.', 400)
        fields['name'] = name.strip()
    if 'color' in data:
        color = data['color']
        if not isinstance(color, str) or (color and not re.fullmatch(r'#[a-fA-F0-9]{6}', color)):
            raise model.ElearningError('Choose a valid folder color.', 400)
        fields['color'] = color.lower()
    return fields


@academy_drawings_bp.post('/drawing-folders')
def create_folder():
    runtime, _ = _author()
    data = studio.payload()
    lang = _language(data)
    fields = {**_folder_fields(data, creating=True), **_language_field(lang)}
    db = studio._store(runtime)
    folder_id = model.new_id('map')

    def create(unit):
        folders = unit.list(FOLDERS, limit=None, fields=['deleting'])
        if sum(not row.get('deleting') for row in folders) >= MAX_FOLDERS:
            raise model.ElearningError(f'There can be at most {MAX_FOLDERS} folders.', 409)
        unit.put(f'{FOLDERS}/{folder_id}', {**fields, 'createdAt': studio.now()})

    db.atomic(create)
    return jsonify(folder={**_folder_info(folder_id, fields), 'count': 0}), 201


@academy_drawings_bp.route('/drawing-folders/<folder_id>', methods=['PATCH', 'DELETE'])
def change_folder(folder_id):
    runtime, _ = _author()
    folder_id = model.identifier(folder_id, 'folder')
    path = f'{FOLDERS}/{folder_id}'
    editing = request.method == 'PATCH'
    changes = _folder_fields(studio.payload()) if editing else {}
    db = studio._store(runtime)
    def claim(unit):
        folder = unit.get(path)
        if not folder:
            if not editing:
                return False
            raise model.ElearningError('This folder is unavailable.', 404)
        if not editing:
            unit.update_fields(path, {'deleting': True})
        elif folder.get('deleting'):
            raise model.ElearningError('This folder is being removed.', 409)
        else:
            # A colour-only edit preserves translated names on automatic folders.
            if 'name' in changes:
                folder.pop('names', None)
            unit.update_fields(path, changes, remove=('names',) if 'name' in changes else ())
            return _folder_info(folder_id, {**folder, **changes})
        return True

    result = db.atomic(claim)
    if not result:
        return jsonify(ok=True)
    if editing:
        return jsonify(folder=result)
    # Each drawing may have moved again after the query. A failed cleanup resumes on the next DELETE.
    def unfile(unit, drawing_path):
        current = unit.get(drawing_path, fields=['folder'])
        if current and current.get('folder') == folder_id:
            unit.update_fields(drawing_path, {'folder': ''})

    for row in db.list(DRAWINGS, 'folder', folder_id, limit=None, fields=['folder']):
        drawing_path = f"{DRAWINGS}/{row['_id']}"
        db.atomic(lambda unit, path=drawing_path: unfile(unit, path))
    db.delete(path)
    return jsonify(ok=True)
