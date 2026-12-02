"""Academy reporting over consented response rows and the current course outline."""
from collections import Counter
import csv
from datetime import date, datetime, time, timedelta
import io
import json
import math
import re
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
    """Return [start, end) for whole local days: 'from' through 'to' inclusive, or the last N days with today."""
    def midnight(key):
        try:
            day = date.fromisoformat(args.get(key, ''))
            if key == 'to':
                day += timedelta(days=1)
            return local_midnight(day)
        except (ValueError, OverflowError, OSError):
            return None

    start, end = midnight('from'), midnight('to')
    if start is None and end is None and args.get('days') in ('7', '30', '90'):
        start = local_midnight(local_day(now) - timedelta(days=int(args['days']) - 1))
    return start, end


def filter_responses(rows, args, now):
    cohorts = set(filter(None, args.getlist('cohort')))
    language = (args.get('language') or '').lower()
    start, end = period_bounds(args, now)
    def matches(row):
        stamp = row.get('started_at') or row.get('updated_at') or 0
        return ((not cohorts or (row.get('cohort') or 'default') in cohorts)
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
    started, completed = Counter(), Counter()
    for row in rows:
        stamp = row.get('started_at') or row.get('updated_at')
        if stamp:
            week = _monday(stamp)
            started[week] += 1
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
        result.append({'week': key, 'started': started[first], 'completed': completed[first], 'revision': marks.get(key)})
        first += timedelta(weeks=1)
    return result


# Questions with a total of their own in the report, and every question an export lists.
REPORTED_TYPES = ('mcq', 'image_choice', 'myth_fact', 'scale', 'wordcloud', 'ranking', 'reflection',
                  'balance_scale', 'mini_plan', 'profile_form')
ANSWERED_TYPES = REPORTED_TYPES + ('hotspot',)


def _grade(block, answer):
    data = block.get('data') or {}
    if block['type'] == 'myth_fact':
        return answer == data.get('correctAnswer', 'myth')
    if block['type'] in ('mcq', 'image_choice') and data.get('graded'):
        correct = {opt['id'] for opt in data.get('options', []) if opt.get('isCorrect')}
        selected = set(answer if isinstance(answer, list) else [answer])
        return selected == correct if correct else None
    return None


def course_metrics(course, rows, funnel, block_stats):
    """Reach, progression and drop-off use sets of the same sessions, even when steps were skipped."""
    modules = course.get('modules', [])
    order = [step for module in modules for step in module.get('steps', [])]
    positions = {step['id']: n for n, step in enumerate(order)}
    visitors = {sid: set() for sid in positions}
    continued = {sid: set() for sid in positions}
    comments, scores, graded = Counter(), Counter(), Counter()
    times = [measured_seconds(row) for row in rows]
    correct_by_block, answered_by_block = Counter(), Counter()
    questions = {block['id']: (step['id'], block) for step in order for block in step.get('blocks', [])
                 if block['type'] in ('myth_fact', 'mcq', 'image_choice')}
    for ordinal, row in enumerate(rows):
        visited = set(positions).intersection(row.get('visitedStepIds') or [])
        furthest = max((positions[sid] for sid in visited), default=-1)
        for sid in visited:
            visitors[sid].add(ordinal)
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
        measured = [value[sid] for value in times if sid in value]
        bins = Counter(seconds // 30 * 30 for seconds in measured)
        line.update(continued=len(continued[sid]), previousReached=len(previous) if previous is not None else None,
                    lostFromPrevious=len(previous - visitors[sid]) if previous is not None else None,
                    comments=comments[sid], correctAnswers=scores[sid], gradedAnswers=graded[sid],
                    time=quartiles(measured),
                    timeHistogram=[{'fromSeconds': start, 'sessionCount': bins[start]} for start in sorted(bins)])
        previous = visitors[sid]
    stations = []
    for module in modules:
        ids = [step['id'] for step in module.get('steps', [])]
        reached = set().union(*(visitors[sid] for sid in ids))
        advanced = continued[ids[-1]] if ids else set()
        totals = [sum(value.get(sid, 0) for sid in ids) for value in times]
        stations.append(dict(activeSecondsTotal=sum(totals), moduleId=module['id'], moduleTitle=module.get('title', {}), reached=len(reached),
                             continued=len(advanced), lost=len(reached - advanced),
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
    configured = model.normalize_cohort_groups((course.get('share') or {}).get('groups'))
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
        completed = sum(1 for r in group_rows if r.get('completed'))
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
            'completionRate': round((completed / total) * 100, 1) if total else 0,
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


def _step_comments(row):
    return [note for note in row.get('stepComments') or [] if isinstance(note, dict) and note.get('comment')]


def _export_rows(course, rows):
    modules = [(module['id'], [s['id'] for s in module.get('steps', [])]) for module in course.get('modules', [])]
    step_ids = [sid for _, ids in modules for sid in ids]
    block_ids = [b['id'] for m in course.get('modules', []) for s in m.get('steps', []) for b in s.get('blocks', [])
                 if b['type'] in ANSWERED_TYPES]
    yield (['session_id','cohort','language','started_at','updated_at','completed','clarity','engagement','pilot_comment',
            'step_comments','active_seconds']
           + ['station_seconds_' + mid for mid, _ in modules] + ['seconds_' + sid for sid in step_ids] + block_ids)
    for row in rows:
        pf, answers = row.get('pilotFeedback') or {}, row.get('answers') or {}
        seconds = measured_seconds(row)
        active = sum(seconds.get(sid, 0) for sid in step_ids)
        notes = '\n'.join(f"{note.get('stepTitle') or note.get('stepId') or ''}: {note['comment']}"
                          for note in _step_comments(row))
        data = [row.get('session_id',''),row.get('cohort','default'),row.get('language','nl'),
                local_iso(row.get('started_at')),local_iso(row.get('updated_at')),
                'yes' if row.get('completed') else 'no',pf.get('clarity',''),pf.get('engagement',''),pf.get('comment',''),
                notes,active or '']
        data.extend(sum(seconds.get(sid, 0) for sid in ids) or '' for _, ids in modules)
        data.extend(seconds.get(sid,'') for sid in step_ids)
        for bid in block_ids:
            answer = answers.get(bid, '')
            data.append(json.dumps(answer, ensure_ascii=False) if isinstance(answer, (list, dict)) else answer)
        yield data


def _build_excel_workbook(course, rows, now):
    from openpyxl import Workbook
    from openpyxl.cell.cell import ILLEGAL_CHARACTERS_RE
    from openpyxl.chart import BarChart, Reference
    from openpyxl.styles import Alignment, Font, PatternFill
    from openpyxl.utils import get_column_letter

    def clean_str(text):
        return ILLEGAL_CHARACTERS_RE.sub('', str(text or ''))

    def set_text(ws, r, c, value):
        cell = ws.cell(row=r, column=c, value=clean_str(value))
        cell.data_type = 's'
        return cell

    navy_fill = PatternFill('solid', fgColor='062940')
    soft_fill = PatternFill('solid', fgColor='E6F2E8')
    sub_fill = PatternFill('solid', fgColor='F3F6F4')
    white_bold = Font(name='Calibri', size=11, bold=True, color='FFFFFF')
    title_font = Font(name='Calibri', size=14, bold=True, color='FFFFFF')
    sec_font = Font(name='Calibri', size=11, bold=True, color='062940')
    bold_font = Font(name='Calibri', size=10, bold=True, color='062940')

    book = Workbook()
    raw_ws = book.active
    raw_ws.title = 'Resultaten'
    raw_ws.freeze_panes = 'D2'
    for r_idx, row in enumerate(_export_rows(course, rows), start=1):
        for c_idx, value in enumerate(row, start=1):
            if isinstance(value, str):
                cell = set_text(raw_ws, r_idx, c_idx, value)
            else:
                cell = raw_ws.cell(row=r_idx, column=c_idx, value=value)
            if r_idx == 1:
                cell.fill = navy_fill
                cell.font = white_bold
                cell.alignment = Alignment(vertical='center')
    raw_ws.row_dimensions[1].height = 24
    for col_idx in range(1, min(raw_ws.max_column, 30) + 1):
        raw_ws.column_dimensions[get_column_letter(col_idx)].width = 16

    # Sheet 2: Visual Dashboard & Prebuilt Charts
    dash = book.create_sheet('Grafieken & Overzicht')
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
    completed_sessions = sum(1 for r in rows if r.get('completed'))
    completion_pct = round((completed_sessions / total_sessions), 3) if total_sessions else 0.0
    active_med = round((summary_metrics['activeSeconds']['median'] / 60.0), 1) if summary_metrics.get('activeSeconds') else 0.0
    clarities = [r['pilotFeedback']['clarity'] for r in rows if isinstance(r.get('pilotFeedback'), dict) and r['pilotFeedback'].get('clarity')]
    engagements = [r['pilotFeedback']['engagement'] for r in rows if isinstance(r.get('pilotFeedback'), dict) and r['pilotFeedback'].get('engagement')]

    # KPI block
    dash.merge_cells('A3:D3')
    kpi_hdr = set_text(dash, 3, 1, 'Kerncijfers')
    kpi_hdr.fill = soft_fill
    kpi_hdr.font = sec_font
    kpis = [
        ('Totaal sessies', total_sessions, '#,##0'),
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

    cur_row = 12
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
        med_min = round(st['time']['median'] / 60.0, 1) if st.get('time') else 0.0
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
            dash.cell(row=cur_row, column=4, value=round(grp['completionRate'] / 100.0, 3)).number_format = '0.0%'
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

    # Sheet 3: Vraagresultaten (per-question breakdowns + BarCharts)
    q_ws = book.create_sheet('Vraagresultaten')
    q_ws.merge_cells('A1:D1')
    q_banner = set_text(q_ws, 1, 1, f"{course.get('title') or 'Expeditie'} — Antwoordverdeling per vraag")
    q_banner.fill = navy_fill
    q_banner.font = title_font
    q_ws.row_dimensions[1].height = 28
    qr = 3
    charts_added = 0
    for mod in course.get('modules', []):
        for step in mod.get('steps', []):
            for blk in step.get('blocks', []):
                btype = blk.get('type')
                if btype not in ('mcq', 'image_choice', 'myth_fact', 'scale', 'balance_scale'):
                    continue
                bdata = blk.get('data') or {}
                values = [r['answers'][blk['id']] for r in rows if blk['id'] in (r.get('answers') or {})]
                q_title = _local_label(bdata.get('question') or bdata.get('statement') or bdata.get('title'), def_lang) or btype
                q_ws.merge_cells(start_row=qr, start_column=1, end_row=qr, end_column=3)
                qh = set_text(q_ws, qr, 1, q_title)
                qh.fill = sub_fill
                qh.font = sec_font
                qr += 1
                hdr_row = qr
                if btype in ('mcq', 'image_choice', 'myth_fact'):
                    for ci, col_name in enumerate(('Optie', 'Aantal', 'Aandeel'), start=1):
                        hc = set_text(q_ws, qr, ci, col_name)
                        hc.fill = navy_fill
                        hc.font = white_bold
                    qr += 1
                    counts = Counter()
                    for v in values:
                        if isinstance(v, list):
                            counts.update(str(x) for x in v)
                        elif isinstance(v, str) and v:
                            counts[v] += 1
                    total_v = max(1, len(values))
                    if btype == 'myth_fact':
                        opts = [('myth', 'Fabel'), ('fact', 'Feit')]
                    else:
                        opts = [(o['id'], _local_label(o.get('label'), def_lang) or o['id']) for o in (bdata.get('options') or [])]
                    for oid, olbl in opts:
                        cnt = counts.get(oid, 0)
                        set_text(q_ws, qr, 1, olbl)
                        q_ws.cell(row=qr, column=2, value=cnt)
                        q_ws.cell(row=qr, column=3, value=round(cnt / total_v, 3) if values else 0.0).number_format = '0.0%'
                        qr += 1
                    if opts and charts_added < 4:
                        qchart = BarChart()
                        qchart.type = 'bar'
                        qchart.style = 10
                        qchart.title = clean_str(q_title)[:48]
                        qchart.legend = None
                        qchart.add_data(Reference(q_ws, min_col=2, min_row=hdr_row, max_row=qr - 1), titles_from_data=True)
                        qchart.set_categories(Reference(q_ws, min_col=1, min_row=hdr_row + 1, max_row=qr - 1))
                        if qchart.series:
                            qchart.series[0].graphicalProperties.solidFill = '007ACC'
                        qchart.width = 14
                        qchart.height = 7
                        q_ws.add_chart(qchart, f'F{3 + charts_added * 14}')
                        charts_added += 1
                elif btype == 'scale':
                    nums = [float(v) for v in values if isinstance(v, (int, float))]
                    set_text(q_ws, qr, 1, 'Aantal antwoorden').font = bold_font
                    q_ws.cell(row=qr, column=2, value=len(nums))
                    qr += 1
                    set_text(q_ws, qr, 1, 'Gemiddelde score').font = bold_font
                    q_ws.cell(row=qr, column=2, value=round(sum(nums) / len(nums), 2) if nums else '')
                    qr += 1
                elif btype == 'balance_scale':
                    factors = bdata.get('factors') or []
                    load_ids = {f['id'] for f in factors if f.get('category') == 'load'}
                    res_ids = {f['id'] for f in factors if f.get('category') != 'load'}
                    lsums, rsums = [], []
                    for v in values:
                        if isinstance(v, dict):
                            lsums.append(sum(float(x) for k, x in v.items() if k in load_ids and isinstance(x, (int, float))))
                            rsums.append(sum(float(x) for k, x in v.items() if k in res_ids and isinstance(x, (int, float))))
                    set_text(q_ws, qr, 1, 'Gem. Draaglast').font = bold_font
                    q_ws.cell(row=qr, column=2, value=round(sum(lsums) / len(lsums), 1) if lsums else '')
                    qr += 1
                    set_text(q_ws, qr, 1, 'Gem. Draagkracht').font = bold_font
                    q_ws.cell(row=qr, column=2, value=round(sum(rsums) / len(rsums), 1) if rsums else '')
                    qr += 1
                qr += 1
    q_ws.column_dimensions['A'].width = 38
    q_ws.column_dimensions['B'].width = 16
    q_ws.column_dimensions['C'].width = 14

    # One row per reviewer note, next to the session it belongs to.
    notes_ws = book.create_sheet('Opmerkingen per stap')
    titles = {step['id']: (module, step) for module in course.get('modules', []) for step in module.get('steps', [])}
    notes_header = ('session_id', 'cohort', 'language', 'station', 'step', 'comment', 'created_at')
    for c_idx, heading in enumerate(notes_header, start=1):
        cell = set_text(notes_ws, 1, c_idx, heading)
        cell.fill = navy_fill
        cell.font = white_bold
    r_idx = 2
    for row in rows:
        for note in _step_comments(row):
            module, step = titles.get(note.get('stepId'), ({}, {}))
            lang = row.get('language') or course.get('defaultLanguage', 'nl')
            values = (row.get('session_id', ''), row.get('cohort', 'default'), row.get('language', 'nl'),
                      note.get('moduleTitle') or _local_label(module.get('title'), lang),
                      note.get('stepTitle') or _local_label(step.get('title'), lang) or note.get('stepId', ''),
                      note['comment'], local_iso(note.get('createdAt')))
            for c_idx, value in enumerate(values, start=1):
                set_text(notes_ws, r_idx, c_idx, value)
            r_idx += 1
    for c_idx, width in enumerate((22, 14, 10, 28, 28, 60, 22), start=1):
        notes_ws.column_dimensions[get_column_letter(c_idx)].width = width

    payload = io.BytesIO()
    book.save(payload)
    payload.seek(0)
    return payload


def export_file(course, rows, extension, now):
    title = secure_filename(course.get('title') or '') or 'expeditie'
    basename = re.sub(r'[^a-z0-9]+', '-', title.lower()).strip('-') or 'expeditie'
    day = local_day(now).isoformat()
    if extension == 'xlsx':
        payload = _build_excel_workbook(course, rows, now)
        media = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    else:
        data = _export_rows(course, rows)
        text = io.StringIO(newline='')
        writer = csv.writer(text, delimiter=';')
        for row in data:
            writer.writerow(sanitize_csv_row(row))
        payload = io.BytesIO(text.getvalue().encode('utf-8-sig'))
        media = 'text/csv; charset=utf-8'
    return payload, media, f'{basename}_resultaten_{day}.{extension}'
