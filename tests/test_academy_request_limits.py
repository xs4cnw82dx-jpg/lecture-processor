"""Request limits of the Academy: a full class on one network works, floods and guessing do not."""
import io
import json
from pathlib import Path

from lxml import html
import pytest

from lecture_processor.domains.elearning import model
from lecture_processor.services import academy_limits, elearning_live
from tests.test_academy_server_audit import ADMIN, LIBRARY, academy as academy_fixture, make_course, store_edit

academy = academy_fixture
SCHOOL = {'X-Forwarded-For': '198.51.100.20'}
ELSEWHERE = {'X-Forwarded-For': '203.0.113.9'}


@pytest.fixture(autouse=True)
def no_live_sessions():
    elearning_live._LIVE_CACHE.clear()
    yield
    elearning_live._LIVE_CACHE.clear()


@pytest.fixture(autouse=True)
def fixed_clock(monkeypatch):
    """The limits count in fixed windows. A test's requests share one window, also when a real window would end
    halfway: the clock stands still at the start of a minute and of ten minutes."""
    now = [1_200_000.0]
    monkeypatch.setattr(academy_limits, '_clock', lambda: now[0])
    return now


def _course_with_pictures(env, count):
    client, store, storage = env.client, env.store, env.storage
    course = make_course(client, enabled=True)
    ids = [f'ast_pic{n:02d}' for n in range(count)]
    for aid in ids:
        store.put('elearning_assets/' + aid, {'id': aid, 'expedition_id': course['id'], 'path': f'media/{aid}.webp',
                                              'size': 64, 'content_type': 'image/webp', 'ready': True})
        storage.data[f'media/{aid}.webp'] = b'p' * 64
    store_edit(store, course['id'], lambda c: c['modules'][0]['steps'][1]['blocks'].extend(
        {'id': 'img_' + aid, 'type': 'image', 'data': {'media': {'kind': 'asset', 'assetId': aid}}} for aid in ids))
    return course, ids


def test_a_class_of_150_phones_on_one_network_loads_everything_and_follows_a_live_session(academy):
    client = academy.client
    course, pictures = _course_with_pictures(academy, 40)
    public = '/api/elearning/public/' + course['share']['token']
    code = client.post(f"{LIBRARY}/{course['id']}/live-sessions", headers=ADMIN, json={}).json['session']['code']
    statuses = set()
    for phone in range(150):
        statuses.add(client.get('/start/' + course['share']['token'], headers=SCHOOL).status_code)
        statuses.add(client.get(public, headers=SCHOOL).status_code)
        statuses.update(client.get(f'{public}/assets/{aid}', headers=SCHOOL).status_code for aid in pictures)
        # A minute of polling a live session, every 1.5 seconds.
        statuses.update(client.get(f'/api/elearning/public/live/{code}?sid=phone_{phone:06d}', headers=SCHOOL).status_code
                        for _ in range(40))
    assert statuses == {200}
    # The presenter on the same network keeps their own share.
    presenter = client.get(f'/api/elearning/live-sessions/{code}/presenter-state', headers={**ADMIN, **SCHOOL})
    assert presenter.status_code == 200
    assert academy.storage.calls.count(('GET', 'media/ast_pic00.webp')) == 1


@pytest.mark.parametrize('bucket, url', [
    ('media', '{public}/assets/ast_pic00'),
    ('public', '{public}'),
    ('studio', '/api/elearning/expeditions'),
])
def test_each_kind_of_read_has_its_own_limit_per_address(academy, monkeypatch, bucket, url):
    client = academy.client
    course, _ = _course_with_pictures(academy, 1)
    url = url.format(public='/api/elearning/public/' + course['share']['token'])
    monkeypatch.setitem(academy_limits.GET_LIMITS, bucket, 3)
    for _ in range(3):
        assert client.get(url, headers={**ADMIN, **SCHOOL}).status_code == 200
    refused = client.get(url, headers={**ADMIN, **SCHOOL})
    assert refused.status_code == 429 and int(refused.headers['Retry-After']) >= 1
    assert refused.json['error'] == 'Please wait a moment before trying again.'
    # Another network, and the other kinds of reads on this one, are not affected.
    assert client.get(url, headers={**ADMIN, **ELSEWHERE}).status_code == 200
    other = '/api/academy/navigation' if bucket != 'studio' else '/api/elearning/public/' + course['share']['token']
    assert client.get(other, headers={**ADMIN, **SCHOOL}).status_code == 200


def test_a_learner_page_over_the_limit_shows_the_error_page(academy, monkeypatch):
    course = make_course(academy.client, enabled=True)
    monkeypatch.setitem(academy_limits.GET_LIMITS, 'public', 1)
    assert academy.client.get('/start/' + course['share']['token'], headers=SCHOOL).status_code == 200
    path = '/start/' + course['share']['token']
    refused = academy.client.get(path + '?lang=de&cohort=west', headers=SCHOOL)
    assert refused.status_code == 429 and refused.content_type.startswith('text/html')
    assert int(refused.headers['Retry-After']) >= 1
    page = html.fromstring(refused.data)
    assert page.get('lang') == 'de' and 'fontshare' not in refused.text
    assert page.findtext('.//h1') == 'Die Expedition kann gerade nicht geladen werden'
    assert page.xpath('//main//a[@href=""]/text()') == ['Erneut versuchen']
    link, = page.xpath('//footer/a/@href')
    assert link == path + '/privacy?lang=de&cohort=west'
    assert academy.client.get(link, headers=SCHOOL).status_code == 200


def test_studio_writes_outside_the_course_api_have_a_limit_per_address(academy, monkeypatch):
    client = academy.client
    course = make_course(client)
    monkeypatch.setattr(academy_limits, 'WRITES_PER_ADDRESS', 2)
    title = f"/api/academy/courses/{course['id']}/title"
    for name in ('Eerste', 'Tweede'):
        assert client.post(title, headers={**ADMIN, **SCHOOL}, json={'title': name}).status_code == 200
    assert client.post(title, headers={**ADMIN, **SCHOOL}, json={'title': 'Derde'}).status_code == 429
    assert client.post('/api/academy/folders', headers={**ADMIN, **SCHOOL}, json={'name': 'Map'}).status_code == 429
    assert client.post(title, headers={**ADMIN, **ELSEWHERE}, json={'title': 'Derde'}).status_code == 200


def test_unknown_learner_links_cost_one_lookup_and_an_address_that_keeps_guessing_waits(academy, monkeypatch):
    client, store = academy.client, academy.store
    course = make_course(client, enabled=True)
    assert client.get('/api/elearning/public/' + course['share']['token'], headers=ELSEWHERE).status_code == 200
    lookups = []
    get = store.get
    monkeypatch.setattr(store, 'get', lambda path, **kw: lookups.append(path) or get(path, **kw))
    for _ in range(3):
        assert client.get('/api/elearning/public/xped-unknownlink1', headers=SCHOOL).status_code == 404
    assert lookups.count('elearning_share_index/xped-unknownlink1') == 1
    monkeypatch.setattr(academy_limits, 'MISSES_PER_ADDRESS', 3)
    for guess in ('xped-unknownlink2', 'xped-unknownlink3'):
        assert client.get('/api/elearning/public/' + guess, headers=SCHOOL).status_code == 404
    assert client.get('/api/elearning/public/xped-unknownlink4', headers=SCHOOL).status_code == 429
    assert client.get('/start/xped-unknownlink4', headers=SCHOOL).status_code == 429
    assert 'elearning_share_index/xped-unknownlink4' not in lookups
    # A link that was opened before keeps working on that network, and other networks may still look up links.
    assert client.get('/api/elearning/public/' + course['share']['token'], headers=SCHOOL).status_code == 200
    assert client.get('/api/elearning/public/xped-unknownlink4', headers=ELSEWHERE).status_code == 404


def test_a_class_scanning_a_removed_link_counts_as_one_miss(academy, monkeypatch):
    client = academy.client
    monkeypatch.setattr(academy_limits, 'MISSES_PER_ADDRESS', 2)
    for _ in range(150):
        assert client.get('/start/xped-removedlink1', headers=SCHOOL).status_code == 404
    course = make_course(client, enabled=True)
    assert client.get('/start/' + course['share']['token'], headers=SCHOOL).status_code == 200


def test_unknown_live_codes_are_remembered_and_guessing_waits_while_a_real_session_works(academy, monkeypatch):
    client, store = academy.client, academy.store
    course = make_course(client, enabled=True)
    code = client.post(f"{LIBRARY}/{course['id']}/live-sessions", headers=ADMIN, json={}).json['session']['code']
    assert client.get(f'/api/elearning/live-sessions/{code}/presenter-state', headers=ADMIN).status_code == 200
    lookups = []
    get = store.get
    monkeypatch.setattr(store, 'get', lambda path, **kw: lookups.append(path) or get(path, **kw))
    for _ in range(3):
        missing = client.get('/api/elearning/public/live/ZZZZZ2?sid=phone_000001', headers=SCHOOL)
        assert missing.status_code == 404 and missing.json['error'] == 'This live session was not found.'
    assert lookups.count('elearning_live_sessions/ZZZZZ2') == 1
    monkeypatch.setattr(academy_limits, 'MISSES_PER_ADDRESS', 3)
    for guess in ('ZZZZZ3', 'ZZZZZ4'):
        assert client.get(f'/api/elearning/public/live/{guess}', headers=SCHOOL).status_code == 404
    assert client.get('/api/elearning/public/live/ZZZZZ5', headers=SCHOOL).status_code == 429
    assert client.post('/api/elearning/public/live/ZZZZZ5/answer', headers=SCHOOL, json={}).status_code == 429
    assert 'elearning_live_sessions/ZZZZZ5' not in lookups
    assert client.get(f'/api/elearning/public/live/{code}?sid=phone_000002', headers=SCHOOL).status_code == 200


def test_a_request_body_above_the_limit_is_refused_before_it_is_read(academy):
    client = academy.client
    course = make_course(client)
    oversized = b'{"name": "' + b'x' * (3 * 1024 * 1024) + b'"}'
    for url in ('/api/academy/folders', f"{LIBRARY}/{course['id']}/responses/reset",
                f"/api/academy/courses/{course['id']}/title"):
        # Someone who is not signed in is turned away before the body is read at all.
        assert client.post(url, data=oversized, content_type='application/json').status_code == 401, url
        assert client.post(url, data=oversized, content_type='application/json', headers=ADMIN).status_code == 413, url


def test_the_largest_drawing_and_a_large_course_still_save(academy):
    client = academy.client
    shapes = '<rect x="1" y="1" width="2" height="2" fill="#123456"/>' * 800
    wide = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1120 500">' + shapes + '</svg>'
    upright = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 720 900">' + shapes + '</svg>'
    # The limit counts the code as it is stored, after cleaning.
    assert 44_000 < len(model.sanitize_svg_markup(wide)) <= model.MAX_SVG_CHARS
    drawing = client.post('/api/academy/drawings', headers=ADMIN, json={
        'title': 'Groot', 'alt': 'Een grote tekening', 'svgMarkup': wide, 'svgMarkupMobile': upright})
    assert drawing.status_code == 201, drawing.json
    # The 22-slide starter with its drawings, as the editor sends it on every save.
    starter = json.loads((Path(__file__).resolve().parents[1] / 'templates/xped_starters/wij-teams-live.json').read_text(encoding='utf-8'))
    created = client.post(LIBRARY, headers=ADMIN, json=starter)
    assert created.status_code == 201, created.json
    course = created.json['expedition']
    lease = client.post(f"{LIBRARY}/{course['id']}/lease", headers=ADMIN, json={}).json
    body = {**course, 'lease_token': lease['lease_token'], 'base_revision': lease['revision']}
    assert len(json.dumps(body)) > 300_000
    saved = client.put(f"{LIBRARY}/{course['id']}", headers=ADMIN, json=body)
    assert saved.status_code == 200, saved.json


def test_one_ipv6_network_shares_one_count_and_ipv4_addresses_count_alone(academy, monkeypatch):
    client = academy.client
    course = make_course(client, enabled=True)
    public = '/api/elearning/public/' + course['share']['token']
    monkeypatch.setitem(academy_limits.GET_LIMITS, 'public', 2)
    for host in ('1', 'abcd:1'):
        assert client.get(public, headers={'X-Forwarded-For': f'2001:db8:7:9::{host}'}).status_code == 200
    assert client.get(public, headers={'X-Forwarded-For': '2001:db8:7:9:ffff::2'}).status_code == 429
    assert client.get(public, headers={'X-Forwarded-For': '2001:db8:7:a::1'}).status_code == 200
    for address in ('198.51.100.60', '198.51.100.60', '198.51.100.61'):
        assert client.get(public, headers={'X-Forwarded-For': address}).status_code == 200


def test_a_media_upload_of_several_megabytes_still_arrives(academy):
    course = make_course(academy.client)
    narration = b'ID3' + b'\x00' * (5 * 1024 * 1024)
    uploaded = academy.client.post(f"{LIBRARY}/{course['id']}/assets", headers=ADMIN, content_type='multipart/form-data',
                                   data={'file': (io.BytesIO(narration), 'uitleg.mp3', 'audio/mpeg')})
    assert uploaded.status_code == 201, uploaded.json
    meta = academy.store.get('elearning_assets/' + uploaded.json['asset']['id'])
    assert meta['size'] == len(narration) and academy.storage.data[meta['path']] == narration
