"""Picture questions, background questions, picture cards and tables: what is stored and what answers count."""
from pathlib import Path
import re
from xml.etree import ElementTree

import pytest

from lecture_processor.domains.elearning import model
from lecture_processor.services import elearning_service as service
from tests.test_elearning_live_presentation import _answer, _auth, _seed_presentation_course, _start
from tests.test_elearning_live_presentation import live_env as live_env_fixture

live_env = live_env_fixture


def _text(value):
    return {'nl': value, 'de': '', 'en': ''}


def _picture(option_id, label, asset=''):
    return {'id': option_id, 'label': _text(label), 'detail': _text(label + ', uitgelegd'),
            'media': {'kind': 'asset', 'assetId': asset} if asset else {'kind': 'none'},
            'svgMarkup': '<svg viewBox="0 0 10 10"><circle r="5"/></svg>'}


def _pictures(block_id='blk_start', *, multiple=True, **data):
    return {'id': block_id, 'type': 'image_choice', 'settings': {'allowMultiple': multiple},
            'data': {'question': _text('Waarom voelen mensen pijn?'),
                     'options': [_picture('opt_damage', 'Schade', 'ast_photo'), _picture('opt_none', 'Geen schade')], **data}}


PROFILE = {'id': 'blk_profile', 'type': 'profile_form', 'data': {
    'title': _text('Over jou'),
    'questions': [{'id': 'q_work', 'label': _text('Werk je?')}, {'id': 'q_sport', 'label': _text('Sport je?'), 'multiple': True}],
    'options': [{'id': 'w_yes', 'question': 'q_work', 'label': _text('Ja')},
                {'id': 'w_no', 'question': 'q_work', 'label': _text('Nee')},
                {'id': 's_walk', 'question': 'q_sport', 'label': _text('Wandelen')},
                {'id': 's_swim', 'question': 'q_sport', 'label': _text('Zwemmen')},
                {'id': 's_old', 'question': 'q_sport', 'label': _text('Schaatsen'), 'retired': True},
                {'id': 'lost', 'question': 'q_gone', 'label': _text('Zwevend')}]}}


def _course(*blocks):
    return model.validate_authored_expedition({
        'title': 'Nieuwe blokken', 'defaultLanguage': 'nl', 'enabledLanguages': ['nl', 'de'],
        'modules': [{'id': 'mod_1', 'title': _text('Station'), 'domain': 'bio',
                     'steps': [{'id': f'stp_{index}', 'title': _text('Stap'), 'blocks': [block]} for index, block in enumerate(blocks)]}]})


def _block(course, index=0):
    return course['modules'][0]['steps'][index]['blocks'][0]


def test_a_picture_choice_keeps_an_image_or_a_drawing_and_the_image_counts_as_used():
    course = _course(_pictures())
    photo, drawing = _block(course)['data']['options']
    assert photo['media']['assetId'] == 'ast_photo' and photo['svgMarkup'] == ''
    assert drawing['media']['kind'] == 'none' and '<circle' in drawing['svgMarkup']
    assert 'ast_photo' in model.media_ids(course)


def test_a_check_up_always_offers_the_choices_of_the_first_question():
    later = _pictures('blk_check', multiple=False, checkupOf='blk_start')
    later['data']['options'] = [_picture('opt_other', 'Iets anders')]
    course = _course(_pictures(), later)
    assert [option['id'] for option in _block(course, 1)['data']['options']] == ['opt_damage', 'opt_none']
    assert _block(course, 1)['settings']['allowMultiple'] is True
    # Without the first question it is a question of its own again.
    alone = _course(later)
    assert _block(alone)['data']['checkupOf'] == ''
    assert [option['id'] for option in _block(alone)['data']['options']] == ['opt_other']


def test_translators_see_the_choices_of_a_check_up_only_once():
    course = _course(_pictures(), _pictures('blk_check', checkupOf='blk_start'))
    rows = [row['source'] for row in model.extract_translation_rows(course, 'nl', 'de')]
    assert rows.count('Schade') == 1


def test_background_answers_are_buttons_only_and_removed_choices_keep_their_name():
    block = _block(_course(PROFILE))
    assert [option['id'] for option in block['data']['options']] == ['w_yes', 'w_no', 's_walk', 's_swim', 's_old']
    assert block['data']['options'][-1]['retired'] is True
    stored = service._learner_answer(block, {
        'q_work': ['w_yes', 'w_no'], 'q_sport': ['s_walk', 's_old', 'typed name', 's_swim', 's_walk'], 'q_name': ['Jan']})
    assert stored == {'q_work': ['w_yes'], 'q_sport': ['s_walk', 's_swim']}
    total = service._aggregate_block(block, [stored, {'q_sport': ['s_old']}, {}])
    assert total['count'] == 2
    assert total['questions'] == {'q_work': {'w_yes': 1}, 'q_sport': {'s_walk': 1, 's_swim': 1, 's_old': 1}}


def test_one_choice_is_kept_when_a_question_allows_one():
    block = _block(_course(_pictures(multiple=False)))
    assert service._learner_answer(block, ['opt_none', 'opt_damage']) == ['opt_none']
    assert service._learner_answer(_block(_course(_pictures())), ['opt_none', 'opt_damage']) == ['opt_none', 'opt_damage']


def test_every_table_row_has_a_value_for_every_column():
    table = _block(_course({'id': 'blk_table', 'type': 'data_table', 'data': {
        'columns': [{'id': 'c1', 'label': _text('20 jaar')}, {'id': 'c2', 'label': _text('50 jaar')}],
        'rows': [{'id': 'r1', 'label': _text('Schijf'), 'values': ['37%']},
                 {'id': 'r2', 'label': _text('Uitpuiling'), 'values': ['30%', '60%', '84%']}]}}))
    assert [row['values'] for row in table['data']['rows']] == [['37%', ''], ['30%', '60%']]


def test_the_beamer_compares_a_check_up_with_the_answers_at_the_start(live_env):
    client, db = live_env[0], live_env[1]
    course = _seed_presentation_course(db)
    course['modules'][0]['steps'] = _course(_pictures(), PROFILE, _pictures('blk_check', checkupOf='blk_start'))['modules'][0]['steps']
    db.put('elearning_expeditions/pres-course', course)
    code = _start(client)
    for phone, chosen in (('lrn_phone_01', ['opt_damage']), ('lrn_phone_02', ['opt_damage', 'opt_none'])):
        assert _answer(client, code, phone, 'blk_start', chosen).status_code == 200
    client.patch(f'/api/elearning/live-sessions/{code}', headers=_auth(), json={'currentSlideIndex': 2})
    assert _answer(client, code, 'lrn_phone_01', 'blk_profile', {'q_work': ['w_no']}).status_code == 200
    client.patch(f'/api/elearning/live-sessions/{code}', headers=_auth(), json={'currentSlideIndex': 3})
    assert _answer(client, code, 'lrn_phone_01', 'blk_check', ['opt_none']).status_code == 200
    total = client.get(f'/api/elearning/live-sessions/{code}/presenter-state', headers=_auth()).json['aggregates']['blk_check']
    assert total['counts'] == {'opt_none': 1} and total['count'] == 1
    assert total['baseline']['counts'] == {'opt_damage': 2, 'opt_none': 1} and total['baseline']['count'] == 2


def _balance(count, **first):
    factors = [{'id': f'fac_{index:02}', 'label': _text(f'Factor {index}'), 'domain': 'bio',
                'category': 'load' if index % 2 else 'resource', 'weight': 1} for index in range(count)]
    factors[0].update(first)
    return {'id': 'blk_balance', 'type': 'balance_scale', 'data': {'factors': factors}}


def test_thirty_factors_are_kept_and_one_more_is_refused_with_a_reason():
    assert len(_block(_course(_balance(30)))['data']['factors']) == 30
    with pytest.raises(model.ElearningError, match='30'):
        _course(_balance(31))


def test_a_hidden_factor_takes_no_new_answers_but_earlier_ones_still_count():
    block = _block(_course(_balance(3, hidden=True)))
    assert service._learner_answer(block, {'fac_00': 3, 'fac_01': 2}) == {'fac_01': 2}
    total = service._aggregate_block(block, [{'fac_00': 3, 'fac_01': 2}, {'fac_01': 1, 'fac_02': 0,
                                             '_custom': [{'label': 'Zelf', 'category': 'load', 'value': 1, 'weight': 1}]}])
    # Levels 3, 2 and 1 count as the scores 5, 3 and 1; the factor's weight no longer counts.
    assert total['factors'] == {'fac_00': {'people': 1, 'total': 5}, 'fac_01': {'people': 2, 'total': 4}}
    assert total['ownFactors'] == 1 and total['avgResource'] == 2.5 and total['avgLoad'] == 2.5
    assert 'Zelf' not in str(total)


DRAWINGS = sorted((Path(model.__file__).resolve().parents[3] / 'templates/xped_starters/drawings').glob('*.svg'))


def _shapes(markup):
    """Every element with its attributes and text, in order."""
    return [(node.tag.rpartition('}')[2], dict(node.attrib), (node.text or '').strip()) for node in ElementTree.fromstring(markup).iter()]


@pytest.mark.parametrize('path', DRAWINGS, ids=lambda path: path.stem)
def test_a_drawing_is_stored_whole_and_its_letters_can_be_read(path):
    markup = path.read_text()
    assert _shapes(model.sanitize_svg_markup(markup)) == _shapes(markup)
    root = ElementTree.fromstring(markup)
    width = float(root.get('viewBox').split()[2])

    def letters(node, scale=1.0, size=16.0):
        size = float(node.get('font-size') or size)
        for factor in re.findall(r'scale\(([\d.]+)', node.get('transform') or ''):
            scale *= float(factor)
        if node.tag.endswith('text') and len((node.text or '').strip()) > 1:
            yield size * scale / width
        for child in node:
            yield from letters(child, scale, size)

    upright = path.stem.endswith('-telefoon')
    assert all(size * (358 if upright else 1168) >= (19 if upright else 20) for size in letters(root))


def test_a_crop_keeps_its_shape_and_zoom_and_refuses_anything_else():
    def saved(**data):
        course = model.validate_authored_expedition({'title': 'Beeld', 'defaultLanguage': 'nl', 'enabledLanguages': ['nl'], 'modules': [{
            'id': 'mod_a', 'title': {'nl': 'Station'}, 'steps': [{'id': 's1', 'title': {'nl': 'Stap'}, 'blocks': [{'id': 'b1', 'type': 'image', 'data': data}]}]}]})
        return course['modules'][0]['steps'][0]['blocks'][0]['data']

    assert {key: saved(crop=True, cropRatio='3:4', cropZoom=150, decorative=True)[key] for key in ('crop', 'cropRatio', 'cropZoom', 'decorative')} == {
        'crop': True, 'cropRatio': '3:4', 'cropZoom': 150, 'decorative': True}
    assert saved(crop=True, cropZoom=900)['cropZoom'] == 300
    # Pictures from before this choice stay exactly as they were.
    assert not {'cropRatio', 'cropZoom', 'decorative'} & set(saved(crop=True, cropRatio='7:2', cropZoom='150', decorative='ja'))


def _statements(count=2, **data):
    return {'id': 'blk_flip', 'type': 'statement_flip', 'data': {
        'instruction': _text('Klik op een blokje.'), 'negativeTitle': _text('Negatief'), 'positiveTitle': _text('Positief'),
        'items': [{'id': f'opt_{index}', 'label': _text(f'Min {index}'), 'detail': _text(f'Plus {index}')} for index in range(count)],
        **data}}


def test_statements_keep_both_sides_and_nothing_a_browser_adds():
    raw = _statements()
    raw['data']['items'][0].update(isCorrect=True, extra='x')
    del raw['data']['items'][1]['detail']
    raw['data']['mood'] = 'x'
    data = _block(_course(raw))['data']
    assert set(data) == {'instruction', 'negativeTitle', 'positiveTitle', 'items'}
    assert data['items'] == [{'id': 'opt_0', 'label': _text('Min 0'), 'detail': _text('Plus 0')},
                             {'id': 'opt_1', 'label': _text('Min 1'), 'detail': _text('')}]
    # Saving the stored block again changes nothing.
    assert _block(_course({'id': 'blk_flip', 'type': 'statement_flip', 'data': data}))['data'] == data


def test_twelve_statements_are_kept_and_one_more_is_refused_with_a_reason():
    assert len(_block(_course(_statements(12)))['data']['items']) == 12
    with pytest.raises(model.ElearningError, match='12'):
        _course(_statements(13))


def test_translators_see_the_headings_and_both_sides_of_every_statement():
    rows = model.extract_translation_rows(_course(_statements(1)), 'nl', 'de')
    assert {'Klik op een blokje.', 'Negatief', 'Positief', 'Min 0', 'Plus 0'} <= {row['source'] for row in rows}


def test_statements_ask_the_room_nothing(live_env):
    client, db = live_env[0], live_env[1]
    course = _seed_presentation_course(db)
    course['modules'][0]['steps'] = _course(_statements())['modules'][0]['steps']
    db.put('elearning_expeditions/pres-course', course)
    code = _start(client)
    assert _answer(client, code, 'lrn_phone_01', 'blk_flip', ['opt_0']).status_code == 400
    assert 'blk_flip' not in client.get(f'/api/elearning/live-sessions/{code}/presenter-state', headers=_auth()).json['aggregates']


def _worded_balance(**words):
    return {'id': 'blk_balance', 'type': 'balance_scale', 'data': {
        'factors': [{'id': 'sleep', 'label': _text('Slecht slapen'), 'category': 'load', 'domain': 'bio'},
                    {'id': 'walk', 'label': _text('Wandelen'), 'category': 'resource', 'domain': 'bio'}], **words}}


def test_a_balance_holds_its_own_words_only_once_an_author_wrote_them():
    plain = _block(_course(_worded_balance()))['data']
    assert not set(model.BALANCE_OWN_TEXTS) & set(plain)
    data = _block(_course(_worded_balance(textDone=_text('Sluiten'), textEmpty=_text(''), textUnknown=_text('x'))))['data']
    assert data['textDone'] == _text('Sluiten')
    assert data['textEmpty'] == _text('')
    assert 'textUnknown' not in data
    assert _block(_course({'id': 'blk_balance', 'type': 'balance_scale', 'data': data}))['data'] == data


@pytest.mark.parametrize(('field', 'limit'), model.BALANCE_OWN_TEXTS.items())
def test_each_word_of_a_balance_keeps_to_its_limit(field, limit):
    assert _block(_course(_worded_balance(**{field: _text('x' * limit)})))['data'][field]['nl'] == 'x' * limit
    with pytest.raises(model.CourseSizeLimit) as refused:
        _course(_worded_balance(**{field: _text('x' * (limit + 1))}))
    assert refused.value.limit == limit


def test_translators_get_the_words_an_author_wrote_and_a_cleared_one_is_complete_in_the_course_language():
    course = _course(_worded_balance(textDone=_text('Sluiten'), textRemove={'nl': '', 'de': 'Entfernen', 'en': ''}))
    rows = {row['key'].rpartition('.')[2]: row for row in model.extract_translation_rows(course, 'nl', 'de', canonical_source=True)}
    assert rows['textDone']['source'] == 'Sluiten'
    assert rows['textDone']['location'].endswith('Button to close')
    coverage = model.compute_language_coverage(course, canonical_source=True)
    assert coverage['nl']['translated'] == coverage['nl']['total']
