"""Academy style bundles are minified without changing what the rules select or declare,
and every bundle is complete."""
import re
from pathlib import Path

import pytest

from lecture_processor.academy_styles import _STYLES, minify_css, version_css_urls


def test_minifier_removes_comments_and_layout_whitespace():
    css = '/* heading */\n.a ,\n.b  >  .c {\n  color: red ;\n  margin: 0 auto;\n}\n'
    assert minify_css(css) == '.a,.b>.c{color:red;margin:0 auto}'


def test_minifier_keeps_whitespace_that_carries_meaning():
    css = '''
    .card :is(.title) .icon { width: calc(100% - (2 * 4px)); }
    @media screen and (max-width: 600px) { .a:not(.b) .c { grid-area: 1 / 2; } }
    .quote::before { content: "  two  spaces /* kept */ "; font: 600 18px/1.4 var(--font, sans-serif); }
    :root { --gap: 4px; }
    '''
    assert minify_css(css) == (
        '.card :is(.title) .icon{width:calc(100% - (2 * 4px))}'
        '@media screen and (max-width:600px){.a:not(.b) .c{grid-area:1 / 2}}'
        '.quote::before{content:"  two  spaces /* kept */ ";font:600 18px/1.4 var(--font,sans-serif)}'
        ':root{--gap: 4px}'
    )


class _Versions:
    def version(self, filename):
        return {'images/xped/art.webp': 'abc123', 'fonts/body.woff2': 'def456'}.get(filename)


def test_local_urls_gain_the_content_version_and_others_stay_untouched():
    css = ('a{background:url("../images/xped/art.webp")}'
           "@font-face{src:url('/static/fonts/body.woff2')}"
           'b{background:url(../images/missing.png)}'
           'c{mask:url("data:image/svg+xml,%3Csvg%3E")}'
           'd{background:url(https://example.test/x.png)}')
    assert version_css_urls(css, _Versions()) == (
        'a{background:url("/static/images/xped/art.webp?v=abc123")}'
        "@font-face{src:url('/static/fonts/body.woff2?v=def456')}"
        'b{background:url(../images/missing.png)}'
        'c{mask:url("data:image/svg+xml,%3Csvg%3E")}'
        'd{background:url(https://example.test/x.png)}'
    )


# Every custom property a bundle reads without a fallback is defined in that same bundle.
# Participant pages (the player and its error page) have no data-product attribute, so rules
# scoped to [data-product="academy"] never apply there and are left out of their check.
CSS = Path(__file__).resolve().parents[1] / 'static' / 'css'
PARTICIPANT_SURFACES = ('player', 'learner_error')
STUDIO_ONLY = re.compile(r'\[data-product=(["\']?)academy\1\]')


def _without_negations(selector):
    """Drop :not(...) arguments: a negated attribute does not limit where a rule applies."""
    out, index = [], 0
    while index < len(selector):
        if selector.startswith(':not(', index):
            depth, index = 1, index + 5
            while index < len(selector) and depth:
                depth += {'(': 1, ')': -1}.get(selector[index], 0)
                index += 1
            continue
        out.append(selector[index])
        index += 1
    return ''.join(out)


def _selector_list(selector):
    parts, depth, current = [], 0, ''
    for char in selector:
        depth += {'(': 1, ')': -1}.get(char, 0)
        if char == ',' and depth == 0:
            parts.append(current)
            current = ''
        else:
            current += char
    return [part.strip() for part in parts + [current] if part.strip()]


def _rules(layer):
    """Every rule of a sheet as (selector, declarations), with @media and @supports flattened."""
    css = re.sub(r'/\*.*?\*/', '', (CSS / f'{layer}.css').read_text(encoding='utf-8'), flags=re.S)
    return [(match[1].strip(), match[2]) for match in re.finditer(r'([^{};]*)\{([^{}]*)\}', css)]


def _studio_only(selector):
    return bool(selector) and not selector.startswith('@') and all(
        STUDIO_ONLY.search(_without_negations(part)) and '[data-academy-player]' not in part
        for part in _selector_list(selector))


@pytest.mark.parametrize('surface', sorted(_STYLES))
def test_every_custom_property_a_bundle_reads_is_defined_in_that_bundle(surface):
    defined, read = set(), {}
    for layer in _STYLES[surface]:
        for selector, declarations in _rules(layer):
            if surface in PARTICIPANT_SURFACES and _studio_only(selector):
                continue
            defined.update(re.findall(r'(--[\w-]+)\s*:', declarations))
            for name in re.findall(r'var\(\s*(--[\w-]+)\s*\)', declarations):
                read.setdefault(name, set()).add(layer)
    missing = {name: sorted(layers) for name, layers in read.items() if name not in defined}
    assert not missing, missing


def test_every_academy_bundle_starts_with_the_shared_base():
    """academy-base.css holds the notice, empty-state and control recipes every page relies on."""
    for surface, layers in _STYLES.items():
        assert 'academy-base' in layers, surface


def test_the_live_phone_sheet_leaves_out_the_studio_chrome(tmp_path):
    """A whole room opens the join page at once on one venue network: its one stylesheet stays small."""
    import gzip
    from scripts.academy_preview import academy_preview

    with academy_preview(tmp_path / 'synthetic-academy.json') as app:
        client = app.test_client()
        sheets = {}
        for page in ('/doe-mee', '/doe-mee/privacy'):
            html = client.get(page).get_data(as_text=True)
            [href] = re.findall(r'<link rel="stylesheet" href="([^"]+)"', html)
            sheets[page] = client.get(href.replace('&amp;', '&')).data
    assert sheets['/doe-mee'] == sheets['/doe-mee/privacy']
    # 43 KB compressed while it held the Studio's whole foundation layer. The statements that turn around on the
    # phone itself took it just past 38 KB.
    assert len(gzip.compress(sheets["/doe-mee"])) < 38_500
