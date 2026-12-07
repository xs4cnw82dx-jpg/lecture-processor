"""Regression tests for the Academy server audit: transactions, roles, learner data and caching."""
import csv
import io
import json
import time
from datetime import datetime
from types import SimpleNamespace
from zoneinfo import ZoneInfo

import pytest

from lecture_processor import academy as academy_app
from lecture_processor.domains.elearning import model
from lecture_processor.repositories import elearning_repo
from lecture_processor.services import elearning_service as service, elearning_storage
from scripts.academy_preview import academy_preview
from tests.support.book_cloud_sync import PrivateStorage
from tests.support.strict_transactions import StrictTransactionStore

LIBRARY = '/api/elearning/expeditions'
AMSTERDAM = ZoneInfo('Europe/Amsterdam')


def who(uid, session='tab-1'):
    return {'Authorization': 'Bearer ' + uid, 'X-Elearning-Session': session}


ADMIN = who('studio-owner')


@pytest.fixture()
def academy(request, tmp_path, monkeypatch):
    """The isolated Academy. Parametrize it with 'retried' to run every transaction twice, as Firestore may."""
    service.clear_public_caches()
    request.addfinalizer(service.clear_public_caches)
    with academy_preview(tmp_path / 'synthetic-academy.json') as app:
        store = StrictTransactionStore(retry_once=getattr(request, 'param', '') == 'retried')
        monkeypatch.setattr(service, '_store', lambda _runtime: store)
        storage = PrivateStorage()
        monkeypatch.setattr(service.book_storage, 'request',
                            lambda method, path, data=None, **_options: storage.request(method, path, data))

        def verify(token, **_options):
            return {'uid': token, 'email': token + '@example.test', 'email_verified': True, 'auth_time': time.time()}

        monkeypatch.setattr(academy_app.auth, 'verify_id_token', verify)
        yield SimpleNamespace(client=app.test_client(), store=store, storage=storage,
                              runtime=app.extensions['lecture_processor']['runtime'])


def _step(step_id, title, blocks=()):
    return {'id': step_id, 'title': {'nl': title}, 'blocks': list(blocks)}


PEER_BLOCKS = [
    {'id': 'mf1', 'type': 'myth_fact', 'data': {'statement': {'nl': 'Pijn is altijd schade.'}, 'correctAnswer': 'myth'},
     'settings': {'showPeerResults': True}},
    {'id': 'wc1', 'type': 'wordcloud', 'data': {'question': {'nl': 'Welke woorden?'}, 'maxWords': 3},
     'settings': {'showPeerResults': True}},
]


def make_course(client, headers=ADMIN, **sharing):
    payload = {
        'title': 'Pijn begrijpen', 'defaultLanguage': 'nl', 'enabledLanguages': ['nl', 'de'],
        'modules': [{'id': 'mod_a', 'title': {'nl': 'Station A'}, 'domain': 'bio', 'estimatedMinutes': 5,
                     'visibleToLearners': True, 'steps': [_step('s1', 'Vraag', PEER_BLOCKS), _step('s2', 'Uitleg')]}],
    }
    created = client.post(LIBRARY, json=payload, headers=headers)
    assert created.status_code == 201, created.json
    course = created.json['expedition']
    if sharing:
        shared = client.post(f"{LIBRARY}/{course['id']}/sharing", headers=headers,
                             json={'action': 'update_public', **sharing})
        assert shared.status_code == 200, shared.json
        course['share'] = shared.json['share']
    return course


def publish(client, headers=ADMIN):
    return make_course(client, headers, enabled=True, collectResponses=True, showPeerResults=True,
                       allowStepComments=True)


def submit(client, token, **body):
    options = client.get('/api/elearning/public/' + token).json['expedition']['shareOptions']
    return client.post(f'/api/elearning/public/{token}/responses',
                       json={'consent': True, 'collectionVersion': options['collectionVersion'], **body})


def store_edit(store, course_id, change):
    """Edit a stored course the way every Studio save does: with a new revision."""
    path = 'elearning_expeditions/' + course_id
    course = store.get(path)
    change(course)
    course['revision'] = course.get('revision', 1) + 1
    store.put(path, course)


# Bug 1 ----------------------------------------------------------------------

def test_default_folders_are_seeded_with_every_read_before_the_first_write(academy):
    first = academy.client.post('/api/academy/folders/ensure-defaults', headers=ADMIN)
    assert first.status_code == 200, first.json
    assert {folder['id'] for folder in first.json['created']} == {'track-wij-teams', 'track-bedrijven-fysiek'}
    again = academy.client.post('/api/academy/folders/ensure-defaults', headers=ADMIN)
    assert again.json['created'] == [] and len(again.json['folders']) == 2


# Bug 2 ----------------------------------------------------------------------

def test_a_translator_member_cannot_rewrite_the_course_source_language(academy):
    client, store = academy.client, academy.store
    course = make_course(client)
    sharing = f"{LIBRARY}/{course['id']}/sharing"
    assert client.post(sharing, headers=ADMIN, json={
        'action': 'add_member', 'email': 'linguist@example.test', 'role': 'translate'}).status_code == 200
    translator = who('linguist')
    path = 'elearning_expeditions/' + course['id']
    before = store.get(path)
    endpoint = f"{LIBRARY}/{course['id']}/translations"
    for body in ({'targetLanguage': 'nl', 'textUpdates': {'mod.mod_a.title': 'Herschreven bron'}},
                 {'targetLanguage': 'nl', 'mediaUpdates': {'startPage.heroMedia': {'kind': 'none'}}}):
        assert client.post(endpoint, json=body, headers=translator).status_code == 403
    imported = client.post(endpoint + '/import?target=nl', headers=translator,
                           json={'csv': 'field_key,target_nl\nmod.mod_a.title,Herschreven bron\n'})
    assert imported.status_code == 403
    assert store.get(path) == before
    german = client.post(endpoint, json={'targetLanguage': 'de', 'textUpdates': {'mod.mod_a.title': 'Station A'}},
                         headers=translator)
    assert german.status_code == 200, german.json
    saved = store.get(path)['modules'][0]['title']
    assert saved['nl'] == 'Station A' and saved['de'] == 'Station A'


# Bug 3 ----------------------------------------------------------------------

@pytest.mark.parametrize('endpoint, body, status', [
    ('/api/academy/team/member/update', {'role': 'edit', 'name': 'Teruggekeerd lid'}, 200),
    ('/api/academy/team/invitations', {'role': 'edit', 'name': 'Teruggekeerd lid'}, 201),
])
def test_recovering_an_interrupted_removal_reads_everything_before_writing(academy, monkeypatch, endpoint, body, status):
    client, store = academy.client, academy.store
    course = make_course(client)
    email = 'returning@example.test'
    # Firebase removed the identity, but the deletion acknowledgment was lost.
    store.put(service.academy_removal_key(email), {'uid': 'removed-uid'})
    store.put('account_deletions/removed-uid', {'status': 'auth_delete_pending'})
    monkeypatch.setattr(academy.runtime, 'academy_identity_removed', lambda uid: uid == 'removed-uid')
    response = client.post(endpoint, headers=ADMIN, json={'email': email, 'courses': [course['id']], **body})
    assert response.status_code == status, response.json
    assert store.get(service.academy_removal_key(email)) is None
    assert store.get('account_deletions/removed-uid') == {'status': 'deleted'}
    assert store.get('elearning_expeditions/' + course['id'])['members'] == {email: 'edit'}
    assert store.get(service.academy_member_profile_key(email))['name'] == 'Teruggekeerd lid'


# Bug 4 ----------------------------------------------------------------------

def test_reviewer_comment_times_stay_within_the_learner_session(academy):
    client, store = academy.client, academy.store
    course = publish(client)
    token = course['share']['token']
    before = int(time.time())
    comments = [{'stepId': 's1', 'comment': 'Te lang', 'createdAt': 2 ** 70},
                {'stepId': 's2', 'comment': 'Helder', 'createdAt': -5}]
    assert submit(client, token, sessionId='reviewer_session', stepComments=comments).status_code == 200
    row = next(value for key, value in store.data.items() if key.endswith('__reviewer_session'))
    stamps = [note['createdAt'] for note in row['stepComments']]
    assert all(int(row['started_at']) <= stamp <= int(time.time()) and stamp >= before - 1 for stamp in stamps)
    # Sending the same comment again, as every later sync does, keeps its first time.
    key = next(key for key in store.data if key.endswith('__reviewer_session'))
    store.data[key]['started_at'] -= 600
    store.data[key]['stepComments'][0]['createdAt'] -= 300
    kept = store.data[key]['stepComments'][0]['createdAt']
    assert submit(client, token, sessionId='reviewer_session', stepComments=comments).status_code == 200
    assert store.data[key]['stepComments'][0]['createdAt'] == kept


# Bug 5 ----------------------------------------------------------------------

def _raw_create(client, module_patch=None, block=None):
    module = {'id': 'mod_n', 'title': {'nl': 'Station'}, 'estimatedMinutes': 5,
              'steps': [{'id': 'st_n', 'title': {'nl': 'Stap'}, 'blocks': [block] if block else []}]}
    module.update(module_patch or {})
    body = json.dumps({'title': 'Grenzen', 'modules': [module]})  # Python writes Infinity for inf.
    return client.post(LIBRARY, data=body, content_type='application/json', headers=ADMIN)


@pytest.mark.parametrize('module_patch, block', [
    ({'estimatedMinutes': float('inf')}, None),
    (None, {'id': 'b_s', 'type': 'scale', 'data': {'min': float('-inf'), 'max': 5}}),
    (None, {'id': 'b_w', 'type': 'wordcloud', 'data': {'maxWords': float('inf')}}),
    (None, {'id': 'b_m', 'type': 'mini_plan', 'data': {'maxSelect': float('inf')}}),
    (None, {'id': 'b_b', 'type': 'balance_scale', 'data': {'factors': [{'id': 'f1', 'label': {'nl': 'Werk'},
                                                                         'weight': float('inf')}]}}),
])
def test_infinite_authored_numbers_are_request_errors(academy, module_patch, block):
    response = _raw_create(academy.client, module_patch, block)
    assert response.status_code == 400
    assert response.json['error'] == 'Use finite numbers in course settings.'


def test_numbers_too_large_for_a_position_fall_back_instead_of_failing(academy):
    huge = int('9' * 400)
    created = _raw_create(academy.client, block={'id': 'img1', 'type': 'image', 'data': {
        'focalX': huge, 'posX': huge, 'media': {'kind': 'xped', 'staticPath': '/static/images/xped/gesprek.png'}}})
    assert created.status_code == 201, created.json


def test_an_infinite_video_start_is_ignored_like_other_invalid_times(academy):
    block = {'id': 'b_v', 'type': 'video', 'data': {'url': 'https://youtu.be/dQw4w9WgXcQ', 'startSeconds': float('inf'),
                                                     'endSeconds': '9' * 5000}}
    response = _raw_create(academy.client, None, block)
    assert response.status_code == 201, response.json
    data = response.json['expedition']['modules'][0]['steps'][0]['blocks'][0]['data']
    assert data['startSeconds'] is None and data['endSeconds'] is None


def test_malformed_translation_media_and_oversized_csv_cells_are_request_errors(academy):
    client = academy.client
    course = make_course(client)
    endpoint = f"{LIBRARY}/{course['id']}/translations"
    for media in (['not', 'a', 'reference'], 42):
        response = client.post(endpoint, headers=ADMIN, json={'targetLanguage': 'de', 'mediaUpdates': {'startPage.heroMedia': media}})
        assert response.status_code == 400 and response.json['error'] == 'Choose a valid media item.'
    huge = 'x' * (csv.field_size_limit() + 10)
    response = client.post(endpoint + '/import?target=de', headers=ADMIN,
                           json={'csv': f'field_key,target_de\nmod.mod_a.title,{huge}\n'})
    assert response.status_code == 400
    assert response.json['error'].startswith('This CSV file could not be read.')


# Bug 8 ----------------------------------------------------------------------

def test_the_historical_dutch_pause_default_shows_each_learner_their_own_language(academy):
    client, store = academy.client, academy.store
    course = make_course(client, enabled=True)
    assert client.get(f"{LIBRARY}/{course['id']}/sharing", headers=ADMIN).json['share']['pausedMessage'] == ''
    token = course['share']['token']
    store_edit(store, course['id'], lambda c: c['share'].update(enabled=False, pausedMessage=service.LEGACY_PAUSED_MESSAGE))
    api = client.get('/api/elearning/public/' + token)
    assert api.status_code == 410 and api.json['error_code'] == 'link_paused'
    page = client.get('/start/' + token, headers={'Accept-Language': 'de-DE,de;q=0.9'})
    assert page.status_code == 410
    text = page.get_data(as_text=True)
    assert 'Versuchen Sie es später erneut' in text and service.LEGACY_PAUSED_MESSAGE not in text
    store_edit(store, course['id'], lambda c: c['share'].update(pausedMessage='Terug na de kerstvakantie.'))
    custom = client.get('/api/elearning/public/' + token)
    assert custom.json == {'error': 'Terug na de kerstvakantie.', 'error_code': 'author_message'}


# Bug 9 ----------------------------------------------------------------------

def test_report_and_dashboard_count_the_same_amsterdam_calendar_day(academy):
    client, store = academy.client, academy.store
    course = publish(client)
    assert submit(client, course['share']['token'], sessionId='night_session', visitedStepIds=['s1']).status_code == 200
    row = next(value for key, value in store.data.items() if key.endswith('__night_session'))
    # 00:30 in Amsterdam is still the previous day in UTC.
    row['started_at'] = datetime(2026, 10, 20, 0, 30, tzinfo=AMSTERDAM).timestamp()
    period = '?from=2026-10-20&to=2026-10-20'
    report = client.get(f"{LIBRARY}/{course['id']}/responses{period}", headers=ADMIN).json
    dashboard = client.get('/api/academy/overview' + period, headers=ADMIN).json
    assert report['summary']['totalSessions'] == dashboard['current']['sessions'] == 1
    earlier = client.get(f"{LIBRARY}/{course['id']}/responses?from=2026-10-19&to=2026-10-19", headers=ADMIN).json
    assert earlier['summary']['totalSessions'] == 0


# Bug 10 ---------------------------------------------------------------------

def test_result_downloads_include_the_day_and_reviewer_comments_but_no_session(academy):
    from openpyxl import load_workbook

    client, store = academy.client, academy.store
    course = publish(client)
    token = course['share']['token']
    assert submit(client, token, sessionId='commented_session', visitedStepIds=['s1'], stepComments=[
        {'stepId': 's1', 'comment': '=HYPERLINK("https://example.invalid")', 'createdAt': int(time.time())},
    ]).status_code == 200
    row = next(value for key, value in store.data.items() if key.endswith('__commented_session'))
    row['started_at'] = datetime(2026, 7, 1, 9, 15, tzinfo=AMSTERDAM).timestamp()
    row['updated_at'] = datetime(2026, 7, 1, 9, 40, tzinfo=AMSTERDAM).timestamp()
    export = f"{LIBRARY}/{course['id']}/responses/export"
    text = client.get(export + '.csv', headers=ADMIN).data.decode('utf-8-sig')
    record, = csv.DictReader(io.StringIO(text), delimiter=';')
    assert record['Datum'] == '2026-07-01' and 'commented_session' not in text and '09:15' not in text
    book = load_workbook(io.BytesIO(client.get(export + '.xlsx', headers=ADMIN).data))
    notes = list(book['Opmerkingen'].values)
    assert notes[0] == ('Station', 'Stap', 'Opmerking', 'Groep', 'Taal', 'Datum')
    assert notes[1][:5] == ('Station A', 'Vraag', '=HYPERLINK("https://example.invalid")', 'Zonder groep', 'NL')
    assert book['Opmerkingen'].cell(row=2, column=3).data_type == 's'


# Bug 11 ---------------------------------------------------------------------

def test_academy_invite_links_only_translate_even_when_stored_as_editor(academy):
    client, store = academy.client, academy.store
    course = publish(client)
    sharing = f"{LIBRARY}/{course['id']}/sharing"
    refused = client.post(sharing, headers=ADMIN, json={'action': 'create_grant', 'role': 'edit', 'targetLanguage': 'de'})
    assert refused.status_code == 400
    created = client.post(sharing, headers=ADMIN, json={'action': 'create_grant', 'role': 'translate', 'targetLanguage': 'de'})
    assert created.status_code == 201
    grant_id = created.json['grant']['id']
    # A link created before this rule still carries the edit role.
    grant = store.get('elearning_grants/' + grant_id)
    store.put('elearning_grants/' + grant_id, {**grant, 'role': 'edit'})
    session = client.post('/api/elearning/grant-session', json={'token': grant['token']})
    assert session.json['role'] == 'translate'
    link = {'X-Elearning-Access': session.json['accessToken']}
    assert client.get(f"{LIBRARY}/{course['id']}", headers=link).json['expedition']['role'] == 'translate'
    for path in ('/responses', '/responses/export.csv', '/outline-results'):
        assert client.get(f"{LIBRARY}/{course['id']}{path}", headers=link).status_code == 403
    # A link for the course's own language could never save anything, so none is made.
    source_link = client.post(sharing, headers=ADMIN, json={'action': 'create_grant', 'role': 'translate', 'targetLanguage': 'nl'})
    assert source_link.status_code == 400
    assert client.get(sharing, headers=ADMIN).json['grants'][0]['role'] == 'translate'


# P1 -------------------------------------------------------------------------

def test_media_is_cached_by_its_immutable_id_and_revalidated_without_storage(academy):
    client, store, storage = academy.client, academy.store, academy.storage
    course = make_course(client, enabled=True)
    store.put('elearning_assets/ast_cover', {'id': 'ast_cover', 'expedition_id': course['id'], 'path': 'media/cover.webp',
                                             'filename': 'foto van buiten.webp',
                                             'size': 3, 'content_type': 'image/webp', 'ready': True})
    storage.data['media/cover.webp'] = b'img'
    store_edit(store, course['id'], lambda c: c['startPage'].update(heroMedia={'kind': 'asset', 'assetId': 'ast_cover'}))
    # Learners may keep published media; author media is checked again on every use, so it
    # does not outlive a sign-out or a removed collaborator on the same computer.
    for url, headers, cache in (
        (f"/api/elearning/public/{course['share']['token']}/assets/ast_cover", {}, 'private, max-age=31536000, immutable'),
        (f"{LIBRARY}/{course['id']}/assets/ast_cover", ADMIN, 'private, no-cache'),
    ):
        first = client.get(url, headers=headers)
        assert first.status_code == 200 and first.data == b'img'
        assert first.headers['Cache-Control'] == cache
        assert first.headers['ETag'] == '"ast_cover"'
        reads = len(storage.calls)
        budget = dict(store.data)
        again = client.get(url, headers={**headers, 'If-None-Match': first.headers['ETag']})
        assert again.status_code == 304 and again.data == b''
        assert again.headers['Cache-Control'] == cache
        # The editor reads the file name from whichever response its cache answers with.
        named = "inline; filename*=UTF-8''foto%20van%20buiten.webp" if headers else None
        for answer in (first, again, client.head(url, headers=headers)):
            assert answer.headers.get('Content-Disposition') == named
        assert len(storage.calls) == reads and store.data == budget
        part = client.get(url, headers={**headers, 'Range': 'bytes=0-1'})
        assert part.status_code == 206 and part.data == b'im' and part.headers['Cache-Control'] == cache
    missing = client.get(f"/api/elearning/public/{course['share']['token']}/assets/ast_other")
    assert missing.status_code == 404 and missing.headers['Cache-Control'] == 'private, no-store'


# P2 / P12 ---------------------------------------------------------------------

def test_learner_requests_reuse_the_public_course_but_follow_sharing_changes_at_once(academy, monkeypatch):
    client, store = academy.client, academy.store
    course = publish(client)
    token = course['share']['token']
    sanitized = []
    original = model.sanitize_public_expedition
    monkeypatch.setattr(model, 'sanitize_public_expedition', lambda exp: sanitized.append(1) or original(exp))
    full_reads = []
    get = store.get

    def tracked(path, *, fields=None):
        if path == 'elearning_expeditions/' + course['id'] and fields is None:
            full_reads.append(path)
        return get(path, fields=fields)
    monkeypatch.setattr(store, 'get', tracked)

    public = '/api/elearning/public/' + token
    for _ in range(3):
        assert client.get(public).status_code == 200
    for session in ('learner_one_x', 'learner_two_x'):
        assert submit(client, token, sessionId=session, answers={'mf1': 'myth', 'wc1': ['rust']},
                      peerDisclosureTypes={'mf1': 'myth_fact', 'wc1': 'wordcloud'}).status_code == 200
    lists = []
    listing = store.list
    monkeypatch.setattr(store, 'list', lambda *a, **kw: lists.append(a[0]) or listing(*a, **kw))
    assert client.get(public + '/aggregates/mf1').json['aggregate']['counts'] == {'myth': 2}
    assert client.get(public + '/aggregates/wc1').json['aggregate']['words'] == [{'word': 'rust', 'count': 2}]
    assert lists.count('elearning_responses') == 1  # One scan answers every peer question.
    assert len(sanitized) == 2 and len(full_reads) == 2  # One learner copy and one sanitized course.

    sharing = f"{LIBRARY}/{course['id']}/sharing"
    assert client.post(sharing, headers=ADMIN, json={'action': 'update_public', 'enabled': False}).status_code == 200
    assert client.get(public).status_code == 410
    paused = client.post(f'/api/elearning/public/{token}/responses', json={'sessionId': 'learner_three', 'consent': True})
    assert paused.status_code == 410
    assert client.post(sharing, headers=ADMIN, json={'action': 'update_public', 'enabled': True}).status_code == 200
    assert client.get(public).status_code == 200
    rotated = client.post(sharing, headers=ADMIN, json={'action': 'update_public', 'rotateToken': True,
                                                         'confirmTitle': 'Pijn begrijpen'})
    assert rotated.status_code == 200
    assert client.get(public).status_code == 404
    assert client.get('/api/elearning/public/' + rotated.json['share']['token']).status_code == 200
    assert client.post(f"/api/academy/courses/{course['id']}/trash", headers=ADMIN, json={}).status_code == 200
    assert client.get('/api/elearning/public/' + rotated.json['share']['token']).status_code == 404
    assert client.delete(f"{LIBRARY}/{course['id']}", headers=ADMIN).status_code == 200
    assert client.get('/api/elearning/public/' + rotated.json['share']['token']).status_code == 404


# P3 / P6 ----------------------------------------------------------------------

def test_leases_and_folder_moves_change_only_their_own_fields(academy, monkeypatch):
    client, store = academy.client, academy.store
    course = make_course(client)
    path = 'elearning_expeditions/' + course['id']
    full_writes = []
    put = store.put
    monkeypatch.setattr(store, 'put', lambda key, value: full_writes.append(key) or put(key, value))
    endpoint = f"{LIBRARY}/{course['id']}/lease"
    granted = client.post(endpoint, headers=ADMIN, json={})
    assert granted.json['granted'] is True
    assert store.get(path)['lease']['user_id'] == 'studio-owner'
    assert client.post(endpoint, headers=ADMIN, json={'action': 'release'}).json['released'] is True
    assert store.get(path)['lease'] == {}
    folder = client.post('/api/academy/folders', headers=ADMIN, json={'name': 'Winter'}).json['id']
    move = f"/api/academy/expeditions/{course['id']}/folder"
    assert client.put(move, headers=ADMIN, json={'folderId': folder}).status_code == 200
    assert store.get(path)['folder_id'] == folder
    assert client.put(move, headers=ADMIN, json={'folderId': ''}).status_code == 200
    assert 'folder_id' not in store.get(path)
    assert path not in full_writes


# P5 ---------------------------------------------------------------------------

def test_document_size_check_skips_encoding_only_when_a_safe_bound_fits(monkeypatch):
    course = {'title': 'x' * 2000, 'modules': [{'id': f'm{i}', 'steps': [[1, 2], {'a': None}]} for i in range(200)]}
    exact = elearning_repo.Document.pb(elearning_repo.Document(
        fields=elearning_repo._helpers.encode_dict(elearning_repo.encode(course)))).ByteSize()
    assert elearning_repo._upper_size_bound(elearning_repo.encode(course)) >= exact
    encode_dict = elearning_repo._helpers.encode_dict
    with monkeypatch.context() as scope:
        scope.setattr(elearning_repo._helpers, 'encode_dict', lambda _value: pytest.fail('small documents need no encoding'))
        assert elearning_repo.document_fields(course)
    # Small integers take more bytes in protobuf than in JSON; this stays a 413.
    zeros = {'values': [0] * 300_000}
    assert len(json.dumps(zeros)) < elearning_repo.DOCUMENT_LIMIT
    with pytest.raises(model.ElearningError) as refused:
        elearning_repo.document_fields(zeros)
    assert refused.value.status == 413
    assert encode_dict is elearning_repo._helpers.encode_dict


# P7 ---------------------------------------------------------------------------

def test_deleting_a_course_removes_its_rows_in_batches(academy, monkeypatch):
    client, store = academy.client, academy.store
    course = publish(client)
    for index in range(150):
        store.put(f"elearning_responses/{course['id']}__s{index}", {'expedition_id': course['id']})
    batches = []
    delete_many = store.delete_many
    monkeypatch.setattr(store, 'delete_many', lambda paths: batches.append(len(paths)) or delete_many(paths))
    monkeypatch.setattr(store, 'delete', lambda path: pytest.fail('rows are deleted in batches') if 'responses' in path
                        else store.data.pop(path, None))
    elearning_storage.delete_expedition(store, course['id'], 'studio-owner')
    assert sorted(batches) == [1, 50, 100]  # The share link, then two pages of responses.
    assert not [key for key in store.data if key.startswith('elearning_responses/')]


# P8 ---------------------------------------------------------------------------

def test_a_classroom_behind_one_address_is_limited_per_learner(academy):
    client = academy.client
    course = publish(client)
    token = course['share']['token']
    version = client.get('/api/elearning/public/' + token).json['expedition']['shareOptions']['collectionVersion']
    url = f'/api/elearning/public/{token}/responses'

    def post(session):
        return client.post(url, json={'sessionId': session, 'consent': True, 'collectionVersion': version}).status_code

    assert {post(f'classroom_{n:03d}') for n in range(90)} == {200}
    same = [post('one_busy_learner') for _ in range(61)]
    assert set(same[:60]) == {200} and same[60] == 429


# P10 --------------------------------------------------------------------------

def test_academy_requests_check_only_the_deletion_marker(academy, monkeypatch):
    from lecture_processor.domains.account import lifecycle

    monkeypatch.setattr(lifecycle, 'get_user_account_state',
                        lambda *_a, **_kw: pytest.fail('The Academy never stores users/{uid}'))
    assert academy.client.get(LIBRARY, headers=ADMIN).status_code == 200
    marker = academy.runtime.db.collection.return_value.document.return_value.get.return_value
    monkeypatch.setattr(marker, 'exists', True)
    monkeypatch.setattr(marker, 'to_dict', lambda: {'status': 'transferring'})
    assert academy.client.get(LIBRARY, headers=ADMIN).status_code == 409
    # A database hiccup is not a deletion: the author is asked to try again.
    document = academy.runtime.db.collection.return_value.document.return_value
    monkeypatch.setattr(document.get, 'side_effect', RuntimeError('unavailable'))
    hiccup = academy.client.get(LIBRARY, headers=ADMIN)
    assert hiccup.status_code == 503 and 'try again' in hiccup.json['error']


# P11 --------------------------------------------------------------------------

def test_reports_query_their_period_and_count_totals_in_the_index(academy, monkeypatch):
    client, store = academy.client, academy.store
    course = publish(client)
    for session in ('recent_one', 'recent_two', 'older_one'):
        assert submit(client, course['share']['token'], sessionId=session).status_code == 200
    older = next(value for key, value in store.data.items() if key.endswith('__older_one'))
    older['started_at'] = time.time() - 40 * 86400
    # Record scans the service starts itself, not those inside the store's own query helpers.
    scans, inside = [], []
    listing = store.list
    monkeypatch.setattr(store, 'list', lambda *a, **kw: (inside or scans.append(a[0])) and None or listing(*a, **kw))
    for name in ('dashboard_sessions', 'count'):
        helper = getattr(store, name)

        def wrapped(*args, _helper=helper, **kwargs):
            inside.append(1)
            try:
                return _helper(*args, **kwargs)
            finally:
                inside.pop()
        monkeypatch.setattr(store, name, wrapped)
    report = client.get(f"{LIBRARY}/{course['id']}/responses?days=30", headers=ADMIN).json
    assert report['summary']['totalSessions'] == 2
    assert report['statisticsReset']['totalSessions'] == 3
    assert 'elearning_responses' not in scans
    total = client.get(f"{LIBRARY}/{course['id']}/outline-results?totalOnly=1", headers=ADMIN)
    assert total.json == {'totalSessions': 3} and 'elearning_responses' not in scans
    assert client.get(f"{LIBRARY}/{course['id']}/outline-results", headers=ADMIN).json['totalSessions'] == 3


# P13 --------------------------------------------------------------------------

def test_library_cards_come_from_stored_summaries_that_quick_edits_keep_current(academy, monkeypatch):
    client, store = academy.client, academy.store
    course = make_course(client)
    eid = course['id']
    base = f'/api/academy/courses/{eid}'
    assert client.post(base + '/title', headers=ADMIN, json={'title': 'Nieuwe titel'}).status_code == 200
    assert client.post(base + '/cover', headers=ADMIN, json={
        'cover': {'kind': 'xped', 'staticPath': '/static/images/xped/gesprek.png'}}).status_code == 200
    assert client.post(base + '/stations/mod_a/estimate', headers=ADMIN, json={'estimatedMinutes': 12}).status_code == 200
    translated = client.post(f'{LIBRARY}/{eid}/translations', headers=ADMIN,
                             json={'targetLanguage': 'de', 'textUpdates': {'mod.mod_a.title': 'Station A'}})
    assert translated.status_code == 200
    # A course written before summaries existed still appears, from its full document.
    legacy = make_course(client)
    store.update_fields('elearning_expeditions/' + legacy['id'], {}, remove=('_summary',))

    full_reads = []
    get = store.get

    def tracked(path, *, fields=None):
        if path.startswith('elearning_expeditions/') and fields is None:
            full_reads.append(path.rsplit('/', 1)[-1])
        return get(path, fields=fields)
    monkeypatch.setattr(store, 'get', tracked)
    fast = client.get(LIBRARY, headers=ADMIN).json
    overview = client.get('/api/academy/overview', headers=ADMIN).json
    navigation = client.get('/api/academy/navigation', headers=ADMIN).json
    # That full read happens once: the listing stores the missing card values without touching the course.
    assert full_reads == [legacy['id']]
    healed = store.data['elearning_expeditions/' + legacy['id']]
    assert healed['_summary']['revision'] == healed['revision'] and healed['updated_at'] == legacy['updated_at']

    monkeypatch.setattr(service, 'SUMMARY_BACKFILLS', 0)
    # Without any stored summary, every card is computed from the whole course and matches.
    for key in [key for key in store.data if key.startswith('elearning_expeditions/')]:
        store.data[key].pop('_summary', None)
    assert client.get(LIBRARY, headers=ADMIN).json == fast
    assert client.get('/api/academy/overview', headers=ADMIN).json == overview
    assert client.get('/api/academy/navigation', headers=ADMIN).json == navigation
    card = next(item for item in fast['expeditions'] if item['id'] == eid)
    assert card['title'] == 'Nieuwe titel' and card['languageCoverage']['de']['translated'] >= 1
    assert card['coverMedia'] == {'kind': 'xped', 'assetId': '', 'staticPath': '/static/images/xped/gesprek.png'}
    station = next(item for item in overview['courses'] if item['id'] == eid)
    assert station['estimate'] == 12


# Remaining audit items ---------------------------------------------------------

def test_one_network_cannot_start_an_endless_stream_of_learner_sessions(academy, monkeypatch):
    client, store = academy.client, academy.store
    token = publish(client)['share']['token']
    monkeypatch.setattr(service, 'NEW_SESSIONS_PER_ADDRESS', 3)
    started = [submit(client, token, sessionId=f'new_learner_{n}').status_code for n in range(5)]
    assert started == [200, 200, 200, 429, 429]
    assert sum('__new_learner_' in key for key in store.data) == 3
    # Learners who already started keep saving, and another network is not affected.
    assert submit(client, token, sessionId='new_learner_0', visitedStepIds=['s1']).status_code == 200
    options = client.get('/api/elearning/public/' + token).json['expedition']['shareOptions']
    body = {'sessionId': 'other_network_1', 'consent': True, 'collectionVersion': options['collectionVersion']}
    elsewhere = client.post(f'/api/elearning/public/{token}/responses', json=body, environ_base={'REMOTE_ADDR': '203.0.113.8'})
    assert elsewhere.status_code == 200


def test_an_unchanged_save_gets_a_short_answer_and_a_normalized_one_the_full_course(academy):
    client = academy.client
    course = make_course(client)
    url = f"{LIBRARY}/{course['id']}"
    lease = client.post(url + '/lease', headers=ADMIN, json={}).json['lease_token']

    def save(expedition, **extra):
        return client.put(url, headers=ADMIN, json={**expedition, 'lease_token': lease,
                                                    'base_revision': expedition['revision'], **extra})
    current = client.get(url, headers=ADMIN).json['expedition']
    current['modules'][0]['title']['nl'] = 'Station Nieuw'
    short = save(current, compactReply=True)
    assert short.status_code == 200 and short.json['unchanged'] is True and 'expedition' not in short.json
    stored = client.get(url, headers=ADMIN).json['expedition']
    assert stored['revision'] == short.json['revision'] and stored['updated_at'] == short.json['updatedAt']
    assert stored['modules'] == current['modules']
    # The server corrected this save, so the editor needs the stored course.
    stored['modules'][0]['estimatedMinutes'] = 5000
    corrected = save(stored, compactReply=True)
    assert corrected.json['expedition']['modules'][0]['estimatedMinutes'] == 120
    # An editor opened before this release never asks for the short answer.
    assert 'expedition' in save(corrected.json['expedition']).json


def test_only_one_excel_download_is_built_at_a_time(academy):
    client = academy.client
    course = publish(client)
    url = f"{LIBRARY}/{course['id']}/responses/export"
    assert service._excel_export.acquire(blocking=False)
    try:
        busy = client.get(url + '.xlsx', headers=ADMIN)
        assert busy.status_code == 429 and 'moment' in busy.json['error']
        assert client.get(url + '.csv', headers=ADMIN).status_code == 200
    finally:
        service._excel_export.release()
    for _ in range(2):
        assert client.get(url + '.xlsx', headers=ADMIN).status_code == 200


def test_switching_groups_on_the_dashboard_reuses_the_sessions_but_not_the_access(academy, monkeypatch):
    client, store = academy.client, academy.store
    course = publish(client)
    token = course['share']['token']
    for name, cohort in (('learner_one_a', 'noord'), ('learner_two_b', 'zuid')):
        assert submit(client, token, sessionId=name, cohort=cohort).status_code == 200
    reads = []
    sessions = store.dashboard_sessions
    monkeypatch.setattr(store, 'dashboard_sessions', lambda *a, **kw: reads.append(a[0]) or sessions(*a, **kw))
    total = lambda query='': client.get('/api/academy/overview' + query, headers=ADMIN).json['current']['sessions']
    assert (total(), total('?cohort=noord'), total('?cohort=zuid')) == (2, 1, 1)
    assert reads == [course['id']]
    outsider = client.get('/api/academy/overview', headers=who('outsider'))
    assert outsider.status_code == 200 and outsider.json['current']['sessions'] == 0 and outsider.json['courses'] == []
    # After the short lifetime the dashboard reads again.
    from lecture_processor.services import academy_overview
    monkeypatch.setattr(academy_overview, 'SESSION_ROWS_SECONDS', 0)
    academy_overview.clear_session_rows()
    total(), total()
    assert len(reads) == 3


# Bugs 6 and 7 ------------------------------------------------------------------

@pytest.fixture()
def accounts(tmp_path, monkeypatch):
    from lecture_processor.services import academy_accounts

    with academy_preview(tmp_path / 'synthetic-firebase.json') as app, monkeypatch.context() as patches:
        store = StrictTransactionStore()
        patches.setattr(academy_accounts, 'ElearningStore', lambda _db: store)
        patches.setattr(academy_accounts.studio, '_store', lambda _runtime: store)
        user = dict(uid='author-1', email='author@example.test', email_verified=True, auth_time=time.time())
        runtime = app.extensions['lecture_processor']['runtime']
        patches.setattr(runtime, 'decode_identity', lambda req: user if req.headers.get('Authorization') else None)
        admin = SimpleNamespace(uid='studio-owner', email='studio@example.test', email_verified=True, disabled=False)
        profile = SimpleNamespace(user_metadata=SimpleNamespace(creation_timestamp=1, last_sign_in_timestamp=2), provider_data=[])
        patches.setattr(academy_accounts.auth, 'get_user', lambda uid, *, app: admin if uid == 'studio-owner' else profile)
        patches.setattr(academy_accounts, '_delete_signin', lambda _token: None)
        yield app.test_client(), store, user


TOKEN = {'Authorization': 'Bearer synthetic-user-token'}


def test_account_download_includes_the_team_profile_and_presented_live_sessions(accounts):
    client, store, user = accounts
    store.put(service.academy_member_profile_key(user['email']),
              {'email': user['email'], 'name': 'Auteur Een', 'avatarTone': 'coral', 'avatarInitials': 'AE'})
    store.put('elearning_live_sessions/ABC123', {'code': 'ABC123', 'expedition_id': 'one', 'ownerUid': user['uid'],
                                                 'cohort': 'live-x', 'status': 'ended', 'createdAt': 5, 'updatedAt': 6})
    store.put('elearning_live_sessions/XYZ789', {'code': 'XYZ789', 'expedition_id': 'one', 'ownerUid': 'someone-else'})
    data = client.get('/api/academy/account/export', headers=TOKEN).json
    assert data['teamProfile'] == {'name': 'Auteur Een', 'avatarTone': 'coral', 'avatarInitials': 'AE'}
    assert data['liveSessions'] == [{'code': 'ABC123', 'courseId': 'one', 'group': 'live-x', 'status': 'ended',
                                     'createdAt': 5, 'updatedAt': 6}]


def test_account_deletion_removes_author_settings_and_hands_live_sessions_to_course_owners(accounts):
    client, store, user = accounts
    uid = user['uid']
    store.put('elearning_expeditions/one', {'id': 'one', 'owner_uid': uid, 'owner_email': user['email'], 'title': 'Eigen'})
    store.put('elearning_expeditions/two', {'id': 'two', 'owner_uid': 'colleague', 'title': 'Gedeeld',
                                            'members': {user['email']: 'edit'}, 'member_emails': [user['email']]})
    store.put('elearning_live_sessions/OWN111', {'code': 'OWN111', 'expedition_id': 'one', 'ownerUid': uid})
    store.put('elearning_live_sessions/SHR222', {'code': 'SHR222', 'expedition_id': 'two', 'ownerUid': uid})
    # Which session each presenter started last: the departing author's pointers go, a colleague's stays.
    store.put('elearning_live_running/own', {'expedition_id': 'one', 'ownerUid': uid, 'code': 'OWN111'})
    store.put('elearning_live_running/shared', {'expedition_id': 'two', 'ownerUid': uid, 'code': 'SHR222'})
    store.put('elearning_live_running/colleague', {'expedition_id': 'two', 'ownerUid': 'colleague', 'code': 'COL333'})
    store.put(f'academy_users/{uid}/meta/default_folders_seeded', {'seeded': True})
    store.put(f'academy_users/{uid}/folders/track-wij-teams', {'name': 'WIJ'})
    while (result := client.post('/api/academy/account/delete', json={'confirmUid': uid}, headers=TOKEN)).status_code == 202:
        pass
    assert result.json == {'complete': True}
    assert store.get('elearning_expeditions/one')['owner_uid'] == 'studio-owner'
    assert store.get('elearning_live_sessions/OWN111')['ownerUid'] == 'studio-owner'
    assert store.get('elearning_live_sessions/SHR222')['ownerUid'] == 'colleague'
    assert not [key for key in store.data if key.startswith(f'academy_users/{uid}')]
    assert not [row for key, row in store.data.items() if key.startswith('elearning_live_sessions/') and row.get('ownerUid') == uid]
    assert [key for key in store.data if key.startswith('elearning_live_running/')] == ['elearning_live_running/colleague']
