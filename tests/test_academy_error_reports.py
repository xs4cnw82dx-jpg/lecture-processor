"""Script errors that authors' browsers send from Studio pages: who may send them, how many, how large,
and what reaches the log."""
import json
import logging
import re
import time

import pytest

from lecture_processor import academy as academy_app
from lecture_processor.blueprints import academy_error_reports as reports
from tests.test_academy_server_audit import ADMIN, academy as academy_fixture, make_course, who

academy = academy_fixture
URL = '/api/academy/error-reports'
SCHOOL = {'X-Forwarded-For': '198.51.100.20'}
ELSEWHERE = {'X-Forwarded-For': '203.0.113.9'}
REPORT = {
    'message': "TypeError: Cannot read properties of undefined (reading 'title')",
    'file': 'elearning-builder.min.js', 'line': 1, 'column': 48213,
    'stack': ['renderOutline elearning-builder.min.js:1:48213', 'academy-shell.min.js:1:900'],
    'route': 'academy.builder', 'language': 'de', 'version': 'abc123def456',
}


@pytest.fixture()
def log(caplog):
    caplog.set_level(logging.WARNING, logger=reports.logger.name)
    return lambda: [record.getMessage() for record in caplog.records if record.name == reports.logger.name]


def test_an_author_report_reaches_the_log_with_only_its_allowed_fields(academy, log):
    extra = {'courseTitle': 'Pijn begrijpen', 'email': 'jan@example.test', 'participantId': 'lrn_0123456789abcdef',
             'url': 'https://xped.academy/vertalen/geheim-token-42', 'answers': ['Wandelen']}
    response = academy.client.post(URL, json={**REPORT, **extra}, headers={**ADMIN, **SCHOOL})
    assert response.status_code == 204
    assert log() == [
        'A Studio page reported a script error: route=academy.builder version=abc123def456 language=de '
        'file=elearning-builder.min.js line=1 column=48213 '
        '''message="TypeError: Cannot read properties of undefined (reading 'title')" '''
        'stack=renderOutline elearning-builder.min.js:1:48213 | academy-shell.min.js:1:900'
    ]


def test_links_addresses_typed_values_and_identifiers_never_reach_the_log(academy, log):
    message = ('Load failed at https://xped.academy/vertalen/geheim-token-42?lang=de for jan@example.test '
               'in /start/abcDEF123456 with "Mijn eigen antwoord" and exp_i7uN8jMz08\nsecond line')
    assert academy.client.post(URL, json={**REPORT, 'message': message}, headers=ADMIN).status_code == 204
    [line] = log()
    assert 'message="Load failed at [url] for [email] in [path] with \\"…\\" and [id] second line"' in line
    for secret in ('geheim', 'jan@', 'abcDEF', 'Mijn eigen', 'i7uN8', '\n'):
        assert secret not in line


@pytest.mark.parametrize('message, cleaned', [
    # A course title in quotes and a capitalised name go, in every kind of quotes.
    ("Cannot open 'Pijn begrijpen' for 'Jan'", "Cannot open '…' for '…'"),
    ('Missing "Waarom voelen mensen pijn?" and `Mijn plan`', 'Missing "…" and `…`'),
    ("No step 'Stap2' or 'pijn begrijpen'", "No step '…' or '…'"),
    # The name of a property or variable says where it broke and stays.
    ("TypeError: Cannot read properties of undefined (reading 'title')",
     "TypeError: Cannot read properties of undefined (reading 'title')"),
    ("Failed to execute 'querySelector' on '_root$Node'", "Failed to execute 'querySelector' on '_root$Node'"),
    # What JSON.parse was given, in the words of Chromium, older Chromium and Safari.
    ('SyntaxError: Unexpected token \'a\', "abc def" is not valid JSON', 'SyntaxError: Unexpected token \'…\', "…" is not valid JSON'),
    ('SyntaxError: Unexpected token \'<\', "<!DOCTYPE "... is not valid JSON', 'SyntaxError: Unexpected token \'…\', "…" is not valid JSON'),
    ('SyntaxError: Unexpected token a in JSON at position 0', "SyntaxError: Unexpected token '…' in JSON at position 0"),
    ('SyntaxError: "jansen" is not valid JSON', 'SyntaxError: "…" is not valid JSON'),
    ('SyntaxError: JSON Parse error: Unexpected identifier "jansen"', "SyntaxError: JSON Parse error: Unexpected identifier '…'"),
])
def test_quoted_values_names_and_the_input_of_json_never_reach_the_log(academy, log, message, cleaned):
    assert academy.client.post(URL, json={**REPORT, 'message': message}, headers=ADMIN).status_code == 204
    [line] = log()
    assert 'message=' + json.dumps(cleaned, ensure_ascii=False) + ' stack=' in line


@pytest.mark.parametrize('field, value', [
    ('route', 'https://xped.academy/start/abc'), ('route', 'academy.not_a_page'), ('file', '/static/js/a.js?v=1'),
    ('file', 'https://elsewhere.example/a.js'), ('language', 'en'), ('version', 'v 1; drop'), ('line', -4),
    ('column', True), ('line', '12'), ('stack', 'academy-shell.min.js:1:2'),
])
def test_a_field_that_fails_its_check_is_left_out_and_the_rest_is_kept(academy, log, field, value):
    assert academy.client.post(URL, json={**REPORT, field: value}, headers=ADMIN).status_code == 204
    [line] = log()
    empty = {'line': 'line=0', 'column': 'column=0', 'stack': 'stack=-'}.get(field, field + '=-')
    assert empty in line
    assert 'message="TypeError' in line


def test_stack_lines_outside_the_studio_scripts_are_dropped_and_at_most_eight_are_kept(academy, log):
    stack = ['https://xped.academy/static/js/a.js:1:2', 'chrome-extension://abc/x.js:1:2', 'render <anonymous>:1:2'] \
        + [f'step{n} academy-shell.min.js:{n}:1' for n in range(1, 12)]
    assert academy.client.post(URL, json={**REPORT, 'stack': stack}, headers=ADMIN).status_code == 204
    [line] = log()
    assert line.endswith('stack=' + ' | '.join(f'step{n} academy-shell.min.js:{n}:1' for n in range(1, 9)))


def test_only_signed_in_authors_with_a_verified_address_can_report(academy, log, monkeypatch):
    assert academy.client.post(URL, json=REPORT).status_code == 401
    assert academy.client.post(URL, json=REPORT, headers={'Authorization': 'Bearer '}).status_code == 401
    monkeypatch.setattr(academy_app.auth, 'verify_id_token', lambda *_args, **_kw: {
        'uid': 'new-author', 'email': 'new@example.test', 'email_verified': False, 'auth_time': time.time()})
    assert academy.client.post(URL, json=REPORT, headers=who('new-author')).status_code == 403
    assert log() == []


@pytest.mark.parametrize('body', [None, [], {'message': ''}, {'message': 42}, {'file': 'a.js'}, {'message': '\n  \t'}])
def test_a_report_without_a_message_is_refused(academy, log, body):
    response = academy.client.post(URL, json=body, headers=ADMIN) if body is not None else \
        academy.client.post(URL, data='not json', content_type='application/json', headers=ADMIN)
    assert response.status_code == 400
    assert log() == []


def test_a_large_body_is_refused_before_the_sign_in_is_checked(academy, log, monkeypatch):
    checked = []
    original = academy.runtime.verify_firebase_token
    monkeypatch.setattr(academy.runtime, 'verify_firebase_token', lambda req: checked.append(1) or original(req))
    large = {**REPORT, 'message': 'x' * reports.MAX_BODY_BYTES}
    assert academy.client.post(URL, json=large, headers=ADMIN).status_code == 413
    assert academy.client.post(URL, json=large).status_code == 413
    assert checked == [] and log() == []
    # Just under the cap is fine.
    fits = {'message': 'x' * (reports.MAX_BODY_BYTES - 100)}
    assert academy.client.post(URL, json=fits, headers=ADMIN).status_code == 204


def test_each_author_has_a_limit_and_another_author_keeps_reporting(academy, log, monkeypatch):
    monkeypatch.setattr(reports, 'REPORTS_PER_AUTHOR', 3)
    for _ in range(3):
        assert academy.client.post(URL, json=REPORT, headers={**ADMIN, **SCHOOL}).status_code == 204
    refused = academy.client.post(URL, json=REPORT, headers={**ADMIN, **ELSEWHERE})
    assert refused.status_code == 429 and int(refused.headers['Retry-After']) >= 1
    assert academy.client.post(URL, json=REPORT, headers={**who('second-author'), **SCHOOL}).status_code == 204
    assert len(log()) == 4


def test_each_network_has_a_limit_also_for_requests_without_a_sign_in(academy, log, monkeypatch):
    monkeypatch.setattr(reports, 'REPORTS_PER_NETWORK', 3)
    assert academy.client.post(URL, json=REPORT, headers=SCHOOL).status_code == 401
    for author in ('first', 'second'):
        assert academy.client.post(URL, json=REPORT, headers={**who(author), **SCHOOL}).status_code == 204
    refused = academy.client.post(URL, json=REPORT, headers={**who('third'), **SCHOOL})
    assert refused.status_code == 429 and int(refused.headers['Retry-After']) >= 1
    assert academy.client.post(URL, json=REPORT, headers={**who('third'), **ELSEWHERE}).status_code == 204
    assert len(log()) == 3


def test_studio_pages_load_the_reporter_with_their_route_and_release(monkeypatch, tmp_path):
    from scripts.academy_preview import academy_preview
    monkeypatch.setenv('RENDER_GIT_COMMIT', '0123456789abcdef0123456789abcdef01234567')
    with academy_preview(tmp_path / 'synthetic-academy.json') as app:
        page = app.test_client().get('/expedities').get_data(as_text=True)
    assert 'academy-error-report' in page
    assert 'data-route="academy.library" data-version="0123456789ab"' in page


def test_learner_phone_and_presenter_pages_do_not_load_the_reporter(academy):
    client = academy.client
    course = make_course(client, enabled=True)
    code = client.post(f"/api/elearning/expeditions/{course['id']}/live-sessions", headers=ADMIN, json={}).json['session']['code']
    studio = client.get('/expedities/' + course['id'] + '/bewerken')
    assert studio.status_code == 200 and 'data-route="academy.builder"' in studio.get_data(as_text=True)
    for path in ('/start/' + course['share']['token'], '/doe-mee', '/doe-mee/' + code, '/doe-mee/privacy',
                 '/expedities/' + course['id'] + '/presenteren', '/expedities/' + course['id'] + '/presentator',
                 '/telefoonvoorbeeld/presentatie', '/telefoonvoorbeeld/zelf'):
        response = client.get(path)
        assert response.status_code == 200, path
        assert 'academy-error-report' not in response.get_data(as_text=True), path


@pytest.mark.parametrize('language, heading, start', [
    ('nl', 'Foutmeldingen in de Studio', 'Loopt er in de Studio of de editor iets mis in je browser'),
    ('de', 'Fehlermeldungen im Studio', 'Wenn im Studio oder im Editor in Ihrem Browser ein Fehler auftritt'),
])
def test_the_studio_privacy_page_says_what_an_error_report_holds(academy, language, heading, start):
    academy.client.set_cookie('xped-language', language)
    page = academy.client.get('/privacy')
    assert page.status_code == 200
    html = page.get_data(as_text=True)
    assert f'<h2>{heading}</h2>' in html
    assert re.search(r'<p>' + re.escape(start) + r'[^<]*</p>', html)
