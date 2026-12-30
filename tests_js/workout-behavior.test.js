const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadBehaviorUtils() {
  const window = {
    WorkoutUtils: {},
    LectureProcessorHtml: { escapeHtml: (value) => String(value) },
    LectureProcessorUx: {},
  };
  const context = vm.createContext({
    window,
    document: { addEventListener() {} },
    navigator: { onLine: true },
    Promise,
    Date,
    Math,
    Number,
    String,
    Object,
    Array,
    JSON,
  });
  const source = fs.readFileSync(path.join(__dirname, '..', 'static', 'js', 'workout.js'), 'utf8');
  vm.runInContext(source, context, { filename: 'workout.js' });
  return window.WorkoutBehaviorUtils;
}

test('trend model reports real dates, extrema, and latest change', () => {
  const utils = loadBehaviorUtils();
  const model = utils.trendModel([
    { date: '2026-07-01', weight_kg: 63.2 },
    { date: '2026-07-08', weight_kg: 62.4 },
    { date: '2026-07-15', weight_kg: 62.7 },
  ], (entry) => entry.weight_kg);

  assert.deepEqual(Array.from(model.dates), ['2026-07-01', '2026-07-08', '2026-07-15']);
  assert.equal(model.min, 62.4);
  assert.equal(model.max, 63.2);
  assert.equal(model.latest, 62.7);
  assert.ok(Math.abs(model.change - 0.3) < 1e-9);
});

test('share cancellation recognizes AbortError without fallback copying', () => {
  const utils = loadBehaviorUtils();
  assert.equal(utils.isAbortError({ name: 'AbortError' }), true);
  assert.equal(utils.isAbortError({ code: 20 }), true);
  assert.equal(utils.isAbortError(new Error('share failed')), false);
});

test('the current week stays within the length of the plan', () => {
  const { planWeek } = loadBehaviorUtils();
  const on = (day) => new Date(day + 'T12:00:00');
  const custom = { start_monday: '2026-09-28', weeks: 26, plan: { deload_weeks: [] } };
  assert.equal(planWeek(custom, on('2026-12-30')), 14);
  assert.equal(planWeek(custom, on('2027-12-30')), 26);
  assert.equal(planWeek({ ...custom, weeks: 3 }, on('2026-12-30')), 3);
  assert.equal(planWeek(custom, on('2026-09-01')), 1);
  // The built-in plan has no length of its own.
  assert.equal(planWeek({ start_monday: '2026-09-28' }, on('2026-12-30')), 10);
  assert.equal(planWeek(null), 0);
});

test('a custom plan only knows build and deload weeks', () => {
  const { planPhase } = loadBehaviorUtils();
  const phases = (cycle) => [1, 4, 5, 6, 12].map((week) => planPhase(cycle, week));
  assert.deepEqual(phases({ plan: { deload_weeks: [4, 12] } }), ['Build', 'Semi-deload', 'Build', 'Build', 'Semi-deload']);
  assert.deepEqual(phases({}), ['Build', 'Build', 'Semi-deload', 'Novelty', 'Novelty']);
});
