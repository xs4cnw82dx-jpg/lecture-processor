"""Deleting a course goes through a trash that keeps everything and lets nobody in."""
import pytest

from lecture_processor.services import academy_trash, elearning_live, elearning_service as service
from tests.test_academy_server_audit import ADMIN, LIBRARY, PEER_BLOCKS, academy, make_course, who  # noqa: F401

AUTHOR = who('author')
# Each scenario also runs with every transaction run twice, as Firestore does after a conflict.
pytestmark = pytest.mark.parametrize('academy', ['single', 'retried'], indirect=True)


@pytest.fixture(autouse=True)
def no_cached_sessions():
    elearning_live._LIVE_CACHE.clear()
    yield
    elearning_live._LIVE_CACHE.clear()


def _trash(course):
    return f"/api/academy/courses/{course['id']}/trash"


def _listed(client, headers=ADMIN):
    data = client.get(LIBRARY, headers=headers).json
    return [c['id'] for c in data['expeditions']], [c['id'] for c in data.get('trash', [])]


def test_a_course_in_the_trash_keeps_its_results_and_closes_every_way_in(academy):  # noqa: F811
    client, store = academy.client, academy.store
    course = make_course(client, enabled=True, collectResponses=True)
    eid, token = course['id'], course['share']['token']
    public = '/api/elearning/public/' + token
    version = client.get(public).json['expedition']['shareOptions']['collectionVersion']
    assert client.post(public + '/responses', json={
        'sessionId': 'learner_one', 'consent': True, 'collectionVersion': version, 'answers': {'mf1': 'myth'},
    }).status_code == 200
    live = client.post(f'{LIBRARY}/{eid}/live-sessions', headers=ADMIN, json={}).json['session']['code']
    assert client.get(f'/api/elearning/public/live/{live}?sid=lrn_12345678').json['status'] == 'lobby'

    assert client.post(_trash(course), headers=ADMIN, json={}).status_code == 200
    assert _listed(client) == ([], [eid])
    assert len(store.list('elearning_responses', 'expedition_id', eid)) == 1
    # The learner link, the editor, the report, presenting and sharing are all closed.
    for response in (
        client.get(public),
        client.post(public + '/responses', json={'sessionId': 'learner_two', 'consent': True, 'collectionVersion': version}),
        client.get(f'{LIBRARY}/{eid}', headers=ADMIN),
        client.get(f'{LIBRARY}/{eid}/responses', headers=ADMIN),
        client.post(f'{LIBRARY}/{eid}/lease', headers=ADMIN, json={}),
        client.post(f'{LIBRARY}/{eid}/live-sessions', headers=ADMIN, json={}),
        client.post(f'{LIBRARY}/{eid}/duplicate', headers=ADMIN, json={}),
        client.post(f'{LIBRARY}/{eid}/sharing', headers=ADMIN, json={'action': 'update_public', 'enabled': True}),
        client.get(f'/api/academy/courses/{eid}/workspace', headers=ADMIN),
        client.post(f'/api/academy/courses/{eid}/title', headers=ADMIN, json={'title': 'Anders'}),
        client.put(f'/api/academy/expeditions/{eid}/folder', headers=ADMIN, json={'folderId': ''}),
    ):
        assert response.status_code == 404, response.request.path
    # Phones that were in the session see its closing screen.
    assert client.get(f'/api/elearning/public/live/{live}?sid=lrn_12345678').json['status'] == 'ended'
    assert eid not in [item['course'] for item in client.get('/api/academy/navigation', headers=ADMIN).json['items']]

    assert client.delete(_trash(course), headers=ADMIN).status_code == 200
    assert _listed(client) == ([eid], [])
    assert client.get(f'{LIBRARY}/{eid}/responses', headers=ADMIN).status_code == 200
    assert client.get(public).status_code == 200  # Undone at once, so the learner link is open again.


def test_a_later_restore_leaves_the_learner_link_closed(academy, monkeypatch):  # noqa: F811
    client = academy.client
    course = make_course(client, enabled=True)
    public = '/api/elearning/public/' + course['share']['token']
    assert client.post(_trash(course), headers=ADMIN, json={}).status_code == 200
    now = service.now()
    monkeypatch.setattr(service, 'now', lambda: now + academy_trash.UNDO_SECONDS + 1)
    assert client.delete(_trash(course), headers=ADMIN).status_code == 200
    assert client.get(public).status_code == 410
    assert client.get(f"{LIBRARY}/{course['id']}", headers=ADMIN).status_code == 200


def test_only_the_owner_moves_restores_or_erases_and_erasing_needs_the_trash_first(academy):  # noqa: F811
    client, store = academy.client, academy.store
    course = make_course(client, enabled=True, collectResponses=True)
    eid = course['id']
    assert client.post(f'{LIBRARY}/{eid}/sharing', headers=ADMIN,
                       json={'action': 'add_member', 'email': 'author@example.test', 'role': 'edit'}).status_code == 200
    for headers in (AUTHOR, who('stranger')):
        assert client.post(_trash(course), headers=headers, json={}).status_code in (403, 404)
    assert client.post(_trash(course), json={}).status_code == 401
    direct = client.delete(f'{LIBRARY}/{eid}', headers=ADMIN)
    assert direct.status_code == 409
    assert store.get('elearning_expeditions/' + eid)

    assert client.get(_trash(course), headers=ADMIN).status_code == 404  # Nothing to erase yet.
    assert client.post(_trash(course), headers=ADMIN, json={}).status_code == 200
    for headers in (AUTHOR, who('stranger')):
        assert client.delete(_trash(course), headers=headers).status_code in (403, 404)
        assert client.get(_trash(course), headers=headers).status_code == 404
        assert client.delete(f'{LIBRARY}/{eid}', headers=headers).status_code in (403, 404)
    assert _listed(client, AUTHOR) == ([], [])
    assert client.get(_trash(course), headers=ADMIN).json == {'results': 0, 'files': 0}
    assert client.delete(f'{LIBRARY}/{eid}', headers=ADMIN).status_code == 200
    assert store.get('elearning_expeditions/' + eid) is None
    assert _listed(client) == ([], [])


def test_a_course_is_erased_after_thirty_days_when_its_owner_opens_the_library(academy, monkeypatch):  # noqa: F811
    client, store = academy.client, academy.store
    courses = [make_course(client), make_course(client)]
    for course in courses:
        assert client.post(_trash(course), headers=ADMIN, json={}).status_code == 200
    now = service.now()
    monkeypatch.setattr(service, 'now', lambda: now + academy_trash.TRASH_DAYS * 86400 - 60)
    assert len(_listed(client)[1]) == 2
    assert {c['daysLeft'] for c in client.get(LIBRARY, headers=ADMIN).json['trash']} == {1}
    monkeypatch.setattr(service, 'now', lambda: now + academy_trash.TRASH_DAYS * 86400 + 60)
    # The library answers at once and erases one course at a time in the background.
    assert len(_listed(client)[1]) == 2
    academy_trash.wait_for_erasing()
    assert len(_listed(client)[1]) == 1
    academy_trash.wait_for_erasing()
    assert len(_listed(client)[1]) == 0
    assert not [c for c in courses if store.get('elearning_expeditions/' + c['id'])]


@pytest.mark.parametrize('erase_request', ['old-page', 'current-page', 'expired'])
@pytest.mark.parametrize('retrash', [False, True], ids=['restored', 'trashed-again'])
def test_restoring_a_course_supersedes_an_erase_that_has_not_closed_it(academy, monkeypatch, erase_request, retrash):  # noqa: F811
    client, store = academy.client, academy.store
    course = make_course(client)
    eid = course['id']
    stamp = service.now()
    monkeypatch.setattr(service, 'now', lambda: stamp)
    assert client.post(_trash(course), headers=ADMIN, json={}).status_code == 200
    erase_options = {'json': {'trashedAt': stamp}} if erase_request == 'current-page' else {}
    store.put('elearning_responses/test-result', {'expedition_id': eid})
    stamp += (academy_trash.TRASH_DAYS + 1) * 86400

    # Another tab wins the race after the original trash entry was selected, before the erase transaction.
    original = academy_trash.elearning_storage.delete_expedition
    def restore_before_close(*args, **kwargs):
        assert client.delete(_trash(course), headers=ADMIN).status_code == 200
        if retrash:
            assert client.post(_trash(course), headers=ADMIN, json={}).status_code == 200
        return original(*args, **kwargs)

    monkeypatch.setattr(academy_trash.elearning_storage, 'delete_expedition', restore_before_close)
    if erase_request == 'expired':
        assert client.get(LIBRARY, headers=ADMIN).status_code == 200
        academy_trash.wait_for_erasing()
    else:
        assert client.delete(f'{LIBRARY}/{eid}', headers=ADMIN, **erase_options).status_code == 409
    kept = store.get('elearning_expeditions/' + eid)
    assert kept and not kept.get('deleted')
    assert kept.get('trashedAt') == (stamp if retrash else None)
    assert store.get('elearning_responses/test-result')
