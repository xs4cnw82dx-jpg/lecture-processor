"""A closing editor page gives back only the turn it held."""
from tests.support.elearning_studio import LIBRARY, who


AUTHOR = who('studio-owner')


def course_payload(title, language='nl', start_title=''):
    return {
        'title': title, 'defaultLanguage': language, 'enabledLanguages': ['nl', 'de'],
        'startPage': {'title': {language: start_title}},
        'modules': [{'id': 'mod_a', 'title': {language: 'Station A'}, 'domain': 'bio', 'estimatedMinutes': 5,
                     'visibleToLearners': True, 'steps': [{'id': 's1', 'title': {language: 'Stap'}, 'blocks': []}]}],
    }


def test_a_closing_page_gives_back_only_the_turn_it_held(course_host):
    client, store = course_host.client, course_host.store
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
