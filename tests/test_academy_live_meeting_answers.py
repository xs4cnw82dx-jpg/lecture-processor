"""Erasing a meeting during its presentation, and taking a live answer back by unticking every choice."""
import threading

import pytest

from lecture_processor.services import elearning_live
from tests.test_academy_server_audit import ADMIN, LIBRARY, academy as academy_fixture, make_course, submit

academy = academy_fixture

# Each scenario also runs with every transaction run twice, as Firestore does after a conflict.
pytestmark = pytest.mark.parametrize('academy', ['single', 'retried'], indirect=True)


@pytest.fixture(autouse=True)
def fresh_live_memory():
    elearning_live.reset_memory()
    yield
    elearning_live.reset_memory()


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


def _meetings(client, course):
    return client.get(f"{LIBRARY}/{course['id']}/responses", headers=ADMIN).json['meetings']


def _erase(client, course, meeting):
    return client.post(f"{LIBRARY}/{course['id']}/meetings/erase", headers=ADMIN,
                       json={'meeting': meeting['id'], 'participants': meeting['participants']})


@pytest.mark.parametrize('when', ['before_answer', 'during_save'])
def test_reset_during_a_live_meeting_requires_fresh_consent_for_storage(academy, monkeypatch, when):
    client, store = academy.client, academy.store
    course = make_course(client, enabled=True, collectResponses=True)
    code = _live(client, course)
    sid = 'lrn_' + 'r' * 32
    first, answer = _phone(client, code, sid)
    now = elearning_live._now()
    monkeypatch.setattr(elearning_live, '_now', lambda: now)
    assert answer('mf1', 'fact').json['stored'] is True
    report = f"{LIBRARY}/{course['id']}/responses"
    author = client.application.test_client()
    version = author.get(report, headers=ADMIN).json['statisticsReset']['version']

    def reset():
        # A second worker only shares the database, never the first worker's live room.
        with monkeypatch.context() as worker:
            worker.setattr(elearning_live, '_LIVE_CACHE', {})
            result = author.post(report + '/reset', headers=ADMIN, json={'confirmTitle': course['title'], 'version': version})
        assert result.status_code == 200 and _rows(store, course) == []

    if when == 'before_answer':
        reset()
    else:
        # A reset commits after the phone sent its answer, just before its transaction (or final retry).
        atomic = store.atomic

        def delayed(operation):
            monkeypatch.setattr(store, 'atomic', atomic)
            attempt = 0

            def retry(tx):
                nonlocal attempt
                attempt += 1
                if attempt == (2 if store.retry_once else 1):
                    reset()
                return operation(tx)

            return atomic(retry)

        monkeypatch.setattr(store, 'atomic', delayed)

    # Voting stays open. Nothing from this vote is saved, even with a warm copy of the course.
    result = answer('wc1', ['vandaag'])
    assert result.status_code == 200 and result.json['stored'] is False
    assert _rows(store, course) == [] and _meetings(author, course) == []
    current, renewed = _phone(client, code, sid)
    assert current['myAnswers']['wc1'] == ['vandaag']
    assert current['collectionVersion'] != first['collectionVersion']
    assert renewed('mf1', 'myth').json['stored'] is True
    [row] = _rows(store, course)
    assert row['answers'] == {'mf1': 'myth'} and row['consentVersion'] == current['collectionVersion']
    assert row['statisticsScope'] == author.get(report, headers=ADMIN).json['statisticsReset']['version']
    assert _meetings(author, course)[0]['participants'] == 1


@pytest.mark.parametrize('change', ['disable', 'new_version', 'new_scope'])
def test_older_courses_still_collect_only_under_the_settings_the_phone_saw(academy, change):
    client, store = academy.client, academy.store
    course = make_course(client, enabled=True)
    path = 'elearning_expeditions/' + course['id']
    # Older courses can collect through the peer results option with an implicit consent version.
    share = {'showPeerResults': True}
    store.update_fields(path, {'share': share})
    code = _live(client, course)
    state, answer = _phone(client, code, 'lrn_' + 's' * 32)
    assert state['collectionVersion'] == '1' and answer('mf1', 'fact').json['stored'] is True
    if change == 'disable':
        store.update_fields(path, {'share': {**share, 'collectResponses': False}})
    elif change == 'new_version':
        store.update_fields(path, {'share': {**share, 'collectionVersion': '2'}})
    else:
        store.update_fields(path, {'_statisticsReset': {'version': 'another'}})
    assert answer('wc1', ['vandaag']).json['stored'] is False
    [original] = _rows(store, course)
    assert original['answers'] == {'mf1': 'fact'}


def test_a_late_vote_refreshes_a_room_removed_by_another_worker(academy, monkeypatch):
    client, store = academy.client, academy.store
    course = make_course(client, enabled=True, collectResponses=True)
    code = _live(client, course)
    _, first = _phone(client, code, 'lrn_' + 'a' * 32)
    _, second = _phone(client, code, 'lrn_' + 'b' * 32)
    assert first('wc1', ['gisteren']).json['stored'] is True
    [meeting] = _meetings(client, course)

    # A second worker has the same database but its own live room cache.
    with monkeypatch.context() as worker:
        worker.setattr(elearning_live, '_LIVE_CACHE', {})
        assert _erase(client, course, meeting).json['erased'] == 1

    assert second('mf1', 'myth').json['stored'] is False
    assert _rows(store, course) == [] and _meetings(client, course) == []
    shown = _presenter(client, code)
    assert shown['session']['status'] == 'ended' and shown['answeredCount'] == 0
    assert shown['aggregates']['wc1']['items'] == []
    assert _phone(client, code, 'lrn_' + 'c' * 32)[0]['status'] == 'ended'


def test_erasing_a_meeting_during_its_presentation_clears_the_beamer_the_phones_and_the_results(academy):
    client, store = academy.client, academy.store
    course = make_course(client, enabled=True, collectResponses=True)
    code = _live(client, course)
    _, first = _phone(client, code, 'lrn_' + 'a' * 32)
    _, second = _phone(client, code, 'lrn_' + 'b' * 32)
    assert first('mf1', 'myth').json['stored'] is True
    assert second('wc1', ['pijn']).json['stored'] is True
    [meeting] = _meetings(client, course)
    assert meeting['participants'] == 2 and _presenter(client, code)['answeredCount'] == 2

    erased = _erase(client, course, meeting)
    assert erased.status_code == 200 and erased.json == {'erased': 2}
    assert _rows(store, course) == []
    # The beamer shows that the presentation is over, without the answers.
    shown = _presenter(client, code)
    assert shown['session']['status'] == 'ended' and shown['answeredCount'] == 0
    assert shown['aggregates']['mf1']['count'] == 0 and shown['aggregates']['wc1']['items'] == []
    # The phones show the end, without their answers, and nothing they send comes in any more.
    phone = client.get(f'/api/elearning/public/live/{code}', headers={'X-Xped-Participant': 'lrn_' + 'a' * 32}).json
    assert phone['status'] == 'ended' and phone['myAnswers'] == {}
    assert first('wc1', ['rust']).status_code == 409
    assert _rows(store, course) == [] and _meetings(client, course) == []


def test_an_erased_meeting_never_comes_back(academy):
    client, store = academy.client, academy.store
    course = make_course(client, enabled=True, collectResponses=True)
    code = _live(client, course)
    _, answer = _phone(client, code, 'lrn_' + 'c' * 32)
    assert answer('mf1', 'fact').json['stored'] is True
    assert _erase(client, course, _meetings(client, course)[0]).status_code == 200

    # A screen that still sends "running" cannot open the session again.
    reopened = client.patch(f'/api/elearning/live-sessions/{code}', headers=ADMIN, json={'status': 'active', 'currentSlideIndex': 1})
    assert reopened.status_code == 200 and reopened.json['session']['status'] == 'ended'
    assert store.get(f'elearning_live_sessions/{code}')['status'] == 'ended'
    assert answer('mf1', 'myth').status_code == 409
    # Starting again gives a new session, also after a restart, which reads the session again.
    elearning_live.reset_memory()
    assert _presenter(client, code)['session']['status'] == 'ended'
    assert answer('mf1', 'myth').status_code == 409
    # The presenter's other screens find no running session, also when they look it up among all sessions.
    assert client.get(f"{LIBRARY}/{course['id']}/live-sessions", headers=ADMIN).json['session'] is None
    for pointer in [key for key in list(store.data) if key.startswith('elearning_live_running/')]:
        store.delete(pointer)
    elearning_live.reset_memory()
    assert client.get(f"{LIBRARY}/{course['id']}/live-sessions", headers=ADMIN).json['session'] is None
    again = client.post(f"{LIBRARY}/{course['id']}/live-sessions", headers=ADMIN, json={})
    assert again.status_code == 201 and again.json['session']['code'] != code
    assert _rows(store, course) == [] and _meetings(client, course) == []


@pytest.mark.parametrize('wait_for_phone', [True, False])
def test_an_answer_submitted_during_erasure_cannot_restore_the_meeting(academy, monkeypatch, wait_for_phone):
    if not wait_for_phone:
        monkeypatch.setattr(elearning_live, '_SAVING_WAIT_SECONDS', 0)
    client, store = academy.client, academy.store
    course = make_course(client, enabled=True, collectResponses=True)
    code = _live(client, course)
    _, early = _phone(client, code, 'lrn_' + 'd' * 32)
    _, late = _phone(client, code, 'lrn_' + 'e' * 32)
    assert early('mf1', 'myth').json['stored'] is True
    [meeting] = _meetings(client, course)

    # The late phone's answer is on its way to the results when the author erases the meeting.
    saving, go_on = threading.Event(), threading.Event()
    atomic = store.atomic

    def slow_save(operation):
        if threading.current_thread().name == 'late-phone':
            saving.set()
            assert go_on.wait(10)
        return atomic(operation)

    monkeypatch.setattr(store, 'atomic', slow_save)
    # A projector can poll between closing the room and removing the first page of rows.
    close = elearning_live.close_erased_meeting
    counts = []

    def poll_after_close(*args, **kwargs):
        close(*args, **kwargs)
        counts.append(_presenter(client.application.test_client(), code)['answeredCount'])

    monkeypatch.setattr(elearning_live, 'close_erased_meeting', poll_after_close)
    sent = {}
    phone = threading.Thread(target=lambda: sent.update(response=late('mf1', 'fact')), name='late-phone')
    phone.start()
    assert saving.wait(10)
    done = {}
    author = threading.Thread(target=lambda: done.update(response=_erase(client, course, meeting)))
    author.start()
    entry = elearning_live._LIVE_CACHE[code]
    for _ in range(1000):
        if entry['session'].get('answersErasedAt'):
            break
        threading.Event().wait(0.01)
    assert entry['session'].get('answersErasedAt')
    if wait_for_phone:
        assert author.is_alive()
    else:
        # The erase completed while the phone was still waiting to save.
        author.join(5)
        assert not author.is_alive() and _rows(store, course) == []
    go_on.set()
    phone.join(10)
    author.join(10)
    assert sent['response'].status_code == 200 and sent['response'].json['stored'] is False
    assert done['response'].status_code == 200 and done['response'].json == {'erased': 1}
    assert counts == [0]
    assert _rows(store, course) == [] and _meetings(client, course) == []
    assert _presenter(client, code)['answeredCount'] == 0


def test_erasing_a_meeting_that_ended_long_ago_leaves_other_sessions_running(academy):
    client, store = academy.client, academy.store
    course = make_course(client, enabled=True, collectResponses=True)
    old = _live(client, course)
    _, answer = _phone(client, old, 'lrn_' + 'f' * 32)
    assert answer('mf1', 'myth').json['stored'] is True
    assert client.patch(f'/api/elearning/live-sessions/{old}', headers=ADMIN, json={'status': 'ended'}).status_code == 200
    running = client.post(f"{LIBRARY}/{course['id']}/live-sessions", headers=ADMIN, json={'forceNew': True}).json['session']['code']
    client.patch(f'/api/elearning/live-sessions/{running}', headers=ADMIN, json={'currentSlideIndex': 1})
    _, now = _phone(client, running, 'lrn_' + 'g' * 32)
    assert now('mf1', 'fact').json['stored'] is True

    old_meeting = next(m for m in _meetings(client, course) if m['id'].endswith(old.lower()))
    assert _erase(client, course, old_meeting).status_code == 200
    assert [row['liveSessionCode'] for row in _rows(store, course)] == [running]
    assert _presenter(client, running)['session']['status'] == 'active'
    assert _presenter(client, running)['answeredCount'] == 1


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


@pytest.mark.parametrize('block, first', [('multi', ['o1', 'o2']), ('pictures', ['o3']), ('words', ['pijn'])])
def test_unticking_every_choice_takes_a_live_answer_back(academy, block, first):
    client, store = academy.client, academy.store
    course = _choice_course(client, store)
    code = _live(client, course)
    sid = 'lrn_' + 'h' * 32
    _, answer = _phone(client, code, sid)
    assert answer(block, first).json['stored'] is True
    assert _presenter(client, code)['answeredCount'] == 1

    taken_back = answer(block, [])
    assert taken_back.status_code == 200 and taken_back.json['value'] == []
    shown = _presenter(client, code)
    assert shown['answeredCount'] == 0 and shown['aggregates'][block]['count'] == 0
    assert block not in client.get(f'/api/elearning/public/live/{code}', headers={'X-Xped-Participant': sid}).json['myAnswers']
    # The only answer of this phone is gone, so the meeting has nobody who answered.
    assert _rows(store, course) == [] and _meetings(client, course) == []
    # Nothing chosen from the start is no answer either.
    _, newcomer = _phone(client, code, 'lrn_' + 'i' * 32)
    assert newcomer(block, []).status_code == 200
    assert _presenter(client, code)['answeredCount'] == 0 and _rows(store, course) == []


def test_taking_one_answer_back_keeps_the_other_answers_of_the_phone(academy):
    client, store = academy.client, academy.store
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
def test_unticking_every_choice_on_ones_own_takes_the_answer_back_as_well(academy, block, first):
    client, store = academy.client, academy.store
    course = _choice_course(client, store)
    token = course['share']['token']
    assert submit(client, token, sessionId='learner_alone', answers={block: first, 'mf1': 'myth'}).status_code == 200
    assert submit(client, token, sessionId='learner_alone', answers={block: []}).status_code == 200
    [row] = _rows(store, course)
    assert row['answers'] == {'mf1': 'myth'}


def test_taking_an_answer_back_leaves_the_slides_the_phone_visited_as_they_were(academy):
    client, store = academy.client, academy.store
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


def test_first_answer_keeps_the_group_the_presenter_just_selected(academy, monkeypatch):
    client, store = academy.client, academy.store
    course = make_course(client, enabled=True, collectResponses=True, groups=[{'name': 'West'}])
    code = _live(client, course)
    _, answer = _phone(client, code, 'lrn_' + 'p' * 32)
    atomic = store.atomic

    def change_group_while_sending(operation):
        monkeypatch.setattr(store, 'atomic', atomic)
        # Another worker has saved the presenter's choice after the phone started sending.
        store.update_fields(f'{elearning_live.LIVE_COLLECTION}/{code}', {'cohort': 'west'})
        return atomic(operation)

    monkeypatch.setattr(store, 'atomic', change_group_while_sending)
    assert answer('mf1', 'myth').json['stored'] is True
    [row] = _rows(store, course)
    assert row['cohort'] == 'west'
