"""The language a live session is presented in, and the closing card a beamer shows when it is opened again."""
from __future__ import annotations

from lecture_processor.domains.elearning import model
from lecture_processor.services import elearning_live
from tests.test_elearning_live_presentation import _auth, _seed_presentation_course, live_env  # noqa: F401

START = '/api/elearning/expeditions/{}/live-sessions'


def _both(nl, de):
    return {'nl': nl, 'de': de}


def _seed_bilingual_course(db, eid='two-languages'):
    """A presentation translated in full, so it is presented in Dutch and in German."""
    course = model.validate_authored_expedition({
        'title': 'Pijn begrijpen',
        'defaultLanguage': 'nl',
        'enabledLanguages': ['nl', 'de'],
        'deliveryMode': 'presentation',
        'startPage': {'title': _both('Welkom', 'Willkommen'), 'subtitle': _both('Doe mee', 'Machen Sie mit')},
        'modules': [{
            'id': 'mod_1', 'title': _both('Station 1', 'Station 1'), 'domain': 'bio',
            'steps': [{
                'id': 'stp_1', 'title': _both('Stelling', 'Aussage'),
                'blocks': [{'id': 'blk_mf', 'type': 'myth_fact', 'data': {
                    'statement': _both('Meer pijn is meer schade.', 'Mehr Schmerz ist mehr Schaden.'),
                    'correctAnswer': 'myth',
                    'explanation': _both('Pijn is een alarm.', 'Schmerz ist ein Alarm.'),
                }}],
            }],
        }],
    })
    course.update({'id': eid, 'owner_uid': 'owner',
                   'share': {'token': 'xped-two-tok', 'enabled': True, 'collectResponses': False, 'collectionVersion': 'v1'}})
    db.put('elearning_expeditions/' + eid, course)
    db.put('elearning_share_index/xped-two-tok', {'expedition_id': eid})
    return course


def _phone(client, code, etag=None):
    headers = {'X-Xped-Participant': 'sess_language_phone_1'}
    if etag:
        headers['If-None-Match'] = etag
    return client.get(f'/api/elearning/public/live/{code}', headers=headers)


def test_phones_follow_the_language_the_beamer_presents_in(live_env):  # noqa: F811
    client, db = live_env
    _seed_bilingual_course(db)
    started = client.post(START.format('two-languages'), headers=_auth(), json={'language': 'de'})
    assert started.status_code == 201
    code = started.json['session']['code']
    assert started.json['session']['language'] == 'de'
    assert db.get(f'elearning_live_sessions/{code}')['language'] == 'de'

    first = _phone(client, code)
    assert first.status_code == 200 and first.json['language'] == 'de'
    # The presenter presents in Dutch now: a phone that asks with its old tag hears it, not "nothing changed".
    changed = client.patch(f'/api/elearning/live-sessions/{code}', headers=_auth(), json={'language': 'nl'})
    assert changed.status_code == 200 and changed.json['session']['language'] == 'nl'
    again = _phone(client, code, first.headers['ETag'])
    assert again.status_code == 200 and again.json['language'] == 'nl'
    assert _phone(client, code, again.headers['ETag']).status_code == 304

    # Opening the beamer again in German resumes the session in German.
    resumed = client.post(START.format('two-languages'), headers=_auth(), json={'language': 'de'})
    assert resumed.status_code == 200 and resumed.json['session']['code'] == code
    assert resumed.json['session']['language'] == 'de'
    assert _phone(client, code).json['language'] == 'de'


def test_a_language_the_course_is_not_presented_in_becomes_its_own(live_env):  # noqa: F811
    client, db = live_env
    _seed_presentation_course(db)
    started = client.post(START.format('pres-course'), headers=_auth(), json={'language': 'de'})
    code = started.json['session']['code']
    assert started.json['session']['language'] == 'nl'
    for wanted in ('de', 'en', 42, None):
        changed = client.patch(f'/api/elearning/live-sessions/{code}', headers=_auth(), json={'language': wanted})
        assert changed.status_code == 200 and changed.json['session']['language'] == 'nl'
    # A session from before the language was kept tells phones nothing, so they choose themselves.
    plain = client.post(START.format('pres-course'), headers=_auth(), json={'forceNew': True}).json['session']['code']
    assert _phone(client, plain).json['language'] == ''


def test_a_beamer_opened_again_shows_the_closing_card_of_the_session_that_just_ended(live_env, monkeypatch):  # noqa: F811
    client, db = live_env
    _seed_presentation_course(db)
    start = START.format('pres-course')
    code = client.post(start, headers=_auth(), json={'keepEnded': True}).json['session']['code']
    assert client.patch(f'/api/elearning/live-sessions/{code}', headers=_auth(), json={'status': 'ended'}).status_code == 200

    reopened = client.post(start, headers=_auth(), json={'keepEnded': True})
    assert reopened.status_code == 200
    assert reopened.json['session']['code'] == code and reopened.json['session']['status'] == 'ended'
    # Nothing runs: the course page offers no running presentation and a second screen finds none.
    assert client.get('/api/elearning/expeditions/pres-course/live-status', headers=_auth()).json['session'] is None
    assert client.get(start, headers=_auth()).json['session'] is None
    # The same after a restart of the server, which knows only what is stored.
    elearning_live.reset_memory()
    assert client.post(start, headers=_auth(), json={'keepEnded': True}).json['session']['code'] == code

    # "Nieuwe sessie starten" asks without keepEnded and gets the next session.
    fresh = client.post(start, headers=_auth(), json={})
    assert fresh.status_code == 201 and fresh.json['session']['code'] != code
    assert fresh.json['session']['status'] == 'lobby'

    # Fifteen minutes after its end, opening the beamer starts the next session.
    assert client.patch(f'/api/elearning/live-sessions/{fresh.json["session"]["code"]}', headers=_auth(),
                        json={'status': 'ended'}).status_code == 200
    later = elearning_live._now() + elearning_live.ENDED_SHOWN_SECONDS + 1
    monkeypatch.setattr(elearning_live, '_now', lambda: later)
    afterwards = client.post(start, headers=_auth(), json={'keepEnded': True})
    assert afterwards.status_code == 201 and afterwards.json['session']['status'] == 'lobby'
