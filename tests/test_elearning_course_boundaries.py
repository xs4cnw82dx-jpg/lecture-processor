"""Lecture Processor course behavior at the public, author and storage boundaries."""
import csv
import io
import xml.etree.ElementTree as ET

import pytest

from lecture_processor.domains.elearning import model
from lecture_processor.services import book_storage
from tests.support.elearning_studio import ADMIN, LIBRARY, make_course, store_edit, who


def test_only_current_links_and_authorized_member_details_appear_in_sharing(course_host):
    client = course_host.client
    course = make_course(client)
    endpoint = f"{LIBRARY}/{course['id']}/sharing"

    def update(action, **fields):
        response = client.post(endpoint, headers=ADMIN, json=dict(action=action, **fields))
        assert response.status_code == (201 if action == 'create_grant' else 200)
        return response.json

    update('add_member', email='writer@example.test', role='edit')
    old = update('create_grant', targetLanguage='de')['grant']
    new = update('create_grant', targetLanguage='de')['grant']
    assert {g['id'] for g in client.get(endpoint, headers=ADMIN).json['grants']} == {old['id'], new['id']}
    update('revoke_grant', grantId=old['id'])

    owner = client.get(endpoint, headers=ADMIN)
    assert owner.status_code == 200
    assert owner.json['members'] == [{'email': 'writer@example.test', 'role': 'edit'}]
    [active] = owner.json['grants']
    assert active['id'] == new['id'] and active['urlPath'] == new['urlPath']
    editor = client.get(endpoint, headers=who('writer'))
    assert editor.status_code == 200
    assert editor.json['members'] == [] and editor.json['grants'] == []
    assert new['urlPath'] not in editor.get_data(as_text=True)
    assert client.get(endpoint, headers=who('visitor')).status_code == 403


@pytest.mark.parametrize('bad_update', [
    {'action': 'add_member', 'email': 'invalid address', 'role': 'edit'},
    {'action': 'update_public', 'groups': [{'name': 'Start'}, {'name': 'start'}]},
    {'action': 'update_public', 'groups': [{'name': f'Team {n}'} for n in range(51)]},
], ids=['email', 'duplicate-group', 'excess-groups'])
def test_rejected_sharing_update_leaves_existing_access_intact(course_host, bad_update):
    client = course_host.client
    course = make_course(client, enabled=True)
    url = f"{LIBRARY}/{course['id']}/sharing"
    before = client.get(url, headers=ADMIN)
    assert before.status_code == 200
    assert client.post(url, headers=ADMIN, json=bad_update).status_code == 400
    assert client.get(url, headers=ADMIN).json == before.json


def test_a_closed_course_is_unavailable_even_before_its_link_is_removed(course_host):
    course = make_course(course_host.client, enabled=True)
    token = course['share']['token']
    url = f'/api/elearning/public/{token}'
    assert course_host.client.get(url).status_code == 200
    store_edit(course_host.store, course['id'], lambda record: record.update(deleted=True))
    assert course_host.store.get(f'elearning_share_index/{token}')
    assert course_host.client.get(url).status_code == 404


@pytest.mark.parametrize('change', ['repeated-header', 'extra-cell', 'invalid-version'])
def test_malformed_translation_rows_are_rejected_without_a_partial_import(course_host, change):
    client = course_host.client
    course = make_course(client)
    path = f"{LIBRARY}/{course['id']}"
    content = client.get(path + '/translations/export.csv?target=de', headers=ADMIN)
    assert content.status_code == 200
    headers, *rows = csv.reader(io.StringIO(content.data.decode('utf-8-sig')))
    row = next(item for item in rows if item[0] == 'mod.mod_a.title')
    row[headers.index('target_de')] = 'Erste Station'

    def send(names, values):
        stream = io.StringIO()
        csv.writer(stream).writerows([names, values])
        return client.post(path + '/translations/import?target=de', headers=ADMIN, json={'csv': stream.getvalue()})

    columns, values = headers.copy(), row.copy()
    if change == 'repeated-header':
        columns.append('target_de')
        values.append('Zweite Station')
    elif change == 'extra-cell':
        values.append('out of bounds')
    else:
        columns = ['field_key', 'target_de', 'source_version', 'target_version']
        values = [row[0], 'Erste Station', 'invalid', '0' * 64]
    before = client.get(path, headers=ADMIN).json['expedition']
    assert send(columns, values).status_code == 400
    assert client.get(path, headers=ADMIN).json['expedition'] == before
    assert send(headers, row).status_code == 200
    saved = client.get(path, headers=ADMIN).json['expedition']
    assert saved['modules'][0]['title']['de'] == 'Erste Station'


def test_upload_accounting_survives_failure_and_allows_exact_capacity(course_host, monkeypatch):
    client, db = course_host.client, course_host.store
    course = make_course(client)
    endpoint = f"{LIBRARY}/{course['id']}/assets"
    audio = b'ID3' + bytes(5120)
    monkeypatch.setattr(book_storage, 'BOOK_BYTES', 2 * len(audio))

    def upload():
        return client.post(endpoint, headers=ADMIN, data={'file': (io.BytesIO(audio), 'sample.mp3', 'audio/mpeg')})

    def usage():
        return (db.get('elearning_expeditions/' + course['id'])['asset_bytes'],
                db.get('book_usage/storage')['bytes'], len(db.list('elearning_assets')))

    original = book_storage.request

    def unavailable(method, *args, **kwargs):
        if method == 'POST':
            raise book_storage.BookError('Temporary outage', 503)
        return original(method, *args, **kwargs)

    assert upload().status_code == 201
    assert usage() == (len(audio), len(audio), 1)
    with monkeypatch.context() as isolated:
        isolated.setattr(book_storage, 'request', unavailable)
        assert upload().status_code == 503
    assert usage() == (len(audio), len(audio), 1)
    assert upload().status_code == 201
    assert upload().status_code == 413
    assert usage() == (2 * len(audio), 2 * len(audio), 2)


def test_drawing_import_keeps_local_paint_and_geometry_animation_only():
    drawing = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20">
      <defs><linearGradient id="tint"/></defs>
      <circle r="3" fill="url(#tint)" stroke="url(https://example.test/paint)">
        <animate attributeName="r" values="3;5" dur="2s"/>
        <animate attributeName="href" values="3;5" dur="2s"/>
        <animate attributeName="fill" values="3;5" dur="2s"/>
      </circle>
      <text font-family="font; src: url(https://example.test/font)">Label</text>
    </svg>"""
    cleaned = ET.fromstring(model.sanitize_svg_markup(drawing))
    circle = cleaned.find('.//{*}circle')
    assert circle.get('fill') == 'url(#tint)' and not circle.get('stroke')
    assert [a.get('attributeName') for a in circle.findall('{*}animate')] == ['r']
    label = cleaned.find('.//{*}text')
    assert label.text == 'Label' and not label.get('font-family')
    assert model.sanitize_svg_markup('<!DOCTYPE svg>' + drawing) == ''
