"""Stored courses keep their identities, titles and translations when steps move, collide or are repaired."""
import csv
import io
from copy import deepcopy

import pytest

from tests.support.elearning_studio import ADMIN, LIBRARY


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
def test_unrelated_step_saves_and_renames_keep_all_course_title_languages(course_host, send_localized):
    client = course_host.client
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


def test_stored_triple_can_be_repaired_one_collision_at_a_time(course_host):
    client = course_host.client
    url, course = create(client)
    path = 'elearning_expeditions/' + course['id']
    legacy = course_host.store.get(path)
    blocks = legacy['modules'][0]['steps'][0]['blocks']
    blocks.extend([deepcopy(blocks[0]), deepcopy(blocks[0])])
    course_host.store.put(path, legacy)
    lease = client.post(url + '/lease', headers=ADMIN, json={'action': 'acquire'}).json['lease_token']
    for new_id in ('video-two', 'video-three'):
        loaded = client.get(url, headers=ADMIN).json['expedition']
        ids = loaded['modules'][0]['steps'][0]['blocks']
        next(block for block in reversed(ids) if block['id'] == 'video')['id'] = new_id
        assert edit(client, url, loaded, lease).status_code == 200
    assert client.post(url + '/duplicate', headers=ADMIN, json={}).status_code == 201


def test_reordering_and_moving_an_intact_step_with_a_legacy_collision_remains_possible(course_host):
    client = course_host.client
    url, course = create(client)
    path = 'elearning_expeditions/' + course['id']
    legacy = course_host.store.get(path)
    step = legacy['modules'][0]['steps'][0]
    step['blocks'].append(deepcopy(step['blocks'][0]))
    legacy['modules'].append({**deepcopy(legacy['modules'][0]), 'id': 'elsewhere', 'steps': []})
    course_host.store.put(path, legacy)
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


@pytest.mark.parametrize('keep_original', [True, False])
def test_a_new_step_at_a_legacy_steps_slot_does_not_inherit_its_translation_review(course_host, keep_original):
    client = course_host.client
    url, course = create(client)
    path = 'elearning_expeditions/' + course['id']
    original = course_host.store.get(path)
    steps = original['modules'][0]['steps']
    original_step = steps[0]
    del original_step['id']
    original_step['title']['_review'] = {'de': True}
    known = deepcopy(original_step)
    known.update(id='known-step', blocks=[], title={'nl': 'Bekend', 'de': 'Bekannt', 'en': ''})
    steps.append(known)
    course_host.store.put(path, original)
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


def test_a_duplicated_parent_can_be_repaired_before_its_children(course_host):
    client = course_host.client
    url, course = create(client)
    path = 'elearning_expeditions/' + course['id']
    legacy = course_host.store.get(path)
    steps = legacy['modules'][0]['steps']
    steps.append(deepcopy(steps[0]))
    course_host.store.put(path, legacy)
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


@pytest.mark.parametrize('prefix,invalid', [(b'', b'\x81'), (b'\xef\xbb\xbf', b'\xfc')])
def test_undecodable_csv_upload_is_rejected_without_writing_replacement_characters(course_host, prefix, invalid):
    client = course_host.client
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
