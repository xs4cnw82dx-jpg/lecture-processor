const { test, expect, signIn } = require('./helpers/academy-service');

const endpoint = '/api/academy/private-balances/settings';
const settings = page => page.getByRole('region', { name: 'Privélinks voor de weegschaal' });
const button = (parent, name) => parent.getByRole('button', { name, exact: true });

test('only confirmed changes reach the administrator endpoint and deleting copies keeps the pause', async ({
  academyPage: page, academyOrigin,
}) => {
  const writes = [];
  page.on('request', request => {
    if (request.url() === academyOrigin + endpoint && request.method() === 'POST') writes.push(request.postDataJSON());
  });
  const panel = settings(page);
  const dialog = page.getByRole('dialog');
  const read = page.waitForResponse(academyOrigin + endpoint);
  await page.goto(academyOrigin + '/instellingen');
  const { revision } = await (await read).json();
  await expect(panel).toContainText('Actief');
  await button(panel, 'Pauzeren').click();
  await expect(dialog).toContainText('90 dagen');
  await expect(button(dialog, 'Annuleren')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(button(panel, 'Pauzeren')).toBeFocused();
  expect(writes).toEqual([]);
  await button(panel, 'Pauzeren').click();
  await button(dialog, 'Pauzeren').click();
  await expect(panel).toContainText('Gepauzeerd');
  await expect(button(panel, 'Hervatten')).toBeFocused();
  await page.reload();
  await button(panel, 'Alles verwijderen').click();
  await expect(dialog).toContainText('niet ongedaan maken');
  await expect(dialog).toContainText('alle deelnemers');
  await button(dialog, 'Annuleren').click();
  await expect(button(panel, 'Alles verwijderen')).toBeFocused();
  expect(writes).toHaveLength(1);
  await button(panel, 'Alles verwijderen').click();
  await button(dialog, 'Definitief verwijderen').click();
  await expect(panel).toContainText('privékopieën zijn verwijderd');
  await expect(panel).toContainText('Gepauzeerd');
  await button(panel, 'Hervatten').click();
  await button(dialog, 'Hervatten').click();
  await expect(panel).toContainText('Actief');
  expect(writes).toEqual([
    { action: 'pause', revision, confirm: true },
    { action: 'deleteAll', revision: revision + 1, confirm: true },
    { action: 'resume', revision: revision + 2, confirm: true },
  ]);
});

test('a regular author never sees or requests global link controls', async ({ page, academyOrigin, request }) => {
  const editor = { uid: 'preview-editor', email: 'editor@example.test', token: 'academy-preview-editor' };
  const authorAccess = action => request.post(academyOrigin + '/api/academy/authors', {
    headers: { Authorization: 'Bearer academy-preview-token' }, data: { action, email: editor.email },
  });
  expect((await authorAccess('grant')).ok()).toBeTruthy();
  try {
    await signIn(page, academyOrigin, editor);
    const requests = [];
    page.on('request', req => { if (req.url().includes(endpoint)) requests.push(req.method()); });
    await page.goto(academyOrigin + '/instellingen');
    await page.waitForFunction(() => window.Xped.accountAccess?.studioAdmin === false);
    await expect(page.getByText('Privélinks voor de weegschaal')).toBeHidden();
    expect(requests).toEqual([]);
  } finally {
    // The preview service reuses this editor for other courses on the same worker.
    expect.soft((await authorAccess('revoke')).ok(), 'Revoke the preview editor’s temporary role').toBeTruthy();
  }
});

test('stale confirmation refreshes the state without repeating deletion, and revoked access hides controls', async ({
  academyPage: page, academyOrigin,
}) => {
  let writes = 0;
  await page.route('**' + endpoint, route => {
    if (route.request().method() === 'POST') {
      writes += 1;
      return route.fulfill({ status: writes === 1 ? 409 : 403, json: {} });
    }
    return route.fulfill({ json: { paused: !!writes, revision: writes, deleting: false } });
  });
  await page.goto(academyOrigin + '/instellingen');
  const panel = settings(page);
  await button(panel, 'Alles verwijderen').click();
  await button(page.getByRole('dialog'), 'Definitief verwijderen').click();
  await expect(panel).toContainText('intussen gewijzigd');
  await expect(panel).toContainText('Gepauzeerd');
  expect(writes).toBe(1);
  await button(panel, 'Hervatten').click();
  await button(page.getByRole('dialog'), 'Hervatten').click();
  await expect(page.getByText('Je hebt geen toegang meer tot deze instellingen.')).toBeVisible();
  await expect(panel).toBeHidden();
});

test('pending deletion polls in the foreground and keeps pause available', async ({ academyPage: page, academyOrigin }) => {
  await page.clock.install();
  let reads = 0;
  await page.route('**' + endpoint, route => {
    reads++;
    return route.fulfill({ json: { paused: false, revision: 1, deleting: reads === 1 } });
  });
  await page.goto(academyOrigin + '/instellingen');
  const panel = settings(page);
  await expect(panel).toContainText('privékopieën worden verwijderd');
  await expect(button(panel, 'Alles verwijderen')).toBeDisabled();
  await expect(button(panel, 'Pauzeren')).toBeEnabled();
  const setHidden = hidden => page.evaluate(value => {
    Object.defineProperty(document, 'hidden', { configurable: true, value });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
  await setHidden(true);
  await page.clock.fastForward(30_000);
  await setHidden(false);
  expect(reads).toBe(1);
  await page.clock.fastForward(5_000);
  await expect(panel).toContainText('privékopieën zijn verwijderd');
  await expect(button(panel, 'Alles verwijderen')).toBeEnabled();
  await page.clock.fastForward(30_000);
  expect(reads).toBe(2);
});

test('a failed write offers only a fresh read on a German phone', async ({ academyPage: page, academyOrigin }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.context().addCookies([{ name: 'xped-language', value: 'de', url: academyOrigin }]);
  const methods = [];
  await page.route('**' + endpoint, route => {
    methods.push(route.request().method());
    if (route.request().method() === 'POST') return route.fulfill({ status: 503, json: {} });
    return route.fulfill({ json: { paused: false, revision: 1, deleting: false } });
  });
  await page.goto(academyOrigin + '/instellingen');
  const panel = page.getByRole('region', { name: 'Private Links zur Waage' });
  await button(panel, 'Alle löschen').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('nicht rückgängig machen');
  for (const element of [panel, dialog]) {
    expect(await element.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  }
  await button(dialog, 'Endgültig löschen').click();
  await expect(button(panel, 'Alle löschen')).toBeHidden();
  await button(panel, 'Einstellungen neu laden').click();
  await expect(button(panel, 'Alle löschen')).toBeEnabled();
  expect(methods).toEqual(['GET', 'POST', 'GET']);
});
