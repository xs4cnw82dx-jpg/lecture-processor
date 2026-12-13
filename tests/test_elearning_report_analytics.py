"""Report analytics: active-time quartiles, station totals, weekly activity and period filter."""
import time

from tests.test_elearning_api import _post_pilot_response, auth_headers

from tests.support.academy_analytics import academy_studio as academy_studio_fixture

setup = academy_studio_fixture
WEEK = 7 * 86400


def _step(step_id, title):
    return {'id': step_id, 'title': {'nl': title, 'en': title, 'de': ''}, 'blocks': []}


def _course(client):
    payload = {
        'title': 'Pijn begrijpen', 'defaultLanguage': 'nl', 'enabledLanguages': ['nl'],
        'modules': [
            {'id': 'mod_a', 'title': {'nl': 'Station A'}, 'domain': 'bio', 'estimatedMinutes': 5, 'visibleToLearners': True,
             'steps': [_step('s1', 'Vraag'), _step('s2', 'Uitleg')]},
            {'id': 'mod_b', 'title': {'nl': 'Station B'}, 'domain': 'social', 'estimatedMinutes': 3, 'visibleToLearners': True,
             'steps': [_step('s3', 'Plan')]},
        ],
    }
    created = client.post('/api/elearning/expeditions', json=payload, headers=auth_headers('owner'))
    assert created.status_code == 201, created.json
    course = created.json['expedition']
    shared = client.post(f"/api/elearning/expeditions/{course['id']}/sharing", headers=auth_headers('owner'),
                         json={'action': 'update_public', 'enabled': True, 'collectResponses': True})
    assert shared.status_code == 200
    return course['id'], '/api/elearning/public/' + shared.json['share']['token'] + '/responses'


def _sessions(client, url):
    for session, seconds, visited, completed in (
        ('lrn_timed_1', {'s1': 60, 's2': 120, 's3': 30}, ['s1', 's2', 's3'], True),
        ('lrn_timed_2', {'s1': 100, 's2': 200}, ['s1', 's2'], False),
        ('lrn_timed_3', {'s1': 20}, ['s1'], False),
        ('lrn_untimed', None, ['s1', 's2'], False),
    ):
        body = {'sessionId': session, 'visitedStepIds': visited, 'completed': completed}
        if seconds:
            body.update(activeTimeDisclosure=1, stepSeconds=seconds)
        assert _post_pilot_response(client, url, json=body).status_code == 200


def _report(client, course_id, query=''):
    response = client.get(f'/api/elearning/expeditions/{course_id}/responses{query}', headers=auth_headers('owner'))
    assert response.status_code == 200
    return response.json


def test_active_time_uses_only_measured_sessions_per_course_station_and_step(setup):
    client, _ = setup
    course_id, url = _course(client)
    _sessions(client, url)
    report = _report(client, course_id)
    assert report['summary']['totalSessions'] == 4
    assert report['summary']['timedSessions'] == 3
    assert report['summary']['activeSeconds'] == {'median': 210, 'p25': 115, 'p75': 255, 'count': 3}
    steps = {row['stepId']: row for row in report['funnel']}
    assert steps['s1']['time'] == {'median': 60, 'p25': 40, 'p75': 80, 'count': 3}
    assert steps['s2']['time'] == {'median': 160, 'p25': 140, 'p75': 180, 'count': 2}
    assert steps['s3']['time'] == {'median': 30, 'p25': 30, 'p75': 30, 'count': 1}
    assert [row['reached'] for row in report['funnel']] == [4, 3, 1]
    stations = {row['moduleId']: row for row in report['stations']}
    assert stations['mod_a']['time'] == {'median': 180, 'p25': 100, 'p75': 240, 'count': 3}
    assert stations['mod_b']['time']['median'] == 30 and stations['mod_b']['estimatedMinutes'] == 3


def test_a_course_without_measured_time_reports_none_instead_of_zero(setup):
    client, _ = setup
    course_id, url = _course(client)
    assert _post_pilot_response(client, url, json={'sessionId': 'lrn_only', 'visitedStepIds': ['s1']}).status_code == 200
    report = _report(client, course_id)
    assert report['summary']['timedSessions'] == 0 and report['summary']['activeSeconds'] is None
    assert all(row['time'] is None for row in report['funnel'])
    assert all(row['time'] is None for row in report['stations'])


def test_weekly_activity_fills_quiet_weeks_and_the_period_filter_drops_older_sessions(setup):
    client, db = setup
    course_id, url = _course(client)
    _sessions(client, url)
    older = next(path for path in db.data if path.endswith('__lrn_timed_3'))
    db.data[older]['started_at'] = time.time() - 3 * WEEK
    weekly = _report(client, course_id)['weekly']
    assert [week['started'] for week in weekly] == [1, 0, 0, 3]
    assert [week['completed'] for week in weekly] == [0, 0, 0, 1]
    assert all(week['week'] < later['week'] for week, later in zip(weekly, weekly[1:]))
    recent = _report(client, course_id, '?days=7')
    assert recent['summary']['totalSessions'] == 3 and recent['summary']['timedSessions'] == 2
    for ignored in ('?days=0', '?days=abc', '?days=99999'):
        assert _report(client, course_id, ignored)['summary']['totalSessions'] == 4


def test_weekly_completion_counts_only_independent_sessions_in_each_week(setup):
    client, store = setup
    cid, url = _course(client)
    _sessions(client, url)
    # Keep one week of live attendance and a later week with both kinds of participation.
    for session in ('lrn_timed_2', 'lrn_timed_3'):
        row = store.data[f'elearning_responses/{cid}__{session}']
        row['meeting'] = 'live-20261202-abc234'
        if session == 'lrn_timed_3':
            row['started_at'] -= 2 * WEEK
    report = _report(client, cid)
    assert [(week['started'], week['ownPaceSessions'], week['completed']) for week in report['weekly']] == [
        (1, 0, 0), (0, 0, 0), (3, 2, 1),
    ]
    assert report['summary']['completionRate'] == 50
    assert _report(client, cid, '?kind=live')['weekly'][-1]['ownPaceSessions'] == 0


def test_filtered_excel_csv_and_report_use_the_same_population_and_times(setup):
    import csv
    import io
    from openpyxl import load_workbook

    client, db = setup
    cid, url = _course(client)
    _sessions(client, url)
    # Include a note beginning with punctuation; XLSX treats learner text as plain text.
    for path, row in db.data.items():
        if path.endswith('__lrn_timed_1'):
            row['pilotFeedback'] = {'comment': '=now()'}
        if path.endswith('__lrn_timed_3'):
            row['started_at'] = time.time() - 12 * 86400
    query = '?days=7&cohort=patients-pilot'
    # An empty selection still gives a file that explains itself.
    endpoint = f'/api/elearning/expeditions/{cid}/responses'
    empty = client.get(endpoint + '/export.xlsx' + query, headers=auth_headers('owner'))
    assert empty.status_code == 200
    assert [row[0] for row in load_workbook(io.BytesIO(empty.data))['Deelnemers'].values] == ['Nr', 'Nog geen antwoorden']
    scope = '?days=7'
    report = _report(client, cid, scope)
    csv_file = client.get(endpoint + '/export.csv' + scope, headers=auth_headers('owner'))
    assert csv_file.data.startswith(b'\xef\xbb\xbf') and 'xPED-Pijn_begrijpen-' in csv_file.headers['Content-Disposition']
    records = list(csv.DictReader(io.StringIO(csv_file.data.decode('utf-8-sig')), delimiter=';'))
    assert len(records) == report['summary']['totalSessions'] == 3
    timed = next(row for row in records if row['Actieve tijd (min)'] == '3.5')
    assert timed['Opmerking bij de expeditie'] == "'=now()" and timed['Voltooid'] == 'Ja'
    xlsx = client.get(endpoint + '/export.xlsx' + scope, headers=auth_headers('owner'))
    book = load_workbook(io.BytesIO(xlsx.data))
    xrows = list(book['Deelnemers'].rows)
    assert len(xrows) == len(records) + 1
    columns = [cell.value for cell in xrows[0]]
    saved = next(row for row in xrows[1:] if row[columns.index('Actieve tijd (min)')].value == 3.5)
    note = saved[columns.index('Opmerking bij de expeditie')]
    assert note.data_type == 's' and note.value == '=now()'
    # A date without a time, and nothing that points to one phone or person.
    assert saved[columns.index('Datum')].value.hour == 0 and saved[columns.index('Datum')].is_date
    assert not any('lrn_' in str(cell.value) for sheet in book for row in sheet.iter_rows() for cell in row)
    technical = book['Technisch']
    assert technical.sheet_state == 'hidden' and 'seconds_s2' in [cell.value for cell in technical[1]]
    assert client.get(endpoint + '/export.xlsx').status_code == 403


def test_skipping_a_step_uses_actual_overlap_for_dropoff_and_outline_exposes_only_counts(setup):
    client, _ = setup
    cid, url = _course(client)
    for sid, visits in [('only-one-a',['s1']),('only-two-b',['s2']),('both-one-two',['s1','s2'])]:
        assert _post_pilot_response(client,url,json={'sessionId':sid,'visitedStepIds':visits}).status_code == 200
    report = _report(client,cid)
    assert report['funnel'][1]['lostFromPrevious'] == 1
    assert report['funnel'][0]['continued'] == 1
    outline = client.get(f'/api/elearning/expeditions/{cid}/outline-results', headers=auth_headers('owner'))
    assert outline.json == {'totalSessions':3,'steps':{'s1':{'reached':2,'time':None},
                                                        's2':{'reached':2,'time':None},'s3':{'reached':0,'time':None}}}
    assert client.get(f'/api/elearning/expeditions/{cid}/outline-results').status_code == 403


def test_publication_records_only_real_revision_and_date_in_its_week(setup):
    client, db = setup
    cid,url = _course(client)
    assert _post_pilot_response(client,url,json={'sessionId':'test-session','visitedStepIds':['s1']}).status_code == 200
    course = db.get('elearning_expeditions/'+cid)
    assert len(course['publicRevisionWeeks']) == 1
    marker = _report(client,cid)['weekly'][-1]['revision']
    assert marker == course['publicRevisionWeeks'][0] and set(marker) == {'revision','week','at'}
    assert marker['revision'] == course['revision']


def test_absolute_local_dates_and_multiple_groups_scope_the_summary_and_export(setup):
    import csv
    import io
    from datetime import datetime
    from zoneinfo import ZoneInfo
    from openpyxl import load_workbook

    client, store = setup
    cid, url = _course(client)
    # Dates are Dutch calendar days, like the dashboard: 23:59 in Amsterdam is
    # already the next day in UTC and must still count for its own local day.
    for sid, day, cohort in [('include-one', 3, 'a'), ('include-two', 4, 'b'), ('ignore-old', 2, 'a'), ('ignore-group', 4, 'c')]:
        assert _post_pilot_response(client, url, json={'sessionId': sid, 'cohort': cohort}).status_code == 200
        row = store.data['elearning_responses/' + cid + '__' + sid]
        row['started_at'] = datetime(2025, 10, day, 23, 59, tzinfo=ZoneInfo('Europe/Amsterdam')).timestamp()
    scope = '?from=2025-10-03&to=2025-10-04&cohort=a&cohort=b'
    assert _report(client, cid, scope)['summary']['totalSessions'] == 2
    result = client.get(f'/api/elearning/expeditions/{cid}/responses/export.csv' + scope, headers=auth_headers('owner'))
    assert {(r['Groep'], r['Datum']) for r in csv.DictReader(io.StringIO(result.data.decode('utf-8-sig')), delimiter=';')} == {('a', '2025-10-03'), ('b', '2025-10-04')}
    book = client.get(f'/api/elearning/expeditions/{cid}/responses/export.xlsx' + scope, headers=auth_headers('owner'))
    headers, *rows = load_workbook(io.BytesIO(book.data))['Deelnemers'].values
    assert {(r[headers.index('Groep')], r[headers.index('Datum')].date().isoformat()) for r in rows} == {
        ('a', '2025-10-03'), ('b', '2025-10-04'),
    }


def test_step_histograms_group_consenting_measurements_in_half_minutes(setup):
    client, _ = setup
    course_id, url = _course(client)
    for index, seconds in enumerate((0, 1, 29, 30, 59, 60)):
        body = {'sessionId': f'boundary-{index}', 'cohort': 'a', 'activeTimeDisclosure': 1,
                'visitedStepIds': ['s1'], 'stepSeconds': {'s1': seconds}}
        assert _post_pilot_response(client, url, json=body).status_code == 200
    for cohort, consent in [('a', None), ('b', 1)]:
        body = {'sessionId': 'extra-session-' + cohort, 'cohort': cohort, 'activeTimeDisclosure': consent,
                'visitedStepIds': ['s1', 's2'], 'stepSeconds': {'s1': 300, 's2': 90}}
        assert _post_pilot_response(client, url, json=body).status_code == 200
    first, second, third = _report(client, course_id, '?cohort=a')['funnel']
    assert first['timeHistogram'] == [{'fromSeconds': 0, 'sessionCount': 2},
                                      {'fromSeconds': 30, 'sessionCount': 2},
                                      {'fromSeconds': 60, 'sessionCount': 1}]
    assert first['time']['count'] == 5
    assert second['timeHistogram'] == third['timeHistogram'] == []
    other = _report(client, course_id, '?cohort=b')['funnel']
    assert other[0]['timeHistogram'] == [{'fromSeconds': 300, 'sessionCount': 1}]
    assert other[1]['timeHistogram'] == [{'fromSeconds': 90, 'sessionCount': 1}]


def test_cohort_groups_limit_comparison_and_excel_visualizers(setup):
    import io
    from openpyxl import load_workbook

    client, _ = setup
    payload = {
        'title': 'Groepen Test', 'defaultLanguage': 'nl', 'enabledLanguages': ['nl'],
        'modules': [
            {'id': 'mod_a', 'title': {'nl': 'Station A'}, 'domain': 'bio', 'estimatedMinutes': 4, 'visibleToLearners': True,
             'steps': [
                 {'id': 's1', 'title': {'nl': 'Stelling'}, 'blocks': [
                     {'id': 'b_mf', 'type': 'myth_fact', 'data': {'statement': {'nl': 'Rust helpt altijd'}, 'correctAnswer': 'myth'}},
                 ]},
                 _step('s2', 'Afronding'),
             ]},
        ],
    }
    created = client.post('/api/elearning/expeditions', json=payload, headers=auth_headers('owner'))
    assert created.status_code == 201
    cid = created.json['expedition']['id']
    sharing_url = f'/api/elearning/expeditions/{cid}/sharing'

    # Reject more than 50 groups or duplicate names.
    too_many = client.post(sharing_url, headers=auth_headers('owner'), json={
        'action': 'update_public',
        'groups': [{'name': f'Groep {i}'} for i in range(51)],
    })
    assert too_many.status_code == 400
    dup_names = client.post(sharing_url, headers=auth_headers('owner'), json={
        'action': 'update_public',
        'groups': [{'name': 'Groep A'}, {'name': 'groep a'}],
    })
    assert dup_names.status_code == 400

    # Configure 3 named groups (up to 50 supported).
    configured = client.post(sharing_url, headers=auth_headers('owner'), json={
        'action': 'update_public',
        'enabled': True,
        'collectResponses': True,
        'collectPilotFeedback': True,
        'groups': [{'name': 'Groep A — Fysio'}, {'name': 'Groep B — Huisarts'}, {'name': 'Groep C — Controle'}],
    })
    assert configured.status_code == 200, configured.json
    groups = configured.json['share']['groups']
    assert len(groups) == 3
    slug_a, slug_b, slug_c = groups[0]['slug'], groups[1]['slug'], groups[2]['slug']

    # Renaming preserves existing slug so distributed links keep working.
    renamed = client.post(sharing_url, headers=auth_headers('owner'), json={
        'action': 'update_public',
        'groups': [{'slug': slug_a, 'name': 'Groep A — Fysiotherapie'}, groups[1], groups[2]],
    })
    assert renamed.status_code == 200
    assert renamed.json['share']['groups'][0] == {'slug': slug_a, 'name': 'Groep A — Fysiotherapie'}

    token = renamed.json['share']['token']
    resp_url = f'/api/elearning/public/{token}/responses'
    for sid, cohort, completed, sec, clarity, engage, ans in (
        ('lrn_group_a_1', slug_a, True, {'s1': 90, 's2': 60}, 5, 4, 'myth'),
        ('lrn_group_a_2', slug_a, True, {'s1': 60, 's2': 60}, 4, 5, 'fact'),
        ('lrn_group_b_1', slug_b, False, {'s1': 120}, 3, 3, 'myth'),
    ):
        r = _post_pilot_response(client, resp_url, json={
            'sessionId': sid,
            'cohort': cohort,
            'visitedStepIds': ['s1', 's2'] if completed else ['s1'],
            'completed': completed,
            'activeTimeDisclosure': 1,
            'stepSeconds': sec,
            'answers': {'b_mf': ans},
            'pilotFeedback': {'clarity': clarity, 'engagement': engage, 'comment': 'Top'},
        })
        assert r.status_code == 200, r.json

    # Filtering to Group A still returns all configured groups in cohortSummary & cohortMeta for comparison.
    report = _report(client, cid, f'?cohort={slug_a}')
    assert report['summary']['totalSessions'] == 2
    assert set(report['cohorts']) >= {slug_a, slug_b, slug_c}
    assert report['cohortMeta'][slug_a]['name'] == 'Groep A — Fysiotherapie'
    summary_by_slug = {row['slug']: row for row in report['cohortSummary']}
    assert summary_by_slug[slug_a]['sessions'] == 2
    assert summary_by_slug[slug_a]['completionRate'] == 100.0
    assert summary_by_slug[slug_b]['sessions'] == 1
    assert summary_by_slug[slug_b]['completionRate'] == 0.0
    assert summary_by_slug[slug_c]['sessions'] == 0

    # The file opens on its explanation; every sheet has readable headings.
    xlsx = client.get(f'/api/elearning/expeditions/{cid}/responses/export.xlsx', headers=auth_headers('owner'))
    assert xlsx.status_code == 200
    book = load_workbook(io.BytesIO(xlsx.data))
    assert book.sheetnames == ['Uitleg', 'Deelnemers', 'Per vraag', 'Open antwoorden', 'Opmerkingen', 'Grafieken & Overzicht', 'Technisch']
    assert book.active.title == 'Uitleg'
    assert len(book['Grafieken & Overzicht']._charts) >= 3
    assert [row[:4] for row in book['Per vraag'].values][1:] == [('1. Rust helpt altijd', 'Fabel', 2, 0.667), ('1. Rust helpt altijd', 'Feit', 1, 0.333)]


def test_editing_groups_keeps_responding_learners_consent(setup):
    client, _ = setup
    course_id, url = _course(client)
    sharing_url = f'/api/elearning/expeditions/{course_id}/sharing'
    public_url = url.removesuffix('/responses')
    version = client.get(public_url).json['expedition']['shareOptions']['collectionVersion']
    body = {'sessionId': 'lrn_before_groups', 'visitedStepIds': ['s1'], 'completed': False,
            'consent': True, 'collectionVersion': version}
    assert client.post(url, json=body).status_code == 200

    added = client.post(sharing_url, headers=auth_headers('owner'),
                        json={'action': 'update_public', 'groups': [{'name': 'Ochtend'}]})
    assert added.status_code == 200
    slug = added.json['share']['groups'][0]['slug']
    renamed = client.post(sharing_url, headers=auth_headers('owner'),
                          json={'action': 'update_public', 'groups': [{'slug': slug, 'name': 'Ochtendgroep'}]})
    assert renamed.status_code == 200

    options = client.get(public_url).json['expedition']['shareOptions']
    assert options['collectionVersion'] == version
    assert options['groups'] == [{'slug': slug, 'name': 'Ochtendgroep'}]
    resumed = client.post(url, json={**body, 'visitedStepIds': ['s1', 's2']})
    assert resumed.status_code == 200, resumed.json

    feedback = client.post(sharing_url, headers=auth_headers('owner'),
                           json={'action': 'update_public', 'collectPilotFeedback': True})
    assert feedback.status_code == 200
    assert client.get(public_url).json['expedition']['shareOptions']['collectionVersion'] != version


def _live_rows(db, course_id, *rows):
    for index, row in enumerate(rows):
        path = f'elearning_responses/{course_id}__live_{index}'
        db.put(path, {'id': path, 'expedition_id': course_id, 'session_id': f'live_{index}', 'language': 'nl', 'answers': {'s1': 1},
                      'visitedStepIds': ['s1'], 'completed': False, 'started_at': time.time(), 'updated_at': time.time(), **row})


def test_live_meetings_get_a_place_of_their_own_and_do_not_lower_the_completion_rate(setup):
    client, db = setup
    course_id, url = _course(client)
    _sessions(client, url)
    before = _report(client, course_id)['summary']
    _live_rows(db, course_id, {'cohort': 'live-20261202-abc234'}, {'cohort': 'live-20261202-abc234', 'answers': {}},
               {'cohort': 'default', 'meeting': 'live-20261203-xyz567', 'liveSessionCode': 'XYZ567'})
    report = _report(client, course_id)
    assert report['cohorts'] == ['default']
    assert [(m['id'], m['participants'], m['answered']) for m in sorted(report['meetings'], key=lambda m: m['id'])] == [
        ('live-20261202-abc234', 2, 1), ('live-20261203-xyz567', 1, 1)]
    assert report['summary']['totalSessions'] == before['totalSessions'] + 3 and report['summary']['liveSessions'] == 3
    assert report['summary']['completionRate'] == before['completionRate']
    count = lambda query: _report(client, course_id, query)['summary']['totalSessions']  # noqa: E731
    assert (count('?kind=live'), count('?kind=self')) == (3, 4)
    # A link to the old group name still shows that meeting.
    assert count('?cohort=live-20261202-abc234') == count('?meeting=live-20261202-abc234') == 2


def test_groups_can_be_linked_merged_and_archived_without_touching_an_answer(setup):
    client, db = setup
    course_id, _ = _course(client)
    _live_rows(db, course_id, {'cohort': 'live-20261202-abc234'}, {'cohort': 'noord'}, {'cohort': 'zuid'})
    stored = {key: dict(value) for key, value in db.data.items() if key.startswith('elearning_responses/')}

    def save(body):
        return client.post(f'/api/elearning/expeditions/{course_id}/groups', json=body, headers=auth_headers('owner'))

    groups = [{'slug': 'noord', 'name': 'Noord'}, {'slug': 'zuid', 'name': 'Zuid'}]
    meeting = 'live-20261202-abc234'
    assert save({'groups': groups, 'meetings': {meeting: 'noord'},
                 'previousMeetings': {meeting: ''}}).json['meetings'] == {meeting: 'noord'}
    people = lambda query='': _report(client, course_id, query)['summary']['totalSessions']  # noqa: E731
    assert (people('?cohort=noord'), people('?cohort=zuid')) == (2, 1)
    assert save({'groups': [groups[0], {**groups[1], 'mergedInto': 'noord'}]}).status_code == 200
    assert (people('?cohort=noord'), people('?cohort=zuid')) == (3, 0)
    assert save({'remove': 'zuid'}).status_code == 409
    assert save({'groups': [{**groups[0], 'archived': True}, {**groups[1], 'mergedInto': 'noord'}]}).status_code == 200
    report = _report(client, course_id)
    assert report['cohorts'] == ['noord'] and report['cohortMeta']['noord'] == {'name': 'Noord', 'tone': 0, 'configured': True, 'archived': True}
    assert {key: dict(value) for key, value in db.data.items() if key.startswith('elearning_responses/')} == stored
    assert client.post(f'/api/elearning/expeditions/{course_id}/groups', json={'groups': []}, headers=auth_headers('stranger')).status_code in (401, 403, 404)


def test_a_report_can_be_split_by_a_background_answer(setup):
    client, db = setup
    course_id, _ = _course(client)
    _live_rows(db, course_id, {'answers': {'b_profile': {'q_work': ['w_yes']}}}, {'answers': {'b_profile': {'q_work': ['w_no']}}}, {'answers': {}})
    assert _report(client, course_id, '?answer=b_profile:q_work:w_yes')['summary']['totalSessions'] == 1
    assert _report(client, course_id, '?answer=b_profile:q_work')['summary']['totalSessions'] == 0


def test_the_workbook_reads_like_the_lecture(setup):
    """Question texts above the columns, answer texts in the cells, and a yes or no per choice."""
    import io
    from openpyxl import load_workbook

    client, db = setup
    text = lambda value: {'nl': value}  # noqa: E731
    option = lambda key, label, **extra: {'id': key, 'label': text(label), **extra}  # noqa: E731
    pictures = {'question': text('Waarom voel je pijn?'), 'options': [option('o_damage', 'Schade'), option('o_none', 'Geen schade')]}
    blocks = [
        {'id': 'b_start', 'type': 'image_choice', 'settings': {'allowMultiple': True}, 'data': pictures},
        {'id': 'b_profile', 'type': 'profile_form', 'data': {'questions': [{'id': 'q_work', 'label': text('Werk je?')}],
                                                             'options': [option('w_yes', 'Ja, ik werk', question='q_work'), option('w_no', 'Nee', question='q_work')]}},
        {'id': 'b_scale', 'type': 'scale', 'data': {'question': text('Hoeveel vertrouwen heb je?'), 'min': 0, 'max': 10}},
        {'id': 'b_balance', 'type': 'balance_scale', 'data': {'title': text('Balans'), 'factors': [
            option('f_sleep', 'Slecht slapen', category='load', domain='bio', weight=1), option('f_walk', 'Wandelen', category='resource', domain='bio', weight=1)]}},
        {'id': 'b_check', 'type': 'image_choice', 'data': {**pictures, 'checkupOf': 'b_start'}},
    ]
    created = client.post('/api/elearning/expeditions', headers=auth_headers('owner'), json={
        'title': 'Lezing', 'defaultLanguage': 'nl', 'enabledLanguages': ['nl'],
        'modules': [{'id': 'mod_a', 'title': text('Station'), 'domain': 'bio', 'steps': [{**_step('s1', 'Stap'), 'blocks': blocks}]}]})
    cid = created.json['expedition']['id']
    _live_rows(db, cid,
               {'meeting': 'live-20261202-abc234', 'answers': {'b_start': ['o_damage', 'o_none'], 'b_profile': {'q_work': ['w_yes']}, 'b_scale': 8,
                                                               'b_balance': {'f_sleep': 2, 'f_walk': 1, '_custom': [{'label': '=SUM(A1)', 'category': 'load', 'value': 1, 'weight': 1}]},
                                                               'b_check': ['o_none']}},
               {'answers': {'b_start': ['o_damage'], 'b_profile': {'q_work': ['w_no']}, 'b_scale': 4}})
    book = load_workbook(io.BytesIO(client.get(f'/api/elearning/expeditions/{cid}/responses/export.xlsx', headers=auth_headers('owner')).data))
    assert book.sheetnames == ['Uitleg', 'Deelnemers', 'Per vraag', 'Uitsplitsing', 'Begin en nu', 'Weegschaal', 'Open antwoorden', 'Opmerkingen',
                               'Grafieken & Overzicht', 'Technisch']
    heading, first, second = list(book['Deelnemers'].values)
    person = dict(zip(heading, first))
    assert person['1. Waarom voel je pijn?'] == 'Schade, Geen schade' and person['1. Waarom voel je pijn?: Schade'] == 'Ja'
    assert person['2. Werk je?'] == 'Ja, ik werk' and person['3. Hoeveel vertrouwen heb je?'] == 8
    # Levels 2 and 1 count as the scores 3 and 1.
    assert person['4. Balans: belasting'] == 4 and person['4. Balans: belastbaarheid'] == 1
    assert person['4. Balans: gekozen'] == 'Slecht slapen (3), Wandelen (1), =SUM(A1) (1)'
    assert person['Voltooid'] == 'n.v.t.' and dict(zip(heading, second))['Voltooid'] == 'Nee'
    assert list(book['Uitsplitsing'].values)[1:] == [('2. Werk je?', 'Ja, ik werk', 1, 0.5, 8, 1), ('2. Werk je?', 'Nee', 1, 0.5, 4, 1)]
    assert list(book['Begin en nu'].values)[1:] == [('5. Waarom voel je pijn?', 'Schade', 2, 1, 0, 0), ('5. Waarom voel je pijn?', 'Geen schade', 1, 0.5, 1, 1)]
    assert ('4. Balans', 'Slecht slapen', 'Belasting', 'Lichaam', 1, 1, 3, 3) in list(book['Weegschaal'].values)
    # Every count of answers has the percentage beside it, shown as a percentage.
    for name, count, share in (('Per vraag', 'Aantal', 'Percentage'), ('Uitsplitsing', 'Aantal mensen', 'Percentage'),
                               ('Begin en nu', 'Begin: aantal', 'Begin: percentage'), ('Begin en nu', 'Nu: aantal', 'Nu: percentage'),
                               ('Weegschaal', 'Aantal mensen', 'Percentage')):
        heading = [cell.value for cell in book[name][1]]
        column = heading.index(share) + 1
        assert heading.index(count) + 2 == column, name
        assert {cell.number_format for cell in list(book[name].iter_cols(min_col=column, max_col=column, min_row=2))[0] if isinstance(cell.value, (int, float))} == {'0%'}, name
    shares = {(row[0], row[1]): (row[2], row[3]) for row in list(book['Per vraag'].values)[1:]}
    assert shares[('1. Waarom voel je pijn?', 'Schade')] == (2, 1) and shares[('1. Waarom voel je pijn?', 'Geen schade')] == (1, 0.5)
    own = book['Open antwoorden'][2][1]
    assert own.value == '=SUM(A1)' and own.data_type == 's'
    readable = [sheet for sheet in book if sheet.title != 'Technisch']
    assert not any('{' in str(cell.value) for sheet in readable for row in sheet.iter_rows() for cell in row)


def test_erasing_one_meeting_leaves_every_other_answer(setup):
    client, db = setup
    course_id, url = _course(client)
    _sessions(client, url)
    alone = _report(client, course_id)['summary']['totalSessions']
    _live_rows(db, course_id, {'cohort': 'live-20261202-abc234'}, {'cohort': 'live-20261202-abc234'}, {'cohort': 'default', 'meeting': 'live-20261203-xyz567', 'liveSessionCode': 'XYZ567'})

    def erase(meeting, participants, who='owner'):
        return client.post(f'/api/elearning/expeditions/{course_id}/meetings/erase', json={'meeting': meeting, 'participants': participants}, headers=auth_headers(who))

    assert erase('live-20261202-abc234', 1).status_code == 409  # Somebody answered after the page was opened.
    assert erase('', 0).status_code == 409 and erase('live-20261202-abc234', 2, 'stranger').status_code in (401, 403, 404)
    assert erase('live-20261202-abc234', 2).json == {'erased': 2}
    report = _report(client, course_id)
    assert [meeting['id'] for meeting in report['meetings']] == ['live-20261203-xyz567']
    assert report['summary']['totalSessions'] == alone + 1


def test_only_share_columns_are_shown_as_a_percentage():
    from lecture_processor.domains.elearning.workbook import _is_share_column, _share

    assert _is_share_column('Percentage') and _is_share_column('Begin: percentage') and _is_share_column('Nu: percentage')
    # A question that mentions a percentage keeps its own numbers.
    assert not _is_share_column('Gemiddelde: 2. Welk percentage van je dag zit je?')
    assert not _is_share_column('3. Welk percentage van je dag zit je?') and not _is_share_column(None)
    # Nobody answered: the share is still a number Excel shows as 0%.
    assert _share(0, 0) == 0.0 and isinstance(_share(0, 0), float)
