"""Version history: one kept version per edited hour, what changed in it, and a copy of it."""
import csv
import io
import json
import zlib
from copy import deepcopy
from datetime import datetime

import pytest
from PIL import Image

from lecture_processor.domains.elearning import model, versions
from lecture_processor.domains.elearning.reporting import ZONE
from lecture_processor.services import academy_versions, elearning_service as service, elearning_storage
from tests.test_academy_server_audit import ADMIN, LIBRARY, academy, make_course, who  # noqa: F401
from tests.test_elearning_api import _create_sample, auth_headers
from tests.test_elearning_api import setup as lecture_processor_setup

setup = lecture_processor_setup

EDITOR, TRANSLATOR, OUTSIDER = who('editor'), who('translator'), who('outsider')
# Each scenario also runs with every transaction run twice, as Firestore does after a conflict.
retried = pytest.mark.parametrize('academy', ['single', 'retried'], indirect=True)


def at(monkeypatch, year, month, day, hour, minute=0, fold=0):
    moment = datetime(year, month, day, hour, minute, tzinfo=ZONE, fold=fold).timestamp()
    monkeypatch.setattr(service, 'now', lambda: moment)
    return moment


def save(client, eid, change, headers=ADMIN):
    lease = client.post(f'{LIBRARY}/{eid}/lease', headers=headers, json={'action': 'acquire'})
    assert lease.status_code == 200 and lease.json['granted'], lease.json
    course = client.get(f'{LIBRARY}/{eid}', headers=headers).json['expedition']
    change(course)
    saved = client.put(f'{LIBRARY}/{eid}', headers=headers,
                       json={**course, 'lease_token': lease.json['lease_token'], 'base_revision': course['revision']})
    assert saved.status_code == 200, saved.json
    # The server counts once the answer is sent, as a server closes a sent response.
    saved.close()
    client.post(f'{LIBRARY}/{eid}/lease', headers=headers, json={'action': 'release'})
    return saved.json


def retitle(text):
    def change(course):
        course['modules'][0]['steps'][1]['title']['nl'] = text
    return change


def kept(store, eid):
    return {row['day']: row for row in store.list('elearning_versions', 'expedition_id', eid, limit=None)}


def all_versions(client, eid):
    url = f'/api/academy/courses/{eid}/versions'
    page = client.get(url, headers=ADMIN).json
    entries = page['versions']
    while page.get('before'):
        page = client.get(url, headers=ADMIN, query_string={'before': page['before']}).json
        entries.extend(page['versions'])
    return entries


def versions_api(client, eid, headers=ADMIN):
    return client.get(f'/api/academy/courses/{eid}/versions', headers=headers)


@retried
def test_hourly_saves_keep_the_last_edit_of_every_changed_hour_and_the_day_end(academy, monkeypatch):  # noqa: F811
    client, store = academy.client, academy.store
    at(monkeypatch, 2026, 12, 8, 10)
    eid = make_course(client)['id']
    save(client, eid, retitle('Ochtend'))
    morning = at(monkeypatch, 2026, 12, 8, 10, 52)
    save(client, eid, retitle('Laatste ochtendversie'))
    # Empty saves and the clock alone do not retire a version.
    at(monkeypatch, 2026, 12, 8, 11)
    save(client, eid, lambda _: None)
    assert kept(store, eid) == {}
    evening = at(monkeypatch, 2026, 12, 8, 23, 30)
    save(client, eid, retitle('Avond'))
    assert [v['savedAt'] for v in all_versions(client, eid)] == [evening, morning]
    night = at(monkeypatch, 2026, 12, 9, 1, 30)
    save(client, eid, retitle('Nacht'))
    at(monkeypatch, 2026, 12, 9, 9)
    reply = save(client, eid, retitle('Volgende dag'))
    assert not {'_versionDay', '_editedAt'} & set(reply['expedition'])
    entries = all_versions(client, eid)
    assert len(entries) == 4 and len({item['id'] for item in entries}) == 4
    assert entries[0]['today'] is True and entries[0]['summary'] == {'changes': 1, 'steps': 1}
    assert [entry['day'] for entry in entries[1:]] == ['2026-12-08'] * 3
    assert [entry['savedAt'] for entry in entries[1:]] == [night, evening, morning]
    assert [entry['first'] for entry in entries] == [False, False, False, True]
    assert entries[1]['summary'] == {'changes': 1, 'steps': 1}
    base = f'/api/academy/courses/{eid}/versions'
    for entry, title in zip(entries[1:], ('Nacht', 'Avond', 'Laatste ochtendversie'), strict=True):
        copied = client.post(base + '/' + entry['id'] + '/copy', headers=ADMIN, json={})
        assert copied.json['expedition']['modules'][0]['steps'][1]['title']['nl'] == title
    # The existing URL for the end of the day still resolves to its latest version.
    assert client.get(base + '/2026-12-08', headers=ADMIN).json['version']['id'] == entries[1]['id']
    assert client.get(base + '/' + entries[1]['id'], headers=ADMIN).json['previous']['id'] == entries[2]['id']
    at(monkeypatch, 2026, 12, 11, 8)
    save(client, eid, retitle('Donderdag'))
    assert [entry['day'] for entry in all_versions(client, eid)] == ['2026-12-11', '2026-12-09', *(['2026-12-08'] * 3)]


@retried
def test_an_unchanged_save_or_another_setting_keeps_no_version(academy, monkeypatch):  # noqa: F811
    client, store = academy.client, academy.store
    at(monkeypatch, 2026, 12, 8, 10)
    eid = make_course(client)['id']
    at(monkeypatch, 2026, 12, 9, 10)
    save(client, eid, lambda course: None)
    # Sharing and team changes are no content edits.
    assert client.post(f'{LIBRARY}/{eid}/sharing', headers=ADMIN, json={'action': 'update_public', 'enabled': True}).status_code == 200
    assert client.post(f'{LIBRARY}/{eid}/sharing', headers=ADMIN,
                       json={'action': 'add_member', 'email': 'editor@example.test', 'role': 'edit'}).status_code == 200
    assert kept(store, eid) == {}
    assert versions_api(client, eid).json['versions'] == []


@pytest.mark.parametrize('moment, day', [
    # Clocks go forward at 02:00 on 29 March: 01:59 still belongs to the 28th, 03:00 starts the 29th.
    ((2026, 3, 29, 1, 59, 0), '2026-03-28'),
    ((2026, 3, 29, 3, 0, 0), '2026-03-29'),
    # Clocks go back at 03:00 on 25 October, so 02:30 happens twice; both belong to the 25th.
    ((2026, 10, 25, 1, 59, 0), '2026-10-24'),
    ((2026, 10, 25, 2, 30, 0), '2026-10-25'),
    ((2026, 10, 25, 2, 30, 1), '2026-10-25'),
    ((2026, 12, 31, 23, 59, 0), '2026-12-31'),
    ((2027, 1, 1, 1, 59, 0), '2026-12-31'),
])
def test_an_edit_day_runs_from_two_to_two_amsterdam_time(moment, day):
    year, month, date, hour, minute, fold = moment
    assert versions.edit_day(datetime(year, month, date, hour, minute, tzinfo=ZONE, fold=fold).timestamp()) == day


def test_the_two_oclock_boundary_holds_on_the_night_the_clocks_go_forward(academy, monkeypatch):  # noqa: F811
    client, store = academy.client, academy.store
    at(monkeypatch, 2026, 3, 28, 22)
    eid = make_course(client)['id']
    at(monkeypatch, 2026, 3, 29, 1, 59)
    save(client, eid, retitle('Laat'))
    assert len(kept(store, eid)) == 1
    # 03:00 summer time is one minute after 01:59 winter time, and a new edit day.
    at(monkeypatch, 2026, 3, 29, 3, 0)
    save(client, eid, retitle('Vroeg'))
    assert [entry['day'] for entry in all_versions(client, eid)] == ['2026-03-29', '2026-03-28', '2026-03-28']


def test_feedback_history_names_each_edit_and_ignores_blank_fields_on_an_older_course(academy, monkeypatch):  # noqa: F811
    client = academy.client
    at(monkeypatch, 2026, 12, 8, 10)
    eid = make_course(client)['id']
    at(monkeypatch, 2026, 12, 8, 11)
    blank = {'title': {'nl': '', 'de': ''}}
    save(client, eid, lambda course: course['startPage'].update(feedback=blank))
    assert not all_versions(client, eid)
    feedback = {'title': {'nl': 'Jouw ervaring'}, 'thanks': {'nl': 'Bedankt!'}, 'comment': {'de': 'Wie war es?'}}
    save(client, eid, lambda course: course['startPage'].update(feedback=feedback))
    detail = versions_api(client, eid).json['currentDetail']
    assert [group['kind'] for group in detail['groups']] == ['feedback']
    rows = detail['groups'][0]['changes']
    assert [(row['field'], row['words']) for row in rows if row['type'] == 'text'] == [
        ('title', [['+', 'Jouw ervaring']]), ('thanks', [['+', 'Bedankt!']]),
    ]
    assert {'type': 'translation', 'language': 'de', 'count': 1} in rows
    save(client, eid, lambda course: course['startPage'].update(feedback=blank))
    assert versions_api(client, eid).json['currentDetail'] is None


def test_feedback_history_distinguishes_template_defaults_from_an_explicit_translation(academy, monkeypatch):  # noqa: F811
    client = academy.client
    at(monkeypatch, 2026, 12, 8, 10)
    initial = make_course(client)
    legacy = deepcopy(initial)
    del legacy['startPage']['feedback']
    assert not versions.content_changed(legacy, initial)
    assert versions.compare(legacy, initial)['groups'] == []
    title = {'nl': 'Hoe was de expeditie voor u?', 'de': ''}
    first = save(client, initial['id'], lambda course: course['startPage']['feedback'].update(title=title))['expedition']
    at(monkeypatch, 2026, 12, 8, 11)
    target = initial['startPage']['feedback']['title']['de']
    second = save(client, initial['id'], lambda course: course['startPage']['feedback']['title'].update(de=target))['expedition']
    assert versions.content_changed(first, second)
    assert versions_api(client, initial['id']).json['currentDetail']['groups'] == [
        {'kind': 'feedback', 'changes': [{'type': 'translation', 'language': 'de', 'count': 1}]}
    ]


def test_feedback_history_preserves_literal_questions_and_ignores_blank_languages(academy, monkeypatch):  # noqa: F811
    client = academy.client
    at(monkeypatch, 2026, 12, 8, 10)
    eid = make_course(client)['id']
    save(client, eid, lambda course: course['startPage'].update(feedback={'intro': {'nl': 'Welkom'}}))
    at(monkeypatch, 2026, 12, 8, 11)
    save(client, eid, lambda course: course['startPage']['feedback'].update(
        intro={'nl': 'Welkom', 'de': ' '}, title={'nl': '\n\u00a0'}))
    assert not all_versions(client, eid)
    question = 'Wat bedoel je met <code> &amp; tags?'
    save(client, eid, lambda course: course['startPage']['feedback'].update(comment={'nl': question, 'de': '<A>'}))
    assert versions_api(client, eid).json['currentDetail']['groups'] == [
        {'kind': 'feedback', 'changes': [
            {'type': 'text', 'group': 'feedback', 'field': 'comment', 'words': [['+', question]]},
            {'type': 'translation', 'language': 'de', 'count': 1},
        ]}
    ]


def test_feedback_line_breaks_are_a_layout_change_instead_of_two_identical_texts(academy, monkeypatch):  # noqa: F811
    client = academy.client
    at(monkeypatch, 2026, 12, 8, 10)
    eid = make_course(client)['id']
    save(client, eid, lambda course: course['startPage'].update(feedback={'intro': {'nl': 'Welkom hier'}}))
    at(monkeypatch, 2026, 12, 8, 11)
    save(client, eid, lambda course: course['startPage']['feedback']['intro'].update(nl='Welkom\nhier'))
    assert versions_api(client, eid).json['currentDetail']['groups'] == [
        {'kind': 'feedback', 'changes': [{'type': 'format', 'group': 'feedback', 'field': 'intro'}]}
    ]


def test_repeated_amsterdam_hour_has_two_distinct_versions(academy, monkeypatch):  # noqa: F811
    client = academy.client
    first = at(monkeypatch, 2026, 10, 25, 2, 30, fold=0)
    eid = make_course(client)['id']
    second = at(monkeypatch, 2026, 10, 25, 2, 30, fold=1)
    save(client, eid, retitle('Wintertijd'))
    at(monkeypatch, 2026, 10, 25, 3)
    save(client, eid, retitle('Drie uur'))
    current, later, earlier = all_versions(client, eid)
    assert current['current'] and later['id'] != earlier['id']
    assert (earlier['savedAt'], later['savedAt']) == (first, second)
    assert academy_versions.copy_stamp(first, 'nl') == '25 okt. 2026, 02:30 CEST'
    assert academy_versions.copy_stamp(second, 'nl') == '25 okt. 2026, 02:30 CET'


def test_a_version_holds_compressed_course_content_and_nothing_private(academy, monkeypatch):  # noqa: F811
    client, store = academy.client, academy.store
    at(monkeypatch, 2026, 12, 8, 10)
    course = make_course(client, enabled=True)
    eid = course['id']
    assert client.post(f'{LIBRARY}/{eid}/sharing', headers=ADMIN,
                       json={'action': 'add_member', 'email': 'editor@example.test', 'role': 'edit'}).status_code == 200
    at(monkeypatch, 2026, 12, 9, 10)
    save(client, eid, retitle('Nieuw'), headers=EDITOR)
    version = kept(store, eid)['2026-12-08']
    assert isinstance(version['content'], bytes)
    text = zlib.decompress(version['content']).decode('utf-8')
    assert set(json.loads(text)) <= set(versions.CONTENT_FIELDS)
    for private in ('editor@example.test', 'studio-owner', '"share"', '"lease"', '"members"', course['share']['token']):
        assert private not in text
    assert set(version) - {'_id'} == {'expedition_id', 'day', 'savedAt', 'keptAt', 'revision', 'title', 'content', 'summary', 'comparedTo'}


def test_all_legacy_days_and_hours_remain_browsable_over_more_than_100_versions(academy, monkeypatch):  # noqa: F811
    client, store = academy.client, academy.store
    at(monkeypatch, 2026, 12, 8, 10)
    eid = make_course(client)['id']
    blob = versions.pack(versions.content(store.get('elearning_expeditions/' + eid)))
    old_days = [datetime.fromordinal(datetime(2026, 1, 1).toordinal() + offset).date().isoformat() for offset in range(100)]
    for day in old_days:
        store.put(f'elearning_versions/{eid}_{day}', {'expedition_id': eid, 'day': day, 'savedAt': 1, 'content': blob})
    at(monkeypatch, 2026, 12, 9, 10)
    save(client, eid, retitle('Nieuw'))
    at(monkeypatch, 2026, 12, 9, 11)
    save(client, eid, retitle('Later'))
    at(monkeypatch, 2027, 1, 5, 15)
    save(client, eid, retitle('Volgend jaar'))
    page = versions_api(client, eid).json
    assert len(page['versions']) < 100 and page['before']
    entries = all_versions(client, eid)
    assert len(entries) == len({v['id'] for v in entries}) == 104
    assert [v['id'] for v in entries[-100:]] == old_days[::-1]
    assert [v['day'] for v in entries[:4]] == ['2027-01-05', '2026-12-09', '2026-12-09', '2026-12-08']
    assert [v['id'] for v in entries if v['first']] == old_days[:1]
    assert entries[0]['week'] == '2027-W01'
    assert entries[-1]['week'] == '2026-W01'
    base = f'/api/academy/courses/{eid}/versions'
    assert client.post(f'{base}/{old_days[0]}/copy', headers=ADMIN, json={}).status_code == 201
    assert client.get(base, headers=ADMIN, query_string={'before': 'current'}).status_code == 404
    assert client.get(base + '/' + page['before'], headers=ADMIN).json['previous']['id'] == entries[len(page['versions'])]['id']


@retried
def test_versions_stay_in_the_trash_and_go_when_the_course_is_erased(academy, monkeypatch):  # noqa: F811
    client, store = academy.client, academy.store
    at(monkeypatch, 2026, 12, 8, 10)
    eid, other = make_course(client)['id'], make_course(client)['id']
    at(monkeypatch, 2026, 12, 9, 10)
    save(client, eid, retitle('Nieuw'))
    save(client, other, retitle('Ander'))
    assert client.post(f'/api/academy/courses/{eid}/trash', headers=ADMIN, json={}).status_code == 200
    assert list(kept(store, eid)) == ['2026-12-08']
    assert versions_api(client, eid).status_code == 404
    trashed_at = store.get('elearning_expeditions/' + eid)['trashedAt']
    assert client.delete(f'{LIBRARY}/{eid}', headers=ADMIN, json={'trashedAt': trashed_at}).status_code == 200
    assert kept(store, eid) == {}
    assert list(kept(store, other)) == ['2026-12-08']


def test_only_owners_and_editors_see_versions_and_only_authors_copy_them(academy, monkeypatch):  # noqa: F811
    client, store = academy.client, academy.store
    at(monkeypatch, 2026, 12, 8, 10)
    eid = make_course(client)['id']
    for email, role in (('editor@example.test', 'edit'), ('translator@example.test', 'translate')):
        assert client.post(f'{LIBRARY}/{eid}/sharing', headers=ADMIN,
                           json={'action': 'add_member', 'email': email, 'role': role}).status_code == 200
    at(monkeypatch, 2026, 12, 9, 15)
    save(client, eid, retitle('Nieuw'))
    base = f'/api/academy/courses/{eid}/versions'
    for headers, status in ((OUTSIDER, 403), (TRANSLATOR, 403), ({}, 403)):
        assert client.get(base, headers=headers).status_code == status
        assert client.get(base + '/2026-12-08', headers=headers).status_code == status
        assert client.post(base + '/2026-12-08/copy', headers=headers, json={}).status_code in (401, status)
    assert client.get(base, headers=EDITOR).status_code == 200
    assert client.get(base + '/2026-12-08', headers=EDITOR).status_code == 200
    # Copying makes a course of one's own, which needs an author invitation, as Duplicate does.
    assert client.post(base + '/2026-12-08/copy', headers=EDITOR, json={}).status_code == 403
    store.put(service._author_key('editor@example.test'), {'email': 'editor@example.test'})
    copied = client.post(base + '/2026-12-08/copy', headers=EDITOR, json={})
    assert copied.status_code == 201, copied.json
    assert store.get('elearning_expeditions/' + copied.json['expedition']['id'])['owner_uid'] == 'editor'
    for missing in ('2026-12-07', 'current', 'yesterday'):
        assert client.post(f'{base}/{missing}/copy', headers=ADMIN, json={}).status_code == 404
    assert client.get(base + '/2026-12-07', headers=ADMIN).status_code == 404


def _png():
    data = io.BytesIO()
    Image.new('RGB', (40, 30), (12, 90, 160)).save(data, 'PNG')
    return data.getvalue()


@retried
def test_a_copy_names_its_date_and_time_and_leaves_out_pictures_deleted_since(academy, monkeypatch):  # noqa: F811
    client, store = academy.client, academy.store
    at(monkeypatch, 2026, 12, 8, 10)
    eid = make_course(client)['id']
    uploads = []
    for name in ('kept.png', 'gone.png'):
        response = client.post(f'{LIBRARY}/{eid}/assets', headers=ADMIN, content_type='multipart/form-data',
                               data={'file': (io.BytesIO(_png()), name, 'image/png')})
        assert response.status_code == 201, response.json
        uploads.append(response.json['asset']['id'])

    def pictures(course):
        course['startPage']['heroMedia'] = {'kind': 'asset', 'assetId': uploads[0]}
        course['modules'][0]['steps'][1]['blocks'] = [
            {'id': 'img1', 'type': 'image', 'data': {'media': {'kind': 'asset', 'assetId': uploads[1]}, 'alt': {'nl': 'Weg'}}},
        ]
    at(monkeypatch, 2026, 12, 8, 17, 42)
    save(client, eid, pictures)
    at(monkeypatch, 2026, 12, 9, 9)
    save(client, eid, retitle('Nieuw'))
    # Free unused media removed the second picture since.
    store.delete('elearning_assets/' + uploads[1])

    copied = client.post(f'/api/academy/courses/{eid}/versions/2026-12-08/copy', headers=ADMIN, json={'interfaceLanguage': 'nl'})
    assert copied.status_code == 201, copied.json
    assert copied.json['missingMedia'] == 1
    copy = store.get('elearning_expeditions/' + copied.json['expedition']['id'])
    assert copy['title'] == 'Pijn begrijpen (8 dec. 2026, 17:42)'
    assert copy['localizedTitle']['nl'] == copy['title'] and copied.json['summary']['title'] == copy['title']
    assert copy['owner_uid'] == 'studio-owner' and not copy.get('copying') and copy['members'] == {}
    assert copy['share']['enabled'] is False and copy['share']['token'] != store.get('elearning_expeditions/' + eid)['share']['token']
    hero = copy['startPage']['heroMedia']
    assert hero['kind'] == 'asset' and hero['assetId'] not in uploads
    assert store.get('elearning_assets/' + hero['assetId'])['expedition_id'] == copy['id']
    assert copy['modules'][0]['steps'][1]['blocks'][0]['data']['media']['kind'] == 'none'
    assert copy['modules'][0]['steps'][1]['title']['nl'] == 'Uitleg'
    # The copy is a course of its own: it opens, lists and has no history yet.
    assert client.get(f"{LIBRARY}/{copy['id']}", headers=ADMIN).status_code == 200
    assert copy['id'] in [course['id'] for course in client.get(LIBRARY, headers=ADMIN).json['expeditions']]
    assert versions_api(client, copy['id']).json['versions'] == []

    german = client.post(f'/api/academy/courses/{eid}/versions/2026-12-08/copy', headers=ADMIN, json={'interfaceLanguage': 'de'})
    assert german.json['expedition']['title'] == 'Pijn begrijpen (8. Dez. 2026, 17:42)'


def test_translations_and_course_page_edits_keep_a_version_too(academy, monkeypatch):  # noqa: F811
    client, store = academy.client, academy.store
    at(monkeypatch, 2026, 12, 8, 10)
    eid = make_course(client)['id']
    at(monkeypatch, 2026, 12, 9, 10)
    translated = client.post(f'{LIBRARY}/{eid}/translations', headers=ADMIN, json={
        'targetLanguage': 'de', 'textUpdates': {'mod.mod_a.stp.s2.title': 'Erklärung'}})
    assert translated.status_code == 200, translated.json
    assert list(kept(store, eid)) == ['2026-12-08']
    at(monkeypatch, 2026, 12, 10, 10)
    assert client.post(f'/api/academy/courses/{eid}/title', headers=ADMIN, json={'title': 'Pijn anders'}).status_code == 200
    days = kept(store, eid)
    assert sorted(days) == ['2026-12-08', '2026-12-09']
    assert versions.unpack(days['2026-12-09']['content'])['modules'][0]['steps'][1]['title']['de'] == 'Erklärung'
    changes = client.get(f'/api/academy/courses/{eid}/versions/2026-12-09', headers=ADMIN).json
    assert changes['previous']['day'] == '2026-12-08'
    step = changes['groups'][0]['steps'][0]
    assert step['changes'] == [{'type': 'translation', 'language': 'de', 'count': 1}]
    current = client.get(f'/api/academy/courses/{eid}/versions/current', headers=ADMIN).json
    assert current['groups'][0]['changes'][0]['field'] == 'title'
    assert versions_api(client, eid).json['currentDetail'] == current
    oldest = client.get(f'/api/academy/courses/{eid}/versions/2026-12-08', headers=ADMIN).json
    assert oldest['version']['first'] is True and oldest['groups'] == [] and oldest['outline'] == {'stations': 1, 'steps': 2}


def test_lecture_processor_keeps_no_versions(setup, monkeypatch):
    client, store = setup
    course = _create_sample(client)
    url = f"{LIBRARY}/{course['id']}"
    later = service.now() + 3 * 86400
    monkeypatch.setattr(service, 'now', lambda: later)
    lease = client.post(url + '/lease', headers=auth_headers(), json={'action': 'acquire'}).json
    course['title'] = 'Een andere dag'
    saved = client.put(url, headers=auth_headers(), json={**course, 'lease_token': lease['lease_token'],
                                                          'base_revision': course['revision']})
    assert saved.status_code == 200, saved.json
    assert not [path for path in store.data if path.startswith('elearning_versions/')]
    assert not {'_editedAt', '_versionDay'} & set(store.get(url.replace('/api/elearning/expeditions', 'elearning_expeditions')))


def course_path(eid):
    return 'elearning_expeditions/' + eid


@retried
def test_a_course_erased_while_its_version_is_counted_stays_erased(academy, monkeypatch):  # noqa: F811
    client, store = academy.client, academy.store
    at(monkeypatch, 2026, 12, 8, 10)
    eid = make_course(client)['id']
    at(monkeypatch, 2026, 12, 9, 10)
    save(client, eid, retitle('Eerste'))
    compare = versions.compare

    def erase_meanwhile(before, after):
        # The owner erases the course after the save, while the server counts the new version's changes.
        elearning_storage.delete_expedition(store, eid, 'studio-owner')
        return compare(before, after)

    monkeypatch.setattr(versions, 'compare', erase_meanwhile)
    at(monkeypatch, 2026, 12, 10, 10)
    save(client, eid, retitle('Tweede'))
    assert store.get(course_path(eid)) is None
    assert kept(store, eid) == {}


@retried
@pytest.mark.parametrize('changed_on, day, known_time', [
    # Published this morning: the edit before it lies on an earlier day, whose time nobody knows.
    ((2026, 12, 9, 9), '2026-12-08', False),
    # Published on an earlier day: that day names the version.
    ((2026, 12, 5, 9), '2026-12-05', True),
])
def test_a_course_from_before_version_history_keeps_its_state_on_its_first_edit(academy, monkeypatch, changed_on, day, known_time):  # noqa: F811
    client, store = academy.client, academy.store
    at(monkeypatch, 2026, 11, 1, 10)
    eid = make_course(client)['id']
    older = store.get(course_path(eid))
    older.pop('_editedAt')
    store.put(course_path(eid), older)
    shared_at = at(monkeypatch, *changed_on)
    assert client.post(f'{LIBRARY}/{eid}/sharing', headers=ADMIN, json={'action': 'update_public', 'enabled': True}).status_code == 200
    at(monkeypatch, 2026, 12, 9, 10)
    save(client, eid, retitle('Nieuw'))
    version = kept(store, eid)[day]
    assert list(kept(store, eid)) == [day]
    assert version['savedAt'] == (shared_at if known_time else None)
    assert versions.unpack(version['content'])['modules'][0]['steps'][1]['title']['nl'] == 'Uitleg'
    listed = versions_api(client, eid).json['versions']
    assert listed[0]['id'] == 'current' and listed[1]['day'] == day and listed[1]['savedAt'] == version['savedAt']
    copied = client.post(f'/api/academy/courses/{eid}/versions/{day}/copy', headers=ADMIN, json={'interfaceLanguage': 'nl'})
    assert copied.json['expedition']['title'] == ('Pijn begrijpen (5 dec. 2026, 09:00)' if known_time else 'Pijn begrijpen (8 dec. 2026)')


@retried
def test_sharing_a_new_course_before_its_first_edit_still_keeps_the_day_it_was_made(academy, monkeypatch):  # noqa: F811
    client, store = academy.client, academy.store
    created = at(monkeypatch, 2026, 12, 8, 10)
    eid = make_course(client)['id']
    at(monkeypatch, 2026, 12, 9, 9)
    assert client.post(f'{LIBRARY}/{eid}/sharing', headers=ADMIN, json={'action': 'update_public', 'enabled': True}).status_code == 200
    assert client.post(f'{LIBRARY}/{eid}/sharing', headers=ADMIN,
                       json={'action': 'add_member', 'email': 'editor@example.test', 'role': 'edit'}).status_code == 200
    at(monkeypatch, 2026, 12, 9, 10)
    save(client, eid, retitle('Nieuw'))
    assert list(kept(store, eid)) == ['2026-12-08']
    assert kept(store, eid)['2026-12-08']['savedAt'] == created


@retried
def test_new_duplicated_and_copied_courses_count_edits_from_their_creation(academy, monkeypatch):  # noqa: F811
    client, store = academy.client, academy.store
    at(monkeypatch, 2026, 12, 8, 10)
    eid = make_course(client)['id']
    at(monkeypatch, 2026, 12, 9, 10)
    save(client, eid, retitle('Nieuw'))
    source = store.get(course_path(eid))
    assert source['_versionDay'] == '2026-12-08'
    made = at(monkeypatch, 2026, 12, 9, 11)
    duplicate = client.post(f'{LIBRARY}/{eid}/duplicate', headers=ADMIN, json={}).json['expedition']['id']
    copy = client.post(f'/api/academy/courses/{eid}/versions/2026-12-08/copy', headers=ADMIN, json={}).json['expedition']['id']
    fresh = make_course(client)['id']
    for course_id in (duplicate, copy, fresh):
        course = store.get(course_path(course_id))
        assert course['_editedAt'] == course['created_at'] == made, course_id
        assert '_versionDay' not in course and kept(store, course_id) == {}


@retried
def test_an_imported_translation_file_keeps_a_version(academy, monkeypatch):  # noqa: F811
    client, store = academy.client, academy.store
    at(monkeypatch, 2026, 12, 8, 10)
    eid = make_course(client)['id']
    at(monkeypatch, 2026, 12, 9, 10)
    export = client.get(f'{LIBRARY}/{eid}/translations/export.csv?target=de', headers=ADMIN)
    rows = list(csv.DictReader(io.StringIO(export.data.decode('utf-8-sig'))))
    for row in rows:
        if row['field_key'] == 'mod.mod_a.stp.s2.title':
            row['target_de'] = 'Erklärung'
    out = io.StringIO()
    writer = csv.DictWriter(out, fieldnames=rows[0].keys(), quoting=csv.QUOTE_ALL)
    writer.writeheader()
    writer.writerows(rows)
    imported = client.post(f'{LIBRARY}/{eid}/translations/import?target=de', headers=ADMIN, json={'csv': out.getvalue()})
    assert imported.status_code == 200 and imported.json['appliedCount'] == 1, imported.json
    assert list(kept(store, eid)) == ['2026-12-08']
    assert versions.unpack(kept(store, eid)['2026-12-08']['content'])['modules'][0]['steps'][1]['title']['de'] == ''


def test_a_save_goes_through_when_its_version_is_too_large_or_counting_it_fails(academy, monkeypatch):  # noqa: F811
    client, store = academy.client, academy.store
    at(monkeypatch, 2026, 12, 8, 10)
    eid = make_course(client)['id']
    limit = academy_versions._MAX_CONTENT_BYTES
    monkeypatch.setattr(academy_versions, '_MAX_CONTENT_BYTES', 10)
    at(monkeypatch, 2026, 12, 9, 10)
    assert save(client, eid, retitle('Te groot'))['expedition']['modules'][0]['steps'][1]['title']['nl'] == 'Te groot'
    assert kept(store, eid) == {}
    assert store.get(course_path(eid))['_versionDay'] == '2026-12-08'

    monkeypatch.setattr(academy_versions, '_MAX_CONTENT_BYTES', limit)
    monkeypatch.setattr(academy_versions, 'finish_kept', lambda *_args: 1 / 0)
    at(monkeypatch, 2026, 12, 10, 10)
    save(client, eid, retitle('Toch bewaard'))
    assert list(kept(store, eid)) == ['2026-12-09'] and 'summary' not in kept(store, eid)['2026-12-09']
    entry = versions_api(client, eid).json['versions'][1]
    assert entry['first'] and entry['day'] == '2026-12-09' and entry['savedAt'] == kept(store, eid)['2026-12-09']['savedAt']


def test_the_list_still_shows_the_kept_days_when_comparing_with_now_fails(academy, monkeypatch):  # noqa: F811
    client = academy.client
    at(monkeypatch, 2026, 12, 8, 10)
    eid = make_course(client)['id']
    at(monkeypatch, 2026, 12, 9, 10)
    save(client, eid, retitle('Nieuw'))
    monkeypatch.setattr(academy_versions, '_current_entry', lambda *_args: 1 / 0)
    listed = versions_api(client, eid)
    assert listed.status_code == 200 and [entry['day'] for entry in listed.json['versions']] == ['2026-12-08']


# The comparison ----------------------------------------------------------------------------------------


def _course(*modules, **extra):
    raw = {'title': 'Cursus', 'defaultLanguage': 'nl', 'enabledLanguages': ['nl', 'de'], 'modules': list(modules), **extra}
    return model.normalize_expedition_payload(raw)


def _module(module_id, title, *steps, **extra):
    return {'id': module_id, 'title': {'nl': title}, 'steps': list(steps), **extra}


def _stepdoc(step_id, title, *blocks):
    return {'id': step_id, 'title': {'nl': title}, 'blocks': list(blocks)}


def _text(block_id, heading, body=''):
    return {'id': block_id, 'type': 'richtext', 'data': {'heading': {'nl': heading}, 'body': {'nl': body}}}


def _rows(result):
    """(place, row) for every change, with the place as 'course', 'start', 'completion', a station or a step title."""
    found = []
    for group in result['groups']:
        place = group.get('title', group['kind'])
        found += [(place, row) for row in group['changes']]
        for step in group.get('steps') or []:
            found += [(step['title'], row) for row in step['changes']]
    return found


BASE = _course(
    _module('m1', 'Begin', _stepdoc('s1', 'Welkom', _text('b1', 'Hallo', '<p>Pijn is <strong>echt</strong>.</p>'),
                                     {'id': 'q1', 'type': 'mcq', 'data': {'question': {'nl': 'Wat klopt?'}, 'options': [
                                         {'id': 'o1', 'label': {'nl': 'Ja'}, 'isCorrect': True},
                                         {'id': 'o2', 'label': {'nl': 'Nee'}}]}}),
            _stepdoc('s2', 'Uitleg', _text('b2', 'Alarm'))),
    _module('m2', 'Midden', _stepdoc('s3', 'Oefenen', _text('b3', 'Doen'))),
    _module('m3', 'Einde', _stepdoc('s4', 'Afsluiten')),
)


def test_unchanged_courses_and_bookkeeping_show_no_changes():
    after = deepcopy(BASE)
    after['modules'][0]['steps'][0]['title']['_review'] = {'de': True}
    after['modules'][0]['status'] = 'ready'
    assert versions.compare(BASE, after) == {'groups': [], 'totals': {'changes': 0, 'steps': 0}}


def test_changed_text_shows_words_removed_and_added_without_markup():
    after = deepcopy(BASE)
    after['modules'][0]['steps'][0]['blocks'][0]['data']['body']['nl'] = '<p>Pijn is <em>altijd</em> echt.</p>'
    after['modules'][0]['steps'][0]['blocks'][1]['data']['options'][1]['label']['nl'] = 'Nee hoor'
    after['modules'][0]['steps'][0]['blocks'][1]['data']['options'][0]['isCorrect'] = False
    rows = _rows(versions.compare(BASE, after))
    assert rows[0] == ('Welkom', {'block': 'richtext', 'field': 'body', 'type': 'text',
                                  'words': [['=', 'Pijn is '], ['+', 'altijd '], ['=', 'echt.']]})
    assert ('Welkom', {'block': 'mcq', 'list': 'options', 'item': 1, 'type': 'answer'}) in rows
    assert ('Welkom', {'block': 'mcq', 'list': 'options', 'item': 2, 'field': 'label', 'type': 'text',
                       'words': [['=', 'Nee'], ['+', ' hoor']]}) in rows
    # Bold becoming plain changes no word, only how it looks.
    bold = deepcopy(BASE)
    bold['modules'][0]['steps'][0]['blocks'][0]['data']['body']['nl'] = '<p>Pijn is echt.</p>'
    assert _rows(versions.compare(BASE, bold)) == [('Welkom', {'block': 'richtext', 'field': 'body', 'type': 'format'})]


@pytest.mark.parametrize(('kind', 'field', 'text'), [('story', 'speakerName', 'Anna'), ('stat_highlight', 'value', '22%')])
def test_shared_text_history_names_the_field_instead_of_showing_format_ranges(kind, field, text):
    def course(end, value=text):
        data = {field: value}
        if end:
            data['_format'] = {field: [{'start': 0, 'end': end, 'style': 1}]}
        return {'modules': [_module('m1', 'Begin', _stepdoc('s1', 'Welkom', {'id': 'b1', 'type': kind, 'data': data}))]}

    for before, after in ((1, 2), (0, 1), (2, 0)):
        assert _rows(versions.compare(course(before), course(after))) == [
            ('Welkom', {'block': kind, 'field': field, 'type': 'format'})]
    assert _rows(versions.compare(course(1), course(2, 'Anders'))) == [
        ('Welkom', {'block': kind, 'field': field, 'type': 'text', 'words': [['-', text], ['+', 'Anders']]})]


def test_localized_format_changes_follow_the_source_and_translation_and_keep_table_cells_together():
    before = deepcopy(BASE)
    step = before['modules'][0]['steps'][0]
    step['title']['de'] = 'Willkommen'
    step['blocks'].append({'id': 'table', 'type': 'data_table',
                           'data': {'rows': [{'id': 'row', 'values': ['Een', 'Twee']}]}})
    after = deepcopy(before)
    step = after['modules'][0]['steps'][0]
    spans = [{'start': 0, 'end': 2, 'style': 4}]
    step['title']['_format'] = {'nl': spans, 'de': spans}
    step['blocks'][-1]['data']['rows'][0]['_format'] = {'cell-a': spans, 'cell-b': spans}
    assert _rows(versions.compare(before, after)) == [
        ('Welkom', {'field': 'title', 'type': 'format'}),
        ('Welkom', {'block': 'data_table', 'list': 'rows', 'item': 1, 'field': 'values', 'type': 'format'}),
        ('Welkom', {'type': 'translation', 'language': 'de', 'count': 1}),
    ]


def test_feedback_history_retains_emphasis_even_when_the_words_match_the_default():
    before = {'startPage': {'feedback': {'title': {'nl': model.feedback_default('title', 'nl')}}}}
    after = deepcopy(before)
    after['startPage']['feedback']['title']['_format'] = {'nl': [{'start': 0, 'end': 2, 'style': 2}]}
    assert versions.content_changed(before, after)
    assert _rows(versions.compare(before, after)) == [('feedback', {'type': 'format', 'group': 'feedback', 'field': 'title'})]


def test_stations_are_added_removed_renamed_and_moved():
    after = deepcopy(BASE)
    end = after['modules'].pop(2)
    after['modules'].insert(0, end)
    after['modules'][1]['title']['nl'] = 'Start'
    after['modules'].pop(2)
    after['modules'].append(model.normalize_module(_module('m4', 'Nieuw', _stepdoc('s5', 'Eerste'))))
    result = versions.compare(BASE, after)
    assert [(group['title'], group['state']) for group in result['groups']] == [
        ('Einde', ''), ('Start', ''), ('Nieuw', 'added'), ('Midden', 'removed')]
    rows = _rows(result)
    assert ('Einde', {'type': 'moved', 'target': 'station', 'from': 3, 'to': 1}) in rows
    assert ('Start', {'field': 'title', 'type': 'text', 'words': [['-', 'Begin'], ['+', 'Start']]}) in rows
    assert ('Nieuw', {'type': 'added', 'target': 'station', 'steps': 1}) in rows
    assert ('Eerste', {'type': 'added', 'target': 'step', 'blocks': 0}) in rows
    assert ('Midden', {'type': 'removed', 'target': 'station', 'steps': 1}) in rows
    assert ('Oefenen', {'type': 'removed', 'target': 'block', 'block': 'richtext', 'preview': 'Doen'}) in rows
    # Only the station that moved is named; the others kept their order.
    assert sum(row['type'] == 'moved' for _, row in rows) == 1


def test_steps_and_blocks_are_added_removed_renamed_and_moved_between_places():
    after = deepcopy(BASE)
    moved_step = after['modules'][0]['steps'].pop(1)
    after['modules'][1]['steps'].append(moved_step)
    moved_step['title']['nl'] = 'Uitleg over alarm'
    moved_block = after['modules'][0]['steps'][0]['blocks'].pop(1)
    after['modules'][1]['steps'][0]['blocks'].insert(0, moved_block)
    after['modules'][2]['steps'].append(model.normalize_step(_stepdoc('s6', 'Extra', _text('b6', 'Nog iets'))))
    after['modules'][2]['steps'].pop(0)
    rows = _rows(versions.compare(BASE, after))
    assert ('Begin', {'type': 'moved', 'target': 'step', 'title': 'Uitleg', 'toStation': 'Midden', 'toNumber': 2}) in rows
    assert ('Uitleg over alarm', {'type': 'moved', 'target': 'step', 'fromStation': 'Begin', 'fromNumber': 1}) in rows
    assert ('Uitleg over alarm', {'field': 'title', 'type': 'text',
                                  'words': [['=', 'Uitleg'], ['+', ' over alarm']]}) in rows
    assert ('Oefenen', {'type': 'moved', 'target': 'block', 'block': 'mcq', 'preview': 'Wat klopt?',
                        'fromStep': 'Welkom', 'fromNumber': 1}) in rows
    assert ('Welkom', {'type': 'moved', 'target': 'block', 'block': 'mcq', 'preview': 'Wat klopt?',
                       'toStep': 'Oefenen', 'toNumber': 1}) in rows
    assert ('Extra', {'type': 'added', 'target': 'step', 'blocks': 1}) in rows
    assert ('Extra', {'type': 'added', 'target': 'block', 'block': 'richtext', 'preview': 'Nog iets'}) in rows
    assert ('Afsluiten', {'type': 'removed', 'target': 'step', 'blocks': 0}) in rows
    reordered = deepcopy(BASE)
    reordered['modules'][0]['steps'][0]['blocks'].reverse()
    assert _rows(versions.compare(BASE, reordered)) == [('Welkom', {'type': 'order', 'target': 'blocks'})]


def test_the_start_page_closing_cards_course_settings_and_other_languages_are_summarized():
    after = deepcopy(BASE)
    after['deliveryMode'] = 'presentation'
    after['startPage']['subtitle']['nl'] = 'Welkom bij de cursus'
    after['startPage']['summaryClosing'] = {'nl': 'Tot ziens', 'en': '', 'de': ''}
    for block in after['modules'][0]['steps'][0]['blocks']:
        for value in block['data'].values():
            if isinstance(value, dict) and 'nl' in value:
                value['de'] = 'Übersetzt'
    after['modules'][0]['estimatedMinutes'] = 12
    result = versions.compare(BASE, after)
    rows = _rows(result)
    assert ('course', {'type': 'setting', 'setting': 'kind', 'before': 'elearning', 'after': 'presentation'}) in rows
    assert ('start', {'field': 'subtitle', 'type': 'text', 'words': [['+', 'Welkom bij de cursus']]}) in rows
    assert ('completion', {'field': 'summaryClosing', 'type': 'text', 'words': [['+', 'Tot ziens']]}) in rows
    assert ('Begin', {'type': 'setting', 'setting': 'minutes', 'before': 5, 'after': 12}) in rows
    # Two texts of the text block and three of the question; the answer options were left alone.
    assert ('Welkom', {'type': 'translation', 'language': 'de', 'count': 5}) in rows
    assert [group['kind'] for group in result['groups']] == ['course', 'start', 'station', 'completion']
    assert result['totals'] == {'changes': len(rows), 'steps': 1}


@pytest.mark.parametrize('before, after', [
    ('a b c', 'a c'), ('a b', 'a'), ('a', 'a b'), ('de oude kat zit', 'de nieuwe hond zit'), ('a\nb', 'a c'),
    ('', 'nieuw'), ('weg', ''),
])
def test_both_texts_can_be_read_back_from_the_word_changes(before, after):
    parts = versions.words(before, after)
    assert ''.join(text for op, text in parts if op != '+') == before
    assert ''.join(text for op, text in parts if op != '-') == after


def test_long_unchanged_text_around_a_change_is_shortened():
    before = ' '.join(f'woord{index}' for index in range(80))
    after = before.replace('woord40', 'nieuw')
    parts = versions.words(before, after)
    assert [op for op, _ in parts] == ['=', '-', '+', '=']
    assert parts[0][1].startswith('… ') and parts[0][1].endswith('woord39 ')
    assert parts[3][1].startswith(' woord41') and parts[3][1].endswith(' …')
    assert len(parts[0][1].split()) == versions.CONTEXT_WORDS + 1


def test_copy_titles_name_the_day_and_time_in_the_interface_language():
    moment = datetime(2026, 3, 9, 7, 5, tzinfo=ZONE).timestamp()
    assert academy_versions.copy_title('Titel', moment, 'nl') == 'Titel (9 mrt. 2026, 07:05)'
    assert academy_versions.copy_title('Titel', moment, 'de') == 'Titel (9. März 2026, 07:05)'
    assert len(academy_versions.copy_title('x' * 200, moment, 'nl')) == 200


@retried
def test_only_the_owner_can_remove_one_confirmed_saved_version(academy, monkeypatch):  # noqa: F811
    client, store = academy.client, academy.store
    at(monkeypatch, 2026, 12, 9, 8)
    eid = make_course(client)['id']
    for email, role in (('editor@example.test', 'edit'), ('translator@example.test', 'translate')):
        assert client.post(f'{LIBRARY}/{eid}/sharing', headers=ADMIN,
                           json={'action': 'add_member', 'email': email, 'role': role}).status_code == 200
    for hour, title in ((9, 'Eerst'), (10, 'Daarna'), (11, 'Nu')):
        at(monkeypatch, 2026, 12, 9, hour)
        save(client, eid, retitle(title))
    current, newer, target, oldest = all_versions(client, eid)
    before = deepcopy(store.data)
    base = f'/api/academy/courses/{eid}/versions/'
    url = base + target['id']
    body = {'versionId': target['id']}
    for headers in ({}, OUTSIDER, EDITOR, TRANSLATOR):
        assert client.delete(url, headers=headers, json=body).status_code in (401, 403)
    assert client.delete(base + 'current', headers=ADMIN, json={'versionId': 'current'}).status_code == 404
    assert client.delete(base + target['day'], headers=ADMIN, json={'versionId': target['day']}).status_code == 404
    for wrong in ({}, {'versionId': newer['id']}):
        assert client.delete(url, headers=ADMIN, json=wrong).status_code == 409
    assert before == store.data
    assert client.delete(url, headers=ADMIN, json=body).status_code == 200
    assert client.delete(url, headers=ADMIN, json=body).status_code == 404
    assert client.get(url, headers=ADMIN).status_code == 404
    assert client.post(url + '/copy', headers=ADMIN, json={}).status_code == 404
    del before['elearning_versions/' + eid + '_' + target['id']]
    assert before == store.data
    remaining = all_versions(client, eid)
    assert [entry['id'] for entry in remaining] == [v['id'] for v in (current, newer, oldest)]
    assert 'summary' not in remaining[1]  # The old change count referred to the removed entry.
    assert client.get(base + newer['id'], headers=ADMIN).json['previous']['id'] == oldest['id']
    assert client.post(f'/api/academy/courses/{eid}/trash', headers=ADMIN, json={}).status_code == 200
    assert client.delete(base + oldest['id'], headers=ADMIN, json={'versionId': oldest['id']}).status_code == 404
    assert len(store.list('elearning_versions', 'expedition_id', eid, limit=None)) == 2


def test_history_never_reads_or_removes_another_courses_row(academy, monkeypatch):  # noqa: F811
    client, store = academy.client, academy.store
    at(monkeypatch, 2026, 12, 10, 9)
    eid, other = make_course(client)['id'], make_course(client)['id']
    key = '2026-12-03'
    path = f'elearning_versions/{eid}_{key}'
    store.put(path, {'day': key, 'expedition_id': other, 'content': versions.pack({'title': 'Ander'})})
    base = f'/api/academy/courses/{eid}/versions/'
    assert all_versions(client, eid) == []
    assert client.get(base + key, headers=ADMIN).status_code == 404
    assert client.post(base + key + '/copy', headers=ADMIN, json={}).status_code == 404
    assert client.delete(base + key, headers=ADMIN, json={'versionId': key}).status_code == 404
    assert store.get(path)['expedition_id'] == other


def test_review_only_does_not_close_an_edit_hour_or_move_its_time(academy, monkeypatch):  # noqa: F811
    client, store = academy.client, academy.store
    edited = at(monkeypatch, 2026, 12, 9, 8)
    eid = make_course(client)['id']
    url = f'{LIBRARY}/{eid}/translations'
    key = 'mod.mod_a.stp.s2.title'
    assert client.post(url, headers=ADMIN, json={
        'targetLanguage': 'de', 'textUpdates': {key: 'Erklärung'}}).status_code == 200
    at(monkeypatch, 2026, 12, 9, 11)
    review = client.post(url, headers=ADMIN, json={
        'targetLanguage': 'de', 'textUpdates': {key: 'Erklärung'}, 'reviewUpdates': {key: True},
        'originals': {'text': {key: {'source': 'Uitleg', 'target': 'Erklärung', 'needsReview': False}}},
    })
    assert review.status_code == 200
    assert review.json['expedition']['modules'][0]['steps'][1]['title']['_review']['de']
    assert all_versions(client, eid) == []
    assert store.get(course_path(eid))['_editedAt'] == edited
    at(monkeypatch, 2026, 12, 9, 13)
    save(client, eid, retitle('Inleiding'))
    assert all_versions(client, eid)[1]['savedAt'] == edited


def test_a_page_never_splits_a_day_or_compares_against_a_removed_version(academy, monkeypatch):  # noqa: F811
    client, store = academy.client, academy.store
    at(monkeypatch, 2026, 12, 15, 11)
    eid = make_course(client)['id']
    content = versions.content(store.get(course_path(eid)))
    blob = versions.pack(content)
    for date in (8, 9, 10):
        for hour in range(3, 22):
            stamp = datetime(2026, 12, date, hour, 1, tzinfo=ZONE).timestamp()
            store.put(f'elearning_versions/{eid}_{versions.hour_key(stamp)}',
                      {'day': versions.edit_day(stamp), 'savedAt': stamp, 'expedition_id': eid, 'content': blob})
    first = versions_api(client, eid).json
    assert len(first['versions']) == 38
    assert all(entry['day'] != '2026-12-08' and not entry['first'] for entry in first['versions'])
    base = f'/api/academy/courses/{eid}/versions'
    cursor = first['before']
    assert client.delete(base + '/' + cursor, headers=ADMIN, json={'versionId': cursor}).status_code == 200
    older = client.get(base, headers=ADMIN, query_string={'before': cursor}).json
    assert not older['before'] and len(older['versions']) == 19 and older['versions'][-1]['first']
    assert client.get(base + '/' + first['versions'][-2]['id'], headers=ADMIN).json['previous']['id'] == older['versions'][0]['id']


def test_legacy_day_versions_can_be_deleted_without_a_bulk_operation(academy, monkeypatch):  # noqa: F811
    client, store = academy.client, academy.store
    at(monkeypatch, 2026, 12, 15, 10)
    eid = make_course(client)['id']
    blob = versions.pack(versions.content(store.get(course_path(eid))))
    dates = ('2025-12-29', '2026-01-03')
    for day in dates:
        store.put(f'elearning_versions/{eid}_{day}', {'day': day, 'savedAt': None, 'expedition_id': eid, 'content': blob})
    versions_url = f'/api/academy/courses/{eid}/versions'
    entries = all_versions(client, eid)
    assert all(entry['week'] == '2026-W01' for entry in entries)
    for day in dates:
        removed = client.delete(versions_url + '/' + day, headers=ADMIN, json={'versionId': day})
        assert removed.status_code == 200
        assert day not in [v['id'] for v in all_versions(client, eid)]
    assert all_versions(client, eid) == [] and store.get(course_path(eid)) is not None


def test_slight_clock_skew_cannot_replace_the_previous_hours_snapshot(academy, monkeypatch):  # noqa: F811
    client, store = academy.client, academy.store
    at(monkeypatch, 2026, 12, 9, 8, 59)
    eid = make_course(client)['id']
    at(monkeypatch, 2026, 12, 9, 9)
    save(client, eid, retitle('Eerste tekst'))
    [first] = store.list('elearning_versions', 'expedition_id', eid)
    at(monkeypatch, 2026, 12, 9, 8, 59)
    save(client, eid, retitle('Volgende tekst'))
    at(monkeypatch, 2026, 12, 9, 9, 1)
    save(client, eid, retitle('Laatste tekst'))
    assert store.list('elearning_versions', 'expedition_id', eid) == [first]
