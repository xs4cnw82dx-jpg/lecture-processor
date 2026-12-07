"""Report figures, learner data and course data handling in the Academy."""
import io
import logging
import time
from types import SimpleNamespace

from google.api_core.exceptions import FailedPrecondition, ServiceUnavailable
from openpyxl import load_workbook
import pytest

from lecture_processor.domains.books.model import BookError
from lecture_processor.services import academy_trash, elearning_live, elearning_service as service
from tests.test_academy_server_audit import ADMIN, LIBRARY, academy as academy_fixture, make_course, store_edit, submit, who

academy = academy_fixture
PUBLIC = '/api/elearning/public/'


@pytest.fixture(autouse=True)
def no_live_sessions():
    elearning_live._LIVE_CACHE.clear()
    yield
    elearning_live._LIVE_CACHE.clear()


def _text(value):
    return {'nl': value}


def _station(mid, title, steps, visible=True):
    return {'id': mid, 'title': _text(title), 'domain': 'bio', 'estimatedMinutes': 5, 'visibleToLearners': visible,
            'steps': steps}


def _myth(bid):
    return {'id': bid, 'type': 'myth_fact', 'data': {'statement': _text('Pijn is schade.'), 'correctAnswer': 'myth'}}


def _mixed_course(client):
    """A course followed alone and in live meetings, with a station that learners cannot see."""
    body = {'title': 'Gemengd', 'defaultLanguage': 'nl', 'enabledLanguages': ['nl', 'de'], 'modules': [
        _station('mod_a', 'Begin', [{'id': 's1', 'title': _text('Vraag'), 'blocks': [_myth('mf')]},
                                    {'id': 's2', 'title': _text('Uitleg'), 'blocks': []}]),
        _station('mod_hidden', 'Verborgen', [{'id': 's_h', 'title': _text('Oud'), 'blocks': [_myth('mf_h')]}], visible=False),
        _station('mod_b', 'Einde', [{'id': 's3', 'title': _text('Plan'), 'blocks': []}]),
    ]}
    created = client.post(LIBRARY, headers=ADMIN, json=body)
    assert created.status_code == 201, created.json
    course = created.json['expedition']
    shared = client.post(f"{LIBRARY}/{course['id']}/sharing", headers=ADMIN,
                         json={'action': 'update_public', 'enabled': True, 'collectResponses': True})
    course['share'] = shared.json['share']
    return course


def _row(store, course_id, name, **row):
    now = time.time()
    store.put(f'elearning_responses/{course_id}__{name}', {
        'id': name, 'expedition_id': course_id, 'session_id': name, 'cohort': 'default', 'language': 'nl',
        'answers': {}, 'visitedStepIds': [], 'completed': False, 'started_at': now, 'updated_at': now, **row})


def _report(client, course_id, query=''):
    response = client.get(f'{LIBRARY}/{course_id}/responses{query}', headers=ADMIN)
    assert response.status_code == 200, response.json
    return response.json


def test_drop_off_counts_only_people_on_their_own_route_through_stations_they_can_see(academy):
    client, store = academy.client, academy.store
    course = _mixed_course(client)
    eid = course['id']
    for name, visited, completed in (('alone_a', ['s1', 's2', 's3'], True), ('alone_b', ['s1', 's2'], False),
                                     ('alone_c', ['s1'], False)):
        _row(store, eid, name, visitedStepIds=visited, completed=completed, answers={'mf': 'myth'})
    # Live participants reach only the slides they answered.
    for name in ('live_a', 'live_b', 'live_c'):
        _row(store, eid, name, visitedStepIds=['s1'], meeting='live-20261202-abc234', liveSessionCode='ABC234',
             answers={'mf': 'fact'})
    # An answer given while the hidden station was still shown keeps counting.
    _row(store, eid, 'earlier', visitedStepIds=['s_h'], answers={'mf_h': 'myth'})
    report = _report(client, eid)
    funnel = {line['stepId']: line for line in report['funnel']}
    assert list(funnel) == ['s1', 's2', 's3']
    assert (funnel['s1']['reached'], funnel['s2']['reached'], funnel['s3']['reached']) == (6, 2, 1)
    assert (funnel['s2']['previousReached'], funnel['s2']['lostFromPrevious']) == (3, 1)
    assert (funnel['s3']['previousReached'], funnel['s3']['lostFromPrevious']) == (2, 1)
    # Continuing and stopping at a step count the people on their own route; the step window shows
    # "continued / ownReached".
    assert [(funnel[sid]['continued'], funnel[sid]['ownReached'], funnel[sid]['lost']) for sid in ('s1', 's2', 's3')] == [
        (2, 3, 1), (1, 2, 1), (1, 1, 0)]
    stations = {station['moduleId']: station for station in report['stations']}
    assert list(stations) == ['mod_a', 'mod_b']
    assert (stations['mod_a']['reached'], stations['mod_a']['ownReached'], stations['mod_a']['continued'],
            stations['mod_a']['lost']) == (6, 3, 1, 2)
    # Answers keep counting for everyone, also on the hidden station.
    assert report['blockStats']['mf']['count'] == 6 and report['blockStats']['mf']['gradedAnswers'] == 6
    assert report['blockStats']['mf']['correctAnswers'] == 3
    assert report['blockStats']['mf_h']['count'] == 1 and report['blockStats']['mf_h']['gradedAnswers'] == 1

    overview = client.get('/api/academy/overview', headers=ADMIN).json
    entry = next(item for item in overview['courses'] if item['id'] == eid)
    assert (entry['drop']['title']['nl'], entry['drop']['percent']) == ('Plan', 50.0)

    book = load_workbook(io.BytesIO(client.get(f'{LIBRARY}/{eid}/responses/export.xlsx', headers=ADMIN).data))
    steps = [row[0] for row in book['Grafieken & Overzicht'].iter_rows(min_col=1, max_col=1, values_only=True)]
    assert 'Oud' not in steps and {'Vraag', 'Uitleg', 'Plan'} <= set(steps)


def test_live_participants_who_visit_every_slide_never_count_as_stopping(academy):
    client, store = academy.client, academy.store
    course = _mixed_course(client)
    eid = course['id']
    for name in ('live_a', 'live_b', 'live_c'):
        _row(store, eid, name, visitedStepIds=['s1', 's2', 's3'], meeting='live-20261202-abc234', liveSessionCode='ABC234')
    _row(store, eid, 'alone_done', visitedStepIds=['s1', 's2', 's3'], completed=True)
    _row(store, eid, 'alone_stopped', visitedStepIds=['s1'])
    funnel = _report(client, eid)['funnel']
    assert [line['reached'] for line in funnel] == [5, 4, 4]
    assert [(line['lost'], line['continued'], line['ownReached']) for line in funnel] == [(1, 1, 2), (0, 1, 1), (0, 1, 1)]


def test_unticking_every_option_takes_the_answer_back_and_an_empty_choice_is_never_graded(academy):
    client, store = academy.client, academy.store
    choice = {'id': 'mc', 'type': 'mcq', 'settings': {'allowMultiple': True}, 'data': {
        'question': _text('Wat helpt?'), 'graded': True,
        'options': [{'id': 'o1', 'label': _text('Rust'), 'isCorrect': True}, {'id': 'o2', 'label': _text('Bewegen')}]}}
    created = client.post(LIBRARY, headers=ADMIN, json={'title': 'Keuze', 'defaultLanguage': 'nl', 'modules': [
        _station('mod_a', 'Begin', [{'id': 's1', 'title': _text('Vraag'), 'blocks': [choice]}])]})
    eid = created.json['expedition']['id']
    token = client.post(f'{LIBRARY}/{eid}/sharing', headers=ADMIN, json={
        'action': 'update_public', 'enabled': True, 'collectResponses': True}).json['share']['token']
    assert submit(client, token, sessionId='learner_choice', answers={'mc': ['o1']}).status_code == 200
    assert submit(client, token, sessionId='learner_choice', answers={'mc': []}).status_code == 200
    row = next(value for key, value in store.data.items() if key.endswith('__learner_choice'))
    assert 'mc' not in row['answers']
    # A live phone may still send an empty choice; it is not a wrong answer.
    _row(store, eid, 'live_empty', meeting='live-20261202-abc234', answers={'mc': []})
    stats = _report(client, eid)['blockStats']['mc']
    assert stats['count'] == 0 and stats.get('gradedAnswers', 0) == 0


@pytest.mark.parametrize('kind', ['mcq', 'image_choice'])
def test_report_grades_choice_questions_by_their_selection_mode(academy, kind):
    client = academy.client
    course = make_course(client, enabled=True, collectResponses=True)
    options = [{'id': key, 'label': _text(key), 'isCorrect': key in ('a', 'b')} for key in ('a', 'b', 'c')]
    choices = [
        {'id': 'single', 'type': kind, 'data': {'graded': True, 'options': options}},
        {'id': 'multi', 'type': kind, 'settings': {'allowMultiple': True}, 'data': {'graded': True, 'options': options}},
        {'id': 'ungraded', 'type': kind, 'data': {'graded': False, 'options': options}},
        {'id': 'legacy', 'type': kind, 'data': {'options': options}},
    ]
    store_edit(academy.store, course['id'], lambda c: c['modules'][0]['steps'][0].update(blocks=choices))
    for index, (single, multiple) in enumerate([
        ('a', ['b', 'a']), (['b'], ['a']), ('c', ['a', 'b', 'c']), ([], []),
    ]):
        response = submit(client, course['share']['token'], sessionId=f'learner_choice_{index}',
                          answers={'single': single, 'multi': multiple, 'ungraded': single, 'legacy': single})
        assert response.status_code == 200, response.json

    report = _report(client, course['id'])
    stats = report['blockStats']
    assert (stats['single']['correctAnswers'], stats['single']['gradedAnswers']) == (2, 3)
    assert (stats['multi']['correctAnswers'], stats['multi']['gradedAnswers']) == (1, 3)
    assert 'gradedAnswers' not in stats['ungraded']
    # Before courses stored the flag, a text question with a key was graded; picture questions were opt-in.
    if kind == 'mcq':
        assert (stats['legacy']['correctAnswers'], stats['legacy']['gradedAnswers']) == (2, 3)
    else:
        assert 'gradedAnswers' not in stats['legacy']


def test_hidden_characters_cannot_turn_a_learner_answer_into_a_spreadsheet_formula(academy):
    client, store = academy.client, academy.store
    course = make_course(client)
    store_edit(store, course['id'], lambda c: c['modules'][0]['steps'][1]['blocks'].append(
        {'id': 'ref', 'type': 'reflection', 'data': {'prompt': _text('Wat neem je mee?')}}))
    _row(store, course['id'], 'learner', answers={'ref': '\x01=HYPERLINK("https://example.test")'})
    book = load_workbook(io.BytesIO(client.get(f"{LIBRARY}/{course['id']}/responses/export.xlsx", headers=ADMIN).data))
    cells = [cell for sheet in book for row in sheet.iter_rows() for cell in row
             if isinstance(cell.value, str) and cell.value.startswith('=')]
    assert cells and all(cell.data_type == 's' for cell in cells)


def test_a_report_with_too_many_sessions_asks_for_a_shorter_period(academy, monkeypatch):
    client, store = academy.client, academy.store
    course = make_course(client)
    monkeypatch.setattr(service, 'REPORT_ROW_LIMIT', 3)
    for n in range(3):
        _row(store, course['id'], f'learner_{n}')
    assert _report(client, course['id'])['summary']['totalSessions'] == 3
    _row(store, course['id'], 'learner_3')
    for url in ('/responses', '/responses?days=7', '/responses/export.csv', '/responses/export.xlsx'):
        refused = client.get(f"{LIBRARY}/{course['id']}{url}", headers=ADMIN)
        assert refused.status_code == 422, url
        assert refused.json['error'] == 'This report has too many sessions to show at once. Choose a shorter period.'


def test_a_second_workbook_waits_before_reading_any_session(academy, monkeypatch):
    client, store = academy.client, academy.store
    course = make_course(client)
    scans = []
    listing = store.list
    monkeypatch.setattr(store, 'list', lambda collection, *a, **kw: scans.append(collection) or listing(collection, *a, **kw))
    assert service._excel_export.acquire(blocking=False)
    try:
        busy = client.get(f"{LIBRARY}/{course['id']}/responses/export.xlsx", headers=ADMIN)
    finally:
        service._excel_export.release()
    assert busy.status_code == 429 and 'elearning_responses' not in scans
    assert client.get(f"{LIBRARY}/{course['id']}/responses/export.xlsx", headers=ADMIN).status_code == 200


def _start(client, course, session, network):
    options = client.get(PUBLIC + course['share']['token']).json['expedition']['shareOptions']
    return client.post(f"{PUBLIC}{course['share']['token']}/responses", headers={'X-Forwarded-For': network}, json={
        'sessionId': session, 'consent': True, 'collectionVersion': options['collectionVersion']})


def test_a_very_busy_course_is_logged_once_and_its_learners_are_never_refused(academy, monkeypatch, caplog):
    client = academy.client
    busy = make_course(client, enabled=True, collectResponses=True)
    monkeypatch.setattr(service, 'NEW_SESSIONS_PER_COURSE', 2)
    with caplog.at_level(logging.WARNING):
        for n in range(5):
            assert _start(client, busy, f'learner_{n:06d}', f'198.51.100.{n + 1}').status_code == 200
    notes = [record for record in caplog.records if 'new learner sessions in an hour' in record.getMessage()]
    assert len(notes) == 1 and busy['id'] in notes[0].getMessage()


def test_new_sessions_from_one_ipv6_network_share_one_limit(academy, monkeypatch):
    client = academy.client
    course = make_course(client, enabled=True, collectResponses=True)
    monkeypatch.setattr(service, 'NEW_SESSIONS_PER_ADDRESS', 2)
    # One connection holds a whole /64; a new address per request is still the same network.
    for n in (1, 2):
        assert _start(client, course, f'learner_v6_{n:04d}', f'2001:db8:5:7::{n}').status_code == 200
    assert _start(client, course, 'learner_v6_0003', '2001:db8:5:7:ffff::3').status_code == 429
    assert _start(client, course, 'learner_v6_0004', '2001:db8:5:8::4').status_code == 200
    # IPv4 still counts each address on its own.
    for n in (1, 2):
        assert _start(client, course, f'learner_v4_{n:04d}', '198.51.100.40').status_code == 200
    assert _start(client, course, 'learner_v4_0003', '198.51.100.41').status_code == 200


def test_learners_receive_only_the_names_of_current_groups(academy):
    client = academy.client
    course = make_course(client, enabled=True, groups=[
        {'slug': 'noord', 'name': 'Noord'}, {'slug': 'oud', 'name': 'Oude groep', 'archived': True},
        {'slug': 'zuid', 'name': 'Zuid', 'mergedInto': 'noord'}])
    token = course['share']['token']
    assert client.get(PUBLIC + token).json['expedition']['shareOptions']['groups'] == [{'slug': 'noord', 'name': 'Noord'}]
    assert b'Oude groep' not in client.get('/start/' + token).data
    # The author still sees every group.
    assert len(client.get(f"{LIBRARY}/{course['id']}/sharing", headers=ADMIN).json['share']['groups']) == 3


def test_a_translator_link_stops_at_once_when_revoked_and_never_shows_account_ids(academy):
    client = academy.client
    course = make_course(client)
    sharing = f"{LIBRARY}/{course['id']}/sharing"
    grant = client.post(sharing, headers=ADMIN, json={'action': 'create_grant', 'targetLanguage': 'de'}).json['grant']
    token = grant['urlPath'].rsplit('/', 1)[-1]
    access = client.post('/api/elearning/grant-session', json={'token': token, 'name': 'Vertaler'}).json['accessToken']
    translator = {'X-Elearning-Access': access}
    assert client.post(f"{LIBRARY}/{course['id']}/lease", headers={**ADMIN, 'X-Elearning-Session': 'tab-1'}, json={}).json['granted']
    opened = client.get(f"{LIBRARY}/{course['id']}", headers=translator)
    assert opened.status_code == 200
    assert opened.json['expedition']['editor'] and 'user_id' not in opened.json['expedition']['editor']
    assert client.post(sharing, headers=ADMIN, json={'action': 'revoke_grant', 'grantId': grant['id']}).status_code == 200
    assert client.get(f"{LIBRARY}/{course['id']}", headers=translator).status_code == 403
    saved = client.post(f"{LIBRARY}/{course['id']}/translations", headers=translator,
                        json={'targetLanguage': 'de', 'textUpdates': {'mod.mod_a.title': 'Station A'}})
    assert saved.status_code == 403


def test_signed_out_and_unrelated_requests_never_load_a_course(academy, monkeypatch):
    client, store = academy.client, academy.store
    course = make_course(client)
    path = 'elearning_expeditions/' + course['id']
    reads = []
    get = store.get
    monkeypatch.setattr(store, 'get', lambda key, fields=None: reads.append((key, fields)) or get(key, fields=fields))
    assert client.get(f"{LIBRARY}/{course['id']}").status_code == 403
    assert reads == []
    assert client.get(f"{LIBRARY}/{course['id']}", headers=who('stranger')).status_code == 403
    assert [fields for key, fields in reads if key == path] and all(fields for key, fields in reads if key == path)
    reads.clear()
    assert client.get(f"{LIBRARY}/{course['id']}", headers=ADMIN).status_code == 200
    assert (path, None) in reads


def test_adding_a_group_reads_no_sessions_and_a_group_with_results_cannot_be_removed(academy, monkeypatch):
    client, store = academy.client, academy.store
    course = make_course(client, enabled=True, collectResponses=True)
    groups = f"{LIBRARY}/{course['id']}/groups"
    scans = []
    listing = store.list
    monkeypatch.setattr(store, 'list', lambda collection, *a, **kw: scans.append(collection) or listing(collection, *a, **kw))
    noord = client.post(groups, headers=ADMIN, json={'add': 'Noord'})
    zuid = client.post(groups, headers=ADMIN, json={'add': 'Zuid'})
    assert noord.status_code == zuid.status_code == 200 and 'elearning_responses' not in scans
    noord, zuid = noord.json['added'], zuid.json['added']
    assert submit(client, course['share']['token'], sessionId='learner_noord', cohort=noord['slug']).status_code == 200
    scans.clear()
    assert client.post(groups, headers=ADMIN, json={'remove': noord['slug']}).status_code == 409
    kept = client.post(groups, headers=ADMIN, json={'remove': zuid['slug']})
    assert kept.status_code == 200 and kept.json['groups'] == [noord]
    assert 'elearning_responses' not in scans


def test_group_removal_checks_only_the_current_course_and_statistics_generation(academy):
    client, store = academy.client, academy.store
    eid = make_course(client)['id']
    groups = f'{LIBRARY}/{eid}/groups'
    for name in ('West', 'Oost'):
        assert client.post(groups, headers=ADMIN, json={'add': name}).status_code == 200
    _row(store, 'other-course', 'outside', cohort='west')
    _row(store, eid, 'old', cohort='west', statisticsScope='previous')
    _row(store, eid, 'current', cohort='oost', statisticsScope='current')
    store.update_fields('elearning_expeditions/' + eid, {'_statisticsReset': {'version': 'current'}})

    assert client.post(groups, headers=ADMIN, json={'remove': 'oost'}).status_code == 409
    result = client.post(groups, headers=ADMIN, json={'remove': 'west'})
    assert result.status_code == 200 and [g['slug'] for g in result.json['groups']] == ['oost']


def test_deleting_a_folder_only_touches_the_authors_own_courses(academy, monkeypatch):
    client, store = academy.client, academy.store
    author = who('author')
    store.put(service._author_key('author@example.test'), {'email': 'author@example.test'})
    mine, theirs = make_course(client), make_course(client, author)
    for headers, course in ((ADMIN, mine), (author, theirs)):
        assert client.post('/api/academy/folders/ensure-defaults', headers=headers).status_code == 200
        assert client.put(f"/api/academy/expeditions/{course['id']}/folder", headers=headers,
                          json={'folderId': 'track-wij-teams'}).status_code == 200
    queries = []
    listing = store.list
    monkeypatch.setattr(store, 'list', lambda collection, *a, **kw: queries.append((collection, *a[:2])) or listing(collection, *a, **kw))
    assert client.delete('/api/academy/folders/track-wij-teams', headers=ADMIN).status_code == 200
    assert 'folder_id' not in store.get('elearning_expeditions/' + mine['id'])
    assert store.get('elearning_expeditions/' + theirs['id'])['folder_id'] == 'track-wij-teams'
    assert not [query for query in queries if query[1:2] == ('folder_id',)]


@pytest.mark.parametrize('error, status', [(FailedPrecondition('The query requires an index.'), 500),
                                           (ServiceUnavailable('Try again.'), 503)])
def test_a_fault_is_a_server_error_and_only_an_outage_asks_to_try_again(academy, monkeypatch, caplog, error, status):
    course = make_course(academy.client)

    def broken(*_args, **_kwargs):
        raise error
    monkeypatch.setattr(academy.store, 'list', broken)
    with caplog.at_level(logging.WARNING):
        response = academy.client.get(f"{LIBRARY}/{course['id']}/responses", headers=ADMIN)
    assert response.status_code == status
    assert any(record.exc_info and record.exc_info[1] is error for record in caplog.records)


def test_the_library_opens_while_erasing_fails_and_the_course_stays_in_the_trash(academy, monkeypatch):
    client, store, storage = academy.client, academy.store, academy.storage
    course = make_course(client)
    store.put('elearning_assets/ast_old', {'id': 'ast_old', 'expedition_id': course['id'], 'path': 'media/old.webp',
                                           'size': 3, 'content_type': 'image/webp', 'ready': True})
    storage.data['media/old.webp'] = b'old'
    assert client.post(f"/api/academy/courses/{course['id']}/trash", headers=ADMIN, json={}).status_code == 200
    later = service.now() + academy_trash.TRASH_DAYS * 86400 + 60
    monkeypatch.setattr(service, 'now', lambda: later)
    working = storage.request

    def storage_down(method, path, data=None, _mime=None):
        if method == 'DELETE':
            raise BookError('Image storage could not be reached.', 503)
        return working(method, path, data)
    monkeypatch.setattr(storage, 'request', storage_down)
    assert client.get(LIBRARY, headers=ADMIN).status_code == 200
    academy_trash.wait_for_erasing()
    trash = client.get(LIBRARY, headers=ADMIN).json['trash']
    academy_trash.wait_for_erasing()
    assert [(entry['id'], entry['erasing']) for entry in trash] == [(course['id'], True)]
    monkeypatch.setattr(storage, 'request', working)
    client.get(LIBRARY, headers=ADMIN)
    academy_trash.wait_for_erasing()
    assert client.get(LIBRARY, headers=ADMIN).json.get('trash', []) == []
    assert store.get('elearning_expeditions/' + course['id']) is None and 'media/old.webp' not in storage.data


def test_peer_totals_follow_new_answers_and_course_edits_without_new_scans(academy, monkeypatch):
    client, store = academy.client, academy.store
    course = make_course(client, enabled=True, collectResponses=True, showPeerResults=True)
    token = course['share']['token']
    totals = f'{PUBLIC}{token}/aggregates/mf1'
    shared = {'peerDisclosureTypes': {'mf1': 'myth_fact'}}
    assert submit(client, token, sessionId='learner_peer1', answers={'mf1': 'myth'}, **shared).status_code == 200
    scans = []
    listing = store.list
    monkeypatch.setattr(store, 'list', lambda collection, *a, **kw: scans.append(collection) or listing(collection, *a, **kw))
    assert client.get(totals).json['aggregate']['counts'] == {'myth': 1}
    store_edit(store, course['id'], lambda c: c.update(title='Bewerkt'))
    monkeypatch.setattr(service, 'PEER_RESULT_SECONDS', 0)
    assert submit(client, token, sessionId='learner_peer2', answers={'mf1': 'fact'}, **shared).status_code == 200
    assert client.get(totals).json['aggregate']['counts'] == {'myth': 1, 'fact': 1}
    assert scans.count('elearning_responses') == 1
    # After a few minutes the rows are read again.
    later = time.monotonic() + service.PEER_ROWS_SECONDS + 1
    monkeypatch.setattr(service, 'time', SimpleNamespace(time=time.time, monotonic=lambda: later))
    assert client.get(totals).json['aggregate']['count'] == 2
    assert scans.count('elearning_responses') == 2


def test_expired_learner_copies_leave_memory(academy, monkeypatch):
    client = academy.client
    first, second = make_course(client, enabled=True), make_course(client, enabled=True)
    monkeypatch.setattr(service, 'PUBLIC_VIEW_SECONDS', 0)
    assert client.get(PUBLIC + first['share']['token']).status_code == 200
    assert client.get(PUBLIC + second['share']['token']).status_code == 200
    assert {stamp[0] for _, stamp in service._public_views} == {second['id']}


@pytest.mark.parametrize('academy', ['retried'], indirect=True)
def test_live_answers_are_stored_once_when_the_database_runs_a_transaction_again(academy):
    client, store = academy.client, academy.store
    course = make_course(client, enabled=True, collectResponses=True)
    code = client.post(f"{LIBRARY}/{course['id']}/live-sessions", headers=ADMIN, json={}).json['session']['code']
    assert client.patch(f'/api/elearning/live-sessions/{code}', headers=ADMIN, json={'currentSlideIndex': 1}).status_code == 200
    phone = client.get(f'/api/elearning/public/live/{code}?sid=phone_000001').json
    answered = client.post(f'/api/elearning/public/live/{code}/answer', json={
        'sessionId': 'phone_000001', 'blockId': 'mf1', 'value': 'myth', 'consent': True,
        'collectionVersion': phone['collectionVersion']})
    assert answered.status_code == 200 and answered.json['stored'] is True
    rows = store.list('elearning_responses', 'expedition_id', course['id'], limit=None)
    assert len(rows) == 1 and rows[0]['answers'] == {'mf1': 'myth'} and rows[0]['visitedStepIds'] == ['s1']
    assert store.retries > 0
