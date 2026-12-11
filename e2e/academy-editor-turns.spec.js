const { test, expect } = require('./helpers/academy-service');
const Model = require('../static/js/elearning-model');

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
