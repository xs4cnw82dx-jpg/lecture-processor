"""Custom strength plans and deleting a workout, through the API with in-memory storage."""
from datetime import date, timedelta
from types import SimpleNamespace

import pytest

from lecture_processor.domains.workout import builtin_plan, models, plans
from lecture_processor.repositories import workout_repo
from lecture_processor.services import access_service

API = '/api/admin/workout'
TODAY = date(2026, 12, 30)  # A Wednesday, in the week that starts on 28 December.
MONDAY = '2026-12-28'
UPPER, LOWER = 'baseline-b1-a', 'baseline-b1-b'


def day(weekday, routine_id=UPPER, optional=False):
    return {'weekday': weekday, 'routine_id': routine_id, 'optional': optional}


def plan(*days, weeks=6, name='Mijn schema', deload_weeks=()):
    return {'name': name, 'weeks': weeks, 'days': list(days) or [day(1), day(3, LOWER)], 'deload_weeks': list(deload_weeks)}


def slots(occurrences, **match):
    return [(item['date'], item['routine_id'] if 'routine_id' in item else item['day'], item['status'])
            for item in occurrences if all(item.get(key) == value for key, value in match.items())]


@pytest.fixture
def api(client, runtime, monkeypatch, allow_account_writes):
    monkeypatch.setitem(runtime.__dict__, 'verify_firebase_token',
                        lambda _request, check_revoked=False: {'uid': 'lifter', 'email': 'admin@example.com'})
    monkeypatch.setitem(runtime.__dict__, 'is_admin_user', lambda _decoded: True)
    monkeypatch.setattr(runtime, 'db', None, raising=False)
    clock = SimpleNamespace(today=TODAY)
    monkeypatch.setattr(models, 'today', lambda: clock.today)
    workout_repo.clear_memory_state()

    def call(method, path, payload=None, status=200):
        response = client.open(API + path, method=method, json=payload)
        assert response.status_code == status, response.get_json()
        return response.get_json()

    call.clock = clock
    yield call
    workout_repo.clear_memory_state()


def start(api, value=None, monday=MONDAY):
    """Start a plan on its first Monday; afterwards it is Wednesday 30 December."""
    api.clock.today = date.fromisoformat(monday)
    body = api('POST', '/cycles', {'start_monday': monday, **({'plan': value} if value else {})})
    api.clock.today = TODAY
    return body


def train(api, occurrence, kg=10, finish=True):
    session = api('POST', '/sessions', {'occurrence_id': occurrence['id']}, 201)['session']
    if not finish:
        return session
    session['exercises'][0]['sets'][0].update({'completed': True, 'kg': kg, 'reps': 8, 'rpe': 8})
    return api('POST', f"/sessions/{session['id']}/finish", {'exercises': session['exercises']})['session']


def on(occurrences, day_date, **match):
    return next(item for item in occurrences if item['date'] == day_date and all(item.get(k) == v for k, v in match.items()))


# Starting a plan

def test_the_app_can_see_what_the_server_supports(api):
    assert api('GET', '/bootstrap')['features'] == ['custom_plan', 'delete_session']


def test_a_plan_has_its_own_length_days_and_deload_weeks(api):
    body = start(api, plan(day(5, optional=True), day(1), day(1, LOWER), day(7), day(3), weeks=12, deload_weeks=[8, 4, 4, 30]))

    cycle = body['cycle']
    assert (cycle['name'], cycle['weeks'], cycle['start_monday'], cycle['end_date']) == ('Mijn schema', 12, MONDAY, '2027-03-21')
    assert cycle['plan'] == plan(day(1), day(1, LOWER), day(3), day(5, optional=True), day(7), weeks=12, deload_weeks=[4, 8])
    assert body['profile']['active_cycle_id'] == cycle['id']
    assert len(body['occurrences']) == 60
    assert len({item['id'] for item in body['occurrences']}) == 60
    second_week = [item for item in body['occurrences'] if item['week'] == 2]
    assert [(item['day'], item['date'], item['routine_id'], item['optional']) for item in second_week] == [
        ('A', '2027-01-04', UPPER, False), ('B', '2027-01-04', LOWER, False), ('C', '2027-01-06', UPPER, False),
        ('D', '2027-01-08', UPPER, True), ('E', '2027-01-10', UPPER, False)]
    assert {(item['phase'], item['block']) for item in second_week} == {('Build', 0)}
    assert {item['week'] for item in body['occurrences'] if item['phase'] == 'Semi-deload'} == {4, 8}

    routine = next(item for item in api('GET', '/routines')['routines'] if item['id'] == UPPER)
    build, deload = (next(item for item in body['occurrences'] if item['week'] == week) for week in (3, 4))
    assert (build['name'], build['focus']) == (routine['name'], routine['focus'])
    assert build['exercises'][0]['exercise_name'] == 'Weighted Pull-Up'
    assert build['exercises'][0]['muscle_group'] == 'Back/Lats'
    assert [item['sets'] for item in build['exercises']] == [item['sets'] for item in routine['exercises']]
    # Half the sets, rounded up, with the same weight.
    assert [item['sets'] for item in deload['exercises']] == [-(-item['sets'] // 2) for item in routine['exercises']]
    assert [item['start_kg'] for item in deload['exercises']] == [item['start_kg'] for item in routine['exercises']]
    assert api('GET', '/bootstrap')['occurrences'] == body['occurrences']


def test_a_deload_week_keeps_at_least_one_set(api):
    exercise = {'exercise_id': 'seed-weighted-pull-up', 'sets': 1, 'rep_min': 5, 'rep_max': 8, 'start_kg': 7.5}
    routine = api('POST', '/routines', {'name': 'Kort', 'exercises': [exercise]}, 201)['routine']
    [first] = start(api, plan(day(1, routine['id']), weeks=1, deload_weeks=[1]))['occurrences']
    assert (first['exercises'][0]['sets'], first['exercises'][0]['start_kg']) == (1, 7.5)


def test_a_plan_started_halfway_through_the_week_begins_today(api):
    value = plan(day(1), day(3), day(5, LOWER), weeks=2)
    body = api('POST', '/cycles', {'start_monday': MONDAY, 'plan': value})
    assert (body['cycle']['start_monday'], body['cycle']['weeks']) == (MONDAY, 2)
    assert [(item['date'], item['week'], item['day']) for item in body['occurrences']] == [
        ('2026-12-30', 1, 'B'), ('2027-01-01', 1, 'C'), ('2027-01-04', 2, 'A'), ('2027-01-06', 2, 'B'), ('2027-01-08', 2, 'C')]
    train(api, body['occurrences'][0])
    # Monday was never planned, so it does not count as missed.
    assert api('GET', '/statistics')['summary']['adherence_percent'] == 100


@pytest.mark.parametrize('monday,weeks', [(MONDAY, 1), ('2026-11-02', 4)], ids=['days_passed', 'long_over'])
def test_a_plan_without_workouts_from_today_on_is_refused(api, monday, weeks):
    current = start(api, plan())['cycle']
    refused = api('POST', '/cycles', {'start_monday': monday, 'plan': plan(day(1), day(2), weeks=weeks)}, 400)
    assert 'later start date' in refused['error']
    assert api('GET', '/bootstrap')['active_cycle'] == current


def test_the_largest_plan_is_accepted(api):
    body = start(api, plan(*[day(index // 2 + 1) for index in range(14)], weeks=52))
    assert len(body['occurrences']) == 728
    assert [item['day'] for item in body['occurrences'][:14]] == list('ABCDEFGHIJKLMN')
    assert len(api('GET', '/occurrences')['occurrences']) == 728


def test_the_built_in_plan_is_unchanged_without_a_custom_one(api):
    body = start(api)
    cycle_id = body['cycle']['id']
    expected = builtin_plan.build_cycle('lifter', cycle_id, MONDAY, now_ts=0, routines=models.baseline_routines('lifter'))
    without_time = lambda item: {key: value for key, value in item.items() if key not in {'created_at', 'updated_at'}}  # noqa: E731
    assert without_time(body['cycle']) == without_time(expected[0])
    assert [without_time(item) for item in body['occurrences']] == [without_time(item) for item in expected[1]]
    assert api('GET', '/bootstrap')['statistics']['muscle_targets'] == models.load_seed()['muscle_targets']


@pytest.mark.parametrize('changes', [
    {'weeks': 0}, {'weeks': 53}, {'weeks': None}, {'weeks': True}, {'weeks': '6'}, {'weeks': 4.5},
    {'days': []}, {'days': [day(1)] * 15}, {'days': None}, {'days': ['A']},
    {'days': [day(0)]}, {'days': [day(8)]}, {'days': [day(None)]},
    {'days': [day(1, 'routine-unknown')]}, {'days': [day(1, None)]}, {'days': [day(1, ['x'])]},
    {'deload_weeks': 'four'}, {'deload_weeks': [1.5]}, {'deload_weeks': [None]},
], ids=str)
def test_an_invalid_plan_changes_nothing(api, changes):
    current = start(api)['cycle']
    error = start_error(api, {**plan(), **changes})
    assert error
    after = api('GET', '/bootstrap')
    assert after['active_cycle'] == current and len(after['cycles']) == 1


def start_error(api, value):
    return api('POST', '/cycles', {'start_monday': MONDAY, 'plan': value}, 400)['error']


def test_an_archived_routine_is_named_in_the_message(api):
    routine = api('POST', f'/routines/{UPPER}/duplicate', {}, 201)['routine']
    api('DELETE', f"/routines/{routine['id']}")
    assert routine['name'] in start_error(api, plan(day(1, routine['id'])))
    assert 'no longer exists' in start_error(api, plan(day(1, 'routine-unknown')))


# Changing a running plan

def test_a_change_keeps_the_past_and_replaces_what_is_planned(api):
    before = start(api, plan(day(1), day(2), day(3), day(6)), monday='2026-12-21')
    old = before['occurrences']
    done = train(api, on(old, '2026-12-21'))
    api('PATCH', f"/occurrences/{on(old, '2027-01-02')['id']}", {'status': 'skipped'})

    body = api('PATCH', f"/cycles/{before['cycle']['id']}", {
        'base_revision': 1, 'plan': plan(day(3, LOWER), day(4), name='Nieuw', weeks=3, deload_weeks=[3])})

    assert (body['cycle']['name'], body['cycle']['weeks'], body['cycle']['end_date']) == ('Nieuw', 3, '2027-01-10')
    assert body['cycle']['revision'] == 2 and body['cycle']['start_monday'] == '2026-12-21'
    assert slots(body['occurrences']) == [
        ('2026-12-21', UPPER, 'completed'), ('2026-12-22', UPPER, 'planned'), ('2026-12-23', UPPER, 'planned'),
        ('2026-12-26', UPPER, 'planned'), ('2026-12-28', UPPER, 'planned'), ('2026-12-29', UPPER, 'planned'),
        ('2026-12-30', LOWER, 'planned'), ('2026-12-31', UPPER, 'planned'), ('2027-01-02', UPPER, 'skipped'),
        ('2027-01-06', LOWER, 'planned'), ('2027-01-07', UPPER, 'planned')]
    assert on(body['occurrences'], '2026-12-21')['session_id'] == done['id']
    assert {item['phase'] for item in body['occurrences'] if item['week'] == 3} == {'Semi-deload'}
    assert len({item['id'] for item in body['occurrences']}) == 11
    stored = api('GET', '/bootstrap')
    assert stored['active_cycle'] == body['cycle'] and stored['occurrences'] == body['occurrences']


def test_the_built_in_plan_can_become_a_custom_one(api):
    before = start(api)
    train(api, on(before['occurrences'], '2026-12-28'))
    body = api('PATCH', f"/cycles/{before['cycle']['id']}", {'plan': plan(day(1), day(3, LOWER), day(5), weeks=2)})
    assert slots(body['occurrences']) == [
        ('2026-12-28', 'A', 'completed'), ('2026-12-30', LOWER, 'planned'), ('2027-01-01', UPPER, 'planned'),
        ('2027-01-04', UPPER, 'planned'), ('2027-01-06', LOWER, 'planned'), ('2027-01-08', UPPER, 'planned')]


@pytest.mark.parametrize('new_days,still_planned', [
    (['trained', 'tomorrow'], [('2026-12-31', 'other')]),
    # Another routine on that day also counts as done, and a workout added to it does not.
    (['other'], []),
    (['other', 'trained'], [('2026-12-30', 'other')]),
], ids=['same', 'replaced', 'added'])
@pytest.mark.parametrize('custom', [True, False], ids=['custom', 'built_in'])
def test_a_day_that_was_trained_today_does_not_come_back(api, custom, new_days, still_planned):
    # The built-in plan trains its workout B, the lower body, on Wednesday.
    trained, other = (UPPER, LOWER) if custom else (LOWER, UPPER)
    days = {'trained': day(3, trained), 'other': day(3, other), 'tomorrow': day(4, other)}
    before = start(api, plan(day(3)) if custom else None)
    done = train(api, on(before['occurrences'], '2026-12-30'))

    body = api('PATCH', f"/cycles/{before['cycle']['id']}", {'plan': plan(*[days[key] for key in new_days], weeks=1)})

    from_today = [item for item in body['occurrences'] if item['date'] >= '2026-12-30']
    assert [item['session_id'] for item in from_today if item['status'] == 'completed'] == [done['id']]
    assert [(item['date'], item['routine_id']) for item in from_today if item['status'] == 'planned'] == [
        (when, other) for when, _ in still_planned]


@pytest.mark.parametrize('status', ['active', 'skipped'])
def test_an_active_or_skipped_workout_today_is_not_doubled(api, status):
    before = start(api, plan(day(3)))
    today = on(before['occurrences'], '2026-12-30')
    if status == 'active':
        train(api, today, finish=False)
    else:
        api('PATCH', f"/occurrences/{today['id']}", {'status': 'skipped'})
    body = api('PATCH', f"/cycles/{before['cycle']['id']}", {'plan': plan(day(3), weeks=1)})
    assert slots(body['occurrences']) == [('2026-12-30', UPPER, status)]


def test_a_workout_done_a_day_early_is_not_planned_again(api):
    before = start(api, plan(day(3, LOWER), day(4)))
    thursday = on(before['occurrences'], '2026-12-31')
    train(api, api('PATCH', f"/occurrences/{thursday['id']}", {'date': '2026-12-30'})['occurrence'])
    body = api('PATCH', f"/cycles/{before['cycle']['id']}", {'plan': plan(day(3, LOWER), day(4), weeks=1)})
    assert sorted(slots(body['occurrences'])) == [('2026-12-30', UPPER, 'completed'), ('2026-12-30', LOWER, 'planned')]


def test_a_plan_can_be_changed_twice_and_started_workouts_survive(api):
    cycle = start(api, plan(day(3), day(4)))['cycle']
    for revision, days in ((1, [day(3), day(5)]), (2, [day(3, LOWER), day(6)])):
        body = api('PATCH', f"/cycles/{cycle['id']}", {'base_revision': revision, 'plan': plan(*days, weeks=1)})
    assert slots(body['occurrences']) == [('2026-12-30', LOWER, 'planned'), ('2027-01-02', UPPER, 'planned')]
    session = train(api, on(body['occurrences'], '2026-12-30'))
    assert session['routine_id'] == LOWER


def test_a_change_needs_the_current_plan_and_revision(api):
    first = start(api, plan())['cycle']
    conflict = api('PATCH', f"/cycles/{first['id']}", {'base_revision': 7, 'plan': plan()}, 409)
    assert conflict['error'] == 'Revision conflict' and conflict['current'] == first
    second = start(api, plan())['cycle']
    api('PATCH', f"/cycles/{first['id']}", {'plan': plan()}, 409)
    api('PATCH', '/cycles/cycle-unknown', {'plan': plan()}, 404)
    for body in ({}, {'plan': {**plan(), 'weeks': 0}}):
        assert api('PATCH', f"/cycles/{second['id']}", body, 400)['error']
    assert api('GET', '/bootstrap')['active_cycle'] == second


def test_a_plan_that_would_already_be_over_is_refused(api):
    cycle = start(api, plan(weeks=10), monday='2026-11-30')['cycle']
    refused = api('PATCH', f"/cycles/{cycle['id']}", {'plan': plan(weeks=4)}, 400)
    assert 'week 5' in refused['error']
    assert api('GET', '/bootstrap')['active_cycle'] == cycle
    assert api('PATCH', f"/cycles/{cycle['id']}", {'plan': plan(weeks=5)})['cycle']['weeks'] == 5


# Stopping a plan

def test_stopping_a_plan_keeps_the_history(api):
    body = start(api, plan())
    train(api, on(body['occurrences'], '2026-12-28'))
    path = f"/cycles/{body['cycle']['id']}"

    stopped = api('DELETE', path)

    assert stopped['cycle']['status'] == 'archived' and stopped['profile']['active_cycle_id'] == ''
    after = api('GET', '/bootstrap')
    assert after['active_cycle'] is None and after['occurrences'] == []
    assert len(after['history']) == 1 and after['statistics']['summary']['completed_workouts'] == 1
    assert api('DELETE', path)['cycle']['revision'] == stopped['cycle']['revision']
    api('DELETE', '/cycles/cycle-unknown', status=404)


# Routines in a plan

def test_changing_a_routine_updates_its_planned_workouts(api):
    body = start(api, plan(day(1), day(3, LOWER), day(5), weeks=2, deload_weeks=[2]))
    finished = on(body['occurrences'], '2026-12-28')
    train(api, finished)
    exercises = [{'exercise_id': 'seed-weighted-pull-up', 'sets': 5, 'rep_min': 5, 'rep_max': 8, 'start_kg': 10}]

    changed = api('PATCH', f'/routines/{UPPER}', {'name': 'Rug', 'focus': 'Kracht', 'exercises': exercises})

    assert changed['propagated_occurrences'] == 3
    current = {item['id']: item for item in api('GET', '/occurrences')['occurrences']}
    assert current[finished['id']]['exercises'] == finished['exercises']
    updated = [item for item in current.values() if item['name'] == 'Rug']
    assert [(item['week'], item['focus'], item['exercises'][0]['sets'], item['revision']) for item in updated] == [
        (1, 'Kracht', 5, 2), (2, 'Kracht', 3, 2), (2, 'Kracht', 3, 2)]
    assert updated[0]['exercises'][0]['exercise_name'] == 'Weighted Pull-Up'
    assert {item['revision'] for item in current.values() if item['routine_id'] == LOWER} == {1}


def test_the_built_in_plan_still_follows_block_and_day(api):
    start(api)
    routine = next(item for item in api('GET', '/routines')['routines'] if item['id'] == UPPER)
    changed = api('PATCH', f'/routines/{UPPER}', {'exercises': routine['exercises'][:2]})
    assert changed['propagated_occurrences'] == 5
    counts = {(item['week'], len(item['exercises'])) for item in api('GET', '/occurrences')['occurrences'] if item['day'] == 'A'}
    assert {week for week, count in counts if count == 2} == {1, 2, 3, 4, 5}


@pytest.mark.parametrize('custom', [True, False], ids=['custom', 'built_in'])
@pytest.mark.parametrize('whole_routine', [True, False], ids=['whole_routine', 'only_archived'])
def test_archiving_and_restoring_a_routine_leaves_planned_workouts_alone(api, custom, whole_routine):
    planned = start(api, plan(day(1), day(3), weeks=5, deload_weeks=[5]) if custom else None)['occurrences']
    efforts = {(item['early_rpe'], item['last_rpe']) for occurrence in planned for item in occurrence['exercises']}
    assert custom or len(efforts) > 1
    for archived in (True, False):
        routine = next(item for item in api('GET', '/routines')['routines'] if item['id'] == UPPER)
        body = {**routine, 'archived': archived} if whole_routine else {'archived': archived}
        changed = api('PATCH', f'/routines/{UPPER}', body)
        assert changed['routine']['archived'] is archived and changed['propagated_occurrences'] == 0
        assert api('GET', '/occurrences')['occurrences'] == planned
    # A real change still reaches the plan, also in the same request as archiving.
    assert api('PATCH', f'/routines/{UPPER}', {'archived': True, 'name': 'Rug'})['propagated_occurrences'] > 0


def test_a_copied_routine_is_not_part_of_the_built_in_plan(api):
    planned = start(api)['occurrences']
    copy = api('POST', f'/routines/{UPPER}/duplicate', {}, 201)['routine']
    assert (copy['block'], copy['day'], copy['seeded']) == (0, '', False)

    changed = api('PATCH', f"/routines/{copy['id']}", {**copy, 'name': 'Kopie', 'exercises': copy['exercises'][:1]})

    assert changed['propagated_occurrences'] == 0
    assert api('GET', '/occurrences')['occurrences'] == planned
    assert [item['name'] for item in start(api)['occurrences']] == [item['name'] for item in planned]


def test_a_copy_from_before_this_fix_no_longer_changes_the_plan(api):
    planned = start(api)['occurrences']
    copy = {**models.baseline_routines('lifter')[0], 'id': 'routine-old', 'name': 'A · Pull Copy', 'seeded': False, 'revision': 1}
    workout_repo.set_record(None, workout_repo.ROUTINE_COLLECTION, 'lifter', 'routine-old', copy)
    changed = api('PATCH', '/routines/routine-old', {'exercises': copy['exercises'][:1]})
    assert changed['propagated_occurrences'] == 0
    assert api('GET', '/occurrences')['occurrences'] == planned
    contents = [[item['exercise_id'] for item in occurrence['exercises']] for occurrence in planned]
    assert [[item['exercise_id'] for item in occurrence['exercises']] for occurrence in start(api)['occurrences']] == contents


def test_restoring_the_original_routines_keeps_a_custom_plan_intact(api):
    own = api('POST', '/routines', {'name': 'Eigen', 'exercises': [{'exercise_id': 'seed-weighted-pull-up', 'sets': 2}]}, 201)['routine']
    body = start(api, plan(day(1), day(3, own['id']), weeks=12))
    api('PATCH', f'/routines/{UPPER}', {'exercises': [{'exercise_id': 'seed-weighted-pull-up', 'sets': 1}]})
    assert api('POST', '/program/restore', {})['restored_occurrences'] == 12
    after = api('GET', '/occurrences')['occurrences']
    assert [item['exercises'] for item in after] == [item['exercises'] for item in body['occurrences']]


# The week's own targets in the built-in plan

TARGETS = ('exercise_id', 'exercise_name', 'muscle_group', 'sets', 'rep_min', 'rep_max', 'start_kg', 'rest_seconds',
           'technique', 'early_rpe', 'last_rpe')


def targets(occurrence):
    return [{key: item[key] for key in TARGETS} for item in occurrence['exercises']]


def imported(occurrence):
    """The exercises that the imported schedule has for this week and day."""
    rows = [item for item in models.load_seed()['prescriptions']
            if item['week'] == occurrence['week'] and item['day'][0] == occurrence['day']]
    return [{key: item[key] for key in TARGETS} for item in sorted(rows, key=lambda item: item['order'])]


def planned_for(api, letter):
    return {item['week']: item for item in api('GET', '/occurrences')['occurrences'] if item['day'] == letter}


def edit_upper(api, change):
    """Change the routine for day A of weeks 1 to 5 the way the app does: load it, change it, send it back."""
    routine = next(item for item in api('GET', '/routines')['routines'] if item['id'] == UPPER)
    change(routine)
    return api('PATCH', f'/routines/{UPPER}', {
        'base_revision': routine['revision'], 'name': routine['name'], 'exercises': routine['exercises']})


def test_every_workout_of_the_built_in_plan_follows_the_imported_week(api):
    occurrences = start(api)['occurrences']
    assert len(occurrences) == 40
    for occurrence in occurrences:
        assert targets(occurrence) == imported(occurrence), (occurrence['week'], occurrence['day'])
    assert len({item['muscle_group'] for item in planned_for(api, 'D')[1]['exercises']} - {''}) > 1


def test_restoring_the_original_plan_brings_every_workout_back(api):
    start(api)
    edit_upper(api, lambda routine: routine['exercises'].pop())
    assert api('POST', '/program/restore', {})['restored_occurrences'] == 40
    for occurrence in api('GET', '/occurrences')['occurrences']:
        assert targets(occurrence) == imported(occurrence), (occurrence['week'], occurrence['day'])


def damage(occurrence):
    """Turn a workout into what the server stored before these targets were kept."""
    originals = {item['exercise_id']: item for routine in models.baseline_routines('lifter')
                 if (routine['block'], routine['day']) == (occurrence['block'], occurrence['day']) for item in routine['exercises']}
    for item in occurrence['exercises']:
        if occurrence['day'] == 'D':
            item.update({'exercise_name': item['exercise_id'], 'muscle_group': '', 'early_rpe': None, 'last_rpe': None})
        if occurrence['day'] == 'B':  # An edit of its routine.
            item.update({'early_rpe': 8, 'last_rpe': 9})
        if occurrence['week'] == 5:
            item.update({key: originals[item['exercise_id']][key] for key in ('sets', 'technique')})
    if occurrence['day'] == 'D' and occurrence['week'] == 7:  # After restoring the original plan.
        occurrence['exercises'] = []
    workout_repo.set_record(None, workout_repo.OCCURRENCE_COLLECTION, 'lifter', occurrence['id'], occurrence)
    return occurrence


def stored(occurrence):
    return workout_repo.get_record(None, workout_repo.OCCURRENCE_COLLECTION, 'lifter', occurrence['id']).to_dict()


def test_an_older_plan_is_complete_again_when_it_is_read(api):
    before = {item['id']: damage(item) for item in start(api)['occurrences']}
    started = {('D', 1): 'completed', ('D', 2): 'active', ('D', 3): 'skipped'}
    for occurrence in before.values():
        if (occurrence['day'], occurrence['week']) in started:
            occurrence['status'] = started[(occurrence['day'], occurrence['week'])]
            workout_repo.set_record(None, workout_repo.OCCURRENCE_COLLECTION, 'lifter', occurrence['id'], occurrence)

    listed = api('GET', '/occurrences')['occurrences']

    assert listed == api('GET', '/bootstrap')['occurrences']
    for occurrence in listed:
        if occurrence['status'] in {'completed', 'active'}:
            assert occurrence == before[occurrence['id']]
        else:
            assert targets(occurrence) == imported(occurrence), (occurrence['week'], occurrence['day'])
            assert occurrence['revision'] == before[occurrence['id']]['revision']
        # Reading alone does not write.
        assert stored(occurrence) == before[occurrence['id']]


def test_the_next_change_of_an_older_workout_stores_the_repair(api):
    occurrences = [damage(item) for item in start(api)['occurrences']]
    moved, trained, removed = (item for item in occurrences if item['day'] == 'D' and item['week'] in (5, 6, 7))

    answer = api('PATCH', f"/occurrences/{moved['id']}", {'base_revision': 1, 'date': '2027-02-02'})['occurrence']
    assert targets(answer) == imported(moved) and stored(moved)['exercises'] == answer['exercises']

    session = train(api, trained)
    assert [item['exercise_name'] for item in session['exercises']] == [item['exercise_name'] for item in imported(trained)]
    assert [item['last_rpe'] for item in session['exercises']] == [item['last_rpe'] for item in imported(trained)]
    assert targets(stored(trained)) == imported(trained) and stored(trained)['status'] == 'completed'

    # A finished workout stays as it was, until deleting it plans the workout again.
    removed.update({'status': 'completed', 'session_id': session['id']})
    workout_repo.set_record(None, workout_repo.OCCURRENCE_COLLECTION, 'lifter', removed['id'], removed)
    session.update({'occurrence_id': removed['id']})
    workout_repo.set_record(None, workout_repo.SESSION_COLLECTION, 'lifter', session['id'], session)
    assert targets(api('DELETE', f"/sessions/{session['id']}")['occurrence']) == imported(removed)


def test_renaming_a_built_in_routine_only_changes_the_name(api):
    start(api)
    before = planned_for(api, 'A')
    changed = edit_upper(api, lambda routine: routine.update(name='Rug en borst'))
    assert changed['propagated_occurrences'] == 5
    after = planned_for(api, 'A')
    assert {week: item['name'] for week, item in after.items() if week <= 5} == dict.fromkeys(range(1, 6), 'Rug en borst')
    for week in range(1, 11):
        assert after[week]['exercises'] == before[week]['exercises']
        assert week <= 5 or after[week] == before[week]


def test_an_edit_reaches_every_week_but_keeps_its_effort_and_deload(api):
    start(api)
    before = {week: targets(item) for week, item in planned_for(api, 'A').items()}

    def change(routine):
        first, second, third = routine['exercises'][:3]
        first.update({'rep_min': 5, 'start_kg': 7.5})
        second.update({'sets': 5, 'technique': 'Langzaam zakken'})
        third['sets'] = 2
        routine['exercises'][3:5] = reversed(routine['exercises'][3:5])

    edit_upper(api, change)

    for week, occurrence in planned_for(api, 'A').items():
        expected = [dict(item) for item in before[week]]
        if week <= 5:
            expected[0].update({'rep_min': 5, 'start_kg': 7.5})
            # The deload week never has more than three sets of an exercise.
            expected[1].update({'sets': 3 if week == 5 else 5, 'technique': 'Langzaam zakken'})
            expected[2]['sets'] = 2
            expected[3:5] = reversed(expected[3:5])
        assert targets(occurrence) == expected, week
    # Starting again gives the same plan as changing the running one.
    changed = {week: targets(item) for week, item in planned_for(api, 'A').items()}
    start(api)
    assert {week: targets(item) for week, item in planned_for(api, 'A').items()} == changed


def test_a_new_exercise_gets_the_name_and_targets_of_each_week(api):
    own = api('POST', '/exercises', {'name': 'Kuitheffen', 'muscle_group': 'Kuiten'}, 201)['exercise']
    start(api)
    before = {week: targets(item) for week, item in planned_for(api, 'A').items()}
    # Both clients send this effort for every exercise that is added to a routine.
    added = {'exercise_id': own['id'], 'sets': 4, 'rep_min': 10, 'rep_max': 15, 'rest_seconds': 90, 'early_rpe': 8, 'last_rpe': 9}
    edit_upper(api, lambda routine: routine['exercises'].insert(1, added))

    after = planned_for(api, 'A')
    rows = {week: after[week]['exercises'].pop(1) for week in range(1, 6)}
    assert {week: targets(after[week]) for week in after} == before
    assert {(row['exercise_name'], row['muscle_group'], row['rep_max'], row['order']) for row in rows.values()} == {
        ('Kuitheffen', 'Kuiten', 15, 2)}
    # Exercises with this rest build up to the second week and ease off in the fifth.
    assert [(row['early_rpe'], row['last_rpe'], row['sets']) for row in rows.values()] == [
        (8.5, 9.5, 4), (9.5, 10, 4), (9.5, 10, 4), (9.5, 10, 4), (7, 8, 3)]


def test_an_edit_does_not_bring_back_earlier_ones_in_an_original_plan(api):
    edit_upper(api, lambda routine: (routine['exercises'].pop(), routine['exercises'][0].update(sets=1)))
    api('POST', '/cycles', {'start_monday': MONDAY, 'restore_excel_baseline': True})
    edit_upper(api, lambda routine: routine['exercises'][1].update(rep_max=20))
    for week, occurrence in planned_for(api, 'A').items():
        expected = imported(occurrence)
        if week <= 5:
            expected[1]['rep_max'] = 20
        assert targets(occurrence) == expected, week


# Deleting a workout

def test_a_deleted_workout_leaves_no_trace_in_the_numbers(api):
    body = start(api, plan(day(1), day(2)))
    monday, tuesday = body['occurrences'][:2]
    train(api, monday, kg=20)
    mistake = train(api, tuesday, kg=200)
    assert api('GET', '/statistics')['records']['seed-weighted-pull-up']['heaviest_kg'] == 200

    deleted = api('DELETE', f"/sessions/{mistake['id']}")

    assert deleted['ok'] is True
    assert deleted['occurrence'] == {**tuesday, 'status': 'planned', 'session_id': '', 'revision': 4,
                                     'updated_at': deleted['occurrence']['updated_at']}
    after = api('GET', '/bootstrap')
    assert [item['name'] for item in after['history']] == [monday['name']]
    assert after['statistics']['records']['seed-weighted-pull-up']['heaviest_kg'] == 20
    assert after['statistics']['weekly']['1']['completed_sets'] == 1
    assert after['previous_values']['seed-weighted-pull-up'][0]['kg'] == 20
    assert on(after['occurrences'], '2026-12-29') == deleted['occurrence']
    api('DELETE', f"/sessions/{mistake['id']}", status=404)
    assert train(api, deleted['occurrence'])['status'] == 'completed'


def test_a_running_workout_forgets_a_deleted_one(api):
    occurrences = start(api, plan(day(1), day(2)))['occurrences']
    mistake = train(api, occurrences[0], kg=200)
    running = train(api, occurrences[1], finish=False)
    assert running['exercises'][0]['previous_sets'][0]['kg'] == 200
    api('DELETE', f"/sessions/{mistake['id']}")
    assert api('GET', '/bootstrap')['active_session']['exercises'][0]['previous_sets'] == []


def test_only_a_finished_workout_can_be_deleted(api):
    occurrence = start(api, plan())['occurrences'][0]
    session = train(api, occurrence, finish=False)
    path = f"/sessions/{session['id']}"
    assert api('DELETE', path, status=409)['error']
    api('PATCH', path, {'status': 'paused'})
    api('DELETE', path, status=409)
    api('POST', path + '/discard', {})
    # Discarding already freed the planned workout, so a new session on it must stay linked.
    again = train(api, occurrence)
    assert api('DELETE', path) == {'ok': True, 'occurrence': None}
    assert api('GET', '/occurrences')['occurrences'][0]['session_id'] == again['id']
    assert 'error' in api('DELETE', '/sessions/session-unknown', status=404)


def test_a_workout_without_a_plan_can_be_deleted(api):
    session = api('POST', '/sessions', {'routine_id': UPPER}, 201)['session']
    api('POST', f"/sessions/{session['id']}/finish", {})
    assert api('DELETE', f"/sessions/{session['id']}") == {'ok': True, 'occurrence': None}
    assert api('GET', '/bootstrap')['history'] == []


@pytest.mark.parametrize('method,path', [
    ('PATCH', '/cycles/some-plan'), ('DELETE', '/cycles/some-plan'), ('DELETE', '/sessions/some-session'),
])
def test_new_actions_need_an_admin_whose_account_accepts_changes(api, client, runtime, monkeypatch, method, path):
    monkeypatch.setattr(access_service, 'account_write_guard', lambda app_ctx, _uid: (app_ctx.jsonify({'error': 'closing'}), 409))
    assert client.open(API + path, method=method, json={}).get_json() == {'error': 'closing'}
    monkeypatch.setitem(runtime.__dict__, 'is_admin_user', lambda _decoded: False)
    assert client.open(API + path, method=method, json={}).status_code == 403


# Numbers for plans of any length

def test_weekly_targets_and_adherence_cover_a_long_plan(api):
    monday = (TODAY - timedelta(days=TODAY.weekday() + 7 * 19)).isoformat()
    body = start(api, plan(day(1), day(2, LOWER), day(6, optional=True), weeks=30, deload_weeks=[20]), monday=monday)
    twentieth = [item for item in body['occurrences'] if item['week'] == 20]
    session = train(api, twentieth[0])
    assert (session['week'], session['phase'], session['day']) == (20, 'Semi-deload', 'A')

    statistics = api('GET', '/statistics')

    required = [item for item in body['occurrences'] if not item['optional'] and item['date'] <= TODAY.isoformat()]
    assert len(required) == 40
    assert statistics['summary']['adherence_percent'] == 2.5
    assert len(statistics['weekly']) == 30
    planned_sets = sum(item['sets'] for occurrence in twentieth[:2] for item in occurrence['exercises'])
    assert statistics['weekly']['20']['target_sets'] == planned_sets and statistics['weekly']['20']['completed_sets'] == 1
    targets = {item['muscle_group']: item['weekly_sets'] for item in statistics['muscle_targets']}
    assert {len(weekly) for weekly in targets.values()} == {30}
    assert sum(weekly[19] for weekly in targets.values()) == planned_sets
    assert targets['Back/Lats'][18] > targets['Back/Lats'][19]


def test_a_new_plan_starts_its_weeks_at_zero(api):
    train(api, start(api)['occurrences'][0])
    start(api, plan())
    statistics = api('GET', '/statistics')
    assert statistics['weekly']['1']['completed_sets'] == 0
    assert statistics['summary']['completed_workouts'] == 1 and statistics['records']


def test_previous_values_follow_the_routine_and_not_the_letter(api):
    built_in = start(api)['occurrences']
    train(api, built_in[0], kg=15)
    changed = api('PATCH', f"/cycles/{built_in[0]['cycle_id']}", {'plan': plan(day(3, LOWER), day(4), weeks=1)})
    wednesday, thursday = changed['occurrences'][-2:]
    assert (wednesday['day'], thursday['day']) == ('A', 'B')
    lower = train(api, wednesday, finish=False)
    assert all(item['previous_sets'] == [] for item in lower['exercises'])
    api('POST', f"/sessions/{lower['id']}/discard", {})
    assert train(api, thursday, finish=False)['exercises'][0]['previous_sets'][0]['kg'] == 15


# Storage

class FakeDatabase:
    """Records every commit, and refuses one that Firestore would refuse."""
    def __init__(self):
        self.commits = []

    def collection(self, name):
        return SimpleNamespace(document=lambda key: (name, key))

    def batch(self):
        writes = []

        def commit():
            assert 0 < len(writes) <= 500
            self.commits.append(list(writes))

        return SimpleNamespace(set=lambda ref, payload, merge: writes.append((ref, payload)),
                               delete=lambda ref: writes.append((ref, None)), commit=commit)


def test_many_records_are_written_in_a_few_ordered_commits():
    database = FakeDatabase()
    occurrences = [(workout_repo.OCCURRENCE_COLLECTION, f'item-{index}', {'week': index}) for index in range(728)]
    workout_repo.write_many(database, 'lifter', [*occurrences, (workout_repo.CYCLE_COLLECTION, 'plan', {'weeks': 52})])
    assert [len(commit) for commit in database.commits] == [400, 329]
    assert database.commits[0][0] == (('workout_occurrences', 'lifter__item-0'), {'week': 0, 'uid': 'lifter', 'id': 'item-0'})
    assert database.commits[-1][-1][0] == ('workout_cycles', 'lifter__plan')


def test_large_records_are_spread_over_more_commits():
    database = FakeDatabase()
    large = {'notes': 'x' * 1024 * 1024}
    workout_repo.write_many(database, 'lifter', [(workout_repo.SESSION_COLLECTION, str(index), large) for index in range(9)])
    assert [len(commit) for commit in database.commits] == [4, 4, 1]


def test_a_workout_and_its_place_in_the_plan_change_in_one_commit():
    database = FakeDatabase()
    workout_repo.write_many(database, 'lifter', [
        (workout_repo.SESSION_COLLECTION, 'session', None), (workout_repo.OCCURRENCE_COLLECTION, 'item', {'status': 'planned'})])
    [commit] = database.commits
    assert commit[0] == (('workout_sessions', 'lifter__session'), None)
    workout_repo.write_many(database, 'lifter', [])
    assert len(database.commits) == 1
    with pytest.raises(ValueError):
        workout_repo.write_many(database, 'lifter', [('users', 'lifter', None)])


def test_a_day_letter_never_runs_out():
    assert len(set(plans.DAY_LETTERS)) == plans.MAX_DAYS == 14
