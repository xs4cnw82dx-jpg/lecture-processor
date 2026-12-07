"""Deleting a course in two steps: a reversible move to the trash, then removal for good.

A course in the trash keeps its content, media and results, but nobody can open, share,
present or answer it. `trashedAt` marks it; only its owner can restore or erase it.
"""
import logging
import threading

from lecture_processor.domains.elearning import model
from lecture_processor.services import academy_drawing_library, elearning_live, elearning_service as studio, elearning_storage

logger = logging.getLogger(__name__)
TRASH_DAYS = 30
# Undo right after the move also reopens the learner link. A later restore leaves it closed.
UNDO_SECONDS = 120
_FIELDS = ('owner_uid', 'deleted', 'copying', 'trashedAt', 'trashedShareEnabled', 'share')


def _owned(unit, path, user):
    course = unit.get(path, fields=list(_FIELDS))
    if not course or course.get('owner_uid') != user['uid'] or course.get('deleted') or course.get('copying'):
        raise model.ElearningError('This expedition is unavailable.', 404)
    return course


def move_to_trash(runtime, expedition_id):
    user = studio.identity(runtime, required=True)
    db, path = studio._store(runtime), studio._exp_path(expedition_id)

    def move(unit):
        studio._require_author(runtime, user, unit)
        course = _owned(unit, path, user)
        if course.get('trashedAt'):
            return
        share = dict(course.get('share') or {})
        unit.update_fields(path, {
            'trashedAt': studio.now(), 'trashedShareEnabled': bool(share.get('enabled')),
            'share': {**share, 'enabled': False}, 'lease': {},
        })

    db.atomic(move)
    elearning_live.end_course_sessions(db, model.identifier(expedition_id))


def restore(runtime, expedition_id):
    user = studio.identity(runtime, required=True)
    path = studio._exp_path(expedition_id)

    def put_back(unit):
        studio._require_author(runtime, user, unit)
        course = _owned(unit, path, user)
        if not course.get('trashedAt'):
            return
        changes = {}
        if course.get('trashedShareEnabled') and studio.now() - course['trashedAt'] <= UNDO_SECONDS:
            changes['share'] = {**(course.get('share') or {}), 'enabled': True}
        unit.update_fields(path, changes, remove=('trashedAt', 'trashedShareEnabled'))

    studio._store(runtime).atomic(put_back)


def contents(runtime, expedition_id):
    """What erasing this course removes, for the question before it happens."""
    user = studio.identity(runtime, required=True)
    db, path = studio._store(runtime), studio._exp_path(expedition_id)
    course = _owned(db, path, user)
    if not course.get('trashedAt'):
        raise model.ElearningError('This expedition is unavailable.', 404)
    eid = model.identifier(expedition_id)
    return {'results': db.count('elearning_responses', [('expedition_id', '==', eid)]),
            'files': db.count('elearning_assets', [('expedition_id', '==', eid)])}


def summary(course):
    # The library reads a course's stored outline instead of its whole content.
    modules = course.get('modules') or (course.get('_summary') or {}).get('outline') or []
    return {'id': course.get('id') or course.get('_id'), 'title': course.get('title', ''),
            'stepCount': sum(len(m.get('steps') or []) for m in modules),
            'trashedAt': course['trashedAt'],
            'daysLeft': max(0, TRASH_DAYS - int((studio.now() - course['trashedAt']) // 86400)),
            # Erasing started and did not finish; it resumes by itself.
            'erasing': bool(course.get('deleted'))}


_erasing = threading.Lock()
_worker = None


def _due(course):
    return course.get('deleted') or studio.now() - course['trashedAt'] > TRASH_DAYS * 86400


def same_trash_entry(course, trashed_at):
    # A restore followed by another move starts a new retention period. An already closed course may resume.
    return course.get('trashedAt') == trashed_at and bool(trashed_at or course.get('deleted'))


def erase_expired(db, uid, courses):
    """Start erasing one due course in the background; the library answers without waiting.

    One course is erased at a time. A failure is logged and the course stays in the trash,
    so a later library visit tries again where the last attempt stopped.
    """
    global _worker
    due = next((course for course in courses if _due(course)), None)
    if due is None or not _erasing.acquire(blocking=False):
        return
    eid = due.get('id') or due['_id']

    def erase():
        try:
            # Its drawings stay in the shared library; a failure to keep them leaves the course in the trash.
            elearning_storage.delete_expedition(
                db, eid, uid,
                erase_if=lambda course: same_trash_entry(course, due['trashedAt']) and _due(course),
                before_erase=lambda course: academy_drawing_library.keep_before_erase(db, course))
        except Exception:
            logger.warning('Erasing course %s from the trash did not finish; a later visit retries.', eid, exc_info=True)
        finally:
            _erasing.release()

    _worker = threading.Thread(target=erase, name='academy-trash-erase', daemon=True)
    _worker.start()


def wait_for_erasing(timeout=10.0):
    """Wait until a background erase has finished (tests and orderly shutdown)."""
    worker = _worker
    if worker is not None:
        worker.join(timeout)
