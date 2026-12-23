"""Answers taken back, limits per network, revoked links, clear errors and peer totals."""
import logging
import time
from types import SimpleNamespace

import pytest
from google.api_core.exceptions import FailedPrecondition, ServiceUnavailable

from lecture_processor.services import elearning_service as service
from tests.support.elearning_studio import ADMIN, LIBRARY, make_course, store_edit, submit, who


PUBLIC = '/api/elearning/public/'


def _text(value):
    return {'nl': value}


def _station(mid, title, steps, visible=True):
    return {'id': mid, 'title': _text(title), 'domain': 'bio', 'estimatedMinutes': 5, 'visibleToLearners': visible,
            'steps': steps}


def _row(store, course_id, name, **row):
    now = time.time()
    store.put(f'elearning_responses/{course_id}__{name}', {
        'id': name, 'expedition_id': course_id, 'session_id': name, 'cohort': 'default', 'language': 'nl',
        'answers': {}, 'visitedStepIds': [], 'completed': False, 'started_at': now, 'updated_at': now, **row})


def _report(client, course_id, query=''):
    response = client.get(f'{LIBRARY}/{course_id}/responses{query}', headers=ADMIN)
    assert response.status_code == 200, response.json
    return response.json


def test_unticking_every_option_takes_the_answer_back_and_an_empty_choice_is_never_graded(course_host):
    client, store = course_host.client, course_host.store
    choice = {'id': 'mc', 'type': 'mcq', 'settings': {'allowMultiple': True}, 'data': {
        'question': _text('Wat helpt?'), 'graded': True,
        'options': [{'id': 'o1', 'label': _text('Rust'), 'isCorrect': True}, {'id': 'o2', 'label': _text('Bewegen')}]}}
    created = client.post(LIBRARY, headers=ADMIN, json={'title': 'Keuze', 'defaultLanguage': 'nl', 'modules': [
        _station('mod_a', 'Begin', [{'id': 's1', 'title': _text('Vraag'), 'blocks': [choice]}])]})
    eid = created.json['expedition']['id']
    token = client.post(f'{LIBRARY}/{eid}/sharing', headers=ADMIN, json={
        'action': 'update_public', 'enabled': True, 'collectResponses': True}).json['share']['token']
    assert submit(client, token, sessionId='learner_choice', answers={'mc': ['o1']}).status_code == 200
    assert submit(client, token, sessionId='learner_choice', answers={'mc': []}).status_code == 200
    row = next(value for key, value in store.data.items() if key.endswith('__learner_choice'))
    assert 'mc' not in row['answers']
    # A live phone may still send an empty choice; it is not a wrong answer.
    _row(store, eid, 'live_empty', meeting='live-20261202-abc234', answers={'mc': []})
    stats = _report(client, eid)['blockStats']['mc']
    assert stats['count'] == 0 and stats.get('gradedAnswers', 0) == 0


def _start(client, course, session, network):
    options = client.get(PUBLIC + course['share']['token']).json['expedition']['shareOptions']
    return client.post(f"{PUBLIC}{course['share']['token']}/responses", headers={'X-Forwarded-For': network}, json={
        'sessionId': session, 'consent': True, 'collectionVersion': options['collectionVersion']})


def test_a_very_busy_course_is_logged_once_and_its_learners_are_never_refused(course_host, monkeypatch, caplog):
    client = course_host.client
    busy = make_course(client, enabled=True, collectResponses=True)
    monkeypatch.setattr(service, 'NEW_SESSIONS_PER_COURSE', 2)
    with caplog.at_level(logging.WARNING):
        for n in range(5):
            assert _start(client, busy, f'learner_{n:06d}', f'198.51.100.{n + 1}').status_code == 200
    notes = [record for record in caplog.records if 'new learner sessions in an hour' in record.getMessage()]
    assert len(notes) == 1 and busy['id'] in notes[0].getMessage()


def test_new_sessions_from_one_ipv6_network_share_one_limit(course_host, monkeypatch):
    client = course_host.client
    course = make_course(client, enabled=True, collectResponses=True)
    monkeypatch.setattr(service, 'NEW_SESSIONS_PER_ADDRESS', 2)
    # One connection holds a whole /64; a new address per request is still the same network.
    for n in (1, 2):
        assert _start(client, course, f'learner_v6_{n:04d}', f'2001:db8:5:7::{n}').status_code == 200
    assert _start(client, course, 'learner_v6_0003', '2001:db8:5:7:ffff::3').status_code == 429
    assert _start(client, course, 'learner_v6_0004', '2001:db8:5:8::4').status_code == 200
    # IPv4 still counts each address on its own.
    for n in (1, 2):
        assert _start(client, course, f'learner_v4_{n:04d}', '198.51.100.40').status_code == 200
    assert _start(client, course, 'learner_v4_0003', '198.51.100.41').status_code == 200


def test_a_translator_link_stops_at_once_when_revoked_and_never_shows_account_ids(course_host):
    client = course_host.client
    course = make_course(client)
    sharing = f"{LIBRARY}/{course['id']}/sharing"
    grant = client.post(sharing, headers=ADMIN, json={'action': 'create_grant', 'targetLanguage': 'de'}).json['grant']
    token = grant['urlPath'].rsplit('/', 1)[-1]
    access = client.post('/api/elearning/grant-session', json={'token': token, 'name': 'Vertaler'}).json['accessToken']
    translator = {'X-Elearning-Access': access}
    assert client.post(f"{LIBRARY}/{course['id']}/lease", headers={**ADMIN, 'X-Elearning-Session': 'tab-1'}, json={}).json['granted']
    opened = client.get(f"{LIBRARY}/{course['id']}", headers=translator)
    assert opened.status_code == 200
    assert opened.json['expedition']['editor'] and 'user_id' not in opened.json['expedition']['editor']
    assert client.post(sharing, headers=ADMIN, json={'action': 'revoke_grant', 'grantId': grant['id']}).status_code == 200
    assert client.get(f"{LIBRARY}/{course['id']}", headers=translator).status_code == 403
    saved = client.post(f"{LIBRARY}/{course['id']}/translations", headers=translator,
                        json={'targetLanguage': 'de', 'textUpdates': {'mod.mod_a.title': 'Station A'}})
    assert saved.status_code == 403


def test_signed_out_and_unrelated_requests_never_load_a_course(course_host, monkeypatch):
    client, store = course_host.client, course_host.store
    course = make_course(client)
    path = 'elearning_expeditions/' + course['id']
    reads = []
    get = store.get
    monkeypatch.setattr(store, 'get', lambda key, fields=None: reads.append((key, fields)) or get(key, fields=fields))
    assert client.get(f"{LIBRARY}/{course['id']}").status_code == 403
    assert reads == []
    assert client.get(f"{LIBRARY}/{course['id']}", headers=who('stranger')).status_code == 403
    assert [fields for key, fields in reads if key == path] and all(fields for key, fields in reads if key == path)
    reads.clear()
    assert client.get(f"{LIBRARY}/{course['id']}", headers=ADMIN).status_code == 200
    assert (path, None) in reads


@pytest.mark.parametrize('error, status', [(FailedPrecondition('The query requires an index.'), 500),
                                           (ServiceUnavailable('Try again.'), 503)])
def test_a_fault_is_a_server_error_and_only_an_outage_asks_to_try_again(course_host, monkeypatch, caplog, error, status):
    course = make_course(course_host.client)

    def broken(*_args, **_kwargs):
        raise error
    monkeypatch.setattr(course_host.store, 'list', broken)
    with caplog.at_level(logging.WARNING):
        response = course_host.client.get(f"{LIBRARY}/{course['id']}/responses", headers=ADMIN)
    assert response.status_code == status
    assert any(record.exc_info and record.exc_info[1] is error for record in caplog.records)


def test_peer_totals_follow_new_answers_and_course_edits_without_new_scans(course_host, monkeypatch):
    client, store = course_host.client, course_host.store
    course = make_course(client, enabled=True, collectResponses=True, showPeerResults=True)
    token = course['share']['token']
    totals = f'{PUBLIC}{token}/aggregates/mf1'
    shared = {'peerDisclosureTypes': {'mf1': 'myth_fact'}}
    assert submit(client, token, sessionId='learner_peer1', answers={'mf1': 'myth'}, **shared).status_code == 200
    scans = []
    listing = store.list
    monkeypatch.setattr(store, 'list', lambda collection, *a, **kw: scans.append(collection) or listing(collection, *a, **kw))
    assert client.get(totals).json['aggregate']['counts'] == {'myth': 1}
    store_edit(store, course['id'], lambda c: c.update(title='Bewerkt'))
    monkeypatch.setattr(service, 'PEER_RESULT_SECONDS', 0)
    assert submit(client, token, sessionId='learner_peer2', answers={'mf1': 'fact'}, **shared).status_code == 200
    assert client.get(totals).json['aggregate']['counts'] == {'myth': 1, 'fact': 1}
    assert scans.count('elearning_responses') == 1
    # After a few minutes the rows are read again.
    later = time.monotonic() + service.PEER_ROWS_SECONDS + 1
    monkeypatch.setattr(service, 'time', SimpleNamespace(time=time.time, monotonic=lambda: later))
    assert client.get(totals).json['aggregate']['count'] == 2
    assert scans.count('elearning_responses') == 2


def test_expired_learner_copies_leave_memory(course_host, monkeypatch):
    client = course_host.client
    first, second = make_course(client, enabled=True), make_course(client, enabled=True)
    monkeypatch.setattr(service, 'PUBLIC_VIEW_SECONDS', 0)
    assert client.get(PUBLIC + first['share']['token']).status_code == 200
    assert client.get(PUBLIC + second['share']['token']).status_code == 200
    assert {stamp[0] for _, stamp in service._public_views} == {second['id']}


@pytest.mark.parametrize('course_host', ['retried'], indirect=True)
def test_live_answers_are_stored_once_when_the_database_runs_a_transaction_again(course_host):
    client, store = course_host.client, course_host.store
    course = make_course(client, enabled=True, collectResponses=True)
    code = client.post(f"{LIBRARY}/{course['id']}/live-sessions", headers=ADMIN, json={}).json['session']['code']
    assert client.patch(f'/api/elearning/live-sessions/{code}', headers=ADMIN, json={'currentSlideIndex': 1}).status_code == 200
    phone = client.get(f'/api/elearning/public/live/{code}?sid=phone_000001').json
    answered = client.post(f'/api/elearning/public/live/{code}/answer', json={
        'sessionId': 'phone_000001', 'blockId': 'mf1', 'value': 'myth', 'consent': True,
        'collectionVersion': phone['collectionVersion']})
    assert answered.status_code == 200 and answered.json['stored'] is True
    rows = store.list('elearning_responses', 'expedition_id', course['id'], limit=None)
    assert len(rows) == 1 and rows[0]['answers'] == {'mf1': 'myth'} and rows[0]['visitedStepIds'] == ['s1']
    assert store.retries > 0
