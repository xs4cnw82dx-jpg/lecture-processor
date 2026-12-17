"""Named e-learning groups use the same sharing and reporting records as the expedition."""

import pytest

from tests.support.academy_analytics import academy_studio as academy_fixture
from tests.test_academy_authors import (ADMIN, OTHER, create_course, studio as authors_fixture)
from tests.test_elearning_api import _create_sample, _post_pilot_response, auth_headers

academy = academy_fixture
authors = authors_fixture
OWNER = auth_headers('owner')


def group_change(client, api, **change):
    response = client.post(api + '/sharing', headers=OWNER, json={'groupChange': change})
    assert response.status_code == 200, response.json
    return response.json['share']


def pause_change(paused):
    return {'slug': 'noord', 'field': 'paused', 'previous': not paused, 'value': paused}


def test_group_start_endpoint_is_exclusive_to_academy(client):
    assert client.post('/api/elearning/public/example-group-link/start', json={'cohort': 'noord'}).status_code == 404


@pytest.mark.parametrize('academy', ['single', 'retried'], indirect=True)
def test_start_is_group_specific_and_private_while_paused(academy):
    client, store = academy
    course = _create_sample(client)
    api = '/api/elearning/expeditions/' + course['id']
    share = group_change(client, api, add='Noord')
    token = share['token']
    public = '/api/elearning/public/' + token
    link = '/start/' + token
    group_change(client, api, add='Zuid')
    private, sharing, new = (client.application.test_client() for _ in range(3))
    assert new.get(link + '?cohort=noord').status_code == 200
    assert new.post(public + '/start', json={'cohort': 'zuid'}).status_code == 200
    for person in (private, sharing):
        started = person.post(public + '/start', json={'cohort': 'noord'})
        assert started.status_code == 200
        assert 'HttpOnly' in started.headers['Set-Cookie']
        assert token not in started.headers['Set-Cookie'] and 'noord' not in started.headers['Set-Cookie']
    assert not store.list('elearning_responses', 'expedition_id', course['id'])
    answer = {'sessionId': 'session_group_01', 'cohort': 'noord', 'visitedStepIds': ['stp_1']}
    assert _post_pilot_response(sharing, public + '/responses', json=answer).status_code == 200
    group_change(client, api, update={'slug': 'noord', 'field': 'name', 'previous': 'Noord', 'value': 'Noord 2'})
    paused = group_change(client, api, update=pause_change(True))
    assert paused['collectionVersion'] == share['collectionVersion']
    assert paused['token'] == token and paused['groups'][0] == {'slug': 'noord', 'name': 'Noord 2', 'paused': True}
    for path in (link + '?cohort=noord', link + '?groep=noord', public + '?cohort=noord'):
        assert new.get(path).status_code == 410
        assert sharing.get(path).status_code == private.get(path).status_code == 200
    assert 'Diese Gruppe pausiert' in new.get(link + '?cohort=noord&lang=de').text
    assert new.post(public + '/start', json={'cohort': 'noord'}).status_code == 410
    assert private.post(public + '/start', json={'cohort': 'noord'}).status_code == 200
    for query in ('', '?cohort=zuid', '?groep=oude-link'):
        assert new.get(link + query).status_code == 200
    assert _post_pilot_response(new, public + '/responses', json={**answer, 'sessionId': 'session_new_02'}).status_code == 410
    assert _post_pilot_response(sharing, public + '/responses', json={**answer, 'completed': True}).status_code == 200
    report = client.get(api + '/responses?cohort=noord&kind=self', headers=OWNER).json
    assert report['summary']['totalSessions'] == report['summary']['completedSessions'] == 1
    assert client.get(api + '/sharing?groupCounts=1', headers=OWNER).json['groupCounts'] == {'noord': 1}
    client.post(api + '/sharing', headers=OWNER, json={'enabled': False})
    assert private.get(link + '?cohort=noord').status_code == 410
    assert sharing.post(public + '/start', json={'cohort': 'noord'}).status_code == 410
    client.post(api + '/sharing', headers=OWNER, json={'enabled': True})
    assert new.get(link + '?cohort=noord').status_code == 410
    reopened = group_change(client, api, update=pause_change(False))
    assert reopened['token'] == token and reopened['collectionVersion'] == share['collectionVersion']
    assert new.get(link + '?cohort=noord').status_code == 200
    assert new.post(public + '/start', json={'cohort': 'noord'}).status_code == 200
    assert client.get(api + '/sharing?groupCounts=1', headers=OWNER).json['groupCounts'] == {'noord': 1}


def test_merged_links_inherit_pause_but_keep_their_own_return_markers(academy):
    client, _ = academy
    course = _create_sample(client)
    api = '/api/elearning/expeditions/' + course['id']
    token = group_change(client, api, add='Noord')['token']
    public = '/api/elearning/public/' + token
    link = '/start/' + token
    group_change(client, api, add='Zuid')
    group_change(client, api, add='Oost')
    north, south, new = (client.application.test_client() for _ in range(3))
    assert north.post(public + '/start', json={'cohort': 'noord'}).status_code == 200
    assert south.post(public + '/start', json={'cohort': 'zuid'}).status_code == 200
    for source, target in [('oost', 'zuid'), ('zuid', 'noord')]:
        group_change(client, api, update={'slug': source, 'field': 'mergedInto', 'previous': '', 'value': target})
    group_change(client, api, update=pause_change(True))
    for slug in ('zuid', 'oost'):
        assert new.get(link + '?cohort=' + slug).status_code == 410
        assert new.get(link + '?groep=' + slug).status_code == 410
        assert new.get(public + '?cohort=' + slug).status_code == 410
        assert new.post(public + '/start', json={'cohort': slug}).status_code == 410
    assert north.get(link + '?cohort=zuid').status_code == 410
    assert south.get(link + '?cohort=noord').status_code == 410
    assert south.get(link + '?cohort=zuid').status_code == 200
    assert south.post(public + '/start', json={'cohort': 'zuid'}).status_code == 200
    answer = {'sessionId': 'session_old_link', 'cohort': 'zuid', 'visitedStepIds': ['stp_1']}
    assert _post_pilot_response(new, public + '/responses', json=answer).status_code == 410
    assert client.get(api + '/sharing?groupCounts=1', headers=OWNER).json['groupCounts'] == {}
    assert _post_pilot_response(south, public + '/responses', json=answer).status_code == 200
    assert client.get(api + '/sharing?groupCounts=1', headers=OWNER).json['groupCounts'] == {'noord': 1}
    group_change(client, api, update=pause_change(False))
    assert new.get(link + '?cohort=zuid').status_code == 200
    group_change(client, api, update={**pause_change(True), 'slug': 'zuid'})
    assert new.get(link + '?cohort=noord').status_code == 200
    assert new.get(link + '?cohort=zuid').status_code == 410
    assert new.get(link + '?cohort=oost').status_code == 410
    assert south.get(link + '?cohort=zuid').status_code == 200


def test_group_counts_match_self_paced_report_after_merge_and_reset(academy):
    client, store = academy
    course = _create_sample(client, enable_public=False)
    api = '/api/elearning/expeditions/' + course['id']
    assert not group_change(client, api, add='Noord')['collectResponses']
    assert not group_change(client, api, add='Zuid')['collectResponses']
    assert not group_change(client, api, update=pause_change(True))['collectResponses']
    merged = {'slug': 'zuid', 'field': 'mergedInto', 'previous': '', 'value': 'noord'}
    group_change(client, api, update=merged)
    for index, row in enumerate([{'cohort': 'noord'}, {'cohort': 'zuid'}, {'cohort': 'noord', 'liveSessionCode': 'ABC123'}]):
        store.put(f'elearning_responses/synthetic-{index}', {
            'expedition_id': course['id'], 'session_id': f'learner_{index}', **row,
        })
    report = client.get(api + '/responses?cohort=noord&kind=self', headers=OWNER).json
    assert report['summary']['totalSessions'] == report['cohortSummary'][0]['sessions'] == 2
    assert client.get(api + '/sharing?groupCounts=1', headers=OWNER).json['groupCounts'] == {'noord': 2}
    reset = client.post(api + '/responses/reset', headers=OWNER, json={
        'version': report['statisticsReset']['version'], 'confirmTitle': course['title']})
    assert reset.status_code == 200
    assert client.get(api + '/sharing?groupCounts=1', headers=OWNER).json['groupCounts'] == {}


def test_report_editor_cannot_pause_or_reopen_by_overwriting_group_list(authors):
    client = authors
    course = create_course(client, ADMIN)
    api = '/api/elearning/expeditions/' + course['id']
    assert client.post(api + '/sharing', headers=ADMIN, json={
        'action': 'add_member', 'email': 'other@example.test', 'role': 'edit'}).status_code == 200
    assert client.post(api + '/sharing', headers=ADMIN, json={'groupChange': {'add': 'Noord'}}).status_code == 200
    assert client.get(api + '/sharing?groupCounts=1', headers=OTHER).status_code == 403
    change = {'update': pause_change(True)}
    assert client.post(api + '/groups', headers=OTHER, json=change).status_code == 403
    assert client.post(api + '/sharing', headers=OTHER, json={'groupChange': change}).status_code == 403
    assert client.post(api + '/sharing', headers=ADMIN, json={'groupChange': change}).status_code == 200
    assert client.post(api + '/groups', headers=OTHER, json={
        'groups': [{'slug': 'noord', 'name': 'Noord', 'paused': False}]}).status_code == 403
    assert client.get(api + '/sharing', headers=ADMIN).json['share']['groups'][0]['paused'] is True


def test_report_editor_merges_cannot_change_access_through_a_printed_link(authors):
    client = authors
    course = create_course(client, ADMIN)
    api = '/api/elearning/expeditions/' + course['id']
    assert client.post(api + '/sharing', headers=ADMIN, json={
        'action': 'add_member', 'email': 'other@example.test', 'role': 'edit'}).status_code == 200
    for name in ('Noord', 'Zuid', 'West'):
        assert client.post(api + '/groups', headers=ADMIN, json={'add': name}).status_code == 200
    assert client.post(api + '/groups', headers=ADMIN, json={'update': pause_change(True)}).status_code == 200

    def merge(user, source, previous, target):
        return client.post(api + '/groups', headers=user, json={'update': {
            'slug': source, 'field': 'mergedInto', 'previous': previous, 'value': target}}).status_code

    assert merge(OTHER, 'west', '', 'zuid') == 200
    assert merge(OTHER, 'zuid', '', 'noord') == 403
    assert merge(ADMIN, 'zuid', '', 'noord') == 200
    assert merge(OTHER, 'west', 'zuid', '') == 403
    assert merge(OTHER, 'zuid', 'noord', '') == 403
    assert merge(ADMIN, 'zuid', 'noord', '') == 200
    assert merge(OTHER, 'west', 'zuid', '') == 200


@pytest.mark.parametrize('slug', ['noord', 'zuid'])
def test_pausing_a_group_does_not_close_live_meetings_or_count_live_phones(academy, slug):
    client, store = academy
    course = _create_sample(client)
    store.update_fields('elearning_expeditions/' + course['id'], {'deliveryMode': 'hybrid'})
    api = '/api/elearning/expeditions/' + course['id']
    group_change(client, api, add='Noord')
    if slug == 'zuid':
        group_change(client, api, add='Zuid')
    else:
        group_change(client, api, update=pause_change(True))
    session = client.post(api + '/live-sessions', headers=OWNER, json={'cohort': slug}).json['session']
    assert session['cohort'] == slug
    if slug == 'zuid':
        group_change(client, api, update={'slug': 'zuid', 'field': 'mergedInto', 'previous': '', 'value': 'noord'})
        group_change(client, api, update=pause_change(True))
    code = session['code']
    assert client.patch('/api/elearning/live-sessions/' + code, headers=OWNER,
                        json={'currentSlideIndex': 1}).status_code == 200
    public = '/api/elearning/public/live/' + code
    phone = client.get(public + '?sid=phone_000001').json
    answer = client.post(public + '/answer', json={
        'sessionId': 'phone_000001', 'blockId': 'blk_mf', 'value': 'myth', 'consent': True,
        'collectionVersion': phone['collectionVersion']})
    assert answer.status_code == 200 and answer.json['stored'] is True
    report = client.get(api + '/responses?cohort=noord', headers=OWNER).json
    assert report['summary']['liveSessions'] == 1
    assert client.get(api + '/sharing?groupCounts=1', headers=OWNER).json['groupCounts'] == {}
    assert client.get('/start/' + course['share']['token'] + '?cohort=' + slug).status_code == 410
