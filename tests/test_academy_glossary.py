"""Keep retired interface terminology out of the Academy's published catalogs, its starters and the balance defaults."""

import json
from pathlib import Path
import re
import shutil
import subprocess

import pytest

from lecture_processor.blueprints.academy_language import catalog
from lecture_processor.domains.elearning import model

ROOT = Path(__file__).resolve().parents[1]
NODE = shutil.which('node')
STARTERS = sorted((ROOT / 'templates/xped_starters').glob('*.json'))
POSTS = {post['shortcode']: post for post in json.loads((ROOT / 'static/data/xped-instagram-posts.json').read_text(encoding='utf-8'))}
# The owner's words for the two sides are Belasting and Belastbaarheid. On a balance one side has more or less, never
# heavier or lighter, and nothing is calm as a filler.
OLD_SIDES = re.compile(r'\b(?:draaglast|draagkracht)\b', re.IGNORECASE)
RETIRED_ON_A_BALANCE = re.compile(r'\b(?:draaglast|draagkracht|zwaarder|lichter|rustige?)\b', re.IGNORECASE)
INFORMAL_GERMAN = re.compile(r'\b(?:du|dich|dir|dein|deine|deinen|deinem|deiner|deines)\b', re.IGNORECASE)


@pytest.mark.parametrize(('language', 'retired'), [
    ('nl', r'pilotlinks?|medebewerkers?|co[- ]?editors?|cohort(?:en)?'),
    ('de', r'pilotlinks?|lernlinks?|co[- ]?editor(?:en)?|kohort(?:e|en)?'),
])
def test_academy_catalog_uses_current_product_terms(language, retired):
    pattern = re.compile(rf'\b(?:{retired})\b', re.IGNORECASE)
    matches = [
        f'{section}: {key} → {value}'
        for section, messages in catalog(language).items()
        for key, value in messages.items()
        if pattern.search(value)
    ]
    assert not matches, '\n'.join(matches)


# German words that are the same as their English source text.
_SAME_IN_GERMAN = {'Horizontal %', 'Horizontal (%)', 'Layout', 'Feedback', 'Option', 'Option ', 'Expedition', 'Backups'}


def test_german_catalog_has_no_english_left_where_dutch_is_translated():
    dutch = {key: value for messages in catalog('nl').values() for key, value in messages.items()}
    untranslated = [
        f'{section}: {key}'
        for section, messages in catalog('de').items()
        for key, value in messages.items()
        if value == key and dutch.get(key) != key and key not in _SAME_IN_GERMAN
    ]
    assert not untranslated, '\n'.join(untranslated)


def test_german_catalog_addresses_people_formally():
    # Text quoted for an AI model (between „ and “) may stay informal.
    matches = [
        f'{section}: {key} → {value}'
        for section, messages in catalog('de').items()
        for key, value in messages.items()
        if INFORMAL_GERMAN.search(re.sub(r'„[^“]*“', '', value))
    ]
    assert not matches, '\n'.join(matches)


def test_dutch_catalog_keeps_the_owner_terms_for_the_balance():
    retired = re.compile(r'\b(?:draaglast|draagkracht|rustige?)\b|\bzwaarder\b', re.IGNORECASE)
    matches = [
        f'{section}: {key} → {value}'
        for section, messages in catalog('nl').items()
        for key, value in messages.items()
        if retired.search(value)
    ]
    assert not matches, '\n'.join(matches)


def _strings(value):
    """Every text in a part of a course, drawings and notes for the presenter included."""
    if isinstance(value, dict):
        for item in value.values():
            yield from _strings(item)
    elif isinstance(value, list):
        for item in value:
            yield from _strings(item)
    elif isinstance(value, str):
        yield value


def _german(value):
    if isinstance(value, dict):
        if isinstance(value.get('de'), str):
            yield value['de']
        for key, item in value.items():
            if key != 'de':
                yield from _german(item)
    elif isinstance(value, list):
        for item in value:
            yield from _german(item)


def _starter(path):
    """A starter as an author gets it from the Academy."""
    return model.validate_authored_expedition(json.loads(path.read_text(encoding='utf-8')))


def _balance_steps(course):
    return [step for module in course['modules'] for step in module['steps']
            if any(block['type'] == 'balance_scale' for block in step['blocks'])]


def _balances(course):
    return [block for step in _balance_steps(course) for block in step['blocks'] if block['type'] == 'balance_scale']


def _defaults():
    """What the editor gives a new balance, a new module with one, and a new course's word list."""
    script = ("const M = require('./static/js/elearning-model.js');"
              "process.stdout.write(JSON.stringify({block: M.createBlock('balance_scale'), module: M.createModule('action-balance', 0),"
              "glossary: M.DEFAULT_GLOSSARY, sides: ['nl', 'en', 'de'].map(lang => [M.ui(lang, 'load'), M.ui(lang, 'resource')])}))")
    return json.loads(subprocess.run([NODE, '-e', script], cwd=ROOT, check=True, capture_output=True, text=True).stdout)


@pytest.mark.parametrize('path', STARTERS, ids=lambda path: path.stem)
def test_starters_use_the_owner_terms_for_the_balance(path):
    course = _starter(path)
    found = [text for text in _strings(course) if OLD_SIDES.search(text)]
    found += [text for text in _strings(_balance_steps(course)) if RETIRED_ON_A_BALANCE.search(text)]
    found += [text for text in _german(course) if INFORMAL_GERMAN.search(text)]
    assert _balances(course) and not found, found


@pytest.mark.skipif(not NODE, reason='reading the editor defaults needs Node')
def test_a_new_balance_uses_the_owner_terms_and_addresses_germans_formally():
    defaults = _defaults()
    found = [text for text in _strings(defaults) if OLD_SIDES.search(text)]
    found += [text for text in _strings(defaults['block']) if RETIRED_ON_A_BALANCE.search(text)]
    found += [text for text in _german(defaults) if INFORMAL_GERMAN.search(text)]
    assert not found, found
    labels = {factor['label']['nl'] for factor in defaults['block']['data']['factors']}
    assert len(labels) == 22 and 'Iets wat je energie geeft' not in labels


def _asks_in_every_language(factors, languages):
    return [(factor['id'], key, lang) for factor in factors if not factor.get('hidden')
            for key in ('question', 'lowLabel', 'highLabel') for lang in languages
            if not str((factor.get(key) or {}).get(lang) or '').strip()]


@pytest.mark.parametrize('path', STARTERS, ids=lambda path: path.stem)
def test_every_item_of_a_starter_balance_asks_its_own_question_in_dutch_and_german(path):
    for balance in _balances(_starter(path)):
        assert _asks_in_every_language(balance['data']['factors'], ('nl', 'de')) == []


@pytest.mark.skipif(not NODE, reason='reading the editor defaults needs Node')
def test_every_standard_item_of_a_new_balance_asks_its_own_question():
    assert _asks_in_every_language(_defaults()['block']['data']['factors'], ('nl', 'en', 'de')) == []


def _posts_kept(factors):
    """Each linked post, with whether it is in the list of posts and the item keeps that post's titles."""
    return [(factor['id'], factor['post'] in POSTS and factor.get('postTitle') == {
        'nl': POSTS[factor['post']]['title_nl'], 'en': POSTS[factor['post']]['title_nl'], 'de': POSTS[factor['post']]['title_de']})
        for factor in factors if factor.get('post')]


@pytest.mark.parametrize('path', STARTERS, ids=lambda path: path.stem)
def test_every_post_of_a_starter_is_in_the_list_of_posts(path):
    for balance in _balances(_starter(path)):
        kept = _posts_kept(balance['data']['factors'])
        assert kept and all(ok for _, ok in kept), kept


@pytest.mark.skipif(not NODE, reason='reading the editor defaults needs Node')
def test_every_post_of_a_new_balance_is_in_the_list_of_posts():
    kept = _posts_kept(_defaults()['block']['data']['factors'])
    assert len(kept) == 17 and all(ok for _, ok in kept), kept
