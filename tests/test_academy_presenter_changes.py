"""A presenter's slide changes have a limit of their own per session, apart from the writes of their network."""
import pytest

from lecture_processor.services import elearning_live
from tests.test_academy_server_audit import ADMIN, LIBRARY, academy as academy_fixture, make_course

academy = academy_fixture

SCHOOL = {'X-Forwarded-For': '198.51.100.44'}
PRESENTER = {**ADMIN, **SCHOOL}


@pytest.fixture(autouse=True)
def fresh_live_memory():
    elearning_live.reset_memory()
    yield
    elearning_live.reset_memory()


def _presenting(client):
    course = make_course(client, headers=PRESENTER)
    code = client.post(f"{LIBRARY}/{course['id']}/live-sessions", headers=PRESENTER, json={}).json['session']['code']
    # The beamer asks for the room's state all the time; that is where the server checks who presents.
    assert client.get(f'/api/elearning/live-sessions/{code}/presenter-state', headers=PRESENTER).status_code == 200
    return course, f'/api/elearning/live-sessions/{code}'


def test_slide_changes_go_on_while_the_network_has_used_up_its_writes(academy):
    client = academy.client
    _course, session = _presenting(client)
    # Somebody else on the school network sends changes without being allowed to present.
    refused = [client.patch(session, headers=SCHOOL, json={'currentSlideIndex': 1}).status_code for _ in range(200)]
    assert set(refused) == {403, 429} and refused[-1] == 429
    # Other writes of the network keep their limit; the presenter's slide changes have their own.
    assert client.post(LIBRARY, headers=PRESENTER, json={'title': 'Nieuw'}).status_code == 429
    for slide in (1, 2, 1, 2):
        changed = client.patch(session, headers=PRESENTER, json={'currentSlideIndex': slide})
        assert changed.status_code == 200 and changed.json['session']['currentSlideIndex'] == slide


def test_a_session_takes_a_fast_clicker_and_then_asks_to_wait(academy, monkeypatch):
    client = academy.client
    monkeypatch.setattr(elearning_live, 'PRESENTER_CHANGES_PER_MINUTE', 30)
    _course, session = _presenting(client)
    statuses = [client.patch(session, headers=PRESENTER, json={'currentSlideIndex': 1 + n % 2}).status_code for n in range(31)]
    assert statuses[:30] == [200] * 30
    assert statuses[30] == 429
    waiting = client.patch(session, headers=PRESENTER, json={'currentSlideIndex': 1})
    assert waiting.status_code == 429 and int(waiting.headers['Retry-After']) > 0
    # The network's other writes were not used by the presenter.
    assert client.post(LIBRARY, headers=PRESENTER, json={'title': 'Nieuw'}).status_code == 201
