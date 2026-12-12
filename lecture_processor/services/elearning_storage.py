"""Store learning media within the shared budget and erase expeditions retryably."""
from __future__ import annotations

from collections import OrderedDict
from contextlib import contextmanager
import threading
import time

from lecture_processor.domains.elearning.model import ElearningError, media_ids
from lecture_processor.runtime.environment import strict_int_env
from lecture_processor.services import book_storage
from lecture_processor.services.book_service import reserve_transfer

# One course may use this share of the monthly media transfer, so a single busy or misused
# link cannot stop the media of every other course.
COURSE_MONTHLY_BYTES = strict_int_env('ACADEMY_COURSE_TRANSFER_MAX_MB', 2048) * 1024 * 1024
MEDIA_CACHE_BYTES = 64 * 1024 * 1024
_MEDIA_CACHE_ENTRY_BYTES = 16 * 1024 * 1024
# A request for media another request is already fetching waits at most this long for it.
_MEDIA_WAIT_SECONDS = 35
# In the Academy, a storage read holds one of a few request threads for as long as storage takes. At most this many
# run at once, so slow storage never takes the threads that live sessions and the Studio need.
STORAGE_READS = 2
# Each read gives up after this long; uploads keep the longer time of book_storage.
MEDIA_READ_TIMEOUT_SECONDS = 10
# Requests that wait for storage at once: for a free read, or for another request's read of the same file. With the
# Academy's 8 request threads, two reads and four waiting requests leave two threads for live sessions and the Studio.
MEDIA_WAITERS = 4
# A request waits at most this long for a free read. A read that has run this long means storage is slow: a request
# that would have to wait for a free read then gets 503 with Retry-After at once.
_SLOW_READ_SECONDS = 5.0
BUSY_RETRY_SECONDS = 2


class MediaBusy(ElearningError):
    """Storage is slow or enough requests wait for it already: ask again after BUSY_RETRY_SECONDS."""

    def __init__(self):
        super().__init__('Media storage is temporarily unavailable.', 503)


class StorageReads:
    """At most `size` storage reads at once, and at most `waiters` requests that wait for storage.

    A request waits for a free read up to `slow_after` seconds, unless a running read has taken that long already.
    A request for a file that another request is reading waits for that read, up to the time it may take.
    """

    def __init__(self, size=STORAGE_READS, *, waiters=MEDIA_WAITERS, slow_after=_SLOW_READ_SECONDS,
                 read_timeout=MEDIA_READ_TIMEOUT_SECONDS):
        self.size, self.waiters, self.slow_after = size, waiters, slow_after
        # The read a request waits for may first wait for a free read itself.
        self.same_file_wait = slow_after + read_timeout
        self._started = []
        self._waiting = 0
        self._changed = threading.Condition()

    @contextmanager
    def waiting(self):
        """Count a request that waits for storage; MediaBusy when enough requests wait already."""
        with self._changed:
            if self._waiting >= self.waiters:
                raise MediaBusy()
            self._waiting += 1
        try:
            yield
        finally:
            with self._changed:
                self._waiting -= 1

    @contextmanager
    def _slot(self):
        with self._changed:
            if len(self._started) >= self.size:
                now = time.monotonic()
                if self._waiting >= self.waiters or now - min(self._started, default=now) >= self.slow_after:
                    raise MediaBusy()
                self._waiting += 1
                try:
                    give_up = now + self.slow_after
                    while len(self._started) >= self.size:
                        now = time.monotonic()
                        until = min(give_up, min(self._started, default=now) + self.slow_after)
                        if now >= until:
                            raise MediaBusy()
                        self._changed.wait(until - now)
                finally:
                    self._waiting -= 1
            started = time.monotonic()
            self._started.append(started)
        try:
            yield
        finally:
            with self._changed:
                self._started.remove(started)
                self._changed.notify()

    def run(self, load):
        with self._slot():
            return load()


class MediaCache:
    """Recently served media bytes, keyed by asset id, so repeats and partial requests are free.

    The bytes behind an asset id never change. When several requests ask for the same file at
    once, one reads it from storage and the others wait for that copy.
    """

    def __init__(self, capacity=MEDIA_CACHE_BYTES, largest=_MEDIA_CACHE_ENTRY_BYTES):
        self.capacity, self.largest = capacity, largest
        self._entries = OrderedDict()
        self._size = 0
        self._loading = {}
        self._lock = threading.Lock()

    def _hit(self, key):
        data = self._entries.get(key)
        if data is not None:
            self._entries.move_to_end(key)
        return data

    def get_or_load(self, key, load, *, reads=None):
        """The bytes of `key`, from memory or from `load`. With `reads`, storage reads and the requests that wait
        for them go through that bound."""
        with self._lock:
            data = self._hit(key)
            if data is not None:
                return data
            ready = self._loading.get(key)
            loader = ready is None
            if loader:
                ready = self._loading[key] = threading.Event()
        read = load if reads is None else lambda: reads.run(load)
        if not loader:
            if reads is None:
                done = ready.wait(_MEDIA_WAIT_SECONDS)
            else:
                with reads.waiting():
                    done = ready.wait(reads.same_file_wait)
            with self._lock:
                data = self._hit(key)
            if data is None and not done and reads is not None:
                raise MediaBusy()
            # The first reader failed: try once more for this request.
            return data if data is not None else read()
        try:
            data = read()
            self._keep(key, data)
            return data
        finally:
            with self._lock:
                self._loading.pop(key, None)
            ready.set()

    def _keep(self, key, data):
        if len(data) > self.largest:
            return
        with self._lock:
            if key in self._entries:
                return
            self._entries[key] = data
            self._size += len(data)
            while self._size > self.capacity:
                _, dropped = self._entries.popitem(last=False)
                self._size -= len(dropped)

    def forget(self, key):
        with self._lock:
            dropped = self._entries.pop(key, None)
            if dropped is not None:
                self._size -= len(dropped)

    def clear(self):
        with self._lock:
            self._entries.clear()
            self._size = 0


media_cache = MediaCache()
storage_reads = StorageReads()


def can_reclaim(asset, session):
    if asset.get('removing'):
        return True
    if not asset.get('ready', True):
        return asset.get('upload_until', 0) <= time.time()
    # A different tab can finish uploading before its pending edit has reached
    # the server. The first committed reference releases this temporary hold.
    return asset.get('pending_session') == session or asset.get('attach_until', 0) <= time.time()


def attach_new_media(tx, previous, updated):
    attach_media(tx, previous['id'], media_ids(updated) - media_ids(previous))


def attach_media(tx, expedition_id, asset_ids, *, required_kind=None):
    pending = []
    for aid in asset_ids:
        key = 'elearning_assets/' + aid
        asset = tx.get(key)
        if not asset or asset.get('expedition_id') != expedition_id or not asset.get('ready', True) or asset.get('removing'):
            raise ElearningError('An attached file is unavailable. Choose the file again before saving.', 409)
        if required_kind and (asset.get('kind') or asset.get('content_type', '').split('/')[0]) != required_kind:
            raise ElearningError('Kies een geldige afbeelding.', 400)
        if asset.get('pending_session'):
            pending.append((key, asset))
    # Firestore transactions must finish all reads before staging writes.
    for key, asset in pending:
        asset.pop('pending_session')
        asset.pop('attach_until', None)
        tx.put(key, asset)


def erase_asset(db, meta, *, upload_finished=False):
    key = 'elearning_assets/' + meta['id']
    if not upload_finished and not meta.get('ready', True) and meta.get('upload_until', 0) > time.time():
        raise ElearningError('An upload is still finishing. Please retry removal in a moment.', 409)
    media_cache.forget(meta['id'])
    # Preserve both path and reservation if the external store cannot delete the file.
    book_storage.request('DELETE', meta['path'])

    def release(tx):
        current = tx.get(key)
        if not current:
            return
        if current.get('reserved'):
            root = 'elearning_expeditions/' + current['expedition_id']
            # Only the byte counter changes; never read or rewrite the course content.
            course = tx.get(root, fields=['asset_bytes'])
            usage = tx.get('book_usage/storage') or {'bytes': 0}
            usage['bytes'] = max(0, usage['bytes'] - current['size'])
            tx.put('book_usage/storage', usage)
            if course is not None:
                tx.update_fields(root, {'asset_bytes': max(0, course.get('asset_bytes', 0) - current['size'])})
        tx.delete(key)
    db.atomic(release)


def store_asset(db, meta, data, *, authorize=None):
    root = 'elearning_expeditions/' + meta['expedition_id']
    key = 'elearning_assets/' + meta['id']
    if not book_storage.configured():
        raise ElearningError('Media storage is temporarily unavailable.', 503)
    meta = {**meta, 'size': len(data), 'ready': False, 'reserved': True, 'upload_until': time.time() + 120}

    def reserve(tx):
        if authorize:
            authorize(tx)
        course = tx.get(root, fields=['deleted', 'trashedAt', 'asset_bytes'])
        if course is None or course.get('deleted') or course.get('trashedAt'):
            raise ElearningError('This expedition is unavailable.', 404)
        usage = tx.get('book_usage/storage') or {'bytes': 0}
        course_bytes = course.get('asset_bytes', 0) + len(data)
        if course_bytes > book_storage.BOOK_BYTES or usage['bytes'] + len(data) > book_storage.GLOBAL_BYTES:
            raise ElearningError('Media storage is full. Choose Free unused media in the editor tools before uploading again.', 413)
        usage['bytes'] += len(data)
        tx.update_fields(root, {'asset_bytes': course_bytes})
        tx.put('book_usage/storage', usage)
        tx.put(key, meta)

    def finish(tx):
        if authorize:
            authorize(tx)
        current = tx.get(key)
        course = tx.get(root, fields=['deleted', 'trashedAt'])
        if not current or current.get('removing') or course is None or course.get('deleted') or course.get('trashedAt'):
            raise ElearningError('This upload was removed.', 409)
        current['ready'] = True
        if current.get('pending_session'):
            current['attach_until'] = time.time() + 120
        tx.put(key, current)

    db.atomic(reserve)
    try:
        book_storage.request('POST', meta['path'], data=data, content_type=meta['content_type'])
        db.atomic(finish)
    except Exception:
        erase_asset(db, meta, upload_finished=True)
        raise


def read_asset(db, meta, *, timeout=None):
    """Read a file from storage and count it against the monthly and the course's media transfer."""
    if not meta.get('ready', True):
        raise ElearningError('This file is unavailable.', 404)
    reserve_transfer(db, meta['size'], course_id=meta.get('expedition_id'), course_limit=COURSE_MONTHLY_BYTES)
    options = {'timeout': timeout} if timeout else {}
    data = book_storage.request('GET', meta['path'], max_response_bytes=meta['size'], **options)
    if len(data) != meta['size']:
        raise ElearningError('The media file could not be read completely. Please try again.', 503)
    return data


def serve_asset(db, meta, *, limited=False):
    """The bytes to send for a file. A file this process served recently costs no storage read or transfer.

    `limited` (the Academy) bounds the storage reads that run at once and how long each may take; a request
    that would wait for slow storage gets MediaBusy.
    """
    if not limited:
        return media_cache.get_or_load(meta['id'], lambda: read_asset(db, meta))
    return media_cache.get_or_load(meta['id'], lambda: read_asset(db, meta, timeout=MEDIA_READ_TIMEOUT_SECONDS),
                                   reads=storage_reads)


def delete_expedition(db, eid, uid, *, authorize=None, erase_if=None, before_erase=None):
    root = 'elearning_expeditions/' + eid

    def close(tx):
        if authorize:
            authorize(tx)
        course = tx.get(root)
        if not course or course.get('owner_uid') != uid:
            raise ElearningError('This expedition is unavailable.', 404)
        if erase_if is not None and not erase_if(course):
            return None
        tx.put(root, {**course, 'deleted': True, 'copying': False, 'lease': {}})
        return course
    course = db.atomic(close)
    if course is None:
        return False
    if before_erase:
        # Closed to everyone and still whole: the caller keeps what must outlive the course.
        before_erase({**course, 'id': eid})
    # Each successfully deleted page disappears from the next query. The parent
    # retains ownership through interruptions, so the same request can resume.
    for collection in ('elearning_share_index', 'elearning_grant_tokens', 'elearning_grants',
                       'elearning_assets', 'elearning_responses', 'elearning_live_sessions',
                       'elearning_live_running', 'elearning_versions'):
        assets = collection == 'elearning_assets'
        # Only identifiers are needed to delete a row; media rows carry their storage path.
        while rows := db.list(collection, 'expedition_id', eid, limit=100,
                              fields=None if assets else ['expedition_id']):
            if assets:
                for row in rows:
                    erase_asset(db, row)
            else:
                _delete_rows(db, [collection + '/' + row['_id'] for row in rows])
    db.delete(root)
    return True


def _delete_rows(db, paths):
    delete_many = getattr(db, 'delete_many', None)
    if delete_many is not None:
        delete_many(paths)
        return
    for path in paths:
        db.delete(path)
