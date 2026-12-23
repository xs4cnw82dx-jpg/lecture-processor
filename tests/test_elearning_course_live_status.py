"""Which live session of a course is running, and who may ask."""
import threading

from lecture_processor.services import elearning_live
from tests.test_elearning_live_presentation import _auth, _seed_presentation_course, _start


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


def test_a_status_read_never_hides_a_session_that_starts_while_it_looks(live_env, monkeypatch):
    client, db = live_env
    _seed_presentation_course(db)
    old = _start(client)
    assert client.patch(f'/api/elearning/live-sessions/{old}', headers=_auth(), json={'status': 'ended'}).status_code == 200
    started = []
    look = elearning_live._load_session

    def presenter_starts_meanwhile(store, code):
        found = look(store, code)
        if code == old and not started:
            # While this read finds the old session ended, the presenter starts the next one on another request.
            worker = threading.Thread(target=lambda: started.append(client.post(
                '/api/elearning/expeditions/pres-course/live-sessions', headers=_auth(), json={}).json['session']['code']))
            worker.start()
            worker.join()
        return found

    monkeypatch.setattr(elearning_live, '_load_session', presenter_starts_meanwhile)
    during = client.get(STATUS, headers=_auth()).json
    [new] = started
    assert new != old
    assert during['session']['code'] == new
    # Later reads, and the presenter's second screen, still find the new session.
    assert client.get(STATUS, headers=_auth()).json['session']['code'] == new
    assert client.get('/api/elearning/expeditions/pres-course/live-sessions', headers=_auth()).json['session']['code'] == new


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


def test_a_status_read_costs_the_presenter_check_and_one_query(live_env, monkeypatch):
    client, db = live_env
    _seed_presentation_course(db)
    _share_with_editor(db)
    _start(client)
    for uid in ('owner', 'outsider'):
        assert client.get(STATUS, headers=_auth(uid)).status_code == 200
    reads = []
    for name in ('get', 'list', 'get_many'):
        real = getattr(db, name)
        monkeypatch.setattr(db, name, lambda *args, _real=real, _name=name, **kw:
                            reads.append((_name, args[0], kw.get('fields'))) or _real(*args, **kw))
    # Within the 30-second presenter check only the presenters of the course are listed.
    for uid in ('owner', 'outsider'):
        assert client.get(STATUS, headers=_auth(uid)).status_code == 200
    assert [(name, path) for name, path, _ in reads] == [('list', 'elearning_live_running')] * 2
    # The page asks 30 seconds after each answer, just after that check: access is checked again with the
    # course's access fields only, and the sessions still come from memory.
    reads.clear()
    later = elearning_live._now() + 31
    monkeypatch.setattr(elearning_live, '_now', lambda: later)
    assert client.get(STATUS, headers=_auth()).json['session']
    course_reads = [fields for _, path, fields in reads if path == 'elearning_expeditions/pres-course']
    assert len(course_reads) == 1 and course_reads[0]
    assert [path for name, path, _ in reads if name == 'list'] == ['elearning_live_running']
    assert not [path for _, path, _ in reads if path.startswith('elearning_live_sessions')]


def test_a_colleagues_ended_session_leaves_memory_while_the_course_page_keeps_asking(live_env, monkeypatch):
    client, db = live_env
    _seed_presentation_course(db)
    _share_with_editor(db)
    colleague = client.post('/api/elearning/expeditions/pres-course/live-sessions', headers=_auth('outsider'),
                            json={}).json['session']['code']
    # The owner's own session keeps running; every status read also clears unused sessions from memory.
    own = _start(client)
    assert [other['code'] for other in client.get(STATUS, headers=_auth()).json['others']] == [colleague]
    assert client.patch(f'/api/elearning/live-sessions/{colleague}', headers=_auth('outsider'),
                        json={'status': 'ended'}).status_code == 200
    now = [elearning_live._now()]
    monkeypatch.setattr(elearning_live, '_now', lambda: now[0])
    for _ in range(5):
        assert client.get(STATUS, headers=_auth()).json['others'] == []
        now[0] += 5 * 60
    assert colleague not in elearning_live._LIVE_CACHE and own in elearning_live._LIVE_CACHE
