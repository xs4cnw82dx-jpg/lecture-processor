"""Period comparisons for expeditions the signed-in Academy member may open."""
from collections import Counter, OrderedDict, defaultdict
from datetime import date, timedelta
from heapq import nlargest
from itertools import islice
from threading import Lock
import time

from lecture_processor.domains.elearning import model, reporting
from lecture_processor.services import elearning_live, elearning_service as studio

# The dashboard and the course report count the same local calendar days.
ZONE = reporting.ZONE
FIELDS = ['started_at', 'updated_at', 'completed', 'cohort', 'visitedStepIds', 'stepSeconds',
          'activeTimeDisclosure', 'pilotFeedback', 'stepComments', 'liveSessionCode', 'meeting']


# Authorization is checked on every request. Cached periods contain counts, time histograms
# and up to six comments per group. No participant records or answer lists are retained.
SESSION_ROWS_SECONDS = 45
_PERIOD_CACHE_LIMIT = 128
_PERIOD_CACHE_VALUES = 80_000
_periods = OrderedDict()
_session_lock = Lock()
_period_loaders = [Lock() for _ in range(16)]


def clear_session_rows():
    with _session_lock:
        _periods.clear()


def _midnight(day):
    return reporting.local_midnight(day)


def _period(args, today):
    try:
        if args.get('from') or args.get('to'):
            start, end = (date.fromisoformat(args[key]) for key in ('from', 'to'))
            if not 0 <= (end - start).days < 365 or end > today:
                raise ValueError
        else:
            days = int(args.get('days', 30))
            if days not in (7, 30, 90):
                raise ValueError
            end, start = today, today - timedelta(days=days - 1)
    except (KeyError, TypeError, ValueError):
        raise model.ElearningError('Choose a valid dashboard period.', 400) from None
    return start, end


class PeriodStatistics:
    """Merge course and group counts without losing the exact median across courses."""
    def __init__(self):
        self.total = self.completed = self.own_pace = 0
        self.active = set()
        self.times = Counter()

    def add(self, eid, row, active_seconds):
        self.total += 1
        self.active.add(eid)
        if not row.get('meeting'):
            self.own_pace += 1
            self.completed += bool(row.get('completed'))
        if active_seconds:
            self.times[active_seconds] += 1

    def merge(self, other):
        self.total += other.total
        self.completed += other.completed
        self.own_pace += other.own_pace
        self.active.update(other.active)
        self.times.update(other.times)

    def summary(self):
        measured = self.times.total()
        middle = None
        if measured:
            low, high = (measured - 1) // 2, measured // 2
            count, left = 0, None
            for seconds, frequency in sorted(self.times.items()):
                count += frequency
                if count > low and left is None:
                    left = seconds
                if count > high:
                    middle = round((left + seconds) / 2)
                    break
        return dict(sessions=self.total, ownPaceSessions=self.own_pace, completed=self.completed,
                    completion=round(100 * self.completed / self.own_pace, 1) if self.own_pace else None,
                    medianSeconds=middle, measured=measured, active=len(self.active))


class CoursePeriod:
    def __init__(self):
        self.current, self.previous = PeriodStatistics(), PeriodStatistics()
        self.reached, self.incoming, self.lost = Counter(), Counter(), Counter()
        self.feedback = []
        self.latest = 0
        self.meetings = {}

    def merge(self, other):
        self.current.merge(other.current)
        self.previous.merge(other.previous)
        self.reached.update(other.reached)
        self.incoming.update(other.incoming)
        self.lost.update(other.lost)
        self.feedback = nlargest(6, (*self.feedback, *other.feedback), key=lambda item: item['at'])

    def size(self):
        return (1 + len(self.current.times) + len(self.previous.times) + len(self.reached)
                + len(self.incoming) + len(self.lost) + len(self.feedback) + len(self.meetings))


def _collect_period(exp, rows, begin, groups):
    eid = exp['id']
    stations = {step['id']: station['id'] for station in exp.get('modules') or [] if station.get('visibleToLearners', True)
                for step in station.get('steps') or []}
    following = dict(zip(stations, list(stations)[1:]))
    first = next(iter(stations), None)
    for row in reporting.iter_placed_rows(exp, rows):
        # A hybrid course can have both kinds in the same group. Keep them separate
        # while scanning once, so changing either filter can reuse this period.
        key = (row['cohort'], 'live' if row.get('meeting') else 'self')
        if key not in groups:
            groups[key] = CoursePeriod()
        group = groups[key]
        meeting = row.get('meeting')
        seconds = 0 if meeting else sum(t for sid, t in reporting.measured_seconds(row).items() if sid in stations)
        started = row.get('started_at') or row.get('updated_at') or 0
        if begin is not None and started < begin:
            group.previous.add(eid, row, seconds)
            continue
        group.current.add(eid, row, seconds)
        if meeting and model.MEETING_ID_RE.fullmatch(meeting):
            live = group.meetings.setdefault(meeting, dict(meeting=meeting, at=started, sessions=0))
            live['sessions'] += 1
            live['at'] = min(live['at'], started)
            code = row.get('liveSessionCode')
            if code and meeting.endswith('-' + str(code).lower()):
                live['liveSessionCode'] = code
        else:
            group.latest = max(group.latest, started)
        visited = stations.keys() & (row.get('visitedStepIds') or ())
        group.reached.update({stations[sid] for sid in visited})
        if first and not row.get('meeting'):
            # A self-paced learner enters the first transition and those following their visited steps.
            targets = [first, *(following[sid] for sid in visited if sid in following)]
            group.incoming.update(targets)
            group.lost.update(sid for sid in targets if sid not in visited)
        for item in _feedback(eid, exp.get('title', ''), row):
            group.feedback = nlargest(6, (*group.feedback, item), key=lambda entry: entry['at'])


def _period_key(exp, previous, begin, stop, configured):
    share = exp.get('share') or {}
    # Group moves, removed comments and meeting erasure can change a summary without
    # editing course content. Every worker reads the current assignments and erasure marker.
    links = model.normalize_meetings(share.get('meetings'), configured)
    return (exp['id'], exp.get('revision'), exp.get('title'), reporting.response_generation(exp), exp.get('_overviewChange'),
            previous, begin, stop,
            tuple((g['slug'], g.get('mergedInto')) for g in configured), tuple(sorted(links.items())))


def _cached(key):
    with _session_lock:
        entry = _periods.get(key)
        if entry and entry[0] > time.monotonic():
            _periods.move_to_end(key)
            return entry[2]
    return None


def _remember(key, value):
    size = 1 + sum(group.size() for group in value.values())
    with _session_lock:
        now = time.monotonic()
        for old in [old for old, (until, _, _) in _periods.items() if until <= now]:
            del _periods[old]
        if size <= _PERIOD_CACHE_VALUES:
            _periods[key] = (now + SESSION_ROWS_SECONDS, size, value)
            while len(_periods) > _PERIOD_CACHE_LIMIT or sum(entry[1] for entry in _periods.values()) > _PERIOD_CACHE_VALUES:
                _periods.popitem(last=False)


def _course_period(db, exp, previous, begin, stop, configured):
    key = _period_key(exp, previous, begin, stop, configured)
    with _period_loaders[hash(key) % len(_period_loaders)]:
        if (value := _cached(key)) is None:
            rows = db.dashboard_sessions(exp['id'], previous, stop, FIELDS, generation=reporting.response_generation(exp))
            value = {}
            _collect_period(exp, rows, begin, value)
            _remember(key, value)
        return value


def _result_rows(db, field, values, previous, stop, remaining):
    fields = [*FIELDS, 'expedition_id', 'statisticsScope']
    if previous is not None:
        return db.dashboard_periods(values, previous, stop, fields, limit=remaining + 1)
    return db.stream('elearning_responses', field, values, 'in', limit=remaining + 1, fields=fields)


def _results_periods(db, courses, configured, previous=None, begin=None, stop=None):
    """Reuse per-course summaries and batch the missing ones on existing indexes.

    The read budget includes cached sessions, plus one comparison period for
    date filters. Reject an oversized report instead of truncating a group.
    """
    summaries, pending = {}, defaultdict(list)
    remaining = studio.REPORT_ROW_LIMIT * (2 if previous is not None else 1)
    keys = {eid: _period_key(exp, previous, begin, stop, configured[eid]) for eid, exp in courses.items()}
    lock = hash((tuple(sorted(keys)), begin, stop)) % len(_period_loaders)
    with _period_loaders[lock]:
        for eid, key in keys.items():
            value = _cached(key)
            if value is None:
                # A range uses the course/date index. Without dates the current
                # generation can be selected directly, even during a reset.
                field, scope = reporting.response_scope(courses[eid]) if previous is None else ('expedition_id', eid)
                pending[field].append((scope, eid))
                summaries[eid] = {}
            else:
                summaries[eid] = value
                remaining -= sum(g.current.total + g.previous.total for g in value.values())
        if remaining < 0:
            _too_large()
        for field, missing in pending.items():
            for offset in range(0, len(missing), 30):
                batch = dict(missing[offset:offset + 30])
                rows = iter(_result_rows(db, field, list(batch), previous, stop, remaining))
                while chunk := list(islice(rows, 256)):
                    remaining -= len(chunk)
                    if remaining < 0:
                        _too_large()
                    by_course = defaultdict(list)
                    for row in chunk:
                        eid = row.get('expedition_id')
                        if eid and batch.get(row.get(field)) == eid:
                            generation = reporting.response_generation(courses[eid])
                            if not generation or row.get('statisticsScope') == generation:
                                by_course[eid].append(row)
                    for eid, selected in by_course.items():
                        _collect_period(courses[eid], selected, begin, summaries[eid])
                for eid in batch.values():
                    _remember(keys[eid], summaries[eid])
    if any(sum(g.current.total for g in value.values()) > studio.REPORT_ROW_LIMIT for value in summaries.values()):
        _too_large()
    return summaries


def _too_large():
    raise model.ElearningError('This report has too many sessions to show at once. Choose a shorter period.',
                               422, code='report_too_large')


def _activity(counts, cohort, name, mode, rooms):
    if mode == 'self' and counts.current.total:
        yield dict(cohort=cohort, name=name, at=counts.latest, sessions=counts.current.total,
                   completed=counts.current.completed, medianSeconds=counts.current.summary()['medianSeconds'])
    for live in counts.meetings.values():
        card = dict(cohort=cohort, name=name, at=live['at'], sessions=live['sessions'], meeting=live['meeting'])
        rooms.append((live, card))
        yield card


def _presentation_times(db, courses, rooms):
    # Clocks change while the presenter advances. Never write into a cached group.
    selected = ((eid, row) for eid, meetings in rooms.items() for row, _ in meetings)
    durations = elearning_live.meeting_times_for_courses(db, courses, selected)
    for eid, meetings in rooms.items():
        if not meetings:
            continue
        visible = {step['id'] for station in courses[eid].get('modules') or [] if station.get('visibleToLearners', True)
                   for step in station.get('steps') or []}
        for row, card in meetings:
            per_step = durations.get(eid, {}).get(row['meeting'], {})
            card['presentationSeconds'] = round(sum(t for sid, t in per_step.items() if sid in visible), 3) or None


def _stations(exp):
    return [dict(title=m.get('title') or {}, steps=len(m.get('steps') or [])) for m in exp.get('modules') or []]


def _drop(exp, incoming, lost):
    best, change = None, 0
    for station in exp.get('modules') or []:
        if not station.get('visibleToLearners', True):
            continue
        for step in station.get('steps') or []:
            reached, left = incoming[step['id']], lost[step['id']]
            decline = left / reached if reached else 0
            if decline > change:
                change, best = decline, dict(title=step.get('title') or {}, percent=round(decline * 100, 1))
    return best


def _feedback(eid, title, row):
    comment = reporting.pilot_comment(row.get('pilotFeedback'))
    if comment:
        yield dict(id=eid, title=title, comment=comment, at=row.get('updated_at') or row.get('started_at') or 0)
    for sc in row.get('stepComments') or []:
        if sc.get('comment'):
            yield dict(id=eid, title=title, comment=sc['comment'], step=sc.get('stepTitle') or '',
                       at=sc.get('createdAt') or row.get('started_at') or 0)


def navigation(runtime):
    user, db, can_create, courses = studio.accessible_expeditions(runtime)
    admin = studio._is_studio_admin(runtime, user)
    items, people = [], set()
    for eid, exp, role in courses:
        if exp.get('deleted'):
            continue
        items.append(dict(type='course', course=eid, title=exp.get('title', ''), role=role))
        if role == 'owner':
            people.update(exp.get('members') or {})
        for station in exp.get('modules') or []:
            steps = station.get('steps') or []
            for kind, item, sid in [('station', station, steps[0]['id'] if steps else ''),
                                    *(('step', step, step['id']) for step in steps)]:
                titles = {k: v for k, v in (item.get('title') or {}).items() if k in ('nl', 'de') and v}
                if titles:
                    items.append(dict(type=kind, course=eid, parent=exp.get('title', ''), labels=titles,
                                      role=role, station=station['id'], step=sid))
    if admin:
        people.update(row['email'] for row in db.list('academy_authors', limit=None, fields=['email']) if row.get('email'))
    return dict(canCreate=can_create, studioAdmin=admin, items=items, people=sorted(people) if admin else [])


def _translation_date(course):
    target = 'nl' if course.get('defaultLanguage') == 'de' else 'de'
    return (course.get('_translationDates') or {}).get(target)


def translations(runtime):
    _, db, _, courses = studio.accessible_expeditions(runtime)
    items, assigned, waiting = [], {}, {}
    for eid, course, role in courses:
        if course.get('deleted') or course.get('archivedAt'):
            continue
        summary = studio.current_summary(course)
        item = dict(id=eid, title=course.get('title', ''), role=role,
                    deliveryMode=course.get('deliveryMode', 'elearning'),
                    coverMedia=summary['coverMedia'] if summary else model.course_cover(course),
                    defaultLanguage=course.get('defaultLanguage', 'nl'), enabledLanguages=course.get('enabledLanguages') or ['nl'],
                    languageCoverage=summary['languageCoverage'] if summary else studio._coverage(course),
                    dueDate=_translation_date(course))
        items.append(item)
        target = 'nl' if item['defaultLanguage'] == 'de' else 'de'
        if target in item['enabledLanguages']:
            continue
        # Without a current summary the listing has read the whole course already.
        full = None if summary else course
        if role == 'translate' or 'translate' in (course.get('members') or {}).values():
            assigned[eid] = item, target, full
        else:
            waiting[eid] = item, target, full
    linked = set(_translator_links(db, waiting))
    for eid, task in waiting.items():
        item = task[0]
        if eid in linked or item['dueDate']:
            assigned[eid] = task
            # Clearing the date only moves unassigned work back to the optional list.
            if eid not in linked and item['role'] == 'owner':
                item['deadlineOnly'] = True
    _waiting_languages(db, assigned)
    return dict(courses=items)


def _waiting_languages(db, assigned):
    """Stored summaries count enabled languages. Read the missing texts together, only for pending work."""
    ids = list(assigned)
    for start in range(0, len(ids), 30):
        batch = ids[start:start + 30]
        paths = [studio._exp_path(eid) for eid in batch if assigned[eid][2] is None]
        texts = db.get_many(paths, fields=['defaultLanguage', 'enabledLanguages', 'startPage', 'modules']) if paths else {}
        for eid in batch:
            item, target, full = assigned[eid]
            course = full or texts.get(studio._exp_path(eid))
            if course:
                item['pendingLanguages'] = [target]
                item['languageCoverage'] = model.compute_language_coverage(course, canonical_source=True, extra_languages=(target,))


def _translator_links(db, waiting):
    """A translator link can be at work before its language is switched on."""
    ids = list(waiting)
    for start in range(0, len(ids), 30):
        for grant in db.list('elearning_grants', 'expedition_id', ids[start:start + 30], 'in', limit=None,
                             fields=['expedition_id', 'target_language', 'revoked']):
            eid = grant.get('expedition_id')
            if eid in waiting and not grant.get('revoked') and grant.get('target_language') == waiting[eid][1]:
                yield eid


def dashboard(runtime, args):
    user, db, can_create, courses = studio.accessible_expeditions(runtime)
    view = args.get('view')
    work, results = view == 'work', view == 'results'
    kind = args.get('kind') if results else None
    if kind and kind not in ('self', 'live'):
        raise model.ElearningError('Choose a valid session type.', 400)
    today = reporting.local_day(studio.now())
    start, end = _period(args, today)
    days = (end - start).days + 1
    begin, stop, previous = _midnight(start), _midnight(end + timedelta(days=1)), _midnight(start - timedelta(days=days))
    cohort = args.get('cohort', '')
    current, prior = PeriodStatistics(), PeriodStatistics()
    feedback, entries, options = [], [], set()
    courses = [(eid, exp, role) for eid, exp, role in courses if not exp.get('deleted')
               and not ((work or results) and exp.get('archivedAt')) and not (results and role == 'translate')]
    allowed = {eid: exp for eid, exp, role in courses if not work and role != 'translate'}
    groups_by_course = {eid: model.normalize_cohort_groups((exp.get('share') or {}).get('groups'))
                        for eid, exp in allowed.items()}
    all_time = results and not any(args.get(k) for k in ('days', 'from', 'to'))
    if results:
        dates = () if all_time else (previous, begin, stop)
        periods = _results_periods(db, allowed, groups_by_course, *dates)
    names, rooms = defaultdict(set), defaultdict(list)
    for eid, exp, role in courses:
        entry = studio._summary_card(exp, role)
        entry.pop('shareToken', None)
        entries.append(entry)
        if not results:
            entry['owner'] = exp.get('owner_email', '') if role == 'owner' else ''
            if role == 'owner' and exp.get('owner_uid') == user.get('uid'):
                entry['ownerName'] = (user.get('name') or '').strip()
            entry['dueDate'] = _translation_date(exp)
        if work:
            continue  # Resuming work never needs participant data or a course outline.
        if not results:
            entry['stations'] = _stations(exp)
        entry['estimate'] = sum(m.get('estimatedMinutes') or 0 for m in exp.get('modules') or [] if m.get('visibleToLearners', True))
        if role == 'translate':
            continue
        configured = groups_by_course[eid]
        options.update(g['slug'] for g in configured if not g.get('archived') and not g.get('mergedInto'))
        labels = {g['slug']: g['name'] for g in configured}
        if results:
            entry['activity'] = []
            for slug, label in labels.items():
                names[slug].add(label)
        groups = periods[eid] if results else _course_period(db, exp, previous, begin, stop, configured)
        group = CoursePeriod()
        for (name, mode), counts in groups.items():
            options.add(name)
            if (not cohort or name == cohort) and (not kind or mode == kind):
                group.merge(counts)
                if results:
                    entry['activity'].extend(_activity(counts, name, labels.get(name, ''), mode, rooms[eid]))
        current.merge(group.current)
        prior.merge(group.previous)
        if not results and group.current.total:
            for station, summary in zip(exp.get('modules') or [], entry['stations']):
                if station.get('visibleToLearners', True) and station.get('steps'):
                    summary['reached'] = group.reached[station['id']] / group.current.total
        entry['metrics'] = group.current.summary()
        entry['drop'] = _drop(exp, group.incoming, group.lost)
        feedback = nlargest(6, (*feedback, *group.feedback), key=lambda item: item['at'])

    response = dict(canCreate=can_create, studioAdmin=studio._is_studio_admin(runtime, user),
                    courses=sorted(entries, key=lambda c: c['updatedAt'], reverse=True))
    if not work:
        response.update(period={'from': start.isoformat(), 'to': end.isoformat()}, cohorts=sorted(options),
                        current=current.summary(), previous=prior.summary(), feedback=feedback)
    if results:
        _presentation_times(db, allowed, rooms)
        response['cohortNames'] = {slug: ' / '.join(sorted(names[slug])) for slug in options if names[slug]}
        response['period']['all'] = all_time
    return response
