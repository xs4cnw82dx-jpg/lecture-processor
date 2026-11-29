"""Live interactive presentation sessions (Mentimeter-style) for xPED Academy."""
from __future__ import annotations

from datetime import datetime, timezone
import re
import secrets
import threading
import time

from flask import jsonify, make_response, request

from lecture_processor.domains.elearning import model, reporting
from lecture_processor.services import elearning_service as studio

_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
_CODE_RE = re.compile(r'^[A-Z2-9]{6}$')
_LIVE_COLLECTION = 'elearning_live_sessions'
_PARTICIPANT_TTL_SECONDS = 45.0

_LIVE_LOCK = threading.RLock()
_LIVE_CACHE: dict[str, dict] = {}


def _now() -> float:
    return time.time()


def _normalize_code(raw: str) -> str:
    cleaned = re.sub(r'[^A-Za-z0-9]', '', str(raw or '')).upper()
    if not _CODE_RE.fullmatch(cleaned):
        raise model.ElearningError('Enter a valid 6-character session code.', 400)
    return cleaned


def _flatten_slides(exp: dict, *, include_notes: bool = False) -> list[dict]:
    """Flatten visible modules/steps into slide objects (index 1..N; 0 is the QR lobby)."""
    slides = []
    public_exp = model.sanitize_public_expedition(exp)
    notes_by_step = {}
    if include_notes:
        for mod in exp.get('modules') or []:
            for step in mod.get('steps') or []:
                notes_by_step[step['id']] = step.get('presenterNotes', '') or step.get('authorNotes', '')

    for mod_idx, mod in enumerate(public_exp.get('modules') or []):
        for step_idx, step in enumerate(mod.get('steps') or []):
            interactive_blocks = [
                b for b in (step.get('blocks') or [])
                if b.get('type') in ('mcq', 'myth_fact', 'scale', 'wordcloud', 'ranking', 'reflection', 'balance_scale', 'mini_plan')
            ]
            item = {
                'slideIndex': len(slides) + 1,
                'moduleId': mod['id'],
                'moduleTitle': mod.get('title') or {},
                'moduleIndex': mod_idx,
                'stepId': step['id'],
                'stepIndex': step_idx,
                'title': step.get('title') or {},
                'domain': step.get('domain') or mod.get('domain') or 'general',
                'slideLayout': step.get('slideLayout') or 'standard',
                'blocks': step.get('blocks') or [],
                'hasInteractive': bool(interactive_blocks),
                'interactiveBlockIds': [b['id'] for b in interactive_blocks],
            }
            if include_notes:
                item['presenterNotes'] = notes_by_step.get(step['id'], '')
            slides.append(item)
    return slides


def _load_session(db, code: str) -> tuple[dict, dict]:
    """Return (session_doc, runtime_entry) from cache or Firestore."""
    with _LIVE_LOCK:
        entry = _LIVE_CACHE.get(code)
        if entry is not None:
            return entry['session'], entry
    doc = db.get(f'{_LIVE_COLLECTION}/{code}')
    if not doc:
        raise model.ElearningError('This live session was not found.', 404)
    with _LIVE_LOCK:
        entry = _LIVE_CACHE.get(code)
        if entry is None:
            entry = {
                'session': doc,
                'participants': {},
                'nextNum': 1,
                'answers': {},
                'hydrated': False,
            }
            _LIVE_CACHE[code] = entry
        return entry['session'], entry


def _hydrate_answers(db, exp: dict, session: dict, entry: dict) -> None:
    if entry.get('hydrated'):
        return
    cohort = session.get('cohort', '')
    scope_field, scope_val = reporting.response_scope(exp)
    rows = db.list('elearning_responses', scope_field, scope_val, limit=None)
    answers: dict[str, dict[str, object]] = {}
    for row in rows:
        if row.get('cohort') != cohort:
            continue
        sid = str(row.get('sessionId') or '')
        if not sid:
            continue
        for bid, val in (row.get('answers') or {}).items():
            answers.setdefault(bid, {})[sid] = val
    with _LIVE_LOCK:
        for bid, sid_map in answers.items():
            merged = entry['answers'].setdefault(bid, {})
            for sid, val in sid_map.items():
                merged.setdefault(sid, val)
        entry['hydrated'] = True


def _active_participants(entry: dict) -> list[dict]:
    cutoff = _now() - _PARTICIPANT_TTL_SECONDS
    with _LIVE_LOCK:
        stale = [sid for sid, meta in entry['participants'].items() if meta['last_seen'] < cutoff]
        for sid in stale:
            entry['participants'].pop(sid, None)
        return sorted(
            [{'id': sid, 'num': meta['num']} for sid, meta in entry['participants'].items()],
            key=lambda p: p['num'],
        )


def _touch_participant(entry: dict, sid: str) -> dict | None:
    if not sid or not model.valid_session_id(sid):
        return None
    now_ts = _now()
    with _LIVE_LOCK:
        meta = entry['participants'].get(sid)
        if meta is None:
            meta = {'num': entry['nextNum'], 'last_seen': now_ts}
            entry['nextNum'] += 1
            entry['participants'][sid] = meta
        else:
            meta['last_seen'] = now_ts
        return meta


def _compute_slide_aggregates(slide: dict | None, entry: dict, session: dict) -> tuple[int, dict, object]:
    """Return (answered_count, aggregates_by_block, spotlight_answer)."""
    if not slide:
        return 0, {}, None
    hidden_reflections = set(session.get('hiddenReflections') or [])
    spotlight_sid = str(session.get('spotlightSessionId') or '')
    aggregates = {}
    answered_sids: set[str] = set()
    spotlight_answer = None

    with _LIVE_LOCK:
        answers_snapshot = {bid: dict(sid_map) for bid, sid_map in entry['answers'].items()}

    for blk in slide.get('blocks') or []:
        btype = blk.get('type')
        bid = blk.get('id')
        sid_map = answers_snapshot.get(bid, {})
        if not btype or not bid:
            continue
        if btype in ('mcq', 'myth_fact', 'scale', 'wordcloud', 'ranking', 'balance_scale'):
            answered_sids.update(sid_map.keys())
            agg = studio._aggregate_block(blk, list(sid_map.values()))
            if btype == 'balance_scale' and spotlight_sid and spotlight_sid in sid_map:
                spotlight_answer = {'blockId': bid, 'value': sid_map[spotlight_sid]}
            aggregates[bid] = agg
        elif btype == 'reflection':
            answered_sids.update(sid_map.keys())
            cards = []
            for sid, val in sid_map.items():
                text = str(val or '').strip()
                if not text:
                    continue
                cards.append({
                    'id': f'{bid}:{sid}',
                    'text': text,
                    'hidden': f'{bid}:{sid}' in hidden_reflections,
                })
            aggregates[bid] = {'type': 'reflection', 'count': len(cards), 'items': cards}
        elif btype == 'mini_plan':
            answered_sids.update(sid_map.keys())
            counts: dict[str, int] = {}
            custom_goals: list[str] = []
            for val in sid_map.values():
                if not isinstance(val, dict):
                    continue
                chosen_ids = val.get('ids') if isinstance(val.get('ids'), list) else val.get('selected') or []
                for gid in chosen_ids:
                    counts[str(gid)] = counts.get(str(gid), 0) + 1
                raw_custom = val.get('custom') if isinstance(val.get('custom'), list) else []
                for cg in raw_custom:
                    txt = str(cg or '').strip()
                    if txt:
                        custom_goals.append(txt)
                legacy_cg = str(val.get('customGoal') or '').strip()
                if legacy_cg:
                    custom_goals.append(legacy_cg)
            aggregates[bid] = {
                'type': 'mini_plan',
                'count': len(sid_map),
                'counts': counts,
                'customGoals': custom_goals[-20:],
            }
    return len(answered_sids), aggregates, spotlight_answer


def create_or_resume_live_session(runtime, expedition_id: str):
    """POST /api/elearning/expeditions/<id>/live-sessions (owner/edit only)."""
    db, exp, _role, who, _ = studio.access(runtime, expedition_id, required='edit')
    body = studio.payload() if request.data else {}
    force_new = bool(body.get('forceNew'))
    requested_cohort = str(body.get('cohort') or '').strip()

    # Reuse an active/lobby session for this expedition if one exists and forceNew is False.
    if not force_new:
        existing_sessions = db.list(_LIVE_COLLECTION, 'expeditionId', expedition_id, limit=20)
        active = [
            s for s in existing_sessions
            if s.get('status') in ('lobby', 'active') and s.get('ownerUid') == who['id']
        ]
        active.sort(key=lambda s: float(s.get('updatedAt') or 0), reverse=True)
        if active:
            session_doc, entry = _load_session(db, active[0]['code'])
            _hydrate_answers(db, exp, session_doc, entry)
            slides = _flatten_slides(exp, include_notes=True)
            return jsonify(
                session=session_doc,
                slides=slides,
                expedition={
                    'id': exp['id'],
                    'title': exp.get('title', ''),
                    'defaultLanguage': exp.get('defaultLanguage', 'nl'),
                    'enabledLanguages': exp.get('enabledLanguages', ['nl']),
                    'startPage': exp.get('startPage') or {},
                    'theme': exp.get('theme') or {'preset': 'xped-warm-sand'},
                    'deliveryMode': exp.get('deliveryMode', 'elearning'),
                },
            )

    # Ensure expedition has a share token so takeaway link and responses work smoothly.
    share = dict(exp.get('share') or {})
    if not share.get('token'):
        share['token'] = 'xped-' + secrets.token_urlsafe(9).replace('_', '-')
        db.update_fields(studio._exp_path(expedition_id), {'share': share})

    # Generate unique 6-character code.
    code = ''
    for _ in range(12):
        candidate = ''.join(secrets.choice(_CODE_ALPHABET) for _ in range(6))
        if not db.get(f'{_LIVE_COLLECTION}/{candidate}'):
            code = candidate
            break
    if not code:
        raise model.ElearningError('Could not generate a live session code. Please try again.', 503)

    day_stamp = datetime.now(timezone.utc).strftime('%Y%m%d')
    if requested_cohort and model._COHORT_SLUG_RE.fullmatch(requested_cohort):
        cohort = requested_cohort
    else:
        cohort = f'live-{day_stamp}-{code.lower()}'

    now_ts = _now()
    session_doc = {
        'code': code,
        'expeditionId': expedition_id,
        'ownerUid': who['id'],
        'shareToken': share['token'],
        'cohort': cohort,
        'status': 'lobby',
        'currentSlideIndex': 0,
        'resultsVisible': False,
        'votingLocked': False,
        'revealCorrect': False,
        'spotlightSessionId': '',
        'hiddenReflections': [],
        'stateVersion': 1,
        'createdAt': now_ts,
        'updatedAt': now_ts,
    }
    db.put(f'{_LIVE_COLLECTION}/{code}', session_doc)
    with _LIVE_LOCK:
        _LIVE_CACHE[code] = {
            'session': session_doc,
            'participants': {},
            'nextNum': 1,
            'answers': {},
            'hydrated': True,
        }

    slides = _flatten_slides(exp, include_notes=True)
    return jsonify(
        session=session_doc,
        slides=slides,
        expedition={
            'id': exp['id'],
            'title': exp.get('title', ''),
            'defaultLanguage': exp.get('defaultLanguage', 'nl'),
            'enabledLanguages': exp.get('enabledLanguages', ['nl']),
            'startPage': exp.get('startPage') or {},
            'theme': exp.get('theme') or {'preset': 'xped-warm-sand'},
            'deliveryMode': exp.get('deliveryMode', 'elearning'),
        },
    ), 201


def update_live_session(runtime, raw_code: str):
    """PATCH /api/elearning/live-sessions/<code> (owner/edit only)."""
    code = _normalize_code(raw_code)
    db = studio._store(runtime)
    session_doc, entry = _load_session(db, code)
    _, exp, _, _, _ = studio.access(runtime, session_doc['expeditionId'], required='edit')
    slides = _flatten_slides(exp, include_notes=True)
    max_slide = len(slides)
    body = studio.payload()

    updated = dict(session_doc)
    if 'status' in body:
        st = str(body['status'] or '').strip()
        if st not in ('lobby', 'active', 'ended'):
            raise model.ElearningError('Choose a valid live session status.', 400)
        updated['status'] = st

    slide_changed = False
    if 'currentSlideIndex' in body:
        try:
            idx = int(body['currentSlideIndex'])
        except (TypeError, ValueError):
            raise model.ElearningError('Choose a valid slide number.', 400) from None
        idx = max(0, min(max_slide, idx))
        if idx != updated.get('currentSlideIndex'):
            slide_changed = True
        updated['currentSlideIndex'] = idx
        if idx > 0 and updated.get('status') == 'lobby':
            updated['status'] = 'active'
        elif idx == 0 and updated.get('status') == 'active' and 'status' not in body:
            updated['status'] = 'lobby'

    if slide_changed:
        updated['resultsVisible'] = bool(body.get('resultsVisible', False))
        updated['votingLocked'] = bool(body.get('votingLocked', False))
        updated['revealCorrect'] = bool(body.get('revealCorrect', False))
        updated['spotlightSessionId'] = ''
    else:
        if 'resultsVisible' in body:
            updated['resultsVisible'] = bool(body['resultsVisible'])
        if 'votingLocked' in body:
            updated['votingLocked'] = bool(body['votingLocked'])
        if 'revealCorrect' in body:
            updated['revealCorrect'] = bool(body['revealCorrect'])

    if body.get('pickRandomSpotlight'):
        active_list = _active_participants(entry)
        if not active_list:
            raise model.ElearningError('No participants are connected right now.', 409)
        chosen = secrets.choice(active_list)
        updated['spotlightSessionId'] = chosen['id']
        updated['resultsVisible'] = True
        updated['votingLocked'] = False
    elif 'spotlightSessionId' in body:
        spot = str(body.get('spotlightSessionId') or '').strip()
        if spot and not model.valid_session_id(spot):
            raise model.ElearningError('Invalid participant id.', 400)
        updated['spotlightSessionId'] = spot
        if spot:
            updated['resultsVisible'] = True
            updated['votingLocked'] = False

    if 'toggleHideReflection' in body:
        rid = str(body['toggleHideReflection'] or '').strip()[:160]
        if rid:
            hidden = list(updated.get('hiddenReflections') or [])
            if rid in hidden:
                hidden.remove(rid)
            else:
                hidden.append(rid)
            updated['hiddenReflections'] = hidden[:200]

    updated['stateVersion'] = int(updated.get('stateVersion') or 1) + 1
    updated['updatedAt'] = _now()
    db.put(f'{_LIVE_COLLECTION}/{code}', updated)
    with _LIVE_LOCK:
        entry['session'] = updated

    return _build_presenter_response(db, exp, updated, entry, slides)


def _build_presenter_response(db, exp: dict, session_doc: dict, entry: dict, slides: list[dict]):
    _hydrate_answers(db, exp, session_doc, entry)
    participants = _active_participants(entry)
    slide_idx = int(session_doc.get('currentSlideIndex') or 0)
    current_slide = slides[slide_idx - 1] if 1 <= slide_idx <= len(slides) else None
    answered_count, aggregates, spotlight_answer = _compute_slide_aggregates(current_slide, entry, session_doc)

    spotlight_sid = str(session_doc.get('spotlightSessionId') or '')
    spotlight_num = next((p['num'] for p in participants if p['id'] == spotlight_sid), None)

    etag = f'"{session_doc["stateVersion"]}-{len(participants)}-{answered_count}"'
    if request.method == 'GET' and request.headers.get('If-None-Match') == etag:
        resp = make_response('', 304)
        resp.headers['ETag'] = etag
        resp.headers['Cache-Control'] = 'no-store'
        return resp

    resp = make_response(jsonify(
        session=session_doc,
        participantCount=len(participants),
        participants=participants,
        spotlightParticipantNum=spotlight_num,
        answeredCount=answered_count,
        aggregates=aggregates,
        spotlightAnswer=spotlight_answer,
    ))
    resp.headers['ETag'] = etag
    resp.headers['Cache-Control'] = 'no-store'
    return resp


def get_presenter_state(runtime, raw_code: str):
    """GET /api/elearning/live-sessions/<code>/presenter-state (owner/edit only)."""
    code = _normalize_code(raw_code)
    db = studio._store(runtime)
    session_doc, entry = _load_session(db, code)
    _, exp, _, _, _ = studio.access(runtime, session_doc['expeditionId'], required='edit')
    slides = _flatten_slides(exp, include_notes=True)
    return _build_presenter_response(db, exp, session_doc, entry, slides)


def public_get_live_state(runtime, raw_code: str):
    """GET /api/elearning/public/live/<code> (public audience phone polling with ETag)."""
    code = _normalize_code(raw_code)
    db = studio._store(runtime)
    session_doc, entry = _load_session(db, code)
    exp = db.get(studio._exp_path(session_doc['expeditionId']))
    if not exp or exp.get('deleted'):
        raise model.ElearningError('This expedition is no longer available.', 404)

    sid = str(request.args.get('sid') or '').strip()
    participant_meta = _touch_participant(entry, sid)

    slides = _flatten_slides(exp, include_notes=False)
    slide_idx = int(session_doc.get('currentSlideIndex') or 0)
    current_slide = slides[slide_idx - 1] if 1 <= slide_idx <= len(slides) else None

    spotlight_sid = str(session_doc.get('spotlightSessionId') or '')
    is_spotlight_host = bool(spotlight_sid and sid and spotlight_sid == sid)
    spotlight_active = bool(spotlight_sid)

    etag = f'"{session_doc["stateVersion"]}-{1 if is_spotlight_host else 0}-{1 if spotlight_active else 0}"'
    if request.headers.get('If-None-Match') == etag:
        resp = make_response('', 304)
        resp.headers['ETag'] = etag
        resp.headers['Cache-Control'] = 'no-store'
        return resp

    aggregates = {}
    if session_doc.get('resultsVisible') and current_slide:
        _hydrate_answers(db, exp, session_doc, entry)
        _, raw_aggs, _ = _compute_slide_aggregates(current_slide, entry, session_doc)
        # Filter out presenter-hidden reflections before sending to audience phones.
        for bid, agg in raw_aggs.items():
            if agg.get('type') == 'reflection':
                visible = [item for item in agg.get('items', []) if not item.get('hidden')]
                aggregates[bid] = {'type': 'reflection', 'count': len(visible), 'items': visible}
            else:
                aggregates[bid] = agg

    my_answers = {}
    if sid and current_slide:
        with _LIVE_LOCK:
            for blk in current_slide.get('blocks') or []:
                bid = blk.get('id')
                if bid in entry['answers'] and sid in entry['answers'][bid]:
                    my_answers[bid] = entry['answers'][bid][sid]

    resp = make_response(jsonify(
        code=code,
        status=session_doc.get('status', 'lobby'),
        title=exp.get('title', ''),
        defaultLanguage=exp.get('defaultLanguage', 'nl'),
        startPage=exp.get('startPage') or {},
        slideIndex=slide_idx,
        totalSlides=len(slides),
        currentSlide=current_slide,
        votingLocked=bool(session_doc.get('votingLocked')),
        resultsVisible=bool(session_doc.get('resultsVisible')),
        revealCorrect=bool(session_doc.get('revealCorrect')),
        spotlightActive=spotlight_active,
        isSpotlightHost=is_spotlight_host,
        participantNum=participant_meta['num'] if participant_meta else None,
        myAnswers=my_answers,
        aggregates=aggregates,
        shareToken=session_doc.get('shareToken', '') if session_doc.get('status') == 'ended' else '',
    ))
    resp.headers['ETag'] = etag
    resp.headers['Cache-Control'] = 'no-store'
    return resp


def public_submit_live_answer(runtime, raw_code: str):
    """POST /api/elearning/public/live/<code>/answer (public audience submission)."""
    code = _normalize_code(raw_code)
    db = studio._store(runtime)
    session_doc, entry = _load_session(db, code)
    if session_doc.get('status') != 'active':
        raise model.ElearningError('Voting is not open right now.', 409)
    if session_doc.get('votingLocked'):
        raise model.ElearningError('Voting is locked for this slide.', 409)

    body = studio.payload()
    sid = str(body.get('sessionId') or '').strip()
    if not model.valid_session_id(sid):
        raise model.ElearningError('Invalid learner session id.', 400)

    spotlight_sid = str(session_doc.get('spotlightSessionId') or '')
    if spotlight_sid and sid != spotlight_sid:
        raise model.ElearningError('Another participant is currently presenting on the screen.', 409)

    _touch_participant(entry, sid)

    exp = db.get(studio._exp_path(session_doc['expeditionId']))
    if not exp or exp.get('deleted'):
        raise model.ElearningError('This expedition is no longer available.', 404)

    slides = _flatten_slides(exp, include_notes=False)
    slide_idx = int(session_doc.get('currentSlideIndex') or 0)
    current_slide = slides[slide_idx - 1] if 1 <= slide_idx <= len(slides) else None
    if not current_slide:
        raise model.ElearningError('There is no active question on this slide.', 409)

    block_id = model.identifier(body.get('blockId'), 'block id')
    target_block = next((b for b in (current_slide.get('blocks') or []) if b.get('id') == block_id), None)
    if not target_block:
        raise model.ElearningError('This question is not on the current slide.', 400)

    clean_value = studio._learner_answer(target_block, body.get('value'))
    if clean_value is None:
        raise model.ElearningError('Choose or enter a valid answer.', 400)

    # Persist into regular elearning_responses using the current response_scope so Results & resets stay aligned.
    exp_id = exp['id']
    cohort = session_doc['cohort']
    scope_field, scope_val = reporting.response_scope(exp)
    resp_path = f'elearning_responses/{scope_val}__{sid}'
    now_ts = _now()
    btype = target_block['type']

    def save(tx):
        existing = tx.get(resp_path) or {
            'expedition_id': exp_id,
            scope_field: scope_val,
            'sessionId': sid,
            'cohort': cohort,
            'liveSessionCode': code,
            'language': exp.get('defaultLanguage', 'nl'),
            'started_at': now_ts,
            'visitedStepIds': [],
            'answers': {},
            'peerAnswers': {},
            'completed': False,
        }
        answers = dict(existing.get('answers') or {})
        answers[block_id] = clean_value
        peer_answers = dict(existing.get('peerAnswers') or {})
        if btype in ('mcq', 'myth_fact', 'scale', 'wordcloud', 'ranking', 'balance_scale'):
            peer_answers[block_id] = {btype: clean_value}
        visited = list(existing.get('visitedStepIds') or [])
        if current_slide['stepId'] not in visited:
            visited.append(current_slide['stepId'])
        existing.update({
            'answers': answers,
            'peerAnswers': peer_answers,
            'visitedStepIds': visited,
            'updated_at': now_ts,
            'liveSessionCode': code,
            'cohort': cohort,
        })
        tx.put(resp_path, existing)

    db.atomic(save)

    # Update live cache & bump stateVersion so presenter screen updates on next 1.5s poll.
    with _LIVE_LOCK:
        entry['answers'].setdefault(block_id, {})[sid] = clean_value
        entry['session'] = {
            **entry['session'],
            'stateVersion': int(entry['session'].get('stateVersion') or 1) + 1,
            'updatedAt': now_ts,
        }

    return jsonify(ok=True, blockId=block_id, value=clean_value)
