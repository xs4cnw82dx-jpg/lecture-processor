"""A phone takes back an answer it gave in a live session."""
import pytest

from lecture_processor.services import elearning_live
from tests.support.elearning_studio import ADMIN, LIBRARY, make_course, submit


# Each scenario also runs with every transaction run twice, as Firestore does after a conflict.
pytestmark = pytest.mark.parametrize('course_host', ['single', 'retried'], indirect=True)


def _live(client, course, slide=1):
    code = client.post(f"{LIBRARY}/{course['id']}/live-sessions", headers=ADMIN, json={}).json['session']['code']
    assert client.patch(f'/api/elearning/live-sessions/{code}', headers=ADMIN, json={'currentSlideIndex': slide}).status_code == 200
    return code


def _phone(client, code, sid):
    state = client.get(f'/api/elearning/public/live/{code}', headers={'X-Xped-Participant': sid}).json

    def answer(block, value):
        return client.post(f'/api/elearning/public/live/{code}/answer', headers={'X-Xped-Participant': sid}, json={
            'blockId': block, 'value': value, 'consent': True, 'collectionVersion': state['collectionVersion']})

    return state, answer


def _rows(store, course):
    return [row for row in store.list('elearning_responses', limit=None) if row['expedition_id'] == course['id']]


def _presenter(client, code):
    return client.get(f'/api/elearning/live-sessions/{code}/presenter-state', headers=ADMIN).json


CHOICES = [{'id': key, 'label': {'nl': key}} for key in ('o1', 'o2', 'o3')]
QUESTIONS = [
    {'id': 'multi', 'type': 'mcq', 'settings': {'allowMultiple': True}, 'data': {'question': {'nl': 'Wat helpt?'}, 'options': CHOICES}},
    {'id': 'pictures', 'type': 'image_choice', 'settings': {'allowMultiple': True},
     'data': {'question': {'nl': 'Welke plaatjes?'}, 'options': CHOICES}},
    {'id': 'words', 'type': 'wordcloud', 'data': {'question': {'nl': 'Welke woorden?'}, 'maxWords': 3}},
    {'id': 'mf1', 'type': 'myth_fact', 'data': {'statement': {'nl': 'Pijn is altijd schade.'}, 'correctAnswer': 'myth'}},
]


def _choice_course(client, store):
    course = make_course(client, enabled=True, collectResponses=True)
    path = 'elearning_expeditions/' + course['id']
    stored = store.get(path)
    stored['modules'][0]['steps'][0]['blocks'] = QUESTIONS
    stored['revision'] = stored.get('revision', 1) + 1
    store.put(path, stored)
    return course


def test_taking_one_answer_back_keeps_the_other_answers_of_the_phone(course_host):
    client, store = course_host.client, course_host.store
    course = _choice_course(client, store)
    code = _live(client, course)
    _, answer = _phone(client, code, 'lrn_' + 'j' * 32)
    assert answer('multi', ['o1']).json['stored'] is True
    assert answer('mf1', 'fact').json['stored'] is True
    assert answer('multi', []).json['stored'] is True
    [row] = _rows(store, course)
    assert row['answers'] == {'mf1': 'fact'}
    shown = _presenter(client, code)
    assert shown['answeredCount'] == 1 and shown['aggregates']['multi']['count'] == 0
    assert shown['aggregates']['mf1']['counts'] == {'fact': 1}
    # After a restart the session reads back what its phones answered: the answer taken back stays away.
    elearning_live.reset_memory()
    assert _presenter(client, code)['aggregates']['multi']['count'] == 0


@pytest.mark.parametrize('block, first', [('multi', ['o1']), ('pictures', ['o2']), ('words', ['rust'])])
def test_unticking_every_choice_on_ones_own_takes_the_answer_back_as_well(course_host, block, first):
    client, store = course_host.client, course_host.store
    course = _choice_course(client, store)
    token = course['share']['token']
    assert submit(client, token, sessionId='learner_alone', answers={block: first, 'mf1': 'myth'}).status_code == 200
    assert submit(client, token, sessionId='learner_alone', answers={block: []}).status_code == 200
    [row] = _rows(store, course)
    assert row['answers'] == {'mf1': 'myth'}


def test_taking_an_answer_back_leaves_the_slides_the_phone_visited_as_they_were(course_host):
    client, store = course_host.client, course_host.store
    course = _choice_course(client, store)
    code = _live(client, course)
    _, answer = _phone(client, code, 'lrn_' + 'k' * 32)
    assert answer('multi', ['o1']).json['stored'] is True
    assert answer('mf1', 'fact').json['stored'] is True
    # A colleague moves the question to the next slide during the presentation, and the room follows it.
    path = 'elearning_expeditions/' + course['id']
    stored = store.get(path)
    first, second = stored['modules'][0]['steps'][:2]
    second['blocks'] = [block for block in first['blocks'] if block['id'] == 'multi']
    first['blocks'] = [block for block in first['blocks'] if block['id'] != 'multi']
    stored['revision'] = stored.get('revision', 1) + 1
    store.put(path, stored)
    assert client.patch(f'/api/elearning/live-sessions/{code}', headers=ADMIN, json={'currentSlideIndex': 2}).status_code == 200
    assert answer('multi', []).json['stored'] is True
    [row] = _rows(store, course)
    assert row['answers'] == {'mf1': 'fact'} and row['visitedStepIds'] == ['s1']
