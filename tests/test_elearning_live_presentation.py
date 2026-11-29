"""Unit tests for xPED interactive presentation mode, Spotlight mode, folders, and starter courses."""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from lecture_processor.domains.elearning import model
from lecture_processor.services import elearning_live, elearning_service as studio
from scripts.academy_preview import academy_preview
from tests.test_elearning_api import MemoryStore


@pytest.fixture()
def live_env(tmp_path, monkeypatch):
    db = MemoryStore()
    monkeypatch.setattr(studio, '_store', lambda _rt: db)
    monkeypatch.setattr(studio.lifecycle, 'ensure_account_allows_writes', lambda *_a, **_kw: (True, ''))
    with elearning_live._LIVE_LOCK:
        elearning_live._LIVE_CACHE.clear()
    with academy_preview(tmp_path / 'firebase.json') as app:
        runtime = app.extensions['lecture_processor']['runtime']

        def verify(req):
            hdr = req.headers.get('Authorization', '')
            if not hdr.startswith('Bearer '):
                return None
            uid = hdr.removeprefix('Bearer ').strip()
            if not uid:
                return None
            return {'uid': uid, 'email': uid + '@example.test', 'email_verified': True}

        monkeypatch.setattr(runtime, 'verify_firebase_token', verify)
        for uid in ('owner', 'translator', 'outsider'):
            email = uid + '@example.test'
            db.put(studio._author_key(email), {'email': email})
        yield app.test_client(), db
    with elearning_live._LIVE_LOCK:
        elearning_live._LIVE_CACHE.clear()


def _auth(uid='owner'):
    return {'Authorization': 'Bearer ' + uid}


def _seed_presentation_course(db, eid='pres-course'):
    course = model.validate_authored_expedition({
        'title': 'Live Pijnlezing',
        'defaultLanguage': 'nl',
        'enabledLanguages': ['nl'],
        'deliveryMode': 'presentation',
        'startPage': {
            'title': {'nl': 'Welkom bij de lezing'},
            'subtitle': {'nl': 'Samen leren over pijn.'},
        },
        'modules': [
            {
                'id': 'mod_1',
                'title': {'nl': 'Station 1'},
                'domain': 'bio',
                'steps': [
                    {
                        'id': 'stp_1',
                        'title': {'nl': 'Stelling'},
                        'presenterNotes': 'Vertel hier het voorbeeld van de papiersnee.',
                        'blocks': [
                            {
                                'id': 'blk_mf',
                                'type': 'myth_fact',
                                'data': {
                                    'statement': {'nl': 'Meer pijn betekent altijd meer schade.'},
                                    'correctAnswer': 'myth',
                                    'explanation': {'nl': 'Pijn is een alarmsignaal.'},
                                },
                            },
                            {
                                'id': 'blk_ref',
                                'type': 'reflection',
                                'data': {
                                    'prompt': {'nl': 'Wat valt je op?'},
                                },
                            },
                        ],
                    },
                    {
                        'id': 'stp_2',
                        'title': {'nl': 'Weegschaal'},
                        'presenterNotes': 'Klik op Kies 1 deelnemer voor de zaal.',
                        'blocks': [
                            {
                                'id': 'blk_bal',
                                'type': 'balance_scale',
                                'data': {
                                    'prompt': {'nl': 'Vul de weegschaal in'},
                                    'allowLearnerPersonalize': True,
                                    'factors': [
                                        {'id': 'f_load', 'label': {'nl': 'Zorgen over geld'}, 'category': 'load', 'domain': 'social'},
                                        {'id': 'f_res', 'label': {'nl': 'Fijn gesprek'}, 'category': 'resource', 'domain': 'social'},
                                    ],
                                },
                            },
                        ],
                    },
                    {
                        'id': 'stp_3',
                        'title': {'nl': 'Jouw stap'},
                        'blocks': [
                            {
                                'id': 'blk_plan',
                                'type': 'mini_plan',
                                'data': {
                                    'prompt': {'nl': 'Wat ga je deze week doen?'},
                                    'maxSelect': 2,
                                    'allowCustom': True,
                                    'suggestions': [
                                        {'id': 's_walk', 'label': {'nl': '10 minuten wandelen'}},
                                        {'id': 's_talk', 'label': {'nl': 'Met iemand praten'}},
                                    ],
                                },
                            },
                            {
                                'id': 'blk_stat',
                                'type': 'stat_highlight',
                                'data': {
                                    'value': '37%',
                                    'percent': 37,
                                    'tone': 'mint',
                                    'headline': {'nl': 'zonder pijn heeft afwijkingen op MRI'},
                                    'caption': {'nl': 'Een foto voorspelt geen pijn.'},
                                    'source': {'nl': 'Brinjikji et al., 2015'},
                                },
                            },
                        ],
                    },
                ],
            },
        ],
    })
    course.update({
        'id': eid,
        'owner_uid': 'owner',
        'members': {'translator@example.test': 'translate'},
        'member_emails': ['translator@example.test'],
        'share': {'token': 'xped-live-tok', 'enabled': True},
    })
    db.put('elearning_expeditions/' + eid, course)
    db.put('elearning_share_index/xped-live-tok', {'expedition_id': eid})
    return course


def test_live_session_auth_lifecycle_and_notes_isolation(live_env):
    client, db = live_env
    _seed_presentation_course(db)

    # Unauthenticated & translate-only cannot start or control a presentation.
    assert client.post('/api/elearning/expeditions/pres-course/live-sessions').status_code in (401, 403)
    assert client.post('/api/elearning/expeditions/pres-course/live-sessions', headers=_auth('translator')).status_code == 403
    assert client.post('/api/elearning/expeditions/pres-course/live-sessions', headers=_auth('outsider')).status_code == 403

    created = client.post('/api/elearning/expeditions/pres-course/live-sessions', headers=_auth('owner'), json={})
    assert created.status_code == 201
    code = created.json['session']['code']
    assert len(code) == 6
    assert created.json['slides'][0]['presenterNotes'] == 'Vertel hier het voorbeeld van de papiersnee.'

    # Resuming returns the same active session without forceNew.
    resumed = client.post('/api/elearning/expeditions/pres-course/live-sessions', headers=_auth('owner'), json={})
    assert resumed.status_code == 200
    assert resumed.json['session']['code'] == code

    # Advance to slide 1 and verify public payload strips presenterNotes strictly.
    patched = client.patch(f'/api/elearning/live-sessions/{code}', headers=_auth('owner'), json={'currentSlideIndex': 1})
    assert patched.status_code == 200
    assert patched.json['session']['status'] == 'active'

    pub = client.get(f'/api/elearning/public/live/{code}?sid=sess_participant_a1')
    assert pub.status_code == 200
    assert 'presenterNotes' not in pub.json['currentSlide']
    assert 'ETag' in pub.headers

    # Unchanged poll returns 304 Not Modified.
    cached = client.get(
        f'/api/elearning/public/live/{code}?sid=sess_participant_a1',
        headers={'If-None-Match': pub.headers['ETag']},
    )
    assert cached.status_code == 304

    # Translators cannot patch or read presenter state.
    assert client.patch(f'/api/elearning/live-sessions/{code}', headers=_auth('translator'), json={'currentSlideIndex': 2}).status_code == 403
    assert client.get(f'/api/elearning/live-sessions/{code}/presenter-state', headers=_auth('translator')).status_code == 403


def test_live_voting_moderation_spotlight_and_mini_plan(live_env):
    client, db = live_env
    _seed_presentation_course(db)

    code = client.post('/api/elearning/expeditions/pres-course/live-sessions', headers=_auth(), json={}).json['session']['code']
    client.patch(f'/api/elearning/live-sessions/{code}', headers=_auth(), json={'currentSlideIndex': 1})

    # Two participants connect.
    assert client.get(f'/api/elearning/public/live/{code}?sid=sess_user_one_11').status_code == 200
    assert client.get(f'/api/elearning/public/live/{code}?sid=sess_user_two_22').status_code == 200

    # Both submit myth_fact and one submits a reflection.
    r1 = client.post(f'/api/elearning/public/live/{code}/answer', json={
        'sessionId': 'sess_user_one_11', 'blockId': 'blk_mf', 'value': 'myth',
    })
    assert r1.status_code == 200
    r2 = client.post(f'/api/elearning/public/live/{code}/answer', json={
        'sessionId': 'sess_user_two_22', 'blockId': 'blk_ref', 'value': 'Heel herkenbaar!',
    })
    assert r2.status_code == 200

    # Presenter hides that reflection card; audience phones must not see hidden cards.
    client.patch(f'/api/elearning/live-sessions/{code}', headers=_auth(), json={'resultsVisible': True})
    p_state = client.get(f'/api/elearning/live-sessions/{code}/presenter-state', headers=_auth()).json
    assert p_state['participantCount'] == 2
    assert p_state['aggregates']['blk_mf']['counts']['myth'] == 1
    ref_item = p_state['aggregates']['blk_ref']['items'][0]
    client.patch(f'/api/elearning/live-sessions/{code}', headers=_auth(), json={'toggleHideReflection': ref_item['id']})
    pub_after_hide = client.get(f'/api/elearning/public/live/{code}?sid=sess_user_one_11').json
    assert pub_after_hide['aggregates']['blk_ref']['items'] == []

    # Locking voting blocks new submissions.
    client.patch(f'/api/elearning/live-sessions/{code}', headers=_auth(), json={'votingLocked': True})
    locked = client.post(f'/api/elearning/public/live/{code}/answer', json={
        'sessionId': 'sess_user_two_22', 'blockId': 'blk_mf', 'value': 'fact',
    })
    assert locked.status_code == 409

    # Slide 2: Spotlight mode picks 1 participant and pauses everyone else.
    client.patch(f'/api/elearning/live-sessions/{code}', headers=_auth(), json={'currentSlideIndex': 2})
    spot = client.patch(f'/api/elearning/live-sessions/{code}', headers=_auth(), json={'pickRandomSpotlight': True})
    assert spot.status_code == 200
    chosen_sid = spot.json['session']['spotlightSessionId']
    other_sid = 'sess_user_two_22' if chosen_sid == 'sess_user_one_11' else 'sess_user_one_11'

    other_state = client.get(f'/api/elearning/public/live/{code}?sid={other_sid}').json
    chosen_state = client.get(f'/api/elearning/public/live/{code}?sid={chosen_sid}').json
    assert other_state['spotlightActive'] is True and other_state['isSpotlightHost'] is False
    assert chosen_state['spotlightActive'] is True and chosen_state['isSpotlightHost'] is True

    # Non-spotlight participant is blocked; spotlight participant can update live.
    blocked_bal = client.post(f'/api/elearning/public/live/{code}/answer', json={
        'sessionId': other_sid, 'blockId': 'blk_bal', 'value': {'f_load': 3},
    })
    assert blocked_bal.status_code == 409
    allowed_bal = client.post(f'/api/elearning/public/live/{code}/answer', json={
        'sessionId': chosen_sid, 'blockId': 'blk_bal', 'value': {'f_load': 3, 'f_res': 2},
    })
    assert allowed_bal.status_code == 200
    spot_presenter = client.get(f'/api/elearning/live-sessions/{code}/presenter-state', headers=_auth()).json
    assert spot_presenter['spotlightAnswer']['value']['f_load'] == 3

    # Slide 3: Mini-plan canonical { ids, custom } submission aggregates cleanly.
    client.patch(f'/api/elearning/live-sessions/{code}', headers=_auth(), json={'currentSlideIndex': 3})
    plan_res = client.post(f'/api/elearning/public/live/{code}/answer', json={
        'sessionId': 'sess_user_one_11',
        'blockId': 'blk_plan',
        'value': {'ids': ['s_walk'], 'custom': ['Elke middag even rekken']},
    })
    assert plan_res.status_code == 200
    plan_state = client.get(f'/api/elearning/live-sessions/{code}/presenter-state', headers=_auth()).json
    assert plan_state['aggregates']['blk_plan']['counts'] == {'s_walk': 1}
    assert plan_state['aggregates']['blk_plan']['customGoals'] == ['Elke middag even rekken']

    # Ending the session exposes shareToken for takeaway link.
    client.patch(f'/api/elearning/live-sessions/{code}', headers=_auth(), json={'status': 'ended'})
    ended = client.get(f'/api/elearning/public/live/{code}?sid=sess_user_one_11').json
    assert ended['status'] == 'ended'
    assert ended['shareToken'] == 'xped-live-tok'


def test_default_trajectory_folders_seed_once_and_respect_deletions(live_env):
    client, _ = live_env
    first = client.post('/api/academy/folders/ensure-defaults', headers=_auth())
    assert first.status_code == 200
    assert len(first.json['created']) == 2
    names = [f['name'] for f in first.json['folders']]
    assert 'WIJ-teams Groningen (Live lezingen)' in names
    assert 'Bedrijven · Fysiek zwaar werk (E-learning)' in names

    # Deleting one default folder must not cause ensure-defaults to recreate it.
    first_id = first.json['folders'][0]['id']
    assert client.delete(f'/api/academy/folders/{first_id}', headers=_auth()).status_code == 200
    second = client.post('/api/academy/folders/ensure-defaults', headers=_auth())
    assert second.status_code == 200
    assert second.json['created'] == []
    assert len(second.json['folders']) == 1


@pytest.mark.parametrize('starter_key', ('wij-teams-live', 'bedrijven-fysiek'))
def test_starter_templates_endpoint_and_content_quality(live_env, starter_key):
    client, _ = live_env
    assert client.get(f'/api/academy/starters/{starter_key}').status_code == 401
    resp = client.get(f'/api/academy/starters/{starter_key}', headers=_auth())
    assert resp.status_code == 200
    raw = resp.json['expedition']
    raw_str = json.dumps(raw, ensure_ascii=False)
    assert '—' not in raw_str, f'Found em-dash in {starter_key}'
    if starter_key == 'wij-teams-live':
        assert 'anoniem' not in raw_str.lower()
    if starter_key == 'bedrijven-fysiek':
        assert 'zonder verwijt' not in raw_str.lower()

    normalized = model.validate_authored_expedition(raw)
    assert len(normalized['modules']) >= 4
    root = Path(__file__).resolve().parents[1]
    svg_count = 0
    sources_by_step = {}
    for mod in normalized['modules']:
        for step in mod['steps']:
            assert (step.get('presenterNotes') or '').strip(), f'Missing presenterNotes on {step["id"]}'
            for blk in step['blocks']:
                if blk['type'] == 'sources':
                    sources_by_step[step['id']] = len(blk['data'].get('items') or [])
                    continue
                vis = json.dumps(blk['data'], ensure_ascii=False).lower()
                assert 'tintelend' not in vis and 'stekend' not in vis, f'Nocebo text in {starter_key}/{step["id"]}'
                if starter_key == 'wij-teams-live':
                    for jargon in ('transductie', 'conductie', 'transmissie', 'perceptie', 'melzack'):
                        assert jargon not in vis, f'Jargon "{jargon}" on visible block in {step["id"]}'
                if blk['type'] == 'custom_visual' and blk['data'].get('svgMarkup'):
                    svg_count += 1
                sp = ((blk.get('data') or {}).get('media') or {}).get('staticPath') or ''
                if sp:
                    assert (root / sp.lstrip('/')).is_file(), f'Missing image {sp}'
    assert svg_count >= 4
    assert len(sources_by_step) >= 5
    if starter_key == 'bedrijven-fysiek':
        assert sources_by_step.get('stp_2_1', 0) >= 2
    assert client.get('/api/academy/starters/nonexistent-key', headers=_auth()).status_code == 404
