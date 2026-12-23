"""A new worker never confirms a presenter screen that is behind."""
from lecture_processor.services import elearning_live as live
from tests.test_elearning_live_presentation import _auth, _seed_presentation_course, _start


def _room(live_env):
    client, db = live_env
    _seed_presentation_course(db)
    code = _start(client)
    return client, code, f'/api/elearning/live-sessions/{code}', f'/api/elearning/public/live/{code}'


def test_new_worker_does_not_confirm_a_stale_projector_even_if_counts_match(live_env):
    client, _, room, _ = _room(live_env)
    url = room + '/presenter-state'
    first = client.get(url, headers=_auth())
    live.reset_memory()
    refreshed = client.get(url, headers={**_auth(), 'If-None-Match': first.headers['ETag']})
    assert refreshed.status_code == 200
    assert refreshed.json['courseVersion'] != first.json['courseVersion']
