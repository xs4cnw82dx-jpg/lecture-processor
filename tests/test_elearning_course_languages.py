"""Translation sheets and older picture questions keep their languages apart."""
from tests.support.elearning_studio import ADMIN, LIBRARY


STEP_TITLE = 'mod.station.stp.first.title'
TITLES = {'nl': 'Lees verder', 'de': 'Weiterlesen'}


def _publish(client, *, source='nl', title=TITLES, start=None, steps=None, modules=None):
    station = {'id': 'station', 'title': {'nl': 'Een', 'de': 'Eins'},
               'steps': steps or [{'id': 'first', 'title': title, 'blocks': []}]}
    payload = {
        'title': 'Route', 'defaultLanguage': source, 'enabledLanguages': ['nl', 'de'], 'deliveryMode': 'hybrid',
        'startPage': start or {}, 'modules': modules or [station],
    }
    created = client.post(LIBRARY, json=payload, headers=ADMIN)
    assert created.status_code == 201, created.json
    eid = created.json['expedition']['id']
    shared = client.post(f'{LIBRARY}/{eid}/sharing', headers=ADMIN, json={'action': 'update_public', 'enabled': True})
    assert shared.status_code == 200, shared.json
    return eid, '/api/elearning/public/' + shared.json['share']['token']


def test_the_german_reference_column_cannot_be_imported_as_the_target(course_host):
    client = course_host.client
    eid, _ = _publish(client, source='de', title={'de': TITLES['de']})
    endpoint = f'{LIBRARY}/{eid}/translations'
    sheet = client.get(endpoint + '/export.csv?target=nl', headers=ADMIN).data.decode('utf-8-sig')
    assert client.post(endpoint + '/import?target=de', headers=ADMIN, json={'csv': sheet}).status_code == 400


def test_translating_text_leaves_older_picture_structure_intact(course_host):
    client = course_host.client
    pictures = [{'id': 'first', 'title': {'nl': TITLES['nl']}, 'blocks': [
        {'id': 'question', 'type': 'image_choice', 'data': {'options': [{'id': 'blue', 'label': {'nl': 'Blauw'}}]}},
        {'id': 'repeat', 'type': 'image_choice', 'data': {'checkupOf': 'question'}},
    ]}]
    eid, _ = _publish(client, steps=pictures)
    path = f'elearning_expeditions/{eid}'
    course = course_host.store.get(path)
    blocks = course['modules'][0]['steps'][0]['blocks']
    del blocks[0]['data']['checkupOf'], blocks[1]['settings']
    course_host.store.put(path, course)
    saved = client.post(f'{LIBRARY}/{eid}/translations', headers=ADMIN,
                        json={'targetLanguage': 'de', 'textUpdates': {STEP_TITLE: TITLES['de']}})
    assert saved.status_code == 200
    assert course_host.store.get(path)['modules'][0]['steps'][0]['blocks'] == blocks
