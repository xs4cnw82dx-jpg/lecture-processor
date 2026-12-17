"""Every drawing in an Academy course also stands in the shared library, and stays there when the course is erased."""
import copy
import json
import logging
from pathlib import Path

import pytest
from google.api_core.exceptions import ServiceUnavailable

from lecture_processor.domains.elearning import model
from lecture_processor.services import academy_drawing_library as library, academy_trash, elearning_service as service
from tests.test_academy_drawings import WIDE
from tests.test_academy_server_audit import ADMIN, LIBRARY, academy, who  # noqa: F401
from tests.test_elearning_api import _create_sample, auth_headers
from tests.test_elearning_api import setup as setup_fixture

DRAWINGS = '/api/academy/drawings'
DRAWINGS_ROOT = Path(__file__).resolve().parents[1] / 'templates/xped_starters/drawings'
UPRIGHT = WIDE.replace('0 0 1120 500', '0 0 720 900').replace('width="1120" height="500"', 'width="720" height="900"')
GREEN = WIDE.replace('#FFD617', '#1fe4a9')
setup = setup_fixture
# Each Academy scenario also runs with every transaction run twice, as Firestore does after a conflict.
twice = pytest.mark.parametrize('academy', ['single', 'retried'], indirect=True)


def drawing_block(block_id='blk_zon', markup=WIDE, **data):
    return {'id': block_id, 'type': 'custom_visual',
            'data': {'preset': 'custom-svg', 'svgMarkup': markup, 'alt': {'nl': 'Een gele zon.'}, **data}}


def payload(blocks, title='Pijn begrijpen'):
    return {'title': title, 'defaultLanguage': 'nl', 'enabledLanguages': ['nl', 'de'], 'modules': [{
        'id': 'mod_a', 'title': {'nl': 'Station A'}, 'visibleToLearners': True,
        'steps': [{'id': 's1', 'title': {'nl': 'Het alarm'}, 'blocks': blocks}]}]}


def create(client, blocks, title='Pijn begrijpen', headers=ADMIN):
    made = client.post(LIBRARY, json=payload(blocks, title), headers=headers)
    assert made.status_code == 201, made.json
    return made.json['expedition']


def edit(client, course_id, change, headers=ADMIN):
    url = f'{LIBRARY}/{course_id}'
    token = client.post(url + '/lease', headers=headers, json={'action': 'acquire'}).json['lease_token']
    course = client.get(url, headers=headers).json['expedition']
    change(course)
    saved = client.put(url, headers=headers, json={**course, 'lease_token': token, 'base_revision': course['revision']})
    assert saved.status_code == 200, saved.json
    return saved.json['expedition']


def blocks_of(course):
    return [block for module in course['modules'] for step in module['steps'] for block in step['blocks']]


def set_markup(block_id, markup, **data):
    def change(course):
        block = next(block for block in blocks_of(course) if block['id'] == block_id)
        block['data'].update(svgMarkup=markup, **data)
    return change


def from_courses(store):
    """Every entry a course made by itself, removed ones included."""
    return {row['_id']: row for row in store.list('academy_drawings', limit=None) if row.get('fromCourse')}


def listing(client, **cookies):
    for name, value in cookies.items():
        client.set_cookie(name, value)
    response = client.get(DRAWINGS, headers=ADMIN)
    assert response.status_code == 200
    return response.json


@twice
def test_stored_animation_and_language_variants_survive_removing_the_block(academy):  # noqa: F811
    client, store = academy.client, academy.store
    motion = {'trigger': 'click', 'delay': 1.5, 'duration': 4, 'loop': True}
    track = '<animate attributeName="opacity" from="0" to="1" dur="4s"/>'
    animated = WIDE.replace('</svg>', track + '</svg>')
    german = {'svgMarkup': animated.replace('Zon', 'Sonne'), 'svgMarkupMobile': UPRIGHT.replace('Zon', 'Sonne')}
    course = create(client, [])
    url = f"{LIBRARY}/{course['id']}"
    token = client.post(url + '/lease', headers=ADMIN, json={'action': 'acquire'}).json['lease_token']
    course['modules'][0]['steps'][0]['blocks'] = [
        drawing_block(markup=animated, svgMarkupMobile=UPRIGHT, drawingOverrides={'de': german}, motion=motion)]
    saved = client.put(url, headers=ADMIN, json={**course, 'lease_token': token, 'base_revision': course['revision']})
    assert saved.status_code == 200
    drawing_id = library.auto_id(f"{course['id']}:blk_zon")
    assert saved.json['drawingRetention'] == {'state': 'saved', 'id': drawing_id}
    entry = client.get(f'{DRAWINGS}/{drawing_id}', headers=ADMIN).json['drawing']
    assert entry['motion'] == motion
    assert entry['svgMarkup'] == model.sanitize_svg_markup(animated) and '<animate ' in entry['svgMarkup']
    assert entry['svgMarkupMobile'] == model.sanitize_svg_markup(UPRIGHT)
    next_course = saved.json['expedition']
    next_course['modules'][0]['steps'][0]['blocks'].clear()
    removed = client.put(url, headers=ADMIN, json={**next_course, 'lease_token': token, 'base_revision': next_course['revision']})
    assert removed.status_code == 200 and not blocks_of(removed.json['expedition'])
    entries = from_courses(store)
    assert len(entries) == 2 and entries[drawing_id]['motion'] == motion
    translated = entries[library.auto_id(f"{course['id']}:blk_zon@de")]
    assert translated['language'] == 'de' and translated['motion'] == motion
    assert translated['svgMarkup'] == model.sanitize_svg_markup(german['svgMarkup'])
    assert translated['svgMarkupMobile'] == model.sanitize_svg_markup(german['svgMarkupMobile'])


@twice
def test_copy_check_is_scoped_to_the_saved_revision_and_editing_turn(academy, monkeypatch):  # noqa: F811
    client, store = academy.client, academy.store
    course = made_before(client, monkeypatch, [drawing_block(), drawing_block('blk_next', GREEN)])
    url = f"{LIBRARY}/{course['id']}"
    endpoint = f"/api/academy/expeditions/{course['id']}/drawings/keep"
    token = client.post(url + '/lease', headers=ADMIN, json={'action': 'acquire'}).json['lease_token']
    course = client.get(url, headers=ADMIN).json['expedition']
    data = {'lease_token': token, 'base_revision': course['revision'], 'blocks': ['blk_next'], 'svgMarkup': UPRIGHT}
    assert client.post(endpoint, headers=who('other'), json=data).status_code == 403
    assert client.post(endpoint, headers=ADMIN, json={**data, 'lease_token': 'wrong'}).status_code == 409
    assert client.post(endpoint, headers=ADMIN, json={**data, 'base_revision': course['revision'] + 1}).status_code == 409
    assert client.post(endpoint, headers=ADMIN, json={**data, 'blocks': 'blk_next'}).status_code == 400
    assert not from_courses(store)
    copied = client.post(endpoint, headers=ADMIN, json=data)
    assert copied.json['drawingRetention'] == {'state': 'saved', 'id': library.auto_id(f"{course['id']}:blk_next")}
    assert client.post(endpoint, headers=ADMIN, json=data).json['drawingRetention'] == {'state': 'unchanged'}
    [stored] = from_courses(store).values()
    assert stored['svgMarkup'] == model.sanitize_svg_markup(GREEN)
    assert client.get(url, headers=ADMIN).json['expedition'] == course


@twice
def test_slide_creation_can_choose_a_name_and_folder_without_detaching_or_duplicating(academy):  # noqa: F811
    client, store = academy.client, academy.store
    folders = '/api/academy/drawing-folders'
    nl = client.post(folders, headers=ADMIN, json={'name': 'Natuur'}).json['folder']['id']
    de = client.post(folders, headers=ADMIN, json={'name': 'Natur', 'language': 'de'}).json['folder']['id']
    course = create(client, [drawing_block()])
    [(copy_id, initial)] = from_courses(store).items()
    assert initial['title'] == 'Het alarm' and initial['folder'] == library.FOLDER
    url = f"{LIBRARY}/{course['id']}"
    token = client.post(url + '/lease', headers=ADMIN, json={'action': 'acquire'}).json['lease_token']
    endpoint = f"/api/academy/expeditions/{course['id']}/drawings/keep"

    def name(**destination):
        return client.post(endpoint, headers=ADMIN, json={
            'blocks': ['blk_zon'], 'base_revision': course['revision'], 'lease_token': token,
            'destination': {'language': 'nl', **destination}})

    assert name(folder=de).status_code == 404
    assert name(title='Z' * 81).status_code == 400
    assert name(language='de').status_code == 400
    assert from_courses(store)[copy_id] == initial
    assert name(title='Mijn zon').json['drawingRetention'] == {'state': 'saved', 'id': copy_id}
    assert from_courses(store)[copy_id]['folder'] == library.FOLDER
    assert name(folder=nl).json['drawingRetention'] == {'state': 'saved', 'id': copy_id}
    assert name(title='Mijn zon', folder=nl).json['drawingRetention'] == {'state': 'unchanged'}
    edit(client, course['id'], set_markup('blk_zon', GREEN))
    assert list(from_courses(store)) == [copy_id]
    latest = from_courses(store)[copy_id]
    assert latest['title'] == 'Mijn zon' and latest['folder'] == nl
    assert '#1fe4a9' in latest['svgMarkup']
    assert name(title='Verouderd').status_code == 409


@twice
def test_failed_copy_reports_no_success_and_can_be_retried_without_changing_course(academy, monkeypatch):  # noqa: F811
    client, store = academy.client, academy.store
    with monkeypatch.context() as patch:
        patch.setattr(library, 'MAX_DRAWINGS', 0)
        made = client.post(LIBRARY, headers=ADMIN, json=payload([drawing_block()]))
    assert made.status_code == 201 and made.json['drawingRetention'] == {'state': 'full'}
    course = made.json['expedition']
    url = f"{LIBRARY}/{course['id']}"
    endpoint = f"/api/academy/expeditions/{course['id']}/drawings/keep"
    token = client.post(url + '/lease', headers=ADMIN, json={'action': 'acquire'}).json['lease_token']
    course = client.get(url, headers=ADMIN).json['expedition']
    data = {'lease_token': token, 'base_revision': course['revision']}

    def offline(*_args, **_kwargs):
        raise ServiceUnavailable('temporarily offline')

    with monkeypatch.context() as patch:
        patch.setattr(library, '_write', offline)
        assert client.post(endpoint, headers=ADMIN, json=data).json['drawingRetention'] == {'state': 'failed'}
    assert not from_courses(store)
    copied = client.post(endpoint, headers=ADMIN, json=data).json['drawingRetention']
    assert copied['state'] == 'saved' and copied['id'] in from_courses(store)
    assert client.get(url, headers=ADMIN).json['expedition'] == course
    # An author who put the entry in the trash should never see a link to it as a new drawing.
    client.delete(f"{DRAWINGS}/{copied['id']}", headers=ADMIN)
    set_markup('blk_zon', GREEN)(course)
    changed = client.put(url, headers=ADMIN, json={**course, **data, 'compactReply': True})
    assert changed.status_code == 200 and changed.json['drawingRetention'] == {'state': 'unchanged'}
    assert from_courses(store)[copied['id']]['deletedAt']


@twice
def test_playback_choices_are_saved_with_an_animation_without_overwriting_its_original(academy):  # noqa: F811
    client, store = academy.client, academy.store
    made = client.post(DRAWINGS, headers=ADMIN, json={'title': 'Zon', 'svgMarkup': WIDE,
                        'motion': {'trigger': 'entry', 'loop': False, 'delay': 0, 'duration': 100, 'other': True}}).json['drawing']
    assert made['motion'] == {'trigger': 'entry', 'loop': False, 'delay': 0, 'duration': 60}
    course = create(client, [drawing_block(libraryId=made['id'], motion=made['motion'])])
    assert not from_courses(store)
    edit(client, course['id'], set_markup('blk_zon', WIDE, motion={'trigger': 'off'}))
    [entry] = from_courses(store).values()
    assert entry['motion'] == {'trigger': 'off'}
    assert client.get(f"{DRAWINGS}/{made['id']}", headers=ADMIN).json['drawing']['motion'] == made['motion']


@twice
def test_course_saving_during_folder_removal_keeps_its_new_drawing_without_that_folder(academy):  # noqa: F811
    store = academy.store
    store.put('academy_drawing_folders/' + library.FOLDER, {'name': 'Uit cursussen', 'deleting': True})
    course = create(academy.client, [drawing_block()])
    [row] = from_courses(store).values()
    assert row['folder'] == '' and row['fromCourse']['id'] == course['id']
    assert store.get('academy_drawing_folders/' + library.FOLDER)['deleting']


@twice
def test_a_drawing_made_in_the_editor_is_kept_once_and_its_edits_update_that_entry(academy):  # noqa: F811
    client, store = academy.client, academy.store
    course = create(client, [drawing_block()])
    [(entry_id, entry)] = from_courses(store).items()
    assert entry_id == library.auto_id(f"{course['id']}:blk_zon")
    assert (entry['title'], entry['alt'], entry['folder']) == ('Het alarm', 'Een gele zon.', library.FOLDER)
    assert entry['fromCourse'] == {'id': course['id'], 'title': 'Pijn begrijpen'}
    assert entry['updatedBy'] == 'xPED'

    # The page shows it in "Uit cursussen", with the course it came from.
    shown = listing(client)
    folder = next(item for item in shown['folders'] if item['id'] == library.FOLDER)
    assert (folder['name'], folder['count']) == ('Uit cursussen', 1)
    card = next(item for item in shown['drawings'] if item['id'] == entry_id)
    assert card['fromCourse'] == {'id': course['id'], 'title': 'Pijn begrijpen'}

    # An author names and moves the entry; later versions of the slide replace its code, nothing else.
    client.put(f'{DRAWINGS}/{entry_id}', json={'title': 'Zon', 'folder': '', 'svgMarkup': WIDE}, headers=ADMIN)
    edit(client, course['id'], set_markup('blk_zon', GREEN, svgMarkupMobile=UPRIGHT))
    [(same_id, entry)] = from_courses(store).items()
    assert same_id == entry_id
    assert (entry['title'], entry['folder']) == ('Zon', '')
    assert '#1fe4a9' in entry['svgMarkup'] and 'viewBox="0 0 720 900"' in entry['svgMarkupMobile']


@twice
def test_an_autosave_that_leaves_the_drawings_alone_reads_nothing_of_the_library(academy, monkeypatch):  # noqa: F811
    client, store = academy.client, academy.store
    course = create(client, [drawing_block()])
    read = []
    for name in ('get', 'list', 'count'):
        original = getattr(store, name)
        monkeypatch.setattr(store, name, lambda path, *args, _original=original, **kwargs: (read.append(path), _original(path, *args, **kwargs))[1])

    def retitle(course):
        course['title'] = 'Anders'
    edit(client, course['id'], retitle)
    assert read and not [path for path in read if path.startswith(('academy_drawing', 'academy_meta'))]


@twice
def test_a_picked_drawing_is_not_kept_again_and_an_adapted_one_gets_its_own_entry(academy):  # noqa: F811
    client, store = academy.client, academy.store
    shared = client.post(DRAWINGS, json={'title': 'Gedeelde zon', 'svgMarkup': WIDE}, headers=ADMIN).json['drawing']
    course = create(client, [drawing_block(libraryId=shared['id'])])
    assert from_courses(store) == {}

    edit(client, course['id'], set_markup('blk_zon', GREEN))
    [entry] = from_courses(store).values()
    assert '#1fe4a9' in entry['svgMarkup']
    # The drawing it was picked from stays exactly as it was.
    assert store.get(f"academy_drawings/{shared['id']}")['svgMarkup'] == shared['svgMarkup']
    assert store.get(f"academy_drawings/{shared['id']}")['title'] == 'Gedeelde zon'


@twice
def test_joint_drawing_in_three_expeditions_keeps_other_slides_as_selected(academy):  # noqa: F811
    client, store = academy.client, academy.store
    original = next(row for row in listing(client)['drawings'] if row['title'] == 'Een gewricht is geen autoband')
    url = f"{DRAWINGS}/{original['id']}"
    first, *others = [create(client, [drawing_block(
        markup=original['svgMarkup'], libraryId=original['id'], svgMarkupMobile=original['svgMarkupMobile'],
        alt={'nl': original['alt']})]) for _ in range(3)]
    assert not from_courses(store)

    def unchanged_slides():
        for other in others:
            saved = client.get(f"{LIBRARY}/{other['id']}", headers=ADMIN).json['expedition']
            assert blocks_of(saved) == blocks_of(other)

    for label in ('Eerst', 'Daarna'):
        markup = original['svgMarkup'].replace('</svg>', f'<text x="20" y="40">{label}</text></svg>')
        edit(client, first['id'], set_markup('blk_zon', markup))
    [copy_id] = from_courses(store)
    edited = client.get(f'{DRAWINGS}/{copy_id}', headers=ADMIN).json['drawing']
    assert 'Daarna' in edited['svgMarkup'] and edited['svgMarkupMobile'] == original['svgMarkupMobile']
    assert client.get(url, headers=ADMIN).json['drawing'] == original
    unchanged_slides()
    result = client.put(url, headers=ADMIN, json={
        **edited, 'replaceOriginal': True, 'baseUpdatedAt': original['updatedAt']})
    assert result.status_code == 200 and result.json['drawing']['svgMarkup'] == edited['svgMarkup']
    unchanged_slides()
    assert list(from_courses(store)) == [copy_id]


@twice
def test_slide_edits_keep_one_version_and_publishing_only_changes_future_picks(academy):  # noqa: F811
    client, store = academy.client, academy.store
    flash = '<animate attributeName="opacity" from=".5" to="1" dur="2s"/>'
    wide = WIDE.replace('</svg>', flash + '</svg>')
    motion = {'trigger': 'click', 'delay': 1.5, 'duration': 4, 'loop': True}
    original = client.post(DRAWINGS, headers=ADMIN, json={
        'title': 'Mijn zon', 'svgMarkup': wide, 'svgMarkupMobile': UPRIGHT, 'motion': motion,
        'alt': 'Een gele zon.'}).json['drawing']
    url = f"{DRAWINGS}/{original['id']}"
    first, second, third = [create(client, [drawing_block(
        markup=wide, libraryId=original['id'], svgMarkupMobile=UPRIGHT, motion=motion)]) for _ in range(3)]
    assert not from_courses(store)

    edit(client, first['id'], set_markup('blk_zon', wide, alt={'nl': 'Een andere beschrijving.'}))
    [(copy_id, entry)] = from_courses(store).items()
    assert entry['alt'] == 'Een andere beschrijving.'
    edit(client, first['id'], set_markup('blk_zon', wide, svgMarkupMobile=''))
    assert not from_courses(store)[copy_id]['svgMarkupMobile']
    green = wide.replace('#FFD617', '#1fe4a9')
    phone = UPRIGHT.replace('#FFD617', '#1fe4a9')
    edit(client, first['id'], set_markup('blk_zon', green, svgMarkupMobile=phone))
    assert list(from_courses(store)) == [copy_id]
    edited = client.get(f'{DRAWINGS}/{copy_id}', headers=ADMIN).json['drawing']
    assert edited['motion'] == motion and '<animate ' in edited['svgMarkup']
    assert '#1fe4a9' in edited['svgMarkupMobile']
    assert client.get(url, headers=ADMIN).json['drawing'] == original

    publish = {**edited, 'replaceOriginal': True, 'baseUpdatedAt': original['updatedAt']}
    assert client.put(url, headers=ADMIN, json={**publish, 'language': 'de'}).status_code == 409
    updated = client.put(url, headers=ADMIN, json=publish).json['drawing']
    assert updated['title'] == original['title'] and updated['folder'] == original['folder']
    assert updated['svgMarkup'] == edited['svgMarkup'] and updated['svgMarkupMobile'] == edited['svgMarkupMobile']
    assert client.put(url, headers=ADMIN, json=publish).status_code == 409
    edit(client, first['id'], set_markup('blk_zon', green.replace('#1fe4a9', '#007acc')))
    assert client.get(url, headers=ADMIN).json['drawing'] == updated
    for other in (second, third):
        stored = client.get(f"{LIBRARY}/{other['id']}", headers=ADMIN).json['expedition']
        assert blocks_of(stored) == blocks_of(other)
    client.delete(url, headers=ADMIN)
    assert client.put(url, headers=ADMIN, json={**publish, 'baseUpdatedAt': updated['updatedAt']}).status_code == 409
    edit(client, first['id'], lambda course: course['modules'][0]['steps'][0]['blocks'].clear())
    assert list(from_courses(store)) == [copy_id]
    assert '#007acc' in from_courses(store)[copy_id]['svgMarkup']


@twice
def test_starter_drawings_that_come_with_the_academy_and_copies_of_a_course_add_nothing_twice(academy):  # noqa: F811
    client, store = academy.client, academy.store
    listing(client)
    starter = client.get('/api/academy/starters/wij-teams-live', headers=ADMIN).json['expedition']
    assert client.post(LIBRARY, json=starter, headers=ADMIN).status_code == 201
    # Its nine slide drawings and three picture choices are drawings of the library already.
    assert from_courses(store) == {}

    other = client.get('/api/academy/starters/bedrijven-fysiek', headers=ADMIN).json['expedition']
    # Its four drawings are the library's own too.
    assert client.post(LIBRARY, json=other, headers=ADMIN).status_code == 201
    assert from_courses(store) == {}
    # So are the versions courses made from it before its drawings were improved still hold.
    earlier = copy.deepcopy(other)
    slides = [block['data'] for module in earlier['modules'] for step in module['steps'] for block in step['blocks']
              if block['type'] == 'custom_visual' and block['data'].get('preset') == 'custom-svg']
    previous = [name for entry in json.loads((DRAWINGS_ROOT / 'bibliotheek.json').read_text(encoding='utf-8'))['drawings']
                for name in entry.get('previous') or []]
    assert len(slides) == len(previous) == 4
    for data, name in zip(slides, sorted(previous)):
        data['svgMarkup'] = (DRAWINGS_ROOT / name).read_text(encoding='utf-8')
    assert client.post(LIBRARY, json=earlier, headers=ADMIN).status_code == 201
    assert from_courses(store) == {}
    # A course whose drawing was changed keeps that drawing once; copies of it add nothing.
    drawing = next(block['data'] for module in other['modules'] for step in module['steps'] for block in step['blocks']
                   if block['type'] == 'custom_visual' and block['data'].get('preset') == 'custom-svg')
    drawing['svgMarkup'] = drawing['svgMarkup'].replace('</svg>', '<circle cx="9" cy="9" r="4" fill="#0f7a5c"/></svg>')
    first = client.post(LIBRARY, json=other, headers=ADMIN).json['expedition']
    kept = from_courses(store)
    assert len(kept) == 1 and {entry['fromCourse']['id'] for entry in kept.values()} == {first['id']}
    assert client.post(LIBRARY, json=other, headers=ADMIN).status_code == 201
    assert client.post(f"{LIBRARY}/{first['id']}/duplicate", headers=ADMIN, json={}).status_code == 201
    assert from_courses(store) == kept
    assert not store.get(library.MARKER).get('pending')


@twice
def test_the_pictures_of_a_picture_question_are_kept_too(academy):  # noqa: F811
    client, store = academy.client, academy.store
    picture = {'id': 'blk_plaatje', 'type': 'image_choice', 'data': {'question': {'nl': 'Wat zie je?'}, 'options': [
        {'id': 'opt_zon', 'label': {'nl': 'Een zon'}, 'svgMarkup': WIDE},
        {'id': 'opt_leeg', 'label': {'nl': 'Niets'}, 'svgMarkup': ''},
    ]}}
    course = create(client, [picture])
    [(entry_id, entry)] = from_courses(store).items()
    assert entry_id == library.auto_id(f"{course['id']}:blk_plaatje:opt_zon")
    assert entry['title'] == 'Een zon'


@twice
def test_a_removed_entry_stays_removed_and_putting_it_back_brings_the_newest_version(academy):  # noqa: F811
    client, store = academy.client, academy.store
    course = create(client, [drawing_block()])
    [entry_id] = from_courses(store)
    assert client.delete(f'{DRAWINGS}/{entry_id}', headers=ADMIN).json == {'removed': True}
    edit(client, course['id'], set_markup('blk_zon', GREEN))
    removed = listing(client)['removed']
    assert [item['id'] for item in removed] == [entry_id]
    restored = client.post(f'{DRAWINGS}/{entry_id}/restore', headers=ADMIN).json['drawing']
    assert '#1fe4a9' in restored['svgMarkup']

    # Removed for good: no copy, erase or later version of the course brings it back.
    client.delete(f'{DRAWINGS}/{entry_id}', headers=ADMIN)
    trashed = listing(client)['removed'][0]
    assert client.delete(f'{DRAWINGS}/{entry_id}/purge', headers=ADMIN,
                         json={'trashVersion': trashed['trashVersion']}).json == {'deleted': True}
    copy = client.post(f"{LIBRARY}/{course['id']}/duplicate", headers=ADMIN, json={}).json['expedition']
    assert from_courses(store) == {}
    assert client.post(f"/api/academy/courses/{copy['id']}/trash", headers=ADMIN, json={}).status_code == 200
    assert client.delete(f"{LIBRARY}/{copy['id']}", headers=ADMIN).status_code == 200
    assert from_courses(store) == {}
    # A different drawing on the same slide is kept, in an entry of its own.
    edit(client, course['id'], set_markup('blk_zon', WIDE.replace('#FFD617', '#E06B50')))
    [(new_id, entry)] = from_courses(store).items()
    assert new_id == library.auto_id(f"{course['id']}:blk_zon", 2) and '#E06B50' in entry['svgMarkup']
    edit(client, course['id'], set_markup('blk_zon', GREEN))
    assert '#1fe4a9' not in json.dumps(from_courses(store))


@twice
def test_keeping_a_slide_drawing_by_hand_makes_its_entry_the_libraries_own(academy):  # noqa: F811
    client, store = academy.client, academy.store
    course = create(client, [drawing_block()])
    [entry_id] = from_courses(store)
    kept = client.post(DRAWINGS, headers=ADMIN, json={
        'title': 'Mijn zon', 'folder': '', 'svgMarkup': WIDE, 'fromSlide': {'course': course['id'], 'block': 'blk_zon'}})
    assert kept.status_code == 201
    assert (kept.json['drawing']['id'], kept.json['drawing']['title']) == (entry_id, 'Mijn zon')
    assert len(store.list('academy_drawings', 'markupHash', library.fingerprint(kept.json['drawing']['svgMarkup']))) == 1

    # The slide now names it, and the slide's next version gets an entry of its own.
    edit(client, course['id'], set_markup('blk_zon', GREEN, libraryId=entry_id))
    entries = from_courses(store)
    assert len(entries) == 2 and entries[entry_id]['svgMarkup'] == kept.json['drawing']['svgMarkup']
    assert entries[library.auto_id(f"{course['id']}:blk_zon", 2)]['svgMarkup'].count('#1fe4a9') == 1


@twice
def test_a_drawing_changed_in_the_library_is_not_replaced_by_the_slide(academy):  # noqa: F811
    client, store = academy.client, academy.store
    course = create(client, [drawing_block()])
    [entry_id] = from_courses(store)
    purple = WIDE.replace('#FFD617', '#8E44AD')
    assert client.put(f'{DRAWINGS}/{entry_id}', json={'title': 'Paarse zon', 'svgMarkup': purple}, headers=ADMIN).status_code == 200
    edit(client, course['id'], set_markup('blk_zon', GREEN))
    entries = from_courses(store)
    assert '#8E44AD' in entries[entry_id]['svgMarkup']
    assert '#1fe4a9' in entries[library.auto_id(f"{course['id']}:blk_zon", 2)]['svgMarkup']


def made_before(client, monkeypatch, blocks, title='Pijn begrijpen'):
    """A course as it was made before drawings were kept by themselves."""
    with monkeypatch.context() as patch:
        patch.setattr(library, 'keep_saved', lambda *_args, **_kwargs: None)
        return create(client, blocks, title)


@twice
def test_the_courses_made_before_are_kept_once_also_from_the_trash(academy, monkeypatch):  # noqa: F811
    client, store = academy.client, academy.store
    made_before(client, monkeypatch, [drawing_block(markup=GREEN)], title='Actief')
    trashed = made_before(client, monkeypatch, [drawing_block(markup=WIDE.replace('#FFD617', '#E06B50'))], title='Weggegooid')
    made_before(client, monkeypatch, [drawing_block(markup=WIDE)], title='Al bewaard')
    assert client.post(f"/api/academy/courses/{trashed['id']}/trash", headers=ADMIN, json={}).status_code == 200
    # A drawing kept by hand before entries had fingerprints, the same as the drawing of "Al bewaard".
    clean = model.sanitize_svg_markup(WIDE)
    store.put('academy_drawings/tek_oud', {'title': 'Oude zon', 'folder': '', 'svgMarkup': clean, 'createdAt': 1, 'updatedAt': 1})

    listing(client)
    assert sorted(entry['fromCourse']['title'] for entry in from_courses(store).values()) == ['Actief', 'Weggegooid']
    assert store.get('academy_drawings/tek_oud')['markupHash'] == library.fingerprint(clean)
    assert store.get(library.MARKER)['backfilledAt']

    # Once is once: a later visit reads only the marker.
    made_before(client, monkeypatch, [drawing_block(markup=WIDE.replace('#FFD617', '#8E44AD'))], title='Later')
    listing(client)
    assert len(from_courses(store)) == 2


@twice
def test_the_pass_over_earlier_courses_continues_on_the_next_visit_and_runs_one_at_a_time(academy, monkeypatch):  # noqa: F811
    client, store = academy.client, academy.store
    for colour in ('#E06B50', '#1fe4a9', '#8E44AD'):
        made_before(client, monkeypatch, [drawing_block(markup=WIDE.replace('#FFD617', colour))])
    now = service.now()
    store.put(library.MARKER, {'passClaimedAt': now})
    # Another visit is busy with the pass: this one leaves it alone.
    listing(client)
    assert from_courses(store) == {}

    monkeypatch.setattr(service, 'now', lambda: now + library.CLAIM_SECONDS + 1)
    monkeypatch.setattr(library, 'BACKFILL_SECONDS', -1)
    counts = []
    for _ in range(3):
        listing(client)
        counts.append(len(from_courses(store)))
    assert counts == [1, 2, 3]
    assert store.get(library.MARKER)['backfilledAt'] and 'backfillDone' not in store.get(library.MARKER)


@twice
@pytest.mark.parametrize('sends_timestamp', [False, True], ids=['old-page', 'current-page'])
def test_erasing_a_course_keeps_its_drawings_in_the_library(academy, monkeypatch, sends_timestamp):  # noqa: F811
    client, store = academy.client, academy.store
    course = made_before(client, monkeypatch, [drawing_block(markup=GREEN)], title='Tijdelijk')
    assert client.post(f"/api/academy/courses/{course['id']}/trash", headers=ADMIN, json={}).status_code == 200
    path = f"elearning_expeditions/{course['id']}"
    request_options = {'json': {'trashedAt': store.get(path)['trashedAt']}} if sends_timestamp else {}

    # The library cannot be reached: the course stays in the trash, and erasing it later still works.
    def unavailable(*_args, **_kwargs):
        raise ServiceUnavailable('offline')
    with monkeypatch.context() as patch:
        patch.setattr(library, '_write', unavailable)
        assert client.delete(f"{LIBRARY}/{course['id']}", headers=ADMIN, **request_options).status_code == 503
    assert store.get(path)['deleted'] is True

    assert client.delete(f"{LIBRARY}/{course['id']}", headers=ADMIN, **request_options).status_code == 200
    assert store.get(f"elearning_expeditions/{course['id']}") is None
    [entry] = from_courses(store).values()
    assert entry['fromCourse']['title'] == 'Tijdelijk' and '#1fe4a9' in entry['svgMarkup']


@twice
def test_a_course_erased_after_thirty_days_leaves_its_drawings_behind(academy, monkeypatch):  # noqa: F811
    client, store = academy.client, academy.store
    course = made_before(client, monkeypatch, [drawing_block(markup=GREEN)], title='Oud')
    assert client.post(f"/api/academy/courses/{course['id']}/trash", headers=ADMIN, json={}).status_code == 200
    now = service.now()
    monkeypatch.setattr(service, 'now', lambda: now + academy_trash.TRASH_DAYS * 86400 + 60)
    client.get(LIBRARY, headers=ADMIN)
    academy_trash.wait_for_erasing()
    assert store.get(f"elearning_expeditions/{course['id']}") is None
    assert [entry['fromCourse']['title'] for entry in from_courses(store).values()] == ['Oud']


@twice
def test_a_full_or_unreachable_library_never_stops_a_save(academy, monkeypatch, caplog):  # noqa: F811
    client, store = academy.client, academy.store
    listing(client)
    monkeypatch.setattr(library, 'MAX_DRAWINGS', len(store.list('academy_drawings', limit=None)))
    with caplog.at_level(logging.WARNING, logger=library.__name__):
        course = create(client, [drawing_block()])
    assert from_courses(store) == {}
    assert 'holds' in caplog.text

    monkeypatch.setattr(library, 'MAX_DRAWINGS', 500)

    def unavailable(*_args, **_kwargs):
        raise ServiceUnavailable('offline')
    monkeypatch.setattr(library._View, 'around', unavailable)
    saved = edit(client, course['id'], set_markup('blk_zon', GREEN))
    assert '#1fe4a9' in blocks_of(saved)[0]['data']['svgMarkup']
    assert from_courses(store) == {}


@twice
def test_the_folder_reads_in_the_authors_language_until_it_is_renamed(academy):  # noqa: F811
    client = academy.client
    create(client, [drawing_block()])
    names = lambda data: {item['id']: item['name'] for item in data['folders']}  # noqa: E731
    assert names(listing(client, **{'xped-language': 'de'}))[library.FOLDER] == 'Aus Kursen'
    assert client.patch(f'/api/academy/drawing-folders/{library.FOLDER}', json={'name': 'Van slides'}, headers=ADMIN).status_code == 200
    assert names(listing(client, **{'xped-language': 'de'}))[library.FOLDER] == 'Van slides'
    assert names(listing(client, **{'xped-language': 'nl'}))[library.FOLDER] == 'Van slides'


def test_lecture_processor_courses_never_reach_the_library(setup):
    client, db = setup
    exp = _create_sample(client)
    url = '/api/elearning/expeditions/' + exp['id']
    token = client.post(url + '/lease', headers=auth_headers(), json={'action': 'acquire'}).json['lease_token']
    exp['modules'][0]['steps'][0]['blocks'].append(drawing_block())
    saved = client.put(url, headers=auth_headers(), json={**exp, 'lease_token': token, 'base_revision': exp['revision']})
    assert saved.status_code == 200
    assert client.post(url + '/duplicate', headers=auth_headers(), json={}).status_code == 201
    assert client.delete(url, headers=auth_headers()).status_code == 200
    assert not [path for path in db.data if path.startswith('academy_')]


@twice
def test_shared_entries_and_the_list_name_no_author(academy):  # noqa: F811
    client, store = academy.client, academy.store
    course = create(client, [drawing_block()])
    edit(client, course['id'], set_markup('blk_zon', GREEN))
    client.post(DRAWINGS, json={'title': 'Met de hand', 'svgMarkup': UPRIGHT}, headers=ADMIN)
    assert '@' not in json.dumps(from_courses(store))
    for path in (DRAWINGS, DRAWINGS + '?light=1'):
        assert '@' not in client.get(path, headers=ADMIN).get_data(as_text=True)


@twice
def test_making_a_course_with_many_drawings_costs_the_same_few_requests(academy, monkeypatch):  # noqa: F811
    client, store = academy.client, academy.store
    listing(client)
    calls, inside = [], []
    for name in ('get', 'get_many', 'list', 'count', 'atomic'):
        def counted(*args, _name=name, _original=getattr(store, name), **kwargs):
            # One request each; what the memory store does inside a batched read or a count is not another one.
            if not inside:
                calls.append(_name)
            if _name in ('get_many', 'count'):
                inside.append(_name)
            try:
                return _original(*args, **kwargs)
            finally:
                if _name in ('get_many', 'count'):
                    inside.pop()
        monkeypatch.setattr(store, name, counted)

    def requests(count):
        calls.clear()
        blocks = [drawing_block(f'blk_{index}', WIDE.replace('#FFD617', f'#{index:06x}')) for index in range(count)]
        create(client, blocks)
        return len(calls)
    requests(1)  # The first entry also makes the folder.
    assert requests(2) == requests(12)
    # Twelve different drawings: the courses share their first ones, which are kept once.
    assert len(from_courses(store)) == 12


@twice
def test_a_slide_whose_entries_were_all_taken_over_still_keeps_each_new_version(academy):  # noqa: F811
    client, store = academy.client, academy.store
    course = create(client, [drawing_block()])
    colours = ['#E06B50', '#8E44AD', '#1fe4a9', '#0C4D7A']
    for index, colour in enumerate(colours[:3]):
        entry_id = library.auto_id(f"{course['id']}:blk_zon", index + 1)
        # An author changes the slide's entry in the library, which makes it the library's own.
        assert client.put(f'{DRAWINGS}/{entry_id}', json={'title': 'Eigen', 'svgMarkup': UPRIGHT.replace('#FFD617', colour)},
                          headers=ADMIN).status_code == 200
        edit(client, course['id'], set_markup('blk_zon', WIDE.replace('#FFD617', colours[index + 1])))
    assert '#0C4D7A' in json.dumps(from_courses(store))


@twice
def test_an_older_save_never_replaces_a_newer_version(academy):  # noqa: F811
    client, store = academy.client, academy.store
    course = create(client, [drawing_block()])
    older = client.get(f"{LIBRARY}/{course['id']}", headers=ADMIN).json['expedition']
    newer = edit(client, course['id'], set_markup('blk_zon', GREEN))
    set_markup('blk_zon', WIDE.replace('#FFD617', '#E06B50'))(older)
    # The first of two overlapping saves reaches the library last.
    assert library.keep(store, older, newer)['older'] == 1
    [entry] = from_courses(store).values()
    assert '#1fe4a9' in entry['svgMarkup'] and entry['courseRevision'] == newer['revision']


@twice
def test_drawings_that_could_not_be_kept_are_tried_again_on_the_next_visit(academy, monkeypatch):  # noqa: F811
    client, store = academy.client, academy.store
    listing(client)
    built_in = len(store.list('academy_drawings', limit=None))
    monkeypatch.setattr(library, 'MAX_DRAWINGS', built_in)
    full = create(client, [drawing_block()], title='Vol')
    assert list(store.get(library.MARKER)['pending']) == [full['id']]
    # While there is no room, a visit leaves it waiting and costs no pass.
    listing(client)
    assert from_courses(store) == {} and 'passClaimedAt' not in store.get(library.MARKER)

    def unavailable(*_args, **_kwargs):
        raise ServiceUnavailable('offline')
    monkeypatch.setattr(library, 'MAX_DRAWINGS', 500)
    with monkeypatch.context() as patch:
        patch.setattr(library._View, 'around', unavailable)
        offline = create(client, [drawing_block(markup=GREEN)], title='Offline')
    assert set(store.get(library.MARKER)['pending']) == {full['id'], offline['id']}

    listing(client)
    assert sorted(entry['fromCourse']['title'] for entry in from_courses(store).values()) == ['Offline', 'Vol']
    assert 'pending' not in store.get(library.MARKER)


@twice
def test_the_first_visit_gives_older_entries_their_fingerprints_a_few_at_a_time(academy, monkeypatch):  # noqa: F811
    client, store = academy.client, academy.store
    made_before(client, monkeypatch, [drawing_block(markup=GREEN)])
    for index in range(3):
        store.put(f'academy_drawings/tek_oud{index}', {'title': 'Oud', 'folder': '', 'createdAt': 1, 'updatedAt': 1,
                                                       'svgMarkup': model.sanitize_svg_markup(WIDE.replace('Zon', f'Zon {index}'))})
    monkeypatch.setattr(library, '_FILL_BATCH', 1)
    monkeypatch.setattr(library, 'BACKFILL_SECONDS', -1)
    seen = []
    for _ in range(4):
        listing(client)
        seen.append((sum('markupHash' in store.get(f'academy_drawings/tek_oud{index}') for index in range(3)),
                     len(from_courses(store))))
    # The built-in drawings got theirs when they were added. Each visit does at least one batch, and once all
    # have theirs, at least one course.
    assert seen == [(1, 0), (2, 0), (3, 1), (3, 1)]


@twice
def test_the_page_says_when_the_library_is_nearly_or_completely_full(academy, monkeypatch):  # noqa: F811
    client, store = academy.client, academy.store
    assert listing(client)['capacity']['state'] == ''
    count = len(store.list('academy_drawings', limit=None))
    monkeypatch.setattr(library, 'MAX_DRAWINGS', count + library.NEARLY_FULL)
    assert listing(client)['capacity'] == {'count': count, 'limit': count + library.NEARLY_FULL, 'state': 'nearly'}
    monkeypatch.setattr(library, 'MAX_DRAWINGS', count)
    assert listing(client)['capacity']['state'] == 'full'
    refused = client.post(DRAWINGS, json={'title': 'Te veel', 'svgMarkup': WIDE}, headers=ADMIN)
    assert refused.status_code == 409 and refused.json['code'] == 'library_full'


@twice
def test_one_course_never_fills_the_library_past_its_limit(academy, monkeypatch):  # noqa: F811
    client, store = academy.client, academy.store
    listing(client)
    # Five places left, and a course with forty new drawings, written a few at a time.
    monkeypatch.setattr(library, 'MAX_DRAWINGS', len(store.list('academy_drawings', limit=None)) + 5)
    monkeypatch.setattr(library, '_WRITE_BATCH', 2)
    blocks = [drawing_block(f'blk_{index}', WIDE.replace('#FFD617', f'#{index:06x}')) for index in range(40)]
    course_payload = payload(blocks[:20])
    course_payload['modules'][0]['steps'].append({'id': 's2', 'title': {'nl': 'Nog meer'}, 'blocks': blocks[20:]})
    made = client.post(LIBRARY, json=course_payload, headers=ADMIN)
    assert made.status_code == 201, made.json
    course = made.json['expedition']
    assert len(store.list('academy_drawings', limit=None)) == library.MAX_DRAWINGS
    assert len(from_courses(store)) == 5
    assert list(store.get(library.MARKER)['pending']) == [course['id']]


@twice
def test_a_course_that_keeps_failing_waits_behind_the_others(academy, monkeypatch):  # noqa: F811
    client, store = academy.client, academy.store
    stuck, first, second = (made_before(client, monkeypatch, [drawing_block(markup=WIDE.replace('#FFD617', colour))], title=title)
                            for title, colour in (('Vast', '#E06B50'), ('Eerste', '#1fe4a9'), ('Tweede', '#8E44AD')))
    store.put(library.MARKER, {'backfilledAt': 1, 'pending': {stuck['id']: 1, first['id']: 2, second['id']: 3}})
    original = library.keep

    def keep(db, course, *args, **kwargs):
        if course['id'] == stuck['id']:
            raise ServiceUnavailable('offline')
        return original(db, course, *args, **kwargs)
    monkeypatch.setattr(library, 'keep', keep)
    monkeypatch.setattr(library, 'BACKFILL_SECONDS', -1)
    kept = []
    for _ in range(3):
        listing(client)
        kept.append(sorted(entry['fromCourse']['title'] for entry in from_courses(store).values()))
    # One course per visit: the failing one first, then it waits behind the others.
    assert kept == [[], ['Eerste'], ['Eerste', 'Tweede']]
    assert list(store.get(library.MARKER)['pending']) == [stuck['id']]


@twice
def test_changing_the_course_language_never_replaces_the_other_languages_art(academy):  # noqa: F811
    client, store = academy.client, academy.store
    german = {'svgMarkup': WIDE.replace('Zon', 'Sonne'), 'svgMarkupMobile': UPRIGHT.replace('Zon', 'Sonne')}
    course = create(client, [drawing_block(svgMarkupMobile=UPRIGHT, drawingOverrides={'de': german})])
    original = library.auto_id(f"{course['id']}:blk_zon")
    edit(client, course['id'], lambda draft: draft.update(defaultLanguage='de'))
    wide = WIDE.replace('Zon', 'Abendsonne')
    mobile = UPRIGHT.replace('Zon', 'Abendsonne')
    edit(client, course['id'], set_markup('blk_zon', wide, svgMarkupMobile=mobile))
    entries = from_courses(store)
    assert entries[original]['svgMarkup'] == model.sanitize_svg_markup(WIDE)
    assert entries[original]['svgMarkupMobile'] == model.sanitize_svg_markup(UPRIGHT)
    updated = [row for row in entries.values() if 'Abendsonne' in row['svgMarkup']]
    assert len(updated) == 1 and updated[0].get('language') == 'de'
    assert updated[0]['svgMarkupMobile'] == model.sanitize_svg_markup(mobile)
