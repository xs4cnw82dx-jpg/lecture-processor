"""Taking over the editing turn, also many times in a row: one writer at a time, and no saved edit lost.

The store runs transactions as Firestore does: a transaction whose reads changed before it commits runs again.
"""
import threading
from unittest.mock import patch

import pytest

from lecture_processor.services import elearning_service as service
from scripts.academy_preview import academy_preview
from tests.test_elearning_live_lifecycle import FirestoreLikeStore

OWNER = {'Authorization': 'Bearer academy-preview-token'}
EDITOR = {'Authorization': 'Bearer academy-preview-editor'}


@pytest.fixture()
def editing(tmp_path):
    with academy_preview(tmp_path / 'synthetic.json', memory=True) as app:
        store = FirestoreLikeStore()
        with patch.object(service, '_store', return_value=store):
            client = app.test_client()
            created = client.post('/api/elearning/expeditions', headers=OWNER, json={'title': 'Samen bewerken'})
            assert created.status_code == 201, created.json
            course = created.json['expedition']
            shared = client.post(f"/api/elearning/expeditions/{course['id']}/sharing", headers=OWNER,
                                 json={'action': 'add_member', 'email': 'editor@example.test', 'role': 'edit'})
            assert shared.status_code == 200, shared.json
            yield client, store, course['id']


def _meanwhile(work):
    """Run another request at this moment, as another browser does: on a thread of its own, so it shares nothing."""
    def run():
        done = threading.Thread(target=work)
        done.start()
        done.join()
    return run


def _tab(who, name):
    return {**who, 'X-Elearning-Session': name}


def _take(client, eid, tab):
    turn = client.post(f'/api/elearning/expeditions/{eid}/lease', headers=tab, json={'action': 'acquire', 'takeover': True}).json
    assert turn['granted'] is True
    return turn['lease_token']


def _save(client, eid, tab, token, title):
    course = client.get(f'/api/elearning/expeditions/{eid}', headers=tab).json['expedition']
    course['title'] = title
    return client.put(f'/api/elearning/expeditions/{eid}', headers=tab, json={
        **course, 'lease_token': token, 'base_revision': course['revision'], 'editedLanguage': 'nl'})


def test_a_takeover_that_lands_while_a_save_is_written_stops_that_save(editing):
    client, store, eid = editing
    owner, editor = _tab(OWNER, 'tab-owner'), _tab(EDITOR, 'tab-editor')
    token = _take(client, eid, owner)
    before = store.get(f'elearning_expeditions/{eid}')['revision']
    taken = {}
    # The colleague's takeover commits between the save's reads and its write.
    store.before_commit = _meanwhile(lambda: taken.update(token=_take(client.application.test_client(), eid, editor)))
    refused = _save(client, eid, owner, token, 'Titel van de eigenaar')
    assert refused.status_code == 409 and store.reruns >= 1
    assert store.get(f'elearning_expeditions/{eid}')['title'] == 'Samen bewerken'
    assert _save(client, eid, editor, taken['token'], 'Titel van de collega').status_code == 200
    stored = store.get(f'elearning_expeditions/{eid}')
    assert stored['title'] == 'Titel van de collega' and stored['revision'] == before + 1


def test_quick_takeovers_back_and_forth_leave_one_writer_and_every_saved_edit(editing):
    client, store, eid = editing
    tabs = [_tab(OWNER, 'tab-a'), _tab(EDITOR, 'tab-b'), _tab(OWNER, 'tab-c')]
    start = store.get(f'elearning_expeditions/{eid}')['revision']
    tokens, saved = {}, []
    for turn in range(24):
        tab = tabs[turn % 3]
        tokens[tab['X-Elearning-Session']] = _take(client, eid, tab)
        # Every tab that lost the turn is refused, with the token it last had.
        for other in tabs:
            if other is tab or other['X-Elearning-Session'] not in tokens:
                continue
            late = _save(client, eid, other, tokens[other['X-Elearning-Session']], f'te laat {turn}')
            assert late.status_code == 409, late.json
        if turn % 2 == 0:
            title = f"{tab['X-Elearning-Session']} {turn}"
            assert _save(client, eid, tab, tokens[tab['X-Elearning-Session']], title).status_code == 200
            saved.append(title)
    stored = store.get(f'elearning_expeditions/{eid}')
    assert stored['revision'] == start + len(saved)
    assert stored['title'] == saved[-1]
    # The last holder still has the turn; the course page and editor name the right person.
    assert client.get(f'/api/elearning/expeditions/{eid}', headers=OWNER).json['expedition']['editor']['user_id'] == 'studio-owner'


def _follow(tab, mode, previous=None, revision=1):
    headers = {**tab, 'X-Xped-Follow': mode, 'X-Xped-Revision': str(revision)}
    if previous:
        headers['X-Xped-Cursor'] = previous['cursor']
    return headers


def test_readers_get_only_new_committed_content_and_never_the_owners_fields(editing, monkeypatch):
    client, store, eid = editing
    owner, reader = _tab(OWNER, 'a'), _tab(EDITOR, 'b')
    url = f'/api/elearning/expeditions/{eid}/revision'
    token = _take(client, eid, owner)
    first = client.get(url, headers=_follow(reader, 'read')).json
    assert 'expedition' not in first and not first['same_account']
    # A conditional check between saves does not go back to the database.
    monkeypatch.setattr('lecture_processor.services.academy_editor_updates._WAIT_SECONDS', 0)
    with patch.object(store, 'get', side_effect=AssertionError('unexpected database read')):
        idle = client.get(url, headers=_follow(reader, 'read', first))
        assert set(idle.json) == {'unchanged', 'cursor', 'checkAfterMs'} and idle.json['unchanged']
    assert _save(client, eid, owner, 'wrong turn', 'Not committed').status_code == 409
    assert client.get(url, headers=_follow(reader, 'read', first)).json['unchanged']
    assert _save(client, eid, owner, token, 'Samen verder').status_code == 200
    updated = client.get(url, headers=_follow(reader, 'read', first)).json
    assert updated['revision'] == 2 and updated['expedition']['title'] == 'Samen verder'
    assert not {'lease', 'members', 'owner_uid', 'owner_email', 'folder_id'} & updated['expedition'].keys()
    assert 'user_id' not in updated['editor']
    assert client.get(url, headers=_follow(reader, 'read', updated, 2)).json['unchanged']
    # Without the opt-in the existing lightweight response stays the same.
    assert set(client.get(url, headers=reader).json) == {'revision', 'updatedAt', 'editor'}


def test_cursors_are_bound_to_the_reader_and_access_is_checked_again_after_a_change(editing):
    client, _, eid = editing
    url = f'/api/elearning/expeditions/{eid}'
    owner, reader = _tab(OWNER, 'a'), _tab(EDITOR, 'b')
    _take(client, eid, owner)
    first = client.get(url + '/revision', headers=_follow(reader, 'read')).json
    headers = _follow(reader, 'read', first)
    assert client.get(url + '/revision', headers={**headers, 'Authorization': ''}).status_code == 403
    another = client.get(url + '/revision', headers={**headers, 'X-Elearning-Session': 'other'}).json
    assert another['revision'] == first['revision'] and another['cursor'] != first['cursor']
    assert client.post(url + '/sharing', headers=owner, json={
        'action': 'add_member', 'email': 'editor@example.test', 'role': 'translate'}).status_code == 200
    assert client.get(url + '/revision', headers=headers).status_code == 403
    assert client.get(url + '/revision', headers=reader).status_code == 200


def test_busy_studio_network_slows_automatic_checks_before_it_runs_out_of_reads(editing, monkeypatch):
    client, _, eid = editing
    url = f'/api/elearning/expeditions/{eid}'
    reader = _follow(_tab(EDITOR, 'b'), 'read')
    monkeypatch.setitem(service.academy_limits.GET_LIMITS, 'studio', 3)
    monkeypatch.setattr(service.academy_limits, '_clock', lambda: 100)
    assert client.get(url + '/revision', headers=reader).json['checkAfterMs'] < 1000
    assert client.get(url + '/revision', headers=reader).json['checkAfterMs'] >= 5000
    assert client.get(url, headers=reader).status_code == 200


def test_a_handoff_wakes_the_previous_writer_and_release_wakes_the_readers(editing):
    from concurrent.futures import ThreadPoolExecutor, TimeoutError

    client, _, eid = editing
    owner, editor = _tab(OWNER, 'a'), _tab(EDITOR, 'b')
    url = f'/api/elearning/expeditions/{eid}'
    _take(client, eid, owner)
    holder = client.get(url + '/revision', headers=_follow(owner, 'hold')).json
    assert holder['held_here']
    other = client.get(url + '/revision', headers=_follow(_tab(OWNER, 'second'), 'read')).json
    assert other['same_account'] and not other['held_here']

    def check(tab, mode, previous):
        return client.application.test_client().get(url + '/revision', headers=_follow(tab, mode, previous)).json

    with ThreadPoolExecutor(2) as pool:
        waiting = pool.submit(check, owner, 'hold', holder)
        with pytest.raises(TimeoutError):
            waiting.result(timeout=0.1)
        token = _take(client, eid, editor)
        changed = waiting.result(timeout=1)
        assert not changed['held_here'] and not changed['same_account'] and changed['editor']['name'] == 'editor'
        watching = check(owner, 'read', None)
        left = pool.submit(check, owner, 'read', watching)
        with pytest.raises(TimeoutError):
            left.result(timeout=0.1)
        assert client.post(url + '/lease', headers=editor, json={'action': 'release', 'lease_token': token}).status_code == 200
        assert left.result(timeout=1)['editor'] is None


def test_a_save_during_the_initial_revision_read_is_followed_immediately(editing, monkeypatch):
    client, store, eid = editing
    writer, reader = _tab(OWNER, 'one'), _tab(EDITOR, 'two')
    token = _take(client, eid, writer)
    get = store.get

    def save_between_read_and_reply(path, *, fields=None):
        value = get(path, fields=fields)
        if fields and 'lease' in fields:
            monkeypatch.setattr(store, 'get', get)
            _meanwhile(lambda: _save(client.application.test_client(), eid, writer, token, 'Al verder'))()
        return value

    monkeypatch.setattr(store, 'get', save_between_read_and_reply)
    url = f'/api/elearning/expeditions/{eid}/revision'
    first = client.get(url, headers=_follow(reader, 'read')).json
    assert first['revision'] == 1
    assert client.get(url, headers=_follow(reader, 'read', first)).json['expedition']['title'] == 'Al verder'


def test_membership_revoked_between_revision_and_content_read_returns_no_content(editing, monkeypatch):
    client, store, eid = editing
    url = f'/api/elearning/expeditions/{eid}'
    owner, reader = _tab(OWNER, 'one'), _tab(EDITOR, 'two')
    token = _take(client, eid, owner)
    assert _save(client, eid, owner, token, 'Al verder').status_code == 200
    get = store.get

    def revoke_during_read(path, *, fields=None):
        value = get(path, fields=fields)
        if fields and 'lease' in fields:
            monkeypatch.setattr(store, 'get', get)
            _meanwhile(lambda: client.application.test_client().post(url + '/sharing', headers=owner, json={
                'action': 'remove_member', 'email': 'editor@example.test'}))()
        return value

    monkeypatch.setattr(store, 'get', revoke_during_read)
    answer = client.get(url + '/revision', headers=_follow(reader, 'read'))
    assert answer.status_code == 403
    assert 'expedition' not in answer.json
