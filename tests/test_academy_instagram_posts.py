"""The editor names the list of Instagram posts an author can link to a balance item, and the Academy serves it."""
import re

from lxml import html
import pytest

from scripts.academy_preview import academy_preview

POST_CODE = re.compile(r'^[A-Za-z0-9_-]{5,64}$')


@pytest.fixture()
def academy_client(tmp_path):
    with academy_preview(tmp_path / 'synthetic-firebase.json') as app:
        yield app.test_client()


def test_the_editor_loads_a_list_of_posts_each_with_a_code_and_titles(academy_client):
    page = html.fromstring(academy_client.get('/expedities/course/bewerken').data)
    url = page.find('.//body').get('data-instagram-posts')
    assert url and url.startswith('/static/data/xped-instagram-posts.json')
    response = academy_client.get(url)
    assert response.status_code == 200
    posts = response.get_json()
    assert isinstance(posts, list)
    for post in posts:
        assert POST_CODE.fullmatch(post['shortcode'])
        assert post['url'].startswith('https://www.instagram.com/')
        assert post['title_nl'] and post['title_de'] and len(post['title_nl']) <= 80 and len(post['title_de']) <= 80


def test_only_the_list_of_posts_is_served_from_the_data_folder(academy_client):
    assert academy_client.get('/static/data/xped-instagram-posts.json').status_code == 200
    assert academy_client.get('/static/data/other.json').status_code == 404
