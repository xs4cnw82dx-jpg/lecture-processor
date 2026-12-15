"""The Academy report distinguishes targets, learners' active time and a room's clock."""
import pytest

from lecture_processor.services import elearning_live
from tests.test_academy_live_meeting_answers import _live, _phone
from tests.test_academy_server_audit import ADMIN, LIBRARY, academy as academy_fixture, make_course, store_edit, who
from tests.test_academy_statistics_and_data import _report, _row
from tests.test_academy_versions import at, retitle, save, versions_api
from tests.test_elearning_api import auth_headers, setup as lecture_processor_setup

academy = academy_fixture
setup = lecture_processor_setup


def station(eid):
    return f'/api/academy/courses/{eid}/stations/mod_a'


def estimate(eid):
    return station(eid) + '/steps/s1/estimate'


@pytest.mark.parametrize('mode', ['elearning', 'hybrid'])
def test_optional_step_target_does_not_change_the_station_or_other_steps(academy, mode):
    client = academy.client
    eid = make_course(client)['id']
    store_edit(academy.store, eid, lambda course: course.update(deliveryMode=mode))
    url = estimate(eid)
    assert 'estimatedMinutes' not in _report(client, eid)['expedition']['modules'][0]['steps'][0]
    saved = client.post(url, headers=ADMIN, json={'estimatedMinutes': 2, 'previousMinutes': None})
    assert saved.status_code == 200 and saved.json == {'moduleId': 'mod_a', 'stepId': 's1', 'estimatedMinutes': 2}
    assert client.post(station(eid) + '/estimate', headers=ADMIN, json={'estimatedMinutes': 12, 'previousMinutes': 5}).status_code == 200
    view = _report(client, eid)
    assert view['stations'][0]['estimatedMinutes'] == 12
    assert [step['estimatedMinutes'] for step in view['funnel']] == [2, None]
    # A retry is harmless, while an older tab must not overwrite a newer value.
    revision = academy.store.get('elearning_expeditions/' + eid)['revision']
    assert client.post(url, headers=ADMIN, json={'estimatedMinutes': 2, 'previousMinutes': None}).status_code == 200
    for target in (url, station(eid) + '/estimate'):
        assert client.post(target, headers=ADMIN, json={'estimatedMinutes': 1, 'previousMinutes': 5}).status_code == 409
    assert academy.store.get('elearning_expeditions/' + eid)['revision'] == revision
    assert client.post(url, headers=ADMIN, json={'estimatedMinutes': None, 'previousMinutes': 2}).json['estimatedMinutes'] is None
    assert _report(client, eid)['funnel'][0]['estimatedMinutes'] is None


def test_target_requires_a_real_step_an_editor_and_valid_minutes(academy):
    client, store = academy.client, academy.store
    eid = make_course(client)['id']
    url, body = estimate(eid), {'estimatedMinutes': 8}
    assert client.post(url, json=body).status_code == 401
    assert client.post(url, headers=who('outsider'), json=body).status_code == 403
    assert client.post(url.replace('/s1/', '/wrong/'), headers=ADMIN, json=body).status_code == 404
    assert client.post(url.replace('/mod_a/', '/wrong/'), headers=ADMIN, json=body).status_code == 404
    for invalid in [[], {}, {**body, 'previousMinutes': True}, *({'estimatedMinutes': value} for value in (0, -1, 121, '1', 1.5, True))]:
        assert client.post(url, headers=ADMIN, json=invalid).status_code == 400
    assert client.post(station(eid) + '/estimate', headers=ADMIN, json={'estimatedMinutes': None}).status_code == 400
    token = client.post(f'{LIBRARY}/{eid}/lease', headers=ADMIN, json={'action': 'acquire'}).json['lease_token']
    assert client.post(url, headers=ADMIN, json=body).status_code == 409
    client.post(f'{LIBRARY}/{eid}/lease', headers=ADMIN, json={'action': 'release', 'lease_token': token})
    assert client.post(url, headers=ADMIN, json=body).status_code == 200
    store_edit(store, eid, lambda course: course.update(deliveryMode='presentation'))
    for target in (url, station(eid) + '/estimate'):
        assert client.post(target, headers=ADMIN, json={'estimatedMinutes': 4}).status_code == 409
    store_edit(store, eid, lambda course: course.update(deliveryMode='hybrid'))
    view = _report(client, eid)
    assert view['stations'][0]['estimatedMinutes'] == 5 and view['funnel'][0]['estimatedMinutes'] == 8


def test_presentation_plan_never_creates_a_measurement(academy):
    client = academy.client
    eid = make_course(client)['id']
    store_edit(academy.store, eid, lambda course: course.update(deliveryMode='presentation'))
    for path, previous, minutes in ((station(eid) + '/estimate', 5, 9), (estimate(eid), None, 3)):
        payload = {'planning': True, 'estimatedMinutes': minutes, 'previousMinutes': previous}
        assert client.post(path, headers=ADMIN, json=payload).status_code == 200
        assert client.post(path, headers=ADMIN, json={**payload, 'estimatedMinutes': 4}).status_code == 409
    view = _report(client, eid)
    assert view['stations'][0]['estimatedMinutes'] == 9
    assert [step['estimatedMinutes'] for step in view['funnel']] == [3, None]
    assert view['funnel'][0]['time'] is None and view['funnel'][0].get('presentationSeconds') is None
    assert client.post(estimate(eid), headers=ADMIN, json={'planning': True, 'estimatedMinutes': None}).status_code == 200
    assert _report(client, eid)['funnel'][0]['estimatedMinutes'] is None


def test_target_rejects_an_ambiguous_step_or_an_invalid_course_import(academy):
    client, store = academy.client, academy.store
    eid = make_course(client)['id']
    content = client.get(f'{LIBRARY}/{eid}/content-export', headers=ADMIN).json['course']
    content['modules'][0]['steps'][0]['estimatedMinutes'] = -1
    assert client.post(LIBRARY, headers=ADMIN, json=content).status_code == 400
    store_edit(store, eid, lambda course: course['modules'][0]['steps'][1].update(id='s1'))
    assert client.post(estimate(eid), headers=ADMIN, json={'estimatedMinutes': 4}).status_code == 409
    assert all('estimatedMinutes' not in step for step in store.get('elearning_expeditions/' + eid)['modules'][0]['steps'])


def test_estimate_follows_editor_saves_translations_copies_and_version_history(academy, monkeypatch):
    client = academy.client
    at(monkeypatch, 2026, 12, 8, 10)
    eid = make_course(client)['id']
    path = f'{LIBRARY}/{eid}'
    assert client.post(estimate(eid), headers=ADMIN, json={'estimatedMinutes': 4}).status_code == 200
    save(client, eid, retitle('Nieuw'))
    translate = client.post(path + '/translations', headers=ADMIN,
                            json={'targetLanguage': 'de', 'textUpdates': {'mod.mod_a.stp.s1.title': 'Frage'}})
    assert translate.status_code == 200, translate.json
    exported = client.get(path + '/content-export', headers=ADMIN).json['course']
    imported = client.post(LIBRARY, headers=ADMIN, json=exported).json['expedition']
    duplicate = client.post(path + '/duplicate', headers=ADMIN, json={}).json['expedition']
    at(monkeypatch, 2026, 12, 9, 10)
    assert client.post(estimate(eid), headers=ADMIN, json={'estimatedMinutes': None}).status_code == 200
    assert versions_api(client, eid).json['versions'][0]['summary'] == {'changes': 1, 'steps': 1}
    copied = client.post(f'/api/academy/courses/{eid}/versions/2026-12-08/copy', headers=ADMIN, json={}).json['expedition']
    for course in (duplicate, imported, copied):
        step = _report(client, course['id'])['funnel'][0]
        assert step['estimatedMinutes'] == 4 and step['stepTitle']['de'] == 'Frage'


def test_lecture_processor_does_not_read_academy_step_targets(setup):
    client, _ = setup
    content = {'title': 'Pilot', 'modules': [{'id': 'mod_a', 'steps': [{'id': 's1', 'estimatedMinutes': 3}]}]}
    created = client.post(LIBRARY, headers=auth_headers(), json=content).json['expedition']
    assert 'estimatedMinutes' not in created['modules'][0]['steps'][0]
    response = client.get(f"{LIBRARY}/{created['id']}/responses", headers=auth_headers()).json
    assert 'estimatedMinutes' not in response['funnel'][0] and 'presentationSeconds' not in response['summary']
    assert client.post(estimate(created['id']), headers=auth_headers(), json={'estimatedMinutes': 3}).status_code == 404


def test_course_clock_uses_the_selected_meetings_once_each_and_never_uses_phone_time(academy, monkeypatch):
    client, store = academy.client, academy.store
    course = make_course(client, enabled=True, collectResponses=True)
    eid = course['id']
    elearning_live.reset_memory()
    clock = elearning_live._now()
    monkeypatch.setattr(elearning_live, '_now', lambda: clock)
    try:
        for i, duration in enumerate((12.125, 8)):
            code = _live(client, course)
            for letter in 'ab':
                _, answer = _phone(client, code, 'lrn_' + letter * 32)
                assert answer('mf1', 'myth').json['stored']
            url = f'/api/elearning/live-sessions/{code}'
            clock += duration
            if i == 0:
                assert client.patch(url, headers=ADMIN, json={'currentSlideIndex': 2}).status_code == 200
                clock += 5
            assert client.patch(url, headers=ADMIN, json={'status': 'ended'}).status_code == 200
        _row(store, eid, 'lrn_self', cohort='west', visitedStepIds=['s1'], stepSeconds={'s1': 67}, activeTimeDisclosure=1)
        # An old meeting has no reliably recorded clock. Its phone never contributes personal time.
        earlier = 'live-20261202-abc234'
        _row(store, eid, 'lrn_earlier', meeting=earlier, visitedStepIds=['s1'], stepSeconds={'s1': 999}, activeTimeDisclosure=1)
        result = _report(client, eid)
        assert result['summary']['ownPaceSessions'] == 1 and result['summary']['liveSessions'] == 5
        assert result['summary']['activeSeconds']['median'] == result['stations'][0]['time']['median'] == 67
        assert result['funnel'][0]['time']['median'] == result['summary']['medianSeconds'] == 67
        outline = client.get(f'{LIBRARY}/{eid}/outline-results', headers=ADMIN).json
        assert outline['steps']['s1']['time']['median'] == 67
        for line in (result['summary'], result['stations'][0]):
            assert (line['presentationSeconds'], line['timedMeetings']) == (25.125, 2)
        assert [(step['presentationSeconds'], step['timedMeetings']) for step in result['funnel']] == [(20.125, 2), (5, 1)]
        for query in ('?kind=self', '?cohort=west', '?meeting=' + earlier, '?language=de'):
            view = _report(client, eid, query)
            for line in [view['summary'], *view['stations'], *view['funnel']]:
                assert line['presentationSeconds'] is None and line['timedMeetings'] == 0
        live = _report(client, eid, '?kind=live')
        assert live['summary']['presentationSeconds'] == 25.125
        assert live['summary']['timedSessions'] == 0 and live['stations'][0]['time'] is None
        assert live['summary']['medianSeconds'] is None
        meeting = next(m['id'] for m in result['meetings'] if m['id'].endswith(code.lower()))
        single = _report(client, eid, '?meeting=' + meeting)
        assert single['summary']['presentationSeconds'] == 8 and single['funnel'][1]['presentationSeconds'] is None
        store_edit(store, eid, lambda exp: exp['modules'][0].update(visibleToLearners=False))
        assert _report(client, eid)['summary']['presentationSeconds'] is None
    finally:
        elearning_live.reset_memory()
