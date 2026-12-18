"""Saving in the editor: a refused save says where and why, the reply says how full the course is,
and the check before deleting counts answers to several questions at once."""
import json
import shutil
import subprocess
from copy import deepcopy
from pathlib import Path

import pytest

from lecture_processor.domains.elearning import model
from tests.test_academy_drawings import API as DRAWINGS
from tests.test_academy_drawings import WIDE
from tests.test_academy_drawings import headers as drawing_headers
from tests.test_academy_drawings import library as library_fixture
from tests.test_elearning_api import _create_sample, _post_pilot_response, auth_headers
from tests.test_elearning_api import setup as setup_fixture
from tests.support.academy_analytics import academy_studio as academy_studio_fixture

setup = setup_fixture
library = library_fixture
academy_studio = academy_studio_fixture


def _editing(client):
    exp = _create_sample(client)
    url = '/api/elearning/expeditions/' + exp['id']
    lease = client.post(url + '/lease', headers=auth_headers(), json={'action': 'acquire'}).json
    return exp, url, lease['lease_token']


def _save(client, url, exp, token, **extra):
    return client.put(url, headers=auth_headers(), json={**exp, 'lease_token': token, 'base_revision': exp['revision'], **extra})


def test_a_refused_save_names_the_field_its_limit_and_leaves_the_course_as_it_was(setup):
    client, _ = setup
    exp, url, token = _editing(client)
    changed = deepcopy(exp)
    changed['modules'][0]['steps'][0]['blocks'].append({'id': 'blk_table', 'type': 'data_table', 'data': {
        'columns': [{'id': 'col_a', 'label': {'nl': 'Aantal'}}],
        'rows': [{'id': 'row_a', 'label': {'nl': 'Rij'}, 'values': ['x' * 41]}]}})
    refused = _save(client, url, changed, token)
    assert refused.status_code == 400
    assert refused.json['error_code'] == 'size_limit'
    assert refused.json['field'] == ['modules', 0, 'steps', 0, 'blocks', 2, 'data', 'rows', 0, 'values', 0]
    assert (refused.json['kind'], refused.json['limit'], refused.json['length']) == ('text', 40, 41)
    assert client.get(url, headers=auth_headers()).json['expedition']['revision'] == exp['revision']


def test_a_save_reports_how_full_the_stored_course_is(setup):
    client, _ = setup
    exp, url, token = _editing(client)
    exp['title'] = 'Nieuwe titel'
    full = _save(client, url, exp, token)
    assert full.status_code == 200
    assert full.json['documentLimit'] == 1024 * 1024 - 8192
    assert 0 < full.json['documentBytes'] < full.json['documentLimit']
    saved = full.json['expedition']
    compact = _save(client, url, saved, token, compactReply=True)
    assert compact.json['unchanged'] is True and compact.json['documentBytes'] > 0


def test_a_figure_number_stored_per_language_by_an_earlier_editor_saves_again(setup):
    client, _ = setup
    exp, url, token = _editing(client)
    exp['modules'][0]['steps'][0]['blocks'].append(
        {'id': 'blk_figure', 'type': 'stat_highlight', 'data': {'value': {'nl': '45%', 'en': '', 'de': ''}, 'percent': 45}})
    saved = _save(client, url, exp, token)
    assert saved.status_code == 200
    assert saved.json['expedition']['modules'][0]['steps'][0]['blocks'][2]['data']['value'] == '45%'


def test_deleting_several_questions_counts_people_who_answered_any_of_them(academy_studio):
    client, _ = academy_studio
    exp = _create_sample(client)
    responses = f"/api/elearning/public/{exp['share']['token']}/responses"
    for session in ('session_one', 'session_two'):
        sent = _post_pilot_response(client, responses, json={'sessionId': session, 'language': 'nl', 'answers': {'blk_mf': 'myth'},
                                                              'visitedStepIds': ['stp_1']})
        assert sent.status_code == 200
    url = f"/api/elearning/expeditions/{exp['id']}/outline-results"
    assert client.get(url + '?block=blk_vid', headers=auth_headers()).json == {'answers': 0}
    assert client.get(url + '?block=blk_vid&block=blk_mf', headers=auth_headers()).json == {'answers': 2}


def test_the_drawings_library_refuses_code_that_is_too_long_once_it_is_cleaned(library):
    client, _ = library
    # Each <rect/> becomes <rect /> when cleaned: under the limit as pasted, over it as stored.
    pasted = WIDE.replace('</svg>', '<rect/>' * 6350 + '</svg>')
    assert len(pasted) <= model.MAX_SVG_CHARS < len(model.sanitize_svg_markup(pasted))
    response = client.post(DRAWINGS, json={'title': 'Zon', 'svgMarkup': pasted}, headers=drawing_headers())
    assert response.status_code == 400 and '45000' in response.json['error']


NODE = shutil.which('node')
ROOT = Path(__file__).resolve().parents[1]
PLAIN = {'value', 'speakerName', 'agentBrief', 'sourceUrl', 'url', 'heroVideoUrl', 'contact', 'authorNotes', 'cell'}
# A video link of the full length is no video link, so only the refusal above the limit is checked.
VIDEO = {'url', 'heroVideoUrl'}


def _editor_limits():
    script = "process.stdout.write(JSON.stringify(require('./static/js/elearning-model.js').LIMITS))"
    return json.loads(subprocess.run([NODE, '-e', script], cwd=ROOT, check=True, capture_output=True, text=True).stdout)


def _text(key, length):
    if key in ('sourceUrl', 'url'):
        return 'https://example.org/' + 'a' * (length - 20)
    return 'x' * length if key in PLAIN else {'nl': 'x' * length}


def _places(limits):
    """Every limited text of the editor, as (limit, where it goes in a course, how to put a text there)."""
    for btype, fields in limits['blocks'].items():
        for key, limit in fields.items():
            def put(exp, text, btype=btype, key=key):
                data = {'preset': 'percentage'} if btype == 'custom_visual' else {}
                if key in ('mythLabel', 'factLabel'):
                    data['answerPair'] = 'custom'
                exp['modules'][0]['steps'][0]['blocks'] = [{'id': 'blk_x', 'type': btype, 'data': {**data, key: text}}]
            yield limit, key, put, ['modules', 0, 'steps', 0, 'blocks', 0, 'data', key]
    for key, limit in limits['startPage'].items():
        if key == 'highlight':
            yield limit, key, lambda exp, text: exp['startPage'].update(highlights=[{'id': 'hl_x', 'text': text}]), \
                ['startPage', 'highlights', 0, 'text']
        else:
            yield limit, key, lambda exp, text, key=key: exp['startPage'].update({key: text}), ['startPage', key]
    for key, limit in limits['module'].items():
        yield limit, key, lambda exp, text, key=key: exp['modules'][0].update({key: text}), ['modules', 0, key]
    for key in ('title', 'authorNotes', 'presenterNotes', 'phoneText'):
        yield limits['step'][key], key, lambda exp, text, key=key: exp['modules'][0]['steps'][0].update({key: text}), \
            ['modules', 0, 'steps', 0, key]
    for key in ('label', 'feedback'):
        def put(exp, text, key=key):
            exp['modules'][0]['steps'][0]['blocks'] = [{'id': 'blk_q', 'type': 'mcq', 'data': {'options': [{'id': 'opt_a', key: text}]}}]
        yield limits['entry'][key], key, put, ['modules', 0, 'steps', 0, 'blocks', 0, 'data', 'options', 0, key]
    for key in ('question', 'lowLabel', 'highLabel', 'postTitle'):
        def put(exp, text, key=key):
            # A post's title is only kept next to the post.
            exp['modules'][0]['steps'][0]['blocks'] = [{'id': 'blk_b', 'type': 'balance_scale', 'data': {'factors': [
                {'id': 'fac_a', 'post': 'C9xAbcD', key: text}]}}]
        yield limits['entry'][key], key, put, ['modules', 0, 'steps', 0, 'blocks', 0, 'data', 'factors', 0, key]
    yield limits['entry']['detail'], 'detail', lambda exp, text: exp['modules'][0]['steps'][0].update(blocks=[
        {'id': 'blk_h', 'type': 'hotspot', 'data': {'pins': [{'id': 'pin_a', 'detail': text}]}}]), \
        ['modules', 0, 'steps', 0, 'blocks', 0, 'data', 'pins', 0, 'detail']
    yield limits['entry']['citation'], 'citation', lambda exp, text: exp['modules'][0]['steps'][0].update(blocks=[
        {'id': 'blk_s', 'type': 'sources', 'data': {'items': [{'id': 'src_a', 'citation': text}]}}]), \
        ['modules', 0, 'steps', 0, 'blocks', 0, 'data', 'items', 0, 'citation']
    for key in ('detail', 'alt'):
        def put(exp, text, key=key):
            exp['modules'][0]['steps'][0]['blocks'] = [{'id': 'blk_p', 'type': 'image_cards', 'data': {'options': [{'id': 'opt_a', key: text}]}}]
        yield limits['picture'][key], key, put, ['modules', 0, 'steps', 0, 'blocks', 0, 'data', 'options', 0, key]
    yield limits['tableCell'], 'cell', lambda exp, text: exp['modules'][0]['steps'][0].update(blocks=[
        {'id': 'blk_t', 'type': 'data_table', 'data': {'columns': [{'id': 'col_a'}], 'rows': [{'id': 'row_a', 'values': [text]}]}}]), \
        ['modules', 0, 'steps', 0, 'blocks', 0, 'data', 'rows', 0, 'values', 0]
    for key, limit in limits['takeaway'].items():
        def put(exp, text, key=key):
            exp['startPage']['takeaway'] = {key: text} if key == 'note' else {'help': [{'id': 'opt_h', key: text}]}
        yield limit, key, put, ['startPage', 'takeaway', key] if key == 'note' else ['startPage', 'takeaway', 'help', 0, key]


@pytest.mark.skipif(not NODE, reason='reading the editor limits needs Node')
def test_the_editor_stops_every_text_at_the_length_the_server_keeps():
    checked = 0
    for limit, key, put, path in _places(_editor_limits()):
        fits = model.build_default_expedition()
        put(fits, _text(key, limit))
        if key not in VIDEO:
            model.validate_authored_expedition(fits, academy=True)
        over = model.build_default_expedition()
        put(over, _text(key, limit + 1))
        with pytest.raises(model.CourseSizeLimit) as refused:
            model.validate_authored_expedition(over, academy=True)
        expected = path + ['nl'] if key not in PLAIN else path
        assert refused.value.field == expected and refused.value.limit == limit, (key, refused.value.field, refused.value.limit)
        checked += 1
    assert checked > 80


def test_half_of_a_character_is_left_out_instead_of_failing_the_save(setup):
    # A browser that cuts a text between the two halves of an emoji leaves one half behind.
    assert model.safe_text('Pijn \ud83d en meer') == 'Pijn  en meer'
    assert model.normalize_localized({'nl': 'Kop \ude00'})['nl'] == 'Kop '
    client, db = setup
    exp, url, token = _editing(client)
    exp['modules'][0]['steps'][0]['title']['nl'] = 'Stap \ud83d een'
    saved = _save(client, url, exp, token)
    assert saved.status_code == 200
    assert db.get('elearning_expeditions/' + exp['id'])['modules'][0]['steps'][0]['title']['nl'] == 'Stap  een'


def test_a_large_course_is_measured_once_per_save(monkeypatch):
    from lecture_processor.repositories import elearning_repo

    encoded, bounds = [], []
    original, bound = elearning_repo._helpers.encode_dict, elearning_repo._upper_size_bound
    # Count whole documents only; nested maps are encoded along the way.
    monkeypatch.setattr(elearning_repo._helpers, 'encode_dict',
                        lambda fields: (encoded.append(1) if 'modules' in fields else None) or original(fields))
    monkeypatch.setattr(elearning_repo, '_upper_size_bound', lambda fields: bounds.append(1) or bound(fields))
    # Storing measures the course once; the size in the reply reuses that measurement.
    course = {'modules': [{'text': 'x' * 900_000}]}
    elearning_repo.document_fields(course)
    size = elearning_repo.document_size(course)
    assert (len(bounds), len(encoded)) == (1, 1) and 900_000 < size < elearning_repo.DOCUMENT_LIMIT
    # A document that was not stored in this request is measured on its own.
    assert elearning_repo.document_size({'modules': [{'text': 'x' * 900_000}]}) == size and len(bounds) == 2


def test_feedback_text_follows_the_course_and_its_translation_without_changing_collection(academy_studio):
    client, _ = academy_studio
    exp, url, token = _editing(client)
    exp['startPage']['feedback'] = {'title': {'nl': 'Uw indruk', 'de': 'Ihr Eindruck'}, 'other': 'Not a question'}
    saved = _save(client, url, exp, token)
    assert saved.status_code == 200
    stored = client.get(url, headers=auth_headers()).json['expedition']
    form = stored['startPage']['feedback']
    assert set(form) == set(model.FEEDBACK_FIELDS) and form['title']['de'] == 'Ihr Eindruck'
    assert stored['share']['collectPilotFeedback'] == exp['share']['collectPilotFeedback']
    csv = client.get(url + '/translations/export.csv?source=nl&target=de', headers=auth_headers())
    assert csv.status_code == 200 and 'startPage.feedback.title' in csv.text and 'Ihr Eindruck' in csv.text
    form['thanks'] = {'nl': 'x' * 301}
    refused = _save(client, url, stored, token)
    assert refused.status_code == 400
    assert refused.json['field'] == ['startPage', 'feedback', 'thanks', 'nl']
    assert 'feedback' not in model.normalize_expedition_payload(exp)['startPage']
