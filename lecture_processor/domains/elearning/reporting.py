"""Academy reporting over consented response rows and the current course outline."""
from collections import Counter
import csv
from datetime import date, datetime, time, timedelta
import io
import json
import math
from tempfile import SpooledTemporaryFile
from zoneinfo import ZoneInfo

from werkzeug.utils import secure_filename
from lecture_processor.domains.elearning import model
from lecture_processor.domains.shared import sanitize_csv_row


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


def iter_placed_rows(course, rows):
    """Give every session the group and the live meeting it belongs to now. Nothing stored changes."""
    share = course.get('share') or {}
    groups = model.normalize_cohort_groups(share.get('groups'))
    merged = {group['slug']: group['mergedInto'] for group in groups if group.get('mergedInto')}
    linked = model.normalize_meetings(share.get('meetings'), groups)
    for row in rows:
        group = str(row.get('cohort') or 'default')
        meeting = meeting_id(row)
        # Earlier live sessions used their code as a group name.
        group = linked.get(meeting) or ('default' if model.MEETING_ID_RE.fullmatch(group) else group)
        passed = set()
        while group in merged and group not in passed:
            passed.add(group)
            group = merged[group]
        yield {**row, 'cohort': group, 'meeting': meeting}


def place_rows(course, rows):
    return list(iter_placed_rows(course, rows))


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
    return sorted(meetings.values(), key=lambda entry: entry['at'] or 0, reverse=True)


def _gave_answer(row, wanted):
    """'block:question:option' matches people who chose that option in the background questions."""
    block, _, rest = wanted.partition(':')
    question, _, option = rest.partition(':')
    answer = (row.get('answers') or {}).get(block)
    chosen = answer.get(question) if isinstance(answer, dict) else None
    return isinstance(chosen, list) and option in chosen


def filter_responses(rows, args, now):
    named = set(filter(None, args.getlist('cohort')))
    meetings = {name for name in named if model.MEETING_ID_RE.fullmatch(name)} | set(filter(None, args.getlist('meeting')))
    cohorts = named - meetings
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
    if row.get('activeTimeDisclosure') != 1:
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


def _grade(block, answer):
    data = block.get('data') or {}
    if answer in (None, '', []):
        # Unticking every option leaves no answer, so there is nothing to grade.
        return None
    if block['type'] == 'myth_fact':
        return answer == data.get('correctAnswer', 'myth')
    if block['type'] in ('mcq', 'image_choice') and data.get('graded', block['type'] == 'mcq'):
        correct = {opt['id'] for opt in data.get('options', []) if opt.get('isCorrect')}
        selected = answer if isinstance(answer, list) else [answer]
        if not correct or not all(isinstance(choice, str) for choice in selected):
            return None
        if (block.get('settings') or {}).get('allowMultiple'):
            return set(selected) == correct
        return selected[0] in correct
    return None


def visible_modules(course):
    """The stations learners can open. A hidden station has no reach or drop-off of its own."""
    return [module for module in course.get('modules', []) if module.get('visibleToLearners', True)]


def course_metrics(course, rows, funnel, block_stats):
    """Reach, progression and drop-off use sets of the same sessions, even when steps were skipped.

    Only stations learners can see are in the route. Someone in a live meeting reaches only the
    slides they answered, so they count for reach and answers but not for continuing or dropping off.
    """
    modules = visible_modules(course)
    order = [step for module in modules for step in module.get('steps', [])]
    positions = {step['id']: n for n, step in enumerate(order)}
    visitors = {sid: set() for sid in positions}
    own_visitors = {sid: set() for sid in positions}
    continued = {sid: set() for sid in positions}
    comments, scores, graded = Counter(), Counter(), Counter()
    times = [measured_seconds(row) for row in rows]
    correct_by_block, answered_by_block = Counter(), Counter()
    # Answers keep counting for every question, also on a station that is hidden now.
    questions = {block['id']: (step['id'], block)
                 for module in course.get('modules', []) for step in module.get('steps', [])
                 for block in step.get('blocks', []) if block['type'] in ('myth_fact', 'mcq', 'image_choice')}
    for ordinal, row in enumerate(rows):
        visited = set(positions).intersection(row.get('visitedStepIds') or [])
        furthest = max((positions[sid] for sid in visited), default=-1)
        own_pace = not row.get('meeting')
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
        measured = [value[sid] for value in times if sid in value]
        bins = Counter(seconds // 30 * 30 for seconds in measured)
        # `lost` and `ownReached` are the people on their own route; `reached` counts everyone.
        line.update(continued=len(continued[sid]), lost=len(own_visitors[sid] - continued[sid]),
                    ownReached=len(own_visitors[sid]),
                    previousReached=len(previous) if previous is not None else None,
                    lostFromPrevious=len(previous - own_visitors[sid]) if previous is not None else None,
                    comments=comments[sid], correctAnswers=scores[sid], gradedAnswers=graded[sid],
                    time=quartiles(measured),
                    timeHistogram=[{'fromSeconds': start, 'sessionCount': bins[start]} for start in sorted(bins)])
        previous = own_visitors[sid]
    stations = []
    for module in modules:
        ids = [step['id'] for step in module.get('steps', [])]
        reached = set().union(*(visitors[sid] for sid in ids))
        advanced = continued[ids[-1]] if ids else set()
        totals = [sum(value.get(sid, 0) for sid in ids) for value in times]
        own_reached = set().union(*(own_visitors[sid] for sid in ids))
        stations.append(dict(activeSecondsTotal=sum(totals), moduleId=module['id'], moduleTitle=module.get('title', {}), reached=len(reached),
                             continued=len(advanced), lost=len(own_reached - advanced), ownReached=len(own_reached),
                             comments=sum(comments[sid] for sid in ids), correctAnswers=sum(scores[sid] for sid in ids),
                             gradedAnswers=sum(graded[sid] for sid in ids), estimatedMinutes=module.get('estimatedMinutes'),
                             time=quartiles(totals)))
    active = quartiles(sum(value.get(sid, 0) for sid in positions) for value in times)
    return {'activeSeconds': active, 'timedSessions': active['count'] if active else 0}, stations


def cohort_summary(course, all_rows, args, now):
    """Per-group metrics over the active language & date filters (independent of cohort filter)."""
    language = (args.get('language') or '').lower()
    start, end = period_bounds(args, now)
    scoped = []
    for row in all_rows:
        stamp = row.get('started_at') or row.get('updated_at') or 0
        if (not language or row.get('language') == language) and (start is None or stamp >= start) and (end is None or stamp < end):
            scoped.append(row)
    configured = [group for group in model.normalize_cohort_groups((course.get('share') or {}).get('groups')) if not group.get('mergedInto')]
    config_by_slug = {g['slug']: (idx, g['name']) for idx, g in enumerate(configured)}
    by_slug = {}
    for g in configured:
        by_slug[g['slug']] = []
    for row in scoped:
        slug = str(row.get('cohort') or 'default')
        by_slug.setdefault(slug, []).append(row)

    step_ids = {step['id'] for mod in course.get('modules', []) for step in mod.get('steps', [])}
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
    modules = [(module['id'], [s['id'] for s in module.get('steps', [])]) for module in course.get('modules', [])]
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


def _add_charts(dash, course, rows, now):
    from openpyxl.cell.cell import ILLEGAL_CHARACTERS_RE
    from openpyxl.chart import BarChart, Reference
    from openpyxl.styles import Alignment, Font, PatternFill

    def clean_str(text):
        return ILLEGAL_CHARACTERS_RE.sub('', str(text or ''))

    def set_text(ws, r, c, value):
        cell = ws.cell(row=r, column=c, value=clean_str(value))
        cell.data_type = 's'
        return cell

    navy_fill = PatternFill('solid', fgColor='062940')
    soft_fill = PatternFill('solid', fgColor='E6F2E8')
    white_bold = Font(name='Calibri', size=11, bold=True, color='FFFFFF')
    title_font = Font(name='Calibri', size=14, bold=True, color='FFFFFF')
    sec_font = Font(name='Calibri', size=11, bold=True, color='062940')
    bold_font = Font(name='Calibri', size=10, bold=True, color='062940')

    # Sheet 2: Visual Dashboard & Prebuilt Charts
    dash.views.sheetView[0].showGridLines = True
    def_lang = course.get('defaultLanguage', 'nl')
    day_str = local_day(now).isoformat()
    dash.merge_cells('A1:D1')
    banner = set_text(dash, 1, 1, f"{course.get('title') or 'Expeditie'} — Overzicht & Grafieken ({day_str})")
    banner.fill = navy_fill
    banner.font = title_font
    banner.alignment = Alignment(vertical='center', indent=1)
    dash.row_dimensions[1].height = 30

    # Compute course metrics
    funnel = []
    block_stats = {}
    for mod in course.get('modules', []):
        for step in mod.get('steps', []):
            if mod.get('visibleToLearners', True):
                reached = sum(1 for r in rows if step['id'] in (r.get('visitedStepIds') or []))
                funnel.append({
                    'moduleId': mod['id'], 'moduleTitle': mod.get('title', {}),
                    'stepId': step['id'], 'stepTitle': step.get('title', {}), 'reached': reached,
                })
            for blk in step.get('blocks', []):
                if blk['type'] in ('mcq', 'image_choice', 'myth_fact', 'scale', 'balance_scale', 'wordcloud'):
                    block_stats[blk['id']] = {}
    summary_metrics, stations = course_metrics(course, rows, funnel, block_stats)
    total_sessions = len(rows)
    own_pace = [r for r in rows if not r.get('meeting')]
    completed_sessions = sum(1 for r in own_pace if r.get('completed'))
    completion_pct = round((completed_sessions / len(own_pace)), 3) if own_pace else ''
    active_med = round((summary_metrics['activeSeconds']['median'] / 60.0), 1) if summary_metrics.get('activeSeconds') else None
    clarities = [r['pilotFeedback']['clarity'] for r in rows if isinstance(r.get('pilotFeedback'), dict) and r['pilotFeedback'].get('clarity')]
    engagements = [r['pilotFeedback']['engagement'] for r in rows if isinstance(r.get('pilotFeedback'), dict) and r['pilotFeedback'].get('engagement')]

    # KPI block
    dash.merge_cells('A3:D3')
    kpi_hdr = set_text(dash, 3, 1, 'Kerncijfers')
    kpi_hdr.fill = soft_fill
    kpi_hdr.font = sec_font
    kpis = [
        ('Totaal deelnemers', total_sessions, '#,##0'),
        ('In bijeenkomsten', total_sessions - len(own_pace), '#,##0'),
        ('Voltooide sessies', completed_sessions, '#,##0'),
        ('Voltooiingspercentage', completion_pct, '0.0%'),
        ('Mediane actieve tijd (min)', active_med, '0.0'),
        ('Gem. duidelijkheid (1–5)', round(sum(clarities) / len(clarities), 2) if clarities else '', '0.00'),
        ('Gem. betrokkenheid (1–5)', round(sum(engagements) / len(engagements), 2) if engagements else '', '0.00'),
    ]
    for offset, (label, val, num_fmt) in enumerate(kpis, start=4):
        c_lbl = set_text(dash, offset, 1, label)
        c_lbl.font = bold_font
        c_val = dash.cell(row=offset, column=2, value=val)
        if val != '':
            c_val.number_format = num_fmt

    cur_row = 13
    # Table 1: Bereik per stap + BarChart
    dash.merge_cells(start_row=cur_row, start_column=1, end_row=cur_row, end_column=3)
    h1 = set_text(dash, cur_row, 1, 'Bereik per stap')
    h1.fill = soft_fill
    h1.font = sec_font
    cur_row += 1
    step_header_row = cur_row
    for ci, heading in enumerate(('Stap', 'Bereikt', 'Aandeel'), start=1):
        hc = set_text(dash, cur_row, ci, heading)
        hc.fill = navy_fill
        hc.font = white_bold
    cur_row += 1
    for item in funnel:
        set_text(dash, cur_row, 1, _local_label(item['stepTitle'], def_lang) or item['stepId'])
        dash.cell(row=cur_row, column=2, value=item['reached'])
        pct_cell = dash.cell(row=cur_row, column=3, value=round(item['reached'] / total_sessions, 3) if total_sessions else 0.0)
        pct_cell.number_format = '0.0%'
        cur_row += 1
    if funnel:
        chart1 = BarChart()
        chart1.type = 'col'
        chart1.style = 10
        chart1.title = 'Bereik per stap'
        chart1.y_axis.title = 'Sessies'
        chart1.legend = None
        data_ref = Reference(dash, min_col=2, min_row=step_header_row, max_row=cur_row - 1)
        cats_ref = Reference(dash, min_col=1, min_row=step_header_row + 1, max_row=cur_row - 1)
        chart1.add_data(data_ref, titles_from_data=True)
        chart1.set_categories(cats_ref)
        if chart1.series:
            chart1.series[0].graphicalProperties.solidFill = '116C59'
        chart1.width = 16
        chart1.height = 9
        dash.add_chart(chart1, 'F3')

    cur_row += 2
    # Table 2: Tijd vs Richttijd per station + Clustered BarChart
    dash.merge_cells(start_row=cur_row, start_column=1, end_row=cur_row, end_column=4)
    h2 = set_text(dash, cur_row, 1, 'Tijd vs. Richttijd per station (minuten)')
    h2.fill = soft_fill
    h2.font = sec_font
    cur_row += 1
    st_header_row = cur_row
    for ci, heading in enumerate(('Station', 'Mediane tijd (min)', 'Richttijd (min)', 'Bereikt'), start=1):
        hc = set_text(dash, cur_row, ci, heading)
        hc.fill = navy_fill
        hc.font = white_bold
    cur_row += 1
    for st in stations:
        set_text(dash, cur_row, 1, _local_label(st['moduleTitle'], def_lang) or st['moduleId'])
        med_min = round(st['time']['median'] / 60.0, 1) if st.get('time') else None
        dash.cell(row=cur_row, column=2, value=med_min).number_format = '0.0'
        dash.cell(row=cur_row, column=3, value=st.get('estimatedMinutes') or 0).number_format = '0.0'
        dash.cell(row=cur_row, column=4, value=st.get('reached', 0))
        cur_row += 1
    if stations:
        chart2 = BarChart()
        chart2.type = 'col'
        chart2.grouping = 'clustered'
        chart2.style = 10
        chart2.title = 'Mediane tijd vs. Richttijd per station (min)'
        chart2.y_axis.title = 'Minuten'
        data_ref2 = Reference(dash, min_col=2, max_col=3, min_row=st_header_row, max_row=cur_row - 1)
        cats_ref2 = Reference(dash, min_col=1, min_row=st_header_row + 1, max_row=cur_row - 1)
        chart2.add_data(data_ref2, titles_from_data=True)
        chart2.set_categories(cats_ref2)
        if len(chart2.series) >= 2:
            chart2.series[0].graphicalProperties.solidFill = '007ACC'
            chart2.series[1].graphicalProperties.solidFill = 'E5B800'
        chart2.width = 16
        chart2.height = 9
        dash.add_chart(chart2, 'F20')

    # Table 3: Vergelijking per groep + BarChart
    groups_data = cohort_summary(course, rows, {}, now)
    if groups_data:
        cur_row += 2
        dash.merge_cells(start_row=cur_row, start_column=1, end_row=cur_row, end_column=4)
        h3 = set_text(dash, cur_row, 1, 'Vergelijking per groep')
        h3.fill = soft_fill
        h3.font = sec_font
        cur_row += 1
        grp_header_row = cur_row
        for ci, heading in enumerate(('Groep', 'Sessies', 'Voltooid', 'Voltooiing %'), start=1):
            hc = set_text(dash, cur_row, ci, heading)
            hc.fill = navy_fill
            hc.font = white_bold
        cur_row += 1
        for grp in groups_data:
            label = grp['name'] or ('Zonder groep' if grp['slug'] == 'default' else grp['slug'])
            set_text(dash, cur_row, 1, label)
            dash.cell(row=cur_row, column=2, value=grp['sessions'])
            dash.cell(row=cur_row, column=3, value=grp['completed'])
            dash.cell(row=cur_row, column=4, value=round(grp['completionRate'] / 100.0, 3) if grp['completionRate'] is not None else 'n.v.t.').number_format = '0.0%'
            cur_row += 1
        chart3 = BarChart()
        chart3.type = 'col'
        chart3.grouping = 'clustered'
        chart3.style = 10
        chart3.title = 'Sessies en voltooiingen per groep'
        chart3.y_axis.title = 'Sessies'
        data_ref3 = Reference(dash, min_col=2, max_col=3, min_row=grp_header_row, max_row=cur_row - 1)
        cats_ref3 = Reference(dash, min_col=1, min_row=grp_header_row + 1, max_row=cur_row - 1)
        chart3.add_data(data_ref3, titles_from_data=True)
        chart3.set_categories(cats_ref3)
        if len(chart3.series) >= 2:
            chart3.series[0].graphicalProperties.solidFill = '062940'
            chart3.series[1].graphicalProperties.solidFill = '1FE4A9'
        chart3.width = 16
        chart3.height = 9
        dash.add_chart(chart3, 'F37')

    dash.column_dimensions['A'].width = 34
    dash.column_dimensions['B'].width = 18
    dash.column_dimensions['C'].width = 16
    dash.column_dimensions['D'].width = 16


def _file_name(course, rows, now):
    groups = {group['slug']: group['name'] for group in model.normalize_cohort_groups((course.get('share') or {}).get('groups'))}
    cohorts = {row.get('cohort') or 'default' for row in rows}
    only = groups.get(next(iter(cohorts))) if len(cohorts) == 1 else ''
    parts = [secure_filename(str(part or '')) for part in (course.get('title') or 'expeditie', only)]
    return '-'.join(['xPED'] + [part for part in parts if part] + [local_day(now).isoformat()])


def export_file(course, rows, extension, now, chosen=''):
    from lecture_processor.domains.elearning import workbook

    payload = SpooledTemporaryFile(max_size=4 * 1024 * 1024)
    try:
        if extension == 'xlsx':
            workbook.write(course, rows, now, chosen, payload)
            media = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        else:
            text = io.TextIOWrapper(payload, encoding='utf-8-sig', newline='')
            try:
                writer = csv.writer(text, delimiter=';')
                for row in workbook.csv_rows(course, rows):
                    writer.writerow(sanitize_csv_row(row))
            finally:
                text.detach()
            media = 'text/csv; charset=utf-8'
        payload.seek(0)
        return payload, media, f'{_file_name(course, rows, now)}.{extension}'
    except BaseException:
        payload.close()
        raise
