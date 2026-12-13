"""Overlapping learner saves can reach the same participant in a different order."""
import pytest

from lecture_processor.services import elearning_service
from tests.test_academy_server_audit import ADMIN, LIBRARY, academy as academy_fixture, publish, submit
from tests.test_elearning_api import _create_sample, _post_pilot_response, setup as setup_fixture

academy = academy_fixture
setup = setup_fixture


@pytest.mark.parametrize('academy', ['single', 'retried'], indirect=True)
@pytest.mark.parametrize('latest', [['nieuw'], []])
def test_older_saves_keep_the_latest_answer_and_its_peer_visibility(academy, latest):
    client = academy.client
    course = publish(client)
    token = course['share']['token']
    learner = 'learner_answers'
    public = '/api/elearning/public/' + token
    author = f"{LIBRARY}/{course['id']}/responses"

    def send(words, **data):
        response = submit(client, token, sessionId=learner, answers={'wc1': words},
                          peerDisclosureTypes={'wc1': 'wordcloud'}, **data)
        assert response.status_code == 200

    # A learner who started in an older player can continue the same session.
    send(['oud'])
    send(latest, answerRevision=5)
    before = client.get(public + '/aggregates/wc1').json['aggregate']
    assert before['count'] == len(latest)
    send(['eerder'], answerRevision=4, completed=True, stepComments=[{'stepId': 's1', 'comment': 'Bedankt'}])
    send(['herhaald'], answerRevision=5)
    send(['oud'])
    report = client.get(author, headers=ADMIN).json
    assert report['summary']['completedSessions'] == 1
    assert [row['comment'] for row in report['stepComments']] == ['Bedankt']
    # Read what a fresh process would see without waiting for the totals cache.
    elearning_service.clear_public_caches()
    assert client.get(public + '/aggregates/wc1').json['aggregate'] == before
    [stored] = academy.store.list('elearning_responses')
    assert stored['answers'] == ({'wc1': latest} if latest else {})
    send(['laatste'], answerRevision=6)
    elearning_service.clear_public_caches()
    assert client.get(public + '/aggregates/wc1').json['aggregate']['words'] == [{'word': 'laatste', 'count': 1}]


@pytest.mark.parametrize('academy', ['single', 'retried'], indirect=True)
def test_stale_resume_can_recover_without_restoring_an_unedited_answer(academy):
    client = academy.client
    token = publish(client)['share']['token']

    def save(revision, answers, edits):
        response = submit(client, token, sessionId='learner_recover', answers=answers,
                          answerRevision=revision, answerEdits=edits)
        assert response.status_code == 200
        assert 'answers' not in response.json
        return response.headers.get('X-Xped-Answer-Revision')

    assert save(3, {'wc1': ['rood']}, {'wc1': 3}) == '3'
    assert save(8, {'wc1': []}, {'wc1': 8}) == '8'
    # A browser with outdated storage resumes and then edits a different question.
    assert save(3, {'wc1': ['rood']}, {'wc1': 3}) == '8'
    assert save(9, {'wc1': ['rood'], 'mf1': 'myth'}, {'wc1': 3, 'mf1': 9}) == '9'
    [stored] = academy.store.list('elearning_responses')
    assert stored['answers'] == {'mf1': 'myth'}


def test_outside_academy_answers_keep_the_existing_submission_order(setup):
    client, store = setup
    course = _create_sample(client)
    path = '/api/elearning/public/' + course['share']['token'] + '/responses'
    for revision, answer in ((5, 'fact'), (4, 'myth')):
        result = _post_pilot_response(client, path, json={
            'sessionId': 'learner_answers', 'answers': {'blk_mf': answer}, 'answerRevision': revision,
        })
        assert result.status_code == 200
        assert 'X-Xped-Answer-Revision' not in result.headers
    [row] = store.list('elearning_responses')
    assert row['answers'] == {'blk_mf': 'myth'} and 'answerRevision' not in row
