"""Content-versioned Academy styles and scripts, assembled once per release in cascade order.

Every surface has one complete bundle. Studio pages instead link the same cascade as a
few parts: shared parts (``core``, ``authoring``, ``foundation``) that stay cached while
an author moves between pages, plus at most one part of the page's own. Bundles are
minified, and local ``url()`` references carry the referenced file's content version,
so fonts and artwork are cached as immutable too.
"""
from hashlib import sha256
from pathlib import Path
import posixpath
import re

from flask import Response, abort, current_app, request, url_for

from lecture_processor.runtime.static_assets import IMMUTABLE_CACHE_CONTROL, StaticVersions


_BASE = ('academy-base', 'academy', 'xped-theme')
_FOUNDATION = ('elearning-academy-experience', 'elearning-foundation', 'academy-shell')
_STUDIO = _BASE + _FOUNDATION
_STYLES = {
    'studio': _STUDIO,
    'home': _STUDIO + ('academy-overview',),
    'collaboration': _STUDIO + ('academy-collaboration',),
    'library': _BASE + ('elearning-studio',) + _FOUNDATION + ('academy-library',),
    'drawings': _BASE + ('elearning-studio',) + _FOUNDATION + ('academy-drawings',),
    'builder': _BASE + ('elearning-studio', 'elearning-builder-authoring', 'academy-report', 'academy-slide', 'academy-drawings',
                        'academy-participant-feedback') + _FOUNDATION,
    'report': _BASE + ('elearning-studio', 'academy-collaboration', 'academy-report') + _FOUNDATION,
    'player': ('academy-base', 'xped-theme', 'elearning-player', 'academy', 'elearning-academy-experience', 'academy-participant-feedback',
               'academy-participant-language', 'academy-private-balance'),
    'learner_error': ('xped-theme', 'elearning-player', 'academy-base', 'academy-learner-error'),
    'presenter': ('academy-base', 'xped-theme', 'elearning-player', 'academy', 'elearning-academy-experience', 'elearning-foundation', 'academy-slide', 'academy-presenter'),
    # The phone pages have the player's look and their own sheet, which also holds the few Studio rules they use.
    'live_join': ('academy-base', 'xped-theme', 'elearning-player', 'academy', 'elearning-academy-experience', 'academy-live-participant',
                  'academy-participant-feedback', 'academy-participant-language', 'academy-private-balance'),
}
# Parts shared by the Studio pages, which all render through academy/base.html.
_SHARED_PARTS = {'core': _BASE, 'authoring': ('elearning-studio',), 'foundation': _FOUNDATION}
_STUDIO_SURFACES = ('studio', 'home', 'collaboration', 'library', 'builder', 'report', 'drawings')

_URL = re.compile(r'''url\(\s*(?:"([^"]*)"|'([^']*)'|([^'"()\s]+))\s*\)''', re.IGNORECASE)
_TOKEN = re.compile(r'''("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|(/\*.*?\*/)|(\s+)|([^"'/\s]+|[/"'])''', re.DOTALL)
# Whitespace next to these characters never separates two tokens. Spaces before "(" or
# ":" and after ")" are kept: they are combinators (".a :is(.b)") or keywords ("and (").
_TIGHT_BEFORE = frozenset('{};,>!)')
_TIGHT_AFTER = frozenset('{};,>:(')
# A custom property keeps the space after its colon, as other minifiers leave its value as written.
_CUSTOM_PROPERTY = re.compile(r'(?:^|[{;])--[A-Za-z0-9_-]*:$')


def minify_css(css):
    """Drop comments and insignificant whitespace; strings are kept byte for byte."""
    out = []
    pending_space = False
    for string, comment, space, other in _TOKEN.findall(css):
        if comment or space:
            pending_space = True
            continue
        token = string or other
        if out:
            if pending_space and token[0] not in _TIGHT_BEFORE and (
                    out[-1][-1] not in _TIGHT_AFTER or _CUSTOM_PROPERTY.search(out[-1])):
                out.append(' ')
            elif token[0] == '}' and not string and out[-1][-1] == ';' and out[-1][0] not in '"\'':
                out[-1] = out[-1][:-1]
        pending_space = False
        out.append(token if string else token.replace(';}', '}'))
    return ''.join(out).strip()


def version_css_urls(css, versions, stylesheet_dir='css'):
    """Point local url()s at the content-versioned static URL that may be cached forever."""
    def replace(match):
        quote = '"' if match[1] is not None else "'" if match[2] is not None else ''
        target = next(group for group in match.groups() if group is not None)
        if re.match(r'(?:[a-z][a-z0-9+.-]*:|//|#)', target, re.IGNORECASE) or '?' in target:
            return match[0]
        if target.startswith('/static/'):
            filename = target[len('/static/'):]
        elif target.startswith('/'):
            return match[0]
        else:
            filename = posixpath.normpath(posixpath.join(stylesheet_dir, target))
        version = None if filename.startswith('..') else versions.version(filename)
        if not version:
            return match[0]
        return f'url({quote}/static/{filename}?v={version}{quote})'
    return _URL.sub(replace, css)


def _split_parts(surface, layers):
    """Cut a Studio cascade into shared parts and the page's own layers, in order."""
    parts, own, index = [], [], 0
    while index < len(layers):
        shared = next((name for name, group in _SHARED_PARTS.items()
                       if tuple(layers[index:index + len(group)]) == group), None)
        if shared:
            parts.append(shared)
            index += len(_SHARED_PARTS[shared])
        else:
            if not parts or parts[-1] != surface + '-page':
                parts.append(surface + '-page')
            own.append(layers[index])
            index += 1
    if parts.count(surface + '-page') > 1:
        raise RuntimeError(f'The {surface} styles need more than one page part.')
    return parts, tuple(own)


def register_academy_styles(app):
    static_root = Path(app.static_folder)
    versions = StaticVersions(static_root)
    names = {name for layers in _STYLES.values() for name in layers}
    names.add('xped-take-home-print')
    sources = {
        name: minify_css(version_css_urls((static_root / 'css' / f'{name}.css').read_text('utf-8'), versions))
        for name in names
    }
    bundle_layers = dict(_STYLES)
    bundle_layers.update(_SHARED_PARTS)
    # Print-only layout uses physical page units and is loaded by the card maker.
    bundle_layers['take-home-print'] = ('xped-take-home-print',)
    links = {surface: (surface,) for surface in _STYLES}
    for surface in _STUDIO_SURFACES:
        parts, own = _split_parts(surface, _STYLES[surface])
        if own:
            bundle_layers[surface + '-page'] = own
        links[surface] = tuple(parts)
    bundles = {}
    for name, layers in bundle_layers.items():
        content = '\n'.join(sources[layer] for layer in layers).encode('utf-8')
        bundles[name] = content, sha256(content).hexdigest()[:12]

    @app.get('/static/css/academy-<surface>.bundle.css')
    def academy_style(surface):
        if surface not in bundles:
            abort(404)
        content, version = bundles[surface]
        response = Response(content, mimetype='text/css')
        response.set_etag(version)
        response.headers['Cache-Control'] = IMMUTABLE_CACHE_CONTROL if request.args.get('v') == version else 'no-cache'
        return response.make_conditional(request)

    @app.template_global()
    def academy_stylesheet(surface):
        """The complete bundle of one surface."""
        return url_for('academy_style', surface=surface, v=bundles[surface][1])

    @app.template_global()
    def academy_stylesheets(surface):
        """The stylesheets a page links, in cascade order."""
        return [url_for('academy_style', surface=part, v=bundles[part][1]) for part in links[surface]]

    @app.template_global()
    def academy_script(filename):
        """A first-party script, minified wherever the runtime serves minified assets."""
        runtime = current_app.extensions['lecture_processor']['runtime']
        return url_for('static', filename=runtime.resolve_js_asset(filename))
