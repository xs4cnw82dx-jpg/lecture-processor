"""The editor's course name and editing turn, as the Academy's API keeps them."""
import time

import pytest

from lecture_processor import academy as academy_app
from lecture_processor.services import elearning_service as service
from scripts.academy_preview import academy_preview
from tests.support.strict_transactions import StrictTransactionStore

LIBRARY = '/api/elearning/expeditions'


def who(uid, session='tab-1'):
    return {'Authorization': 'Bearer ' + uid, 'X-Elearning-Session': session}


AUTHOR = who('studio-owner')


@pytest.fixture()
def academy(tmp_path, monkeypatch):
    with academy_preview(tmp_path / 'synthetic-academy.json') as app:
        store = StrictTransactionStore()
        monkeypatch.setattr(service, '_store', lambda _runtime: store)

        def verify(token, **_options):
            return {'uid': token, 'email': token + '@example.test', 'email_verified': True, 'auth_time': time.time()}

        monkeypatch.setattr(academy_app.auth, 'verify_id_token', verify)
        yield app.test_client(), store


def course_payload(title, language='nl', start_title=''):
    return {
        'title': title, 'defaultLanguage': language, 'enabledLanguages': ['nl', 'de'],
        'startPage': {'title': {language: start_title}},
        'modules': [{'id': 'mod_a', 'title': {language: 'Station A'}, 'domain': 'bio', 'estimatedMinutes': 5,
                     'visibleToLearners': True, 'steps': [{'id': 's1', 'title': {language: 'Stap'}, 'blocks': []}]}],
    }


def save(client, course, **changes):
    lease = client.post(f"{LIBRARY}/{course['id']}/lease", headers=AUTHOR, json={'action': 'acquire'}).json
    body = {**course, **changes, 'lease_token': lease['lease_token'], 'base_revision': course['revision']}
    return client.put(f"{LIBRARY}/{course['id']}", headers=AUTHOR, json=body)


def test_a_save_without_a_name_keeps_the_name_the_course_had(academy):
    client, _ = academy
    course = client.post(LIBRARY, headers=AUTHOR, json=course_payload('Pijn begrijpen')).json['expedition']
    for empty in ('', '   ', {'nl': '', 'de': ''}):
        saved = save(client, course, title=empty)
        assert saved.status_code == 200, saved.json
        course = saved.json['expedition']
        assert course['title'] == 'Pijn begrijpen'
        assert course['localizedTitle']['nl'] == 'Pijn begrijpen'


@pytest.mark.parametrize('language, start_title, expected', [
    ('nl', 'Welkom bij pijn', 'Welkom bij pijn'),
    ('nl', '', 'Expeditie zonder titel'),
    ('de', '', 'Unbenannte Expedition'),
])
def test_a_new_course_without_a_name_is_named_in_its_own_language(academy, language, start_title, expected):
    client, _ = academy
    created = client.post(LIBRARY, headers=AUTHOR, json=course_payload('', language, start_title))
    assert created.status_code == 201, created.json
    assert created.json['expedition']['title'] == expected


def test_a_closing_page_gives_back_only_the_turn_it_held(academy):
    client, store = academy
    course = client.post(LIBRARY, headers=AUTHOR, json=course_payload('Pijn begrijpen')).json['expedition']
    lease = f"{LIBRARY}/{course['id']}/lease"
    path = 'elearning_expeditions/' + course['id']
    first = client.post(lease, headers=AUTHOR, json={'action': 'acquire'}).json
    # The same tab took the turn again since: the earlier page's turn is not this one.
    second = client.post(lease, headers=AUTHOR, json={'action': 'acquire'}).json
    assert first['lease_token'] != second['lease_token']
    stale = client.post(lease, headers=AUTHOR, json={'action': 'release', 'lease_token': first['lease_token']})
    assert stale.status_code == 200
    assert store.get(path)['lease']['user_id'] == 'studio-owner'
    # Another tab cannot give back this tab's turn, even with its token.
    other = client.post(lease, headers=who('studio-owner', 'tab-2'), json={'action': 'release', 'lease_token': second['lease_token']})
    assert other.status_code == 200
    assert store.get(path)['lease']['session'] == 'tab-1'
    released = client.post(lease, headers=AUTHOR, json={'action': 'release', 'lease_token': second['lease_token']})
    assert released.json['released'] is True
    assert store.get(path)['lease'] == {}
    # Nobody has the turn now: the next tab opens the course without a question.
    assert client.post(lease, headers=who('studio-owner', 'tab-3'), json={'action': 'acquire'}).json['granted'] is True
