"""Private comments on a live step and participant feedback after the meeting."""
import pytest

from lecture_processor.services import elearning_live
from tests.test_academy_live_meeting_answers import _erase, _live, _meetings, _phone, _presenter, _rows
from tests.test_academy_server_audit import ADMIN, LIBRARY, academy as academy_fixture, make_course

academy = academy_fixture
pytestmark = pytest.mark.parametrize('academy', ['single', 'retried'], indirect=True)
SID = 'lrn_' + 'f' * 32
COMMENT = {'stepId': 's1', 'comment': '  Graag meer voorbeelden.  ', 'reviewer': 'A name', 'moduleTitle': 'Custom'}
FEEDBACK = {'clarity': '4', 'engagement': 5, 'comment': '  Ga zo door.  ', 'name': 'A name'}


@pytest.fixture(autouse=True)
def fresh_live_memory():
    elearning_live.reset_memory()
    yield
    elearning_live.reset_memory()


def _send(client, code, state, *, sid=SID, **data):
    return client.post(f'/api/elearning/public/live/{code}/answer', headers={'X-Xped-Participant': sid}, json={
        'consent': True, 'collectionVersion': state['collectionVersion'], 'feedbackToken': state.get('feedbackToken', ''), **data,
    })


def _end(client, code):
    response = client.patch(f'/api/elearning/live-sessions/{code}', headers=ADMIN, json={'status': 'ended'})
    assert response.status_code == 200


def test_a_comment_survives_answers_withdrawals_and_the_closing_feedback(academy):
    client, store = academy.client, academy.store
    course = make_course(client, collectResponses=True, allowStepComments=True, collectPilotFeedback=True)
    code = _live(client, course)
    phone, answer = _phone(client, code, SID)
    assert phone['allowStepComments'] and phone['collectPilotFeedback'] and phone['feedbackToken']
    assert _send(client, code, phone, stepComment=COMMENT).json['stored'] is True
    # Retrying a lost reply must not duplicate the comment or count a vote.
    assert _send(client, code, phone, stepComment=COMMENT).json['stored'] is True
    assert _presenter(client, code)['answeredCount'] == 0
    assert answer('wc1', ['rust']).json['stored'] is True
    assert answer('wc1', []).json['stored'] is True
    [row] = _rows(store, course)
    assert row['answers'] == {} and row['visitedStepIds'] == ['s1']
    [note] = row['stepComments']
    assert note == {'stepId': 's1', 'moduleId': 'mod_a', 'stepTitle': 'Vraag', 'moduleTitle': 'Station A',
                    'reviewer': 'default', 'comment': 'Graag meer voorbeelden.', 'createdAt': row['started_at']}
    assert note['createdAt'] % 3600 == 0
    assert answer('mf1', 'myth').json['stored'] is True
    assert 'voorbeelden' not in str(_presenter(client, code))
    assert 'voorbeelden' not in str(_phone(client, code, SID)[0])
    # Comments are also available on information-only steps.
    assert client.patch(f'/api/elearning/live-sessions/{code}', headers=ADMIN, json={'currentSlideIndex': 2}).status_code == 200
    assert _send(client, code, phone, stepComment=COMMENT).status_code == 409
    assert _send(client, code, phone, stepComment={'stepId': 's2', 'comment': 'Duidelijk'}).json['stored'] is True
    _end(client, code)
    # A phone can still send feedback after a restart. No live vote or completion is implied.
    elearning_live.reset_memory()
    assert _send(client, code, phone, pilotFeedback=FEEDBACK).json['stored'] is True
    [row] = _rows(store, course)
    assert row['pilotFeedback'] == {'clarity': 4, 'engagement': 5, 'comment': 'Ga zo door.'}
    assert row['answers'] == {'mf1': 'myth'} and row['completed'] is False
    assert 'A name' not in str(row) and SID not in str(row)
    report = client.get(f"{LIBRARY}/{course['id']}/responses", headers=ADMIN).json
    assert [item['stepId'] for item in report['stepComments']] == ['s1', 's2']
    assert [item['comment'] for item in report['pilotFeedback']] == ['Ga zo door.']
    assert report['summary']['completedSessions'] == 0 and report['meetings'][0]['participants'] == 1
    assert _erase(client, course, _meetings(client, course)[0]).json['erased'] == 1
    assert _send(client, code, phone, pilotFeedback=FEEDBACK).status_code == 409
    assert _rows(store, course) == []


def test_a_live_participant_must_have_joined_and_consented_to_each_enabled_option(academy):
    client, store = academy.client, academy.store
    course = make_course(client, enabled=True, collectResponses=True, allowStepComments=True, collectPilotFeedback=True)
    code = _live(client, course)
    state, _ = _phone(client, code, SID)
    assert not client.get(f'/api/elearning/public/live/{code}').json.get('feedbackToken')
    assert _send(client, code, state, stepComment=COMMENT, consent=False).status_code == 403
    assert _send(client, code, state, stepComment=COMMENT, collectionVersion='older').status_code == 409
    assert _send(client, code, state, stepComment={'stepId': 's1', 'comment': ' '}).status_code == 422
    assert _send(client, code, state, stepComment=COMMENT, pilotFeedback=FEEDBACK).status_code == 400
    assert _send(client, code, state, pilotFeedback=FEEDBACK).status_code == 409
    _end(client, code)
    assert _send(client, code, state, stepComment=COMMENT).status_code == 409
    assert _send(client, code, state, pilotFeedback={'clarity': False, 'engagement': 6}).status_code == 422
    outsider = 'lrn_' + 'b' * 32
    assert not _phone(client, code, outsider)[0].get('feedbackToken')
    assert _send(client, code, state, sid=outsider, pilotFeedback=FEEDBACK).status_code == 403
    assert _send(client, code, state, pilotFeedback=FEEDBACK, feedbackToken='').status_code == 403
    # A cached course cannot authorise a write once the settings change.
    assert client.post(f"{LIBRARY}/{course['id']}/sharing", headers=ADMIN,
                       json={'action': 'update_public', 'collectResponses': False}).status_code == 200
    assert _send(client, code, state, pilotFeedback=FEEDBACK).status_code == 409
    assert _rows(store, course) == []


@pytest.mark.parametrize('option', ['allowStepComments', 'collectPilotFeedback', 'collectResponses'])
def test_disabled_feedback_is_neither_offered_nor_saved(academy, option):
    client, store = academy.client, academy.store
    settings = {'collectResponses': True, 'allowStepComments': True, 'collectPilotFeedback': True, option: False}
    course = make_course(client, **settings)
    code = _live(client, course)
    state, _ = _phone(client, code, SID)
    if option != 'collectPilotFeedback':
        assert not state['allowStepComments']
        assert _send(client, code, state, stepComment=COMMENT).status_code in (403, 409)
    if option != 'allowStepComments':
        assert not state['collectPilotFeedback']
        _end(client, code)
        assert _send(client, code, state, pilotFeedback=FEEDBACK).status_code in (403, 409)
    assert _rows(store, course) == []
