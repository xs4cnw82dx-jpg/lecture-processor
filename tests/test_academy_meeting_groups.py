"""Meeting assignments apply to the whole presentation, including answers already in the report."""
from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from lecture_processor.services import elearning_live, elearning_service
from tests.test_academy_live_meeting_answers import _erase, _phone, _presenter, _rows
from tests.test_academy_server_audit import ADMIN, LIBRARY, academy as academy_fixture, make_course, who

academy = academy_fixture
pytestmark = pytest.mark.parametrize('academy', ['single', 'retried'], indirect=True)


@pytest.fixture
def room(academy):
    elearning_live.reset_memory()
    client = academy.client
    course = make_course(client, enabled=True, collectResponses=True, groups=[{'name': 'West'}, {'name': 'Oost'}])
    url = f"{LIBRARY}/{course['id']}"
    code = client.post(url + '/live-sessions', headers=ADMIN, json={'cohort': 'west'}).json['session']['code']

    def patch(**changes):
        response = client.patch('/api/elearning/live-sessions/' + code, headers=ADMIN, json=changes)
        assert response.status_code == 200
        return response.json['session']

    def report(query=''):
        return client.get(url + '/responses' + query, headers=ADMIN).json

    def groups(**changes):
        return client.post(url + '/groups', headers=ADMIN, json=changes)

    patch(currentSlideIndex=1)
    _, first = _phone(client, code, 'lrn_' + 'a' * 32)
    _, second = _phone(client, code, 'lrn_' + 'b' * 32)
    yield course, url, patch, report, groups, first, second
    elearning_live.reset_memory()


def test_erase_confirmation_counts_the_whole_meeting_across_midnight(academy, room, monkeypatch):
    course, url, _, report, _, first, second = room
    client = academy.client
    for phone, date in [(first, '2026-10-19T23:54'), (second, '2026-10-20T00:04')]:
        stamp = datetime.fromisoformat(date).replace(tzinfo=ZoneInfo('Europe/Amsterdam')).timestamp()
        monkeypatch.setattr(elearning_service, 'now', lambda: stamp)
        assert phone('mf1', 'fact').json['stored']
    [visible] = report('?from=2026-10-20&to=2026-10-20')['meetings']
    assert visible['participants'] == 1
    endpoint = url + '/meetings/' + visible['id'] + '/participants'
    assert client.get(endpoint, headers=who('outsider')).status_code == 403
    full = client.get(endpoint, headers=ADMIN)
    assert full.status_code == 200 and full.json == {'id': visible['id'], 'participants': 2, 'version': course['id']}
    assert _erase(client, course, visible).status_code == 409
    assert client.post(url + '/meetings/erase', headers=ADMIN, json={
        'meeting': visible['id'], 'participants': 2, 'version': 'older',
    }).status_code == 409
    assert _erase(client, course, full.json).json == {'erased': 2}
    assert client.get(endpoint, headers=ADMIN).status_code == 409


@pytest.mark.parametrize('before_close', [True, False])
def test_first_join_after_restart_cannot_keep_erased_votes_on_screen(academy, room, monkeypatch, before_close):
    course, _, patch, report, _, first, _ = room
    code = patch(currentSlideIndex=1)['code']
    assert first('wc1', ['woord']).json['stored']
    [meeting] = report()['meetings']
    elearning_live.reset_memory()
    atomic = academy.store.atomic

    def join_during_close(operation):
        monkeypatch.setattr(academy.store, 'atomic', atomic)
        if before_close:
            assert _phone(academy.client, code, 'lrn_' + 'c' * 32)[0]['status'] == 'active'
            return atomic(operation)
        result = atomic(operation)
        # The room has closed but the page containing this answer still exists.
        assert _phone(academy.client, code, 'lrn_' + 'c' * 32)[0]['status'] == 'ended'
        assert _presenter(academy.client, code)['aggregates']['wc1']['items'] == []
        return result

    monkeypatch.setattr(academy.store, 'atomic', join_during_close)
    assert _erase(academy.client, course, meeting).json == {'erased': 1}
    shown = _presenter(academy.client, code)
    assert shown['session']['status'] == 'ended' and shown['answeredCount'] == 0
    assert shown['aggregates']['wc1']['items'] == []
    assert _phone(academy.client, code, 'lrn_' + 'd' * 32)[0]['status'] == 'ended'
    assert _rows(academy.store, course) == []


@pytest.mark.parametrize('reading', ['get', 'list'])
def test_an_erasure_outlasts_a_room_or_vote_read_already_in_progress(academy, room, monkeypatch, reading):
    course, _, patch, report, _, first, _ = room
    code = patch(currentSlideIndex=1)['code']
    assert first('mf1', 'fact').json['stored']
    [meeting] = report()['meetings']
    elearning_live.reset_memory()
    read = getattr(academy.store, reading)
    target = 'elearning_live_sessions/' + code if reading == 'get' else 'elearning_responses'

    def erase_before_return(path, *args, **kwargs):
        earlier = read(path, *args, **kwargs)
        if path == target:
            monkeypatch.setattr(academy.store, reading, read)
            assert _erase(academy.client, course, meeting).json == {'erased': 1}
        return earlier

    monkeypatch.setattr(academy.store, reading, erase_before_return)
    phone, _ = _phone(academy.client, code, 'lrn_' + 'a' * 32)
    assert _rows(academy.store, course) == []
    assert phone['status'] == 'ended' and phone['myAnswers'] == {}
    shown = _presenter(academy.client, code)
    assert shown['session']['status'] == 'ended' and shown['answeredCount'] == 0
    assert shown['aggregates']['mf1']['count'] == 0


@pytest.mark.parametrize('command', ['change', 'resume', 'delayed_change'])
def test_observing_a_remote_erasure_clears_the_presenter_before_another_vote(academy, room, monkeypatch, command):
    course, url, patch, report, _, first, second = room
    code = patch(currentSlideIndex=1)['code']
    assert first('wc1', ['woord']).json['stored'] and second('mf1', 'fact').json['stored']
    [meeting] = report()['meetings']
    client = academy.client

    def remove_elsewhere():
        with monkeypatch.context() as worker:
            worker.setattr(elearning_live, '_LIVE_CACHE', {})
            assert _erase(client, course, meeting).json == {'erased': 2}

    def resume():
        return client.post(url + '/live-sessions', headers=ADMIN, json={'keepEnded': True}).json

    if command == 'delayed_change':
        atomic = academy.store.atomic

        def finish_after_resume(operation):
            monkeypatch.setattr(academy.store, 'atomic', atomic)
            result = atomic(operation)
            remove_elsewhere()
            assert resume()['session']['status'] == 'ended'
            return result

        monkeypatch.setattr(academy.store, 'atomic', finish_after_resume)
    else:
        remove_elsewhere()
    if command == 'resume':
        reply = resume()
    else:
        reply = client.patch('/api/elearning/live-sessions/' + code, headers=ADMIN, json={'cohort': 'oost'}).json
        assert reply['answeredCount'] == 0 and reply['aggregates']['wc1']['items'] == []
    assert reply['session']['status'] == 'ended'
    shown = _presenter(client, code)
    assert shown['session']['status'] == 'ended' and shown['answeredCount'] == 0
    assert shown['aggregates']['wc1'] == {'type': 'wordcloud', 'count': 0, 'items': [], 'words': []}
    assert shown['aggregates']['mf1']['count'] == 0
    assert _phone(client, code, 'lrn_' + 'a' * 32)[0]['myAnswers'] == {}
    assert first('wc1', ['later']).status_code == 409
    assert _rows(academy.store, course) == []


def test_removing_a_meetings_original_group_and_assigning_a_new_one(room):
    _, _, _, report, groups, first, _ = room
    assert first('mf1', 'fact').json['stored']
    [meeting] = report()['meetings']
    key = meeting['id']
    assert meeting['group'] == 'west'
    assert groups(meetings={key: 'default'}, previousMeetings={key: ''}).status_code == 200
    assert report()['meetings'][0]['group'] == 'default'
    assert report('?cohort=west')['summary']['totalSessions'] == 0
    assert groups(remove='west').status_code == 200
    assert groups(meetings={key: 'oost'}, previousMeetings={key: 'default'}).status_code == 200
    assert report('?cohort=oost')['summary']['totalSessions'] == 1
    assert groups(remove='oost').status_code == 409


@pytest.mark.parametrize('erase', ['meeting', 'all'])
def test_erasing_the_last_meeting_releases_its_group(academy, room, erase):
    course, url, patch, report, groups, first, _ = room
    assert first('mf1', 'fact').json['stored']
    patch(status='ended')
    [meeting] = report()['meetings']
    key = meeting['id']
    assert groups(meetings={key: 'oost'}, previousMeetings={key: ''}).status_code == 200
    if erase == 'meeting':
        assert _erase(academy.client, course, meeting).json == {'erased': 1}
    else:
        body = {'confirmTitle': course['title'], 'version': report()['statisticsReset']['version']}
        assert academy.client.post(url + '/responses/reset', headers=ADMIN, json=body).status_code == 200
    assert report()['linkedMeetings'] == {}
    assert groups(meetings={key: 'oost'}, previousMeetings={key: ''}).status_code == 409
    assert groups(remove='oost').status_code == 200
    assert _rows(academy.store, course) == []


def test_an_old_link_to_a_missing_meeting_does_not_block_removal(academy, room):
    course, _, _, report, groups, _, _ = room
    path = 'elearning_expeditions/' + course['id']
    share = academy.store.get(path)['share']
    academy.store.update_fields(path, {'share': {**share, 'meetings': {'live-20261201-abc234': 'oost'}}})
    assert groups(remove='oost').status_code == 200
    assert report()['linkedMeetings'] == {}


def test_reset_continuations_keep_links_created_with_fresh_consent(academy, room, monkeypatch):
    course, url, patch, report, groups, first, second = room
    assert first('mf1', 'fact').json['stored'] and second('mf1', 'myth').json['stored']
    code = patch(cohort='oost')['code']
    monkeypatch.setattr(elearning_service, 'RESPONSE_RESET_PAGE', 1)
    body = {'confirmTitle': course['title'], 'version': report()['statisticsReset']['version']}

    def reset():
        return academy.client.post(url + '/responses/reset', headers=ADMIN, json=body)

    assert reset().status_code == 202
    assert report()['linkedMeetings'] == {}
    elearning_live.reset_memory()
    _, newcomer = _phone(academy.client, code, 'lrn_' + 'c' * 32)
    assert newcomer('mf1', 'fact').json['stored']
    fresh = report()
    key = fresh['meetings'][0]['id']
    assert fresh['resultsVersion'] != fresh['statisticsReset']['version']
    assert groups(meetings={key: 'west'}, previousMeetings={key: ''}, resultsVersion=fresh['resultsVersion']).status_code == 200
    for _ in range(3):
        if reset().status_code == 200:
            break
    assert reset().status_code == 200
    assert report()['linkedMeetings'] == {key: 'west'}
    assert report('?cohort=west')['summary']['totalSessions'] == 1


def test_reset_while_removing_a_meeting_leaves_the_new_room_and_answers_alone(academy, room, monkeypatch):
    course, url, patch, report, groups, first, _ = room
    code = patch(currentSlideIndex=1)['code']
    assert first('mf1', 'fact').json['stored']
    previous = report()
    key = previous['meetings'][0]['id']
    version = previous['statisticsReset']['version']
    closing = elearning_live.close_erased_meeting

    def reset_before_close(*args, **kwargs):
        body = {'confirmTitle': course['title'], 'version': version}
        assert academy.client.post(url + '/responses/reset', headers=ADMIN, json=body).status_code == 200
        elearning_live.reset_memory()
        _, newcomer = _phone(academy.client, code, 'lrn_' + 'd' * 32)
        assert newcomer('mf1', 'myth').json['stored']
        assert groups(meetings={key: 'oost'}, previousMeetings={key: ''}, resultsVersion=report()['resultsVersion']).status_code == 200
        return closing(*args, **kwargs)

    monkeypatch.setattr(elearning_live, 'close_erased_meeting', reset_before_close)
    stale = academy.client.post(url + '/meetings/erase', headers=ADMIN, json={
        'meeting': key, 'participants': 1, 'version': version,
    })
    assert stale.status_code == 409
    session = academy.store.get('elearning_live_sessions/' + code)
    assert session['status'] == 'active' and not session.get('answersErasedAt')
    assert report()['linkedMeetings'] == {key: 'oost'}
    assert report()['blockStats']['mf1']['counts'] == {'myth': 1}


def test_removing_a_meeting_checks_ownership_again_before_closing(academy, room, monkeypatch):
    course, _, patch, report, _, first, second = room
    code = patch(currentSlideIndex=1)['code']
    assert first('mf1', 'fact').json['stored']
    meeting = report()['meetings'][0]
    closing = elearning_live.close_erased_meeting

    def transfer_before_close(*args, **kwargs):
        academy.store.update_fields('elearning_expeditions/' + course['id'], {'owner_uid': 'another-owner'})
        return closing(*args, **kwargs)

    monkeypatch.setattr(elearning_live, 'close_erased_meeting', transfer_before_close)
    assert _erase(academy.client, course, meeting).status_code == 403
    assert academy.store.get('elearning_live_sessions/' + code)['status'] == 'active'
    assert second('mf1', 'myth').json['stored']


def test_reset_invalidates_an_older_report_even_when_the_same_meeting_collects_again(academy, room):
    course, url, patch, report, groups, first, _ = room
    code = patch(currentSlideIndex=1)['code']
    assert first('mf1', 'fact').json['stored']
    previous = report()
    key = previous['meetings'][0]['id']
    body = {'confirmTitle': course['title'], 'version': previous['statisticsReset']['version']}
    assert academy.client.post(url + '/responses/reset', headers=ADMIN, json=body).status_code == 200
    elearning_live.reset_memory()
    _, newcomer = _phone(academy.client, code, 'lrn_' + 'e' * 32)
    assert newcomer('mf1', 'myth').json['stored']
    move = {'meetings': {key: 'oost'}, 'previousMeetings': {key: ''}}
    assert groups(**move).status_code == 409
    assert groups(**move, resultsVersion=previous['resultsVersion']).status_code == 409
    assert report()['meetings'][0]['group'] == 'west'
    assert groups(**move, resultsVersion=report()['resultsVersion']).status_code == 200
    assert report()['meetings'][0]['group'] == 'oost'


def test_changing_groups_during_reset_ignores_the_remaining_old_answers(academy, room, monkeypatch):
    course, url, patch, report, _, first, second = room
    assert first('mf1', 'fact').json['stored'] and second('mf1', 'myth').json['stored']
    monkeypatch.setattr(elearning_service, 'RESPONSE_RESET_PAGE', 1)
    body = {'confirmTitle': course['title'], 'version': report()['statisticsReset']['version']}
    assert academy.client.post(url + '/responses/reset', headers=ADMIN, json=body).status_code == 202
    patch(cohort='oost')
    assert academy.client.post(url + '/responses/reset', headers=ADMIN, json=body).status_code == 200
    assert report()['meetings'] == [] and report()['linkedMeetings'] == {}


def test_a_removed_group_stays_gone_when_the_room_collects_again_after_reset(academy, room):
    course, url, patch, report, groups, first, _ = room
    code = patch(currentSlideIndex=1)['code']
    assert first('mf1', 'fact').json['stored']
    key = report()['meetings'][0]['id']
    assert groups(meetings={key: 'default'}, previousMeetings={key: ''}).status_code == 200
    assert groups(remove='west').status_code == 200
    assert groups(meetings={key: ''}, previousMeetings={key: 'default'}).status_code == 409
    body = {'confirmTitle': course['title'], 'version': report()['statisticsReset']['version']}
    assert academy.client.post(url + '/responses/reset', headers=ADMIN, json=body).status_code == 200
    elearning_live.reset_memory()
    _, newcomer = _phone(academy.client, code, 'lrn_' + 'f' * 32)
    assert newcomer('mf1', 'myth').json['stored']
    assert report()['meetings'][0]['group'] == 'default'
    assert 'west' not in report()['cohorts']


def test_recreating_a_removed_group_does_not_split_the_room_between_votes(academy, room):
    _, _, patch, report, groups, first, second = room
    code = patch(currentSlideIndex=1)['code']
    assert groups(remove='west').status_code == 200
    assert first('mf1', 'fact').json['stored']
    presenter = '/api/elearning/live-sessions/' + code + '/presenter-state'
    assert academy.client.get(presenter, headers=ADMIN).json['session']['cohort'] == 'default'
    assert groups(add='West').json['added']['slug'] == 'west'
    elearning_live.reset_memory()
    assert second('mf1', 'myth').json['stored']
    [meeting] = report()['meetings']
    assert meeting['group'] == 'default' and meeting['participants'] == 2
    assert report('?cohort=default')['summary']['totalSessions'] == 2
    assert report('?cohort=west')['summary']['totalSessions'] == 0
    patch(cohort='west')
    assert report('?cohort=west')['summary']['totalSessions'] == 2
    assert report('?cohort=default')['summary']['totalSessions'] == 0


def test_a_new_presenter_choice_survives_the_reply_to_an_earlier_vote(academy, room, monkeypatch):
    _, _, patch, report, groups, first, second = room
    code = patch(currentSlideIndex=1)['code']
    assert groups(remove='west').status_code == 200
    atomic = academy.store.atomic

    def move_after_save(operation):
        monkeypatch.setattr(academy.store, 'atomic', atomic)
        result = atomic(operation)
        patch(cohort='oost')
        return result

    monkeypatch.setattr(academy.store, 'atomic', move_after_save)
    assert first('mf1', 'fact').json['stored']
    assert second('mf1', 'myth').json['stored']
    presenter = '/api/elearning/live-sessions/' + code + '/presenter-state'
    assert academy.client.get(presenter, headers=ADMIN).json['session']['cohort'] == 'oost'
    assert report('?cohort=oost')['summary']['totalSessions'] == 2


@pytest.mark.parametrize(('field', 'previous', 'new', 'shown'), [
    ('archived', False, True, 'west'), ('mergedInto', '', 'oost', 'oost'),
])
def test_voting_in_an_archived_or_merged_group_keeps_its_original_assignment(academy, room, field, previous, new, shown):
    course, _, _, report, groups, first, _ = room
    assert groups(update={'slug': 'west', 'field': field, 'previous': previous, 'value': new}).status_code == 200
    assert first('mf1', 'fact').json['stored']
    assert _rows(academy.store, course)[0]['cohort'] == 'west'
    assert report()['meetings'][0]['group'] == shown


@pytest.mark.parametrize('before_second', [False, True])
def test_an_old_unlink_cannot_split_a_meeting_across_groups(room, before_second):
    _, _, patch, report, groups, first, second = room
    if before_second:
        patch(cohort='default')
    assert first('mf1', 'fact').json['stored']
    key = report()['meetings'][0]['id']
    patch(cohort='oost')
    if not before_second:
        assert second('mf1', 'myth').json['stored']
    assert groups(meetings={key: ''}, previousMeetings={key: 'oost'}).status_code == 409
    if before_second:
        assert second('mf1', 'myth').json['stored']
    assert report('?cohort=oost')['summary']['totalSessions'] == 2
    assert report('?cohort=west')['summary']['totalSessions'] == 0


def test_a_late_vote_from_a_previous_reset_cannot_hide_newer_votes_when_the_meeting_moves(academy, room):
    course, url, patch, report, _, first, _ = room
    code = patch(currentSlideIndex=1)['code']
    assert first('mf1', 'fact').json['stored']
    previous = report()
    key = previous['meetings'][0]['id']
    body = {'confirmTitle': course['title'], 'version': previous['resultsVersion']}
    assert academy.client.post(url + '/responses/reset', headers=ADMIN, json=body).status_code == 200
    # Older players could finish an in-flight save into the previous results.
    academy.store.put('elearning_responses/' + course['id'] + '__late', {
        'expedition_id': course['id'], 'liveSessionCode': code, 'meeting': key, 'cohort': 'west',
    })
    elearning_live.reset_memory()
    _, first = _phone(academy.client, code, 'lrn_' + 'e' * 32)
    _, second = _phone(academy.client, code, 'lrn_' + 'f' * 32)
    assert first('mf1', 'myth').json['stored']
    patch(cohort='oost')
    assert second('mf1', 'fact').json['stored']
    assert report('?cohort=oost')['summary']['totalSessions'] == 2
    assert report('?cohort=west')['summary']['totalSessions'] == 0


def test_a_lobby_change_outside_academy_leaves_course_sharing_alone(academy, room, monkeypatch):
    course, _, patch, _, _, first, _ = room
    assert first('mf1', 'fact').json['stored']
    monkeypatch.setitem(academy.client.application.config, 'XPED_ACADEMY', False)
    path = 'elearning_expeditions/' + course['id']
    original = academy.store.get(path)['share']
    assert patch(cohort='oost')['cohort'] == 'oost'
    assert academy.store.get(path)['share'] == original


def test_choosing_a_group_before_voting_needs_no_override(room):
    _, _, patch, report, _, first, _ = room
    patch(currentSlideIndex=0)
    patch(cohort='oost')
    assert report()['linkedMeetings'] == {}
    patch(currentSlideIndex=1)
    assert first('mf1', 'fact').json['stored']
    assert report()['meetings'][0]['group'] == 'oost'


def test_a_vote_already_on_its_way_follows_the_group_change(academy, room, monkeypatch):
    _, _, patch, report, _, first, second = room
    atomic = academy.store.atomic

    def move_before_save(operation):
        monkeypatch.setattr(academy.store, 'atomic', atomic)
        patch(currentSlideIndex=0)
        patch(cohort='oost')
        patch(currentSlideIndex=1)
        return atomic(operation)

    monkeypatch.setattr(academy.store, 'atomic', move_before_save)
    assert first('mf1', 'fact').json['stored'] and second('mf1', 'myth').json['stored']
    assert report('?cohort=oost')['summary']['totalSessions'] == 2


def test_a_waiting_room_change_moves_even_the_participant_who_never_answers_again(academy, room):
    course, _, patch, report, _, first, second = room
    assert first('mf1', 'fact').json['stored']
    patch(currentSlideIndex=0)
    patch(cohort='oost')
    assert report('?cohort=west')['summary']['totalSessions'] == 0
    assert report('?cohort=oost')['summary']['totalSessions'] == 1
    patch(currentSlideIndex=1)
    assert second('mf1', 'myth').json['stored']
    [meeting] = report()['meetings']
    assert meeting['group'] == 'oost' and meeting['participants'] == 2
    assert report('?cohort=oost')['blockStats']['mf1']['counts'] == {'myth': 1, 'fact': 1}
    assert len(_rows(academy.store, course)) == 2
    patch(currentSlideIndex=0)
    patch(cohort='default')
    assert report('?cohort=default')['summary']['totalSessions'] == 2
    assert _erase(academy.client, course, meeting).status_code == 200
    patch(cohort='west')
    assert report()['linkedMeetings'] == {}
