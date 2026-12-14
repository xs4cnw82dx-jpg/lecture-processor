"""Read the actual Academy download as an author would, with synthetic response rows."""
import io

from openpyxl import load_workbook
import pytest

from tests.test_academy_server_audit import ADMIN, LIBRARY, academy as academy_fixture, store_edit, who
from tests.test_academy_statistics_and_data import _mixed_course, _row

academy = academy_fixture
MEETING = 'live-20261202-abc234'


def _download(client, eid, query=''):
    response = client.get(f'{LIBRARY}/{eid}/responses/export.xlsx' + query, headers=ADMIN)
    assert response.status_code == 200, response.json
    return load_workbook(io.BytesIO(response.data))


def _records(sheet):
    headings, *rows = sheet.values
    return [dict(zip(headings, row)) for row in rows]


@pytest.fixture
def results(academy):
    client, store = academy.client, academy.store
    eid = _mixed_course(client)['id']

    def setup(course):
        course['deliveryMode'] = 'hybrid'
        course['share']['groups'] = [{'slug': 'alpha', 'name': 'Afdeling A'}, {'slug': 'beta', 'name': 'Afdeling B'}]
        course['modules'][0]['steps'][0]['blocks'].append({
            'id': 'pf', 'type': 'profile_form', 'data': {'questions': [{'id': 'q', 'label': {'nl': 'Werk?'}}],
            'options': [{'id': 'yes', 'question': 'q', 'label': {'nl': 'Ja'}}]}})
    store_edit(store, eid, setup)
    _row(store, eid, 'lrn_abc', cohort='alpha', completed=True, visitedStepIds=['s1', 's2', 's3'],
         answers={'mf': 'myth', 'pf': {'q': ['yes']}}, stepSeconds={'s1': 40, 's2': 80, 's3': 1}, activeTimeDisclosure=1)
    _row(store, eid, 'lrn_efg', cohort='alpha', visitedStepIds=['s1'], stepSeconds={'s1': 20}, activeTimeDisclosure=1)
    _row(store, eid, 'lrn_unknown', cohort='alpha', visitedStepIds=['s1'], stepSeconds={'s1': 404})
    _row(store, eid, 'lrn_ijk', cohort='alpha', visitedStepIds=['s1'], answers={'mf': 'fact'}, meeting=MEETING,
         activeTimeDisclosure=1, stepSeconds={'s1': 833})
    _row(store, eid, 'lrn_lmn', cohort='beta', visitedStepIds=['s1'], stepSeconds={'s1': 605}, activeTimeDisclosure=1)
    return client, eid


def test_visible_journey_uses_only_selected_permitted_time_and_distinguishes_answers_from_visits(results):
    client, eid = results
    book = _download(client, eid, '?cohort=alpha')
    card = {row[0]: row[1] for row in book['Grafieken & Overzicht'].values}
    assert card['Totaal deelnemers'] == 4 and card['Voltooiingspercentage'] == 0.333
    assert 'Afdeling B' not in card
    steps = _records(book['Stappen'])
    assert [r['Stap'] for r in steps] == ['Vraag', 'Uitleg', 'Plan']
    first = steps[0]
    assert (first['Bereikt'], first['Zelfstandig'], first['Live'], first['Gestopt']) == (4, 3, 1, 2)
    assert (first['Met tijd'], first['Mediaan (s)'], first['Totaal (s)']) == (2, 30, 60)
    assert (first['Beoordeeld'], first['Goed']) == (2, 1)
    stations = _records(book['Stations'])
    assert [(r['Station'], r['Mediaan (s)'], r['Totaal (s)']) for r in stations] == [('Begin', 70, 140), ('Einde', 1, 1)]
    journey = _records(book['Route per deelnemer'])
    assert sorted(r['Actieve tijd (s)'] for r in journey if r['Actieve tijd (s)']) == [20, 121]
    assert sum(r['Actieve tijd (s)'] is None for r in journey) == 2
    timed = next(r for r in journey if r['Actieve tijd (s)'] == 121)
    assert (timed['1. Begin (s)'], timed['1.1 Vraag (s)'], timed['1.2 Uitleg (s)'], timed['2.1 Plan (s)']) == (120, 40, 80, 1)
    assert all('lrn_' not in str(c.value) for sheet in book for row in sheet for c in row)


@pytest.mark.parametrize('param', ['meeting', 'cohort'])
def test_live_selection_uses_local_meeting_numbers_and_no_completion_or_duration(results, param):
    client, eid = results
    book = _download(client, eid, f'?{param}={MEETING}')
    session, = _records(book['Bijeenkomsten'])
    assert session['Bijeenkomst nr.'] == session['Deelnemers'] == session['Met antwoord'] == 1
    assert session['Groep'] == 'Afdeling A'
    assert _records(book['Technisch'])[0]['active_seconds'] is None
    assert all(MEETING not in str(c.value) for sheet in book for row in sheet for c in row)
    card = {row[0]: row[1] for row in book['Grafieken & Overzicht'].values}
    assert 'Voltooiingspercentage' not in card and 'Mediane actieve tijd (min)' not in card
    for name in ('Stappen', 'Stations'):
        assert {'Gestopt', 'Met tijd', 'Mediaan (s)'}.isdisjoint(_records(book[name])[0])


def test_summary_uses_author_locale_and_only_selected_groups_and_background_answer(results):
    client, eid = results
    client.set_cookie('xped-language', 'de')
    book = _download(client, eid, '?answer=pf:q:yes&kind=self')
    assert {'Schritte', 'Stationen', 'Je Person'} <= set(book.sheetnames)
    assert 'Sitzungen' not in book.sheetnames
    text = ' '.join(str(c.value) for row in book['Diagramme & Übersicht'] for c in row)
    assert 'Werk?' in text and 'Ja' in text and 'Afdeling B' not in text and 'pf:q:yes' not in text
    assert len(_records(book['Je Person'])) == 1
    assert client.get(f'{LIBRARY}/{eid}/responses/export.xlsx', headers=who('other')).status_code == 403


def test_unmeasured_sessions_are_not_reported_as_zero_or_inferred_from_dates(academy):
    client, store = academy.client, academy.store
    eid = _mixed_course(client)['id']
    _row(store, eid, 'lrn_day_1', started_at=1767225600, visitedStepIds=['s1'], stepSeconds={'s1': 40})
    _row(store, eid, 'lrn_day_2', started_at=1768435200, visitedStepIds=['s1'], meeting=MEETING, completed=True)
    book = _download(client, eid)
    weeks = _records(book['Per week'])
    assert [(r['Zelfstandig'], r['Live'], r['Voltooid'], r['Voltooiing (%)']) for r in weeks] == [(1, 0, 0, 0), (0, 1, 0, None)]
    assert 'Mediaan (s)' not in _records(book['Stappen'])[0]
    assert 'Actieve tijd (s)' not in _records(book['Route per deelnemer'])[0]
    assert 'Bijeenkomsten' not in _download(client, eid, '?kind=self').sheetnames
