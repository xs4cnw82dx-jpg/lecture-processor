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
MAX_PARTICIPANTS = 500
# One network address cannot take the whole room, while a venue network still fits a large audience.
MAX_PARTICIPANTS_PER_ADDRESS = 150
MAX_CACHED_SESSIONS = 200
# A session nobody has steered for this long is over, even if the presenter never ended it.
LIVE_IDLE_LIMIT_SECONDS = 12 * 3600.0
_COURSE_REFRESH_SECONDS = 20.0
_IDLE_EVICT_SECONDS = 6 * 3600.0
_ENDED_EVICT_SECONDS = 15 * 60.0
_SWEEP_INTERVAL_SECONDS = 30.0
PHONE_ANSWERS_PER_MINUTE = 90
_POLL_TYPES = ('mcq', 'image_choice', 'myth_fact', 'scale', 'wordcloud', 'ranking', 'balance_scale', 'profile_form')
_INTERACTIVE_TYPES = _POLL_TYPES + ('reflection', 'mini_plan')
# What a presenter poll or update needs to authorize and to notice a changed course.
_STAMP_FIELDS = ('id', 'revision', 'updated_at', 'share')
_PRESENTER_FIELDS = ('status', 'currentSlideIndex', 'resultsVisible', 'votingLocked', 'revealCorrect',
                     'spotlightSessionId', 'hiddenReflections', 'stateVersion', 'updatedAt', 'cohort', 'slidePart', 'timer')
MAX_TARGET_MINUTES = 720
# A slide shows at most this many parts; a higher number means its last part.
_MAX_SLIDE_PART = 99
_RESULT_COURSE_FIELDS = ['id', 'deleted', 'copying', 'trashedAt', 'share', '_statisticsReset', 'defaultLanguage']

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


def _status(session: dict) -> str:
    status = session.get('status') or 'lobby'
    if status in ('lobby', 'active') and _now() - float(session.get('updatedAt') or 0) > LIVE_IDLE_LIMIT_SECONDS:
        return 'ended'
    return status


def _meeting_id(session: dict) -> str:
    """The name under which the answers of this session stand in the course results."""
    return f"live-{reporting.local_day(session.get('createdAt') or _now()):%Y%m%d}-{session['code'].lower()}"


def _shown_session(session: dict) -> dict:
    return {**session, 'status': _status(session), 'meeting': _meeting_id(session)}


def _stamp(exp: dict) -> tuple:
    options = model.response_collection_options(exp.get('share') or {})
    return exp.get('revision'), exp.get('updated_at'), options['collectResponses'], options['collectionVersion']


def _strip_languages(value, drop: set) -> None:
    if isinstance(value, list):
        for item in value:
            _strip_languages(item, drop)
    elif isinstance(value, dict):
        for key in drop:
            value.pop(key, None)
        for field in value.values():
            _strip_languages(field, drop)


def _audience_course(exp: dict) -> dict:
    """The course as a learner would see it: reviewed languages only, without review flags."""
    try:
        return studio._public_course(exp)
    except model.ElearningError:
        # A course still in progress is presented in its own language only.
        public = model.sanitize_public_expedition(exp)
        keep = public.get('defaultLanguage') or 'nl'
        _strip_languages(public, (set(model.SUPPORTED_LANGUAGES) - {keep}) | {'_review'})
        public['enabledLanguages'] = [keep]
        return public


def _flatten_slides(public_exp: dict, notes_by_step: dict | None = None) -> list[dict]:
    """Flatten visible modules/steps into slide objects (index 1..N; 0 is the QR lobby)."""
    slides = []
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
                **model.slide_options(step),
                'phoneText': step.get('phoneText') or {},
                'blocks': step.get('blocks') or [],
                'hasInteractive': bool(interactive_blocks),
                'interactiveBlockIds': [b['id'] for b in interactive_blocks],
            }
            if notes_by_step is not None:
                item['presenterNotes'] = notes_by_step.get(step['id'], '')
            slides.append(item)
    return slides


def participant_view(runtime, expedition_id: str):
    """GET /api/elearning/expeditions/<id>/participant-view: the saved draft as participants would get it."""
    _, exp, _, _, _ = studio.access(runtime, expedition_id)
    course = _audience_course(exp)
    return jsonify(expedition=course, slides=_flatten_slides(course))


def _presenter_notes(exp: dict) -> dict:
    return {step['id']: step.get('presenterNotes', '') or step.get('authorNotes', '')
            for mod in exp.get('modules') or [] for step in mod.get('steps') or []}


def _new_entry(session: dict, *, hydrated: bool) -> dict:
    return {
        'session': session,
        'participants': {},
        'nextNum': 1,
        'answers': {},
        # Answers change what the presenter shows, never what a phone shows.
        'answerVersion': 0,
        'hydrated': hydrated,
        'course': None,
        'touched': _now(),
        'course_lock': threading.Lock(),
        'update_lock': threading.Lock(),
    }


def _sweep(now_ts: float) -> None:
    """Drop sessions nobody has used for a while. The caller holds _LIVE_LOCK."""
    if now_ts - _LAST_SWEEP[0] < _SWEEP_INTERVAL_SECONDS and len(_LIVE_CACHE) <= MAX_CACHED_SESSIONS:
        return
    _LAST_SWEEP[0] = now_ts
    for code, entry in list(_LIVE_CACHE.items()):
        idle = now_ts - entry['touched']
        if idle > _IDLE_EVICT_SECONDS or (_status(entry['session']) == 'ended' and idle > _ENDED_EVICT_SECONDS):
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


def _fresh(cached: dict | None, now_ts: float, stamp: tuple | None) -> bool:
    return bool(cached and now_ts - cached['checked'] < _COURSE_REFRESH_SECONDS
                and (stamp is None or stamp == cached['stamp']))


def _build_course(db, entry: dict, exp: dict, now_ts: float) -> dict:
    if not exp or exp.get('deleted') or exp.get('copying'):
        _forget(entry['session']['code'])
        raise model.ElearningError('This expedition is no longer available.', 404)
    audience = _audience_course(exp)
    stamp = _stamp(exp)
    with _LIVE_LOCK:
        previous = entry.get('course')
    cached = {
        'exp': exp,
        'audience': audience,
        'slides': _flatten_slides(audience),
        'presenter_slides': _flatten_slides(audience, _presenter_notes(exp)),
        'stores': model.response_collection_options(exp.get('share') or {})['collectResponses'],
        'collectionVersion': model.response_collection_options(exp.get('share') or {})['collectionVersion'],
        'stamp': stamp,
        'version': 1 if not previous else previous['version'] + (previous['stamp'] != stamp),
        'checked': now_ts,
    }
    if not entry.get('hydrated'):
        _hydrate_answers(db, exp, entry)
    with _LIVE_LOCK:
        entry['course'] = cached
    return cached


def _course(db, entry: dict, exp: dict | None = None, *, stamp: tuple | None = None) -> dict:
    """The session's course, re-read at most every 20 seconds, or at once when `stamp` shows a change.

    Only one thread refreshes a session's course at a time; the others keep using the cached copy.
    """
    now_ts = _now()
    with _LIVE_LOCK:
        cached = entry.get('course')
    if exp is None and _fresh(cached, now_ts, stamp):
        return cached
    lock = entry['course_lock']
    if not lock.acquire(blocking=cached is None):
        return cached
    try:
        with _LIVE_LOCK:
            cached = entry.get('course')
        if exp is None and _fresh(cached, now_ts, stamp):
            return cached
        if exp is None:
            exp = db.get(studio._exp_path(entry['session']['expedition_id']))
        return _build_course(db, entry, exp, now_ts)
    finally:
        lock.release()


def _hydrate_answers(db, exp: dict, entry: dict) -> None:
    """After a restart, restore the answers this session already saved to the course results."""
    code = entry['session']['code']
    scope_field, scope_val = reporting.response_scope(exp)
    rows = db.list('elearning_responses', 'liveSessionCode', code, limit=None,
                   fields=['session_id', 'liveParticipant', 'answers', 'updated_at', scope_field])
    answers: dict[str, dict[str, object]] = {}
    for row in sorted(rows, key=lambda r: float(r.get('updated_at') or 0)):
        key = str(row.get('liveParticipant') or row.get('session_id') or '')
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


def _prune(entry: dict) -> None:
    """Forget phones that stopped polling. The caller holds _LIVE_LOCK."""
    cutoff = _now() - _PARTICIPANT_TTL_SECONDS
    for key in [key for key, meta in entry['participants'].items() if meta['last_seen'] < cutoff]:
        entry['participants'].pop(key, None)


def _active_participants(entry: dict) -> list[dict]:
    with _LIVE_LOCK:
        _prune(entry)
        return sorted(
            [{'id': key, 'num': meta['num']} for key, meta in entry['participants'].items()],
            key=lambda p: p['num'],
        )


def _touch_participant(entry: dict, key: str, address: str = '') -> dict | None:
    """Count a phone as connected. Returns None once the session or the phone's network is full."""
    if not key or _status(entry['session']) not in ('lobby', 'active'):
        return None
    now_ts = _now()
    with _LIVE_LOCK:
        meta = entry['participants'].get(key)
        if meta is None:
            _prune(entry)
            if len(entry['participants']) >= MAX_PARTICIPANTS:
                return None
            if address and sum(1 for other in entry['participants'].values()
                               if other.get('address') == address) >= MAX_PARTICIPANTS_PER_ADDRESS:
                return None
            meta = {'num': entry['nextNum'], 'last_seen': now_ts, 'address': address}
            entry['nextNum'] += 1
            entry['participants'][key] = meta
        else:
            meta['last_seen'] = now_ts
        return meta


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
        answers_snapshot = {blk.get('id'): dict(entry['answers'].get(blk.get('id'), {}))
                            for blk in slide.get('blocks') or []}
        # A check-up shows what the same room answered at the start.
        first_answers = {blk['id']: list(entry['answers'].get(blk['data']['checkupOf'], {}).values())
                         for blk in slide.get('blocks') or []
                         if blk.get('type') == 'image_choice' and (blk.get('data') or {}).get('checkupOf')}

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
            if first_answers.get(bid):
                agg['baseline'] = studio._aggregate_block(blk, first_answers[bid])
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


def _presenter_course(exp: dict, course: dict) -> dict:
    audience = course['audience']
    return {
        'id': exp['id'],
        'title': exp.get('title', ''),
        'defaultLanguage': audience.get('defaultLanguage', exp.get('defaultLanguage', 'nl')),
        'enabledLanguages': audience.get('enabledLanguages', ['nl']),
        'startPage': audience.get('startPage') or {},
        'theme': exp.get('theme') or {'preset': 'xped-warm-sand'},
        'deliveryMode': exp.get('deliveryMode', 'elearning'),
        'storesAnswers': course['stores'],
        'groups': [{'slug': group['slug'], 'name': group['name']}
                   for group in model.normalize_cohort_groups((exp.get('share') or {}).get('groups'))
                   if not group.get('archived') and not group.get('mergedInto')],
    }


def end_course_sessions(db, expedition_id: str) -> None:
    """End every running session of a course, so the phones show their closing card."""
    for row in db.list(LIVE_COLLECTION, 'expedition_id', expedition_id, limit=None, fields=['code', 'status', 'updatedAt']):
        if _status(row) not in ('lobby', 'active'):
            continue
        code = row.get('code') or row['_id']

        def end(unit, path=f'{LIVE_COLLECTION}/{code}'):
            session = unit.get(path)
            if not session or session.get('status') == 'ended':
                return None
            session.update(status='ended', stateVersion=int(session.get('stateVersion') or 1) + 1, updatedAt=_now())
            unit.put(path, session)
            return session

        ended = db.atomic(end)
        with _LIVE_LOCK:
            if ended and code in _LIVE_CACHE:
                _LIVE_CACHE[code]['session'] = ended


def _resumable_session(db, expedition_id: str, uid: str) -> str:
    """The code of this presenter's running session for the course, if there is one."""
    sessions = db.list(LIVE_COLLECTION, 'expedition_id', expedition_id, limit=None,
                       fields=['code', 'ownerUid', 'status', 'updatedAt'])
    running = [s for s in sessions if s.get('ownerUid') == uid and _status(s) in ('lobby', 'active')]
    running.sort(key=lambda s: float(s.get('updatedAt') or 0), reverse=True)
    return running[0]['code'] if running else ''


def _live_group(exp: dict, wanted: str) -> str:
    """The course group a meeting is for; a meeting without one keeps its own name in the results."""
    groups = model.normalize_cohort_groups((exp.get('share') or {}).get('groups'))
    return wanted if wanted in {group['slug'] for group in groups if not group.get('archived') and not group.get('mergedInto')} else 'default'


def create_or_resume_live_session(runtime, expedition_id: str):
    """POST /api/elearning/expeditions/<id>/live-sessions (owner/edit only)."""
    db, exp, _role, who, _ = studio.access(runtime, expedition_id, required='edit')
    body = studio.payload() if request.data else {}
    requested_cohort = str(body.get('cohort') or '').strip()

    resume_code = '' if body.get('forceNew') else _resumable_session(db, expedition_id, who['id'])
    if resume_code:
        session_doc, entry = _load_session(db, resume_code)
        if _status(session_doc) in ('lobby', 'active'):
            course = _course(db, entry, exp)
            with _LIVE_LOCK:
                session_doc = entry['session']
            return jsonify(session=_shown_session(session_doc), slides=course['presenter_slides'],
                           expedition=_presenter_course(exp, course))

    code = ''
    for _ in range(12):
        candidate = ''.join(secrets.choice(_CODE_ALPHABET) for _ in range(6))
        if not db.get(f'{LIVE_COLLECTION}/{candidate}'):
            code = candidate
            break
    if not code:
        raise model.ElearningError('Could not generate a live session code. Please try again.', 503)

    cohort = _live_group(exp, requested_cohort)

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
    course = _course(db, entry, exp)
    return jsonify(session=_shown_session(session_doc), slides=course['presenter_slides'],
                   expedition=_presenter_course(exp, course)), 201


def _presenter_access(runtime, db, entry: dict) -> tuple[dict, dict]:
    """Authorize the presenter with a small read and return (course, current session)."""
    _, stub, _, _, _ = studio.access(runtime, entry['session']['expedition_id'], required='edit',
                                     course_fields=_STAMP_FIELDS)
    course = _course(db, entry, stamp=_stamp(stub))
    with _LIVE_LOCK:
        return course, entry['session']


def _whole_number(value, low: int, high: int, message: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or not low <= value <= high:
        raise model.ElearningError(message, 400)
    return value


def _apply_timer(body: dict, current: dict, updated: dict) -> dict:
    """The presenter's clock. It starts with the first slide, and every screen reads the same one."""
    timer = {'running': False, 'startedAt': 0.0, 'elapsed': 0.0, 'target': 0, **(current.get('timer') or {})}
    now_ts = _now()
    action = body.get('timer')
    if action not in (None, 'start', 'pause', 'restart'):
        raise model.ElearningError('Choose start, pause or restart for the timer.', 400)
    if 'timerTarget' in body:
        timer['target'] = _whole_number(body['timerTarget'], 0, MAX_TARGET_MINUTES, 'Choose a valid setting.')
    if action is None and not timer['running'] and not timer['elapsed'] \
            and updated.get('currentSlideIndex') and not current.get('currentSlideIndex'):
        action = 'start'
    if updated.get('status') == 'ended':
        action = 'pause'
    if action == 'restart':
        timer.update(elapsed=0.0, startedAt=now_ts if timer['running'] else 0.0)
    elif action == 'start' and not timer['running']:
        timer.update(running=True, startedAt=now_ts)
    elif action == 'pause' and timer['running']:
        timer.update(running=False, elapsed=timer['elapsed'] + max(0.0, now_ts - timer['startedAt']), startedAt=0.0)
    return timer


def _apply_update(body: dict, current: dict, entry: dict, slides: list) -> dict:
    updated = dict(current)
    if 'status' in body:
        st = str(body['status'] or '').strip()
        if st not in ('lobby', 'active', 'ended'):
            raise model.ElearningError('Choose a valid live session status.', 400)
        updated['status'] = st

    slide_changed = False
    if 'currentSlideIndex' in body:
        try:
            idx = int(body['currentSlideIndex'])
        except (TypeError, ValueError, OverflowError):
            raise model.ElearningError('Choose a valid slide number.', 400) from None
        idx = max(0, min(len(slides), idx))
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
        updated['slidePart'] = 0
    else:
        for flag in ('resultsVisible', 'votingLocked', 'revealCorrect'):
            if flag in body:
                updated[flag] = bool(body[flag])

    if 'slidePart' in body:
        updated['slidePart'] = _whole_number(body['slidePart'], 0, _MAX_SLIDE_PART, 'Choose a valid slide number.')

    if 'cohort' in body:
        updated['cohort'] = body['cohort']

    updated['timer'] = _apply_timer(body, current, updated)

    if body.get('pickRandomSpotlight'):
        active_list = _active_participants(entry)
        if not active_list:
            raise model.ElearningError('No participants are connected right now.', 409)
        # Somebody else than now, and preferably somebody whose answer there is to look at.
        slide = slides[updated['currentSlideIndex'] - 1] if updated.get('currentSlideIndex') else {}
        with _LIVE_LOCK:
            answered = {key for block in slide.get('blocks') or [] if block.get('type') == 'balance_scale'
                        for key in entry['answers'].get(block['id'], {})}
        others = [p for p in active_list if p['id'] != updated.get('spotlightSessionId')] or active_list
        chosen = secrets.choice([p for p in others if p['id'] in answered] or others)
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

    updated['stateVersion'] = int(current.get('stateVersion') or 1) + 1
    updated['updatedAt'] = _now()
    return updated


def _store_update(db, code: str, updated: dict) -> None:
    """Write only what a presenter can change.

    The cached copy never restores a session that was deleted with its course, nor the
    identity of a presenter whose account was removed meanwhile.
    """
    path = f'{LIVE_COLLECTION}/{code}'

    def store(tx):
        if tx.get(path, fields=['code']) is None:
            return False
        tx.update_fields(path, {field: updated[field] for field in _PRESENTER_FIELDS if field in updated})
        return True

    if not db.atomic(store):
        _forget(code)
        raise model.ElearningError('This live session was not found.', 404)


def update_live_session(runtime, raw_code: str):
    """PATCH /api/elearning/live-sessions/<code> (owner/edit only)."""
    code = _normalize_code(raw_code)
    db = studio._store(runtime)
    _, entry = _load_session(db, code)
    course, _ = _presenter_access(runtime, db, entry)
    body = studio.payload()
    if 'cohort' in body:
        # Read the groups again: a group made on the start screen a moment ago is not in the cached course.
        exp = db.get(studio._exp_path(course['exp']['id']), fields=['id', 'share']) or course['exp']
        body = {**body, 'cohort': _live_group(exp, str(body['cohort'] or ''))}
    # Presenter changes apply one at a time to the latest session, so none is lost.
    with entry['update_lock']:
        with _LIVE_LOCK:
            current = dict(entry['session'])
        updated = _apply_update(body, current, entry, course['slides'])
        _store_update(db, code, updated)
        with _LIVE_LOCK:
            entry['session'] = updated
    return _build_presenter_response(course, updated, entry)


def _build_presenter_response(course: dict, session_doc: dict, entry: dict):
    participants = _active_participants(entry)
    stores = course['stores']
    with _LIVE_LOCK:
        answer_version = entry['answerVersion']
    etag = (f'"{session_doc["stateVersion"]}-{answer_version}-{len(participants)}'
            f'-{course["version"]}-{int(stores)}-{_status(session_doc)}"')
    if request.method == 'GET' and request.headers.get('If-None-Match') == etag:
        resp = make_response('', 304)
        resp.headers['ETag'] = etag
        resp.headers['Cache-Control'] = 'no-store'
        return resp

    current_slide = _current_slide(session_doc, course['presenter_slides'])
    answered_count, aggregates, spotlight_answer = _compute_slide_aggregates(current_slide, entry, session_doc)
    spotlight_key = str(session_doc.get('spotlightSessionId') or '')
    spotlight_num = next((p['num'] for p in participants if p['id'] == spotlight_key), None)

    resp = make_response(jsonify(
        session=_shown_session(session_doc),
        participantCount=len(participants),
        participants=participants,
        spotlightParticipantNum=spotlight_num,
        answeredCount=answered_count,
        aggregates=aggregates,
        spotlightAnswer=spotlight_answer,
        storesAnswers=stores,
        serverNow=_now(),
    ))
    resp.headers['ETag'] = etag
    resp.headers['Cache-Control'] = 'no-store'
    return resp


def get_running_session(runtime, expedition_id: str):
    """GET /api/elearning/expeditions/<id>/live-sessions: the presenter's own running session, for a second screen."""
    db, exp, _role, who, _ = studio.access(runtime, expedition_id, required='edit')
    code = _resumable_session(db, expedition_id, who['id'])
    if not code:
        return jsonify(session=None)
    _, entry = _load_session(db, code)
    course = _course(db, entry, exp)
    with _LIVE_LOCK:
        session_doc = entry['session']
    return jsonify(session=_shown_session(session_doc), slides=course['presenter_slides'], expedition=_presenter_course(exp, course))


def get_presenter_state(runtime, raw_code: str):
    """GET /api/elearning/live-sessions/<code>/presenter-state (owner/edit only)."""
    code = _normalize_code(raw_code)
    db = studio._store(runtime)
    _, entry = _load_session(db, code)
    course, session_doc = _presenter_access(runtime, db, entry)
    return _build_presenter_response(course, session_doc, entry)


def _current_slide(session_doc: dict, slides: list[dict]) -> dict | None:
    slide_idx = int(session_doc.get('currentSlideIndex') or 0)
    return slides[slide_idx - 1] if 1 <= slide_idx <= len(slides) else None


def public_get_live_state(runtime, raw_code: str):
    """GET /api/elearning/public/live/<code>: what a participant's phone shows. Polled with ETags."""
    code = _normalize_code(raw_code)
    db = studio._store(runtime)
    _, entry = _load_session(db, code)
    sid = str(request.args.get('sid') or '').strip()
    key = participant_key(code, sid) if model.valid_session_id(sid) else ''
    participant_meta = _touch_participant(entry, key, request.remote_addr or '')
    course = _course(db, entry)
    with _LIVE_LOCK:
        session_doc = entry['session']
    status = _status(session_doc)
    stores = course['stores']

    spotlight_key = str(session_doc.get('spotlightSessionId') or '')
    is_spotlight_host = bool(spotlight_key and key and spotlight_key == key)
    spotlight_active = bool(spotlight_key)

    etag = (f'"{session_doc["stateVersion"]}-{course["version"]}-{int(is_spotlight_host)}'
            f'-{int(spotlight_active)}-{int(stores)}-{status}"')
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

    audience = course['audience']
    resp = make_response(jsonify(
        code=code,
        status=status,
        title=course['exp'].get('title', ''),
        defaultLanguage=audience.get('defaultLanguage', 'nl'),
        startPage=audience.get('startPage') or {},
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
        collectionVersion=course['collectionVersion'] if stores else '',
    ))
    resp.headers['ETag'] = etag
    resp.headers['Cache-Control'] = 'no-store'
    return resp


def _save_to_results(db, exp_id: str, code: str, key: str, session: dict, step_id: str,
                     block_id: str, value, consent_version: str) -> bool:
    """Add one answer to the course results if the course still collects under the version the phone saw.

    Each consent version gets its own row, so answers given under earlier settings keep their own consent.
    """
    # Whole hours: a row says when the session was, not when one person tapped an answer.
    ts = studio.now() // 3600 * 3600
    meeting = _meeting_id(session)
    cohort = session.get('cohort') or 'default'
    session_id = f'{key}-{hashlib.sha256(consent_version.encode()).hexdigest()[:8]}'

    def save(tx):
        course = tx.get(studio._exp_path(exp_id), fields=_RESULT_COURSE_FIELDS)
        if model.course_unavailable(course):
            raise model.ElearningError('This expedition is no longer available.', 404)
        options = model.response_collection_options(course.get('share') or {})
        if not options['collectResponses'] or options['collectionVersion'] != consent_version:
            return False
        field, scope = reporting.response_scope({**course, 'id': exp_id})
        doc_id = f'{scope}__{session_id}'
        path = 'elearning_responses/' + doc_id
        old = tx.get(path) or {}
        answers = dict(old.get('answers') or {})
        answers[block_id] = value
        visited = list(old.get('visitedStepIds') or [])
        if step_id not in visited:
            visited.append(step_id)
        tx.put(path, {'id': doc_id, 'expedition_id': exp_id, field: scope, 'session_id': session_id,
                      'liveParticipant': key, 'cohort': cohort, 'meeting': meeting,
                      'language': course.get('defaultLanguage', 'nl'),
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
    _, entry = _load_session(db, code)
    with _LIVE_LOCK:
        session_doc = entry['session']
    if _status(session_doc) != 'active':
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
    if _touch_participant(entry, key, request.remote_addr or '') is None:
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
    if body.get('consent') is True and consent_version and course['stores']:
        stored = _save_to_results(db, course['exp']['id'], code, key, session_doc,
                                  current_slide['stepId'], block_id, clean_value, consent_version)

    with _LIVE_LOCK:
        entry['answers'].setdefault(block_id, {})[key] = clean_value
        entry['answerVersion'] += 1

    return jsonify(ok=True, blockId=block_id, value=clean_value, stored=stored)
