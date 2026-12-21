"""Drawing prompt examples survive a save and reload in the Academy library."""
from pathlib import Path
from xml.etree import ElementTree as ET

import pytest

from tests.test_academy_drawings import API, headers, library as library_fixture

library = library_fixture
EXAMPLES = Path(__file__).parent / 'fixtures' / 'academy_drawings'


@pytest.mark.parametrize('filename, animated', [
    ('voorbeeld-rookmelder.svg', False),
    ('voorbeeld-steentje-animatie.svg', True),
])
def test_library_preserves_example_and_recognises_motion(library, filename, animated):
    client, _ = library
    source = (EXAMPLES / filename).read_text(encoding='utf-8')
    title = ET.fromstring(source).findtext('{http://www.w3.org/2000/svg}title')
    saved = client.post(API, headers=headers(), json={'title': title, 'svgMarkup': source})
    assert saved.status_code == 201, saved.json
    assert saved.json['removed'] == []
    drawing = saved.json['drawing']
    loaded = client.get(API + '/' + drawing['id'], headers=headers())
    assert loaded.status_code == 200
    # Canonical XML preserves text, child order and every attribute, independent of how empty tags are written.
    for version in (drawing, loaded.json['drawing']):
        assert version['isAnimated'] is animated
        assert ET.canonicalize(version['svgMarkup']) == ET.canonicalize(source)
