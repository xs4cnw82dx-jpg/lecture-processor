"""A course store whose transactions enforce Firestore's reads-before-writes rule.

The preview MemoryStore applies writes immediately, so a transaction that reads
after writing passes there but fails in production with ReadAfterWriteError.
"""
from copy import deepcopy

from google.cloud.firestore_v1._helpers import READ_AFTER_WRITE_ERROR, ReadAfterWriteError

from scripts.elearning_preview_store import MemoryStore


class _Transaction:
    def __init__(self, store):
        self._store = store
        self.wrote = False

    def _read(self):
        if self.wrote:
            raise ReadAfterWriteError(READ_AFTER_WRITE_ERROR)
        return self._store

    def _write(self):
        self.wrote = True
        return self._store

    def get(self, path, *, fields=None):
        return self._read().get(path, fields=fields)

    def get_many(self, paths, *, fields=None):
        return self._read().get_many(paths, fields=fields)

    def list(self, *args, **kwargs):
        return self._read().list(*args, **kwargs)

    def response_page(self, *args, **kwargs):
        return self._read().response_page(*args, **kwargs)

    def group_has_responses(self, scope, slug):
        return self._read().group_has_responses(scope, slug)

    def put(self, path, value):
        self._write().put(path, value)

    def update_fields(self, path, values, *, remove=()):
        self._write().update_fields(path, values, remove=remove)

    def delete(self, path):
        self._write().delete(path)


class StrictTransactionStore(MemoryStore):
    """MemoryStore whose atomic() raises like Firestore when a read follows a write.

    With retry_once, every transaction runs twice, as Firestore runs it again after a
    conflicting write: the first attempt's writes are thrown away, so code that changes
    outside state inside a transaction shows up in tests.
    """

    def __init__(self, *, retry_once=False):
        super().__init__()
        self.retry_once = retry_once
        self.retries = 0

    def atomic(self, operation):
        with self.lock:
            before = deepcopy(self.data)
            try:
                if self.retry_once:
                    operation(_Transaction(self))
                    self.data = deepcopy(before)
                    self.retries += 1
                return operation(_Transaction(self))
            except Exception:
                self.data = before
                raise
