"""A saved slide owns one card per source, including across failures and separate library edits."""
import pytest
from google.api_core.exceptions import ServiceUnavailable

from lecture_processor.services import academy_drawing_library as library
from tests.test_academy_drawing_library import (
    ADMIN, DRAWINGS, GREEN, LIBRARY, UPRIGHT, WIDE, create, drawing_block, edit, from_courses, listing, set_markup, twice,
)
from tests.test_academy_server_audit import academy  # noqa: F401


def original(client, code=WIDE, phone=''):
    return client.post(DRAWINGS, headers=ADMIN, json={
        'title': 'Zon', 'svgMarkup': code, 'svgMarkupMobile': phone, 'alt': 'Een gele zon.'}).json['drawing']


def keep_request(client, course):
    course_id = course['id']
    lease = client.post(f'{LIBRARY}/{course_id}/lease', headers=ADMIN, json={'action': 'acquire'}).json
    return f'/api/academy/expeditions/{course_id}/drawings/keep', {
        'lease_token': lease['lease_token'], 'base_revision': course['revision']}


@twice
@pytest.mark.parametrize('legacy', [False, True])
def test_picking_another_drawing_does_not_replace_the_first_slide_creation(academy, legacy):  # noqa: F811
    client, store = academy.client, academy.store
    picked = original(client, GREEN)
    course = create(client, [drawing_block()])
    [(first_id, first)] = from_courses(store).items()
    if legacy:
        store.update_fields(f'academy_drawings/{first_id}', {}, remove=('sourceDrawingId',))
    edit(client, course['id'], set_markup('blk_zon', GREEN, libraryId=picked['id']))
    edit(client, course['id'], set_markup('blk_zon', WIDE.replace('#FFD617', '#122233')))
    entries = from_courses(store)
    assert entries[first_id]['svgMarkup'] == first['svgMarkup']
    assert len(entries) == 2
    assert '#122233' in next(row for key, row in entries.items() if key != first_id)['svgMarkup']


@twice
def test_an_existing_legacy_adaptation_still_uses_its_previous_card(academy):  # noqa: F811
    client, store = academy.client, academy.store
    picked = original(client)
    course = create(client, [drawing_block(libraryId=picked['id'])])
    edit(client, course['id'], set_markup('blk_zon', GREEN))
    [entry_id] = from_courses(store)
    store.update_fields(f'academy_drawings/{entry_id}', {}, remove=('sourceDrawingId',))
    edit(client, course['id'], set_markup('blk_zon', WIDE.replace('#FFD617', '#122233')))
    [(saved_id, saved)] = from_courses(store).items()
    assert saved_id == entry_id
    assert '#122233' in saved['svgMarkup']


@twice
def test_another_change_to_the_fourth_drawing_updates_its_existing_card(academy):  # noqa: F811
    client, store = academy.client, academy.store
    for index in range(4):
        code = WIDE.replace('#FFD617', f'#FF330{index}')
        picked = original(client, code)
        if not index:
            course = create(client, [drawing_block(markup=code, libraryId=picked['id'])])
        else:
            edit(client, course['id'], set_markup('blk_zon', code, libraryId=picked['id']))
        edit(client, course['id'], set_markup('blk_zon', WIDE.replace('#FFD617', f'#12223{index}')))
    before = from_courses(store)
    assert len(before) == 4
    edit(client, course['id'], set_markup('blk_zon', WIDE.replace('#FFD617', '#123456')))
    after = from_courses(store)
    assert after.keys() == before.keys()
    for entry_id, drawing in before.items():
        if '#122233' in drawing['svgMarkup']:
            assert '#123456' in after[entry_id]['svgMarkup']
        else:
            assert after[entry_id] == drawing
    # Even this later entry can be kept by hand. Future slide edits then get
    # a new card of their own without overwriting the adopted copy.
    current = next(row for row in after.values() if '#123456' in row['svgMarkup'])
    adopted = client.post(DRAWINGS, headers=ADMIN, json={
        'fromSlide': {'course': course['id'], 'block': 'blk_zon'},
        'title': 'Mijn versie', 'svgMarkup': current['svgMarkup'], 'alt': current['alt']})
    assert adopted.json['drawing']['id'] == current['_id']
    edit(client, course['id'], set_markup('blk_zon', GREEN))
    edit(client, course['id'], set_markup('blk_zon', WIDE.replace('#FFD617', '#123457')))
    latest = from_courses(store)
    assert len(latest) == 5
    assert '#123456' in latest[current['_id']]['svgMarkup']
    assert any('#123457' in row['svgMarkup'] for row in latest.values())


@twice
def test_a_description_only_edit_reaches_the_card_of_a_slide_creation(academy):  # noqa: F811
    client, store = academy.client, academy.store
    course = create(client, [drawing_block()])
    [entry_id] = from_courses(store)
    edit(client, course['id'], set_markup('blk_zon', WIDE, alt={'nl': 'De ochtendzon.'}))
    cards = from_courses(store)
    assert list(cards) == [entry_id]
    assert cards[entry_id]['alt'] == 'De ochtendzon.'


@twice
def test_a_description_changed_in_the_library_is_protected_from_later_slide_saves(academy):  # noqa: F811
    client, store = academy.client, academy.store
    picked = original(client)
    course = create(client, [drawing_block(libraryId=picked['id'])])
    edit(client, course['id'], set_markup('blk_zon', GREEN))
    [(entry_id, first)] = from_courses(store).items()
    changed = client.put(f'{DRAWINGS}/{entry_id}', headers=ADMIN, json={
        'baseUpdatedAt': first['updatedAt'], 'svgMarkup': first['svgMarkup'], 'title': first['title'],
        'folder': first['folder'], 'alt': 'Een beschrijving uit de bibliotheek.'})
    assert changed.status_code == 200
    edit(client, course['id'], set_markup('blk_zon', WIDE.replace('#FFD617', '#122233')))
    assert from_courses(store)[entry_id]['alt'] == 'Een beschrijving uit de bibliotheek.'


@twice
def test_retrying_a_lost_receipt_preserves_a_later_library_name_and_folder(academy):  # noqa: F811
    client, store = academy.client, academy.store
    course = create(client, [drawing_block()])
    endpoint, data = keep_request(client, course)
    request = {**data, 'blocks': ['blk_zon'], 'destination': {'title': 'Op de dia', 'folder': library.FOLDER}}
    assert client.post(endpoint, json=request, headers=ADMIN).status_code == 200
    [(entry_id, first)] = from_courses(store).items()
    changed = client.put(f'{DRAWINGS}/{entry_id}', headers=ADMIN, json={
        'baseUpdatedAt': first['updatedAt'], 'title': 'In de bibliotheek', 'folder': '',
        'svgMarkup': first['svgMarkup'], 'alt': first['alt']})
    assert changed.status_code == 200
    assert client.post(endpoint, json=request, headers=ADMIN).status_code == 200
    [saved] = from_courses(store).values()
    assert (saved['title'], saved['folder']) == ('In de bibliotheek', '')
    assert saved['updatedAt'] == changed.json['drawing']['updatedAt']


@twice
@pytest.mark.parametrize('automatic', [True, False])
@pytest.mark.parametrize('change', [{'alt': {'nl': 'Een andere zon.'}}, {'svgMarkupMobile': ''}])
def test_a_retry_remembers_which_picked_drawing_was_edited(academy, monkeypatch, automatic, change):  # noqa: F811
    client, store = academy.client, academy.store
    listing(client)
    picked = original(client, phone=UPRIGHT)
    course = create(client, [drawing_block(libraryId=picked['id'], svgMarkupMobile=UPRIGHT),
                             drawing_block('blk_other', libraryId=picked['id'])])

    def offline(*_args, **_kwargs):
        raise ServiceUnavailable('offline')

    with monkeypatch.context() as patch:
        patch.setattr(library, '_write', offline)
        course = edit(client, course['id'], set_markup('blk_zon', WIDE, **change))
    assert not from_courses(store)
    assert course['id'] in store.get(library.MARKER)['pending']
    if not automatic:
        endpoint, data = keep_request(client, course)
        assert client.post(endpoint, headers=ADMIN, json=data).json['drawingRetention']['state'] == 'saved'
    listing(client)
    [saved] = from_courses(store).values()
    assert saved['autoKey'] == f"{course['id']}:blk_zon"
    assert saved['alt'] == change.get('alt', {}).get('nl', picked['alt'])
    assert saved['svgMarkupMobile'] == change.get('svgMarkupMobile', picked['svgMarkupMobile'])
    assert not store.get(library.MARKER).get('pending')


@twice
def test_a_failed_copy_never_promotes_a_replacement_pick_to_a_slide_copy(academy, monkeypatch):  # noqa: F811
    client, store = academy.client, academy.store
    listing(client)
    picked, replacement = original(client), original(client, GREEN)
    course = create(client, [drawing_block(libraryId=picked['id'])])

    def offline(*_args, **_kwargs):
        raise ServiceUnavailable('offline')

    with monkeypatch.context() as patch:
        patch.setattr(library._View, 'around', offline)
        edit(client, course['id'], set_markup('blk_zon', WIDE, alt={'nl': 'Een aangepaste beschrijving.'}))
    assert course['id'] in store.get(library.MARKER)['pending']
    edit(client, course['id'], set_markup('blk_zon', GREEN, libraryId=replacement['id']))
    listing(client)
    assert not from_courses(store)
    assert not store.get(library.MARKER).get('pending')
