"""What the take-home cards of the balance need from the Academy: Instagram's glyph and the QR scripts."""
from lxml import html
import pytest

from scripts.academy_preview import academy_preview


@pytest.fixture
def academy_client(tmp_path):
    with academy_preview(tmp_path / 'synthetic-firebase.json') as app:
        yield app.test_client()


@pytest.mark.parametrize('size', [128, 256])
def test_the_glyph_for_the_links_and_the_cards_is_served(academy_client, size):
    response = academy_client.get(f'/static/images/social/instagram-glyph-{size}.png')
    assert response.status_code == 200
    assert response.mimetype == 'image/png'
    # A square picture of the size its name says.
    assert response.data[:8] == b'\x89PNG\r\n\x1a\n'
    assert int.from_bytes(response.data[16:20], 'big') == int.from_bytes(response.data[20:24], 'big') == size


@pytest.mark.parametrize('minified', ['0', '1'], ids=['source', 'minified'])
def test_learner_pages_name_the_qr_scripts_they_load_only_when_needed(academy_client, monkeypatch, minified):
    monkeypatch.setenv('USE_MINIFIED_JS_ASSETS', minified)
    for path in ('/doe-mee', '/telefoonvoorbeeld/zelf'):
        body = html.fromstring(academy_client.get(path).data).body
        sources = [body.get('data-qr-src'), body.get('data-qr-helper-src')]
        assert all(sources), path
        assert 'qrcode-generator' in sources[0] and 'elearning-qr' in sources[1]
        for source in sources:
            assert academy_client.get(source).status_code == 200, (path, source)
        # Neither script is on the page until a card with tips is made.
        loaded = html.fromstring(academy_client.get(path).data).xpath('//script/@src')
        assert not [src for src in loaded if 'qrcode' in src or 'elearning-qr' in src], path
