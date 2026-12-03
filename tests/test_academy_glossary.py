"""Keep retired interface terminology out of the Academy's published catalogs."""

import re

import pytest

from lecture_processor.blueprints.academy_language import catalog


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
    informal = re.compile(r'\b(?:du|dich|dir|dein|deine|deinen|deinem|deiner|deines)\b', re.IGNORECASE)
    matches = [
        f'{section}: {key} → {value}'
        for section, messages in catalog('de').items()
        for key, value in messages.items()
        if informal.search(re.sub(r'„[^“]*“', '', value))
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
