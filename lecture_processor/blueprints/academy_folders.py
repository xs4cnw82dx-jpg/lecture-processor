"""Personal course folders for the standalone Academy."""
from flask import Blueprint, jsonify, request
from google.api_core.exceptions import GoogleAPICallError

from lecture_processor.blueprints.elearning import storage_error_response
from lecture_processor.domains.account import lifecycle
from lecture_processor.domains.elearning import model
from lecture_processor.runtime.container import get_runtime
from lecture_processor.services import elearning_service as studio

academy_folders_bp = Blueprint('academy_folders', __name__, url_prefix='/api/academy')
REVIEW_FOLDER = 'account-review'
MAX_PINNED = 3
DEFAULT_TRACK_FOLDERS = (
    ('track-wij-teams', 'WIJ-teams Groningen (Live lezingen)'),
    ('track-bedrijven-fysiek', 'Bedrijven · Fysiek zwaar werk (E-learning)'),
)


@academy_folders_bp.errorhandler(model.ElearningError)
def _declined(error):
    return jsonify(error=str(error)), error.status


@academy_folders_bp.errorhandler(GoogleAPICallError)
def _unavailable(error):
    return storage_error_response(error)


def _author(unit, runtime, user):
    studio._require_author(runtime, user, unit)
    # The Academy never writes users/{uid}; its deletion marker records a removal.
    deletion = unit.get(lifecycle.ACCOUNT_DELETIONS_COLLECTION + '/' + user['uid'])
    if deletion and deletion.get('status') != 'cancelled':
        raise model.ElearningError('This account is being removed.', 409)


def _name():
    name = studio.payload().get('name')
    if not isinstance(name, str) or not name.strip() or len(name.strip()) > 80:
        raise model.ElearningError('Enter a folder name of 1 to 80 characters.', 400)
    if name.strip().casefold() == 'account review':
        raise model.ElearningError('Choose a different folder name. Account review is reserved.', 400)
    return name.strip()


@academy_folders_bp.post('/folders')
def create_folder():
    runtime = get_runtime()
    user = studio.identity(runtime, required=True)
    name = _name()
    folder_id = model.new_id('folder')
    path = f"academy_users/{user['uid']}/folders/{folder_id}"

    def create(unit):
        _author(unit, runtime, user)
        if unit.get(path):
            raise model.ElearningError('Please try creating this folder again.', 409)
        unit.put(path, {'name': name})

    studio._store(runtime).atomic(create)
    return jsonify(id=folder_id), 201


@academy_folders_bp.post('/folders/ensure-defaults')
def ensure_default_folders():
    """Idempotently seed the 2 standard trajectory folders once per author (renameable/deletable)."""
    runtime = get_runtime()
    user = studio.identity(runtime, required=True)
    uid = user['uid']
    marker_path = f'academy_users/{uid}/meta/default_folders_seeded'
    db = studio._store(runtime)
    created = []

    def seed(unit):
        created.clear()  # A retried transaction starts over.
        _author(unit, runtime, user)
        if unit.get(marker_path):
            return
        # Firestore transactions must finish every read before their first write.
        folders = [(fid, fname, f'academy_users/{uid}/folders/{fid}') for fid, fname in DEFAULT_TRACK_FOLDERS]
        missing = [(fid, fname, fpath) for fid, fname, fpath in folders if not unit.get(fpath)]
        for fid, fname, fpath in missing:
            unit.put(fpath, {'name': fname})
            created.append({'id': fid, 'name': fname})
        unit.put(marker_path, {'seeded': True})

    db.atomic(seed)
    folders = db.list(f'academy_users/{uid}/folders', limit=None)
    items = sorted(
        [{'id': f['_id'], 'name': f['name'], 'deleting': bool(f.get('deleting')), 'pinned': bool(f.get('pinned'))} for f in folders],
        key=lambda f: (f['name'].casefold(), f['id']),
    )
    return jsonify(created=created, folders=items)


@academy_folders_bp.put('/folders/pinned')
def pin_folders():
    """The folders that stand as buttons in the bar of the library, at most three."""
    runtime = get_runtime()
    user = studio.identity(runtime, required=True)
    data = studio.payload()
    chosen = data.get('folders')
    single = 'folderId' in data
    if single:
        if 'folders' in data or not isinstance(data['folderId'], str) or not isinstance(data.get('pinned'), bool):
            raise model.ElearningError('Choose a valid setting.', 400)
    elif not isinstance(chosen, list) or len(chosen) > MAX_PINNED or not all(isinstance(item, str) for item in chosen):
        raise model.ElearningError('Choose a valid setting.', 400)
    db = studio._store(runtime)
    base = f"academy_users/{user['uid']}/folders/"

    def save(unit):
        _author(unit, runtime, user)
        # Read the current selection once, in the same transaction as the changes.
        folders = unit.list(base[:-1], limit=None, fields=['pinned', 'deleting'])
        available = {folder['_id'] for folder in folders if not folder.get('deleting')}
        if single:
            # A shortcut changes only its own folder, preserving other tabs' choices on transaction retries.
            target = data['folderId']
            if target not in available:
                raise model.ElearningError('This folder is unavailable.', 404)
            selected = [f['_id'] for f in folders if f.get('pinned') and f['_id'] in available and f['_id'] != target]
            if data['pinned']:
                selected.append(target)
            if len(selected) > MAX_PINNED:
                raise model.ElearningError('Choose a valid setting.', 400)
        else:
            selected = chosen
        if set(selected) - available:
            raise model.ElearningError('This folder is unavailable.', 404)
        for folder in folders:
            pinned = folder['_id'] in selected
            if pinned != bool(folder.get('pinned')):
                unit.update_fields(base + folder['_id'], {'pinned': pinned})
        return selected

    return jsonify(pinned=db.atomic(save))


@academy_folders_bp.route('/folders/<folder_id>', methods=['PATCH', 'DELETE'])
def edit_folder(folder_id):
    runtime = get_runtime()
    user = studio.identity(runtime, required=True)
    folder_id = model.identifier(folder_id, 'folder')
    if folder_id == REVIEW_FOLDER:
        raise model.ElearningError('Account review is a reserved Studio folder.', 403)
    path = f"academy_users/{user['uid']}/folders/{folder_id}"
    remove = request.method == 'DELETE'
    name = None if remove else _name()
    db = studio._store(runtime)

    def change(unit):
        _author(unit, runtime, user)
        folder = unit.get(path)
        if not folder:
            raise model.ElearningError('This folder is unavailable.', 404)
        if not remove and folder.get('deleting'):
            raise model.ElearningError('This folder is being removed.', 409)
        unit.put(path, {**folder, **({'deleting': True} if remove else {'name': name})})

    db.atomic(change)
    if remove:
        # Closing the folder to incoming moves first makes cleanup resumable, even
        # for libraries larger than one Firestore write batch.
        def unfile(unit):
            current = unit.get(course_path, fields=['owner_uid', 'folder_id'])
            if current and current.get('owner_uid') == user['uid'] and current.get('folder_id') == folder_id:
                unit.update_fields(course_path, {}, remove=('folder_id',))

        # Folder ids such as the default ones repeat across authors: look only in this author's library.
        for course in db.list('elearning_expeditions', 'owner_uid', user['uid'], limit=None, fields=['folder_id']):
            if course.get('folder_id') == folder_id:
                course_path = studio._exp_path(course['_id'])
                db.atomic(unfile)
        db.delete(path)
    return jsonify(ok=True)


@academy_folders_bp.put('/expeditions/<expedition_id>/folder')
def move_course(expedition_id):
    runtime = get_runtime()
    user = studio.identity(runtime, required=True)
    folder_id = studio.payload().get('folderId')
    if not isinstance(folder_id, str):
        raise model.ElearningError('Choose a folder or Unfiled.', 400)
    if folder_id:
        folder_id = model.identifier(folder_id, 'folder')
    path = studio._exp_path(expedition_id)

    def move(unit):
        _author(unit, runtime, user)
        # Read and change only the folder fields, never the course content.
        course = unit.get(path, fields=['owner_uid', 'deleted', 'copying', 'trashedAt', 'folder_id'])
        if model.course_unavailable(course) or course.get('owner_uid') != user['uid']:
            raise model.ElearningError('This expedition is unavailable.', 404)
        if folder_id:
            folder = unit.get(f"academy_users/{user['uid']}/folders/{folder_id}")
            if not folder or folder.get('deleting') or (
                folder_id == REVIEW_FOLDER and not studio._is_studio_admin(runtime, user)
            ):
                raise model.ElearningError('This folder is unavailable.', 404)
            if course.get('folder_id') != folder_id:
                unit.update_fields(path, {'folder_id': folder_id})
        elif 'folder_id' in course:
            unit.update_fields(path, {}, remove=('folder_id',))

    studio._store(runtime).atomic(move)
    return jsonify(ok=True)
