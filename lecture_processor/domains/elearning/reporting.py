"""Course reports over consented response rows and the current course outline."""
from collections import Counter
from datetime import date, datetime, time, timedelta
import json
import math
from zoneinfo import ZoneInfo

from lecture_processor.domains.elearning import balance, mini_plan, model


MAX_STEP_SECONDS = 4 * 60 * 60
MAX_REVISION_WEEKS = 52
# Reports, downloads and the dashboard all count Dutch calendar days.
ZONE = ZoneInfo('Europe/Amsterdam')


def local_midnight(day):
    return datetime.combine(day, time.min, ZONE).timestamp()


def local_day(ts):
    return datetime.fromtimestamp(ts, ZONE).date()


def local_iso(ts):
    if isinstance(ts, bool) or not isinstance(ts, (int, float)) or not ts:
        return ''
    try:
        return datetime.fromtimestamp(ts, ZONE).isoformat(timespec='seconds')
    except (ValueError, OverflowError, OSError):
        return ''


def response_generation(course):
    return (course.get('_statisticsReset') or {}).get('version')


def response_scope(course):
    """Existing courses use their original index until their first statistics reset."""
    version = response_generation(course)
    return ('statisticsScope', version) if version else ('expedition_id', course['id'])


def period_bounds(args, now):
    """Return [start, end) for whole local days: 'from' through 'to' inclusive, the last N days with today, or this quarter."""
    def midnight(key):
        try:
            day = date.fromisoformat(args.get(key, ''))
            if key == 'to':
                day += timedelta(days=1)
            return local_midnight(day)
        except (ValueError, OverflowError, OSError):
            return None

    start, end = midnight('from'), midnight('to')
    if start is None and end is None and args.get('days') in ('1', '7', '30', '90'):
        start = local_midnight(local_day(now) - timedelta(days=int(args['days']) - 1))
    elif start is None and end is None and args.get('days') == 'quarter':
        today = local_day(now)
        start = local_midnight(today.replace(month=(today.month - 1) // 3 * 3 + 1, day=1))
    return start, end


def meeting_id(row):
    """Academy meetings used to be stored as a group name or just a session code."""
    if row.get('meeting'):
        return str(row['meeting'])
    group = str(row.get('cohort') or '')
    if model.MEETING_ID_RE.fullmatch(group):
        return group
    if row.get('liveSessionCode'):
        day = local_day(row.get('started_at') or row.get('updated_at') or 0)
        return f"live-{day:%Y%m%d}-{str(row['liveSessionCode']).lower()}"
    return ''


def cohort_path(slug, by_slug):
    """Follow a printed link's original group to its current report destination."""
    path = []
    while slug not in path and by_slug[slug].get('mergedInto'):
        path.append(slug)
        slug = by_slug[slug]['mergedInto']
    path.append(slug)
    return path


def iter_placed_rows(course, rows):
    """Give every session the group and the live meeting it belongs to now. Nothing stored changes."""
    share = course.get('share') or {}
    groups = model.normalize_cohort_groups(share.get('groups'))
    by_slug = {group['slug']: group for group in groups}
    merged = {slug: cohort_path(slug, by_slug)[-1] for slug, group in by_slug.items() if group.get('mergedInto')}
    linked = model.normalize_meetings(share.get('meetings'), groups)
    for row in rows:
        group = str(row.get('cohort') or 'default')
        meeting = meeting_id(row)
        # Earlier live sessions used their code as a group name.
        group = linked.get(meeting) or ('default' if model.MEETING_ID_RE.fullmatch(group) else group)
        yield {**row, 'cohort': merged.get(group, group), 'meeting': meeting}


def answer_present(block, value):
    """Distinguish a cleared selection from a submitted answer, including a score of zero."""
    if value in (None, '', [], {}):
        return False
    if isinstance(value, str):
        return bool(value.strip())
    if isinstance(value, list):
        return any(isinstance(item, str) and item.strip() for item in value)
    if isinstance(value, dict):
        kind = block.get('type')
        if kind == 'balance_scale':
            # A stored score survives removal of its factor from the current course.
            scores = balance.scores(value)
            return bool(scores['factors'] or scores['own'])
        if kind == 'mini_plan':
            return any(value.get(key) for key in ('ids', 'custom', 'selected', 'customGoal'))
        if kind == 'profile_form':
            return any(value.values())
    return True


def _permitted_plans(blocks, rows):
    """Apply the writing choice before any report or download, including the raw workbook sheet."""
    plans = {bid: b['data'] for bid, b in blocks.items()
             if b['type'] == 'mini_plan' and b.get('data', {}).get('planVersion') == 2}
    if not plans:
        return rows
    result = []
    for row in rows:
        answers = row.get('answers') or {}
        filtered = {bid: mini_plan.shared_answer(plans[bid], answers[bid], historical=True)
                    for bid in plans.keys() & answers.keys()}
        result.append({**row, 'answers': {**answers, **filtered}} if filtered else row)
    return result


def place_rows(course, rows):
    """Remove cleared answers from the Academy report and its downloads, keeping attendance."""
    blocks = {b['id']: b for mod in course.get('modules', []) for step in mod.get('steps', [])
              for b in step.get('blocks', [])}
    placed = _permitted_plans(blocks, list(iter_placed_rows(course, rows)))
    for row in placed:
        answers = row.get('answers') or {}
        cleared = {key for key, value in answers.items() if not answer_present(blocks.get(key, {}), value)}
        if cleared:
            row['answers'] = {key: value for key, value in answers.items() if key not in cleared}
    return placed


def meeting_summary(rows):
    """Every live meeting in these sessions, newest first. Live participants answer; they do not finish a course."""
    meetings = {}
    for row in rows:
        if row.get('meeting'):
            entry = meetings.setdefault(row['meeting'], {'id': row['meeting'], 'group': row['cohort'], 'participants': 0, 'answered': 0, 'at': None})
            entry['participants'] += 1
            entry['answered'] += bool(row.get('answers'))
            stamp = row.get('started_at') or row.get('updated_at') or 0
            entry['at'] = min(entry['at'] or stamp, stamp)
    # Timestamps are rounded to the hour. Break ties in the same order as
    # the results list so the workbook numbers do not depend on read order.
    return sorted(meetings.values(), key=lambda entry: (-(entry['at'] or 0), entry['id']))


def _gave_answer(row, wanted):
    """'block:question:option' matches people who chose that option in the background questions."""
    block, _, rest = wanted.partition(':')
    question, _, option = rest.partition(':')
    answer = (row.get('answers') or {}).get(block)
    chosen = answer.get(question) if isinstance(answer, dict) else None
    return isinstance(chosen, list) and option in chosen


def filter_responses(rows, args, now, *, compare_groups=False):
    named = set(filter(None, args.getlist('cohort'))) if 'cohort' in args else set()
    meetings = {name for name in named if model.MEETING_ID_RE.fullmatch(name)}
    if 'meeting' in args:
        meetings.update(filter(None, args.getlist('meeting')))
    cohorts = set() if compare_groups else named - meetings
    kind = args.get('kind') or ''
    wanted = args.get('answer') or ''
    language = (args.get('language') or '').lower()
    start, end = period_bounds(args, now)
    def matches(row):
        stamp = row.get('started_at') or row.get('updated_at') or 0
        return ((not cohorts or (row.get('cohort') or 'default') in cohorts)
                and (not meetings or row.get('meeting') in meetings)
                and (kind not in ('live', 'self') or bool(row.get('meeting')) == (kind == 'live'))
                and (not wanted or _gave_answer(row, wanted))
                and (not language or row.get('language') == language)
                and (start is None or stamp >= start)
                and (end is None or stamp < end))
    return [row for row in rows if matches(row)]


def merge_seconds(stored, reported, steps):
    merged = {sid: min(value, MAX_STEP_SECONDS) for sid, value in (stored or {}).items()
              if sid in steps and type(value) is int and value > 0}
    if isinstance(reported, dict):
        for sid, value in reported.items():
            if sid not in steps or type(value) not in (int, float) or value < 1:
                continue
            if type(value) is float and not math.isfinite(value):
                continue
            merged[sid] = max(merged.get(sid, 0), int(min(value, MAX_STEP_SECONDS)))
    return merged


def measured_seconds(row):
    if row.get('meeting') or row.get('activeTimeDisclosure') != 1:
        return {}
    return {sid: min(seconds, MAX_STEP_SECONDS) for sid, seconds in (row.get('stepSeconds') or {}).items()
            if type(seconds) is int and seconds > 0}


def quartiles(values):
    ordered = sorted(v for v in values if v > 0)
    if not ordered:
        return None

    def at(fraction):
        position = (len(ordered) - 1) * fraction
        low, high = math.floor(position), math.ceil(position)
        return round(ordered[low] + (ordered[high] - ordered[low]) * (position - low))

    return {'median': at(.5), 'p25': at(.25), 'p75': at(.75), 'count': len(ordered)}


def _monday(ts):
    day = local_day(ts)
    return day - timedelta(days=day.weekday())


def record_public_revision(course, ts):
    """Keep a bounded, non-personal marker for the last public revision of each local week."""
    if not (course.get('share') or {}).get('enabled'):
        return
    week = _monday(ts).isoformat()
    markers = {entry['week']: entry for entry in course.get('publicRevisionWeeks', [])}
    markers[week] = {'week': week, 'revision': course.get('revision', 1), 'at': int(ts)}
    course['publicRevisionWeeks'] = [markers[key] for key in sorted(markers)[-MAX_REVISION_WEEKS:]]


def weekly_activity(rows, markers, now, since, until):
    started, own_pace, completed = Counter(), Counter(), Counter()
    for row in rows:
        stamp = row.get('started_at') or row.get('updated_at')
        if stamp:
            week = _monday(stamp)
            started[week] += 1
            # Live attendance contributes to starts, but only independent learners can finish.
            if not row.get('meeting'):
                own_pace[week] += 1
                if row.get('completed'):
                    completed[week] += 1
    if not started:
        return []
    end = _monday(min(now, until - 1) if until is not None else now)
    first = max(_monday(since) if since else min(started), end - timedelta(weeks=25))
    marks = {entry['week']: entry for entry in markers if (not since or entry['at'] >= since) and (not until or entry['at'] < until)}
    result = []
    while first <= end:
        key = first.isoformat()
        # Match the rounding used in the report summary, including halfway points.
        rate = round(completed[first] / own_pace[first] * 100, 1) if own_pace[first] else None
        result.append({'week': key, 'started': started[first], 'ownPaceSessions': own_pace[first],
                       'completed': completed[first], 'completionRate': rate, 'revision': marks.get(key)})
        first += timedelta(weeks=1)
    return result


# Questions with a total of their own in the report, and every question an export lists.
REPORTED_TYPES = ('mcq', 'image_choice', 'myth_fact', 'scale', 'wordcloud', 'ranking', 'reflection',
                  'balance_scale', 'mini_plan', 'profile_form')
ANSWERED_TYPES = REPORTED_TYPES + ('hotspot',)


def plan_results(values):
    """Author report for Miniplan 2.0, after placement, consent checks and report filters.

    An action can count even when the learner keeps every word private. Keep each shared set
    of answers with its action, without exposing participant IDs or linking unrelated actions.
    As for reflections, show up to 50 examples here. The workbook contains all shared answers.
    """
    counts = Counter()
    shared = []
    written = 0
    for value in values:
        # _permitted_plans already reconciled stable IDs and dropped any answers for unselected actions.
        counts.update(value['ids'])
        if value.get('shareDetails') is not True:
            continue
        actions = dict.fromkeys(value['ids'], '')
        actions.update({f'own:{idx}': text for idx, text in enumerate(value['custom'])})
        details = {}
        for item in value['details']:
            details.setdefault(item['actionId'], []).append({'questionId': item['questionId'], 'text': item['text']})
        for key, custom in actions.items():
            if custom or key in details:
                written += 1
                if len(shared) < 50:
                    shared.append({'actionId': key, 'custom': custom, 'details': details.get(key, [])})
    return {'type': 'mini_plan', 'count': len(values), 'counts': dict(counts),
            'sharedActions': shared, 'sharedActionCount': written}


def _grade(block, answer):
    data = block.get('data') or {}
    if answer in (None, '', []):
        # Unticking every option leaves no answer, so there is nothing to grade.
        return None
    if block['type'] == 'myth_fact':
        return answer == data.get('correctAnswer', 'myth')
    if block['type'] in ('mcq', 'image_choice') and data.get('graded', block['type'] == 'mcq'):
        options = {opt['id']: opt.get('isCorrect') for opt in data.get('options', [])}
        correct = {key for key, right in options.items() if right}
        selected = answer if isinstance(answer, list) else [answer]
        # An earlier version may have offered choices outside today's answer key.
        if not correct or not all(isinstance(choice, str) and choice in options for choice in selected):
            return None
        if (block.get('settings') or {}).get('allowMultiple'):
            return set(selected) == correct
        # A previous version may have allowed several choices. No single
        # selection represents that answer, regardless of the stored order.
        if len(set(selected)) != 1:
            return None
        return selected[0] in correct
    return None


def visible_modules(course):
    """The stations learners can open. A hidden station has no reach or drop-off of its own."""
    return [module for module in course.get('modules', []) if module.get('visibleToLearners', True)]


def route_steps(modules):
    """Use the first occurrence of an old repeated step ID for progress and timing only."""
    # The technical sheet also lists hidden steps. A hidden copy of a visible
    # step cannot take the time assigned to it on the learner's route.
    visible = {step['id'] for m in modules if m.get('visibleToLearners', True) for step in m.get('steps', [])}
    seen = set()
    for module in modules:
        steps = []
        for step in module.get('steps', []):
            if step['id'] not in seen and (module.get('visibleToLearners', True) or step['id'] not in visible):
                seen.add(step['id'])
                steps.append(step)
        yield module, steps


class PresentationTimes:
    """One clock per selected meeting. Only recorded intervals on the current route count."""

    def __init__(self, rows, station_of, times):
        selected = {row['meeting'] for row in rows if row.get('meeting')}
        self.meeting_count = len(selected)
        self.by_meeting = {}
        self.seconds = Counter()
        self.step_counts = Counter()
        self.station_counts = Counter()
        for meeting, steps in (times or {}).items():
            if meeting not in selected:
                continue
            visible = {sid: value for sid, value in steps.items() if sid in station_of}
            if visible:
                self.by_meeting[meeting] = visible
                self.seconds.update(visible)
                self.step_counts.update(visible.keys())
                self.station_counts.update({station_of[sid] for sid in visible})

    def total(self, ids):
        # The room clock stores milliseconds. A missing measurement is not a zero.
        return round(sum(self.seconds[sid] for sid in ids), 3) or None


def course_metrics(course, rows, funnel, block_stats, presentation_times=None):
    """Reach, progression and drop-off use sets of the same sessions, even when steps were skipped.

    Only stations learners can see are in the route. Someone in a live meeting reaches only the
    slides they answered, so they count for reach and answers but not for continuing or dropping off.
    """
    route = list(route_steps(visible_modules(course)))
    order = [step for _, steps in route for step in steps]
    positions = {step['id']: n for n, step in enumerate(order)}
    station_of = {step['id']: n for n, (_, steps) in enumerate(route, 1) for step in steps}
    room = PresentationTimes(rows, station_of, presentation_times)
    if len(funnel) > len(positions):
        first = {}
        for line in funnel:
            first.setdefault(line['stepId'], line)
        funnel[:] = first.values()
    visitors = {sid: set() for sid in positions}
    own_visitors = {sid: set() for sid in positions}
    continued = {sid: set() for sid in positions}
    comments, scores, graded = Counter(), Counter(), Counter()
    step_times = {sid: [] for sid in positions}
    station_times = {n: [] for n in range(1, len(route) + 1)}
    course_times = []
    correct_by_block, answered_by_block = Counter(), Counter()
    # Answers keep counting for every question, also on a station that is hidden now.
    questions = {block['id']: (step['id'], block)
                 for module in course.get('modules', []) for step in module.get('steps', [])
                 for block in step.get('blocks', []) if block['type'] in ('myth_fact', 'mcq', 'image_choice')}
    for ordinal, row in enumerate(rows):
        visited = positions.keys() & (row.get('visitedStepIds') or [])
        furthest = max((positions[sid] for sid in visited), default=-1)
        own_pace = not row.get('meeting')
        # Index the recorded intervals once, instead of scanning all sessions for each step.
        totals = Counter()
        for sid, seconds in measured_seconds(row).items():
            if sid in station_of:
                step_times[sid].append(seconds)
                totals[station_of[sid]] += seconds
        if totals:
            course_times.append(sum(totals.values()))
            for n, seconds in totals.items():
                station_times[n].append(seconds)
        for sid in visited:
            visitors[sid].add(ordinal)
            if own_pace:
                own_visitors[sid].add(ordinal)
                if row.get('completed') or positions[sid] < furthest:
                    continued[sid].add(ordinal)
        for note in row.get('stepComments') or []:
            if note.get('comment'):
                comments[note.get('stepId')] += 1
        for bid, answer in (row.get('answers') or {}).items():
            if bid in questions:
                sid, block = questions[bid]
                correct = _grade(block, answer)
                if correct is not None:
                    scores[sid] += int(correct)
                    graded[sid] += 1
                    correct_by_block[bid] += int(correct)
                    answered_by_block[bid] += 1
    for bid, count in answered_by_block.items():
        block_stats[bid]['gradedAnswers'] = count
        block_stats[bid]['correctAnswers'] = correct_by_block[bid]
    previous = None
    for line in funnel:
        sid = line['stepId']
        if sid not in positions:
            continue
        measured = step_times[sid]
        bins = Counter(seconds // 30 * 30 for seconds in measured)
        # `lost` and `ownReached` are the people on their own route; `reached` counts everyone.
        line.update(reached=len(visitors[sid]), continued=len(continued[sid]), lost=len(own_visitors[sid] - continued[sid]),
                    ownReached=len(own_visitors[sid]),
                    previousReached=len(previous) if previous is not None else None,
                    lostFromPrevious=len(previous - own_visitors[sid]) if previous is not None else None,
                    comments=comments[sid], correctAnswers=scores[sid], gradedAnswers=graded[sid],
                    estimatedMinutes=order[positions[sid]].get('estimatedMinutes'),
                    time=quartiles(measured), activeSecondsTotal=sum(measured),
                    presentationSeconds=room.total([sid]), timedMeetings=room.step_counts[sid],
                    timeHistogram=[{'fromSeconds': start, 'sessionCount': bins[start]} for start in sorted(bins)])
        previous = own_visitors[sid]
    stations = []
    for n, (module, steps) in enumerate(route, 1):
        ids = [step['id'] for step in steps]
        reached = set().union(*(visitors[sid] for sid in ids))
        # An unfinished learner stops at just their furthest visited step. Someone
        # can finish or reach a later station without visiting this station's last step.
        stopped = sum(len(own_visitors[sid]) - len(continued[sid]) for sid in ids)
        totals = station_times[n]
        own_reached = set().union(*(own_visitors[sid] for sid in ids))
        stations.append(dict(activeSecondsTotal=sum(totals), moduleId=module['id'], moduleTitle=module.get('title', {}), reached=len(reached),
                             continued=len(own_reached) - stopped, lost=stopped, ownReached=len(own_reached),
                             comments=sum(comments[sid] for sid in ids), correctAnswers=sum(scores[sid] for sid in ids),
                             gradedAnswers=sum(graded[sid] for sid in ids), estimatedMinutes=module.get('estimatedMinutes'),
                             time=quartiles(totals), presentationSeconds=room.total(ids), timedMeetings=room.station_counts[n]))
    summary = {'activeSeconds': quartiles(course_times), 'timedSessions': len(course_times),
               'presentationSeconds': room.total(positions), 'timedMeetings': len(room.by_meeting),
               'meetingCount': room.meeting_count}
    return summary, stations, room


def cohort_summary(course, all_rows, args, now):
    """Compare every group under the same participation, period, language and answer filters."""
    scoped = filter_responses(all_rows, args, now, compare_groups=True)
    configured = [group for group in model.normalize_cohort_groups((course.get('share') or {}).get('groups')) if not group.get('mergedInto')]
    config_by_slug = {g['slug']: (idx, g['name']) for idx, g in enumerate(configured)}
    by_slug = {}
    for g in configured:
        by_slug[g['slug']] = []
    for row in scoped:
        slug = str(row.get('cohort') or 'default')
        by_slug.setdefault(slug, []).append(row)

    step_ids = {step['id'] for mod in visible_modules(course) for step in mod.get('steps', [])}
    ordered_slugs = [g['slug'] for g in configured] + sorted(s for s in by_slug if s not in config_by_slug)
    result = []
    for slug in ordered_slugs:
        group_rows = by_slug.get(slug, [])
        if not group_rows and slug not in config_by_slug:
            continue
        total = len(group_rows)
        own_pace = [r for r in group_rows if not r.get('meeting')]
        completed = sum(1 for r in own_pace if r.get('completed'))
        times = [sum(v for sid, v in measured_seconds(r).items() if sid in step_ids) for r in group_rows]
        q_time = quartiles(times)
        clarities = [r['pilotFeedback']['clarity'] for r in group_rows
                     if isinstance(r.get('pilotFeedback'), dict) and r['pilotFeedback'].get('clarity')]
        engagements = [r['pilotFeedback']['engagement'] for r in group_rows
                       if isinstance(r.get('pilotFeedback'), dict) and r['pilotFeedback'].get('engagement')]
        tone, label = config_by_slug.get(slug, (None, '' if slug == 'default' else slug))
        result.append({
            'slug': slug,
            'name': label,
            'configured': slug in config_by_slug,
            'tone': tone,
            'sessions': total,
            'completed': completed,
            'completionRate': round((completed / len(own_pace)) * 100, 1) if own_pace else (None if total else 0),
            'meetings': len({r['meeting'] for r in group_rows if r.get('meeting')}),
            'lastAt': max((r.get('started_at') or r.get('updated_at') or 0 for r in group_rows), default=None),
            'medianActiveSeconds': q_time['median'] if q_time else None,
            'avgClarity': round(sum(clarities) / len(clarities), 2) if clarities else None,
            'avgEngagement': round(sum(engagements) / len(engagements), 2) if engagements else None,
        })
    return result


def _local_label(value, default_lang='nl'):
    if isinstance(value, str):
        return value.strip()
    if isinstance(value, dict):
        for lang in (default_lang, 'nl', 'de', 'en'):
            text = str(value.get(lang) or '').strip()
            if text:
                return text
    return ''


def pilot_comment(feedback):
    value = feedback.get('comment') if isinstance(feedback, dict) else None
    return value.strip() if isinstance(value, str) else ''


def _step_comments(row):
    return [note for note in row.get('stepComments') or [] if isinstance(note, dict) and note.get('comment')]


def _export_rows(course, rows):
    modules = [(module['id'], [s['id'] for s in steps]) for module, steps in route_steps(course.get('modules', []))]
    step_ids = [sid for _, ids in modules for sid in ids]
    block_ids = [b['id'] for m in course.get('modules', []) for s in m.get('steps', []) for b in s.get('blocks', [])
                 if b['type'] in ANSWERED_TYPES]
    yield (['deelnemer','cohort','language','started_on','updated_on','completed','clarity','engagement','pilot_comment',
            'step_comments','active_seconds']
           + ['station_seconds_' + mid for mid, _ in modules] + ['seconds_' + sid for sid in step_ids] + block_ids)
    for number, row in enumerate(rows, start=1):
        pf, answers = row.get('pilotFeedback') or {}, row.get('answers') or {}
        seconds = measured_seconds(row)
        active = sum(seconds.get(sid, 0) for sid in step_ids)
        notes = '\n'.join(f"{note.get('stepTitle') or note.get('stepId') or ''}: {note['comment']}"
                          for note in _step_comments(row))
        data = [number,row.get('cohort','default'),row.get('language','nl'),
                local_iso(row.get('started_at'))[:10],local_iso(row.get('updated_at'))[:10],
                'yes' if row.get('completed') else 'no',pf.get('clarity',''),pf.get('engagement',''),pf.get('comment',''),
                notes,active or '']
        data.extend(sum(seconds.get(sid, 0) for sid in ids) or '' for _, ids in modules)
        data.extend(seconds.get(sid,'') for sid in step_ids)
        for bid in block_ids:
            answer = answers.get(bid, '')
            data.append(json.dumps(answer, ensure_ascii=False) if isinstance(answer, (list, dict)) else answer)
        yield data
