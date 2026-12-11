"""A request whose body cannot be used is the sender's mistake, never a storage outage."""
import logging

from google.api_core.exceptions import ServiceUnavailable
import pytest

from lecture_processor.blueprints.elearning import UNAVAILABLE_MESSAGE
from tests.test_academy_server_audit import ADMIN, LIBRARY, academy as academy_fixture, make_course
from tests.test_elearning_api import _create_sample, auth_headers, setup as setup_fixture

academy = academy_fixture
setup = setup_fixture

# Deeper than Python's JSON reader follows with a server's usual stack, and within the size a learner may send.
NESTED = '[' * 250_000 + ']' * 250_000


@pytest.fixture()
def reader_overflows(monkeypatch):
    """Make the depth at which the reader gives up the same on every machine, whatever its stack size."""
    def deep_bodies_overflow(app):
        read = app.json.loads

        def loads(text, **options):
            if text[:3] in ('[[[', b'[[['):
                raise RecursionError('maximum recursion depth exceeded while decoding a JSON array')
            return read(text, **options)
        monkeypatch.setattr(app.json, 'loads', loads)
    return deep_bodies_overflow


@pytest.mark.parametrize('body', ['"x"', '1', '[1]', '{}', 'null', '{"archived": "yes"}'])
def test_archiving_and_the_kind_of_course_refuse_a_body_without_a_valid_setting(academy, body):
    client = academy.client
    course = make_course(client)
    for route in ('archive', 'kind'):
        response = client.post(f"/api/academy/courses/{course['id']}/{route}", data=body, headers=ADMIN,
                               content_type='application/json')
        assert response.status_code == 400 and response.json == {'error': 'Choose a valid setting.'}
    assert client.post(f"/api/academy/courses/{course['id']}/archive", headers=ADMIN, json={'archived': True}).json == {'archived': True}
    assert client.post(f"/api/academy/courses/{course['id']}/kind", headers=ADMIN,
                       json={'deliveryMode': 'presentation'}).json == {'deliveryMode': 'presentation'}


def test_a_body_nested_too_deep_is_a_wrong_request_and_not_an_outage(academy, caplog, reader_overflows):
    client = academy.client
    reader_overflows(client.application)
    course = make_course(client, enabled=True, collectResponses=True)
    eid, token = course['id'], course['share']['token']
    expected = [
        ('POST', f'/api/elearning/public/{token}/responses', {}, 'Expected a JSON object body.'),
        ('PUT', f'{LIBRARY}/{eid}', ADMIN, 'Expected a JSON object body.'),
        ('POST', f'{LIBRARY}/{eid}/meetings/erase', ADMIN, 'Expected a JSON object body.'),
        ('POST', '/api/academy/drawings', ADMIN, 'Expected a JSON object body.'),
        ('POST', f'/api/academy/courses/{eid}/title', ADMIN, 'Geef een geldige titel op.'),
        ('POST', f'/api/academy/courses/{eid}/archive', ADMIN, 'Choose a valid setting.'),
        ('PUT', '/api/academy/preferences', ADMIN, 'Unsupported language'),
    ]
    with caplog.at_level(logging.WARNING):
        for method, path, headers, message in expected:
            response = client.open(path, method=method, data=NESTED, headers=headers, content_type='application/json')
            assert (response.status_code, response.json) == (400, {'error': message}), path
    assert not [record for record in caplog.records if 'unavailable' in record.getMessage()]


@pytest.mark.parametrize('error, status', [(RuntimeError('database unavailable'), 503), (ServiceUnavailable('Try again.'), 503),
                                           (RecursionError('maximum recursion depth exceeded'), 500),
                                           (NotImplementedError('missing'), 500)])
def test_only_a_storage_outage_asks_to_try_again(academy, monkeypatch, caplog, error, status):
    client, store = academy.client, academy.store
    course = make_course(client)

    def broken(*_args, **_kwargs):
        raise error
    monkeypatch.setattr(store, 'list', broken)
    with caplog.at_level(logging.WARNING):
        for path in (f"{LIBRARY}/{course['id']}/responses", '/api/academy/overview',
                     f"{LIBRARY}/{course['id']}/outline-results"):
            response = client.get(path, headers=ADMIN)
            assert response.status_code == status, path
            assert (response.json['error'] == UNAVAILABLE_MESSAGE) is (status == 503), path
    # Both are logged with their reason; a fault as an error, an outage as a warning.
    levels = {record.levelno for record in caplog.records if record.exc_info and record.exc_info[1] is error}
    assert levels == {logging.WARNING if status == 503 else logging.ERROR}


def test_lecture_processor_courses_answer_a_body_nested_too_deep_the_same_way(setup, reader_overflows):
    client, _db = setup
    reader_overflows(client.application)
    course = _create_sample(client)
    public = f"/api/elearning/public/{course['share']['token']}/responses"
    for method, path, headers in (('POST', public, {}), ('PUT', f"/api/elearning/expeditions/{course['id']}", auth_headers())):
        response = client.open(path, method=method, data=NESTED, headers=headers, content_type='application/json')
        assert response.status_code == 400 and response.json == {'error': 'Expected a JSON object body.'}
