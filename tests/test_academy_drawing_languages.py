"""Drawings in more than one language: a section per language in the library, linked versions, the German drawings that
come with the Academy, and the drawing a step shows to learners of each language."""
import json
from pathlib import Path

from lecture_processor.domains.elearning import model
from lecture_processor.services import academy_drawing_library as library
from tests.test_academy_drawing_library import create, drawing_block, edit, from_courses, twice
from tests.test_academy_drawing_library import setup as setup_fixture  # noqa: F401
from tests.test_academy_drawings import API, FOLDERS, MANIFEST, WIDE, headers, library as library_fixture, listing  # noqa: F401
from tests.test_academy_server_audit import ADMIN, LIBRARY, academy  # noqa: F401

ROOT = Path(__file__).resolve().parents[1]
DRAWINGS_ROOT = ROOT / 'templates/xped_starters/drawings'
GERMAN = WIDE.replace('>Zon<', '>Sonne<')
SEEDED = 'academy_meta/drawings_seeded'
library_client = library_fixture


def code(name):
    return model.sanitize_svg_markup((DRAWINGS_ROOT / name).read_text(encoding='utf-8')) if name else ''


def entry(key):
    return next(item for item in MANIFEST['drawings'] if item['key'] == key)


# ---- The German drawings that come with the Academy ----

def test_every_drawing_that_comes_with_the_academy_has_a_german_version_linked_to_it():
    dutch = [item for item in MANIFEST['drawings'] if item.get('language', 'nl') == 'nl']
    german = {item['original']: item for item in MANIFEST['drawings'] if item.get('language') == 'de'}
    assert len(dutch) == len(german) == 24
    folders = {folder['key']: folder for folder in MANIFEST['folders']}
    for item in dutch:
        version = german[item['key']]
        # The same kind of drawing: a phone version where the Dutch one has one, in the German folder of its folder.
        assert bool(version['phone']) == bool(item['phone'])
        assert folders[version['folder']]['language'] == 'de' and version['folder'] == item['folder'] + '-de'
        assert version['title'] != item['title'] and version['alt'] != item['alt']
        for shape in ('wide', 'phone'):
            if not version[shape]:
                continue
            markup = code(version[shape])
            # A valid drawing that the course keeps as it is, no longer than a drawing may be.
            assert markup.startswith('<svg') and len(markup) <= model.MAX_SVG_CHARS
    # Words in the drawings are German: a few Dutch words that the Dutch drawings use are gone.
    texts = ' '.join(code(german[key]['wide']) for key in ('klap-op-straat', 'prikkel-naar-pijn', 'gewricht-en-autoband'))
    for word in ('Onverwacht', 'Doorgeven', 'Autoband'):
        assert word not in texts
    assert 'Weitergeben' in texts and 'Straße' in texts


def test_a_new_library_has_a_german_section_whose_drawings_link_to_the_dutch_ones(library_client):
    client, _ = library_client
    data = listing(client)
    by_id = {drawing['id']: drawing for drawing in data['drawings']}
    german = [drawing for drawing in data['drawings'] if drawing['language'] == 'de']
    assert len(german) == 24 and len(data['drawings']) == 48
    assert {folder['name'] for folder in data['folders'] if folder['language'] == 'de'} == {
        'Situation und Kontext', 'Das Alarmsystem', 'Körper und Bewegung', 'Das ganze Bild', 'Bilderfrage', 'Frühere Zeichnungen'}
    for drawing in german:
        dutch = by_id[drawing['linked']['nl']]
        assert dutch['language'] == 'nl' and dutch['linked'] == {'de': drawing['id']}
        assert drawing['builtInCode'] and dutch['builtInCode']
    straat = by_id['tek_klap-op-straat-de']
    assert straat['title'] == 'Derselbe Schlag auf der Straße' and straat['folder'] == 'map_context-de'


def seeded_before_german(db, **versions):
    """A library seeded before there were German drawings: only the Dutch drawings and folders, without languages.
    `versions` names drawings seeded at an earlier version, which the next visit brings up to date."""
    for row in db.list('academy_drawings', limit=None):
        if row.get('language') == 'de':
            db.delete('academy_drawings/' + row['_id'])
        else:
            db.put('academy_drawings/' + row['_id'], {key: value for key, value in row.items() if key not in ('_id', 'linked')})
    for row in db.list('academy_drawing_folders', limit=None):
        if row['_id'].endswith('-de'):
            db.delete('academy_drawing_folders/' + row['_id'])
    marker = db.get(SEEDED)
    db.put(SEEDED, {**marker, 'keys': [key for key in marker['keys'] if not key.endswith('-de')],
                    'folders': [key for key in marker['folders'] if not key.endswith('-de')],
                    'versions': {**marker['versions'], **versions}})


def test_a_library_from_before_gets_the_german_drawings_once_linked_to_its_dutch_ones(library_client):
    client, db = library_client
    listing(client)
    seeded_before_german(db)
    # An author changed a Dutch drawing and removed another one for good.
    assert client.put(API + '/tek_klap-in-de-ring', json={'title': 'Mijn ring', 'svgMarkup': WIDE}, headers=headers()).status_code == 200
    db.delete('academy_drawings/tek_knie-schade')

    data = listing(client)
    by_id = {drawing['id']: drawing for drawing in data['drawings']}
    assert len([drawing for drawing in data['drawings'] if drawing['language'] == 'de']) == 24
    assert by_id['tek_klap-in-de-ring']['linked'] == {'de': 'tek_klap-in-de-ring-de'}
    assert by_id['tek_klap-in-de-ring']['title'] == 'Mijn ring'
    assert by_id['tek_klap-in-de-ring-de']['linked'] == {'nl': 'tek_klap-in-de-ring'}
    # The German version of a drawing that is gone stands on its own.
    assert by_id['tek_knie-schade-de']['linked'] == {}
    # Once: a next visit writes nothing.
    writes = []
    real = db.atomic
    db.atomic = lambda operation: writes.append(operation) or real(operation)
    listing(client)
    assert writes == []


def test_an_improved_drawing_brought_up_to_date_keeps_its_new_link_and_an_authors_german_version_stays_linked(library_client):
    client, db = library_client
    listing(client)
    # Seeded before the German drawings, and before doorbijten-of-doseren was improved.
    seeded_before_german(db, **{'doorbijten-of-doseren': 1})
    # An author made a German version of one Dutch drawing in the meantime.
    mine = client.post(API + '/tek_klap-in-de-ring/versions', json={'language': 'de'}, headers=headers())
    assert mine.status_code == 201
    mine = mine.json['drawing']['id']

    listing(client)
    improved = db.get('academy_drawings/tek_doorbijten-of-doseren')
    assert improved['svgMarkup'] == code(entry('doorbijten-of-doseren')['wide'])
    assert improved['linked'] == {'de': 'tek_doorbijten-of-doseren-de'}
    assert db.get('academy_drawings/tek_doorbijten-of-doseren-de')['linked'] == {'nl': 'tek_doorbijten-of-doseren'}
    # The author's version stays the one the Dutch drawing links to; the German drawing of the Academy stands alone.
    assert db.get('academy_drawings/tek_klap-in-de-ring')['linked'] == {'de': mine}
    assert not db.get('academy_drawings/tek_klap-in-de-ring-de').get('linked')
    assert db.get(SEEDED)['versions']['doorbijten-of-doseren'] == 2


# ---- Sections, folders and linked versions in the library ----

def test_drawings_and_folders_without_a_language_are_dutch_and_folders_hold_one_language(library_client):
    client, db = library_client
    listing(client)
    db.put('academy_drawings/tek_older', {'title': 'Ouder', 'folder': '', 'alt': '', 'svgMarkup': WIDE, 'svgMarkupMobile': '',
                                         **library.hashes(WIDE, '')})
    assert next(item for item in listing(client)['drawings'] if item['id'] == 'tek_older')['language'] == 'nl'
    german = client.post(FOLDERS, json={'name': 'Meine Mappe', 'language': 'de'}, headers=headers())
    assert german.status_code == 201 and german.json['folder']['language'] == 'de'
    folder = german.json['folder']['id']
    # A German folder holds German drawings only.
    refused = client.post(API, json={'title': 'Zon', 'svgMarkup': WIDE, 'folder': folder}, headers=headers())
    assert refused.status_code == 404
    made = client.post(API, json={'title': 'Sonne', 'svgMarkup': GERMAN, 'folder': folder, 'language': 'de'}, headers=headers())
    assert made.status_code == 201 and made.json['drawing']['language'] == 'de'
    assert client.post(API, json={'title': 'X', 'svgMarkup': WIDE, 'language': 'fr'}, headers=headers()).status_code == 400
    # Saving keeps its language; moving it into a Dutch folder is refused.
    drawing_id = made.json['drawing']['id']
    saved = client.put(f'{API}/{drawing_id}', json={'title': 'Die Sonne', 'svgMarkup': GERMAN, 'folder': folder}, headers=headers())
    assert saved.status_code == 200 and saved.json['drawing']['language'] == 'de'
    assert client.put(f'{API}/{drawing_id}', json={'title': 'Die Sonne', 'svgMarkup': GERMAN, 'folder': 'map_context'},
                      headers=headers()).status_code == 404
    listed = {item['id']: item for item in listing(client)['folders']}
    assert listed[folder] == {'id': folder, 'name': 'Meine Mappe', 'language': 'de', 'count': 1}
    assert listed['map_context']['language'] == 'nl'


def test_a_german_version_is_a_linked_copy_and_removing_either_keeps_the_other(library_client):
    client, db = library_client
    listing(client)
    folder = client.post(FOLDERS, json={'name': 'Zee'}, headers=headers()).json['folder']['id']
    source = client.post(API, json={'title': 'Zon', 'svgMarkup': WIDE, 'folder': folder, 'alt': 'Een zon.'}, headers=headers()).json['drawing']
    made = client.post(f"{API}/{source['id']}/versions", json={'language': 'de'}, headers=headers())
    assert made.status_code == 201
    version = made.json['drawing']
    assert version['language'] == 'de' and version['linked'] == {'nl': source['id']}
    # A copy of the drawing, without a folder: the Dutch folder has no German one.
    assert version['svgMarkup'] == source['svgMarkup'] and version['title'] == 'Zon' and version['folder'] == ''
    assert db.get('academy_drawings/' + source['id'])['linked'] == {'de': version['id']}
    assert db.get('academy_drawings/' + source['id'])['updatedAt'] == source['updatedAt']
    # Asking again opens the version there is.
    again = client.post(f"{API}/{source['id']}/versions", json={'language': 'de'}, headers=headers())
    assert again.status_code == 200 and again.json['existing'] and again.json['drawing']['id'] == version['id']
    assert client.post(f"{API}/{source['id']}/versions", json={'language': 'nl'}, headers=headers()).status_code == 400

    # The author changes its words; the Dutch drawing stays as it was.
    changed = client.put(f"{API}/{version['id']}", json={'title': 'Sonne', 'svgMarkup': GERMAN, 'baseUpdatedAt': version['updatedAt']},
                         headers=headers())
    assert changed.status_code == 200 and changed.json['drawing']['linked'] == {'nl': source['id']}
    assert 'Sonne' not in db.get('academy_drawings/' + source['id'])['svgMarkup']

    # In the trash, the version still names the drawing; a new version may take its place.
    assert client.delete(f"{API}/{version['id']}", headers=headers()).status_code == 200
    assert next(item for item in listing(client)['drawings'] if item['id'] == source['id'])['linked'] == {'de': version['id']}
    replacement = client.post(f"{API}/{source['id']}/versions", json={'language': 'de'}, headers=headers()).json['drawing']
    assert replacement['id'] != version['id'] and db.get('academy_drawings/' + source['id'])['linked'] == {'de': replacement['id']}
    trashed = next(item for item in listing(client)['removed'] if item['id'] == version['id'])
    assert client.delete(f"{API}/{version['id']}/purge", json={'trashVersion': trashed['trashVersion']}, headers=headers()).status_code == 200
    # Removing the old version for good leaves the new link alone.
    assert db.get('academy_drawings/' + source['id'])['linked'] == {'de': replacement['id']}

    # Removing the Dutch drawing for good keeps its German version, without the link.
    assert client.delete(f"{API}/{source['id']}", headers=headers()).status_code == 200
    trashed = next(item for item in listing(client)['removed'] if item['id'] == source['id'])
    assert client.delete(f"{API}/{source['id']}/purge", json={'trashVersion': trashed['trashVersion']}, headers=headers()).status_code == 200
    kept = client.get(f"{API}/{replacement['id']}", headers=headers())
    assert kept.status_code == 200 and kept.json['drawing']['linked'] == {} and kept.json['drawing']['svgMarkup']


def test_a_version_starts_from_the_drawing_as_the_author_has_it_open_and_goes_to_the_german_folder(library_client):
    client, _ = library_client
    listing(client)
    made = client.post(f'{API}/tek_klap-in-de-ring/versions', json={'language': 'de'}, headers=headers())
    # A drawing that comes with the Academy has its German version already.
    assert made.status_code == 200 and made.json['drawing']['id'] == 'tek_klap-in-de-ring-de'
    source = client.post(API, json={'title': 'Ring', 'svgMarkup': WIDE, 'folder': 'map_context'}, headers=headers()).json['drawing']
    version = client.post(f"{API}/{source['id']}/versions", headers=headers(), json={
        'language': 'de', 'title': 'Ring', 'alt': 'Ein Ring.', 'svgMarkup': GERMAN, 'svgMarkupMobile': ''}).json['drawing']
    assert 'Sonne' in version['svgMarkup'] and version['alt'] == 'Ein Ring.' and version['folder'] == 'map_context-de'


def test_the_editor_finds_the_version_of_a_drawing_that_comes_with_the_academy_by_its_fingerprints(library_client):
    client, _ = library_client
    wide, upright = code(entry('klap-op-straat')['wide']), code(entry('klap-op-straat')['phone'])
    german = entry('klap-op-straat-de')
    both = library.fingerprint(wide) + '.' + library.fingerprint(upright)
    alone = library.fingerprint(wide) + '.'
    unknown = library.fingerprint(WIDE) + '.'
    answer = client.get(f'/api/academy/drawing-versions?language=de&prints={both},{alone},{unknown}')
    assert answer.status_code == 200
    versions = answer.json['versions']
    assert set(versions) == {both, alone}
    assert versions[both] == {'svgMarkup': code(german['wide']), 'svgMarkupMobile': code(german['phone'])}
    # A step without an upright drawing gets none.
    assert versions[alone]['svgMarkupMobile'] == ''
    assert client.get(f'/api/academy/drawing-versions?language=nl&prints={both}').json['versions'] == {}
    assert client.get('/api/academy/drawing-versions?language=xx').status_code == 400


# ---- The drawing a step shows in each language ----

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


def test_learners_and_the_live_session_see_the_version_of_each_language(academy):  # noqa: F811
    client = academy.client
    straat = entry('klap-op-straat')
    german = entry('klap-op-straat-de')
    older = next(item for item in MANIFEST['drawings'] if item.get('previous'))
    blocks = [
        drawing_block('blk_builtin', code(straat['wide']), svgMarkupMobile=code(straat['phone'])),
        drawing_block('blk_older', code(older['previous'][0])),
        drawing_block('blk_own', WIDE, drawingOverrides={'de': {'svgMarkup': GERMAN}}),
        drawing_block('blk_plain', WIDE.replace('>Zon</text>', '>24</text>')),
    ]
    course, token = published(client, blocks)
    public = shown(client.get('/api/elearning/public/' + token).json['expedition'])
    assert public['blk_builtin']['drawingOverrides'] == {'de': {'svgMarkup': code(german['wide']), 'svgMarkupMobile': code(german['phone'])}}
    # A course made with an earlier version of an improved drawing gets the German version of today.
    assert public['blk_older']['drawingOverrides']['de']['svgMarkup'] == code(entry(older['key'] + '-de')['wide'])
    assert public['blk_own']['drawingOverrides'] == {'de': {'svgMarkup': model.sanitize_svg_markup(GERMAN), 'svgMarkupMobile': ''}}
    assert 'drawingOverrides' not in public['blk_plain']
    # The course itself keeps only what the author chose.
    stored = shown(client.get(f"{LIBRARY}/{course['id']}", headers=ADMIN).json['expedition'])
    assert 'drawingOverrides' not in stored['blk_builtin']

    started = client.post(f"{LIBRARY}/{course['id']}/live-sessions", headers=ADMIN, json={})
    assert started.status_code in (200, 201), started.json
    live = {block['id']: block['data'] for slide in started.json['slides'] for block in slide.get('blocks', [])}
    assert live['blk_builtin']['drawingOverrides']['de']['svgMarkup'] == code(german['wide'])


def test_visible_drawing_words_count_once_until_the_last_phone_version_is_ready(academy):  # noqa: F811
    client = academy.client
    plain = WIDE.replace('>Zon</text>', '>24</text>')
    course, token = published(client, [drawing_block('blk_zon', plain, svgMarkupMobile=WIDE),
                                        drawing_block('blk_plain', plain)])
    eid = course['id']

    def check(missing):
        expected = ['nl'] if missing else ['nl', 'de']
        public = client.get('/api/elearning/public/' + token).json['expedition']
        assert public['enabledLanguages'] == expected
        view = client.get(f'/api/academy/courses/{eid}/workspace', headers=ADMIN).json
        coverage = view['coverage']['de']
        assert coverage['total'] - coverage['translated'] == missing
        assert coverage['drawingTotal'] == 1 and coverage['drawingsTranslated'] == 1 - missing
        assert view['course']['presentableLanguages'] == expected
        listed = client.get('/api/academy/translations', headers=ADMIN).json['courses']
        assert next(row for row in listed if row['id'] == eid)['languageCoverage']['de'] == coverage

    check(1)
    translated = submit_drawing(client, course, {'svgMarkup': plain, 'svgMarkupMobile': GERMAN})
    assert translated.status_code == 200
    check(0)


def test_missing_drawing_translation_in_a_hidden_station_does_not_block_german(academy):  # noqa: F811
    client = academy.client
    course, token = published(client, [drawing_block('blk_mixed', code(entry('klap-op-straat')['wide']), svgMarkupMobile=WIDE)])
    public = client.get('/api/elearning/public/' + token).json['expedition']
    assert public['enabledLanguages'] == ['nl']
    assert 'drawingOverrides' not in shown(public)['blk_mixed']

    def hide(exp):
        exp['modules'][0]['visibleToLearners'] = False
        exp['modules'].append({'id': 'visible', 'title': {'nl': 'De zon', 'de': 'Die Sonne'}, 'steps': []})
    edit(client, course['id'], hide)
    assert client.get('/api/elearning/public/' + token).json['expedition']['enabledLanguages'] == ['nl', 'de']


def test_a_course_without_its_german_translation_shows_learners_its_own_drawings(academy):  # noqa: F811
    client = academy.client
    straat = entry('klap-op-straat')
    course, token = published(client, [drawing_block('blk_builtin', code(straat['wide']))], languages=('nl',))
    public = client.get('/api/elearning/public/' + token).json['expedition']
    assert public['enabledLanguages'] == ['nl'] and 'drawingOverrides' not in shown(public)['blk_builtin']


def test_a_german_course_with_a_dutch_drawing_that_comes_with_the_academy_shows_it_in_german(academy):  # noqa: F811
    client = academy.client
    straat = entry('klap-op-straat')
    payload = {'title': 'Schmerz', 'defaultLanguage': 'de', 'enabledLanguages': ['de'], 'modules': [{
        'id': 'mod_a', 'title': {'de': 'Station A'}, 'visibleToLearners': True, 'steps': [{'id': 's1', 'title': {'de': 'Der Schlag'},
        'blocks': [drawing_block('blk_builtin', code(straat['wide']), alt={'de': 'Ein Schlag.'})]}]}]}
    course = client.post(LIBRARY, json=payload, headers=ADMIN).json['expedition']
    token = client.post(f"{LIBRARY}/{course['id']}/sharing", headers=ADMIN, json={'action': 'update_public', 'enabled': True}).json['share']['token']
    public = shown(client.get('/api/elearning/public/' + token).json['expedition'])
    assert public['blk_builtin']['drawingOverrides']['de']['svgMarkup'] == code(entry('klap-op-straat-de')['wide'])


def translator_link(client, store, course):
    url = f"{LIBRARY}/{course['id']}"
    grant = client.post(url + '/sharing', headers=ADMIN, json={
        'action': 'create_grant', 'role': 'translate', 'targetLanguage': 'de'}).json['grant']
    token = store.get('elearning_grants/' + grant['id'])['token']
    session = client.post('/api/elearning/grant-session', json={'token': token}).json
    return {'X-Elearning-Access': session['accessToken']}


def drawing_baseline(course, block='blk_zon'):
    data = shown(course)[block]
    source = {key: data[key] for key in ('svgMarkup', 'svgMarkupMobile', 'libraryId') if key in data}
    return {'source': source, 'target': data.get('drawingOverrides', {}).get('de')}


def submit_drawing(client, course, version, *, headers=ADMIN, block='blk_zon', **extra):
    return client.post(f"{LIBRARY}/{course['id']}/translations", headers=headers, json={
        'targetLanguage': 'de', 'mediaUpdates': {block: version},
        'originals': {'media': {block: drawing_baseline(course, block)}}, **extra,
    })


@twice
def test_author_and_invited_translator_compare_the_same_drawing_before_replacing_it(academy):  # noqa: F811
    client, store = academy.client, academy.store
    course = create(client, [drawing_block(agentBrief='Voor de auteur'), drawing_block('blk_lucht')])
    url = f"{LIBRARY}/{course['id']}"
    link = translator_link(client, store, course)
    guest = client.get(url, headers=link).json['expedition']
    first = {'svgMarkup': GERMAN, 'libraryId': 'tek_sonne', 'libraryUpdatedAt': 1797546492.908488}
    second = {'svgMarkup': GERMAN.replace('Sonne', 'Goldene Sonne')}
    author = submit_drawing(client, course, first)
    assert author.status_code == 200
    assert drawing_baseline(author.json['expedition'])['target']['libraryUpdatedAt'] == first['libraryUpdatedAt']
    # A different drawing can still be translated from the original revision.
    other = submit_drawing(client, guest, second, headers=link, block='blk_lucht')
    assert other.status_code == 200
    retry = submit_drawing(client, course, first)
    assert retry.status_code == 200 and retry.json['unchanged']
    assert retry.json['expedition']['revision'] == other.json['expedition']['revision']

    before = store.get('elearning_expeditions/' + course['id'])
    refused = submit_drawing(client, guest, second, headers=link, textUpdates={'mod.mod_a.title': 'Station B'},
                             originals={'media': {'blk_zon': drawing_baseline(guest)},
                                        'text': {'mod.mod_a.title': {'source': 'Station A', 'target': ''}}})
    assert refused.status_code == 409
    assert refused.json['conflicts'] == {'text': [], 'media': ['blk_zon']}
    current = refused.json['expedition']
    assert current['role'] == 'translate' and 'agentBrief' not in shown(current)['blk_zon']
    assert drawing_baseline(current)['target'] == drawing_baseline(author.json['expedition'])['target']
    assert store.get('elearning_expeditions/' + course['id']) == before
    # Choosing the draft is valid against this version, but cannot overwrite another later edit.
    saved = submit_drawing(client, current, second, headers=link)
    assert saved.status_code == 200 and 'Goldene Sonne' in drawing_baseline(saved.json['expedition'])['target']['svgMarkup']
    assert submit_drawing(client, current, first, headers=link).status_code == 409


def test_a_drawing_changes_if_only_the_phone_or_library_version_changes(academy):  # noqa: F811
    client = academy.client
    drawn = {'svgMarkup': GERMAN, 'svgMarkupMobile': GERMAN, 'libraryId': 'tek_sonne'}
    course = create(client, [drawing_block(libraryId='tek_zon', drawingOverrides={'de': drawn})])
    mobile = {**drawn, 'svgMarkupMobile': GERMAN.replace('Sonne', 'Morgensonne')}
    first = submit_drawing(client, course, mobile)
    assert first.status_code == 200
    assert submit_drawing(client, course, None).status_code == 409
    linked = submit_drawing(client, first.json['expedition'], {**mobile, 'libraryId': 'tek_morgen'})
    assert linked.status_code == 200
    assert submit_drawing(client, first.json['expedition'], drawn).status_code == 409
    removed = submit_drawing(client, linked.json['expedition'], None)
    assert removed.status_code == 200 and drawing_baseline(removed.json['expedition'])['target'] is None
    assert submit_drawing(client, linked.json['expedition'], None).json['unchanged']
    assert submit_drawing(client, linked.json['expedition'], drawn).status_code == 409


def test_changed_source_and_removed_drawings_do_not_take_a_stale_translation(academy):  # noqa: F811
    client = academy.client
    course = create(client, [drawing_block()])
    changed = edit(client, course['id'], lambda draft: shown(draft)['blk_zon'].update(svgMarkupMobile=WIDE))
    refused = submit_drawing(client, course, {'svgMarkup': GERMAN})
    assert refused.status_code == 409 and refused.json['conflicts']['media'] == ['blk_zon']
    assert drawing_baseline(refused.json['expedition']) == drawing_baseline(changed)
    edit(client, course['id'], lambda draft: shown(draft)['blk_zon'].update(preset='breathing-circle'))
    gone = submit_drawing(client, changed, {'svgMarkup': GERMAN})
    assert gone.status_code == 409 and gone.json['conflicts']['media'] == ['blk_zon']


def test_older_drawing_editor_can_retry_but_needs_to_reload_before_replacing_a_drawing(academy):  # noqa: F811
    client = academy.client
    course = create(client, [drawing_block()])
    old = {'text': {}, 'media': {}}
    first = {'svgMarkup': GERMAN}
    saved = submit_drawing(client, course, first, originals=old)
    assert saved.status_code == 200
    assert submit_drawing(client, course, first, originals=old).json['unchanged']
    for version in (None, {'svgMarkup': GERMAN.replace('Sonne', 'Wolke')}):
        for lang, prompt in [('nl', 'Kopieer eerst'), ('de', 'Kopieren Sie zuerst')]:
            client.set_cookie('xped-language', lang)
            refused = submit_drawing(client, course, version, originals=old)
            assert refused.status_code == 409 and prompt in refused.json['error']
            # No comparison payload. Older tabs would show only a discard button for a drawing.
            assert 'conflicts' not in refused.json
    current = client.get(f"{LIBRARY}/{course['id']}", headers=ADMIN).json['expedition']
    assert current['revision'] == saved.json['expedition']['revision']


def test_lecture_processor_keeps_its_drawing_translation_api(setup_fixture):  # noqa: F811
    client, _ = setup_fixture
    course = create(client, [drawing_block(drawingOverrides={'de': {'svgMarkup': GERMAN}})])
    saved = client.post(f"{LIBRARY}/{course['id']}/translations", headers=ADMIN, json={
        'targetLanguage': 'de', 'mediaUpdates': {'blk_zon': None}})
    assert saved.status_code == 200 and 'drawingOverrides' not in shown(saved.json['expedition'])['blk_zon']


def test_a_drawing_chosen_while_translating_is_kept_for_that_language_only(academy):  # noqa: F811
    client = academy.client
    course, _ = published(client, [drawing_block('blk_zon', WIDE)])
    url = f"{LIBRARY}/{course['id']}/translations"
    saved = client.post(url, headers=ADMIN, json={'targetLanguage': 'de', 'textUpdates': {}, 'originals': {'text': {}, 'media': {}},
                                                  'mediaUpdates': {'blk_zon': {'svgMarkup': GERMAN, 'libraryId': 'tek_sonne'}}})
    assert saved.status_code == 200, saved.json
    data = shown(saved.json['expedition'])['blk_zon']
    assert data['svgMarkup'] == model.sanitize_svg_markup(WIDE)
    assert data['drawingOverrides'] == {'de': {'svgMarkup': model.sanitize_svg_markup(GERMAN), 'svgMarkupMobile': '', 'libraryId': 'tek_sonne'}}
    # The German drawing also stands in the German section of the library, from this course.
    kept = [row for row in from_courses(academy.store).values() if row.get('language') == 'de']
    assert len(kept) == 1 and kept[0]['folder'] == library.auto_folder('de') and kept[0]['svgMarkup'] == model.sanitize_svg_markup(GERMAN)
    assert academy.store.get('academy_drawing_folders/' + library.auto_folder('de'))['language'] == 'de'
    # Not a drawing: refused, and nothing changes.
    refused = client.post(url, headers=ADMIN, json={'targetLanguage': 'de', 'originals': {'text': {}, 'media': {}},
                                                    'mediaUpdates': {'blk_zon': {'svgMarkup': 'no drawing'}}})
    assert refused.status_code == 400
    # Back to the course's own drawing.
    back = submit_drawing(client, saved.json['expedition'], None)
    assert back.status_code == 200 and 'drawingOverrides' not in shown(back.json['expedition'])['blk_zon']
    # The course's own language shows the step's drawing: no drawing for it.
    own = client.post(url, headers=ADMIN, json={'targetLanguage': 'nl', 'originals': {'text': {}, 'media': {}},
                                                'mediaUpdates': {'blk_zon': {'svgMarkup': GERMAN}}})
    assert own.status_code == 400


def test_switching_german_off_and_on_again_keeps_its_drawings_and_learners_only_get_offered_languages(academy):  # noqa: F811
    client = academy.client
    course, token = published(client, [drawing_block('blk_zon', WIDE, drawingOverrides={'de': {'svgMarkup': GERMAN}})])
    german = model.sanitize_svg_markup(GERMAN)

    def languages(*codes):
        return edit(client, course['id'], lambda draft: draft.update(enabledLanguages=list(codes)))
    off = languages('nl')
    assert shown(off)['blk_zon']['drawingOverrides']['de']['svgMarkup'] == german
    public = client.get('/api/elearning/public/' + token).json['expedition']
    assert public['enabledLanguages'] == ['nl'] and not shown(public)['blk_zon'].get('drawingOverrides')
    on = languages('nl', 'de')
    assert shown(on)['blk_zon']['drawingOverrides']['de']['svgMarkup'] == german
    public = client.get('/api/elearning/public/' + token).json['expedition']
    assert shown(public)['blk_zon']['drawingOverrides']['de']['svgMarkup'] == german


def test_a_course_whose_own_language_changes_keeps_each_drawing_for_its_language(academy):  # noqa: F811
    client = academy.client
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


def test_a_version_made_on_saving_goes_to_the_folder_the_author_chose(library_client):
    client, _ = library_client
    listing(client)
    source = client.post(API, json={'title': 'Ring', 'svgMarkup': WIDE, 'folder': 'map_context'}, headers=headers()).json['drawing']
    url = f"{API}/{source['id']}/versions"
    made = client.post(url, headers=headers(), json={'language': 'de', 'title': 'Ring', 'svgMarkup': GERMAN, 'folder': ''})
    # Without a folder, as chosen.
    assert made.status_code == 201 and made.json['drawing']['folder'] == ''
    # Once there is a version, another one made at the same time does not replace it.
    again = client.post(url, headers=headers(), json={'language': 'de', 'title': 'Ring 2', 'svgMarkup': GERMAN, 'folder': 'map_alarm-de'})
    assert again.status_code == 409 and again.json['code'] == 'version_exists'
    other = client.post(API, json={'title': 'Zee', 'svgMarkup': WIDE}, headers=headers()).json['drawing']
    chosen = client.post(f"{API}/{other['id']}/versions", headers=headers(),
                         json={'language': 'de', 'title': 'Meer', 'svgMarkup': GERMAN, 'folder': 'map_alarm-de'})
    assert chosen.status_code == 201 and chosen.json['drawing']['folder'] == 'map_alarm-de'
    # A Dutch folder is no place for a German drawing.
    third = client.post(API, json={'title': 'Wolk', 'svgMarkup': WIDE}, headers=headers()).json['drawing']
    assert client.post(f"{API}/{third['id']}/versions", headers=headers(),
                       json={'language': 'de', 'title': 'Wolke', 'svgMarkup': GERMAN, 'folder': 'map_alarm'}).status_code == 404


def test_a_drawing_from_a_translator_link_is_not_kept_in_the_authors_library(academy):  # noqa: F811
    client, store = academy.client, academy.store
    course, _ = published(client, [drawing_block('blk_zon', WIDE)])
    link = translator_link(client, store, course)
    saved = client.post(f"{LIBRARY}/{course['id']}/translations", headers=link, json={
        'targetLanguage': 'de', 'originals': {'text': {}, 'media': {}}, 'mediaUpdates': {'blk_zon': {'svgMarkup': GERMAN}}})
    assert saved.status_code == 200, saved.json
    assert shown(saved.json['expedition'])['blk_zon']['drawingOverrides']['de']['svgMarkup'] == model.sanitize_svg_markup(GERMAN)
    assert not [row for row in from_courses(store).values() if row.get('language') == 'de']


def test_keeping_a_slide_drawing_in_another_languages_section_gives_it_an_entry_of_its_own(academy):  # noqa: F811
    client, store = academy.client, academy.store
    course = create(client, [drawing_block('blk_zon', WIDE)])
    listing_answer = client.get('/api/academy/drawings', headers=ADMIN)
    assert listing_answer.status_code == 200
    automatic = library.auto_id(f"{course['id']}:blk_zon")
    assert store.get('academy_drawings/' + automatic)['autoKey'] == f"{course['id']}:blk_zon"
    origin = {'course': course['id'], 'block': 'blk_zon'}
    # Asked for the German section: a German entry of its own, in a German folder; the Dutch entry stays as it was.
    german = client.post('/api/academy/drawings', headers=ADMIN, json={
        'title': 'Sonne', 'svgMarkup': WIDE, 'folder': 'map_context-de', 'language': 'de', 'fromSlide': origin})
    assert german.status_code == 201, german.json
    assert german.json['drawing']['id'] != automatic and german.json['drawing']['language'] == 'de'
    assert store.get('academy_drawings/' + automatic).get('autoKey') and library.language_of(store.get('academy_drawings/' + automatic)) == 'nl'
    # In its own section the entry it got by itself becomes the author's.
    dutch = client.post('/api/academy/drawings', headers=ADMIN, json={
        'title': 'Zon', 'svgMarkup': WIDE, 'folder': 'map_context', 'fromSlide': origin})
    assert dutch.status_code == 201 and dutch.json['drawing']['id'] == automatic
    assert 'autoKey' not in store.get('academy_drawings/' + automatic)


def test_a_german_course_keeps_its_drawings_in_the_german_section(academy):  # noqa: F811
    client = academy.client
    payload = {'title': 'Schmerz', 'defaultLanguage': 'de', 'enabledLanguages': ['de'], 'modules': [{
        'id': 'mod_a', 'title': {'de': 'Station A'}, 'visibleToLearners': True, 'steps': [{'id': 's1', 'title': {'de': 'Die Sonne'},
        'blocks': [drawing_block('blk_zon', GERMAN, alt={'de': 'Eine Sonne.'})]}]}]}
    assert client.post(LIBRARY, json=payload, headers=ADMIN).status_code == 201
    kept = list(from_courses(academy.store).values())
    assert len(kept) == 1 and kept[0]['language'] == 'de' and kept[0]['folder'] == 'map_uit-cursussen-de'
    assert kept[0]['title'] == 'Die Sonne' and kept[0]['alt'] == 'Eine Sonne.'
    names = academy.store.get('academy_drawing_folders/map_uit-cursussen-de')['names']
    assert names == {'nl': 'Uit cursussen', 'de': 'Aus Kursen'}


def test_a_drawing_for_a_language_shows_as_a_changed_drawing_in_the_course_history():
    from lecture_processor.domains.elearning import versions
    from tests.test_academy_versions import _course, _module, _rows, _stepdoc

    def course(**data):
        block = {'id': 'b1', 'type': 'custom_visual', 'data': {'preset': 'custom-svg', 'svgMarkup': WIDE, **data}}
        return _course(_module('m1', 'Begin', _stepdoc('s1', 'De zon', block)))
    rows = _rows(versions.compare(course(), course(drawingOverrides={'de': {'svgMarkup': GERMAN}})))
    assert [(place, row['type']) for place, row in rows] == [('De zon', 'drawing')]
    # A German drawing replaced by another one is a changed drawing too, not replaced media.
    other = GERMAN.replace('Sonne', 'Die Sonne')
    rows = _rows(versions.compare(course(drawingOverrides={'de': {'svgMarkup': GERMAN}}), course(drawingOverrides={'de': {'svgMarkup': other}})))
    assert [(place, row['type']) for place, row in rows] == [('De zon', 'drawing')]


def test_an_earlier_version_named_by_its_wide_drawing_matches_on_that_drawing_alone():
    older = next(item for item in MANIFEST['drawings'] if item.get('previous'))
    earlier = code(older['previous'][0])
    # Whatever upright drawing the step has, the earlier wide drawing is the Academy's.
    assert library.built_in_version(earlier, WIDE, 'de')['svgMarkup'] == code(entry(older['key'] + '-de')['wide'])
    current = code(entry('klap-op-straat')['wide'])
    # Today's drawings keep checking their upright drawing.
    assert library.built_in_version(current, WIDE, 'de') is None
