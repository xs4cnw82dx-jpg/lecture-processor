"""Deleting a course in two steps: a reversible move to the trash, then removal for good.

A course in the trash keeps its content, media and results, but nobody can open, share,
present or answer it. `trashedAt` marks it; only its owner can restore or erase it.
"""
import logging
import threading
import time

from flask import current_app

from lecture_processor.domains.elearning import model
from lecture_processor.runtime.container import get_runtime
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
# Besides the owner's visit to the library, any response of the Academy looks for courses whose 30 days in
# the trash are over, at most once an hour per process, so they also go when their owner never comes back.
SWEEP_SECONDS = 3600.0
# Courses erased in one look, out of the oldest courses that are due: one that keeps failing never holds up the others.
SWEEP_BATCH = 5
SWEEP_QUERY = 20
_last_sweep = [None]
_sweep_lock = threading.Lock()


def _clock():
    return time.monotonic()


def _due(course):
    return course.get('deleted') or studio.now() - course['trashedAt'] > TRASH_DAYS * 86400


def same_trash_entry(course, trashed_at):
    # A restore followed by another move starts a new retention period. An already closed course may resume.
    return course.get('trashedAt') == trashed_at and bool(trashed_at or course.get('deleted'))


def _erase(db, eid, uid, trashed_at):
    """Erase a course for good while it is the same trash entry and its 30 days are over. False when it stays."""
    # Its drawings stay in the shared library; a failure to keep them leaves the course in the trash.
    return elearning_storage.delete_expedition(
        db, eid, uid,
        erase_if=lambda course: same_trash_entry(course, trashed_at) and _due(course),
        before_erase=lambda course: academy_drawing_library.keep_before_erase(db, course))


def _in_background(work):
    """Run `work` in a thread of its own, unless this process is erasing already. Returns whether it started."""
    global _worker
    if not _erasing.acquire(blocking=False):
        return False

    def run():
        try:
            work()
        finally:
            _erasing.release()

    worker = _worker = threading.Thread(target=run, name='academy-trash-erase', daemon=True)
    try:
        worker.start()
    except RuntimeError:
        _worker = None
        _erasing.release()
        logger.warning('Erasing from the trash could not start; a later request tries again.', exc_info=True)
        return False
    return True


def erase_expired(db, uid, courses):
    """Start erasing one due course in the background; the library answers without waiting.

    One course is erased at a time. A failure is logged and the course stays in the trash,
    so a later library visit tries again where the last attempt stopped.
    """
    due = next((course for course in courses if _due(course)), None)
    if due is None:
        return
    eid = due.get('id') or due['_id']

    def erase():
        try:
            _erase(db, eid, uid, due['trashedAt'])
        except Exception:
            logger.warning('Erasing course %s from the trash did not finish; a later visit retries.', eid, exc_info=True)

    _in_background(erase)


def erase_overdue(db, *, limit=SWEEP_BATCH, looked_at=SWEEP_QUERY):
    """Erase at most `limit` courses whose 30 days in the trash are over, whoever owns them. Returns how many went.

    A query on the single field `trashedAt` finds the oldest `looked_at` of them; one that fails is passed by.
    Each erase checks its course again in a transaction, so a course restored meanwhile stays. The removal is the
    resumable one of erasing by hand, so two servers that erase the same course at the same moment both end
    without harm, and a run that stops halfway is continued by the next.
    """
    cutoff = studio.now() - TRASH_DAYS * 86400
    erased = 0
    for row in db.list('elearning_expeditions', 'trashedAt', cutoff, '<', limit=looked_at, fields=['owner_uid', 'trashedAt']):
        if erased >= limit:
            break
        try:
            erased += bool(_erase(db, row['_id'], row.get('owner_uid'), row['trashedAt']))
        except model.ElearningError as error:
            if error.status != 404:  # 404: another server finished it meanwhile.
                logger.warning('Erasing course %s from the trash did not finish; the next look retries.', row['_id'],
                               exc_info=True)
        except Exception:
            logger.warning('Erasing course %s from the trash did not finish; the next look retries.', row['_id'],
                           exc_info=True)
    return erased


def _sweep(runtime):
    try:
        erased = erase_overdue(studio._store(runtime))
    except Exception:
        logger.warning('Looking for courses whose time in the trash is over did not finish; the next look retries.',
                       exc_info=True)
        return
    if erased:
        logger.info('Erased %s courses whose %s days in the trash were over.', erased, TRASH_DAYS)


def sweep_after(response):
    """After a response of the Academy, at most once an hour: erase the courses whose time in the trash is over.

    The look starts once the response is sent, in the thread that erases, so no request waits for it. When this
    process is erasing already, the next response tries again. Nothing here ever changes the response. Tests and
    the isolated preview leave it out, unless they set ACADEMY_TRASH_SWEEP.
    """
    try:
        app = current_app
        if not app.config.get('ACADEMY_TRASH_SWEEP', not app.testing):
            return response
        now_ts = _clock()
        with _sweep_lock:
            if _last_sweep[0] is not None and now_ts - _last_sweep[0] < SWEEP_SECONDS:
                return response
            _last_sweep[0] = now_ts
        runtime = get_runtime()
        response.call_on_close(lambda: _look(runtime))
    except Exception:
        logger.warning('The look for courses whose time in the trash is over could not start.', exc_info=True)
    return response


def _look(runtime):
    if not _in_background(lambda: _sweep(runtime)):
        with _sweep_lock:
            _last_sweep[0] = None


def wait_for_erasing(timeout=10.0):
    """Wait until a background erase has finished (tests and orderly shutdown)."""
    worker = _worker
    if worker is not None:
        worker.join(timeout)
