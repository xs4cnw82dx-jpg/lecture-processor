"""Reporting through the API with synthetic courses, participants and storage."""
from datetime import datetime
import io
import time

from openpyxl import load_workbook

from lecture_processor.domains.elearning import workbook
from lecture_processor.services import academy_overview
from tests.test_academy_server_audit import ADMIN, LIBRARY, academy as academy_fixture, make_course, who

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
    def minutes():
        response = client.get(f"{LIBRARY}/{course['id']}/responses/export.xlsx", headers=ADMIN)
        assert response.status_code == 200
        sheet = load_workbook(io.BytesIO(response.data))['Grafieken & Overzicht']
        values = {row[0]: row[1] for row in sheet.values}
        return values['Mediane actieve tijd (min)'], values[label]
    assert minutes() == (None, None)
    store.put('elearning_responses/timed', {'expedition_id': course['id'], 'started_at': time.time(),
              'activeTimeDisclosure': 1, 'stepSeconds': {sid: 1}})
    assert minutes() == (0.0, 0.0)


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
