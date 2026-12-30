const { safariButtonFocus } = require('./helpers/safari-press');
const { expectProductControls } = require('./helpers/control-audit');
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');

function workoutTemplateForBrowser() {
  // Expand the shared head so the page gets theme.css (colour and layer tokens) as in production.
  const preferencesHead = fs.readFileSync(path.resolve('templates/_preferences_head.html'), 'utf8').replace(/\{#[\s\S]*?#\}/g, '');
  return fs.readFileSync(path.resolve('templates/workout.html'), 'utf8')
    .replace("{% include '_firebase_scripts.html' %}", fs.readFileSync('templates/_firebase_scripts.html', 'utf8').replace(/\{#[\s\S]*?#\}/g, ''))
    .replace(/\{% include '_preferences_head.html' %\}/g, preferencesHead)
    .split('\n')
    .filter((line) => !line.includes('firebasejs') && !line.includes("js/firebase-bootstrap.js") && !line.includes("js/auth-utils.js"))
    .join('\n')
    .replace(/\{\{\s*url_for\('static', filename='([^']+)'\)\s*\}\}/g, '/static/$1')
    .replace(/\{\{\s*url_for\('static', filename=workout_utils_js_asset or '([^']+)'\)\s*\}\}/g, '/static/$1')
    .replace(/\{\{\s*url_for\('static', filename=workout_js_asset or '([^']+)'\)\s*\}\}/g, '/static/$1');
}

function workoutBootstrapFixture() {
  const warmupDefaults = [{ percent: 40, reps: 10 }, { percent: 60, reps: 5 }, { percent: 80, reps: 3 }];
  const exercise = {
    id: 'exercise-1', name: 'Goblet squat', muscle_group: 'Quadriceps', equipment: 'Dumbbell',
    tracking_type: 'weight_reps', load_type: 'Dumbbell', default_rest_seconds: 90,
    pair_multiplier: 1, archived: false, seeded: true,
  };
  const profile = {
    revision: 1, bodyweight_kg: 63, handle_weight_kg: 2, optional_day_enabled: true,
    training_days: { A: 1, B: 3, C: 5, D: 6 }, start_tests: [],
    settings: {
      default_rest_seconds: 90, previous_values_scope: 'same_routine', rpe_enabled: true,
      warmup_sets_in_statistics: false, smart_superset_scrolling: true, keep_awake: false,
      live_pr_notifications: true, timer_sound: true, timer_volume: 0.75,
      rest_notifications: false, warmup_steps: warmupDefaults,
    },
  };
  return {
    seed: {
      start_tests: [], warmup_defaults: warmupDefaults,
      available_loads: { backpack_kg: [0, 5, 10], dumbbell_per_hand_kg: [0, 5, 10, 15] },
    },
    profile,
    exercises: [exercise],
    routines: [{ id: 'routine-1', name: 'Full body', archived: false, seeded: true, exercises: [{ exercise_id: exercise.id, sets: 3, rep_min: 8, rep_max: 12 }] }],
    cycles: [],
    active_cycle: { id: 'cycle-1', name: '10-week program', start_monday: '2026-07-13' },
    occurrences: [{ id: 'occurrence-1', week: 1, day: 'A', name: 'Full body', date: '2026-07-19', status: 'planned', phase: 'Build', optional: false, exercises: [{ exercise_id: exercise.id }] }],
    active_session: null,
    history: [],
    previous_values: {},
    bodyweight: [{ date: '2026-07-01', weight_kg: 63.2 }, { date: '2026-07-15', weight_kg: 62.7 }],
    shares: [],
    statistics: {
      summary: { adherence_percent: 67, completed_workouts: 2, optional_d_completed: 0, total_volume_kg: 4600, total_duration_seconds: 3600 },
      weekly: { '1': { target_sets: 3, completed_sets: 2, muscles: { Quadriceps: 2 } } },
      muscle_targets: [{ muscle_group: 'Quadriceps', weekly_sets: [3, 3, 3, 3, 3, 3, 3, 3, 3, 3] }],
      exercise_history: { 'exercise-1': [{ name: 'Goblet squat', date: '2026-07-01', estimated_1rm: 20 }, { name: 'Goblet squat', date: '2026-07-15', estimated_1rm: 22 }] },
      bodyweight: [{ date: '2026-07-01', weight_kg: 63.2 }, { date: '2026-07-15', weight_kg: 62.7 }],
      records: {},
    },
    server_date: '2026-07-19',
  };
}

test.use({
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
  serviceWorkers: 'block',
});

test('workout mobile shell fits iPhone 13 and keeps primary targets tappable', async ({ page, request }) => {
  await page.setContent(`<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"></head><body class="workout-body">
    <main class="workout-app">
      <header class="workout-topbar"><div><p class="workout-eyebrow">Private admin</p><h1>Workout</h1></div><button class="workout-icon-btn" aria-label="Back"></button></header>
      <section class="workout-view">
        <div class="workout-hero"><div><p class="workout-eyebrow">10-week program</p><h2>Week 1 · Build</h2><p>A/B/C build adherence. Day D stays optional.</p></div><div class="workout-week-ring"><strong>1</strong><span>week</span></div></div>
        <section class="workout-section"><div class="workout-section-head"><h2>Scheduled</h2></div><div class="workout-schedule"><article class="workout-schedule-card"><div class="workout-schedule-main"><div class="workout-day-badge"><strong>A</strong><span>Mon</span></div><div class="workout-schedule-copy"><strong>A · Pull + chest + quads</strong><small>7 exercises</small></div><button class="workout-start-btn">Start</button></div></article></div></section>
      </section>
      <nav class="workout-bottom-nav"><button class="is-active"><span>Today</span></button><button><span>Routines</span></button><button><span>Progress</span></button><button><span>Settings</span></button></nav>
    </main>
  </body></html>`);
  await page.addStyleTag({ path: path.resolve('static/css/workout.css') });

  const layout = await page.evaluate(() => ({
    bodyScrollWidth: document.body.scrollWidth,
    viewportWidth: document.documentElement.clientWidth,
    startHeight: document.querySelector('.workout-start-btn').getBoundingClientRect().height,
    navHeight: document.querySelector('.workout-bottom-nav button').getBoundingClientRect().height,
    navBottom: Math.round(document.querySelector('.workout-bottom-nav').getBoundingClientRect().bottom),
  }));
  expect(layout.bodyScrollWidth).toBeLessThanOrEqual(layout.viewportWidth);
  expect(layout.startHeight).toBeGreaterThanOrEqual(44);
  expect(layout.navHeight).toBeGreaterThanOrEqual(44);
  expect(layout.navBottom).toBe(844);

  const manifestResponse = await request.get('/static/workout-manifest.webmanifest');
  expect(manifestResponse.ok()).toBeTruthy();
  const manifest = await manifestResponse.json();
  expect(manifest).toMatchObject({ id: '/admin/workout', start_url: '/admin/workout', scope: '/admin/workout', display: 'standalone', orientation: 'portrait' });
  expect(manifest.icons).toEqual(expect.arrayContaining([
    expect.objectContaining({ src: '/static/icons/workout-icon-v2-192.png', sizes: '192x192', type: 'image/png' }),
    expect.objectContaining({ src: '/static/icons/workout-icon-v2-512.png', sizes: '512x512', type: 'image/png' }),
  ]));

  const touchIconResponse = await request.get('/static/icons/workout-touch-v2-180.png');
  expect(touchIconResponse.ok()).toBeTruthy();
  expect(touchIconResponse.headers()['content-type']).toContain('image/png');
});

test('real Workout template supports navigation, dialogs, progress, settings, and offline feedback', async ({ page, context, browserName }, testInfo) => {
  await safariButtonFocus({ context, browserName });
  const browserErrors = [];
  page.on('pageerror', (error) => browserErrors.push(error.message));
  const fixture = workoutBootstrapFixture();
  fixture.active_session = {
    id: 'session-preview', revision: 1, name: 'Full body', status: 'paused', phase: 'Build', week: 1,
    elapsed_seconds: 420, notes: '', exercises: [{
      exercise_id: 'exercise-1', exercise_name: 'Goblet squat', muscle_group: 'Quadriceps',
      tracking_type: 'weight_reps', load_type: 'Dumbbell', target_sets: 3, rep_min: 8, rep_max: 12,
      early_rpe: 8, last_rpe: 9, rest_seconds: 90, technique: 'Move with control', cues: 'Keep your chest tall.',
      sets: [0, 1, 2].map((index) => ({ id: `set-${index}`, type: 'normal', kg: 10, reps: 10, rpe: 8, completed: index === 0 })),
    }],
  };

  await page.addInitScript((bootstrapPayload) => {
    const jsonResponse = (payload, status = 200) => new Response(JSON.stringify(payload), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
    window.LectureProcessorBootstrap = {
      getAuth: () => ({}),
      onAuthStateReady: (_auth, callback) => queueMicrotask(() => callback({ uid: 'workout-e2e-admin' })),
    };
    window.LectureProcessorAuth = {
      buildSignInUrl: () => '/lecture-notes?auth=signin&next=/admin/workout',
      createAuthClient: () => ({
        authFetch: async (url, options = {}) => {
          if (url === '/api/admin/workout/bootstrap') return jsonResponse(bootstrapPayload);
          if (url === '/api/admin/workout/profile' && options.method === 'PUT') {
            const body = JSON.parse(options.body || '{}');
            bootstrapPayload.profile = Object.assign({}, bootstrapPayload.profile, body, { revision: bootstrapPayload.profile.revision + 1 });
            return jsonResponse({ ok: true, profile: bootstrapPayload.profile });
          }
          return jsonResponse({ error: `Unexpected test request: ${url}` }, 404);
        },
      }),
    };
  }, fixture);

  await page.route('**/admin/workout', (route) => route.fulfill({
    status: 200,
    contentType: 'text/html',
    body: workoutTemplateForBrowser(),
  }));
  await page.route('**/admin/workout/service-worker.js', (route) => route.fulfill({ status: 404, body: '' }));

  await page.goto('/admin/workout');
  await expect(page.locator('#workout-loading')).toBeHidden();
  await expect(page.locator('#workout-view-today')).toBeVisible();
  await expect(page.locator('#workout-routine-count')).toHaveText('1 routine');

  const layout = await page.evaluate(() => ({
    bodyScrollWidth: document.body.scrollWidth,
    viewportWidth: document.documentElement.clientWidth,
    minimumNavHeight: Math.min(...Array.from(document.querySelectorAll('.workout-bottom-nav button')).map((button) => button.getBoundingClientRect().height)),
  }));
  expect(layout.bodyScrollWidth).toBeLessThanOrEqual(layout.viewportWidth);
  expect(layout.minimumNavHeight).toBeGreaterThanOrEqual(44);

  await page.locator('#workout-resume-card').click();
  await expect(page.locator('#workout-logger')).toBeVisible();
  for (const width of [1440, 390]) {
    await page.setViewportSize({width, height: 900});
    expect(await page.locator('#workout-logger').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.screenshot({path: testInfo.outputPath(`workout-logger-${width}.png`), animations: 'disabled'});
  }
  await page.locator('#workout-finish-btn').click();
  await expect(page.locator('#workout-sheet-content')).toContainText('1 sets are complete');
  await page.locator('#workout-sheet-close').click();
  await page.locator('#workout-discard-btn').click();
  await expect(page.locator('#workout-confirm-discard')).toBeVisible();
  await page.locator('#workout-sheet-close').click();
  await page.locator('#workout-close-logger').click();
  await expect(page.locator('#workout-resume-card')).toBeVisible();

  await page.getByRole('button', { name: 'Routines', exact: true }).last().click();
  await expect(page.locator('#workout-view-routines')).toBeVisible();
  await page.locator('#workout-new-routine').click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(page.locator('#workout-new-routine-name')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(page.locator('#workout-new-routine')).toBeFocused();
  await page.locator('#workout-new-routine').click();
  await page.locator('#workout-new-routine-name').fill('Unsaved routine');
  await page.locator('#workout-sheet-close').click();
  await page.getByRole('button', {name:'Cancel', exact:true}).click();
  await expect(page.locator('#workout-new-routine-name')).toHaveValue('Unsaved routine');
  await page.locator('#workout-sheet-close').click();
  await page.getByRole('button', {name:'Discard changes', exact:true}).click();
  await expect(page.locator('#workout-sheet-overlay')).toBeHidden();

  await page.getByRole('button', { name: 'Progress', exact: true }).click();
  await expect(page.locator('#workout-view-progress')).toBeVisible();
  await expect(page.locator('#workout-exercise-chart .workout-chart-summary')).toContainText('Minimum');
  await expect(page.locator('#workout-muscle-bars')).toContainText('Quadriceps');

  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.locator('#workout-sound-toggle').uncheck();
  await expect(page.locator('#workout-settings-form [type="submit"]')).toContainText('unsaved changes');
  await expect(page.locator('#workout-settings-form [type="submit"]')).toHaveClass(/is-sticky/);
  await page.locator('#workout-settings-form [type="submit"]').click();
  await expect(page.locator('#workout-settings-form [type="submit"]')).toHaveText('Save settings');
  await expect(page.locator('#workout-settings-form [type="submit"]')).not.toHaveClass(/is-sticky/);
  await page.locator('#workout-manage-shares').click();
  await expect(page.getByRole('dialog')).toContainText('no active shared links');
  await page.locator('#workout-sheet-close').click();

  for (const width of [1440, 1024, 768, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await expectProductControls(page);
    for (const name of ['Today', 'Routines', 'Progress', 'Settings']) {
      await page.getByRole('button', { name, exact: true }).last().click();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.screenshot({path: testInfo.outputPath(`workout-${name.toLowerCase()}-${width}.png`), fullPage: true, animations: 'disabled'});
    }
  }
  await page.getByRole('button', {name: 'Today', exact: true}).click();
  await page.getByRole('button', {name: 'Manage plan', exact: true}).click();
  await expect(page.locator('#workout-cycle-start')).toHaveClass(/app-date-native/);
  await expectProductControls(page);
  await page.screenshot({path: testInfo.outputPath('workout-plan-mobile.png'), fullPage: true, animations: 'disabled'});
  await page.locator('#workout-sheet-content button[type="submit"]').scrollIntoViewIfNeeded();
  await expect(page.locator('#workout-sheet-content button[type="submit"]')).toBeInViewport();
  await page.locator('#workout-sheet-close').click();

  await page.evaluate(() => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
    window.dispatchEvent(new Event('offline'));
  });
  await expect(page.locator('#workout-offline-banner')).toBeVisible();
  await expect(page.locator('#workout-new-routine')).toBeDisabled();
  expect(browserErrors).toEqual([]);
});

test('finishing a workout offline queues it and does not bring the workout back', async ({ page }) => {
  const browserErrors = [];
  page.on('pageerror', (error) => browserErrors.push(error.message));
  const fixture = workoutBootstrapFixture();
  fixture.active_session = {
    id: 'session-offline', revision: 1, name: 'Full body', status: 'paused', phase: 'Build', week: 1,
    elapsed_seconds: 300, notes: '', exercises: [{
      exercise_id: 'exercise-1', exercise_name: 'Goblet squat', muscle_group: 'Quadriceps',
      tracking_type: 'weight_reps', load_type: 'Dumbbell', target_sets: 1, rep_min: 8, rep_max: 12,
      rest_seconds: 90, sets: [{ id: 'set-0', type: 'normal', kg: 10, reps: 10, rpe: 8, completed: true }],
    }],
  };
  await page.addInitScript((bootstrapPayload) => {
    window.__workoutRequests = [];
    const jsonResponse = (payload, status = 200) => new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } });
    window.LectureProcessorBootstrap = {
      getAuth: () => ({}),
      onAuthStateReady: (_auth, callback) => queueMicrotask(() => callback({ uid: 'workout-e2e-admin' })),
    };
    window.LectureProcessorAuth = {
      buildSignInUrl: () => '/lecture-notes?auth=signin&next=/admin/workout',
      createAuthClient: () => ({
        authFetch: async (url, options = {}) => {
          window.__workoutRequests.push(`${options.method || 'GET'} ${url}`);
          if (sessionStorage.getItem('workout-e2e-network-down')) throw new TypeError('Failed to fetch');
          if (url === '/api/admin/workout/bootstrap') return jsonResponse(bootstrapPayload);
          return jsonResponse({ ok: true, session: bootstrapPayload.active_session });
        },
      }),
    };
  }, fixture);
  await page.route('**/admin/workout', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: workoutTemplateForBrowser() }));
  await page.route('**/admin/workout/service-worker.js', (route) => route.fulfill({ status: 404, body: '' }));

  await page.goto('/admin/workout');
  await expect(page.locator('#workout-loading')).toBeHidden();
  await page.locator('#workout-resume-card').click();
  await expect(page.locator('#workout-logger')).toBeVisible();
  // Editing a set saves a local draft of the workout, which finishing must clear.
  await page.locator('[data-set-field="reps"][data-set-index="0"]').fill('12');
  await page.locator('[data-set-field="reps"][data-set-index="0"]').blur();
  await expect.poll(() => page.evaluate(() => window.__workoutRequests.some((entry) => entry.startsWith('PATCH')))).toBe(true);
  await page.locator('#workout-finish-btn').click();
  await expect(page.locator('#workout-confirm-finish')).toBeVisible();
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
    window.dispatchEvent(new Event('offline'));
  });
  await page.locator('#workout-confirm-finish').click();
  await expect(page.locator('#workout-logger')).toBeHidden();
  await expect(page.getByText('Workout finished offline and queued for sync.')).toBeVisible();
  await expect(page.locator('#workout-resume-card')).toBeHidden();
  const requests = await page.evaluate(() => window.__workoutRequests);
  expect(requests.filter((entry) => entry.includes('/finish'))).toEqual([]);

  // Opening the app again without a connection uses the saved copy: the workout must stay finished.
  await page.evaluate(() => sessionStorage.setItem('workout-e2e-network-down', '1'));
  await page.reload();
  await expect(page.locator('#workout-loading')).toBeHidden();
  await expect(page.locator('#workout-offline-banner')).toBeVisible();
  await expect(page.locator('#workout-logger')).toBeHidden();
  await expect(page.locator('#workout-resume-card')).toBeHidden();
  const queued = await page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open('lecture-processor-workout-workout-e2e-admin');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const read = request.result.transaction('mutations', 'readonly').objectStore('mutations').getAll();
      read.onsuccess = () => { request.result.close(); resolve(read.result.map((item) => `${item.method} ${item.url}`)); };
      read.onerror = () => reject(read.error);
    };
  }));
  expect(queued).toEqual(['POST /api/admin/workout/sessions/session-offline/finish']);
  expect(browserErrors).toEqual([]);
});

test('a long custom plan shows its own week, days and targets', async ({ page }, testInfo) => {
  const browserErrors = [];
  page.on('pageerror', (error) => browserErrors.push(error.message));
  await page.clock.setFixedTime(new Date('2026-12-30T12:00:00'));
  const weeks = 26;
  const days = [1, 1, 2, 3, 4, 5, 6, 7, 7];
  const fixture = workoutBootstrapFixture();
  fixture.active_cycle = {
    id: 'cycle-1', name: 'Marathon en kracht', start_monday: '2026-09-28', weeks,
    plan: { name: 'Marathon en kracht', weeks, days: days.map((weekday) => ({ weekday, routine_id: 'routine-1', optional: weekday === 7 })), deload_weeks: [14] },
  };
  fixture.occurrences = days.map((weekday, index) => ({
    id: `occurrence-${index}`, week: 14, block: 0, phase: 'Semi-deload', day: 'ABCDEFGHI'[index], weekday, routine_id: 'routine-1',
    name: 'Full body', date: weekday < 5 ? `2026-12-${27 + weekday}` : `2027-01-0${weekday - 4}`,
    status: index < 2 ? 'completed' : 'planned', optional: weekday === 7, exercises: [{ exercise_id: 'exercise-1', sets: 2 }],
  }));
  fixture.statistics.weekly = Object.fromEntries(Array.from({ length: weeks }, (_, index) => [String(index + 1), {
    target_sets: 14, completed_sets: index === 13 ? 4 : 0, muscles: index === 13 ? { Quadriceps: 4 } : {},
  }]));
  fixture.statistics.muscle_targets = [{ muscle_group: 'Quadriceps', weekly_sets: Array.from({ length: weeks }, (_, index) => index + 1) }];
  fixture.statistics.summary.optional_d_completed = 1;
  await page.addInitScript((bootstrapPayload) => {
    window.LectureProcessorBootstrap = {
      getAuth: () => ({}),
      onAuthStateReady: (_auth, callback) => queueMicrotask(() => callback({ uid: 'workout-e2e-admin' })),
    };
    window.LectureProcessorAuth = {
      createAuthClient: () => ({
        authFetch: async () => new Response(JSON.stringify(bootstrapPayload), { headers: { 'Content-Type': 'application/json' } }),
      }),
    };
  }, fixture);
  await page.route('**/admin/workout', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: workoutTemplateForBrowser() }));
  await page.route('**/admin/workout/service-worker.js', (route) => route.fulfill({ status: 404, body: '' }));
  await page.goto('/admin/workout');

  await expect(page.locator('#workout-greeting')).toHaveText('Week 14 · Semi-deload');
  await expect(page.locator('#workout-cycle-label')).toHaveText('Marathon en kracht');
  await expect(page.locator('#workout-week-copy')).toContainText('Optional workouts do not affect');
  await expect(page.locator('.workout-schedule-card')).toHaveCount(9);
  await expect(page.locator('.workout-schedule-card.is-next')).toContainText('D');
  await expect(page.locator('.workout-optional-label')).toHaveText(['Optional', 'Optional']);

  await page.getByRole('button', { name: 'Progress', exact: true }).click();
  await expect(page.locator('#workout-weekly-bars .workout-bar-row')).toHaveCount(weeks);
  await expect(page.locator('#workout-weekly-bars .workout-bar-row').last()).toContainText('W26');
  await expect(page.locator('#workout-weekly-caption')).toHaveText('Planned workouts');
  await expect(page.locator('#workout-kpi-grid')).toContainText('1 optional workout');
  await expect(page.locator('#workout-kpi-grid')).not.toContainText('fourth');
  await expect(page.locator('#workout-muscle-bars')).toContainText('4/14');

  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    for (const name of ['Today', 'Progress']) {
      await page.getByRole('button', { name, exact: true }).click();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.screenshot({ path: testInfo.outputPath(`custom-plan-${name.toLowerCase()}-${width}.png`), fullPage: true, animations: 'disabled' });
    }
  }
  await page.getByRole('button', { name: 'Today', exact: true }).click();
  await page.getByRole('button', { name: 'Manage plan', exact: true }).click();
  await expect(page.locator('#workout-sheet-content')).toContainText('This starts the built-in 10-week plan.');
  expect(browserErrors).toEqual([]);
});
