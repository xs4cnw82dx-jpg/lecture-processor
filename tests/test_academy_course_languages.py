"""Course language choices across translation, publication and live sessions."""
import csv
import io

import pytest

from lecture_processor.services import elearning_live
from tests.test_academy_drawing_library import edit
from tests.test_academy_server_audit import ADMIN, LIBRARY, academy as academy
from tests.test_elearning_api import setup as legacy_fixture

lecture_processor = legacy_fixture
STEP_TITLE = 'mod.station.stp.first.title'
TITLES = {'nl': 'Lees verder', 'de': 'Weiterlesen'}


def _publish(client, *, source='nl', title=TITLES, start=None, steps=None, modules=None):
    station = {'id': 'station', 'title': {'nl': 'Een', 'de': 'Eins'},
               'steps': steps or [{'id': 'first', 'title': title, 'blocks': []}]}
    payload = {
        'title': 'Route', 'defaultLanguage': source, 'enabledLanguages': ['nl', 'de'], 'deliveryMode': 'hybrid',
        'startPage': start or {}, 'modules': modules or [station],
    }
    created = client.post(LIBRARY, json=payload, headers=ADMIN)
    assert created.status_code == 201, created.json
    eid = created.json['expedition']['id']
    shared = client.post(f'{LIBRARY}/{eid}/sharing', headers=ADMIN, json={'action': 'update_public', 'enabled': True})
    assert shared.status_code == 200, shared.json
    return eid, '/api/elearning/public/' + shared.json['share']['token']


def _sheet(client, eid, source, target):
    result = client.get(f'{LIBRARY}/{eid}/translations/export.csv?source={source}&target={target}', headers=ADMIN)
    assert result.status_code == 200, result.json
    return list(csv.DictReader(io.StringIO(result.data.decode('utf-8-sig'))))


def _import_sheet(client, eid, target, rows):
    sheet = io.StringIO()
    writer = csv.DictWriter(sheet, fieldnames=rows[0].keys())
    writer.writeheader()
    writer.writerows(rows)
    saved = client.post(f'{LIBRARY}/{eid}/translations/import?target={target}', headers=ADMIN,
                        data={'file': (io.BytesIO(sheet.getvalue().encode('utf-8-sig')), 'course.csv')})
    assert saved.status_code == 200 and saved.json['appliedCount'] == 1


@pytest.mark.parametrize('source,target', [('nl', 'de'), ('de', 'nl')])
def test_feedback_defaults_are_editable_in_both_languages_before_the_first_edit(academy, source, target):
    client = academy.client
    eid, public = _publish(client, source=source)
    path = f'elearning_expeditions/{eid}'
    course = academy.store.get(path)
    initial = course['startPage']['feedback']
    assert set(initial) == {'title', 'intro', 'clarity', 'engagement', 'comment', 'thanks'}
    assert initial['title']['nl'] == 'Hoe was deze expeditie voor jou?'
    assert initial['title']['de'] == 'Wie war diese Expedition für Sie?'
    assert all(field['nl'] and field['de'] for field in initial.values())

    # Older courses can have missing, empty or partially customized form fields.
    legacy = {'title': {source: ' '}, 'thanks': {target: 'Danke!'}}
    course['startPage']['feedback'] = legacy
    academy.store.put(path, course)
    workspace = client.get(f'/api/academy/courses/{eid}/workspace', headers=ADMIN).json
    rows = {r['key']: r for r in workspace['translations'] if r['key'].startswith('startPage.feedback.')}
    assert len(rows) == 6 and all(r['status'] == 'translated' for r in rows.values())
    assert rows['startPage.feedback.title']['source'] == initial['title'][source]
    assert rows['startPage.feedback.thanks']['target'] == 'Danke!'
    assert academy.store.get(path)['startPage']['feedback'] == legacy
    assert client.get(public).json['expedition']['enabledLanguages'] == ['nl', 'de']

    sheet = _sheet(client, eid, source, target)
    title = next(row for row in sheet if row['field_key'] == 'startPage.feedback.title')
    assert title[source] == initial['title'][source] and title['target_' + target] == initial['title'][target]
    title['target_' + target] = 'Uw indruk?'
    _import_sheet(client, eid, target, sheet)
    saved = client.get(public).json['expedition']['startPage']['feedback']
    assert saved['title'] == {source: initial['title'][source], target: 'Uw indruk?'}
    assert saved['thanks'][target] == 'Danke!'


def test_feedback_defaults_preserve_gaps_and_reviews_for_custom_texts(academy):
    client = academy.client
    eid, public = _publish(client, start={'feedback': {
        'title': {'nl': 'Uw indruk?'},
        'intro': {'nl': 'Start.', 'de': 'Anfang.', '_review': {'de': True}},
    }})
    workspace = client.get(f'/api/academy/courses/{eid}/workspace', headers=ADMIN).json
    rows = {r['key']: r for r in workspace['translations']}
    assert rows['startPage.feedback.title']['status'] == 'untranslated'
    assert rows['startPage.feedback.intro']['status'] == 'needs_review'
    assert client.get(public).json['expedition']['enabledLanguages'] == ['nl']
    saved = edit(client, eid, lambda course: course['startPage']['feedback']['title'].update(nl=''))
    assert saved['startPage']['feedback']['title']['de'] == 'Wie war diese Expedition für Sie?'
    assert '_review' not in saved['startPage']['feedback']['title']
    assert saved['startPage']['feedback']['intro']['_review'] == {'de': True}


def test_resetting_feedback_only_clears_a_review_for_a_matching_template_pair(academy):
    client = academy.client
    eid, public = _publish(client, start={'feedback': {'comment': {'de': 'Wie war es?'}}})

    def translate(values):
        form = client.get(f'{LIBRARY}/{eid}', headers=ADMIN).json['expedition']['startPage']['feedback']
        originals = {'startPage.feedback.' + field: {'source': form[field]['nl'], 'target': form[field]['nl'],
                                                  'reference': form[field]['de']} for field in values}
        response = client.post(f'{LIBRARY}/{eid}/translations', headers=ADMIN, json={
            'targetLanguage': 'nl', 'originals': {'text': originals},
            'textUpdates': {'startPage.feedback.' + field: text for field, text in values.items()}})
        assert response.status_code == 200, response.json
        return response.json['expedition']['startPage']['feedback']

    changed = translate({'title': 'Uw indruk', 'comment': 'Wat vond u ervan?'})
    assert changed['title']['_review'] == changed['comment']['_review'] == {'de': True}
    assert client.get(public).json['expedition']['enabledLanguages'] == ['nl']
    restored = translate({'title': '', 'comment': ''})
    assert restored['title']['nl'] == 'Hoe was deze expeditie voor jou?' and '_review' not in restored['title']
    assert restored['comment']['de'] == 'Wie war es?' and restored['comment']['_review'] == {'de': True}
    assert client.get(public).json['expedition']['enabledLanguages'] == ['nl']


@pytest.mark.parametrize('source,target,older_sheet', [('de', 'nl', False), ('nl', 'de', False), ('de', 'nl', True)])
def test_translation_sheet_includes_the_source_and_imports_the_edited_target(academy, source, target, older_sheet):
    client = academy.client
    eid, public = _publish(client, source=source, title={source: TITLES[source]})
    rows = _sheet(client, eid, source, target)
    step = next(row for row in rows if row['field_key'] == STEP_TITLE)
    assert step[source] == TITLES[source]
    assert step['source_version'] and step['target_version']
    if older_sheet:
        for row in rows:
            del row['de']
    step['target_' + target] = TITLES[target]
    _import_sheet(client, eid, target, rows)
    assert client.get(public).json['expedition']['modules'][0]['steps'][0]['title'] == TITLES


@pytest.mark.parametrize('source,target', [('de', 'nl'), ('nl', 'de')])
def test_translation_sheet_keeps_an_old_suggestion_without_counting_it_as_done(academy, source, target):
    client = academy.client
    eid, public = _publish(client, source=source)
    original = _sheet(client, eid, target, source)
    next(row for row in original if row['field_key'] == STEP_TITLE)['target_' + source] = 'A'
    _import_sheet(client, eid, source, original)
    after = _sheet(client, eid, source, target)
    step = next(row for row in after if row['field_key'] == STEP_TITLE)
    assert step['target_' + target] == TITLES[target]
    assert step['status'] == 'untranslated'
    assert {row['status'] for row in after} <= {'translated', 'untranslated'}
    assert client.get(public).json['expedition']['enabledLanguages'] == [source]


@pytest.mark.parametrize('primary,reference', [('de', 'nl'), ('nl', 'de')])
def test_reversed_sheet_checks_the_visible_reference_before_replacing_the_course_text(academy, primary, reference):
    client = academy.client
    eid, _ = _publish(client, source=primary)
    endpoint = f'{LIBRARY}/{eid}/translations'
    rows = _sheet(client, eid, reference, primary)
    step = next(row for row in rows if row['field_key'] == STEP_TITLE)
    assert step[reference] == TITLES[reference] and step['target_' + primary] == TITLES[primary]
    step['target_' + primary] = 'A'
    _import_sheet(client, eid, primary, rows)

    before = _sheet(client, eid, reference, primary)
    changed = client.post(endpoint, headers=ADMIN, json={
        'targetLanguage': reference, 'textUpdates': {STEP_TITLE: 'B'},
        'originals': {'text': {STEP_TITLE: {'source': 'A', 'target': TITLES[reference], 'needsReview': True}}},
    })
    assert changed.status_code == 200
    old_row = next(row for row in before if row['field_key'] == STEP_TITLE)
    old_row['target_' + primary] = 'C'
    sheet = io.StringIO()
    writer = csv.DictWriter(sheet, fieldnames=old_row.keys())
    writer.writeheader()
    writer.writerow(old_row)
    refused = client.post(endpoint + '/import?target=' + primary, headers=ADMIN, json={'csv': sheet.getvalue()})
    assert refused.status_code == 409
    saved = client.get(f'{LIBRARY}/{eid}', headers=ADMIN).json['expedition']
    assert saved['modules'][0]['steps'][0]['title'][primary] == 'A'


def test_the_german_reference_column_cannot_be_imported_as_the_target(academy):
    client = academy.client
    eid, _ = _publish(client, source='de', title={'de': TITLES['de']})
    endpoint = f'{LIBRARY}/{eid}/translations'
    sheet = client.get(endpoint + '/export.csv?target=nl', headers=ADMIN).data.decode('utf-8-sig')
    assert client.post(endpoint + '/import?target=de', headers=ADMIN, json={'csv': sheet}).status_code == 400


@pytest.mark.parametrize('method', ['editor', 'csv'])
def test_translator_can_finish_a_draft_while_the_language_stays_off(academy, method):
    client = academy.client
    eid, public = _publish(client, title={'nl': TITLES['nl']})
    edit(client, eid, lambda course: course.update(enabledLanguages=['nl']))
    url = f'{LIBRARY}/{eid}'
    invitation = client.post(url + '/sharing', headers=ADMIN, json={'action': 'create_grant', 'targetLanguage': 'de'})
    token = invitation.json['grant']['urlPath'].rsplit('/', 1)[-1]
    grant = client.post('/api/elearning/grant-session', json={'token': token})
    translator = {'X-Elearning-Access': grant.json['accessToken']}
    if method == 'editor':
        saved = client.post(url + '/translations', headers=translator, json={
            'targetLanguage': 'de', 'textUpdates': {STEP_TITLE: TITLES['de']},
            'originals': {'text': {STEP_TITLE: {'source': TITLES['nl'], 'target': ''}}}})
    else:
        # Older files used a bare language name for the target column.
        saved = client.post(url + '/translations/import?target=de', headers=translator,
                            json={'csv': f"field_key,de\n{STEP_TITLE},{TITLES['de']}\n"})
    assert saved.status_code == 200, saved.json
    draft = client.get(url, headers=translator).json['expedition']
    assert draft['modules'][0]['steps'][0]['title']['de'] == TITLES['de']
    assert draft['enabledLanguages'] == ['nl']
    listed, = client.get('/api/academy/translations', headers=ADMIN).json['courses']
    assert listed['pendingLanguages'] == ['de']
    assert listed['languageCoverage']['de'] == {'total': 8, 'translated': 8, 'needsReview': 0}
    for path, headers in ((public, {}), (url + '/participant-view', ADMIN)):
        course = client.get(path, headers=headers).json['expedition']
        assert course['enabledLanguages'] == ['nl']
        assert 'de' not in course['modules'][0]['steps'][0]['title']
    edit(client, eid, lambda course: course.update(enabledLanguages=['nl', 'de']))
    assert client.get(public).json['expedition']['enabledLanguages'] == ['nl', 'de']


@pytest.mark.parametrize('source,target', [('nl', 'de'), ('de', 'nl')])
@pytest.mark.parametrize('field', ['routeTitle', 'routeCount', 'highlightsTitle', 'scanToJoin', 'anonymousNotice', 'joinLine'])
def test_clearing_an_optional_label_keeps_the_source_available_and_the_translation_in_review(academy, field, source, target):
    client = academy.client
    eid, public = _publish(client, source=source, start={field: {'nl': 'Onze route', 'de': 'Unsere Route'}})
    assert client.get(public).json['expedition']['enabledLanguages'] == ['nl', 'de']
    saved = edit(client, eid, lambda course: course['startPage'][field].update({source: ''}))
    assert saved['startPage'][field]['_review'] == {target: True}
    result = client.get(public)
    assert result.status_code == 200, result.json
    assert result.json['expedition']['enabledLanguages'] == [source]
    assert result.json['expedition']['startPage'][field] == {source: ''}
    workspace = client.get(f'/api/academy/courses/{eid}/workspace', headers=ADMIN).json
    row = next(item for item in workspace['translations'] if item['key'] == f'startPage.{field}')
    assert row['source'] == ''
    assert row['target'] == saved['startPage'][field][target]


def test_a_required_source_text_still_counts_towards_completeness(academy):
    client = academy.client
    eid, public = _publish(client)
    edit(client, eid, lambda course: course['modules'][0]['steps'][0]['title'].update(nl=''))
    assert client.get(public).status_code == 410


def test_translating_text_leaves_older_picture_structure_intact(academy):
    client = academy.client
    pictures = [{'id': 'first', 'title': {'nl': TITLES['nl']}, 'blocks': [
        {'id': 'question', 'type': 'image_choice', 'data': {'options': [{'id': 'blue', 'label': {'nl': 'Blauw'}}]}},
        {'id': 'repeat', 'type': 'image_choice', 'data': {'checkupOf': 'question'}},
    ]}]
    eid, _ = _publish(client, steps=pictures)
    path = f'elearning_expeditions/{eid}'
    course = academy.store.get(path)
    blocks = course['modules'][0]['steps'][0]['blocks']
    del blocks[0]['data']['checkupOf'], blocks[1]['settings']
    academy.store.put(path, course)
    saved = client.post(f'{LIBRARY}/{eid}/translations', headers=ADMIN,
                        json={'targetLanguage': 'de', 'textUpdates': {STEP_TITLE: TITLES['de']}})
    assert saved.status_code == 200
    assert academy.store.get(path)['modules'][0]['steps'][0]['blocks'] == blocks


@pytest.mark.parametrize('method', ['editor', 'csv'])
def test_translating_a_picture_choice_also_updates_its_repeat(academy, method, request):
    elearning_live.reset_memory()
    request.addfinalizer(elearning_live.reset_memory)
    client = academy.client
    choices = [{'id': 'blue', 'label': {'nl': 'Blauw'}}, {'id': 'red', 'label': {'nl': 'Rood', 'de': 'Rot'}}]
    steps = [
        {'id': 'first', 'title': TITLES, 'blocks': [{'id': 'question', 'type': 'image_choice', 'data': {'options': choices}}]},
        {'id': 'last', 'title': TITLES, 'blocks': [{'id': 'repeat', 'type': 'image_choice', 'data': {'checkupOf': 'question'}}]},
    ]
    eid, public = _publish(client, steps=steps)
    url = f'{LIBRARY}/{eid}'
    key, = [row['field_key'] for row in _sheet(client, eid, 'nl', 'de') if row['nl'] == 'Blauw']
    if method == 'editor':
        saved = client.post(url + '/translations', headers=ADMIN, json={'targetLanguage': 'de', 'textUpdates': {key: 'Blau'}})
    else:
        saved = client.post(url + '/translations/import?target=de', headers=ADMIN,
                            json={'csv': f'field_key,target_de\n{key},Blau\n'})
    assert saved.status_code == 200, saved.json

    def label(step):
        return step['blocks'][0]['data']['options'][0]['label']['de']

    for path, headers in ((public, {}), (url + '/participant-view', ADMIN)):
        course = client.get(path, headers=headers).json['expedition']
        assert [label(step) for step in course['modules'][0]['steps']] == ['Blau', 'Blau']
    code = client.post(url + '/live-sessions', headers=ADMIN, json={'language': 'de'}).json['session']['code']
    for index in (1, 2):
        moved = client.patch(f'/api/elearning/live-sessions/{code}', headers=ADMIN, json={'currentSlideIndex': index})
        assert moved.status_code == 200
        assert label(client.get(f'/api/elearning/public/live/{code}').json['currentSlide']) == 'Blau'


def _course_with_hidden_original(client, german):
    options = [{'id': 'blue', 'label': {'nl': 'Blauw', 'de': german}}, {'id': 'red', 'label': {'nl': 'Rood', 'de': 'Rot'}}]
    original = {'id': 'question', 'type': 'image_choice', 'data': {'options': options}}
    repeat = {'id': 'repeat', 'type': 'image_choice', 'data': {'checkupOf': 'question'}}
    return _publish(client, modules=[
        {'id': 'hidden', 'title': {'nl': 'Concept'}, 'visibleToLearners': False,
         'steps': [{'id': 'first', 'title': TITLES, 'blocks': [original]}]},
        {'id': 'visible', 'title': TITLES, 'steps': [{'id': 'last', 'title': TITLES, 'blocks': [repeat]}]},
    ])


@pytest.mark.parametrize('method', ['editor', 'csv', 'source_translation', 'source_edit'])
def test_visible_repeat_requires_reviewed_choices_even_when_the_original_is_hidden(academy, request, method):
    elearning_live.reset_memory()
    request.addfinalizer(elearning_live.reset_memory)
    client = academy.client
    eid, public = _course_with_hidden_original(client, 'Blau')
    url = f'{LIBRARY}/{eid}'
    before = client.get(public).json['expedition']
    assert [module['id'] for module in before['modules']] == ['visible']
    assert before['enabledLanguages'] == ['nl', 'de']
    rows = _sheet(client, eid, 'nl', 'de')
    choice, = [row for row in rows if row['nl'] == 'Blauw']
    key = choice['field_key']
    assert key.startswith('mod.hidden.')
    if method == 'csv':
        choice['target_de'] = ''
        _import_sheet(client, eid, 'de', rows)
    elif method == 'source_edit':
        def change(course):
            course['modules'][0]['steps'][0]['blocks'][0]['data']['options'][0]['label']['nl'] = 'Groen'
        edit(client, eid, change)
    else:
        target, original, value = ('nl', 'Blauw', 'Groen') if method == 'source_translation' else ('de', 'Blau', '')
        saved = client.post(url + '/translations', headers=ADMIN, json={
            'targetLanguage': target, 'textUpdates': {key: value},
            'originals': {'text': {key: {'source': 'Blauw', 'target': original}}}})
        assert saved.status_code == 200, saved.json

    def label(step):
        return step['blocks'][0]['data']['options'][0]['label']

    expected = {'nl': 'Groen' if method.startswith('source') else 'Blauw'}
    for path, headers in ((public, {}), (url + '/participant-view', ADMIN)):
        course = client.get(path, headers=headers).json['expedition']
        assert course['enabledLanguages'] == ['nl']
        assert label(course['modules'][0]['steps'][0]) == expected
    code = client.post(url + '/live-sessions', headers=ADMIN, json={'language': 'nl'}).json['session']['code']
    assert client.patch(f'/api/elearning/live-sessions/{code}', headers=ADMIN, json={'currentSlideIndex': 1}).status_code == 200
    phone = client.get(f'/api/elearning/public/live/{code}').json
    assert phone['enabledLanguages'] == ['nl']
    assert label(phone['currentSlide']) == expected


def test_lecture_processor_keeps_its_language_list_with_a_partial_picture_translation(lecture_processor):
    client, _ = lecture_processor
    _, public = _course_with_hidden_original(client, '')
    assert client.get(public).json['expedition']['enabledLanguages'] == ['nl', 'de']


def test_lecture_processor_preserves_its_csv_layout_and_enables_a_new_translation(lecture_processor):
    client, _ = lecture_processor
    eid, _ = _publish(client, source='de', title={'de': TITLES['de']})
    edit(client, eid, lambda course: course.update(enabledLanguages=['de']))
    assert list(_sheet(client, eid, 'de', 'nl')[0]) == ['field_key', 'location', 'nl', 'en', 'target_nl', 'status']
    saved = client.post(f'{LIBRARY}/{eid}/translations', headers=ADMIN,
                        json={'targetLanguage': 'nl', 'textUpdates': {STEP_TITLE: TITLES['nl']}})
    assert saved.status_code == 200, saved.json
    assert saved.json['expedition']['enabledLanguages'] == ['de', 'nl']
