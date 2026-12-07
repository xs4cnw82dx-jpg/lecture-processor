"""Drawings that come with the Academy: a course made from a starter finds its drawings in the library, and an improved
drawing reaches libraries that were filled with its earlier version, unless an author changed it there."""
import json
from pathlib import Path

from lecture_processor.domains.elearning import model
from lecture_processor.services import academy_drawing_library as auto
from tests.test_academy_drawings import API, MANIFEST, headers, library, listing  # noqa: F401 (fixture)

ROOT = Path(__file__).resolve().parents[1]
SEEDED = 'academy_meta/drawings_seeded'
IMPROVED = [entry for entry in MANIFEST['drawings'] if int(entry.get('version') or 1) > 1]
OLD = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="#FAF8F4"/></svg>'


def starter_drawings(name):
    course = json.loads((ROOT / 'templates/xped_starters' / name).read_text(encoding='utf-8'))
    course = course.get('expedition', course)
    return [block['data'] for module in course['modules'] for step in module['steps'] for block in step.get('blocks', [])
            if block.get('type') == 'custom_visual' and (block.get('data') or {}).get('preset') == 'custom-svg']


def file_markup(entry):
    return model.sanitize_svg_markup((ROOT / 'templates/xped_starters/drawings' / entry['wide']).read_text(encoding='utf-8'))


def test_every_drawing_of_the_company_starter_is_one_the_library_already_has():
    drawings = starter_drawings('bedrijven-fysiek.json')
    assert len(drawings) == 4
    built_in = auto._built_in()
    # A saved course holds the cleaned code, so that is what the library compares.
    assert all(auto.fingerprint(model.sanitize_svg_markup(data['svgMarkup'])) in built_in for data in drawings)
    assert {entry['key'] for entry in IMPROVED} == {
        'autoband-en-gewricht-oud', 'sterke-rug', 'poortwachter-ruggenmerg', 'doorbijten-of-doseren'}


def test_an_improved_drawing_replaces_its_earlier_version_once_unless_an_author_changed_it(library):  # noqa: F811
    client, db = library
    listing(client)
    # A library filled before the drawings were improved: earlier code, and no versions in the marker.
    edited = IMPROVED[0]['key']
    for entry in IMPROVED:
        path = 'academy_drawings/tek_' + entry['key']
        db.put(path, dict(db.get(path), svgMarkup=OLD, **auto.hashes(OLD, '')))
    # An author renames one of them in the library, which makes it theirs.
    renamed = client.put(API + '/tek_' + edited, json={'title': 'Mijn versie', 'svgMarkup': OLD}, headers=headers())
    assert renamed.status_code == 200
    marker = db.get(SEEDED)
    db.put(SEEDED, {key: value for key, value in marker.items() if key != 'versions'})

    listing(client)
    for entry in IMPROVED:
        row = db.get('academy_drawings/tek_' + entry['key'])
        if entry['key'] == edited:
            # Saving cleans the code, as every save does; the earlier drawing stays.
            assert row['svgMarkup'] == model.sanitize_svg_markup(OLD) and row['title'] == 'Mijn versie'
            continue
        assert row['svgMarkup'] == file_markup(entry)
        assert row['markupHash'] == auto.fingerprint(file_markup(entry))
        # Only the code changes: its title, folder and description stay as they were.
        assert row['title'] == entry['title'] and row['folder'] == 'map_' + entry['folder'] and row['updatedBy'] == 'xPED'
    assert all(db.get(SEEDED)['versions'][entry['key']] == 2 for entry in IMPROVED)

    # It happens once: a later visit writes nothing, also after the earlier code came back by hand.
    db.put('academy_drawings/tek_' + IMPROVED[1]['key'], dict(db.get('academy_drawings/tek_' + IMPROVED[1]['key']), svgMarkup=OLD))
    writes = []
    real = db.atomic
    db.atomic = lambda operation: writes.append(operation) or real(operation)
    listing(client)
    assert writes == [] and db.get('academy_drawings/tek_' + IMPROVED[1]['key'])['svgMarkup'] == OLD


def test_a_new_library_gets_the_improved_drawings_and_their_versions_at_once(library):  # noqa: F811
    client, db = library
    drawings = {drawing['id']: drawing for drawing in listing(client)['drawings']}
    for entry in IMPROVED:
        assert drawings['tek_' + entry['key']]['svgMarkup'] == file_markup(entry)
    assert all(db.get(SEEDED)['versions'][entry['key']] == 2 for entry in IMPROVED)


def test_a_removed_improved_drawing_stays_removed_and_restores_as_the_new_version(library):  # noqa: F811
    client, db = library
    listing(client)
    entry = IMPROVED[2]
    path = 'academy_drawings/tek_' + entry['key']
    assert client.delete(API + '/tek_' + entry['key'], headers=headers()).status_code == 200
    db.put(path, dict(db.get(path), svgMarkup=OLD, updatedBy='xPED'))
    db.put(SEEDED, dict(db.get(SEEDED), versions={}))
    listing(client)
    row = db.get(path)
    assert row.get('deletedAt') and row['svgMarkup'] == file_markup(entry)
    assert 'tek_' + entry['key'] in {drawing['id'] for drawing in listing(client)['removed']}
