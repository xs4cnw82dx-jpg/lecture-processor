"""The shared library of drawings: what authors keep, sort, change, remove and put back."""
import json
from pathlib import Path
from xml.etree import ElementTree as ET

import pytest

from lecture_processor.domains.elearning import model
from lecture_processor.services import elearning_service as studio
from scripts.academy_preview import academy_preview
from tests.test_elearning_api import MemoryStore

API = '/api/academy/drawings'
FOLDERS = '/api/academy/drawing-folders'
MANIFEST = json.loads((Path(__file__).resolve().parents[1] / 'templates/xped_starters/drawings/bibliotheek.json').read_text())
WIDE = ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1120 500"><title>Zon</title>'
        '<rect width="1120" height="500" fill="#FAF8F4"/><circle cx="560" cy="250" r="120" fill="#FFD617"/>'
        '<text x="560" y="460" font-size="32" text-anchor="middle" fill="#062940">Zon</text></svg>')


@pytest.fixture()
def library(tmp_path, monkeypatch):
    db = MemoryStore()
    monkeypatch.setattr(studio, '_store', lambda _rt: db)
    with academy_preview(tmp_path / 'firebase.json') as app:
        runtime = app.extensions['lecture_processor']['runtime']

        def verify(req):
            uid = req.headers['Authorization'].removeprefix('Bearer ')
            return {'uid': uid, 'email': uid + '@example.test', 'email_verified': True}
        monkeypatch.setattr(runtime, 'verify_firebase_token', verify)
        for uid in ('author', 'colleague'):
            db.put(studio._author_key(uid + '@example.test'), {'email': uid + '@example.test'})
        yield app.test_client(), db


def headers(uid='author'):
    return {'Authorization': 'Bearer ' + uid}


def listing(client, uid='author'):
    response = client.get(API, headers=headers(uid))
    assert response.status_code == 200
    return response.json


def test_every_drawing_that_came_with_the_academy_is_in_its_folder_once(library):
    client, _ = library
    first = listing(client)
    folders = {folder['name']: folder for folder in first['folders']}
    assert set(folders) == {entry['name'] for entry in MANIFEST['folders']}
    assert len(first['drawings']) == len(MANIFEST['drawings'])
    assert folders['Plaatjesvraag']['count'] == 3
    assert all(drawing['svgMarkup'].startswith('<svg') and drawing['builtIn'] for drawing in first['drawings'])
    upright = next(drawing for drawing in first['drawings'] if drawing['title'] == 'Een inbraaksensor die te gevoelig staat')
    assert 'viewBox="0 0 720 900"' in upright['svgMarkupMobile']
    # A colleague sees the same library, and asking again adds nothing.
    assert listing(client, 'colleague') == first


def test_only_authors_open_the_library(library):
    client, _ = library
    assert client.get(API).status_code == 401
    assert client.get(API, headers=headers('visitor')).status_code == 403
    assert client.post(API, json={'title': 'Zon', 'svgMarkup': WIDE}, headers=headers('visitor')).status_code == 403


def test_pasted_code_is_kept_without_what_is_not_allowed_and_the_author_hears_what_went(library):
    client, db = library
    folder = client.post(FOLDERS, json={'name': ' Natuur '}, headers=headers()).json['folder']
    pasted = WIDE.replace('<circle', '<script>alert(1)</script><circle class="zon" style="opacity:.5"')
    response = client.post(API, json={'title': ' Zon ', 'folder': folder['id'], 'alt': 'Een gele zon.', 'svgMarkup': pasted},
                           headers=headers())
    assert response.status_code == 201
    saved = response.json['drawing']
    assert saved['title'] == 'Zon' and saved['folder'] == folder['id'] and 'updatedBy' not in saved
    assert db.get('academy_drawings/' + saved['id'])['updatedBy'] == 'author@example.test'
    assert response.json['removed'] == ['class', 'script', 'style']
    assert 'script' not in saved['svgMarkup'] and 'fill="#FFD617"' in saved['svgMarkup']
    assert db.get('academy_drawings/' + saved['id'])['svgMarkup'] == saved['svgMarkup']
    assert next(item for item in listing(client)['folders'] if item['id'] == folder['id'])['count'] == 1


@pytest.mark.parametrize('body, reason', [
    ({'title': '', 'svgMarkup': WIDE}, 'title'),
    ({'title': 'x' * 81, 'svgMarkup': WIDE}, 'title'),
    ({'title': 'Zon', 'svgMarkup': 'Hier is je tekening!'}, 'starts with <svg'),
    ({'title': 'Zon', 'svgMarkup': ''}, 'Paste the code'),
    ({'title': 'Zon', 'svgMarkup': WIDE.replace('</svg>', '<rect/>' * 7000 + '</svg>')}, '45000'),
    ({'title': 'Zon', 'svgMarkup': WIDE, 'folder': 'map_bestaat_niet'}, 'folder'),
])
def test_a_drawing_that_cannot_be_kept_is_refused_with_a_reason(library, body, reason):
    client, _ = library
    response = client.post(API, json=body, headers=headers())
    assert response.status_code in (400, 404)
    assert reason in response.json['error']


def test_a_removed_drawing_waits_until_it_is_put_back_or_removed_for_good(library, monkeypatch):
    client, db = library
    made = client.post(API, json={'title': 'Zon', 'svgMarkup': WIDE}, headers=headers()).json['drawing']
    url = API + '/' + made['id']
    changed = client.put(url, json={'title': 'Zon op', 'svgMarkup': WIDE.replace('#FFD617', '#1fe4a9')}, headers=headers('colleague'))
    assert changed.status_code == 200 and 'updatedBy' not in changed.json['drawing']
    assert db.get('academy_drawings/' + made['id'])['updatedBy'] == 'colleague@example.test'
    monkeypatch.setattr(studio, 'now', lambda: 1600000000.0)
    assert client.delete(url, headers=headers()).json == {'removed': True}
    state = listing(client)
    assert made['id'] not in [item['id'] for item in state['drawings']]
    assert [item['title'] for item in state['removed']] == ['Zon op']
    assert client.delete(url, headers=headers('colleague')).json == {'removed': True}
    old = {'trashVersion': state['removed'][0]['trashVersion']}
    assert listing(client)['removed'][0]['trashVersion'] == old['trashVersion']
    assert client.put(url, json={'title': 'Nee', 'svgMarkup': WIDE}, headers=headers()).status_code == 409
    assert client.post(url + '/restore', headers=headers()).json['drawing']['title'] == 'Zon op'
    assert client.delete(url + '/purge', headers=headers(), json=old).status_code == 409
    assert client.delete(url, headers=headers()).status_code == 200
    assert client.delete(url + '/purge', headers=headers(), json={}).status_code == 400
    assert client.delete(url + '/purge', headers=headers(), json=old).status_code == 409
    current = {'trashVersion': listing(client)['removed'][0]['trashVersion']}
    assert client.delete(url + '/purge', headers=headers('visitor'), json=current).status_code == 403
    assert client.delete(url + '/purge', headers=headers(), json=current).json == {'deleted': True}
    assert client.delete(url + '/purge', headers=headers(), json=current).json == {'deleted': True}
    assert db.get('academy_drawings/' + made['id']) is None


def test_a_drawing_already_in_the_trash_can_be_removed_for_good(library):
    client, db = library
    first = listing(client)['drawings'][0]
    url = API + '/' + first['id']
    path = 'academy_drawings/' + first['id']
    db.put(path, dict(db.get(path), deletedAt=1234567890.125))
    removed = listing(client)['removed'][0]
    assert client.delete(url + '/purge', json={'trashVersion': removed['trashVersion']}, headers=headers()).status_code == 200
    assert first['id'] not in [item['id'] for item in listing(client)['drawings'] + listing(client)['removed']]


def test_removing_a_folder_keeps_its_drawings_and_a_folder_can_be_renamed(library):
    client, _ = library
    folder = client.post(FOLDERS, json={'name': 'Oefenen'}, headers=headers()).json['folder']
    made = client.post(API, json={'title': 'Zon', 'svgMarkup': WIDE, 'folder': folder['id']}, headers=headers()).json['drawing']
    assert client.patch(FOLDERS + '/' + folder['id'], json={'name': 'Bewegen'}, headers=headers()).json['folder']['name'] == 'Bewegen'
    assert client.patch(FOLDERS + '/' + folder['id'], json={'name': ' '}, headers=headers()).status_code == 400
    assert client.delete(FOLDERS + '/' + folder['id'], headers=headers()).status_code == 200
    state = listing(client)
    assert folder['id'] not in [item['id'] for item in state['folders']]
    assert next(item for item in state['drawings'] if item['id'] == made['id'])['folder'] == ''


def test_folder_color_is_shared_and_independent_of_name_or_localisation(library):
    client, db = library
    folder = client.post(FOLDERS, json={'name': 'Natuur', 'color': '#1FE4A9'}, headers=headers()).json['folder']
    path = FOLDERS + '/' + folder['id']
    assert folder['color'] == '#1fe4a9'
    assert client.patch(path, json={'name': 'Buiten'}, headers=headers()).json['folder']['color'] == folder['color']
    assert client.patch(path, json={'color': 'url(x)'}, headers=headers()).status_code == 400
    assert client.patch(path, json={}, headers=headers()).status_code == 400
    seen = next(row for row in listing(client, 'colleague')['folders'] if row['id'] == folder['id'])
    assert seen['color'] == folder['color'] and seen['name'] == 'Buiten'
    updated = client.patch(path, json={'name': 'Binnen', 'color': '#062940'}, headers=headers()).json['folder']
    assert updated['name'] == 'Binnen' and updated['color'] == '#062940'
    assert 'color' not in client.patch(path, json={'color': ''}, headers=headers()).json['folder']
    db.put('academy_drawing_folders/map_oud', {'name': 'Uit cursussen', 'names': {'de': 'Aus Kursen'}})
    assert client.patch(FOLDERS + '/map_oud', json={'color': '#ffffff'}, headers=headers()).status_code == 200
    assert db.get('academy_drawing_folders/map_oud')['names']['de'] == 'Aus Kursen'


def test_animation_filter_indexes_sanitised_wide_and_phone_tracks_and_keeps_old_artwork(library):
    client, db = library
    def art(track):
        return WIDE.replace('fill="#FFD617"/>', 'fill="#FFD617">' + track + '</circle>')

    pulse = art('<animate attributeName="r" from="120" to="140" dur="2s"/>')
    db.put('academy_drawings/tek_oud', {'title': 'Eerder', 'updatedAt': 44, 'svgMarkup': pulse})
    for track in ('<animate attributeName="r" from="1" to="1.0" dur="1s"/>',
                  '<animate attributeName="r" from="2" to="1" dur="0ms"/>',
                  '<animate attributeName="r" from="2" to="1" dur="0"/>',
                  '<animate attributeName="unknown" from="2" to="1" dur="1s"/>',
                  '<animateTransform attributeName="transform" type="translate" values="0;5" repeatCount="0" dur="2s"/>'):
        invalid = client.post(API, json={'title': 'Stil', 'svgMarkup': art(track)}, headers=headers())
        assert invalid.json['drawing']['isAnimated'] is False
    clock = art('<animate attributeName="r" from="18" to="56" dur="4" repeatCount="indefinite"/>')
    timed = client.post(API, json={'title': 'Vier seconden', 'svgMarkup': clock}, headers=headers()).json['drawing']
    assert timed['isAnimated'] and 'dur="4"' in timed['svgMarkup']
    moving = art('<animateTransform attributeName="transform" type="rotate" values="0 5 1;90 5 1" dur="500ms"/>')
    made = client.post(API, json={'title': 'Zon', 'svgMarkup': WIDE, 'svgMarkupMobile': moving}, headers=headers()).json['drawing']
    assert made['isAnimated'] is True
    listed = {row['id']: row for row in client.get(API + '?light=1', headers=headers()).json['drawings']}
    assert listed['tek_oud']['isAnimated'] and listed[made['id']]['isAnimated']
    assert listed[timed['id']]['isAnimated']
    assert 'svgMarkupMobile' not in listed[made['id']]
    older = db.get('academy_drawings/tek_oud')
    assert older['updatedAt'] == 44 and older['svgMarkup'] == pulse and older['isAnimated']
    changed = client.put(API + '/' + made['id'], json={'title': 'Zon', 'svgMarkup': WIDE}, headers=headers())
    assert changed.json['drawing']['isAnimated'] is False


def test_the_light_list_leaves_out_the_code_which_a_page_asks_for_when_it_shows_a_drawing(library):
    client, _ = library
    full = listing(client)
    light = client.get(API + '?light=1', headers=headers()).json
    assert [item['id'] for item in light['drawings']] == [item['id'] for item in full['drawings']]
    assert light['folders'] == full['folders']
    assert all('svgMarkup' not in item and item['title'] and item['updatedAt'] for item in light['drawings'])
    first, second = full['drawings'][:2]
    asked = client.get(API + '?ids=' + ','.join([second['id'], first['id'], 'tek_weg']), headers=headers()).json['drawings']
    assert [item['id'] for item in asked] == [second['id'], first['id']]
    assert asked[1]['svgMarkup'] == first['svgMarkup'] and asked[0]['svgMarkupMobile'] == second['svgMarkupMobile']
    assert client.get(API + '/' + first['id'], headers=headers()).json['drawing'] == first
    assert client.get(API + '/tek_weg', headers=headers()).status_code == 404
    assert client.get(API + '/' + first['id'], headers=headers('visitor')).status_code == 403


def test_a_second_visit_reads_no_starter_files_and_writes_nothing(library, monkeypatch):
    from lecture_processor.blueprints import academy_drawings
    client, db = library
    listing(client)
    writes = []
    monkeypatch.setattr(academy_drawings, '_starter_markup', lambda *_: pytest.fail('starter files were read again'))
    monkeypatch.setattr(db, 'atomic', lambda operation: writes.append(operation))
    assert len(client.get(API + '?light=1', headers=headers()).json['drawings']) == len(MANIFEST['drawings'])
    assert writes == []


def test_thumbnail_requests_use_one_ordered_batch(library, monkeypatch):
    client, db = library
    ids = [row['id'] for row in listing(client)['drawings'][:2]]
    paths = []
    get_many = db.get_many

    def batch(requested, **kwargs):
        requested = list(requested)
        paths.append(requested)
        return dict(reversed(list(get_many(requested, **kwargs).items())))

    monkeypatch.setattr(db, 'get_many', batch)
    requested = [ids[1], 'tek_missing', ids[0], ids[1]]
    result = client.get(API, query_string={'ids': ','.join(requested)}, headers=headers())
    assert [row['id'] for row in result.json['drawings']] == [ids[1], ids[0]]
    assert paths == [['academy_drawings/' + key for key in requested[:3]]]


def test_removing_a_folder_preserves_a_concurrent_move_and_can_resume(library, monkeypatch):
    client, db = library
    old = client.post(FOLDERS, json={'name': 'Oud'}, headers=headers()).json['folder']['id']
    new = client.post(FOLDERS, json={'name': 'Nieuw'}, headers=headers()).json['folder']['id']
    fields = {'title': 'Zon', 'svgMarkup': WIDE, 'folder': old}
    drawing = client.post(API, json=fields, headers=headers()).json['drawing']['id']
    other = client.post(API, json=dict(fields, title='Maan'), headers=headers()).json['drawing']['id']
    store_list = db.list
    def concurrent_move(collection, *args, **kwargs):
        found = store_list(collection, *args, **kwargs)
        if collection == 'academy_drawings' and args[:2] == ('folder', old):
            db.update_fields('academy_drawings/' + drawing, {'folder': new})
        return found

    monkeypatch.setattr(db, 'list', concurrent_move)
    assert client.delete(FOLDERS + '/' + old, headers=headers()).status_code == 200
    assert db.get('academy_drawings/' + drawing)['folder'] == new
    assert db.get('academy_drawings/' + other)['folder'] == ''
    # A previous request closed this folder and was interrupted before unfiling its drawings.
    db.put('academy_drawing_folders/' + old, {'name': 'Oud', 'deleting': True})
    db.update_fields('academy_drawings/' + other, {'folder': old, 'deletedAt': 1})
    assert client.post(API, json=fields, headers=headers()).status_code == 404
    assert client.patch(FOLDERS + '/' + old, json={'name': 'Te laat'}, headers=headers()).status_code == 409
    assert client.post(API + '/' + other + '/restore', headers=headers()).json['drawing']['folder'] == ''
    assert client.delete(FOLDERS + '/' + old, headers=headers()).status_code == 200


@pytest.mark.parametrize('closing', [True, False])
def test_new_catalog_entries_do_not_repopulate_a_removed_default_folder(library, closing):
    client, db = library
    listing(client)
    entry = MANIFEST['drawings'][0]
    key, folder = entry['key'], 'map_' + entry['folder']
    # A later manifest adds one entry to a folder the author has removed or is removing.
    marker = db.get('academy_meta/drawings_seeded')
    marker['keys'].remove(key)
    db.put('academy_meta/drawings_seeded', marker)
    db.delete('academy_drawings/tek_' + key)
    folder_path = 'academy_drawing_folders/' + folder
    if closing:
        db.update_fields(folder_path, {'deleting': True})
    else:
        db.delete(folder_path)
    assert listing(client)
    assert db.get('academy_drawings/tek_' + key)['folder'] == ''
    assert bool(db.get(folder_path)) == closing


def test_interrupted_folder_removals_are_discoverable_and_free_their_slots(library):
    client, db = library
    before = listing(client)
    made = client.post(FOLDERS, json={'name': 'In behandeling'}, headers=headers()).json['folder']
    drawing = client.post(API, json={'title': 'Zon', 'svgMarkup': WIDE, 'folder': made['id']}, headers=headers()).json['drawing']
    db.update_fields('academy_drawing_folders/' + made['id'], {'deleting': True})
    for index in range(60 - len(before['folders']) - 1):
        db.put(f'academy_drawing_folders/map_oud_{index}', {'name': str(index), 'deleting': True})
    assert client.post(FOLDERS, json={'name': 'Nieuwe map'}, headers=headers()).status_code == 201
    state = listing(client)
    assert made['id'] not in {row['id'] for row in state['folders']}
    assert {'id': made['id'], 'name': made['name']} in state['closingFolders']
    assert client.delete(FOLDERS + '/' + made['id'], headers=headers()).status_code == 200
    after = listing(client)
    assert made['id'] not in {row['id'] for row in after['closingFolders']}
    assert next(row for row in after['drawings'] if row['id'] == drawing['id'])['folder'] == ''


def test_a_drawing_changed_by_someone_else_after_it_was_opened_is_not_overwritten(library):
    client, db = library
    made = client.post(API, json={'title': 'Zon', 'svgMarkup': WIDE}, headers=headers()).json['drawing']
    url = API + '/' + made['id']
    mine = {'title': 'Mijn zon', 'svgMarkup': WIDE, 'baseUpdatedAt': made['updatedAt']}
    theirs = client.put(url, json={'title': 'Hun zon', 'svgMarkup': WIDE, 'baseUpdatedAt': made['updatedAt']}, headers=headers('colleague'))
    assert theirs.status_code == 200
    refused = client.put(url, json=mine, headers=headers())
    assert refused.status_code == 409 and refused.json['code'] == 'drawing_changed'
    assert refused.json['drawing']['title'] == 'Hun zon' and 'svgMarkup' not in refused.json['drawing']
    assert db.get('academy_drawings/' + made['id'])['title'] == 'Hun zon'
    # Starting from the newest version works, and a page from before this check still saves.
    latest = dict(mine, baseUpdatedAt=theirs.json['drawing']['updatedAt'])
    assert client.put(url, json=latest, headers=headers()).json['drawing']['title'] == 'Mijn zon'
    assert client.put(url, json={'title': 'Oud', 'svgMarkup': WIDE}, headers=headers()).status_code == 200
    assert client.put(url, json=dict(mine, baseUpdatedAt='gisteren'), headers=headers()).status_code == 400


def test_a_scale_keeps_the_colours_the_author_chose_and_a_drawing_knows_where_it_came_from():
    course = model.validate_authored_expedition({'title': 'Kleur', 'defaultLanguage': 'nl', 'enabledLanguages': ['nl'], 'modules': [{
        'id': 'mod_a', 'title': {'nl': 'Station'}, 'steps': [{'id': 's1', 'title': {'nl': 'Stap'}, 'blocks': [
            {'id': 'b1', 'type': 'balance_scale', 'data': {'factors': [], 'colors': {
                'loadText': '#FFB3AB', 'loadPan': 'red', 'resourcePan': '#12ab', 'onbekend': '#000000'}}},
            {'id': 'b2', 'type': 'custom_visual', 'data': {'preset': 'custom-svg', 'svgMarkup': WIDE, 'libraryId': 'tek_zon'}},
            {'id': 'b3', 'type': 'balance_scale', 'data': {'factors': []}},
        ]}]}]})
    blocks = course['modules'][0]['steps'][0]['blocks']
    assert blocks[0]['data']['colors'] == {'loadText': '#ffb3ab'}
    assert blocks[1]['data']['libraryId'] == 'tek_zon'
    # A scale without chosen colours stays exactly as before.
    assert 'colors' not in blocks[2]['data']


def test_text_offsets_are_limited_to_numeric_positions_on_academy_text(library):
    client, _ = library
    code = ('<svg viewBox="0 0 300 200"><text x="10" y="12" dx="-1.5">Een'
            '<tspan dy="1.25em" font-weight="700">woord</tspan><tspan dx="other">!</tspan>'
            '</text><rect dy="10" width="100" height="100"/></svg>')
    # Outside the Academy, the original filter stays in effect.
    original = model.sanitize_svg_markup(code)
    assert ' dx=' not in original and ' dy=' not in original
    result = client.post(API, json={'title': 'Regels', 'svgMarkup': code}, headers=headers())
    assert result.status_code == 201
    saved = result.json['drawing']['svgMarkup']
    assert ' dx="-1.5"' in saved and ' dy="1.25em"' in saved and 'font-weight="700"' in saved
    assert ' dx="other"' not in saved and ' dy="10"' not in saved
    assert result.json['removed'] == ['dx', 'dy']
    assert model.sanitize_svg_markup(code) == original


def test_drawing_emphasis_accepts_only_the_academy_text_settings(library):
    client, _ = library
    code = ('<svg viewBox="0 0 300 200"><text x="10" y="12" font-style="italic" text-decoration="underline">Een '
            '<tspan font-style="normal" text-decoration="none">woord</tspan>'
            '<tspan font-style="oblique" text-decoration="underline overline">!</tspan>'
            '<tspan font-style="url(#x)" text-decoration="var(--line)">?</tspan></text>'
            '<rect font-style="italic" text-decoration="underline" width="100" height="100"/></svg>')
    result = client.post(API, json={'title': 'Nadruk', 'svgMarkup': code}, headers=headers())
    assert result.status_code == 201
    text, shape = ET.fromstring(result.json['drawing']['svgMarkup'])
    assert text.get('font-style') == 'italic' and text.get('text-decoration') == 'underline'
    assert text[0].get('font-style') == 'normal' and text[0].get('text-decoration') == 'none'
    for node in (text[1], text[2], shape):
        assert node.get('font-style') is None and node.get('text-decoration') is None
    assert result.json['removed'] == ['font-style', 'text-decoration']
    assert 'font-style=' not in model.sanitize_svg_markup(code)
    assert 'text-decoration=' not in model.sanitize_svg_markup(code)


def test_academy_positions_survive_slide_and_translation_saves_without_changing_shared_defaults():
    code = WIDE.replace('Zon</text>', 'Zon<tspan x="560" dy="32" font-style="italic" '
                        'text-decoration="underline">aan zee</tspan></text>')
    raw = {'id': 'b1', 'type': 'custom_visual', 'data': {'preset': 'custom-svg', 'svgMarkup': code}}
    pictures = {'id': 'b2', 'type': 'image_cards', 'data': {'options': [{'id': 'opt', 'svgMarkup': code}]}}
    course = {'title': 'Zon', 'defaultLanguage': 'nl', 'enabledLanguages': ['nl', 'de'], 'modules': [{
        'id': 'mod_a', 'title': {'nl': 'Station'}, 'steps': [
            {'id': 's1', 'title': {'nl': 'Stap'}, 'blocks': [raw, pictures]},
        ]}]}
    for academy in (False, True):
        stored = model.validate_authored_expedition(course, academy=academy)
        translated = model.apply_translation_patch(stored, 'de', {}, {
            'b1': {'svgMarkup': code, 'svgMarkupMobile': code},
        }, canonical_source=academy)
        saved = model.validate_authored_expedition(translated, academy=academy)
        visual, cards = saved['modules'][0]['steps'][0]['blocks']
        german = visual['data']['drawingOverrides']['de']
        for markup in (visual['data']['svgMarkup'], cards['data']['options'][0]['svgMarkup'],
                       german['svgMarkup'], german['svgMarkupMobile']):
            assert ('dy="32"' in markup) == academy
            assert ('font-style="italic"' in markup) == academy
            assert ('text-decoration="underline"' in markup) == academy
