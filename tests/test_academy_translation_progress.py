"""Translation progress is the same number on the course page, the translations overview and the translator view."""
from flask import Flask

from lecture_processor.domains.elearning import model
from lecture_processor.services import elearning_service as studio
from tests.test_academy_server_audit import ADMIN, LIBRARY, academy as academy_fixture, who

academy = academy_fixture


def _course(client, enabled):
    reflection = {'id': 'b_refl', 'type': 'reflection', 'data': {
        'prompt': {'nl': 'Wat neem je mee?', 'de': 'Was nehmen Sie mit?'},
        'placeholder': {'nl': 'Bijvoorbeeld: rust nemen'},
        'helperNote': {'nl': 'Je antwoord komt op je samenvattingskaart.'},
    }}
    payload = {
        'title': 'Sterk aan het werk', 'defaultLanguage': 'nl', 'enabledLanguages': enabled,
        'modules': [{'id': 'mod_a', 'title': {'nl': 'Station A', 'de': 'Station A'}, 'visibleToLearners': True,
                     'steps': [{'id': 's1', 'title': {'nl': 'Terugblik', 'de': 'Rückblick'}, 'blocks': [reflection]},
                               {'id': 's2', 'title': {'nl': 'Uitleg'}, 'blocks': []}]}],
    }
    created = client.post(LIBRARY, json=payload, headers=ADMIN)
    assert created.status_code == 201, created.json
    return created.json['expedition']['id']


def _translator_link(client, eid):
    created = client.post(f'{LIBRARY}/{eid}/sharing', headers=ADMIN, json={'action': 'create_grant', 'targetLanguage': 'de'})
    assert created.status_code == 201, created.json
    return created.json['grant']['id']


def _listed(client):
    return {course['id']: course for course in client.get('/api/academy/translations', headers=ADMIN).json['courses']}


def test_a_translator_link_lists_a_language_that_is_not_switched_on_yet_with_the_same_count_everywhere(academy):
    client = academy.client
    eid = _course(client, ['nl'])
    workspace = client.get(f'/api/academy/courses/{eid}/workspace', headers=ADMIN).json
    # The helper note of a reflection is never shown to a participant, so it is no text to translate.
    # Speaker notes have a count of their own; the progress counts the texts participants read.
    texts = [row for row in workspace['translations'] if not row.get('notes')]
    keys = [row['key'] for row in texts]
    assert not any(key.endswith('.helperNote') for key in keys)
    done = sum(row['status'] == 'translated' for row in texts)
    assert workspace['coverage']['de'] == {'translated': done, 'needsReview': 0, 'total': len(keys)}
    assert sum(key.startswith('startPage.feedback.') for key in keys) == 6
    assert (done, len(keys)) == (9, 11)
    # Without a translator link the course waits on the course page only.
    listed = _listed(client)[eid]
    assert 'pendingLanguages' not in listed and 'de' not in listed['languageCoverage']

    _translator_link(client, eid)
    listed = _listed(client)[eid]
    assert listed['pendingLanguages'] == ['de'] and listed['enabledLanguages'] == ['nl']
    assert listed['languageCoverage']['de'] == workspace['coverage']['de']


def test_a_revoked_link_or_a_switched_on_language_is_not_marked_as_waiting(academy):
    client = academy.client
    waiting, live = _course(client, ['nl']), _course(client, ['nl', 'de'])
    grant = _translator_link(client, waiting)
    _translator_link(client, live)
    assert client.post(f'{LIBRARY}/{waiting}/sharing', headers=ADMIN,
                       json={'action': 'revoke_grant', 'grantId': grant}).status_code == 200
    listed = _listed(client)
    assert 'pendingLanguages' not in listed[waiting] and 'pendingLanguages' not in listed[live]
    assert listed[live]['languageCoverage']['de']['total'] == 11


def test_the_editor_and_the_server_leave_out_the_same_unshown_text():
    course = {'defaultLanguage': 'nl', 'enabledLanguages': ['nl', 'de'], 'startPage': model.normalize_expedition_payload({})['startPage'],
              'modules': [{'id': 'm', 'title': {'nl': 'M', 'de': '', 'en': ''}, 'subtitle': {}, 'milestoneMessage': {},
                           'steps': [{'id': 's', 'title': {'nl': 'S', 'de': '', 'en': ''}, 'blocks': [
                               {'id': 'b', 'type': 'reflection', 'data': {'helperNote': {'nl': 'Notitie', 'de': '', 'en': ''}}}]}]}]}
    academy_rows = model.extract_translation_rows(course, 'nl', 'de', canonical_source=True)
    assert not any(row['key'].endswith('.helperNote') for row in academy_rows)
    # Lecture Processor keeps its own count.
    assert any(row['key'].endswith('.helperNote') for row in model.extract_translation_rows(course, 'nl', 'de'))
    assert model.compute_language_coverage(course)['de']['total'] == len(academy_rows) + 1
    assert model.compute_language_coverage(course, canonical_source=True)['de']['total'] == len(academy_rows)


def test_a_translator_added_by_email_sees_the_language_before_it_is_switched_on(academy):
    client = academy.client
    eid = _course(client, ['nl'])
    assert client.post(f'{LIBRARY}/{eid}/sharing', headers=ADMIN, json={
        'action': 'add_member', 'email': 'vertaler@example.test', 'role': 'translate'}).status_code == 200
    listed = {course['id']: course for course in client.get('/api/academy/translations', headers=who('vertaler')).json['courses']}
    assert listed[eid]['pendingLanguages'] == ['de']
    assert listed[eid]['languageCoverage']['de'] == {'translated': 9, 'needsReview': 0, 'total': 11}


def test_lecture_processor_keeps_the_course_summaries_it_already_stored():
    stored = {'revision': 4, '_summary': {'v': 1, 'revision': 4, 'languageCoverage': {}, 'outline': [], 'coverMedia': {}}}
    for academy, version in ((False, 1), (True, 4)):
        app = Flask('summaries')
        app.config['XPED_ACADEMY'] = academy
        with app.app_context():
            # Lecture Processor never refills older summaries, so its first version stays the current one.
            assert (studio.current_summary(stored) is not None) is (not academy)
            assert studio.course_summary({'revision': 1, 'defaultLanguage': 'nl', 'modules': []})['v'] == version


def test_academy_refreshes_existing_coverage_that_includes_hidden_stations(academy):
    eid = _course(academy.client, ['nl', 'de'])
    path = 'elearning_expeditions/' + eid
    exp = academy.store.get(path)
    stale = exp['_summary']
    del exp['startPage']['feedback']
    stale['v'] = 3
    stale['languageCoverage']['de']['total'] = 6
    exp['modules'].append({**exp['modules'][0], 'id': 'unpublished', 'title': {'nl': 'Concept'},
                           'visibleToLearners': False, 'steps': []})
    academy.store.put(path, exp)
    assert _listed(academy.client)[eid]['languageCoverage']['de']['total'] == 11


def test_owner_can_track_a_translation_before_its_language_is_enabled(academy):
    client = academy.client
    eid = _course(client, ['nl'])
    path = f'/api/academy/courses/{eid}'
    # A deadline or an invitation by email puts this language in the worklist just like a translator link.
    expected = client.get(path + '/workspace', headers=ADMIN).json['coverage']['de']
    assert expected['total'] > 0
    assert client.post(path + '/translation-date', headers=ADMIN, json={
        'date': '2030-10-12', 'language': 'de'}).status_code == 200
    scheduled = _listed(client)[eid]
    assert scheduled['pendingLanguages'] == ['de'] and scheduled['languageCoverage']['de'] == expected
    assert scheduled['deadlineOnly'] is True
    assert client.post(path + '/translation-date', headers=ADMIN, json={
        'date': None, 'language': 'de'}).status_code == 200
    assert 'pendingLanguages' not in _listed(client)[eid]
    assert client.post(f'{LIBRARY}/{eid}/sharing', headers=ADMIN, json={
        'action': 'add_member', 'email': 'vertaler@example.test', 'role': 'translate'}).status_code == 200
    assert client.post(path + '/translation-date', headers=ADMIN, json={
        'date': '2030-10-12', 'language': 'de'}).status_code == 200
    assigned = _listed(client)[eid]
    assert not assigned.get('deadlineOnly')
    assert assigned['pendingLanguages'] == ['de'] and assigned['languageCoverage']['de'] == expected
    assert assigned['enabledLanguages'] == ['nl']
    assert 'members' not in assigned and 'share' not in assigned


def test_translations_identify_courses_by_their_delivery_mode_and_cover(academy):
    client = academy.client
    cover = {'kind': 'xped', 'staticPath': '/static/images/xped/academy-rest.webp'}
    response = client.post(LIBRARY, headers=ADMIN, json={
        'title': 'Samen aan de slag', 'deliveryMode': 'presentation', 'enabledLanguages': ['nl', 'de'],
        'startPage': {'title': {'nl': 'Start'}, 'heroMedia': cover},
    })
    assert response.status_code == 201
    item = _listed(client)[response.json['expedition']['id']]
    assert item['deliveryMode'] == 'presentation'
    assert item['coverMedia']['staticPath'] == cover['staticPath']


def test_retired_profile_options_remain_in_history_but_do_not_delay_a_launch(academy):
    client = academy.client
    both = {'nl': 'Uitnodiging', 'de': 'Einladung'}
    profile = {'id': 'blk_job', 'type': 'profile_form', 'data': {
        'questions': [{'id': 'work', 'label': both}],
        'options': [{'id': 'active', 'question': 'work', 'label': both},
                    {'id': 'retired', 'question': 'work', 'label': {'nl': 'Vroeger'}, 'retired': True}],
    }}
    created = client.post(LIBRARY, headers=ADMIN, json={
        'title': 'Uitnodiging', 'localizedTitle': both, 'enabledLanguages': ['nl', 'de'],
        'startPage': {'title': both}, 'modules': [{'id': 'mod_a', 'title': both,
            'steps': [{'id': 'first', 'title': both, 'blocks': [profile]}]}],
    })
    assert created.status_code == 201, created.json
    course = created.json['expedition']
    options = course['modules'][0]['steps'][0]['blocks'][0]['data']['options']
    assert options[-1]['retired'] and options[-1]['label']['nl'] == 'Vroeger'
    workspace = client.get(f"/api/academy/courses/{course['id']}/workspace", headers=ADMIN).json
    keys = [field['key'] for field in workspace['translations']]
    assert any('.options.active.' in key for key in keys)
    assert not any('.options.retired.' in key for key in keys)
    assert workspace['coverage']['de']['translated'] == workspace['coverage']['de']['total']


def test_pending_work_reads_only_assigned_courses_together(academy, monkeypatch):
    client = academy.client
    assigned, scheduled, unassigned = (_course(client, ['nl']) for _ in range(3))
    _translator_link(client, assigned)
    _translator_link(client, assigned)
    assert client.post(f'/api/academy/courses/{scheduled}/translation-date', headers=ADMIN, json={
        'date': '2030-10-12', 'language': 'de'}).status_code == 200
    reads = []
    get_many = academy.store.get_many

    def track(paths, *, fields=None):
        reads.append(set(paths))
        return get_many(paths, fields=fields)

    monkeypatch.setattr(academy.store, 'get_many', track)
    listed = _listed(client)
    assert listed[assigned]['languageCoverage']['de'] == listed[scheduled]['languageCoverage']['de']
    assert 'pendingLanguages' not in listed[unassigned]
    assert reads == [{f'elearning_expeditions/{eid}' for eid in (assigned, scheduled)}]
