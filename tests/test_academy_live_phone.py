"""What a participant's phone gets from a live session: uploaded pictures, a full session, and the page itself."""
from __future__ import annotations

from lxml import html

from lecture_processor.services import elearning_live, elearning_storage
from tests.test_elearning_live_presentation import _auth, _seed_presentation_course, _start
from tests.test_elearning_live_presentation import live_env as live_env_fixture

live_env = live_env_fixture


def _with_pictures(db, *, shown='ast_live_shown', unused='ast_live_unused'):
    """The presentation with an uploaded picture on its first slide and one upload the course does not use."""
    course = db.get('elearning_expeditions/pres-course')
    step = course['modules'][0]['steps'][0]
    step['blocks'].append({'id': 'blk_photo', 'type': 'image', 'settings': {},
                           'data': {'media': {'kind': 'asset', 'assetId': shown, 'staticPath': ''}}})
    db.put('elearning_expeditions/pres-course', course)
    for aid in (shown, unused):
        db.put('elearning_assets/' + aid, {'id': aid, 'expedition_id': 'pres-course', 'path': aid, 'ready': True,
                                          'size': 3, 'content_type': 'image/webp'})
    elearning_storage.media_cache.clear()


def test_phones_load_the_uploaded_pictures_their_session_shows(live_env, monkeypatch):
    client, db = live_env
    _seed_presentation_course(db)
    _with_pictures(db)
    monkeypatch.setattr(elearning_storage.book_storage, 'request', lambda *_args, **_kwargs: b'img')
    code = _start(client)
    phone = client.get(f'/api/elearning/public/live/{code}?sid=sess_picture_phone')
    blocks = phone.json['currentSlide']['blocks']
    assert {'kind': 'asset', 'assetId': 'ast_live_shown', 'staticPath': ''} in [b['data'].get('media') for b in blocks]

    picture = client.get(f'/api/elearning/public/live/{code}/assets/ast_live_shown')
    assert picture.status_code == 200 and picture.data == b'img'
    assert picture.mimetype == 'image/webp'
    # The bytes behind an upload never change, so a room of phones loads each picture once.
    assert picture.headers['Cache-Control'] == 'private, max-age=31536000, immutable'

    # Only what the course shows to participants, and only from a session that exists.
    assert client.get(f'/api/elearning/public/live/{code}/assets/ast_live_unused').status_code == 404
    assert client.get(f'/api/elearning/public/live/{code}/assets/ast_nowhere').status_code == 404
    assert client.get('/api/elearning/public/live/ZZZZZ7/assets/ast_live_shown').status_code == 404
    # A picture that is missing never makes the session itself unknown to the phones.
    assert client.get(f'/api/elearning/public/live/{code}?sid=sess_picture_phone').status_code == 200

    client.patch(f'/api/elearning/live-sessions/{code}', headers=_auth(), json={'status': 'ended'})
    assert client.get(f'/api/elearning/public/live/{code}/assets/ast_live_shown').status_code == 404


def test_a_phone_without_a_place_hears_why_and_gets_in_once_a_place_frees_up(live_env, monkeypatch):
    client, db = live_env
    _seed_presentation_course(db)
    monkeypatch.setattr(elearning_live, 'MAX_PARTICIPANTS_PER_ADDRESS', 2)
    monkeypatch.setattr(elearning_live, 'MAX_PARTICIPANTS', 3)
    code = _start(client)
    state = f'/api/elearning/public/live/{code}'
    for n in range(2):
        assert client.get(f'{state}?sid=sess_school_{n:04d}').json['full'] == ''

    # The third phone on the school network: no place for it, and it hears so, also before it joins.
    refused = client.get(f'{state}?sid=sess_school_0002')
    assert refused.json['participantNum'] is None and refused.json['full'] == 'network'
    assert client.get(state).json['full'] == 'network'
    assert _answer_status(client, code, 'sess_school_0002') == 409

    # A phone on another network still gets in; once the session is full, the reason is the session.
    other = {'REMOTE_ADDR': '203.0.113.9'}
    assert client.get(f'{state}?sid=sess_mobile_0000', environ_base=other).json['full'] == ''
    assert client.get(f'{state}?sid=sess_mobile_0001', environ_base=other).json['full'] == 'room'

    # The others stop asking: the refused phone gets their place, also when it asks with its last ETag.
    later = elearning_live._now() + elearning_live._PARTICIPANT_TTL_SECONDS + 1
    monkeypatch.setattr(elearning_live, '_now', lambda: later)
    admitted = client.get(f'{state}?sid=sess_school_0002', headers={'If-None-Match': refused.headers['ETag']})
    assert admitted.status_code == 200
    assert admitted.json['full'] == '' and admitted.json['participantNum'] is not None
    assert _answer_status(client, code, 'sess_school_0002') == 200

    # A session that is over has no places to give.
    client.patch(f'/api/elearning/live-sessions/{code}', headers=_auth(), json={'status': 'ended'})
    assert client.get(f'{state}?sid=sess_after_the_end').json['full'] == ''


def _answer_status(client, code, sid):
    return client.post(f'/api/elearning/public/live/{code}/answer',
                       json={'sessionId': sid, 'blockId': 'blk_mf', 'value': 'myth'}).status_code


def test_the_join_page_carries_the_name_of_the_expedition_in_the_language_of_the_phone(live_env):
    client, _db = live_env
    for language, name, hint in (
        ('nl', 'xPEDitie Pijn', 'Veeg opzij of draai je telefoon om de hele tekening te zien.'),
        ('de', 'xPEDition Schmerz', 'Wischen Sie zur Seite oder drehen Sie Ihr Handy, um die ganze Zeichnung zu sehen.'),
    ):
        page = html.fromstring(client.get('/doe-mee/ABC234', headers={'Accept-Language': language}).data)
        assert page.findtext('.//title').endswith(' · ' + name)
        assert page.xpath('string(//header//strong)') == name
        # How to see the rest of a wide drawing waits in the viewer until a drawing needs it.
        hint_node = page.get_element_by_id('xl-viewer-hint')
        assert hint_node.text_content().strip() == hint and hint_node.get('hidden') is not None


def _presented_in(db, code, language):
    """The language the presenter's screen stores on the session, written here directly."""
    path = f'{elearning_live.LIVE_COLLECTION}/{code}'
    db.put(path, {**db.get(path), 'language': language})
    with elearning_live._LIVE_LOCK:
        entry = elearning_live._LIVE_CACHE.get(code)
        if entry is not None:
            entry['session'] = {**entry['session'], 'language': language}


def test_phones_hear_the_language_the_presenter_presents_in_and_every_switch(live_env):
    client, db = live_env
    _seed_presentation_course(db)
    code = _start(client)
    state = f'/api/elearning/public/live/{code}?sid=sess_language_phone'
    # A session from before sessions had a language has none.
    first = client.get(state)
    assert first.json['language'] == ''
    assert client.get(state, headers={'If-None-Match': first.headers['ETag']}).status_code == 304

    for language in ('de', 'nl'):
        before = client.get(state).headers['ETag']
        _presented_in(db, code, language)
        switched = client.get(state, headers={'If-None-Match': before})
        assert switched.status_code == 200 and switched.json['language'] == language
        assert client.get(state, headers={'If-None-Match': switched.headers['ETag']}).status_code == 304
    # Anything else stored there is no language.
    _presented_in(db, code, 'fr')
    assert client.get(state).json['language'] == ''


def test_the_live_pages_speak_the_language_the_session_is_presented_in(live_env):
    client, db = live_env
    _seed_presentation_course(db)
    code = _start(client)

    def language(path, phone='nl-NL,nl;q=0.9'):
        return html.fromstring(client.get(path, headers={'Accept-Language': phone}).data).get('lang')

    # A session from before sessions had a language: the link decides, then the phone. The Studio's choice is
    # the author's own and does not decide for a participant.
    client.set_cookie('xped-language', 'de')
    assert language(f'/doe-mee/{code}') == 'nl'
    assert language(f'/doe-mee/{code}', 'de-DE,de;q=0.9') == 'de'
    assert language(f'/doe-mee/{code}?lang=de') == 'de'
    assert language('/doe-mee', 'de-AT') == 'de'
    assert language('/doe-mee/privacy', 'de-AT') == 'de'

    _presented_in(db, code, 'de')
    client.set_cookie('xped-language', 'nl')
    for path in (f'/doe-mee/{code}', f'/doe-mee/{code.lower()}', f'/doe-mee/{code}/privacy', f'/doe-mee/{code}?lang=nl'):
        assert language(path) == 'de', path
    page = html.fromstring(client.get(f'/doe-mee/{code}').data)
    assert page.findtext('.//title') == 'Mitmachen · xPEDition Schmerz'
    privacy = html.fromstring(client.get(f'/doe-mee/{code}/privacy').data)
    assert privacy.findtext('.//title') == 'Datenschutz · xPEDition Schmerz'
    assert privacy.xpath('string(//header//strong)') == 'xPEDition Schmerz'

    # Once the session is over, the phone decides again.
    client.patch(f'/api/elearning/live-sessions/{code}', headers=_auth(), json={'status': 'ended'})
    assert language(f'/doe-mee/{code}') == 'nl'


def test_guessed_codes_on_the_join_page_cost_one_lookup(live_env, monkeypatch):
    client, db = live_env
    reads = []
    original = db.get

    def counted(path, *args, **kwargs):
        if path.startswith(elearning_live.LIVE_COLLECTION + '/'):
            reads.append(path)
        return original(path, *args, **kwargs)

    monkeypatch.setattr(db, 'get', counted)
    for _ in range(3):
        page = html.fromstring(client.get('/doe-mee/ZZZZZ7', headers={'Accept-Language': 'de'}).data)
        assert page.get('lang') == 'de'
    assert reads == [f'{elearning_live.LIVE_COLLECTION}/ZZZZZ7']
