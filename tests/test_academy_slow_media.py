"""Slow media storage holds only a few request threads, so live sessions and the Studio keep answering."""
import threading
import time

import pytest

from lecture_processor.services import elearning_storage
from tests.test_academy_server_audit import ADMIN, LIBRARY, academy as academy_fixture, make_course, store_edit
from tests.test_elearning_api import _create_sample, auth_headers, setup as setup_fixture

academy = academy_fixture
setup = setup_fixture


def _pictures(store, storage, course_id, count):
    ids = [f'ast_slow{n}' for n in range(count)]
    for aid in ids:
        store.put('elearning_assets/' + aid, {'id': aid, 'expedition_id': course_id, 'path': f'media/{aid}.webp',
                                              'size': 4, 'content_type': 'image/webp', 'ready': True})
        storage[f'media/{aid}.webp'] = aid[-4:].encode()
    return ids


class SlowStorage:
    """Storage whose reads wait until the test lets them through, and that remembers what it was asked."""

    def __init__(self, data, *, open_at_once=False, seconds=0):
        self.data, self.reads, self.timeouts, self.seconds = data, [], [], seconds
        self.open = threading.Event()
        if open_at_once:
            self.open.set()
        self.reading = 0
        self.most_at_once = 0
        self.changed = threading.Condition()

    def request(self, method, path, data=None, **options):
        if method != 'GET':
            return b''
        with self.changed:
            self.reads.append(path)
            self.timeouts.append(options.get('timeout'))
            self.reading += 1
            self.most_at_once = max(self.most_at_once, self.reading)
            self.changed.notify_all()
        try:
            if self.seconds:
                time.sleep(self.seconds)
            assert self.open.wait(10)
            return self.data[path]
        finally:
            with self.changed:
                self.reading -= 1

    def wait_for_reads(self, count):
        with self.changed:
            assert self.changed.wait_for(lambda: self.reading >= count, 10)


@pytest.fixture()
def slow(academy, monkeypatch):
    storage = SlowStorage(academy.storage.data)
    monkeypatch.setattr(elearning_storage.book_storage, 'request', storage.request)
    elearning_storage.media_cache.clear()
    yield storage
    storage.open.set()


def _get_in_background(client, url, results):
    def get():
        results[url] = client.get(url, headers=ADMIN)
    thread = threading.Thread(target=get)
    thread.start()
    return thread


def _wait_for(condition):
    for _ in range(1000):
        if condition():
            return
        time.sleep(0.01)
    raise AssertionError('never happened')


def test_slow_storage_holds_two_reads_and_four_waiting_requests_and_the_others_hear_when_to_ask_again(academy, slow, monkeypatch):
    # Storage counts as slow once a read has taken a fifth of a second; it never answers before the test lets it.
    reads = elearning_storage.StorageReads(slow_after=0.2)
    monkeypatch.setattr(elearning_storage, 'storage_reads', reads)
    client = academy.client
    course = make_course(client)
    first, second, third = (f"{LIBRARY}/{course['id']}/assets/{aid}" for aid in _pictures(academy.store, slow.data, course['id'], 3))
    results, waiting = {}, []
    waiting += [_get_in_background(client, url, results) for url in (first, second)]
    slow.wait_for_reads(2)
    time.sleep(0.3)  # Both reads have run longer than storage may take.

    # Another picture does not wait for slow storage: it hears when to ask again.
    refused = client.get(third, headers=ADMIN)
    assert refused.status_code == 503 and refused.headers['Retry-After'] == '2'
    assert refused.json == {'error': 'Media storage is temporarily unavailable.'}
    # Four requests for a picture that is being read wait for that read; a fifth hears when to ask again.
    same = {}
    for n in range(4):
        waiting.append(threading.Thread(target=lambda n=n: same.update({n: client.get(first, headers=ADMIN)})))
        waiting[-1].start()
    _wait_for(lambda: reads._waiting == 4)
    assert client.get(first, headers=ADMIN).status_code == 503
    assert slow.most_at_once == 2
    # Everything else is answered meanwhile.
    assert client.get(LIBRARY, headers=ADMIN).status_code == 200

    slow.open.set()
    for thread in waiting:
        thread.join(10)
    assert [results[url].status_code for url in (first, second)] == [200, 200]
    assert {n: (response.status_code, response.data) for n, response in same.items()} == {n: (200, b'low0') for n in range(4)}
    # Asked again, the third is read now; the first was read once for all who asked.
    assert client.get(third, headers=ADMIN).data == b'low2'
    assert sorted(slow.reads) == sorted(f'media/{aid}.webp' for aid in ('ast_slow0', 'ast_slow1', 'ast_slow2'))
    # A read gives up after ten seconds instead of the thirty an upload may take.
    assert set(slow.timeouts) == {elearning_storage.MEDIA_READ_TIMEOUT_SECONDS} == {10}


def test_a_class_that_opens_the_same_picture_at_once_gets_it_from_one_read(academy, monkeypatch):
    storage = SlowStorage(academy.storage.data, open_at_once=True, seconds=1.5)
    monkeypatch.setattr(elearning_storage.book_storage, 'request', storage.request)
    elearning_storage.media_cache.clear()
    client = academy.client
    course = make_course(client)
    [picture] = (f"{LIBRARY}/{course['id']}/assets/{aid}" for aid in _pictures(academy.store, storage.data, course['id'], 1))
    answers = []
    threads = [threading.Thread(target=lambda: answers.append(client.get(picture, headers=ADMIN))) for _ in range(5)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(10)
    assert [(response.status_code, response.data) for response in answers] == [(200, b'low0')] * 5
    assert len(storage.reads) == 1


def test_a_picture_waits_for_a_free_read_while_storage_answers_in_a_few_seconds(academy, monkeypatch):
    storage = SlowStorage(academy.storage.data, open_at_once=True, seconds=2)
    monkeypatch.setattr(elearning_storage.book_storage, 'request', storage.request)
    elearning_storage.media_cache.clear()
    client = academy.client
    course = make_course(client)
    first, second, third = (f"{LIBRARY}/{course['id']}/assets/{aid}" for aid in _pictures(academy.store, storage.data, course['id'], 3))
    results = {}
    threads = [_get_in_background(client, url, results) for url in (first, second)]
    storage.wait_for_reads(2)
    assert client.get(third, headers=ADMIN).data == b'low2'
    for thread in threads:
        thread.join(10)
    assert [results[url].status_code for url in (first, second)] == [200, 200]
    assert storage.most_at_once == 2


def test_storage_that_answers_quickly_serves_every_picture_two_reads_at_a_time(academy, slow, monkeypatch):
    # However long this machine takes, storage never counts as slow here.
    monkeypatch.setattr(elearning_storage, 'storage_reads', elearning_storage.StorageReads(slow_after=60, waiters=10))
    slow.open.set()
    client = academy.client
    course = make_course(client, enabled=True)
    ids = _pictures(academy.store, slow.data, course['id'], 6)
    store_edit(academy.store, course['id'], lambda c: c['modules'][0]['steps'][1]['blocks'].extend(
        {'id': 'img_' + aid, 'type': 'image', 'data': {'media': {'kind': 'asset', 'assetId': aid}}} for aid in ids))
    results = {}
    public = f"/api/elearning/public/{course['share']['token']}/assets/"
    threads = [_get_in_background(client, public + aid, results) for aid in ids]
    for thread in threads:
        thread.join(10)
    assert {url: response.status_code for url, response in results.items()} == {public + aid: 200 for aid in ids}
    assert len(slow.reads) == 6 and slow.most_at_once <= 2


def test_lecture_processor_media_is_read_as_before(setup, monkeypatch):
    client, db = setup
    storage = SlowStorage({}, open_at_once=True)
    monkeypatch.setattr(elearning_storage.book_storage, 'request', storage.request)
    # A bound that refuses every read: Lecture Processor never goes through it, and keeps the longer read time.
    monkeypatch.setattr(elearning_storage, 'storage_reads', elearning_storage.StorageReads(size=0, slow_after=0))
    elearning_storage.media_cache.clear()
    course = _create_sample(client)
    for aid in _pictures(db, storage.data, course['id'], 3):
        response = client.get(f"/api/elearning/expeditions/{course['id']}/assets/{aid}", headers=auth_headers())
        assert response.status_code == 200 and response.data == aid[-4:].encode()
    assert storage.timeouts == [None, None, None]
