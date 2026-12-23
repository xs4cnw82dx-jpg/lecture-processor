"""Storage reads of course media while storage is slow or busy."""
import threading
import time

from lecture_processor.services import elearning_storage
from tests.support.elearning_studio import ADMIN, LIBRARY, make_course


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


def test_a_class_that_opens_the_same_picture_at_once_gets_it_from_one_read(course_host, monkeypatch):
    storage = SlowStorage(course_host.storage.data, open_at_once=True, seconds=1.5)
    monkeypatch.setattr(elearning_storage.book_storage, 'request', storage.request)
    elearning_storage.media_cache.clear()
    client = course_host.client
    course = make_course(client)
    [picture] = (f"{LIBRARY}/{course['id']}/assets/{aid}" for aid in _pictures(course_host.store, storage.data, course['id'], 1))
    answers = []
    threads = [threading.Thread(target=lambda: answers.append(client.get(picture, headers=ADMIN))) for _ in range(5)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(10)
    assert [(response.status_code, response.data) for response in answers] == [(200, b'low0')] * 5
    assert len(storage.reads) == 1
