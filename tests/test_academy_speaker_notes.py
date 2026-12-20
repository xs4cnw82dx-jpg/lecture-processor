"""Speaker notes per language: how they are stored, translated and shown in the language being presented."""
import csv
import io
from copy import deepcopy

import pytest

from lecture_processor.domains.elearning import model, versions
from lecture_processor.services import elearning_live
from tests.test_academy_server_audit import ADMIN, LIBRARY, academy as academy
from tests.test_elearning_live_presentation import _auth, live_env as live_env

NOTES = 'mod.station.stp.step.presenterNotes'
DUTCH = 'DOEL: Uitleg.\nWAT JE ZEGT: "Welkom allemaal."'


def both(nl, de):
    return {'nl': nl, 'de': de}


def draft():
    return {
        'title': 'Lopen', 'defaultLanguage': 'nl', 'enabledLanguages': ['nl', 'de'], 'deliveryMode': 'presentation',
        'startPage': {'eyebrow': both('Expeditie', 'Expedition'), 'title': both('Welkom', 'Willkommen'),
                      'subtitle': both('Samen leren', 'Gemeinsam lernen'), 'ctaLabel': both('Start', 'Starten')},
        'modules': [{'id': 'station', 'title': both('Een', 'Eins'), 'steps': [
            {'id': 'step', 'title': both('Stap', 'Schritt'), 'authorNotes': 'Alleen voor collega’s',
             'presenterNotes': DUTCH, 'blocks': []}]}],
    }


def create(client):
    response = client.post(LIBRARY, headers=ADMIN, json=draft())
    assert response.status_code == 201, response.json
    course = response.json['expedition']
    return f"{LIBRARY}/{course['id']}", course


def stored_step(academy, course):
    return academy.store.get('elearning_expeditions/' + course['id'])['modules'][0]['steps'][0]


def store_plain_notes(academy, course, text=DUTCH):
    """A course saved before speaker notes had languages keeps them as one plain text."""
    path = 'elearning_expeditions/' + course['id']
    stored = academy.store.get(path)
    stored['modules'][0]['steps'][0]['presenterNotes'] = text
    academy.store.put(path, stored)


def translator_headers(client, url):
    invitation = client.post(url + '/sharing', headers=ADMIN, json={'action': 'create_grant', 'targetLanguage': 'de'})
    token = invitation.json['grant']['urlPath'].rsplit('/', 1)[-1]
    return {'X-Elearning-Access': client.post('/api/elearning/grant-session', json={'token': token}).json['accessToken']}


def test_speaker_notes_are_kept_per_language_and_a_plain_text_is_in_the_course_language():
    assert model.normalize_step({'id': 'step', 'presenterNotes': 'Vertel het verhaal.'}, 'de')['presenterNotes'] == \
        {'nl': '', 'en': '', 'de': 'Vertel het verhaal.'}
    kept = model.normalize_step({'id': 'step', 'presenterNotes': {'nl': 'Vertel.', 'de': 'Erzählen.', '_review': {'de': True}}})
    assert kept['presenterNotes'] == {'nl': 'Vertel.', 'en': '', 'de': 'Erzählen.', '_review': {'de': True}}
    assert 'presenterNotes' not in model.normalize_step({'id': 'step', 'presenterNotes': {'nl': '  ', 'de': ''}})
    assert 'presenterNotes' not in model.normalize_step({'id': 'step', 'presenterNotes': ''})


@pytest.mark.parametrize('notes, place', [('x' * 4001, []), ({'nl': 'Kort.', 'de': 'x' * 4001}, ['de'])])
def test_speaker_notes_keep_their_length_limit_in_every_language(notes, place):
    fits = model.build_default_expedition()
    fits['modules'][0]['steps'][0]['presenterNotes'] = {'nl': 'x' * 4000, 'de': 'y' * 4000}
    assert model.validate_authored_expedition(fits)['modules'][0]['steps'][0]['presenterNotes']['de'] == 'y' * 4000
    over = model.build_default_expedition()
    over['modules'][0]['steps'][0]['presenterNotes'] = notes
    with pytest.raises(model.CourseSizeLimit) as refused:
        model.validate_authored_expedition(over)
    assert refused.value.field == ['modules', 0, 'steps', 0, 'presenterNotes', *place] and refused.value.limit == 4000


def test_a_course_with_plain_notes_opens_with_notes_per_language_and_stays_stored_as_it_was(academy):
    client = academy.client
    url, course = create(client)
    store_plain_notes(academy, course)
    step = client.get(url, headers=ADMIN).json['expedition']['modules'][0]['steps'][0]
    assert step['presenterNotes'] == {'nl': DUTCH, 'en': '', 'de': ''} and step['authorNotes']
    # Reading changes nothing that is stored.
    assert stored_step(academy, course)['presenterNotes'] == DUTCH


def test_translators_read_and_translate_speaker_notes_but_never_the_notes_for_colleagues(academy):
    client = academy.client
    url, course = create(client)
    store_plain_notes(academy, course)
    translator = translator_headers(client, url)
    step = client.get(url, headers=translator).json['expedition']['modules'][0]['steps'][0]
    assert step['presenterNotes'] == {'nl': DUTCH, 'en': '', 'de': ''} and 'authorNotes' not in step
    saved = client.post(url + '/translations', headers=translator, json={
        'targetLanguage': 'de', 'textUpdates': {NOTES: 'ZIEL: Erklärung.'},
        'originals': {'text': {NOTES: {'source': DUTCH, 'target': ''}}}})
    assert saved.status_code == 200, saved.json
    step = saved.json['expedition']['modules'][0]['steps'][0]
    assert step['presenterNotes'] == {'nl': DUTCH, 'en': '', 'de': 'ZIEL: Erklärung.'} and 'authorNotes' not in step
    stored = stored_step(academy, course)
    assert stored['presenterNotes'] == {'nl': DUTCH, 'en': '', 'de': 'ZIEL: Erklärung.'}
    assert stored['authorNotes'] == 'Alleen voor collega’s'


def test_speaker_notes_do_not_count_towards_the_progress_participants_depend_on(academy):
    client = academy.client
    url, course = create(client)
    workspace = client.get(f"/api/academy/courses/{course['id']}/workspace", headers=ADMIN).json
    rows = {row['key']: row for row in workspace['translations']}
    assert rows[NOTES] == {'key': NOTES, 'source': DUTCH, 'target': '', 'status': 'untranslated', 'notes': True}
    assert not any(row.get('notes') for key, row in rows.items() if key != NOTES)
    # Every text participants read is German, so German is complete while its speaker notes are not.
    coverage = workspace['coverage']['de']
    assert coverage['translated'] == coverage['total'] == len(rows) - 1 and not coverage['needsReview']

    # Changed Dutch notes ask for a look at the German notes, still without touching the progress.
    lease = client.post(url + '/lease', headers=ADMIN, json={'action': 'acquire'}).json['lease_token']
    edited = deepcopy(course)
    edited['modules'][0]['steps'][0]['presenterNotes'] = {'nl': DUTCH, 'de': 'ZIEL: Erklärung.'}
    edited = client.put(url, headers=ADMIN, json={**edited, 'lease_token': lease, 'base_revision': course['revision'],
                                                  'editedLanguage': 'de'}).json['expedition']
    edited['modules'][0]['steps'][0]['presenterNotes']['nl'] = DUTCH + ' Vertel daarna het verhaal.'
    saved = client.put(url, headers=ADMIN, json={**edited, 'lease_token': lease, 'base_revision': edited['revision'],
                                                 'editedLanguage': 'nl'})
    assert saved.status_code == 200, saved.json
    assert stored_step(academy, course)['presenterNotes']['_review'] == {'de': True}
    workspace = client.get(f"/api/academy/courses/{course['id']}/workspace", headers=ADMIN).json
    assert {row['key']: row['status'] for row in workspace['translations']}[NOTES] == 'needs_review'
    assert workspace['coverage']['de'] == coverage


def test_the_translation_file_carries_speaker_notes_both_ways(academy):
    client = academy.client
    url, course = create(client)
    store_plain_notes(academy, course)
    exported = client.get(url + '/translations/export.csv?target=de', headers=ADMIN)
    rows = {row['field_key']: row for row in csv.DictReader(io.StringIO(exported.data.decode('utf-8-sig')))}
    assert rows[NOTES]['location'] == 'Station 1 · Step 1 · Speaker notes'
    assert rows[NOTES]['nl'] == DUTCH and rows[NOTES]['target_de'] == '' and rows[NOTES]['status'] == 'untranslated'

    imported = client.post(url + '/translations/import?target=de', headers=translator_headers(client, url),
                           json={'csv': f'field_key,target_de\n{NOTES},ZIEL: Erklärung.\n'})
    assert imported.status_code == 200 and imported.json['appliedCount'] == 1
    assert stored_step(academy, course)['presenterNotes'] == {'nl': DUTCH, 'en': '', 'de': 'ZIEL: Erklärung.'}


def test_the_history_shows_no_change_when_plain_notes_get_languages_and_counts_their_translation():
    before = model.normalize_expedition_payload(draft())
    before['modules'][0]['steps'][0]['presenterNotes'] = DUTCH
    after = model.normalize_expedition_payload(draft())
    assert versions.compare(before, after)['totals'] == {'changes': 0, 'steps': 0}
    after['modules'][0]['steps'][0]['presenterNotes']['de'] = 'ZIEL: Erklärung.'
    changes = [row for group in versions.compare(before, after)['groups'] for step in group.get('steps') or []
               for row in step['changes']]
    assert changes == [{'type': 'translation', 'language': 'de', 'count': 1}]


@pytest.mark.parametrize('german_offered', [True, False])
def test_the_presenter_gets_the_notes_in_the_languages_the_slides_are_shown_in(live_env, german_offered):
    client, db = live_env
    title = both('Een', 'Eins') if german_offered else {'nl': 'Een'}
    formatting = {'nl': [{'start': 0, 'end': 6, 'style': 4}], 'de': [{'start': 0, 'end': 8, 'style': 2}]}
    course = model.normalize_expedition_payload({**draft(), 'modules': [{'id': 'station', 'title': both('Een', 'Eins'), 'steps': [
        {'id': 'one', 'title': title, 'presenterNotes': {'nl': 'Vertel.', 'de': 'Erzählen.', '_review': {'de': True},
                                                        '_format': formatting}},
        {'id': 'two', 'title': both('Twee', 'Zwei'), 'presenterNotes': 'Oude notitie.'},
        {'id': 'three', 'title': both('Drie', 'Drei'), 'authorNotes': 'Alleen deze notitie.'}]}]})
    course['modules'][0]['steps'][1]['presenterNotes'] = 'Oude notitie.'
    course.update(id='talk', owner_uid='owner', members={}, member_emails=[])
    db.put('elearning_expeditions/talk', course)
    created = client.post('/api/elearning/expeditions/talk/live-sessions', headers=_auth(), json={})
    assert created.status_code == 201, created.json
    assert created.json['expedition']['enabledLanguages'] == (['nl', 'de'] if german_offered else ['nl'])
    # German notes come with German slides only, with the mark that they are to be checked.
    first = {'nl': 'Vertel.', 'en': '', 'de': 'Erzählen.', '_review': {'de': True}} if german_offered else {'nl': 'Vertel.', 'en': '', 'de': ''}
    first['_format'] = formatting if german_offered else {'nl': formatting['nl']}
    assert [slide['presenterNotes'] for slide in created.json['slides']] == [first, 'Oude notitie.', 'Alleen deze notitie.']
    code = created.json['session']['code']
    client.patch(f'/api/elearning/live-sessions/{code}', headers=_auth(), json={'currentSlideIndex': 1})
    phone = client.get(f'/api/elearning/public/live/{code}?sid=sess_participant_a1').json
    assert 'presenterNotes' not in str(phone) and 'Erzählen' not in str(phone)
    elearning_live.reset_memory()


def test_an_editor_tab_opened_before_notes_had_languages_keeps_the_other_languages(academy):
    client = academy.client
    url, course = create(client)
    lease = client.post(url + '/lease', headers=ADMIN, json={'action': 'acquire'}).json['lease_token']
    course['modules'][0]['steps'][0]['presenterNotes'] = {'nl': DUTCH, 'de': 'ZIEL: Erklärung.'}
    course = client.put(url, headers=ADMIN, json={**course, 'lease_token': lease, 'base_revision': course['revision'],
                                                   'editedLanguage': 'de'}).json['expedition']
    # Such a tab sends the notes as one plain text in the course's language.
    older = deepcopy(course)
    older['modules'][0]['steps'][0]['presenterNotes'] = 'DOEL: Uitleg met een voorbeeld.'
    saved = client.put(url, headers=ADMIN, json={**older, 'lease_token': lease, 'base_revision': course['revision']})
    assert saved.status_code == 200, saved.json
    notes = stored_step(academy, course)['presenterNotes']
    assert notes['nl'] == 'DOEL: Uitleg met een voorbeeld.' and notes['de'] == 'ZIEL: Erklärung.'
    # The German notes were written for the earlier Dutch notes.
    assert notes['_review'] == {'de': True}


def test_an_older_tab_never_gives_a_step_the_notes_of_another_step_with_the_same_id():
    stored = model.normalize_expedition_payload(draft())
    steps = stored['modules'][0]['steps']
    steps[0]['presenterNotes'] = {'nl': DUTCH, 'en': '', 'de': ''}
    # A second step with the same ID, from before every step had one of its own, and a step of its own.
    steps.append({**deepcopy(steps[0]), 'title': both('Twee', 'Zwei'),
                  'presenterNotes': {'nl': 'Andere stap.', 'en': '', 'de': 'Anderer Schritt.'}})
    steps.append({**deepcopy(steps[0]), 'id': 'own', 'title': both('Drie', 'Drei'),
                  'presenterNotes': {'nl': 'Eigen stap.', 'en': '', 'de': 'Eigener Schritt.'}})
    sent = deepcopy(stored)
    for step, text in zip(sent['modules'][0]['steps'], ('DOEL: Nieuw.', 'Andere stap.', 'Eigen stap, nieuw.')):
        step['presenterNotes'] = text
    saved = model.validate_authored_expedition(sent, stored)['modules'][0]['steps']
    assert [step['presenterNotes'] for step in saved] == [
        {'nl': 'DOEL: Nieuw.', 'en': '', 'de': ''},
        {'nl': 'Andere stap.', 'en': '', 'de': ''},
        {'nl': 'Eigen stap, nieuw.', 'en': '', 'de': 'Eigener Schritt.'},
    ]
