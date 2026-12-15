"""Read the actual Academy download as an author would, with synthetic response rows."""
import io

from openpyxl import load_workbook
import pytest

from lecture_processor.services import elearning_live
from tests.test_academy_live_meeting_answers import _live, _phone
from tests.test_academy_server_audit import ADMIN, LIBRARY, academy as academy_fixture, store_edit, submit, who
from tests.test_academy_statistics_and_data import _mixed_course, _report, _row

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
    assert 'Voltooiingspercentage' not in card and 'Mediane actieve tijd (m:ss)' not in card
    for name in ('Stappen', 'Stations'):
        assert {'Gestopt', 'Met tijd', 'Mediaan (s)'}.isdisjoint(_records(book[name])[0])


def test_same_hour_meetings_follow_the_results_list_in_report_and_workbook(academy):
    client, store = academy.client, academy.store
    eid = _mixed_course(client)['id']
    stamp = 1797332400
    first, second = 'live-20261215-abc234', 'live-20261215-xyz567'
    for i, meeting in enumerate((second, first, first)):
        _row(store, eid, f'lrn_same_hour_{i}', meeting=meeting, started_at=stamp, updated_at=stamp, visitedStepIds=['s1'])
    assert [item['id'] for item in _report(client, eid)['meetings']] == [first, second]
    book = _download(client, eid)
    meetings = _records(book['Bijeenkomsten'])
    assert [(row['Bijeenkomst nr.'], row['Deelnemers']) for row in meetings] == [(1, 2), (2, 1)]
    assert all('live-' not in str(c.value) for sheet in book for row in sheet for c in row)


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


def test_station_progress_counts_route_jumps_and_completion_once(academy):
    client = academy.client
    course = _mixed_course(client)
    eid, token = course['id'], course['share']['token']
    for name, visits, finished in (
        ('completed_jump', ['s1', 's3'], True),
        ('unfinished_jump', ['s1', 's3'], False),
        ('finished_early', ['s1'], True),
        ('still_in_first', ['s1', 's2'], False),
    ):
        assert submit(client, token, sessionId=name, visitedStepIds=visits, completed=finished).status_code == 200
    _row(academy.store, eid, 'lrn_live', meeting=MEETING, visitedStepIds=['s1'], answers={'mf': 'myth'})
    report = _report(client, eid)
    stations = _records(_download(client, eid)['Stations'])
    assert [(s['reached'], s['ownReached'], s['continued'], s['lost']) for s in report['stations']] == [
        (5, 4, 3, 1), (2, 2, 1, 1)]
    assert [(s['Doorgegaan'], s['Gestopt'], s['Gestopt (%)']) for s in stations] == [
        (3, 1, 0.25), (1, 1, 0.5)]


def test_clearing_last_balance_item_keeps_attendance_without_an_answer(academy, request):
    elearning_live.reset_memory()
    request.addfinalizer(elearning_live.reset_memory)
    client = academy.client
    course = _mixed_course(client)
    eid = course['id']

    def add_balance(exp):
        exp['deliveryMode'] = 'hybrid'
        exp['modules'][0]['steps'][0]['blocks'].append({
            'id': 'scale', 'type': 'balance_scale', 'data': {'title': {'nl': 'Balans'}, 'factors': []}})

    store_edit(academy.store, eid, add_balance)
    _, answer = _phone(client, _live(client, course), 'lrn_' + 'x' * 32)
    assert answer('scale', {'_v': 2, '_custom': [{'label': 'Tijd', 'category': 'load', 'score': 3}]}).json['stored']
    assert _report(client, eid)['meetings'][0]['answered'] == 1
    assert answer('scale', {'_v': 2}).json['stored']
    report = _report(client, eid)
    book = _download(client, eid, '?kind=live')
    meeting, = _records(book['Bijeenkomsten'])
    person, = _records(book['Deelnemers'])
    balance = next(r for r in _records(book['Vraaganalyse']) if 'Balans' in r['Vraag'])
    assert report['meetings'][0]['participants'] == meeting['Deelnemers'] == 1
    assert report['meetings'][0]['answered'] == meeting['Met antwoord'] == balance['Beantwoord'] == 0
    assert report['summary']['answeredSessions'] == report['blockStats']['scale']['count'] == 0
    assert person['2. Balans: belasting'] is None and person['2. Balans: belastbaarheid'] is None


@pytest.mark.parametrize('query', ['?kind=live', f'?meeting={MEETING}', f'?cohort={MEETING}'])
def test_empty_hybrid_live_selection_has_no_self_paced_duration(academy, query):
    client = academy.client
    eid = _mixed_course(client)['id']
    store_edit(academy.store, eid, lambda course: course.update(deliveryMode='hybrid'))
    book = _download(client, eid, query)
    labels = {row[0] for row in book['Grafieken & Overzicht'].values}
    assert {'Mediane actieve tijd (m:ss)', 'Actieve tijd per station (min)'}.isdisjoint(labels)


@pytest.mark.parametrize('kind', ['mcq', 'image_choice'])
def test_choice_answers_keep_their_count_but_removed_options_are_not_graded(academy, kind):
    client, store = academy.client, academy.store
    eid = _mixed_course(client)['id']

    def add_choice(course):
        course['modules'][0]['steps'][0]['blocks'] = [{
            'id': 'choice', 'type': kind, 'settings': {'allowMultiple': True}, 'data': {
                'question': {'nl': 'Kies'}, 'graded': True,
                'options': [{'id': 'yes', 'label': {'nl': 'Ja'}, 'isCorrect': True},
                            {'id': 'no', 'label': {'nl': 'Nee'}}]}}]

    store_edit(store, eid, add_choice)
    for n, value in enumerate((['yes'], ['no'], ['yes', 'removed'], 'removed')):
        _row(store, eid, f'choice_{n}', answers={'choice': value}, visitedStepIds=['s1'])
    report = _report(client, eid)
    stats = report['blockStats']['choice']
    assert (stats['count'], stats['gradedAnswers'], stats['correctAnswers']) == (4, 2, 1)
    first = _records(_download(client, eid)['Stappen'])[0]
    assert (first['Beoordeeld'], first['Goed'], first['Goed (%)']) == (2, 1, .5)


def test_repeated_old_step_id_keeps_time_with_first_step_and_all_questions(academy):
    client, store = academy.client, academy.store
    eid = _mixed_course(client)['id']

    def repeat_id(course):
        duplicate = course['modules'][0]['steps'][1]
        duplicate['id'] = 's1'
        # An earlier hidden station with the same ID cannot take the visible step's time.
        course['modules'][1]['steps'][0]['id'] = 's3'
        duplicate['blocks'] = [{'id': 'rate', 'type': 'scale', 'data': {'question': {'nl': 'Geef een cijfer'}}}]

    store_edit(store, eid, repeat_id)
    _row(store, eid, 'lrn_time', completed=True, answers={'mf': 'myth', 'rate': 0}, visitedStepIds=['s1', 's3'],
         activeTimeDisclosure=1, stepSeconds={'s1': 9, 's3': 12})
    report = _report(client, eid)
    book = _download(client, eid)
    journey, = _records(book['Route per deelnemer'])
    technical, = _records(book['Technisch'])
    assert [s['activeSecondsTotal'] for s in report['stations']] == [9, 12]
    assert [s['stepId'] for s in report['funnel']] == ['s1', 's3']
    assert [s['Totaal (s)'] for s in _records(book['Stations'])] == [9, 12]
    assert (journey['1.1 Vraag (s)'], journey['2.1 Plan (s)'], journey['Actieve tijd (s)']) == (9, 12, 21)
    assert (technical['station_seconds_mod_a'], technical['seconds_s3'], technical['active_seconds']) == (9, 12, 21)
    assert technical['station_seconds_mod_b'] == 12 and technical['station_seconds_mod_hidden'] is None
    assert [cell.value for cell in book['Technisch'][1]].count('seconds_s1') == 1
    assert [r['Beantwoord'] for r in _records(book['Vraaganalyse'])][:2] == [1, 1]
