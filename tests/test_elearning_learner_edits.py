from collections import OrderedDict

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


def test_legacy_player_with_more_than_sixty_comments_can_still_finish(setup):  # noqa: F811
    client, db = setup
    course = _create_sample(client)
    url = '/api/elearning/public/' + course['share']['token'] + '/responses'
    client.post(f"/api/elearning/expeditions/{course['id']}/sharing", headers=auth_headers(),
                json={'action': 'update_public', 'enabled': True, 'allowStepComments': True})
    notes = [{'stepId': 'stp_1', 'comment': f'Note {i}'} for i in range(60)]
    body = {'sessionId': 'lrn_older_tab', 'stepComments': notes}
    assert _post_pilot_response(client, url, json=body).status_code == 200
    completed = {**body, 'stepComments': [*notes, {'stepId': 'stp_1', 'comment': 'Earlier overflow'}],
                 'answers': {'blk_mf': 'myth'}, 'visitedStepIds': ['stp_1'], 'completed': True}
    assert _post_pilot_response(client, url, json=completed).status_code == 200
    [stored] = db.list('elearning_responses')
    assert stored['completed'] and stored['visitedStepIds'] == ['stp_1'] and stored['answers']['blk_mf'] == 'myth'
    assert [item['comment'] for item in stored['stepComments']] == [item['comment'] for item in notes]


def test_retyped_legacy_reflection_can_share_its_count_with_fresh_consent(setup):  # noqa: F811
    client, db = setup
    course = _create_sample(client)
    bid = 'reflect'
    course['modules'][0]['steps'][0]['blocks'] = [
        {'id': bid, 'type': 'reflection', 'data': {}, 'settings': {'showPeerResults': True}},
    ]
    db.put(studio._exp_path(course['id']), course)
    url = '/api/elearning/public/' + course['share']['token']
    body = {'sessionId': 'lrn_reflect', 'peerDisclosureTypes': {bid: 'reflection'}}
    assert _post_pilot_response(client, url + '/responses', json=body).status_code == 200
    [row] = db.list('elearning_responses')
    db.update_fields('elearning_responses/' + row['_id'], {'answers': {bid: ' '}, 'peerAnswers': {bid: {'reflection': True}}},
                     remove=('peerReflectionsChecked',))
    assert client.get(url + '/aggregates/' + bid).json['aggregate'] == {'type': 'reflection', 'count': 0}
    assert _post_pilot_response(client, url + '/responses', json={**body, 'answers': {bid: 'Private new text'}}).status_code == 200
    studio._peer_rows.clear()
    studio._peer_cache.clear()
    assert client.get(url + '/aggregates/' + bid).json['aggregate'] == {'type': 'reflection', 'count': 1}
    assert db.list('elearning_responses')[0]['peerAnswers'][bid] == {'reflection': True}


def test_peer_scans_read_private_text_only_for_unchecked_legacy_reflections(setup, monkeypatch):  # noqa: F811
    client, db = setup
    course = _create_sample(client)
    bid = 'ref-with-dash'
    course['modules'][0]['steps'][0]['blocks'] = [
        {'id': bid, 'type': 'reflection', 'data': {}, 'settings': {'showPeerResults': True}},
    ]
    db.put(studio._exp_path(course['id']), course)
    url = '/api/elearning/public/' + course['share']['token']
    assert _post_pilot_response(client, url + '/responses', json={
        'sessionId': 'lrn_checked', 'answers': {bid: 'Current'}, 'peerDisclosureTypes': {bid: 'reflection'},
    }).status_code == 200
    db.put('elearning_responses/old', {'expedition_id': course['id'], 'answers': {bid: ' '}, 'peerAnswers': {bid: {'reflection': True}}})
    db.put('elearning_responses/private', {'expedition_id': course['id'], 'answers': {bid: 'private'}, 'peerAnswers': {}})
    scans, batches = [], []
    listing, get_many = db.list, db.get_many
    def scan(collection, *args, **kwargs):
        if collection == 'elearning_responses':
            scans.append(kwargs['fields'])
        return listing(collection, *args, **kwargs)
    def batch(paths, **kwargs):
        batches.append((list(paths), kwargs['fields']))
        return get_many(paths, **kwargs)
    monkeypatch.setattr(db, 'list', scan)
    monkeypatch.setattr(db, 'get_many', batch)
    assert client.get(url + '/aggregates/' + bid).json['aggregate'] == {'type': 'reflection', 'count': 1}
    assert scans and all(not field.startswith('answers') for field in scans[0])
    assert batches == [(['elearning_responses/old'], ['answers.`ref-with-dash`'])]


def test_fresh_peer_scan_updates_totals_even_if_the_previous_result_is_recent(setup, monkeypatch):  # noqa: F811
    client, _ = setup
    course = _create_sample(client)
    url = '/api/elearning/public/' + course['share']['token']
    monkeypatch.setattr(studio, 'PEER_ROWS_SECONDS', 0)
    body = {'answers': {'blk_mf': 'myth'}, 'peerDisclosureTypes': {'blk_mf': 'myth_fact'}}
    def submit(session):
        assert _post_pilot_response(client, url + '/responses', json={**body, 'sessionId': session}).status_code == 200
    submit('lrn_scan_a')
    assert client.get(url + '/aggregates/blk_mf').json['aggregate']['count'] == 1
    with monkeypatch.context() as writer:
        writer.setattr(studio, '_peer_rows', OrderedDict())
        writer.setattr(studio, '_peer_cache', OrderedDict())
        submit('lrn_scan_b')
    assert client.get(url + '/aggregates/blk_mf').json['aggregate']['count'] == 2


@pytest.mark.parametrize('remaining_words', [[], ['Anders']], ids=['cleared', 'replaced'])
def test_withdrawn_words_disappear_for_readers_on_another_worker(setup, monkeypatch, remaining_words):  # noqa: F811
    client, db = setup
    course = _create_sample(client)
    course['modules'][0]['steps'][0]['blocks'] = [
        {'id': 'words', 'type': 'wordcloud', 'data': {}, 'settings': {'showPeerResults': True}},
    ]
    db.put(studio._exp_path(course['id']), course)
    url = '/api/elearning/public/' + course['share']['token']
    body = {'sessionId': 'lrn_word_change', 'peerDisclosureTypes': {'words': 'wordcloud'}}
    def share(words):
        assert _post_pilot_response(client, url + '/responses', json={**body, 'answers': {'words': words}}).status_code == 200
    def words_on_screen():
        return [item['word'] for item in client.get(url + '/aggregates/words').json['aggregate']['words']]

    share(['Eerder'])
    assert words_on_screen() == ['eerder']
    with monkeypatch.context() as writer:
        writer.setattr(studio, '_peer_rows', OrderedDict())
        writer.setattr(studio, '_peer_cache', OrderedDict())
        share(remaining_words)
    assert words_on_screen() == [word.lower() for word in remaining_words]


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
