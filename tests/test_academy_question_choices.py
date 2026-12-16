"""Statement labels are presentation text. Reusable scales belong to the editor who saved them."""
import csv
import io

import pytest

from tests.test_academy_server_audit import ADMIN, LIBRARY, TOKEN, academy as academy_fixture, accounts as account_fixture, make_course, who
from tests.test_academy_workbook import _block, _create, _export, _rows, _text

academy = academy_fixture
accounts = account_fixture

SCALE = {'name': 'Inspanning', 'min': 0, 'max': 3,
         'minLabel': _text('Rust', 'Ruhe'), 'maxLabel': _text('Heel zwaar', 'Sehr schwer')}


def _presets(course):
    return '/api/academy/courses/' + course['id'] + '/scale-presets'


def test_author_download_and_deletion_only_touch_their_own_scales(accounts):
    client, store, user = accounts
    own = f"academy_users/{user['uid']}/meta/scale-presets"
    other = 'academy_users/colleague/meta/scale-presets'
    store.put(own, {'presets': [SCALE]})
    store.put(other, {'presets': [{**SCALE, 'name': 'Different'}]})
    assert client.get('/api/academy/account/export', headers=TOKEN).json['scalePresets'] == [SCALE]
    assert client.post('/api/academy/account/delete', json={'confirmUid': user['uid']}, headers=TOKEN).json == {'complete': True}
    assert not store.get(own) and store.get(other)['presets'][0]['name'] == 'Different'


@pytest.mark.parametrize('academy', ['retried'], indirect=True)
def test_presets_are_private_to_each_editor_and_writes_keep_stale_tabs_from_overwriting(academy):
    client = academy.client
    course = make_course(client)
    other = make_course(client)
    first, second = _presets(course), _presets(other)
    api = LIBRARY + '/' + course['id']
    for uid, role in [('colleague', 'edit'), ('reader', 'translate')]:
        assert client.post(api + '/sharing', headers=ADMIN, json={
            'action': 'add_member', 'email': uid + '@example.test', 'role': role}).status_code == 200
    before = client.get(api, headers=ADMIN).json['expedition']
    assert client.get(first).status_code == 401
    for headers in [who('reader'), who('unrelated')]:
        assert client.get(first, headers=headers).status_code == 403
        assert client.post(first, headers=headers, json=SCALE).status_code == 403
    response = client.post(first, headers=ADMIN, json={**SCALE, 'uid': 'colleague', 'question': 'private'})
    assert response.status_code == 201
    saved, = response.json['presets']
    assert saved == {**SCALE, 'id': saved['id'], 'revision': 1}
    assert client.get(second, headers=ADMIN).json['presets'] == [saved]
    editor = who('colleague')
    assert client.get(first, headers=editor).json['presets'] == []
    assert client.post(first, headers=editor, json=SCALE).status_code == 201
    assert client.put(first + '/' + saved['id'], headers=editor, json=saved).status_code == 404
    assert client.delete(first + '/' + saved['id'], headers=editor, json=saved).status_code == 404
    path = second + '/' + saved['id']
    update = {**saved, 'name': 'Belasting', 'max': 5, 'maxLabel': _text('Druk', 'Druck')}
    assert client.put(path, headers=ADMIN, json=update).json['presets'] == [{**update, 'revision': 2}]
    assert client.put(path, headers=ADMIN, json=saved).status_code == 409
    assert client.delete(path, headers=ADMIN, json=saved).status_code == 409
    assert client.delete(path, headers=ADMIN, json={'revision': 2}).json['presets'] == []
    assert client.get(first, headers=ADMIN).json['presets'] == []
    assert len(client.get(first, headers=editor).json['presets']) == 1
    assert client.get(api, headers=ADMIN).json['expedition'] == before
    academy.store.put('account_deletions/colleague', {'status': 'deleting'})
    assert client.post(first, headers=editor, json=SCALE).status_code == 409


def test_private_scale_rejects_bad_names_ranges_and_labels(academy):
    client = academy.client
    path = _presets(make_course(client))
    saved = client.post(path, headers=ADMIN, json=SCALE).json['presets']
    for invalid in ({'name': ' '}, {'name': ' inspanning '}, {'name': 'a' * 81}, {'maxLabel': {'nl': []}},
                    {'minLabel': {'de': 'a' * 201}}, {'max': 4}, {'max': 5.0}, {'min': -1}, {'min': False}):
        assert client.post(path, headers=ADMIN, json={**SCALE, **invalid}).status_code == 400
    assert client.get(path, headers=ADMIN).json['presets'] == saved


def test_statement_translation_changes_only_the_displayed_choices(academy):
    client = academy.client
    block = _block('myth_fact', statement=_text('Een stelling'), answerPair='custom',
                   correctAnswer='fact', mythLabel=_text('Nee'), factLabel=_text('Ja'))
    path = LIBRARY + '/' + _create(client, [block], 'hybrid')
    key = 'mod.m1.stp.s1.blk.q_myth_fact.'
    texts = {key + 'mythLabel': 'Nein', key + 'factLabel': 'Ja'}
    assert client.post(path + '/translations', headers=ADMIN,
                       json={'targetLanguage': 'de', 'textUpdates': texts}).status_code == 200
    saved = client.get(path, headers=ADMIN).json['expedition']['modules'][0]['steps'][0]['blocks'][0]
    assert saved['data']['mythLabel']['de'] == 'Nein'
    assert saved['data']['mythLabel']['nl'] == 'Nee'
    assert saved['data']['correctAnswer'] == 'fact'
    for field, status in (('correctAnswer', 409), ('answerPair', 409), ('mythLabel', 400)):
        assert client.post(path + '/translations', headers=ADMIN, json={
            'targetLanguage': 'de', 'textUpdates': {key + field: 'a' * 81},
            'originals': {'text': {key + 'mythLabel': {'source': 'Nee', 'target': 'Nein'}}}}).status_code == status


@pytest.mark.parametrize('language,people,correct,first,second', [
    ('nl', 'Deelnemers', 'Goed', 'Niet waar', 'Licht'),
    ('de', 'Teilnehmende', 'Richtig', 'Falsch', 'Leicht'),
])
def test_two_statement_pairs_export_existing_codes_without_changing_scores(academy, language, people, correct, first, second):
    truth = _block('myth_fact', statement=_text('A'), correctAnswer='myth', answerPair='truth')
    custom = {**_block('myth_fact', statement=_text('B'), correctAnswer='fact', answerPair='custom',
                       mythLabel=_text('Zwaar', 'Schwer'), factLabel=_text('Licht', 'Leicht')), 'id': 'q_second'}
    old = {**_block('myth_fact', statement=_text('C'), correctAnswer='myth'), 'id': 'q_old'}
    book, url = _export(academy, [truth, custom, old], [
        {'answers': {'q_myth_fact': 'myth', 'q_second': 'fact', 'q_old': 'myth'}},
        {'answers': {'q_myth_fact': 'fact', 'q_second': 'myth', 'q_old': 'fact'}},
    ], language=language)
    participant = next(row for row in _rows(book[people]) if row['1. A'] == first)
    assert participant[correct] == 3 and participant['2. B'] == second
    assert participant['3. C'] == ('Mythos' if language == 'de' else 'Fabel')
    csv_bytes = academy.client.get(url + 'csv', headers=ADMIN).data
    records = list(csv.DictReader(io.StringIO(csv_bytes.decode('utf-8-sig')), delimiter=';'))
    assert {(row['1. A'], row['2. B']) for row in records} == {('Niet waar', 'Licht'), ('Waar', 'Zwaar')}
    if language == 'nl':
        assert [row['Juiste antwoorden'] for row in _rows(book['Vraaganalyse'])] == [first, second, 'Fabel']
        assert {row['Antwoord'] for row in _rows(book['Per vraag'])} == {'Niet waar', 'Waar', 'Licht', 'Zwaar', 'Fabel', 'Feit'}


@pytest.mark.parametrize('upper', [3, 5, 10])
def test_scale_range_and_zero_scores_in_question_analysis_and_ratings(academy, upper):
    scale = _block('scale', question=_text('A'), min=0, max=upper, minLabel=SCALE['minLabel'], maxLabel=SCALE['maxLabel'])
    book, _ = _export(academy, [scale], [{'answers': {'q_scale': score}} for score in [0, upper]] + [{'answers': {}}])
    rating, = _rows(book['Schaalvragen'])
    assert (rating['Ondergrens'], rating['Bovengrens'], rating['Gemiddelde']) == (0, upper, upper / 2)
    assert f'0–{upper}' in str(_rows(book['Vraaganalyse'])[0])
    assert {row['1. A'] for row in _rows(book['Deelnemers'])} == {0, upper, None}
