"""Live interactive presentation sessions for xPED Academy.

Connected phones and the answers shown on screen live in this process, so the
Academy runs as one worker on one instance (see docs/XPED_ACADEMY.md). Answers
are written to the course results only when the course collects responses and
the participant joined after being told so.
"""
from __future__ import annotations

import hashlib
import logging
import math
import re
import secrets
import threading
import time
from collections import Counter

from flask import current_app, g, jsonify, make_response, request
from itsdangerous import BadData, URLSafeTimedSerializer

from lecture_processor.domains.elearning import mini_plan, model, presentation_time, reporting
from lecture_processor.domains.rate_limit import limiter
from lecture_processor.runtime.environment import env_truthy
from lecture_processor.services import academy_limits, elearning_service as studio

logger = logging.getLogger(__name__)

# New codes leave out characters that look alike on a beamer: 0 and O, 1 and I, and the letter of each pair
# 6 and G, 5 and S, 2 and Z, 8 and B.
_CODE_ALPHABET = 'ACDEFHJKLMNPQRTUVWXY23456789'
# Codes never use 0, 1, I or O. Codes issued before the pairs above were left out stay valid.
_CODE_RE = re.compile(r'^[ABCDEFGHJKLMNPQRSTUVWXYZ2-9]{6}$')
LIVE_COLLECTION = 'elearning_live_sessions'
# Per course and presenter: the code of the session they started last (see _start_session).
RUNNING_COLLECTION = 'elearning_live_running'
# An ended session is removed this many days after its last change. The answers a course collected stay in its results.
ENDED_SESSION_DAYS = 90
_CLEANUP_BATCH = 50
_CLEANUP_INTERVAL_SECONDS = 3600.0
_PARTICIPANT_TTL_SECONDS = 45.0
MAX_PARTICIPANTS = 500
# One network address cannot take the whole room, while a venue network still fits a large audience.
MAX_PARTICIPANTS_PER_ADDRESS = 150
# New phones per network address in five minutes: a full room on one school network joins, and rejoins once, without waiting.
NEW_PARTICIPANTS_PER_ADDRESS = 2 * MAX_PARTICIPANTS_PER_ADDRESS
_NEW_PARTICIPANT_WINDOW_SECONDS = 300
# Different phones that can answer one question in a session; phones that left still count.
MAX_ANSWERS_PER_QUESTION = 2 * MAX_PARTICIPANTS
# Phones a session remembers having let in, so one that comes back is not counted as new.
MAX_REMEMBERED_PHONES = 4 * MAX_PARTICIPANTS
# The presenter sees the newest written answers of a question, each at most this long.
MAX_REFLECTION_CARDS = 200
MAX_REFLECTION_CHARS = 600
# Different answers of a word cloud the presenter sees, the most frequent first.
MAX_WORD_CARDS = 40
# Cards the presenter took off the screen of the room, per session.
MAX_HIDDEN_CARDS = 200
MAX_CACHED_SESSIONS = 200
# A session nobody has steered for this long is over, even if the presenter never ended it.
LIVE_IDLE_LIMIT_SECONDS = 12 * 3600.0
_COURSE_REFRESH_SECONDS = 20.0
# Lecture Processor's collection settings cache. Academy checks inside each save.
_RESULTS_CHECK_SECONDS = 2.0
# A presenter who was allowed to present a course is not checked again for this long.
_PRESENTER_CHECK_SECONDS = 30.0
_MAX_PRESENTER_CHECKS = 1000
_MAX_RUNNING_INDEX = 2000
# Presenters of one course whose running session the course page looks for.
_MAX_LISTED_PRESENTERS = 50
# Pace for older clients, full rooms, background tabs and recovery.
POLL_AFTER_MIN = 2.0
POLL_AFTER_MAX = 6.0
# Academy runs one threaded worker with eight slots. At least four must always be
# free for votes, navigation and ordinary traffic. Never queue for a wait slot.
_WAIT_SECONDS = 2.0
_STAGE_WAITS = threading.BoundedSemaphore(2)
_PHONE_WAITS = threading.BoundedSemaphore(2)
_IDLE_EVICT_SECONDS = 6 * 3600.0
_ENDED_EVICT_SECONDS = 15 * 60.0
_SWEEP_INTERVAL_SECONDS = 30.0
PHONE_ANSWERS_PER_MINUTE = 90
# Changes to one session in a minute from its presenters' screens: slides, parts and pages, for a presenter who
# clicks through as fast as they can. They do not count against the writes of everybody else on their network.
PRESENTER_CHANGES_PER_MINUTE = 600
# Answers from one network in a minute. A full room on one school network that fills in a balance sends about
# eight answers a phone in a minute; a lower limit made phones wait most of a minute before their answer arrived.
ANSWERS_PER_NETWORK_PER_MINUTE = 12 * MAX_PARTICIPANTS_PER_ADDRESS
_POLL_TYPES = ('mcq', 'image_choice', 'myth_fact', 'scale', 'wordcloud', 'ranking', 'balance_scale', 'profile_form')
_INTERACTIVE_TYPES = _POLL_TYPES + ('reflection', 'mini_plan')
# What a presenter poll or update needs to authorize and to notice a changed course.
_STAMP_FIELDS = ('id', 'revision', 'updated_at', 'share')
# What a phone poll reads to notice a changed or removed course.
_CHECK_FIELDS = ['id', 'revision', 'updated_at', 'share', 'deleted', 'copying', 'trashedAt']
_PRESENTER_FIELDS = ('status', 'currentSlideIndex', 'currentStepId', 'currentStepAt', 'resultsVisible', 'votingLocked', 'revealCorrect',
                     'spotlightSessionId', 'hiddenReflections', 'stateVersion', 'updatedAt', 'cohort', 'slidePart',
                     'slideParts', 'cardPage', 'cardPages', 'timer', 'language')
MAX_TARGET_MINUTES = 720
# A beamer opened again this soon after its session ended shows that session's closing card, not a new session.
ENDED_SHOWN_SECONDS = 15 * 60
# The languages a session can be presented in; the phones follow it.
_SESSION_LANGUAGES = ('nl', 'de')
# The sides of a biopsychosocial block that start a screen of their own on the beamer, after its first.
_TRIAD_SIDES = ('psycho', 'social')
# A slide shows at most this many parts; a higher number means its last part.
_MAX_SLIDE_PART = 99
# Written answers are shown a page of whole cards at a time; a page holds at least one card. The cards of all
# questions of a slide part count together.
_MAX_CARD_PAGE = 999
_RESULT_COURSE_FIELDS = ['id', 'deleted', 'copying', 'trashedAt', 'share', '_statisticsReset']
# The same field mask applies to all documents in the batch. Include the older pilot settings
# used by collects_responses when a course predates the explicit collection switch.
_LIVE_SAVE_FIELDS = (
    'id', 'deleted', 'copying', 'trashedAt', '_statisticsReset.version', 'share.collectResponses', 'share.groups',
    'share.collectionVersion', 'share.showPeerResults', 'share.collectPilotFeedback', 'share.allowStepComments',
    'answers', 'language', 'visitedStepIds', 'consented_at', 'started_at', 'pilotFeedback', 'stepComments',
    'answersErasedAt', 'expedition_id', 'createdAt', 'stateVersion', 'cohort',
)
_FEEDBACK_FIELDS = ('status', 'updatedAt', 'currentStepId', 'currentStepAt', 'currentSlideIndex')
# What the right answer gives away before the presenter shows it.
_ANSWER_KEYS = ('correctAnswer', 'explanation')

_LIVE_LOCK = threading.RLock()
_LIVE_CACHE: dict[str, dict] = {}
_LAST_SWEEP = [0.0]
# (sign-in, course) -> (until, user id) for presenters who were allowed in a moment ago.
_PRESENTERS: dict[tuple, tuple[float, str]] = {}
# (course, presenter) -> code of the running session, or '' when none runs.
_RUNNING: dict[tuple, str] = {}
# Starting a session for one course and presenter happens one at a time in this process.
# The start transaction makes it hold across processes too; the lock spares it a rerun.
_START_LOCKS = tuple(threading.Lock() for _ in range(32))
# Keep the vote and its results transaction in the same order across tabs, even
# when withdrawing the last action deletes the entire results row.
_PLAN_LOCKS = tuple(threading.Lock() for _ in range(128))
_LAST_CLEANUP = [0.0]
_CLEANUP_LOCK = threading.Lock()
_cleanup_worker = None


def _now() -> float:
    return time.time()


def reset_memory() -> None:
    """Forget every session, presenter and running session, as a restart does."""
    with _LIVE_LOCK:
        _LIVE_CACHE.clear()
        _PRESENTERS.clear()
        _RUNNING.clear()
        _LAST_SWEEP[0] = 0.0
        _LAST_CLEANUP[0] = 0.0


def _normalize_code(raw: str) -> str:
    cleaned = re.sub(r'[^A-Za-z0-9]', '', str(raw or '')).upper()
    if not _CODE_RE.fullmatch(cleaned):
        raise model.ElearningError('Enter a valid 6-character session code.', 400)
    return cleaned


def participant_key(code: str, sid: str) -> str:
    """A per-session participant id that cannot be turned back into the phone's own id."""
    digest = hashlib.sha256(f'{code}:{sid}'.encode()).hexdigest()[:20]
    return f'live-{code.lower()}-{digest}'


def _phone_signer():
    return URLSafeTimedSerializer(current_app.secret_key, salt='academy-live-phone-v1')


def _feedback_signer():
    # A phone may still send its closing feedback after the room closes and its participant list is gone.
    return URLSafeTimedSerializer(current_app.secret_key, salt='academy-live-feedback-v1')


def _phone_key(code: str, credential: str) -> str:
    # An upgraded phone from an older meeting carries its signed participant key.
    # The unsigned key is also visible to the presenter, so cannot prove membership.
    if credential.startswith('v1.'):
        if len(credential) > 256:
            return ''
        try:
            key = _phone_signer().loads(credential[3:], max_age=7 * 86400)
        except BadData:
            return ''
        return key if isinstance(key, str) and key.startswith(f'live-{code.lower()}-') else ''
    return participant_key(code, credential) if model.valid_session_id(credential) else ''


def _status(session: dict) -> str:
    if session.get('answersErasedAt'):
        # Its author erased its answers: the session stays over, so its meeting never comes back.
        return 'ended'
    status = session.get('status') or 'lobby'
    if status in ('lobby', 'active') and _now() - float(session.get('updatedAt') or 0) > LIVE_IDLE_LIMIT_SECONDS:
        return 'ended'
    return status


def _running(session: dict | None) -> bool:
    return bool(session) and _status(session) in ('lobby', 'active')


def _meeting_id(session: dict) -> str:
    """The name under which the answers of this session stand in the course results."""
    return f"live-{reporting.local_day(session.get('createdAt') or _now()):%Y%m%d}-{session['code'].lower()}"


def meeting_step_seconds(db, course, rows):
    """Meeting-level seconds for the Academy workbook's already filtered response rows.

    Only read rooms with a result in this selection. A short code on its own does
    not identify a meeting, and results can outlive the room and its clock.
    """
    eid = course['id']
    return meeting_times_for_courses(db, {eid: course}, ((eid, row) for row in rows)).get(eid, {})


def meeting_times_for_courses(db, courses, rows):
    """Read each unique selected room once, even across many groups and courses."""
    meetings = set()
    paths = set()
    for eid, row in rows:
        code = str(row.get('liveSessionCode') or '').upper()
        if eid not in courses or not _CODE_RE.fullmatch(code) or row.get('expedition_id', eid) != eid:
            continue
        meeting = reporting.meeting_id(row)
        if model.MEETING_ID_RE.fullmatch(meeting) and meeting.endswith('-' + code.lower()):
            paths.add(f'{LIVE_COLLECTION}/{code}')
            meetings.add((eid, meeting))
    if not paths:
        return {}
    fields = ['code', 'expedition_id', 'createdAt', 'updatedAt', 'answersErasedAt',
              'presentationTime.scope', 'presentationTime.milliseconds']
    cutoff = _now() - ENDED_SESSION_DAYS * 86400
    times = {}
    paths = sorted(paths)
    for start in range(0, len(paths), 100):
        rooms = db.get_many(paths[start:start + 100], fields=fields)
        for path, room in rooms.items():
            if (not room or room.get('answersErasedAt') or not room.get('createdAt')
                    or (room.get('updatedAt') or 0) < cutoff or room.get('code') != path.rsplit('/', 1)[-1]):
                continue
            eid, meeting = room.get('expedition_id'), _meeting_id(room)
            if (eid, meeting) in meetings and (seconds := presentation_time.seconds(courses[eid], room)):
                times.setdefault(eid, {})[meeting] = seconds
    return times


_SLIDE_STATE = {'resultsVisible': False, 'votingLocked': False, 'revealCorrect': False, 'spotlightSessionId': '',
                'slidePart': 0, 'slideParts': None, 'cardPage': 0, 'cardPages': None}


def _step_number(slides: list, step: str, near: int) -> int:
    """The number of the slide of this step: the one at `near` when it is there, else the copy closest to it.

    A course may show one step more than once, so the first copy is not always the one meant. 0 when it is gone.
    """
    if 1 <= near <= len(slides) and slides[near - 1].get('stepId') == step:
        return near
    copies = [n for n, slide in enumerate(slides, 1) if slide.get('stepId') == step]
    return min(copies, key=lambda n: (abs(n - near), n)) if copies else 0


def _anchored(session: dict, slides: list) -> dict:
    """The session as the room sees it with these slides: on the step it showed, wherever that step stands now.

    A colleague may add, move or remove slides during a presentation. The session keeps the step it is on, so the
    screens, the phones and the answers follow that step to its new number, with its part, page and switches.
    When the step itself was removed, the room sees the slide that took its number, or the last slide, from its
    start. The step counts only for the number it was kept with: a server of an earlier version, during a deploy,
    changes the number without it, and sessions from before steps were kept follow their number as well.
    """
    idx = int(session.get('currentSlideIndex') or 0)
    step = session.get('currentStepId') or ''
    trusted = bool(step and idx and session.get('currentStepAt') == idx)
    found = _step_number(slides, step, idx) if trusted else 0
    if found:
        if found == idx:
            return session
        view = {**session, 'currentSlideIndex': found, 'currentStepAt': found}
        # The same step at another number: what is shown on it stays, also how it is divided.
        for key in ('slideParts', 'cardPages'):
            value = session.get(key)
            if isinstance(value, dict) and value.get('slide') == idx:
                view[key] = {**value, 'slide': found}
        return view
    at = max(0, min(idx, len(slides)))
    shown = slides[at - 1].get('stepId', '') if at else ''
    if at == idx and not trusted and step == shown and session.get('currentStepAt') == at:
        return session
    # The number decides: the step follows it, so a later edit finds the room's slide again.
    view = {**session, 'currentSlideIndex': at, 'currentStepId': shown, 'currentStepAt': at}
    if trusted or at != idx:
        # The step that was shown was removed, or the slides ended before its number: another slide, from its start.
        view.update(_SLIDE_STATE)
    return view


def _shown_session(session: dict) -> dict:
    shown = {**session, 'status': _status(session), 'meeting': _meeting_id(session)}
    shown.pop('presentationTime', None)
    shown.pop('endedByAdmin', None)
    return shown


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
        from lecture_processor.services import academy_drawing_library
        return academy_drawing_library.localize(public, [keep])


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


def _presenter_notes(exp: dict, languages=()) -> dict:
    """Each step's speaker notes in the languages the slides are shown in and the course's own language, with the
    languages whose notes are to be checked. Older courses keep one plain text, in the course's language."""
    shown = {*languages, model.normalize_lang(exp.get('defaultLanguage'))}

    def notes(step):
        value = step.get('presenterNotes')
        if isinstance(value, dict):
            texts = {lang: (value.get(lang) or '') if lang in shown else '' for lang in model.SUPPORTED_LANGUAGES}
            if any(text.strip() for text in texts.values()):
                review = {lang: True for lang, flag in (value.get('_review') or {}).items() if flag and texts.get(lang, '').strip()}
                formatting = {lang: ranges for lang, ranges in (value.get('_format') or {}).items()
                              if ranges and texts.get(lang, '').strip()}
                return {**texts, **({'_review': review} if review else {}), **({'_format': formatting} if formatting else {})}
            value = ''
        return value or step.get('authorNotes', '')
    return {step['id']: notes(step) for mod in exp.get('modules') or [] for step in mod.get('steps') or []}


class _Updates:
    """A wake-up carries no data. Every reader still gets its own authorised view."""

    def __init__(self):
        self.ready = threading.Condition(_LIVE_LOCK)
        self.version = 0

    def notify(self):
        # Called while the caller commits a visible change under _LIVE_LOCK.
        self.version += 1
        self.ready.notify_all()

    def wait(self, version, slots):
        if not slots.acquire(blocking=False):
            return None
        try:
            with self.ready:
                # Check the version from *before* composing the 304. A change
                # between that read and falling asleep must not be missed.
                return self.ready.wait_for(lambda: self.version != version, _WAIT_SECONDS)
        finally:
            slots.release()


def _new_entry(session: dict, *, hydrated: bool) -> dict:
    return {
        'session': session,
        'stage_updates': _Updates(),
        'phone_updates': _Updates(),
        'participants': {},
        # Every phone this session let in, with its number: a locked phone that comes back keeps both.
        'seen': {},
        'nextNum': 1,
        'answers': {},
        'planRevisions': {},
        # Answers change what the presenter shows, never what a phone shows.
        'answerVersion': 0,
        'hydrated': hydrated,
        # New with every copy of a session in memory, so after a restart a phone gets a full reply and hears which of
        # its answers this server no longer has.
        'epoch': secrets.token_hex(4),
        'course': None,
        # The course went to the trash: phones get the closing screen and nothing of the course.
        'closed': False,
        'results': None,
        # Answers being added to the course results at this moment.
        'saving': 0,
        'touched': _now(),
        'course_lock': threading.Lock(),
        'results_lock': threading.Lock(),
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
    for key in [key for key, (until, _uid) in _PRESENTERS.items() if until <= now_ts]:
        _PRESENTERS.pop(key, None)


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


def _forget(code: str, entry: dict | None = None) -> None:
    with _LIVE_LOCK:
        if entry is None or _LIVE_CACHE.get(code) is entry:
            removed = _LIVE_CACHE.pop(code, None)
            if removed:
                # Only an explicit removal ends the room for its waiting screens.
                removed['removed'] = True
                _wake_room(removed)


def _wake_room(entry):
    entry['stage_updates'].notify()
    entry['phone_updates'].notify()


def _fresh(cached: dict | None, now_ts: float, stamp: tuple | None) -> bool:
    return bool(cached and now_ts - cached['checked'] < _COURSE_REFRESH_SECONDS
                and (stamp is None or stamp == cached['stamp']))


def _unavailable(entry: dict, exp: dict | None) -> model.ElearningError:
    """A course in the trash closes its sessions; a course that is gone takes them along."""
    if exp and exp.get('trashedAt') and not exp.get('deleted'):
        with _LIVE_LOCK:
            entry['closed'] = True
            entry['course'] = None
            _wake_room(entry)
    else:
        _forget(entry['session']['code'])
    return model.ElearningError('This expedition is no longer available.', 404)


def _build_course(db, entry: dict, exp: dict, now_ts: float) -> dict:
    if model.course_unavailable(exp):
        raise _unavailable(entry, exp)
    audience = _audience_course(exp)
    stamp = _stamp(exp)
    options = model.response_collection_options(exp.get('share') or {})
    with _LIVE_LOCK:
        previous = entry.get('course')
    # Only what the screens use is kept; the slides hold the blocks.
    cached = {
        'exp': {key: exp[key] for key in ('id', 'title', 'share', 'theme', 'deliveryMode', 'defaultLanguage') if key in exp},
        'audience': {key: audience[key] for key in ('defaultLanguage', 'enabledLanguages', 'startPage') if key in audience},
        'slides': _flatten_slides(audience),
        # The uploaded pictures the phones may show: those of the course as participants see it.
        'mediaIds': frozenset(model.media_ids(audience)),
        'presenter_slides': _flatten_slides(audience, _presenter_notes(exp, audience.get('enabledLanguages') or ())),
        'stores': options['collectResponses'],
        'allowStepComments': options['allowStepComments'],
        'collectPilotFeedback': options['collectPilotFeedback'],
        'collectionVersion': options['collectionVersion'],
        'stamp': stamp,
        'version': 1 if not previous else previous['version'] + (previous['stamp'] != stamp),
        'checked': now_ts,
    }
    if current_app.config.get('XPED_ACADEMY'):
        cached['scope'] = reporting.response_scope(exp)
        cached['hasDetailedPlan'] = any(
            block['type'] == 'mini_plan' and block['data'].get('planVersion') == 2
            for slide in cached['slides'] for block in slide['blocks'])
    if not entry.get('hydrated'):
        _hydrate_answers(db, exp, entry)
    with _LIVE_LOCK:
        entry['course'] = cached
        entry['closed'] = False
        if not previous or previous['stamp'] != stamp:
            # Changed collection settings apply to the next answer at once.
            entry['results'] = None
            _wake_room(entry)
    return cached


def _course(db, entry: dict, exp: dict | None = None, *, stamp: tuple | None = None) -> dict:
    """The session's course, checked at most every 20 seconds, or at once when `stamp` shows a change.

    A check reads a few fields of the course; the whole course is read only when it changed.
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
        path = studio._exp_path(entry['session']['expedition_id'])
        if exp is None and cached is not None:
            if stamp is None:
                stub = db.get(path, fields=_CHECK_FIELDS)
                if model.course_unavailable(stub):
                    raise _unavailable(entry, stub)
                stamp = _stamp(stub)
            if stamp == cached['stamp']:
                cached = {**cached, 'checked': now_ts}
                with _LIVE_LOCK:
                    entry['course'] = cached
                return cached
        if exp is None:
            exp = db.get(path)
        return _build_course(db, entry, exp, now_ts)
    finally:
        lock.release()


def _hydrate_answers(db, exp: dict, entry: dict) -> None:
    """After a restart, restore the answers this session already saved to the course results."""
    academy = current_app.config.get('XPED_ACADEMY')
    if academy and entry['session'].get('answersErasedAt'):
        # A first join can land between closing the room and deleting the results pages.
        entry['hydrated'] = True
        return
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
        # The erase may have committed while the query was reading the old answers.
        if academy and entry['session'].get('answersErasedAt'):
            return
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


def _network() -> str:
    """The network a phone counts for: as the Academy's request limits count it, so the two agree."""
    return academy_limits.network(request.remote_addr) if request.remote_addr else ''


def _touch_participant(runtime, entry: dict, key: str, address: str = '') -> dict | None:
    """Count a phone as connected. Returns None once the session or the phone's network is full."""
    if not key or not _running(entry['session']):
        return None
    now_ts = _now()
    with _LIVE_LOCK:
        meta = entry['participants'].get(key)
        if meta is not None:
            meta['last_seen'] = now_ts
            return meta
        _prune(entry)
        if len(entry['participants']) >= MAX_PARTICIPANTS:
            return None
        if address and sum(1 for other in entry['participants'].values()
                           if other.get('address') == address) >= MAX_PARTICIPANTS_PER_ADDRESS:
            return None
        returning = key in entry['seen']
    # Only a phone this session never let in counts against the limit for new phones.
    if address and not returning:
        allowed, _retry = limiter.check_rate_limit(
            key=f"elearning:live-join:{entry['session']['code']}:{address}", limit=NEW_PARTICIPANTS_PER_ADDRESS,
            window_seconds=_NEW_PARTICIPANT_WINDOW_SECONDS, runtime=runtime, local_only=True,
        )
        if not allowed:
            return None
    with _LIVE_LOCK:
        # Counted again under the lock: another request may have filled the room meanwhile.
        meta = entry['participants'].get(key)
        if meta is not None:
            meta['last_seen'] = now_ts
            return meta
        if len(entry['participants']) >= MAX_PARTICIPANTS:
            return None
        if address and sum(1 for other in entry['participants'].values()
                           if other.get('address') == address) >= MAX_PARTICIPANTS_PER_ADDRESS:
            return None
        num = entry['seen'].get(key)
        if num is None:
            num = entry['nextNum']
            entry['nextNum'] += 1
            if len(entry['seen']) >= MAX_REMEMBERED_PHONES:
                entry['seen'].pop(next(iter(entry['seen'])))
            entry['seen'][key] = num
        meta = {'num': num, 'last_seen': now_ts, 'address': address}
        entry['participants'][key] = meta
        entry['stage_updates'].notify()
        return meta


def _no_place(entry: dict, address: str) -> str:
    """Whether a new phone from this network finds no place: 'room' when the session is full, 'network' when its
    network brought as many phones as one network may, else ''."""
    with _LIVE_LOCK:
        _prune(entry)
        if len(entry['participants']) >= MAX_PARTICIPANTS:
            return 'room'
        if address and sum(1 for other in entry['participants'].values()
                           if other.get('address') == address) >= MAX_PARTICIPANTS_PER_ADDRESS:
            return 'network'
        return ''


def _poll_after(entry: dict) -> float:
    """Seconds a phone waits before it asks again: longer in a larger room, so the server keeps up."""
    with _LIVE_LOCK:
        count = len(entry['participants'])
    return round(min(POLL_AFTER_MAX, max(POLL_AFTER_MIN, 1.5 + count / 150)), 1)


def _card_text(value) -> str:
    text = str(value or '').strip()
    return text if len(text) <= MAX_REFLECTION_CHARS else text[:MAX_REFLECTION_CHARS - 1].rstrip() + '…'


def _goal_id(block_id: str, key: str, text: str) -> str:
    """The id of one own mini-plan step on the beamer. It stays the same while the phone keeps that step,
    so a hidden card stays hidden, and it does not show who wrote it."""
    digest = hashlib.sha256(f'{key}\0{text}'.encode('utf-8')).hexdigest()[:16]
    # The presenter's toggle keeps 160 characters, so a longer id could never be hidden.
    return f'{block_id}:goal:{digest}'[:160]


def _word_id(block_id: str, word: str) -> str:
    """The id of one answer of a word cloud on the beamer. Everyone who gave that answer shares the card, so the id
    comes from the answer alone: it stays the same between polls, hiding it hides it for all, and it names nobody."""
    digest = hashlib.sha256(word.encode('utf-8')).hexdigest()[:16]
    return f'{block_id}:word:{digest}'[:160]


def _word_cards(block_id: str, values: list, hidden: set) -> dict:
    """The answers of a word cloud as cards: the same answer once, with the number of people who gave it,
    the most frequent first. An answer keeps the spelling of the first person who gave it."""
    people: Counter = Counter()
    spelling: dict[str, str] = {}
    for val in values:
        entries = val if isinstance(val, list) else str(val or '').split(',')
        said = {}
        for raw in entries:
            text = ' '.join(model.safe_text(raw, 40).split())
            if text:
                said.setdefault(text.casefold(), text)
        for key, text in said.items():
            spelling.setdefault(key, text)
            people[key] += 1
    cards = [{
        'id': _word_id(block_id, key),
        'text': spelling[key],
        'count': people[key],
        'hidden': _word_id(block_id, key) in hidden,
    } for key, _ in people.most_common(MAX_WORD_CARDS)]
    return {
        'type': 'wordcloud',
        'count': len(values),
        'items': cards,
        # For beamers that still run the previous version; only the answers that are not hidden.
        'words': [{'word': card['text'].lower(), 'count': card['count']} for card in cards if not card['hidden']],
    }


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
        first_answers = {blk['id']: [value for value in entry['answers'].get(blk['data']['checkupOf'], {}).values()
                                     if not mini_plan.incompatible(blk, value)]
                         for blk in slide.get('blocks') or []
                         if blk.get('type') == 'image_choice' and (blk.get('data') or {}).get('checkupOf')}

    for blk in slide.get('blocks') or []:
        btype = blk.get('type')
        bid = blk.get('id')
        # A resumed room may contain answers to a previous question with this ID.
        # Filter before any written cards, scores or individual spotlight are prepared.
        by_key = {key: value for key, value in answers_snapshot.get(bid, {}).items()
                  if not mini_plan.incompatible(blk, value)}
        if not btype or not bid:
            continue
        if btype == 'wordcloud':
            answered.update(by_key.keys())
            aggregates[bid] = _word_cards(bid, list(by_key.values()), hidden_reflections)
        elif btype in _POLL_TYPES:
            answered.update(by_key.keys())
            agg = studio._aggregate_block(blk, list(by_key.values()))
            if btype == 'balance_scale' and spotlight_key and spotlight_key in by_key:
                spotlight_answer = {'blockId': bid, 'value': by_key[spotlight_key]}
            if first_answers.get(bid):
                agg['baseline'] = studio._aggregate_block(blk, first_answers[bid])
            aggregates[bid] = agg
        elif btype == 'reflection':
            answered.update(by_key.keys())
            # Answers stand in the order they were last sent, so the newest come last.
            written = [(key, val) for key, val in by_key.items() if str(val or '').strip()]
            cards = [{
                'id': f'{bid}:{key}',
                'text': _card_text(val),
                'hidden': f'{bid}:{key}' in hidden_reflections,
            } for key, val in written[-MAX_REFLECTION_CARDS:]]
            aggregates[bid] = {'type': 'reflection', 'count': len(written), 'items': cards}
        elif btype == 'mini_plan' and blk.get('data', {}).get('planVersion') == 2:
            totals = Counter()
            contributors = 0
            for key, value in by_key.items():
                choices = mini_plan.selected_ids(blk['data'], value)
                if choices:
                    totals.update(choices)
                    answered.add(key)
                    contributors += 1
            aggregates[bid] = {'type': 'mini_plan', 'count': contributors, 'counts': dict(totals)}
        elif btype == 'mini_plan':
            answered.update(by_key.keys())
            counts: dict[str, int] = {}
            # Own steps in the order they were last sent, so the newest come last; one card per phone and text.
            goals: dict[str, str] = {}
            for key, val in by_key.items():
                if not isinstance(val, dict):
                    continue
                chosen_ids = val.get('ids') if isinstance(val.get('ids'), list) else val.get('selected') or []
                for gid in chosen_ids:
                    counts[str(gid)] = counts.get(str(gid), 0) + 1
                if 'shareDetails' in val:
                    continue
                raw_custom = val.get('custom') if isinstance(val.get('custom'), list) else []
                for txt in [str(cg or '').strip() for cg in raw_custom] + [str(val.get('customGoal') or '').strip()]:
                    if txt:
                        goals.setdefault(_goal_id(bid, key, txt), txt)
            cards = [{
                'id': gid,
                'text': _card_text(txt),
                'hidden': gid in hidden_reflections,
            } for gid, txt in list(goals.items())[-MAX_REFLECTION_CARDS:]]
            aggregates[bid] = {
                'type': 'mini_plan',
                'count': len(by_key),
                'counts': counts,
                'goals': cards,
            }
    return len(answered), aggregates, spotlight_answer


def _presenter_course(course: dict, share: dict | None = None) -> dict:
    """What the presenter's screens show of the course. `share` gives groups that were just added."""
    exp = course['exp'] if share is None else {**course['exp'], 'share': share}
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
    for row in db.list(LIVE_COLLECTION, 'expedition_id', expedition_id, limit=None,
                       fields=['code', 'status', 'updatedAt', 'answersErasedAt']):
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
                # Phones get the closing screen, without anything of the course that went to the trash.
                _LIVE_CACHE[code].update(session=ended, closed=True, course=None)
                _wake_room(_LIVE_CACHE[code])


# Erasing a meeting waits at most this long for the answers its phones are saving at that moment.
_SAVING_WAIT_SECONDS = 10.0
_SAVED = threading.Condition(_LIVE_LOCK)


def _cache_session(entry, session):
    """Apply a committed room change under _LIVE_LOCK. An observed erasure is final."""
    if current_app.config.get('XPED_ACADEMY'):
        # A presenter request may return after another screen observed the erasure.
        if entry['session'].get('answersErasedAt'):
            session = entry['session']
        if session.get('answersErasedAt'):
            if entry['answers']:
                entry['answerVersion'] += 1
            entry['answers'] = {}
            entry['planRevisions'] = {}
            entry['hydrated'] = True
    before = entry['session']
    entry['session'] = session
    if before != session:
        entry['stage_updates'].notify()
        # Page layout, clock and moderation do not change a phone's view.
        if any(before.get(k) != session.get(k) for k in (
                'status', 'currentSlideIndex', 'currentStepId', 'resultsVisible', 'votingLocked',
                'revealCorrect', 'spotlightSessionId', 'language', 'answersErasedAt')):
            entry['phone_updates'].notify()
    return session


def close_erased_meeting(db, expedition_id: str, code: str, *, runtime, scope) -> None:
    """Before the answers of this session's meeting are erased: the session ends for good and forgets its answers.

    The beamer and the phones show that it is over, without the answers. The session can never run again,
    so no later answer brings the meeting back. Answers that phones are saving at this moment are waited for,
    so the erase that follows finds them too.
    """
    path = f'{LIVE_COLLECTION}/{code}'

    def end(unit):
        # A reset can leave the same room running with newly collected answers. Recheck
        # both ownership and the confirmed results before the room is closed for good.
        _, course, _, _, _ = studio.access(runtime, expedition_id, required='owner', unit=unit,
                                            course_fields=('id', '_statisticsReset'))
        if reporting.response_scope(course) != scope:
            raise model.ElearningError('The statistics have changed. Open the report again.', 409)
        session = unit.get(path)
        if not session or session.get('expedition_id') != expedition_id:
            return None
        now_ts = _now()
        changes = {'status': 'ended', 'answersErasedAt': now_ts, 'updatedAt': now_ts,
                   'stateVersion': int(session.get('stateVersion') or 1) + 1}
        unit.update_fields(path, changes, remove=('presentationTime',))
        session.pop('presentationTime', None)
        return {**session, **changes}

    ended = db.atomic(end)
    if ended is None:
        return
    with _LIVE_LOCK:
        # A phone may have filled the cache during the transaction. If its room read is
        # still in flight, leave the closed session for that read to find on its return.
        entry = _LIVE_CACHE.get(code)
        if entry is None:
            _LIVE_CACHE[code] = _new_entry(ended, hydrated=True)
            _sweep(_now())
            return
    # Let any presenter change that already committed finish updating the cache first.
    with entry['update_lock'], _LIVE_LOCK:
        if entry['session'].get('createdAt') != ended.get('createdAt'):
            return
        _cache_session(entry, ended)
    deadline = time.monotonic() + _SAVING_WAIT_SECONDS
    with _SAVED:
        while entry['saving'] and (left := deadline - time.monotonic()) > 0:
            _SAVED.wait(left)


_UNREAD = object()
_STALE_LIVE_ROOM = object()


def _remember_running(expedition_id: str, uid: str, code: str, *, read=_UNREAD) -> str:
    """Record the code of the presenter's running session, or '' for none, and return what is recorded.

    With `read`, the value the caller started from, the code is recorded only when nothing else was
    recorded since: a session that started meanwhile is newer than what the caller found, and stays.
    """
    key = (expedition_id, uid)
    with _LIVE_LOCK:
        current = _RUNNING.get(key)
        if read is not _UNREAD and current is not None and current != read:
            return current
        if len(_RUNNING) >= _MAX_RUNNING_INDEX and key not in _RUNNING:
            _RUNNING.pop(next(iter(_RUNNING)))
        _RUNNING[key] = code
        return code


def _running_path(expedition_id: str, uid: str) -> str:
    """Where the code of the session this presenter started last for this course is kept.

    The id is a digest, so it is a valid document name for any sign-in id; the document
    itself names the course and the presenter, so both can be found by a simple query.
    """
    key = hashlib.sha256(f'{expedition_id}\n{uid}'.encode()).hexdigest()[:40]
    return f'{RUNNING_COLLECTION}/{key}'


def _pointer(expedition_id: str, uid: str, code: str, at: float) -> dict:
    return {'expedition_id': expedition_id, 'ownerUid': uid, 'code': code, 'updatedAt': at}


def _listed_running_code(db, expedition_id: str, uid: str) -> str:
    """The presenter's newest running session, found among all sessions of the course.

    Only needed for a presenter without a pointer, such as one whose session started before
    pointers were kept. `db` may be a transaction.
    """
    sessions = db.list(LIVE_COLLECTION, 'expedition_id', expedition_id, limit=None,
                       fields=['code', 'ownerUid', 'status', 'updatedAt', 'answersErasedAt'])
    running = [s for s in sessions if s.get('ownerUid') == uid and _running(s)]
    running.sort(key=lambda s: float(s.get('updatedAt') or 0), reverse=True)
    return (running[0].get('code') or running[0]['_id']) if running else ''


def _stored_running_code(db, expedition_id: str, uid: str) -> str:
    """The code the presenter's pointer names, which may be a session that has ended since."""
    pointer = db.get(_running_path(expedition_id, uid), fields=['code'])
    if pointer is None:
        return _listed_running_code(db, expedition_id, uid)
    return str(pointer.get('code') or '')


def _resumable_session(db, expedition_id: str, uid: str, pointed: str | None = None) -> str:
    """The code of this presenter's running session for the course, if there is one.

    Sessions start in this process, so after the first look it knows the answer without a read.
    `pointed` is the code the presenter's pointer names, when the caller has read it already.
    A session found to have ended is not looked at again, so it leaves this process's memory in time.
    """
    with _LIVE_LOCK:
        read = _RUNNING.get((expedition_id, uid))
    known = read
    if known is None:
        known = pointed if pointed is not None else _stored_running_code(db, expedition_id, uid)
    if known:
        try:
            session, _ = _load_session(db, known)
        except model.ElearningError:
            session = None
        if not _running(session) or session.get('ownerUid') != uid or session.get('expedition_id') != expedition_id:
            known = ''
    # A session the presenter started while this look took place is not overwritten.
    return _remember_running(expedition_id, uid, known, read=read)


def _live_group(exp: dict, wanted: str) -> str:
    """The course group a meeting is for; a meeting without one keeps its own name in the results."""
    groups = model.normalize_cohort_groups((exp.get('share') or {}).get('groups'))
    return wanted if wanted in {group['slug'] for group in groups if not group.get('archived') and not group.get('mergedInto')} else 'default'


def _free_code(unit) -> str:
    """A code that no session has, and that no answer in the course results names any more."""
    for _ in range(12):
        candidate = ''.join(secrets.choice(_CODE_ALPHABET) for _ in range(6))
        # Old sessions are removed, but their answers keep their code: a new session never takes it over.
        if unit.get(f'{LIVE_COLLECTION}/{candidate}', fields=['code']) is None and not unit.list(
                'elearning_responses', 'liveSessionCode', candidate, limit=1, fields=['liveSessionCode']):
            return candidate
    raise model.ElearningError('Could not generate a live session code. Please try again.', 503)


def _session_language(value, audience: dict) -> str:
    """The language a session is presented in: one the course is presented in, else the course's own language."""
    default = audience.get('defaultLanguage') or 'nl'
    shown = audience.get('enabledLanguages') or [default]
    return value if isinstance(value, str) and value in _SESSION_LANGUAGES and value in shown else default


def _start_session(runtime, db, new_session: dict, *, force_new: bool, keep_ended: bool = False,
                   change_language: bool = True) -> tuple[dict, bool]:
    """The presenter's running session for the course, or a new one: (session, True when it is new).

    One transaction reads the presenter's pointer and the session it names, and writes a new
    session together with the pointer to it. When two servers start at the same moment, the
    transaction of one of them meets the other's pointer, runs again and resumes that session.
    `forceNew` always starts another session; the pointer then names the newest.
    A running session found without a pointer gets one, so later starts and checks read only that.
    A resumed session keeps its language unless the presenter explicitly chose another.
    With `keep_ended`, a session the presenter ended at most ENDED_SHOWN_SECONDS ago is returned as it ended,
    so a beamer that is opened again shows its closing card; a new session starts only when asked again.
    """
    expedition_id, uid = new_session['expedition_id'], new_session['ownerUid']
    pointer_path = _running_path(expedition_id, uid)

    def start(unit):
        studio.access(runtime, expedition_id, required='edit', unit=unit, course_fields=())
        pointer = unit.get(pointer_path)
        if not force_new:
            code = str(pointer.get('code') or '') if pointer is not None else _listed_running_code(unit, expedition_id, uid)
            session = unit.get(f'{LIVE_COLLECTION}/{code}') if code else None
            own = bool(session) and session.get('ownerUid') == uid and session.get('expedition_id') == expedition_id
            # An ended session, or one nobody steered for 12 hours, is never resumed.
            if own and _running(session):
                if pointer is None:
                    unit.put(pointer_path, _pointer(expedition_id, uid, code, new_session['createdAt']))
                language = new_session.get('language')
                if change_language and language and session.get('language') != language:
                    session = {**session, 'language': language, 'updatedAt': new_session['createdAt'],
                               'stateVersion': int(session.get('stateVersion') or 1) + 1}
                    unit.update_fields(f'{LIVE_COLLECTION}/{code}', {key: session[key] for key in ('language', 'updatedAt', 'stateVersion')})
                return {**session, 'code': code}, False
            if (keep_ended and own and session.get('status') == 'ended'
                    and new_session['createdAt'] - float(session.get('updatedAt') or 0) <= ENDED_SHOWN_SECONDS):
                return {**session, 'code': code}, False
        code = _free_code(unit)
        doc = {**new_session, 'code': code}
        unit.put(f'{LIVE_COLLECTION}/{code}', doc)
        unit.put(pointer_path, _pointer(expedition_id, uid, code, new_session['createdAt']))
        return doc, True

    return db.atomic(start)


def _cached_entry(session: dict, created: bool) -> dict:
    """This process's entry for a session the start transaction returned."""
    with _LIVE_LOCK:
        entry = _LIVE_CACHE.get(session['code'])
        if entry is None or created:
            # A resumed session gets back the answers it saved when its course is first read.
            entry = _new_entry(session, hydrated=created)
            _LIVE_CACHE[session['code']] = entry
        elif int(session.get('stateVersion') or 1) > int(entry['session'].get('stateVersion') or 1):
            # Another server changed the session since this one last saw it.
            _cache_session(entry, session)
        entry['touched'] = _now()
        return entry


def create_or_resume_live_session(runtime, expedition_id: str):
    """POST /api/elearning/expeditions/<id>/live-sessions (owner/edit only)."""
    db, exp, _role, who, _ = studio.access(runtime, expedition_id, required='edit')
    body = studio.payload() if request.data else {}
    requested_cohort = str(body.get('cohort') or '').strip()
    # The language the beamer presents in, as far as the course is presented in it; the phones follow it.
    # A new room can follow the Studio language. Reopening its projector or notes must never reset it.
    requested = body.get('language') or body.get('initialLanguage')
    language = _session_language(requested, _audience_course(exp)) if requested else ''

    # Two clicks, or two screens that start at the same moment, get one session.
    with _START_LOCKS[hash((expedition_id, who['id'])) % len(_START_LOCKS)]:
        now_ts = _now()
        session_doc, created = _start_session(runtime, db, {
            'expedition_id': expedition_id,
            'ownerUid': who['id'],
            'cohort': _live_group(exp, requested_cohort),
            'status': 'lobby',
            'currentSlideIndex': 0,
            'currentStepId': '',
            'currentStepAt': 0,
            'resultsVisible': False,
            'votingLocked': False,
            'revealCorrect': False,
            'spotlightSessionId': '',
            'hiddenReflections': [],
            'stateVersion': 1,
            'createdAt': now_ts,
            'updatedAt': now_ts,
            'language': language,
        }, force_new=bool(body.get('forceNew')), keep_ended=bool(body.get('keepEnded')),
            change_language=bool(body.get('language')))
        entry = _cached_entry(session_doc, created)
        _remember_running(expedition_id, who['id'], session_doc['code'] if _running(session_doc) else '')
    course = _course(db, entry, exp)
    with _LIVE_LOCK:
        session_doc = _anchored(entry['session'], course['presenter_slides'])
    response = jsonify(session=_shown_session(session_doc), slides=course['presenter_slides'],
                       expedition=_presenter_course(course), courseVersion=_course_version(entry, course))
    if not created:
        return response
    _clean_up_after(response, db)
    return response, 201


def remove_ended_sessions(db, *, limit: int = _CLEANUP_BATCH) -> int:
    """Remove at most `limit` sessions that ended more than 90 days ago. Returns how many went.

    A session document holds what the screens showed: the slide, the group, the clock, hidden
    cards. The answers a course collects stand in its results (`elearning_responses`), with their
    own code, meeting and group, and stay. Each removal checks the session again in a transaction,
    so one that runs again stays; a run that stops halfway is continued by a later one. The
    presenter's pointer goes along when it still names this session.
    """
    cutoff = _now() - ENDED_SESSION_DAYS * 86400
    removed = 0
    for row in db.list(LIVE_COLLECTION, 'updatedAt', cutoff, '<', limit=limit, fields=['updatedAt']):
        code = row['_id']

        def remove(unit, code=code):
            path = f'{LIVE_COLLECTION}/{code}'
            session = unit.get(path, fields=['status', 'updatedAt', 'expedition_id', 'ownerUid', 'answersErasedAt'])
            # Ended by hand, or after 12 hours without a change: both count as ended.
            if not session or _status(session) != 'ended' or float(session.get('updatedAt') or 0) >= cutoff:
                return False
            pointer_path = (_running_path(session['expedition_id'], session['ownerUid'])
                            if session.get('expedition_id') and session.get('ownerUid') else '')
            pointer = unit.get(pointer_path, fields=['code']) if pointer_path else None
            unit.delete(path)
            if pointer and pointer.get('code') == code:
                unit.delete(pointer_path)
            return True

        if db.atomic(remove):
            removed += 1
            _forget(code)
    return removed


def _remove_ended_sessions_quietly(db) -> None:
    try:
        removed = remove_ended_sessions(db)
        if removed:
            logger.info('Removed %s live sessions that ended more than %s days ago.', removed, ENDED_SESSION_DAYS)
    except Exception:
        logger.warning('Removing old live sessions did not finish; a later start continues.', exc_info=True)


def _start_removing(db) -> None:
    """Remove old ended sessions in a short-lived thread of its own, one run at a time."""
    global _cleanup_worker
    if not _CLEANUP_LOCK.acquire(blocking=False):
        return

    def run():
        try:
            _remove_ended_sessions_quietly(db)
        finally:
            _CLEANUP_LOCK.release()

    worker = threading.Thread(target=run, name='academy-live-cleanup', daemon=True)
    try:
        worker.start()
    except RuntimeError:
        _CLEANUP_LOCK.release()
        logger.warning('Removing old live sessions could not start; a later start tries again.', exc_info=True)
        return
    _cleanup_worker = worker


def wait_for_cleanup(timeout: float = 10.0) -> None:
    """Wait until a removal of old sessions has finished (tests and orderly shutdown)."""
    worker = _cleanup_worker
    if worker is not None:
        worker.join(timeout)


def _clean_up_after(response, db) -> None:
    """Once the response that starts a session is sent, remove old ended sessions; at most once an hour.

    The removal runs in its own thread, so no request thread waits for it. The isolated preview
    turns it off with ENABLE_LIVE_SESSION_CLEANUP=0.
    """
    if not env_truthy('ENABLE_LIVE_SESSION_CLEANUP', '1'):
        return
    now_ts = _now()
    with _LIVE_LOCK:
        if now_ts - _LAST_CLEANUP[0] < _CLEANUP_INTERVAL_SECONDS:
            return
        _LAST_CLEANUP[0] = now_ts
    response.call_on_close(lambda: _start_removing(db))


def _presenter_check_key(expedition_id: str) -> tuple | None:
    signed = request.headers.get('Authorization', '')
    grant = request.headers.get('X-Elearning-Access', '')
    if not signed and not grant:
        return None
    return hashlib.sha256(f'{signed}\n{grant}'.encode()).hexdigest(), expedition_id


def steered_session(raw_code: str) -> str:
    """The code of the session this request changes, when its sender was allowed to present it a moment ago; else ''.

    Only memory is read, so the request's limit is known before anything else happens. Any other sender, and a
    presenter this process has not checked yet, counts with the other writes of their network.
    """
    code = re.sub(r'[^A-Za-z0-9]', '', str(raw_code or '')).upper()
    with _LIVE_LOCK:
        entry = _LIVE_CACHE.get(code)
        key = _presenter_check_key(entry['session'].get('expedition_id', '')) if entry else None
        known = _PRESENTERS.get(key) if key else None
    return code if known and known[0] > _now() else ''


def _authorize_presenter(runtime, expedition_id: str, *, with_title: bool = False) -> tuple:
    """Return (db, small course read or None, user id) for somebody who may steer this course's sessions.

    A presenter screen asks every two seconds. Who was allowed in the last 30 seconds is not
    checked again, which spares a sign-in check and three database reads per question.
    """
    db = studio._store(runtime)
    key = _presenter_check_key(expedition_id)
    now_ts = _now()
    with _LIVE_LOCK:
        known = _PRESENTERS.get(key) if key else None
    if not with_title and request.method == 'GET' and known and known[0] > now_ts:
        return db, None, known[1]
    fields = (*_STAMP_FIELDS, 'title') if with_title else _STAMP_FIELDS
    db, stub, _role, who, _ = studio.access(runtime, expedition_id, required='edit', course_fields=fields)
    if key:
        signed_in = getattr(g, 'elearning_user', None) or {}
        until = min(now_ts + _PRESENTER_CHECK_SECONDS, float(signed_in.get('exp') or math.inf))
        with _LIVE_LOCK:
            if len(_PRESENTERS) >= _MAX_PRESENTER_CHECKS:
                _PRESENTERS.clear()
            _PRESENTERS[key] = (until, who['id'])
    return db, stub, who['id']


def _presenter_access(runtime, entry: dict) -> tuple[object, dict, dict]:
    """Authorize the presenter and return (db, course, current session)."""
    db, stub, _uid = _authorize_presenter(runtime, entry['session']['expedition_id'])
    course = _course(db, entry, stamp=_stamp(stub) if stub else None)
    with _LIVE_LOCK:
        return db, course, entry['session']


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


def _slide_parts(value, slides: list) -> dict | None:
    """How the beamer divided a slide: its number of parts and the block each part starts with.

    Returns None for a division that no longer fits the slide, for example after an edit.
    """
    if not isinstance(value, dict):
        raise model.ElearningError('Choose a valid slide number.', 400)
    index = _whole_number(value.get('slide'), 1, max(1, len(slides)), 'Choose a valid slide number.')
    count = _whole_number(value.get('count'), 1, _MAX_SLIDE_PART, 'Choose a valid slide number.')
    starts = value.get('starts')
    if not isinstance(starts, list) or len(starts) > _MAX_SLIDE_PART or not all(isinstance(item, str) for item in starts):
        raise model.ElearningError('Choose a valid slide number.', 400)
    shown = (slides[index - 1].get('blocks') or []) if index <= len(slides) else []
    blocks = [block.get('id') for block in shown]
    # The beamer shows the three sides of a biopsychosocial block on screens of their own: the first starts at
    # the block, the others at "<block>#psycho" and "<block>#social", in that order.
    triads = {block.get('id') for block in shown if block.get('type') == 'bps_triad'}

    def place(item):
        block, _, side = item.partition('#')
        if block not in blocks or (side and (block not in triads or side not in _TRIAD_SIDES)):
            return None
        return blocks.index(block), _TRIAD_SIDES.index(side) + 1 if side else 0

    places = [place(item) for item in starts]
    if len(starts) != count and not (count == 1 and not starts):
        return None
    if any(found is None for found in places) or places != sorted(set(places)):
        return None
    return {'slide': index, 'count': count, 'starts': list(starts)}


def _card_pages(value, slides: list) -> dict:
    """How the beamer divides the written answers of a slide part into pages: the card each page starts with."""
    if not isinstance(value, dict):
        raise model.ElearningError('Choose a valid slide number.', 400)
    index = _whole_number(value.get('slide'), 1, max(1, len(slides)), 'Choose a valid slide number.')
    part = _whole_number(value.get('part'), 0, _MAX_SLIDE_PART, 'Choose a valid slide number.')
    starts = value.get('starts')
    if (not isinstance(starts, list) or not 1 <= len(starts) <= _MAX_CARD_PAGE + 1
            or any(type(item) is not int for item in starts) or starts[0] != 0
            or any(later <= earlier for earlier, later in zip(starts, starts[1:])) or starts[-1] > _MAX_CARD_PAGE * MAX_REFLECTION_CARDS):
        raise model.ElearningError('Choose a valid slide number.', 400)
    return {'slide': index, 'part': part, 'starts': list(starts)}


def _apply_update(body: dict, current: dict, entry: dict, slides: list) -> dict:
    updated = dict(current)
    if 'status' in body:
        st = str(body['status'] or '').strip()
        if st not in ('lobby', 'active', 'ended'):
            raise model.ElearningError('Choose a valid live session status.', 400)
        # A session whose answers were erased stays over: nothing sets it running again.
        updated['status'] = 'ended' if current.get('answersErasedAt') else st

    slide_changed = False
    if 'currentSlideIndex' in body:
        try:
            idx = int(body['currentSlideIndex'])
        except (TypeError, ValueError, OverflowError):
            raise model.ElearningError('Choose a valid slide number.', 400) from None
        # A screen names the step of the slide it means as well. When a colleague moved slides since that screen
        # last looked, the step decides, so the room goes to the slide the presenter chose.
        wanted = body.get('currentStepId')
        found = _step_number(slides, wanted, idx) if isinstance(wanted, str) and wanted else 0
        idx = found or max(0, min(len(slides), idx))
        if idx != updated.get('currentSlideIndex'):
            slide_changed = True
        updated['currentSlideIndex'] = idx
        # The step goes with the number, so the session stays on it when a colleague adds or moves slides.
        updated['currentStepId'] = slides[idx - 1].get('stepId', '') if idx else ''
        updated['currentStepAt'] = idx
        if idx > 0 and updated.get('status') == 'lobby':
            updated['status'] = 'active'
        elif idx == 0 and updated.get('status') == 'active' and 'status' not in body:
            updated['status'] = 'lobby'

    # A click can wait behind an earlier request while another screen advances. Check its target after
    # resolving any navigation in this same request, inside the transaction that writes the controls.
    if 'controlsFor' in body and current_app.config.get('XPED_ACADEMY'):
        target = body['controlsFor'] if isinstance(body['controlsFor'], dict) else {}
        step, near = target.get('stepId'), target.get('slide')
        number = _step_number(slides, step, near) if isinstance(step, str) and step and type(near) is int else 0
        if not number or number != updated.get('currentSlideIndex'):
            # Keep meeting-wide changes such as stopping the timer or ending the session.
            body = {key: value for key, value in body.items() if key not in _SLIDE_STATE and key != 'pickRandomSpotlight'}

    if slide_changed:
        updated['resultsVisible'] = bool(body.get('resultsVisible', False))
        updated['votingLocked'] = bool(body.get('votingLocked', False))
        updated['revealCorrect'] = bool(body.get('revealCorrect', False))
        updated['spotlightSessionId'] = ''
        updated['slidePart'] = 0
        # The beamer tells how it divides the new slide once it has drawn it.
        updated['slideParts'] = None
    else:
        for flag in ('resultsVisible', 'votingLocked', 'revealCorrect'):
            if flag in body:
                updated[flag] = bool(body[flag])

    if 'slideParts' in body:
        parts = _slide_parts(body['slideParts'], slides)
        if parts and parts['slide'] == updated.get('currentSlideIndex'):
            updated['slideParts'] = parts

    if 'slidePart' in body:
        updated['slidePart'] = _whole_number(body['slidePart'], 0, _MAX_SLIDE_PART, 'Choose a valid slide number.')
    known = updated.get('slideParts') or {}
    if known.get('slide') == updated.get('currentSlideIndex') and known.get('count'):
        # The beamer decides how many parts a slide has; every screen shows one of those.
        updated['slidePart'] = min(int(updated.get('slidePart') or 0), known['count'] - 1)

    if 'cohort' in body:
        updated['cohort'] = body['cohort']
    if 'language' in body:
        updated['language'] = body['language']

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

    # Another slide, another part or results shown or hidden, also by choosing a participant for the balance,
    # start again at the first page of cards.
    if (slide_changed or int(updated.get('slidePart') or 0) != int(current.get('slidePart') or 0)
            or bool(updated.get('resultsVisible')) != bool(current.get('resultsVisible'))):
        updated['cardPage'] = 0
        updated['cardPages'] = None
    here = {'slide': updated.get('currentSlideIndex'), 'part': int(updated.get('slidePart') or 0)}
    if 'cardPages' in body:
        pages = _card_pages(body['cardPages'], slides)
        if pages['slide'] == here['slide'] and pages['part'] == here['part']:
            updated['cardPages'] = pages
    if 'cardPage' in body:
        page = _whole_number(body['cardPage'], 0, _MAX_CARD_PAGE, 'Choose a valid slide number.')
        # A page turn names its slide and part; one that arrives after the slide or part changed is ignored.
        where = body.get('cardPageOf') if isinstance(body.get('cardPageOf'), dict) else {}
        if all(type(where.get(key)) is int and where[key] == here[key] for key in ('slide', 'part')):
            updated['cardPage'] = page
    pages = updated.get('cardPages') or {}
    if pages.get('slide') == here['slide'] and pages.get('part') == here['part'] and pages.get('starts'):
        # The beamer decides how many pages the cards take; every screen shows one of those.
        updated['cardPage'] = min(int(updated.get('cardPage') or 0), len(pages['starts']) - 1)

    if 'toggleHideReflection' in body:
        rid = str(body['toggleHideReflection'] or '').strip()[:160]
        if rid:
            hidden = list(updated.get('hiddenReflections') or [])
            if rid in hidden:
                hidden.remove(rid)
            else:
                hidden.append(rid)
            # Reflections and own mini-plan steps share the list; the newest hides are kept.
            updated['hiddenReflections'] = hidden[-MAX_HIDDEN_CARDS:]

    updated['stateVersion'] = int(current.get('stateVersion') or 1) + 1
    updated['updatedAt'] = _now()
    return updated


def _meeting_has_results(tx, course, code, meeting):
    field, scope = reporting.response_scope(course)
    rows = tx.list('elearning_responses', 'liveSessionCode', code, limit=1, fields=[field, 'meeting'])
    if not rows:
        return False
    if rows[0].get(field) == scope and rows[0].get('meeting') == meeting:
        return True
    # A reset in progress or an older player's late vote can precede this meeting's current rows.
    return next(studio._meeting_rows(tx, course, meeting), None) is not None


def _check_session_stop(runtime, tx, current, uid, body):
    """Check a stop inside the transaction. Only a Studio admin can stop another presenter."""
    if str(body.get('status') or '').strip() != 'ended':
        return False
    presenter = current.get('ownerUid')
    colleague = presenter != uid
    if colleague:
        studio._require_studio_admin(runtime)
    elif 'stopTarget' not in body:
        # The presenter's own end button also works without the course-page confirmation.
        return False

    # The course page confirmed exactly this room. A presenter can start a new one
    # while the dialog is open, including between the preflight and this write.
    course = current['expedition_id']
    target = {'expeditionId': course, 'code': current['code'], 'startedAt': current['createdAt']}
    if (set(body) != {'status', 'stopTarget'} or body['stopTarget'] != target
            or not presenter or not _running(current)):
        raise model.ElearningError('This live session was not found.', 404)
    pointer = tx.get(_running_path(course, presenter), fields=['code'])
    if not pointer or pointer.get('code') != current['code']:
        raise model.ElearningError('This live session was not found.', 404)
    return colleague


def update_live_session(runtime, raw_code: str):
    """PATCH /api/elearning/live-sessions/<code> (current owner/edit access only)."""
    code = _normalize_code(raw_code)
    db = studio._store(runtime)
    cached_session, entry = _load_session(db, code)
    path = f'{LIVE_COLLECTION}/{code}'
    expedition_id = cached_session['expedition_id']

    def store(tx):
        current = tx.get(path)
        if current is None or current.get('expedition_id') != expedition_id or current.get('createdAt') != cached_session.get('createdAt'):
            return None
        # Check before parsing the change or loading course content, on every Firestore retry.
        fields = (*_STAMP_FIELDS, '_statisticsReset') if current_app.config.get('XPED_ACADEMY') else _STAMP_FIELDS
        _, stub, _role, who, _lang = studio.access(runtime, expedition_id, required='edit', unit=tx, course_fields=fields)
        body = studio.payload()
        admin_stop = current_app.config.get('XPED_ACADEMY') and _check_session_stop(runtime, tx, current, who['id'], body)
        course = _course(db, entry, stamp=_stamp(stub))
        if current_app.config.get('XPED_ACADEMY') and (current.get('answersErasedAt') or current.get('endedByAdmin')):
            # A late projector update must not reopen an erased or administratively closed room.
            return course, current
        if 'cohort' in body:
            body = {**body, 'cohort': _live_group(stub, str(body['cohort'] or ''))}
        if 'language' in body:
            body = {**body, 'language': _session_language(body['language'], course['audience'])}
        # Changes start from where the room is now; the number of its slide may have moved with an edit.
        shown = _anchored(current, course['slides'])
        updated = _apply_update(body, shown, entry, course['slides'])
        if current_app.config.get('XPED_ACADEMY') and 'cohort' in body:
            # The assignment and the room move together, including people who have stopped voting.
            share = stub.get('share') or {}
            groups = model.normalize_cohort_groups(share.get('groups'))
            links = model.normalize_meetings(share.get('meetings'), groups)
            meeting = _meeting_id(current)
            changed = links.get(meeting, current.get('cohort') or 'default') != updated['cohort']
            # An answer still on its way reads the room's group in its own transaction.
            if changed and (meeting in links or _meeting_has_results(tx, stub, code, meeting)):
                links[meeting] = updated['cohort']
                studio.check_meeting_limit(links)
                tx.update_fields(studio._exp_path(expedition_id), {'share': {**share, 'meetings': links}})
        changes = {field: updated[field] for field in _PRESENTER_FIELDS if field in updated}
        if admin_stop:
            changes['endedByAdmin'] = updated['endedByAdmin'] = True
        if current_app.config.get('XPED_ACADEMY'):
            timing = presentation_time.advance(stub, shown, updated, course['slides'],
                                               idle_limit=LIVE_IDLE_LIMIT_SECONDS,
                                               cutoff=updated['updatedAt'] - ENDED_SESSION_DAYS * 86400)
            if timing != current.get('presentationTime'):
                changes['presentationTime'] = updated['presentationTime'] = timing
        tx.update_fields(path, changes)
        return course, updated

    with entry['update_lock']:
        stored = db.atomic(store)
        if stored is None:
            _forget(code, entry)
            raise model.ElearningError('This live session was not found.', 404)
        course, updated = stored
        with _LIVE_LOCK:
            updated = _cache_session(entry, updated)
    if _running(updated) and updated.get('ownerUid'):
        # A session that runs again can be found again by its presenter's other screen.
        _remember_running(updated['expedition_id'], updated['ownerUid'], code)
    return _build_presenter_response(course, updated, entry)


def _course_version(entry: dict, course: dict) -> str:
    """Which copy of the course the screens show. It changes when the course was edited, and after a restart,
    when the copy is read again; the presenter's screens then fetch the slides again."""
    return f"{entry['epoch']}.{course['version']}"


def _build_presenter_response(course: dict, session_doc: dict, entry: dict, *, with_slides: bool = False):
    """What a presenter screen shows; `with_slides` adds the slides and the course, for a screen whose copy is old."""
    session_doc = _anchored(session_doc, course['presenter_slides'])
    participants = _active_participants(entry)
    stores = course['stores']
    with _LIVE_LOCK:
        answer_version = entry['answerVersion']
    etag = (f'"{session_doc["stateVersion"]}-{answer_version}-{len(participants)}'
            f'-{_course_version(entry, course)}-{int(stores)}-{_status(session_doc)}"')
    if request.method == 'GET' and not with_slides and request.headers.get('If-None-Match') == etag:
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
        courseVersion=_course_version(entry, course),
        serverNow=_now(),
        **({'slides': course['presenter_slides'], 'expedition': _presenter_course(course)} if with_slides else {}),
    ))
    resp.headers['ETag'] = etag
    resp.headers['Cache-Control'] = 'no-store'
    return resp


def get_running_session(runtime, expedition_id: str):
    """GET /api/elearning/expeditions/<id>/live-sessions: the presenter's own running session, for a second screen."""
    with_title = request.args.get('context') == '1'
    db, stub, uid = _authorize_presenter(runtime, expedition_id, with_title=with_title)
    code = _resumable_session(db, expedition_id, uid)
    if not code:
        if with_title:
            return jsonify(session=None, expedition={'title': stub.get('title', '')})
        return jsonify(session=None)
    _, entry = _load_session(db, code)
    # The whole course is read only when a session runs and its copy here is out of date.
    course = _course(db, entry, stamp=_stamp(stub) if stub else None)
    # A group made on the start screen a moment ago is not in the copy here yet.
    share = (stub or db.get(studio._exp_path(expedition_id), fields=['id', 'share']) or {}).get('share')
    with _LIVE_LOCK:
        session_doc = _anchored(entry['session'], course['presenter_slides'])
    return jsonify(session=_shown_session(session_doc), slides=course['presenter_slides'],
                   expedition=_presenter_course(course, share), courseVersion=_course_version(entry, course))


def _live_brief(code: str, session: dict) -> dict:
    """What the course page shows of a running session: its code, and since when it runs."""
    return {'code': code, 'status': _status(session), 'startedAt': session.get('createdAt')}


def _held_session(code: str) -> dict | None:
    """A session this process holds, without counting the look as a use: unused sessions must still leave."""
    with _LIVE_LOCK:
        entry = _LIVE_CACHE.get(code)
        return entry['session'] if entry else None


def live_status(db, expedition_id: str, uid: str) -> dict:
    """The presentations of a course that run now, for a presenter of the course.

    `session` is this presenter's own running session, which the course page continues or stops;
    `others` are those of the other presenters of the course, newest first. One small query lists
    the presenters' pointers; which session runs comes from this process (see _resumable_session).
    """
    rows = db.list(RUNNING_COLLECTION, 'expedition_id', expedition_id, limit=_MAX_LISTED_PRESENTERS,
                   fields=['code', 'ownerUid'])
    pointed = {row['ownerUid']: str(row.get('code') or '') for row in rows if row.get('ownerUid')}
    # Without a pointer this presenter has no session, unless the list was cut off.
    own_pointer = pointed.get(uid, '' if len(rows) < _MAX_LISTED_PRESENTERS else None)
    own = _resumable_session(db, expedition_id, uid, pointed=own_pointer)
    session = _held_session(own) if own else None
    session = session if _running(session) else None
    others = []
    for presenter, code in pointed.items():
        running = _resumable_session(db, expedition_id, presenter, pointed=code) if presenter != uid else ''
        current = _held_session(running) if running else None
        if _running(current):
            others.append((running, current))
    others.sort(key=lambda found: float(found[1].get('updatedAt') or 0), reverse=True)
    return {'session': _live_brief(own, session) if session else None,
            'others': [_live_brief(code, current) for code, current in others]}


def get_course_live_status(runtime, expedition_id: str):
    """GET /api/elearning/expeditions/<id>/live-status: the presentations of a course that run now.

    Who may present the course may ask; no slides or course content are sent. The course page
    gets the first answer with its own content and asks again 30 seconds after each answer while
    it is in view. That is just past the 30-second presenter check (see _authorize_presenter),
    so each of those reads verifies the sign-in with Firebase, revocation included, and reads the
    account's deletion marker, the access fields of the course and, for its owner, the author
    invitation, before the one query of live_status.
    """
    db, _stub, uid = _authorize_presenter(runtime, expedition_id)
    return jsonify(**live_status(db, expedition_id, uid))


def _follow_live(entry, read, *, stage=False):
    """Wait only on a visible client's unchanged, conditional read.

    Two presenter screens and up to two phones in a small room can wait
    for changes. Larger rooms follow a staggered pace instead of tying up
    a thread per phone. Normal requests and older clients never wait.
    """
    if (not current_app.config.get('XPED_ACADEMY') or request.method != 'GET'
            or request.headers.get('Prefer') != 'wait=2'):
        return read()

    editor_updates = current_app.extensions.get('academy_editor_updates')
    if editor_updates:
        editor_updates.prioritize_live()
    signal = entry['stage_updates' if stage else 'phone_updates']
    with _LIVE_LOCK:
        version = signal.version
    response = read()
    with _LIVE_LOCK:
        count = len(entry['participants'])
        if not _running(entry['session']):
            return response
    can_wait = stage or count <= 2
    if response.status_code == 304 and can_wait:
        changed = signal.wait(version, _STAGE_WAITS if stage else _PHONE_WAITS)
        can_wait = changed is not None
        if can_wait:
            if changed:
                # Eviction is not deletion. Keep the original 304 after an
                # eviction so the next request can rejoin with a fresh epoch.
                with _LIVE_LOCK:
                    if entry.get('removed'):
                        raise model.ElearningError('This live session was not found.', 404)
                    current = _LIVE_CACHE.get(entry['session']['code']) is entry
                if current:
                    response = read()
            response.headers['Preference-Applied'] = 'wait=2'

    # Briefly coalesce rapid votes. If all slots are occupied, or this is
    # a group, spread requests over enough time for ~120 phone reads/s.
    # Stay below the 200/s network allowance even at the low end of jitter.
    if stage:
        after = 0.1 if can_wait else 0.3
    else:
        with _LIVE_LOCK:
            count = len(entry['participants'])
        interval = math.ceil(count * 20 / academy_limits.PHONE_READS_PER_SECOND) / 20
        fast = 0.08 if can_wait and count <= 2 else max(0.18, interval)
        after = academy_limits.phone_poll_delay(fast, _poll_after(entry))
    response.headers['X-Poll-After'] = str(after)
    return response


def get_presenter_state(runtime, raw_code: str):
    """GET /api/elearning/live-sessions/<code>/presenter-state (owner/edit only)."""
    code = _normalize_code(raw_code)
    _, entry = _load_session(studio._store(runtime), code)
    with_slides = request.args.get('slides') == '1'

    def read():
        _db, course, session_doc = _presenter_access(runtime, entry)
        return _build_presenter_response(course, session_doc, entry, with_slides=with_slides)

    return read() if with_slides else _follow_live(entry, read, stage=True)


def _current_slide(session_doc: dict, slides: list[dict]) -> dict | None:
    slide_idx = int(session_doc.get('currentSlideIndex') or 0)
    return slides[slide_idx - 1] if 1 <= slide_idx <= len(slides) else None


def _has_right_answer(block: dict) -> bool:
    """A question whose right answer the presenter can show, as the beamer's button for it decides."""
    data = block.get('data') if isinstance(block.get('data'), dict) else {}
    kind = block.get('type')
    return kind == 'myth_fact' or (kind == 'mcq' and data.get('graded') is not False) or (kind == 'image_choice' and bool(data.get('graded')))


def _closed_questions(session_doc: dict, slide: dict | None) -> set[str]:
    """The questions on the slide that phones may not answer now.

    The presenter closes all of them by hand. Showing the right answer closes every question on the slide that
    has one, also while the results are hidden again, so nobody moves to the right answer once the room has seen
    it: phones then know the right answer of each of them, whatever part of the slide the beamer shows. A written
    answer stays open. Taking the right answer away opens them again.
    """
    questions = [block for block in (slide or {}).get('blocks') or [] if block.get('type') in _INTERACTIVE_TYPES]
    if session_doc.get('votingLocked'):
        return {block.get('id') for block in questions}
    if not session_doc.get('revealCorrect'):
        return set()
    return {block.get('id') for block in questions if _has_right_answer(block)}


def _without_answer_key(slide: dict) -> dict:
    """The slide for a phone before the presenter shows the right answer: which choice is right stays out."""
    blocks = []
    for block in slide.get('blocks') or []:
        data = block.get('data')
        if block.get('type') in _POLL_TYPES and isinstance(data, dict):
            data = {key: value for key, value in data.items() if key not in _ANSWER_KEYS}
            if isinstance(data.get('options'), list):
                data['options'] = [{key: value for key, value in option.items() if key != 'isCorrect'}
                                   if isinstance(option, dict) else option for option in data['options']]
            block = {**block, 'data': data}
        blocks.append(block)
    return {**slide, 'blocks': blocks}


def _phone_headers(resp, etag: str, entry: dict):
    resp.headers['ETag'] = etag
    resp.headers['Cache-Control'] = 'no-store'
    resp.headers['X-Poll-After'] = str(_poll_after(entry))
    return resp


def _closed_reply(code: str):
    """What a phone gets for a session whose course went to the trash: that it is over, and nothing more."""
    resp = make_response(jsonify(code=code, status='ended', slideIndex=0, totalSlides=0, currentSlide=None,
                                 myAnswers={}, storesAnswers=False, collectionVersion='', participantNum=None,
                                 full='', language=''))
    resp.headers['Cache-Control'] = 'no-store'
    return resp


def public_get_live_state(runtime, raw_code: str):
    """GET /api/elearning/public/live/<code>: what a participant's phone shows. Polled with ETags."""
    code = _normalize_code(raw_code)
    db = studio._store(runtime)
    _, entry = _load_session(db, code)
    if entry.get('closed'):
        return _closed_reply(code)
    # Already-open older phones still send their original query parameter.
    sid = str(request.headers.get('X-Xped-Participant') or request.args.get('sid') or '').strip()
    key = _phone_key(code, sid)
    renew = bool(key and not sid.startswith('v1.') and request.headers.get('X-Xped-Renew-Participant') == '1')
    address = _network()
    participant_meta = _touch_participant(runtime, entry, key, address) if key else None
    # A phone that joined but found no place hears so at once, and keeps asking until a place frees up. One that
    # did not join yet hears it as well, so joining never shows it questions first. Too many new phones from one
    # network in a few minutes count as a full network too.
    full = ''
    if _running(entry['session']) and participant_meta is None:
        full = _no_place(entry, address) or ('network' if key else '')

    def read():
        return _phone_response(db, code, entry, participant_meta, key, renew, full)

    return _follow_live(entry, read) if participant_meta and not renew else read()


def _phone_response(db, code, entry, participant_meta, key, renew, full):
    if entry.get('closed'):
        return _closed_reply(code)
    try:
        course = _course(db, entry)
    except model.ElearningError:
        if entry.get('closed'):
            return _closed_reply(code)
        raise
    with _LIVE_LOCK:
        session_doc = _anchored(entry['session'], course['slides'])
    status = _status(session_doc)
    stores = course['stores']
    # The language the presenter presents in; a session from before sessions had one has none.
    language = session_doc.get('language') if session_doc.get('language') in ('nl', 'de') else ''

    spotlight_key = str(session_doc.get('spotlightSessionId') or '')
    is_spotlight_host = bool(spotlight_key and key and spotlight_key == key)
    spotlight_active = bool(spotlight_key)

    # Made of what a phone shows only: the clock, the group, a hidden card or how the beamer divides
    # a slide change nothing on a phone, so they cost a room of phones no new download.
    shown = (int(session_doc.get('currentSlideIndex') or 0), int(bool(session_doc.get('votingLocked'))),
             int(bool(session_doc.get('resultsVisible'))), int(bool(session_doc.get('revealCorrect'))))
    etag = (f'"{shown[0]}.{"".join(map(str, shown[1:]))}-{course["version"]}-{int(is_spotlight_host)}'
            f'-{int(spotlight_active)}-{int(stores)}-{status}-{entry["epoch"]}{"-" + full if full else ""}'
            f'{"-in-" + language if language else ""}"')
    if not renew and request.headers.get('If-None-Match') == etag:
        return _phone_headers(make_response('', 304), etag, entry)

    # A session that is over shows its closing card; the slides stay out.
    current_slide = _current_slide(session_doc, course['slides']) if status != 'ended' else None
    closed = _closed_questions(session_doc, current_slide)
    questions = [block.get('id') for block in (current_slide or {}).get('blocks') or [] if block.get('type') in _INTERACTIVE_TYPES]
    reveal = bool(session_doc.get('revealCorrect') and session_doc.get('resultsVisible'))
    my_answers = {}
    if key and current_slide:
        with _LIVE_LOCK:
            for blk in current_slide.get('blocks') or []:
                bid = blk.get('id')
                if key in entry['answers'].get(bid, {}):
                    value = entry['answers'][bid][key]
                    if not mini_plan.incompatible(blk, value):
                        my_answers[bid] = value

    audience = course['audience']
    feedback = {}
    if current_app.config.get('XPED_ACADEMY') and not session_doc.get('answersErasedAt'):
        feedback = {option: course[option] for option in ('allowStepComments', 'collectPilotFeedback')}
        if participant_meta and status != 'ended' and any(feedback.values()):
            feedback['feedbackToken'] = _feedback_signer().dumps([key, session_doc['createdAt'], course['collectionVersion']])
        feedback['hasDetailedPlan'] = course.get('hasDetailedPlan', False)
        if feedback['hasDetailedPlan']:
            # A request already in flight before a restart must not bypass the
            # revision check when this worker has lost its in-memory votes.
            feedback['planEpoch'] = entry['epoch']
    resp = make_response(jsonify(
        code=code,
        status=status,
        title=course['exp'].get('title', ''),
        defaultLanguage=audience.get('defaultLanguage', 'nl'),
        enabledLanguages=audience.get('enabledLanguages') or [audience.get('defaultLanguage', 'nl')],
        startPage=audience.get('startPage') or {},
        **({'categories': course['exp']['theme']['categories']} if (course['exp'].get('theme') or {}).get('categories') else {}),
        slideIndex=int(session_doc.get('currentSlideIndex') or 0),
        totalSlides=len(course['slides']),
        currentSlide=current_slide if not current_slide or reveal else _without_answer_key(current_slide),
        # Closed by the presenter, or every question by its right answer: a phone of any age disables them all.
        votingLocked=bool(session_doc.get('votingLocked') or (questions and closed >= set(questions))),
        closedQuestions=sorted(closed),
        resultsVisible=bool(session_doc.get('resultsVisible')),
        revealCorrect=bool(session_doc.get('revealCorrect')),
        spotlightActive=spotlight_active,
        isSpotlightHost=is_spotlight_host,
        participantNum=participant_meta['num'] if participant_meta else None,
        full=full,
        language=language,
        myAnswers=my_answers,
        storesAnswers=stores,
        collectionVersion=course['collectionVersion'] if stores else '',
        **feedback,
        **({'participantToken': 'v1.' + _phone_signer().dumps(key)} if renew else {}),
    ))
    return _phone_headers(resp, etag, entry)


def session_language(runtime, raw_code: str) -> str:
    """The language a running session is presented in, for the pages of its phones; '' when the code is unknown,
    the session is over, or it was started before sessions had a language."""
    code = str(raw_code or '').upper()
    if not _CODE_RE.fullmatch(code):
        return ''

    def load():
        try:
            return _load_session(studio._store(runtime), code)[0]
        except model.ElearningError:
            return None

    try:
        session = academy_limits.live_code_lookup(code, load)
    except Exception:
        # The page still opens, in the phone's own language, while the database cannot be reached.
        logger.warning('Live session language unavailable: code=%s', code, exc_info=True)
        return ''
    language = session.get('language') if session and _running(session) else ''
    return language if language in ('nl', 'de') else ''


def public_get_live_asset(runtime, raw_code: str, asset_id: str):
    """GET /api/elearning/public/live/<code>/assets/<asset_id>: a picture an author uploaded, for the phones of a
    running session, when the course shows it to participants."""
    code = _normalize_code(raw_code)
    db = studio._store(runtime)
    session_doc, entry = _load_session(db, code)
    g.live_code_found = True
    if entry.get('closed') or not _running(session_doc):
        raise model.ElearningError('Asset not found.', 404)
    course = _course(db, entry)
    if asset_id not in course.get('mediaIds', ()):
        raise model.ElearningError('Asset not found.', 404)
    return studio._serve_asset(db, session_doc['expedition_id'], asset_id)


def _results_check(db, entry: dict, course: dict) -> dict:
    """Whether the course takes live answers, and where they go, at most two seconds old.

    A room answers in bursts, so one small read serves every answer of those seconds.
    """
    exp_id = course['exp']['id']
    with entry['results_lock']:
        now_ts = _now()
        known = entry.get('results')
        if (known and now_ts - known['checked'] < _RESULTS_CHECK_SECONDS
                and (known['collects'], known['version']) == (course['stores'], course['collectionVersion'])):
            return known
        course = db.get(studio._exp_path(exp_id), fields=_RESULT_COURSE_FIELDS)
        if model.course_unavailable(course):
            raise model.ElearningError('This expedition is no longer available.', 404)
        options = model.response_collection_options(course.get('share') or {})
        known = {
            'checked': now_ts,
            'collects': options['collectResponses'],
            'version': options['collectionVersion'],
            'scope': reporting.response_scope({**course, 'id': exp_id}),
        }
        entry['results'] = known
        return known


def _save_to_results(db, entry: dict, course: dict, code: str, key: str, session: dict, step_id: str,
                     block_id: str, value, consent_version: str, language, *, feedback=None) -> bool:
    """Add one answer to the course results if the course still collects under the version the phone saw.

    Each consent version gets its own row, so answers given under earlier settings keep their own consent.
    A `value` of None takes the phone's answer to this question back.
    """
    with _LIVE_LOCK:
        if entry['session'].get('answersErasedAt'):
            # The author erased the meeting's answers meanwhile: this one goes with them.
            return False
        entry['saving'] += 1
    try:
        return _save_answer(db, entry, course, code, key, session, step_id, block_id, value, consent_version, language,
                            feedback=feedback)
    finally:
        with _SAVED:
            entry['saving'] -= 1
            _SAVED.notify_all()


def _result_group(course, room):
    """Keep archived and merged groups for reporting, but never revive a removed group."""
    cohort = room.get('cohort') or 'default'
    if cohort != 'default':
        groups = model.normalize_cohort_groups((course.get('share') or {}).get('groups'))
        if not any(group['slug'] == cohort for group in groups):
            return 'default'
    return cohort


def _remember_result_group(entry, change):
    # Apply the committed correction to this presenter's cache only if a later choice
    # hasn't already replaced the room state that the vote read.
    with entry['update_lock'], _LIVE_LOCK:
        current = entry['session']
        if int(current.get('stateVersion') or 1) == change['stateVersion'] - 1:
            entry['session'] = {**current, **change}


def _save_answer(db, entry: dict, course: dict, code: str, key: str, session: dict, step_id: str,
                 block_id: str, value, consent_version: str, language, *, feedback=None) -> bool:
    exp_id = course['exp']['id']
    academy = current_app.config.get('XPED_ACADEMY')
    if academy:
        field, scope = course['scope']
    else:
        check = _results_check(db, entry, course)
        if not check['collects'] or check['version'] != consent_version:
            return False
        field, scope = check['scope']
    # Whole hours: a row says when the session was, not when one person tapped an answer.
    ts = studio.now() // 3600 * 3600
    meeting = _meeting_id(session)
    session_id = f'{key}-{hashlib.sha256(consent_version.encode()).hexdigest()[:8]}'
    doc_id = f'{scope}__{session_id}'
    path = 'elearning_responses/' + doc_id
    audience = course['audience']
    available = audience.get('enabledLanguages') or []

    def save(tx):
        if academy:
            # The author can reset the results or erase a meeting while the phone is answering.
            # Check both in the same request as the answer row, even on a transaction retry.
            course_path = studio._exp_path(exp_id)
            room_path = f'{LIVE_COLLECTION}/{code}'
            fields = _LIVE_SAVE_FIELDS + _FEEDBACK_FIELDS if feedback else _LIVE_SAVE_FIELDS
            docs = tx.get_many([course_path, room_path, path], fields=fields)
            room = docs[room_path]
            if (not room or room.get('answersErasedAt') or room.get('expedition_id') != exp_id
                    or room.get('createdAt') != session.get('createdAt')):
                return _STALE_LIVE_ROOM
            current = docs[course_path]
            if model.course_unavailable(current):
                raise model.ElearningError('This expedition is no longer available.', 404)
            options = model.response_collection_options(current.get('share') or {})
            if (not options['collectResponses'] or options['collectionVersion'] != consent_version
                    or reporting.response_scope(current) != (field, scope)):
                return None
            old = docs[path] or {}
        else:
            room = session
            old = tx.get(path) or {}
        cohort = _result_group(current, room) if academy else room.get('cohort') or 'default'
        shown_language = language if language is not None else old.get('language')
        shown_language = shown_language if shown_language in available else audience.get('defaultLanguage', 'nl')
        answers = dict(old.get('answers') or {})
        visited = list(old.get('visitedStepIds') or [])
        comments = list(old.get('stepComments') or [])
        pilot = old.get('pilotFeedback')
        if feedback and step_id:
            slide = _current_slide(_anchored(room, course['slides']), course['slides'])
            if (not options['allowStepComments'] or _status(room) != 'active'
                    or not slide or slide['stepId'] != step_id):
                return None
            # A retry after a lost reply must not send the same note twice.
            if not any(note['stepId'] == step_id and note['comment'] == feedback for note in comments):
                if len(comments) >= studio.MAX_STEP_COMMENTS:
                    raise model.ElearningError('You can send up to 60 step comments.', 422, code='step_comment_limit')
                comments.append({'moduleId': slide['moduleId'], 'stepId': step_id, 'comment': feedback,
                                 'reviewer': cohort, 'moduleTitle': slide['moduleTitle'].get(shown_language, ''),
                                 'stepTitle': slide['title'].get(shown_language, ''), 'createdAt': ts})
        elif feedback:
            if not options['collectPilotFeedback'] or _status(room) != 'ended':
                return None
            if reporting.pilot_comment(pilot) and reporting.pilot_comment(pilot) != reporting.pilot_comment(feedback):
                studio._invalidate_overview(tx, exp_id)
            pilot = feedback
        elif value is None:
            # Withdrawing a vote never withdraws a comment sent separately.
            if answers.pop(block_id, _UNREAD) is _UNREAD:
                return False
            if not answers and not comments and not pilot:
                tx.delete(path)
                return True
        else:
            answers[block_id] = value
        if step_id and (feedback or value is not None) and step_id not in visited:
            visited.append(step_id)
        tx.put(path, {'id': doc_id, 'expedition_id': exp_id, field: scope, 'session_id': session_id,
                      'liveParticipant': key, 'cohort': cohort, 'meeting': meeting,
                      'language': shown_language,
                      'answers': answers, 'peerAnswers': {}, 'consentVersion': consent_version,
                      'consented_at': old.get('consented_at', ts), 'visitedStepIds': visited,
                      'completed': False, 'pilotFeedback': pilot, 'stepComments': comments,
                      'liveSessionCode': code, 'started_at': old.get('started_at', ts), 'updated_at': ts})
        if academy and cohort != (room.get('cohort') or 'default'):
            # A removed group stays unassigned even if its name is reused between votes.
            change = {'cohort': cohort, 'stateVersion': int(room.get('stateVersion') or 1) + 1}
            tx.update_fields(room_path, change)
            return change
        return True

    stored = db.atomic(save)
    if isinstance(stored, dict):
        _remember_result_group(entry, stored)
    if stored is None:
        # Keep the vote on screen, but let the next poll pick up the new consent settings.
        with _LIVE_LOCK:
            if entry['course'] is course:
                entry['course'] = {**course, 'checked': 0}
    if stored is _STALE_LIVE_ROOM:
        # Another worker closed or replaced the room. Drop only the copy that saw
        # this vote, after the transaction has finished any retries.
        _forget(code, entry)
        return False
    return bool(stored)


def _submit_feedback(db, entry, course, code, key, session, body):
    """Keep feedback private to the results. It must never enter the room's votes or beamer."""
    if ('stepComment' in body) == ('pilotFeedback' in body) or 'blockId' in body:
        raise model.ElearningError('Choose or enter a valid answer.', 400)
    if body.get('consent') is not True:
        raise model.ElearningError('Sharing requires the learner’s permission on an active pilot.', 403)
    version = course['collectionVersion']
    changed = model.ElearningError('The response collection settings have changed.', 409)
    if not course['stores'] or body.get('collectionVersion') != version or session.get('answersErasedAt'):
        raise changed
    try:
        token = str(body.get('feedbackToken') or '')
        joined = len(token) <= 512 and _feedback_signer().loads(token, max_age=7 * 86400)
    except BadData:
        joined = None
    if joined != [key, session['createdAt'], version]:
        raise model.ElearningError('Sharing requires the learner’s permission on an active pilot.', 403)
    step_id = ''
    if 'stepComment' in body:
        note = body['stepComment']
        slide = _current_slide(session, course['slides'])
        if (not course['allowStepComments'] or _status(session) != 'active' or not slide
                or not isinstance(note, dict) or note.get('stepId') != slide['stepId']):
            raise changed
        step_id = slide['stepId']
        feedback = model.safe_text(note.get('comment'), 1200).strip() if isinstance(note.get('comment'), str) else ''
    else:
        if not course['collectPilotFeedback'] or _status(session) != 'ended':
            raise changed
        feedback = studio._pilot_feedback(body['pilotFeedback'])
    if not feedback:
        raise model.ElearningError('Choose a rating or write a comment.', 422, code='feedback_empty')
    if not _save_to_results(db, entry, course, code, key, session, step_id, '', None, version,
                            body.get('language'), feedback=feedback):
        raise changed
    return jsonify(ok=True, stored=True)


def public_submit_live_answer(runtime, raw_code: str):
    """POST /api/elearning/public/live/<code>/answer: one participant's answer to the current slide."""
    code = _normalize_code(raw_code)
    db = studio._store(runtime)
    _, entry = _load_session(db, code)
    with _LIVE_LOCK:
        session_doc = entry['session']
    body = studio.payload()
    feedback = current_app.config.get('XPED_ACADEMY') and ('stepComment' in body or 'pilotFeedback' in body)
    if not feedback and _status(session_doc) != 'active':
        raise model.ElearningError('Voting is not open right now.', 409)

    sid = str(request.headers.get('X-Xped-Participant') or body.get('sessionId') or '').strip()
    key = _phone_key(code, sid)
    if not key:
        raise model.ElearningError('Invalid learner session id.', 400)
    allowed, retry = limiter.check_rate_limit(
        key='elearning:live-phone:' + key, limit=PHONE_ANSWERS_PER_MINUTE, window_seconds=60,
        runtime=runtime, local_only=True,
    )
    if not allowed:
        return jsonify(error='Please wait a moment before trying again.'), 429, {'Retry-After': str(retry)}

    course = _course(db, entry)
    session_doc = _anchored(session_doc, course['slides'])
    if feedback:
        return _submit_feedback(db, entry, course, code, key, session_doc, body)
    if session_doc.get('votingLocked'):
        raise model.ElearningError('Voting is locked for this slide.', 409)
    spotlight_key = str(session_doc.get('spotlightSessionId') or '')
    if spotlight_key and key != spotlight_key:
        raise model.ElearningError('Another participant is currently presenting on the screen.', 409)
    if _touch_participant(runtime, entry, key, _network()) is None:
        raise model.ElearningError('This live session is full.', 409)

    current_slide = _current_slide(session_doc, course['slides'])
    if not current_slide:
        raise model.ElearningError('There is no active question on this slide.', 409)

    block_id = model.identifier(body.get('blockId'), 'block id')
    target_block = next((b for b in (current_slide.get('blocks') or []) if b.get('id') == block_id), None)
    if not target_block or target_block.get('type') not in _INTERACTIVE_TYPES:
        raise model.ElearningError('This question is not on the current slide.', 400)
    if block_id in _closed_questions(session_doc, current_slide):
        raise model.ElearningError('Answers to this question are closed.', 409)

    consent_version = str(body.get('collectionVersion') or '')
    collecting = (body.get('consent') is True and consent_version and course['stores']
                  and consent_version == course['collectionVersion'])
    value = body.get('value')
    plan = target_block.get('type') == 'mini_plan' and target_block['data'].get('planVersion') == 2
    if not collecting and plan and isinstance(value, dict):
        value = {'ids': value.get('ids')}
    clean_value = studio._learner_answer(target_block, value)
    if clean_value is None:
        raise model.ElearningError('Choose or enter a valid answer.', 400)
    # Nothing chosen any more, for example after unticking every choice: the phone takes its answer back.
    withdrawn = studio._no_answer(target_block['type'], clean_value)

    if plan and current_app.config.get('XPED_ACADEMY'):
        revision = body.get('planRevision')
        if revision is not None:
            if type(revision) is not int or not 0 <= revision < 2 ** 53:
                raise model.ElearningError('Choose or enter a valid answer.', 400)
            if body.get('planEpoch') != entry['epoch']:
                return jsonify(ok=False, refreshPlan=True), 409
        # A regular room runs on one worker. Use bounded locks for this
        # participant's plan only. Never hold the room lock during database I/O.
        with _PLAN_LOCKS[hash((key, block_id)) % len(_PLAN_LOCKS)]:
            return _record_vote(db, entry, course, code, key, block_id, clean_value, withdrawn, collecting,
                                consent_version, body.get('language'), revision)
    return _record_vote(db, entry, course, code, key, block_id, clean_value, withdrawn, collecting,
                        consent_version, body.get('language'))


def _record_vote(db, entry, course, code, key, block_id, clean_value, withdrawn, collecting,
                 consent_version, language, plan_revision=None):
    with _LIVE_LOCK:
        # The presenter may have closed the answers or moved on while this answer was checked: it counts only
        # when its question is still open on the slide the room sees now, so the room never sees it come in late.
        session_doc = _anchored(entry['session'], course['slides'])
        if _status(session_doc) != 'active':
            raise model.ElearningError('Voting is not open right now.', 409)
        if session_doc.get('votingLocked'):
            raise model.ElearningError('Voting is locked for this slide.', 409)
        now_slide = _current_slide(session_doc, course['slides'])
        target_block = next((block for block in (now_slide or {}).get('blocks') or [] if block.get('id') == block_id), None)
        if not target_block:
            raise model.ElearningError('This question is not on the current slide.', 400)
        if block_id in _closed_questions(session_doc, now_slide):
            raise model.ElearningError('Answers to this question are closed.', 409)
        # The newest revision wins. A withdrawal also wins a tie if two tabs
        # edited the very same snapshot. Keep that boundary after a failed save
        # so only the same private choice or a newer edit can be retried.
        previous = entry['planRevisions'].get((key, block_id))
        if previous is not None and (plan_revision is None or plan_revision < previous[0] or
                                     (plan_revision == previous[0] and not previous[1] and clean_value.get('shareDetails'))):
            return jsonify(ok=True, superseded=True, stored=False, blockId=block_id,
                           value=entry['answers'].get(block_id, {}).get(key))
        if (not withdrawn and key not in entry['answers'].get(block_id, {})
                and len(entry['answers'].get(block_id, {})) >= MAX_ANSWERS_PER_QUESTION):
            raise model.ElearningError('This question has received the most answers it can take.', 409)
        answers = entry['answers'].setdefault(block_id, {})
        if plan_revision is not None:
            entry['planRevisions'][key, block_id] = (plan_revision, clean_value['shareDetails'])
        # The latest answer moves to the end, so the newest written answers are easy to find.
        before = answers.pop(key, _UNREAD)
        if not withdrawn:
            answers[key] = clean_value
        entry['answerVersion'] += 1
        if not collecting:
            entry['stage_updates'].notify()

    stored = False
    # The version is new each time the settings change, so another version than the course's is never stored.
    if collecting:
        try:
            stored = _save_to_results(db, entry, course, code, key, session_doc, now_slide['stepId'], block_id,
                                      None if withdrawn else clean_value, consent_version, language)
        except Exception:
            # The phone hears that its answer did not arrive, so the screen does not count it either; the phone
            # sends it again. A newer answer of the same phone that arrived meanwhile stays.
            with _LIVE_LOCK:
                answers = entry['answers'].get(block_id, {})
                if (key not in answers) if withdrawn else (answers.get(key) is clean_value):
                    if before is _UNREAD:
                        answers.pop(key, None)
                    else:
                        answers[key] = before
                    entry['answerVersion'] += 1
            raise
        finally:
            # Wake the projector after the save or its rollback. The database
            # call must never hold the room lock or delay other phones.
            with _LIVE_LOCK:
                entry['stage_updates'].notify()

    extra = {}
    if (current_app.config.get('XPED_ACADEMY') and target_block.get('type') == 'balance_scale'
            and target_block.get('settings', {}).get('saveToSummary') is not False and not withdrawn):
        from lecture_processor.services.academy_private_balances import creation_grant
        extra['balanceGrant'] = creation_grant()
    return jsonify(ok=True, blockId=block_id, value=clean_value, stored=stored, **extra)
