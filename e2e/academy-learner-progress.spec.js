const { test, expect, signIn } = require('./helpers/academy-service');
const Model = require('../static/js/elearning-model');

const headers = { Authorization: 'Bearer academy-preview-token' };
const text = nl => ({ nl, de: nl });
const advance = page => page.locator('.el-player-nav .xped-btn-primary').click();
const resume = page => page.locator('.xped-hero-cta-row button').click();
const answer = page => page.getByRole('textbox', { name: 'Kleur' });
const submit = (page, accept = () => true) => page.waitForResponse(response =>
  response.url().endsWith('/responses') && response.request().method() === 'POST' && accept(response.request().postDataJSON()));

async function open(page, origin, { twoSteps = false, language = 'nl', sharing = true } = {}) {
  const reflection = Model.createBlock('reflection');
  reflection.data.prompt = text('Kleur');
  const scale = Model.createBlock('scale');
  scale.data.question = text('Score');
  const steps = [{ id: 'one', title: text('Start'), blocks: [reflection] }];
  if (twoSteps) steps.unshift({ id: 'scale', title: text('Schaal'), blocks: [scale] });
  const created = await page.request.post(origin + '/api/elearning/expeditions', { headers, data: {
    title: 'Kleuren', defaultLanguage: 'nl', enabledLanguages: ['nl', 'de'],
    modules: [{ id: 'module', title: text('Station'), steps }],
  } });
  expect(created.status()).toBe(201);
  const { expedition } = await created.json();
  const api = origin + '/api/elearning/expeditions/' + expedition.id;
  const shared = await page.request.post(api + '/sharing', { headers, data: {
    action: 'update_public', enabled: true, collectResponses: sharing, allowStepComments: sharing, collectPilotFeedback: sharing,
  } });
  expect(shared.ok()).toBe(true);
  const { share } = await shared.json();
  const url = origin + '/start/' + share.token + '?lang=' + language;
  await page.goto(url);
  await resume(page);
  if (sharing) {
    const first = submit(page);
    await choose(page, 'share');
    expect((await first).ok()).toBe(true);
  }
  return {
    api, colour: reflection.id, score: scale.id,
    report: async () => (await page.request.get(api + '/responses', { headers })).json(),
    otherTab: async () => {
      const tab = await page.context().newPage();
      await signIn(tab, origin);
      await tab.goto(url);
      return tab;
    },
  };
}

async function choose(page, choice) {
  await page.locator('.el-consent-card input[value="' + choice + '"]').check();
  await page.locator('.el-consent-card [type=submit]').click();
}

async function saveColour(page, course, value) {
  const saved = submit(page, body => body.answers[course.colour] === value);
  await answer(page).fill(value);
  expect((await saved).ok()).toBe(true);
}

test.use({ viewport: { width: 390, height: 844 } });

const hide = page => page.evaluate(() => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
  document.dispatchEvent(new Event('visibilitychange'));
});

for (const delayedExit of [false, true]) {
  test(delayedExit ? 'a delayed background save cannot restore a withdrawn answer'
    : 'a delayed resume cannot undo a newer background save', async ({ academyPage: first, academyOrigin }) => {
    const course = await open(first, academyOrigin);
    await saveColour(first, course, 'Rood');
    const other = await course.otherTab();
    const entered = submit(other);
    await resume(other);
    expect((await entered).ok()).toBe(true);

    let release;
    const held = new Promise(resolve => { release = resolve; });
    await first.route('**/responses', async route => { await held; await route.continue(); }, { times: 1 });
    const outgoing = first.waitForRequest('**/responses');
    const delayed = submit(first);
    const next = delayedExit ? '' : 'Blauw';
    const expected = next ? [next] : [];
    try {
      if (delayedExit) await hide(first);
      else {
        await first.locator('#el-player-home-btn').click();
        await resume(first);
      }
      expect((await outgoing).postDataJSON().answers[course.colour]).toBe('Rood');
      const saved = submit(other, body => body.answers[course.colour] === next);
      await answer(other).fill(next);
      if (!delayedExit) await hide(other);
      expect((await saved).ok()).toBe(true);
      expect((await course.report()).blockStats[course.colour].samples).toEqual(expected);
    } finally { release(); }
    expect((await delayed).ok()).toBe(true);
    expect((await course.report()).blockStats[course.colour].samples).toEqual(expected);
    const reopened = await course.otherTab();
    await resume(reopened);
    await expect(answer(reopened)).toHaveValue(next);
  });
}

for (const legacy of [true, false]) {
  test(legacy ? 'an older player overwriting local progress cannot prevent a later withdrawal'
    : 'a full browser store cannot prevent a later withdrawal', async ({ academyPage: page, academyOrigin }) => {
    const course = await open(page, academyOrigin, { language: legacy ? 'de' : 'nl' });
    await saveColour(page, course, 'Rood');
    const previous = await page.evaluate(full => {
      const key = Object.keys(localStorage).find(name => name.endsWith(':group:default'));
      const record = JSON.parse(localStorage.getItem(key));
      if (full) Storage.prototype.setItem = () => { throw new DOMException('Full', 'QuotaExceededError'); };
      delete record.answerRevision;
      delete record.answerEdits;
      return { key, record };
    }, !legacy);
    const latest = submit(page, body => body.answers[course.colour] === 'Blauw');
    await answer(page).selectText();
    await answer(page).pressSequentially('Blauw');
    expect((await latest).ok()).toBe(true);
    if (legacy) await page.evaluate(({ key, record }) => localStorage.setItem(key, JSON.stringify(record)), previous);
    const other = await course.otherTab();
    const resumed = submit(other);
    await resume(other);
    expect((await resumed).ok()).toBe(true);
    await expect(answer(other)).toHaveValue('Rood');
    expect((await course.report()).blockStats[course.colour].samples).toEqual(['Blauw']);
    await expect(other.getByRole('alert')).toContainText(legacy ? 'neuere Antworten' : 'nieuwere antwoorden');
    await saveColour(other, course, '');
    expect((await course.report()).blockStats[course.colour].samples).toEqual([]);
    await expect(other.getByRole('alert')).toHaveCount(0);
  });
}

test('editing before the first reply cannot restore a stale score from a full browser store', async ({ academyPage: page, academyOrigin }) => {
  const course = await open(page, academyOrigin, { twoSteps: true });
  const vote = async score => {
    const sent = submit(page, body => body.answers[course.score] === score);
    await page.getByRole('radio', { name: String(score), exact: true }).click();
    expect((await sent).ok()).toBe(true);
  };
  await vote(2);
  await page.evaluate(() => { Storage.prototype.setItem = () => { throw new DOMException('Full', 'QuotaExceededError'); }; });
  await vote(9);
  const other = await course.otherTab();
  await other.clock.install();
  await other.clock.pauseAt(Date.now() + 1000);
  await resume(other);
  await expect(other.getByRole('radio', { name: '2', exact: true })).toBeChecked();
  await advance(other);
  const saved = submit(other, body => body.answers[course.colour] === 'Groen');
  await answer(other).fill('Groen');
  await other.clock.runFor(500);
  expect((await saved).ok()).toBe(true);
  const report = await course.report();
  expect(report.blockStats[course.colour].samples).toEqual(['Groen']);
  expect(report.blockStats[course.score].average).toBe(9);
});

test('resuming a private tab leaves a newer sharing session usable', async ({ academyPage: first, academyOrigin }) => {
  const course = await open(first, academyOrigin, { sharing: false });
  expect((await first.request.post(course.api + '/sharing', { headers, data: {
    action: 'update_public', enabled: true, collectResponses: true,
  } })).ok()).toBe(true);
  const other = await course.otherTab();
  await resume(other);
  const started = submit(other);
  await choose(other, 'share');
  const sessionId = (await started).request().postDataJSON().sessionId;
  await saveColour(other, course, 'Blauw');
  await first.locator('#el-player-home-btn').click();
  await resume(first);
  await expect(answer(first)).toBeVisible();
  const stored = await other.evaluate(() => {
    const key = Object.keys(localStorage).find(name => name.endsWith(':group:default'));
    return { progress: JSON.parse(localStorage.getItem(key)), choice: JSON.parse(localStorage.getItem(key + ':consent')) };
  });
  expect(stored.choice.sessionId).toBe(sessionId);
  expect(stored.progress).toMatchObject({ sessionId, sharedAnswers: { [course.colour]: 'Blauw' } });
  await saveColour(other, course, 'Groen');
  const report = await course.report();
  expect(report.summary.totalSessions).toBe(1);
  expect(report.blockStats[course.colour].samples).toEqual(['Groen']);
});

test('a second tab resuming an old reflection keeps the newer answer locally and in the report', async ({ academyPage: page, academyOrigin }) => {
  const course = await open(page, academyOrigin);
  await saveColour(page, course, 'Rood');
  const other = await course.otherTab();
  await saveColour(page, course, 'Blauw');
  const saved = submit(other);
  await resume(other);
  expect((await saved).request().postDataJSON().answers[course.colour]).toBe('Blauw');
  await expect(answer(other)).toHaveValue('Blauw');
  expect((await course.report()).blockStats[course.colour].samples).toEqual(['Blauw']);
  await page.reload();
  await resume(page);
  await expect(answer(page)).toHaveValue('Blauw');
});

test('Next and a background save retain an updated score while a different step is edited', async ({ academyPage: page, academyOrigin }) => {
  const course = await open(page, academyOrigin, { twoSteps: true });
  const pick = async (target, score) => {
    const saved = submit(target, body => body.answers[course.score] === score);
    await target.getByRole('radio', { name: String(score), exact: true }).click();
    expect((await saved).ok()).toBe(true);
  };
  await pick(page, 2);
  const other = await course.otherTab();
  await resume(other);
  await pick(other, 9);
  const next = submit(page);
  await advance(page);
  expect((await next).request().postDataJSON().answers[course.score]).toBe(9);
  await saveColour(page, course, 'Groen');
  const flush = submit(other);
  await hide(other);
  expect((await flush).request().postDataJSON().answers[course.colour]).toBe('Groen');
  const report = await course.report();
  expect(report.blockStats[course.score].average).toBe(9);
  expect(report.blockStats[course.colour].samples).toEqual(['Groen']);
});

test('a private course also keeps the most recent answer when a second tab resumes', async ({ academyPage: page, academyOrigin }) => {
  const course = await open(page, academyOrigin, { sharing: false });
  await answer(page).fill('Rood');
  const other = await course.otherTab();
  await answer(page).fill('Blauw');
  await resume(other);
  await expect(answer(other)).toHaveValue('Blauw');
  await page.reload();
  await resume(page);
  await expect(answer(page)).toHaveValue('Blauw');
});

async function leaveAfterTyping(page) {
  // Let the browser finish the keepalive itself. A page route can disappear during navigation.
  await page.unrouteAll();
  await answer(page).fill('Blauw');
  await page.goto('about:blank');
}

test('leaving during a save in another tab still sends the last edit', async ({ academyPage: page, academyOrigin }) => {
  const course = await open(page, academyOrigin);
  const other = await course.otherTab();
  let release;
  const held = new Promise(resolve => { release = resolve; });
  await other.route('**/responses', async route => { await held; await route.continue(); }, { times: 1 });
  const pending = other.waitForRequest('**/responses');
  const delayed = submit(other);
  try {
    await resume(other);
    await pending;
    await page.locator('#el-player-home-btn').click();
    await resume(page);
    // The second tab holds the normal save lock. The user can still type and leave.
    await expect.poll(() => page.evaluate(async () => (await navigator.locks.query()).pending.length)).toBeGreaterThan(0);
    await leaveAfterTyping(page);
    await expect.poll(async () => (await course.report()).blockStats[course.colour].samples).toEqual(['Blauw']);
  } finally { release(); }
  expect((await delayed).ok()).toBe(true);
  expect((await course.report()).blockStats[course.colour].samples).toEqual(['Blauw']);
});

test('leaving immediately after an edit still sends the last answer', async ({ academyPage: page, academyOrigin }) => {
  const course = await open(page, academyOrigin);
  await leaveAfterTyping(page);
  await expect.poll(async () => (await course.report()).blockStats[course.colour].samples).toEqual(['Blauw']);
});

test('editing the same field in a stale tab keeps the draft visible without overwriting the saved answer', async ({ academyPage: page, academyOrigin }) => {
  const course = await open(page, academyOrigin);
  await saveColour(page, course, 'Rood');
  const other = await course.otherTab();
  await resume(other);
  await saveColour(page, course, 'Blauw');
  await answer(other).fill('Groen');
  await expect(other.getByRole('alert')).toContainText('ander tabblad');
  await expect(answer(other)).toHaveValue('Groen');
  await other.locator('#el-player-home-btn').click();
  await resume(other);
  await expect(answer(other)).toHaveValue('Blauw');
  await saveColour(other, course, 'Groen');
  expect((await course.report()).blockStats[course.colour].samples).toEqual(['Groen']);
});

test('an edit after an interrupted finish still counts as a completion', async ({ academyPage: page, academyOrigin }) => {
  const course = await open(page, academyOrigin);
  await page.route('**/responses', route => route.fulfill({ status: 503, headers: { 'Retry-After': '60' }, json: {} }), { times: 1 });
  const failed = submit(page, body => body.completed);
  await advance(page);
  expect((await failed).status()).toBe(503);
  await page.locator('.el-summary-finish').getByRole('button', { name: 'Terug naar startpagina' }).click();
  await resume(page);
  await saveColour(page, course, 'Blauw');
  expect((await course.report()).summary).toMatchObject({ totalSessions: 1, completedSessions: 1 });
});

test('a completion waiting for a retry stays with the original sharing choice', async ({ academyPage: page, academyOrigin }) => {
  const course = await open(page, academyOrigin);
  await page.route('**/responses', route => route.fulfill({ status: 503, headers: { 'Retry-After': '60' }, json: {} }), { times: 1 });
  const failed = submit(page, body => body.completed);
  await advance(page);
  expect((await failed).status()).toBe(503);
  const other = await course.otherTab();
  await other.getByRole('button', { name: Model.ui('nl', 'changeConsent') }).click();
  await choose(other, 'private');
  await answer(other).fill('Privé');
  await other.locator('#el-player-home-btn').click();
  await other.getByRole('button', { name: Model.ui('nl', 'changeConsent') }).click();
  const saved = submit(other);
  await choose(other, 'share');
  expect((await saved).request().postDataJSON()).toMatchObject({ completed: false, answers: {} });
  expect((await course.report()).summary.completedSessions).toBe(0);
  await other.reload();
  await resume(other);
  await expect(answer(other)).toHaveValue('Privé');
});

test('withdrawing in another tab keeps a queued draft private across a new sharing session', async ({ academyPage: page, academyOrigin }) => {
  const course = await open(page, academyOrigin);
  const other = await course.otherTab();
  const change = target => target.getByRole('button', { name: Model.ui('nl', 'changeConsent') }).click();
  await page.clock.install();
  await page.clock.pauseAt(Date.now() + 1000);
  await answer(page).fill('Violet');
  await page.locator('#el-player-home-btn').click();
  await change(page);
  await hide(page);
  await page.clock.runFor(500);
  await change(other);
  await choose(other, 'private');
  await choose(page, 'private');
  await expect(answer(page)).toHaveValue('Violet');
  await answer(page).fill('Privé');
  await other.locator('#el-player-home-btn').click();
  await change(other);
  const next = submit(other);
  await choose(other, 'share');
  await page.clock.runFor(500);
  expect((await next).request().postDataJSON().answers).toEqual({});
  await expect(page.locator('.el-consent-card')).toBeVisible();
  await expect(answer(other)).toHaveValue('Privé');
  await page.clock.runFor(2000);
  expect((await course.report()).blockStats[course.colour].samples).toEqual([]);
});

test('a failed step comment cannot be delivered by the next autosave', async ({ academyPage: page, academyOrigin }) => {
  const course = await open(page, academyOrigin);
  await page.clock.install();
  await page.locator('.el-review-wrap > button').click();
  const panel = page.locator('.el-review-panel');
  const note = panel.getByRole('textbox');
  await note.fill('Eerste versie');
  let release;
  const held = new Promise(resolve => { release = resolve; });
  await page.route('**/responses', async route => {
    await held;
    await route.fulfill({ status: 503, headers: { 'Retry-After': '90' }, json: {} });
  }, { times: 1 });
  const sending = page.waitForRequest('**/responses');
  await panel.getByRole('button').click();
  await sending;
  const saved = submit(page, body => body.answers[course.colour] === 'Groen');
  await answer(page).fill('Groen');
  await page.clock.runFor(500);
  release();
  await expect(panel.getByRole('alert')).toBeVisible();
  expect((await saved).ok()).toBe(true);
  expect((await course.report()).stepComments).toHaveLength(0);
  await expect(note).toHaveValue('Eerste versie');
  await note.fill('Tweede versie');
  await panel.getByRole('button').click();
  await expect(panel.getByRole('status')).toBeVisible();
  expect((await course.report()).stepComments.map(row => row.comment)).toEqual(['Tweede versie']);
});

for (const language of ['nl', 'de']) {
  test('a pasted feedback draft remains editable above the character limit in ' + language, async ({ academyPage: page, academyOrigin }) => {
    const course = await open(page, academyOrigin, { language });
    await advance(page);
    await page.locator('.ac-feedback-open').click();
    const pilot = page.locator('.el-pilot-card');
    const field = pilot.getByRole('textbox');
    const limit = language === 'nl' ? 'Je kunt maximaal 2.000 tekens invoeren.' : 'Sie können bis zu 2.000 Zeichen eingeben.';
    const full = 'é'.repeat(1999) + '🌷';
    await field.focus();
    await page.keyboard.insertText(full + 'X');
    await expect(field).toHaveValue(full + 'X');
    await expect(field).toHaveAccessibleDescription(limit);
    await pilot.locator('.el-pilot-submit').click();
    await expect(field).toBeFocused();
    await expect(field).toHaveAttribute('aria-invalid', 'true');
    expect((await course.report()).pilotFeedback).toHaveLength(0);
    await field.fill(full);
    await pilot.locator('.el-pilot-submit').click();
    await expect(pilot.getByRole('status')).toBeVisible();
    expect((await course.report()).pilotFeedback[0].comment).toBe(full);
  });
}

test('restarting asks first, keeps shared answers on cancel and resets only this device on confirmation', async ({ academyPage: page, academyOrigin }) => {
  await page.setViewportSize({ width: 375, height: 667 });
  const course = await open(page, academyOrigin, { twoSteps: true });
  const scored = submit(page, body => body.answers[course.score] === 7);
  await page.getByRole('radio', { name: '7', exact: true }).click();
  expect((await scored).ok()).toBe(true);
  await advance(page);
  await saveColour(page, course, 'Rood');
  const route = page.getByRole('button', { name: 'Route', exact: true });
  const restart = page.getByRole('dialog', { name: /route/i }).getByRole('button', { name: 'Opnieuw beginnen', exact: true });
  const dialog = page.getByRole('dialog', { name: 'Opnieuw beginnen?' });
  await route.click();
  await restart.click();
  await expect(dialog).toHaveAccessibleDescription(/voortgang.*dit apparaat.*delen.*gedeelde antwoorden/i);
  await expect(dialog.getByRole('button', { name: 'Annuleren' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(restart).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(answer(page)).toHaveValue('Rood');
  await page.reload();
  await resume(page);
  await expect(answer(page)).toHaveValue('Rood');

  const done = submit(page, body => body.completed);
  await advance(page);
  expect((await done).ok()).toBe(true);
  await expect(page.locator('.el-summary-finish')).toBeVisible();
  await route.click();
  await restart.click();
  await dialog.getByRole('button', { name: 'Opnieuw beginnen', exact: true }).click();
  await expect(route).toBeHidden();
  await expect(page.getByRole('main')).toBeFocused();
  await page.reload();
  await resume(page);
  await choose(page, 'private');
  await expect(page.getByRole('radio', { checked: true })).toHaveCount(0);
  await advance(page);
  await expect(answer(page)).toHaveValue('');
  const report = await course.report();
  expect(report.summary).toMatchObject({ totalSessions: 1, completedSessions: 1 });
  expect(report.blockStats[course.colour].samples).toEqual(['Rood']);
});
