"""Course requests with impossible numbers, cached media, batched deletion and limits per learner and network."""
import csv
import json
import time

import pytest

from lecture_processor.domains.elearning import model
from lecture_processor.repositories import elearning_repo
from lecture_processor.services import elearning_service as service, elearning_storage
from tests.support.elearning_studio import ADMIN, LIBRARY, make_course, store_edit, submit


def publish(client, headers=ADMIN):
    return make_course(client, headers, enabled=True, collectResponses=True, showPeerResults=True,
                       allowStepComments=True)


def test_reviewer_comment_times_stay_within_the_learner_session(course_host):
    client, store = course_host.client, course_host.store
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
def test_infinite_authored_numbers_are_request_errors(course_host, module_patch, block):
    response = _raw_create(course_host.client, module_patch, block)
    assert response.status_code == 400
    assert response.json['error'] == 'Use finite numbers in course settings.'


def test_numbers_too_large_for_a_position_fall_back_instead_of_failing(course_host):
    huge = int('9' * 400)
    created = _raw_create(course_host.client, block={'id': 'img1', 'type': 'image', 'data': {
        'focalX': huge, 'posX': huge, 'media': {'kind': 'xped', 'staticPath': '/static/images/xped/gesprek.png'}}})
    assert created.status_code == 201, created.json


def test_an_infinite_video_start_is_ignored_like_other_invalid_times(course_host):
    block = {'id': 'b_v', 'type': 'video', 'data': {'url': 'https://youtu.be/dQw4w9WgXcQ', 'startSeconds': float('inf'),
                                                     'endSeconds': '9' * 5000}}
    response = _raw_create(course_host.client, None, block)
    assert response.status_code == 201, response.json
    data = response.json['expedition']['modules'][0]['steps'][0]['blocks'][0]['data']
    assert data['startSeconds'] is None and data['endSeconds'] is None


def test_malformed_translation_media_and_oversized_csv_cells_are_request_errors(course_host):
    client = course_host.client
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


def test_media_is_cached_by_its_immutable_id_and_revalidated_without_storage(course_host):
    client, store, storage = course_host.client, course_host.store, course_host.storage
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


def test_deleting_a_course_removes_its_rows_in_batches(course_host, monkeypatch):
    client, store = course_host.client, course_host.store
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


def test_a_classroom_behind_one_address_is_limited_per_learner(course_host):
    client = course_host.client
    course = publish(client)
    token = course['share']['token']
    version = client.get('/api/elearning/public/' + token).json['expedition']['shareOptions']['collectionVersion']
    url = f'/api/elearning/public/{token}/responses'

    def post(session):
        return client.post(url, json={'sessionId': session, 'consent': True, 'collectionVersion': version}).status_code

    assert {post(f'classroom_{n:03d}') for n in range(90)} == {200}
    same = [post('one_busy_learner') for _ in range(61)]
    assert set(same[:60]) == {200} and same[60] == 429


def test_one_network_cannot_start_an_endless_stream_of_learner_sessions(course_host, monkeypatch):
    client, store = course_host.client, course_host.store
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


def test_an_unchanged_save_gets_a_short_answer_and_a_normalized_one_the_full_course(course_host):
    client = course_host.client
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
