"""A course keeps a drawing for each of its languages."""
import json

from lecture_processor.domains.elearning import model
from tests.support.elearning_studio import ADMIN, edit_course as edit, LIBRARY


WIDE = ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1120 500"><title>Zon</title>'
        '<rect width="1120" height="500" fill="#FAF8F4"/><circle cx="560" cy="250" r="120" fill="#FFD617"/>'
        '<text x="560" y="460" font-size="32" text-anchor="middle" fill="#062940">Zon</text></svg>')
GERMAN = WIDE.replace('>Zon<', '>Sonne<')


def test_a_step_keeps_its_drawings_per_language_and_older_steps_stay_valid():
    raw = {'id': 'blk_a', 'type': 'custom_visual', 'data': {'preset': 'custom-svg', 'svgMarkup': WIDE, 'libraryId': 'tek_zon',
           'drawingOverrides': {'de': {'svgMarkup': GERMAN, 'svgMarkupMobile': 'no drawing', 'libraryId': 'tek_sonne'},
                                'fr': {'svgMarkup': GERMAN}, 'nl': {'svgMarkup': ''}, 'en': 'nothing'}}}
    data = model.normalize_block(raw, 'nl')['data']
    assert data['drawingOverrides'] == {'de': {'svgMarkup': model.sanitize_svg_markup(GERMAN), 'svgMarkupMobile': '',
                                               'libraryId': 'tek_sonne'}}
    older = model.normalize_block({'id': 'blk_a', 'type': 'custom_visual', 'data': {'preset': 'custom-svg', 'svgMarkup': WIDE}}, 'nl')
    assert 'drawingOverrides' not in older['data']
    # The drawing per language is no text to translate, and a stored one counts as a drawing of the course.
    course = {'modules': [{'steps': [{'blocks': [{'type': 'custom_visual', 'data': data}]}]}]}
    assert model.sanitize_svg_markup(GERMAN) in model.drawing_markups(course)
    # In a course, only for the languages it is translated into: never for its own language.
    def normalized(languages):
        course = model.normalize_expedition_payload({'title': 'Zon', 'defaultLanguage': 'nl', 'enabledLanguages': languages, 'modules': [{
            'id': 'mod_a', 'title': {'nl': 'A'}, 'steps': [{'id': 's1', 'title': {'nl': 'B'}, 'blocks': [{**raw, 'data': {
                **raw['data'], 'drawingOverrides': {lang: {'svgMarkup': GERMAN} for lang in ('nl', 'en', 'de')}}}]}]}]})
        return course, course['modules'][0]['steps'][0]['blocks'][0]['data'].get('drawingOverrides', {})
    every, overrides = normalized(['nl', 'de'])
    # Not for the course's own language, nor for English, whose course text is archived.
    assert set(overrides) == {'de'}
    assert not [key for key, _, _ in model._walk_localized_fields(every) if 'drawingOverrides' in key]
    # A language that is not offered now keeps its drawing, as it keeps its texts.
    assert set(normalized(['nl'])[1]) == {'de'}


def drawing_block(block_id='blk_zon', markup=WIDE, **data):
    return {'id': block_id, 'type': 'custom_visual',
            'data': {'preset': 'custom-svg', 'svgMarkup': markup, 'alt': {'nl': 'Een gele zon.'}, **data}}


def payload(blocks, title='Pijn begrijpen'):
    return {'title': title, 'defaultLanguage': 'nl', 'enabledLanguages': ['nl', 'de'], 'modules': [{
        'id': 'mod_a', 'title': {'nl': 'Station A'}, 'visibleToLearners': True,
        'steps': [{'id': 's1', 'title': {'nl': 'Het alarm'}, 'blocks': blocks}]}]}


def create(client, blocks, title='Pijn begrijpen', headers=ADMIN):
    made = client.post(LIBRARY, json=payload(blocks, title), headers=headers)
    assert made.status_code == 201, made.json
    return made.json['expedition']


def published(client, blocks, languages=('nl', 'de')):
    """A course whose every text has a German translation, shared with learners."""
    course = create(client, blocks)

    def translate(course):
        course['enabledLanguages'] = list(languages)
        for _, _, field in model._walk_localized_fields(course):
            if field.get('nl'):
                field['de'] = 'Übersetzt'
    course = edit(client, course['id'], translate)
    shared = client.post(f"{LIBRARY}/{course['id']}/sharing", headers=ADMIN, json={'action': 'update_public', 'enabled': True})
    assert shared.status_code == 200, shared.json
    return course, shared.json['share']['token']


def shown(course):
    return {block['id']: block['data'] for module in course['modules'] for step in module['steps'] for block in step['blocks']}


def test_a_course_whose_own_language_changes_keeps_each_drawing_for_its_language(course_host):
    client = course_host.client
    course, _ = published(client, [drawing_block('blk_zon', WIDE, libraryId='tek_zon',
                                                 drawingOverrides={'de': {'svgMarkup': GERMAN, 'libraryId': 'tek_sonne'}})])
    stale = None

    def to_german(draft):
        nonlocal stale
        draft['defaultLanguage'] = 'de'
        stale = json.loads(json.dumps(draft))
    switched = shown(edit(client, course['id'], to_german))['blk_zon']
    # German learners keep the German drawing, now the step's own; Dutch learners keep the Dutch one.
    assert switched['svgMarkup'] == model.sanitize_svg_markup(GERMAN) and switched['libraryId'] == 'tek_sonne'
    assert switched['drawingOverrides'] == {'nl': {'svgMarkup': model.sanitize_svg_markup(WIDE), 'svgMarkupMobile': '', 'libraryId': 'tek_zon'}}
    # An editor that still has the course as it was before saves it again: the same result, nothing lost.
    again = shown(edit(client, course['id'], lambda draft: draft.update(
        modules=stale['modules'], defaultLanguage='de')))['blk_zon']
    assert again == switched
