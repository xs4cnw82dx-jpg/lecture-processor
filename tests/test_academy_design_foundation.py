"""The Academy Studio's design foundation is served only on Academy author pages."""
import re

from lxml import html
import pytest

from scripts.academy_preview import academy_preview


FONTSHARE_STYLESHEET = 'https://api.fontshare.com/v2/css?f[]=general-sans@500,600&display=swap'
STUDIO_PAGES = ('/expedities', '/expedities/course/bewerken', '/expedities/course/resultaten',
                '/inloggen', '/privacy', '/instellingen')


@pytest.fixture()
def academy_client(tmp_path):
    with academy_preview(tmp_path / 'synthetic-firebase.json') as app:
        yield app.test_client()


def _stylesheets(page):
    return page.xpath('//head/link[@rel="stylesheet"]/@href')


@pytest.mark.parametrize('path', STUDIO_PAGES)
def test_academy_author_pages_load_versioned_cacheable_styles(academy_client, path):
    response = academy_client.get(path)
    assert response.status_code == 200
    page = html.fromstring(response.data)
    assert page.get('data-product') == 'academy'
    sheets = _stylesheets(page)
    assert FONTSHARE_STYLESHEET in sheets
    local = [sheet for sheet in sheets if sheet.startswith('/static/')]
    assert local
    # Scripts add their runtime rules to the last stylesheet of the cascade.
    assert page.xpath('//head/link[@data-elearning-styles]/@href') == local[-1:]
    for sheet in local:
        css = academy_client.get(sheet)
        assert css.status_code == 200 and css.mimetype == 'text/css'
        assert css.cache_control.immutable and css.get_etag()[0]
        assert academy_client.get(sheet, headers={'If-None-Match': css.headers['ETag']}).status_code == 304
        assert not academy_client.get(sheet.split('?')[0]).cache_control.immutable


@pytest.mark.parametrize('path, surface', (('/', 'home'), ('/expedities', 'library'),
                                           ('/expedities/course/bewerken', 'builder'),
                                           ('/expedities/course/resultaten', 'report'), ('/privacy', 'studio')))
def test_studio_pages_share_parts_that_keep_the_complete_cascade(academy_client, path, surface):
    page = html.fromstring(academy_client.get(path).data)
    local = [sheet for sheet in _stylesheets(page) if sheet.startswith('/static/')]
    complete = academy_client.get('/static/css/academy-' + surface + '.bundle.css').data
    assert b'\n'.join(academy_client.get(sheet).data for sheet in local) == complete
    shared = [sheet.split('?')[0] for sheet in local if 'core' in sheet or 'foundation' in sheet]
    assert shared == ['/static/css/academy-core.bundle.css', '/static/css/academy-foundation.bundle.css']


def test_style_bundles_reference_fonts_and_artwork_by_content_version(academy_client):
    css = academy_client.get('/static/css/academy-library.bundle.css').text
    references = re.findall(r'url\(["\']?(/static/[^"\')]+)', css)
    assert any('/fonts/books/xped-GeneralSans-Regular.woff2' in url for url in references)
    assert any('/images/xped/' in url for url in references)
    for url in references:
        asset = academy_client.get(url)
        assert asset.status_code == 200, url
        assert asset.cache_control.immutable, url
    page = html.fromstring(academy_client.get('/expedities').data)
    preloaded = page.xpath('//head/link[@rel="preload"][@as="font"]/@href')
    assert len(preloaded) == 2 and set(preloaded) <= set(references)


def test_academy_policy_allows_only_the_fontshare_hosts_the_studio_uses(academy_client):
    policy = academy_client.get('/expedities').headers['Content-Security-Policy']
    directives = dict(part.strip().split(' ', 1) for part in policy.split(';'))
    assert 'https://api.fontshare.com' in directives['style-src'].split()
    assert 'https://cdn.fontshare.com' in directives['font-src'].split()
    assert "'unsafe-inline'" not in directives['style-src']


def test_learner_pages_make_no_font_requests_to_fontshare(academy_client):
    player = academy_client.get('/start/synthetic-course-token')
    assert player.status_code == 404
    assert 'fontshare' not in player.text
    assert html.fromstring(player.data).get('data-product') is None


def test_privacy_page_discloses_the_fontshare_request(academy_client):
    page = html.fromstring(academy_client.get('/privacy').data)
    headings = [heading.text_content().strip() for heading in page.iter('h2')]
    assert 'Lettertypen in de studio' in headings
    text = re.sub(r'\s+', ' ', page.text_content())
    assert 'Fontshare' in text and 'IP-adres' in text and 'De deelnemerspagina’s laden deze lettertypen niet' in text


@pytest.mark.parametrize('path', ('/privacy', '/doe-mee/privacy', '/start/privacy'))
@pytest.mark.parametrize(('language', 'heading', 'daily', 'weekly', 'private_copy'), (
    ('nl', 'Back-ups', '7 dagen', '28 dagen', ('weegschaal', '90 dagen', 'beheerder', 'versleuteld')),
    ('de', 'Backups', '7 Tage', '28 Tage', ('Waage', '90 Tagen', 'Verwaltung', 'verschlüsselt')),
))
def test_privacy_page_says_how_long_backups_are_kept(academy_client, path, language, heading, daily, weekly, private_copy):
    academy_client.set_cookie('xped-language', language)
    page = html.fromstring(academy_client.get(path + '?lang=' + language).data)
    section = next(item for item in page.iter('h2') if item.text_content().strip() == heading)
    text = section.getnext().text_content()
    assert daily in text and weekly in text and 'Firebase Authentication' in text
    assert all(term in text for term in private_copy)


@pytest.mark.parametrize('path', ('/physio/elearning', '/physio/elearning/x/edit', '/physio/elearning/x/responses'))
def test_lecture_processor_studio_keeps_its_own_look(client, path):
    response = client.get(path)
    assert response.status_code == 200
    page = html.fromstring(response.data)
    assert page.get('data-product') is None
    assert not any('fontshare' in sheet or 'elearning-foundation' in sheet for sheet in _stylesheets(page))
