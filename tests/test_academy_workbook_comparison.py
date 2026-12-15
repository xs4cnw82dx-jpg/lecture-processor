"""Compare the overview and expandable route in downloaded Academy workbooks."""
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
    assert [row['Richttijd (min)'] for row in rows] == [5, 1, None, 5, 2]
    assert [row['Mediane actieve tijd (s)'] for row in rows] == [340, 40, 300, 120, 120]
    assert [row['Verschil (s)'] for row in rows] == [40, -20, None, -180, 0]
    assert [row['Verschil (s)'] for row in _records(book['Stappen'])] == [-20, None, 0]
    assert [row['Verschil (s)'] for row in _records(book['Stations'])] == [40, -180]
    assert 'Presentatietijd (s)' not in rows[0]
    assert 'Zuid' not in [cell.value for row in book.active for cell in row]
    untimed_step = _records(independent('?cohort=south')['Stations en stappen'])[-1]
    assert untimed_step['Richttijd (min)'] == 2 and untimed_step['Verschil (s)'] is None


def test_overview_starts_with_selected_groups_and_links_to_comparison(independent):
    book = independent(language='de')
    overview = book.active
    labels = [r[0] for r in overview.values]
    assert labels.index('Noord') < labels.index('Vraag') and labels.index('Zuid') < labels.index('Vraag')
    assert any(c.hyperlink and c.hyperlink.location == "'Stationen und Schritte'!A1"
               for row in overview for c in row)
    rows = _records(book['Stationen und Schritte'])
    assert rows[1]['Abweichung (s)'] == -30
    assert rows[1]['Mediane aktive Zeit (s)'] == 30
    assert 'Präsentationszeit (s)' not in rows[0]


def test_clock_is_a_single_total_for_each_visible_meeting_and_has_no_target_in_live_mode(download):
    book = download()
    route = _records(book['Stations en stappen'])
    assert [r['Presentatietijd (s)'] for r in route] == [40, 15, 25]
    assert [r['Mediane actieve tijd (s)'] for r in route] == [67, 67, None]
    assert [r['Bijeenkomsten met tijdmeting'] for r in route] == [1, 1, 1]
    labels = [r[0] for r in book.active.values]
    assert labels.index('Recente bijeenkomsten') < labels.index('Bereik per stap')
    live = download('?kind=live')
    for sheet, expected in [('Stations en stappen', [40, 15, 25]), ('Stations', [40]), ('Stappen', [15, 25])]:
        rows = _records(live[sheet])
        assert [row['Presentatietijd (s)'] for row in rows] == expected
        assert {'Richttijd (min)', 'Verschil (s)', 'Mediane actieve tijd (s)'}.isdisjoint(rows[0])
    german = download('?kind=live', language='de')
    assert 'Treffen' in german.sheetnames
    assert [r['Präsentationszeit (s)'] for r in _records(german['Stationen und Schritte'])] == [40, 15, 25]
    assert 'Presentatietijd (s)' not in _records(download('?meeting=live-20261202-abc234')['Stations en stappen'])[0]
