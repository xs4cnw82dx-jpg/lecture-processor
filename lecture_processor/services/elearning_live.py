"""Live interactive presentation sessions for xPED Academy.

Connected phones and the answers shown on screen live in this process, so the
Academy runs as one worker on one instance (see docs/XPED_ACADEMY.md). Answers
are written to the course results only when the course collects responses and
the participant joined after being told so.
"""
from __future__ import annotations

from datetime import datetime, timezone
import hashlib
import re
import secrets
import threading
import time

from flask import jsonify, make_response, request

from lecture_processor.domains.elearning import model, reporting
from lecture_processor.domains.rate_limit import limiter
from lecture_processor.services import elearning_service as studio

_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
_CODE_RE = re.compile(r'^[A-Z2-9]{6}$')
LIVE_COLLECTION = 'elearning_live_sessions'
_PARTICIPANT_TTL_SECONDS = 45.0
MAX_PARTICIPANTS = 300
MAX_CACHED_SESSIONS = 200
_COURSE_REFRESH_SECONDS = 20.0
_IDLE_EVICT_SECONDS = 6 * 3600.0
_ENDED_EVICT_SECONDS = 15 * 60.0
_SWEEP_INTERVAL_SECONDS = 30.0
PHONE_ANSWERS_PER_MINUTE = 90
_POLL_TYPES = ('mcq', 'myth_fact', 'scale', 'wordcloud', 'ranking', 'balance_scale')
_INTERACTIVE_TYPES = _POLL_TYPES + ('reflection', 'mini_plan')

_LIVE_LOCK = threading.RLock()
_LIVE_CACHE: dict[str, dict] = {}
_LAST_SWEEP = [0.0]


def _now() -> float:
    return time.time()


def _normalize_code(raw: str) -> str:
    cleaned = re.sub(r'[^A-Za-z0-9]', '', str(raw or '')).upper()
    if not _CODE_RE.fullmatch(cleaned):
        raise model.ElearningError('Enter a valid 6-character session code.', 400)
    return cleaned


def participant_key(code: str, sid: str) -> str:
    """A per-session participant id that cannot be turned back into the phone's own id."""
    digest = hashlib.sha256(f'{code}:{sid}'.encode()).hexdigest()[:20]
    return f'live-{code.lower()}-{digest}'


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
            interactive_blocks = [b for b in (step.get('blocks') or []) if b.get('type') in _INTERACTIVE_TYPES]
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


def _new_entry(session: dict, *, hydrated: bool) -> dict:
    return {
        'session': session,
        'participants': {},
        'nextNum': 1,
        'answers': {},
        'hydrated': hydrated,
        'course': None,
        'touched': _now(),
    }


def _sweep(now_ts: float) -> None:
    """Drop sessions nobody has used for a while. The caller holds _LIVE_LOCK."""
    if now_ts - _LAST_SWEEP[0] < _SWEEP_INTERVAL_SECONDS and len(_LIVE_CACHE) <= MAX_CACHED_SESSIONS:
        return
    _LAST_SWEEP[0] = now_ts
    for code, entry in list(_LIVE_CACHE.items()):
        idle = now_ts - entry['touched']
        if idle > _IDLE_EVICT_SECONDS or (entry['session'].get('status') == 'ended' and idle > _ENDED_EVICT_SECONDS):
            _LIVE_CACHE.pop(code, None)
    if len(_LIVE_CACHE) > MAX_CACHED_SESSIONS:
        oldest = sorted(_LIVE_CACHE, key=lambda code: _LIVE_CACHE[code]['touched'])
        for code in oldest[:len(_LIVE_CACHE) - MAX_CACHED_SESSIONS]:
            _LIVE_CACHE.pop(code, None)


def _load_session(db, code: str) -> tuple[dict, dict]:
    """Return (session_doc, runtime_entry) from this process or Firestore."""
    now_ts = _now()
    with _LIVE_LOCK:
        _sweep(now_ts)
        entry = _LIVE_CACHE.get(code)
        if entry is not None:
            entry['touched'] = now_ts
            return entry['session'], entry
    doc = db.get(f'{LIVE_COLLECTION}/{code}')
    if not doc:
        raise model.ElearningError('This live session was not found.', 404)
    with _LIVE_LOCK:
        entry = _LIVE_CACHE.get(code)
        if entry is None:
            entry = _new_entry(doc, hydrated=False)
            _LIVE_CACHE[code] = entry
        entry['touched'] = now_ts
        return entry['session'], entry


def _forget(code: str) -> None:
    with _LIVE_LOCK:
        _LIVE_CACHE.pop(code, None)


def _course(db, entry: dict, exp: dict | None = None) -> dict:
    """Return the session's course and public slides, reading Firestore at most every 20 seconds."""
    now_ts = _now()
    if exp is None:
        with _LIVE_LOCK:
            cached = entry.get('course')
            if cached and now_ts - cached['checked'] < _COURSE_REFRESH_SECONDS:
                return cached
        exp = db.get(studio._exp_path(entry['session']['expedition_id']))
    if not exp or exp.get('deleted') or exp.get('copying'):
        _forget(entry['session']['code'])
        raise model.ElearningError('This expedition is no longer available.', 404)
    slides = _flatten_slides(exp, include_notes=False)
    stamp = (exp.get('revision'), exp.get('updated_at'), (exp.get('share') or {}).get('collectionVersion'))
    with _LIVE_LOCK:
        previous = entry.get('course')
        version = 1 if not previous else previous['version'] + (previous['stamp'] != stamp)
        cached = {'exp': exp, 'slides': slides, 'stamp': stamp, 'version': version, 'checked': now_ts}
        entry['course'] = cached
    if not entry.get('hydrated'):
        _hydrate_answers(db, exp, entry)
    return cached


def _hydrate_answers(db, exp: dict, entry: dict) -> None:
    """After a restart, restore the answers this session already saved to the course results."""
    code = entry['session']['code']
    scope_field, scope_val = reporting.response_scope(exp)
    answers: dict[str, dict[str, object]] = {}
    for row in db.list('elearning_responses', 'liveSessionCode', code, limit=None):
        key = str(row.get('session_id') or '')
        if not key or row.get(scope_field) != scope_val:
            continue
        for bid, val in (row.get('answers') or {}).items():
            answers.setdefault(bid, {})[key] = val
    with _LIVE_LOCK:
        for bid, by_key in answers.items():
            merged = entry['answers'].setdefault(bid, {})
            for key, val in by_key.items():
                merged.setdefault(key, val)
        entry['hydrated'] = True


def _active_participants(entry: dict) -> list[dict]:
    cutoff = _now() - _PARTICIPANT_TTL_SECONDS
    with _LIVE_LOCK:
        stale = [key for key, meta in entry['participants'].items() if meta['last_seen'] < cutoff]
        for key in stale:
            entry['participants'].pop(key, None)
        return sorted(
            [{'id': key, 'num': meta['num']} for key, meta in entry['participants'].items()],
            key=lambda p: p['num'],
        )


def _touch_participant(entry: dict, key: str) -> dict | None:
    """Count a phone as connected. Returns None once the session is full or not running."""
    if not key or entry['session'].get('status') not in ('lobby', 'active'):
        return None
    now_ts = _now()
    with _LIVE_LOCK:
        meta = entry['participants'].get(key)
        if meta is None:
            if len(entry['participants']) >= MAX_PARTICIPANTS:
                _active_participants(entry)
                if len(entry['participants']) >= MAX_PARTICIPANTS:
                    return None
            meta = {'num': entry['nextNum'], 'last_seen': now_ts}
            entry['nextNum'] += 1
            entry['participants'][key] = meta
        else:
            meta['last_seen'] = now_ts
        return meta


def _stores_answers(exp: dict) -> bool:
    return model.response_collection_options(exp.get('share') or {})['collectResponses']


def _compute_slide_aggregates(slide: dict | None, entry: dict, session: dict) -> tuple[int, dict, object]:
    """Return (answered_count, aggregates_by_block, spotlight_answer)."""
    if not slide:
        return 0, {}, None
    hidden_reflections = set(session.get('hiddenReflections') or [])
    spotlight_key = str(session.get('spotlightSessionId') or '')
    aggregates = {}
    answered: set[str] = set()
    spotlight_answer = None

    with _LIVE_LOCK:
        answers_snapshot = {bid: dict(by_key) for bid, by_key in entry['answers'].items()}

    for blk in slide.get('blocks') or []:
        btype = blk.get('type')
        bid = blk.get('id')
        by_key = answers_snapshot.get(bid, {})
        if not btype or not bid:
            continue
        if btype in _POLL_TYPES:
            answered.update(by_key.keys())
            agg = studio._aggregate_block(blk, list(by_key.values()))
            if btype == 'balance_scale' and spotlight_key and spotlight_key in by_key:
                spotlight_answer = {'blockId': bid, 'value': by_key[spotlight_key]}
            aggregates[bid] = agg
        elif btype == 'reflection':
            answered.update(by_key.keys())
            cards = []
            for key, val in by_key.items():
                text = str(val or '').strip()
                if not text:
                    continue
                cards.append({
                    'id': f'{bid}:{key}',
                    'text': text,
                    'hidden': f'{bid}:{key}' in hidden_reflections,
                })
            aggregates[bid] = {'type': 'reflection', 'count': len(cards), 'items': cards}
        elif btype == 'mini_plan':
            answered.update(by_key.keys())
            counts: dict[str, int] = {}
            custom_goals: list[str] = []
            for val in by_key.values():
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
                'count': len(by_key),
                'counts': counts,
                'customGoals': custom_goals[-20:],
            }
    return len(answered), aggregates, spotlight_answer


def _presenter_course(exp: dict) -> dict:
    return {
        'id': exp['id'],
        'title': exp.get('title', ''),
        'defaultLanguage': exp.get('defaultLanguage', 'nl'),
        'enabledLanguages': exp.get('enabledLanguages', ['nl']),
        'startPage': exp.get('startPage') or {},
        'theme': exp.get('theme') or {'preset': 'xped-warm-sand'},
        'deliveryMode': exp.get('deliveryMode', 'elearning'),
        'storesAnswers': _stores_answers(exp),
    }


def create_or_resume_live_session(runtime, expedition_id: str):
    """POST /api/elearning/expeditions/<id>/live-sessions (owner/edit only)."""
    db, exp, _role, who, _ = studio.access(runtime, expedition_id, required='edit')
    body = studio.payload() if request.data else {}
    force_new = bool(body.get('forceNew'))
    requested_cohort = str(body.get('cohort') or '').strip()

    # Reuse this presenter's running session for the course unless a new one is requested.
    if not force_new:
        existing_sessions = db.list(LIVE_COLLECTION, 'expedition_id', expedition_id, limit=20)
        active = [
            s for s in existing_sessions
            if s.get('status') in ('lobby', 'active') and s.get('ownerUid') == who['id']
        ]
        active.sort(key=lambda s: float(s.get('updatedAt') or 0), reverse=True)
        if active:
            session_doc, entry = _load_session(db, active[0]['code'])
            _course(db, entry, exp)
            return jsonify(session=session_doc, slides=_flatten_slides(exp, include_notes=True),
                           expedition=_presenter_course(exp))

    code = ''
    for _ in range(12):
        candidate = ''.join(secrets.choice(_CODE_ALPHABET) for _ in range(6))
        if not db.get(f'{LIVE_COLLECTION}/{candidate}'):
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
        'expedition_id': expedition_id,
        'ownerUid': who['id'],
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
    db.put(f'{LIVE_COLLECTION}/{code}', session_doc)
    entry = _new_entry(session_doc, hydrated=True)
    with _LIVE_LOCK:
        _LIVE_CACHE[code] = entry
    _course(db, entry, exp)
    return jsonify(session=session_doc, slides=_flatten_slides(exp, include_notes=True),
                   expedition=_presenter_course(exp)), 201


def update_live_session(runtime, raw_code: str):
    """PATCH /api/elearning/live-sessions/<code> (owner/edit only)."""
    code = _normalize_code(raw_code)
    db = studio._store(runtime)
    session_doc, entry = _load_session(db, code)
    _, exp, _, _, _ = studio.access(runtime, session_doc['expedition_id'], required='edit')
    _course(db, entry, exp)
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
        if spot and spot not in {p['id'] for p in _active_participants(entry)}:
            raise model.ElearningError('This participant is no longer connected.', 409)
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

    with _LIVE_LOCK:
        # Answers bump the version in this process too; never step back from it.
        updated['stateVersion'] = int(entry['session'].get('stateVersion') or 1) + 1
    updated['updatedAt'] = _now()
    db.put(f'{LIVE_COLLECTION}/{code}', updated)
    with _LIVE_LOCK:
        updated['stateVersion'] = max(updated['stateVersion'], int(entry['session'].get('stateVersion') or 1) + 1)
        entry['session'] = updated
    return _build_presenter_response(exp, updated, entry, slides)


def _build_presenter_response(exp: dict, session_doc: dict, entry: dict, slides: list[dict]):
    participants = _active_participants(entry)
    slide_idx = int(session_doc.get('currentSlideIndex') or 0)
    current_slide = slides[slide_idx - 1] if 1 <= slide_idx <= len(slides) else None
    answered_count, aggregates, spotlight_answer = _compute_slide_aggregates(current_slide, entry, session_doc)

    spotlight_key = str(session_doc.get('spotlightSessionId') or '')
    spotlight_num = next((p['num'] for p in participants if p['id'] == spotlight_key), None)
    stores = _stores_answers(exp)

    etag = f'"{session_doc["stateVersion"]}-{len(participants)}-{answered_count}-{int(stores)}"'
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
        storesAnswers=stores,
    ))
    resp.headers['ETag'] = etag
    resp.headers['Cache-Control'] = 'no-store'
    return resp


def get_presenter_state(runtime, raw_code: str):
    """GET /api/elearning/live-sessions/<code>/presenter-state (owner/edit only)."""
    code = _normalize_code(raw_code)
    db = studio._store(runtime)
    session_doc, entry = _load_session(db, code)
    _, exp, _, _, _ = studio.access(runtime, session_doc['expedition_id'], required='edit')
    _course(db, entry, exp)
    with _LIVE_LOCK:
        session_doc = entry['session']
    return _build_presenter_response(exp, session_doc, entry, _flatten_slides(exp, include_notes=True))


def _current_slide(session_doc: dict, slides: list[dict]) -> dict | None:
    slide_idx = int(session_doc.get('currentSlideIndex') or 0)
    return slides[slide_idx - 1] if 1 <= slide_idx <= len(slides) else None


def public_get_live_state(runtime, raw_code: str):
    """GET /api/elearning/public/live/<code>: what a participant's phone shows. Polled with ETags."""
    code = _normalize_code(raw_code)
    db = studio._store(runtime)
    session_doc, entry = _load_session(db, code)
    sid = str(request.args.get('sid') or '').strip()
    key = participant_key(code, sid) if model.valid_session_id(sid) else ''
    participant_meta = _touch_participant(entry, key)
    course = _course(db, entry)
    with _LIVE_LOCK:
        session_doc = entry['session']
    exp = course['exp']
    stores = _stores_answers(exp)

    spotlight_key = str(session_doc.get('spotlightSessionId') or '')
    is_spotlight_host = bool(spotlight_key and key and spotlight_key == key)
    spotlight_active = bool(spotlight_key)

    etag = (f'"{session_doc["stateVersion"]}-{course["version"]}-{int(is_spotlight_host)}'
            f'-{int(spotlight_active)}-{int(stores)}"')
    if request.headers.get('If-None-Match') == etag:
        resp = make_response('', 304)
        resp.headers['ETag'] = etag
        resp.headers['Cache-Control'] = 'no-store'
        return resp

    current_slide = _current_slide(session_doc, course['slides'])
    my_answers = {}
    if key and current_slide:
        with _LIVE_LOCK:
            for blk in current_slide.get('blocks') or []:
                bid = blk.get('id')
                if key in entry['answers'].get(bid, {}):
                    my_answers[bid] = entry['answers'][bid][key]

    resp = make_response(jsonify(
        code=code,
        status=session_doc.get('status', 'lobby'),
        title=exp.get('title', ''),
        defaultLanguage=exp.get('defaultLanguage', 'nl'),
        startPage=exp.get('startPage') or {},
        slideIndex=int(session_doc.get('currentSlideIndex') or 0),
        totalSlides=len(course['slides']),
        currentSlide=current_slide,
        votingLocked=bool(session_doc.get('votingLocked')),
        resultsVisible=bool(session_doc.get('resultsVisible')),
        revealCorrect=bool(session_doc.get('revealCorrect')),
        spotlightActive=spotlight_active,
        isSpotlightHost=is_spotlight_host,
        participantNum=participant_meta['num'] if participant_meta else None,
        myAnswers=my_answers,
        storesAnswers=stores,
        collectionVersion=model.response_collection_options(exp.get('share') or {})['collectionVersion'] if stores else '',
    ))
    resp.headers['ETag'] = etag
    resp.headers['Cache-Control'] = 'no-store'
    return resp


def _save_to_results(db, exp_id: str, code: str, key: str, cohort: str, step_id: str,
                     block_id: str, value, consent_version: str) -> bool:
    """Add one answer to the course results if the course still collects under the version the phone saw."""
    ts = studio.now()

    def save(tx):
        course = tx.get(studio._exp_path(exp_id))
        if not course or course.get('deleted') or course.get('copying'):
            raise model.ElearningError('This expedition is no longer available.', 404)
        options = model.response_collection_options(course.get('share') or {})
        if not options['collectResponses'] or options['collectionVersion'] != consent_version:
            return False
        field, scope = reporting.response_scope(course)
        doc_id = f'{scope}__{key}'
        path = 'elearning_responses/' + doc_id
        old = tx.get(path) or {}
        answers = dict(old.get('answers') or {})
        answers[block_id] = value
        visited = list(old.get('visitedStepIds') or [])
        if step_id not in visited:
            visited.append(step_id)
        tx.put(path, {'id': doc_id, 'expedition_id': exp_id, field: scope, 'session_id': key,
                      'cohort': cohort, 'language': course.get('defaultLanguage', 'nl'),
                      'answers': answers, 'peerAnswers': {}, 'consentVersion': consent_version,
                      'consented_at': old.get('consented_at', ts), 'visitedStepIds': visited,
                      'completed': False, 'pilotFeedback': None, 'stepComments': [],
                      'liveSessionCode': code, 'started_at': old.get('started_at', ts), 'updated_at': ts})
        return True

    return bool(db.atomic(save))


def public_submit_live_answer(runtime, raw_code: str):
    """POST /api/elearning/public/live/<code>/answer: one participant's answer to the current slide."""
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
    key = participant_key(code, sid)
    allowed, retry = limiter.check_rate_limit(
        key='elearning:live-phone:' + key, limit=PHONE_ANSWERS_PER_MINUTE, window_seconds=60,
        runtime=runtime, local_only=True,
    )
    if not allowed:
        return jsonify(error='Please wait a moment before trying again.'), 429, {'Retry-After': str(retry)}

    spotlight_key = str(session_doc.get('spotlightSessionId') or '')
    if spotlight_key and key != spotlight_key:
        raise model.ElearningError('Another participant is currently presenting on the screen.', 409)
    if _touch_participant(entry, key) is None:
        raise model.ElearningError('This live session is full.', 409)

    course = _course(db, entry)
    current_slide = _current_slide(session_doc, course['slides'])
    if not current_slide:
        raise model.ElearningError('There is no active question on this slide.', 409)

    block_id = model.identifier(body.get('blockId'), 'block id')
    target_block = next((b for b in (current_slide.get('blocks') or []) if b.get('id') == block_id), None)
    if not target_block or target_block.get('type') not in _INTERACTIVE_TYPES:
        raise model.ElearningError('This question is not on the current slide.', 400)

    clean_value = studio._learner_answer(target_block, body.get('value'))
    if clean_value is None:
        raise model.ElearningError('Choose or enter a valid answer.', 400)

    stored = False
    consent_version = str(body.get('collectionVersion') or '')
    if body.get('consent') is True and consent_version and _stores_answers(course['exp']):
        stored = _save_to_results(db, course['exp']['id'], code, key, session_doc['cohort'],
                                  current_slide['stepId'], block_id, clean_value, consent_version)

    with _LIVE_LOCK:
        entry['answers'].setdefault(block_id, {})[key] = clean_value
        entry['session'] = {
            **entry['session'],
            'stateVersion': int(entry['session'].get('stateVersion') or 1) + 1,
            'updatedAt': _now(),
        }

    return jsonify(ok=True, blockId=block_id, value=clean_value, stored=stored)
