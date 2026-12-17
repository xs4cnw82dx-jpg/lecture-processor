"""A delayed live vote cannot override a participant's withdrawal in another tab."""
import pytest

from lecture_processor.services import elearning_live as live
from tests.test_academy_drawing_library import edit
from tests.test_academy_plan_two import answer, plan
from tests.test_academy_server_audit import ADMIN, LIBRARY, academy as academy_fixture
from tests.test_academy_workbook import _create

academy = academy_fixture


@pytest.mark.parametrize('academy', ['single', 'retried'], indirect=True)
def test_withdrawal_wins_an_edit_tie_and_survives_an_older_request_arriving_after_a_restart(academy):
    client = academy.client
    eid = _create(client, [plan()], 'hybrid')
    client.post(f'{LIBRARY}/{eid}/sharing', headers=ADMIN, json={
        'action': 'update_public', 'enabled': True, 'collectResponses': True,
    })
    code = client.post(f'{LIBRARY}/{eid}/live-sessions', headers=ADMIN, json={}).json['session']['code']
    client.patch(f'/api/elearning/live-sessions/{code}', headers=ADMIN, json={'currentSlideIndex': 1})
    phone = {'X-Xped-Participant': 'lrn_' + 'a' * 32}
    room = f'/api/elearning/public/live/{code}'
    state = client.get(room, headers=phone).json

    def vote(snapshot, revision, value):
        return client.post(room + '/answer', headers=phone, json={
            'blockId': 'q_mini_plan', 'value': value, 'consent': True,
            'collectionVersion': snapshot['collectionVersion'],
            'planEpoch': snapshot['planEpoch'], 'planRevision': revision,
        })

    assert vote(state, 1, answer(True)).json['stored'] is True
    assert vote(state, 2, answer(False)).json['stored'] is True
    assert vote(state, 2, answer(True)).json['superseded'] is True
    row, = academy.store.list('elearning_responses', 'expedition_id', eid)
    assert row['answers']['q_mini_plan'] == {'ids': ['walk'], 'shareDetails': False, 'details': [], 'custom': []}
    assert vote(state, 4, {'ids': []}).json['stored'] is True
    assert vote(state, 3, answer(True)).json['superseded'] is True
    assert client.get(room, headers=phone).json['myAnswers'] == {}
    live.reset_memory()
    delayed = vote(state, 3, answer(True))
    assert delayed.status_code == 409 and delayed.json['refreshPlan'] is True
    assert academy.store.list('elearning_responses', 'expedition_id', eid) == []
    current = client.get(room, headers=phone).json
    assert current['myAnswers'] == {}
    assert vote(current, 5, answer(True)).json['stored'] is True


@pytest.mark.parametrize('kind', ['reflection', 'wordcloud', 'balance_scale', 'mini_plan'])
def test_replacing_a_plan_cannot_turn_author_only_writing_into_projected_text(academy, kind):
    client = academy.client
    eid = _create(client, [plan()], 'hybrid')
    api = f'{LIBRARY}/{eid}'
    client.post(api + '/sharing', headers=ADMIN, json={'enabled': True, 'collectResponses': True})
    code = client.post(api + '/live-sessions', headers=ADMIN, json={}).json['session']['code']
    presenter = f'/api/elearning/live-sessions/{code}'
    client.patch(presenter, headers=ADMIN, json={'currentSlideIndex': 1, 'resultsVisible': True})
    device = {'X-Xped-Participant': 'lrn_' + 'a' * 32}
    room = f'/api/elearning/public/live/{code}'
    phone = client.get(room, headers=device).json
    vote = {'blockId': 'q_mini_plan', 'consent': True, 'value': answer(True),
            'collectionVersion': phone['collectionVersion'], 'planEpoch': phone['planEpoch'], 'planRevision': 1}
    assert client.post(room + '/answer', headers=device, json=vote).json['stored'] is True

    def replace(course):
        block = course['modules'][0]['steps'][0]['blocks'][0]
        if kind == 'mini_plan':
            block['data'].pop('planVersion')
        else:
            block.update(type=kind, data={'prompt': {'nl': 'Wat?'}, 'question': {'nl': 'Wat?'}})

    edit(client, eid, replace)
    live.reset_memory()
    assert client.post(api + '/live-sessions', headers=ADMIN, json={}).json['session']['code'] == code
    shown = client.get(presenter + '/presenter-state', headers=ADMIN)
    assert shown.status_code == 200
    assert 'Na het ontbijt' not in shown.text and 'Langs het water' not in shown.text
    assert 'q_mini_plan' not in client.get(room, headers=device).json['myAnswers']
    assert client.post(room + '/answer', headers=device, json={**vote, 'planRevision': 2}).status_code == 400
    assert 'Na het ontbijt' not in client.get(presenter + '/presenter-state', headers=ADMIN).text
