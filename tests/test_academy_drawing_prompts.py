"""The Academy defaults are shared by all authors, and changed only by the Studio administrator."""
import pytest
from lxml import html

from tests.test_academy_drawings import headers, library as library_fixture

library = library_fixture
URL = '/api/academy/drawing-prompts'
ADMIN = headers('studio-owner')


def test_global_prompt_overrides_and_reset_are_independent(library):
    client, _ = library
    assert client.get(URL).status_code == 401
    assert client.get(URL, headers=ADMIN).json == {'editable': True, 'prompts': {'drawing': None, 'animation': None}}
    assert client.patch(URL, headers=ADMIN, json={'drawing': '  Teken met <text>.  '}).status_code == 200
    assert client.patch(URL, headers=ADMIN, json={'animation': 'Animeer.\nRustig.'}).status_code == 200
    for uid in ('author', 'colleague'):
        response = client.get(URL, headers=headers(uid))
        assert response.cache_control.no_store
        assert response.json == {'editable': False, 'prompts': {'drawing': 'Teken met <text>.', 'animation': 'Animeer.\nRustig.'}}
        assert client.patch(URL, headers=headers(uid), json={'drawing': 'Overschreven'}).status_code == 403
    assert client.patch(URL, headers=ADMIN, json={'animation': None}).json['prompts'] == {
        'drawing': 'Teken met <text>.', 'animation': None}
    assert client.patch(URL, headers=ADMIN, json={'drawing': None}).status_code == 200
    assert client.get(URL, headers=headers()).json['prompts'] == {'drawing': None, 'animation': None}


def test_admin_can_save_a_long_animation_up_to_the_same_limit_as_the_form(library):
    client, _ = library
    page = html.fromstring(client.get('/instellingen').data)
    limits = page.xpath('//*[@data-prompt-kind]//textarea/@maxlength')
    assert limits == ['10000', '10000']
    value = 'Ü' * int(limits[1])
    assert client.patch(URL, headers=ADMIN, json={'animation': value}).status_code == 200
    assert client.patch(URL, headers=ADMIN, json={'animation': value + '!'}).status_code == 400
    assert client.get(URL, headers=headers()).json['prompts']['animation'] == value


@pytest.mark.parametrize('bad', [{}, {'drawing': False}, {'drawing': '  '}, {'drawing': 'x' * 10001},
                                 {'animation': ['test']}, {'animation': 'Test', 'role': 'admin'}])
def test_bad_prompt_writes_are_rejected_without_changing_the_other_prompt(library, bad):
    client, _ = library
    assert client.patch(URL, headers=ADMIN, json={'animation': 'Rustig.'}).status_code == 200
    assert client.patch(URL, headers=ADMIN, json=bad).status_code == 400
    assert client.get(URL, headers=headers()).json['prompts'] == {'drawing': None, 'animation': 'Rustig.'}
