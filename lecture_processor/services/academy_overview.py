"""Period comparisons for expeditions the signed-in Academy member may open."""
from collections import Counter, OrderedDict
from datetime import date, timedelta
from heapq import nlargest
from statistics import median
from threading import Lock
import time

from lecture_processor.domains.elearning import model, reporting
from lecture_processor.services import elearning_service as studio

# The dashboard and the course report count the same local calendar days.
ZONE = reporting.ZONE
FIELDS = ['started_at', 'updated_at', 'completed', 'cohort', 'visitedStepIds', 'stepSeconds',
          'activeTimeDisclosure', 'pilotFeedback', 'stepComments', 'liveSessionCode', 'meeting']


# Switching the group or returning to the dashboard asks for the same sessions again.
# Access to each course is still decided on every request, before these rows are used.
SESSION_ROWS_SECONDS = 45
_SESSION_ROWS_LIMIT = 8000
_session_rows = OrderedDict()
_session_lock = Lock()


def clear_session_rows():
    with _session_lock:
        _session_rows.clear()


def _period_sessions(db, exp, eid, previous, stop):
    key = (eid, reporting.response_generation(exp) or '', previous, stop)
    with _session_lock:
        entry = _session_rows.get(key)
        if entry and entry[0] > time.monotonic():
            return entry[1]
    rows = list(db.dashboard_sessions(eid, previous, stop, FIELDS, generation=reporting.response_generation(exp)))
    with _session_lock:
        _session_rows.pop(key, None)
        _session_rows[key] = (time.monotonic() + SESSION_ROWS_SECONDS, rows)
        # Bound the memory by sessions, not by courses: one busy course can outweigh many quiet ones.
        while _session_rows and sum(len(kept) for _, kept in _session_rows.values()) > _SESSION_ROWS_LIMIT:
            _session_rows.popitem(last=False)
    return rows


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
    """Retain numeric observations needed for an exact median, without retaining learner records."""
    def __init__(self):
        self.total = 0
        self.completed = 0
        self.own_pace = 0
        self.active = set()
        self.times = []

    def add(self, eid, row, step_ids):
        self.total += 1
        self.active.add(eid)
        # People in a live meeting never finish a course on their own, so they do not lower its completion.
        if not row.get('meeting'):
            self.own_pace += 1
            self.completed += bool(row.get('completed'))
        # Count only steps learners can still see, as the course report does.
        measurements = {sid: seconds for sid, seconds in reporting.measured_seconds(row).items() if sid in step_ids}
        if measurements:
            self.times.append(sum(measurements.values()))

    def summary(self):
        return dict(sessions=self.total, completed=self.completed,
                    completion=round(100 * self.completed / self.own_pace, 1) if self.own_pace else None,
                    medianSeconds=round(median(self.times)) if self.times else None,
                    measured=len(self.times), active=len(self.active))


def _stations(exp):
    return [dict(title=m.get('title') or {}, steps=len(m.get('steps') or [])) for m in exp.get('modules') or []]


def _drop(exp, transitions):
    best, change = None, 0
    for station in exp.get('modules') or []:
        if not station.get('visibleToLearners', True):
            continue
        for step in station.get('steps') or []:
            reached, left = transitions[step['id']]
            decline = left / reached if reached else 0
            if decline > change:
                change, best = decline, dict(title=step.get('title') or {}, percent=round(decline * 100, 1))
    return best


def _feedback(eid, title, row):
    pilot = row.get('pilotFeedback') or {}
    if pilot.get('comment'):
        yield dict(id=eid, title=title, comment=pilot['comment'], at=row.get('updated_at') or row['started_at'])
    for sc in row.get('stepComments') or []:
        if sc.get('comment'):
            yield dict(id=eid, title=title, comment=sc['comment'], step=sc.get('stepTitle') or '',
                       at=sc.get('createdAt') or row['started_at'])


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


def dashboard(runtime, args):
    user, db, can_create, courses = studio.accessible_expeditions(runtime)
    start, end = _period(args, reporting.local_day(studio.now()))
    days = (end - start).days + 1
    begin, stop, previous = _midnight(start), _midnight(end + timedelta(days=1)), _midnight(start - timedelta(days=days))
    cohort = args.get('cohort', '')
    current, prior = PeriodStatistics(), PeriodStatistics()
    feedback, entries, options = [], [], set()
    for eid, exp, role in courses:
        if exp.get('deleted'):
            continue
        entry = studio._summary_card(exp, role)
        entry.pop('shareToken', None)
        entry['stations'] = _stations(exp)
        entry['estimate'] = sum(m.get('estimatedMinutes') or 0 for m in exp.get('modules') or [] if m.get('visibleToLearners', True))
        entry['owner'] = exp.get('owner_email', '') if role == 'owner' else ''
        if role == 'owner' and exp.get('owner_uid') == user.get('uid'):
            entry['ownerName'] = (user.get('name') or '').strip()
        entries.append(entry)
        if role == 'translate':
            target = 'nl' if exp.get('defaultLanguage') == 'de' else 'de'
            entry['dueDate'] = (exp.get('_translationDates') or {}).get(target)
            continue
        for configured_group in model.normalize_cohort_groups((exp.get('share') or {}).get('groups')):
            if not configured_group.get('archived') and not configured_group.get('mergedInto'):
                options.add(configured_group['slug'])
        sessions = reporting.place_rows(exp, _period_sessions(db, exp, eid, previous, stop))
        group = PeriodStatistics()
        ids = [step['id'] for station in exp.get('modules') or [] if station.get('visibleToLearners', True)
               for step in station.get('steps') or []]
        station_for_step = {step['id']: station['id'] for station in exp.get('modules') or []
                            if station.get('visibleToLearners', True) for step in station.get('steps') or []}
        visible = set(ids)
        station_visits = Counter()
        incoming, lost = Counter(), Counter()
        for row in sessions:
            name = row.get('cohort') or 'default'
            options.add(name)
            if cohort and cohort != name:
                continue
            if row['started_at'] < begin:
                prior.add(eid, row, visible)
                continue
            group.add(eid, row, visible)
            current.add(eid, row, visible)
            visited = set(row.get('visitedStepIds') or [])
            station_visits.update({station_for_step[sid] for sid in visited if sid in station_for_step})
            # Compare the same sessions at both ends of each transition. A live participant reaches
            # only the slides they answered, so, as in the report, they never count as dropping off.
            for idx, sid in enumerate(ids if not row.get('meeting') else ()):
                if idx == 0 or ids[idx - 1] in visited:
                    incoming[sid] += 1
                    lost[sid] += sid not in visited
            comments = list(_feedback(eid, entry['title'], row))
            if comments:
                feedback = nlargest(6, (*feedback, *comments), key=lambda item: item['at'])
        if group.total:
            for station, summary in zip(exp.get('modules') or [], entry['stations']):
                if station.get('visibleToLearners', True) and station.get('steps'):
                    summary['reached'] = station_visits[station['id']] / group.total
        entry['metrics'] = group.summary()
        entry['drop'] = _drop(exp, {sid: (incoming[sid], lost[sid]) for sid in ids})

    return dict(canCreate=can_create, studioAdmin=studio._is_studio_admin(runtime, user),
                courses=sorted(entries, key=lambda c: c['updatedAt'], reverse=True),
                period={'from': start.isoformat(), 'to': end.isoformat()}, cohorts=sorted(options),
                current=current.summary(), previous=prior.summary(), feedback=feedback)
