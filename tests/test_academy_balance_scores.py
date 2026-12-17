"""The balance with scores from 1 to 5: what is stored, how older answers count, and what reports show."""
import csv
import io
import json
from pathlib import Path

import pytest

from lecture_processor.domains.elearning import balance, model
from lecture_processor.services import elearning_service as service
from tests.support.academy_analytics import academy_studio as academy_studio_fixture
from tests.test_elearning_api import auth_headers
from tests.test_elearning_live_presentation import _answer, _auth, _seed_presentation_course, _start
from tests.test_elearning_live_presentation import live_env as live_env_fixture
from tests.test_elearning_report_analytics import _live_rows

setup = academy_studio_fixture
live_env = live_env_fixture
CASES = json.loads((Path(__file__).parent / 'fixtures' / 'balance_v2_cases.json').read_text())
ANSWERS = {case['name']: case['answer'] for case in CASES['answers']}


def _text(value, de=''):
    return {'nl': value, 'de': de, 'en': ''}


def _course(*factors, **data):
    return model.validate_authored_expedition({
        'title': 'Balans', 'defaultLanguage': 'nl', 'enabledLanguages': ['nl', 'de'],
        'modules': [{'id': 'mod_1', 'title': _text('Station'), 'domain': 'bio', 'steps': [{'id': 'stp_1', 'title': _text('Stap'), 'blocks': [
            {'id': 'blk_bal', 'type': 'balance_scale', 'data': {'factors': list(factors), **data}}]}]}]})


def _block(course):
    return course['modules'][0]['steps'][0]['blocks'][0]


def _factor(fid, category='load', domain='bio', **extra):
    return {'id': fid, 'label': _text(fid.title()), 'category': category, 'domain': domain, **extra}


# ---- The shared cases: the client checks the same file ----

@pytest.mark.parametrize('case', CASES['answers'], ids=lambda case: case['name'])
def test_every_answer_gets_the_scores_and_points_of_the_shared_cases(case):
    assert balance.scores(case['answer']) == case['scores']
    assert balance.points(CASES['block'], case['answer']) == (case['points']['load'], case['points']['resource'])


@pytest.mark.parametrize('case', CASES['aggregates'], ids=lambda case: case['name'])
def test_older_and_newer_answers_add_up_to_the_same_group_totals(case):
    answers = [ANSWERS[name] for name in case['answers']]
    assert service._aggregate_block(CASES['block'], answers) == case['expected']
    # The same answers in another order give the same totals.
    assert service._aggregate_block(CASES['block'], answers[::-1]) == case['expected']


def test_groups_and_sides_of_the_shared_cases():
    assert {domain: balance.group_of(domain) for domain in CASES['groups']} == CASES['groups']
    assert {category: balance.side_of(category) for category in CASES['sides']} == CASES['sides']
    assert balance.group_of(None) == 'other' and balance.side_of(None) == 'load'


def test_a_saved_balance_gives_old_sides_and_colours_the_place_learners_saw():
    stored = _block(_course(*CASES['block']['data']['factors']))
    assert {factor['id']: {'category': factor['category'], 'domain': factor['domain']}
            for factor in stored['data']['factors']} == CASES['normalized']['factors']
    assert stored['data']['otherColor'] == CASES['normalized']['otherColor']
    # Saving the saved balance again changes nothing.
    assert _block(_course(*stored['data']['factors'], otherColor=stored['data']['otherColor'])) == stored
    # The weight and the hidden mark stay stored.
    assert next(f for f in stored['data']['factors'] if f['id'] == 'f_sleep')['weight'] == 3
    assert next(f for f in stored['data']['factors'] if f['id'] == 'f_gain')['hidden'] is True


# ---- What a phone may store ----

def test_a_v2_answer_keeps_whole_scores_from_one_to_five_for_factors_people_can_see():
    block = _block(_course(_factor('f_a'), _factor('f_b', 'resource'), _factor('f_c'), _factor('f_d'), _factor('f_e'),
                           _factor('f_hidden', hidden=True)))
    stored = service._learner_answer(block, {'_v': 2, 'f_a': 1, 'f_b': 5, 'f_c': 0, 'f_d': 6, 'f_e': True, 'f_hidden': 4,
                                             'f_gone': 3, '_weights': {'f_a': 5}})
    assert stored == {'_v': 2, 'f_a': 1, 'f_b': 5}
    for wrong in ('3', 2.5, None, [3], -1):
        assert service._learner_answer(block, {'_v': 2, 'f_a': wrong}) == {'_v': 2}


def test_own_items_in_a_v2_answer_keep_a_side_a_group_and_a_score():
    block = _block(_course(_factor('f_a')))
    own = [
        {'id': 'c_' + 'x' * 60, 'label': '  ' + 'Mantelzorg ' * 10, 'category': 'load', 'domain': 'social', 'score': 4},
        {'id': 'c_b', 'label': 'Koor', 'category': 'resource', 'domain': 'coral', 'score': 2},
        {'id': 'c_c', 'label': 'Tuin', 'category': 'resource', 'domain': 'general', 'score': 5},
        {'id': 7, 'label': 'Verhuizing', 'category': 'load', 'domain': 'elsewhere', 'score': 1},
        {'id': 'c_e', 'label': '   ', 'category': 'load', 'domain': 'bio', 'score': 3},
        {'id': 'c_f', 'label': 'Zonder kant', 'category': 'psycho', 'domain': 'bio', 'score': 3},
        {'id': 'c_g', 'label': 'Ja of nee', 'category': 'load', 'domain': 'bio', 'score': True},
        {'id': 'c_h', 'label': 'Te veel', 'category': 'load', 'domain': 'bio', 'score': 6},
        {'id': 'c_i', 'label': 'Na de zesde', 'category': 'load', 'domain': 'bio', 'score': 3},
    ]
    stored = service._learner_answer(block, {'_v': 2, '_custom': own})
    assert stored['_custom'] == [
        {'id': 'c_' + 'x' * 38, 'label': ('Mantelzorg ' * 10).strip()[:80], 'category': 'load', 'domain': 'social', 'score': 4},
        {'id': 'c_b', 'label': 'Koor', 'category': 'resource', 'domain': 'other', 'score': 2},
        {'id': 'c_c', 'label': 'Tuin', 'category': 'resource', 'domain': 'other', 'score': 5},
        {'id': 'c_4', 'label': 'Verhuizing', 'category': 'load', 'domain': 'other', 'score': 1},
    ]
    six = [{'id': f'c_{n}', 'label': f'Eigen {n}', 'category': 'load', 'domain': 'bio', 'score': 2} for n in range(9)]
    assert len(service._learner_answer(block, {'_v': 2, '_custom': six})['_custom']) == 6


@pytest.mark.parametrize('version', ['2', True, 3, 2.5, 2.0, None, 1])
def test_an_answer_with_any_other_version_than_the_whole_number_two_is_refused(version):
    block = _block(_course(_factor('f_a')))
    assert service._learner_answer(block, {'_v': version, 'f_a': 3}) is None


def test_an_own_item_without_an_id_gets_one_that_no_other_item_of_the_answer_has():
    block = _block(_course(_factor('f_a')))
    item = {'label': 'Eigen', 'category': 'load', 'domain': 'bio', 'score': 2}
    sent = [dict(item), {**item, 'id': 'c_1'}, {**item, 'id': 'c_1'}, {**item, 'id': 'c_3'}]
    assert [own['id'] for own in service._learner_answer(block, {'_v': 2, '_custom': sent})['_custom']] == ['c_2', 'c_1', 'c_4', 'c_3']
    older = [{key: value for key, value in entry.items() if key != 'score'} | {'value': 2} for entry in sent]
    assert [own['id'] for own in service._learner_answer(block, {'_custom': older})['_custom']] == ['c_2', 'c_1', 'c_4', 'c_3']


def test_phones_with_the_older_levels_are_still_accepted_as_before():
    block = _block(_course(_factor('f_a'), _factor('f_b', 'resource'), _factor('f_hidden', hidden=True)))
    sent = {'f_a': 3, 'f_b': 4, 'f_hidden': 2, '_weights': {'f_a': 5, 'f_gone': 2, 'f_b': 9},
            '_custom': [{'id': 'c_a', 'label': 'Zelf', 'category': 'resource', 'domain': 'coral', 'value': 2, 'weight': 3},
                        {'label': 'Zonder', 'category': 'x', 'domain': 'x', 'value': 9, 'weight': 9}]}
    assert service._learner_answer(block, sent) == {
        'f_a': 3, '_weights': {'f_a': 5},
        '_custom': [{'id': 'c_a', 'label': 'Zelf', 'category': 'resource', 'domain': 'coral', 'value': 2, 'weight': 3},
                    {'id': 'c_2', 'label': 'Zonder', 'category': 'load', 'domain': 'general', 'value': 1, 'weight': 1}]}
    # It counts with scores: level 3 is 5 points and the own items at levels 2 and 1 are 3 points and 1 point.
    assert balance.points(block, service._learner_answer(block, sent)) == (6, 3)


# ---- What an author may store ----

def test_an_item_keeps_its_question_and_end_labels_within_their_limits_and_only_when_written():
    factor = _factor('f_a', question=_text('Hoe vaak slaap je slecht?', 'Wie oft schlafen Sie schlecht?'),
                     lowLabel=_text('Bijna nooit'), highLabel=_text('Bijna elke nacht'))
    stored = _block(_course(factor, _factor('f_b', question=_text(''), lowLabel='', highLabel={'nl': '  '})))['data']['factors']
    assert stored[0]['question']['de'] == 'Wie oft schlafen Sie schlecht?'
    assert stored[0]['lowLabel']['nl'] == 'Bijna nooit' and stored[0]['highLabel']['nl'] == 'Bijna elke nacht'
    assert not {'question', 'lowLabel', 'highLabel'} & set(stored[1])
    for key, limit in model.FACTOR_TEXTS.items():
        assert _block(_course(_factor('f_a', **{key: _text('x' * limit)})))['data']['factors'][0][key]['nl'] == 'x' * limit
        with pytest.raises(model.CourseSizeLimit) as refused:
            _course(_factor('f_a', **{key: _text('x' * (limit + 1))}))
        assert refused.value.limit == limit
        assert refused.value.field == ['modules', 0, 'steps', 0, 'blocks', 0, 'data', 'factors', 0, key, 'nl']


@pytest.mark.parametrize('post, kept', [
    ('C9x_-AbcD', 'C9x_-AbcD'), (' DAbc1 ', 'DAbc1'), ('x' * 64, 'x' * 64),
    ('abcd', None), ('x' * 65, None), ('https://www.instagram.com/p/C9xAbcD/', None), ('C9x AbcD', None), (12345, None), ('', None),
])
def test_an_item_keeps_an_instagram_post_only_as_its_short_code(post, kept):
    factor = _block(_course(_factor('f_a', post=post)))['data']['factors'][0]
    assert factor.get('post') == kept


def test_the_title_of_a_post_is_kept_only_next_to_a_valid_post_and_within_its_length():
    title = _text('Slapen met pijn', 'Schlafen mit Schmerzen')
    kept = _block(_course(_factor('f_a', post='C9xAbcD', postTitle=title)))['data']['factors'][0]
    assert kept['post'] == 'C9xAbcD' and kept['postTitle'] == title
    for without in ({}, {'post': ''}, {'post': 'abc'}, {'post': 'https://www.instagram.com/p/C9xAbcD/'}):
        assert 'postTitle' not in _block(_course(_factor('f_a', postTitle=title, **without)))['data']['factors'][0]
    assert 'postTitle' not in _block(_course(_factor('f_a', post='C9xAbcD', postTitle=_text(''))))['data']['factors'][0]
    assert _block(_course(_factor('f_a', post='C9xAbcD', postTitle=_text('x' * 80))))['data']['factors'][0]['postTitle']['nl'] == 'x' * 80
    with pytest.raises(model.CourseSizeLimit) as refused:
        _course(_factor('f_a', post='C9xAbcD', postTitle=_text('x', 'x' * 81)))
    assert refused.value.limit == 80
    assert refused.value.field == ['modules', 0, 'steps', 0, 'blocks', 0, 'data', 'factors', 0, 'postTitle', 'de']


def test_the_title_of_a_post_is_copied_from_the_list_of_posts_and_never_translated():
    course = _course(_factor('f_a', post='C9xAbcD', postTitle=_text('Slapen met pijn'), question=_text('Hoe vaak?')))
    keys = [row['key'] for row in model.extract_translation_rows(course, 'nl', 'de', canonical_source=True)]
    assert any(key.endswith('.factors.f_a.question') for key in keys)
    assert not any('postTitle' in key for key in keys)
    with pytest.raises(model.ElearningError, match='Unknown translation field'):
        model.apply_translation_patch(course, 'de', {'mod.mod_1.stp.stp_1.blk.blk_bal.factors.f_a.postTitle': 'Schlafen'})


def test_an_item_keeps_its_stored_colour_and_an_unknown_one_becomes_general():
    stored = _block(_course(*[_factor(f'f_{domain}', domain=domain) for domain in ('bio', 'coral', 'general', 'other', 'mint')]))
    assert [factor['domain'] for factor in stored['data']['factors']] == ['bio', 'coral', 'general', 'other', 'general']
    assert [balance.group_of(factor['domain']) for factor in stored['data']['factors']] == ['bio', 'other', 'other', 'other', 'other']


@pytest.mark.parametrize('domains, chosen, colour', [
    (['bio', 'psycho'], None, 'coral'),
    (['bio', 'general', 'general'], None, 'general'),
    (['general', None], None, 'general'),
    (['general', 'coral'], None, 'coral'),
    (['other', 'other'], None, 'coral'),
    (['coral'], 'mint', 'coral'),
    (['general'], 'mint', 'general'),
    (['general'], 'psycho', 'psycho'),
    (['bio'], 'general', 'general'),
])
def test_the_overige_colour_is_kept_or_follows_the_colour_learners_saw(domains, chosen, colour):
    factors = [{'id': f'f_{n}', 'label': _text('Item'), 'category': 'load', **({'domain': domain} if domain else {})}
               for n, domain in enumerate(domains)]
    data = _block(_course(*factors, **({'otherColor': chosen} if chosen else {})))['data']
    assert data['otherColor'] == colour
    # Colours stay as stored, so today's screens keep drawing them; an item without one gets the grey it showed in.
    assert [factor['domain'] for factor in data['factors']] == [domain or 'general' for domain in domains]
    # Saving again gives the same colour, also when it is worked out again from the stored items.
    assert _block(_course(*data['factors'], otherColor=data['otherColor']))['data']['otherColor'] == colour
    if chosen is None:
        assert _block(_course(*data['factors']))['data']['otherColor'] == colour


@pytest.mark.parametrize('given, kept', [
    (None, 'scores'), ('scores', 'scores'), ('classic', 'classic'), ('Classic', 'scores'), (' classic', 'scores'),
    ('chips', 'scores'), (3, 'scores'), (['classic'], 'scores'), ({'style': 'classic'}, 'scores'),
])
def test_a_balance_keeps_the_view_the_author_chose_and_otherwise_shows_scores(given, kept):
    data = _block(_course(_factor('f_a'), **({} if given is None else {'scaleStyle': given})))['data']
    assert data['scaleStyle'] == kept
    # Saving the saved balance again keeps the view.
    assert _block(_course(*data['factors'], scaleStyle=data['scaleStyle']))['data']['scaleStyle'] == kept


def test_the_classic_view_reaches_the_phones_and_its_answers_count_like_any_other(live_env):
    client, db = live_env
    _seed_presentation_course(db)
    course = db.get('elearning_expeditions/pres-course')
    course['modules'][0]['steps'][1]['blocks'][0]['data']['scaleStyle'] = 'classic'
    db.put('elearning_expeditions/pres-course', {**course, 'modules': model.validate_authored_expedition(course)['modules']})
    code = _start(client, slide=2)
    shown = client.get(f'/api/elearning/public/live/{code}?sid=lrn_classic_1').json['currentSlide']['blocks']
    assert next(block for block in shown if block['id'] == 'blk_bal')['data']['scaleStyle'] == 'classic'
    # The classic chips send a little, medium and a lot as the scores 1, 3 and 5, and an own item at medium as 3.
    sent = {'_v': 2, 'f_load': 5, 'f_res': 1, '_custom': [{'id': 'c_a', 'label': 'Koor', 'category': 'resource', 'domain': 'other', 'score': 3}]}
    assert _answer(client, code, 'lrn_classic_1', 'blk_bal', sent).json['value'] == sent
    assert _answer(client, code, 'lrn_scores_1', 'blk_bal', {'_v': 2, 'f_load': 3, 'f_res': 4}).status_code == 200
    total = client.get(f'/api/elearning/live-sessions/{code}/presenter-state', headers=_auth()).json['aggregates']['blk_bal']
    assert total['factors'] == {'f_load': {'people': 2, 'total': 8}, 'f_res': {'people': 2, 'total': 5}}
    assert (total['count'], total['avgLoad'], total['avgResource']) == (2, 4.0, 4.0)


def test_translators_get_the_question_and_end_labels_of_every_item(setup):
    client, store = setup
    factor = _factor('f_sleep', question=_text('Hoe vaak slaap je slecht?'), lowLabel=_text('Bijna nooit'), highLabel=_text('Elke nacht'))
    created = client.post('/api/elearning/expeditions', headers=auth_headers('owner'), json={
        'title': 'Balans', 'defaultLanguage': 'nl', 'enabledLanguages': ['nl', 'de'],
        'modules': [{'id': 'mod_1', 'title': _text('Station'), 'domain': 'bio', 'steps': [{'id': 'stp_1', 'title': _text('Stap'), 'blocks': [
            {'id': 'blk_bal', 'type': 'balance_scale', 'data': {'factors': [factor]}}]}]}]})
    course = f"/api/elearning/expeditions/{created.json['expedition']['id']}"
    exported = client.get(course + '/translations/export.csv?target=de', headers=auth_headers('owner'))
    rows = {row['field_key']: row for row in csv.DictReader(io.StringIO(exported.data.decode('utf-8-sig')))}
    prefix = 'mod.mod_1.stp.stp_1.blk.blk_bal.factors.f_sleep.'
    assert rows[prefix + 'question']['nl'] == 'Hoe vaak slaap je slecht?'
    assert rows[prefix + 'lowLabel']['location'].endswith('Factor #1 · Low end label')
    assert rows[prefix + 'highLabel']['location'].endswith('Factor #1 · High end label')

    saved = client.post(course + '/translations', headers=auth_headers('owner'), json={'targetLanguage': 'de', 'textUpdates': {
        prefix + 'question': 'Wie oft schlafen Sie schlecht?', prefix + 'lowLabel': 'Fast nie', prefix + 'highLabel': 'Jede Nacht'}})
    assert saved.status_code == 200, saved.json
    stored = store.get('elearning_expeditions/' + created.json['expedition']['id'])
    stored_factor = stored['modules'][0]['steps'][0]['blocks'][0]['data']['factors'][0]
    assert (stored_factor['question']['de'], stored_factor['lowLabel']['de'], stored_factor['highLabel']['de']) == (
        'Wie oft schlafen Sie schlecht?', 'Fast nie', 'Jede Nacht')
    too_long = client.post(course + '/translations', headers=auth_headers('owner'), json={
        'targetLanguage': 'de', 'textUpdates': {prefix + 'lowLabel': 'x' * 81},
        'originals': {'text': {prefix + 'lowLabel': {'source': stored_factor['lowLabel']['nl'], 'target': 'Fast nie'}}}})
    assert too_long.status_code == 400 and '80' in too_long.json['error']


# ---- Live sessions and reports ----

def test_the_beamer_adds_up_older_and_newer_phones_on_one_scale(live_env):
    client, db = live_env
    _seed_presentation_course(db)
    code = _start(client, slide=2)
    assert _answer(client, code, 'lrn_phone_old1', 'blk_bal', {'f_load': 3, 'f_res': 1}).status_code == 200
    newer = _answer(client, code, 'lrn_phone_new1', 'blk_bal', {'_v': 2, 'f_load': 2, 'f_res': 4,
                                                                 '_custom': [{'id': 'c_a', 'label': 'Mantelzorg', 'category': 'load', 'domain': 'social', 'score': 3}]})
    assert newer.status_code == 200 and newer.json['value']['_v'] == 2
    assert _answer(client, code, 'lrn_phone_new2', 'blk_bal', {'_v': '2', 'f_load': 2}).status_code == 400
    total = client.get(f'/api/elearning/live-sessions/{code}/presenter-state', headers=_auth()).json['aggregates']['blk_bal']
    # The older phone's level 3 is a score of 5; its level 1 a score of 1.
    assert total['factors'] == {'f_load': {'people': 2, 'total': 7}, 'f_res': {'people': 2, 'total': 5}}
    assert (total['count'], total['avgLoad'], total['avgResource'], total['ownFactors']) == (2, 5.0, 2.5, 1)
    assert 'Mantelzorg' not in json.dumps(total)


def test_the_report_and_the_workbook_show_scores_for_older_and_newer_answers(setup):
    from openpyxl import load_workbook

    client, db = setup
    factors = [_factor('f_sleep', 'load', 'bio'), _factor('f_money', 'load', 'coral'), _factor('f_walk', 'resource', 'general', weight=4)]
    created = client.post('/api/elearning/expeditions', headers=auth_headers('owner'), json={
        'title': 'Balans', 'defaultLanguage': 'nl', 'enabledLanguages': ['nl'],
        'modules': [{'id': 'mod_1', 'title': _text('Station'), 'domain': 'bio', 'steps': [{'id': 's1', 'title': _text('Stap'), 'blocks': [
            {'id': 'blk_bal', 'type': 'balance_scale', 'data': {'title': _text('Balans'), 'factors': factors}}]}]}]})
    cid = created.json['expedition']['id']
    _live_rows(db, cid,
               {'meeting': 'live-20261202-abc234', 'answers': {'blk_bal': {'f_sleep': 3, 'f_walk': 2, '_weights': {'f_sleep': 5}, '_custom': [
                   {'label': 'Weggehaald', 'category': 'load', 'domain': 'bio', 'value': 0, 'weight': 1}]}}},
               {'answers': {'blk_bal': {'_v': 2, 'f_sleep': 2, 'f_money': 4, '_custom': [
                   {'id': 'c_a', 'label': 'Mantelzorg', 'category': 'load', 'domain': 'social', 'score': 3},
                   {'id': 'c_b', 'label': 'Koor', 'category': 'resource', 'domain': 'other', 'score': 5}]}}},
               {'answers': {'blk_bal': {'f_walk': 1, '_custom': [{'label': 'Koor', 'category': 'resource', 'domain': 'psycho', 'value': 3, 'weight': 2}]}}})

    stats = client.get(f'/api/elearning/expeditions/{cid}/responses', headers=auth_headers('owner')).json['blockStats']['blk_bal']
    assert stats['factors'] == {'f_sleep': {'people': 2, 'total': 7}, 'f_money': {'people': 1, 'total': 4}, 'f_walk': {'people': 2, 'total': 4}}
    assert (stats['count'], stats['avgLoad'], stats['avgResource'], stats['ownFactors']) == (3, 4.7, 4.7, 3)
    assert stats['scoreDistribution'] == {'f_sleep': [0, 1, 0, 0, 1], 'f_money': [0, 0, 0, 1, 0], 'f_walk': [1, 0, 1, 0, 0]}
    assert stats['sideRespondents'] == 3
    own_pace = client.get(f'/api/elearning/expeditions/{cid}/responses?kind=self', headers=auth_headers('owner')).json['blockStats']['blk_bal']
    assert own_pace['count'] == 2 and own_pace['scoreDistribution']['f_sleep'] == [0, 1, 0, 0, 0]

    book = load_workbook(io.BytesIO(client.get(f'/api/elearning/expeditions/{cid}/responses/export.xlsx', headers=auth_headers('owner')).data))
    heading, *lines = book['Weegschaal'].values
    assert heading == ('Vraag', 'Factor', 'Kant', 'Groep', 'Aantal mensen', 'Percentage', 'Gemiddelde score (1–5)', 'Totaal punten')
    # Every factor of the balance in its own order, then what people added, per name, side and group. The percentage
    # is of the three people who filled in the balance.
    assert lines[:3] == [
        ('1. Balans', 'F_Sleep', 'Belasting', 'Lichaam', 2, 0.667, 3.5, 7),
        ('1. Balans', 'F_Money', 'Belasting', 'Overige', 1, 0.333, 4, 4),
        ('1. Balans', 'F_Walk', 'Belastbaarheid', 'Overige', 2, 0.667, 2, 4),
    ]
    assert sorted(lines[3:]) == [
        ('1. Balans', 'Koor', 'Belastbaarheid', 'Gedachten en gevoel', 1, 0.333, 5, 5),
        ('1. Balans', 'Koor', 'Belastbaarheid', 'Overige', 1, 0.333, 5, 5),
        ('1. Balans', 'Mantelzorg', 'Belasting', 'Omgeving en werk', 1, 0.333, 3, 3),
    ]
    # The open answers list the same own items the report counts: an item left at level 0 is in neither.
    assert sorted(row[1] for row in list(book['Open antwoorden'].values)[1:]) == ['Koor', 'Koor', 'Mantelzorg']
    explained = dict(row[:2] for row in book['Uitleg'].values if row and row[0])['Weegschaal']
    assert 'zwaar' not in explained.lower() and 'veel als 5' in explained
    people_heading, *people = book['Deelnemers'].values
    rows = [dict(zip(people_heading, row)) for row in people]
    assert sorted((row['1. Balans: belasting'], row['1. Balans: belastbaarheid'], row['1. Balans: gekozen']) for row in rows) == sorted([
        (5, 3, 'F_Sleep (5), F_Walk (3)'),
        (9, 5, 'F_Sleep (2), F_Money (4), Mantelzorg (3), Koor (5)'),
        (0, 6, 'F_Walk (1), Koor (5)'),
    ])
    exported = client.get(f'/api/elearning/expeditions/{cid}/responses/export.csv', headers=auth_headers('owner'))
    csv_rows = list(csv.DictReader(io.StringIO(exported.data.decode('utf-8-sig')), delimiter=';'))
    assert sorted(row['1. Balans: belasting'] for row in csv_rows) == ['0', '5', '9']


def test_the_editor_asks_whether_one_item_of_a_balance_has_scores(setup):
    client, db = setup
    factors = [_factor('f_sleep'), _factor('f_money'), _factor('f_walk', 'resource'), _factor('f_unused', 'resource')]
    created = client.post('/api/elearning/expeditions', headers=auth_headers('owner'), json={
        'title': 'Balans', 'defaultLanguage': 'nl', 'enabledLanguages': ['nl'],
        'modules': [{'id': 'mod_1', 'title': _text('Station'), 'domain': 'bio', 'steps': [{'id': 's1', 'title': _text('Stap'), 'blocks': [
            {'id': 'blk_bal', 'type': 'balance_scale', 'data': {'factors': factors}}]}]}]})
    cid = created.json['expedition']['id']
    # An older phone's level 0 means "not chosen": it is no score.
    _live_rows(db, cid,
               {'answers': {'blk_bal': {'f_sleep': 3, 'f_money': 0}}},
               {'answers': {'blk_bal': {'_v': 2, 'f_sleep': 2, 'f_walk': 5}}},
               {'answers': {'blk_bal': {'_v': 2, '_custom': [{'id': 'f_unused', 'label': 'Eigen', 'category': 'load', 'domain': 'bio', 'score': 4}]}}})
    url = f'/api/elearning/expeditions/{cid}/outline-results?block=blk_bal'

    def scored(factor):
        return client.get(url + '&factor=' + factor, headers=auth_headers('owner')).json['answers']

    assert {factor: scored(factor) for factor in ('f_sleep', 'f_money', 'f_walk', 'f_unused', 'f_gone')} == {
        'f_sleep': 2, 'f_money': 0, 'f_walk': 1, 'f_unused': 0, 'f_gone': 0}
    # Without an item the question stays about the whole balance.
    assert client.get(url, headers=auth_headers('owner')).json['answers'] == 3
    assert client.get(url + '&factor=f_sleep').status_code in (401, 403)
