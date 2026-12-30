"""The built-in ten-week plan: its weekly prescriptions plus whatever the user changed in its routines."""

from __future__ import annotations

from collections import Counter
from copy import deepcopy
from datetime import timedelta
from functools import lru_cache

from . import models


WEEKS = 10
DAYS = ('A', 'B', 'C', 'D')
# What a routine can change in its planned workouts.
ROUTINE_FIELDS = ('sets', 'rep_min', 'rep_max', 'start_kg', 'load_type', 'rest_seconds', 'rest_range',
                  'technique', 'cues', 'superset_id', 'early_rpe', 'last_rpe')
# A saved routine always carries this effort. Nobody can choose it there, so the week decides.
ROUTINE_EFFORT = (8, 9)


def _block(week: int) -> int:
    return 1 if week <= 5 else 2


def prescriptions_for(week, day: str) -> list[dict]:
    """The imported exercises of one workout. The import calls the optional day "D optioneel"."""
    number = models._integer(week, 0, 0, models.MAX_PLAN_WEEKS)
    return [{**deepcopy(item), 'day': day} for item in models.load_seed()['prescriptions']
            if int(item['week']) == number and item['day'][:1] == day]


@lru_cache(maxsize=1)
def _original_routines() -> dict:
    """The imported routines in the form of a saved one, so a comparison shows what the user changed."""
    return {
        (template['block'], template['day']): [
            models._sanitize_routine_exercise(item, index) for index, item in enumerate(template['exercises'])]
        for template in models.load_seed()['templates']
    }


@lru_cache(maxsize=WEEKS)
def _week_rules(week: int) -> dict:
    rows = [item for item in models.load_seed()['prescriptions'] if int(item['week']) == week]
    deload = rows[0]['phase'] == 'Semi-deload'
    return {
        'phase': rows[0]['phase'],
        # The deload week has at most this many sets and one technique for every exercise.
        'max_sets': max(item['sets'] for item in rows) if deload else models.MAX_SETS,
        'technique': rows[0]['technique'] if deload else None,
        'efforts': Counter((item['rest_seconds'], item['early_rpe'], item['last_rpe']) for item in rows),
    }


def _week_effort(week: int, rest_seconds) -> tuple:
    """Effort in this week for an exercise the plan does not know: that of exercises with a similar rest."""
    efforts = _week_rules(week)['efforts']
    rest = models._integer(rest_seconds, 150, 0, 900)
    nearest = min({item[0] for item in efforts}, key=lambda seconds: (abs(seconds - rest), seconds))
    _, early, last = max((item for item in efforts if item[0] == nearest), key=lambda item: (efforts[item], item))
    return early, last


def _keyed(rows: list[dict]) -> dict:
    """Rows by exercise, also when a workout has the same exercise twice."""
    seen, keyed = Counter(), {}
    for row in rows:
        exercise_id = row.get('exercise_id')
        keyed[(exercise_id, seen[exercise_id])] = row
        seen[exercise_id] += 1
    return keyed


def _fit_week(rows: list[dict], week: int, day: str, exercises_by_id: dict) -> list[dict]:
    """Give every row its name and the week's own effort, deload sets and deload technique."""
    rules = _week_rules(week)
    prescribed = _keyed(prescriptions_for(week, day))
    originals = _keyed(_original_routines()[(_block(week), day)])
    fitted = []
    for index, (key, source) in enumerate(_keyed(rows).items()):
        row, exercise = deepcopy(source), exercises_by_id.get(key[0], {})
        own, original = prescribed.get(key, {}), originals.get(key, {})
        if row.get('exercise_name') in (None, '', key[0]):
            row['exercise_name'] = own.get('exercise_name') or exercise.get('name') or key[0]
        if not row.get('muscle_group'):
            row['muscle_group'] = own.get('muscle_group') or exercise.get('muscle_group') or ''
        effort = (row.get('early_rpe'), row.get('last_rpe'))
        if None in effort or effort == ROUTINE_EFFORT:
            row['early_rpe'], row['last_rpe'] = (
                (own['early_rpe'], own['last_rpe']) if own else _week_effort(week, row.get('rest_seconds')))
        row['sets'] = min(models._integer(row.get('sets'), 3, 1, models.MAX_SETS), rules['max_sets'])
        if rules['technique'] and row.get('technique') in (None, '', original.get('technique'), exercise.get('technique')):
            row['technique'] = rules['technique']
        row.update({'week': week, 'phase': rules['phase'], 'day': day, 'order': index + 1})
        fitted.append(row)
    return fitted


def _change_rows(rows: list[dict], before: list[dict], after: list[dict]) -> list[dict]:
    """Bring only the difference between two versions of a routine into a planned workout."""
    current, old, new = _keyed(rows), _keyed(before), _keyed(after)
    changed = []
    for key, item in new.items():
        if key in current:
            row = deepcopy(current[key])
            row.update({field: item.get(field) for field in ROUTINE_FIELDS
                        if key not in old or old[key].get(field) != item.get(field)})
            changed.append(row)
        elif key not in old:
            changed.append(deepcopy(item))
    # A plan started from the original routines can have exercises that an earlier edit removed.
    return changed + [row for key, row in current.items() if key not in old and key not in new]


def apply_edit(occurrence: dict, before: dict, after: dict, exercises_by_id: dict) -> dict:
    """Return the planned workout after an edit of its routine."""
    changed = dict(occurrence)
    changed.update({field: after[field] for field in ('name', 'focus') if before.get(field) != after[field]})
    if before.get('exercises') != after['exercises']:
        changed['exercises'] = _fit_week(
            _change_rows(occurrence.get('exercises', []), before.get('exercises', []), after['exercises']),
            occurrence['week'], occurrence['day'], exercises_by_id,
        )
    return changed


def is_open(occurrence: dict) -> bool:
    """Whether this is a workout of the built-in plan that has not been started."""
    return (occurrence.get('status') in {'planned', 'skipped'} and not occurrence.get('routine_id')
            and occurrence.get('day') in DAYS and occurrence.get('week') in range(1, WEEKS + 1))


def repair(occurrence: dict, exercises_by_id: dict) -> dict:
    """Complete a workout that was planned by an earlier version.

    Those lost the names and efforts of day D, the lighter fifth week, or all
    exercises of day D after restoring the original plan. Reading them repairs
    them; the next change of the workout stores that. Started workouts stay as
    they are.
    """
    if not is_open(occurrence):
        return occurrence
    week, day = occurrence['week'], occurrence['day']
    rows = occurrence.get('exercises') or prescriptions_for(week, day)
    return {**occurrence, 'exercises': _fit_week(rows, week, day, exercises_by_id)}


def build_cycle(uid: str, cycle_id: str, start_monday, *, now_ts: float, routines: list[dict] | None = None,
                training_days: dict | None = None, exercises_by_id: dict | None = None) -> tuple[dict, list[dict]]:
    start = models.normalize_start_monday(start_monday)
    routine_map = {models.plan_slot(item): item for item in (routines or [])
                   if models.plan_slot(item) and not item.get('archived')}
    seed, stamp = models.load_seed(), models.utc_iso(now_ts)
    cycle = {
        'id': cycle_id,
        'uid': uid,
        'name': f'10-week cycle · {start.isoformat()}',
        'start_monday': start.isoformat(),
        'end_date': (start + timedelta(days=WEEKS * 7 - 1)).isoformat(),
        'status': 'active',
        'seed_id': seed['seed_id'],
        'source_sha256': seed['source']['sha256'],
        'revision': 1,
        'created_at': stamp,
        'updated_at': stamp,
    }
    selected_days = training_days if isinstance(training_days, dict) else {}
    offsets = {day: models._integer(selected_days.get(day, fallback), fallback, 1, 7) - 1
               for day, fallback in zip(DAYS, (1, 3, 5, 6))}
    occurrences = []
    for week in range(1, WEEKS + 1):
        block, phase = _block(week), _week_rules(week)['phase']
        for day in DAYS:
            rows, routine = prescriptions_for(week, day), routine_map.get((block, day))
            if routine:
                saved = [models._sanitize_routine_exercise(item, index)
                         for index, item in enumerate(routine.get('exercises', []))]
                rows = _change_rows(rows, _original_routines()[(block, day)], [item for item in saved if item])
            rows = _fit_week(rows, week, day, exercises_by_id or {})
            focus = rows[0].get('focus') or (routine or {}).get('focus', '') if rows else ''
            occurrences.append({
                'id': f'{cycle_id}-w{week}-{day.lower()}',
                'uid': uid,
                'cycle_id': cycle_id,
                'week': week,
                'block': block,
                'phase': phase,
                'day': day,
                'date': (start + timedelta(days=(week - 1) * 7 + offsets[day])).isoformat(),
                'name': f"{day} · {focus or 'Workout'}",
                'focus': focus,
                'optional': day == 'D',
                'status': 'planned',
                'session_id': '',
                'revision': 1,
                'exercises': rows,
                'created_at': stamp,
                'updated_at': stamp,
            })
    return cycle, occurrences
