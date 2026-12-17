"""Author-only Miniplan 2.0 statistics use the same filtered answers as downloads."""
from tests.support.academy_analytics import academy_studio as academy_studio_fixture
from tests.test_elearning_api import auth_headers
from tests.test_elearning_report_analytics import _live_rows


setup = academy_studio_fixture


def _course(client):
    data = {'planVersion': 2, 'followUpEnabled': True, 'suggestions': [
        {'id': 'walk', 'label': {'nl': 'Wandelen'}}, {'id': 'sleep', 'label': {'nl': 'Slapen'}}],
        'followUps': [{'id': 'time', 'label': {'nl': 'Wanneer?'}},
                      {'id': 'route', 'actionId': 'walk', 'label': {'nl': 'Welke route?'}}]}
    response = client.post('/api/elearning/expeditions', headers=auth_headers('owner'), json={
        'title': 'Mijn plan', 'defaultLanguage': 'nl', 'enabledLanguages': ['nl', 'de'],
        'modules': [{'id': 'mod_1', 'title': {'nl': 'Station'}, 'domain': 'bio',
                     'steps': [{'id': 's1', 'title': {'nl': 'Stap'}, 'blocks': [
                         {'id': 'plan', 'type': 'mini_plan', 'data': data}]}]}]})
    assert response.status_code == 201
    return response.json['expedition']['id']


def test_plan_results_separate_choices_from_opted_in_writing_by_action_and_filter(setup):
    client, db = setup
    cid = _course(client)
    private = {'ids': ['walk'], 'custom': ['Private action'], 'details': [
        {'actionId': 'walk', 'questionId': 'time', 'text': 'Private timing'}]}
    shared = {'ids': ['sleep', 'walk', 'walk'], 'shareDetails': True, 'custom': ['Tuinieren'], 'details': [
        {'actionId': 'walk', 'questionId': 'time', 'text': 'Na het eten'},
        {'actionId': 'walk', 'questionId': 'route', 'text': 'Door het park'},
        {'actionId': 'sleep', 'questionId': 'route', 'text': 'Private unrelated question'},
        {'actionId': 'own:0', 'questionId': 'time', 'text': 'Zaterdag'},
        {'actionId': 'sleep', 'questionId': 'time', 'text': 'Om tien uur'}]}
    _live_rows(db, cid, {'cohort': 'a', 'answers': {'plan': private}},
               {'cohort': 'a', 'answers': {'plan': dict(private, shareDetails='true')}},
               {'cohort': 'b', 'meeting': 'live-20261202-abc234', 'language': 'de', 'answers': {'plan': shared}},
               {'cohort': 'a', 'answers': {'plan': {'ids': [], 'custom': ['Private only']}}})
    url = f'/api/elearning/expeditions/{cid}/responses'

    def report(query=''):
        response = client.get(url + query, headers=auth_headers('owner'))
        assert response.status_code == 200 and b'Private' not in response.data
        return response.json['blockStats']['plan']

    result = report()
    assert result['count'] == 3 and result['counts'] == {'sleep': 1, 'walk': 3}
    assert report('?kind=self&cohort=a')['sharedActions'] == []
    assert report('?language=nl')['counts'] == {'walk': 2}
    filters = '?kind=live&cohort=b&language=de&meeting=live-20261202-abc234'
    live = report(filters)
    summary = client.get(url + filters, headers=auth_headers('owner')).json['cohortSummary']
    assert [(group['slug'], group['sessions']) for group in summary] == [('b', 1)]
    assert live['count'] == 1 and live['counts'] == {'sleep': 1, 'walk': 1}
    assert live['sharedActions'] == result['sharedActions'] == [
        {'actionId': 'sleep', 'custom': '', 'details': [{'questionId': 'time', 'text': 'Om tien uur'}]},
        {'actionId': 'walk', 'custom': '', 'details': [{'questionId': 'time', 'text': 'Na het eten'},
                                                      {'questionId': 'route', 'text': 'Door het park'}]},
        {'actionId': 'own:0', 'custom': 'Tuinieren', 'details': [{'questionId': 'time', 'text': 'Zaterdag'}]}]
    assert client.get(url).status_code in (401, 403)


def test_examples_are_bounded_without_truncating_the_totals(setup):
    client, db = setup
    cid = _course(client)
    answers = {'plan': {'ids': ['walk'], 'custom': ['Extra actie'], 'shareDetails': True}}
    _live_rows(db, cid, *[{'answers': answers} for _ in range(52)])
    result = client.get(f'/api/elearning/expeditions/{cid}/responses', headers=auth_headers('owner')).json['blockStats']['plan']
    assert result['count'] == result['counts']['walk'] == result['sharedActionCount'] == 52
    assert len(result['sharedActions']) == 50
