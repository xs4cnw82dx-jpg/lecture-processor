"""A small in-memory Firestore used only by the iOS preview server.

It covers the operations the Flask app uses: documents, subcollections,
queries, projections, counts, batches and transactions. Nothing leaves the
process and nothing is written to disk.
"""

from __future__ import annotations

import functools
import operator
import threading
import uuid
from copy import deepcopy
from datetime import datetime, timezone

from google.api_core.exceptions import AlreadyExists, NotFound
from google.cloud.firestore_v1 import transforms
from google.cloud.firestore_v1._helpers import ReadAfterWriteError
from google.cloud.firestore_v1.field_path import FieldPath

_MISSING = object()
_OPERATORS = {
    '==': operator.eq, '!=': operator.ne, '<': operator.lt,
    '<=': operator.le, '>': operator.gt, '>=': operator.ge,
}


def _parts(path):
    return FieldPath.from_api_repr(path).parts if isinstance(path, str) else tuple(path.parts)


def _read(row, path):
    for part in _parts(path):
        if not isinstance(row, dict) or part not in row:
            return _MISSING
        row = row[part]
    return row


def _write(row, parts, value):
    for part in parts[:-1]:
        if not isinstance(row.get(part), dict):
            row[part] = {}
        row = row[part]
    key = parts[-1]
    if value is transforms.DELETE_FIELD:
        row.pop(key, None)
    elif value is transforms.SERVER_TIMESTAMP:
        row[key] = datetime.now(timezone.utc)
    elif isinstance(value, transforms.Increment):
        current = row.get(key)
        row[key] = (current if isinstance(current, (int, float)) else 0) + value.value
    elif isinstance(value, transforms.ArrayUnion):
        current = list(row.get(key) or [])
        row[key] = current + [item for item in value.values if item not in current]
    elif isinstance(value, transforms.ArrayRemove):
        row[key] = [item for item in (row.get(key) or []) if item not in value.values]
    else:
        row[key] = deepcopy(value)


def _merge(row, value, prefix=()):
    for key, item in value.items():
        if isinstance(item, dict) and item:
            _merge(row, item, prefix + (key,))
        else:
            _write(row, prefix + (key,), item)


def _clean(value):
    row = {}
    for key, item in value.items():
        if isinstance(item, dict):
            row[key] = _clean(item)
        else:
            _write(row, (key,), item)
    return row


def _project(row, fields):
    if row is None or fields is None:
        return deepcopy(row)
    result = {}
    for field in fields:
        value = _read(row, field)
        if value is not _MISSING:
            _write(result, _parts(field), value)
    return result


class Snapshot:
    def __init__(self, reference, data):
        self.reference = reference
        self.id = reference.id
        self.exists = data is not None
        self._data = data
        self.create_time = self.update_time = self.read_time = datetime.now(timezone.utc)

    def to_dict(self):
        return deepcopy(self._data) if self.exists else None

    def get(self, field):
        value = _read(self._data or {}, field)
        return None if value is _MISSING else deepcopy(value)


class DocumentReference:
    def __init__(self, db, path):
        self._db = db
        self.path = path
        self.id = path.rsplit('/', 1)[1]

    def __eq__(self, other):
        return isinstance(other, DocumentReference) and other.path == self.path

    def __hash__(self):
        return hash(self.path)

    @property
    def _document_path(self):
        return self.path

    @property
    def parent(self):
        return CollectionReference(self._db, self.path.rsplit('/', 1)[0])

    def collection(self, name):
        return CollectionReference(self._db, f'{self.path}/{name}')

    def collections(self, **_kwargs):
        prefix = self.path + '/'
        names = {key[len(prefix):].split('/', 1)[0] for key in self._db.data if key.startswith(prefix)}
        return [self.collection(name) for name in sorted(names)]

    def get(self, field_paths=None, transaction=None, **_kwargs):
        if transaction is not None:
            transaction.check_read()
        with self._db.lock:
            return Snapshot(self, _project(self._db.data.get(self.path), field_paths))

    def set(self, value, merge=False, **_kwargs):
        with self._db.lock:
            if merge:
                row = deepcopy(self._db.data.get(self.path) or {})
                _merge(row, value)
            else:
                row = _clean(value)
            self._db.data[self.path] = row

    def update(self, value, option=None, **_kwargs):
        with self._db.lock:
            if self.path not in self._db.data:
                raise NotFound(f'No document to update: {self.path}')
            row = deepcopy(self._db.data[self.path])
            for key, item in value.items():
                _write(row, _parts(key), item)
            self._db.data[self.path] = row

    def create(self, value, **_kwargs):
        with self._db.lock:
            if self.path in self._db.data:
                raise AlreadyExists(f'Document already exists: {self.path}')
            self.set(value)

    def delete(self, *_args, **_kwargs):
        with self._db.lock:
            self._db.data.pop(self.path, None)


class _Count:
    def __init__(self, query):
        self._query = query

    def get(self, **_kwargs):
        value = len(list(self._query.stream()))
        return [[type('Aggregation', (), {'value': value, 'alias': 'field_1'})()]]


class Query:
    def __init__(self, db, path, state=None):
        self._db = db
        self._path = path
        self._state = state or {'where': (), 'order': (), 'limit': None, 'after': None, 'fields': None, 'offset': 0}

    def _with(self, **changes):
        return Query(self._db, self._path, {**self._state, **changes})

    def where(self, field_path=None, op_string=None, value=None, *, filter=None):
        if filter is not None:
            field_path, op_string, value = filter.field_path, filter.op_string, filter.value
        return self._with(where=self._state['where'] + ((field_path, op_string, value),))

    def order_by(self, field_path, direction='ASCENDING'):
        return self._with(order=self._state['order'] + ((field_path, direction),))

    def limit(self, count):
        return self._with(limit=count)

    def offset(self, count):
        return self._with(offset=count)

    def start_after(self, cursor):
        return self._with(after=cursor)

    def select(self, fields):
        return self._with(fields=list(fields))

    def count(self, alias=None):
        return _Count(self)

    def get(self, transaction=None, **_kwargs):
        return list(self.stream(transaction=transaction))

    def _matches(self, reference, row):
        for field, op, wanted in self._state['where']:
            if field == '__name__':
                found = reference.id
                wanted = wanted.id if isinstance(wanted, DocumentReference) else wanted
            else:
                found = _read(row, field)
            if found is _MISSING:
                return False
            if op == 'in':
                if found not in wanted:
                    return False
            elif op == 'array_contains':
                if not isinstance(found, list) or wanted not in found:
                    return False
            else:
                try:
                    if not _OPERATORS[op](found, wanted):
                        return False
                except TypeError:
                    return False
        return True

    def stream(self, transaction=None, **_kwargs):
        if transaction is not None:
            transaction.check_read()
        prefix = self._path + '/'
        with self._db.lock:
            rows = [
                (DocumentReference(self._db, key), row) for key, row in self._db.data.items()
                if key.startswith(prefix) and '/' not in key[len(prefix):]
            ]
            rows = [(ref, row) for ref, row in rows if self._matches(ref, row)]
            rows.sort(key=lambda item: item[0].id)

            def key_of(field):
                def read(item):
                    value = item[0].id if field == '__name__' else _read(item[1], field)
                    return (value.__class__.__name__ if not isinstance(value, (int, float)) else '0', value)
                return read

            order = self._state['order']
            for field, _direction in order:
                if field != '__name__':
                    rows = [item for item in rows if _read(item[1], field) is not _MISSING]
            for field, direction in reversed(order):
                rows.sort(key=key_of(field), reverse=direction == 'DESCENDING')
            after = self._state['after']
            if after is not None:
                rows = self._after(rows, after, order, key_of)
            rows = rows[self._state['offset']:]
            if self._state['limit'] is not None:
                rows = rows[:self._state['limit']]
            return iter([Snapshot(ref, _project(row, self._state['fields'])) for ref, row in rows])

    def _after(self, rows, after, order, key_of):
        if isinstance(after, Snapshot):
            ids = [ref.id for ref, _row in rows]
            return rows[ids.index(after.id) + 1:] if after.id in ids else rows
        field, direction = order[0] if order else ('__name__', 'ASCENDING')
        wanted = after.get(field) if isinstance(after, dict) else after[0]
        if isinstance(wanted, DocumentReference):
            wanted = wanted.id
        compare = operator.lt if direction == 'DESCENDING' else operator.gt
        return [item for item in rows if compare(key_of(field)(item)[1], wanted)]


class CollectionReference(Query):
    def __init__(self, db, path):
        super().__init__(db, path)
        self.id = path.rsplit('/', 1)[-1]

    @property
    def parent(self):
        return DocumentReference(self._db, self._path.rsplit('/', 1)[0]) if '/' in self._path else None

    def document(self, document_id=None):
        return DocumentReference(self._db, f'{self._path}/{document_id or uuid.uuid4().hex[:20]}')

    def add(self, value, document_id=None):
        reference = self.document(document_id)
        reference.create(value)
        return datetime.now(timezone.utc), reference

    def list_documents(self, **_kwargs):
        return [snapshot.reference for snapshot in self.stream()]


class WriteBatch:
    def __init__(self, db):
        self._db = db
        self._writes = []

    def _add(self, method, reference, *args, **kwargs):
        self._writes.append((method, reference, deepcopy(args), kwargs))
        return self

    def set(self, reference, value, merge=False):
        return self._add('set', reference, value, merge=merge)

    def update(self, reference, value, option=None):
        return self._add('update', reference, value)

    def create(self, reference, value):
        return self._add('create', reference, value)

    def delete(self, reference, option=None):
        return self._add('delete', reference)

    def commit(self, **_kwargs):
        with self._db.lock:
            before = dict(self._db.data)
            try:
                for method, reference, args, kwargs in self._writes:
                    getattr(reference, method)(*args, **kwargs)
            except Exception:
                self._db.data = before
                raise
            finally:
                self._writes = []
        return []


class Transaction(WriteBatch):
    in_progress = True

    def check_read(self):
        if self._writes:
            raise ReadAfterWriteError('Attempted read after write in a transaction.')

    def get(self, target, **_kwargs):
        if isinstance(target, DocumentReference):
            return iter([target.get(transaction=self)])
        return target.stream(transaction=self)

    def get_all(self, references, **_kwargs):
        return [reference.get(transaction=self) for reference in references]


def transactional(function):
    """Stand-in for firestore.transactional: serialized and applied on success."""
    @functools.wraps(function)
    def run(transaction, *args, **kwargs):
        with transaction._db.lock:
            transaction._writes = []
            result = function(transaction, *args, **kwargs)
            transaction.commit()
            return result
    return run


class MemoryFirestore:
    project = 'ios-preview'

    def __init__(self):
        self.data = {}
        self.lock = threading.RLock()

    def collection(self, *path):
        return CollectionReference(self, '/'.join(path))

    def document(self, *path):
        return DocumentReference(self, '/'.join(path))

    def get_all(self, references, field_paths=None, transaction=None, **_kwargs):
        return [reference.get(field_paths=field_paths, transaction=transaction) for reference in references]

    def batch(self):
        return WriteBatch(self)

    def transaction(self, **_kwargs):
        return Transaction(self)
