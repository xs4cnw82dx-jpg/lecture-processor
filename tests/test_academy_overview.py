from datetime import datetime

from lecture_processor.services import elearning_service as service
from lecture_processor.services.academy_overview import ZONE
from tests.test_academy_authors import ADMIN, AUTHOR, OTHER, change_author, create_course, studio as academy_fixture

studio = academy_fixture
URL = '/api/academy/overview'


def test_dashboard_uses_calendar_periods_comparison_and_allows_only_permitted_results(studio, monkeypatch):
    ts = datetime(2026, 10, 26, 12, tzinfo=ZONE).timestamp()
    monkeypatch.setattr(service, 'now', lambda: ts)
    own = create_course(studio, ADMIN)
    assert change_author(studio, 'grant').status_code == 200
    private = create_course(studio, AUTHOR)
    path = '/api/elearning/expeditions/' + own['id']
    assert studio.post(path + '/sharing', headers=ADMIN, json={
        'action': 'add_member', 'email': 'other@example.test', 'role': 'translate',
    }).status_code == 200
    store = service._store(None)
    def response(course, doc, days, **fields):
        store.put('elearning_responses/' + doc, dict(expedition_id=course['id'], started_at=ts - days * 86400,
                  updated_at=ts, consentVersion=1, **fields))
    first_step = own['modules'][0]['steps'][0]['id']
    # Time on a step that was since removed from the course is not counted, as in the course report.
    response(own, 'current-a', 1, completed=True, cohort='group-a', activeTimeDisclosure=1,
             stepSeconds={first_step: 90, 'removed-step': 600},
             visitedStepIds=[first_step], pilotFeedback={'comment':'Een helder voorbeeld.'})
    response(own, 'current-b', 0, completed=False, cohort='group-b', stepSeconds={first_step: 300})
    response(own, 'previous', 8, completed=True, cohort='group-a')
    response(private, 'elsewhere', 0, completed=True, cohort='unrelated', pilotFeedback={'comment':'Private comment'})

    data = studio.get(URL + '?days=7', headers=ADMIN).get_json()
    assert data['current'] == {'sessions': 2, 'ownPaceSessions': 2, 'completed': 1, 'completion': 50, 'medianSeconds': 90, 'measured': 1, 'active': 1}
    assert data['previous']['sessions'] == 1 and data['previous']['medianSeconds'] is None
    assert data['cohorts'] == ['group-a', 'group-b']
    assert [x['id'] for x in data['courses']] == [own['id']]
    assert data['feedback'][0]['comment'] == 'Een helder voorbeeld.'
    assert data['courses'][0]['stations'][0]['reached'] == 0.5
    assert 'shareToken' not in data['courses'][0]
    cohort = studio.get(URL + '?from=2026-10-20&to=2026-10-26&cohort=group-a', headers=ADMIN).json
    assert cohort['current']['completion'] == 100 and cohort['previous']['sessions'] == 1
    other = studio.get(URL, headers=OTHER).json
    assert not other['canCreate'] and 'metrics' not in other['courses'][0]
    assert all('reached' not in station for station in other['courses'][0]['stations'])
    assert other['feedback'] == [] and other['cohorts'] == [] and other['current']['sessions'] == 0


def test_dashboard_first_run_access_and_invalid_periods(studio):
    assert studio.get(URL).status_code == 401
    data = studio.get(URL, headers=ADMIN).json
    assert data['courses'] == [] and data['canCreate']
    assert data['current']['completion'] is None
    assert studio.get(URL, headers=AUTHOR).json['canCreate'] is False
    for query in ('from=bad', 'days=0', 'from=2010-01-01&to=2020-01-01'):
        assert studio.get(URL + '?' + query, headers=ADMIN).status_code == 400


def test_workspace_search_respects_course_membership_and_team_access(studio):
    exp = create_course(studio, ADMIN)
    assert change_author(studio, 'grant').status_code == 200
    private = create_course(studio, AUTHOR)
    assert studio.post('/api/elearning/expeditions/' + exp['id'] + '/sharing', headers=ADMIN, json={
        'action': 'add_member', 'email': 'other@example.test', 'role': 'translate',
    }).status_code == 200
    url = '/api/academy/navigation'
    assert studio.get(url).status_code == 401
    owner = studio.get(url, headers=ADMIN).json
    assert private['id'] not in {r['course'] for r in owner['items']}
    assert 'author@example.test' in owner['people']
    other = studio.get(url, headers=OTHER).json
    assert not other['people'] and not other['canCreate']
    assert {r['course'] for r in other['items']} == {exp['id']}
    assert all('shareToken' not in r for r in other['items'])


def test_work_view_only_requests_course_summaries_and_keeps_translation_tasks(studio, monkeypatch):
    own = create_course(studio, ADMIN)
    path = '/api/elearning/expeditions/' + own['id']
    assert studio.post(path + '/sharing', headers=ADMIN, json={
        'action': 'add_member', 'email': 'other@example.test', 'role': 'translate',
    }).status_code == 200
    assert studio.post('/api/academy/courses/' + own['id'] + '/translation-date', headers=ADMIN,
                       json={'language': 'de', 'date': '2027-01-03'}).status_code == 200
    scans = []
    monkeypatch.setattr(service._store(None), 'dashboard_sessions', lambda *args, **kwargs: scans.append(args[0]) or [])
    assert studio.get(URL + '?view=work').status_code == 401
    for headers in (ADMIN, OTHER):
        summary = studio.get(URL + '?view=work', headers=headers).json
        assert 'current' not in summary and 'feedback' not in summary
        course, = summary['courses']
        assert 'metrics' not in course and 'shareToken' not in course and 'stations' not in course
        assert (course['id'], course['dueDate']) == (own['id'], '2027-01-03')
    assert not studio.get(URL + '?view=results', headers=OTHER).json['courses']
    assert not scans


def test_results_views_count_hybrid_sessions_and_feedback_by_how_people_joined(studio, monkeypatch):
    now = datetime(2026, 11, 28, 12, tzinfo=ZONE).timestamp()
    monkeypatch.setattr(service, 'now', lambda: now)
    own = create_course(studio, ADMIN)
    first_step = own['modules'][0]['steps'][0]['id']
    store = service._store(None)
    archived = create_course(studio, ADMIN)
    for course, changes in ((own, {'deliveryMode': 'hybrid'}), (archived, {'archivedAt': now})):
        store.update_fields('elearning_expeditions/' + course['id'], changes)
    scans = []

    def records(eids, *args, **kwargs):
        scans.extend(eids)
        eid, = eids
        for group, meeting, seconds in [('west', 'live-20261128-aabbcc', 60), ('west', '', 120), ('east', '', 40)]:
            yield dict(expedition_id=eid, started_at=now, cohort=group, meeting=meeting, stepSeconds={first_step: seconds},
                       activeTimeDisclosure=1, completed=True, pilotFeedback={'comment': str(seconds)})
        yield dict(expedition_id=eid, started_at=now - 8 * 86400, cohort='west', meeting='live-20261120-bbccdd')

    monkeypatch.setattr(store, 'dashboard_periods', records)

    def report(query=''):
        result = studio.get(URL + '?view=results&days=7' + query, headers=ADMIN).json
        course, = result['courses']
        assert course['id'] == own['id'] and course['metrics'] == result['current']
        return result

    both = report()
    assert both['current']['sessions'] == 3 and both['current']['ownPaceSessions'] == 2
    assert both['current']['medianSeconds'] == 80 and both['current']['completion'] == 100
    live = report('&kind=live')
    assert live['current']['sessions'] == live['previous']['sessions'] == 1
    assert live['current']['completion'] is None and live['current']['medianSeconds'] is None
    assert [item['comment'] for item in live['feedback']] == ['60']
    own_pace = report('&kind=self&cohort=west')
    assert own_pace['current']['sessions'] == 1 and own_pace['previous']['sessions'] == 0
    assert own_pace['current']['completion'] == 100 and own_pace['current']['medianSeconds'] == 120
    assert [item['comment'] for item in own_pace['feedback']] == ['120']
    assert scans == [own['id']]


def test_results_open_all_groups_and_live_meetings_with_one_clock_and_separate_personal_times(studio, monkeypatch):
    from lecture_processor.services import elearning_live

    now = datetime(2026, 12, 15, 12, tzinfo=ZONE).timestamp()
    monkeypatch.setattr(service, 'now', lambda: now)
    monkeypatch.setattr(elearning_live, '_now', lambda: now)
    course = create_course(studio, ADMIN)
    eid = course['id']
    step = course['modules'][0]['steps'][0]['id']
    db = service._store(None)
    meeting = 'live-20261215-abc234'
    share = {'groups': [{'slug': 'west', 'name': 'Team West'}], 'meetings': {meeting: 'west'}}
    db.update_fields('elearning_expeditions/' + eid, {'share': share, 'deliveryMode': 'hybrid'})
    room = dict(code='ABC234', expedition_id=eid, createdAt=now - 100, updatedAt=now,
                presentationTime={'scope': eid, 'milliseconds': {'s_' + step: 40000, 's_removed': 3000}})
    db.put('elearning_live_sessions/ABC234', room)
    for index in range(2):
        db.put(f'elearning_responses/live{index}', dict(expedition_id=eid, started_at=now - index, consentVersion=1,
                                                       meeting=meeting, liveSessionCode='ABC234',
                                                       activeTimeDisclosure=1, stepSeconds={step: 500}))
        db.put(f'elearning_responses/self{index}', dict(expedition_id=eid, started_at=now - 200 * 86400, consentVersion=1,
                                                       cohort='west', completed=bool(index), activeTimeDisclosure=index,
                                                       stepSeconds={step: 100 + 20 * index}))

    def results(filters=''):
        data = studio.get(URL + '?view=results' + filters, headers=ADMIN).json
        return data, data['courses'][0]['activity']

    data, activity = results()
    assert data['period']['all'] and data['current']['sessions'] == 4
    assert data['current']['medianSeconds'] == 120
    assert data['cohortNames'] == {'west': 'Team West'}
    live, own = sorted(activity, key=lambda a: a['at'], reverse=True)
    assert live['cohort'] == own['cohort'] == 'west'
    assert live['name'] == own['name'] == 'Team West'
    assert live['sessions'] == own['sessions'] == 2
    assert live['meeting'] == meeting and live['presentationSeconds'] == 40
    assert own['completed'] == 1 and own['medianSeconds'] == 120 and not own.get('meeting')
    assert 'liveSessionCode' not in live
    assert results('&days=7')[1] == [live]
    assert results('&kind=self&cohort=west')[1] == [own]
    details = '/api/elearning/expeditions/' + eid + '/responses?cohort=west&kind='
    assert studio.get(details + 'live&meeting=' + meeting, headers=ADMIN).json['summary']['totalSessions'] == live['sessions']
    assert studio.get(details + 'self', headers=ADMIN).json['summary']['totalSessions'] == own['sessions']
    # The group assignment can change while the result counts are cached.
    db.update_fields('elearning_expeditions/' + eid, {'share': {**share, 'meetings': {meeting: 'default'}}})
    assert results('&cohort=west')[1] == [own]
    # A stale room or a reused code should never provide a time for this group.
    db.put('elearning_live_sessions/ABC234', {**room, 'createdAt': now - 86400})
    assert results('&kind=live')[1][0]['presentationSeconds'] is None


def test_results_batches_authorized_courses_and_reuses_summaries_within_a_generation(studio, monkeypatch):
    db = service._store(None)
    ids = [create_course(studio, ADMIN)['id'] for _ in range(4)]
    db.update_fields('elearning_expeditions/' + ids[2], {'_statisticsReset': {'version': 'reset-generation'}})
    db.update_fields('elearning_expeditions/' + ids[3], {'archivedAt': service.now()})
    assert studio.post('/api/elearning/expeditions/' + ids[0] + '/sharing', headers=ADMIN, json={
        'action': 'add_member', 'email': 'other@example.test', 'role': 'translate',
    }).status_code == 200
    for i, eid in enumerate([*ids, ids[2]]):
        db.put(f'elearning_responses/r{i}', dict(expedition_id=eid, started_at=service.now(),
                                                statisticsScope='reset-generation' if i == 4 else eid,
                                                consentVersion=1, cohort='shared', pilotFeedback={'comment': str(i)}))
    reads = []
    original = db.stream

    def scan(collection, field, values, *args, **kwargs):
        if collection == 'elearning_responses':
            reads.append((field, set(values)))
        return original(collection, field, values, *args, **kwargs)

    monkeypatch.setattr(db, 'stream', scan)
    url = URL + '?view=results'
    assert studio.get(url, headers=OTHER).json['courses'] == [] and not reads
    data = studio.get(url, headers=ADMIN).json
    assert len(data['courses']) == 3 and data['current']['sessions'] == 3
    assert {item['comment'] for item in data['feedback']} == {'0', '1', '4'}
    assert all(course['activity'][0]['sessions'] == 1 for course in data['courses'])
    assert len(reads) <= 2 and ('expedition_id', set(ids[:2])) in reads
    reads.clear()
    assert studio.get(url + '&kind=self', headers=ADMIN).json['current']['sessions'] == 3 and not reads
    db.update_fields('elearning_expeditions/' + ids[0], {'_overviewChange': 'new'})
    assert studio.get(url, headers=ADMIN).json['current']['sessions'] == 3
    assert reads == [('expedition_id', {ids[0]})]
    reads.clear()
    # Optional dates must still use one query, with each course's reset applied.
    week = studio.get(url + '&days=7', headers=ADMIN).json
    assert {item['comment'] for item in week['feedback']} == {'0', '1', '4'}
    assert reads == [('expedition_id', set(ids[:3]))]


def test_results_ask_for_a_period_instead_of_showing_incomplete_all_time_counts(studio, monkeypatch):
    course = create_course(studio, ADMIN)
    db = service._store(None)
    for index in range(2):
        db.put(f'elearning_responses/s{index}', dict(expedition_id=course['id'], started_at=service.now(),
                                                     consentVersion=1))
    monkeypatch.setattr(service, 'REPORT_ROW_LIMIT', 1)
    assert studio.get(URL + '?view=results', headers=ADMIN).status_code == 422
