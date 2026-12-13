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


def _publish(client, *, source='nl', title=TITLES, start=None, steps=None):
    station = {'id': 'station', 'title': {'nl': 'Een', 'de': 'Eins'},
               'steps': steps or [{'id': 'first', 'title': title, 'blocks': []}]}
    payload = {
        'title': 'Route', 'defaultLanguage': source, 'enabledLanguages': ['nl', 'de'], 'deliveryMode': 'hybrid',
        'startPage': start or {}, 'modules': [station],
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
    sheet = io.StringIO()
    writer = csv.DictWriter(sheet, fieldnames=step.keys())
    writer.writeheader()
    writer.writerows(rows)
    saved = client.post(f'{LIBRARY}/{eid}/translations/import?target={target}', headers=ADMIN,
                        data={'file': (io.BytesIO(sheet.getvalue().encode('utf-8-sig')), 'course.csv')})
    assert saved.status_code == 200 and saved.json['appliedCount'] == 1
    assert client.get(public).json['expedition']['modules'][0]['steps'][0]['title'] == TITLES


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
    assert listed['languageCoverage']['de'] == {'total': 2, 'translated': 2, 'needsReview': 0}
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


def test_lecture_processor_preserves_its_csv_layout_and_enables_a_new_translation(lecture_processor):
    client, _ = lecture_processor
    eid, _ = _publish(client, source='de', title={'de': TITLES['de']})
    edit(client, eid, lambda course: course.update(enabledLanguages=['de']))
    assert list(_sheet(client, eid, 'de', 'nl')[0]) == ['field_key', 'location', 'nl', 'en', 'target_nl', 'status']
    saved = client.post(f'{LIBRARY}/{eid}/translations', headers=ADMIN,
                        json={'targetLanguage': 'nl', 'textUpdates': {STEP_TITLE: TITLES['nl']}})
    assert saved.status_code == 200, saved.json
    assert saved.json['expedition']['enabledLanguages'] == ['de', 'nl']
