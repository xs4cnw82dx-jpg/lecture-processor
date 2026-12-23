"""Course media: one storage read per file, and a monthly transfer count that survives failures."""
import io
import threading
import time
from datetime import datetime, timezone

import pytest
from google.api_core.exceptions import ServiceUnavailable
from PIL import Image

from lecture_processor.domains.books.model import BookError
from lecture_processor.services import book_service, book_storage, elearning_storage
from tests.support.elearning_studio import ADMIN, LIBRARY, make_course, store_edit
from tests.support.strict_transactions import StrictTransactionStore


MONTH = datetime.now(timezone.utc).strftime('%Y-%m')


def _add_media(env, course, name, data):
    aid = 'ast_' + name
    env.store.put('elearning_assets/' + aid, {'id': aid, 'expedition_id': course['id'], 'path': f'media/{aid}.webp',
                                                  'size': len(data), 'content_type': 'image/webp', 'ready': True})
    env.storage.data[f'media/{aid}.webp'] = data
    store_edit(env.store, course['id'], lambda c: c['modules'][0]['steps'][1]['blocks'].append(
        {'id': 'img_' + aid, 'type': 'image', 'data': {'media': {'kind': 'asset', 'assetId': aid}}}))
    return f"/api/elearning/public/{course['share']['token']}/assets/{aid}"


def _storage_reads(env):
    return sum(1 for method, _ in env.storage.calls if method == 'GET')


def _month(store, month=MONTH):
    return store.get('book_usage/transfer-' + month) or {}


def test_repeated_and_partial_requests_read_storage_and_count_transfer_once(course_host, monkeypatch):
    course = make_course(course_host.client, enabled=True)
    first = _add_media(course_host, course, 'first', b'abcd')
    second = _add_media(course_host, course, 'second', b'efghij')
    client = course_host.client
    assert client.get(first).data == b'abcd'
    assert client.get(first).data == b'abcd'
    partial = client.get(first, headers={'Range': 'bytes=1-2'})
    assert partial.status_code == 206 and partial.data == b'bc'
    editor = client.get(f"{LIBRARY}/{course['id']}/assets/ast_first", headers=ADMIN)
    assert editor.status_code == 200 and editor.data == b'abcd'
    assert _storage_reads(course_host) == 1
    # The next count written to the month's document holds the first file once.
    monkeypatch.setattr(book_service, 'TRANSFER_FLUSH_SECONDS', 0)
    assert client.get(second).status_code == 200
    assert _month(course_host.store) == {'bytes': 4, 'courses': {course['id']: 4}}


def test_a_course_cannot_use_more_than_its_share_of_the_monthly_transfer(course_host, monkeypatch):
    monkeypatch.setattr(elearning_storage, 'COURSE_MONTHLY_BYTES', 10)
    busy, quiet = make_course(course_host.client, enabled=True), make_course(course_host.client, enabled=True)
    first = _add_media(course_host, busy, 'busy1', b'x' * 6)
    second = _add_media(course_host, busy, 'busy2', b'y' * 6)
    other = _add_media(course_host, quiet, 'quiet', b'z' * 6)
    assert course_host.client.get(first).status_code == 200
    refused = course_host.client.get(second)
    assert refused.status_code == 429
    assert refused.json['error'] == 'This course has used its media allowance for this month.'
    assert course_host.client.get(other).status_code == 200
    # What a phone has seen before still comes from memory.
    assert course_host.client.get(first).status_code == 200


def test_downloads_are_written_to_the_month_in_batches(monkeypatch):
    store = StrictTransactionStore()
    writes = []
    put = store.put
    monkeypatch.setattr(store, 'put', lambda path, value: writes.append(path) or put(path, value))
    for _ in range(5):
        book_service.reserve_transfer(store, 100, course_id='exp_a', course_limit=10_000)
    assert writes == [] and _month(store) == {}
    monkeypatch.setattr(book_service, 'TRANSFER_FLUSH_SECONDS', 0)
    book_service.reserve_transfer(store, 100, course_id='exp_b', course_limit=10_000)
    assert writes == ['book_usage/transfer-' + MONTH]
    assert _month(store) == {'bytes': 500, 'courses': {'exp_a': 500}}
    book_service.reserve_transfer(store, 1)
    assert _month(store) == {'bytes': 600, 'courses': {'exp_a': 500, 'exp_b': 100}}


def test_the_allowance_counts_unwritten_downloads_and_other_processes(monkeypatch):
    monkeypatch.setattr(book_storage, 'MONTHLY_BYTES', 1000)
    store = StrictTransactionStore()
    store.put('book_usage/transfer-' + MONTH, {'bytes': 700})
    book_service.reserve_transfer(store, 200)
    with pytest.raises(BookError) as refused:
        book_service.reserve_transfer(store, 101)
    assert refused.value.status == 429
    # Another process wrote 50 more; the next flush brings it in.
    store.put('book_usage/transfer-' + MONTH, {'bytes': 750})
    monkeypatch.setattr(book_service, 'TRANSFER_FLUSH_SECONDS', 0)
    with pytest.raises(BookError):
        book_service.reserve_transfer(store, 51)
    book_service.reserve_transfer(store, 50)
    assert _month(store)['bytes'] == 950


def test_last_months_downloads_stay_in_last_month(monkeypatch):
    store = StrictTransactionStore()
    clock = {'now': datetime(2026, 11, 30, 23, 59, tzinfo=timezone.utc)}
    monkeypatch.setattr(book_service, 'datetime', type('Clock', (), {'now': staticmethod(lambda tz=None: clock['now'])}))
    book_service.reserve_transfer(store, 300)
    clock['now'] = datetime(2026, 12, 1, 0, 1, tzinfo=timezone.utc)
    book_service.reserve_transfer(store, 40)
    assert _month(store, '2026-11') == {'bytes': 300}
    monkeypatch.setattr(book_service, 'TRANSFER_FLUSH_SECONDS', 0)
    book_service.reserve_transfer(store, 1)
    assert _month(store, '2026-12') == {'bytes': 40}


def test_a_count_that_cannot_be_written_stays_and_is_written_later(monkeypatch):
    store = StrictTransactionStore()
    book_service.reserve_transfer(store, 10)
    monkeypatch.setattr(book_service, 'TRANSFER_FLUSH_SECONDS', 0)
    atomic = store.atomic

    def unavailable(_operation):
        raise ServiceUnavailable('Firestore is restarting')
    monkeypatch.setattr(store, 'atomic', unavailable)
    book_service.reserve_transfer(store, 20)
    monkeypatch.setattr(store, 'atomic', atomic)
    book_service.reserve_transfer(store, 5)
    assert _month(store)['bytes'] == 30


def test_parallel_downloads_are_all_counted(monkeypatch):
    store = StrictTransactionStore()
    book_service.reserve_transfer(store, 0)

    def download():
        for _ in range(50):
            book_service.reserve_transfer(store, 10, course_id='exp_a', course_limit=10**9)
    threads = [threading.Thread(target=download) for _ in range(8)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    monkeypatch.setattr(book_service, 'TRANSFER_FLUSH_SECONDS', 0)
    book_service.reserve_transfer(store, 0)
    assert _month(store) == {'bytes': 4000, 'courses': {'exp_a': 4000}}


def test_the_media_cache_keeps_recent_files_within_its_size_and_reads_each_file_once():
    cache = elearning_storage.MediaCache(capacity=10, largest=6)
    for key in ('a', 'b'):
        cache.get_or_load(key, lambda: b'12345')
    cache.get_or_load('c', lambda: b'12345')
    loads = []
    assert cache.get_or_load('a', lambda: loads.append('a') or b'12345') == b'12345' and loads == ['a']
    cache.get_or_load('big', lambda: b'1234567')
    cache.get_or_load('big', lambda: loads.append('big') or b'1234567')
    assert loads == ['a', 'big']
    release, started = threading.Event(), []

    def slow():
        started.append(1)
        release.wait(5)
        return b'x'
    threads = [threading.Thread(target=cache.get_or_load, args=('same', slow)) for _ in range(6)]
    for thread in threads:
        thread.start()
    release.set()
    for thread in threads:
        thread.join()
    assert started == [1]


def _photo(size, orientation=None, kind='JPEG'):
    image = Image.new('RGB', size, (180, 40, 40))
    image.paste((20, 20, 160), (0, 0, size[0] // 3, size[1] // 3))
    exif = Image.Exif()
    if orientation:
        exif[0x0112] = orientation
    data = io.BytesIO()
    image.save(data, kind, exif=exif.tobytes())
    return data.getvalue()


def test_a_large_phone_photo_still_uploads_with_its_upright_size(course_host):
    course = make_course(course_host.client)
    # A 24-megapixel photo taken upright: the camera stores it sideways with a rotation flag.
    photo = _photo((6000, 4000), orientation=6)
    uploaded = course_host.client.post(f"{LIBRARY}/{course['id']}/assets", headers=ADMIN, content_type='multipart/form-data',
                                   data={'file': (io.BytesIO(photo), 'foto.jpg', 'image/jpeg')})
    assert uploaded.status_code == 201, uploaded.json
    meta = course_host.store.get('elearning_assets/' + uploaded.json['asset']['id'])
    assert (meta['width'], meta['height']) == (4000, 6000)
    preview = Image.open(io.BytesIO(course_host.storage.data[meta['path']]))
    assert preview.size == (1067, 1600) and preview.getpixel((10, 10)) != preview.getpixel((1000, 1500))


def test_images_are_decoded_one_at_a_time(monkeypatch):
    shrink = Image.Image.thumbnail
    active, most = [0], [0]
    guard = threading.Lock()

    def counted(image, *args, **kwargs):
        with guard:
            active[0] += 1
            most[0] = max(most[0], active[0])
        try:
            return shrink(image, *args, **kwargs)
        finally:
            with guard:
                active[0] -= 1
    monkeypatch.setattr(Image.Image, 'thumbnail', counted)
    photo = _photo((3000, 2000), kind='PNG')
    results = []
    threads = [threading.Thread(target=lambda: results.append(book_storage.validate_image(photo)[0])) for _ in range(4)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert results == [(3000, 2000)] * 4 and most[0] == 1


def test_counts_are_written_after_a_quiet_period_and_when_the_process_stops(monkeypatch):
    quiet, stopping = StrictTransactionStore(), StrictTransactionStore()
    book_service.reserve_transfer(quiet, 0)
    monkeypatch.setattr(book_service, 'TRANSFER_FLUSH_SECONDS', 0.05)
    book_service.reserve_transfer(quiet, 70, course_id='exp_a', course_limit=10_000)
    deadline = time.monotonic() + 5
    while not _month(quiet) and time.monotonic() < deadline:
        time.sleep(0.02)
    assert _month(quiet) == {'bytes': 70, 'courses': {'exp_a': 70}}
    monkeypatch.setattr(book_service, 'TRANSFER_FLUSH_SECONDS', 3600)
    book_service.reserve_transfer(stopping, 30)
    assert _month(stopping) == {}
    book_service._write_pending_on_exit()
    assert _month(stopping) == {'bytes': 30}
