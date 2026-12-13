"""What an author can see in larger course libraries."""
import pytest

from lecture_processor.repositories.elearning_repo import ElearningStore
from tests.support.firestore_transport import FirestoreTransport

from tests.test_academy_server_audit import ADMIN, LIBRARY, academy as academy_fixture, make_course, who

academy = academy_fixture


def test_sharing_keeps_every_current_invitation_visible_and_revocable(academy):
    client, store = academy.client, academy.store
    course = make_course(client)
    url = f"{LIBRARY}/{course['id']}/sharing"
    active = set()
    for i in range(401):
        key = f'grt_{i}'
        grant = {'id': key, 'expedition_id': course['id'], 'revoked': i < 200, 'target_language': 'de',
                 'token': f'example-invitation-{i}'}
        store.put('elearning_grants/' + key, grant)
        if not grant['revoked']:
            active.add(key)
    store.put('elearning_grants/grt_elsewhere', {**grant, 'id': 'grt_elsewhere', 'expedition_id': 'other'})
    store.put('elearning_grants/grt_old', {**grant, 'id': 'grt_old', 'target_language': 'en'})

    def visible(headers):
        res = client.get(url, headers=headers)
        assert res.status_code == 200
        return {entry['id'] for entry in res.json['grants']}

    assert visible(ADMIN) == active
    assert client.post(url, headers=ADMIN, json={'action': 'revoke_grant', 'grantId': 'grt_400'}).status_code == 200
    assert visible(ADMIN) == active - {'grt_400'}
    assert client.post(url, headers=ADMIN, json={'action': 'add_member', 'email': 'editor@example.test',
                                                'role': 'edit'}).status_code == 200
    assert visible(who('editor')) == set()


def test_counting_selected_questions_skips_other_answer_content(academy, monkeypatch):
    client, store = academy.client, academy.store
    course = make_course(client)
    for i, answers in enumerate([{'mf1': 'myth', '9-dash': 0}, {'mf1': 'fact'}, {'9-dash': 1}, {}]):
        store.put(f'elearning_responses/s{i}', {'expedition_id': course['id'],
                                               'answers': {**answers, 'writing': 'word' * 1000}})
    returned = []

    def track(read):
        def measured(collection, *args, **kwargs):
            rows = read(collection, *args, **kwargs)
            if collection == 'elearning_responses':
                returned.extend(set(row.get('answers', {})) for row in rows)
            return rows
        return measured

    for name in ('stream', 'list'):
        monkeypatch.setattr(store, name, track(getattr(store, name)))
    url = f"{LIBRARY}/{course['id']}/outline-results"
    assert client.get(url + '?block=mf1&block=9-dash&block=mf1', headers=ADMIN).json == {'answers': 3}
    assert returned and set.union(*returned) == {'mf1', '9-dash'}
    returned.clear()
    assert client.get(url + '?block=9-dash', headers=ADMIN).json == {'answers': 2}
    assert set.union(*returned) == {'9-dash'}


@pytest.mark.parametrize('block', ['stap 1', 'q', 'old.part', '_el_list'])
def test_projected_answers_keep_original_question_keys(academy, monkeypatch, block):
    client, store = academy.client, academy.store
    course = make_course(client)
    url = f"{LIBRARY}/{course['id']}/outline-results"
    transport = FirestoreTransport()
    monkeypatch.setattr(store, 'stream', ElearningStore(transport.client).stream)
    transport.answer('elearning_responses', {'first': {'answers': {block: 'myth'}},
                                              'second': {'answers': {'mf1': 'fact'}}})
    response = client.get(url, headers=ADMIN, query_string=[('block', block), ('block', 'mf1')])
    assert response.status_code == 200 and response.json == {'answers': 2}
    path = 'answers.' + (block if block.isidentifier() else f'`{block}`')
    assert set(transport.selected()) == {'answers.mf1', path}


@pytest.mark.parametrize('academy', ['single', 'retried'], indirect=True)
def test_pinning_reads_the_library_once_per_transaction(academy, monkeypatch):
    client, store = academy.client, academy.store
    folders = 'academy_users/studio-owner/folders/'
    for i in range(210):
        store.put(folders + str(i), {'name': f'Folder {i}', 'pinned': i == 2})
    calls = []

    def count(read):
        def measured(path, *args, **kwargs):
            if path.startswith(folders[:-1]):
                calls.append(path)
            return read(path, *args, **kwargs)
        return measured

    for name in ('list', 'get'):
        monkeypatch.setattr(store, name, count(getattr(store, name)))
    res = client.put('/api/academy/folders/pinned', headers=ADMIN, json={'folders': ['209']})
    assert res.status_code == 200
    assert calls == [folders[:-1]] * (1 + store.retries)
    assert store.get(folders + '209') == {'name': 'Folder 209', 'pinned': True}
    assert store.get(folders + '2') == {'name': 'Folder 2', 'pinned': False}
