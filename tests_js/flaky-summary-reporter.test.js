'use strict';

// The Playwright reporter that lists tests which passed only on a retry, on GitHub.
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const FlakySummaryReporter = require('../e2e/reporters/flaky-summary.js');

const root = path.join(os.tmpdir(), 'flaky-summary-workspace');
function fakeTest(title, outcome, tries, line = 7) {
  return {
    titlePath: () => ['', 'academy', 'e2e/academy-example.spec.js', 'group', title],
    location: { file: path.join(root, 'e2e', 'academy-example.spec.js'), line },
    results: Array.from({ length: tries }),
    outcome: () => outcome,
  };
}

function run(tests, env) {
  const saved = { ...process.env };
  const written = [];
  const write = process.stdout.write;
  Object.assign(process.env, env);
  process.stdout.write = chunk => { written.push(String(chunk)); return true; };
  try {
    const reporter = new FlakySummaryReporter();
    reporter.onBegin({ rootDir: root }, { allTests: () => tests });
    reporter.onEnd({ status: 'passed' });
  } finally {
    process.stdout.write = write;
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  }
  return written.join('');
}

test('on GitHub a flaky test gets a warning at its line and a line in the job summary', () => {
  const summary = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'flaky-summary-')), 'summary.md');
  const output = run([fakeTest('steady', 'expected', 1), fakeTest('one: two, three\nfour', 'flaky', 2, 12)],
    { GITHUB_ACTIONS: 'true', GITHUB_WORKSPACE: root, GITHUB_STEP_SUMMARY: summary });
  assert.equal(output, '::warning file=e2e/academy-example.spec.js,line=12,title=Flaky test::'
    + '[academy] "group › one: two, three%0Afour" failed first and passed on try 2.\n');
  const written = fs.readFileSync(summary, 'utf8');
  assert.match(written, /^### 1 flaky test\n/);
  assert.match(written, /- `e2e\/academy-example\.spec\.js:12` \[academy\] group › one: two, three\nfour \(passed on try 2\)/);
  assert.doesNotMatch(written, /steady/);
});

test('a run without flaky tests says so in the summary and warns about nothing', () => {
  const summary = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'flaky-summary-')), 'summary.md');
  const output = run([fakeTest('steady', 'expected', 1), fakeTest('broken', 'unexpected', 2)],
    { GITHUB_ACTIONS: 'true', GITHUB_WORKSPACE: root, GITHUB_STEP_SUMMARY: summary });
  assert.equal(output, '');
  assert.equal(fs.readFileSync(summary, 'utf8'), 'No test passed only on a retry.\n\n');
});

test('outside GitHub the reporter writes nothing', () => {
  const output = run([fakeTest('wobbly', 'flaky', 2)], { GITHUB_ACTIONS: '' });
  assert.equal(output, '');
});
