"""Two people edit one course: only the holder of the turn can save."""
import threading
from unittest.mock import patch

import pytest

from lecture_processor.services import elearning_service as service
from tests.test_elearning_live_lifecycle import FirestoreLikeStore


OWNER = {'Authorization': 'Bearer studio-owner'}
EDITOR = {'Authorization': 'Bearer editor'}


@pytest.fixture()
def editing(course_host):
    store = FirestoreLikeStore()
    with patch.object(service, '_store', return_value=store):
        client = course_host.client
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


def test_reacquiring_a_turn_in_the_same_tab_invalidates_its_earlier_save(editing):
    client, store, eid = editing
    tab = _tab(OWNER, 'original-tab')
    first = _take(client, eid, tab)
    _take(client, eid, _tab(EDITOR, 'another-tab'))
    latest = _take(client, eid, tab)
    assert first != latest
    before = store.get(f'elearning_expeditions/{eid}')
    assert _save(client, eid, tab, first, 'Old change').status_code == 409
    assert store.get(f'elearning_expeditions/{eid}') == before
    assert _save(client, eid, tab, latest, 'Current change').status_code == 200
    assert store.get(f'elearning_expeditions/{eid}')['title'] == 'Current change'


def test_the_owner_retains_the_course_when_a_collaborator_tries_to_remove_it(editing):
    client, store, eid = editing
    url = f'/api/elearning/expeditions/{eid}'
    # A collaborator with an active turn can edit the course.
    tab = _tab(EDITOR, 'editor-tab')
    lease = _take(client, eid, tab)
    assert _save(client, eid, tab, lease, 'Shared course').status_code == 200
    before = store.get(f'elearning_expeditions/{eid}')
    for actor in (tab, _tab({'Authorization': 'Bearer other'}, 'unrelated-tab')):
        assert client.delete(url, headers=actor).status_code == 404
        assert store.get(f'elearning_expeditions/{eid}') == before
        assert client.get(url, headers=OWNER).json['expedition']['title'] == 'Shared course'
    assert client.delete(url, headers=_tab(OWNER, 'owner-tab')).status_code == 200
    assert store.get(f'elearning_expeditions/{eid}') is None
