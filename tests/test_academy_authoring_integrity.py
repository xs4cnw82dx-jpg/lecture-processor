"""Course writes, translator collaboration and the content returned to each role."""
import csv
import io
from copy import deepcopy

import pytest

from tests.test_academy_server_audit import ADMIN, LIBRARY, academy as academy, who


def draft():
    return {
        'title': {'nl': 'Lopen', 'de': 'Gehen', 'en': 'Walking'}, 'defaultLanguage': 'nl',
        'enabledLanguages': ['nl', 'de'], 'startPage': {'title': {'nl': 'Welkom', 'de': 'Hallo'}},
        'modules': [{'id': 'station', 'title': {'nl': 'Een', 'de': 'Eins'}, 'steps': [
            {'id': 'step', 'title': {'nl': 'Stap', 'de': 'Schritt'}, 'authorNotes': 'Auteur privé',
             'presenterNotes': 'Privé voor de presentator', 'blocks': [
                 {'id': 'video', 'type': 'video', 'data': {'url': 'https://youtu.be/aaaaaaaaaaa'}},
                 {'id': 'image', 'type': 'image', 'data': {}},
                 {'id': 'design', 'type': 'custom_visual', 'data': {'agentBrief': 'Privé ontwerptekst', 'slotId': 'private-slot'}},
             ]}]}],
    }


def create(client):
    response = client.post(LIBRARY, headers=ADMIN, json=draft())
    assert response.status_code == 201, response.json
    course = response.json['expedition']
    return f"{LIBRARY}/{course['id']}", course


def edit(client, url, course, lease):
    return client.put(url, headers=ADMIN, json={**course, 'lease_token': lease, 'base_revision': course['revision']})


@pytest.mark.parametrize('send_localized', ['complete', 'partial', 'missing'])
def test_unrelated_step_saves_and_renames_keep_all_course_title_languages(academy, send_localized):
    client = academy.client
    url, course = create(client)
    lease = client.post(url + '/lease', headers=ADMIN, json={'action': 'acquire'}).json['lease_token']
    course['modules'][0]['steps'][0]['title']['nl'] = 'Tweede stap'
    if send_localized == 'missing':
        course.pop('localizedTitle')  # A client sending only the display title.
    elif send_localized == 'partial':
        course['localizedTitle'] = {'nl': 'Lopen'}
    saved = edit(client, url, course, lease).json['expedition']
    assert saved['localizedTitle'] == {'nl': 'Lopen', 'de': 'Gehen', 'en': 'Walking'}
    saved['title'] = 'Wandelen'
    renamed = edit(client, url, saved, lease).json['expedition']
    assert renamed['localizedTitle'] == {'nl': 'Wandelen', 'de': 'Gehen', 'en': 'Walking'}
    exported = client.get(url + '/content-export', headers=ADMIN).json['course']
    assert exported['title'] == renamed['localizedTitle']
    copied = client.post(url + '/duplicate', headers=ADMIN, json={}).json['expedition']
    assert copied['localizedTitle'] == {**renamed['localizedTitle'], 'nl': copied['title']}


@pytest.mark.parametrize('kind', ['station', 'step', 'block', 'across-kinds'])
def test_all_structure_writes_reject_duplicate_ids_and_legacy_course_can_be_repaired(academy, kind):
    client = academy.client
    url, course = create(client)
    broken = deepcopy(course)
    mod = broken['modules'][0]
    step = mod['steps'][0]
    if kind == 'station':
        broken['modules'].append({**deepcopy(mod), 'steps': []})
    elif kind == 'step':
        mod['steps'].append({**deepcopy(step), 'blocks': []})
    elif kind == 'block':
        step['blocks'].append(deepcopy(step['blocks'][0]))
    else:
        step['id'] = mod['id']
    for path in ('/api/elearning/import-preview', LIBRARY):
        assert client.post(path, headers=ADMIN, json=broken).status_code == 400
    lease = client.post(url + '/lease', headers=ADMIN, json={'action': 'acquire'}).json['lease_token']
    assert edit(client, url, broken, lease).status_code == 400
    assert client.get(url, headers=ADMIN).json['expedition']['revision'] == course['revision']
    path = 'elearning_expeditions/' + course['id']
    legacy = academy.store.get(path)
    legacy['modules'] = broken['modules']
    academy.store.put(path, legacy)
    assert client.get(url, headers=ADMIN).status_code == 200
    assert client.get(url + '/content-export', headers=ADMIN).json['course']['modules']
    assert client.post(url + '/duplicate', headers=ADMIN, json={}).status_code == 400
    broken['startPage']['title']['nl'] = 'Een gewone bewerking'
    saved = edit(client, url, broken, lease)
    assert saved.status_code == 200, saved.json
    course['revision'] = saved.json['expedition']['revision']
    broken['revision'] = course['revision']
    for duplicate in (mod['id'] if kind in ('station', 'across-kinds') else step['id'] if kind == 'step' else 'video', 'design'):
        worse = deepcopy(broken)
        worse['modules'][0]['steps'].append({'id': duplicate, 'title': {'nl': 'Meer'}, 'blocks': []})
        assert edit(client, url, worse, lease).status_code == 400
    assert edit(client, url, course, lease).status_code == 200
    assert client.post(url + '/duplicate', headers=ADMIN, json={}).status_code == 201


def test_legacy_duplicates_leave_unrelated_translation_and_csv_writable_and_refuse_ambiguous_targets(academy):
    client = academy.client
    url, course = create(client)
    path = 'elearning_expeditions/' + course['id']
    legacy = academy.store.get(path)
    legacy['startPage']['subtitle'] = {'nl': 'Begin', 'en': '', 'de': ''}
    blocks = legacy['modules'][0]['steps'][0]['blocks']
    blocks[0]['data']['title'] = {'nl': 'Beeld', 'en': '', 'de': ''}
    blocks.append(deepcopy(blocks[0]))
    academy.store.put(path, legacy)
    endpoint = url + '/translations'
    saved = client.post(endpoint, headers=ADMIN, json={'targetLanguage': 'de', 'textUpdates': {'startPage.title': 'Willkommen'},
                        'originals': {'text': {'startPage.title': {'source': 'Welkom', 'target': 'Hallo'}}}})
    assert saved.status_code == 200, saved.json
    csv_result = client.post(endpoint + '/import?target=de', headers=ADMIN, json={'csv': 'field_key,target_de\nstartPage.subtitle,Anfang\n'})
    assert csv_result.status_code == 200 and csv_result.json['expedition']['startPage']['subtitle']['de'] == 'Anfang'
    ambiguous = 'mod.station.stp.step.blk.video.title'
    for update in ({'textUpdates': {ambiguous: 'Bild'}}, {'mediaUpdates': {'video': 'https://youtu.be/bbbbbbbbbbb'}}):
        response = client.post(endpoint, headers=ADMIN, json={'targetLanguage': 'de', **update})
        assert response.status_code == 409 and 'more than one' in response.json['error']
    exported = client.get(endpoint + '/export.csv?target=de', headers=ADMIN)
    rows = list(csv.DictReader(io.StringIO(exported.data.decode('utf-8-sig'))))
    next(row for row in rows if row['field_key'] == ambiguous)['target_de'] = 'Bild'
    out = io.StringIO()
    writer = csv.DictWriter(out, fieldnames=rows[0].keys())
    writer.writeheader()
    writer.writerows(rows)
    refused = client.post(endpoint + '/import?target=de', headers=ADMIN, json={'csv': out.getvalue()})
    assert refused.status_code == 409 and 'more than one' in refused.json['error']
    assert academy.store.get(path)['revision'] == csv_result.json['expedition']['revision']


def test_stored_triple_can_be_repaired_one_collision_at_a_time(academy):
    client = academy.client
    url, course = create(client)
    path = 'elearning_expeditions/' + course['id']
    legacy = academy.store.get(path)
    blocks = legacy['modules'][0]['steps'][0]['blocks']
    blocks.extend([deepcopy(blocks[0]), deepcopy(blocks[0])])
    academy.store.put(path, legacy)
    lease = client.post(url + '/lease', headers=ADMIN, json={'action': 'acquire'}).json['lease_token']
    for new_id in ('video-two', 'video-three'):
        loaded = client.get(url, headers=ADMIN).json['expedition']
        ids = loaded['modules'][0]['steps'][0]['blocks']
        next(block for block in reversed(ids) if block['id'] == 'video')['id'] = new_id
        assert edit(client, url, loaded, lease).status_code == 200
    assert client.post(url + '/duplicate', headers=ADMIN, json={}).status_code == 201


@pytest.mark.parametrize('access', ['member', 'link'])
def test_translator_get_save_and_import_include_content_without_private_notes(academy, access):
    client = academy.client
    url, course = create(client)
    if access == 'member':
        invite = {'action': 'add_member', 'email': 'linguist@example.test', 'role': 'translate'}
        assert client.post(url + '/sharing', headers=ADMIN, json=invite).status_code == 200
        translator = who('linguist')
    else:
        invitation = client.post(url + '/sharing', headers=ADMIN, json={'action': 'create_grant', 'targetLanguage': 'de'})
        token = invitation.json['grant']['urlPath'].rsplit('/', 1)[-1]
        session = client.post('/api/elearning/grant-session', json={'token': token})
        translator = {'X-Elearning-Access': session.json['accessToken']}
    client.post(url + '/sharing', headers=ADMIN, json={'action': 'add_member', 'email': 'writer@example.test', 'role': 'edit'})
    for headers in (ADMIN, who('writer')):
        author_step = client.get(url, headers=headers).json['expedition']['modules'][0]['steps'][0]
        assert author_step['authorNotes'] and author_step['presenterNotes']
    actions = [client.get(url, headers=translator), client.post(url + '/translations', headers=translator, json={
        'targetLanguage': 'de', 'textUpdates': {'startPage.title': 'Willkommen'},
        'originals': {'text': {'startPage.title': {'source': 'Welkom', 'target': 'Hallo'}}},
    }), client.post(url + '/translations/import?target=de', headers=translator,
                    json={'csv': 'field_key,target_de\nmod.station.stp.step.title,Schritt\n'})]
    for response in actions:
        assert response.status_code == 200, response.json
        view = response.json['expedition']
        assert view['role'] == 'translate' and view['startPage']['title']['nl'] == 'Welkom'
        step = view['modules'][0]['steps'][0]
        assert step['title']['de'] == 'Schritt'
        assert not {'authorNotes', 'presenterNotes'} & step.keys()
        assert not {'agentBrief', 'slotId'} & step['blocks'][-1]['data'].keys()
    refused = client.post(url + '/translations', headers=translator, json={
        'targetLanguage': 'de', 'textUpdates': {'startPage.title': 'Andere tekst'},
        'originals': {'text': {'startPage.title': {'source': 'Welkom', 'target': 'Hallo'}}},
    })
    assert refused.status_code == 409
    latest = refused.json['expedition']['modules'][0]['steps'][0]
    assert 'authorNotes' not in latest and 'presenterNotes' not in latest
    stored = academy.store.get('elearning_expeditions/' + course['id'])
    assert stored['modules'][0]['steps'][0]['authorNotes'] == 'Auteur privé'


@pytest.mark.parametrize('academy', ['retried'], indirect=True)
def test_translation_writes_merge_disjoint_fields_detect_stale_source_or_target_and_allow_safe_retries(academy):
    client = academy.client
    url, _ = create(client)

    def translate(values, originals):
        return client.post(url + '/translations', headers=ADMIN, json={
            'targetLanguage': 'de', 'textUpdates': values, 'originals': {'text': originals},
        })

    start = 'startPage.title'
    station = 'mod.station.title'
    initial = {start: {'source': 'Welkom', 'target': 'Hallo'}, station: {'source': 'Een', 'target': 'Eins'}}
    assert translate({start: 'Grüße'}, {start: initial[start]}).status_code == 200
    merged = translate({station: 'Erstens'}, {station: initial[station]})
    assert merged.status_code == 200
    retried = translate({start: 'Grüße'}, {start: initial[start]})
    assert retried.status_code == 200
    assert retried.json['expedition']['revision'] == merged.json['expedition']['revision']
    response = translate({start: 'Guten Tag', station: 'Zusatz'}, initial)
    assert response.status_code == 409
    assert set(response.json['conflicts']['text']) == {start, station}
    latest = response.json['expedition']
    assert latest['startPage']['title']['de'] == 'Grüße' and latest['modules'][0]['title']['de'] == 'Erstens'
    assert translate({start: 'Guten Tag'}, {start: {'source': 'Welkom', 'target': 'Grüße'}}).status_code == 200
    blind = client.post(url + '/translations', headers=ADMIN, json={'targetLanguage': 'de', 'textUpdates': {start: 'Oud'}})
    assert blind.status_code == 409
    changed = client.post(url + '/translations', headers=ADMIN, json={
        'targetLanguage': 'nl', 'textUpdates': {start: 'Nieuwe bron'}, 'originals': {'text': {start: {'source': 'Welkom', 'target': 'Welkom'}}},
    })
    assert changed.status_code == 200
    stale = translate({start: 'Guten Tag'}, {start: {'source': 'Welkom', 'target': 'Guten Tag'}})
    assert stale.status_code == 409 and stale.json['expedition']['startPage']['title']['_review']['de']


@pytest.mark.parametrize('media_id,first,second', [
    ('video', 'https://youtu.be/bbbbbbbbbbb', 'https://youtu.be/ccccccccccc'),
    ('image', {'kind': 'xped', 'staticPath': '/static/images/xped/a.jpg'}, {'kind': 'xped', 'staticPath': '/static/images/xped/b.jpg'}),
    ('startPage.heroMedia', {'kind': 'xped', 'staticPath': '/static/images/xped/a.jpg'}, {'kind': 'xped', 'staticPath': '/static/images/xped/b.jpg'}),
])
def test_conflicting_media_override_refuses_the_whole_translation_patch(academy, media_id, first, second):
    client = academy.client
    url, _ = create(client)
    source = 'https://youtu.be/aaaaaaaaaaa' if media_id == 'video' else {'kind': 'none', 'staticPath': '', 'assetId': ''}
    originals = {'media': {media_id: {'source': source, 'target': None}}}
    def post(value, **extra):
        return client.post(url + '/translations', headers=ADMIN, json={
            'targetLanguage': 'de', 'mediaUpdates': {media_id: value}, 'originals': originals, **extra,
        })
    assert post(first).status_code == 200
    assert post(first).status_code == 200
    originals['text'] = {'startPage.title': {'source': 'Welkom', 'target': 'Hallo'}}
    rejected = post(second, textUpdates={'startPage.title': 'Zusatz'})
    assert rejected.status_code == 409, rejected.json
    assert rejected.json['conflicts']['media'] == [media_id]
    assert rejected.json['expedition']['startPage']['title']['de'] == 'Hallo'


def test_stale_uploaded_asset_is_left_pending_until_a_translator_explicitly_uses_it(academy):
    client = academy.client
    url, course = create(client)
    for asset_id in ('first-image', 'other-image'):
        academy.store.put('elearning_assets/' + asset_id, {
            'id': asset_id, 'expedition_id': course['id'], 'ready': True, 'pending_session': 'translator', 'kind': 'image',
        })
    def save(asset, original):
        return client.post(url + '/translations', headers=ADMIN, json={
            'targetLanguage': 'de', 'mediaUpdates': {'image': {'kind': 'asset', 'assetId': asset}},
            'originals': {'media': {'image': {'source': {'kind': 'none', 'assetId': '', 'staticPath': ''}, 'target': original}}},
        })
    assert save('first-image', None).status_code == 200
    stale = save('other-image', None)
    assert stale.status_code == 409
    assert academy.store.get('elearning_assets/other-image')['pending_session'] == 'translator'
    saved = stale.json['expedition']['modules'][0]['steps'][0]['blocks'][1]['data']['mediaOverrides']['de']
    assert saved['assetId'] == 'first-image'
    assert save('other-image', saved).status_code == 200
    assert 'pending_session' not in academy.store.get('elearning_assets/other-image')


def test_exported_translation_file_does_not_replace_edits_since_its_export(academy):
    client = academy.client
    url, _ = create(client)
    export = client.get(url + '/translations/export.csv?target=de', headers=ADMIN)
    rows = list(csv.DictReader(io.StringIO(export.data.decode('utf-8-sig'))))
    for row in rows:
        if row['field_key'] == 'startPage.title':
            row['target_de'] = 'Guten Tag'
    out = io.StringIO()
    writer = csv.DictWriter(out, fieldnames=rows[0].keys())
    writer.writeheader()
    writer.writerows(rows)
    def upload():
        return client.post(url + '/translations/import?target=de', headers=ADMIN, json={'csv': out.getvalue()})
    endpoint = url + '/translations'
    def translate(key, value, source, before):
        response = client.post(endpoint, headers=ADMIN, json={'targetLanguage': 'de', 'textUpdates': {key: value},
                               'originals': {'text': {key: {'source': source, 'target': before}}}})
        assert response.status_code == 200, response.json
    translate('mod.station.title', 'Andere Station', 'Een', 'Eins')
    accepted = upload()
    assert accepted.status_code == 200
    assert accepted.json['expedition']['modules'][0]['title']['de'] == 'Andere Station'
    translate('startPage.title', 'Neu', 'Welkom', 'Guten Tag')
    assert upload().status_code == 409
    assert client.get(url, headers=ADMIN).json['expedition']['startPage']['title']['de'] == 'Neu'
