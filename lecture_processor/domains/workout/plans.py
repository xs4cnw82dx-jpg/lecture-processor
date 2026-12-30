"""Custom strength plans: up to 52 weeks with up to 14 workouts a week, built from the user's routines."""

from __future__ import annotations

from copy import deepcopy
from datetime import date, timedelta

from . import models


MAX_WEEKS = models.MAX_PLAN_WEEKS
DAY_LETTERS = 'ABCDEFGHIJKLMN'
MAX_DAYS = len(DAY_LETTERS)


class PlanError(ValueError):
    """The user can correct this plan; the message is meant for them."""


def _whole(value):
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    return value if type(value) is int else None


def clean_plan(payload, routines: list[dict]) -> dict:
    """Validate a plan against the user's routines. Days are kept in the order of the week."""
    if not isinstance(payload, dict):
        raise PlanError('Send a plan with weeks and days.')
    weeks = _whole(payload.get('weeks'))
    if weeks is None or not 1 <= weeks <= MAX_WEEKS:
        raise PlanError(f'Choose a plan of 1 to {MAX_WEEKS} weeks.')
    raw_days = payload.get('days')
    if not isinstance(raw_days, list) or not 1 <= len(raw_days) <= MAX_DAYS:
        raise PlanError(f'Choose 1 to {MAX_DAYS} workouts a week.')
    by_id = {str(item.get('id')): item for item in routines}
    days = []
    for raw in raw_days:
        weekday = _whole(raw.get('weekday')) if isinstance(raw, dict) else None
        if weekday is None or not 1 <= weekday <= 7:
            raise PlanError('Choose a weekday for every workout, from 1 (Monday) to 7 (Sunday).')
        routine = by_id.get(raw['routine_id']) if isinstance(raw.get('routine_id'), str) else None
        if routine is None:
            raise PlanError('One of the chosen routines no longer exists. Choose another routine.')
        if routine.get('archived'):
            raise PlanError(f'The routine “{routine.get("name", "")}” is archived. Choose another routine.')
        days.append({'weekday': weekday, 'routine_id': routine['id'], 'optional': raw.get('optional') is True})
    raw_deloads = payload.get('deload_weeks')
    deloads = [_whole(item) for item in raw_deloads] if isinstance(raw_deloads, list) else ([] if raw_deloads is None else [None])
    if None in deloads:
        raise PlanError('Deload weeks must be week numbers.')
    name = models.bounded_text(payload.get('name'), 100) if isinstance(payload.get('name'), str) else ''
    return {
        'name': name or f'{weeks}-week plan',
        'weeks': weeks,
        'days': sorted(days, key=lambda item: item['weekday']),
        # A shorter plan can still carry deload weeks from before it was shortened.
        'deload_weeks': sorted({week for week in deloads if 1 <= week <= weeks}),
    }


def occurrence_exercises(routine: dict, exercises_by_id: dict, *, deload: bool) -> list[dict]:
    rows = []
    for index, item in enumerate(routine.get('exercises', [])[:models.MAX_EXERCISES]):
        exercise = exercises_by_id.get(item.get('exercise_id'), {})
        row = deepcopy(item)
        sets = models._integer(item.get('sets'), 3, 1, models.MAX_SETS)
        row.update({
            'order': index + 1,
            'exercise_name': exercise.get('name') or item.get('exercise_name') or item.get('exercise_id'),
            'muscle_group': exercise.get('muscle_group') or item.get('muscle_group') or '',
            'load_type': item.get('load_type') or exercise.get('load_type') or '',
            'sets': (sets + 1) // 2 if deload else sets,
            'early_rpe': 8 if item.get('early_rpe') is None else item['early_rpe'],
            'last_rpe': 9 if item.get('last_rpe') is None else item['last_rpe'],
        })
        rows.append(row)
    return rows


def apply_routine(occurrence: dict, routine: dict, exercises_by_id: dict) -> None:
    occurrence['exercises'] = occurrence_exercises(
        routine, exercises_by_id, deload=occurrence.get('phase') == 'Semi-deload',
    )
    occurrence['name'] = routine.get('name', '')
    occurrence['focus'] = routine.get('focus', '')


def _with_plan(cycle: dict, plan: dict, *, now_ts: float) -> dict:
    start = date.fromisoformat(cycle['start_monday'])
    return {
        **cycle,
        'name': plan['name'],
        'weeks': plan['weeks'],
        'plan': plan,
        'end_date': (start + timedelta(days=plan['weeks'] * 7 - 1)).isoformat(),
        'updated_at': models.utc_iso(now_ts),
    }


def _build_occurrences(cycle: dict, routines: list[dict], exercises_by_id: dict, *, now_ts: float,
                       from_date: date) -> list[dict]:
    plan, start, stamp = cycle['plan'], date.fromisoformat(cycle['start_monday']), models.utc_iso(now_ts)
    by_id = {item['id']: item for item in routines}
    # Replaced workouts get new ids, so a kept workout can never share one with its successor.
    prefix = cycle['id'] if cycle['revision'] == 1 else f"{cycle['id']}-r{cycle['revision']}"
    occurrences = []
    for week in range(1, plan['weeks'] + 1):
        deload = week in plan['deload_weeks']
        for letter, day in zip(DAY_LETTERS, plan['days']):
            day_date = start + timedelta(days=(week - 1) * 7 + day['weekday'] - 1)
            if day_date < from_date:
                continue
            routine = by_id[day['routine_id']]
            occurrence = {
                'id': f'{prefix}-w{week}-{letter.lower()}',
                'uid': cycle['uid'],
                'cycle_id': cycle['id'],
                'week': week,
                'block': 0,
                'phase': 'Semi-deload' if deload else 'Build',
                'day': letter,
                'weekday': day['weekday'],
                'date': day_date.isoformat(),
                'routine_id': routine['id'],
                'optional': day['optional'],
                'status': 'planned',
                'session_id': '',
                'revision': 1,
                'created_at': stamp,
                'updated_at': stamp,
            }
            apply_routine(occurrence, routine, exercises_by_id)
            occurrences.append(occurrence)
    return occurrences


def build_cycle(uid: str, cycle_id: str, start_monday, plan: dict, *, now_ts: float, routines: list[dict],
                exercises_by_id: dict) -> tuple[dict, list[dict]]:
    cycle = _with_plan({
        'id': cycle_id,
        'uid': uid,
        'start_monday': models.normalize_start_monday(start_monday).isoformat(),
        'status': 'active',
        'revision': 1,
        'created_at': models.utc_iso(now_ts),
    }, plan, now_ts=now_ts)
    # Days that have already passed would only count as missed.
    occurrences = _build_occurrences(cycle, routines, exercises_by_id, now_ts=now_ts, from_date=models.today())
    if not occurrences:
        raise PlanError('This plan has no workouts from today on. Choose a later start date or more weeks.')
    return cycle, occurrences


def _planned_date(occurrence: dict, start: date, training_days: dict) -> str:
    """The day the plan meant, also when the user moved this workout to another date."""
    weekday = occurrence.get('weekday') or training_days.get(occurrence.get('day'))
    if not weekday or not occurrence.get('week'):
        return occurrence.get('date', '')
    return (start + timedelta(days=(int(occurrence['week']) - 1) * 7 + int(weekday) - 1)).isoformat()


def _without_finished_days(created: list[dict], kept: list[dict], *, start: date, today: str,
                           training_days: dict) -> list[dict]:
    """Drop the new workout for each day that already has a completed, active or skipped one."""
    finished = []
    for occurrence in kept:
        planned = _planned_date(occurrence, start, training_days)
        if occurrence.get('status') != 'planned' and max(planned, occurrence.get('date', '')) >= today:
            finished.append((models.occurrence_routine_id(occurrence), (planned, occurrence.get('date', ''))))
    remaining = list(created)
    # The same routine is the best match. After that, any workout on that day counts as replaced.
    for same_routine in (True, False):
        unmatched = []
        for routine_id, dates in finished:
            slot = next((item for day in dates for item in remaining
                         if item['date'] == day and (not same_routine or item['routine_id'] == routine_id)), None)
            if slot is None:
                unmatched.append((routine_id, dates))
            else:
                remaining.remove(slot)
        finished = unmatched
    return remaining


def change_plan(cycle: dict, occurrences: list[dict], plan: dict, *, today: date, now_ts: float, routines: list[dict],
                exercises_by_id: dict, training_days: dict | None = None) -> tuple[dict, list[dict], list[dict], list[dict]]:
    """Change a running plan from today on. Return the cycle and the kept, created and removed workouts."""
    start = date.fromisoformat(cycle['start_monday'])
    current_week = (today - start).days // 7 + 1
    if current_week > MAX_WEEKS:
        raise PlanError('This plan has ended. Start a new plan.')
    if current_week > plan['weeks']:
        raise PlanError(f'This plan is already in week {current_week}. '
                        f'Choose at least {current_week} weeks or start a new plan.')
    changed = _with_plan({**cycle, 'revision': int(cycle.get('revision', 0) or 0) + 1}, plan, now_ts=now_ts)
    today_iso = today.isoformat()
    removed = [item for item in occurrences if item.get('status') == 'planned' and item.get('date', '') >= today_iso]
    removed_ids = {item['id'] for item in removed}
    kept = [item for item in occurrences if item['id'] not in removed_ids]
    created = _without_finished_days(
        _build_occurrences(changed, routines, exercises_by_id, now_ts=now_ts, from_date=today),
        kept, start=start, today=today_iso, training_days=training_days or {},
    )
    return changed, kept, created, removed


def muscle_targets(cycle: dict, occurrences: list[dict]) -> list[dict]:
    """Planned sets for each muscle group and week, without optional workouts."""
    weeks, targets = cycle['weeks'], {}
    for occurrence in occurrences:
        week = models._integer(occurrence.get('week'), 0, 0, MAX_WEEKS)
        if occurrence.get('optional') or not 1 <= week <= weeks:
            continue
        for item in occurrence.get('exercises', []):
            group = item.get('muscle_group') or 'Other'
            targets.setdefault(group, [0] * weeks)[week - 1] += models._integer(item.get('sets'), 0, 0, models.MAX_SETS)
    return [{'muscle_group': group, 'weekly_sets': targets[group]} for group in sorted(targets)]
