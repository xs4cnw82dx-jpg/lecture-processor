"""Courses whose 30 days in the trash are over go with their results, also when their owner never comes back."""
import logging
import threading

import pytest

from lecture_processor.domains.books.model import BookError
from lecture_processor.repositories.elearning_repo import ElearningStore
from lecture_processor.services import academy_trash, elearning_live
from tests.test_academy_server_audit import ADMIN, LIBRARY, academy as academy_fixture, make_course, submit, who

academy = academy_fixture

AUTHOR = who('author')
DAY = 86400


def service_now():
    return academy_trash.studio.now()


@pytest.fixture(autouse=True)
def clock(monkeypatch):
    """Every test starts in a process that has not looked yet, as after a restart, with a clock of its own."""
    now = [5000.0]
    monkeypatch.setattr(academy_trash, '_last_sweep', [None])
    monkeypatch.setattr(academy_trash, '_clock', lambda: now[0])
    elearning_live.reset_memory()
    yield now
    academy_trash.wait_for_erasing()
    elearning_live.reset_memory()


def _an_hour_later(clock):
    clock[0] += academy_trash.SWEEP_SECONDS + 1


@pytest.fixture()
def sweeping(academy):
    academy.client.application.config['ACADEMY_TRASH_SWEEP'] = True
    return academy


def _authors_course_in_the_trash(env, *, days):
    """A course of an invited author, with a learner's answers and a picture, `days` in the trash."""
    client, store, storage = env.client, env.store, env.storage
    assert client.post('/api/academy/authors', headers=ADMIN, json={'email': 'author@example.test', 'action': 'grant'}).status_code == 200
    course = make_course(client, headers=AUTHOR, enabled=True, collectResponses=True)
    eid = course['id']
    assert submit(client, course['share']['token'], sessionId='learner_trash1', answers={'mf1': 'myth'}).status_code == 200
    store.put('elearning_assets/ast_trash', {'id': 'ast_trash', 'expedition_id': eid, 'path': 'media/trash.webp', 'size': 5,
                                              'content_type': 'image/webp', 'ready': True, 'reserved': True})
    store.put('book_usage/storage', {'bytes': 105})
    store.update_fields('elearning_expeditions/' + eid, {'asset_bytes': 5})
    storage.data['media/trash.webp'] = b'12345'
    assert client.post(f'/api/academy/courses/{eid}/trash', headers=AUTHOR, json={}).status_code == 200
    path = 'elearning_expeditions/' + eid
    store.update_fields(path, {'trashedAt': store.get(path)['trashedAt'] - days * DAY})
    return eid


def _left(env, eid):
    store = env.store
    return {
        'course': store.get('elearning_expeditions/' + eid) is not None,
        'results': len(store.list('elearning_responses', 'expedition_id', eid, limit=None)),
        'files': len(store.list('elearning_assets', 'expedition_id', eid, limit=None)) + len(env.storage.data),
    }


def _request_and_send(client, path='/healthz', **options):
    response = client.get(path, **options)
    response.close()  # The server has sent it.
    academy_trash.wait_for_erasing()
    return response


def test_a_course_goes_after_thirty_days_although_its_author_left_and_nobody_opens_the_library(sweeping, clock):
    client = sweeping.client
    eid = _authors_course_in_the_trash(sweeping, days=31)
    assert client.post('/api/academy/authors', headers=ADMIN, json={'email': 'author@example.test', 'action': 'revoke'}).status_code == 200
    assert _left(sweeping, eid) == {'course': True, 'results': 1, 'files': 2}

    # Any request of the Academy, here the host's health check, starts the hourly look once it is answered.
    _an_hour_later(clock)
    assert _request_and_send(client).status_code == 200
    assert _left(sweeping, eid) == {'course': False, 'results': 0, 'files': 0}
    assert sweeping.store.get('book_usage/storage') == {'bytes': 100}


def test_a_course_within_its_thirty_days_or_restored_stays(sweeping, clock):
    client, store = sweeping.client, sweeping.store
    eid = _authors_course_in_the_trash(sweeping, days=29)
    trashed = {}
    for name in ('restored', 'over'):
        course = make_course(client, enabled=True, collectResponses=True)
        assert client.post(f"/api/academy/courses/{course['id']}/trash", headers=ADMIN, json={}).status_code == 200
        trashed[name] = path = 'elearning_expeditions/' + course['id']
        store.update_fields(path, {'trashedAt': store.get(path)['trashedAt'] - 40 * DAY})
    restored = trashed['restored'].rsplit('/', 1)[1]
    assert client.delete(f'/api/academy/courses/{restored}/trash', headers=ADMIN).status_code == 200
    _an_hour_later(clock)
    _request_and_send(client)
    assert store.get(trashed['over']) is None
    assert _left(sweeping, eid) == {'course': True, 'results': 1, 'files': 2}
    assert store.get(trashed['restored']) is not None and 'trashedAt' not in store.get(trashed['restored'])


def test_the_look_starts_after_the_response_at_most_once_an_hour(sweeping, monkeypatch, clock):
    client = sweeping.client
    looks = []
    monkeypatch.setattr(academy_trash, 'erase_overdue', lambda db, **_kw: looks.append(threading.current_thread()) or 0)
    response = client.get('/healthz')
    academy_trash.wait_for_erasing()
    assert looks == []  # Nothing happens before the response is sent.
    response.close()
    academy_trash.wait_for_erasing()
    assert len(looks) == 1 and looks[0] is not threading.current_thread()
    for path in ('/healthz', LIBRARY, '/api/academy/navigation'):
        _request_and_send(client, path, headers=ADMIN)
    assert len(looks) == 1
    _an_hour_later(clock)
    _request_and_send(client)
    assert len(looks) == 2


def test_two_requests_at_the_same_moment_start_one_look(sweeping, monkeypatch):
    client = sweeping.client
    looks, gate = [], threading.Barrier(2)
    monkeypatch.setattr(academy_trash, 'erase_overdue', lambda db, **_kw: looks.append(1) or 0)
    responses = []

    def ask():
        gate.wait()
        responses.append(client.get('/healthz'))

    askers = [threading.Thread(target=ask) for _ in range(2)]
    for asker in askers:
        asker.start()
    for asker in askers:
        asker.join()
    for response in responses:
        response.close()
        academy_trash.wait_for_erasing()
    assert looks == [1]


def test_two_servers_that_erase_the_same_courses_at_once_both_end_without_harm(academy, caplog):
    store = academy.store
    eid = _authors_course_in_the_trash(academy, days=45)
    other = make_course(academy.client, enabled=True, collectResponses=True)
    assert academy.client.post(f"/api/academy/courses/{other['id']}/trash", headers=ADMIN, json={}).status_code == 200
    path = 'elearning_expeditions/' + other['id']
    store.update_fields(path, {'trashedAt': store.get(path)['trashedAt'] - 45 * DAY})

    # Both servers find the same courses before either has erased anything.
    listing, together = store.list, threading.Barrier(2)

    def list_together(collection, *args, **kwargs):
        rows = listing(collection, *args, **kwargs)
        if collection == 'elearning_expeditions' and args[:1] == ('trashedAt',):
            together.wait(10)
        return rows

    store.list = list_together
    erased, failures = [], []

    def server():
        try:
            erased.append(academy_trash.erase_overdue(store))
        except Exception as error:  # pragma: no cover - the assertion below reports it
            failures.append(error)

    with caplog.at_level(logging.WARNING):
        servers = [threading.Thread(target=server) for _ in range(2)]
        for running in servers:
            running.start()
        for running in servers:
            running.join(20)
    store.list = listing
    assert failures == [] and len(erased) == 2 and 2 <= sum(erased) <= 4
    assert _left(academy, eid) == {'course': False, 'results': 0, 'files': 0}
    assert store.get(path) is None
    # The bytes of the picture are given back once, not twice.
    assert store.get('book_usage/storage') == {'bytes': 100}
    assert not [record for record in caplog.records if record.levelno >= logging.WARNING]


def test_tests_and_the_isolated_preview_never_look_by_themselves(academy, clock):
    client = academy.client
    eid = _authors_course_in_the_trash(academy, days=45)
    _an_hour_later(clock)
    _request_and_send(client)
    assert _left(academy, eid)['course'] is True


def test_the_look_never_changes_a_response_when_the_database_cannot_be_reached(sweeping, monkeypatch, clock, caplog):
    client = sweeping.client
    # As when Firebase could not start: making the store fails.
    monkeypatch.setattr(academy_trash.studio, '_store', lambda runtime: ElearningStore(None))
    _an_hour_later(clock)
    with caplog.at_level(logging.WARNING):
        assert _request_and_send(client).status_code == 200
    assert [record for record in caplog.records if 'time in the trash' in record.getMessage()]
    # Even when starting the look itself fails, the response stays as it was.
    monkeypatch.setattr(academy_trash, 'get_runtime', lambda: 1 / 0)
    _an_hour_later(clock)
    assert _request_and_send(client).status_code == 200


def test_a_look_while_this_process_erases_already_is_tried_by_the_next_response(sweeping, monkeypatch):
    client = sweeping.client
    looks = []
    monkeypatch.setattr(academy_trash, 'erase_overdue', lambda db, **_kw: looks.append(1) or 0)
    assert academy_trash._erasing.acquire(timeout=5)  # Another erase of this process is running.
    try:
        _request_and_send(client)
    finally:
        academy_trash._erasing.release()
    assert looks == []
    # Within the same hour, the next response looks after all.
    _request_and_send(client)
    assert looks == [1]


def test_courses_that_keep_failing_never_hold_up_the_others(sweeping, clock, monkeypatch):
    client, store, storage = sweeping.client, sweeping.store, sweeping.storage
    stuck = []
    for n in range(academy_trash.SWEEP_BATCH + 1):
        course = make_course(client)
        store.put(f'elearning_assets/ast_stuck{n}', {'id': f'ast_stuck{n}', 'expedition_id': course['id'],
                                                    'path': f'media/stuck{n}.webp', 'size': 1, 'content_type': 'image/webp'})
        stuck.append(course['id'])
    good = make_course(client)['id']
    for n, eid in enumerate([*stuck, good]):
        assert client.post(f'/api/academy/courses/{eid}/trash', headers=ADMIN, json={}).status_code == 200
        store.update_fields('elearning_expeditions/' + eid, {'trashedAt': service_now() - (60 - n) * DAY})
    working = storage.request

    def stuck_files(method, path, data=None, _mime=None):
        if method == 'DELETE' and path.startswith('media/stuck'):
            raise BookError('Image storage could not be reached.', 503)
        return working(method, path, data)
    monkeypatch.setattr(storage, 'request', stuck_files)
    _an_hour_later(clock)
    _request_and_send(client)
    assert store.get('elearning_expeditions/' + good) is None
    assert all(store.get('elearning_expeditions/' + eid) for eid in stuck)
