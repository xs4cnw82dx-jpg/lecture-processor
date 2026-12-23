"""Words and questions of a new balance scale."""
import json
import re
import shutil
import subprocess
from pathlib import Path

import pytest


ROOT = Path(__file__).resolve().parents[1]
NODE = shutil.which('node')
# The owner's words for the two sides are Belasting and Belastbaarheid. On a balance one side has more or less, never
# heavier or lighter, and nothing is calm as a filler.
OLD_SIDES = re.compile(r'\b(?:draaglast|draagkracht)\b', re.IGNORECASE)
RETIRED_ON_A_BALANCE = re.compile(r'\b(?:draaglast|draagkracht|zwaarder|lichter|rustige?)\b', re.IGNORECASE)
INFORMAL_GERMAN = re.compile(r'\b(?:du|dich|dir|dein|deine|deinen|deinem|deiner|deines)\b', re.IGNORECASE)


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


def _defaults():
    """What the editor gives a new balance, a new module with one, and a new course's word list."""
    script = ("const M = require('./static/js/elearning-model.js');"
              "process.stdout.write(JSON.stringify({block: M.createBlock('balance_scale'), module: M.createModule('action-balance', 0),"
              "glossary: M.DEFAULT_GLOSSARY, sides: ['nl', 'en', 'de'].map(lang => [M.ui(lang, 'load'), M.ui(lang, 'resource')])}))")
    return json.loads(subprocess.run([NODE, '-e', script], cwd=ROOT, check=True, capture_output=True, text=True).stdout)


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


@pytest.mark.skipif(not NODE, reason='reading the editor defaults needs Node')
def test_every_standard_item_of_a_new_balance_asks_its_own_question():
    assert _asks_in_every_language(_defaults()['block']['data']['factors'], ('nl', 'en', 'de')) == []
