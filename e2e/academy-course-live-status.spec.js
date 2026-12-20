const { test, expect, signIn } = require('./helpers/academy-service');

const AUTH = { Authorization: 'Bearer academy-preview-token' };
const EDITOR = { uid: 'preview-editor', email: 'editor@example.test', token: 'academy-preview-editor' };
const TRANSLATOR = { uid: 'preview-translator', email: 'translator@example.test', token: 'academy-preview-translator' };
const spaced = code => code.slice(0, 3) + ' ' + code.slice(3);

async function presentationCourse(request, origin, deliveryMode = 'presentation') {
  const { expedition: starter } = await (await request.get(origin + '/api/academy/starters/wij-teams-live', { headers: AUTH })).json();
  const { expedition } = await (await request.post(origin + '/api/elearning/expeditions', { headers: AUTH, data: { ...starter, deliveryMode } })).json();
  return expedition;
}
async function endElsewhere(request, origin, code, headers = AUTH) {
  expect((await request.patch(origin + '/api/elearning/live-sessions/' + code, { headers, data: { status: 'ended' } })).ok()).toBe(true);
}
function statusQuestions(page) {
  const asked = [];
  page.on('request', req => { if (req.url().includes('/live-status')) asked.push(req); });
  return asked;
}
// The page's next question about the presentation, held back until the test lets it go. The page asks again only
// after it has dealt with the answer before, so what it shows then is what that answer left.
async function nextStatusQuestion(page) {
  let held = null;
  await page.route('**/live-status', route => { held = route; }, { times: 1 });
  await expect.poll(async () => {
    if (!held) await page.clock.fastForward(31_000);
    return held !== null;
  }).toBe(true);
  return held;
}
// A question the page sends now reaches the server after every question the page sent before.
async function afterEarlierQuestions(page) {
  expect(await page.evaluate(async () => (await fetch('/healthz')).ok)).toBe(true);
}
// A session started elsewhere, such as on the presenter's laptop in the room.
async function startElsewhere(request, origin, course, headers = AUTH) {
  const started = await request.post(origin + '/api/elearning/expeditions/' + course.id + '/live-sessions', { headers, data: {} });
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
  await presenter.clock.install();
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
  // Longer than the longest wait between two questions.
  await presenter.clock.runFor(20_000);
  await afterEarlierQuestions(presenter);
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
  const asked = statusQuestions(page);
  await page.clock.install();
  await page.goto(academyOrigin + '/expedities/' + course.id);
  const live = page.locator('#xc-live');
  await expect(live).toContainText(spaced(first));
  // The page came with the answer.
  expect(asked).toHaveLength(0);

  // Ended elsewhere: the page asks when it is looked at again, at most once in five seconds.
  await endElsewhere(request, academyOrigin, first);
  for (let i = 0; i < 3; i++) await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.clock.fastForward(5_100);
  await expect(live).toHaveCount(0);
  await expect(page.locator('.xc-hero-actions > *').first()).toHaveText('Presenteren');
  expect(asked).toHaveLength(1);

  // Started elsewhere: the page asks again every half minute while it is in view.
  const second = await startElsewhere(request, academyOrigin, course);
  await page.clock.fastForward(31_000);
  await expect(live).toContainText(spaced(second));
  await expect(page.locator('.xc-hero-actions > *').first()).toHaveText('Ga verder met presenteren');
  expect(asked).toHaveLength(2);
});

test('an answer asked before the stop does not bring the stopped presentation back', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await presentationCourse(request, academyOrigin);
  const code = await startElsewhere(request, academyOrigin, course);
  await page.clock.install();
  await page.goto(academyOrigin + '/expedities/' + course.id);
  const live = page.locator('#xc-live');
  await expect(live).toContainText(spaced(code));
  // The half-minute question is answered while the presentation still runs; the answer is held back.
  let held, release;
  const answered = new Promise(resolve => {
    void page.route('**/live-status', async route => {
      if (held) return route.fallback();
      held = route.request();
      const response = await route.fetch();
      resolve();
      await new Promise(go => { release = go; });
      await route.fulfill({ response });
    });
  });
  await page.clock.fastForward(31_000);
  await answered;
  expect(await (await request.get(academyOrigin + '/api/elearning/expeditions/' + course.id + '/live-status', { headers: AUTH })).json())
    .toMatchObject({ session: { code } });

  await live.getByRole('button', { name: 'Presentatie stoppen' }).click();
  const dialog = page.getByRole('dialog', { name: 'Presentatie stoppen?' });
  await dialog.getByRole('button', { name: 'Stoppen', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(live).toHaveCount(0);
  await expect(page.getByText('De presentatie is gestopt.')).toBeVisible();
  expect(await ownStatus(request, academyOrigin, course)).toBeNull();

  // The old answer arrives after the stop and changes nothing.
  const finished = page.waitForEvent('requestfinished', req => req === held);
  release();
  await finished;
  const next = await nextStatusQuestion(page);
  expect(await live.count()).toBe(0);
  await expect(page.locator('.xc-hero-actions > *').first()).toHaveText('Presenteren');
  await next.continue();
});

test('a stop asked for one presentation never ends another one that started meanwhile', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await presentationCourse(request, academyOrigin);
  const first = await startElsewhere(request, academyOrigin, course);
  await page.goto(academyOrigin + '/expedities/' + course.id);
  const live = page.locator('#xc-live');
  await live.getByRole('button', { name: 'Presentatie stoppen' }).click();
  const dialog = page.getByRole('dialog', { name: 'Presentatie stoppen?' });
  // While the dialog is open, the presenter ends this presentation on the laptop and starts the next one.
  await endElsewhere(request, academyOrigin, first);
  const second = await startElsewhere(request, academyOrigin, course);
  expect(second).not.toBe(first);
  await dialog.getByRole('button', { name: 'Stoppen', exact: true }).click();
  // The dialog asks again, in a warning: nothing went wrong and nothing was stopped.
  const question = dialog.locator('.ac-notice[data-tone="warning"]');
  await expect(question).toHaveText('Er loopt nu een andere presentatie, met code ' + spaced(second) + '. Wil je die stoppen?');
  await expect(question).toHaveAttribute('role', 'status');
  await expect(dialog.getByRole('alert')).toBeHidden();
  await expect(live).toContainText(spaced(second));
  expect((await ownStatus(request, academyOrigin, course)).code).toBe(second);

  // Confirming again stops the presentation that runs now.
  await dialog.getByRole('button', { name: 'Stoppen', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(live).toHaveCount(0);
  await expect(page.getByText('De presentatie is gestopt.')).toBeVisible();
  expect(await ownStatus(request, academyOrigin, course)).toBeNull();
  await expect(page.getByRole('link', { name: 'Presenteren', exact: true })).toBeFocused();
});

test('after a stop focus goes to Presenteren, also where a click does not focus the button', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await presentationCourse(request, academyOrigin);
  await startElsewhere(request, academyOrigin, course);
  await page.goto(academyOrigin + '/expedities/' + course.id);
  const stop = page.getByRole('button', { name: 'Presentatie stoppen' });
  // As in Safari and Firefox on a Mac: the click leaves focus where it was.
  await stop.evaluate(button => button.addEventListener('mousedown', event => event.preventDefault()));
  await stop.click();
  const dialog = page.getByRole('dialog', { name: 'Presentatie stoppen?' });
  await dialog.getByRole('button', { name: 'Stoppen', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('link', { name: 'Presenteren', exact: true })).toBeFocused();
});

test('a presentation that ended while the dialog was open is reported as stopped already', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await presentationCourse(request, academyOrigin);
  const code = await startElsewhere(request, academyOrigin, course);
  await page.goto(academyOrigin + '/expedities/' + course.id);
  await page.getByRole('button', { name: 'Presentatie stoppen' }).click();
  const dialog = page.getByRole('dialog', { name: 'Presentatie stoppen?' });
  await endElsewhere(request, academyOrigin, code);
  const patches = [];
  page.on('request', req => { if (req.method() === 'PATCH') patches.push(req.url()); });
  await dialog.getByRole('button', { name: 'Stoppen', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText('De presentatie was al gestopt.')).toBeVisible();
  await expect(page.locator('#xc-live')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Presenteren', exact: true })).toBeFocused();
  expect(patches).toEqual([]);
});

test('on an e-learning course a running presentation is in the first paint and no button moves', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await presentationCourse(request, academyOrigin, 'elearning');
  await startElsewhere(request, academyOrigin, course);
  const asked = statusQuestions(page);
  await page.clock.install();
  await page.goto(academyOrigin + '/expedities/' + course.id);
  const live = page.locator('#xc-live');
  await expect(live).toBeVisible();
  expect(asked).toHaveLength(0);
  const buttons = page.locator('.xc-hero-actions > *');
  // The order follows the kind of course; the running presentation only takes the emphasis.
  await expect(buttons).toHaveText(['Bewerken', 'Ga verder met presenteren', 'Voorbeeld']);
  await expect(page.locator('#xc-present')).not.toHaveClass(/is-secondary/);
  await expect(page.locator('#xc-edit')).toHaveClass(/is-secondary/);
  const places = () => buttons.evaluateAll(nodes => nodes.map(node => { const box = node.getBoundingClientRect(); return [box.left, box.top]; }));
  const before = await places();
  await page.clock.fastForward(31_000);
  await expect.poll(() => asked.length).toBe(1);
  const next = await nextStatusQuestion(page);
  expect(await places()).toEqual(before);
  await next.continue();

  // After the stop editing is the main action again, and an e-learning course offers no presenting.
  await live.getByRole('button', { name: 'Presentatie stoppen' }).click();
  await page.getByRole('dialog', { name: 'Presentatie stoppen?' }).getByRole('button', { name: 'Stoppen', exact: true }).click();
  await expect(live).toHaveCount(0);
  await expect(page.locator('.xc-hero-actions > :visible')).toHaveText(['Bewerken', 'Voorbeeld']);
  await expect(page.locator('#xc-present')).toBeHidden();
  await expect(page.locator('#xc-edit')).not.toHaveClass(/is-secondary/);
  await expect(page.locator('#xc-edit')).toBeFocused();
});

test('an e-learning course offers Presenteren only while your own presentation of it runs', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await presentationCourse(request, academyOrigin, 'elearning');
  await page.clock.install();
  await page.goto(academyOrigin + '/expedities/' + course.id);
  await expect(page.locator('#xc-title')).toHaveText(course.title);
  await expect(page.locator('.xc-hero-actions > :visible')).toHaveText(['Bewerken', 'Voorbeeld']);
  await expect(page.locator('#xc-present')).toBeHidden();
  // A presentation started elsewhere, for example with the address of the presenter page: the next answer
  // brings the way back to it.
  const code = await startElsewhere(request, academyOrigin, course);
  await page.clock.fastForward(31_000);
  await expect(page.locator('#xc-live')).toContainText(spaced(code));
  await expect(page.locator('.xc-hero-actions > :visible')).toHaveText(['Bewerken', 'Ga verder met presenteren', 'Voorbeeld']);
  // Ended elsewhere: the button goes again.
  await endElsewhere(request, academyOrigin, code);
  await page.clock.fastForward(31_000);
  await expect(page.locator('#xc-live')).toHaveCount(0);
  await expect(page.locator('#xc-present')).toBeHidden();
});

test('when a presentation of an e-learning course ends elsewhere, focus on its button goes to Bewerken', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await presentationCourse(request, academyOrigin, 'elearning');
  const code = await startElsewhere(request, academyOrigin, course);
  await page.clock.install();
  await page.goto(academyOrigin + '/expedities/' + course.id);
  const resume = page.getByRole('link', { name: 'Ga verder met presenteren' });
  await resume.focus();
  await endElsewhere(request, academyOrigin, code);
  await page.clock.fastForward(31_000);
  await expect(page.locator('#xc-live')).toHaveCount(0);
  await expect(page.locator('#xc-present')).toBeHidden();
  await expect(page.locator('#xc-edit')).toBeFocused();
});

test('a colleague who presents an e-learning course is mentioned, without a Presenteren button', async ({ browser, academyOrigin, request }) => {
  const course = await presentationCourse(request, academyOrigin, 'elearning');
  const code = await startElsewhere(request, academyOrigin, course);
  await share(request, academyOrigin, course, EDITOR.email, 'edit');
  const context = await browser.newContext();
  try {
    await signIn(context, academyOrigin, EDITOR);
    const editor = await context.newPage();
    await editor.goto(academyOrigin + '/expedities/' + course.id);
    await expect(editor.locator('#xc-live')).toContainText('Een collega presenteert nu. Deelnemers doen mee met code ' + spaced(code) + '.');
    await expect(editor.locator('#xc-present')).toBeHidden();
    await expect(editor.locator('.xc-hero-actions > :visible')).toHaveText(['Bewerken', 'Voorbeeld']);
  } finally {
    await context.close();
  }
});

test('changing the kind on the course page shows or hides Presenteren at once', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await presentationCourse(request, academyOrigin, 'elearning');
  await page.goto(academyOrigin + '/expedities/' + course.id);
  const present = page.locator('#xc-present');
  await expect(present).toBeHidden();
  for (const [kind, shown] of [['Interactieve presentatie', true], ['E-learning én presentatie', true], ['E-learning', false]]) {
    await page.locator('#xc-kind-button').click();
    await page.getByRole('option', { name: kind, exact: true }).click();
    await expect(page.getByText('Soort opgeslagen.').first()).toBeVisible();
    await expect(present).toBeVisible({ visible: shown });
  }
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

test('a Studio admin can stop just one colleague while presenting in a different room', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await presentationCourse(request, academyOrigin);
  await share(request, academyOrigin, course, EDITOR.email, 'edit');
  await share(request, academyOrigin, course, TRANSLATOR.email, 'edit');
  const own = await startElsewhere(request, academyOrigin, course);
  const first = await startElsewhere(request, academyOrigin, course, { Authorization: 'Bearer ' + EDITOR.token });
  const second = await startElsewhere(request, academyOrigin, course, { Authorization: 'Bearer ' + TRANSLATOR.token });
  await page.goto(academyOrigin + '/expedities/' + course.id);
  const rooms = page.locator('#xc-live');
  await expect(rooms.getByRole('button', { name: 'Presentatie stoppen' })).toHaveCount(3);
  const chosen = rooms.locator('.xc-live').filter({ hasText: spaced(first) });
  const stop = chosen.getByRole('button', { name: 'Presentatie stoppen' });
  await expect(stop).toHaveAccessibleDescription(/Een collega.*Gestart.*\d\d:\d\d/);
  await stop.click();
  const dialog = page.getByRole('dialog', { name: 'Presentatie stoppen?' });
  await expect(dialog).toContainText(course.title);
  await expect(dialog).toContainText(spaced(first));
  await expect(dialog).toContainText(/Gestart.*\d\d:\d\d/);
  await expect(dialog).toContainText('Je stopt de presentatie van je collega.');
  await expect(dialog).toContainText('Deelnemers krijgen hun meeneemkaart');
  await expect(dialog.getByRole('button', { name: 'Annuleren' })).toBeFocused();
  await dialog.getByRole('button', { name: 'Annuleren' }).click();
  await expect(stop).toBeFocused();
  await stop.click();
  await dialog.getByRole('button', { name: 'Stoppen', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText('De presentatie is gestopt.')).toBeVisible();
  await expect(chosen).toHaveCount(0);
  await expect(rooms).toContainText(spaced(own));
  await expect(rooms).toContainText(spaced(second));
  await expect(page.getByRole('link', { name: 'Ga verder met presenteren' })).toBeFocused();
  await page.reload();
  await expect(rooms.getByRole('button', { name: 'Presentatie stoppen' })).toHaveCount(2);
  await expect(rooms).not.toContainText(spaced(first));
});

test('an admin confirmation never transfers to a colleague’s replacement presentation', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await presentationCourse(request, academyOrigin);
  await share(request, academyOrigin, course, EDITOR.email, 'edit');
  const editor = { Authorization: 'Bearer ' + EDITOR.token };
  const first = await startElsewhere(request, academyOrigin, course, editor);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(academyOrigin + '/expedities/' + course.id);
  await page.getByRole('button', { name: 'Presentatie stoppen' }).click();
  const dialog = page.getByRole('dialog', { name: 'Presentatie stoppen?' });
  await expect(dialog).toContainText(spaced(first));
  await endElsewhere(request, academyOrigin, first, editor);
  const replacement = await startElsewhere(request, academyOrigin, course, editor);
  const patches = [];
  page.on('request', req => { if (req.method() === 'PATCH') patches.push(req.url()); });
  await dialog.getByRole('button', { name: 'Stoppen', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText('De presentatie was al gestopt.')).toBeVisible();
  await expect(page.locator('#xc-live')).toContainText(spaced(replacement));
  await expect(page.getByRole('link', { name: 'Presenteren', exact: true })).toBeFocused();
  expect(patches).toEqual([]);
});
