"""Transactional Firestore storage for xPEDitie Pijn E-Learning Studio."""
from __future__ import annotations

import json
import logging
import threading
from collections import Counter
from contextvars import ContextVar

from google.api_core.exceptions import FailedPrecondition
from google.cloud import firestore
from google.cloud.firestore_v1 import _helpers
from google.cloud.firestore_v1.types import Document

from lecture_processor.domains.elearning.model import ElearningError

from .admin_repo import count_collection
from .query_utils import apply_where

_activity = Counter()
_lock = threading.Lock()


def record(kind: str, count: int = 1) -> None:
    with _lock:
        _activity[kind] += count
        if sum(_activity.values()) >= 250:
            logging.getLogger(__name__).info(
                'E-learning database activity: reads=%s writes=%s',
                _activity['reads'],
                _activity['writes'],
            )
            _activity.clear()


def encode(value):
    """Firestore forbids nested arrays; wrap inner arrays while preserving JSON shape."""
    if isinstance(value, list):
        return [{'_el_list': encode(v)} if isinstance(v, list) else encode(v) for v in value]
    if isinstance(value, dict):
        return {k: encode(v) for k, v in value.items()}
    return value


def decode(value):
    if isinstance(value, list):
        return [decode(v) for v in value]
    if isinstance(value, dict):
        if set(value) == {'_el_list'}:
            return decode(value['_el_list'])
        return {k: decode(v) for k, v in value.items()}
    return value


DOCUMENT_LIMIT = 1024 * 1024 - 8192
# Bytes a Firestore Value can need beyond its compact JSON spelling, per JSON
# separator: map-entry and array-element framing (tags and varint lengths) plus a
# varint integer, which may take 10 bytes where JSON spends 1.
_PROTOBUF_OVERHEAD_PER_ITEM = 24


def _upper_size_bound(fields):
    try:
        text = json.dumps(fields, ensure_ascii=False, separators=(',', ':'), default=str)
    except (TypeError, ValueError):
        return None
    # Every value follows a ':' (map entry) or a '[' / ',' (array element), so these
    # characters, also counted inside strings, bound the number of encoded items.
    items = text.count(',') + text.count(':') + text.count('[') + 1
    return len(text.encode('utf-8')) + _PROTOBUF_OVERHEAD_PER_ITEM * items


# The document this request measured last and its size, so a save reports its size without measuring again.
# The document itself is kept, not its id, so another document can never take its size.
_last_measured = ContextVar('elearning_last_measured', default=(None, 0))


def _measure(fields):
    """The bytes a document takes; well below the limit a quick upper bound stands in for it."""
    # Encoding the protobuf just to measure it is slow; skip it when a safe bound is far from the limit.
    bound = _upper_size_bound(fields)
    if bound is not None and bound < DOCUMENT_LIMIT * 4 // 5:
        return bound
    return Document.pb(Document(fields=_helpers.encode_dict(fields))).ByteSize()


def document_fields(value):
    fields = encode(value)
    # Keep room for the Firestore document name and encoding overhead at its 1 MiB limit.
    size = _measure(fields)
    if size > DOCUMENT_LIMIT:
        raise ElearningError('This expedition or response is too large to save. Shorten it and try again.', 413)
    _last_measured.set((value, size))
    return fields


def document_size(value):
    """The bytes a document takes in storage. A document this request just stored is not measured again."""
    measured, size = _last_measured.get()
    return size if measured is value else _measure(encode(value))


def _get_many(store, paths, fields=None, transaction=None):
    found = dict.fromkeys(dict.fromkeys(paths))
    if not found:
        return found
    count = 0
    for snap in store.db.get_all([store.ref(path) for path in found], field_paths=fields, transaction=transaction):
        count += 1
        if snap.exists:
            found[snap.reference.path] = decode(snap.to_dict())
    record('reads', max(1, count))
    return found


class ElearningStore:
    def __init__(self, db):
        if db is None:
            raise RuntimeError('Cloud saving is unavailable right now.')
        self.db = db

    def ref(self, path: str):
        return self.db.document(path)

    def get(self, path: str, *, fields=None):
        record('reads')
        snap = self.ref(path).get(field_paths=fields)
        return decode(snap.to_dict()) if snap.exists else None

    def get_many(self, paths, *, fields=None):
        """Several documents in one request: {path: document or None}."""
        return _get_many(self, paths, fields)

    def put(self, path: str, value: dict) -> None:
        record('writes')
        self.ref(path).set(document_fields(value))

    def delete(self, path: str) -> None:
        record('writes')
        self.ref(path).delete()

    def delete_many(self, paths) -> None:
        """Delete documents in write batches instead of one request each."""
        paths = list(paths)
        for start in range(0, len(paths), 450):
            batch = self.db.batch()
            for path in paths[start:start + 450]:
                batch.delete(self.ref(path))
            record('writes', len(paths[start:start + 450]))
            batch.commit()

    def stream(self, collection: str, field=None, value=None, operator: str = '==', limit: int | None = 200, fields=None):
        query = self.db.collection(collection)
        if field:
            query = apply_where(query, field, operator, value)
        if fields:
            query = query.select(fields)
        if limit is not None:
            query = query.limit(limit)
        count = 0
        projected_answers = collection == 'elearning_responses' and fields and 'answers._el_list' in fields
        try:
            for doc in query.stream():
                count += 1
                raw = doc.to_dict()
                if projected_answers and isinstance(raw.get('answers'), dict):
                    # A projection can leave a single question named _el_list. Only its
                    # value can contain a wrapped array. The answers map stays a map.
                    answers = raw.pop('answers')
                    row = decode(raw)
                    row['answers'] = {key: decode(value) for key, value in answers.items()}
                else:
                    row = decode(raw)
                yield dict(row, _id=doc.id)
        finally:
            record('reads', max(1, count))

    def list(self, collection: str, field=None, value=None, operator: str = '==', limit: int | None = 200, fields=None):
        return list(self.stream(collection, field, value, operator, limit, fields))

    def version_page(self, expedition_id, *, before, limit, fields):
        """Page newest first using the descending single-field index on expedition_id."""
        collection = self.db.collection('elearning_versions')
        prefix = expedition_id + '_'
        # A descending name-only query needs an unavailable index. The course index
        # already orders ties by name in that direction. Bound both ends to this course.
        query = collection.order_by('expedition_id', direction=firestore.Query.DESCENDING)
        query = query.order_by('__name__', direction=firestore.Query.DESCENDING)
        query = query.start_after((expedition_id, collection.document(prefix + (before or '~'))))
        query = query.end_before((expedition_id, collection.document(prefix)))
        rows = [dict(decode(doc.to_dict()), _id=doc.id) for doc in query.select(fields).limit(limit).stream()]
        record('reads', max(1, len(rows)))
        return rows

    def dashboard_sessions(self, expedition_id, start, end, fields, *, generation=None):
        if generation:
            fields = [*fields, 'statisticsScope']
        for row in self._period_rows(expedition_id, '==', start, end, fields, limit=None):
            if not generation or row.get('statisticsScope') == generation:
                yield row

    def dashboard_periods(self, expedition_ids, start, end, fields, *, limit):
        """One projected read for up to 30 courses. The caller applies each statistics reset."""
        return self._period_rows(expedition_ids, 'in', start, end, fields, limit=limit)

    def _period_rows(self, courses, operator, start, end, fields, *, limit):
        # Use the same course/date composite index across resets. Older generations
        # coexist only while a reset is clearing its bounded batches.
        query = apply_where(self.db.collection('elearning_responses'), 'expedition_id', operator, courses)
        period = apply_where(apply_where(query, 'started_at', '>=', start), 'started_at', '<', end)
        if limit is not None:
            period = period.limit(limit)
        count = 0
        try:
            for doc in period.select(fields).stream():
                count += 1
                yield decode(doc.to_dict())
        except FailedPrecondition as exc:
            if count or 'index' not in str(exc).lower():
                raise
            # While the period index builds, use the course index without ever
            # returning a partial period as a complete one.
            rows = self.stream('elearning_responses', 'expedition_id', courses, operator,
                               limit=None if limit is None else limit + 1, fields=fields)
            for position, row in enumerate(rows):
                if limit is not None and position >= limit:
                    raise
                if start <= (row.get('started_at') or 0) < end:
                    yield row
        finally:
            record('reads', max(1, count))

    def count(self, collection: str, filters):
        # Firestore answers count aggregations from the index, without loading session documents.
        record('reads')
        return count_collection(self.db, collection, filters)

    def atomic(self, operation):
        transaction = self.db.transaction()

        class Unit:
            def get(_, path: str, *, fields=None):
                record('reads')
                snap = self.ref(path).get(transaction=transaction, field_paths=fields)
                return decode(snap.to_dict()) if snap.exists else None

            def get_many(_, paths, *, fields=None):
                return _get_many(self, paths, fields, transaction)

            def response_page(_, scope, after, limit):
                field, value = scope
                collection = self.db.collection('elearning_responses')
                query = apply_where(collection, field, '==', value).order_by('__name__')
                if after:
                    query = query.start_after({'__name__': collection.document(after)})
                docs = query.select(['statisticsScope', 'expedition_id']).limit(limit).stream(transaction=transaction)
                page = [dict(doc.to_dict(), _id=doc.id) for doc in docs]
                record('reads', max(1, len(page)))
                return page

            def group_has_responses(_, scope, slug):
                field, value = scope
                query = apply_where(self.db.collection('elearning_responses'), field, '==', value)
                query = apply_where(query, 'cohort', '==', slug)
                record('reads')
                return bool(query.select([]).limit(1).get(transaction=transaction))

            def list(_, collection: str, field=None, value=None, operator: str = '==', limit: int | None = None, fields=None):
                """Query inside the transaction, so a concurrent change to a returned document conflicts."""
                query = self.db.collection(collection)
                if field:
                    query = apply_where(query, field, operator, value)
                if fields:
                    query = query.select(fields)
                if limit is not None:
                    query = query.limit(limit)
                rows = [dict(decode(doc.to_dict()), _id=doc.id) for doc in query.stream(transaction=transaction)]
                record('reads', max(1, len(rows)))
                return rows

            def put(_, path: str, value: dict) -> None:
                record('writes')
                transaction.set(self.ref(path), document_fields(value))

            def update_fields(_, path: str, values: dict, *, remove=()) -> None:
                """Replace the given top-level fields of an existing document."""
                record('writes')
                changes = document_fields(values)
                changes.update(dict.fromkeys(remove, firestore.DELETE_FIELD))
                transaction.update(self.ref(path), changes)

            def delete(_, path: str) -> None:
                record('writes')
                transaction.delete(self.ref(path))

        @firestore.transactional
        def execute(_transaction):
            return operation(Unit())

        return execute(transaction)
