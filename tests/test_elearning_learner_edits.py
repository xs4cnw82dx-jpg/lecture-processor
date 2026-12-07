import pytest

from tests.test_elearning_api import _create_sample, _post_pilot_response, auth_headers, setup  # noqa: F401
from lecture_processor.services import elearning_service as studio


def test_withdrawing_text_and_words_removes_only_the_disclosed_answers(setup):  # noqa: F811
    client, db = setup
    course = _create_sample(client)
    bid = 'reflection_a'
    course['modules'][0]['steps'][0]['blocks'] = [
        {'id': bid, 'type': 'reflection', 'data': {}, 'settings': {'showPeerResults': True}},
        {'id': 'words', 'type': 'wordcloud', 'data': {}, 'settings': {'showPeerResults': True}},
        {'id': 'scale', 'type': 'scale', 'data': {'min': 0, 'max': 5}, 'settings': {}},
    ]
    db.put(studio._exp_path(course['id']), course)
    url = '/api/elearning/public/' + course['share']['token']
    body = {'sessionId': 'lrn_editing', 'answers': {bid: 'Zon', 'words': ['Wolk'], 'scale': 0},
            'peerDisclosureTypes': {bid: 'reflection', 'words': 'wordcloud'}}
    assert _post_pilot_response(client, url + '/responses', json=body).status_code == 200
    assert client.get(url + '/aggregates/' + bid).json['aggregate']['count'] == 1
    assert client.get(url + '/aggregates/words').json['aggregate']['words'] == [{'word': 'wolk', 'count': 1}]
    assert _post_pilot_response(client, url + '/responses', json={**body, 'answers': {bid: '  ', 'words': [' ']}}).status_code == 200
    [stored] = db.list('elearning_responses')
    assert stored['answers'] == {'scale': 0} and stored['peerAnswers'] == {}
    for block in (bid, 'words'):
        assert client.get(url + '/aggregates/' + block).json['aggregate']['count'] == 0
    # A previous release stored the empty text, a word list and a count-only reflection disclosure.
    db.put('elearning_responses/old', {'expedition_id': course['id'], 'updated_at': 10, 'answers': {bid: ' ', 'words': []},
                                       'peerAnswers': {bid: {'reflection': True}, 'words': {'wordcloud': []}}})
    studio._peer_rows.clear()
    studio._peer_cache.clear()
    for block in (bid, 'words'):
        assert client.get(url + '/aggregates/' + block).json['aggregate']['count'] == 0
    report = client.get(f"/api/elearning/expeditions/{course['id']}/responses", headers=auth_headers()).json
    assert report['summary']['answeredSessions'] == 1
    assert report['blockStats']['words']['count'] == report['blockStats'][bid]['count'] == 0
    assert report['blockStats']['scale']['buckets'] == {'0': 1}


def test_comment_limit_preserves_the_prior_comments_and_still_allows_progress(setup):  # noqa: F811
    client, db = setup
    course = _create_sample(client)
    url = '/api/elearning/public/' + course['share']['token'] + '/responses'
    client.post(f"/api/elearning/expeditions/{course['id']}/sharing", headers=auth_headers(),
                json={'action': 'update_public', 'enabled': True, 'allowStepComments': True})
    notes = [{'stepId': 'stp_1', 'comment': f'Note {i}'} for i in range(60)]
    body = {'sessionId': 'lrn_comments', 'stepComments': notes}
    assert _post_pilot_response(client, url, json=body).status_code == 200
    response = _post_pilot_response(client, url, json={**body, 'stepComments': [*notes, {'stepId': 'stp_1', 'comment': 'Keep this draft'}]})
    assert response.status_code == 422 and '60' in response.json['error']
    assert _post_pilot_response(client, url, json={'sessionId': 'lrn_comments', 'completed': True}).status_code == 200
    [row] = db.list('elearning_responses')
    assert [n['comment'] for n in row['stepComments']] == [n['comment'] for n in notes]
    assert row['completed']


@pytest.mark.parametrize('feedback', [{'comment': '  '}, {}, {'clarity': None, 'engagement': None}, {'clarity': 9, 'comment': []}])
def test_feedback_needs_a_rating_or_text_and_legacy_empty_feedback_is_hidden(setup, feedback):  # noqa: F811
    client, db = setup
    course = _create_sample(client)
    url = '/api/elearning/public/' + course['share']['token'] + '/responses'
    blank = _post_pilot_response(client, url, json={'sessionId': 'lrn_feedback', 'pilotFeedback': feedback})
    assert blank.status_code == 422
    assert _post_pilot_response(client, url, json={'sessionId': 'lrn_rating', 'pilotFeedback': {'clarity': 3}}).status_code == 200
    assert _post_pilot_response(client, url, json={'sessionId': 'lrn_remark', 'pilotFeedback': {'comment': 'Zon'}}).status_code == 200
    db.put('elearning_responses/blank', {'expedition_id': course['id'], 'pilotFeedback': {'comment': '  ', 'clarity': None}})
    report = client.get(f"/api/elearning/expeditions/{course['id']}/responses", headers=auth_headers()).json
    assert len(report['pilotFeedback']) == 2
