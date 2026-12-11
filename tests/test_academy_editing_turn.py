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
