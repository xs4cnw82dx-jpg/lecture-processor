"""Both live screens ask for changes without giving up the worker's write capacity."""
from concurrent.futures import ThreadPoolExecutor, TimeoutError
import threading

import pytest

from lecture_processor.services import elearning_live as live
from tests.test_elearning_live_presentation import _answer, _auth, _seed_presentation_course, _start
from tests.test_elearning_live_presentation import live_env as live_env_fixture

live_env = live_env_fixture
PHONE = 'sess_fast_phone1'
WAIT = {'Prefer': 'wait=2'}


def _room(live_env):
    client, db = live_env
    _seed_presentation_course(db)
    code = _start(client)
    return client, code, f'/api/elearning/live-sessions/{code}', f'/api/elearning/public/live/{code}'


def _follow(app, url, headers, previous, started):
    with app.test_client() as tab:
        started.set()
        return tab.get(url, headers={**headers, **WAIT, 'If-None-Match': previous.headers['ETag']})


def _watch(pool, client, url, headers):
    first = client.get(url, headers=headers)
    assert first.status_code == 200
    started = threading.Event()
    reply = pool.submit(_follow, client.application, url, headers, first, started)
    assert started.wait(1)
    # A conditional request stays open when nothing has changed.
    with pytest.raises(TimeoutError):
        reply.result(timeout=0.08)
    return reply


def test_vote_refreshes_stage_only_and_slide_change_refreshes_phone(live_env):
    client, code, room, public = _room(live_env)
    client.get(public, headers={'X-Xped-Participant': 'sess_second_voter'})
    with ThreadPoolExecutor(2) as pool:
        phone = _watch(pool, client, public, {'X-Xped-Participant': PHONE})
        stage = _watch(pool, client, room + '/presenter-state', _auth())
        assert _answer(client, code, 'sess_second_voter').status_code == 200
        assert stage.result(timeout=1).json['aggregates']['blk_mf']['counts'] == {'myth': 1}
        assert not phone.done()
        assert client.patch(room, headers=_auth(), json={'currentSlideIndex': 2}).status_code == 200
        next_slide = phone.result(timeout=1)
        assert next_slide.json['slideIndex'] == 2
        assert next_slide.json['myAnswers'] == {}
        assert 0 < float(next_slide.headers['X-Poll-After']) < 1


def test_live_wait_slots_leave_capacity_for_ordinary_requests(live_env):
    client, _, room, public = _room(live_env)
    with ThreadPoolExecutor(4) as pool:
        seats = [_watch(pool, client, public, {'X-Xped-Participant': PHONE}) for _ in range(2)]
        screens = [_watch(pool, client, room + '/presenter-state', _auth()) for _ in range(2)]
        # Additional listeners do not queue behind those already waiting.
        for url, headers in ((public, {'X-Xped-Participant': PHONE}), (room + '/presenter-state', _auth())):
            current = client.get(url, headers=headers)
            other = client.get(url, headers={**headers, **WAIT, 'If-None-Match': current.headers['ETag']})
            assert other.status_code == 304
            assert 0.1 <= float(other.headers['X-Poll-After']) <= 1
        assert not any(result.done() for result in seats + screens)
        assert client.patch(room, headers=_auth(), json={'status': 'ended'}).status_code == 200
        assert all(result.result(timeout=1).json['status'] == 'ended' for result in seats)
        assert all(result.result(timeout=1).json['session']['status'] == 'ended' for result in screens)


def test_quicker_pace_is_opt_in_for_joined_phones_and_scales_with_the_class(live_env):
    client, _, room, public = _room(live_env)
    assert client.get(public, headers=WAIT).headers['X-Poll-After'] == '2.0'
    headers = {'X-Xped-Participant': PHONE}
    first = client.get(public, headers={**headers, **WAIT})
    assert 0 < float(first.headers['X-Poll-After']) < 0.25
    assert client.get(public, headers=headers).headers['X-Poll-After'] == '2.0'
    for i in range(149):
        assert client.get(public, headers={'X-Xped-Participant': f'sess_crowd_{i:04d}'}).json['participantNum']
    # Preserve jitter headroom below the classroom's 12,000 reads/minute.
    busy = client.get(public, headers={**WAIT, **headers, 'If-None-Match': first.headers['ETag']})
    assert busy.status_code == 304
    period = float(busy.headers['X-Poll-After'])
    assert 150 * 60 / (period * .85) < 12000
    assert period < 2.5
    assert client.get(public, headers={**WAIT, 'X-Xped-Participant': 'sess_excess_01'}).json['full']
    assert client.get(room + '/presenter-state', headers=WAIT).status_code in (401, 403)


def test_unchanged_wait_times_out_and_returns_the_slot(live_env, monkeypatch):
    client, _, room, public = _room(live_env)
    monkeypatch.setattr(live, '_WAIT_SECONDS', 0.01)
    for url, headers in ((public, {'X-Xped-Participant': PHONE}), (room + '/presenter-state', _auth())):
        previous = client.get(url, headers=headers)
        for _ in range(3):
            response = client.get(url, headers={**WAIT, **headers, 'If-None-Match': previous.headers['ETag']})
            assert response.status_code == 304
            assert response.headers['ETag'] == previous.headers['ETag']
            assert response.headers['Preference-Applied'] == 'wait=2'


def test_new_worker_does_not_confirm_a_stale_projector_even_if_counts_match(live_env):
    client, _, room, _ = _room(live_env)
    url = room + '/presenter-state'
    first = client.get(url, headers=_auth())
    live.reset_memory()
    refreshed = client.get(url, headers={**_auth(), 'If-None-Match': first.headers['ETag']})
    assert refreshed.status_code == 200
    assert refreshed.json['courseVersion'] != first.json['courseVersion']


def test_cache_eviction_during_a_slide_change_does_not_close_the_room(live_env, monkeypatch):
    client, code, room, public = _room(live_env)
    _, db = live_env
    commit = db.atomic

    def evict_after_commit(*args, **kwargs):
        result = commit(*args, **kwargs)
        # The room leaves memory after the write commits but before the
        # in-flight request releases listeners on the old room.
        if db.get(f'{live.LIVE_COLLECTION}/{code}')['currentSlideIndex'] == 2:
            live.reset_memory()
        return result

    headers = {'X-Xped-Participant': PHONE}
    with ThreadPoolExecutor(2) as pool:
        phone = _watch(pool, client, public, headers)
        stage = _watch(pool, client, room + '/presenter-state', _auth())
        with monkeypatch.context() as patch:
            patch.setattr(db, 'atomic', evict_after_commit)
            assert client.patch(room, headers=_auth(), json={'currentSlideIndex': 2}).status_code == 200
        for reply, path, auth in [(phone, public, headers), (stage, room + '/presenter-state', _auth())]:
            held = reply.result(timeout=1)
            assert held.status_code == 304
            fresh = client.get(path, headers={**auth, 'If-None-Match': held.headers['ETag']})
            assert fresh.status_code == 200
            data = fresh.json
            assert (data['slideIndex'] if path == public else data['session']['currentSlideIndex']) == 2


def test_real_removal_closes_both_waiting_screens(live_env):
    client, code, room, public = _room(live_env)
    _, db = live_env
    with ThreadPoolExecutor(2) as pool:
        phone = _watch(pool, client, public, {'X-Xped-Participant': PHONE})
        stage = _watch(pool, client, room + '/presenter-state', _auth())
        db.delete(f'{live.LIVE_COLLECTION}/{code}')
        assert client.patch(room, headers=_auth(), json={'currentSlideIndex': 2}).status_code == 404
        assert phone.result(timeout=1).status_code == 404
        assert stage.result(timeout=1).status_code == 404


def test_waiting_presenter_is_not_woken_by_a_write_that_might_fail(live_env, monkeypatch):
    client, db = live_env
    _seed_presentation_course(db, collect=True)
    code = _start(client)
    client.get(f'/api/elearning/public/live/{code}', headers={'X-Xped-Participant': PHONE})
    entered, finish = threading.Event(), threading.Event()
    real = live._save_to_results

    def slow(*args, **kwargs):
        entered.set()
        assert finish.wait(2)
        return real(*args, **kwargs)

    def send():
        with client.application.test_client() as tab:
            return _answer(tab, code, PHONE, consent=True, collectionVersion='v1')

    monkeypatch.setattr(live, '_save_to_results', slow)
    with ThreadPoolExecutor(2) as pool:
        stage = _watch(pool, client, f'/api/elearning/live-sessions/{code}/presenter-state', _auth())
        outstanding = pool.submit(send)
        try:
            assert entered.wait(1)
            with pytest.raises(TimeoutError):
                stage.result(timeout=0.1)
        finally:
            finish.set()
        assert outstanding.result(timeout=1).json['stored']
        assert stage.result(timeout=1).json['answeredCount'] == 1


def test_read_pacing_is_shared_across_classes_and_recovers_after_a_burst(live_env, monkeypatch):
    from lecture_processor.services import academy_limits
    client, _, _, public = _room(live_env)
    _seed_presentation_course(live_env[1], eid='other')
    session = client.post('/api/elearning/expeditions/other/live-sessions', headers=_auth(), json={}).json['session']
    other = '/api/elearning/public/live/' + session['code']
    now = [12345.0]
    monkeypatch.setattr(academy_limits, '_clock', lambda: now[0])

    def delay(path, addr):
        response = client.get(path, headers={**WAIT, 'X-Xped-Participant': PHONE}, environ_base={'REMOTE_ADDR': addr})
        return float(response.headers['X-Poll-After'])

    assert delay(other, '192.0.2.1') < .25
    for _ in range(120):
        delay(public, '192.0.2.2')
    assert delay(other, '192.0.2.1') >= .9
    now[0] += 3
    assert delay(other, '192.0.2.1') < .25


def test_a_live_screen_frees_both_editor_waits_and_keeps_new_checks_short(live_env):
    client, _, room, _ = _room(live_env)
    url = '/api/elearning/expeditions/pres-course/revision'

    def follow(headers):
        return client.application.test_client().get(url, headers=headers).json

    def reader(index):
        headers = {**_auth(), 'X-Xped-Follow': 'read', 'X-Elearning-Session': 'tab-' + str(index)}
        return {**headers, 'X-Xped-Cursor': follow(headers)['cursor']}

    with ThreadPoolExecutor(3) as pool:
        tabs = [reader(index) for index in range(3)]
        waiting = [pool.submit(follow, tab) for tab in tabs[:2]]
        for result in waiting:
            with pytest.raises(TimeoutError):
                result.result(timeout=0.1)
        # A third editor is answered immediately, leaving room for ordinary work.
        assert pool.submit(follow, tabs[2]).result(timeout=1)['unchanged']
        assert client.get(room + '/presenter-state', headers={**_auth(), **WAIT}).status_code == 200
        assert all(result.result(timeout=1)['unchanged'] for result in waiting)
        for tab in tabs:
            assert pool.submit(follow, tab).result(timeout=1)['unchanged']
