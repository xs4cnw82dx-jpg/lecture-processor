"""Download an Academy workbook after an actual presentation with two phones."""
import io

from openpyxl import load_workbook
import pytest

from lecture_processor.services import elearning_live
from tests.test_academy_live_meeting_answers import _live, _phone
from tests.test_academy_server_audit import ADMIN, LIBRARY, academy as academy_fixture, make_course
from tests.test_academy_statistics_and_data import _row

academy = academy_fixture


def _records(sheet):
    headings, *rows = sheet.values
    return [dict(zip(headings, values)) for values in rows]


@pytest.fixture
def download(academy, monkeypatch):
    elearning_live.reset_memory()
    client = academy.client
    course = make_course(client, enabled=True, collectResponses=True)
    clock = elearning_live._now()
    monkeypatch.setattr(elearning_live, '_now', lambda: clock)
    code = _live(client, course)
    for letter in 'ab':
        _, answer = _phone(client, code, 'lrn_' + letter * 32)
        assert answer('mf1', 'myth').json['stored']

    def advance(seconds, **change):
        nonlocal clock
        clock += seconds
        response = client.patch(f'/api/elearning/live-sessions/{code}', headers=ADMIN, json=change)
        assert response.status_code == 200

    advance(12, currentSlideIndex=2)
    advance(20, timer='pause')
    advance(180, timer='start')
    advance(5, currentSlideIndex=1)
    advance(3, status='ended')
    _row(academy.store, course['id'], 'lrn_self', visitedStepIds=['s1'],
         stepSeconds={'s1': 67}, activeTimeDisclosure=1)
    _row(academy.store, course['id'], 'lrn_earlier', meeting='live-20261202-abc234', visitedStepIds=['s1'])

    def get(query='', language='nl'):
        client.set_cookie('xped-language', language)
        response = client.get(f"{LIBRARY}/{course['id']}/responses/export.xlsx" + query, headers=ADMIN)
        assert response.status_code == 200, response.json
        book = load_workbook(io.BytesIO(response.data))
        for sheet in book:
            for row in sheet.values:
                assert all(code.lower() not in str(value).lower() for value in row)
        return book

    yield get
    elearning_live.reset_memory()


def test_revisits_are_added_once_per_meeting_and_pause_does_not_count(download):
    book = download()
    meetings = _records(book['Bijeenkomsten'])
    timed, = [r for r in meetings if r['Presentatietijd (s)'] is not None]
    assert len(meetings) == 2 and timed['Deelnemers'] == 2 and timed['Presentatietijd (s)'] == 40
    live = _records(book['Presentatietijd'])
    assert len(live) == 1
    assert live[0]['Bijeenkomst nr.'] == timed['Bijeenkomst nr.']
    assert (live[0]['1. Station A (s)'], live[0]['1.1 Vraag (s)'], live[0]['1.2 Uitleg (s)']) == (40, 15, 25)
    station, = _records(book['Stations'])
    assert station['Totaal (s)'] == 67 and station['Presentatietijd (s)'] == 40
    assert [r['Presentatietijd (s)'] for r in _records(book['Stappen'])] == [15, 25]


def test_export_scopes_the_clock_to_selected_meetings_and_language(download):
    for query in ('?kind=self', '?meeting=live-20261202-abc234'):
        book = download(query)
        assert 'Presentatietijd' not in book.sheetnames
        assert 'Presentatietijd (s)' not in _records(book['Stations'])[0]
    live = download('?kind=live', 'de')
    row, = _records(live['Präsentationszeit'])
    assert row['Präsentationszeit (s)'] == 40
    assert all('lrn_self' not in str(c.value) for sheet in live for row in sheet for c in row)
