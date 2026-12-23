// E2E smoke suite for pull requests and local verification.
const { defineConfig } = require('@playwright/test');
const { existsSync } = require('fs');

const testPort = Number(process.env.PLAYWRIGHT_PORT || process.env.PORT || 5113);
const baseUrl = `http://127.0.0.1:${testPort}`;
const physioPort = Number(process.env.PHYSIO_E2E_PORT || 8766);
const physioBaseUrl = `http://127.0.0.1:${physioPort}`;
const physioOwnerToken = process.env.PHYSIO_COMPANION_OWNER_TOKEN
  || 'playwright-owner-token-for-isolated-e2e-only';
const pythonCommand = existsSync('.venv/bin/python')
  ? '.venv/bin/python'
  : (existsSync('venv/bin/python') ? 'venv/bin/python' : 'python3');

// xPED Academy specs run as their own project so CI can shard them separately. The other xped-* specs cover
// the course pages that Lecture Processor itself serves and belong to its own project.
const academySpecs = /(?:^|[\\/])(?:academy-[^\\/]*|xped-(?:academy|collaboration|report-analytics|step-time))\.spec\.js$/;
// Academy specs that guard behaviour Safari has handled differently also run in WebKit.
const academyWebkitSpecs = /(?:^|[\\/])academy-(?:safari-parity|menu-motion|drawing-examples|library-navigation|private-balance-settings|format|live-format|author-feedback|miniplan-card|private-balance|balance-motion|balance-card|beamer-media|beamer-room|learner-phone-details|live-phone|live-phone-states|presenter-notes|editor-flow|settings-follow|balance-posts|balance-texts|statement-flip)\.spec\.js$/;
// Lecture Processor pages that people open in Safari also run in WebKit: the course editor, library, player and
// reports, Study Library, Study Plan, the workout app and the dark appearance of every main page.
const lectureProcessorWebkitSpecs = /(?:^|[\\/])(?:xped-(?:builder|builder-sharing|learner-review|lecture-processor-look|lecture-processor-start-page|library-review|player|player-stations|player-timing|workspace)|study-library-behaviour|study-plan|theme|workout-mobile)\.spec\.js$/;

process.env.PHYSIO_COMPANION_URL = `${physioBaseUrl}/physio`;
process.env.PHYSIO_COMPANION_OWNER_TOKEN = physioOwnerToken;

module.exports = defineConfig({
  testDir: './e2e',
  timeout: 30_000,
  // One retry keeps a rare hiccup from failing a run; the flaky summary lists every test that needed it.
  retries: 1,
  reporter: [['list'], ['html', { open: 'never' }], ['./e2e/reporters/flaky-summary.js']],
  use: {
    baseURL: baseUrl,
    trace: 'on-first-retry',
    screenshot: 'only-on-failure'
  },
  projects: [
    { name: 'lectureprocessor', testIgnore: academySpecs },
    { name: 'lectureprocessor-webkit', testMatch: lectureProcessorWebkitSpecs, use: { browserName: 'webkit' } },
    { name: 'academy', testMatch: academySpecs },
    { name: 'academy-webkit', testMatch: academyWebkitSpecs, use: { browserName: 'webkit' } }
  ],
  webServer: [
    {
      command: `${pythonCommand} scripts/run_ui_preview.py --port ${testPort}`,
      url: baseUrl,
      reuseExistingServer: false,
      timeout: 90_000,
      env: {
        PORT: String(testPort),
        FLASK_DEBUG: '0',
        ENABLE_RUNTIME_JOB_RECOVERY: '0',
        ENABLE_BATCH_JOB_RECOVERY: '0',
        SENTRY_DSN_BACKEND: '',
        SENTRY_DSN_FRONTEND: ''
      }
    },
    {
      command: `${pythonCommand} scripts/run_physio_companion_e2e.py --port ${physioPort}`,
      url: `${physioBaseUrl}/healthz`,
      reuseExistingServer: false,
      timeout: 90_000,
      env: {
        PHYSIO_COMPANION_OWNER_TOKEN: physioOwnerToken
      }
    }
  ]
});
