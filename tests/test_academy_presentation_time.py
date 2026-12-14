"""Presentation time belongs to the whole meeting, measured only between presenter actions."""
import pytest

from lecture_processor.domains.elearning import model, reporting
from lecture_processor.services import elearning_live as live
from tests.support.strict_transactions import StrictTransactionStore
from tests.test_elearning_live_lifecycle import COURSE, START, studio_with as studio_fixture
from tests.test_elearning_live_presentation import _answer, _auth, _edit_course, _responses, _start

studio_with = studio_fixture
COURSE_PATH = 'elearning_expeditions/pres-course'


@pytest.fixture
def room(studio_with, monkeypatch):
    db = StrictTransactionStore(retry_once=True)
    client = studio_with(db)
    clock = [1800000000.0]
    monkeypatch.setattr(live, '_now', lambda: clock[0])
    code = _start(client)
    path = f'/api/elearning/live-sessions/{code}'

    def change(seconds, **body):
        clock[0] += seconds
        response = client.patch(path, headers=_auth(), json=body)
        assert response.status_code == 200
        assert 'presentationTime' not in response.json['session']
        return response.json['session']

    return client, db, code, change


def _vote(client, code, who='one', version='v1'):
    assert _answer(client, code, 'sess_test_phone_' + who, consent=True, collectionVersion=version).json['stored']


def _times(db, rows=None):
    course = db.get(COURSE_PATH)
    return live.meeting_step_seconds(db, course, _responses(db) if rows is None else rows)


def test_presentation_time_across_parts_pauses_return_visits_and_restarts(room):
    client, db, code, change = room
    _vote(client, code)
    _vote(client, code, 'two')
    meeting = reporting.meeting_id(_responses(db)[0])
    change(3.125, slideParts={'slide': 1, 'count': 2, 'starts': ['blk_mf', 'blk_ref']})
    change(2.375, slidePart=1)
    change(5, resultsVisible=True)
    change(1, timer='pause')
    change(20, currentSlideIndex=2)
    assert _times(db) == {meeting: {'stp_1': 11.5}}
    change(6, timer='start')
    assert 'presentationTime' not in client.get(START, headers=_auth()).json['session']
    assert 'presentationTime' not in client.post(START, headers=_auth(), json={}).json['session']
    live.reset_memory()
    change(2, timer='restart')
    change(4, currentSlideIndex=0)
    change(23, currentSlideIndex=1)
    change(3, status='ended')
    assert _times(db) == {meeting: {'stp_1': 14.5, 'stp_2': 6}}
    assert db.retries > 0
    assert all('stepSeconds' not in row for row in _responses(db))
    for url in (START, f'/api/elearning/live-sessions/{code}/presenter-state'):
        response = client.get(url, headers=_auth())
        assert 'presentationTime' not in (response.json['session'] or {})
    assert 'presentationTime' not in client.get(f'/api/elearning/public/live/{code}?sid=sess_test_phone_one').json


def test_step_timing_survives_moves_without_timing_the_replacement(room):
    client, db, code, change = room
    _vote(client, code)
    meeting = reporting.meeting_id(_responses(db)[0])
    course = db.get(COURSE_PATH)
    _edit_course(db, course, lambda steps: steps.insert(0, steps.pop(1)))
    assert change(7, resultsVisible=True)['currentSlideIndex'] == 2
    change(2, cardPages={'slide': 2, 'part': 0, 'starts': [0, 3]})
    change(4, cardPage=1, cardPageOf={'slide': 2, 'part': 0})
    _edit_course(db, course, lambda steps: steps.pop(1))
    # The first presenter action after an edit establishes when timing can start again.
    assert change(50, votingLocked=True)['currentStepId'] == 'stp_3'
    change(3, status='ended')
    assert _times(db) == {meeting: {'stp_1': 13, 'stp_3': 3}}


def test_no_guesses_for_older_rooms_backwards_clocks_or_idle_sessions(room):
    client, db, code, change = room
    _vote(client, code)
    meeting = reporting.meeting_id(_responses(db)[0])
    db.update_fields(f'{live.LIVE_COLLECTION}/{code}', {}, remove=('presentationTime',))
    change(1800, currentSlideIndex=2)
    assert _times(db) == {}
    change(2, resultsVisible=True)
    change(-3, currentSlideIndex=3)
    change(5, resultsVisible=True)
    expected = {meeting: {'stp_2': 2, 'stp_3': 2}}
    assert _times(db) == expected
    change(live.LIVE_IDLE_LIMIT_SECONDS + 1, status='ended')
    assert _times(db) == expected


def test_a_late_end_before_cleanup_cannot_restore_expired_presentation_time(room):
    client, db, code, change = room
    _vote(client, code)
    change(10, status='ended')
    expected = {reporting.meeting_id(_responses(db)[0]): {'stp_1': 10}}
    assert _times(db) == expected
    change(live.ENDED_SESSION_DAYS * 86400, status='ended')
    assert _times(db) == expected
    change(live.ENDED_SESSION_DAYS * 86400 + 1, status='ended')
    assert _times(db) == {}
    change(1, status='ended')
    assert _times(db) == {}
    assert len(_responses(db)) == 1


def test_a_clock_correction_while_paused_cannot_repeat_an_interval(room):
    client, db, code, change = room
    _vote(client, code)
    change(20, timer='pause')
    change(-10, timer='start')
    change(15, status='ended')
    assert _times(db) == {reporting.meeting_id(_responses(db)[0]): {'stp_1': 25}}


def test_a_full_room_keeps_timing_the_current_course_after_edits(room, monkeypatch):
    client, db, code, change = room
    _vote(client, code)
    # Model a course at its size limit without steering through 1,200 slides.
    monkeypatch.setattr(model, 'MAX_MODULES', 1)
    monkeypatch.setattr(model, 'MAX_STEPS_PER_MODULE', 3)
    change(2, currentSlideIndex=2)
    change(3, currentSlideIndex=3)
    change(4, currentSlideIndex=1)
    _edit_course(db, db.get(COURSE_PATH), lambda steps: steps[1].update(id='replacement'))
    change(5, currentSlideIndex=2)
    change(6, status='ended')
    meeting = reporting.meeting_id(_responses(db)[0])
    assert _times(db) == {meeting: {'stp_1': 7, 'stp_3': 4, 'replacement': 6}}


def test_collection_changes_do_not_time_a_gap_and_reset_starts_fresh(room):
    client, db, code, change = room
    _vote(client, code)
    meeting = reporting.meeting_id(_responses(db)[0])
    change(2, resultsVisible=True)

    def collect(enabled):
        response = client.post(COURSE + '/sharing', headers=_auth(), json={'collectResponses': enabled})
        assert response.status_code == 200

    collect(False)
    change(10, currentSlideIndex=2)
    collect(True)
    change(10, currentSlideIndex=1)
    # Even if the presenter changed nothing during the pause, the settings version changed.
    collect(False)
    collect(True)
    change(10, resultsVisible=True)
    change(3, resultsVisible=False)
    assert _times(db) == {meeting: {'stp_1': 5}}
    before = _responses(db)
    course = db.get(COURSE_PATH)
    reset = client.post(COURSE + '/responses/reset', headers=_auth(),
                        json={'confirmTitle': course['title'], 'version': course['id']})
    assert reset.status_code == 200 and _times(db, before) == {}
    change(20, resultsVisible=True)
    phone = client.get(f'/api/elearning/public/live/{code}?sid=sess_test_phone_one').json
    _vote(client, code, version=phone['collectionVersion'])
    change(4, timer='pause')
    assert _times(db) == {meeting: {'stp_1': 4}}
    selected = _responses(db)
    erased = client.post(COURSE + '/meetings/erase', headers=_auth(),
                         json={'meeting': meeting, 'participants': 1, 'version': reporting.response_scope(db.get(COURSE_PATH))[1]})
    assert erased.status_code == 200
    assert _times(db, selected) == {}
    assert 'presentationTime' not in db.get(f'{live.LIVE_COLLECTION}/{code}')


def test_filtered_meetings_loaded_once_and_verified_before_join(room, monkeypatch):
    client, db, first, change = room
    _vote(client, first)
    change(15, status='ended')
    [a] = _responses(db)
    second = _start(client, force_new=True)
    _vote(client, second)
    b = next(row for row in _responses(db) if row['liveSessionCode'] == second)
    change(9, status='ended')
    assert client.patch(f'/api/elearning/live-sessions/{second}', headers=_auth(),
                        json={'status': 'ended'}).status_code == 200
    many = db.get_many
    reads = []

    def read(paths, *, fields=None):
        reads.append(set(paths))
        assert fields and 'ownerUid' not in fields
        return many(paths, fields=fields)

    monkeypatch.setattr(db, 'get_many', read)
    assert _times(db, [{}, {'meeting': a['meeting']}, {**a, 'liveSessionCode': '../wrong'}]) == {}
    assert reads == []
    path = f'{live.LIVE_COLLECTION}/{first}'
    assert _times(db, [a, a]) == {a['meeting']: {'stp_1': 15}}
    assert reads == [{path}]
    assert _times(db, [a, b]) == {a['meeting']: {'stp_1': 15}, b['meeting']: {'stp_1': 9}}
    assert reads[1:] == [{path, f'{live.LIVE_COLLECTION}/{second}'}]
    original = db.get(path)
    for changed in ({'expedition_id': 'another'}, {'createdAt': original['createdAt'] + 86400},
                    {'updatedAt': original['updatedAt'] - 91 * 86400}, {'code': second}):
        db.put(path, {**original, **changed})
        assert _times(db, [a]) == {}
    db.delete(path)
    assert _times(db, [a]) == {}


@pytest.mark.parametrize(('academy', 'collect'), [(True, False), (False, True)])
def test_no_step_timing_with_collection_off_or_on_lecture_processor(studio_with, monkeypatch, academy, collect):
    db = StrictTransactionStore()
    client = studio_with(db)
    monkeypatch.setitem(client.application.config, 'XPED_ACADEMY', academy)
    db.update_fields(COURSE_PATH, {'share': {'collectResponses': collect}})
    code = _start(client)
    for body in ({'currentSlideIndex': 2}, {'status': 'ended'}):
        response = client.patch(f'/api/elearning/live-sessions/{code}', headers=_auth(), json=body)
        assert response.status_code == 200
        assert 'presentationTime' not in db.get(f'{live.LIVE_COLLECTION}/{code}')
