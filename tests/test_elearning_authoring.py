from copy import deepcopy

import pytest

from lecture_processor.domains.elearning import model


def test_structural_saves_preserve_persisted_translation_review_decisions():
    exp = model.build_default_expedition()
    old = exp['startPage']['title']
    old.update(nl='Een', de='Eins', en='One')
    write = deepcopy(exp)
    write['startPage']['title']['nl'] = 'Twee'
    model.mark_translations_for_review(exp, write, 'nl')
    assert write['startPage']['title']['_review'] == {'en': True, 'de': True}
    stale = deepcopy(write)
    stale['startPage']['title'].pop('_review')
    model.mark_translations_for_review(write, stale, 'nl')
    assert stale['startPage']['title']['_review'] == {'en': True, 'de': True}
    translated = model.apply_translation_patch(stale, 'de', {'startPage.title': 'Zwei'})
    model.mark_translations_for_review(translated, stale, 'nl')
    assert stale['startPage']['title']['_review'] == {'en': True}


def test_lecture_processor_keeps_bidirectional_review_for_nondefault_language_edits():
    course = model.build_default_expedition('Bron', 'nl')
    modified = deepcopy(course)
    modified['startPage']['title']['de'] = 'Übersetzung'
    model.mark_translations_for_review(course, modified, 'de')
    assert modified['startPage']['title']['_review'] == {'nl': True}
    assert model.compute_language_coverage(modified)['nl']['needsReview'] == 1
    row = next(row for row in model.extract_translation_rows(modified, 'de', 'nl') if row['key'] == 'startPage.title')
    assert row['status'] == 'needs_review'


def test_translation_rejects_text_that_a_later_structural_save_would_shorten():
    exp = model.build_default_expedition()
    with pytest.raises(model.ElearningError, match='300'):
        model.apply_translation_patch(exp, 'de', {'startPage.title': 'ü' * 301})
    assert exp['startPage']['title']['de'] == ''
    translated = model.apply_translation_patch(exp, 'de', {'startPage.title': 'ü' * 300})
    assert translated['startPage']['title']['de'] == 'ü' * 300


@pytest.mark.parametrize(('field', 'value', 'limit'), [
    ('eyebrow', {'en': 'a' * 121}, 120),
    ('highlights', [{'text': {'en': 'Example'}}] * 9, 8),
])
def test_authoring_limits_reject_the_whole_save(field, value, limit):
    exp = model.build_default_expedition()
    exp['startPage'][field] = value
    with pytest.raises(model.ElearningError, match=str(limit)):
        model.validate_authored_expedition(exp)


def test_story_framing_and_semantic_styles_survive_normalization_and_publication():
    exp = model.build_default_expedition()
    exp['id'] = 'course'
    story = model.normalize_block({'type': 'story', 'data': {
        'portraitZoom': 2500, 'portraitX': -25, 'portraitY': 'unusable'}})
    assert [story['data'][key] for key in ('portraitZoom', 'portraitX', 'portraitY')] == [250, -25, 0]
    belief = model.normalize_block({'type': 'myth_fact', 'settings': {'textStyles': {
        'statement': 'h2', 'body': 'unknown', 'unexpected': 'h3'}}})
    step = exp['modules'][0]['steps'][0]
    step['blocks'] = [story, belief]
    public_blocks = model.sanitize_public_expedition(exp)['modules'][0]['steps'][0]['blocks']
    assert public_blocks[0]['data']['portraitX'] == -25
    assert public_blocks[1]['settings']['textStyles'] == {'statement': 'h2'}


def test_disabling_custom_steps_accepts_only_suggestions_in_current_and_legacy_answers():
    from lecture_processor.services.elearning_service import _learner_answer
    block = {'type': 'mini_plan', 'data': {'allowCustom': False, 'suggestions': [
        {'id': 'walk', 'label': {'en': 'Take a walk', 'nl': 'Even wandelen'}}]}}
    assert _learner_answer(block, {'ids': ['walk'], 'custom': ['Private idea']}) == {'ids': ['walk'], 'custom': []}
    assert _learner_answer(block, ['Private idea', 'Even wandelen']) == ['Even wandelen']


def test_percentage_chart_and_custom_result_survive_publication_and_translation():
    draft = model.build_default_expedition()
    draft['startPage']['summaryPlanHeading'] = {'nl': 'Mijn boekenlegger'}
    draft['modules'][0]['steps'][0]['blocks'] = [{'type': 'custom_visual', 'data': {
        'preset': 'percentage', 'percentage': 0, 'sourceUrl': '10.1000/example',
        'citation': {'nl': 'De onderzoeksgroep'}, 'alt': {'nl': 'Nul procent'}}}]
    normalized = model.validate_authored_expedition(draft)
    translated = model.apply_translation_patch(normalized, 'de', {'startPage.summaryPlanHeading': 'Mein Lesezeichen'})
    public = model.sanitize_public_expedition({**translated, 'id': 'example'})
    assert public['startPage']['summaryPlanHeading']['de'] == 'Mein Lesezeichen'
    chart = public['modules'][0]['steps'][0]['blocks'][0]['data']
    assert chart['percentage'] == 0
    assert chart['citation']['nl'] == 'De onderzoeksgroep'
    assert chart['sourceUrl'] == 'https://doi.org/10.1000/example'


@pytest.mark.parametrize('value', ['NaN', 'Infinity', '-Infinity'])
def test_imported_nonfinite_percentage_uses_default(value):
    chart = model.normalize_block({'type': 'custom_visual', 'data': {'preset': 'percentage', 'percentage': value}})
    assert chart['data']['percentage'] == 50


def _course_with(*blocks):
    exp = model.build_default_expedition()
    exp['modules'][0]['steps'][0]['blocks'] = list(blocks)
    return exp


def test_a_figure_number_typed_as_a_language_bundle_keeps_the_text_of_the_course_language():
    # An earlier editor stored the number of a figure card per language; such a course saves again.
    figure = {'id': 'blk_figure', 'type': 'stat_highlight', 'data': {'value': {'nl': '45%', 'en': '', 'de': ''}}}
    saved = model.validate_authored_expedition(_course_with(figure))
    assert saved['modules'][0]['steps'][0]['blocks'][0]['data']['value'] == '45%'
    other = {'id': 'blk_other', 'type': 'stat_highlight', 'data': {'value': {'nl': '', 'de': '7 von 10'}}}
    assert model.validate_authored_expedition(_course_with(other))['modules'][0]['steps'][0]['blocks'][0]['data']['value'] == '7 von 10'


@pytest.mark.parametrize(('place', 'path', 'limit'), [
    ('cell', ['modules', 0, 'steps', 0, 'blocks', 0, 'data', 'rows', 0, 'values', 1], 40),
    ('heading', ['modules', 0, 'steps', 0, 'blocks', 1, 'data', 'heading', 'nl'], 300),
    ('station', ['modules', 0, 'title', 'nl'], 300),
    ('step', ['modules', 0, 'steps', 0, 'title', 'de'], 300),
    ('subtitle', ['startPage', 'subtitle', 'nl'], 1000),
])
def test_a_refused_save_names_the_field_that_is_too_long(place, path, limit):
    table = {'id': 'blk_table', 'type': 'data_table', 'data': {
        'columns': [{'id': 'col_a', 'label': {'nl': 'A'}}, {'id': 'col_b', 'label': {'nl': 'B'}}],
        'rows': [{'id': 'row_a', 'label': {'nl': 'Rij'}, 'values': ['kort', 'kort']}]}}
    text = {'id': 'blk_text', 'type': 'richtext', 'data': {'heading': {'nl': 'Kop'}, 'body': {'nl': 'Tekst'}}}
    exp = _course_with(table, text)
    long = 'x' * (limit + 1)
    if place == 'cell':
        table['data']['rows'][0]['values'][1] = long
    elif place == 'heading':
        text['data']['heading']['nl'] = long
    elif place == 'station':
        exp['modules'][0]['title']['nl'] = long
    elif place == 'step':
        exp['modules'][0]['steps'][0]['title']['de'] = long
    else:
        exp['startPage']['subtitle']['nl'] = long
    with pytest.raises(model.CourseSizeLimit) as refused:
        model.validate_authored_expedition(exp)
    assert refused.value.field == path
    assert (refused.value.limit, refused.value.length, refused.value.kind) == (limit, limit + 1, 'text')
    assert refused.value.code == 'size_limit'


def _drawing(parts):
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">' + '<circle cx="1" cy="1" r="1"/>' * parts + '</svg>'


def test_the_drawing_limit_counts_the_code_a_course_stores():
    # Cleaning writes <circle ... /> for <circle .../>: pasted code just under the limit is stored just over it.
    pasted = _drawing(1540)
    assert len(pasted) < model.MAX_SVG_CHARS < len(model.sanitize_svg_markup(pasted))
    block = {'id': 'blk_art', 'type': 'custom_visual', 'data': {'preset': 'custom-svg', 'svgMarkup': pasted}}
    with pytest.raises(model.CourseSizeLimit) as refused:
        model.validate_authored_expedition(_course_with(block))
    assert refused.value.field == ['modules', 0, 'steps', 0, 'blocks', 0, 'data', 'svgMarkup']
    assert refused.value.kind == 'drawing' and refused.value.limit == model.MAX_SVG_CHARS
    # A drawing within the limit is the same after a second cleaning, so it saves again and again.
    kept = model.sanitize_svg_markup(_drawing(1400))
    assert len(kept) <= model.MAX_SVG_CHARS and model.sanitize_svg_markup(kept) == kept


def test_a_stored_drawing_over_the_limit_saves_again_unchanged_and_survives_a_copy():
    stored_code = model.sanitize_svg_markup(_drawing(1550))
    block = {'id': 'blk_art', 'type': 'custom_visual', 'data': {'preset': 'custom-svg', 'svgMarkup': stored_code}}
    stored = _course_with(block)
    # Reading the stored course, as a copy does, keeps the whole drawing.
    assert model.normalize_expedition_payload(stored)['modules'][0]['steps'][0]['blocks'][0]['data']['svgMarkup'] == stored_code
    # Saving it unchanged works; only a changed drawing is checked again.
    saved = model.validate_authored_expedition(deepcopy(stored), stored)
    assert saved['modules'][0]['steps'][0]['blocks'][0]['data']['svgMarkup'] == stored_code
    changed = deepcopy(stored)
    changed['modules'][0]['steps'][0]['blocks'][0]['data']['svgMarkup'] = stored_code.replace('r="1"', 'r="2"', 1)
    with pytest.raises(model.CourseSizeLimit):
        model.validate_authored_expedition(changed, stored)
