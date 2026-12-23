"""Course files and stored courses with something else in a place than belongs there."""
import csv
import io

import pytest

from tests.support.elearning_studio import ADMIN, LIBRARY, make_course, store_edit


def _course(*blocks, **fields):
    return {'title': 'Bestand', 'defaultLanguage': 'nl', 'enabledLanguages': ['nl', 'de'], 'modules': [
        {'id': 'mod-1', 'title': {'nl': 'Station'}, 'steps': [{'id': 'stp-1', 'title': {'nl': 'Stap'}, 'blocks': list(blocks)}]}], **fields}


def _import(client, course):
    preview = client.post('/api/elearning/import-preview', json=course, headers=ADMIN)
    assert preview.status_code == 200, preview.json
    made = client.post(LIBRARY, json=course, headers=ADMIN)
    assert made.status_code == 201, made.json
    return made.json['expedition']


def _blocks(course):
    return [block['data'] for block in course['modules'][0]['steps'][0]['blocks']]


@pytest.mark.parametrize(('kind', 'field'), [('data_table', 'rows'), ('profile_form', 'questions'), ('profile_form', 'options')])
@pytest.mark.parametrize('value', [7, 1.5, True])
def test_a_value_that_is_no_list_leaves_the_entries_empty_as_in_other_blocks(course_host, kind, field, value):
    data = {'columns': [{'id': 'kol-1', 'label': 'Kolom'}], 'questions': [{'id': 'vraag-1', 'label': 'Vraag'}], field: value}
    [stored] = _blocks(_import(course_host.client, _course({'id': 'blok-1', 'type': kind, 'data': data})))
    assert stored[field] == []


@pytest.mark.parametrize('junk', [['Let op'], {'tekst': 'Let op'}, [], {}])
def test_a_list_or_an_object_never_becomes_the_text_people_read(course_host, junk):
    course = _import(course_host.client, _course(
        {'id': 'blok-1', 'type': 'callout', 'data': {'title': {'nl': junk, 'de': 'Achtung'}, 'body': {'nl': 'Rust helpt.'}}},
        {'id': 'blok-2', 'type': 'story', 'data': {'speakerName': junk, 'quote': {'nl': 'Ik slaap weer.'}}},
        {'id': 'blok-3', 'type': 'data_table', 'data': {'columns': [{'id': 'kol-1', 'label': 'Kolom'}],
                                                       'rows': [{'id': 'rij-1', 'label': 'Rij', 'values': [junk]}]}},
        {'id': 'blok-4', 'type': 'video', 'data': {'url': 'https://youtu.be/dQw4w9WgXcQ', 'mediaOverrides': {'de': {'url': junk}}}}))
    callout, story, table, video = _blocks(course)
    assert (callout['title']['nl'], callout['title']['de'], callout['body']['nl']) == ('', 'Achtung', 'Rust helpt.')
    assert (story['speakerName'], story['quote']['nl']) == ('', 'Ik slaap weer.')
    assert table['rows'][0]['values'] == ['']
    assert video['videoId'] == 'dQw4w9WgXcQ' and video['mediaOverrides'] == {}


def test_a_number_as_text_stays_readable(course_host):
    course = _import(course_host.client, _course(
        {'id': 'blok-1', 'type': 'callout', 'data': {'title': {'nl': 2026}}},
        {'id': 'blok-2', 'type': 'data_table', 'data': {'columns': [{'id': 'kol-1', 'label': {'nl': 5}}],
                                                       'rows': [{'id': 'rij-1', 'label': 'Rij', 'values': [37.5]}]}}))
    callout, table = _blocks(course)
    assert callout['title']['nl'] == '2026'
    assert (table['columns'][0]['label']['nl'], table['rows'][0]['values']) == ('5', ['37.5'])


# What a stored course may lack or hold instead, and the Dutch texts its translation file must still have.
def _no_start_page(course):
    course.pop('startPage')


def _review_is_a_list(course):
    course['modules'][0]['title'] = {'nl': 'Station A', 'de': '', 'en': '', '_review': ['de']}


def _plain_or_partial_texts(course):
    module = course['modules'][0]
    module['title'] = 'Station A'
    module.pop('subtitle')
    module['steps'][1]['title'] = {'nl': 'Uitleg'}
    module['steps'][0]['blocks'][0]['data']['statement'] = {'nl': 'Pijn is altijd schade.'}
    module['steps'][0]['blocks'][1]['data']['question'] = 'Welke woorden?'


def _text_is_a_number(course):
    course['modules'][0]['title'] = {'nl': 'Station A', 'de': 7, 'en': None}


DAMAGE = [_no_start_page, _review_is_a_list, _plain_or_partial_texts, _text_is_a_number]
TEXTS = {'mod.mod_a.title': 'Station A', 'mod.mod_a.stp.s1.title': 'Vraag', 'mod.mod_a.stp.s2.title': 'Uitleg',
         'mod.mod_a.stp.s1.blk.mf1.statement': 'Pijn is altijd schade.', 'mod.mod_a.stp.s1.blk.wc1.question': 'Welke woorden?'}


def _export(client, course_id):
    response = client.get(f'{LIBRARY}/{course_id}/translations/export.csv?target=de', headers=ADMIN)
    assert response.status_code == 200, response.json
    headers, *rows = csv.reader(io.StringIO(response.data.decode('utf-8-sig')))
    return headers, rows


@pytest.mark.parametrize('damage', DAMAGE, ids=lambda change: change.__name__.strip('_'))
def test_a_damaged_course_gives_a_translation_file_with_every_text_that_can_come_back(course_host, damage):
    client = course_host.client
    course = make_course(client)
    store_edit(course_host.store, course['id'], damage)
    before = course_host.store.get('elearning_expeditions/' + course['id'])
    headers, rows = _export(client, course['id'])
    assert {row[0]: row[headers.index('nl')] for row in rows if row[0] in TEXTS} == TEXTS
    # Making the file changes nothing in the stored course.
    assert course_host.store.get('elearning_expeditions/' + course['id']) == before

    for row in rows:
        row[headers.index('target_de')] = 'DE ' + row[headers.index('nl')]
    sheet = io.StringIO()
    csv.writer(sheet).writerows([headers, *rows])
    done = client.post(f"{LIBRARY}/{course['id']}/translations/import?target=de", headers=ADMIN, json={'csv': sheet.getvalue()})
    assert done.status_code == 200, done.json
    assert done.json['appliedCount'] == len(rows)
    headers, rows = _export(client, course['id'])
    texts = {row[0]: (row[headers.index('nl')], row[headers.index('target_de')]) for row in rows if row[0] in TEXTS}
    assert texts == {key: (text, 'DE ' + text) for key, text in TEXTS.items()}


@pytest.mark.parametrize('damage', [
    lambda course: course['modules'].insert(0, None),
    lambda course: course['modules'][0]['steps'][0]['blocks'][0].pop('type'),
], ids=['station-is-nothing', 'block-without-type'])
def test_a_course_that_cannot_be_read_refuses_the_file_and_stays_as_it_was(course_host, damage):
    client = course_host.client
    course = make_course(client)
    store_edit(course_host.store, course['id'], damage)
    before = course_host.store.get('elearning_expeditions/' + course['id'])
    export = client.get(f"{LIBRARY}/{course['id']}/translations/export.csv?target=de", headers=ADMIN)
    upload = client.post(f"{LIBRARY}/{course['id']}/translations/import?target=de", headers=ADMIN,
                         json={'csv': 'field_key,target_de\r\nmod.mod_a.title,Station\r\n'})
    for refused in (export, upload):
        assert refused.status_code == 409
        assert 'damaged' in refused.json['error']
    assert course_host.store.get('elearning_expeditions/' + course['id']) == before


def _video(url, **data):
    return {'id': 'film-1', 'type': 'video', 'data': {'url': url, 'title': {'nl': 'Film'}, **data}}


@pytest.mark.parametrize(('block', 'field'), [
    ({'type': 'myth_fact', 'data': {'sourceUrl': 'https://[abc'}}, lambda data: data['sourceUrl']),
    ({'type': 'stat_highlight', 'data': {'sourceUrl': 'https://[abc'}}, lambda data: data['sourceUrl']),
    ({'type': 'sources', 'data': {'items': [{'id': 'bron-1', 'citation': 'Boek', 'url': 'https://[abc'}]}},
     lambda data: data['items'][0]['url']),
], ids=['myth', 'figure', 'source-list'])
def test_a_source_link_that_is_no_address_is_left_out(course_host, block, field):
    [stored] = _blocks(_import(course_host.client, _course({'id': 'blok-1', **block})))
    assert field(stored) == ''


@pytest.mark.parametrize('data', [{'url': 'https://[abc'},
                                  {'url': 'https://youtu.be/dQw4w9WgXcQ', 'mediaOverrides': {'de': {'url': 'https://[abc'}}}])
def test_a_video_link_that_is_no_address_is_refused_with_a_reason(course_host, data):
    course = _course(_video(**data))
    for url in ('/api/elearning/import-preview', LIBRARY):
        refused = course_host.client.post(url, json=course, headers=ADMIN)
        assert refused.status_code == 400
        assert 'video URL' in refused.json['error']


def test_a_video_with_its_own_link_in_every_language_is_no_text_to_translate(course_host):
    links = {'nl': 'dQw4w9WgXcQ', 'en': 'aqz-KE-bpKQ', 'de': 'M7lc1UVf-VE'}
    made = _import(course_host.client, _course(_video('https://youtu.be/dQw4w9WgXcQ', mediaOverrides={
        lang: {'url': 'https://youtu.be/' + video} for lang, video in links.items()})))
    headers, rows = _export(course_host.client, made['id'])
    prefix = 'mod.mod-1.stp.stp-1.blk.film-1.'
    assert {row[0]: row[headers.index('nl')] for row in rows if row[0].startswith(prefix)} == {prefix + 'title': 'Film'}
    done = course_host.client.post(f"{LIBRARY}/{made['id']}/translations", headers=ADMIN,
                                   json={'targetLanguage': 'de', 'textUpdates': {prefix + 'title': 'Der Film'}})
    assert done.status_code == 200, done.json
    [video] = _blocks(done.json['expedition'])
    assert video['title']['de'] == 'Der Film'
    assert {lang: item['videoId'] for lang, item in video['mediaOverrides'].items()} == links


@pytest.mark.parametrize('sent', [['Achtung'], {'de': 'Achtung'}, [], {}])
def test_a_translation_that_is_no_text_is_refused_and_the_saved_one_stays(course_host, sent):
    client = course_host.client
    course = make_course(client)
    url, key = f"{LIBRARY}/{course['id']}/translations", 'mod.mod_a.title'
    assert client.post(url, headers=ADMIN, json={'targetLanguage': 'de', 'textUpdates': {key: 'Bahnhof A'}}).status_code == 200
    before = course_host.store.get('elearning_expeditions/' + course['id'])
    refused = client.post(url, headers=ADMIN, json={'targetLanguage': 'de', 'textUpdates': {key: sent}})
    assert refused.status_code == 400
    assert course_host.store.get('elearning_expeditions/' + course['id']) == before
    # An empty text still takes a translation away.
    assert client.post(url, headers=ADMIN, json={'targetLanguage': 'de', 'textUpdates': {key: ''}}).status_code == 200


def test_a_text_without_languages_keeps_the_words_of_the_course_language(course_host):
    course = _import(course_host.client, _course(
        {'id': 'blok-1', 'type': 'story', 'data': {'speakerName': {'nl': 'Anna', 'de': 'Anne'}}},
        {'id': 'blok-2', 'type': 'data_table', 'data': {'columns': [{'id': 'kol-1', 'label': 'Kolom'}],
                                                       'rows': [{'id': 'rij-1', 'label': 'Rij', 'values': [{'nl': '37%'}]}]}}))
    story, table = _blocks(course)
    assert (story['speakerName'], table['rows'][0]['values']) == ('Anna', ['37%'])


def test_a_jump_whose_answer_is_no_text_is_left_out(course_host):
    course = _course({'id': 'blok-1', 'type': 'scale', 'data': {'min': 0, 'max': 10}})
    steps = course['modules'][0]['steps']
    steps.append({'id': 'stp-2', 'title': {'nl': 'Verder'}, 'blocks': []})
    rule = {'blockId': 'blok-1', 'operator': 'lte', 'targetStepId': 'stp-2'}
    steps[0]['branching'] = [{**rule, 'value': [3]}, {**rule, 'value': 4}]
    [kept] = _import(course_host.client, course)['modules'][0]['steps'][0]['branching']
    assert kept['value'] == '4'


@pytest.mark.parametrize('damage', [
    lambda course: course.update(startPage=['Keep this introduction']),
    lambda course: course['startPage'].update(feedback=['Keep these questions']),
    lambda course: course['modules'][0].update(steps='Keep the steps'),
])
def test_a_translation_does_not_replace_unreadable_course_sections(course_host, damage):
    client = course_host.client
    course = make_course(client)
    store_edit(course_host.store, course['id'], damage)
    before = course_host.store.get('elearning_expeditions/' + course['id'])
    refused = client.post(f"{LIBRARY}/{course['id']}/translations", headers=ADMIN,
                          json={'targetLanguage': 'de', 'textUpdates': {'mod.mod_a.title': 'Station'}})
    assert refused.status_code == 409
    assert course_host.store.get('elearning_expeditions/' + course['id']) == before
