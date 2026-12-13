"""The texts of the start page and the waiting screen that a course can word itself: the route heading and line, the
highlights heading, and the heading, promise and join line beside the QR code."""
from __future__ import annotations

import csv
import io
from copy import deepcopy

import pytest

from lecture_processor.domains.elearning import model
from lecture_processor.services import elearning_service as service
from scripts.elearning_preview_store import MemoryStore

OWN_TEXTS = {'routeTitle': 120, 'routeCount': 120, 'highlightsTitle': 120,
             'scanToJoin': 80, 'anonymousNotice': 120, 'joinLine': 300}


@pytest.fixture
def setup(client, monkeypatch, runtime):
    db = MemoryStore()
    monkeypatch.setattr(service, '_store', lambda _rt: db)
    monkeypatch.setattr(service.lifecycle, 'ensure_account_allows_writes', lambda *a, **kw: (True, ''))
    monkeypatch.setattr(runtime.core, 'verify_firebase_token', lambda req: {
        'uid': 'owner', 'email': 'owner@example.com', 'email_verified': True,
    } if req.headers.get('Authorization') else None, raising=False)
    return client


HEADERS = {'Authorization': 'Bearer owner', 'X-Elearning-Session': 'tab-1'}


def _course(**start):
    course = model.build_default_expedition('Pijn', 'nl')
    course['startPage'].update(start)
    return course


def test_a_course_without_its_own_texts_is_stored_as_it_was():
    course = model.validate_authored_expedition(_course())
    assert not set(OWN_TEXTS) & set(course['startPage'])
    assert model.validate_authored_expedition(deepcopy(course), course) == course
    rows = model.extract_translation_rows(course, 'nl', 'de', canonical_source=True)
    assert not [row for row in rows if row['key'].removeprefix('startPage.') in OWN_TEXTS]


def test_the_texts_are_kept_per_language_and_a_plain_text_belongs_to_the_course_language():
    saved = model.validate_authored_expedition(_course(
        routeTitle={'nl': 'Onze route', 'de': 'Unsere Route', 'fr': 'Notre route', '_review': {'de': True}},
        routeCount='Vier stations, een uur',
        highlightsTitle={'nl': ''},
        scanToJoin={'nl': 'Scan de code'},
        anonymousNotice={'nl': 'Niemand ziet je naam', 'en': '', 'de': ''},
        joinLine={'nl': 'Of open {address} en typ de code.'},
    ))
    start = saved['startPage']
    assert start['routeTitle'] == {'nl': 'Onze route', 'en': '', 'de': 'Unsere Route', '_review': {'de': True}}
    assert start['routeCount'] == {'nl': 'Vier stations, een uur', 'en': '', 'de': ''}
    # An emptied text stays empty: the built-in words show in its place.
    assert start['highlightsTitle'] == {'nl': '', 'en': '', 'de': ''}
    assert start['joinLine']['nl'] == 'Of open {address} en typ de code.'
    # Learners and the room receive them with the course.
    public = model.sanitize_public_expedition({**saved, 'id': 'course'})
    assert public['startPage']['scanToJoin']['nl'] == 'Scan de code'
    assert public['startPage']['joinLine']['nl'] == 'Of open {address} en typ de code.'


@pytest.mark.parametrize(('field', 'limit'), OWN_TEXTS.items())
def test_each_text_keeps_to_its_limit(field, limit):
    assert model.validate_authored_expedition(_course(**{field: {'nl': 'x' * limit}}))['startPage'][field]['nl'] == 'x' * limit
    with pytest.raises(model.CourseSizeLimit) as refused:
        model.validate_authored_expedition(_course(**{field: {'nl': 'x' * limit, 'de': 'y' * (limit + 1)}}))
    assert refused.value.field == ['startPage', field, 'de']
    assert (refused.value.limit, refused.value.length) == (limit, limit + 1)


def test_the_written_texts_are_translated_with_their_place_and_limit():
    course = model.validate_authored_expedition(_course(
        routeTitle={'nl': 'Onze route'}, scanToJoin={'nl': 'Scan de code'}, joinLine={'nl': 'Of open {address}.'},
        anonymousNotice={'nl': ''},
    ))
    rows = {row['key']: row for row in model.extract_translation_rows(course, 'nl', 'de', canonical_source=True)}
    assert rows['startPage.routeTitle']['location'] == 'Start Page · Route heading'
    assert rows['startPage.scanToJoin']['location'] == 'Waiting Screen · QR code heading'
    assert rows['startPage.joinLine']['location'] == 'Waiting Screen · Join line'
    assert rows['startPage.joinLine']['status'] == 'untranslated'
    # An empty text is the built-in one in every language: nothing to translate.
    assert 'startPage.anonymousNotice' not in rows

    translated = model.apply_translation_patch(course, 'de', {'startPage.joinLine': 'Oder öffnen Sie {address}.'}, canonical_source=True)
    assert translated['startPage']['joinLine'] == {'nl': 'Of open {address}.', 'en': '', 'de': 'Oder öffnen Sie {address}.'}
    with pytest.raises(model.ElearningError) as refused:
        model.apply_translation_patch(course, 'de', {'startPage.scanToJoin': 'S' * 81})
    assert '80' in str(refused.value)

    # The spreadsheet of a translation names the place of each text.
    sheet = model.translation_rows_to_csv(model.extract_translation_rows(course, 'nl', 'de'), 'de')
    places = {row['field_key']: row['location'] for row in csv.DictReader(io.StringIO(sheet))}
    assert places['startPage.routeTitle'] == 'Start Page · Route heading'
    updates = model.csv_to_translation_updates(sheet.replace('Onze route,,', 'Onze route,,Unsere Route'), 'de')
    assert 'startPage.routeTitle' in updates


def test_a_changed_source_text_asks_to_review_its_translation():
    before = model.validate_authored_expedition(_course(routeTitle={'nl': 'Onze route', 'de': 'Unsere Route'}))
    after = deepcopy(before)
    after['startPage']['routeTitle']['nl'] = 'De route van vandaag'
    model.mark_translations_for_review(before, after, 'nl', canonical_source=True)
    assert after['startPage']['routeTitle']['_review'] == {'de': True}


def test_a_save_keeps_the_texts_and_refuses_one_that_is_too_long(setup):
    client = setup
    created = client.post('/api/elearning/expeditions', headers=HEADERS, json={
        'title': 'Pijn', 'defaultLanguage': 'nl', 'enabledLanguages': ['nl', 'de'],
        'startPage': {'title': {'nl': 'Pijn'}, 'scanToJoin': {'nl': 'Scan de code'},
                      'joinLine': {'nl': 'Of open {address} en typ de code.'}},
    })
    assert created.status_code == 201, created.json
    course = created.json['expedition']
    assert course['startPage']['scanToJoin']['nl'] == 'Scan de code'
    assert 'routeTitle' not in course['startPage']
    url = '/api/elearning/expeditions/' + course['id']
    lease = client.post(url + '/lease', headers=HEADERS, json={'action': 'acquire'}).json

    changed = deepcopy(course)
    changed['startPage']['routeTitle'] = {'nl': 'Onze route', 'en': '', 'de': ''}
    changed['startPage']['scanToJoin']['nl'] = ''
    saved = client.put(url, headers=HEADERS, json={**changed, 'lease_token': lease['lease_token'], 'base_revision': course['revision']})
    assert saved.status_code == 200, saved.json
    start = client.get(url, headers=HEADERS).json['expedition']['startPage']
    assert start['routeTitle']['nl'] == 'Onze route'
    assert start['scanToJoin']['nl'] == ''
    assert start['joinLine']['nl'] == 'Of open {address} en typ de code.'

    revision = client.get(url, headers=HEADERS).json['expedition']['revision']
    changed['startPage']['joinLine']['nl'] = 'x' * 301
    refused = client.put(url, headers=HEADERS, json={**changed, 'lease_token': lease['lease_token'], 'base_revision': revision})
    assert refused.status_code == 400 and '300' in refused.json['error']
    assert client.get(url, headers=HEADERS).json['expedition']['startPage'] == start
