"""The Academy palette keeps text and controls readable in both themes, like theme.css."""

from __future__ import annotations

import re
from pathlib import Path

from lecture_processor.academy_styles import _STYLES
from tests.test_design_tokens import DECLARATION, _contrast

CSS = Path(__file__).resolve().parents[1] / 'static' / 'css'
FOUNDATION = CSS / 'elearning-foundation.css'
BASE = CSS / 'academy-base.css'
XPED_THEME = CSS / 'xped-theme.css'
# Every sheet a page of the Academy loads, from lecture_processor/academy_styles.py.
ACADEMY_SHEETS = sorted({CSS / f'{name}.css' for layers in _STYLES.values() for name in layers})
# Rules that only the Lecture Processor applies carry this prefix, so the Academy never sees them.
LECTURE_PROCESSOR_ONLY = ':where(html:not([data-product="academy"], [data-academy-player]))'
# Sheets shared with the Lecture Processor keep its corner sizes; the Academy's own sheets use the scale.
SHARED_WITH_LECTURE_PROCESSOR = {'xped-theme.css', 'elearning-studio.css', 'elearning-player.css', 'elearning-builder-authoring.css'}


def _css(path):
    return re.sub(r'/\*.*?\*/', '', path.read_text(encoding='utf-8'), flags=re.S)


def _palettes():
    source = FOUNDATION.read_text(encoding='utf-8')
    blocks = re.findall(
        r'(:root\[data-product="academy"\](?:\[data-theme="dark"\](?::not\(\[data-academy-player\]\))?)?)\s*\{([^{}]*)\}', source)
    light, dark = {}, {}
    for selector, body in blocks:
        values = {name: value.strip() for name, value in DECLARATION.findall(body)}
        (dark if 'dark' in selector else light).update(values)
    return light, {**light, **dark}


def _block(path, selector):
    match = re.search(re.escape(selector) + r'\s*\{([^{}]*)\}', _css(path))
    assert match, selector
    return {name: value.strip() for name, value in DECLARATION.findall(match.group(1))}


def _resolve(values, name):
    value = values[name]
    while value.startswith('var('):
        value = values[re.match(r'var\((--[\w-]+)', value).group(1)]
    return value


def _learner_palettes():
    """The course palette (xped-theme.css) with the learner's dark mode (academy-base.css) applied."""
    light = {**_block(XPED_THEME, ':root,\n[data-xped-theme]'), **_block(BASE, ':root')}
    dark = {**light, **_block(BASE, '.xped-surface-scope[data-xped-theme][data-learner-appearance="dark"]')}
    return light, dark


def test_the_learner_error_page_turns_dark_with_the_players_palette():
    """The page of a /start link that no longer opens has no script, so it carries its own copy of the dark palette."""
    player = _block(BASE, '.xped-surface-scope[data-xped-theme][data-learner-appearance="dark"]')
    error_page = _block(CSS / 'academy-learner-error.css', '.academy-learner-error-page')
    assert player
    assert error_page == player


def test_academy_text_tokens_stay_readable_on_every_surface_in_both_themes():
    for values in _palettes():
        surfaces = [values[name] for name in ('--theme-canvas', '--theme-surface', '--theme-surface-soft', '--theme-accent-soft')]
        for token in ('--theme-ink', '--theme-ink-soft', '--theme-muted-strong', '--theme-muted', '--theme-accent-ink'):
            for surface in surfaces:
                assert _contrast(values[token], surface) >= 4.5, (token, values[token], surface)
        for status in ('success', 'warning', 'danger'):
            assert _contrast(values[f'--theme-{status}-ink'], values[f'--theme-{status}-soft']) >= 4.5, status


def test_field_and_control_edges_stand_out_from_every_surface_in_both_themes():
    """Inputs, selects, checkboxes and the switch's off track reach 3:1 (WCAG 1.4.11)."""
    for values in _palettes():
        for surface in ('--theme-canvas', '--theme-surface', '--theme-surface-soft'):
            assert _contrast(values['--theme-control-border'], values[surface]) >= 3, (surface, values['--theme-control-border'])
            # One accent marks every selection, and the white tick and knob stay visible on it.
            assert _contrast(values['--ac-checkbox-on'], values[surface]) >= 3, (surface, values['--ac-checkbox-on'])
        assert _contrast('#ffffff', values['--ac-checkbox-on']) >= 3
        assert _contrast('#ffffff', values['--theme-control-border']) >= 3


def test_placeholders_use_the_full_muted_text_colour():
    """Placeholder text reaches 4.5:1 because it is the muted text token at full strength."""
    placeholders = re.findall(r'::placeholder\s*\{([^{}]*)\}', _css(FOUNDATION))
    assert placeholders
    for declarations in placeholders:
        assert 'var(--theme-muted)' in declarations or 'var(--theme-muted-strong)' in declarations, declarations
        opacity = re.search(r'opacity\s*:\s*([\d.]+)', declarations)
        assert opacity is None or float(opacity.group(1)) == 1, declarations


def test_notice_tones_stay_readable_in_the_studio_and_on_participant_pages():
    """A notice's text and its tone colour both read on its tinted background, in every theme."""
    for values in _palettes():
        for tone in ('accent', 'success', 'warning', 'danger'):
            soft = values[f'--theme-{tone}-soft']
            assert _contrast(values[f'--theme-{tone}-ink'], soft) >= 4.5, tone
            assert _contrast(values['--theme-ink'], soft) >= 4.5, tone
    for values in _learner_palettes():
        for tone in ('info', 'success', 'warning', 'danger'):
            soft = _resolve(values, f'--ac-learner-{tone}-soft')
            assert _contrast(_resolve(values, f'--ac-learner-{tone}-ink'), soft) >= 4.5, (tone, soft)
            assert _contrast(_resolve(values, '--xped-ink'), soft) >= 4.5, (tone, soft)


def test_ink_on_strong_fills_follows_the_learners_dark_mode():
    """Text on navy and on coloured fills stays readable when the learner's page turns dark."""
    for values in _learner_palettes():
        navy = _resolve(values, '--xped-navy')
        assert _contrast(_resolve(values, '--xped-on-navy'), navy) >= 4.5, navy
        for fill in ('--xped-blue', '--xped-mint'):
            assert _contrast(_resolve(values, '--xped-on-fill'), _resolve(values, fill)) >= 3, fill


def test_academy_overrides_only_semantic_tokens_that_theme_css_defines():
    theme = (FOUNDATION.parent / 'theme.css').read_text(encoding='utf-8')
    defined = set(re.findall(r'(--theme-[a-z-]+)\s*:', theme))
    light, dark = _palettes()
    overridden = {name for name in {*light, *dark} if name.startswith('--theme-')}
    assert overridden <= defined, sorted(overridden - defined)
    assert sorted(name for name in light if name.startswith('--theme-')) == sorted(
        name for name in dark if name.startswith('--theme-'))


def test_academy_chart_colours_stand_out_from_their_track():
    for values in _palettes():
        for token in ('--chart-fill', '--chart-good'):
            assert _contrast(values[token], values['--chart-track']) >= 3, (token, values[token])


def _rules(path):
    """Every rule of a sheet as (selector, declarations), with @media and @supports flattened."""
    return [(match[1].strip(), match[2]) for match in re.finditer(r'([^{};]*)\{([^{}]*)\}', _css(path))]


def test_every_academy_stylesheet_uses_palette_tokens_and_supported_font_weights():
    """Colours come from tokens in every sheet an Academy page loads, so dark mode can follow them.
    Only rules marked as Lecture-Processor-only may name a colour directly."""
    properties = re.compile(r'(?:^|;)\s*([\w-]+)\s*:\s*([^;]+)')
    assert {path.name for path in ACADEMY_SHEETS} >= {'xped-theme.css', 'elearning-studio.css', 'elearning-player.css'}
    for path in ACADEMY_SHEETS:
        for selector, declarations in _rules(path):
            if selector.startswith(LECTURE_PROCESSOR_ONLY):
                continue
            for prop, value in properties.findall(declarations):
                if not prop.startswith('--'):
                    assert not re.search(r'#[a-fA-F0-9]{3,8}\b', value), (path.name, selector, prop, value)
                if prop == 'font-weight' or prop.startswith('--font-weight'):
                    assert value.strip() not in ('800', '900'), (path.name, prop, value)


def test_pages_without_the_studio_fonts_choose_their_medium_and_semibold_weights():
    """Learner pages and the beamer load only General Sans 400 and 700. Their sheets name the weights in
    between through tokens, which are Regular and Bold there and 500 and 600 on Studio pages."""
    from lecture_processor.academy_styles import _STUDIO_SURFACES

    others = [surface for surface in _STYLES if surface not in _STUDIO_SURFACES]
    assert set(others) >= {'player', 'learner_error', 'live_join', 'presenter'}
    sheets = sorted({CSS / f'{name}.css' for surface in others for name in _STYLES[surface]})
    literal = re.compile(r'(?:^|;)\s*(?:font-weight|font)\s*:\s*(?:500|600)\b')
    for path in sheets:
        for selector, declarations in _rules(path):
            if not selector.startswith(LECTURE_PROCESSOR_ONLY):
                assert not literal.search(declarations), (path.name, selector)
    base = _block(BASE, ':root')
    assert (base['--xped-weight-medium'], base['--xped-weight-semibold']) == ('400', '700')
    # The Studio values live in the one sheet that only Studio pages, which load Fontshare, include.
    assert all('academy-shell' in _STYLES[surface] for surface in _STUDIO_SURFACES)
    assert not any('academy-shell' in _STYLES[surface] for surface in others)
    studio = _block(CSS / 'academy-shell.css', ':root[data-product="academy"]')
    assert (studio['--xped-weight-medium'], studio['--xped-weight-semibold']) == ('500', '600')


def test_studio_component_corners_use_the_shared_shape_scale():
    """Protect the component scale, while allowing circles, square edges and artwork."""
    light, _ = _palettes()
    assert {name: value for name, value in light.items() if name.startswith('--ac-radius-')} == {
        '--ac-radius-control': '6px', '--ac-radius-surface': '10px', '--ac-radius-round': '999px',
    }
    allowed = {'0', 'var(--ac-radius-control)', 'var(--ac-radius-surface)', 'var(--ac-radius-round)', 'var(--journey-radius)'}
    for path in ACADEMY_SHEETS:
        if path.name in SHARED_WITH_LECTURE_PROCESSOR:
            continue
        for value in re.findall(r'(?<![\w-])border-radius\s*:\s*([^;}]+)', _css(path)):
            for part in value.strip().split():
                assert part in allowed or part.endswith('%'), (path.name, value)


def test_the_live_phone_keeps_the_studio_palette_it_copies():
    """The join page and its privacy page skip the foundation sheet and carry the few Studio tokens they use in
    their own sheet. Each must keep the foundation's light value, so the two never drift apart."""
    copied = _block(CSS / 'academy-live-participant.css', ':root[data-product="academy"]')
    light, _ = _palettes()
    assert len(copied) > 20
    assert {name: light.get(name) for name in copied} == copied
