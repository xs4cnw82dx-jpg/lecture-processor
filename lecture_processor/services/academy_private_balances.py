"""Private balance copies. The browser holds the link secret and encrypts the exercises.

The store only needs a random lookup, a verifier, an opaque envelope and lifecycle metadata.
There is deliberately no join to participants, authors, expeditions or reporting.
"""
from __future__ import annotations

import hashlib
import hmac
import logging
import secrets
import threading
import time

from flask import current_app
from itsdangerous import BadData, URLSafeTimedSerializer

COLLECTION = 'academy_private_balances'
SETTINGS = 'academy_meta/private_balances'
LIFETIME = 90 * 86400
_BATCH = 8  # Even a batch of maximum-size documents must fit in one Firestore transaction.
_DEFAULTS = {'paused': False, 'revision': 0, 'generation': 0, 'deleting': False}


def _signer():
    return URLSafeTimedSerializer(current_app.secret_key, salt='academy-balance-create-v1')


def creation_grant():
    """Short-lived permission to create a copy, with no learner or course identifiers."""
    return _signer().dumps('create')


def allowed(grant):
    try:
        return _signer().loads(grant, max_age=7 * 86400) == 'create'
    except BadData:
        return False


def settings(unit):
    return unit.get(SETTINGS) or dict(_DEFAULTS)


def public_settings(state):
    return {key: state[key] for key in ('paused', 'revision', 'deleting')}


def change_settings(store, action, revision):
    def update(tx):
        state = settings(tx)
        if state['revision'] != revision or (action == 'deleteAll' and state['deleting']):
            return None
        if action == 'deleteAll':
            # One atomic cutover revokes every existing link, including in an open tab.
            # Links created after the cutover are never swept by this deletion.
            state['generation'] += 1
            state['deleting'] = True
        else:
            state['paused'] = action == 'pause'
        state['revision'] += 1
        tx.put(SETTINGS, state)
        return state
    return store.atomic(update)


def _path(handle):
    return COLLECTION + '/' + hashlib.sha256(handle.encode('ascii')).hexdigest()


def _verifier(handle, proof):
    message = ('private-balance-v1:' + handle + ':' + proof).encode('ascii')
    return hmac.digest(current_app.secret_key.encode(), message, 'sha256').hex()


def create(store, proof, envelope):
    handle = secrets.token_urlsafe(16)
    path = _path(handle)
    verifier = _verifier(handle, proof)

    def write(tx):
        state = settings(tx)
        if state['paused']:
            return {'error': 'paused'}, 423
        if tx.get(path):
            return {'error': 'conflict'}, 409
        expires = int(time.time()) + LIFETIME
        tx.put(path, dict(verifier=verifier, envelope=envelope, generation=state['generation'],
                          revision=1, expires=expires, failures=0, retryAt=0))
        return {'handle': handle, 'expires': expires}, 201
    return store.atomic(write)


def access(store, action, handle, proof, revision=None, envelope=None):
    path = _path(handle)
    verifier = _verifier(handle, proof)

    def apply(tx):
        state = settings(tx)
        if state['paused']:
            return {'error': 'paused'}, 423
        fields = ['verifier', 'generation', 'revision', 'expires', 'failures', 'retryAt']
        row = tx.get(path, fields=None if action == 'read' else fields)
        now = int(time.time())
        if not row or row['generation'] != state['generation'] or row['expires'] <= now:
            if row:
                tx.delete(path)
            return {'error': 'gone'}, 410
        if row['retryAt'] > now:
            return {'error': 'wait', 'retryAfter': row['retryAt'] - now}, 429
        if not hmac.compare_digest(row['verifier'], verifier):
            # Per link, including across worker restarts and different network addresses.
            # Return the refusal *after* committing the counter, even on a transaction retry.
            misses = row['failures'] + 1
            delay = 0 if misses < 5 else min(86400, 60 * 2 ** min(11, misses - 5))
            tx.update_fields(path, {'failures': misses, 'retryAt': now + delay})
            if delay:
                return {'error': 'wait', 'retryAfter': delay}, 429
            return {'error': 'code'}, 403
        if action == 'read':
            # Only acknowledge an opening after successful authenticated decryption.
            return {'envelope': row['envelope'], 'revision': row['revision']}, 200
        if revision != row['revision']:
            return {'error': 'conflict'}, 409
        if action == 'delete':
            tx.delete(path)
            return {'deleted': True}, 200
        changes = {'failures': 0, 'retryAt': 0}
        if action == 'open':
            changes['expires'] = now + LIFETIME
        elif action == 'save':
            changes.update(envelope=envelope, revision=revision + 1)
        else:
            raise ValueError('Unknown private balance operation')
        tx.update_fields(path, changes)
        return {'revision': changes.get('revision', revision), 'expires': changes.get('expires', row['expires'])}, 200
    return store.atomic(apply)


def cleanup_batch(store):
    """Recheck expiration in the deleting transaction so a concurrent opening wins safely."""
    def sweep(tx):
        state = settings(tx)
        purging = state['deleting']
        field, value, operator = ('generation', state['generation'], '<') if purging else ('expires', int(time.time()), '<=')
        rows = tx.list(COLLECTION, field, value, operator, limit=_BATCH, fields=[field])
        for row in rows:
            tx.delete(COLLECTION + '/' + row['_id'])
        if purging and len(rows) < _BATCH:
            tx.update_fields(SETTINGS, {'deleting': False})
        return purging or len(rows) == _BATCH
    return store.atomic(sweep)


def schedule_cleanup(app, store):
    """Start after fork, on the worker's first request. Never start threads in preview or tests."""
    lock, wake = threading.Lock(), threading.Event()
    app.extensions['private_balance_cleanup'] = wake

    def run():
        while True:
            wake.clear()
            try:
                while cleanup_batch(store):
                    time.sleep(0.1)
            except Exception:
                # Retry after transient outages and on the next worker startup. Never log the payload.
                logging.getLogger(__name__).warning('Private balance cleanup will retry')
                wake.wait(60)
                continue
            wake.wait(3600)

    @app.before_request
    def ensure_worker():
        if not app.testing and not app.debug and lock.acquire(blocking=False):
            try:
                threading.Thread(target=run, daemon=True, name='private-balance-expiry').start()
            except RuntimeError:
                lock.release()
                app.logger.warning('Private balance cleanup could not start, retrying on the next request')
