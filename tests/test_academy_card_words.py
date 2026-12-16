"""The balance and take-home card words reach every page that shows the cards through the Academy catalogue:
the self-paced player, the live phone, the beamer and its notes in the page's language, and the editor's
preview in every course language."""
import re

import pytest

from lecture_processor.blueprints import academy_language
from tests.support.academy_catalog import catalog_globals
from tests.test_academy_server_audit import ADMIN, academy as academy_fixture, make_course

academy = academy_fixture
OTHER = {'nl': 'de', 'de': 'nl'}


def card_words(language):
    return {key: academy_language.compile_message(value)
            for key, value in academy_language.catalog(language)['activity'].items()
            if key.startswith(('balance.', 'takeHome.'))}


def catalogue_of(client, page):
    """The globals that the page's catalogue script sets, by name, and the language of that catalogue."""
    html = client.get(page).get_data(as_text=True)
    [(src, language)] = re.findall(r'<script src="(/academy/messages/(\w+)/[^"]+)"', html)
    return {'language': language, **catalog_globals(client.get(src.replace('&amp;', '&')).get_data(as_text=True))}


@pytest.mark.parametrize('language', academy_language.LANGUAGES)
def test_every_page_with_cards_has_their_words_in_its_language(academy, language):
    client = academy.client
    course = make_course(client, enabled=True)
    code = client.post(f"/api/elearning/expeditions/{course['id']}/live-sessions", headers=ADMIN, json={}).json['session']['code']
    client.set_cookie('xped-language', language)
    pages = {
        'player': f"/start/{course['share']['token']}",
        # A session that has no presented language yet speaks the language its link asks for.
        'live phone': f'/doe-mee/{code}?lang={language}',
        'beamer': f"/expedities/{course['id']}/presenteren",
        'beamer notes': f"/expedities/{course['id']}/presentator",
        'editor': f"/expedities/{course['id']}/bewerken",
        'editor phone preview': '/telefoonvoorbeeld/presentatie?lang=' + language,
    }
    for name, page in pages.items():
        catalogue = catalogue_of(client, page)
        # The player speaks the course's language: this course has only Dutch texts.
        assert catalogue['language'] == ('nl' if name == 'player' else language), name
        expected = card_words(catalogue['language'])
        assert {key: catalogue['XpedMessages'].get(key) for key in expected} == expected, name


@pytest.mark.parametrize('language', academy_language.LANGUAGES)
def test_the_editor_also_has_the_card_words_of_the_other_language_and_other_pages_do_not(academy, language):
    client = academy.client
    course = make_course(client, enabled=True)
    client.set_cookie('xped-language', language)
    other = OTHER[language]
    editor = catalogue_of(client, f"/expedities/{course['id']}/bewerken")
    statements = {key: value for key, value in academy_language.catalog(other)['shared'].items()
                  if key.startswith('statement.')}
    assert editor['XpedMessagesIn'] == {other: {**statements, **card_words(other)}}
    for path in (f"/start/{course['share']['token']}", f"/expedities/{course['id']}/presenteren"):
        page = catalogue_of(client, path)
        second = OTHER[page['language']]
        expected = {key: value for key, value in academy_language.catalog(second)['shared'].items()
                    if key.startswith('statement.')}
        assert page['XpedMessagesIn'] == {second: expected}
