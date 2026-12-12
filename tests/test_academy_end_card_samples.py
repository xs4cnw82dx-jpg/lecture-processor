"""The editor page carries the sample lines of the end cards in every course language."""
import json

from lxml import html
import pytest

from lecture_processor.services import elearning_service as service
from scripts.academy_preview import academy_preview
from tests.test_elearning_api import MemoryStore


@pytest.fixture()
def academy(tmp_path, monkeypatch):
    with academy_preview(tmp_path / 'synthetic.json') as app:
        store = MemoryStore()
        monkeypatch.setattr(service, '_store', lambda _runtime: store)
        yield app.test_client()


def catalog_value(language, key):
    from lecture_processor.blueprints.academy_language import _all_messages
    return _all_messages(language)[key]


@pytest.mark.parametrize('interface', ['nl', 'de'])
@pytest.mark.parametrize('path', ['/expedities/my-course/bewerken', '/vertalen/synthetic-grant'])
def test_the_editor_page_holds_the_end_card_samples_in_both_languages(academy, interface, path):
    academy.set_cookie('xped-language', interface)
    page = html.fromstring(academy.get(path).data)
    samples = json.loads(page.find('body').get('data-end-card-samples'))
    keys = ['endCards.pointPlaceholder', 'endCards.helpPlaceholder', 'endCards.exampleQuestion', 'endCards.exampleAnswer']
    assert sorted(samples) == ['de', 'nl']
    for language in ('nl', 'de'):
        assert samples[language] == {key: catalog_value(language, key) for key in keys}
    assert samples['nl']['endCards.pointPlaceholder'] != samples['de']['endCards.pointPlaceholder']
