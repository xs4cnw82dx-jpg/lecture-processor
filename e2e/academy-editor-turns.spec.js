const { test, expect, signIn } = require('./helpers/academy-service');
const { startAcademyServer } = require('./helpers/academy-server');
const Model = require('../static/js/elearning-model');

// These tests deliberately create many turns and saves on the same address.
// Give them their own preview so earlier specs cannot exhaust the write budget.
test.use({
  academyOrigin: async ({}, use) => {
    const server = await startAcademyServer();
    try { await use(server.origin); } finally { await server.stop(); }
  },
});

const AUTH = { Authorization: 'Bearer academy-preview-token' };
const COLLEAGUE = { Authorization: 'Bearer academy-preview-editor', 'X-Elearning-Session': 'ses_colleague_tab' };

// A course in Dutch and German with one step that holds a text, shared with a co-author.
async function sharedCourse(request, origin) {
  const draft = Model.createExpeditionPreset('blank', 'Samen', 'nl');
  draft.enabledLanguages = ['nl', 'de'];
  draft.modules[0].steps[0].blocks = [Model.createBlock('callout')];
  const created = await request.post(origin + '/api/elearning/expeditions', { headers: AUTH, data: draft });
  expect(created.ok()).toBe(true);
  const course = (await created.json()).expedition;
  expect((await request.post(origin + '/api/elearning/expeditions/' + course.id + '/sharing', {
    headers: AUTH, data: { action: 'add_member', email: 'editor@example.test', role: 'edit' },
  })).ok()).toBe(true);
  return course;
}

async function stored(request, origin, course) {
  return (await (await request.get(origin + '/api/elearning/expeditions/' + course.id, { headers: AUTH })).json()).expedition;
}

async function openStep(page, origin, course) {
  await page.setViewportSize({ width: 1280, height: 800 });
  const station = course.modules[0];
  await page.goto(origin + '/expedities/' + course.id + '/bewerken?module=' + station.id + '&step=' + station.steps[0].id);
  await expect(page.locator('#el-canvas-card .xped-step-title[contenteditable]')).toBeVisible();
}

async function typeTitle(page, text) {
  const title = page.locator('#el-canvas-card h1');
  await title.click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type(text);
}

test('a translation saved meanwhile is merged with the author\'s edit, without a conflict', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await sharedCourse(request, academyOrigin);
  await openStep(page, academyOrigin, course);
  const status = page.locator('#el-save-state');
  await typeTitle(page, 'Eerste versie');
  await expect(status).toHaveText('Opgeslagen');

  // A translator saves the German title of the course while the author goes on typing.
  expect((await request.post(academyOrigin + '/api/elearning/expeditions/' + course.id + '/translations', {
    headers: AUTH, data: { targetLanguage: 'de', textUpdates: { 'startPage.title': 'Gemeinsam' } },
  })).ok()).toBe(true);
  await typeTitle(page, 'Tweede versie');
  await expect(status).toHaveText('Opgeslagen');
  await expect(page.locator('#el-lease-banner')).toBeHidden();
  const saved = await stored(request, academyOrigin, course);
  expect(saved.modules[0].steps[0].title.nl).toBe('Tweede versie');
  expect(saved.startPage.title.de).toBe('Gemeinsam');
});

// A 409 after a translation renews our own turn. Losing the next read is different from losing the turn.
async function interruptMerge(page, request, origin) {
  const course = await sharedCourse(request, origin);
  const url = origin + '/api/elearning/expeditions/' + course.id;
  await openStep(page, origin, course);
  expect((await request.post(url + '/translations', {
    headers: COLLEAGUE, data: { targetLanguage: 'de', textUpdates: { 'startPage.title': 'Gemeinsam' } },
  })).ok()).toBe(true);
  let failed = false;
  await page.route(url, route => {
    if (failed || route.request().method() !== 'GET') return route.continue();
    failed = true;
    return route.fulfill({ status: 503, json: { error: 'Lezen mislukt' } });
  });
  await typeTitle(page, 'Mijn nieuwe titel');
  await expect(page.locator('#el-lease-message')).toContainText('Lezen mislukt');
  await expect(page.locator('#el-save-state')).toHaveText('Niet opgeslagen');
  return course;
}

for (const trigger of ['online', 'hidden', 'visible', 'still open']) {
  test('an interrupted merge saves both edits without a click when ' + trigger, async ({ academyPage: page, academyOrigin, request }) => {
    const course = await interruptMerge(page, request, academyOrigin);
    if (trigger === 'online') {
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
    } else if (trigger !== 'still open') {
      if (trigger === 'visible') await page.route('**/expeditions/' + course.id + '/lease',
        route => route.fulfill({ status: 503, json: { error: 'Nog offline' } }), { times: 1 });
      await page.evaluate(() => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
        document.dispatchEvent(new Event('visibilitychange'));
      });
      if (trigger === 'visible') {
        await expect(page.locator('#el-lease-message')).toContainText('Nog offline');
        await page.evaluate(() => {
          delete document.visibilityState;
          document.dispatchEvent(new Event('visibilitychange'));
        });
      }
    }
    await expect.poll(async () => {
      const saved = await stored(request, academyOrigin, course);
      return [saved.modules[0].steps[0].title.nl, saved.startPage.title.de];
    }, { timeout: 8500 }).toEqual(['Mijn nieuwe titel', 'Gemeinsam']);
    await expect(page.locator('#el-lease-banner')).toBeHidden();
    if (trigger === 'hidden') await page.close();
  });
}

test('an interrupted merge leaves a draft but never takes a colleague’s released turn', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await interruptMerge(page, request, academyOrigin);
  const url = academyOrigin + '/api/elearning/expeditions/' + course.id;
  await expect(page.locator('#el-conflict-download')).toBeVisible();
  const turn = await (await request.post(url + '/lease', {
    headers: COLLEAGUE, data: { action: 'acquire', takeover: true },
  })).json();
  await expect(page.locator('#el-lease-message')).toContainText('editor bewerkt deze expeditie', { timeout: 8000 });
  await request.post(url + '/lease', { headers: COLLEAGUE, data: { action: 'release', lease_token: turn.lease_token } });
  await expect(page.locator('#el-lease-message')).toContainText('Niemand bewerkt');
  await Promise.all([
    page.waitForResponse(resp => resp.url() === url + '/revision' && resp.ok()),
    page.evaluate(() => window.dispatchEvent(new Event('online'))),
  ]);
  await expect(page.locator('#el-conflict-download')).toBeVisible();
  await expect(page.locator('#el-canvas-card h1')).toHaveText('Mijn nieuwe titel');
  const current = await (await request.get(url + '/revision', { headers: AUTH })).json();
  expect(current.editor).toBeNull();
});

test('a reader hears when access stops and resumes following when invited back', async ({ academyPage: page, academyOrigin, request, browser }) => {
  const course = await sharedCourse(request, academyOrigin);
  const share = academyOrigin + '/api/elearning/expeditions/' + course.id + '/sharing';
  await openStep(page, academyOrigin, course);
  const reader = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  try {
    await signIn(reader, academyOrigin, { uid: 'preview-editor', email: 'editor@example.test', token: 'academy-preview-editor' });
    await reader.goto(page.url());
    await expect(reader.locator('#el-lease-banner')).toBeVisible();
    expect((await request.post(share, {
      headers: AUTH, data: { action: 'remove_member', email: 'editor@example.test' },
    })).ok()).toBe(true);
    const notice = reader.locator('#el-save-notices');
    await expect(notice).toContainText('Je hebt geen toegang meer tot de editor.');
    await typeTitle(page, 'Een nieuwe versie');
    await expect(page.locator('#el-save-state')).toHaveText('Opgeslagen');
    await expect(reader.locator('#el-canvas-card h1')).not.toHaveText('Een nieuwe versie');
    expect((await request.post(share, {
      headers: AUTH, data: { action: 'add_member', email: 'editor@example.test', role: 'edit' },
    })).ok()).toBe(true);
    await expect(reader.locator('#el-canvas-card h1')).toHaveText('Een nieuwe versie');
    await expect(notice).not.toContainText('Je hebt geen toegang meer tot de editor.');
  } finally { await reader.close(); }
});

test('a tab that has the editing turn hears within seconds that a co-author took it over', async ({ academyPage: page, academyOrigin, request }) => {
  await page.clock.install();
  const course = await sharedCourse(request, academyOrigin);
  await openStep(page, academyOrigin, course);
  const taken = await request.post(academyOrigin + '/api/elearning/expeditions/' + course.id + '/lease', {
    headers: COLLEAGUE, data: { action: 'acquire', takeover: true },
  });
  expect((await taken.json()).granted).toBe(true);
  await page.clock.fastForward('00:11');
  await expect(page.locator('#el-lease-banner')).toContainText('editor bewerkt deze expeditie');
  await expect(page.locator('#el-mode-edit')).toHaveAttribute('data-read-only', '');
});

test('an edit made offline is saved once the connection is back, without a click', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await sharedCourse(request, academyOrigin);
  await openStep(page, academyOrigin, course);
  await page.context().setOffline(true);
  await typeTitle(page, 'Zonder verbinding');
  await expect(page.locator('#el-save-state')).toHaveText('Niet opgeslagen');
  await page.context().setOffline(false);
  await expect(page.locator('#el-save-state')).toHaveText('Opgeslagen');
  await expect.poll(async () => (await stored(request, academyOrigin, course)).modules[0].steps[0].title.nl).toBe('Zonder verbinding');
});

test('a conflict with a co-author is named without speaking of two tabs', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await sharedCourse(request, academyOrigin);
  await openStep(page, academyOrigin, course);
  // Keep the turn check offline too, so this exercises the conflict found by retrying the save.
  await page.route(url => url.pathname.endsWith('/revision'), route => route.abort('internetdisconnected'));
  let offline = true;
  await page.route(url => url.pathname === '/api/elearning/expeditions/' + course.id, route => (
    offline && route.request().method() === 'PUT' ? route.fulfill({ status: 503, json: { error: 'Tijdelijk niet bereikbaar' } }) : route.continue()));
  await typeTitle(page, 'Mijn titel');
  await expect(page.locator('#el-save-state')).toHaveText('Niet opgeslagen');

  // The co-author takes over and changes the same title.
  const turn = await (await request.post(academyOrigin + '/api/elearning/expeditions/' + course.id + '/lease', {
    headers: COLLEAGUE, data: { action: 'acquire', takeover: true },
  })).json();
  const latest = await stored(request, academyOrigin, course);
  latest.modules[0].steps[0].title.nl = 'Hun titel';
  expect((await request.put(academyOrigin + '/api/elearning/expeditions/' + course.id, {
    headers: COLLEAGUE, data: { ...latest, lease_token: turn.lease_token, base_revision: latest.revision },
  })).ok()).toBe(true);
  offline = false;

  // Saving again finds the co-author's turn; taking it over finds their change to the same title.
  await page.locator('#el-save-retry').click();
  const banner = page.locator('#el-lease-banner');
  await expect(banner).toContainText('editor bewerkt deze expeditie');
  await banner.getByRole('button', { name: 'Bewerking overnemen' }).click();
  await expect(banner).toContainText('Jij en iemand anders hebben hetzelfde deel van deze expeditie gewijzigd.');
  await expect(banner.getByRole('button', { name: 'Opgeslagen versie openen' })).toBeVisible();
  // The warning icon stands clear of the first word.
  expect(await banner.evaluate(node => {
    const icon = getComputedStyle(node, '::before');
    const iconRight = node.getBoundingClientRect().left + node.clientLeft + parseFloat(icon.left) + parseFloat(icon.width);
    return document.getElementById('el-lease-message').getBoundingClientRect().left >= iconRight + 4;
  })).toBe(true);
});

test('two authors see each save and swap turns in both directions without waiting for a timer', async ({
  academyPage: owner, academyOrigin, request, browser,
}) => {
  const course = await sharedCourse(request, academyOrigin);
  const colleague = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  try {
    await signIn(colleague, academyOrigin, { uid: 'preview-editor', email: 'editor@example.test', token: 'academy-preview-editor' });
    await openStep(owner, academyOrigin, course);
    await colleague.goto(owner.url());
    await expect(colleague.locator('#el-lease-banner')).toBeVisible();
    for (const [author, reader, title] of [[owner, colleague, 'Eerst'], [colleague, owner, 'Daarna']]) {
      await typeTitle(author, title);
      await expect(author.locator('#el-save-state')).toHaveText('Opgeslagen');
      await expect(reader.locator('#el-canvas-card h1')).toHaveText(title, { timeout: 5000 });
      await reader.locator('#el-takeover-btn').click();
      await expect(reader.locator('#el-canvas-card h1')).toHaveJSProperty('isContentEditable', true);
      await expect(author.locator('#el-mode-edit')).toHaveAttribute('data-read-only', '', { timeout: 5000 });
      await expect(author.locator('#el-canvas-card h1')).toHaveJSProperty('isContentEditable', false);
    }
    await owner.unrouteAll({ behavior: 'ignoreErrors' });
    await owner.goto(academyOrigin + '/static/images/xped/logo_nl.svg');
    await expect(colleague.locator('#el-lease-banner')).toContainText('Niemand bewerkt', { timeout: 5000 });
    await expect(colleague.locator('#el-mode-edit')).toHaveAttribute('data-read-only', '');
    await colleague.locator('#el-takeover-btn').click();
    await expect(colleague.locator('#el-canvas-card h1')).toHaveJSProperty('isContentEditable', true);
    expect((await stored(request, academyOrigin, course)).modules[0].steps[0].title.nl).toBe('Daarna');
  } finally {
    await colleague.close();
  }
});

test('a former editor keeps an unsaved draft and never claims the released turn in the background', async ({
  academyPage: page, academyOrigin, request,
}) => {
  await page.clock.install();
  const course = await sharedCourse(request, academyOrigin);
  const base = academyOrigin + '/api/elearning/expeditions/' + course.id;
  await openStep(page, academyOrigin, course);
  const draft = 'Mijn eigen concept';
  await page.route(base, route => route.fulfill({ status: 503, json: { error: 'Even offline' } }), { times: 1 });
  await typeTitle(page, draft);
  await expect(page.locator('#el-save-state')).toHaveText('Niet opgeslagen');
  const turn = await (await request.post(base + '/lease', {
    headers: COLLEAGUE, data: { action: 'acquire', takeover: true },
  })).json();
  const banner = page.locator('#el-lease-banner');
  await expect(banner).toContainText('editor bewerkt deze expeditie');
  await expect(page.locator('#el-conflict-download')).toBeVisible();

  const latest = await stored(request, academyOrigin, course);
  latest.title = 'Gewijzigd door de ander';
  expect((await request.put(base, {
    headers: COLLEAGUE, data: { ...latest, lease_token: turn.lease_token, base_revision: latest.revision },
  })).ok()).toBe(true);
  expect((await request.post(base + '/lease', {
    headers: COLLEAGUE, data: { action: 'release', lease_token: turn.lease_token },
  })).ok()).toBe(true);
  await expect(banner).toContainText('Niemand bewerkt');
  const claims = [];
  page.on('request', req => { if (req.url() === base + '/lease') claims.push(req.method()); });
  await page.clock.fastForward('00:41');
  await Promise.all([
    page.waitForResponse(resp => resp.url() === base + '/revision' && resp.ok()),
    page.evaluate(() => window.dispatchEvent(new Event('online'))),
  ]);
  expect(claims).toEqual([]);
  await expect(page.locator('#el-canvas-card h1')).toHaveText(draft);
  expect((await stored(request, academyOrigin, course)).modules[0].steps[0].title.nl).not.toBe(draft);
  await page.locator('#el-takeover-btn').click();
  await expect(page.locator('#el-save-state')).toHaveText('Opgeslagen');
  const merged = await stored(request, academyOrigin, course);
  expect(merged.modules[0].steps[0].title.nl).toBe(draft);
  expect(merged.title).toBe(latest.title);
});

// The owner misses a whole turn while the tab sleeps. On return the server grants it a
// new turn, but the first read of the other author's changes is interrupted.
for (const [action, outcome] of [
  ['wait', 'resumes its own turn'],
  ['takeover', 'respects a later takeover'],
  ['retry', 'responds to Retry even without automatic updates'],
]) {
  test('an interrupted refresh in a returning tab ' + outcome, async ({
    academyPage: page, academyOrigin, request,
  }) => {
    const course = await sharedCourse(request, academyOrigin);
    const base = academyOrigin + '/api/elearning/expeditions/' + course.id;
    await openStep(page, academyOrigin, course);
    const visibility = value => page.evaluate(state => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: state });
      document.dispatchEvent(new Event('visibilitychange'));
    }, value);
    await visibility('hidden');
    const claim = () => request.post(base + '/lease', {
      headers: COLLEAGUE, data: { action: 'acquire', takeover: true },
    });
    const turn = await (await claim()).json();
    const latest = await stored(request, academyOrigin, course);
    latest.modules[0].steps[0].title.nl = 'Van mijn collega';
    expect((await request.put(base, {
      headers: COLLEAGUE, data: { ...latest, lease_token: turn.lease_token, base_revision: latest.revision },
    })).ok()).toBe(true);
    expect((await request.post(base + '/lease', {
      headers: COLLEAGUE, data: { action: 'release', lease_token: turn.lease_token },
    })).ok()).toBe(true);

    const claims = [];
    page.on('request', req => { if (req.url() === base + '/lease') claims.push(req.method()); });
    await page.route(base, route => route.fulfill({ status: 503, json: { error: 'Lezen mislukt' } }), { times: 1 });
    await visibility('visible');
    const banner = page.locator('#el-lease-banner');
    await expect(banner).toContainText('Lezen mislukt');
    const heading = page.locator('#el-canvas-card h1');
    await expect(heading).toHaveJSProperty('isContentEditable', false);
    if (action === 'takeover') expect((await (await claim()).json()).granted).toBe(true);
    if (action === 'retry') {
      // Only a direct retry can help when the regular change checks are offline.
      await page.route(base + '/revision', route => route.abort('internetdisconnected'));
      await page.locator('#el-save-retry').click();
    }
    await expect(heading).toHaveText('Van mijn collega', { timeout: 9000 });
    if (action === 'takeover') {
      await expect(banner).toContainText('editor bewerkt deze expeditie');
      await expect(heading).toHaveJSProperty('isContentEditable', false);
    } else {
      await expect(banner).toBeHidden();
      await expect(heading).toHaveJSProperty('isContentEditable', true);
      await typeTitle(page, 'Weer verder');
      await expect(page.locator('#el-save-state')).toHaveText('Opgeslagen');
      expect((await stored(request, academyOrigin, course)).modules[0].steps[0].title.nl).toBe('Weer verder');
    }
    if (action !== 'retry') expect(claims).toEqual(['POST']);
  });
}
