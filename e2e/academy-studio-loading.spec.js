const { test, expect } = require('./helpers/academy-service');

function hold() {
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  return { pending, release };
}

async function reportUrl(request, academyOrigin, title) {
  const created = await request.post(academyOrigin + '/api/elearning/expeditions', {
    headers: { Authorization: 'Bearer academy-preview-token' }, data: { title },
  });
  expect(created.status()).toBe(201);
  return academyOrigin + '/expedities/' + (await created.json()).expedition.id + '/resultaten';
}

test('authors can use current results before optional type weights arrive', async ({ academyPage: page, academyOrigin, request }) => {
  const title = 'Bijgewerkte cursus';
  const report = await reportUrl(request, academyOrigin, title);
  const font = hold();
  await page.route('https://api.fontshare.com/**', async route => {
    await font.pending;
    await route.fulfill({ contentType: 'text/css', body: ':root { --fixture-weight: loaded; }' });
  });
  try {
    await page.goto(report, { waitUntil: 'commit' });
    await expect(page.locator('#el-response-report')).toBeVisible();
    await expect(page.locator('#el-resp-expedition')).toHaveText(title);
    await expect(page.locator('#ac-rail a[href="/team"]')).toHaveJSProperty('inert', false);
  } finally { font.release(); }
  // The stylesheet still takes effect once the font service responds.
  await expect(page.locator('html')).toHaveCSS('--fixture-weight', 'loaded');
});

test('account setup can finish while the course model is still downloading', async ({ academyPage: page, academyOrigin }) => {
  const model = hold();
  await page.route(/\/static\/js\/elearning-model(\.min)?\.js(\?.*)?$/, async route => {
    await model.pending;
    await route.continue();
  });
  try {
    await page.goto(academyOrigin + '/expedities', { waitUntil: 'commit' });
    await expect(page.locator('#ac-settings-label')).toHaveText('studio');
    await expect(page.locator('#ac-account-avatar')).toHaveText('S');
  } finally { model.release(); }
  await expect(page.locator('#ac-rail a[href="/team"]')).toHaveJSProperty('inert', false);
});

test('one pending account check does not postpone results or grant early Team access', async ({ academyPage: page, academyOrigin, request }) => {
  const report = await reportUrl(request, academyOrigin, 'Resultaat van vandaag');
  const account = hold();
  let checks = 0;
  await page.route('**/api/academy/preferences*', async route => {
    checks += 1;
    await account.pending;
    await route.continue();
  });
  const team = page.locator('#ac-rail a[href="/team"]');
  try {
    await page.goto(report, { waitUntil: 'commit' });
    await expect(page.locator('#el-response-report')).toBeVisible();
    await expect(team).toBeHidden();
  } finally { account.release(); }
  await expect(team).toHaveJSProperty('inert', false);
  expect(checks).toBe(1);
});

test('switching pages with referrers blocked keeps a verified Team row inert until rechecked', async ({ academyPage: page, academyOrigin }) => {
  // Browser privacy preferences and some extensions suppress referrers even between two Studio pages.
  await page.route(academyOrigin + '/instellingen', async route => {
    const response = await route.fetch();
    await route.fulfill({ response, headers: { ...response.headers(), 'referrer-policy': 'no-referrer' } });
  });
  const team = page.locator('#ac-rail a[href="/team"]');
  await page.goto(academyOrigin + '/instellingen');
  await expect(team).toHaveJSProperty('inert', false);
  const check = hold();
  await page.route('**/api/academy/preferences*', async route => {
    await check.pending;
    await route.continue();
  });
  try {
    await page.locator('#ac-rail a[href="/hulp"]').click();
    await expect(page).toHaveURL(academyOrigin + '/hulp');
    await expect(team).toBeVisible();
    await expect(team).toHaveJSProperty('inert', true);
  } finally { check.release(); }
  await expect(team).toHaveJSProperty('inert', false);
});
