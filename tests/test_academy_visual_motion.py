"""Animation timing is part of the drawing or figure, including in the shared presentation."""
from lecture_processor.domains.elearning import model
from tests.support.academy_analytics import academy_studio as academy_studio_fixture
from tests.test_elearning_api import _create_sample, auth_headers

academy_studio = academy_studio_fixture


def test_motion_round_trip_and_presentation(academy_studio):
    client, _ = academy_studio
    course = _create_sample(client)
    course['deliveryMode'] = 'presentation'
    timing = {'trigger': 'click', 'duration': 2.5, 'delay': 1.2, 'loop': False}
    step = course['modules'][0]['steps'][0]
    step['blocks'] = [
        {'id': 'blk_card', 'type': 'stat_highlight', 'data': {'value': '37%', 'percent': 37, 'motion': timing}},
        {'id': 'blk_drawing', 'type': 'custom_visual', 'data': {
            'preset': 'custom-svg', 'motion': {'trigger': 'entry', 'loop': True},
            'svgMarkup': '<svg><circle r="3"><animate attributeName="r" dur="1s" values="3;5;3"/></circle></svg>'}},
    ]
    base = '/api/elearning/expeditions/' + course['id']
    lease = client.post(base + '/lease', headers=auth_headers(), json={'action': 'acquire'}).json
    saved = client.put(base, headers=auth_headers(), json={**course, 'lease_token': lease['lease_token'],
                                                          'base_revision': course['revision']})
    assert saved.status_code == 200
    blocks = client.get(base, headers=auth_headers()).json['expedition']['modules'][0]['steps'][0]['blocks']
    assert blocks[0]['data']['motion'] == timing
    assert blocks[1]['data']['motion'] == {'trigger': 'entry', 'loop': True}
    response = client.post(base + '/live-sessions', headers=auth_headers(), json={})
    assert response.status_code == 201
    assert response.json['slides'][0]['blocks'][0]['data']['motion'] == timing
    assert '<animate ' in response.json['slides'][0]['blocks'][1]['data']['svgMarkup']


def test_motion_is_optional_bounded_and_only_for_academy_visuals():
    motion = {'trigger': 'unknown', 'duration': 999, 'delay': -1, 'loop': 'yes', 'anything': True}
    step = {'blocks': [
        {'type': 'stat_highlight', 'data': {'motion': motion}},
        {'type': 'custom_visual', 'data': {'motion': {'duration': float('nan'), 'delay': False}}},
        {'type': 'richtext', 'data': {'motion': motion}},
        {'type': 'stat_highlight', 'data': {}},
    ]}
    blocks = model.normalize_step(step, step_estimates=True)['blocks']
    assert blocks[0]['data']['motion'] == {'duration': 60, 'delay': 0}
    assert all('motion' not in block['data'] for block in blocks[1:])
    assert 'motion' not in model.normalize_step(step)['blocks'][0]['data']
