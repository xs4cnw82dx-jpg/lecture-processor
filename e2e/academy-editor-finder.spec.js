const { test, expect, signIn } = require('./helpers/academy-service');

const owner = { Authorization: 'Bearer academy-preview-token' };
const editor = { uid: 'preview-editor', email: 'editor@example.test', token: 'academy-preview-editor' };

function gate() {
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  return { pending, release };
}

for (const entry of ['editor', 'home']) {
  test('the first signed-in search loads on demand and a later outage recovers on ' + entry, async ({ page, academyOrigin, request }) => {
    const title = 'Wandelroute ' + entry;
    const created = await request.post(academyOrigin + '/api/elearning/expeditions', { headers: owner, data: { title } });
    expect(created.status()).toBe(201);
    const { expedition } = await created.json();
    const shared = await request.post(academyOrigin + '/api/elearning/expeditions/' + expedition.id + '/sharing', {
      headers: owner, data: { action: 'add_member', email: editor.email, role: 'edit' },
    });
    expect(shared.ok()).toBe(true);
    await signIn(page, academyOrigin, editor);
    const language = entry === 'editor' ? 'nl' : 'de';
    await page.context().addCookies([{ name: 'xped-language', value: language, url: academyOrigin }]);

    const hold = gate();
    const first = gate();
    let requests = 0, outage = false;
    await page.route('**/api/academy/navigation', async route => {
      requests++;
      first.release();
      await hold.pending;
      if (outage) return route.abort('failed');
      return route.continue();
    });
    const course = '/expedities/' + expedition.id;
    try {
      await page.goto(academyOrigin + (entry === 'editor' ? course + '/bewerken' : '/'));
      if (entry === 'editor') await expect(page.locator('#el-exp-title')).toHaveValue(title);
      else await expect(page.locator('#ao-rows')).toContainText(title);
      const dialog = page.locator('#ac-search');
      const notice = dialog.locator('[data-ac-directory-error] [role="status"]');
      await expect(dialog).toBeHidden();
      expect(requests).toBe(0);
      await expect(notice).toBeEmpty();

      await page.keyboard.press('Control+k');
      await first.pending;
      const query = dialog.getByRole('combobox');
      await expect(query).toBeFocused();
      await expect(notice).toBeHidden();
      await expect(dialog.getByRole('option', { name: 'Team', exact: true })).toBeHidden();
      await query.fill(title);
      const loaded = page.waitForResponse(response => response.url().endsWith('/api/academy/navigation'));
      hold.release();
      expect((await loaded).status()).toBe(200);
      const choice = dialog.locator('a[href="' + course + '"]');
      await expect(choice).toHaveText(title);
      expect(requests).toBe(1);

      outage = true;
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await expect(notice).toBeVisible();
      await expect(notice).toContainText(language === 'nl' ? 'niet worden geladen' : 'nicht geladen werden');
      await expect(choice).toHaveCount(0);
      outage = false;
      await dialog.locator('[data-ac-directory-error] button').click();
      await expect(choice).toBeVisible();
      await expect(notice).toBeEmpty();
      await expect(notice).toBeHidden();
      expect(requests).toBe(3);
      await choice.click();
      await expect(page).toHaveURL(academyOrigin + course);
    } finally { hold.release(); }
  });
}

test('opening Finder while the actual overview loads shares the in-flight directory request', async ({ academyPage: page, academyOrigin, request }) => {
  const title = 'Gedeelde eerste aanvraag';
  const created = await request.post(academyOrigin + '/api/elearning/expeditions', { headers: owner, data: { title } });
  expect(created.status()).toBe(201);
  const overview = gate(), directory = gate(), started = gate();
  let requests = 0;
  await page.route('**/api/academy/overview*', async route => { await overview.pending; return route.continue(); });
  await page.route('**/api/academy/navigation', async route => {
    requests++;
    started.release();
    await directory.pending;
    return route.continue();
  });
  try {
    await page.goto(academyOrigin);
    await page.keyboard.press('Control+k');
    await started.pending;
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('combobox').fill(title);
    overview.release();
    await expect(page.locator('#ao-rows')).toContainText(title);
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    directory.release();
    await expect(dialog.getByRole('option', { name: title, exact: true })).toBeVisible();
    expect(requests).toBe(1);
  } finally { overview.release(); directory.release(); }
});
