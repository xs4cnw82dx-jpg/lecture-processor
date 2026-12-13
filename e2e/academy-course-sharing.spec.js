const { test, expect, signIn } = require('./helpers/academy-service');

const headers = { Authorization: 'Bearer academy-preview-token' };
const translator = { uid: 'preview-translator', email: 'translator@example.test', token: 'academy-preview-translator' };
const warnsOnLeave = page => page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })));

async function course(request, origin, draft = { title: 'Samen op pad' }) {
  const { expedition } = await (await request.post(origin + '/api/elearning/expeditions', { headers, data: draft })).json();
  const sharing = origin + '/api/elearning/expeditions/' + expedition.id + '/sharing';
  return {
    url: origin + '/expedities/' + expedition.id, sharing, modules: expedition.modules,
    update: async data => expect((await request.post(sharing, { headers, data })).ok()).toBe(true),
  };
}

test('course settings stay disabled until a successful sharing load, including after a retry', async ({academyPage: page, academyOrigin, request}) => {
  const { url, sharing, update } = await course(request, academyOrigin);
  await update({ action: 'update_public', pausedMessage: 'Morgen weer open' });
  let release;
  const held = new Promise(resolve => { release = resolve; });
  await page.route(sharing, async route => {
    await held;
    await route.abort('internetdisconnected');
  }, { times: 1 });
  await page.goto(url + '#instellingen');
  const pause = page.locator('#xc-paused-message');
  await expect(pause).toBeVisible();
  expect.soft(await pause.isDisabled()).toBe(true);
  expect.soft(await page.locator('#xc-sharing-settings input').first().isDisabled()).toBe(true);
  expect.soft(await page.locator('#xc-add-group').isDisabled()).toBe(true);
  release();
  const error = page.locator('#xc-instellingen').getByRole('alert');
  await expect(error).toContainText('Geen verbinding');
  await expect(pause).toBeDisabled();
  await error.getByRole('button', { name: 'Opnieuw proberen' }).press('Enter');
  await expect(pause).toBeEnabled();
  await expect(pause).toBeFocused();
  await expect(pause).toHaveValue('Morgen weer open');
  await expect(error).toHaveCount(0);
  await page.locator('[data-view=delen]').click();
  await expect(page.locator('#xc-sharing-settings input').first()).toBeEnabled();
  await expect(page.locator('#xc-add-group')).toBeEnabled();
});

test('a late response for a sharing switch preserves a pause message being written', async ({academyPage: page, academyOrigin, request}) => {
  const { url, sharing } = await course(request, academyOrigin);
  await page.goto(url + '#delen');
  await expect(page.locator('#xc-learner-link a')).toBeVisible();
  let release;
  const held = new Promise(resolve => { release = resolve; });
  await page.route(sharing, async route => {
    const response = await route.fetch();
    await held;
    await route.fulfill({ response });
  }, { times: 1 });
  await page.locator('input[name=collectResponses]').click();
  await page.locator('[data-view=instellingen]').click();
  const pause = page.locator('#xc-paused-message');
  await pause.fill('Welkom op dinsdag');
  release();
  await expect(page.locator('#xc-sharing-status')).toHaveText('Opgeslagen');
  await expect(pause).toHaveValue('Welkom op dinsdag');
  await pause.press('Tab');
  await expect(page.locator('#xc-pause-status')).toHaveText('Opgeslagen');
  await page.reload();
  await expect(pause).toHaveValue('Welkom op dinsdag');
});

test('only the latest pause message is queued while saving and a failed save can be retried', async ({academyPage: page, academyOrigin, request}) => {
  const { url, sharing } = await course(request, academyOrigin);
  await page.goto(url + '#instellingen');
  await expect(page.locator('#xc-learner-link a')).toHaveCount(1);
  const pause = page.locator('#xc-paused-message');
  const status = page.locator('#xc-pause-status');
  const writes = [];
  let release;
  const held = new Promise(resolve => { release = resolve; });
  await page.route(sharing, async route => {
    if (route.request().method() === 'POST') {
      writes.push(route.request().postDataJSON().pausedMessage);
      if (writes.length === 1) await held;
      if (writes.length === 2) return route.abort('internetdisconnected');
    }
    return route.continue();
  });
  for (const note of ['Woensdag', 'Donderdag', 'Vrijdag']) {
    await pause.fill(note);
    await pause.press('Tab');
  }
  await expect.poll(() => writes.length).toBeGreaterThan(0);
  expect.soft(writes).toEqual(['Woensdag']);
  release();
  await expect(status).toContainText('Geen verbinding');
  await expect(pause).toHaveValue('Vrijdag');
  await status.getByRole('button', { name: 'Opnieuw proberen' }).press('Enter');
  await expect(status).toHaveText('Opgeslagen');
  await expect(pause).toBeFocused();
  expect(writes).toEqual(['Woensdag', 'Vrijdag', 'Vrijdag']);
  await page.reload();
  await expect(pause).toHaveValue('Vrijdag');
});

test('opening the editor waits for the last queued pause message', async ({academyPage: page, academyOrigin, request}) => {
  const { url, sharing } = await course(request, academyOrigin);
  await page.goto(url + '#instellingen');
  const pause = page.locator('#xc-paused-message');
  await expect(pause).toBeEnabled();
  let release, sent;
  const held = new Promise(resolve => { release = resolve; });
  const posted = new Promise(resolve => { sent = resolve; });
  await page.route(sharing, async route => {
    const response = await route.fetch();
    sent();
    await held;
    await route.fulfill({ response });
  }, { times: 1 });
  await pause.fill('Woensdag');
  await pause.press('Tab');
  await posted;
  await pause.fill('Donderdag');
  await pause.press('Tab');
  await page.locator('#xc-edit').click();
  expect.soft(page.url()).toBe(url + '#instellingen');
  release();
  await expect(page).toHaveURL(/\/bewerken/);
  const result = await (await request.get(sharing, { headers })).json();
  expect(result.share.pausedMessage).toBe('Donderdag');
});

test('a lost reply keeps the original pause message unsaved until the server confirms it again', async ({academyPage: page, academyOrigin, request}) => {
  const { url, sharing, update } = await course(request, academyOrigin);
  const stored = async () => (await (await request.get(sharing, { headers })).json()).share.pausedMessage;
  await update({ action: 'update_public', pausedMessage: 'Maandag' });
  await page.goto(url + '#instellingen');
  const pause = page.locator('#xc-paused-message');
  const status = page.locator('#xc-pause-status');
  await expect(pause).toHaveValue('Maandag');
  let release, sent;
  const held = new Promise(resolve => { release = resolve; });
  const posted = new Promise(resolve => { sent = resolve; });
  await page.route(sharing, async route => {
    // The first write reaches the server. Its reply and the next write are both lost.
    if (route.request().postDataJSON().pausedMessage === 'Dinsdag') {
      await route.fetch();
      sent();
      await held;
    }
    await route.abort('internetdisconnected');
  }, { times: 2 });
  await pause.fill('Dinsdag');
  await pause.press('Tab');
  await posted;
  await pause.fill('Maandag');
  await page.locator('#xc-edit').click();
  release();
  await expect(status.getByRole('button')).toBeVisible();
  expect(await stored()).toBe('Dinsdag');
  await expect(page).toHaveURL(url + '#instellingen');
  expect(await warnsOnLeave(page)).toBe(true);
  await status.getByRole('button').press('Enter');
  await expect(status).toHaveText('Opgeslagen');
  expect(await stored()).toBe('Maandag');
  expect(await warnsOnLeave(page)).toBe(false);
});

test('restoring the failed text while typing still saves it on blur', async ({academyPage: page, academyOrigin, request}) => {
  const { url, sharing } = await course(request, academyOrigin);
  await page.goto(url + '#instellingen');
  const pause = page.locator('#xc-paused-message');
  const status = page.locator('#xc-pause-status');
  await expect(pause).toBeEnabled();
  await page.route(sharing, route => route.abort('internetdisconnected'), { times: 1 });
  await pause.fill('Woensdag');
  await pause.press('Tab');
  await expect(status.getByRole('button')).toBeVisible();
  expect(await warnsOnLeave(page)).toBe(true);
  await pause.press('End');
  await pause.press('x');
  await pause.press('Backspace');
  await pause.press('Tab');
  await expect(status).toHaveText('Opgeslagen');
  expect(await warnsOnLeave(page)).toBe(false);
  await page.reload();
  await expect(pause).toHaveValue('Woensdag');
});

for (const [language, width, height] of [['nl', 1512, 982], ['de', 375, 667]]) {
  test('station links focus their individual translation fields in ' + language, async ({page, academyOrigin, request}) => {
    const { expedition } = await (await request.get(academyOrigin + '/api/academy/starters/wij-teams-live', { headers })).json();
    if (language === 'de') {
      expedition.modules[0].title = {};
      expedition.modules[0].subtitle = { nl: 'Eerste vertaalbare tekst' };
    }
    const { url, modules, update } = await course(request, academyOrigin, { ...expedition, enabledLanguages: ['nl', 'de'] });
    await update({ action: 'add_member', email: translator.email, role: 'translate', targetLanguage: 'de' });
    await signIn(page, academyOrigin, translator);
    await page.context().addCookies([{ name: 'xped-language', value: language, url: academyOrigin }]);
    await page.setViewportSize({ width, height });
    for (const index of [1, 0]) {
      await page.goto(url + '#overzicht');
      const links = page.locator('#xc-stations a');
      await expect(links).toHaveCount(modules.length);
      expect(new Set(await links.evaluateAll(items => items.map(link => link.href))).size).toBe(modules.length);
      await links.nth(index).click();
      const field = language === 'de' && index === 0 ? 'subtitle' : 'title';
      await expect(page.locator('.el-tr-row:has(textarea:focus)')).toHaveAttribute('data-field-key', 'mod.' + modules[index].id + '.' + field);
      await expect(page.locator('.el-tr-row textarea:focus')).toBeInViewport();
    }
  });

  test('the inactive learner link keeps working actions at full contrast in ' + language, async ({academyPage: page, academyOrigin, request}) => {
    const { url } = await course(request, academyOrigin);
    await page.context().addCookies([{ name: 'xped-language', value: language, url: academyOrigin }]);
    await page.setViewportSize({ width, height });
    await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async text => { window.copiedLink = text; } },
    }));
    await page.goto(url + '#delen');
    const link = page.locator('#xc-learner-link');
    await expect(link.locator('.ac-notice')).toBeVisible();
    const row = link.locator('.xc-copy');
    await expect(row).toBeVisible();
    expect(await row.evaluate(node => getComputedStyle(node).opacity)).toBe('1');
    await row.getByRole('link').focus();
    await page.keyboard.press('Tab');
    await expect(row.getByRole('button').first()).toBeFocused();
    await page.keyboard.press('Enter');
    expect(await page.evaluate(() => window.copiedLink)).toBe(await row.getByRole('link').getAttribute('href'));
    await page.keyboard.press('Tab');
    await expect(row.getByRole('button', { name: 'QR' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog', { name: /QR/i })).toBeVisible();
  });
}
