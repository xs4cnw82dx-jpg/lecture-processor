"""Academy style bundles are minified without changing what the rules select or declare."""
from lecture_processor.academy_styles import minify_css, version_css_urls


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
