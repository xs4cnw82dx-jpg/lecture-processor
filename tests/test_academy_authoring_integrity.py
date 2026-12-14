"""Course writes, translator collaboration and the content returned to each role."""
import csv
import hashlib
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


@pytest.mark.parametrize('destination', ['step', 'station', 'another step', 'same-count-or-reduced'])
def test_a_legacy_id_collision_cannot_spread_to_a_different_part_of_the_course(academy, destination):
    client = academy.client
    url, course = create(client)
    path = 'elearning_expeditions/' + course['id']
    legacy = academy.store.get(path)
    original = legacy['modules'][0]['steps'][0]
    original['blocks'].extend([deepcopy(original['blocks'][0]), deepcopy(original['blocks'][0])])
    other_step = {**deepcopy(original), 'id': 'elsewhere-step', 'blocks': []}
    legacy['modules'].append({**deepcopy(legacy['modules'][0]), 'id': 'elsewhere', 'steps': [other_step]})
    academy.store.put(path, legacy)
    lease = client.post(url + '/lease', headers=ADMIN, json={'action': 'acquire'}).json['lease_token']
    incoming = client.get(url, headers=ADMIN).json['expedition']
    original = incoming['modules'][0]['steps'][0]
    moved = original['blocks'].pop()
    elsewhere = incoming['modules'][1]
    if destination == 'step':
        elsewhere['steps'][0]['id'] = moved['id']
    elif destination == 'station':
        elsewhere['id'] = moved['id']
    else:
        elsewhere['steps'][0]['blocks'].append(moved)
        if destination == 'same-count-or-reduced':
            original['blocks'].pop()
    refused = edit(client, url, incoming, lease)
    assert refused.status_code == 400, refused.json
    stored = academy.store.get(path)
    assert stored['revision'] == legacy['revision']
    assert stored['modules'][1]['steps'][0]['blocks'] == []


def test_reordering_and_moving_an_intact_step_with_a_legacy_collision_remains_possible(academy):
    client = academy.client
    url, course = create(client)
    path = 'elearning_expeditions/' + course['id']
    legacy = academy.store.get(path)
    step = legacy['modules'][0]['steps'][0]
    step['blocks'].append(deepcopy(step['blocks'][0]))
    legacy['modules'].append({**deepcopy(legacy['modules'][0]), 'id': 'elsewhere', 'steps': []})
    academy.store.put(path, legacy)
    lease = client.post(url + '/lease', headers=ADMIN, json={'action': 'acquire'}).json['lease_token']
    course = client.get(url, headers=ADMIN).json['expedition']
    first, second = course['modules']
    step = first['steps'].pop()
    step['blocks'].reverse()
    step['title']['nl'] = 'Verplaatst en hernoemd'
    second['steps'].append(step)
    course['modules'].reverse()
    saved = edit(client, url, course, lease)
    assert saved.status_code == 200, saved.json
    assert saved.json['expedition']['modules'][0]['steps'][0]['title']['nl'] == 'Verplaatst en hernoemd'


@pytest.mark.parametrize('missing', ['station', 'step', 'block'])
def test_older_course_with_an_unidentified_item_can_be_saved_without_spreading_a_collision(academy, missing):
    client = academy.client
    url, course = create(client)
    path = 'elearning_expeditions/' + course['id']
    raw = academy.store.get(path)
    station = raw['modules'][0]
    step = station['steps'][0]
    blocks = step['blocks']
    blocks.append(deepcopy(blocks[0]))
    del {'station': station, 'step': step, 'block': blocks[1]}[missing]['id']
    academy.store.put(path, raw)
    lease = client.post(url + '/lease', headers=ADMIN, json={'action': 'acquire'}).json['lease_token']
    current = client.get(url, headers=ADMIN).json['expedition']
    invalid = deepcopy(current)
    invalid['modules'][0]['steps'][0]['blocks'].append(deepcopy(blocks[0]))
    assert edit(client, url, invalid, lease).status_code == 400
    current['startPage']['title']['nl'] = 'Welkom terug'
    saved = edit(client, url, current, lease)
    assert saved.status_code == 200, saved.json
    module = saved.json['expedition']['modules'][0]
    fixed_step = module['steps'][0]
    assert module['id'] and fixed_step['id'] and fixed_step['blocks'][1]['id']
    assert saved.json['expedition']['startPage']['title']['_review']['de']


@pytest.mark.parametrize('bad_id', [None, 'stap 1', ['oud'], {'oud': 'id'}])
@pytest.mark.parametrize('level', ['station', 'step', 'block'])
def test_source_edits_inside_a_repaired_item_mark_its_translated_fields_for_review(academy, level, bad_id):
    client = academy.client
    url, course = create(client)
    path = 'elearning_expeditions/' + course['id']
    previous = academy.store.get(path)
    station = previous['modules'][0]
    step = station['steps'][0]
    block = step['blocks'][0]
    block['data']['title'] = {'nl': 'Beeld', 'de': 'Bild', 'en': ''}
    station['subtitle'] = {'nl': 'Onder', 'de': 'Unter', 'en': '', '_review': {'de': True}}
    original = {'station': station, 'step': step, 'block': block}[level]
    if bad_id is None:
        del original['id']
    else:
        original['id'] = bad_id
    academy.store.put(path, previous)
    lease = client.post(url + '/lease', headers=ADMIN, json={'action': 'acquire'}).json['lease_token']
    updated = client.get(url, headers=ADMIN).json['expedition']
    mod = updated['modules'][0]
    inside = mod['steps'][0]
    if level == 'station':
        mod['title']['nl'] += ' gewijzigd'
    if level != 'block':
        inside['title']['nl'] += ' gewijzigd'
    inside['blocks'][0]['data']['title']['nl'] = 'Nieuw beeld'
    result = edit(client, url, updated, lease)
    assert result.status_code == 200, result.json
    saved = result.json['expedition']['modules'][0]
    child = saved['steps'][0]
    assert saved['title']['de'] == 'Eins' and child['title']['de'] == 'Schritt'
    assert bool(saved['title'].get('_review', {}).get('de')) == (level == 'station')
    assert bool(child['title'].get('_review', {}).get('de')) == (level != 'block')
    assert child['blocks'][0]['data']['title']['_review']['de']
    assert child['blocks'][0]['data']['title']['de'] == 'Bild'
    assert saved['subtitle']['_review'] == {'de': True}


@pytest.mark.parametrize('bad_id', ['stap 1', ['oud'], {'oud': 'id'}])
def test_invalid_parent_id_can_be_repaired_around_existing_collisions_without_spreading_them(academy, bad_id):
    client = academy.client
    url, course = create(client)
    path = 'elearning_expeditions/' + course['id']
    original = academy.store.get(path)
    step = original['modules'][0]['steps'][0]
    step['id'] = bad_id
    step['blocks'].append(deepcopy(step['blocks'][0]))
    academy.store.put(path, original)
    lease = client.post(url + '/lease', headers=ADMIN, json={'action': 'acquire'}).json['lease_token']
    before_refusal = academy.store.get(path)
    updated = client.get(url, headers=ADMIN).json['expedition']
    more = deepcopy(updated)
    more['modules'][0]['steps'][0]['blocks'].append(deepcopy(step['blocks'][0]))
    assert edit(client, url, more, lease).status_code == 400
    assert academy.store.get(path) == before_refusal
    updated['startPage']['title']['nl'] = 'Nieuwe start'
    response = edit(client, url, updated, lease)
    assert response.status_code == 200, response.json
    saved = response.json['expedition']
    corrected = saved['modules'][0]['steps'][0]
    assert corrected['id'] != bad_id
    assert [block['id'] for block in corrected['blocks']].count('video') == 2
    corrected['blocks'][-1]['id'] = 'repaired-video'
    assert edit(client, url, saved, lease).status_code == 200
    assert client.post(url + '/duplicate', headers=ADMIN, json={}).status_code == 201


def test_a_repaired_step_follows_its_known_station_if_the_stations_are_reordered(academy):
    client = academy.client
    url, course = create(client)
    path = 'elearning_expeditions/' + course['id']
    original = academy.store.get(path)
    a = original['modules'][0]
    b = deepcopy(a)
    b['id'] = 'other-station'
    b['steps'][0].update(id='other-step', blocks=[], title={'nl': 'Ander', 'de': 'Anders', 'en': ''})
    original['modules'].append(b)
    del a['steps'][0]['id']
    academy.store.put(path, original)
    lease = client.post(url + '/lease', headers=ADMIN, json={'action': 'acquire'}).json['lease_token']
    updated = client.get(url, headers=ADMIN).json['expedition']
    updated['modules'][0]['steps'][0]['title']['nl'] = 'Andere tekst in de oude stap'
    updated['modules'].reverse()
    result = edit(client, url, updated, lease)
    assert result.status_code == 200, result.json
    other, repaired = result.json['expedition']['modules']
    assert not other['steps'][0]['title'].get('_review')
    assert repaired['steps'][0]['title']['_review'] == {'de': True}


@pytest.mark.parametrize('keep_original', [True, False])
def test_a_new_step_at_a_legacy_steps_slot_does_not_inherit_its_translation_review(academy, keep_original):
    client = academy.client
    url, course = create(client)
    path = 'elearning_expeditions/' + course['id']
    original = academy.store.get(path)
    steps = original['modules'][0]['steps']
    original_step = steps[0]
    del original_step['id']
    original_step['title']['_review'] = {'de': True}
    known = deepcopy(original_step)
    known.update(id='known-step', blocks=[], title={'nl': 'Bekend', 'de': 'Bekannt', 'en': ''})
    steps.append(known)
    academy.store.put(path, original)
    lease = client.post(url + '/lease', headers=ADMIN, json={'action': 'acquire'}).json['lease_token']
    updated = client.get(url, headers=ADMIN).json['expedition']
    old, known = updated['modules'][0]['steps']
    copied = {**deepcopy(known), 'id': 'copied-step'}
    copied['title'].update(nl='Bekend (kopie)', de='Bekannt (Kopie)')
    updated['modules'][0]['steps'] = [copied, known] + ([old] if keep_original else [])
    result = edit(client, url, updated, lease)
    assert result.status_code == 200, result.json
    copied, known, *retained = result.json['expedition']['modules'][0]['steps']
    assert not copied['title'].get('_review') and not known['title'].get('_review')
    if keep_original:
        assert retained[0]['title']['_review'] == {'de': True}


@pytest.mark.parametrize('change_sources', [True, False])
@pytest.mark.parametrize('client_ids', [True, False])
def test_two_unidentified_steps_keep_their_own_review_state_through_edits_and_reorders(academy, change_sources, client_ids):
    client = academy.client
    url, course = create(client)
    path = 'elearning_expeditions/' + course['id']
    raw = academy.store.get(path)
    steps = raw['modules'][0]['steps']
    first = steps[0]
    del first['id']
    first['blocks'] = []
    second = deepcopy(first)
    second['title'] = {'nl': 'Tweede', 'de': 'Zweiter', 'en': ''}
    known = deepcopy(first)
    known.update(id='known-copy', title={'nl': 'Kopie', 'de': 'Kopie', 'en': ''})
    steps.extend([second, known])
    academy.store.put(path, raw)
    lease = client.post(url + '/lease', headers=ADMIN, json={'action': 'acquire'}).json['lease_token']
    update = client.get(url, headers=ADMIN).json['expedition']
    one, two, copied = update['modules'][0]['steps']
    if client_ids:
        one['id'], two['id'] = 'stp_clientOne', 'stp_clientTwo'
    if change_sources:
        one['title']['nl'] += ' gewijzigd'
        two['title']['nl'] += ' gewijzigd'
    else:
        update['modules'][0]['steps'] = [two, copied, one]
    saved = edit(client, url, update, lease)
    assert saved.status_code == 200, saved.json
    flags = {s['title']['de']: bool(s['title'].get('_review', {}).get('de'))
             for s in saved.json['expedition']['modules'][0]['steps']}
    assert flags == {'Schritt': change_sources, 'Zweiter': change_sources, 'Kopie': False}


def _review_flags_after_reordering_old_steps(academy, submitted_titles, client_ids):
    client = academy.client
    url, course = create(client)
    path = 'elearning_expeditions/' + course['id']
    raw = academy.store.get(path)
    steps = raw['modules'][0]['steps']
    del steps[0]['id']
    steps[0]['blocks'] = []
    second = deepcopy(steps[0])
    second['title']['nl'] = 'Tweede stap'
    steps.append(second)
    academy.store.put(path, raw)
    lease = client.post(url + '/lease', headers=ADMIN, json={'action': 'acquire'}).json['lease_token']
    payload = client.get(url, headers=ADMIN).json['expedition']
    authored = payload['modules'][0]['steps']
    if len(submitted_titles) > len(authored):
        authored.append({**deepcopy(authored[0]), 'id': 'copied-step'})
    for index, (step, title) in enumerate(zip(authored, submitted_titles)):
        step['title']['nl'] = title
        if client_ids and not step.get('id'):
            step['id'] = f'stp_client_{index}'
    authored.reverse()
    result = edit(client, url, payload, lease)
    assert result.status_code == 200, result.json
    saved = result.json['expedition']['modules'][0]['steps']
    assert [step['title']['nl'] for step in saved] == submitted_titles[::-1]
    return [bool(step['title'].get('_review', {}).get('de')) for step in reversed(saved)]


@pytest.mark.parametrize('submitted_titles,expected_reviews', [
    (['Stap', 'Tweede stap'], [False, False]),
    (['Eerste wijziging', 'Tweede stap'], [True, False]),
    (['Eerste wijziging', 'Tweede wijziging'], [True, True]),
    (['Stap', 'Stap'], [True, True]),
    (['Stap', 'Tweede stap', 'Stap'], [False, False, False]),
])
@pytest.mark.parametrize('client_ids', [False, True])
def test_identical_translations_on_old_steps_preserve_or_request_review_after_reordering(academy, submitted_titles, expected_reviews, client_ids):
    assert _review_flags_after_reordering_old_steps(academy, submitted_titles, client_ids) == expected_reviews


@pytest.mark.parametrize('client_ids', [False, True])
def test_reusing_an_old_steps_title_still_needs_review_when_a_copy_is_added_in_the_same_save(academy, client_ids):
    flags = _review_flags_after_reordering_old_steps(academy, ['Stap', 'Stap', 'Stap'], client_ids)
    # When all three IDs came from the client, the server cannot identify which one is the untouched copy.
    assert flags == [True, True, client_ids]


def test_a_legacy_source_comparison_preserves_the_original_stored_model():
    from lecture_processor.domains.elearning import model

    previous = model.normalize_expedition_payload(draft())
    del previous['modules'][0]['steps'][0]['id']
    original = deepcopy(previous)
    submitted = deepcopy(previous)
    submitted['modules'][0]['steps'][0]['title']['nl'] += ' gewijzigd'
    updated = model.validate_authored_expedition(submitted, previous, unique_ids=True)
    model.mark_translations_for_review(previous, updated, 'nl', canonical_source=True, submitted=submitted)
    assert previous == original
    assert updated['modules'][0]['steps'][0]['title']['_review'] == {'de': True}


def test_a_duplicated_parent_can_be_repaired_before_its_children(academy):
    client = academy.client
    url, course = create(client)
    path = 'elearning_expeditions/' + course['id']
    legacy = academy.store.get(path)
    steps = legacy['modules'][0]['steps']
    steps.append(deepcopy(steps[0]))
    academy.store.put(path, legacy)
    lease = client.post(url + '/lease', headers=ADMIN, json={'action': 'acquire'}).json['lease_token']
    course = client.get(url, headers=ADMIN).json['expedition']
    second = course['modules'][0]['steps'][1]
    second['id'] = 'repaired-step'
    saved = edit(client, url, course, lease)
    assert saved.status_code == 200, saved.json
    course = saved.json['expedition']
    for block in course['modules'][0]['steps'][1]['blocks']:
        block['id'] += '-repaired'
    assert edit(client, url, course, lease).status_code == 200


@pytest.mark.parametrize('access', ['member', 'link'])
def test_translator_get_save_and_import_include_speaker_notes_but_not_the_notes_for_colleagues(academy, access):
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
        # Translators translate the speaker notes; the notes for colleagues stay with the authors.
        assert 'authorNotes' not in step and step['presenterNotes']['nl'] == 'Privé voor de presentator'
        assert not {'agentBrief', 'slotId'} & step['blocks'][-1]['data'].keys()
    refused = client.post(url + '/translations', headers=translator, json={
        'targetLanguage': 'de', 'textUpdates': {'startPage.title': 'Andere tekst'},
        'originals': {'text': {'startPage.title': {'source': 'Welkom', 'target': 'Hallo'}}},
    })
    assert refused.status_code == 409
    latest = refused.json['expedition']['modules'][0]['steps'][0]
    assert 'authorNotes' not in latest and latest['presenterNotes']['nl']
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


@pytest.mark.parametrize('delimiter', [',', ';'])
def test_exported_translation_file_does_not_replace_edits_since_its_export(academy, delimiter):
    client = academy.client
    url, _ = create(client)
    export = client.get(url + '/translations/export.csv?target=de', headers=ADMIN)
    rows = list(csv.DictReader(io.StringIO(export.data.decode('utf-8-sig'))))
    for row in rows:
        if row['field_key'] == 'startPage.title':
            row['target_de'] = 'Guten Tag'
    out = io.StringIO()
    writer = csv.DictWriter(out, fieldnames=rows[0].keys(), delimiter=delimiter, quoting=csv.QUOTE_ALL)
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


@pytest.mark.parametrize(('encoding', 'format_name'), [('utf-8-sig', ''), ('cp1252', 'windows-1252'), ('mac_roman', 'macintosh')])
@pytest.mark.parametrize('separator_hint', ['', 'sep=;\r\n'])
def test_excel_translation_file_can_use_semicolons_quotes_and_line_breaks(academy, separator_hint, encoding, format_name):
    client = academy.client
    url, _ = create(client)
    endpoint = url + '/translations'
    exported = client.get(endpoint + '/export.csv?target=de', headers=ADMIN)
    rows = list(csv.DictReader(io.StringIO(exported.data.decode('utf-8-sig'))))
    row = next(item for item in rows if item['field_key'] == 'startPage.title')
    row['target_de'] = 'Grüße; "Öl", 3 €\nZeile zwei'
    out = io.StringIO(newline='')
    writer = csv.DictWriter(out, fieldnames=row, delimiter=';', quoting=csv.QUOTE_ALL)
    writer.writeheader()
    writer.writerow(row)
    data = (separator_hint + out.getvalue()).encode(encoding)
    def upload():
        return client.post(endpoint + '/import?target=de', headers=ADMIN,
                           data={'file': (io.BytesIO(data), 'vertalingen.csv'), 'encoding': format_name})
    accepted = upload()
    assert accepted.status_code == 200, accepted.json
    assert accepted.json['expedition']['startPage']['title']['de'] == row['target_de']
    assert upload().status_code == 200
    refreshed = client.get(endpoint + '/export.csv?target=de', headers=ADMIN)
    versions = {item['field_key']: item for item in csv.DictReader(io.StringIO(refreshed.data.decode('utf-8-sig')))}
    assert versions['startPage.title']['target_version'] == hashlib.sha256(row['target_de'].encode('utf-8')).hexdigest()


@pytest.mark.parametrize('legacy_format,from_header', [('macintosh', False), ('windows-1252', True)])
def test_utf8_translation_file_preserves_edited_and_unchanged_rows_despite_a_legacy_label(academy, legacy_format, from_header):
    client = academy.client
    course = draft()
    course['modules'][0]['title']['de'] = 'Öl und Füße'
    created = client.post(LIBRARY, headers=ADMIN, json=course)
    assert created.status_code == 201
    endpoint = LIBRARY + '/' + created.json['expedition']['id'] + '/translations'
    exported = client.get(endpoint + '/export.csv?target=de', headers=ADMIN)
    rows = list(csv.DictReader(io.StringIO(exported.data.decode('utf-8-sig'))))
    next(row for row in rows if row['field_key'] == 'startPage.title')['target_de'] = 'Grüße'
    out = io.StringIO(newline='')
    writer = csv.DictWriter(out, fieldnames=rows[0].keys())
    writer.writeheader()
    writer.writerows(rows)
    mime = f'text/csv; charset={legacy_format}' if from_header else 'text/csv'
    data = {'file': (io.BytesIO(out.getvalue().encode('utf-8')), 'translations.csv', mime)}
    if not from_header:
        data['encoding'] = legacy_format
    saved = client.post(endpoint + '/import?target=de', headers=ADMIN, data=data)
    assert saved.status_code == 200, saved.json
    assert saved.json['expedition']['startPage']['title']['de'] == 'Grüße'
    assert saved.json['expedition']['modules'][0]['title']['de'] == 'Öl und Füße'
    assert saved.json['appliedCount'] == 1


@pytest.mark.parametrize('prefix,invalid', [(b'', b'\x81'), (b'\xef\xbb\xbf', b'\xfc')])
def test_undecodable_csv_upload_is_rejected_without_writing_replacement_characters(academy, prefix, invalid):
    client = academy.client
    url, course = create(client)
    endpoint = url + '/translations'
    exported = client.get(endpoint + '/export.csv?target=de', headers=ADMIN)
    rows = list(csv.DictReader(io.StringIO(exported.data.decode('utf-8-sig'))))
    row = next(item for item in rows if item['field_key'] == 'startPage.title')
    row['target_de'] = 'BADBYTE'
    out = io.StringIO()
    writer = csv.DictWriter(out, fieldnames=row, delimiter=';')
    writer.writeheader()
    writer.writerow(row)
    raw = prefix + out.getvalue().encode('utf-8').replace(b'BADBYTE', invalid)
    refused = client.post(endpoint + '/import?target=de', headers=ADMIN, data={'file': (io.BytesIO(raw), 'bad.csv'), 'encoding': 'windows-1252'})
    assert refused.status_code == 400 and 'could not be read' in refused.json['error']
    unchanged = client.get(url, headers=ADMIN).json['expedition']
    assert unchanged['revision'] == course['revision'] and unchanged['startPage']['title']['de'] == 'Hallo'


@pytest.mark.parametrize(('locale', 'guidance'), [('nl', 'Laad de vertaaleditor opnieuw'), ('de', 'Laden Sie den Übersetzungseditor neu')])
def test_unmarked_older_excel_upload_asks_for_an_encoding_before_saving_any_row(academy, locale, guidance):
    client = academy.client
    client.set_cookie('xped-language', locale)
    url, course = create(client)
    endpoint = url + '/translations'
    exported = client.get(endpoint + '/export.csv?target=de', headers=ADMIN)
    rows = list(csv.DictReader(io.StringIO(exported.data.decode('utf-8-sig'))))
    out = io.StringIO(newline='')
    writer = csv.DictWriter(out, fieldnames=rows[0].keys())
    writer.writeheader()
    for row in rows:
        if row['field_key'] in ('startPage.title', 'mod.station.title'):
            writer.writerow({**row, 'target_de': 'Grüße'})
    response = client.post(endpoint + '/import?target=de', headers=ADMIN,
                           data={'file': (io.BytesIO(out.getvalue().encode('mac_roman')), 'legacy.csv')})
    assert response.status_code == 400
    assert guidance in response.json['error'] and 'CSV UTF-8' in response.json['error']
    saved = client.get(url, headers=ADMIN).json['expedition']
    assert saved['revision'] == course['revision']
    assert saved['startPage']['title']['de'] == 'Hallo' and saved['modules'][0]['title']['de'] == 'Eins'


def test_translation_upload_accepts_two_mib_including_a_complete_last_row_and_refuses_a_larger_file(academy):
    client = academy.client
    course = draft()
    course['startPage']['subtitle'] = {'nl': 'Lees verder'}
    created = client.post(LIBRARY, headers=ADMIN, json=course)
    assert created.status_code == 201
    url = LIBRARY + '/' + created.json['expedition']['id']
    endpoint = url + '/translations/import?target=de'
    header = b'field_key,target_de\n'
    row = b'startPage.subtitle,Lesen Sie weiter\n'
    limit = 2 * 1024 * 1024
    contents = header + b'\n' * (limit - len(header) - len(row)) + row
    accepted = client.post(endpoint, headers=ADMIN, data={'file': (io.BytesIO(contents), 'full.csv')})
    assert accepted.status_code == 200, accepted.json
    assert accepted.json['appliedCount'] == 1
    assert accepted.json['expedition']['startPage']['subtitle']['de'] == 'Lesen Sie weiter'
    refused = client.post(endpoint, headers=ADMIN, data={'file': (io.BytesIO(contents + b'\n'), 'larger.csv')})
    assert refused.status_code == 413 and 'CSV' in refused.json['error']
    assert client.get(url, headers=ADMIN).json['expedition']['revision'] == accepted.json['expedition']['revision']


@pytest.mark.parametrize('malformation', ['missing version header', 'missing version cell', 'extra cell'])
def test_incomplete_translation_spreadsheet_cannot_write_a_partial_result(academy, malformation):
    client = academy.client
    url, course = create(client)
    endpoint = url + '/translations'
    exported = client.get(endpoint + '/export.csv?target=de', headers=ADMIN)
    rows = list(csv.reader(io.StringIO(exported.data.decode('utf-8-sig'))))
    headings = rows[0]
    row = next(item for item in rows[1:] if item[0] == 'startPage.title')
    row[headings.index('target_de')] = 'Nieuwe vertaling'
    if malformation == 'missing version header':
        index = headings.index('source_version')
        headings.pop(index)
        row.pop(index)
    elif malformation == 'missing version cell':
        row[headings.index('source_version')] = ''
    else:
        row.append('Een extra cel door een verkeerd scheidingsteken')
    out = io.StringIO()
    csv.writer(out).writerows([headings, row])
    refused = client.post(endpoint + '/import?target=de', headers=ADMIN, json={'csv': out.getvalue()})
    assert refused.status_code == 400, refused.json
    assert client.get(url, headers=ADMIN).json['expedition']['revision'] == course['revision']


@pytest.mark.parametrize('language,notice', [('nl', 'Kopieer'), ('de', 'Kopieren Sie')])
def test_old_translation_tab_gets_localized_recovery_before_reloading(academy, language, notice):
    client = academy.client
    client.set_cookie('xped-language', language)
    url, course = create(client)
    response = client.post(url + '/translations', headers=ADMIN, json={
        'targetLanguage': 'de', 'textUpdates': {'startPage.title': 'Unsaved text'},
    })
    assert response.status_code == 409
    assert notice in response.json['error']
    assert response.json['conflicts']['text'] == ['startPage.title']
    stored = client.get(url, headers=ADMIN).json['expedition']
    assert stored['revision'] == course['revision'] and stored['startPage']['title']['de'] == 'Hallo'


@pytest.mark.parametrize('academy', ['retried'], indirect=True)
def test_translation_review_changes_are_scoped_checked_and_repeatable(academy):
    url, _ = create(academy.client)
    title = 'startPage.title'

    def save(text, review, *, original='Hallo', baseline=False, language='de'):
        return academy.client.post(url + '/translations', headers=ADMIN, json={
            'targetLanguage': language, 'textUpdates': {title: text}, 'reviewUpdates': {title: review},
            'originals': {'text': {title: {'source': 'Welkom', 'target': original, 'needsReview': baseline}}},
        })

    flagged = save('Hallo', True)
    assert flagged.status_code == 200
    assert flagged.json['expedition']['startPage']['title']['_review'] == {'de': True}
    assert save('Hallo', True).json['unchanged']
    # A pending edit from a tab that did not see the flag must not silently clear it.
    stale = save('Neue Fassung', False)
    assert stale.status_code == 409
    assert stale.json['conflicts']['text'] == [title]
    assert save('Hallo', False, baseline=True).status_code == 200
    assert save('Hallo', False, baseline=True).json['unchanged']
    assert save('Neue Fassung', True).status_code == 200
    assert save('Hallo', False, baseline=True).status_code == 409
    assert save('Welkom', True, original='Welkom', language='nl').status_code == 400
    assert save(' ', True, original='Neue Fassung', baseline=True).status_code == 400
    assert save('Text', 'yes', original='Neue Fassung', baseline=True).status_code == 400
    assert academy.client.post(url + '/translations', headers=ADMIN, json={
        'targetLanguage': 'de', 'reviewUpdates': {title: False},
    }).status_code == 400
    saved = academy.client.get(url, headers=ADMIN).json['expedition']['startPage']['title']
    assert saved['de'] == 'Neue Fassung' and saved['_review'] == {'de': True}


def test_reversed_editor_checks_the_visible_reference_before_replacing_the_original_text(academy):
    url, _ = create(academy.client)
    title = 'startPage.title'
    changed = academy.client.post(url + '/translations', headers=ADMIN, json={
        'targetLanguage': 'de', 'textUpdates': {title: 'Guten Tag'},
        'originals': {'text': {title: {'source': 'Welkom', 'target': 'Hallo'}}},
    })
    assert changed.status_code == 200
    stale = academy.client.post(url + '/translations', headers=ADMIN, json={
        'targetLanguage': 'nl', 'textUpdates': {title: 'Hallo daar'},
        'originals': {'text': {title: {'source': 'Welkom', 'target': 'Welkom', 'reference': 'Hallo'}}},
    })
    assert stale.status_code == 409
    assert stale.json['conflicts']['text'] == [title]
    assert stale.json['expedition']['startPage']['title']['nl'] == 'Welkom'
