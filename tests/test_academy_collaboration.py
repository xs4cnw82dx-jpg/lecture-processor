"""Course sharing and team grants use the Academy's actual authorization boundaries."""
from unittest.mock import Mock, patch

from google.auth.credentials import AnonymousCredentials
from google.cloud import firestore
from google.cloud.firestore_v1 import _helpers
from google.cloud.firestore_v1.types import (
    BatchGetDocumentsResponse, BeginTransactionResponse, CommitRequest, CommitResponse, Document, RunQueryResponse,
)
from lxml import html
import pytest

from lecture_processor.repositories.elearning_repo import ElearningStore
from lecture_processor.services import elearning_service as service
from scripts.academy_preview import academy_preview
from tests.support.strict_transactions import StrictTransactionStore

ADMIN = {'Authorization': 'Bearer academy-preview-token'}
EDITOR = {'Authorization': 'Bearer academy-preview-editor'}
TRANSLATOR = {'Authorization': 'Bearer academy-preview-translator'}


@pytest.fixture(params=['single', 'retried'])
def studio(request, tmp_path):
    """Every scenario also runs with each transaction run twice, as Firestore does after a conflict."""
    with academy_preview(tmp_path / 'synthetic.json', memory=True) as app:
        store = service._store(None) if request.param == 'single' else StrictTransactionStore(retry_once=True)
        with patch.object(service, '_store', return_value=store):
            client = app.test_client()
            response = client.post('/api/elearning/expeditions', headers=ADMIN, json={'title': 'Samen leren'})
            assert response.status_code == 201, response.json
            yield client, response.json['expedition']


def test_hub_enforces_course_roles_and_omits_management_markup_until_authorized(studio):
    client, course = studio
    eid = course['id']
    hub = f'/api/academy/courses/{eid}/workspace'
    assert b'xc-sharing-settings' not in client.get('/expedities/' + eid).data
    assert b'xc-team-table' not in client.get('/team').data
    assert client.get(hub).status_code == 403
    assert client.get(hub, headers=EDITOR).status_code == 403
    for role, email, headers in [('edit', 'editor@example.test', EDITOR), ('translate', 'translator@example.test', TRANSLATOR)]:
        result = client.post('/api/academy/team/invitations', headers=ADMIN, json={'role': role, 'email': email, 'courses': [eid]})
        assert result.status_code == 201, result.json
        workspace = client.get(hub, headers=headers).json
        fragment = html.fragment_fromstring(workspace['html'], create_parent=True)
        assert workspace['course']['role'] == role
        assert 'members' not in workspace['course']
        assert not any('blocks' in station for station in workspace['course']['modules'])
        if role == 'translate':
            assert 'share' not in workspace['course']
        assert not fragment.xpath('//*[@id="xc-sharing-settings" or @id="xc-pause"]')
        assert bool(fragment.xpath('//*[@id="xc-delen"]')) == (role == 'edit')
        assert client.get('/api/academy/team', headers=headers).status_code == 403
    assert client.get('/api/academy/team', headers=ADMIN).json['people'][1:]
    assert client.post('/api/academy/team/invitations', headers=EDITOR, json={'role': 'author', 'email': 'editor@example.test'}).status_code == 403


def test_team_invitations_are_atomic_across_selected_courses(studio):
    client, course = studio
    invite = {'role': 'author', 'email': 'editor@example.test', 'courses': [course['id'], 'missing']}
    assert client.post('/api/academy/team/invitations', headers=ADMIN, json=invite).status_code == 404
    assert client.get('/api/elearning/expeditions', headers=EDITOR).json['canCreate'] is False
    assert client.get('/api/academy/courses/' + course['id'] + '/workspace', headers=EDITOR).status_code == 403


def test_team_invitation_commits_only_membership_fields_for_100_large_courses(studio, monkeypatch):
    client, _ = studio
    email = 'editor@example.test'
    course_ids = [f'course-{index}' for index in range(100)]
    course = {'owner_uid': 'studio-owner', 'members': {'other@example.test': 'translate'},
              '_memberUndo': {service._digest(email): {'nonce': 'old', 'until': service.now() + 12, 'role': 'edit'}},
              'modules': [{'authorContent': 'x' * 150_000}]}
    # Use the actual SDK to encode the complete commit, with an in-process Firestore transport.
    db = firestore.Client(project='demo-academy', credentials=AnonymousCredentials())
    transport = Mock()
    monkeypatch.setattr(db, '_firestore_api_internal', transport)
    transport.begin_transaction.return_value = BeginTransactionResponse(transaction=b'invite')
    transport.commit.return_value = CommitResponse()

    def read_document(request, **_options):
        name, = request['documents']
        if name.rsplit('/', 2)[-2] != 'elearning_expeditions':
            return iter([BatchGetDocumentsResponse(missing=name)])
        fields = request['mask'].field_paths if request['mask'] is not None else course.keys()
        assert 'modules' not in fields
        snapshot = Document(name=name, fields=_helpers.encode_dict({k: course[k] for k in fields if k in course}))
        return iter([BatchGetDocumentsResponse(found=snapshot)])

    transport.batch_get_documents.side_effect = read_document
    monkeypatch.setattr(service, '_store', lambda _runtime: ElearningStore(db))
    response = client.post('/api/academy/team/invitations', headers=ADMIN, json={
        'role': 'author', 'email': email, 'courses': course_ids,
    })
    assert response.status_code == 201, response.json
    transport.commit.assert_called_once()
    commit = CommitRequest(**transport.commit.call_args.kwargs['request'])
    assert len(CommitRequest.serialize(commit)) < 100_000
    course_writes = [write for write in commit.writes if '/elearning_expeditions/' in write.update.name]
    assert {write.update.name.rsplit('/', 1)[-1] for write in course_writes} == set(course_ids)
    assert len(commit.writes) == len(course_ids) + 1  # The same commit grants author status.
    for write in course_writes:
        assert set(write.update_mask.field_paths) == {'members', 'member_emails', 'updated_at', '_memberUndo'}
        assert '_memberUndo' not in write.update.fields  # Deleted by its field mask.
        members = write.update.fields['members'].map_value.fields
        assert {key: value.string_value for key, value in members.items()} == {
            email: 'edit', 'other@example.test': 'translate',
        }


def test_revoke_and_restore_recheck_access_and_expiry_and_rotation_checks_current_title(studio, monkeypatch):
    client, course = studio
    eid = course['id']
    sharing = f'/api/elearning/expeditions/{eid}/sharing'
    def post(action, headers=ADMIN, **kwargs):
        return client.post(sharing, headers=headers, json={'action': action, **kwargs})
    assert post('update_public', rotateToken=True, confirmTitle='Old title').status_code == 409
    assert post('update_public', rotateToken=True, confirmTitle='Samen leren').json['share']['token'] != course['share']['token']
    assert post('add_member', email='editor@example.test', role='edit').status_code == 200
    undo = post('remove_member', email='editor@example.test').json['undo']
    assert post('restore_member', headers=EDITOR, email='editor@example.test', undo=undo).status_code == 403
    assert post('restore_member', email='unknown@example.test', undo=undo).status_code == 409
    assert post('restore_member', email='editor@example.test', undo=undo).status_code == 200
    assert post('restore_member', email='editor@example.test', undo=undo).status_code == 409

    grant = post('create_grant', role='translate', targetLanguage='de', label='Vertaler').json['grant']
    raw_token = grant['urlPath'].rsplit('/', 1)[-1]
    def exchange():
        return client.post('/api/elearning/grant-session', json={'token': raw_token})
    assert exchange().status_code == 200
    assert client.get(sharing, headers=ADMIN).json['grants'][0]['lastOpenedAt'] > 0
    undo = post('revoke_grant', grantId=grant['id']).json['undo']
    assert exchange().status_code == 404
    assert post('restore_grant', grantId=grant['id'], undo=undo).status_code == 200
    assert exchange().status_code == 200
    undo = post('revoke_grant', grantId=grant['id']).json['undo']
    future = service.now() + 30
    monkeypatch.setattr(service, 'now', lambda: future)
    assert post('restore_grant', grantId=grant['id'], undo=undo).status_code == 409
    assert exchange().status_code == 404


def test_undo_is_scoped_to_the_member_and_retries_do_not_extend_its_deadline(studio, monkeypatch):
    client, course = studio
    eid = course['id']
    sharing = f'/api/elearning/expeditions/{eid}/sharing'
    def change(action, email, **data):
        return client.post(sharing, headers=ADMIN, json={'action': action, 'email': email, **data})

    first, second = 'first@example.test', 'second@example.test'
    for email in (first, second):
        assert change('add_member', email, role='edit').status_code == 200
    timestamp = service.now()
    monkeypatch.setattr(service, 'now', lambda: timestamp)
    first_undo = change('remove_member', first).json['undo']
    second_undo = change('remove_member', second).json['undo']
    timestamp += 8
    assert change('remove_member', first).json['undo'] == first_undo
    assert change('restore_member', second, undo=second_undo).status_code == 200
    assert change('restore_member', first, undo=first_undo).status_code == 200
    first_undo = change('remove_member', first).json['undo']
    second_undo = change('remove_member', second).json['undo']
    assert client.post('/api/academy/team/invitations', headers=ADMIN, json={
        'role': 'translate', 'email': second, 'courses': [eid],
    }).status_code == 201
    assert change('restore_member', second, undo=second_undo).status_code == 409
    timestamp += 8
    assert change('remove_member', first).json['undo'] == first_undo
    timestamp += 5
    assert change('restore_member', first, undo=first_undo).status_code == 409


def test_optional_translation_date_is_shared_with_the_assigned_translator(studio):
    client, course = studio
    eid = course['id']
    path = f'/api/academy/courses/{eid}'
    client.post('/api/academy/team/invitations', headers=ADMIN,
                json={'role': 'translate', 'email': 'translator@example.test', 'courses': [eid]})
    def set_date(value, headers=ADMIN, language='de'):
        return client.post(path + '/translation-date', headers=headers, json={'language': language, 'date': value})
    assert set_date('2026-11-35').status_code == 400
    assert set_date('2026-12-02', language='nl').status_code == 400
    assert set_date('2026-12-02', TRANSLATOR).status_code == 403
    assert set_date('2026-12-02').get_json() == {'dueDate': '2026-12-02'}
    assert client.get(path + '/workspace', headers=TRANSLATOR).json['dueDate'] == '2026-12-02'
    assert client.get('/api/academy/overview', headers=TRANSLATOR).json['courses'][0]['dueDate'] == '2026-12-02'
    assert set_date(None).json == {'dueDate': None}
    assert client.get(path + '/workspace', headers=ADMIN).json['dueDate'] is None


def test_rename_and_cover_endpoints_enforce_editor_access_and_persist(studio):
    client, course = studio
    eid = course['id']
    path = f'/api/academy/courses/{eid}'
    client.post('/api/academy/team/invitations', headers=ADMIN,
                json={'role': 'translate', 'email': 'translator@example.test', 'courses': [eid]})

    assert client.post(path + '/title', headers=ADMIN, json={'title': '   '}).status_code == 400
    assert client.post(path + '/title', headers=EDITOR, json={'title': 'Nieuwe routetitel'}).status_code == 403
    assert client.post(path + '/cover', json={'cover': {'kind': 'none'}}).status_code == 401
    assert client.post('/api/academy/team/invitations', headers=ADMIN,
                       json={'role': 'edit', 'email': 'editor@example.test', 'courses': [eid]}).status_code == 201
    assert client.post(path + '/title', headers=TRANSLATOR, json={'title': 'Hernoemd'}).status_code == 403
    renamed = client.post(path + '/title', headers=EDITOR, json={'title': 'Nieuwe routetitel'})
    assert renamed.status_code == 200
    assert renamed.get_json() == {'title': 'Nieuwe routetitel'}
    assert client.get(path + '/workspace', headers=ADMIN).json['course']['title'] == 'Nieuwe routetitel'

    assert client.post(path + '/cover', headers=TRANSLATOR, json={'cover': {'kind': 'none'}}).status_code == 403
    cover_payload = {'kind': 'xped', 'staticPath': '/static/images/xped/academy-together.webp'}
    updated = client.post(path + '/cover', headers=EDITOR, json={'cover': cover_payload})
    assert updated.status_code == 200
    assert updated.get_json()['cover']['kind'] == 'xped'
    assert updated.get_json()['cover']['staticPath'] == cover_payload['staticPath']
    assert client.get(path + '/workspace', headers=ADMIN).json['cover']['staticPath'] == cover_payload['staticPath']

    cleared = client.post(path + '/cover', headers=ADMIN, json={'cover': {'kind': 'none'}})
    assert cleared.status_code == 200
    assert cleared.get_json()['cover']['kind'] == 'none'


def test_quick_edits_respect_leases_revisions_and_independent_learner_headings(studio):
    client, course = studio
    eid = course['id']
    api = f'/api/elearning/expeditions/{eid}'
    hub = f'/api/academy/courses/{eid}'
    session = {**ADMIN, 'X-Elearning-Session': 'builder'}
    store = service._store(None)
    path = 'elearning_expeditions/' + eid
    original_title = course['title']
    start = course['startPage']
    long_translation = 'Ü' * 240
    start['title']['de'] = long_translation
    store.update_fields(path, {'startPage': start})
    assert client.post(api + '/sharing', headers=ADMIN, json={'action': 'update_public', 'enabled': True}).status_code == 200
    lease = client.post(api + '/lease', headers=session, json={'action': 'acquire'}).json
    rename = {'title': 'Nieuwe titel', 'previousTitle': original_title}
    no_cover = {'cover': {'kind': 'none'}}
    assert client.post(hub + '/title', headers=ADMIN, json=rename).status_code == 409
    assert client.post(hub + '/cover', headers=ADMIN, json=no_cover).status_code == 409
    assert store.get(path)['revision'] == lease['revision']
    assert client.post(api + '/lease', headers=session, json={'action': 'release'}).status_code == 200

    assert client.post(hub + '/title', headers=ADMIN, json=rename).status_code == 200
    assert client.post(hub + '/title', headers=ADMIN, json=rename).status_code == 200
    after = store.get(path)
    assert after['revision'] == lease['revision'] + 1
    assert after['publicRevisionWeeks'][-1]['revision'] == after['revision']
    assert after['localizedTitle']['nl'] == after['title'] == rename['title']
    assert after['startPage']['title']['nl'] == after['title']
    assert after['startPage']['title']['de'] == long_translation
    assert after['startPage']['title']['_review'] == {'de': True}
    assert client.post(hub + '/title', headers=ADMIN, json={**rename, 'title': 'Oude tab'}).status_code == 409
    current = client.post(api + '/lease', headers=session, json={'action': 'acquire'}).json
    stale = {**course, 'base_revision': lease['revision'], 'lease_token': current['lease_token']}
    assert client.put(api, headers=session, json=stale).status_code == 409
    assert client.post(api + '/lease', headers=session, json={'action': 'release'}).status_code == 200
    after['startPage']['title']['nl'] = 'Losse kop voor deelnemers'
    store.update_fields(path, {'startPage': after['startPage']})
    assert client.post(hub + '/title', headers=ADMIN, json={'title': 'Interne titel'}).status_code == 200
    assert store.get(path)['startPage'] == after['startPage']


def test_only_ready_images_from_the_same_course_can_be_attached_as_a_cover(studio):
    client, course = studio
    eid = course['id']
    api = f'/api/academy/courses/{eid}'
    store = service._store(None)
    other = client.post('/api/elearning/expeditions', headers=ADMIN, json={'title': 'Andere cursus'}).json['expedition']
    initial = client.get(api + '/workspace', headers=ADMIN).json['cover']

    def use(cover, **kwargs):
        return client.post(api + '/cover', headers=ADMIN, json={'cover': cover, **kwargs})

    for invalid in [None, {}, {'kind': 'asset'}, {'kind': 'other'}, {'kind': 'xped', 'staticPath': 'broken'},
                    {'kind': 'xped', 'staticPath': '/static/images/xped/absent-file.png'}]:
        assert use(invalid).status_code == 400
    assert client.post(api + '/title', headers=ADMIN, json={'title': ['title']}).status_code == 400
    assert use({'kind': 'asset', 'assetId': 'not_available'}).status_code == 409
    for aid, overrides, expected_status in [
        ('private_image', {'expedition_id': other['id']}, 409), ('course_audio', {'kind': 'audio'}, 400),
        ('pending_image', {'ready': False}, 409), ('removed_image', {'removing': True}, 409),
    ]:
        store.put('elearning_assets/' + aid, {'expedition_id': eid, 'kind': 'image', **overrides})
        assert use({'kind': 'asset', 'assetId': aid}).status_code == expected_status
    assert client.get(api + '/workspace', headers=ADMIN).json['cover'] == initial

    store.put('elearning_assets/own_image', {'expedition_id': eid, 'kind': 'image', 'ready': True,
                                             'pending_session': 'upload-tab', 'attach_until': 150})
    uploaded = {'kind': 'asset', 'assetId': 'own_image'}
    assert use(uploaded, previousCover=initial).status_code == 200
    assert use(uploaded, previousCover=initial).status_code == 200
    assert store.get('elearning_assets/own_image') == {'expedition_id': eid, 'kind': 'image', 'ready': True}
    assert client.get(api + '/workspace', headers=ADMIN).json['cover']['assetId'] == 'own_image'
    assert use({'kind': 'none'}, previousCover=initial).status_code == 409
    assert store.get('elearning_expeditions/' + eid)['revision'] == course['revision'] + 1


def test_station_estimate_endpoint_validates_and_persists(studio):
    client, course = studio
    eid = course['id']
    mid = course['modules'][0]['id']
    url = f'/api/academy/courses/{eid}/stations/{mid}/estimate'
    assert client.post(url, headers=EDITOR, json={'estimatedMinutes': 8}).status_code == 403
    assert client.post(url, headers=ADMIN, json={'estimatedMinutes': 0}).status_code == 400
    assert client.post(url, headers=ADMIN, json={'estimatedMinutes': 121}).status_code == 400
    assert client.post(url, headers=ADMIN, json={'estimatedMinutes': True}).status_code == 400
    assert client.post(f'/api/academy/courses/{eid}/stations/missing/estimate', headers=ADMIN, json={'estimatedMinutes': 7}).status_code == 404
    res = client.post(url, headers=ADMIN, json={'estimatedMinutes': 12})
    assert res.status_code == 200
    assert res.get_json() == {'moduleId': mid, 'estimatedMinutes': 12}
    assert service._store(None).get('elearning_expeditions/' + eid)['modules'][0]['estimatedMinutes'] == 12


def test_team_member_update_and_delete_for_admin(studio):
    client, course = studio
    eid = course['id']
    assert client.post('/api/academy/team/invitations', headers=ADMIN, json={
        'role': 'translate', 'email': 'translator@example.test', 'courses': [eid],
    }).status_code == 201

    assert client.post('/api/academy/team/member/update', headers=EDITOR, json={
        'email': 'translator@example.test', 'name': 'Denied',
    }).status_code == 403

    updated = client.post('/api/academy/team/member/update', headers=ADMIN, json={
        'email': 'translator@example.test',
        'name': 'Lena Vertaler',
        'avatarTone': 'blue',
        'avatarInitials': 'LV',
        'role': 'edit',
        'courses': [eid],
    })
    assert updated.status_code == 200, updated.json
    team_after = client.get('/api/academy/team', headers=ADMIN).json['people']
    person = next(p for p in team_after if p['email'] == 'translator@example.test')
    assert person['name'] == 'Lena Vertaler'
    assert person['avatarTone'] == 'blue'
    assert person['avatarInitials'] == 'LV'
    assert person['courses'][0]['role'] == 'edit'

    admin_email = next(p['email'] for p in team_after if p.get('admin'))
    assert client.post('/api/academy/team/member/delete', headers=ADMIN, json={'email': admin_email}).status_code == 400
    assert client.post('/api/academy/team/member/delete', headers=ADMIN, json={'email': 'translator@example.test'}).status_code == 200
    remaining = [p['email'] for p in client.get('/api/academy/team', headers=ADMIN).json['people']]
    assert 'translator@example.test' not in remaining
    assert client.get(f'/api/academy/courses/{eid}/workspace', headers=TRANSLATOR).status_code == 403


def test_team_preassign_name_snapshot_and_inline_role_switch_preserves_profile(studio):
    client, course = studio
    eid = course['id']
    invited = client.post('/api/academy/team/invitations', headers=ADMIN, json={
        'role': 'edit',
        'email': 'preassigned@example.test',
        'name': 'Dr. Sofie',
        'courses': [eid],
        'includeSnapshot': True,
    })
    assert invited.status_code == 201, invited.json
    person = next(p for p in invited.json['people'] if p['email'] == 'preassigned@example.test')
    assert person['name'] == 'Dr. Sofie'
    assert person['courses'][0]['role'] == 'edit'
    assert not person.get('active')

    # Set custom avatar tone & initials, then do a role-only inline switch (no profile fields).
    profile_save = client.post('/api/academy/team/member/update', headers=ADMIN, json={
        'email': 'preassigned@example.test',
        'name': 'Dr. Sofie',
        'avatarTone': 'coral',
        'avatarInitials': 'DS',
    })
    assert profile_save.status_code == 200, profile_save.json

    role_only = client.post('/api/academy/team/member/update', headers=ADMIN, json={
        'email': 'preassigned@example.test',
        'role': 'author',
        'courses': [eid],
    })
    assert role_only.status_code == 200, role_only.json
    updated = next(p for p in role_only.json['people'] if p['email'] == 'preassigned@example.test')
    assert updated['author'] is True
    assert updated['name'] == 'Dr. Sofie'
    assert updated['avatarTone'] == 'coral'
    assert updated['avatarInitials'] == 'DS'

    # Non-admins cannot view team or mutate/delete team members.
    assert client.post('/api/academy/team/member/delete', headers=EDITOR, json={'email': 'preassigned@example.test'}).status_code == 403
    deleted = client.post('/api/academy/team/member/delete', headers=ADMIN, json={'email': 'preassigned@example.test'})
    assert deleted.status_code == 200
    assert all(p['email'] != 'preassigned@example.test' for p in deleted.json['people'])


def test_team_updates_cannot_restore_access_or_a_profile_for_an_account_being_removed(studio):
    client, course = studio
    email = 'leaving@example.test'
    store = service._store(None)
    store.put(service.academy_removal_key(email), {'uid': 'leaving-uid'})
    for body in (
        {'email': email, 'role': 'edit', 'courses': [course['id']]},
        {'email': email, 'role': 'author'},
        {'email': email, 'name': 'Vertrekkend lid'},
    ):
        refused = client.post('/api/academy/team/member/update', headers=ADMIN, json=body)
        assert refused.status_code == 409, body
    saved = store.get('elearning_expeditions/' + course['id'])
    assert email not in (saved.get('members') or {})
    assert store.get(service._author_key(email)) is None
    assert store.get(service.academy_member_profile_key(email)) is None


def test_a_named_invitation_keeps_the_avatar_already_chosen_for_that_person(studio):
    client, course = studio
    email = 'returning@example.test'
    assert client.post('/api/academy/team/member/update', headers=ADMIN, json={
        'email': email, 'name': 'Eerste naam', 'avatarTone': 'coral', 'avatarInitials': 'EN',
    }).status_code == 200
    invited = client.post('/api/academy/team/invitations', headers=ADMIN, json={
        'role': 'edit', 'email': email, 'name': 'Nieuwe naam', 'courses': [course['id']], 'includeSnapshot': True,
    })
    assert invited.status_code == 201, invited.json
    person = next(p for p in invited.json['people'] if p['email'] == email)
    assert (person['name'], person['avatarTone'], person['avatarInitials']) == ('Nieuwe naam', 'coral', 'EN')

    newcomer = client.post('/api/academy/team/invitations', headers=ADMIN, json={
        'role': 'edit', 'email': 'new@example.test', 'name': 'Nieuw lid', 'courses': [course['id']], 'includeSnapshot': True,
    })
    person = next(p for p in newcomer.json['people'] if p['email'] == 'new@example.test')
    assert person['name'] == 'Nieuw lid' and person['avatarTone'] == 'mint'
    assert not person.get('avatarInitials')


@pytest.mark.parametrize('endpoint, body', [
    ('/api/academy/team/member/delete', {}),
    ('/api/academy/team/member/update', {'role': 'translate'}),
])
def test_team_access_change_includes_trashed_courses(studio, endpoint, body):
    client, active = studio
    email = 'editor@example.test'
    library = '/api/elearning/expeditions'
    retired = client.post(library, headers=ADMIN, json={'title': 'Afgeronde route'}).json['expedition']
    assert client.post('/api/academy/team/invitations', headers=ADMIN, json={
        'email': email, 'role': 'author', 'courses': [active['id'], retired['id']],
    }).status_code == 201
    trash = f"/api/academy/courses/{retired['id']}/trash"
    assert client.post(trash, headers=ADMIN).status_code == 200

    data = {'email': email, **body}
    if body:
        data['courses'] = [active['id']]
    change = client.post(endpoint, headers=ADMIN, json=data)
    assert change.status_code == 200, change.json
    assert client.get(library, headers=EDITOR).json['canCreate'] is False
    assert client.delete(trash, headers=ADMIN).status_code == 200
    remaining = {row['id']: row['role'] for row in client.get(library, headers=EDITOR).json['expeditions']}
    assert remaining == ({active['id']: 'translate'} if body else {})


@pytest.mark.parametrize('endpoint', ['/api/academy/team/member/delete', '/api/academy/team/member/update'])
def test_team_access_change_cancels_only_its_members_pending_undo(studio, monkeypatch, endpoint):
    client, course = studio
    stamp = service.now()
    monkeypatch.setattr(service, 'now', lambda: stamp)
    email, colleague = 'editor@example.test', 'colleague@example.test'
    library = '/api/elearning/expeditions'
    kept = client.post(library, headers=ADMIN, json={'title': 'Actieve route'}).json['expedition']
    sharing = f"{library}/{course['id']}/sharing"
    undo = {}
    for member in (email, colleague):
        assert client.post(sharing, headers=ADMIN, json={'action': 'add_member', 'email': member, 'role': 'edit'}).status_code == 200
        undo[member] = client.post(sharing, headers=ADMIN, json={'action': 'remove_member', 'email': member}).json['undo']
    # This course now has no members, but the owner's undo window is still open.
    trash = f"/api/academy/courses/{course['id']}/trash"
    assert client.post(trash, headers=ADMIN).status_code == 200
    data = {'email': email}
    if endpoint.endswith('update'):
        data.update(role='translate', courses=[kept['id']])
    assert client.post(endpoint, headers=ADMIN, json=data).status_code == 200
    assert client.delete(trash, headers=ADMIN).status_code == 200
    for member, status in ((email, 409), (colleague, 200)):
        result = client.post(sharing, headers=ADMIN, json={'action': 'restore_member', 'email': member, 'undo': undo[member]})
        assert result.status_code == status


def test_team_changes_only_apply_to_the_admins_courses_and_never_grant_into_trash(studio):
    client, course = studio
    email = 'editor@example.test'
    library, team = '/api/elearning/expeditions', '/api/academy/team'
    assert client.post(team + '/invitations', headers=ADMIN, json={'role': 'author', 'email': 'translator@example.test'}).status_code == 201
    other = client.post(library, headers=TRANSLATOR, json={'title': 'Andere auteur'}).json['expedition']
    other_sharing = f"{library}/{other['id']}/sharing"
    assert client.post(other_sharing, headers=TRANSLATOR, json={'action': 'add_member', 'email': email, 'role': 'edit'}).status_code == 200
    assert client.post(team + '/invitations', headers=ADMIN, json={'role': 'author', 'email': email}).status_code == 201

    assert client.post(f"/api/academy/courses/{course['id']}/trash", headers=ADMIN).status_code == 200
    for course_id, status in ((course['id'], 404), (other['id'], 403)):
        result = client.post(team + '/member/update', headers=ADMIN, json={'email': email, 'role': 'translate', 'courses': [course_id]})
        assert result.status_code == status
    assert client.get(library, headers=EDITOR).json['canCreate'] is True
    assert client.post(team + '/member/delete', headers=ADMIN, json={'email': email}).status_code == 200
    assert client.get(other_sharing, headers=TRANSLATOR).json['members'] == [{'email': email, 'role': 'edit'}]


@pytest.mark.parametrize('endpoint, body', [
    ('/api/academy/team/member/delete', {}),
    ('/api/academy/team/member/update', {'role': 'translate'}),
])
def test_member_changes_include_a_course_the_member_joined_while_the_request_ran(studio, monkeypatch, endpoint, body):
    client, course = studio
    email = 'busy@example.test'
    other = client.post('/api/elearning/expeditions', headers=ADMIN, json={'title': 'Tweede route'}).json['expedition']
    assert client.post('/api/academy/team/invitations', headers=ADMIN, json={
        'role': 'edit', 'email': email, 'courses': [course['id']],
    }).status_code == 201
    store = service._store(None)
    original = store.atomic

    def join_first(operation):
        # Another admin tab adds the member to a second course just before this change commits.
        monkeypatch.setattr(store, 'atomic', original)
        store.update_fields('elearning_expeditions/' + other['id'], {'members': {email: 'edit'}, 'member_emails': [email]})
        return original(operation)

    monkeypatch.setattr(store, 'atomic', join_first)
    payload = {'email': email, **body}
    if body.get('role'):
        payload['courses'] = [course['id']]
    assert client.post(endpoint, headers=ADMIN, json=payload).status_code == 200
    expected = {} if endpoint.endswith('delete') else {email: 'translate'}
    assert store.get('elearning_expeditions/' + course['id']).get('members') == expected
    assert email not in (store.get('elearning_expeditions/' + other['id']).get('members') or {})


def test_member_removal_finds_the_courses_inside_its_firestore_transaction(studio, monkeypatch):
    client, _ = studio
    email = 'leaving@example.test'
    root = 'projects/demo-academy/databases/(default)/documents/elearning_expeditions/'
    courses = {
        'course-a': {'id': 'course-a', 'owner_uid': 'studio-owner', 'members': {email: 'edit', 'stay@example.test': 'edit'}},
        'course-b': {'id': 'course-b', 'owner_uid': 'studio-owner', 'members': {email: 'translate'}},
    }
    db = firestore.Client(project='demo-academy', credentials=AnonymousCredentials())
    transport = Mock()
    monkeypatch.setattr(db, '_firestore_api_internal', transport)
    transport.begin_transaction.return_value = BeginTransactionResponse(transaction=b'remove')
    transport.commit.return_value = CommitResponse()

    def run_query(request, **_options):
        # The course lookup must belong to the same transaction as the membership writes.
        assert request['transaction'] == b'remove'
        return iter([RunQueryResponse(document=Document(name=root + cid, fields=_helpers.encode_dict(row)))
                     for cid, row in courses.items()])

    def read_document(request, **_options):
        name, = request['documents']
        cid = name.rsplit('/', 1)[-1]
        if name.startswith(root) and cid in courses:
            return iter([BatchGetDocumentsResponse(found=Document(name=name, fields=_helpers.encode_dict(courses[cid])))])
        return iter([BatchGetDocumentsResponse(missing=name)])

    transport.run_query.side_effect = run_query
    transport.batch_get_documents.side_effect = read_document
    monkeypatch.setattr(service, '_store', lambda _runtime: ElearningStore(db))
    monkeypatch.setattr('lecture_processor.blueprints.academy_collaboration._team_snapshot', lambda *_: ([], [], True))
    response = client.post('/api/academy/team/member/delete', headers=ADMIN, json={'email': email})
    assert response.status_code == 200, response.json
    transport.run_query.assert_called_once()
    transport.commit.assert_called_once()
    commit = CommitRequest(**transport.commit.call_args.kwargs['request'])
    members = {write.update.name.rsplit('/', 1)[-1]: {k: v.string_value for k, v in write.update.fields['members'].map_value.fields.items()}
               for write in commit.writes if write.update.name.startswith(root)}
    assert members == {'course-a': {'stay@example.test': 'edit'}, 'course-b': {}}
    deleted = {write.delete.rsplit('/', 2)[-2] for write in commit.writes if write.delete}
    assert deleted == {'academy_authors', 'academy_member_profiles'}


def test_a_course_has_a_kind_and_can_be_archived_without_closing_anything(studio):
    client, course = studio
    path = f'/api/academy/courses/{course["id"]}'
    client.post('/api/academy/team/invitations', headers=ADMIN, json={'role': 'edit', 'email': 'editor@example.test', 'courses': [course['id']]})

    def listed():
        return next(row for row in client.get('/api/elearning/expeditions', headers=ADMIN).json['expeditions'] if row['id'] == course['id'])

    assert listed()['deliveryMode'] == 'elearning' and not listed().get('archived')
    assert client.post(path + '/kind', headers=EDITOR, json={'deliveryMode': 'presentation'}).json == {'deliveryMode': 'presentation'}
    assert listed()['deliveryMode'] == 'presentation'
    assert client.post(path + '/kind', headers=ADMIN, json={'deliveryMode': 'webinar'}).status_code == 400
    assert client.post(path + '/kind', headers=TRANSLATOR, json={'deliveryMode': 'hybrid'}).status_code == 403

    link = client.post(f'/api/elearning/expeditions/{course["id"]}/sharing', headers=ADMIN, json={'action': 'update_public', 'enabled': True}).json['share']['token']
    assert client.post(path + '/archive', headers=EDITOR, json={'archived': True}).status_code == 403
    assert client.post(path + '/archive', headers=ADMIN, json={'archived': 'ja'}).status_code == 400
    assert client.post(path + '/archive', headers=ADMIN, json={'archived': True}).json == {'archived': True}
    assert listed()['archived'] and client.get('/api/elearning/public/' + link).status_code == 200
    assert client.post(path + '/archive', headers=ADMIN, json={'archived': False}).json == {'archived': False}
    assert not listed().get('archived')
