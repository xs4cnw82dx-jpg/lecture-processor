const { test, expect, signIn } = require('./helpers/academy-service');

const AUTH = { Authorization: 'Bearer academy-preview-token' };
const EDITOR = { uid: 'preview-editor', email: 'editor@example.test', token: 'academy-preview-editor' };
const TRANSLATOR = { uid: 'preview-translator', email: 'translator@example.test', token: 'academy-preview-translator' };
const spaced = code => code.slice(0, 3) + ' ' + code.slice(3);

async function presentationCourse(request, origin) {
  const { expedition: starter } = await (await request.get(origin + '/api/academy/starters/wij-teams-live', { headers: AUTH })).json();
  const { expedition } = await (await request.post(origin + '/api/elearning/expeditions', { headers: AUTH, data: starter })).json();
  return expedition;
}
// A session started elsewhere, such as on the presenter's laptop in the room.
async function startElsewhere(request, origin, course) {
  const started = await request.post(origin + '/api/elearning/expeditions/' + course.id + '/live-sessions', { headers: AUTH, data: {} });
  expect(started.ok()).toBe(true);
  return (await started.json()).session.code;
}
async function ownStatus(request, origin, course) {
  return (await (await request.get(origin + '/api/elearning/expeditions/' + course.id + '/live-status', { headers: AUTH })).json()).session;
}
async function share(request, origin, course, email, role) {
  expect((await request.post(origin + '/api/elearning/expeditions/' + course.id + '/sharing', {
    headers: AUTH, data: { action: 'add_member', email, role },
  })).ok()).toBe(true);
}

test('the course page shows the running presentation and stops it, also on the presenter screen that is still open', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await presentationCourse(request, academyOrigin);
  const presenter = await page.context().newPage();
  await signIn(presenter, academyOrigin);
  const presenterErrors = [];
  presenter.on('pageerror', error => presenterErrors.push(error.message));
  await presenter.goto(academyOrigin + '/expedities/' + course.id + '/presenteren');
  const code = (await presenter.locator('.xp-qr-code-big').textContent()).replace(/\s+/g, '');

  await page.goto(academyOrigin + '/expedities/' + course.id);
  const live = page.locator('#xc-live');
  await expect(live).toContainText('Live');
  await expect(live).toContainText('Je presentatie loopt. Deelnemers doen mee met code ' + spaced(code) + '.');
  await expect(page.locator('.xc-hero-actions > *').first()).toHaveText('Ga verder met presenteren');
  const stop = live.getByRole('button', { name: 'Presentatie stoppen' });

  // Cancelling leaves the room in the presentation.
  await stop.click();
  const dialog = page.getByRole('dialog', { name: 'Presentatie stoppen?' });
  await expect(dialog).toContainText('Deelnemers krijgen hun meeneemkaart en kunnen daarna niet meer antwoorden.');
  await expect(dialog.getByRole('button', { name: 'Annuleren' })).toBeFocused();
  await dialog.getByRole('button', { name: 'Annuleren' }).click();
  await expect(dialog).toBeHidden();
  await expect(stop).toBeFocused();
  await expect(live).toBeVisible();
  expect((await ownStatus(request, academyOrigin, course)).code).toBe(code);

  await stop.click();
  await dialog.getByRole('button', { name: 'Stoppen', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(live).toHaveCount(0);
  await expect(page.getByText('De presentatie is gestopt.')).toBeVisible();
  const present = page.getByRole('link', { name: 'Presenteren', exact: true });
  await expect(present).toBeFocused();
  expect(await ownStatus(request, academyOrigin, course)).toBeNull();

  // The presenter screen left open hears it on its next question to the server, and then stops asking.
  await expect(presenter.getByRole('heading', { name: 'Bedankt voor het meedoen!' })).toBeVisible({ timeout: 15_000 });
  const polls = [];
  presenter.on('request', req => { if (req.url().includes('/presenter-state')) polls.push(req.url()); });
  await presenter.waitForTimeout(4000);
  expect(polls).toEqual([]);
  await expect(presenter.getByRole('button', { name: 'Nieuwe sessie starten' })).toBeVisible();
  expect(presenterErrors).toEqual([]);

  // From the course page a new presentation starts with a new code.
  await present.click();
  await expect(page.locator('.xp-qr-code-big')).not.toHaveText(spaced(code));
});

test('the course page follows a presentation that runs or ends on another device', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await presentationCourse(request, academyOrigin);
  const first = await startElsewhere(request, academyOrigin, course);
  await page.clock.install();
  await page.goto(academyOrigin + '/expedities/' + course.id);
  const live = page.locator('#xc-live');
  await expect(live).toContainText(spaced(first));

  // Ended elsewhere: the page shows it once it is looked at again.
  expect((await request.patch(academyOrigin + '/api/elearning/live-sessions/' + first, { headers: AUTH, data: { status: 'ended' } })).ok()).toBe(true);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(live).toHaveCount(0);
  await expect(page.locator('.xc-hero-actions > *').first()).toHaveText('Presenteren');

  // Started elsewhere: the page asks again every half minute while it is in view.
  const second = await startElsewhere(request, academyOrigin, course);
  await page.clock.fastForward(31_000);
  await expect(live).toContainText(spaced(second));
  await expect(page.locator('.xc-hero-actions > *').first()).toHaveText('Ga verder met presenteren');
});

test('a stop that fails says why in the dialog and leaves the presentation running', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await presentationCourse(request, academyOrigin);
  const code = await startElsewhere(request, academyOrigin, course);
  await page.route('**/api/elearning/live-sessions/' + code, route => route.request().method() === 'PATCH'
    ? route.fulfill({ status: 503, contentType: 'text/html', body: '<h1>Service Unavailable</h1>' }) : route.fallback());
  await page.goto(academyOrigin + '/expedities/' + course.id);
  await page.getByRole('button', { name: 'Presentatie stoppen' }).click();
  const dialog = page.getByRole('dialog', { name: 'Presentatie stoppen?' });
  await dialog.getByRole('button', { name: 'Stoppen', exact: true }).click();
  await expect(dialog.getByRole('alert')).toHaveText('Probeer het opnieuw.');
  await expect(dialog.getByRole('button', { name: 'Stoppen', exact: true })).toBeEnabled();
  await dialog.getByRole('button', { name: 'Annuleren' }).click();
  await expect(page.locator('#xc-live')).toContainText(spaced(code));
  expect((await ownStatus(request, academyOrigin, course)).code).toBe(code);
});

test('the red light pulses, and stands still with reduced motion', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await presentationCourse(request, academyOrigin);
  await startElsewhere(request, academyOrigin, course);
  const light = () => page.locator('.xc-live-dot').evaluate(dot => {
    const ring = getComputedStyle(dot, '::after');
    const box = dot.getBoundingClientRect();
    return { color: getComputedStyle(dot).backgroundColor, size: [box.width, box.height], ring: ring.content, animation: ring.animationName };
  });
  for (const reducedMotion of ['no-preference', 'reduce']) {
    await page.emulateMedia({ reducedMotion });
    await page.goto(academyOrigin + '/expedities/' + course.id);
    await expect(page.locator('#xc-live')).toBeVisible();
    const seen = await light();
    expect(seen.size).toEqual([9, 9]);
    expect(seen.color).toMatch(/^rgb\(\d{3}, \d{1,2}, \d{1,2}\)$/);
    if (reducedMotion === 'reduce') expect([seen.ring, seen.animation]).toEqual(['none', 'none']);
    else expect(seen.animation).toBe('xc-live-ping');
  }
});

test('a co-author sees that a colleague presents without a stop button, a translator sees nothing', async ({ browser, academyOrigin, request }) => {
  const course = await presentationCourse(request, academyOrigin);
  const code = await startElsewhere(request, academyOrigin, course);
  await share(request, academyOrigin, course, EDITOR.email, 'edit');
  await share(request, academyOrigin, course, TRANSLATOR.email, 'translate');

  const editorContext = await browser.newContext();
  const translatorContext = await browser.newContext();
  try {
    await signIn(editorContext, academyOrigin, EDITOR);
    const editor = await editorContext.newPage();
    await editor.goto(academyOrigin + '/expedities/' + course.id);
    const live = editor.locator('#xc-live');
    await expect(live).toContainText('Een collega presenteert nu. Deelnemers doen mee met code ' + spaced(code) + '.');
    await expect(editor.getByRole('button', { name: 'Presentatie stoppen' })).toHaveCount(0);
    // The co-author's own button starts a presentation of their own.
    await expect(editor.getByRole('link', { name: 'Presenteren', exact: true })).toBeVisible();

    await signIn(translatorContext, academyOrigin, TRANSLATOR);
    const translator = await translatorContext.newPage();
    const asked = [];
    translator.on('request', req => { if (req.url().includes('/live-status')) asked.push(req.url()); });
    await translator.goto(academyOrigin + '/expedities/' + course.id);
    await expect(translator.locator('#xc-title')).toHaveText(course.title);
    await expect(translator.locator('#xc-live')).toHaveCount(0);
    await expect(translator.getByRole('button', { name: 'Presentatie stoppen' })).toHaveCount(0);
    expect(asked).toEqual([]);
  } finally {
    await editorContext.close();
    await translatorContext.close();
  }
});
