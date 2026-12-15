const { test, expect } = require('./helpers/academy-service');
const Model = require('../static/js/elearning-model');

const headers = { Authorization: 'Bearer academy-preview-token' };

async function createCourse(request, origin) {
  const course = Model.createExpeditionPreset('showcase', 'Zuinige route', 'nl', { academy: true });
  const created = await request.post(origin + '/api/elearning/expeditions', { headers, data: course });
  expect(created.status()).toBe(201);
  const id = (await created.json()).expedition.id;
  await request.post(origin + '/api/elearning/expeditions/' + id + '/sharing', { headers, data: { action: 'update_public', enabled: true } });
  return id;
}

test('the QR scripts are downloaded only when someone asks for a code', async ({ academyPage: page, academyOrigin, request }) => {
  const id = await createCourse(request, academyOrigin);
  const scripts = [];
  page.on('request', item => { if (/qrcode|elearning-qr/.test(item.url())) scripts.push(new URL(item.url()).pathname); });

  await page.goto(academyOrigin + '/expedities/' + id + '#delen');
  const qr = page.getByRole('button', { name: 'QR', exact: true }).first();
  await expect(qr).toBeVisible();
  expect(scripts).toEqual([]);
  await qr.click();
  await expect(page.locator('.xc-qr svg')).toBeVisible();
  expect(scripts).toHaveLength(2);

  scripts.length = 0;
  await page.goto(academyOrigin + '/expedities/' + id + '/bewerken');
  // The editor's share button opens the course page, so the editor never needs them.
  const share = page.getByRole('button', { name: 'Delen', exact: true });
  await expect(share).toBeVisible();
  await share.click();
  await expect(page).toHaveURL(/#delen$/);
  expect(scripts).toEqual([]);
});

test('an autosave gets a short answer and the typed text survives a reload', async ({ academyPage: page, academyOrigin, request }) => {
  const id = await createCourse(request, academyOrigin);
  await page.goto(academyOrigin + '/expedities/' + id + '/bewerken');
  await page.locator('.el-step-row').first().click();
  const title = page.locator('#el-canvas-card [contenteditable]').first();
  await expect(title).toBeVisible();
  const replies = [];
  page.on('response', async response => {
    if (response.request().method() === 'PUT' && response.url().endsWith('/expeditions/' + id)) replies.push(await response.json());
  });
  for (const text of ['Eerste titel', 'Tweede titel']) {
    const seen = replies.length;
    await title.fill(text);
    await expect.poll(() => replies.length).toBeGreaterThan(seen);
    await expect(page.locator('#el-save-state')).toContainText('Opgeslagen');
  }
  // The server stored exactly what was typed, so it does not send the course back.
  expect(replies.at(-1)).toMatchObject({ unchanged: true });
  expect(replies.at(-1).expedition).toBeUndefined();
  await page.reload();
  await page.locator('.el-step-row').first().click();
  await expect(page.locator('#el-canvas-card [contenteditable]').first()).toHaveText('Tweede titel');
});

test('the library retries default folder setup until it succeeds and still loads current folders on every visit', async ({ academyPage: page, academyOrigin, request }) => {
  const id = await createCourse(request, academyOrigin);
  let setups = 0;
  await page.route('**/api/academy/folders/ensure-defaults', route => {
    setups += 1;
    if (setups === 1) return route.fulfill({ status: 503, json: { error: 'Offline' } });
    return route.continue();
  });
  const course = page.locator('#el-dash-grid h2 a[href*="' + id + '"]');
  await page.goto(academyOrigin + '/expedities');
  await expect(course).toBeVisible();
  expect(setups).toBe(1);
  await page.reload();
  await expect(course).toBeVisible();
  await expect(page.locator('#academy-folder-filter option[value="track-wij-teams"]')).toHaveCount(1);
  expect(setups).toBe(2);
  const changed = await request.post(academyOrigin + '/api/academy/folders', { headers, data: { name: 'Nieuwe reeks' } });
  expect(changed.status()).toBe(201);
  await page.reload();
  await expect(course).toBeVisible();
  await expect(page.locator('#academy-folder-filter')).toContainText('Nieuwe reeks');
  expect(setups).toBe(2);
});

test('the saved language is checked once per browser session', async ({ academyPage: page, academyOrigin }) => {
  let checks = 0;
  await page.route('**/api/academy/preferences', route => {
    checks += 1;
    return route.fulfill({ json: { language: 'nl' } });
  });
  await page.goto(academyOrigin + '/instellingen');
  await expect.poll(() => checks).toBe(1);
  // The page notes the check for this session once the answer is in; leaving before that would rightly check again.
  await expect.poll(() => page.evaluate(() => Object.keys(sessionStorage).filter(key => key.startsWith('xped-language-checked:')).map(key => sessionStorage.getItem(key)))).toEqual(['nl']);
  for (const path of ['/team', '/expedities', '/']) {
    await page.goto(academyOrigin + path);
    await page.waitForLoadState('networkidle');
  }
  expect(checks).toBe(1);
});
