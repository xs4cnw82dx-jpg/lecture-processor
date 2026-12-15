"""Reporting through the API with synthetic courses, participants and storage."""
from collections import OrderedDict
from datetime import datetime, timedelta
import io
import time

from openpyxl import load_workbook

from lecture_processor.domains.elearning import workbook
from lecture_processor.services import academy_overview, elearning_service
from tests.test_academy_server_audit import ADMIN, LIBRARY, academy as academy_fixture, make_course, submit, who

academy = academy_fixture


def test_overview_reuses_large_periods_for_groups_and_counts_eligible_completions(academy, monkeypatch):
    eid = make_course(academy.client)['id']
    stamp = time.time()
    scans = []
    def sessions(*args, **kwargs):
        scans.append(args[0])
        for number in range(8001):
            yield {'started_at': stamp, 'cohort': 'a' if number < 4000 else 'b', 'completed': number % 2 == 0,
                   'meeting': 'live-20261202-abc234' if number >= 4000 else ''}
    monkeypatch.setattr(academy.store, 'dashboard_sessions', sessions)
    def summary(query=''):
        return academy.client.get('/api/academy/overview' + query, headers=ADMIN).json['current']
    total, own, live = summary(), summary('?cohort=a'), summary('?cohort=b')
    assert scans == [eid]
    assert (total['sessions'], total['ownPaceSessions'], total['completed'], total['completion']) == (8001, 4000, 2000, 50)
    assert (own['sessions'], own['ownPaceSessions'], own['completion']) == (4000, 4000, 50)
    assert (live['sessions'], live['ownPaceSessions'], live['completion']) == (4001, 0, None)


def test_empty_dashboard_periods_also_have_a_cache_limit(academy, monkeypatch):
    eid = make_course(academy.client)['id']
    monkeypatch.setattr(academy_overview, '_PERIOD_CACHE_LIMIT', 2, raising=False)
    scans = []
    monkeypatch.setattr(academy.store, 'dashboard_sessions', lambda *a, **kw: scans.append(a[0]) or [])
    for days in (7, 30, 7, 90, 30):
        response = academy.client.get(f'/api/academy/overview?days={days}', headers=ADMIN)
        assert response.status_code == 200 and response.json['current']['sessions'] == 0
    assert scans == [eid] * 4


def test_legacy_empty_pilot_comments_do_not_appear_in_overview_feedback(academy):
    course = make_course(academy.client)
    for n, feedback in enumerate(({'comment': '  '}, {'comment': []}, {'clarity': 4})):
        academy.store.put(f'elearning_responses/legacy{n}', {
            'expedition_id': course['id'], 'cohort': 'west', 'started_at': time.time(), 'pilotFeedback': feedback})
    data = academy.client.get('/api/academy/overview?cohort=west', headers=ADMIN).json
    assert data['current']['sessions'] == 3 and data['feedback'] == []


def test_replacing_feedback_updates_other_workers_without_rescanning_unchanged_comments(academy, monkeypatch):
    client, store = academy.client, academy.store
    course = make_course(client, enabled=True, collectResponses=True, collectPilotFeedback=True, showPeerResults=True)
    token = course['share']['token']
    learner = dict(sessionId='lrn_pilot_rating', cohort='west', peerDisclosureTypes={'wc1': 'wordcloud'})
    assert submit(client, token, **learner, pilotFeedback={'comment': 'Earlier text'}, answers={'wc1': ['Rust']}).status_code == 200
    words_url = f'/api/elearning/public/{token}/aggregates/wc1'
    assert client.get(words_url).json['aggregate']['words'] == [{'word': 'rust', 'count': 1}]
    observed = []
    scans = store.dashboard_sessions
    def count(*args, **kwargs):
        observed.append(args[0])
        return scans(*args, **kwargs)
    monkeypatch.setattr(store, 'dashboard_sessions', count)
    def overview():
        return client.get('/api/academy/overview?cohort=west', headers=ADMIN).json
    assert [item['comment'] for item in overview()['feedback']] == ['Earlier text']
    # The writer shares only storage with the worker that cached the overview.
    with monkeypatch.context() as writer:
        writer.setattr(academy_overview, '_periods', OrderedDict())
        assert submit(client, token, **learner, completed=True).status_code == 200
        assert submit(client, token, **learner, pilotFeedback={'comment': 'Earlier text', 'clarity': 3}).status_code == 200
    assert len(overview()['feedback']) == 1 and len(observed) == 1
    with monkeypatch.context() as writer:
        writer.setattr(academy_overview, '_periods', OrderedDict())
        writer.setattr(elearning_service, '_peer_rows', OrderedDict())
        writer.setattr(elearning_service, '_peer_cache', OrderedDict())
        assert submit(client, token, **learner, pilotFeedback={'clarity': 4}, answers={'wc1': []}).status_code == 200
    assert overview()['feedback'] == [] and len(observed) == 2
    assert client.get(words_url).json['aggregate']['words'] == []
    feedback = client.get(f"{LIBRARY}/{course['id']}/responses?cohort=west", headers=ADMIN).json['pilotFeedback']
    assert len(feedback) == 1 and feedback[0]['clarity'] == 4 and not feedback[0]['comment']


def test_erasing_one_meeting_removes_its_cached_count_and_comment_on_other_workers(academy, monkeypatch):
    client, store = academy.client, academy.store
    course = make_course(client)
    meeting = 'live-20261202-abc234'
    for group, session in [('west', meeting), ('oost', 'live-20261202-def567')]:
        store.put('elearning_responses/' + group, {
            'expedition_id': course['id'], 'meeting': session, 'cohort': group,
            'started_at': time.time(), 'pilotFeedback': {'comment': group},
            'stepComments': [{'stepId': 's1', 'comment': group + ' step note'}]})

    def overview(group):
        return client.get('/api/academy/overview?cohort=' + group, headers=ADMIN).json

    assert overview('west')['current']['sessions'] == overview('oost')['current']['sessions'] == 1
    assert {item['comment'] for item in overview('west')['feedback']} == {'west', 'west step note'}
    with monkeypatch.context() as writer:
        writer.setattr(academy_overview, '_periods', OrderedDict())
        response = client.post(f"{LIBRARY}/{course['id']}/meetings/erase", headers=ADMIN,
                               json={'meeting': meeting, 'participants': 1})
    assert response.status_code == 200
    west = overview('west')
    assert west['current']['sessions'] == 0 and west['feedback'] == []
    assert {item['comment'] for item in overview('oost')['feedback']} == {'oost', 'oost step note'}


def test_cached_overview_keeps_the_pooled_median_and_moves_sessions_after_a_group_merge(academy):
    client, store = academy.client, academy.store
    course = make_course(client)
    step = course['modules'][0]['steps'][0]['id']
    first, second = {'name': 'West', 'slug': 'west'}, {'name': 'Oost', 'slug': 'oost'}
    groups_url = f"{LIBRARY}/{course['id']}/groups"
    assert client.post(groups_url, json={'groups': [first, second]}, headers=ADMIN).status_code == 200
    for n, (group, seconds) in enumerate([('west', 2), ('oost', 5), ('oost', 10), ('oost', 90)]):
        store.put(f'elearning_responses/participant{n}', {'expedition_id': course['id'], 'cohort': group,
                  'started_at': time.time(), 'activeTimeDisclosure': 1, 'stepSeconds': {step: seconds}})
    def summary(query=''):
        return client.get('/api/academy/overview' + query, headers=ADMIN).json['current']
    assert summary()['medianSeconds'] == 8
    assert summary('?cohort=west')['sessions'] == 1
    assert client.post(groups_url, json={'groups': [first, {**second, 'mergedInto': 'west'}]}, headers=ADMIN).status_code == 200
    combined = summary('?cohort=west')
    assert (combined['sessions'], combined['measured'], combined['medianSeconds']) == (4, 4, 8)
    assert summary('?cohort=oost')['sessions'] == 0


def test_translations_read_authorized_dates_without_participant_records(academy, monkeypatch):
    client = academy.client
    eid = make_course(client)['id']
    for role, email in [('edit', 'editor@example.test'), ('translate', 'translator@example.test')]:
        assert client.post(f'{LIBRARY}/{eid}/sharing', headers=ADMIN, json={
            'action': 'add_member', 'email': email, 'role': role}).status_code == 200
    assert client.post(f'/api/academy/courses/{eid}/translation-date', headers=ADMIN,
                       json={'language': 'de', 'date': '2027-01-02'}).status_code == 200
    def no_statistics(*args, **kwargs):
        raise AssertionError('Translation progress needs no participant records')
    monkeypatch.setattr(academy.store, 'dashboard_sessions', no_statistics)
    path = '/api/academy/translations'
    for headers in (ADMIN, who('editor'), who('translator')):
        response = client.get(path, headers=headers)
        assert response.status_code == 200
        course, = response.json['courses']
        assert (course['id'], course['dueDate']) == (eid, '2027-01-02')
        assert 'languageCoverage' in course and 'shareToken' not in course and 'metrics' not in course
    assert client.get(path, headers=who('outsider')).json['courses'] == []
    assert client.get(path).status_code == 401


def test_report_includes_its_own_header_and_current_feedback_setting(academy):
    client = academy.client
    course = make_course(client, enabled=True, collectResponses=True, collectPilotFeedback=True)
    data = client.get(f"{LIBRARY}/{course['id']}/responses", headers=ADMIN).json['expedition']
    assert data['role'] == 'owner' and data['deliveryMode'] == 'elearning'
    assert data['shareEnabled'] and data['collectResponses'] and data['collectPilotFeedback'] and data['hasPublished']
    assert 'coverMedia' in data and 'shareToken' not in data


def test_excel_distinguishes_unmeasured_from_a_small_measured_time(academy):
    client, store = academy.client, academy.store
    course = make_course(client)
    sid = course['modules'][0]['steps'][0]['id']
    label = course['modules'][0]['title']['nl']
    def times():
        response = client.get(f"{LIBRARY}/{course['id']}/responses/export.xlsx", headers=ADMIN)
        assert response.status_code == 200
        sheet = load_workbook(io.BytesIO(response.data))['Grafieken & Overzicht']
        values = {row[0]: row[1] for row in sheet.values}
        return values['Mediane actieve tijd (m:ss)'], values[label]
    assert times() == (None, None)
    store.put('elearning_responses/timed', {'expedition_id': course['id'], 'started_at': time.time(),
              'activeTimeDisclosure': 1, 'stepSeconds': {sid: 1}})
    # The headline clock keeps seconds. The chart uses tenths of a minute as its scale.
    assert times() == (timedelta(seconds=1), 0.0)


def test_large_workbook_can_still_be_downloaded_as_csv_or_with_narrower_filters(academy, monkeypatch):
    client, store = academy.client, academy.store
    course = make_course(client)
    for n in range(40):
        store.put(f'elearning_responses/row{n}', {'expedition_id': course['id'], 'cohort': 'first' if not n else 'rest',
                                                  'started_at': time.time()})
    monkeypatch.setattr(workbook, 'MAX_XLSX_CELLS', 400, raising=False)
    base = f"{LIBRARY}/{course['id']}/responses/export."
    rejected = client.get(base + 'xlsx', headers=ADMIN)
    assert rejected.status_code == 422 and rejected.json['error_code'] == 'workbook_too_large'
    csv = client.get(base + 'csv', headers=ADMIN)
    assert csv.status_code == 200 and csv.content_length == len(csv.data)
    assert len(csv.data.decode('utf-8-sig').splitlines()) == 41
    partial = client.get(base + 'csv', headers={**ADMIN, 'Range': 'bytes=0-4'})
    assert partial.status_code == 206 and partial.data == csv.data[:5]
    data = client.get(base + 'xlsx?cohort=first', headers=ADMIN)
    assert data.status_code == 200
    book = load_workbook(io.BytesIO(data.data))
    assert book['Technisch'].sheet_state == 'hidden' and book['Deelnemers'].freeze_panes == 'C2'
    assert book['Grafieken & Overzicht']._charts
    assert isinstance(book['Deelnemers']['D2'].value, datetime)


def test_workbook_also_limits_optional_detail_rows(academy, monkeypatch):
    client, store = academy.client, academy.store
    course = make_course(client)
    step = course['modules'][0]['steps'][0]
    monkeypatch.setattr(workbook, 'MAX_XLSX_CELLS', 400)
    url = f"{LIBRARY}/{course['id']}/responses/export.xlsx"
    row = {'expedition_id': course['id'], 'started_at': time.time()}
    store.put('elearning_responses/reviewer', row)
    assert client.get(url, headers=ADMIN).status_code == 200
    row['stepComments'] = [{'stepId': step['id'], 'comment': f'Note {n}'} for n in range(60)]
    store.put('elearning_responses/reviewer', row)
    response = client.get(url, headers=ADMIN)
    assert response.status_code == 422 and response.json['error_code'] == 'workbook_too_large'


def _record_meetings(store, eid, *meetings):
    for meeting in meetings:
        store.put('elearning_responses/' + meeting, {'expedition_id': eid, 'meeting': meeting})


def test_stale_group_lists_and_targeted_edits_keep_other_editors_groups_and_links(academy):
    client = academy.client
    course = make_course(client)
    api = f"{LIBRARY}/{course['id']}"
    editor = who('editor')
    assert client.post(api + '/sharing', headers=ADMIN, json={
        'action': 'add_member', 'email': 'editor@example.test', 'role': 'edit',
    }).status_code == 200

    def save(body, author=ADMIN):
        return client.post(api + '/groups', headers=author, json=body)

    def edit(slug, field, previous, value, author=ADMIN):
        return save({'update': {'slug': slug, 'field': field, 'previous': previous, 'value': value}}, author)

    west = save({'add': 'West'}).json['added']
    assert save({'add': 'Oost'}, editor).status_code == 200
    old = save({'groups': [{**west, 'name': 'West 1'}]})
    assert {g['name'] for g in old.json['groups']} == {'West 1', 'Oost'}
    assert edit('west', 'archived', False, True, editor).status_code == 200
    renamed = edit('west', 'name', 'West 1', 'West 2').json['groups'][0]
    assert renamed == {'slug': 'west', 'name': 'West 2', 'archived': True}
    assert edit('west', 'name', 'West 1', 'Other name', editor).status_code == 409
    assert edit('west', 'name', 'West 1', 'West 2').status_code == 200
    assert save({'remove': 'west', 'previous': west}, editor).status_code == 409
    assert edit('west', 'archived', True, False).status_code == 200

    first, second = 'live-20261202-abc234', 'live-20261203-xyz567'
    _record_meetings(academy.store, course['id'], first, second)
    assert save({'meetings': {first: 'west'}, 'previousMeetings': {first: ''}}, editor).status_code == 200
    linked = save({'meetings': {second: 'oost'}, 'previousMeetings': {second: ''}})
    assert linked.json['meetings'] == {first: 'west', second: 'oost'}
    assert save({'meetings': {first: 'oost'}, 'previousMeetings': {first: ''}}).status_code == 409
    unlinked = save({'meetings': {first: ''}, 'previousMeetings': {first: 'west'}})
    assert unlinked.json['meetings'] == {second: 'oost'}
    assert edit('west', 'mergedInto', '', 'oost', editor).status_code == 200
    assert edit('oost', 'mergedInto', '', 'west').status_code == 409
    assert edit('west', 'mergedInto', 'oost', '', editor).status_code == 200
    assert save({'remove': 'oost'}).status_code == 409
    assert [g['slug'] for g in save({'remove': 'west'}).json['groups']] == ['oost']


def test_sharing_and_reports_keep_each_others_group_changes_and_respect_removal_safeguards(academy):
    client = academy.client
    course = make_course(client, collectResponses=False)
    api = f"{LIBRARY}/{course['id']}"
    editor = who('editor')

    def share(body, author=ADMIN):
        return client.post(api + '/sharing', headers=author, json={'action': 'update_public', **body})

    def report(body):
        return client.post(api + '/groups', headers=editor, json=body)

    assert client.post(api + '/sharing', headers=ADMIN, json={
        'action': 'add_member', 'email': 'editor@example.test', 'role': 'edit',
    }).status_code == 200
    created = share({'groupChange': {'add': 'West'}, 'collectResponses': True}).json['share']
    assert created['collectResponses'] is True
    west = {'slug': 'west', 'name': 'West'}
    assert created['groups'] == [west]
    assert report({'add': 'Oost'}).status_code == 200
    # Older Sharing clients send all the groups they knew about.
    assert share({'groups': [west]}).json['share']['groups'] == [west, {'slug': 'oost', 'name': 'Oost'}]
    change = {'slug': 'west', 'field': 'name', 'previous': 'West', 'value': 'Nieuw West'}
    assert report({'update': change}).status_code == 200
    assert share({'groupChange': {'update': {**change, 'value': 'Oud West'}}}).status_code == 409
    assert share({'groupChange': {'remove': 'west', 'previous': west}}).status_code == 409
    assert share({'groupChange': {'remove': 'oost'}}, editor).status_code == 403
    meeting = 'live-20261202-abc234'
    _record_meetings(academy.store, course['id'], meeting)
    assert report({'meetings': {meeting: 'oost'}, 'previousMeetings': {meeting: ''}}).status_code == 200
    assert share({'groupChange': {'remove': 'oost'}}).status_code == 409
    assert report({'meetings': {meeting: ''}, 'previousMeetings': {meeting: 'oost'}}).status_code == 200
    removed = share({'groupChange': {'remove': 'oost'}}).json['share']
    assert removed['groups'] == [{'slug': 'west', 'name': 'Nieuw West'}]
    assert removed['collectionVersion'] == created['collectionVersion']


def test_legacy_meeting_unlink_prompts_for_reload_and_keeps_concurrent_links(academy):
    client = academy.client
    eid = make_course(client)['id']
    url = f'{LIBRARY}/{eid}/groups'
    first, second = 'live-20261202-abc234', 'live-20261203-xyz567'
    _record_meetings(academy.store, eid, first, second)

    def save(body):
        return client.post(url, headers=ADMIN, json=body)

    assert save({'add': 'West'}).status_code == 200
    assert save({'meetings': {first: 'west'}, 'previousMeetings': {first: ''}}).status_code == 200
    assert save({'meetings': {second: 'west'}, 'previousMeetings': {second: ''}}).status_code == 200
    # A cached report used to express “unlink” by omitting the selected meeting.
    for snapshot in ({}, {second: 'west'}):
        response = save({'meetings': snapshot})
        assert response.status_code == 409 and 'Open the report again' in response.json['error']
    assert save({}).json['meetings'] == {first: 'west', second: 'west'}
    updated = save({'meetings': {first: ''}, 'previousMeetings': {first: 'west'}})
    assert updated.status_code == 200 and updated.json['meetings'] == {second: 'west'}
    assert save({'add': 'Oost'}).status_code == 200
    assert save({'meetings': {second: 'oost'}, 'previousMeetings': {second: 'west'}}).status_code == 200
    assert save({'meetings': {second: 'west'}, 'previousMeetings': {first: 'west'}}).status_code == 409
    # Adding a link in an old tab must not replay its stale assignment for another meeting.
    assert save({'meetings': {first: 'west', second: 'west'}}).status_code == 409
    assert save({}).json['meetings'] == {second: 'oost'}
    assert save({'meetings': {second: 'oost'}}).status_code == 200  # An unchanged legacy snapshot is harmless.
    assert save({'meetings': {second: ''}, 'previousMeetings': {second: 'oost'}}).status_code == 200
    # A cached assignment or a new selection is indistinguishable after the stored link was removed.
    for snapshot in ({first: 'west', second: 'oost'}, {second: 'oost'}):
        assert save({'meetings': snapshot}).status_code == 409
        assert save({}).json['meetings'] == {}
    fresh = save({'meetings': {first: 'west'}, 'previousMeetings': {first: ''}})
    assert fresh.status_code == 200 and fresh.json['meetings'] == {first: 'west'}


def test_step_comment_snapshot_and_cached_overview_agree_after_another_tab_saves(academy, monkeypatch):
    client = academy.client
    course = make_course(client, enabled=True, collectResponses=True, allowStepComments=True)
    learner = dict(sessionId='lrn_step_notes', cohort='west')
    notes = [{'stepId': 's1', 'comment': 'First note'}, {'stepId': 's2', 'comment': 'Second note'}]

    def save(items):
        return submit(client, course['share']['token'], **learner, stepComments=items)

    def overview():
        data = client.get('/api/academy/overview?cohort=west', headers=ADMIN).json
        return sorted(item['comment'] for item in data['feedback'])

    assert save(notes).status_code == 200
    assert overview() == ['First note', 'Second note']
    with monkeypatch.context() as writer:
        writer.setattr(academy_overview, '_periods', OrderedDict())
        assert save(notes[:1]).status_code == 200
    report = client.get(f"{LIBRARY}/{course['id']}/responses?cohort=west", headers=ADMIN).json
    assert overview() == sorted(item['comment'] for item in report['stepComments']) == ['First note', 'Second note']
