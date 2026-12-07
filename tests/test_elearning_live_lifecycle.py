"""Starting a live session on more than one server, and removing sessions that ended long ago."""
from __future__ import annotations

import contextlib
from copy import deepcopy
import io
import logging
import threading

from openpyxl import load_workbook
import pytest

from lecture_processor.services import elearning_live, elearning_service as studio, elearning_storage
from scripts.academy_preview import academy_preview
from scripts.elearning_preview_store import MemoryStore
from tests.support.strict_transactions import StrictTransactionStore
from tests.test_elearning_live_presentation import _auth, _seed_presentation_course

COURSE = '/api/elearning/expeditions/pres-course'
START = COURSE + '/live-sessions'
DAY = 86400.0


class _Attempt:
    """One run of a transaction: what it read, at which version, and what it will write."""

    def __init__(self, store):
        self.store, self.seen, self.writes = store, {}, []

    def _read(self, key):
        assert not self.writes, 'Firestore transactions read before they write'
        self.seen.setdefault(key, self.store.versions.get(key, 0))

    def get(self, path, *, fields=None):
        self._read(path)
        return self.store.get(path, fields=fields)

    def list(self, collection, *args, **kwargs):
        self._read(collection + '/*')
        return self.store.list(collection, *args, **kwargs)

    def put(self, path, value):
        self.writes.append(('put', path, deepcopy(value)))

    def update_fields(self, path, values, *, remove=()):
        self.writes.append(('update_fields', path, deepcopy(values), tuple(remove)))

    def delete(self, path):
        self.writes.append(('delete', path))


class FirestoreLikeStore(MemoryStore):
    """Transactions as Firestore runs them: one whose reads changed before it commits runs again.

    `before_commit` runs once, right before the next transaction that writes commits. A test
    uses it to let another server do its work at exactly that moment.
    """

    def __init__(self):
        super().__init__()
        self.versions = {}
        self.before_commit = None
        self.reruns = 0

    def _changed(self, path):
        for key in (path, path.rsplit('/', 1)[0] + '/*'):
            self.versions[key] = self.versions.get(key, 0) + 1

    def put(self, path, value):
        super().put(path, value)
        self._changed(path)

    def update_fields(self, path, values, *, remove=()):
        super().update_fields(path, values, remove=remove)
        self._changed(path)

    def delete(self, path):
        super().delete(path)
        self._changed(path)

    def delete_many(self, paths):
        for path in paths:
            self.delete(path)

    def atomic(self, operation):
        for _ in range(5):
            attempt = _Attempt(self)
            result = operation(attempt)
            if attempt.writes and self.before_commit:
                meanwhile, self.before_commit = self.before_commit, None
                meanwhile()
            with self.lock:
                if all(self.versions.get(key, 0) == version for key, version in attempt.seen.items()):
                    for name, path, *args in attempt.writes:
                        if name == 'update_fields':
                            self.update_fields(path, args[0], remove=args[1])
                        else:
                            getattr(self, name)(path, *args)
                    return result
            self.reruns += 1
        raise AssertionError('A transaction kept meeting changes')


@pytest.fixture()
def studio_with(tmp_path, monkeypatch):
    """Open the Academy on a given store, with a presentation course that collects answers."""
    stack = contextlib.ExitStack()

    def open_with(db):
        monkeypatch.setattr(studio, '_store', lambda _rt: db)
        monkeypatch.setattr(studio.lifecycle, 'ensure_account_allows_writes', lambda *_a, **_kw: (True, ''))
        monkeypatch.delenv('ENABLE_LIVE_SESSION_CLEANUP', raising=False)
        elearning_live.reset_memory()
        app = stack.enter_context(academy_preview(tmp_path / 'firebase.json'))
        runtime = app.extensions['lecture_processor']['runtime']

        def verify(req):
            uid = req.headers.get('Authorization', '').removeprefix('Bearer ').strip()
            return {'uid': uid, 'email': uid + '@example.test', 'email_verified': True} if uid else None

        monkeypatch.setattr(runtime, 'verify_firebase_token', verify)
        db.put(studio._author_key('owner@example.test'), {'email': 'owner@example.test'})
        _seed_presentation_course(db, collect=True)
        return app.test_client()

    with stack:
        yield open_with
    elearning_live.reset_memory()


def _sessions(db):
    return sorted(key.split('/')[1] for key in db.data if key.startswith(elearning_live.LIVE_COLLECTION + '/'))


@contextlib.contextmanager
def _another_server():
    """Run code as a second server would: with its own memory and without this server's start lock."""
    names = ('_LIVE_CACHE', '_RUNNING', '_PRESENTERS')
    saved = {name: dict(getattr(elearning_live, name)) for name in names}
    for name in names:
        getattr(elearning_live, name).clear()
    try:
        yield
    finally:
        for name, value in saved.items():
            getattr(elearning_live, name).clear()
            getattr(elearning_live, name).update(value)


def test_two_servers_that_start_at_the_same_moment_make_one_session(studio_with, monkeypatch):
    db = FirestoreLikeStore()
    client = studio_with(db)
    # Each server has its own start locks, so this server's lock does not hold the other one back.
    monkeypatch.setattr(elearning_live, '_START_LOCKS', tuple(contextlib.nullcontext() for _ in range(32)))
    other = {}

    def other_server_starts():
        with _another_server(), client.application.test_client() as second:
            other['reply'] = second.post(START, headers=_auth(), json={})

    # The other server starts after this one looked for a session and before it stored a new one.
    db.before_commit = other_server_starts
    mine = client.post(START, headers=_auth(), json={})

    assert other['reply'].status_code == 201 and mine.status_code == 200
    assert mine.json['session']['code'] == other['reply'].json['session']['code']
    assert _sessions(db) == [mine.json['session']['code']]
    assert db.reruns == 1
    # Both servers now steer the same session.
    code = mine.json['session']['code']
    assert client.patch(f'/api/elearning/live-sessions/{code}', headers=_auth(), json={'currentSlideIndex': 1}).status_code == 200


def test_a_start_that_firestore_runs_twice_stores_one_session_and_its_pointer(studio_with):
    db = StrictTransactionStore(retry_once=True)
    client = studio_with(db)
    started = client.post(START, headers=_auth(), json={})
    assert started.status_code == 201
    code = started.json['session']['code']
    assert _sessions(db) == [code]
    pointer = db.get(elearning_live._running_path('pres-course', 'owner'))
    assert pointer == {'expedition_id': 'pres-course', 'ownerUid': 'owner', 'code': code,
                       'updatedAt': pointer['updatedAt']}
    elearning_live.reset_memory()
    assert client.post(START, headers=_auth(), json={}).json['session']['code'] == code


def test_force_new_starts_another_session_and_the_next_start_resumes_the_newest(studio_with):
    db = FirestoreLikeStore()
    client = studio_with(db)
    first = client.post(START, headers=_auth(), json={}).json['session']['code']
    second = client.post(START, headers=_auth(), json={'forceNew': True})
    assert second.status_code == 201
    second = second.json['session']['code']
    assert second != first and _sessions(db) == sorted([first, second])
    # The first session keeps running; forceNew never ends it.
    assert db.get(f'elearning_live_sessions/{first}')['status'] == 'lobby'
    elearning_live.reset_memory()
    resumed = client.post(START, headers=_auth(), json={})
    assert resumed.status_code == 200 and resumed.json['session']['code'] == second


def test_a_warm_presenter_change_reads_current_course_access_once(studio_with, monkeypatch):
    db = FirestoreLikeStore()
    client = studio_with(db)
    code = client.post(START, headers=_auth(), json={}).json['session']['code']
    read = db.get
    reads = []

    def remember(path, **options):
        reads.append((path, options.get('fields')))
        return read(path, **options)

    monkeypatch.setattr(db, 'get', remember)
    changed = client.patch(f'/api/elearning/live-sessions/{code}', headers=_auth(), json={'votingLocked': True})
    assert changed.status_code == 200 and changed.json['session']['votingLocked'] is True
    course_reads = [fields for path, fields in reads if path == 'elearning_expeditions/pres-course']
    assert len(course_reads) == 1 and course_reads[0] and 'modules' not in course_reads[0]
    assert sum(path == studio._author_key('owner@example.test') for path, _ in reads) == 1


def test_a_retried_moderation_change_preserves_a_second_presenters_decision(studio_with):
    db = FirestoreLikeStore()
    client = studio_with(db)
    code = client.post(START, headers=_auth(), json={}).json['session']['code']
    session = f'elearning_live_sessions/{code}'
    db.before_commit = lambda: db.update_fields(session, {'hiddenReflections': ['first-answer'], 'stateVersion': 2})
    changed = client.patch(f'/api/elearning/live-sessions/{code}', headers=_auth(), json={'toggleHideReflection': 'second-answer'})
    assert changed.status_code == 200 and db.reruns == 1
    assert changed.json['session']['hiddenReflections'] == ['first-answer', 'second-answer']
    assert db.get(session)['stateVersion'] == 3


@pytest.mark.parametrize(('course_id', 'different_start'), [('pres-course', True), ('second-course', False)])
def test_replacing_a_cached_meeting_cannot_apply_its_old_presenters_change(studio_with, course_id, different_start):
    db = FirestoreLikeStore()
    client = studio_with(db)
    if course_id != 'pres-course':
        _seed_presentation_course(db, eid=course_id)
    code = client.post(START, headers=_auth(), json={}).json['session']['code']
    path = f'elearning_live_sessions/{code}'
    original = db.get(path)
    replacement = {**original, 'expedition_id': course_id, 'createdAt': original['createdAt'] + int(different_start)}
    db.put(path, replacement)
    url = f'/api/elearning/live-sessions/{code}'
    assert client.patch(url, headers=_auth(), json={'votingLocked': True}).status_code == 404
    assert db.get(path) == replacement
    resolved = client.get(url + '/presenter-state', headers=_auth())
    assert resolved.status_code == 200 and resolved.json['session']['expedition_id'] == course_id
    assert resolved.json['session']['createdAt'] == replacement['createdAt']
    assert client.patch(url, headers=_auth(), json={'votingLocked': True}).status_code == 200
    assert db.get(path)['votingLocked'] is True


def test_revoked_presenter_is_rejected_before_body_validation_and_course_loading(studio_with, monkeypatch):
    db = FirestoreLikeStore()
    client = studio_with(db)
    path = 'elearning_expeditions/pres-course'
    db.update_fields(path, {'members': {'editor@example.test': 'edit'}})
    code = client.post(START, headers=_auth('editor'), json={}).json['session']['code']
    url = f'/api/elearning/live-sessions/{code}'
    assert client.get(url + '/presenter-state', headers=_auth('editor')).status_code == 200
    db.before_commit = lambda: db.update_fields(path, {'members': {}})
    assert client.patch(url, headers=_auth('editor'), json={'votingLocked': True}).status_code == 403
    assert db.reruns == 1 and db.get(f'elearning_live_sessions/{code}')['votingLocked'] is False
    elearning_live.reset_memory()
    full_course_reads = []
    read = db.get

    def remember(key, **options):
        if key == path and not options.get('fields'):
            full_course_reads.append(key)
        return read(key, **options)

    monkeypatch.setattr(db, 'get', remember)
    assert client.patch(url, headers=_auth('editor'), data='{', content_type='application/json').status_code == 403
    assert full_course_reads == []


def test_an_ended_session_is_never_resumed_and_a_running_one_is_found_without_reading_old_sessions(studio_with, monkeypatch):
    db = FirestoreLikeStore()
    client = studio_with(db)
    for n in range(10):
        db.put(f'elearning_live_sessions/OLDAA{"ABCDEFGHJK"[n]}', {
            'code': f'OLDAA{"ABCDEFGHJK"[n]}', 'expedition_id': 'pres-course', 'ownerUid': 'owner',
            'status': 'ended', 'updatedAt': elearning_live._now()})
    ended = client.post(START, headers=_auth(), json={}).json['session']['code']
    assert client.patch(f'/api/elearning/live-sessions/{ended}', headers=_auth(), json={'status': 'ended'}).status_code == 200
    # Another server, or this one after a restart, knows only what is stored.
    elearning_live.reset_memory()
    fresh = client.post(START, headers=_auth(), json={})
    assert fresh.status_code == 201 and fresh.json['session']['code'] != ended

    listed = []
    real_list = db.list
    monkeypatch.setattr(db, 'list', lambda collection, *a, **kw: listed.append(collection) or real_list(collection, *a, **kw))
    elearning_live.reset_memory()
    assert client.post(START, headers=_auth(), json={}).json['session']['code'] == fresh.json['session']['code']
    elearning_live.reset_memory()
    assert client.get(START, headers=_auth()).json['session']['code'] == fresh.json['session']['code']
    assert elearning_live.LIVE_COLLECTION not in listed


def test_a_session_that_started_before_pointers_were_kept_is_resumed_and_gets_its_pointer(studio_with, monkeypatch):
    db = FirestoreLikeStore()
    client = studio_with(db)
    now = elearning_live._now()
    db.put('elearning_live_sessions/EARLY2', {
        'code': 'EARLY2', 'expedition_id': 'pres-course', 'ownerUid': 'owner', 'cohort': 'default', 'status': 'active',
        'currentSlideIndex': 1, 'stateVersion': 4, 'createdAt': now - 600, 'updatedAt': now - 60})
    pointer = elearning_live._running_path('pres-course', 'owner')
    assert client.get(START, headers=_auth()).json['session']['code'] == 'EARLY2'
    assert db.get(pointer) is None
    elearning_live.reset_memory()
    resumed = client.post(START, headers=_auth(), json={})
    assert resumed.status_code == 200 and resumed.json['session']['code'] == 'EARLY2'
    assert _sessions(db) == ['EARLY2']
    assert db.get(pointer)['code'] == 'EARLY2'

    # From now on a start and the waiting presenter screen read the pointer, not the course's sessions.
    listed = []
    real_list = db.list
    monkeypatch.setattr(db, 'list', lambda collection, *a, **kw: listed.append(collection) or real_list(collection, *a, **kw))
    elearning_live.reset_memory()
    assert client.post(START, headers=_auth(), json={}).json['session']['code'] == 'EARLY2'
    elearning_live.reset_memory()
    assert client.get(START, headers=_auth()).json['session']['code'] == 'EARLY2'
    assert elearning_live.LIVE_COLLECTION not in listed


def _put_session(db, code, *, status, age_days, course='pres-course'):
    stamp = elearning_live._now() - age_days * DAY
    db.put(f'elearning_live_sessions/{code}', {
        'code': code, 'expedition_id': course, 'ownerUid': 'owner', 'cohort': 'default', 'status': status,
        'currentSlideIndex': 0, 'stateVersion': 3, 'createdAt': stamp - 3600, 'updatedAt': stamp})


def test_sessions_that_ended_more_than_90_days_ago_are_removed_and_the_others_stay():
    db = MemoryStore()
    _put_session(db, 'GNEAAA', status='ended', age_days=91)
    # Never ended by hand, but nobody changed it for months: it ended after 12 idle hours.
    _put_session(db, 'GNEBBB', status='active', age_days=91, course='other-course')
    _put_session(db, 'KEEPAA', status='ended', age_days=89)
    _put_session(db, 'KEEPBB', status='ended', age_days=1)
    _put_session(db, 'KEEPCC', status='active', age_days=0)
    _put_session(db, 'KEEPDD', status='lobby', age_days=0)
    assert elearning_live.remove_ended_sessions(db) == 2
    assert _sessions(db) == ['KEEPAA', 'KEEPBB', 'KEEPCC', 'KEEPDD']
    assert elearning_live.remove_ended_sessions(db) == 0


def test_the_pointer_goes_with_the_session_it_names_and_a_newer_one_stays(studio_with):
    db = MemoryStore()
    client = studio_with(db)
    pointer = elearning_live._running_path('pres-course', 'owner')

    def started(**body):
        code = client.post(START, headers=_auth(), json=body).json['session']['code']
        client.patch(f'/api/elearning/live-sessions/{code}', headers=_auth(), json={'status': 'ended'})
        return code

    def ninety_one_days_old(code):
        db.update_fields(f'elearning_live_sessions/{code}', {'updatedAt': elearning_live._now() - 91 * DAY})

    only = started()
    ninety_one_days_old(only)
    assert elearning_live.remove_ended_sessions(db) == 1
    assert _sessions(db) == [] and db.get(pointer) is None

    older = started()
    newer = started(forceNew=True)
    ninety_one_days_old(older)
    assert elearning_live.remove_ended_sessions(db) == 1
    assert _sessions(db) == [newer] and db.get(pointer)['code'] == newer


def test_a_session_that_changed_after_the_query_stays(monkeypatch):
    db = MemoryStore()
    _put_session(db, 'BACKAA', status='ended', age_days=91)
    real_list = db.list

    def list_then_reopen(*args, **kwargs):
        rows = real_list(*args, **kwargs)
        # The presenter opens it again between the query and the removal.
        db.update_fields('elearning_live_sessions/BACKAA', {'status': 'active', 'updatedAt': elearning_live._now()})
        return rows

    monkeypatch.setattr(db, 'list', list_then_reopen)
    assert elearning_live.remove_ended_sessions(db) == 0
    assert _sessions(db) == ['BACKAA']


def test_removal_is_bounded_and_a_run_that_stops_halfway_is_continued(monkeypatch, caplog):
    db = MemoryStore()
    for n in range(7):
        _put_session(db, f'OLDAA{"ABCDEFGHJK"[n]}', status='ended', age_days=100 + n)
    assert elearning_live.remove_ended_sessions(db, limit=3) == 3
    assert len(_sessions(db)) == 4

    real_atomic, calls = db.atomic, []

    def stops_on_the_second(operation):
        calls.append(1)
        if len(calls) == 2:
            raise RuntimeError('connection lost')
        return real_atomic(operation)

    monkeypatch.setattr(db, 'atomic', stops_on_the_second)
    with caplog.at_level(logging.WARNING):
        elearning_live._remove_ended_sessions_quietly(db)
    assert len(_sessions(db)) == 3
    assert any('did not finish' in record.message for record in caplog.records)
    monkeypatch.setattr(db, 'atomic', real_atomic)
    elearning_live._remove_ended_sessions_quietly(db)
    assert _sessions(db) == []


def _figures(client):
    """Everything that reports, meetings, downloads and the overview show of the course."""
    report = client.get(COURSE + '/responses', headers=_auth())
    assert report.status_code == 200, report.json
    meetings = report.json['meetings']
    workbook = client.get(COURSE + '/responses/export.xlsx', headers=_auth())
    assert workbook.status_code == 200
    sheets = {sheet.title: [list(row) for row in sheet.iter_rows(values_only=True)]
              for sheet in load_workbook(io.BytesIO(workbook.data)).worksheets}
    return {
        'report': report.json,
        'byMeeting': [client.get(COURSE + '/responses?meeting=' + meeting['id'], headers=_auth()).json for meeting in meetings],
        'live': client.get(COURSE + '/responses?kind=live', headers=_auth()).json,
        'csv': client.get(COURSE + '/responses/export.csv', headers=_auth()).data,
        'workbook': sheets,
        'outline': client.get(COURSE + '/outline-results', headers=_auth()).json,
        'overview': client.get('/api/academy/overview', headers=_auth()).json,
    }


def test_removing_old_sessions_leaves_every_report_figure_and_meeting_as_it_was(studio_with):
    db = MemoryStore()
    client = studio_with(db)
    codes = []
    for people, answer in ((3, 'myth'), (2, 'fact')):
        code = client.post(START, headers=_auth(), json={'forceNew': True}).json['session']['code']
        client.patch(f'/api/elearning/live-sessions/{code}', headers=_auth(), json={'currentSlideIndex': 1})
        for phone in range(people):
            sent = client.post(f'/api/elearning/public/live/{code}/answer', json={
                'sessionId': f'sess_phone_{code}_{phone}', 'blockId': 'blk_mf', 'value': answer,
                'consent': True, 'collectionVersion': 'v1'})
            assert sent.json['stored'] is True
        client.patch(f'/api/elearning/live-sessions/{code}', headers=_auth(), json={'status': 'ended'})
        codes.append(code)
    old, recent = codes
    db.update_fields(f'elearning_live_sessions/{old}', {'updatedAt': elearning_live._now() - 91 * DAY})
    before = _figures(client)
    assert len(before['report']['meetings']) == 2 and before['report']['summary']['liveSessions'] == 5
    answers = deepcopy(db.list('elearning_responses', limit=None))

    assert elearning_live.remove_ended_sessions(db) == 1
    assert _sessions(db) == [recent]
    assert old not in elearning_live._LIVE_CACHE
    assert db.list('elearning_responses', limit=None) == answers
    assert _figures(client) == before

    # The meeting of the removed session can still be linked to a group and erased.
    meeting = next(item['id'] for item in before['report']['meetings'] if item['id'].endswith(old.lower()))
    group = client.post(COURSE + '/groups', headers=_auth(), json={'add': 'Noord'}).json['added']
    linked = client.post(COURSE + '/groups', headers=_auth(), json={
        'meetings': {meeting: group['slug']}, 'previousMeetings': {meeting: ''},
    })
    assert linked.status_code == 200 and linked.json['meetings'] == {meeting: group['slug']}
    erased = client.post(COURSE + '/meetings/erase', headers=_auth(), json={'meeting': meeting, 'participants': 3})
    assert erased.status_code == 200 and erased.json == {'erased': 3}
    # A phone that opens the removed code hears that no session has it.
    assert client.get(f'/api/elearning/public/live/{old}?sid=sess_phone_late_1').status_code == 404


def _close(response):
    """Close a response as the server does once it has sent it, and wait for what that starts."""
    response.close()
    elearning_live.wait_for_cleanup()


def test_starting_a_session_removes_old_ones_once_its_response_is_sent_at_most_once_an_hour(studio_with, monkeypatch):
    db = MemoryStore()
    client = studio_with(db)
    threads = []
    real_remove = elearning_live.remove_ended_sessions
    monkeypatch.setattr(elearning_live, 'remove_ended_sessions',
                        lambda *a, **kw: threads.append(threading.current_thread()) or real_remove(*a, **kw))
    _put_session(db, 'GONEAA', status='ended', age_days=120)
    started = client.post(START, headers=_auth(), json={})
    assert started.status_code == 201 and 'GONEAA' in _sessions(db)
    # Only once the server has sent the response does the old session go, in a thread of its own.
    _close(started)
    assert 'GONEAA' not in _sessions(db)
    assert len(threads) == 1 and threads[0] is not threading.current_thread()

    _put_session(db, 'LATERA', status='ended', age_days=120)
    resumed = client.post(START, headers=_auth(), json={})
    assert resumed.status_code == 200
    _close(resumed)
    _close(client.post(START, headers=_auth(), json={'forceNew': True}))
    assert 'LATERA' in _sessions(db) and len(threads) == 1

    later = elearning_live._now() + 3601
    monkeypatch.setattr(elearning_live, '_now', lambda: later)
    _close(client.post(START, headers=_auth(), json={'forceNew': True}))
    assert 'LATERA' not in _sessions(db) and len(threads) == 2


def test_the_isolated_preview_keeps_old_sessions(studio_with, monkeypatch):
    db = MemoryStore()
    client = studio_with(db)
    monkeypatch.setenv('ENABLE_LIVE_SESSION_CLEANUP', '0')
    _put_session(db, 'KEEPAA', status='ended', age_days=120)
    _close(client.post(START, headers=_auth(), json={}))
    assert 'KEEPAA' in _sessions(db)


def test_a_new_session_never_takes_the_code_of_a_removed_one_that_still_has_answers(studio_with, monkeypatch):
    db = MemoryStore()
    client = studio_with(db)
    db.put('elearning_responses/pres-course__old-row', {
        'expedition_id': 'pres-course', 'liveSessionCode': 'AAAAAA', 'meeting': 'live-20260801-aaaaaa',
        'answers': {'blk_mf': 'myth'}})
    letters = iter('AAAAAABBBBBB')
    monkeypatch.setattr(elearning_live.secrets, 'choice', lambda _alphabet: next(letters))
    started = client.post(START, headers=_auth(), json={})
    assert started.json['session']['code'] == 'BBBBBB'


def test_erasing_a_course_removes_its_presenters_pointers(studio_with):
    db = MemoryStore()
    client = studio_with(db)
    client.post(START, headers=_auth(), json={})
    pointer = elearning_live._running_path('pres-course', 'owner')
    assert db.get(pointer)
    elearning_storage.delete_expedition(db, 'pres-course', 'owner')
    assert db.get(pointer) is None and _sessions(db) == []
