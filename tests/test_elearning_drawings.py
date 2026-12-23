"""Colours and origin of a drawing in a stored course."""
from lecture_processor.domains.elearning import model


WIDE = ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1120 500"><title>Zon</title>'
        '<rect width="1120" height="500" fill="#FAF8F4"/><circle cx="560" cy="250" r="120" fill="#FFD617"/>'
        '<text x="560" y="460" font-size="32" text-anchor="middle" fill="#062940">Zon</text></svg>')


def test_a_scale_keeps_the_colours_the_author_chose_and_a_drawing_knows_where_it_came_from():
    course = model.validate_authored_expedition({'title': 'Kleur', 'defaultLanguage': 'nl', 'enabledLanguages': ['nl'], 'modules': [{
        'id': 'mod_a', 'title': {'nl': 'Station'}, 'steps': [{'id': 's1', 'title': {'nl': 'Stap'}, 'blocks': [
            {'id': 'b1', 'type': 'balance_scale', 'data': {'factors': [], 'colors': {
                'loadText': '#FFB3AB', 'loadPan': 'red', 'resourcePan': '#12ab', 'onbekend': '#000000'}}},
            {'id': 'b2', 'type': 'custom_visual', 'data': {'preset': 'custom-svg', 'svgMarkup': WIDE, 'libraryId': 'tek_zon'}},
            {'id': 'b3', 'type': 'balance_scale', 'data': {'factors': []}},
        ]}]}]})
    blocks = course['modules'][0]['steps'][0]['blocks']
    assert blocks[0]['data']['colors'] == {'loadText': '#ffb3ab'}
    assert blocks[1]['data']['libraryId'] == 'tek_zon'
    # A scale without chosen colours stays exactly as before.
    assert 'colors' not in blocks[2]['data']


def test_academy_positions_survive_slide_and_translation_saves_without_changing_shared_defaults():
    code = WIDE.replace('Zon</text>', 'Zon<tspan x="560" dy="32" font-style="italic" '
                        'text-decoration="underline">aan zee</tspan></text>')
    raw = {'id': 'b1', 'type': 'custom_visual', 'data': {'preset': 'custom-svg', 'svgMarkup': code}}
    pictures = {'id': 'b2', 'type': 'image_cards', 'data': {'options': [{'id': 'opt', 'svgMarkup': code}]}}
    course = {'title': 'Zon', 'defaultLanguage': 'nl', 'enabledLanguages': ['nl', 'de'], 'modules': [{
        'id': 'mod_a', 'title': {'nl': 'Station'}, 'steps': [
            {'id': 's1', 'title': {'nl': 'Stap'}, 'blocks': [raw, pictures]},
        ]}]}
    for academy in (False, True):
        stored = model.validate_authored_expedition(course, academy=academy)
        translated = model.apply_translation_patch(stored, 'de', {}, {
            'b1': {'svgMarkup': code, 'svgMarkupMobile': code},
        }, canonical_source=academy)
        saved = model.validate_authored_expedition(translated, academy=academy)
        visual, cards = saved['modules'][0]['steps'][0]['blocks']
        german = visual['data']['drawingOverrides']['de']
        for markup in (visual['data']['svgMarkup'], cards['data']['options'][0]['svgMarkup'],
                       german['svgMarkup'], german['svgMarkupMobile']):
            assert ('dy="32"' in markup) == academy
            assert ('font-style="italic"' in markup) == academy
            assert ('text-decoration="underline"' in markup) == academy
