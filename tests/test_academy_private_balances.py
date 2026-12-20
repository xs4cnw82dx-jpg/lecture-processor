"""Private balance copies have independent lifetimes and never join Academy results."""
import base64
from types import SimpleNamespace

import pytest
from itsdangerous import TimestampSigner

from lecture_processor.services import academy_limits, academy_private_balances as copies
from tests.test_academy_server_audit import ADMIN, academy as academy_fixture, who

academy = academy_fixture
pytestmark = pytest.mark.parametrize('academy', ['retried'], indirect=True)
API = '/api/academy/private-balances/'
DAY = 86400
PROOF = 'A' * 43
ORIGINAL = base64.b64encode(bytes(range(64))).decode()
EDIT = base64.b64encode(b'B' * 64).decode()


@pytest.fixture
def clock(monkeypatch):
    wall = SimpleNamespace(now=1_800_000_000)
    monkeypatch.setattr(copies, 'time', SimpleNamespace(time=lambda: wall.now))
    return wall


@pytest.fixture
def draft(academy):
    with academy.client.application.app_context():
        return dict(grant=copies.creation_grant(), proof=PROOF, envelope=ORIGINAL)


def create(client, draft):
    response = client.post(API + 'create', json=draft)
    assert response.status_code == 201, response.json
    assert response.cache_control.no_store and response.cache_control.private
    assert 'noindex' in response.headers['X-Robots-Tag']
    assert response.headers['Referrer-Policy'] == 'no-referrer'
    assert set(response.json) == {'handle', 'expires'}
    return dict(handle=response.json['handle'], proof=draft['proof'])


def change(client, action, revision, **options):
    return client.post(API + 'settings', headers=ADMIN, json={
        'action': action, 'revision': revision, 'confirm': True, **options})


def test_anonymous_creation_and_edits_leave_results_and_identifiers_out(academy, draft, clock):
    client, store = academy.client, academy.store
    results = {'elearning_responses/c1__s1': {'expedition_id': 'c1', 'cohort': 'a', 'sessionId': 's1'}}
    for path, value in results.items():
        store.put(path, value)
    key = create(client, draft)
    row, = store.list(copies.COLLECTION)
    assert set(row) == {'_id', 'verifier', 'envelope', 'expires', 'revision', 'generation', 'failures', 'retryAt'}
    assert row['envelope'] == base64.b64decode(ORIGINAL)
    assert row['expires'] == clock.now + 90 * DAY
    assert all(value not in repr(store.data) for value in (key['handle'], PROOF, draft['grant']))
    assert client.post(API + 'read', json=key).json == {'revision': 1, 'envelope': ORIGINAL}
    assert client.post(API + 'save', json=dict(key, revision=1, envelope=EDIT)).status_code == 200
    assert client.get(API + 'settings', headers=ADMIN).json == {'paused': False, 'revision': 0, 'deleting': False}
    assert client.post(API + 'delete', json=dict(key, revision=2)).json == {'deleted': True}
    assert store.data == results
    assert client.post(API + 'read', json=key).status_code == 410
    assert client.post(API + 'save', json=dict(key, revision=2, envelope=EDIT)).status_code == 410


def test_invalid_grants_and_malformed_requests_do_not_create_or_change_a_copy(academy, draft):
    client = academy.client
    for grant in ('', 'invalid', None):
        assert client.post(API + 'create', json=dict(draft, grant=grant)).status_code == 403
    assert client.post(API + 'create', data='{}').status_code == 403
    assert client.post(API + 'create', json=draft, headers={'Sec-Fetch-Site': 'cross-site'}).status_code == 403
    for invalid in ([], {}, dict(draft, code='0123'), dict(draft, sessionId='s1'), dict(draft, proof='0123'),
                    dict(draft, envelope='AA=='), dict(draft, envelope='?' * 100), dict(draft, envelope=None)):
        assert client.post(API + 'create', json=invalid).status_code == 400
    assert client.post(API + 'create', json=dict(draft, envelope='A' * 1_400_000)).status_code == 413
    assert not academy.store.list(copies.COLLECTION)
    key = create(client, draft)
    for invalid in ({'revision': True}, {'revision': 0}, {'revision': '1'}, {'proof': None}, {'handle': 'x'},
                    {'envelope': 'not encoded'}, {'courseId': 'c1'}):
        body = dict(key, revision=1, envelope=EDIT)
        body.update(invalid)
        assert client.post(API + 'save', json=body).status_code == 400
    assert client.post(API + 'read', json=key).json == {'revision': 1, 'envelope': ORIGINAL}


def test_short_lived_grant_is_only_needed_to_create_a_copy(academy, draft, monkeypatch):
    key = create(academy.client, draft)
    timestamp = TimestampSigner.get_timestamp
    monkeypatch.setattr(TimestampSigner, 'get_timestamp', lambda signer: timestamp(signer) + 8 * DAY)
    assert academy.client.post(API + 'create', json=draft).status_code == 403
    assert academy.client.post(API + 'read', json=key).json == {'revision': 1, 'envelope': ORIGINAL}


def test_only_a_confirmed_current_opening_renews_a_copy(academy, draft, clock):
    client = academy.client
    key = create(client, draft)
    original_deadline = clock.now + 90 * DAY
    clock.now += 89 * DAY
    first = client.post(API + 'read', json=key).json
    second = client.post(API + 'read', json=key).json
    saved = client.post(API + 'save', json=dict(key, revision=first['revision'], envelope=EDIT))
    assert saved.json == {'revision': 2, 'expires': original_deadline}
    for action in ('open', 'save', 'delete'):
        body = dict(key, revision=second['revision'])
        if action == 'save':
            body['envelope'] = ORIGINAL
        conflict = client.post(API + action, json=body)
        assert conflict.status_code == 409 and conflict.json == {'error': 'conflict'}
    assert academy.store.list(copies.COLLECTION)[0]['expires'] == original_deadline
    assert client.post(API + 'read', json=key).json == {'revision': 2, 'envelope': EDIT}
    renewed = client.post(API + 'open', json=dict(key, revision=2))
    assert renewed.json == {'revision': 2, 'expires': clock.now + 90 * DAY}
    clock.now += 90 * DAY - 1
    assert client.post(API + 'read', json=key).status_code == 200
    clock.now += 1
    assert client.post(API + 'open', json=dict(key, revision=2)).status_code == 410
    assert not academy.store.list(copies.COLLECTION)


def test_wrong_code_wait_is_per_link_across_clients_and_retried_transactions(academy, draft, clock):
    client = academy.client
    key = create(client, draft)
    other = create(client, draft)
    wrong = dict(key, proof='B' * 43)
    for _ in range(4):
        denied = client.post(API + 'read', json=wrong)
        assert denied.status_code == 403 and denied.json == {'error': 'code'}
    fifth = client.post(API + 'read', json=wrong)
    assert fifth.status_code == 429 and fifth.headers['Retry-After'] == '60'
    assert client.post(API + 'read', json=other).status_code == 200
    clock.now += 59
    another = client.application.test_client()
    waiting = another.post(API + 'open', json=dict(key, revision=1), environ_overrides={'REMOTE_ADDR': '192.0.2.1'})
    assert waiting.status_code == 429 and waiting.json == {'error': 'wait', 'retryAfter': 1}
    clock.now += 1
    assert client.post(API + 'read', json=wrong).headers['Retry-After'] == '120'
    clock.now += 120
    assert client.post(API + 'read', json=key).status_code == 200
    assert client.post(API + 'open', json=dict(key, revision=1)).status_code == 200
    assert client.post(API + 'read', json=wrong).status_code == 403


def test_only_admin_with_fresh_confirmation_can_pause_or_remove_copies(academy, draft):
    client = academy.client
    key = create(client, draft)
    for headers, status in (({}, 401), (who('member'), 403)):
        assert client.get(API + 'settings', headers=headers).status_code == status
        for action in ('pause', 'resume', 'deleteAll'):
            body = dict(action=action, revision=0, confirm=True)
            assert client.post(API + 'settings', headers=headers, json=body).status_code == status
    assert change(client, 'deleteAll', 0, confirm=False).status_code == 400
    assert change(client, 'deleteAll', False).status_code == 400
    assert change(client, 'pause', 0).json == {'paused': True, 'revision': 1, 'deleting': False}
    assert change(client, 'deleteAll', 0).status_code == 409
    assert change(client, 'resume', 0).status_code == 409
    tab = dict(key, revision=1)
    for action, data in [('create', draft), ('read', key), ('open', tab),
                         ('save', dict(tab, envelope=EDIT)), ('delete', tab)]:
        paused = client.post(API + action, json=data)
        assert paused.status_code == 423 and paused.json == {'error': 'paused'}
    assert change(client, 'resume', 1).json == {'paused': False, 'revision': 2, 'deleting': False}
    assert client.post(API + 'read', json=key).json == {'revision': 1, 'envelope': ORIGINAL}


def test_cleanup_still_expires_paused_copies_and_spares_recently_opened_ones(academy, draft, clock):
    client, store = academy.client, academy.store
    old = create(client, draft)
    renewed = create(client, draft)
    clock.now += DAY
    assert client.post(API + 'open', json=dict(renewed, revision=1)).status_code == 200
    assert change(client, 'pause', 0).status_code == 200
    clock.now += 89 * DAY
    copies.cleanup_batch(store)
    assert len(store.list(copies.COLLECTION)) == 1
    assert change(client, 'resume', 1).status_code == 200
    assert client.post(API + 'read', json=old).status_code == 410
    assert client.post(API + 'read', json=renewed).status_code == 200


def test_delete_all_immediately_revokes_open_tabs_but_spares_subsequent_copies(academy, draft):
    client, store = academy.client, academy.store
    previous = [create(client, draft) for _ in range(12)]
    assert change(client, 'deleteAll', 0).json == {'paused': False, 'revision': 1, 'deleting': True}
    assert 0 < len(store.list(copies.COLLECTION)) < len(previous)
    new = create(client, draft)
    assert change(client, 'deleteAll', 1).status_code == 409
    # The in-memory store sweeps in insertion order. The final row still exists.
    tab = dict(previous[-1], revision=1, envelope=EDIT)
    assert client.post(API + 'save', json=tab).status_code == 410
    assert client.post(API + 'read', json=previous[-2]).status_code == 410
    for _ in range(10):
        if not copies.cleanup_batch(store):
            break
    assert client.get(API + 'settings', headers=ADMIN).json == {'paused': False, 'revision': 1, 'deleting': False}
    assert len(store.list(copies.COLLECTION)) == 1
    assert client.post(API + 'read', json=new).status_code == 200
    assert change(client, 'deleteAll', 1).json == {'paused': False, 'revision': 2, 'deleting': False}
    assert not store.list(copies.COLLECTION)


def test_a_class_can_open_private_links_without_spending_the_administrators_write_budget(academy, draft, monkeypatch):
    client = academy.client
    monkeypatch.setattr(academy_limits, 'WRITES_PER_ADDRESS', 2)
    first, second = create(client, draft), create(client, draft)
    assert client.post(API + 'create', json=draft).status_code == 429
    for key in (first, second):
        assert client.post(API + 'read', json=key).status_code == 200
        assert client.post(API + 'open', json=dict(key, revision=1)).status_code == 200
    assert change(client, 'pause', 0).status_code == 200
    assert client.post(API + 'read', json=first).status_code == 423


def test_large_multi_scale_copies_still_fit_on_creation_and_edit(academy, draft):
    # A course with 17 scales of 30 long factors each can reach this size after
    # adding the personal items, JSON escaping, IV and authentication tag.
    client = academy.client
    maximum = base64.b64encode(b'A' * 1_020_000).decode()
    oversized = base64.b64encode(b'B' * 1_020_001).decode()
    key = create(client, dict(draft, envelope=maximum))
    assert client.post(API + 'create', json=dict(draft, envelope=oversized)).status_code == 400
    assert client.post(API + 'save', json=dict(key, revision=1, envelope=oversized)).status_code == 400
    assert client.post(API + 'save', json=dict(key, revision=1, envelope=maximum)).status_code == 200
    assert client.post(API + 'read', json=key).json == {'revision': 2, 'envelope': maximum}


def test_daily_creation_limit_is_shared_by_the_network_and_preserves_existing_copies(academy, draft, monkeypatch):
    client = academy.client
    now = [0]
    monkeypatch.setattr(academy_limits, '_clock', lambda: now[0])
    monkeypatch.setattr(academy_limits, 'PRIVATE_CREATIONS_PER_ADDRESS_PER_DAY', 2)
    school = {'X-Forwarded-For': '2001:db8:7:9::1'}
    phone = {'X-Forwarded-For': '2001:db8:7:9::2'}
    other = {'X-Forwarded-For': '2001:db8:7:a::1'}
    assert client.post(API + 'create', json=dict(draft, grant='invalid'), headers=school).status_code == 403
    first = client.post(API + 'create', json=draft, headers=school)
    assert first.status_code == 201
    now[0] += 60
    assert client.post(API + 'create', json=draft, headers=phone).status_code == 201
    now[0] += 60
    wait = client.post(API + 'create', json=draft, headers=school)
    assert wait.status_code == 429 and int(wait.headers['Retry-After']) == DAY - now[0]
    assert len(academy.store.list(copies.COLLECTION)) == 2
    assert client.post(API + 'create', json=draft, headers=other).status_code == 201
    key = dict(handle=first.json['handle'], proof=PROOF)
    assert client.post(API + 'read', json=key, headers=school).status_code == 200
    assert client.post(API + 'open', json=dict(key, revision=1), headers=school).status_code == 200
    assert client.post(API + 'save', json=dict(key, revision=1, envelope=EDIT), headers=school).status_code == 200
    assert client.post(API + 'delete', json=dict(key, revision=2), headers=school).status_code == 200
    assert client.post(API + 'create', json=draft, headers=phone).status_code == 429
    now[0] = DAY
    assert client.post(API + 'create', json=draft, headers=school).status_code == 201


def test_ten_full_rooms_can_create_copies_on_one_network_in_a_day(academy, draft, monkeypatch):
    tick = [0]
    monkeypatch.setattr(academy_limits, '_clock', lambda: tick[0])
    for _ in range(10):
        for _ in range(180):
            key = create(academy.client, draft)
            # Keep retried transaction snapshots small. Deleting a copy does not refund its creation.
            assert academy.client.post(API + 'delete', json=dict(key, revision=1)).status_code == 200
        tick[0] += 60
    response = academy.client.post(API + 'create', json=draft)
    assert response.status_code == 429 and int(response.headers['Retry-After']) == DAY - tick[0]
    tick[0] = DAY
    create(academy.client, draft)
