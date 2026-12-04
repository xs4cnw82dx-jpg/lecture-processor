"""The Academy's shared drawings: SVG artwork that every author keeps, sorts into folders and places on slides.

A slide gets a copy of a drawing. Changing or removing a drawing here never changes a course that uses it.
"""
from functools import lru_cache
import json
from pathlib import Path

from flask import Blueprint, current_app, jsonify, request
from google.api_core.exceptions import GoogleAPICallError

from lecture_processor.domains.elearning import model
from lecture_processor.runtime.container import get_runtime
from lecture_processor.services import elearning_service as studio

academy_drawings_bp = Blueprint('academy_drawings', __name__, url_prefix='/api/academy')
DRAWINGS = 'academy_drawings'
FOLDERS = 'academy_drawing_folders'
SEEDED = 'academy_meta/drawings_seeded'
MAX_DRAWINGS = 500
MAX_FOLDERS = 60
MAX_SVG = 45000


@academy_drawings_bp.errorhandler(model.ElearningError)
def _declined(error):
    return jsonify(error=str(error)), error.status


@academy_drawings_bp.errorhandler(GoogleAPICallError)
def _unavailable(_error):
    return jsonify(error='Cloud saving is temporarily unavailable. Please try again in a moment.'), 503


def _author():
    runtime = get_runtime()
    user = studio.identity(runtime, required=True)
    studio._require_author(runtime, user)
    return runtime, user


@lru_cache(maxsize=4)
def _starters(root):
    """The list of drawings that come with the Academy, read once per process."""
    folder = Path(root, 'templates', 'xped_starters', 'drawings')
    return folder, json.loads((folder / 'bibliotheek.json').read_text(encoding='utf-8'))


@lru_cache(maxsize=256)
def _starter_markup(folder, name):
    return model.sanitize_svg_markup((folder / name).read_text(encoding='utf-8')) if name else ''


def _seed(db, user):
    """Adds the drawings that come with the Academy once. Removing one later keeps it removed."""
    folder, manifest = _starters(current_app.root_path)
    keys = {entry['key'] for entry in manifest['drawings']}
    # Once every drawing was added, a visit only reads the marker: no files, no cleaning, no transaction.
    if keys <= set((db.get(SEEDED) or {}).get('keys') or []):
        return

    def add(unit):
        marker = unit.get(SEEDED) or {}
        done = set(marker.get('keys') or [])
        missing = [entry for entry in manifest['drawings'] if entry['key'] not in done]
        if not missing:
            return
        needed = {entry['folder'] for entry in missing}
        folders = {entry['key']: entry['name'] for entry in manifest['folders']}
        existing = {key: unit.get(f'{FOLDERS}/map_{key}') for key in needed}
        stamp = studio.now()
        for key in needed:
            if not existing[key] and key not in set(marker.get('folders') or []):
                unit.put(f'{FOLDERS}/map_{key}', {'name': folders[key], 'createdAt': stamp})
        for entry in missing:
            unit.put(f"{DRAWINGS}/tek_{entry['key']}", {
                'title': entry['title'], 'folder': f"map_{entry['folder']}", 'alt': entry['alt'][:400],
                'svgMarkup': _starter_markup(folder, entry['wide']), 'svgMarkupMobile': _starter_markup(folder, entry['phone']),
                'builtIn': entry['key'], 'createdAt': stamp, 'updatedAt': stamp, 'updatedBy': 'xPED',
            })
        unit.put(SEEDED, {'keys': sorted(done | {entry['key'] for entry in missing}),
                          'folders': sorted(set(marker.get('folders') or []) | needed)})

    db.atomic(add)


def _summary(row):
    """A drawing without its code: enough for the list, which loads the code of a drawing when it is shown or opened."""
    return {
        'id': row['_id'], 'title': row.get('title', ''), 'folder': row.get('folder', ''), 'alt': row.get('alt', ''),
        'updatedAt': row.get('updatedAt'), 'updatedBy': row.get('updatedBy', ''), 'builtIn': bool(row.get('builtIn')),
        **({'deletedAt': row['deletedAt']} if row.get('deletedAt') else {}),
    }


def _public(row):
    return {**_summary(row), 'svgMarkup': row.get('svgMarkup', ''), 'svgMarkupMobile': row.get('svgMarkupMobile', '')}


SUMMARY_FIELDS = ['title', 'folder', 'alt', 'updatedAt', 'updatedBy', 'builtIn', 'deletedAt']
MAX_CODES = 40


@academy_drawings_bp.get('/drawings')
def list_drawings():
    runtime, user = _author()
    db = studio._store(runtime)
    if request.args.get('ids') is not None:
        # The code of the drawings a page shows now, for their pictures.
        ids = [model.identifier(value, 'drawing') for value in request.args['ids'].split(',') if value][:MAX_CODES]
        rows = ((drawing_id, db.get(f'{DRAWINGS}/{drawing_id}')) for drawing_id in dict.fromkeys(ids))
        return jsonify(drawings=[_public({**row, '_id': drawing_id}) for drawing_id, row in rows if row])
    _seed(db, user)
    # ?light=1 leaves out the code of every drawing; without it the list keeps its earlier, complete form.
    light = request.args.get('light') == '1'
    rows = db.list(DRAWINGS, limit=None, fields=SUMMARY_FIELDS if light else None)
    shown = _summary if light else _public
    folders = sorted(({'id': row['_id'], 'name': row.get('name', '')} for row in db.list(FOLDERS, limit=None)),
                     key=lambda folder: (folder['name'].casefold(), folder['id']))
    kept = [row for row in rows if not row.get('deletedAt')]
    for folder in folders:
        folder['count'] = sum(1 for row in kept if row.get('folder') == folder['id'])
    order = lambda row: (str(row.get('title', '')).casefold(), row['_id'])  # noqa: E731
    return jsonify(
        folders=folders,
        drawings=[shown(row) for row in sorted(kept, key=order)],
        removed=[shown(row) for row in sorted((row for row in rows if row.get('deletedAt')), key=lambda row: -row['deletedAt'])],
    )


@academy_drawings_bp.get('/drawings/<drawing_id>')
def get_drawing(drawing_id):
    runtime, _ = _author()
    drawing_id = model.identifier(drawing_id, 'drawing')
    row = studio._store(runtime).get(f'{DRAWINGS}/{drawing_id}')
    if not row:
        raise model.ElearningError('This drawing is unavailable.', 404)
    return jsonify(drawing=_public({**row, '_id': drawing_id}))


def _svg(data, key, required):
    raw = data.get(key, '')
    if not isinstance(raw, str):
        raise model.ElearningError('Paste the code of a drawing.', 400)
    raw = raw.strip()
    if len(raw) > MAX_SVG:
        raise model.ElearningError(f'A drawing can have at most {MAX_SVG} characters.', 400)
    clean = model.sanitize_svg_markup(raw)
    if raw and not clean:
        raise model.ElearningError('This code is not a drawing. Paste code that starts with <svg and ends with </svg>.', 400)
    if len(clean) > MAX_SVG:
        # Cleaning can add a few characters; a course stores the cleaned code.
        raise model.ElearningError(f'A drawing can have at most {MAX_SVG} characters.', 400)
    if required and not clean:
        raise model.ElearningError('Paste the code of a drawing.', 400)
    return clean, model.svg_removals(raw) if raw else []


def _fields(unit, data):
    title = data.get('title')
    if not isinstance(title, str) or not title.strip() or len(title.strip()) > 80:
        raise model.ElearningError('Give the drawing a title of 1 to 80 characters.', 400)
    folder = data.get('folder') or ''
    if folder:
        folder = model.identifier(folder, 'folder')
        if not unit.get(f'{FOLDERS}/{folder}'):
            raise model.ElearningError('This folder is unavailable.', 404)
    alt = data.get('alt') or ''
    if not isinstance(alt, str) or len(alt) > 400:
        raise model.ElearningError('A description can have at most 400 characters.', 400)
    wide, removed = _svg(data, 'svgMarkup', True)
    upright, removed_upright = _svg(data, 'svgMarkupMobile', False)
    return {'title': title.strip(), 'folder': folder, 'alt': alt.strip(), 'svgMarkup': wide,
            'svgMarkupMobile': upright}, sorted(set(removed) | set(removed_upright))


@academy_drawings_bp.post('/drawings')
def create_drawing():
    runtime, user = _author()
    data = studio.payload()
    db = studio._store(runtime)
    drawing_id = model.new_id('tek')
    result = {}

    def create(unit):
        fields, removed = _fields(unit, data)
        if len(unit.list(DRAWINGS, limit=MAX_DRAWINGS + 1, fields=['title'])) >= MAX_DRAWINGS:
            raise model.ElearningError(f'The library holds at most {MAX_DRAWINGS} drawings.', 409)
        stamp = studio.now()
        doc = {**fields, 'createdAt': stamp, 'updatedAt': stamp, 'updatedBy': studio._verified_member_email(user)}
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
        current = unit.get(path)
        if not current:
            raise model.ElearningError('This drawing is unavailable.', 404)
        if request.method == 'DELETE':
            if current.get('deletedAt'):
                # A second removal, from the list of removed drawings, is final.
                unit.delete(path)
                result['deleted'] = True
            else:
                unit.put(path, {**current, 'deletedAt': studio.now(), 'deletedBy': studio._verified_member_email(user)})
                result['removed'] = True
            return
        if current.get('deletedAt'):
            raise model.ElearningError('Put this drawing back before you change it.', 409)
        if _changed_since(current, data.get('baseUpdatedAt')):
            # Someone saved this drawing after the author opened it: keep their version.
            result.update(changed=True, drawing=_summary({**current, '_id': drawing_id}))
            return
        fields, removed = _fields(unit, data)
        doc = {**current, **fields, 'updatedAt': studio.now(), 'updatedBy': studio._verified_member_email(user)}
        doc.pop('_id', None)
        unit.put(path, doc)
        result.update(drawing=_public({**doc, '_id': drawing_id}), removed=removed)

    db.atomic(change)
    if result.get('changed'):
        return jsonify(error='Someone else changed this drawing after you opened it.', code='drawing_changed',
                       drawing=result['drawing']), 409
    return jsonify(result)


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
        doc = {key: value for key, value in current.items() if key not in ('deletedAt', 'deletedBy', '_id')}
        # A drawing whose folder is gone comes back without a folder.
        if doc.get('folder') and not unit.get(f"{FOLDERS}/{doc['folder']}"):
            doc['folder'] = ''
        unit.put(path, doc)
        result['drawing'] = _public({**doc, '_id': drawing_id})

    db.atomic(restore)
    return jsonify(result)


def _folder_name():
    name = studio.payload().get('name')
    if not isinstance(name, str) or not name.strip() or len(name.strip()) > 60:
        raise model.ElearningError('Enter a folder name of 1 to 60 characters.', 400)
    return name.strip()


@academy_drawings_bp.post('/drawing-folders')
def create_folder():
    runtime, _ = _author()
    name = _folder_name()
    db = studio._store(runtime)
    folder_id = model.new_id('map')

    def create(unit):
        if len(unit.list(FOLDERS, limit=MAX_FOLDERS + 1, fields=['name'])) >= MAX_FOLDERS:
            raise model.ElearningError(f'There can be at most {MAX_FOLDERS} folders.', 409)
        unit.put(f'{FOLDERS}/{folder_id}', {'name': name, 'createdAt': studio.now()})

    db.atomic(create)
    return jsonify(folder={'id': folder_id, 'name': name, 'count': 0}), 201


@academy_drawings_bp.route('/drawing-folders/<folder_id>', methods=['PATCH', 'DELETE'])
def change_folder(folder_id):
    runtime, _ = _author()
    folder_id = model.identifier(folder_id, 'folder')
    path = f'{FOLDERS}/{folder_id}'
    name = _folder_name() if request.method == 'PATCH' else None
    db = studio._store(runtime)
    if not db.get(path):
        raise model.ElearningError('This folder is unavailable.', 404)
    if name is not None:
        db.atomic(lambda unit: unit.put(path, {**{k: v for k, v in (unit.get(path) or {}).items() if k != '_id'}, 'name': name}))
        return jsonify(folder={'id': folder_id, 'name': name})
    # Removing a folder keeps its drawings: they stand without a folder afterwards.
    for row in db.list(DRAWINGS, 'folder', folder_id, limit=None, fields=['folder']):
        drawing_path = f"{DRAWINGS}/{row['_id']}"
        db.atomic(lambda unit, drawing_path=drawing_path: unit.update_fields(drawing_path, {'folder': ''}))
    db.delete(path)
    return jsonify(ok=True)
