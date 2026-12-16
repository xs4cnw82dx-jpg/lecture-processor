"""What the Studio's own pages say before any script runs: the error page, the help page, the legal page and settings."""
from lxml import html
import pytest

from scripts.academy_preview import academy_preview


@pytest.fixture()
def client(tmp_path):
    with academy_preview(tmp_path / 'synthetic.json') as app:
        yield app.test_client()


def page(client, path, locale='nl'):
    client.set_cookie('xped-language', locale)
    response = client.get(path)
    return response, html.fromstring(response.data)


@pytest.mark.parametrize(('locale', 'code'), [('nl', 'Foutcode 404'), ('de', 'Fehlercode 404')])
def test_the_missing_page_starts_with_its_title_and_names_its_code_after_the_way_back(client, locale, code):
    response, doc = page(client, '/bestaat-niet', locale)
    assert response.status_code == 404
    copy = doc.xpath('//main//div[@class="academy-error-copy"]')[0]
    parts = [child.get('class') or child.tag for child in copy]
    assert parts == ['academy-error-brand', 'h1', 'p', 'btn primary', 'academy-error-code']
    assert copy.xpath('./p[@class="academy-error-code"]')[0].text_content() == code


def test_the_german_privacy_page_uses_the_german_product_name(client):
    _, german = page(client, '/privacy', 'de')
    assert german.findtext('.//main/h1') == 'Datenschutz im xPEDition Schmerz Studio'
    assert 'Pijn' not in german.xpath('//main')[0].text_content()
    _, dutch = page(client, '/privacy', 'nl')
    assert dutch.findtext('.//main/h1') == 'Privacy in xPEDitie Pijn Studio'


@pytest.mark.parametrize(('locale', 'title', 'names'), [
    ('nl', 'Mappen, prullenbak en versies', {'Mapacties', 'Naar map verplaatsen', 'Naar prullenbak', 'Prullenbak', 'Terugzetten',
                                             'Versiegeschiedenis', 'Kopie maken van deze versie'}),
    ('de', 'Ordner, Papierkorb und Versionen', {'Ordneraktionen', 'In Ordner verschieben', 'In den Papierkorb', 'Papierkorb',
                                                'Wiederherstellen', 'Versionsverlauf', 'Kopie dieser Version erstellen'}),
])
def test_help_explains_folders_the_trash_and_version_history(client, locale, title, names):
    _, doc = page(client, '/hulp', locale)
    assert doc.xpath('//nav[contains(@class,"ac-help-toc")]//a[@href="#bewaren"]')[0].text_content() == title
    topic = doc.xpath('//section[@id="bewaren"]')[0]
    assert topic.findtext('h2') == title
    assert names <= {name.text_content() for name in topic.xpath('.//b[@class="ac-ui-name"]')}
    text = topic.text_content()
    assert '30' in text and '100' not in text
    assert ('oudere uren' if locale == 'nl' else 'ältere Stundenstände') in text
    if locale == 'de':
        assert not {'du', 'dein', 'deine', 'dich', 'dir'} & set(text.lower().replace('.', ' ').replace(',', ' ').split())


@pytest.mark.parametrize('locale', ['nl', 'de'])
def test_every_appearance_choice_has_an_icon(client, locale):
    _, doc = page(client, '/instellingen', locale)
    choices = doc.xpath('//*[@data-academy-theme]')
    assert len(choices) == 6  # the settings page and the account menu
    assert all(choice.xpath('./svg') for choice in choices)
