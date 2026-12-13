"""Unit tests for xPED interactive presentation mode, Spotlight mode, folders, and starter courses."""
from __future__ import annotations

from collections import Counter
import json
import threading
from datetime import date
from pathlib import Path

import pytest

from lecture_processor.domains.elearning import model, reporting
from lecture_processor.services import elearning_live, elearning_service as studio
from scripts.academy_preview import academy_preview
from tests.test_elearning_api import MemoryStore


@pytest.fixture()
def live_env(tmp_path, monkeypatch):
    db = MemoryStore()
    monkeypatch.setattr(studio, '_store', lambda _rt: db)
    monkeypatch.setattr(studio.lifecycle, 'ensure_account_allows_writes', lambda *_a, **_kw: (True, ''))
    elearning_live.reset_memory()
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
    elearning_live.reset_memory()


def _auth(uid='owner'):
    return {'Authorization': 'Bearer ' + uid}


def _seed_presentation_course(db, eid='pres-course', *, collect=False):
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
        'share': {'token': 'xped-live-tok', 'enabled': True, 'collectResponses': collect, 'collectionVersion': 'v1'},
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
    assert created.json['slides'][0]['presenterNotes']['nl'] == 'Vertel hier het voorbeeld van de papiersnee.'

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

    # The presenter can hide a reflection card on the big screen.
    client.patch(f'/api/elearning/live-sessions/{code}', headers=_auth(), json={'resultsVisible': True})
    p_state = client.get(f'/api/elearning/live-sessions/{code}/presenter-state', headers=_auth()).json
    assert p_state['participantCount'] == 2
    assert p_state['aggregates']['blk_mf']['counts']['myth'] == 1
    ref_item = p_state['aggregates']['blk_ref']['items'][0]
    hidden = client.patch(f'/api/elearning/live-sessions/{code}', headers=_auth(), json={'toggleHideReflection': ref_item['id']})
    assert hidden.json['aggregates']['blk_ref']['items'][0]['hidden'] is True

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
    assert spot.json['spotlightParticipantNum'] in (1, 2)
    phones = {sid: client.get(f'/api/elearning/public/live/{code}?sid={sid}').json
              for sid in ('sess_user_one_11', 'sess_user_two_22')}
    assert all(state['spotlightActive'] for state in phones.values())
    [chosen_sid] = [sid for sid, state in phones.items() if state['isSpotlightHost']]
    other_sid = 'sess_user_two_22' if chosen_sid == 'sess_user_one_11' else 'sess_user_one_11'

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
    assert [goal['text'] for goal in plan_state['aggregates']['blk_plan']['goals']] == ['Elke middag even rekken']

    # Ending the session does not hand out the course link.
    client.patch(f'/api/elearning/live-sessions/{code}', headers=_auth(), json={'status': 'ended'})
    ended = client.get(f'/api/elearning/public/live/{code}?sid=sess_user_one_11').json
    assert ended['status'] == 'ended'
    assert 'xped-live-tok' not in json.dumps(ended)


def test_own_mini_plan_steps_are_cards_that_stay_hidden(live_env):
    client, db = live_env
    _seed_presentation_course(db)
    code = client.post('/api/elearning/expeditions/pres-course/live-sessions', headers=_auth(), json={}).json['session']['code']
    client.patch(f'/api/elearning/live-sessions/{code}', headers=_auth(), json={'currentSlideIndex': 3, 'resultsVisible': True})

    def answer(sid, value):
        assert client.get(f'/api/elearning/public/live/{code}?sid={sid}').status_code == 200
        sent = client.post(f'/api/elearning/public/live/{code}/answer', json={'sessionId': sid, 'blockId': 'blk_plan', 'value': value})
        assert sent.status_code == 200

    def plan():
        return client.get(f'/api/elearning/live-sessions/{code}/presenter-state', headers=_auth()).json['aggregates']['blk_plan']

    answer('sess_goal_one_11', {'ids': ['s_walk'], 'custom': ['Elke middag even rekken']})
    answer('sess_goal_two_22', {'ids': [], 'custom': ['Elke middag even rekken', 'Vroeger naar bed']})
    goals = plan()['goals']
    assert [goal['text'] for goal in goals] == ['Elke middag even rekken', 'Elke middag even rekken', 'Vroeger naar bed']
    # Two people with the same step are two cards, and no card names the phone it came from.
    ids = [goal['id'] for goal in goals]
    assert len(set(ids)) == 3
    assert all(gid.startswith('blk_plan:goal:') and len(gid) <= 160 and 'sess_goal' not in gid for gid in ids)
    assert not any(goal['hidden'] for goal in goals)

    hidden = client.patch(f'/api/elearning/live-sessions/{code}', headers=_auth(), json={'toggleHideReflection': ids[2]})
    assert [goal['hidden'] for goal in hidden.json['aggregates']['blk_plan']['goals']] == [False, False, True]

    # The phone changes its other choices: the step it kept keeps its card, and that card stays hidden.
    answer('sess_goal_two_22', {'ids': ['s_talk'], 'custom': ['Vroeger naar bed']})
    after = plan()
    assert {goal['id']: goal['hidden'] for goal in after['goals']} == {ids[0]: False, ids[2]: True}
    assert after['counts'] == {'s_walk': 1, 's_talk': 1}
    # Own steps reach the beamer only as cards; the plain list of texts that old beamers drew as bubbles is gone.
    assert 'customGoals' not in after

    shown = client.patch(f'/api/elearning/live-sessions/{code}', headers=_auth(), json={'toggleHideReflection': ids[2]})
    assert [goal['hidden'] for goal in shown.json['aggregates']['blk_plan']['goals']] == [False, False]
    # The ids do not change between two reads.
    assert [goal['id'] for goal in plan()['goals']] == [ids[0], ids[2]]


def _seed_word_course(db, eid='word-course'):
    course = model.validate_authored_expedition({
        'title': 'Woorden',
        'defaultLanguage': 'nl',
        'enabledLanguages': ['nl'],
        'deliveryMode': 'presentation',
        'modules': [{'id': 'mod_1', 'title': {'nl': 'Station 1'}, 'domain': 'bio', 'steps': [
            {'id': 'stp_words', 'title': {'nl': 'Aan welk woord denk je?'}, 'blocks': [
                {'id': 'blk_words', 'type': 'wordcloud', 'data': {'prompt': {'nl': 'Aan welk woord denk je bij pijn?'}, 'maxWords': 3}},
            ]},
        ]}],
    })
    course.update({'id': eid, 'owner_uid': 'owner', 'share': {'token': 'xped-word-tok', 'enabled': True, 'collectResponses': False}})
    db.put('elearning_expeditions/' + eid, course)
    db.put('elearning_share_index/xped-word-tok', {'expedition_id': eid})
    return course


def test_word_answers_are_cards_with_stable_ids_and_one_count_per_answer():
    slide = {'blocks': [{'id': 'blk_words', 'type': 'wordcloud', 'data': {}}]}
    answers = {
        'sess_a': ['Pijn', 'stress'],
        'sess_b': ['pijn ', 'Rust'],
        # One person who says the same twice counts once.
        'sess_c': ['PIJN', 'pijn', 'stress'],
        'sess_d': ['ik  heb een nieuwe telefoon'],
    }
    _, aggregates, _ = elearning_live._compute_slide_aggregates(slide, {'answers': {'blk_words': answers}}, {})
    agg = aggregates['blk_words']
    assert agg['count'] == 4
    # The most frequent first; the same answer once, in the spelling of the first person who gave it.
    assert [(item['text'], item['count']) for item in agg['items']] == [('Pijn', 3), ('stress', 2), ('Rust', 1), ('ik heb een nieuwe telefoon', 1)]
    ids = [item['id'] for item in agg['items']]
    assert len(set(ids)) == 4
    assert all(item_id.startswith('blk_words:word:') and len(item_id) <= 160 and 'sess_' not in item_id for item_id in ids)
    assert not any(item['hidden'] for item in agg['items'])
    # Beamers of the previous version keep reading words and counts.
    assert agg['words'] == [{'word': 'pijn', 'count': 3}, {'word': 'stress', 'count': 2}, {'word': 'rust', 'count': 1},
                            {'word': 'ik heb een nieuwe telefoon', 'count': 1}]

    # Another order and other people give the same ids, so a card keeps its id between polls.
    later = {'sess_x': ['rust'], 'sess_y': ['pijn'], 'sess_z': ['STRESS']}
    _, again, _ = elearning_live._compute_slide_aggregates(slide, {'answers': {'blk_words': later}}, {})
    assert {item['text'].lower(): item['id'] for item in again['blk_words']['items']} == {
        'rust': ids[2], 'pijn': ids[0], 'stress': ids[1]}


def test_word_cards_are_capped_at_the_most_frequent():
    slide = {'blocks': [{'id': 'blk_words', 'type': 'wordcloud', 'data': {}}]}
    answers = {f'sess_{index:03d}': [f'woord{index}', 'samen'] for index in range(elearning_live.MAX_WORD_CARDS + 10)}
    _, aggregates, _ = elearning_live._compute_slide_aggregates(slide, {'answers': {'blk_words': answers}}, {})
    items = aggregates['blk_words']['items']
    assert len(items) == elearning_live.MAX_WORD_CARDS
    assert (items[0]['text'], items[0]['count']) == ('samen', elearning_live.MAX_WORD_CARDS + 10)


def test_a_hidden_word_stays_hidden_after_a_reload_and_leaves_the_old_list(live_env):
    client, db = live_env
    _seed_word_course(db)
    code = client.post('/api/elearning/expeditions/word-course/live-sessions', headers=_auth(), json={}).json['session']['code']
    client.patch(f'/api/elearning/live-sessions/{code}', headers=_auth(), json={'currentSlideIndex': 1, 'resultsVisible': True})

    def answer(sid, value):
        assert client.get(f'/api/elearning/public/live/{code}?sid={sid}').status_code == 200
        sent = client.post(f'/api/elearning/public/live/{code}/answer', json={'sessionId': sid, 'blockId': 'blk_words', 'value': value})
        assert sent.status_code == 200

    def words():
        return client.get(f'/api/elearning/live-sessions/{code}/presenter-state', headers=_auth()).json['aggregates']['blk_words']

    answer('sess_word_one_11', ['Rust', 'pijn'])
    answer('sess_word_two_22', ['rust'])
    first = words()
    rust = next(item for item in first['items'] if item['text'] == 'Rust')
    assert rust['count'] == 2

    hidden = client.patch(f'/api/elearning/live-sessions/{code}', headers=_auth(), json={'toggleHideReflection': rust['id']})
    assert hidden.status_code == 200
    assert {item['text']: item['hidden'] for item in hidden.json['aggregates']['blk_words']['items']} == {'Rust': True, 'pijn': False}

    # A new answer and a fresh read of the presenter screen keep the card hidden, under the same id.
    answer('sess_word_three_33', ['RUST', 'bewegen'])
    after = words()
    assert {item['id']: (item['count'], item['hidden']) for item in after['items']}[rust['id']] == (3, True)
    # A reloaded beamer resumes the session and reads the same hidden card.
    reloaded = client.post('/api/elearning/expeditions/word-course/live-sessions', headers=_auth(), json={}).json
    assert code == reloaded['session']['code']
    assert rust['id'] in reloaded['session']['hiddenReflections']
    assert next(item for item in words()['items'] if item['id'] == rust['id'])['hidden'] is True
    # Beamers of the previous version show only the words that are not hidden.
    assert after['words'] == [{'word': 'pijn', 'count': 1}, {'word': 'bewegen', 'count': 1}]

    shown = client.patch(f'/api/elearning/live-sessions/{code}', headers=_auth(), json={'toggleHideReflection': rust['id']})
    assert shown.json['aggregates']['blk_words']['words'][0] == {'word': 'rust', 'count': 3}


def test_a_new_hide_is_kept_when_the_hidden_list_is_full(live_env):
    client, db = live_env
    _seed_presentation_course(db)
    code = client.post('/api/elearning/expeditions/pres-course/live-sessions', headers=_auth(), json={}).json['session']['code']
    client.patch(f'/api/elearning/live-sessions/{code}', headers=_auth(), json={'currentSlideIndex': 3, 'resultsVisible': True})
    # The presenter already took the most cards a session keeps off the screen.
    db.update_fields(f'elearning_live_sessions/{code}', {
        'hiddenReflections': [f'blk_ref:old_{index}' for index in range(elearning_live.MAX_HIDDEN_CARDS)],
    })
    assert client.get(f'/api/elearning/public/live/{code}?sid=sess_goal_late_33').status_code == 200
    assert client.post(f'/api/elearning/public/live/{code}/answer', json={
        'sessionId': 'sess_goal_late_33', 'blockId': 'blk_plan', 'value': {'ids': [], 'custom': ['Later naar bed']},
    }).status_code == 200
    goal = client.get(f'/api/elearning/live-sessions/{code}/presenter-state', headers=_auth()).json['aggregates']['blk_plan']['goals'][0]
    hidden = client.patch(f'/api/elearning/live-sessions/{code}', headers=_auth(), json={'toggleHideReflection': goal['id']})
    assert hidden.json['aggregates']['blk_plan']['goals'][0]['hidden'] is True
    kept = hidden.json['session']['hiddenReflections']
    assert len(kept) == elearning_live.MAX_HIDDEN_CARDS
    assert kept[-1] == goal['id'] and 'blk_ref:old_0' not in kept


def test_own_mini_plan_cards_are_capped_and_shortened_like_reflections():
    slide = {'blocks': [{'id': 'blk_plan', 'type': 'mini_plan', 'data': {'suggestions': []}}]}
    answers = {f'sess_{index:03d}': {'ids': [], 'custom': [f'Stap {index}']} for index in range(elearning_live.MAX_REFLECTION_CARDS + 5)}
    # An answer from a phone with the oldest version of the page has one text of its own.
    answers['sess_old'] = {'selected': [], 'customGoal': 'x' * (elearning_live.MAX_REFLECTION_CHARS + 40)}
    _, aggregates, _ = elearning_live._compute_slide_aggregates(slide, {'answers': {'blk_plan': answers}}, {})
    goals = aggregates['blk_plan']['goals']
    assert len(goals) == elearning_live.MAX_REFLECTION_CARDS
    # The newest cards stay.
    assert goals[0]['text'] == 'Stap 6'
    assert len(goals[-1]['text']) == elearning_live.MAX_REFLECTION_CHARS
    assert goals[-1]['text'].endswith('…')
    assert aggregates['blk_plan']['count'] == elearning_live.MAX_REFLECTION_CARDS + 6


def _start(client, *, slide=1, force_new=False):
    code = client.post('/api/elearning/expeditions/pres-course/live-sessions', headers=_auth(),
                       json={'forceNew': force_new}).json['session']['code']
    client.patch(f'/api/elearning/live-sessions/{code}', headers=_auth(), json={'currentSlideIndex': slide})
    return code


def _answer(client, code, sid, block='blk_mf', value='myth', **extra):
    return client.post(f'/api/elearning/public/live/{code}/answer',
                       json={'sessionId': sid, 'blockId': block, 'value': value, **extra})


def _responses(db):
    return db.list('elearning_responses', limit=None)


def test_live_answers_reach_the_results_only_when_collected_and_agreed(live_env):
    client, db = live_env
    course = _seed_presentation_course(db)
    code = _start(client)

    phone = client.get(f'/api/elearning/public/live/{code}?sid=sess_phone_one_1').json
    assert phone['storesAnswers'] is False and phone['collectionVersion'] == ''
    answered = _answer(client, code, 'sess_phone_one_1', consent=True, collectionVersion='v1')
    assert answered.status_code == 200 and answered.json['stored'] is False
    assert _responses(db) == []
    # The presenter still sees the answer during the session.
    presenter = client.get(f'/api/elearning/live-sessions/{code}/presenter-state', headers=_auth()).json
    assert presenter['aggregates']['blk_mf']['counts'] == {'myth': 1}
    assert presenter['storesAnswers'] is False

    course['share']['collectResponses'] = True
    db.put('elearning_expeditions/pres-course', course)
    elearning_live._LIVE_CACHE[code]['course']['checked'] = 0
    phone = client.get(f'/api/elearning/public/live/{code}?sid=sess_phone_two_2').json
    assert phone['storesAnswers'] is True and phone['collectionVersion'] == 'v1'

    # A phone that joined without being told, or under other settings, is not stored.
    assert _answer(client, code, 'sess_phone_two_2').json['stored'] is False
    assert _answer(client, code, 'sess_phone_two_2', consent=True, collectionVersion='old').json['stored'] is False
    assert _responses(db) == []

    saved = _answer(client, code, 'sess_phone_two_2', consent=True, collectionVersion='v1')
    assert saved.json['stored'] is True
    [row] = _responses(db)
    assert row['answers'] == {'blk_mf': 'myth'}
    assert row['peerAnswers'] == {}
    assert row['consentVersion'] == 'v1'
    assert row['expedition_id'] == 'pres-course'
    assert row['cohort'] == 'default' and row['meeting'].startswith('live-') and row['liveSessionCode'] == code
    assert row['session_id'] and 'sess_phone_two_2' not in json.dumps(row)
    assert row['_id'] == row['id'] == 'pres-course__' + row['session_id']


def test_phones_never_receive_other_participants_ids_or_answers(live_env):
    client, db = live_env
    _seed_presentation_course(db, collect=True)
    code = _start(client)
    for sid in ('sess_private_aa1', 'sess_private_bb2'):
        client.get(f'/api/elearning/public/live/{code}?sid={sid}')
    _answer(client, code, 'sess_private_aa1', block='blk_ref', value='Mijn rug doet al jaren pijn',
            consent=True, collectionVersion='v1')
    client.patch(f'/api/elearning/live-sessions/{code}', headers=_auth(), json={'resultsVisible': True})

    phone = client.get(f'/api/elearning/public/live/{code}?sid=sess_private_bb2')
    body = phone.get_data(as_text=True)
    assert 'aggregates' not in phone.json
    assert 'sess_private_aa1' not in body and 'Mijn rug' not in body

    presenter = client.get(f'/api/elearning/live-sessions/{code}/presenter-state', headers=_auth())
    presenter_body = presenter.get_data(as_text=True)
    assert 'Mijn rug doet al jaren pijn' in presenter_body
    assert 'sess_private_aa1' not in presenter_body and 'sess_private_bb2' not in presenter_body
    assert 'sess_private_aa1' not in json.dumps(db.get(f'elearning_live_sessions/{code}'))

    # Knowing the id shown to the presenter does not let anyone answer as that phone.
    card_owner = presenter.json['aggregates']['blk_ref']['items'][0]['id'].split(':', 1)[1]
    assert _answer(client, code, card_owner, block='blk_ref', value='overschreven').status_code == 200
    again = client.get(f'/api/elearning/live-sessions/{code}/presenter-state', headers=_auth()).json
    texts = sorted(item['text'] for item in again['aggregates']['blk_ref']['items'])
    assert texts == ['Mijn rug doet al jaren pijn', 'overschreven']


def test_one_phone_in_two_sessions_keeps_separate_result_rows(live_env):
    client, db = live_env
    _seed_presentation_course(db, collect=True)
    first = _start(client)
    _answer(client, first, 'sess_same_phone1', consent=True, collectionVersion='v1')
    client.patch(f'/api/elearning/live-sessions/{first}', headers=_auth(), json={'status': 'ended'})

    second = _start(client, force_new=True)
    assert second != first
    assert client.get(f'/api/elearning/public/live/{second}?sid=sess_same_phone1').json['myAnswers'] == {}
    _answer(client, second, 'sess_same_phone1', value='fact', consent=True, collectionVersion='v1')

    rows = {row['liveSessionCode']: row for row in _responses(db)}
    assert set(rows) == {first, second}
    assert rows[first]['answers'] == {'blk_mf': 'myth'} and rows[second]['answers'] == {'blk_mf': 'fact'}
    assert rows[first]['meeting'] != rows[second]['meeting']


def test_saved_answers_come_back_after_a_restart(live_env):
    client, db = live_env
    _seed_presentation_course(db, collect=True)
    code = _start(client)
    _answer(client, code, 'sess_restart_ok1', consent=True, collectionVersion='v1')
    _answer(client, code, 'sess_unsaved_ok2')
    elearning_live.reset_memory()

    presenter = client.get(f'/api/elearning/live-sessions/{code}/presenter-state', headers=_auth()).json
    assert presenter['aggregates']['blk_mf']['counts'] == {'myth': 1}
    assert client.get(f'/api/elearning/public/live/{code}?sid=sess_restart_ok1').json['myAnswers'] == {'blk_mf': 'myth'}


def test_warm_phone_polls_do_not_read_the_course(live_env, monkeypatch):
    client, db = live_env
    _seed_presentation_course(db)
    code = _start(client)
    first = client.get(f'/api/elearning/public/live/{code}?sid=sess_poll_phone1')
    reads = []
    real_get = db.get
    monkeypatch.setattr(db, 'get', lambda path, **kw: reads.append(path) or real_get(path, **kw))
    for _ in range(25):
        assert client.get(f'/api/elearning/public/live/{code}?sid=sess_poll_phone1',
                          headers={'If-None-Match': first.headers['ETag']}).status_code == 304
        assert client.get(f'/api/elearning/public/live/{code}?sid=sess_poll_phone2').status_code == 200
    assert reads == []


def test_a_course_change_reaches_phones_after_the_refresh(live_env):
    client, db = live_env
    course = _seed_presentation_course(db)
    code = _start(client)
    first = client.get(f'/api/elearning/public/live/{code}?sid=sess_edit_phone1')
    course['modules'][0]['steps'][0]['title'] = {'nl': 'Nieuwe stelling'}
    course['updated_at'] = 999
    db.put('elearning_expeditions/pres-course', course)
    elearning_live._LIVE_CACHE[code]['course']['checked'] = 0
    changed = client.get(f'/api/elearning/public/live/{code}?sid=sess_edit_phone1',
                         headers={'If-None-Match': first.headers['ETag']})
    assert changed.status_code == 200
    assert changed.json['currentSlide']['title'] == {'nl': 'Nieuwe stelling'}


def test_participants_are_capped_and_ended_sessions_add_none(live_env, monkeypatch):
    client, db = live_env
    _seed_presentation_course(db)
    monkeypatch.setattr(elearning_live, 'MAX_PARTICIPANTS', 3)
    code = _start(client)
    for n in range(5):
        client.get(f'/api/elearning/public/live/{code}?sid=sess_capped_{n:03d}')
    presenter = client.get(f'/api/elearning/live-sessions/{code}/presenter-state', headers=_auth()).json
    assert presenter['participantCount'] == 3
    assert _answer(client, code, 'sess_capped_004').status_code == 409
    assert _answer(client, code, 'sess_capped_000').status_code == 200

    client.patch(f'/api/elearning/live-sessions/{code}', headers=_auth(), json={'status': 'ended'})
    for n in range(10):
        client.get(f'/api/elearning/public/live/{code}?sid=sess_after_end_{n:03d}')
    assert len(elearning_live._LIVE_CACHE[code]['participants']) == 3


def test_idle_and_ended_sessions_leave_memory(live_env, monkeypatch):
    client, db = live_env
    _seed_presentation_course(db)
    ended = _start(client)
    client.patch(f'/api/elearning/live-sessions/{ended}', headers=_auth(), json={'status': 'ended'})
    running = _start(client, force_new=True)
    later = elearning_live._now() + 16 * 60
    monkeypatch.setattr(elearning_live, '_now', lambda: later)
    elearning_live._LAST_SWEEP[0] = 0
    client.get(f'/api/elearning/public/live/{running}?sid=sess_sweep_phone')
    assert ended not in elearning_live._LIVE_CACHE and running in elearning_live._LIVE_CACHE


def test_each_phone_is_limited_but_a_room_on_one_network_is_not(live_env, monkeypatch):
    client, db = live_env
    _seed_presentation_course(db)
    monkeypatch.setattr(elearning_live, 'PHONE_ANSWERS_PER_MINUTE', 3)
    code = _start(client)
    statuses = [_answer(client, code, 'sess_tapper_0001').status_code for _ in range(4)]
    assert statuses == [200, 200, 200, 429]
    # Eighty phones behind one venue address can all answer.
    room = [_answer(client, code, f'sess_room_{n:04d}').status_code for n in range(80)]
    assert set(room) == {200}


def test_deleting_a_course_removes_its_live_sessions(live_env, monkeypatch):
    client, db = live_env
    _seed_presentation_course(db)
    code = _start(client)
    client.get(f'/api/elearning/public/live/{code}?sid=sess_deleted_cr1')
    from lecture_processor.services import elearning_storage
    elearning_storage.delete_expedition(db, 'pres-course', 'owner')
    assert db.get(f'elearning_live_sessions/{code}') is None
    monkeypatch.setattr(elearning_live, '_COURSE_REFRESH_SECONDS', 0)
    assert client.get(f'/api/elearning/public/live/{code}?sid=sess_deleted_cr1').status_code == 404
    assert client.get(f'/api/elearning/public/live/{code}?sid=sess_deleted_cr1').status_code == 404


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
        # The word appears only in the sentence the owner chose for taking part.
        assert 'anoniem' not in raw_str.lower().replace('deelname is anoniem', '')
    if starter_key == 'bedrijven-fysiek':
        assert 'zonder verwijt' not in raw_str.lower()

    normalized = model.validate_authored_expedition(raw)
    assert len(normalized['modules']) >= 4
    root = Path(__file__).resolve().parents[1]
    svg_count = 0
    sources_by_step = {}
    for mod in normalized['modules']:
        for step in mod['steps']:
            assert (step.get('presenterNotes') or {}).get('nl', '').strip(), f'Missing presenterNotes on {step["id"]}'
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


def _visible_texts(value, skip=('svgMarkup', 'svgMarkupMobile', 'agentBrief', 'slotId', 'id', 'url', 'sourceUrl')):
    """Every Dutch text a participant can see, without drawing code or ids."""
    if isinstance(value, dict):
        if 'nl' in value and set(value) <= {'nl', 'en', 'de'}:
            yield str(value['nl'])
            return
        for key, item in value.items():
            if key not in skip:
                yield from _visible_texts(item, skip)
    elif isinstance(value, list):
        for item in value:
            yield from _visible_texts(item, skip)


def test_the_wij_teams_starter_asks_its_picture_question_twice_and_uses_checked_drawings(live_env):
    client, _ = live_env
    course = model.validate_authored_expedition(client.get('/api/academy/starters/wij-teams-live', headers=_auth()).json['expedition'])
    steps = [step for module in course['modules'] for step in module['steps']]
    # The word cloud opens, the picture question follows, and the same question closes the meeting.
    assert [step['blocks'][0]['type'] for step in steps[:2]] == ['wordcloud', 'image_choice']
    first, last = steps[1]['blocks'][0], steps[-1]['blocks'][0]
    assert last['type'] == 'image_choice' and last['data']['checkupOf'] == first['id']
    assert last['data']['options'] == first['data']['options'] and last['settings']['allowMultiple']
    # Slides speak about function: no gate, no threshold and no words that frighten.
    shown = ' '.join(text for step in steps for text in _visible_texts({'title': step['title'], 'phoneText': step.get('phoneText'),
                                                                        'blocks': step['blocks']})).lower()
    for word in ('poort', 'drempel', 'slijtage', 'versleten', 'kapot', 'rustig'):
        assert word not in shown, word
    # Every drawing is one of the files whose letters are checked for size.
    root = Path(__file__).resolve().parents[1] / 'templates' / 'xped_starters'
    files = {path.read_text(encoding='utf-8').strip() for path in (root / 'drawings').glob('*.svg')}
    raw = json.loads((root / 'wij-teams-live.json').read_text(encoding='utf-8'))
    used = [markup for module in raw['modules'] for step in module['steps'] for block in step['blocks']
            for entry in [block['data'], *block['data'].get('options', [])]
            for markup in (entry.get('svgMarkup'), entry.get('svgMarkupMobile')) if markup]
    assert len(used) >= 20
    assert all(markup.strip() in files for markup in used)


def test_one_network_cannot_take_every_seat(live_env, monkeypatch):
    client, db = live_env
    _seed_presentation_course(db)
    monkeypatch.setattr(elearning_live, 'MAX_PARTICIPANTS_PER_ADDRESS', 2)
    code = _start(client)
    for n in range(4):
        client.get(f'/api/elearning/public/live/{code}?sid=sess_same_net_{n:03d}')
    other = client.get(f'/api/elearning/public/live/{code}?sid=sess_other_net_1',
                       environ_base={'REMOTE_ADDR': '203.0.113.9'})
    assert other.json['participantNum'] is not None
    presenter = client.get(f'/api/elearning/live-sessions/{code}/presenter-state', headers=_auth()).json
    assert presenter['participantCount'] == 3


def test_reopening_the_presenter_finds_the_running_session_among_many_old_ones(live_env):
    client, db = live_env
    _seed_presentation_course(db)
    letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ'
    for n in range(25):
        old = 'OLD' + letters[n // 24] + letters[n % 24] + 'A'
        db.put(f'elearning_live_sessions/{old}', {
            'code': old, 'expedition_id': 'pres-course', 'ownerUid': 'owner',
            'status': 'ended', 'updatedAt': elearning_live._now(),
        })
    running = _start(client)
    elearning_live.reset_memory()
    resumed = client.post('/api/elearning/expeditions/pres-course/live-sessions', headers=_auth(), json={})
    assert resumed.status_code == 200
    assert resumed.json['session']['code'] == running


def test_a_session_left_running_overnight_stops_taking_answers(live_env, monkeypatch):
    client, db = live_env
    _seed_presentation_course(db)
    code = _start(client)
    later = elearning_live._now() + elearning_live.LIVE_IDLE_LIMIT_SECONDS + 60
    monkeypatch.setattr(elearning_live, '_now', lambda: later)
    phone = client.get(f'/api/elearning/public/live/{code}?sid=sess_overnight_1').json
    assert phone['status'] == 'ended' and phone['participantNum'] is None
    assert _answer(client, code, 'sess_overnight_1').status_code == 409
    fresh = client.post('/api/elearning/expeditions/pres-course/live-sessions', headers=_auth(), json={})
    assert fresh.status_code == 201 and fresh.json['session']['code'] != code


def test_answers_under_new_collection_settings_get_their_own_row(live_env):
    client, db = live_env
    course = _seed_presentation_course(db, collect=True)
    code = _start(client)
    _answer(client, code, 'sess_settings_one', consent=True, collectionVersion='v1')
    course['share']['collectionVersion'] = 'v2'
    db.put('elearning_expeditions/pres-course', course)
    elearning_live._LIVE_CACHE[code]['course']['checked'] = 0
    assert _answer(client, code, 'sess_settings_one', value='fact', consent=True,
                   collectionVersion='v1').json['stored'] is False
    assert _answer(client, code, 'sess_settings_one', value='fact', consent=True,
                   collectionVersion='v2').json['stored'] is True
    rows = {row['consentVersion']: row for row in _responses(db)}
    assert rows['v1']['answers'] == {'blk_mf': 'myth'}
    assert rows['v2']['answers'] == {'blk_mf': 'fact'}
    assert rows['v1']['liveParticipant'] == rows['v2']['liveParticipant']


def test_other_phones_answers_do_not_change_what_a_phone_downloads(live_env):
    client, db = live_env
    _seed_presentation_course(db)
    code = _start(client)
    phone = client.get(f'/api/elearning/public/live/{code}?sid=sess_watcher_01')
    presenter = client.get(f'/api/elearning/live-sessions/{code}/presenter-state', headers=_auth())
    _answer(client, code, 'sess_answerer_1')
    again = client.get(f'/api/elearning/public/live/{code}?sid=sess_watcher_01',
                       headers={'If-None-Match': phone.headers['ETag']})
    assert again.status_code == 304
    seen = client.get(f'/api/elearning/live-sessions/{code}/presenter-state', headers={
        **_auth(), 'If-None-Match': presenter.headers['ETag']})
    assert seen.status_code == 200 and seen.json['aggregates']['blk_mf']['counts'] == {'myth': 1}


def test_presenter_polls_read_nothing_while_the_presenter_was_just_checked(live_env, monkeypatch):
    client, db = live_env
    _seed_presentation_course(db)
    code = _start(client)
    # Starting the session checked the presenter; half a minute later that check is over.
    clock = [elearning_live._now() + 31]
    monkeypatch.setattr(elearning_live, '_now', lambda: clock[0])
    runtime = client.application.extensions['lecture_processor']['runtime']
    checks = []
    real_verify = runtime.verify_firebase_token
    monkeypatch.setattr(runtime, 'verify_firebase_token', lambda req: checks.append(1) or real_verify(req))
    reads = []
    for name in ('get', 'list'):
        real = getattr(db, name)
        monkeypatch.setattr(db, name, lambda *args, _real=real, **kw: reads.append((args[0], kw.get('fields'))) or _real(*args, **kw))
    first = client.get(f'/api/elearning/live-sessions/{code}/presenter-state', headers=_auth())
    for _ in range(9):
        clock[0] += 2
        assert client.get(f'/api/elearning/live-sessions/{code}/presenter-state', headers={
            **_auth(), 'If-None-Match': first.headers['ETag']}).status_code == 304
    # In these twenty seconds the sign-in and a few fields of the course were read once.
    assert len(checks) == 1
    assert sorted(path.split('/')[0] for path, _ in reads) == ['academy_authors', 'elearning_expeditions']
    assert all('modules' not in fields for path, fields in reads if path.startswith('elearning_expeditions/'))
    clock[0] += 14
    client.get(f'/api/elearning/live-sessions/{code}/presenter-state', headers=_auth())
    assert len(checks) == 2
    # Somebody who may not present is checked every time.
    for _ in range(2):
        assert client.get(f'/api/elearning/live-sessions/{code}/presenter-state', headers=_auth('translator')).status_code == 403
    assert len(checks) == 4


def test_a_course_edit_reaches_the_phones_and_an_unchanged_course_is_not_read_again(live_env, monkeypatch):
    client, db = live_env
    _seed_presentation_course(db)
    code = _start(client)
    clock = [elearning_live._now()]
    monkeypatch.setattr(elearning_live, '_now', lambda: clock[0])
    client.get(f'/api/elearning/public/live/{code}?sid=sess_after_edit_1')
    reads = []
    real_get = db.get
    monkeypatch.setattr(db, 'get', lambda path, **kw: reads.append((path, kw.get('fields'))) or real_get(path, **kw))
    built = []
    real_flatten = elearning_live._flatten_slides
    monkeypatch.setattr(elearning_live, '_flatten_slides', lambda *args: built.append(1) or real_flatten(*args))
    clock[0] += 21
    assert client.get(f'/api/elearning/public/live/{code}?sid=sess_after_edit_1').status_code == 200
    # Twenty seconds later a few fields show that nothing changed.
    assert len(reads) == 1 and reads[0][1] and 'modules' not in reads[0][1] and built == []
    course = real_get('elearning_expeditions/pres-course')
    course['modules'][0]['steps'][0]['title'] = {'nl': 'Aangepaste stelling'}
    course['revision'] = int(course.get('revision') or 1) + 1
    db.put('elearning_expeditions/pres-course', course)
    clock[0] += 21
    phone = client.get(f'/api/elearning/public/live/{code}?sid=sess_after_edit_1').json
    assert phone['currentSlide']['title'] == {'nl': 'Aangepaste stelling'}


def test_phones_only_see_languages_a_learner_would_see(live_env):
    client, db = live_env
    course = _seed_presentation_course(db)
    course['enabledLanguages'] = ['nl', 'de']
    course['modules'][0]['steps'][0]['title']['de'] = 'Entwurf, noch nicht geprüft'
    db.put('elearning_expeditions/pres-course', course)
    code = _start(client)
    phone = client.get(f'/api/elearning/public/live/{code}?sid=sess_language_01').json
    assert 'Entwurf' not in json.dumps(phone)
    assert phone['currentSlide']['title'] == {'nl': 'Stelling'}


def test_phone_prejoin_and_meeting_header(live_env):
    client, db = live_env
    _seed_presentation_course(db)
    code = _start(client)
    phone = f'/api/elearning/public/live/{code}'
    assert client.get(phone).json['participantNum'] is None
    headers = {'X-Xped-Participant': 'synthetic_phone_001'}
    joined = client.get(phone, headers=headers).json
    assert joined['participantNum'] == 1
    assert client.post(phone + '/answer', headers=headers, json={'blockId': 'blk_mf', 'value': 'myth'}).json['ok']
    assert client.get(phone, headers=headers).json['myAnswers'] == {'blk_mf': 'myth'}
    assert client.get(phone).json['myAnswers'] == {}


def test_phone_from_an_older_meeting_keeps_its_answers_with_a_scoped_token(live_env):
    client, db = live_env
    _seed_presentation_course(db)
    code = _start(client)
    phone = f'/api/elearning/public/live/{code}'
    old = 'older_phone_membership'
    assert client.post(phone + '/answer', json={'sessionId': old, 'blockId': 'blk_mf', 'value': 'fact'}).json['ok']
    migrated = client.get(phone, headers={'X-Xped-Participant': old, 'X-Xped-Renew-Participant': '1'}).json
    assert migrated['myAnswers'] == {'blk_mf': 'fact'}
    scoped = migrated['participantToken']
    assert old not in scoped
    resumed = client.get(phone, headers={'X-Xped-Participant': scoped}).json
    assert (resumed['participantNum'], resumed['myAnswers']) == (migrated['participantNum'], migrated['myAnswers'])


@pytest.mark.parametrize(('language', 'expected'), [('de', 'de'), ('en', 'nl'), (None, 'nl')])
def test_live_results_record_the_available_language_the_phone_displayed(live_env, language, expected):
    client, db = live_env
    course = _seed_presentation_course(db, collect=True)
    course['enabledLanguages'] = ['nl', 'de']
    for _, _, field in model._walk_localized_fields(course):
        if field.get('nl'):
            field['de'] = 'Geprüfter Text'
    db.put('elearning_expeditions/pres-course', course)
    code = _start(client)
    phone = f'/api/elearning/public/live/{code}'
    assert client.get(phone).json['enabledLanguages'] == ['nl', 'de']
    body = {'sessionId': 'synthetic_phone_001', 'blockId': 'blk_mf', 'value': 'fact',
            'consent': True, 'collectionVersion': 'v1'}
    if language:
        body['language'] = language
    assert client.post(phone + '/answer', json=body).json['stored']
    row, = [value for path, value in db.data.items() if path.startswith('elearning_responses/')]
    assert row['language'] == expected


def test_presenter_changes_follow_the_current_editor_role(live_env):
    client, db = live_env
    course = _seed_presentation_course(db)
    course['members']['translator@example.test'] = 'edit'
    db.put('elearning_expeditions/pres-course', course)
    code = _start(client)
    session = f'/api/elearning/live-sessions/{code}'
    headers = _auth('translator')
    assert client.get(session + '/presenter-state', headers=headers).status_code == 200
    db.update_fields('elearning_expeditions/pres-course', {'members': {'translator@example.test': 'translate'}})
    assert client.patch(session, headers=headers, json={'votingLocked': True}).status_code == 403
    assert db.get('elearning_live_sessions/' + code)['votingLocked'] is False


def test_waiting_presenter_gets_just_the_course_title_after_authorization(live_env):
    client, db = live_env
    _seed_presentation_course(db)
    url = '/api/elearning/expeditions/pres-course/live-sessions?context=1'
    assert client.get(url, headers=_auth()).json == {'session': None, 'expedition': {'title': 'Live Pijnlezing'}}
    assert client.get(url, headers=_auth('outsider')).status_code == 403


def test_a_slide_number_that_is_not_finite_is_rejected(live_env):
    client, db = live_env
    _seed_presentation_course(db)
    code = _start(client)
    bad = client.patch(f'/api/elearning/live-sessions/{code}', headers={**_auth(), 'Content-Type': 'application/json'},
                       data='{"currentSlideIndex": Infinity}')
    assert bad.status_code == 400


def test_presenter_changes_never_restore_a_removed_session_or_presenter(live_env):
    client, db = live_env
    _seed_presentation_course(db)
    code = _start(client)
    path = f'elearning_live_sessions/{code}'
    # The presenter's account was removed meanwhile and the session handed to the course owner.
    db.update_fields(path, {'ownerUid': 'recipient'})
    assert client.patch(f'/api/elearning/live-sessions/{code}', headers=_auth(), json={'votingLocked': True}).status_code == 200
    assert db.get(path)['ownerUid'] == 'recipient' and db.get(path)['votingLocked'] is True
    # A session deleted elsewhere stays deleted.
    db.delete(path)
    assert client.patch(f'/api/elearning/live-sessions/{code}', headers=_auth(), json={'votingLocked': False}).status_code == 404
    assert db.get(path) is None


def test_beamer_options_reach_the_presenter_and_unknown_ones_are_dropped(live_env):
    client, db = live_env
    _seed_presentation_course(db)
    stored = db.get('elearning_expeditions/pres-course')
    step = stored['modules'][0]['steps'][0]
    step.update(model.normalize_step({**step, 'slideLayout': 'hero-split', 'slideRatio': 'media', 'titleAlign': 'center'}))
    db.put('elearning_expeditions/pres-course', stored)
    slide = client.post('/api/elearning/expeditions/pres-course/live-sessions', headers=_auth(), json={}).json['slides'][0]
    assert (slide['slideLayout'], slide['slideRatio'], slide['titleAlign']) == ('hero-split', 'media', 'center')
    assert model.slide_options(model.normalize_step({**step, 'slideRatio': 'huge', 'titleAlign': ['center']})) == {}


def test_a_stored_live_answer_names_nobody_and_tells_only_the_hour(live_env):
    """What "Deelname is anoniem" promises: a new field on this row has to be a decision."""
    client, db = live_env
    _seed_presentation_course(db, collect=True)
    started = client.post('/api/elearning/expeditions/pres-course/live-sessions', headers=_auth(), json={})
    code = started.json['session']['code']
    assert client.patch(f'/api/elearning/live-sessions/{code}', headers=_auth(), json={'currentSlideIndex': 1}).status_code == 200
    version = client.get(f'/api/elearning/public/live/{code}?sid=lrn_phone_0001').json['collectionVersion']
    sent = client.post(f'/api/elearning/public/live/{code}/answer', json={
        'sessionId': 'lrn_phone_0001', 'blockId': 'blk_mf', 'value': 'fact', 'consent': True, 'collectionVersion': version,
        'name': 'Jan Jansen', 'email': 'jan@example.test', 'reviewer': 'Jan Jansen',
    }, headers={'User-Agent': 'iPhone van Jan'}, environ_overrides={'REMOTE_ADDR': '203.0.113.9'})
    assert sent.json['stored'] is True
    row, = [value for key, value in db.data.items() if key.startswith('elearning_responses/')]
    assert set(row) - {'share_token', 'statisticsScope'} == {
        'id', 'expedition_id', 'session_id', 'liveParticipant', 'cohort', 'language', 'answers', 'peerAnswers',
        'consentVersion', 'consented_at', 'visitedStepIds', 'completed', 'pilotFeedback', 'stepComments',
        'liveSessionCode', 'meeting', 'started_at', 'updated_at',
    }
    stored = json.dumps(row)
    for personal in ('Jan', 'example.test', '203.0.113.9', 'lrn_phone_0001', 'iPhone'):
        assert personal not in stored
    assert {row[key] % 3600 for key in ('consented_at', 'started_at', 'updated_at')} == {0}


def test_a_comment_carries_the_group_and_never_a_typed_name(live_env):
    client, db = live_env
    _seed_presentation_course(db, collect=True)
    course = db.get('elearning_expeditions/pres-course')
    course['share'].update(enabled=True, allowStepComments=True)
    db.put('elearning_expeditions/pres-course', course)
    token = course['share']['token']
    version = model.response_collection_options(course['share'])['collectionVersion']
    sent = client.post(f'/api/elearning/public/{token}/responses', json={
        'sessionId': 'learner_one', 'cohort': 'beijum', 'consent': True, 'collectionVersion': version,
        'stepComments': [{'stepId': 'stp_1', 'comment': 'Duidelijk!', 'reviewer': 'Jan Jansen'}],
    })
    assert sent.status_code == 200, sent.json
    row, = [value for key, value in db.data.items() if key.startswith('elearning_responses/')]
    assert [note['reviewer'] for note in row['stepComments']] == ['beijum']


def test_the_presenter_clock_belongs_to_the_session_and_not_to_a_screen(live_env, monkeypatch):
    client, db = live_env
    _seed_presentation_course(db)
    clock = [1000.0]
    monkeypatch.setattr(elearning_live, '_now', lambda: clock[0])
    running = '/api/elearning/expeditions/pres-course/live-sessions'
    assert client.get(running, headers=_auth()).json == {'session': None}
    code = client.post(running, headers=_auth(), json={}).json['session']['code']

    def patch(**body):
        return client.patch(f'/api/elearning/live-sessions/{code}', headers=_auth(), json=body)

    assert patch(timerTarget=45).json['session']['timer'] == {'running': False, 'startedAt': 0.0, 'elapsed': 0.0, 'target': 45}
    started = patch(currentSlideIndex=1).json
    assert started['session']['timer']['running'] and started['serverNow'] == 1000.0
    clock[0] += 90
    assert patch(timer='pause').json['session']['timer'] == {'running': False, 'startedAt': 0.0, 'elapsed': 90.0, 'target': 45}
    clock[0] += 60
    # Going on with the slides leaves a paused clock alone; only the first slide starts it.
    assert not patch(currentSlideIndex=2).json['session']['timer']['running']
    patch(timer='start')
    clock[0] += 10
    assert patch(status='ended').json['session']['timer']['elapsed'] == 100.0
    assert patch(status='active', timer='restart').json['session']['timer']['elapsed'] == 0.0
    for body in ({'timer': 'later'}, {'timerTarget': -1}, {'timerTarget': 721}, {'timerTarget': True}, {'timerTarget': '30'}, {'slidePart': -1}):
        assert patch(**body).status_code == 400
    assert client.patch(f'/api/elearning/live-sessions/{code}', headers=_auth('outsider'), json={'timer': 'start'}).status_code == 403
    assert 'timer' not in client.get(f'/api/elearning/public/live/{code}?sid=sess_participant_a1').json


def test_a_second_screen_finds_the_running_session_and_the_group_is_chosen_at_the_start(live_env):
    client, db = live_env
    _seed_presentation_course(db)
    course = db.get('elearning_expeditions/pres-course')
    course['share'] = {**course.get('share', {}), 'groups': [{'slug': 'beijum', 'name': 'Beijum'}, {'slug': 'oud', 'name': 'Oud', 'archived': True}]}
    db.put('elearning_expeditions/pres-course', course)
    running = '/api/elearning/expeditions/pres-course/live-sessions'
    created = client.post(running, headers=_auth(), json={}).json
    code = created['session']['code']
    assert created['expedition']['groups'] == [{'slug': 'beijum', 'name': 'Beijum'}]
    chosen = client.patch(f'/api/elearning/live-sessions/{code}', headers=_auth(), json={'cohort': 'beijum'}).json
    assert chosen['session']['cohort'] == 'beijum'
    second = client.get(running, headers=_auth()).json
    assert second['session']['code'] == code and second['session']['cohort'] == 'beijum'
    assert second['slides'][0]['presenterNotes']['nl'] == 'Vertel hier het voorbeeld van de papiersnee.'
    assert client.get(running, headers=_auth('translator')).status_code == 403
    # A slide that needs two screens keeps its half until the next slide.
    assert client.patch(f'/api/elearning/live-sessions/{code}', headers=_auth(), json={'currentSlideIndex': 1, 'slidePart': 1}).json['session']['slidePart'] == 1
    assert client.patch(f'/api/elearning/live-sessions/{code}', headers=_auth(), json={'currentSlideIndex': 2}).json['session']['slidePart'] == 0
    assert client.patch(f'/api/elearning/live-sessions/{code}', headers=_auth(), json={'cohort': 'oud'}).json['session']['cohort'] == 'default'


def test_the_phone_preview_gets_the_draft_as_participants_would(live_env):
    client, db = live_env
    _seed_presentation_course(db)
    path = '/api/elearning/expeditions/pres-course/participant-view'
    assert client.get(path).status_code in (401, 403)
    assert client.get(path, headers=_auth('outsider')).status_code == 403
    view = client.get(path, headers=_auth('translator')).json
    assert view['slides'][0]['stepId'] and 'presenterNotes' not in json.dumps(view)


def test_a_text_for_the_phone_reaches_the_phone_and_the_translator(live_env):
    client, db = live_env
    _seed_presentation_course(db)
    course = db.get('elearning_expeditions/pres-course')
    course['modules'][0]['steps'][0]['phoneText'] = {'nl': 'Luister even mee.', 'en': '', 'de': ''}
    course = model.validate_authored_expedition(course)
    db.put('elearning_expeditions/pres-course', {**db.get('elearning_expeditions/pres-course'), 'modules': course['modules']})
    assert any(row['key'].endswith('.phoneText') and row['nl'] == 'Luister even mee.' for row in model.extract_translation_rows(course, 'nl', 'de'))
    code = client.post('/api/elearning/expeditions/pres-course/live-sessions', headers=_auth(), json={}).json['session']['code']
    client.patch(f'/api/elearning/live-sessions/{code}', headers=_auth(), json={'currentSlideIndex': 1})
    assert client.get(f'/api/elearning/public/live/{code}?sid=sess_participant_a1').json['currentSlide']['phoneText']['nl'] == 'Luister even mee.'
    course['modules'][0]['steps'][0]['phoneText'] = {'nl': '  '}
    assert 'phoneText' not in model.validate_authored_expedition(course)['modules'][0]['steps'][0]


def test_a_group_is_added_without_touching_the_others(live_env):
    client, db = live_env
    _seed_presentation_course(db)
    course = db.get('elearning_expeditions/pres-course')
    course['share'] = {**course.get('share', {}), 'groups': [{'slug': 'beijum', 'name': 'Beijum'}, {'slug': 'oud', 'name': 'Oud', 'archived': True}]}
    db.put('elearning_expeditions/pres-course', course)
    path = '/api/elearning/expeditions/pres-course/groups'
    code = client.post('/api/elearning/expeditions/pres-course/live-sessions', headers=_auth(), json={}).json['session']['code']
    added = client.post(path, headers=_auth(), json={'add': 'Oosterpark'})
    assert added.status_code == 200 and added.json['added']['name'] == 'Oosterpark'
    assert [(group['slug'], bool(group.get('archived'))) for group in added.json['groups']] == [('beijum', False), ('oud', True), ('oosterpark', False)]
    # The presentation that is already open can use the new group at once.
    chosen = client.patch(f'/api/elearning/live-sessions/{code}', headers=_auth(), json={'cohort': 'oosterpark'})
    assert chosen.json['session']['cohort'] == 'oosterpark'
    assert client.post(path, headers=_auth(), json={'add': 'beijum'}).status_code == 400
    assert client.post(path, headers=_auth('translator'), json={'add': 'Selwerd'}).status_code == 403


@pytest.mark.parametrize(('days', 'first'), [('1', '2026-12-02'), ('7', '2026-11-26'), ('quarter', '2026-10-01')])
def test_a_report_period_starts_at_a_local_midnight(days, first):
    now = reporting.local_midnight(date(2026, 12, 2)) + 40_000
    assert reporting.period_bounds({'days': days}, now) == (reporting.local_midnight(date.fromisoformat(first)), None)


def _patch(client, code, **body):
    return client.patch(f'/api/elearning/live-sessions/{code}', headers=_auth(), json=body)


def test_delayed_presenter_controls_only_change_the_question_they_belong_to(live_env):
    client, db = live_env
    _seed_presentation_course(db)
    code = _start(client, slide=2)
    first = {'slide': 1, 'stepId': 'stp_1'}
    stale = _patch(client, code, controlsFor=first, resultsVisible=True, votingLocked=True, revealCorrect=True,
                   slidePart=1, timer='pause').json['session']
    assert stale['currentSlideIndex'] == 2 and stale['slidePart'] == 0
    assert not any(stale[flag] for flag in ('resultsVisible', 'votingLocked', 'revealCorrect'))
    assert not stale['timer']['running']
    # A navigation and an intentional reveal can arrive together.
    shown = _patch(client, code, currentSlideIndex=1, controlsFor=first, resultsVisible=True, revealCorrect=True).json['session']
    assert shown['currentSlideIndex'] == 1 and shown['resultsVisible'] and shown['revealCorrect']


def test_delayed_presenter_controls_do_not_target_a_replacement_step(live_env):
    client, db = live_env
    course = _seed_presentation_course(db)
    code = _start(client)
    _edit_course(db, course, lambda steps: steps.pop(0))
    stale = _patch(client, code, controlsFor={'slide': 1, 'stepId': 'stp_1'}, votingLocked=True).json['session']
    assert stale['currentStepId'] == 'stp_2' and not stale['votingLocked']


def test_lecture_processor_ignores_academy_presenter_markers(live_env, monkeypatch):
    client, db = live_env
    _seed_presentation_course(db)
    code = _start(client, slide=2)
    monkeypatch.setitem(client.application.config, 'XPED_ACADEMY', False)
    shown = _patch(client, code, controlsFor={'slide': 1, 'stepId': 'stp_1'}, votingLocked=True).json['session']
    assert shown['currentSlideIndex'] == 2 and shown['votingLocked']


def test_the_beamer_decides_how_many_parts_a_slide_has(live_env):
    client, db = live_env
    _seed_presentation_course(db)
    code = _start(client)
    parts = {'slide': 1, 'count': 2, 'starts': ['blk_mf', 'blk_ref']}
    shared = _patch(client, code, slideParts=parts, slidePart=0).json['session']
    assert shared['slideParts'] == parts
    assert db.get(f'elearning_live_sessions/{code}')['slideParts'] == parts
    # Another screen can never ask for a part the beamer does not have.
    assert _patch(client, code, slidePart=5).json['session']['slidePart'] == 1
    assert client.get(f'/api/elearning/live-sessions/{code}/presenter-state', headers=_auth()).json['session']['slideParts'] == parts
    # Going back arrives at the last part as soon as the beamer has told how many there are.
    moved = _patch(client, code, currentSlideIndex=2).json['session']
    assert moved['slideParts'] is None and moved['slidePart'] == 0
    assert _patch(client, code, currentSlideIndex=1, slidePart=99).json['session']['slidePart'] == 99
    assert _patch(client, code, slideParts=parts).json['session']['slidePart'] == 1
    # A division of another slide, or of blocks that are not there, changes nothing.
    assert _patch(client, code, slideParts={'slide': 2, 'count': 1, 'starts': ['blk_bal']}).json['session']['slideParts'] == parts
    assert _patch(client, code, slideParts={'slide': 1, 'count': 2, 'starts': ['blk_ref', 'blk_mf']}).json['session']['slideParts'] == parts
    for wrong in ({'slide': 1, 'count': 0, 'starts': []}, {'slide': 'one', 'count': 1, 'starts': []},
                  {'slide': 1, 'count': 1, 'starts': 'blk_mf'}, ['blk_mf']):
        assert _patch(client, code, slideParts=wrong).status_code == 400


def test_the_beamer_decides_the_pages_of_written_answers_and_every_screen_follows(live_env):
    client, db = live_env
    _seed_presentation_course(db)
    code = _start(client)
    here = {'slide': 1, 'part': 0}
    phone = client.get(f'/api/elearning/public/live/{code}?sid=sess_page_phone_1')
    etag = phone.headers['ETag']
    pages = {'slide': 1, 'part': 0, 'starts': [0, 6, 12]}
    shared = _patch(client, code, resultsVisible=True, cardPages=pages).json['session']
    assert shared['cardPages'] == pages and shared['cardPage'] == 0
    # Another screen can never ask for a page the beamer does not have; the page is kept for a reload.
    assert _patch(client, code, cardPage=9, cardPageOf=here).json['session']['cardPage'] == 2
    assert db.get(f'elearning_live_sessions/{code}')['cardPage'] == 2
    assert client.get(f'/api/elearning/live-sessions/{code}/presenter-state', headers=_auth()).json['session']['cardPage'] == 2
    # New pages from more answers keep the page the room is reading.
    assert _patch(client, code, cardPages={**pages, 'starts': [0, 6, 12, 18]}).json['session']['cardPage'] == 2
    # Turning pages costs the phones nothing.
    phone_again = client.get(f'/api/elearning/public/live/{code}?sid=sess_page_phone_1', headers={'If-None-Match': etag})
    assert phone_again.status_code == 200
    assert client.get(f'/api/elearning/public/live/{code}?sid=sess_page_phone_1',
                      headers={'If-None-Match': phone_again.headers['ETag']}).status_code == 304
    assert _patch(client, code, cardPage=1, cardPageOf=here).json['session']['cardPage'] == 1
    assert client.get(f'/api/elearning/public/live/{code}?sid=sess_page_phone_1',
                      headers={'If-None-Match': phone_again.headers['ETag']}).status_code == 304
    # A page turn without its slide and part, or for another one, changes nothing.
    assert _patch(client, code, cardPage=2).json['session']['cardPage'] == 1
    assert _patch(client, code, cardPage=2, cardPageOf={'slide': 1, 'part': 1}).json['session']['cardPage'] == 1
    assert _patch(client, code, cardPage=2, cardPageOf={'slide': 2, 'part': 0}).json['session']['cardPage'] == 1
    assert _patch(client, code, cardPage=2, cardPageOf={'slide': True, 'part': False}).json['session']['cardPage'] == 1
    # Hiding the results, another part or another slide starts at the first page again.
    hidden = _patch(client, code, resultsVisible=False).json['session']
    assert hidden['cardPage'] == 0 and hidden['cardPages'] is None
    _patch(client, code, resultsVisible=True, cardPages=pages, cardPage=1, cardPageOf=here)
    assert _patch(client, code, slideParts={'slide': 1, 'count': 2, 'starts': ['blk_mf', 'blk_ref']}, slidePart=1).json['session']['cardPage'] == 0
    _patch(client, code, cardPages={**pages, 'part': 1}, cardPage=1, cardPageOf={'slide': 1, 'part': 1})
    # A page turn that arrives after the part changed back does not land on the other part.
    back = _patch(client, code, slidePart=0).json['session']
    assert back['cardPage'] == 0
    assert _patch(client, code, cardPage=1, cardPageOf={'slide': 1, 'part': 1}).json['session']['cardPage'] == 0
    moved = _patch(client, code, currentSlideIndex=2).json['session']
    assert moved['cardPage'] == 0 and moved['cardPages'] is None
    # A division of another slide or part changes nothing; a division that makes no sense is refused.
    assert _patch(client, code, resultsVisible=True, cardPages={**pages, 'slide': 1}).json['session']['cardPages'] is None
    for wrong in ({**pages, 'starts': [1, 6]}, {**pages, 'starts': [0, 6, 6]}, {**pages, 'starts': []}, {**pages, 'starts': ['0']},
                  {**pages, 'part': -1}, [0, 6]):
        assert _patch(client, code, cardPages=wrong).status_code == 400
    assert _patch(client, code, cardPage=-1, cardPageOf={'slide': 2, 'part': 0}).status_code == 400


def test_choosing_a_participant_for_the_balance_starts_at_the_first_page(live_env):
    client, db = live_env
    _seed_presentation_course(db)
    code = _start(client, slide=2)
    assert client.get(f'/api/elearning/public/live/{code}?sid=sess_page_spot_1').status_code == 200
    _patch(client, code, cardPages={'slide': 2, 'part': 0, 'starts': [0, 4]}, cardPage=1, cardPageOf={'slide': 2, 'part': 0})
    assert _patch(client, code, cardPage=1, cardPageOf={'slide': 2, 'part': 0}).json['session']['cardPage'] == 1
    # Choosing somebody shows the results, so the cards start again at their first page.
    chosen = _patch(client, code, pickRandomSpotlight=True).json['session']
    assert chosen['resultsVisible'] is True
    assert chosen['cardPage'] == 0 and chosen['cardPages'] is None


def test_a_waiting_presenter_screen_reads_nothing_until_a_session_starts(live_env, monkeypatch):
    client, db = live_env
    _seed_presentation_course(db)
    for n in range(20):
        db.put(f'elearning_live_sessions/OLDAA{"ABCDEFGHJKLMNPQRSTUVWXYZ"[n]}', {
            'code': f'OLDAA{"ABCDEFGHJKLMNPQRSTUVWXYZ"[n]}', 'expedition_id': 'pres-course', 'ownerUid': 'owner',
            'status': 'ended', 'updatedAt': elearning_live._now()})
    running = '/api/elearning/expeditions/pres-course/live-sessions'
    assert client.get(running, headers=_auth()).json == {'session': None}
    reads = []
    for name in ('get', 'list'):
        real = getattr(db, name)
        monkeypatch.setattr(db, name, lambda *args, _real=real, **kw: reads.append(args[0]) or _real(*args, **kw))
    for _ in range(5):
        assert client.get(running, headers=_auth()).json == {'session': None}
    assert reads == []
    code = client.post(running, headers=_auth(), json={}).json['session']['code']
    reads.clear()
    found = client.get(running, headers=_auth()).json
    # Only the groups are read again, for a group that was just added.
    assert found['session']['code'] == code and found['slides'] and reads == ['elearning_expeditions/pres-course']
    _patch(client, code, status='ended')
    assert client.get(running, headers=_auth()).json == {'session': None}
    # A session that runs again is found again.
    _patch(client, code, status='active')
    assert client.get(running, headers=_auth()).json['session']['code'] == code


def test_two_starts_at_the_same_moment_make_one_session(live_env):
    client, db = live_env
    _seed_presentation_course(db)
    app = client.application
    gate = threading.Barrier(6)
    codes = []

    def start():
        with app.test_client() as own:
            gate.wait()
            codes.append(own.post('/api/elearning/expeditions/pres-course/live-sessions', headers=_auth(), json={}).json['session']['code'])

    threads = [threading.Thread(target=start) for _ in range(6)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert len(set(codes)) == 1
    assert len([key for key in db.data if key.startswith('elearning_live_sessions/')]) == 1


def test_a_full_room_of_phones_at_the_same_moment_is_counted_exactly(live_env, monkeypatch):
    client, db = live_env
    _seed_presentation_course(db, collect=True)
    monkeypatch.setattr(elearning_live, 'MAX_PARTICIPANTS', 12)
    code = _start(client)
    app = client.application
    phones = [f'sess_room_phone_{n:03d}' for n in range(20)]
    gate = threading.Barrier(len(phones))
    joined, answered = {}, {}

    def phone(sid):
        with app.test_client() as own:
            gate.wait()
            joined[sid] = own.get(f'/api/elearning/public/live/{code}?sid={sid}').json['participantNum']
            version = own.get(f'/api/elearning/public/live/{code}?sid={sid}').json['collectionVersion']
            answered[sid] = own.post(f'/api/elearning/public/live/{code}/answer', json={
                'sessionId': sid, 'blockId': 'blk_mf', 'value': 'myth', 'consent': True, 'collectionVersion': version}).status_code

    threads = [threading.Thread(target=phone, args=(sid,)) for sid in phones]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    seated = sorted(num for num in joined.values() if num is not None)
    assert seated == list(range(1, 13))
    assert sorted(answered.values()) == [200] * 12 + [409] * 8
    presenter = client.get(f'/api/elearning/live-sessions/{code}/presenter-state', headers=_auth()).json
    assert presenter['participantCount'] == 12
    assert presenter['aggregates']['blk_mf']['counts'] == {'myth': 12}
    assert len(_responses(db)) == 12


def test_phones_are_told_to_wait_longer_in_a_larger_room(live_env):
    client, db = live_env
    _seed_presentation_course(db)
    code = _start(client)
    first = client.get(f'/api/elearning/public/live/{code}?sid=sess_wait_phone1')
    assert first.headers['X-Poll-After'] == '2.0'
    same = client.get(f'/api/elearning/public/live/{code}?sid=sess_wait_phone1', headers={'If-None-Match': first.headers['ETag']})
    assert same.status_code == 304 and same.headers['X-Poll-After'] == '2.0'
    for n in range(450):
        address = f'198.51.100.{n % 4}'
        client.get(f'/api/elearning/public/live/{code}?sid=sess_crowd_{n:04d}', environ_base={'REMOTE_ADDR': address})
    crowded = client.get(f'/api/elearning/public/live/{code}?sid=sess_wait_phone1', headers={'If-None-Match': first.headers['ETag']})
    assert float(crowded.headers['X-Poll-After']) == pytest.approx(1.5 + 451 / 150, abs=0.1)
    assert float(crowded.headers['X-Poll-After']) <= elearning_live.POLL_AFTER_MAX


def test_a_room_on_one_network_joins_while_new_phones_from_one_address_are_limited(live_env, monkeypatch):
    client, db = live_env
    _seed_presentation_course(db)
    code = _start(client)
    room = [client.get(f'/api/elearning/public/live/{code}?sid=sess_school_{n:04d}').json['participantNum'] for n in range(150)]
    assert None not in room
    other = _start(client, force_new=True)
    monkeypatch.setattr(elearning_live, 'NEW_PARTICIPANTS_PER_ADDRESS', 5)
    seats = [client.get(f'/api/elearning/public/live/{other}?sid=sess_burst_{n:04d}').json['participantNum'] for n in range(8)]
    assert seats[:5] == [1, 2, 3, 4, 5] and seats[5:] == [None] * 3
    # A phone that is already counted keeps its place.
    assert client.get(f'/api/elearning/public/live/{other}?sid=sess_burst_0000').json['participantNum'] == 1


def test_answers_per_question_stop_growing_and_the_presenter_gets_the_newest_written_answers(live_env, monkeypatch):
    client, db = live_env
    _seed_presentation_course(db)
    monkeypatch.setattr(elearning_live, 'MAX_ANSWERS_PER_QUESTION', 4)
    monkeypatch.setattr(elearning_live, 'MAX_REFLECTION_CARDS', 3)
    code = _start(client)
    for n in range(4):
        assert _answer(client, code, f'sess_writer_{n:03d}', block='blk_ref', value=f'Antwoord {n} ' + 'x' * 900).status_code == 200
    refused = _answer(client, code, 'sess_writer_009', block='blk_ref', value='Nog een')
    assert refused.status_code == 409 and refused.json['error'] == 'This question has received the most answers it can take.'
    # A phone that answered before can still change its answer, and that answer becomes the newest.
    assert _answer(client, code, 'sess_writer_000', block='blk_ref', value='Aangepast').status_code == 200
    _patch(client, code, resultsVisible=True)
    reflections = client.get(f'/api/elearning/live-sessions/{code}/presenter-state', headers=_auth()).json['aggregates']['blk_ref']
    assert reflections['count'] == 4
    assert [item['text'][:10] for item in reflections['items']] == ['Antwoord 2', 'Antwoord 3', 'Aangepast']
    assert max(len(item['text']) for item in reflections['items']) == elearning_live.MAX_REFLECTION_CHARS


def test_a_course_in_the_trash_shows_phones_only_that_the_session_is_over(live_env):
    client, db = live_env
    _seed_presentation_course(db)
    code = _start(client)
    assert client.get(f'/api/elearning/public/live/{code}?sid=sess_trash_phone').json['status'] == 'active'
    assert client.post('/api/academy/courses/pres-course/trash', headers=_auth(), json={}).status_code == 200
    # Also after a restart, when the session is read again from the database.
    for restart in (False, True):
        if restart:
            elearning_live.reset_memory()
        phone = client.get(f'/api/elearning/public/live/{code}?sid=sess_trash_phone')
        assert phone.json['status'] == 'ended' and phone.json['participantNum'] is None
        for text in ('Live Pijnlezing', 'Welkom bij de lezing', 'Stelling'):
            assert text not in phone.get_data(as_text=True)


def test_phones_get_the_right_answer_only_when_the_room_sees_it(live_env):
    client, db = live_env
    _seed_presentation_course(db)
    stored = db.get('elearning_expeditions/pres-course')
    stored['modules'][0]['steps'][0]['blocks'].append({'id': 'blk_quiz', 'type': 'mcq', 'data': {
        'question': {'nl': 'Welke is juist?'}, 'explanation': {'nl': 'Omdat B klopt.'},
        'options': [{'id': 'opt_a', 'label': {'nl': 'A'}, 'isCorrect': False}, {'id': 'opt_b', 'label': {'nl': 'B'}, 'isCorrect': True}]}})
    db.put('elearning_expeditions/pres-course', model.validate_authored_expedition(stored) | {
        key: stored[key] for key in ('id', 'owner_uid', 'members', 'member_emails', 'share')})
    code = _start(client)

    def slide():
        return client.get(f'/api/elearning/public/live/{code}?sid=sess_quiz_phone1').json['currentSlide']

    hidden = json.dumps(slide())
    for secret in ('isCorrect', 'correctAnswer', 'Omdat B klopt', 'Pijn is een alarmsignaal'):
        assert secret not in hidden
    assert [option['label'] for option in slide()['blocks'][2]['data']['options']] == [{'nl': 'A'}, {'nl': 'B'}]
    _patch(client, code, resultsVisible=True)
    assert 'isCorrect' not in json.dumps(slide())
    _patch(client, code, revealCorrect=True)
    shown = slide()['blocks']
    assert shown[0]['data']['correctAnswer'] == 'myth' and shown[2]['data']['options'][1]['isCorrect'] is True
    assert shown[2]['data']['explanation'] == {'nl': 'Omdat B klopt.'}
    # The presenter's own screens always know the answer.
    assert db.get('elearning_expeditions/pres-course')['modules'][0]['steps'][0]['blocks'][0]['data']['correctAnswer'] == 'myth'


def test_showing_the_right_answer_closes_its_question_until_it_is_taken_away(live_env):
    client, db = live_env
    _seed_presentation_course(db)
    code = _start(client)

    def phone(sid='sess_reveal_phone1'):
        return client.get(f'/api/elearning/public/live/{code}?sid={sid}').json

    def counts():
        return client.get(f'/api/elearning/live-sessions/{code}/presenter-state', headers=_auth()).json['aggregates']['blk_mf']['counts']

    assert _answer(client, code, 'sess_reveal_phone1', value='fact').status_code == 200
    _patch(client, code, resultsVisible=True, revealCorrect=True)
    # Nobody moves to the right answer once the room sees it, nor gives it for the first time.
    for sid in ('sess_reveal_phone1', 'sess_reveal_phone2'):
        refused = _answer(client, code, sid, value='myth')
        assert refused.status_code == 409 and refused.json['error'] == 'Answers to this question are closed.'
    assert counts() == {'fact': 1}
    # A written answer on the same slide has no right answer and still goes.
    assert _answer(client, code, 'sess_reveal_phone1', block='blk_ref', value='Toch iets anders').status_code == 200
    state = phone()
    assert state['closedQuestions'] == ['blk_mf']
    # A phone with older code closes all questions only when every question on the slide is closed.
    assert state['votingLocked'] is False
    assert db.get(f'elearning_live_sessions/{code}')['votingLocked'] is False
    # Hiding the results does not open it: the room has seen the answer.
    _patch(client, code, resultsVisible=False)
    assert _answer(client, code, 'sess_reveal_phone1', value='myth').status_code == 409

    _patch(client, code, resultsVisible=True, revealCorrect=False)
    assert phone()['closedQuestions'] == []
    assert _answer(client, code, 'sess_reveal_phone1', value='myth').status_code == 200
    assert counts() == {'myth': 1}
    # Closed by the presenter, every question stays closed whatever happens to the right answer.
    _patch(client, code, votingLocked=True, revealCorrect=True)
    _patch(client, code, revealCorrect=False)
    assert phone()['votingLocked'] is True
    assert _answer(client, code, 'sess_reveal_phone1', block='blk_ref', value='Nog iets').status_code == 409


def test_the_right_answer_closes_its_questions_on_every_part_of_the_slide(live_env):
    client, db = live_env
    _seed_presentation_course(db)
    stored = db.get('elearning_expeditions/pres-course')
    options = [{'id': 'opt_a', 'label': {'nl': 'A'}, 'isCorrect': False}, {'id': 'opt_b', 'label': {'nl': 'B'}, 'isCorrect': True}]
    stored['modules'][0]['steps'].append({'id': 'stp_quiz', 'title': {'nl': 'Twee vragen'}, 'blocks': [
        {'id': f'blk_q{n}', 'type': 'mcq', 'data': {'question': {'nl': f'Vraag {n}'}, 'options': options}} for n in (1, 2)]})
    db.put('elearning_expeditions/pres-course', model.validate_authored_expedition(stored) | {
        key: stored[key] for key in ('id', 'owner_uid', 'members', 'member_emails', 'share')})

    # A statement and a written answer in two parts: the phones know the right answer on both parts.
    code = _start(client)
    _patch(client, code, slideParts={'slide': 1, 'count': 2, 'starts': ['blk_mf', 'blk_ref']})
    assert _answer(client, code, 'sess_parts_phone1', value='fact').status_code == 200
    _patch(client, code, resultsVisible=True, revealCorrect=True)
    assert _answer(client, code, 'sess_parts_phone1', value='myth').status_code == 409
    _patch(client, code, slidePart=1)
    state = client.get(f'/api/elearning/public/live/{code}?sid=sess_parts_phone1').json
    assert state['currentSlide']['blocks'][0]['data']['correctAnswer'] == 'myth'
    assert state['closedQuestions'] == ['blk_mf'] and state['votingLocked'] is False
    assert _answer(client, code, 'sess_parts_phone1', value='myth').status_code == 409
    assert _answer(client, code, 'sess_parts_phone1', block='blk_ref', value='Nu snap ik het').status_code == 200

    # Two questions with a right answer, one per part: both close on either part, and phones of any age close all.
    code = _start(client, slide=4, force_new=True)
    _patch(client, code, slideParts={'slide': 4, 'count': 2, 'starts': ['blk_q1', 'blk_q2']}, resultsVisible=True, revealCorrect=True)
    for part in (0, 1):
        _patch(client, code, slidePart=part)
        state = client.get(f'/api/elearning/public/live/{code}?sid=sess_parts_phone2').json
        assert state['closedQuestions'] == ['blk_q1', 'blk_q2'] and state['votingLocked'] is True, part
        assert {_answer(client, code, 'sess_parts_phone2', block=block, value='opt_b').status_code
                for block in ('blk_q1', 'blk_q2')} == {409}, part


def test_a_code_with_letters_that_codes_never_use_is_a_typing_error_and_not_a_missing_session(live_env):
    client, _db = live_env
    for wrong in ('AAA111', 'AAAIOO', 'AAA22'):
        response = client.get(f'/api/elearning/public/live/{wrong}?sid=sess_typing_phone')
        assert response.status_code == 400 and response.json['error'] == 'Enter a valid 6-character session code.'
    missing = client.get('/api/elearning/public/live/AAA222?sid=sess_typing_phone')
    assert missing.status_code == 404 and missing.json['error'] == 'This live session was not found.'


def test_new_codes_leave_out_characters_that_look_alike_and_older_codes_keep_working(live_env, monkeypatch):
    client, db = live_env
    _seed_presentation_course(db)
    codes = [_start(client, force_new=True) for _ in range(25)]
    # 0 and O, 1 and I, and 6 and G, 5 and S, 2 and Z, 8 and B look alike on a beamer: new codes use one of each pair.
    assert all(len(code) == 6 and not set(code) & set('0O1IGSZB') for code in codes), codes
    # A session that started before keeps its code, and its phones keep answering.
    letters = iter('G6GS5Z')
    monkeypatch.setattr(elearning_live.secrets, 'choice', lambda _alphabet: next(letters))
    older = _start(client, force_new=True)
    assert older == 'G6GS5Z'
    assert client.get(f'/api/elearning/public/live/{older}?sid=sess_older_code').status_code == 200
    assert _answer(client, older, 'sess_older_code').status_code == 200


def test_an_ended_session_sends_phones_its_closing_card_without_slides(live_env):
    client, db = live_env
    _seed_presentation_course(db)
    code = _start(client)
    _patch(client, code, status='ended')
    phone = client.get(f'/api/elearning/public/live/{code}?sid=sess_closing_phone').json
    assert phone['status'] == 'ended' and phone['currentSlide'] is None
    assert phone['title'] == 'Live Pijnlezing' and phone['startPage']['title'] == {'nl': 'Welkom bij de lezing'}


@pytest.mark.parametrize('academy', [True, False])
def test_a_burst_of_stored_answers_batches_the_course_check_with_each_row_in_academy(live_env, monkeypatch, academy):
    client, db = live_env
    _seed_presentation_course(db, collect=True)
    code = _start(client)
    monkeypatch.setitem(client.application.config, 'XPED_ACADEMY', academy)
    phones = [f'sess_burst_store_{n:02d}' for n in range(10)]
    for sid in phones:
        client.get(f'/api/elearning/public/live/{code}?sid={sid}')
    reads = []
    batches = []
    real_batch = db.get_many

    def batch(paths, *, fields=None):
        batches.append(tuple(paths))
        assert fields and 'modules' not in fields
        return real_batch(paths, fields=fields)

    monkeypatch.setattr(db, 'get_many', batch)
    real_get = db.get
    monkeypatch.setattr(db, 'get', lambda path, **kw: reads.append(path) or real_get(path, **kw))
    for sid in phones:
        assert _answer(client, code, sid, consent=True, collectionVersion='v1').json['stored'] is True
    assert len(batches) == (10 if academy else 0)
    assert all(len(paths) == 3 and 'elearning_expeditions/pres-course' in paths
               and f'{elearning_live.LIVE_COLLECTION}/{code}' in paths for paths in batches)
    assert reads.count('elearning_expeditions/pres-course') == (10 if academy else 1)
    assert len([path for path in reads if path.startswith('elearning_responses/')]) == 10
    assert len(_responses(db)) == 10
    # Collection that is switched off applies to the next answer once the session notices the change.
    course = real_get('elearning_expeditions/pres-course')
    course['share']['collectResponses'] = False
    db.put('elearning_expeditions/pres-course', course)
    elearning_live._LIVE_CACHE[code]['course']['checked'] = 0
    assert _answer(client, code, phones[0], value='fact', consent=True, collectionVersion='v1').json['stored'] is False


def test_a_room_on_one_network_keeps_answering_after_phones_were_away(live_env, monkeypatch):
    """Locked phones drop out after 45 seconds; when they come back they are the same participants.

    The requests pass the Academy's own request limits as well as the session's limits.
    """
    client, db = live_env
    _seed_presentation_course(db)
    code = _start(client)
    clock = [elearning_live._now()]
    monkeypatch.setattr(elearning_live, '_now', lambda: clock[0])
    phones = [f'sess_away_{n:04d}' for n in range(150)]
    seats = None
    for _round in range(3):
        numbers = [client.get(f'/api/elearning/public/live/{code}?sid={sid}').json['participantNum'] for sid in phones]
        assert None not in numbers
        # Each phone keeps the number it got when it first joined.
        assert seats is None or numbers == seats
        seats = numbers
        assert {_answer(client, code, sid).status_code for sid in phones} == {200}
        clock[0] += 50
        _patch(client, code, resultsVisible=False)
        assert client.get(f'/api/elearning/live-sessions/{code}/presenter-state', headers=_auth()).json['participantCount'] == 0
    assert sorted(seats) == list(range(1, 151))


def test_changes_a_phone_does_not_show_cost_phones_no_new_download(live_env):
    client, db = live_env
    _seed_presentation_course(db)
    code = _start(client)
    url = f'/api/elearning/public/live/{code}?sid=sess_etag_phone1'
    first = client.get(url)
    for change in ({'slideParts': {'slide': 1, 'count': 2, 'starts': ['blk_mf', 'blk_ref']}}, {'timer': 'pause'},
                   {'timerTarget': 30}, {'toggleHideReflection': 'blk_ref:someone'}):
        assert _patch(client, code, **change).status_code == 200
        assert client.get(url, headers={'If-None-Match': first.headers['ETag']}).status_code == 304, change
    # What a phone does show still reaches it.
    _patch(client, code, votingLocked=True)
    locked = client.get(url, headers={'If-None-Match': first.headers['ETag']})
    assert locked.status_code == 200 and locked.json['votingLocked'] is True


def test_phones_on_one_ipv6_network_count_as_one_network_as_the_request_limits_do(live_env, monkeypatch):
    client, db = live_env
    _seed_presentation_course(db)
    monkeypatch.setattr(elearning_live, 'MAX_PARTICIPANTS_PER_ADDRESS', 2)
    code = _start(client)

    def seat(sid, address):
        return client.get(f'/api/elearning/public/live/{code}?sid={sid}', environ_base={'REMOTE_ADDR': address}).json['participantNum']

    same_network = [seat(f'sess_v6_phone_{n}', f'2001:db8:1:2::{n + 1}') for n in range(3)]
    assert same_network[:2] == [1, 2] and same_network[2] is None
    assert seat('sess_v6_other_1', '2001:db8:1:3::1') == 3


@pytest.mark.parametrize('change, refused', [
    ({'votingLocked': True}, 409),
    ({'revealCorrect': True}, 409),
    ({'currentSlideIndex': 2}, 400),
    ({'status': 'ended'}, 409),
])
def test_an_answer_that_crosses_the_presenter_counts_only_if_its_question_is_still_open(live_env, monkeypatch, change, refused):
    client, db = live_env
    _seed_presentation_course(db, collect=True)
    code = _start(client)
    sid = 'sess_crossing_tap1'
    version = client.get(f'/api/elearning/public/live/{code}?sid={sid}').json['collectionVersion']
    checked = studio._learner_answer

    def presenter_acts_meanwhile(block, value):
        # The presenter's change arrives after the answer was checked and before it is recorded, from another browser.
        done = []
        beamer = threading.Thread(target=lambda: done.append(_patch(client.application.test_client(), code, **change).status_code))
        beamer.start()
        beamer.join()
        assert done == [200]
        return checked(block, value)

    monkeypatch.setattr(studio, '_learner_answer', presenter_acts_meanwhile)
    crossing = _answer(client, code, sid, consent=True, collectionVersion=version)
    assert crossing.status_code == refused
    monkeypatch.setattr(studio, '_learner_answer', checked)
    _patch(client, code, currentSlideIndex=1, status='active', votingLocked=False, revealCorrect=False, resultsVisible=True)
    presenter = client.get(f'/api/elearning/live-sessions/{code}/presenter-state', headers=_auth()).json
    assert presenter['answeredCount'] == 0 and presenter['aggregates']['blk_mf']['counts'] == {}
    # What the phone was told was refused is in the results neither.
    assert _responses(db) == []
    assert client.get(f'/api/elearning/public/live/{code}?sid={sid}').json['myAnswers'] == {}


def test_after_a_restart_phones_get_a_full_reply_and_answers_they_send_again_count_once(live_env):
    client, db = live_env
    _seed_presentation_course(db)
    code = _start(client)
    phones = ['sess_restart_aa1', 'sess_restart_bb2']
    etags = {}
    for sid in phones:
        etags[sid] = client.get(f'/api/elearning/public/live/{code}?sid={sid}').headers['ETag']
        assert _answer(client, code, sid).status_code == 200
        # The phone's own answer changes nothing the phone downloads.
        assert client.get(f'/api/elearning/public/live/{code}?sid={sid}', headers={'If-None-Match': etags[sid]}).status_code == 304
    elearning_live.reset_memory()

    # The course does not collect answers, so this server no longer has them, and it says so to each phone.
    for sid in phones:
        after = client.get(f'/api/elearning/public/live/{code}?sid={sid}', headers={'If-None-Match': etags[sid]})
        assert after.status_code == 200 and after.json['myAnswers'] == {}
    assert _answer(client, code, phones[0]).status_code == 200
    assert _answer(client, code, phones[0]).status_code == 200
    presenter = client.get(f'/api/elearning/live-sessions/{code}/presenter-state', headers=_auth()).json
    assert presenter['aggregates']['blk_mf']['counts'] == {'myth': 1}
    assert presenter['participantCount'] == 2


def test_presenter_screens_hear_that_the_course_was_edited_and_get_its_new_slides(live_env):
    client, db = live_env
    course = _seed_presentation_course(db)
    started = client.post('/api/elearning/expeditions/pres-course/live-sessions', headers=_auth(), json={}).json
    code = started['session']['code']
    state = client.get(f'/api/elearning/live-sessions/{code}/presenter-state', headers=_auth())
    assert state.json['courseVersion'] == started['courseVersion']
    # An unchanged course keeps its version, also after the course was checked again.
    elearning_live._LIVE_CACHE[code]['course']['checked'] = 0
    again = client.get(f'/api/elearning/live-sessions/{code}/presenter-state', headers=_auth())
    assert again.json['courseVersion'] == started['courseVersion']

    # A colleague puts a new slide before the others.
    steps = course['modules'][0]['steps']
    steps.insert(0, {**steps[2], 'id': 'stp_new', 'title': {'nl': 'Nieuw begin'}, 'blocks': []})
    course.update(revision=course.get('revision', 1) + 1, updated_at=1234)
    db.put('elearning_expeditions/pres-course', course)
    elearning_live._LIVE_CACHE[code]['course']['checked'] = 0
    changed = client.get(f'/api/elearning/live-sessions/{code}/presenter-state', headers=_auth())
    assert changed.json['courseVersion'] != started['courseVersion']
    running = client.get('/api/elearning/expeditions/pres-course/live-sessions', headers=_auth()).json
    assert running['courseVersion'] == changed.json['courseVersion']
    assert [slide['stepId'] for slide in running['slides']][:2] == ['stp_new', 'stp_1']

    # After a restart the copy of the course is read again, and the screens fetch the slides once more.
    elearning_live.reset_memory()
    restarted = client.get(f'/api/elearning/live-sessions/{code}/presenter-state', headers=_auth())
    assert restarted.json['courseVersion'] not in (started['courseVersion'], changed.json['courseVersion'])


def test_a_full_room_on_one_network_answers_a_busy_slide_without_being_told_to_wait(live_env):
    client, db = live_env
    _seed_presentation_course(db)
    code = _start(client, slide=2)
    phones = [f'sess_balance_{n:04d}' for n in range(elearning_live.MAX_PARTICIPANTS_PER_ADDRESS)]
    for sid in phones:
        assert client.get(f'/api/elearning/public/live/{code}?sid={sid}').json['participantNum'] is not None
    # Every phone moves a few items on the balance within the same minute, all from the school's one address.
    statuses = Counter()
    for turn in range(8):
        for sid in phones:
            value = {'f_load': turn % 4, 'f_res': 2}
            statuses[_answer(client, code, sid, block='blk_bal', value=value).status_code] += 1
    assert statuses == {200: 8 * len(phones)}


def _edit_course(db, course, change):
    """A colleague saves the course; the live session reads it again at its next check."""
    change(course['modules'][0]['steps'])
    course.update(revision=course.get('revision', 1) + 1, updated_at=course.get('updated_at', 0) + 1000)
    db.put('elearning_expeditions/pres-course', course)
    for entry in elearning_live._LIVE_CACHE.values():
        if entry.get('course'):
            entry['course']['checked'] = 0


def _presenter(client, code, **query):
    return client.get(f'/api/elearning/live-sessions/{code}/presenter-state', headers=_auth(), query_string=query).json


def test_the_room_stays_on_its_step_when_a_colleague_moves_slides_without_any_beamer_open(live_env):
    client, db = live_env
    course = _seed_presentation_course(db, collect=True)
    code = _start(client, slide=1)
    sid = 'sess_anchor_phone1'
    version = client.get(f'/api/elearning/public/live/{code}?sid={sid}').json['collectionVersion']
    # The second step moves in front of the one the room is on; no screen of the presenter corrects anything.
    _edit_course(db, course, lambda steps: steps.insert(0, steps.pop(1)))

    phone = client.get(f'/api/elearning/public/live/{code}?sid={sid}').json
    assert phone['currentSlide']['stepId'] == 'stp_1' and phone['slideIndex'] == 2
    assert _answer(client, code, sid, block='blk_bal', value={'f_load': 2}).status_code == 400
    assert _answer(client, code, sid, consent=True, collectionVersion=version).status_code == 200
    [row] = _responses(db)
    assert row['answers'] == {'blk_mf': 'myth'} and row['visitedStepIds'] == ['stp_1']
    state = _presenter(client, code)
    assert state['session']['currentSlideIndex'] == 2 and state['session']['currentStepId'] == 'stp_1'
    assert state['aggregates']['blk_mf']['counts'] == {'myth': 1}
    # The next change of the presenter starts from there, and stores the new number with its step.
    assert _patch(client, code, resultsVisible=True).json['session']['currentSlideIndex'] == 2
    stored = db.get(f'elearning_live_sessions/{code}')
    assert (stored['currentSlideIndex'], stored['currentStepId'], stored['currentStepAt']) == (2, 'stp_1', 2)
    # So a later edit still finds the room's step.
    _edit_course(db, course, lambda steps: steps.insert(0, steps.pop(2)))
    assert _presenter(client, code)['session']['currentSlideIndex'] == 3


def test_a_moved_slide_keeps_its_part_its_pages_and_its_switches(live_env):
    client, db = live_env
    course = _seed_presentation_course(db)
    code = _start(client, slide=1)
    _patch(client, code, slideParts={'slide': 1, 'count': 2, 'starts': ['blk_mf', 'blk_ref']}, slidePart=1, resultsVisible=True,
           votingLocked=True, cardPages={'slide': 1, 'part': 1, 'starts': [0, 4]})
    _patch(client, code, cardPage=1, cardPageOf={'slide': 1, 'part': 1})
    _edit_course(db, course, lambda steps: steps.insert(0, {**steps[2], 'id': 'stp_new', 'title': {'nl': 'Nieuw'}, 'blocks': []}))

    session = _presenter(client, code)['session']
    assert session['currentSlideIndex'] == 2 and session['slidePart'] == 1 and session['cardPage'] == 1
    assert session['slideParts'] == {'slide': 2, 'count': 2, 'starts': ['blk_mf', 'blk_ref']}
    assert session['cardPages'] == {'slide': 2, 'part': 1, 'starts': [0, 4]}
    assert session['resultsVisible'] is True and session['votingLocked'] is True
    # Turning a page of the moved slide still works with its new number.
    assert _patch(client, code, cardPage=0, cardPageOf={'slide': 2, 'part': 1}).json['session']['cardPage'] == 0


def test_a_presenter_screen_with_older_slides_reaches_the_slide_it_chose(live_env):
    client, db = live_env
    course = _seed_presentation_course(db)
    code = _start(client, slide=1)
    # The slide before the one shown is removed; a screen that has not heard yet presses Next from its old numbers.
    _edit_course(db, course, lambda steps: steps.insert(0, {**steps[2], 'id': 'stp_new', 'title': {'nl': 'Nieuw'}, 'blocks': []}))
    moved = _patch(client, code, currentSlideIndex=2, currentStepId='stp_2').json['session']
    assert moved['currentSlideIndex'] == 3 and moved['currentStepId'] == 'stp_2'
    # A step that is gone falls back to the number.
    assert _patch(client, code, currentSlideIndex=1, currentStepId='stp_gone').json['session']['currentStepId'] == 'stp_new'


@pytest.mark.parametrize('removed, index, step', [('stp_3', 2, 'stp_2'), ('stp_2', 2, 'stp_3')])
def test_a_removed_slide_gives_the_room_the_slide_that_took_its_place_from_its_start(live_env, removed, index, step):
    client, db = live_env
    course = _seed_presentation_course(db)
    current = int(removed[-1])
    code = _start(client, slide=current)
    _patch(client, code, votingLocked=True, resultsVisible=True, slidePart=1)
    _edit_course(db, course, lambda steps: steps.remove(next(item for item in steps if item['id'] == removed)))

    session = _presenter(client, code)['session']
    assert (session['currentSlideIndex'], session['currentStepId']) == (index, step)
    assert session['votingLocked'] is False and session['resultsVisible'] is False and session['slidePart'] == 0
    phone = client.get(f'/api/elearning/public/live/{code}?sid=sess_removed_ph1').json
    assert phone['slideIndex'] == index and phone['currentSlide']['stepId'] == step and phone['totalSlides'] == 2


def test_a_presenter_screen_gets_the_slides_of_its_own_session_when_it_asks(live_env):
    client, db = live_env
    _seed_presentation_course(db)
    first = _start(client, slide=1)
    newest = _start(client, slide=2, force_new=True)
    plain = client.get(f'/api/elearning/live-sessions/{first}/presenter-state', headers=_auth())
    assert 'slides' not in plain.json
    full = client.get(f'/api/elearning/live-sessions/{first}/presenter-state?slides=1', headers={**_auth(), 'If-None-Match': plain.headers['ETag']})
    assert full.status_code == 200 and full.json['session']['code'] == first != newest
    assert [slide['stepId'] for slide in full.json['slides']] == ['stp_1', 'stp_2', 'stp_3']
    assert full.json['expedition']['id'] == 'pres-course' and full.json['courseVersion'] == plain.json['courseVersion']


def test_an_answer_whose_results_write_fails_is_taken_off_the_screen_again(live_env, monkeypatch):
    client, db = live_env
    _seed_presentation_course(db, collect=True)
    code = _start(client)
    sid = 'sess_write_fails1'
    version = client.get(f'/api/elearning/public/live/{code}?sid={sid}').json['collectionVersion']
    assert _answer(client, code, sid, value='myth', consent=True, collectionVersion=version).status_code == 200

    def unavailable(*_args, **_kwargs):
        raise RuntimeError('database unavailable')

    monkeypatch.setattr(elearning_live, '_save_to_results', unavailable)
    assert _answer(client, code, sid, value='fact', consent=True, collectionVersion=version).status_code >= 500
    # The phone hears that the new answer did not arrive, and the screen keeps counting the earlier one.
    state = _presenter(client, code)
    assert state['aggregates']['blk_mf']['counts'] == {'myth': 1}
    assert client.get(f'/api/elearning/public/live/{code}?sid={sid}').json['myAnswers'] == {'blk_mf': 'myth'}
    first_time = 'sess_write_fails2'
    assert _answer(client, code, first_time, value='fact', consent=True, collectionVersion=version).status_code >= 500
    assert _presenter(client, code)['answeredCount'] == 1


def test_a_step_shown_twice_keeps_the_room_on_the_copy_it_is_on(live_env):
    client, db = live_env
    course = _seed_presentation_course(db)
    steps = course['modules'][0]['steps']
    # An older course shows its first step again at the end: slides stp_1, stp_2, stp_3, stp_9, stp_1.
    steps.append({**steps[2], 'id': 'stp_9', 'title': {'nl': 'Tussendoor'}, 'blocks': []})
    steps.append(json.loads(json.dumps(steps[0])))
    db.put('elearning_expeditions/pres-course', course)
    code = _start(client, slide=4)
    assert _patch(client, code, currentSlideIndex=5, currentStepId='stp_1').json['session']['currentSlideIndex'] == 5
    assert _presenter(client, code)['session']['currentSlideIndex'] == 5
    assert client.get(f'/api/elearning/public/live/{code}?sid=sess_twice_ph1').json['slideIndex'] == 5
    # A screen that sends only the number gets that copy as well.
    _patch(client, code, currentSlideIndex=4)
    assert _patch(client, code, currentSlideIndex=5).json['session']['currentSlideIndex'] == 5
    assert _presenter(client, code)['session']['currentSlideIndex'] == 5
    # A slide added in front moves the room to the copy closest to where it was.
    _edit_course(db, course, lambda steps: steps.insert(0, {**steps[2], 'id': 'stp_new', 'title': {'nl': 'Nieuw'}, 'blocks': []}))
    assert _presenter(client, code)['session']['currentSlideIndex'] == 6


def test_a_slide_change_made_by_a_server_of_an_earlier_version_is_kept(live_env):
    client, db = live_env
    _seed_presentation_course(db)
    code = _start(client, slide=1)
    path = f'elearning_live_sessions/{code}'
    assert (db.get(path)['currentStepId'], db.get(path)['currentStepAt']) == ('stp_1', 1)
    # During a deploy the previous version moves the room on, and does not know about steps.
    db.update_fields(path, {'currentSlideIndex': 2, 'stateVersion': db.get(path)['stateVersion'] + 1})
    session = _patch(client, code, resultsVisible=True).json['session']
    assert (session['currentSlideIndex'], session['currentStepId'], session['currentStepAt']) == (2, 'stp_2', 2)
    elearning_live.reset_memory()
    db.update_fields(path, {'currentSlideIndex': 3})
    assert _presenter(client, code)['session']['currentSlideIndex'] == 3
    assert client.get(f'/api/elearning/public/live/{code}?sid=sess_deploy_ph1').json['currentSlide']['stepId'] == 'stp_3'
