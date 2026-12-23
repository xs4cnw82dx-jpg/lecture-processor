"""Motion settings of visuals stay out of Lecture Processor courses."""
from lecture_processor.domains.elearning import model


def test_motion_is_optional_bounded_and_only_for_academy_visuals():
    motion = {'trigger': 'unknown', 'duration': 999, 'delay': -1, 'loop': 'yes', 'anything': True}
    step = {'blocks': [
        {'type': 'stat_highlight', 'data': {'motion': motion}},
        {'type': 'custom_visual', 'data': {'motion': {'duration': float('nan'), 'delay': False}}},
        {'type': 'richtext', 'data': {'motion': motion}},
        {'type': 'stat_highlight', 'data': {}},
    ]}
    blocks = model.normalize_step(step, academy=True)['blocks']
    assert blocks[0]['data']['motion'] == {'duration': 60, 'delay': 0}
    assert all('motion' not in block['data'] for block in blocks[1:])
    assert 'motion' not in model.normalize_step(step)['blocks'][0]['data']
