"""The course product on Lecture Processor's own host: synthetic people, an in-memory store and private media."""
from types import SimpleNamespace
import time

from lecture_processor.services import elearning_live, elearning_service as service
from scripts.elearning_preview_store import MemoryStore
from tests.support.book_cloud_sync import PrivateStorage
from tests.support.strict_transactions import StrictTransactionStore


LIBRARY = '/api/elearning/expeditions'


def who(uid, session='tab-1'):
    return {'Authorization': 'Bearer ' + uid, 'X-Elearning-Session': session}


ADMIN = who('studio-owner')


def _step(step_id, title, blocks=()):
    return {'id': step_id, 'title': {'nl': title}, 'blocks': list(blocks)}


PEER_BLOCKS = [
    {'id': 'mf1', 'type': 'myth_fact', 'data': {'statement': {'nl': 'Pijn is altijd schade.'}, 'correctAnswer': 'myth'},
     'settings': {'showPeerResults': True}},
    {'id': 'wc1', 'type': 'wordcloud', 'data': {'question': {'nl': 'Welke woorden?'}, 'maxWords': 3},
     'settings': {'showPeerResults': True}},
]


def make_course(client, headers=ADMIN, **sharing):
    payload = {
        'title': 'Pijn begrijpen', 'defaultLanguage': 'nl', 'enabledLanguages': ['nl', 'de'],
        'modules': [{'id': 'mod_a', 'title': {'nl': 'Station A'}, 'domain': 'bio', 'estimatedMinutes': 5,
                     'visibleToLearners': True, 'steps': [_step('s1', 'Vraag', PEER_BLOCKS), _step('s2', 'Uitleg')]}],
    }
    created = client.post(LIBRARY, json=payload, headers=headers)
    assert created.status_code == 201, created.json
    course = created.json['expedition']
    if sharing:
        shared = client.post(f"{LIBRARY}/{course['id']}/sharing", headers=headers,
                             json={'action': 'update_public', **sharing})
        assert shared.status_code == 200, shared.json
        course['share'] = shared.json['share']
    return course


def submit(client, token, **body):
    options = client.get('/api/elearning/public/' + token).json['expedition']['shareOptions']
    return client.post(f'/api/elearning/public/{token}/responses',
                       json={'consent': True, 'collectionVersion': options['collectionVersion'], **body})


def store_edit(store, course_id, change):
    """Edit a stored course the way every Studio save does: with a new revision."""
    path = 'elearning_expeditions/' + course_id
    course = store.get(path)
    change(course)
    course['revision'] = course.get('revision', 1) + 1
    store.put(path, course)


def edit_course(client, course_id, change, headers=ADMIN):
    """Save a change the way the editor does: with the turn and the current revision."""
    url = f'{LIBRARY}/{course_id}'
    token = client.post(url + '/lease', headers=headers, json={'action': 'acquire'}).json['lease_token']
    course = client.get(url, headers=headers).json['expedition']
    change(course)
    saved = client.put(url, headers=headers, json={**course, 'lease_token': token, 'base_revision': course['revision']})
    assert saved.status_code == 200, saved.json
    return saved.json['expedition']


def _open_host(client, runtime, monkeypatch, store, verify):
    # Lecture Processor's own app from tests/conftest.py, with this store and these sign-ins.
    service.clear_public_caches()
    elearning_live.reset_memory()
    monkeypatch.setattr(service, '_store', lambda _runtime: store)
    monkeypatch.setattr(service.lifecycle, 'ensure_account_allows_writes', lambda *_a, **_kw: (True, ''))

    def identity(request):
        uid = request.headers.get('Authorization', '').removeprefix('Bearer ').strip()
        return verify(uid) if uid else None

    monkeypatch.setattr(runtime.core, 'verify_firebase_token', identity, raising=False)


def make_course_host(request, client, runtime, monkeypatch):
    """Course pages and API of Lecture Processor. Parametrize it with 'retried' to run every transaction twice, as
    Firestore may."""
    store = StrictTransactionStore(retry_once=getattr(request, 'param', '') == 'retried')
    storage = PrivateStorage()
    _open_host(client, runtime, monkeypatch, store, lambda uid: {
        'uid': uid, 'email': uid + '@example.test', 'email_verified': True, 'auth_time': time.time()})
    monkeypatch.setenv('BOOK_STORAGE_URL', 'https://storage.example.invalid')
    monkeypatch.setenv('BOOK_STORAGE_KEY', 'synthetic-private-storage-key')
    monkeypatch.setattr(service.book_storage, 'request',
                        lambda method, path, data=None, **_options: storage.request(method, path, data))
    # A client of its own: the one from conftest.py keeps its last request open, so it cannot be shared by threads.
    yield SimpleNamespace(client=client.application.test_client(), store=store, storage=storage, runtime=runtime)
    service.clear_public_caches()
    elearning_live.reset_memory()


def make_live_env(client, runtime, monkeypatch):
    """The live sessions of Lecture Processor: a client and its store."""
    store = MemoryStore()
    _open_host(client, runtime, monkeypatch, store, lambda uid: {
        'uid': uid, 'email': uid + '@example.test', 'email_verified': True})
    yield client.application.test_client(), store
    elearning_live.reset_memory()
