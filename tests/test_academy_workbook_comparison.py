"""Compare the overview and expandable route in downloaded Academy workbooks."""
from datetime import timedelta
import io

from openpyxl import load_workbook
import pytest

from tests.test_academy_server_audit import ADMIN, LIBRARY, academy as academy_fixture, store_edit
from tests.test_academy_statistics_and_data import _mixed_course, _row
from tests.test_academy_workbook_presentation_time import download as live_download

academy = academy_fixture
download = live_download


def _records(sheet):
    headers, *rows = sheet.values
    return [dict(zip(headers, row)) for row in rows]


def _seconds(rows, label):
    return [row[label].total_seconds() if row[label] is not None else None for row in rows]


@pytest.fixture
def independent(academy):
    client, store = academy.client, academy.store
    eid = _mixed_course(client)['id']

    def targets(course):
        first, hidden, last = course['modules']
        first['steps'][0]['estimatedMinutes'] = 1
        hidden['steps'][0]['estimatedMinutes'] = 60
        last['steps'][0]['estimatedMinutes'] = 2
        course['share']['groups'] = [{'slug': 'north', 'name': 'Noord'}, {'slug': 'south', 'name': 'Zuid'}]

    store_edit(store, eid, targets)
    _row(store, eid, 'lrn_1', cohort='north', visitedStepIds=['s1', 's2', 's3'], completed=True,
         stepSeconds={'s1': 40, 's2': 300, 's3': 120}, activeTimeDisclosure=1, answers={'mf': 'myth'})
    _row(store, eid, 'lrn_2', cohort='north', visitedStepIds=['s1'], stepSeconds={'s1': 999})
    _row(store, eid, 'lrn_3', cohort='south', visitedStepIds=['s1'], stepSeconds={'s1': 20}, activeTimeDisclosure=1)

    def get(query='', language='nl'):
        client.set_cookie('xped-language', language)
        response = client.get(f'{LIBRARY}/{eid}/responses/export.xlsx' + query, headers=ADMIN)
        assert response.status_code == 200
        return load_workbook(io.BytesIO(response.data))
    return get


def test_route_groups_the_visible_steps_and_matches_the_detailed_times(independent):
    book = independent('?cohort=north')
    route = book['Stations en stappen']
    rows = _records(route)
    assert [row['Station of stap'] for row in rows] == ['Begin', 'Vraag', 'Uitleg', 'Einde', 'Plan']
    assert [route.row_dimensions[i].outlineLevel for i in range(2, 7)] == [0, 1, 1, 0, 1]
    assert route.sheet_properties.outlinePr.summaryBelow is False
    assert [row['Bereikt'] for row in rows] == [2, 2, 1, 1, 1]
    assert _seconds(rows, 'Richttijd (m:ss)') == [300, 60, None, 300, 120]
    assert _seconds(rows, 'Mediane actieve tijd (m:ss)') == [340, 40, 300, 120, 120]
    assert [row['Verschil (m:ss)'] for row in rows] == ['+0:40', '−0:20', None, '−3:00', '0:00']
    assert [row['Verschil (s)'] for row in _records(book['Stappen'])] == [-20, None, 0]
    assert [row['Verschil (s)'] for row in _records(book['Stations'])] == [40, -180]
    assert 'Presentatietijd (m:ss)' not in rows[0]
    assert 'Zuid' not in [cell.value for row in book.active for cell in row]
    untimed_step = _records(independent('?cohort=south')['Stations en stappen'])[-1]
    assert untimed_step['Richttijd (m:ss)'] == timedelta(minutes=2) and untimed_step['Verschil (m:ss)'] is None


def test_overview_starts_with_selected_groups_and_links_to_comparison(independent):
    book = independent(language='de')
    overview = book.active
    labels = [r[0] for r in overview.values]
    # The two measured sessions lasted 460 and 20 seconds.
    assert next(row[1] for row in overview.values if row[0] == 'Mediane aktive Zeit (m:ss)') == timedelta(seconds=240)
    assert labels.index('Noord') < labels.index('Vraag') and labels.index('Zuid') < labels.index('Vraag')
    assert any(c.hyperlink and c.hyperlink.location == "'Stationen und Schritte'!A1"
               for row in overview for c in row)
    rows = _records(book['Stationen und Schritte'])
    assert rows[1]['Abweichung (m:ss)'] == '−0:30'
    assert rows[1]['Mediane aktive Zeit (m:ss)'] == timedelta(seconds=30)
    assert 'Präsentationszeit (m:ss)' not in rows[0]


@pytest.mark.parametrize('mode,column', [('presentation', 'Geplande tijd (m:ss)'), ('elearning', 'Richttijd (m:ss)')])
def test_before_first_participation_the_station_sheet_shows_the_plan_without_zero_metrics(academy, mode, column):
    client, store = academy.client, academy.store
    eid = _mixed_course(client)['id']
    store_edit(store, eid, lambda course: course.update(deliveryMode=mode))
    first = store.get('elearning_expeditions/' + eid)['modules'][0]
    path = f"/api/academy/courses/{eid}/stations/{first['id']}/steps/{first['steps'][0]['id']}/estimate"
    assert client.post(path, headers=ADMIN, json={'planning': mode == 'presentation', 'estimatedMinutes': 2}).status_code == 200
    response = client.get(f'{LIBRARY}/{eid}/responses/export.xlsx', headers=ADMIN)
    assert response.status_code == 200
    comparison = _records(load_workbook(io.BytesIO(response.data))['Stations en stappen'])
    assert len(comparison[0]) == 3
    assert comparison[0][column] == timedelta(minutes=first['estimatedMinutes'])
    assert comparison[1][column] == timedelta(minutes=2)


def test_presentation_mode_keeps_earlier_active_times_without_target_comparisons(academy):
    client, store = academy.client, academy.store
    eid = _mixed_course(client)['id']
    _row(store, eid, 'lrn_1', visitedStepIds=['s1'], stepSeconds={'s1': 40}, activeTimeDisclosure=1)
    store_edit(store, eid, lambda course: course.update(deliveryMode='presentation'))
    first = store.get('elearning_expeditions/' + eid)['modules'][0]
    path = f"/api/academy/courses/{eid}/stations/{first['id']}/steps/{first['steps'][0]['id']}/estimate"
    assert client.post(path, headers=ADMIN, json={'planning': True, 'estimatedMinutes': 3}).status_code == 200
    response = client.get(f'{LIBRARY}/{eid}/responses/export.xlsx', headers=ADMIN)
    assert response.status_code == 200
    book = load_workbook(io.BytesIO(response.data))
    assert 'Actieve tijd per station (min)' in [row[0] for row in book.active.values]
    route = book['Stations en stappen']
    assert _records(route)[0]['Mediane actieve tijd (m:ss)'] == timedelta(seconds=40)
    assert _records(route)[1]['Geplande tijd (m:ss)'] == timedelta(minutes=3)
    assert _records(book['Stappen'])[0]['Geplande tijd (min)'] == 3
    assert 'Verschil (m:ss)' not in _records(route)[0]
    assert {'Richttijd (min)', 'Richttijd (m:ss)'}.isdisjoint(cell.value for sheet in book for row in sheet for cell in row)
    rule, = list(route.conditional_formatting)[0].rules
    assert rule.dataBar.cfvo[-1].val == pytest.approx(40 / 86400)


def test_clock_is_a_single_total_for_each_visible_meeting_and_has_no_target_in_live_mode(download):
    book = download()
    route = _records(book['Stations en stappen'])
    assert _seconds(route, 'Presentatietijd (m:ss)') == [40, 15, 25]
    assert _seconds(route, 'Mediane actieve tijd (m:ss)') == [67, 67, None]
    assert any(row[3] == timedelta(seconds=40) for row in book.active.values)
    assert [r['Bijeenkomsten met tijdmeting'] for r in route] == [1, 1, 1]
    labels = [r[0] for r in book.active.values]
    assert labels.index('Recente bijeenkomsten') < labels.index('Bereik per stap')
    live = download('?kind=live')
    comparison = _records(live['Stations en stappen'])
    assert _seconds(comparison, 'Presentatietijd (m:ss)') == [40, 15, 25]
    assert {'Richttijd (m:ss)', 'Verschil (m:ss)', 'Mediane actieve tijd (m:ss)'}.isdisjoint(comparison[0])
    for sheet, expected in [('Stations', [40]), ('Stappen', [15, 25])]:
        rows = _records(live[sheet])
        assert [row['Presentatietijd (s)'] for row in rows] == expected
        assert {'Richttijd (min)', 'Verschil (s)', 'Mediane actieve tijd (s)'}.isdisjoint(rows[0])
    german = download('?kind=live', language='de')
    assert 'Treffen' in german.sheetnames
    assert _seconds(_records(german['Stationen und Schritte']), 'Präsentationszeit (m:ss)') == [40, 15, 25]
    assert 'Presentatietijd (m:ss)' not in _records(download('?meeting=live-20261202-abc234')['Stations en stappen'])[0]
