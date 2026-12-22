const { test, expect, signIn } = require('./helpers/academy-service');
const Model = require('../static/js/elearning-model');

const headers = { Authorization: 'Bearer academy-preview-token' };
const term = { id: 'gls_pace', nl: 'Tempo', de: 'Geschwindigkeit', en: 'Pace' };
const glossary = '#el-tr-glossary';
const row = '[data-field-key="startPage.title"]';
const button = (parent, name) => parent.getByRole('button', { name, exact: true });

async function course(request, origin, { terms = [term], source = 'nl', empty = false } = {}) {
  const draft = Model.createExpeditionPreset('blank', 'Taal', source, { academy: true });
  draft.enabledLanguages = ['nl', 'de'];
  draft.startPage.title = { nl: 'Kies je tempo', de: empty ? '' : 'Wählen Sie Ihre Geschwindigkeit' };
  draft.startPage.subtitle = { nl: 'Tempowisseling', de: 'Tempowechsel' };
  draft.glossary = terms;
  const api = origin + '/api/elearning/expeditions';
  const made = await request.post(api, { headers, data: draft });
  expect(made.status()).toBe(201);
  const { id } = (await made.json()).expedition;
  const endpoint = api + '/' + id;
  return {
    url: origin + '/expedities/' + id + '/bewerken?modus=vertalen&taal=' + (source === 'nl' ? 'de' : 'nl'),
    endpoint,
    read: async () => (await (await request.get(endpoint, { headers })).json()).expedition,
    share: async data => (await request.post(endpoint + '/sharing', { headers, data })).json(),
  };
}

async function open(page) {
  const section = page.locator(glossary);
  await section.locator('summary').click();
  await expect(section.locator('#el-tr-glossary-body')).toBeVisible();
  // Let the disclosure reach its final height before scrolling a long list in WebKit.
  await section.evaluate(node => Promise.all(node.getAnimations().map(animation => animation.finished.catch(() => {}))));
  return section;
}

test('a phone keeps both term fields and Save above the keyboard and browser bar', async ({ academyPage: page, academyOrigin, request }) => {
  const { url, read } = await course(request, academyOrigin);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(url);
  const section = await open(page);
  await button(section, 'Begrip toevoegen').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Nederlands').fill('Beweegpauze');
  await dialog.getByLabel('Duits').fill('Bewegungspause');
  const save = button(dialog, 'Opslaan');
  // Mobile Safari keeps the layout viewport tall. With the keyboard open, 369 px
  // remained visible in the simulator, including the floating browser controls.
  await expect.poll(async () => {
    const box = await save.boundingBox();
    return box.y + box.height;
  }).toBeLessThanOrEqual(369 - 44);
  await save.click();
  await expect(dialog).toBeHidden();
  expect((await read()).glossary).toContainEqual(expect.objectContaining({ nl: 'Beweegpauze', de: 'Bewegungspause' }));
});

test.describe('short touch screens', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 667, height: 320 } });

  test('the action bar leaves both glossary inputs visible on rotation and resize', async ({ academyPage: page, academyOrigin, request }) => {
    const { url, read } = await course(request, academyOrigin);
    await page.goto(url);
    const section = await open(page);
    await button(section, 'Begrip toevoegen').tap();
    const dialog = page.getByRole('dialog');
    const first = dialog.getByLabel('Nederlands');
    const second = dialog.getByLabel('Duits');
    const save = button(dialog, 'Opslaan');
    await first.fill('Pauze');
    const fits = async () => {
      const [a, b, action] = await Promise.all([first, second, save].map(input => input.boundingBox()));
      return a && b && action && Math.min(a.y, b.y) >= 0
        && Math.max(a.y + a.height, b.y + b.height) < action.y
        && action.y + action.height <= page.viewportSize().height;
    };
    await expect.poll(fits).toBe(true);
    await second.tap();
    await second.fill('Geschwindigkeit');
    await page.setViewportSize({ width: 375, height: 369 });
    await first.fill('Tempo');
    await save.tap();
    await expect(dialog.getByRole('alert')).toBeInViewport({ ratio: 1 });
    await first.fill('Pauze');
    await second.fill('Pause');
    await page.setViewportSize({ width: 375, height: 300 });
    await expect.poll(fits).toBe(true);
    await expect(second).toBeFocused();
    await save.tap();
    await expect(dialog).toBeHidden();
    expect((await read()).glossary).toContainEqual(expect.objectContaining({ nl: 'Pauze', de: 'Pause' }));
  });
});

test('terms are agreed for one course, searchable in both languages and absent from participant data', async ({ academyPage: page, academyOrigin, request }) => {
  const { url, read, share } = await course(request, academyOrigin);
  await page.goto(url);
  const section = await open(page);
  await button(section, 'Begrip toevoegen').click();
  const dialog = page.getByRole('dialog');
  const nl = dialog.getByLabel('Nederlands');
  const de = dialog.getByLabel('Duits');
  await nl.fill('tempo ');
  await de.fill('Geschwindigkeit');
  await button(dialog, 'Opslaan').click();
  await expect(dialog.getByRole('alert')).toContainText('al');
  await nl.fill('Stap');
  await de.fill('Schritt');
  await button(dialog, 'Opslaan').click();
  await expect(dialog).toBeHidden();
  await expect(section.locator('summary')).toContainText('2 begrippen');
  await section.getByRole('searchbox').fill('SchRi');
  await expect(section.getByText('Stap', { exact: true })).toBeVisible();
  await expect(section.getByText('Tempo', { exact: true })).toBeHidden();
  await section.getByRole('searchbox').fill('tempo');
  await button(section, 'Tempo bewerken').click();
  await de.fill('Tempo');
  await button(dialog, 'Opslaan').click();
  await expect(dialog).toBeHidden();
  expect((await read()).glossary).toEqual([{ ...term, de: 'Tempo' }, expect.objectContaining({ nl: 'Stap', de: 'Schritt' })]);
  await page.reload();
  await open(page);
  await button(section, 'Stap verwijderen').click();
  await dialog.press('Escape');
  await expect(button(section, 'Stap verwijderen')).toBeFocused();
  await button(section, 'Stap verwijderen').click();
  await button(dialog, 'Verwijderen').click();
  await expect(button(section, 'Stap verwijderen')).toHaveCount(0);
  expect((await read()).glossary).toEqual([{ ...term, de: 'Tempo' }]);
  const { share: link } = await share({ action: 'update_public', enabled: true });
  const result = await request.get(academyOrigin + '/api/elearning/public/' + link.token);
  expect(result.ok()).toBe(true);
  expect((await result.json()).expedition).not.toHaveProperty('glossary');
});

test('a filtered field remains active until a mouse click inserts the agreed term', async ({ academyPage: page, academyOrigin, request }) => {
  const { url, read } = await course(request, academyOrigin, { empty: true });
  await page.goto(url + '&filter=untranslated');
  const title = page.locator(row);
  const field = title.locator('textarea');
  await field.fill('Ihre ');
  // WebKit can blur a field on mouse-down before the button receives the click.
  await button(title, 'Geschwindigkeit invoegen').click({ delay: 100 });
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('Ihre Geschwindigkeit');
  await expect.poll(async () => (await read()).startPage.title.de).toBe('Ihre Geschwindigkeit');
});

test('a translator inserts a matching term at the selection and cannot change the course glossary', async ({ page, academyOrigin, request }) => {
  const { share, read } = await course(request, academyOrigin, { source: 'de' });
  const { grant } = await share({ action: 'create_grant', targetLanguage: 'nl' });
  await page.setViewportSize({ width: 375, height: 667 });
  await page.context().addCookies([{ name: 'xped-language', value: 'de', url: academyOrigin }]);
  await page.route('**/*', route => new URL(route.request().url()).origin === academyOrigin ? route.continue() : route.abort());
  await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: async text => { window.copied = text; } },
  }));
  await page.goto(academyOrigin + grant.urlPath);
  const section = await open(page);
  await button(section, 'Tempo kopieren').click();
  expect(await page.evaluate(() => window.copied)).toBe('Tempo');
  await expect(section.getByRole('button')).toHaveCount(1);
  const title = page.locator(row);
  const field = title.locator('textarea');
  await field.fill('Kies je ritme!');
  await field.evaluate(input => input.setSelectionRange(8, 13));
  await button(title, 'Tempo einfügen').click();
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('Kies je Tempo!');
  await expect.poll(async () => (await read()).startPage.title.nl).toBe('Kies je Tempo!');
  expect((await read()).glossary).toEqual([term]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('deleting the last term keeps examples separate, including after reload', async ({ academyPage: page, academyOrigin, request }) => {
  const { url, read } = await course(request, academyOrigin);
  await page.goto(url);
  const section = await open(page);
  await expect(button(page.locator(row), 'Geschwindigkeit invoegen')).toBeVisible();
  await expect(button(page.locator('[data-field-key="startPage.subtitle"]'), 'Geschwindigkeit invoegen')).toHaveCount(0);
  await button(section, 'Tempo verwijderen').click();
  await button(page.getByRole('dialog'), 'Verwijderen').click();
  await expect(section.locator('summary')).toHaveText('Begrippenlijst');
  await expect(section.getByRole('heading', { name: 'Nog geen begrippen' })).toBeVisible();
  await page.reload();
  await open(page);
  expect((await read()).glossary).toEqual([]);
  await expect(button(page.locator(row), 'Geschwindigkeit invoegen')).toHaveCount(0);
  await expect(section.getByText('Belasting', { exact: true })).toBeHidden();
  await expect(section.getByRole('searchbox')).toBeHidden();
  await button(section, 'Bekijk 5 voorbeelden').click();
  await expect(section.getByText('Belasting', { exact: true })).toBeVisible();
  await button(section, 'Alle voorbeelden overnemen').click();
  await expect(section.locator('summary')).toContainText('5 begrippen');
  expect((await read()).glossary).toEqual(Model.DEFAULT_GLOSSARY);
});

test('saving an agreement preserves new translations and keeps a failed draft for retry', async ({ academyPage: page, academyOrigin, request }) => {
  const { url, read, endpoint } = await course(request, academyOrigin);
  await page.goto(url);
  const section = await open(page);
  const target = page.locator(row + ' textarea');
  await target.fill('Neue Überschrift');
  await button(section, 'Tempo bewerken').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Duits').fill('Takt');
  let failed = false;
  await page.route(endpoint, async route => {
    if (failed || route.request().method() !== 'PUT') return route.continue();
    failed = true;
    await route.fulfill({ status: 503, json: { error: 'Offline' } });
  });
  await button(dialog, 'Opslaan').click();
  await expect(dialog.getByRole('alert')).toBeVisible();
  await expect(dialog.getByLabel('Duits')).toHaveValue('Takt');
  expect((await read()).glossary).toEqual([term]);
  expect((await request.post(endpoint + '/translations', {
    headers, data: { targetLanguage: 'de', textUpdates: { 'startPage.subtitle': 'Neue Zeile' },
      originals: { text: { 'startPage.subtitle': { source: 'Tempowisseling', target: 'Tempowechsel' } } } },
  })).status()).toBe(200);
  await button(dialog, 'Opslaan').click();
  await expect(dialog).toBeHidden();
  const updated = await read();
  expect(updated.startPage.title.de).toBe('Neue Überschrift');
  expect(updated.startPage.subtitle.de).toBe('Neue Zeile');
  expect(updated.glossary).toEqual([{ ...term, de: 'Takt' }]);
  await expect(button(page.locator(row), 'Takt invoegen')).toBeVisible();
});

test('a course editor can manage a full list without exceeding its limit', async ({ page, academyOrigin, request }) => {
  const editor = { uid: 'preview-editor', email: 'editor@example.test', token: 'academy-preview-editor' };
  const terms = Array.from({ length: 30 }, (_, i) => ({ id: 'gls_term' + i, nl: 'Stap ' + i, de: 'Schritt ' + i }));
  const { url, share, read } = await course(request, academyOrigin, { terms });
  await share({ action: 'add_member', email: editor.email, role: 'edit' });
  await signIn(page, academyOrigin, editor);
  await page.goto(url);
  const section = await open(page);
  await expect(button(section, 'Begrip toevoegen')).toBeDisabled();
  const last = button(section, 'Stap 29 verwijderen');
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport();
  await last.click();
  await button(page.getByRole('dialog'), 'Verwijderen').click();
  await expect(button(section, 'Begrip toevoegen')).toBeEnabled();
  expect((await read()).glossary).toHaveLength(29);
});

test('a stale glossary dialog never overwrites an agreement saved by another editor', async ({ academyPage: page, academyOrigin, request }) => {
  const { url, read, share, endpoint } = await course(request, academyOrigin);
  await share({ action: 'add_member', email: 'editor@example.test', role: 'edit' });
  await page.goto(url);
  const section = await open(page);
  await button(section, 'Tempo bewerken').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Duits').fill('Takt');
  const colleague = { Authorization: 'Bearer academy-preview-editor', 'X-Elearning-Session': 'ses_terms_colleague' };
  const lease = async data => (await request.post(endpoint + '/lease', { headers: colleague, data })).json();
  const { lease_token } = await lease({ action: 'acquire', takeover: true });
  // The dialog stays open when the handoff is already visible in the editor.
  await expect(page.locator('#el-mode-edit')).toHaveAttribute('data-read-only', '');
  const current = await read();
  const glossary = [{ ...term, de: 'Rhythmus' }];
  const saved = await request.put(endpoint, { headers: colleague, data: { ...current, glossary, lease_token, base_revision: current.revision } });
  expect(saved.ok()).toBe(true);
  await lease({ action: 'release', lease_token });
  await button(dialog, 'Opslaan').click();
  await expect(dialog.getByRole('alert')).toContainText('gewijzigd');
  await expect(dialog.getByLabel('Duits')).toHaveValue('Takt');
  await dialog.press('Escape');
  await expect(section.getByText('Rhythmus', { exact: true })).toBeVisible();
  const updated = await read();
  expect(updated.glossary).toEqual(glossary);
  expect(updated.editor).toBeNull();
});

test('undoing a previous course edit leaves a later glossary agreement intact', async ({ academyPage: page, academyOrigin, request }) => {
  const { url, read } = await course(request, academyOrigin);
  const edit = url.split('?')[0];
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(edit);
  const title = page.locator('#el-exp-title');
  await expect(title).toBeEnabled();
  await title.fill('Nieuwe titel');
  await title.press('Tab');
  await expect.poll(async () => (await read()).title).toBe('Nieuwe titel');
  await page.locator('#el-mode-tab-translate').click();
  const section = await open(page);
  await button(section, 'Tempo bewerken').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Duits').fill('Takt');
  await button(dialog, 'Opslaan').click();
  await expect(dialog).toBeHidden();
  await page.locator('#el-mode-tab-edit').click();
  await page.locator('#el-undo-btn').click();
  await expect.poll(async () => (await read()).title).toBe('Taal');
  expect((await read()).glossary).toEqual([{ ...term, de: 'Takt' }]);
});
