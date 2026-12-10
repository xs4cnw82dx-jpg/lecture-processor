"""The course page asks the server which presentations of the course run now, and can stop its own."""
from __future__ import annotations

import pytest

from lecture_processor.services import elearning_live
from tests.test_elearning_live_presentation import _answer, _auth, _seed_presentation_course, _start
from tests.test_elearning_live_presentation import live_env as live_env_fixture

live_env = live_env_fixture
STATUS = '/api/elearning/expeditions/pres-course/live-status'


def _share_with_editor(db):
    course = db.get('elearning_expeditions/pres-course')
    course['members'] = {**course['members'], 'outsider@example.test': 'edit'}
    course['member_emails'] = [*course['member_emails'], 'outsider@example.test']
    db.put('elearning_expeditions/pres-course', course)


def test_the_status_names_the_own_running_session_until_it_ends(live_env):
    client, db = live_env
    _seed_presentation_course(db)
    assert client.get(STATUS, headers=_auth()).json == {'session': None, 'others': []}
    code = _start(client)
    found = client.get(STATUS, headers=_auth())
    assert found.status_code == 200 and found.headers['Cache-Control'] == 'private, no-store'
    assert found.json['session']['code'] == code and found.json['session']['status'] == 'active'
    assert found.json['others'] == []
    # Another device, or the same one after the server restarted, gets the same answer.
    elearning_live.reset_memory()
    assert client.get(STATUS, headers=_auth()).json['session']['code'] == code
    assert client.patch(f'/api/elearning/live-sessions/{code}', headers=_auth(), json={'status': 'ended'}).status_code == 200
    assert client.get(STATUS, headers=_auth()).json == {'session': None, 'others': []}


def test_a_session_nobody_steered_for_twelve_hours_is_not_running(live_env, monkeypatch):
    client, db = live_env
    _seed_presentation_course(db)
    _start(client)
    later = elearning_live._now() + elearning_live.LIVE_IDLE_LIMIT_SECONDS + 60
    monkeypatch.setattr(elearning_live, '_now', lambda: later)
    assert client.get(STATUS, headers=_auth()).json == {'session': None, 'others': []}


def test_only_people_who_may_present_the_course_may_ask(live_env):
    client, db = live_env
    _seed_presentation_course(db)
    code = _start(client)
    assert client.get(STATUS).status_code in (401, 403)
    assert client.get(STATUS, headers=_auth('translator')).status_code == 403
    assert client.get(STATUS, headers=_auth('outsider')).status_code == 403
    assert client.get('/api/elearning/expeditions/no-such-course/live-status', headers=_auth()).status_code in (403, 404)
    # A co-author sees that the owner presents, as somebody else's session.
    _share_with_editor(db)
    seen = client.get(STATUS, headers=_auth('outsider')).json
    assert seen['session'] is None
    assert [(other['code'], other['status']) for other in seen['others']] == [(code, 'active')]
    # The owner's own session is never listed among the others.
    assert client.get(STATUS, headers=_auth()).json['others'] == []


def test_a_later_status_read_reads_only_the_list_of_presenters(live_env, monkeypatch):
    client, db = live_env
    _seed_presentation_course(db)
    _share_with_editor(db)
    _start(client)
    assert client.get(STATUS, headers=_auth()).json['session']
    assert client.get(STATUS, headers=_auth('outsider')).json['others']
    reads = []
    for name in ('get', 'list', 'get_many'):
        real = getattr(db, name)
        monkeypatch.setattr(db, name, lambda *args, _real=real, **kw: reads.append(args[0]) or _real(*args, **kw))
    for uid in ('owner', 'outsider'):
        assert client.get(STATUS, headers=_auth(uid)).status_code == 200
    assert reads == ['elearning_live_running', 'elearning_live_running']


@pytest.mark.parametrize('stopped_from', ['course page', 'presenter'])
def test_stopping_from_the_course_page_ends_the_session_as_the_presenter_does(live_env, stopped_from):
    client, db = live_env
    _seed_presentation_course(db, collect=True)
    code = _start(client)
    phone = f'/api/elearning/public/live/{code}'
    assert client.get(phone, headers={'X-Xped-Participant': 'sess_stop_phone_1'}).json['status'] == 'active'
    assert _answer(client, code, 'sess_stop_phone_1', consent=True, collectionVersion='v1').json['stored'] is True
    presenter_screen = client.get(f'/api/elearning/live-sessions/{code}/presenter-state', headers=_auth())
    if stopped_from == 'course page':
        # The course page knows only the code it was told, and sends the same request as the presenter's end button.
        told = client.get(STATUS, headers=_auth()).json['session']['code']
        ended = client.patch(f'/api/elearning/live-sessions/{told}', headers=_auth(), json={'status': 'ended'})
    else:
        ended = client.patch(f'/api/elearning/live-sessions/{code}', headers=_auth(), json={'status': 'ended'})
    assert ended.status_code == 200 and ended.json['session']['status'] == 'ended'
    assert db.get(f'elearning_live_sessions/{code}')['status'] == 'ended'
    # A presenter screen left open elsewhere is told on its next poll that the session is over.
    later = client.get(f'/api/elearning/live-sessions/{code}/presenter-state', headers={
        **_auth(), 'If-None-Match': presenter_screen.headers['ETag']})
    assert later.status_code == 200 and later.json['session']['status'] == 'ended'
    # Phones get the closing card, and stop taking answers.
    closing = client.get(phone, headers={'X-Xped-Participant': 'sess_stop_phone_1'}).json
    assert closing['status'] == 'ended' and closing['currentSlide'] is None
    assert _answer(client, code, 'sess_stop_phone_1', block='blk_ref', value='Te laat').status_code == 409
    # The answer given before the end stays in the course results.
    rows = [value for path, value in db.data.items() if path.startswith('elearning_responses/')]
    assert len(rows) == 1 and rows[0]['liveSessionCode'] == code
    assert client.get(STATUS, headers=_auth()).json == {'session': None, 'others': []}
    # The presenter starts the next session with a new code.
    assert client.post('/api/elearning/expeditions/pres-course/live-sessions', headers=_auth(), json={}).json['session']['code'] != code
