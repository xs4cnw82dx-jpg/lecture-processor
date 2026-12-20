"""A point's appearance belongs to its ID, across translations and distribution."""

from tests.test_academy_course_languages import _import_sheet, _publish, _sheet
from tests.test_academy_server_audit import ADMIN, LIBRARY, academy as academy


def test_point_colors_are_validated_and_preserved_across_translation_and_publication(academy):
    client = academy.client
    eid, public = _publish(client, start={'takeaway': {'points': [
        {'id': 'first', 'label': {'nl': 'Een', 'de': 'Eins'}, 'color': '#a123bf'},
        {'id': 'second', 'label': {'nl': 'Twee'}, 'color': '#ffd617'},
        {'id': 'last', 'label': {'nl': 'Drie', 'de': 'Drei'}, 'color': 'url(#pattern)'},
    ]}})
    rows = _sheet(client, eid, 'nl', 'de')
    labels = {row['field_key']: row for row in rows if row['field_key'].startswith('startPage.takeaway.')}
    assert labels.keys() == {f'startPage.takeaway.{point}.label' for point in ['first', 'second', 'last']}
    labels['startPage.takeaway.second.label']['target_de'] = 'Zwei'
    _import_sheet(client, eid, 'de', rows)

    for path, headers in ((public, {}), (f'{LIBRARY}/{eid}/participant-view', ADMIN)):
        points = client.get(path, headers=headers).json['expedition']['startPage']['takeaway']['points']
        assert [(point['id'], point['label']['de'], point.get('color')) for point in points] == [
            ('first', 'Eins', '#A123BF'), ('second', 'Zwei', '#FFD617'), ('last', 'Drei', None),
        ]
