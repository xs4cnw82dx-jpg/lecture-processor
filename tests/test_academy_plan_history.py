"""Old and new plans can coexist. Only authored content travels between courses."""

import pytest

from tests.test_academy_plan_two import answer, plan
from tests.test_academy_server_audit import ADMIN, LIBRARY, academy as academy_fixture, submit
from tests.test_academy_versions import at, save
from tests.test_academy_workbook import _create, _text

academy = academy_fixture
SESSION = 'lrn_1234567890'


def _blocks(course):
    return course['modules'][0]['steps'][0]['blocks']


def _publish(client, eid):
    response = client.post(f'{LIBRARY}/{eid}/sharing', headers=ADMIN, json={
        'action': 'update_public', 'enabled': True, 'collectResponses': True,
    })
    assert response.status_code == 200, response.json
    return response.json['share']


def _legacy_course(client):
    return _create(client, [{'type': 'mini_plan', 'id': 'original', 'data': {
        'title': _text('Eerste plan', 'Erster Plan'),
        'suggestions': [{'id': 'bike', 'label': _text('Fietsen', 'Radfahren')}],
    }}], 'elearning')


def test_adding_a_second_plan_preserves_earlier_answers_and_the_original_version(academy, monkeypatch):
    client = academy.client
    at(monkeypatch, 2026, 12, 8, 10)
    eid = _legacy_course(client)
    token = _publish(client, eid)['token']
    legacy = ['Fietsen', 'Even naar buiten']
    assert submit(client, token, sessionId=SESSION, answers={'original': legacy}).status_code == 200

    at(monkeypatch, 2026, 12, 9, 10)
    save(client, eid, lambda course: _blocks(course).append(plan()))
    assert submit(client, token, sessionId=SESSION, answers={'q_mini_plan': answer(False)}).status_code == 200
    row, = academy.store.list('elearning_responses', 'expedition_id', eid)
    assert row['answers']['original'] == legacy
    assert row['answers']['q_mini_plan']['ids'] == ['walk']
    csv = client.get(f'{LIBRARY}/{eid}/responses/export.csv', headers=ADMIN).data.decode('utf-8-sig')
    assert all(text in csv for text in (*legacy, 'Wandelen'))
    assert 'Na het ontbijt' not in csv and 'Langs het water' not in csv

    restored = client.post(f'/api/academy/courses/{eid}/versions/2026-12-08/copy', headers=ADMIN, json={})
    assert restored.status_code == 201, restored.json
    original, = _blocks(restored.json['expedition'])
    assert original['id'] == 'original' and original['data'].get('planVersion', 1) == 1
    assert original['data']['suggestions'][0]['label']['de'] == 'Radfahren'


@pytest.mark.parametrize('operation', ['duplicate', 'import', 'version'])
@pytest.mark.parametrize('academy', ['retried'], indirect=True)
def test_plan_copies_keep_ordered_choices_and_prompts_with_fresh_consent(academy, monkeypatch, operation):
    client = academy.client
    at(monkeypatch, 2026, 12, 8, 10)
    eid = _legacy_course(client)
    path = f'{LIBRARY}/{eid}'
    block = plan()
    block['data']['suggestions'].reverse()
    saved = save(client, eid, lambda course: _blocks(course).append(block))['expedition']
    source = _publish(client, eid)
    details = [
        {'actionId': 'walk', 'questionId': 'when', 'text': 'Woensdag'},
        {'actionId': 'walk', 'questionId': 'path', 'text': 'Langs het water'},
        {'actionId': 'sleep', 'questionId': 'when', 'text': 'Elke avond'},
        {'actionId': 'sleep', 'questionId': 'time', 'text': 'Om tien uur'},
    ]
    shared = {'ids': ['walk', 'sleep'], 'custom': [], 'details': details, 'shareDetails': True}
    answers = {'original': {'ids': ['bike'], 'custom': ['Na mijn werk']}, 'q_mini_plan': shared}
    assert submit(client, source['token'], sessionId=SESSION, answers=answers).status_code == 200

    if operation == 'duplicate':
        result = client.post(path + '/duplicate', headers=ADMIN, json={})
    elif operation == 'import':
        exported = client.get(path + '/content-export', headers=ADMIN)
        assert all(text not in exported.text for text in ('Na mijn werk', 'Langs het water', source['token'], SESSION))
        template = exported.json['course']
        assert client.post('/api/elearning/import-preview', headers=ADMIN, json=template).status_code == 200
        result = client.post(LIBRARY, headers=ADMIN, json=template)
    else:
        at(monkeypatch, 2026, 12, 9, 10)
        save(client, eid, lambda course: _blocks(course)[1]['data'].update(followUpEnabled=False, followUps=[]))
        result = client.post(f'/api/academy/courses/{eid}/versions/2026-12-08/copy', headers=ADMIN, json={})
    assert result.status_code == 201, result.json
    copy = result.json['expedition']
    assert copy['id'] != eid and not copy['share']['enabled']
    assert _blocks(copy) == _blocks(saved)
    new = _publish(client, copy['id'])
    assert new['token'] != source['token']
    public = client.get('/api/elearning/public/' + new['token']).json['expedition']
    legacy, modern = _blocks(public)
    assert legacy['data'].get('planVersion', 1) == 1 and modern['data']['planVersion'] == 2
    assert [choice['id'] for choice in modern['data']['suggestions']] == ['sleep', 'walk']
    assert [(q['id'], q['actionId'], q['label']['de']) for q in modern['data']['followUps']] == [
        ('when', '', 'Wann?'), ('path', 'walk', 'Welche Strecke?'), ('time', 'sleep', 'Um wie viel Uhr?'),
    ]
    stale = submit(client, new['token'], sessionId=SESSION, collectionVersion=source['collectionVersion'], answers=answers)
    assert stale.status_code == 409
    assert not academy.store.list('elearning_responses', 'expedition_id', copy['id'])

    private = {**shared, 'shareDetails': False}
    assert submit(client, new['token'], sessionId=SESSION, answers={'q_mini_plan': private}).status_code == 200
    row, = academy.store.list('elearning_responses', 'expedition_id', copy['id'])
    assert row['answers'] == {'q_mini_plan': {**private, 'details': []}}
    source_row, = academy.store.list('elearning_responses', 'expedition_id', eid)
    assert source_row['answers'] == answers
    assert submit(client, new['token'], sessionId=SESSION, answers=answers).status_code == 200
    row, = academy.store.list('elearning_responses', 'expedition_id', copy['id'])
    assert row['answers'] == answers
