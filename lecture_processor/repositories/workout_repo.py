"""Server-owned Firestore persistence for the private workout tracker."""

from __future__ import annotations

from copy import deepcopy
from dataclasses import dataclass
import json

from .query_utils import apply_where


PROFILE_COLLECTION = 'workout_profiles'
EXERCISE_COLLECTION = 'workout_exercises'
ROUTINE_COLLECTION = 'workout_routines'
CYCLE_COLLECTION = 'workout_cycles'
OCCURRENCE_COLLECTION = 'workout_occurrences'
SESSION_COLLECTION = 'workout_sessions'
BODYWEIGHT_COLLECTION = 'workout_bodyweight'
SHARE_COLLECTION = 'workout_shares'

WORKOUT_COLLECTIONS = (
    PROFILE_COLLECTION,
    EXERCISE_COLLECTION,
    ROUTINE_COLLECTION,
    CYCLE_COLLECTION,
    OCCURRENCE_COLLECTION,
    SESSION_COLLECTION,
    BODYWEIGHT_COLLECTION,
    SHARE_COLLECTION,
)

_MEMORY = {name: {} for name in WORKOUT_COLLECTIONS}

# Firestore refuses a commit above 500 writes or 10 MiB. Field names and types add to the size of the JSON.
MAX_BATCH_WRITES = 400
MAX_BATCH_JSON_BYTES = 5 * 1024 * 1024


@dataclass
class WorkoutSnapshot:
    exists: bool
    payload: dict

    def to_dict(self):
        return deepcopy(self.payload or {})


def _document_key(uid: str, record_id: str) -> str:
    return f'{uid}__{record_id}'


def get_profile(db, uid: str) -> WorkoutSnapshot:
    if db is None:
        payload = _MEMORY[PROFILE_COLLECTION].get(uid)
        return WorkoutSnapshot(isinstance(payload, dict), deepcopy(payload or {}))
    doc = db.collection(PROFILE_COLLECTION).document(uid).get()
    return WorkoutSnapshot(bool(getattr(doc, 'exists', False)), doc.to_dict() or {})


def set_profile(db, uid: str, payload: dict) -> None:
    safe = deepcopy(payload or {})
    if db is None:
        _MEMORY[PROFILE_COLLECTION][uid] = safe
        return
    db.collection(PROFILE_COLLECTION).document(uid).set(safe, merge=False)


def get_record(db, collection_name: str, uid: str, record_id: str) -> WorkoutSnapshot:
    if collection_name not in _MEMORY:
        return WorkoutSnapshot(False, {})
    key = _document_key(uid, record_id)
    if db is None:
        payload = _MEMORY[collection_name].get(key)
        return WorkoutSnapshot(isinstance(payload, dict), deepcopy(payload or {}))
    doc = db.collection(collection_name).document(key).get()
    return WorkoutSnapshot(bool(getattr(doc, 'exists', False)), doc.to_dict() or {})


def set_record(db, collection_name: str, uid: str, record_id: str, payload: dict) -> None:
    if collection_name not in _MEMORY:
        raise ValueError('Unknown workout collection')
    key = _document_key(uid, record_id)
    safe = deepcopy(payload or {})
    safe['uid'] = uid
    safe['id'] = record_id
    if db is None:
        _MEMORY[collection_name][key] = safe
        return
    db.collection(collection_name).document(key).set(safe, merge=False)


def delete_record(db, collection_name: str, uid: str, record_id: str) -> None:
    if collection_name not in _MEMORY:
        return
    key = _document_key(uid, record_id)
    if db is None:
        _MEMORY[collection_name].pop(key, None)
        return
    db.collection(collection_name).document(key).delete()


def write_many(db, uid: str, writes) -> None:
    """Apply (collection, record id, payload) writes in order; a payload of None deletes the record.

    One commit is atomic. A longer list needs several commits, so callers put
    the record that makes the change visible last.
    """
    writes = list(writes)
    if any(collection_name not in _MEMORY for collection_name, _, _ in writes):
        raise ValueError('Unknown workout collection')
    if db is None:
        for collection_name, record_id, payload in writes:
            if payload is None:
                delete_record(None, collection_name, uid, record_id)
            else:
                set_record(None, collection_name, uid, record_id, payload)
        return
    batch, count, size = db.batch(), 0, 0
    for collection_name, record_id, payload in writes:
        safe = None if payload is None else {**payload, 'uid': uid, 'id': record_id}
        added = 0 if safe is None else len(json.dumps(safe, default=str))
        if count and (count >= MAX_BATCH_WRITES or size + added > MAX_BATCH_JSON_BYTES):
            batch.commit()
            batch, count, size = db.batch(), 0, 0
        reference = db.collection(collection_name).document(_document_key(uid, record_id))
        if safe is None:
            batch.delete(reference)
        else:
            batch.set(reference, safe, merge=False)
        count += 1
        size += added
    if count:
        batch.commit()


def list_records(db, collection_name: str, uid: str, limit=500, *, filters=(), order_by=None, descending=False) -> list[dict]:
    """Select matching records before limiting, identically in Firestore and memory.

    ``limit=None`` intentionally reads the full matching history for lifetime
    statistics and previous exercise values. A display limit must not change
    those totals or cause an older personal record to be forgotten.
    """
    if collection_name not in _MEMORY:
        return []
    safe_limit = None if limit is None else max(1, min(int(limit or 1), 2000))
    for _, operator, _ in filters:
        if operator not in {'==', 'in'}:
            raise ValueError('Unsupported workout filter')
    if db is None:
        records = [deepcopy(item) for item in _MEMORY[collection_name].values() if isinstance(item, dict) and item.get('uid') == uid]
        for field, operator, value in filters:
            records = [item for item in records if (item.get(field) == value if operator == '==' else item.get(field) in value)]
        if order_by:
            records = [item for item in records if order_by in item]
            records.sort(key=lambda item: (item[order_by], str(item.get('id', ''))), reverse=descending)
        return records[:safe_limit]
    query = apply_where(db.collection(collection_name), 'uid', '==', uid)
    for field, operator, value in filters:
        query = apply_where(query, field, operator, value)
    if order_by:
        query = query.order_by(order_by, direction='DESCENDING' if descending else 'ASCENDING')
    if safe_limit is not None:
        query = query.limit(safe_limit)
    records = []
    for doc in query.stream():
        payload = doc.to_dict() or {}
        if payload:
            payload.setdefault('id', doc.id.split('__', 1)[-1])
            records.append(payload)
    return records


def get_share(db, token: str) -> WorkoutSnapshot:
    if db is None:
        payload = _MEMORY[SHARE_COLLECTION].get(token)
        return WorkoutSnapshot(isinstance(payload, dict), deepcopy(payload or {}))
    doc = db.collection(SHARE_COLLECTION).document(token).get()
    return WorkoutSnapshot(bool(getattr(doc, 'exists', False)), doc.to_dict() or {})


def set_share(db, token: str, payload: dict) -> None:
    safe = deepcopy(payload or {})
    safe['token'] = token
    if db is None:
        _MEMORY[SHARE_COLLECTION][token] = safe
        return
    db.collection(SHARE_COLLECTION).document(token).set(safe, merge=False)


def delete_share(db, token: str) -> None:
    if db is None:
        _MEMORY[SHARE_COLLECTION].pop(token, None)
        return
    db.collection(SHARE_COLLECTION).document(token).delete()


def clear_memory_state() -> None:
    for store in _MEMORY.values():
        store.clear()
