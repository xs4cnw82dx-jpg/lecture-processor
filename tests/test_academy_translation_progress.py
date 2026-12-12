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
    assert (done, len(keys)) == (3, 5)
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
    assert listed[live]['languageCoverage']['de']['total'] == 5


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
    assert listed[eid]['languageCoverage']['de'] == {'translated': 3, 'needsReview': 0, 'total': 5}


def test_lecture_processor_keeps_the_course_summaries_it_already_stored():
    stored = {'revision': 4, '_summary': {'v': 1, 'revision': 4, 'languageCoverage': {}, 'outline': [], 'coverMedia': {}}}
    for academy, version in ((False, 1), (True, 2)):
        app = Flask('summaries')
        app.config['XPED_ACADEMY'] = academy
        with app.app_context():
            # Lecture Processor never refills older summaries, so its first version stays the current one.
            assert (studio.current_summary(stored) is not None) is (not academy)
            assert studio.course_summary({'revision': 1, 'defaultLanguage': 'nl', 'modules': []})['v'] == version
