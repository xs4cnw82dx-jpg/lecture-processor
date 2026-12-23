"""What Lecture Processor's own course product does on its own host, apart from the Academy."""
import io
import csv
from urllib.parse import urlsplit

from flask import Flask
from lxml import html
import pytest

from lecture_processor.domains.elearning import model
from lecture_processor.services import elearning_live, elearning_service as service, elearning_storage
from tests.support.elearning_studio import ADMIN, LIBRARY, edit_course, make_course, store_edit
from tests.test_elearning_api import _create_sample, _post_pilot_response, auth_headers, setup as setup_fixture
from tests.test_elearning_live_presentation import _auth, _seed_presentation_course, _start

setup = setup_fixture

DRAWING = ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1120 500"><title>Zon</title>'
           '<circle cx="560" cy="250" r="120" fill="#FFD617"/><text x="560" y="460" font-size="32">Zon</text></svg>')
# Deeper than Python's JSON reader follows with a server's usual stack, and within the size a learner may send.
NESTED = '[' * 250_000 + ']' * 250_000
TITLES = {'nl': 'Lees verder', 'de': 'Weiterlesen'}


def _drawing_block(**data):
    return {'id': 'blk_zon', 'type': 'custom_visual',
            'data': {'preset': 'custom-svg', 'svgMarkup': DRAWING, 'alt': {'nl': 'Een gele zon.'}, **data}}


def _publish(client, modules, *, source='nl'):
    created = client.post(LIBRARY, headers=ADMIN, json={
        'title': 'Route', 'defaultLanguage': source, 'enabledLanguages': ['nl', 'de'], 'modules': modules})
    assert created.status_code == 201, created.json
    eid = created.json['expedition']['id']
    shared = client.post(f'{LIBRARY}/{eid}/sharing', headers=ADMIN, json={'action': 'update_public', 'enabled': True})
    assert shared.status_code == 200, shared.json
    return eid, '/api/elearning/public/' + shared.json['share']['token']


# --- Pages ---


def test_printed_and_bookmarked_links_open_on_this_host(client):
    for path in ('/physio/elearning', '/physio/elearning/sample/edit', '/physio/elearning/sample/responses',
                 '/elearning/p/printed-learner-link', '/elearning/p/bad', '/elearning/translate/synthetic-grant'):
        result = client.get(path)
        assert result.status_code == 200, path
        page = html.fromstring(result.data)
        assert not page.xpath('//*[@id="academy-firebase-config"]'), path
        assert not page.xpath('//a[starts-with(@href,"/start/")]'), path
    assert client.get('/start/privacy').status_code == 404
    assert html.fromstring(client.get('/physio/elearning').data).xpath('//a[@href="https://xped.academy/"]')


@pytest.mark.parametrize('path', ('/physio/elearning', '/physio/elearning/x/edit', '/physio/elearning/x/responses'))
def test_course_pages_keep_their_own_look(client, path):
    response = client.get(path)
    assert response.status_code == 200
    page = html.fromstring(response.data)
    assert page.get('data-product') is None
    sheets = page.xpath('//head/link[@rel="stylesheet"]/@href')
    assert sheets and not any('fontshare' in sheet or 'elearning-foundation' in sheet for sheet in sheets)


def test_every_file_a_course_page_links_is_served(client):
    linked = set()
    for path in ('/physio/elearning', '/physio/elearning/x/edit', '/physio/elearning/x/responses', '/elearning/p/x',
                 '/elearning/translate/x'):
        page = html.fromstring(client.get(path).data)
        linked.update(url for url in page.xpath('//script/@src | //link/@href | //img/@src') if url.startswith('/static/'))
    assert len(linked) > 30
    assert not [url for url in sorted(linked) if client.get(url).status_code != 200]


def test_the_editor_has_its_own_translation_reference_and_sharing_dialog(client):
    page = html.fromstring(client.get('/physio/elearning/preview/edit').data)
    assert page.xpath('//*[@id="el-tr-alt-toggle"]')
    assert page.xpath('//*[@id="el-share-dialog"]//*[@id="el-share-rotate-btn"]')
    for mode in ('translate', 'preview'):
        assert not page.get_element_by_id('el-mode-' + mode).xpath('.//main | .//*[@role="main"]')


def test_the_editor_loads_the_sharing_dialog_before_itself(client):
    for path in ('/physio/elearning/preview/edit', '/elearning/translate/synthetic-grant'):
        page = html.fromstring(client.get(path).data)
        loaded = [urlsplit(src).path.rsplit('/', 1)[-1].replace('.min.js', '.js') for src in page.xpath('//script[@src]/@src')]
        assert loaded.index('elearning-qr.js') < loaded.index('elearning-share-dialog.js') < loaded.index('elearning-builder.js'), path


# --- Authoring ---


def test_anyone_signed_in_can_make_and_copy_a_course(setup):
    client, _ = setup
    author = auth_headers('author')
    assert client.get('/api/academy/authors', headers=auth_headers('studio-owner')).status_code == 404
    assert 'canCreate' not in client.get(LIBRARY, headers=author).json
    created = client.post(LIBRARY, json={'title': 'Synthetic course'}, headers=author)
    assert created.status_code == 201, created.json
    course = created.json['expedition']
    assert client.post(f"{LIBRARY}/{course['id']}/duplicate", headers=author, json={}).status_code == 201


def test_the_revision_names_the_editor_and_only_collaborators_may_ask(setup):
    client, _ = setup
    course = _create_sample(client)
    url = f"{LIBRARY}/{course['id']}"
    client.post(url + '/lease', headers=auth_headers(), json={'action': 'acquire'})
    # The headers with which an Academy editor waits for changes mean nothing here: the answer comes at once.
    shown = client.get(url + '/revision', headers=auth_headers(**{'X-Xped-Follow': 'read'}))
    assert shown.status_code == 200 and set(shown.json) == {'revision', 'updatedAt', 'editor'}
    assert shown.json['revision'] == course['revision'] and shown.json['editor']['expires_at'] > service.now()
    assert client.get(url + '/revision', headers=auth_headers('stranger')).status_code == 403


def test_courses_never_reach_the_drawing_library(setup):
    client, db = setup
    exp = _create_sample(client)
    url = f"{LIBRARY}/{exp['id']}"
    token = client.post(url + '/lease', headers=auth_headers(), json={'action': 'acquire'}).json['lease_token']
    exp['modules'][0]['steps'][0]['blocks'].append(_drawing_block())
    saved = client.put(url, headers=auth_headers(), json={**exp, 'lease_token': token, 'base_revision': exp['revision']})
    assert saved.status_code == 200
    assert client.post(url + '/duplicate', headers=auth_headers(), json={}).status_code == 201
    assert client.delete(url, headers=auth_headers()).status_code == 200
    assert not [path for path in db.data if path.startswith('academy_')]


def test_an_animated_drawing_keeps_only_timing_a_browser_can_play():
    def drawing(splines):
        return ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="2">'
                f'<animate attributeName="r" values="2;4" dur="2s" calcMode="spline" keySplines="{splines}"/></circle></svg>')
    assert 'keySplines="0.4 0 0.6 1"' in model.sanitize_svg_markup(drawing('0.4 0 0.6 1'))
    for wrong in ('0.4 0 0.6', '0.4 0 0.6 2', 'none'):
        assert 'keySplines' not in model.sanitize_svg_markup(drawing(wrong))


def test_a_course_keeps_no_versions(setup, monkeypatch):
    client, store = setup
    course = _create_sample(client)
    url = f"{LIBRARY}/{course['id']}"
    later = service.now() + 3 * 86400
    monkeypatch.setattr(service, 'now', lambda: later)
    lease = client.post(url + '/lease', headers=auth_headers(), json={'action': 'acquire'}).json
    course['title'] = 'Een andere dag'
    saved = client.put(url, headers=auth_headers(), json={**course, 'lease_token': lease['lease_token'],
                                                          'base_revision': course['revision']})
    assert saved.status_code == 200, saved.json
    assert not [path for path in store.data if path.startswith('elearning_versions/')]
    assert not {'_editedAt', '_versionDay'} & set(store.get('elearning_expeditions/' + course['id']))


def test_step_targets_and_presentation_time_are_not_read(setup):
    client, _ = setup
    content = {'title': 'Pilot', 'modules': [{'id': 'mod_a', 'steps': [{'id': 's1', 'estimatedMinutes': 3}]}]}
    created = client.post(LIBRARY, headers=auth_headers(), json=content).json['expedition']
    assert 'estimatedMinutes' not in created['modules'][0]['steps'][0]
    response = client.get(f"{LIBRARY}/{created['id']}/responses", headers=auth_headers()).json
    assert 'estimatedMinutes' not in response['funnel'][0] and 'presentationSeconds' not in response['summary']


def test_stored_course_summaries_stay_current():
    stored = {'revision': 4, '_summary': {'v': 1, 'revision': 4, 'languageCoverage': {}, 'outline': [], 'coverMedia': {}}}
    with Flask('summaries').app_context():
        assert service.current_summary(stored) is not None
        assert service.course_summary({'revision': 1, 'defaultLanguage': 'nl', 'modules': []})['v'] == 1


# --- Translation ---


def test_a_partly_translated_picture_question_keeps_both_languages(setup):
    client, _ = setup
    options = [{'id': 'blue', 'label': {'nl': 'Blauw', 'de': ''}}, {'id': 'red', 'label': {'nl': 'Rood', 'de': 'Rot'}}]
    _, public = _publish(client, [
        {'id': 'hidden', 'title': {'nl': 'Concept'}, 'visibleToLearners': False, 'steps': [
            {'id': 'first', 'title': TITLES, 'blocks': [{'id': 'question', 'type': 'image_choice', 'data': {'options': options}}]}]},
        {'id': 'visible', 'title': TITLES, 'steps': [
            {'id': 'last', 'title': TITLES, 'blocks': [{'id': 'repeat', 'type': 'image_choice', 'data': {'checkupOf': 'question'}}]}]}])
    assert client.get(public).json['expedition']['enabledLanguages'] == ['nl', 'de']


def test_the_translation_sheet_keeps_its_columns_and_a_new_language_is_enabled(setup):
    client, _ = setup
    eid, _ = _publish(client, [{'id': 'station', 'title': {'nl': 'Een', 'de': 'Eins'},
                                'steps': [{'id': 'first', 'title': {'de': TITLES['de']}, 'blocks': []}]}], source='de')
    edit_course(client, eid, lambda course: course.update(enabledLanguages=['de']))
    sheet = client.get(f'{LIBRARY}/{eid}/translations/export.csv?source=de&target=nl', headers=ADMIN)
    assert next(csv.reader(io.StringIO(sheet.data.decode('utf-8-sig')))) == [
        'field_key', 'location', 'nl', 'en', 'target_nl', 'status']
    saved = client.post(f'{LIBRARY}/{eid}/translations', headers=ADMIN,
                        json={'targetLanguage': 'nl', 'textUpdates': {'mod.station.stp.first.title': TITLES['nl']}})
    assert saved.status_code == 200, saved.json
    assert saved.json['expedition']['enabledLanguages'] == ['de', 'nl']


def test_a_drawing_for_a_language_can_be_removed_without_a_baseline(setup):
    client, _ = setup
    german = DRAWING.replace('>Zon<', '>Sonne<')
    eid, _ = _publish(client, [{'id': 'mod_a', 'title': {'nl': 'Station A'}, 'steps': [
        {'id': 's1', 'title': {'nl': 'Het alarm'}, 'blocks': [_drawing_block(drawingOverrides={'de': {'svgMarkup': german}})]}]}])
    saved = client.post(f'{LIBRARY}/{eid}/translations', headers=ADMIN,
                        json={'targetLanguage': 'de', 'mediaUpdates': {'blk_zon': None}})
    assert saved.status_code == 200
    [block] = saved.json['expedition']['modules'][0]['steps'][0]['blocks']
    assert 'drawingOverrides' not in block['data']


# --- Learners and media ---


def test_a_printed_link_works_until_the_owner_replaces_or_pauses_it(setup):
    client, _ = setup
    course = _create_sample(client)
    sharing, public = f"{LIBRARY}/{course['id']}/sharing", '/api/elearning/public/'
    old = course['share']['token']
    assert client.get(public + old).status_code == 200
    replaced = client.post(sharing, headers=auth_headers(), json={'action': 'update_public', 'rotateToken': True})
    new = replaced.json['share']['token']
    assert new != old
    assert client.get(public + old).status_code == 404 and client.get(public + new).status_code == 200
    client.post(sharing, headers=auth_headers(), json={'action': 'update_public', 'enabled': False})
    assert client.get(public + new).status_code == 410


def test_answers_are_stored_in_the_order_they_arrive(setup):
    client, store = setup
    course = _create_sample(client)
    path = '/api/elearning/public/' + course['share']['token'] + '/responses'
    for revision, answer in ((5, 'fact'), (4, 'myth')):
        result = _post_pilot_response(client, path, json={
            'sessionId': 'learner_answers', 'answers': {'blk_mf': answer}, 'answerRevision': revision})
        assert result.status_code == 200
        assert 'X-Xped-Answer-Revision' not in result.headers
    [row] = store.list('elearning_responses')
    assert row['answers'] == {'blk_mf': 'myth'} and 'answerRevision' not in row


def test_a_body_nested_too_deep_is_a_request_error(setup, monkeypatch):
    client, _ = setup
    app = client.application
    read = app.json.loads

    def loads(text, **options):
        # Make the depth at which the reader gives up the same on every machine, whatever its stack size.
        if text[:3] in ('[[[', b'[[['):
            raise RecursionError('maximum recursion depth exceeded while decoding a JSON array')
        return read(text, **options)

    monkeypatch.setattr(app.json, 'loads', loads)
    course = _create_sample(client)
    public = f"/api/elearning/public/{course['share']['token']}/responses"
    for method, path, headers in (('POST', public, {}), ('PUT', f"{LIBRARY}/{course['id']}", auth_headers())):
        response = client.open(path, method=method, data=NESTED, headers=headers, content_type='application/json')
        assert response.status_code == 400 and response.json == {'error': 'Expected a JSON object body.'}


def test_course_media_is_read_without_the_bound_on_slow_storage(setup, monkeypatch):
    client, db = setup
    files, timeouts = {}, []

    def request(method, path, data=None, **options):
        timeouts.append(options.get('timeout'))
        return files[path]

    monkeypatch.setattr(elearning_storage.book_storage, 'request', request)
    # A bound that refuses every read: Lecture Processor never goes through it, and keeps the longer read time.
    monkeypatch.setattr(elearning_storage, 'storage_reads', elearning_storage.StorageReads(size=0, slow_after=0))
    elearning_storage.media_cache.clear()
    course = _create_sample(client)
    for aid in ('ast_slow0', 'ast_slow1', 'ast_slow2'):
        files[f'media/{aid}.webp'] = aid[-4:].encode()
        db.put('elearning_assets/' + aid, {'id': aid, 'expedition_id': course['id'], 'path': f'media/{aid}.webp',
                                           'size': 4, 'content_type': 'image/webp', 'ready': True})
        response = client.get(f"{LIBRARY}/{course['id']}/assets/{aid}", headers=auth_headers())
        assert response.status_code == 200 and response.data == aid[-4:].encode()
    assert timeouts == [None, None, None]


def test_active_time_is_not_collected_exported_or_mentioned(setup):
    client, db = setup
    course = _create_sample(client)
    url = '/api/elearning/public/' + course['share']['token'] + '/responses'
    assert _post_pilot_response(client, url, json={
        'sessionId': 'untimed-legacy', 'activeTimeDisclosure': 1, 'stepSeconds': {'stp_1': 800}}).status_code == 200
    [stored] = db.list('elearning_responses')
    assert not {'stepSeconds', 'activeTimeDisclosure'}.intersection(stored)
    report = f"{LIBRARY}/{course['id']}/responses"
    assert 'timedSessions' not in client.get(report, headers=auth_headers()).json['summary']
    sheet = client.get(report + '/export.csv', headers=auth_headers()).data.decode('utf-8-sig')
    assert 'active_seconds' not in next(csv.reader(io.StringIO(sheet)))
    assert client.get(report + '/export.xlsx', headers=auth_headers()).status_code == 404
    page = html.fromstring(client.get('/elearning/p/' + course['share']['token']).data)
    assert not page.xpath('//script[contains(@src,"step-timer")]')


def test_renaming_groups_keeps_the_consent_of_learners_who_already_share(setup):
    client, _ = setup
    course = _create_sample(client)
    sharing = f"{LIBRARY}/{course['id']}/sharing"
    public = '/api/elearning/public/' + course['share']['token']
    version = client.get(public).json['expedition']['shareOptions']['collectionVersion']
    body = {'sessionId': 'lrn_before_groups', 'visitedStepIds': ['stp_1'], 'completed': False,
            'consent': True, 'collectionVersion': version}
    assert client.post(public + '/responses', json=body).status_code == 200
    added = client.post(sharing, headers=auth_headers(), json={'action': 'update_public', 'groups': [{'name': 'Ochtend'}]})
    slug = added.json['share']['groups'][0]['slug']
    renamed = client.post(sharing, headers=auth_headers(), json={
        'action': 'update_public', 'groups': [{'slug': slug, 'name': 'Ochtendgroep'}]})
    assert renamed.status_code == 200
    options = client.get(public).json['expedition']['shareOptions']
    assert options['collectionVersion'] == version
    assert [(group['slug'], group['name']) for group in options['groups']] == [(slug, 'Ochtendgroep')]
    assert client.post(public + '/responses', json={**body, 'completed': True}).status_code == 200
    # A change to what is collected does need a new choice.
    changed = client.post(sharing, headers=auth_headers(), json={'action': 'update_public', 'collectPilotFeedback': False})
    assert changed.status_code == 200
    assert client.get(public).json['expedition']['shareOptions']['collectionVersion'] != version


# --- Live sessions ---


def test_a_group_chosen_in_a_live_session_leaves_the_course_sharing_alone(course_host):
    client, store = course_host.client, course_host.store
    course = make_course(client, enabled=True, collectResponses=True)
    path = 'elearning_expeditions/' + course['id']
    store_edit(store, course['id'], lambda stored: stored['share'].update(groups=[{'slug': 'oost', 'name': 'Oost'}]))
    code = client.post(f"{LIBRARY}/{course['id']}/live-sessions", headers=ADMIN, json={}).json['session']['code']
    original = store.get(path)['share']
    moved = client.patch(f'/api/elearning/live-sessions/{code}', headers=ADMIN, json={'cohort': 'oost'})
    assert moved.json['session']['cohort'] == 'oost'
    assert store.get(path)['share'] == original


def test_a_live_session_stores_no_step_times_and_ignores_academy_controls(live_env):
    client, db = live_env
    _seed_presentation_course(db, collect=True)
    code = _start(client, slide=2)
    shown = client.patch(f'/api/elearning/live-sessions/{code}', headers=_auth(), json={
        'controlsFor': {'slide': 1, 'stepId': 'stp_1'}, 'votingLocked': True}).json['session']
    assert shown['currentSlideIndex'] == 2 and shown['votingLocked']
    assert client.patch(f'/api/elearning/live-sessions/{code}', headers=_auth(), json={'status': 'ended'}).status_code == 200
    assert 'presentationTime' not in db.get(f'{elearning_live.LIVE_COLLECTION}/{code}')


# --- Addresses that only the Academy has ---


@pytest.mark.parametrize('path', [
    '/api/elearning/public/example-group-link/start', '/api/elearning/expeditions/course-id/responses/reset',
    '/api/academy/courses/course-id/stations/mod_a/steps/s1/estimate'])
def test_academy_actions_do_not_exist_here(client, path):
    assert client.post(path, headers=auth_headers(), json={}).status_code == 404


def test_a_changed_collection_choice_requires_the_learner_to_agree_again(setup):
    client, db = setup
    course = _create_sample(client)
    public = '/api/elearning/public/' + course['share']['token']
    previous = client.get(public).json['expedition']['shareOptions']['collectionVersion']
    updated = client.post(f"{LIBRARY}/{course['id']}/sharing", headers=auth_headers(),
                          json={'action': 'update_public', 'collectPilotFeedback': False})
    assert updated.status_code == 200
    current = client.get(public).json['expedition']['shareOptions']['collectionVersion']
    assert previous != current
    body = {'consent': True, 'sessionId': 'learner_changes', 'visitedStepIds': ['stp_1'], 'completed': True}
    assert client.post(public + '/responses', json={**body, 'collectionVersion': previous}).status_code == 409
    assert not db.list('elearning_responses')
    assert client.post(public + '/responses', json={**body, 'collectionVersion': current}).status_code == 200
    assert len(db.list('elearning_responses')) == 1
