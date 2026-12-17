const fs = require('node:fs/promises');
const { test, expect } = require('./helpers/academy-service');
const Model = require('../static/js/elearning-model');

const headers = { Authorization: 'Bearer academy-preview-token' };
const titleField = '[data-field-key="startPage.title"] textarea';
const sun = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1120 500"><circle cx="560" cy="200" r="110" fill="#FFD617"/>'
  + '<text x="560" y="440" text-anchor="middle" font-size="40" fill="#062940">Zon boven zee</text></svg>';

async function course(request, origin, prepare = () => {}) {
  const draft = Model.createExpeditionPreset('blank', 'Bron', 'nl', { academy: true });
  draft.enabledLanguages = ['nl', 'de'];
  draft.startPage.title = { nl: 'Welkom', de: 'Hallo' };
  prepare(draft);
  const api = origin + '/api/elearning/expeditions';
  const made = await request.post(api, { headers, data: draft });
  expect(made.status(), await made.text()).toBe(201);
  const { id } = (await made.json()).expedition;
  const url = origin + '/expedities/' + id;
  const endpoint = api + '/' + id;
  return { url, editor: url + '/bewerken', endpoint, read: async () => (await (await request.get(endpoint, { headers })).json()).expedition };
}

async function exportCsv(page) {
  const download = page.waitForEvent('download');
  await page.locator('details.el-tr-transfer summary').click();
  await page.locator('#el-tr-export-csv').click();
  return fs.readFile(await (await download).path(), 'utf8');
}

async function importCsv(page, csv, applied) {
  const imported = page.waitForResponse(response => response.url().includes('/translations/import'));
  await page.locator('#el-tr-import-csv-input').setInputFiles({ name: 'vertalingen.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  expect((await (await imported).json()).appliedCount).toBe(applied);
  await expect(page.locator('#el-mode-translate')).not.toHaveAttribute('inert', '');
}

test('CSV export waits for a slow translation save and includes the latest text', async ({ academyPage: page, academyOrigin, request }) => {
  const { editor, endpoint } = await course(request, academyOrigin);
  await page.goto(editor + '?modus=vertalen&taal=de&filter=alle');
  let release;
  const held = new Promise(resolve => { release = resolve; });
  await page.route(endpoint + '/translations', async route => { await held; await route.continue(); });
  const first = page.waitForRequest(req => req.url().startsWith(endpoint + '/translations'));
  await page.locator(titleField).fill('Neue Übersetzung');
  const csv = exportCsv(page);
  const method = (await first).method();
  release();
  expect(await csv).toContain('Neue Übersetzung');
  expect(method).toBe('POST');
});

for (const timing of ['pending', 'in progress']) {
  test('CSV export stops when a save fails while ' + timing, async ({ academyPage: page, academyOrigin, request }) => {
    const { editor, endpoint } = await course(request, academyOrigin);
    await page.goto(editor + '?modus=vertalen&taal=de&filter=alle');
    let release;
    const held = new Promise(resolve => { release = resolve; });
    await page.route(endpoint + '/translations', async route => {
      await held;
      await route.fulfill({ status: 503, json: { error: 'Offline' } });
    }, { times: 1 });
    const exports = [];
    page.on('request', req => { if (req.url().includes('/translations/export.csv')) exports.push(req); });
    const saving = page.waitForRequest(endpoint + '/translations');
    await page.locator(titleField).fill('Neue Übersetzung');
    if (timing === 'in progress') await saving;
    await page.locator('details.el-tr-transfer summary').click();
    await page.locator('#el-tr-export-csv').click();
    await saving;
    release();
    await expect(page.locator('#el-tr-autosave')).toHaveText('Niet-opgeslagen vertaling');
    await page.locator('#el-tr-save-btn').click();
    await expect(page.locator('#el-tr-autosave')).toHaveText('Opgeslagen');
    expect(exports).toHaveLength(0);
  });
}

test('the title waits for the editing turn before a rename and translation export', async ({ academyPage: page, academyOrigin, request }) => {
  const { editor, endpoint, read } = await course(request, academyOrigin);
  let release;
  const held = new Promise(resolve => { release = resolve; });
  await page.route(endpoint + '/lease', async route => { await held; await route.continue(); }, { times: 1 });
  const loading = page.waitForRequest(endpoint + '/lease');
  const title = page.locator('#el-exp-title');
  await page.goto(editor);
  await loading;
  try {
    await expect(title).toBeDisabled();
  } finally {
    release();
  }
  await expect(title).toHaveValue('Bron');
  await title.fill('Hernoemd');
  await page.locator('#el-mode-tab-translate').click();
  await exportCsv(page);
  expect((await read()).title).toBe('Hernoemd');
});

for (const change of ['unchanged', 'translated', 'edited elsewhere']) {
  test('CSV import protects the right undo history when the file is ' + change, async ({ academyPage: page, academyOrigin, request }) => {
    const { editor, endpoint } = await course(request, academyOrigin);
    await page.goto(editor);
    await page.locator('#el-exp-title').fill('Hernoemd');
    await page.locator('#el-mode-tab-translate').click();
    let csv = await exportCsv(page);
    if (change === 'translated') csv = csv.replace('Hallo', 'Guten Tag');
    if (change === 'edited elsewhere') {
      const result = await request.post(endpoint + '/translations', { headers, data: {
        targetLanguage: 'de', textUpdates: { 'startPage.title': 'Andere versie' },
        originals: { text: { 'startPage.title': { source: 'Welkom', target: 'Hallo' } } },
      } });
      expect(result.ok(), await result.text()).toBeTruthy();
    }
    await importCsv(page, csv, change === 'translated' ? 1 : 0);
    await page.locator('#el-mode-tab-edit').click();
    const undo = page.locator('#el-undo-btn');
    if (change === 'edited elsewhere') {
      await expect(undo).toBeDisabled();
      return;
    }
    await expect(undo).toBeEnabled();
    await undo.click();
    await expect(page.locator('#el-exp-title')).toHaveValue('Bron');
    await page.locator('#el-mode-tab-translate').click();
    await expect(page.locator(titleField)).toHaveValue(change === 'translated' ? 'Guten Tag' : 'Hallo');
  });
}

test('clearing a field in a reversed CSV survives undo of an unrelated rename', async ({ academyPage: page, academyOrigin, request }) => {
  const { editor, read } = await course(request, academyOrigin, draft => {
    draft.startPage.subtitle = { nl: 'Ondertitel', de: '' };
  });
  await page.goto(editor);
  await page.locator('#el-exp-title').fill('Hernoemd');
  await page.locator('#el-mode-tab-translate').click();
  await page.locator('#el-tr-swap').click();
  const csv = await exportCsv(page);
  expect(csv).toContain('target_nl');
  expect(csv).toContain('Hallo');
  await importCsv(page, csv.replace(/,Ondertitel,translated,/, ',,translated,'), 1);
  expect((await read()).startPage.subtitle.nl).toBe('');
  await page.locator('#el-mode-tab-edit').click();
  await page.locator('#el-undo-btn').click();
  await expect(page.locator('#el-exp-title')).toHaveValue('Bron');
  await page.locator('#el-mode-tab-translate').click();
  await expect.poll(async () => (await read()).title).toBe('Bron');
  expect((await read()).startPage.subtitle.nl).toBe('');
});

function withDrawing(draft) {
  const block = Model.createBlock('custom_visual');
  Object.assign(block.data, { preset: 'custom-svg', svgMarkup: sun, alt: { nl: 'Zon', de: 'Sonne' } });
  draft.modules[0].steps[0].blocks = [block];
}

test('switching the default language keeps both drawings through CSV import, Undo and Redo', async ({ academyPage: page, academyOrigin, request }) => {
  const { editor, read } = await course(request, academyOrigin, draft => {
    withDrawing(draft);
    const data = draft.modules[0].steps[0].blocks[0].data;
    data.drawingOverrides = { de: { svgMarkup: sun.replace('Zon boven zee', 'Sonne über dem Meer') } };
  });
  async function expectDrawings(title, language) {
    await expect.poll(async () => {
      const saved = await read();
      const data = saved.modules[0].steps[0].blocks[0].data;
      return {
        title: saved.title, language: saved.defaultLanguage,
        nl: Model.drawingFor(data, 'nl').svgMarkup,
        de: Model.drawingFor(data, 'de').svgMarkup,
      };
    }).toEqual({ title, language, nl: expect.stringContaining('Zon boven zee'), de: expect.stringContaining('Sonne über dem Meer') });
  }
  await page.goto(editor);
  await page.locator('#el-inspector').getByRole('tab', { name: 'Talen', exact: true }).click();
  await page.getByRole('button', { name: 'Standaardtaal bij ontbrekende vertaling' }).click();
  await page.getByRole('option', { name: 'Deutsch (DE)' }).click();
  await page.locator('#el-mode-tab-translate').click();
  // The target follows the new course language automatically.
  await expect(page.locator('#el-tr-target-host')).toHaveText('Nederlands');
  await expect(page.locator(titleField)).toHaveValue('Welkom');
  await importCsv(page, await exportCsv(page), 0);
  await expectDrawings('Bron', 'de');
  await page.locator('#el-mode-tab-edit').click();
  await page.locator('#el-exp-title').fill('Hernoemd');
  await expectDrawings('Hernoemd', 'de');
  await page.locator('#el-undo-btn').click();
  await expectDrawings('Bron', 'de');
  await page.locator('#el-undo-btn').click();
  await expectDrawings('Bron', 'nl');
  await page.locator('#el-redo-btn').click();
  await expectDrawings('Bron', 'de');
  await page.locator('#el-redo-btn').click();
  await expectDrawings('Hernoemd', 'de');
});

async function drawingHistory(page, academyOrigin, request, transfer) {
  const { editor, read } = await course(request, academyOrigin, draft => {
    withDrawing(draft);
    if (transfer === 'changed CSV') draft.modules[0].steps[0].blocks[0].data.svgMarkupMobile = sun.replace('1120 500', '720 900');
  });
  const drawing = async () => (await read()).modules[0].steps[0].blocks[0].data.drawingOverrides?.de?.svgMarkup;
  await page.goto(editor);
  // Only edits made with the same source drawing can take the new translation with them.
  await page.locator('.el-step-row').first().click();
  await page.locator('.el-drawing-tools').getByRole('button', { name: 'Kleuren en teksten' }).click();
  const source = page.getByRole('dialog', { name: 'Kleuren en teksten' });
  await source.locator('.xd-texts summary').click();
  await source.getByLabel('Tekst 1').fill('Zon boven het meer');
  await source.getByLabel('Tekst 1').press('Tab');
  await source.getByRole('button', { name: 'Op de dia zetten' }).click();
  // The dialog stays open until both destinations confirm the artwork. The title
  // behind the modal cannot receive input before that confirmation.
  await expect(source).toBeHidden();
  await page.locator('#el-exp-title').fill('Hernoemd');
  await expect(page.locator('#el-exp-title')).toHaveValue('Hernoemd');
  await page.locator('#el-mode-tab-translate').click();
  if (transfer !== 'without import') {
    const csv = await exportCsv(page);
    if (transfer === 'changed CSV') await importCsv(page, csv.replace('Hallo', 'Guten Tag'), 1);
    else await importCsv(page, csv, 0);
  }
  const item = page.locator('.el-tr-drawing');
  await item.getByRole('button', { name: 'Duitse versie maken' }).click();
  const dialog = page.getByRole('dialog', { name: 'Duitse versie maken' });
  await expect(dialog.getByLabel('Tekst 1')).toHaveValue('Zon boven het meer');
  await dialog.getByLabel('Tekst 1').fill('Sonne über dem See');
  await dialog.getByLabel('Tekst 1').press('Tab');
  await dialog.getByRole('button', { name: 'Op de dia zetten' }).click();
  await expect.poll(drawing).toContain('Sonne über dem See');
  await page.locator('#el-mode-tab-edit').click();
  await expect(page.locator('#el-undo-btn')).toBeEnabled();
  await page.locator('#el-undo-btn').click();
  await expect.poll(async () => (await read()).title).toBe('Bron');
  const restored = await read();
  expect(restored.startPage.title.de).toBe(transfer === 'changed CSV' ? 'Guten Tag' : 'Hallo');
  const version = restored.modules[0].steps[0].blocks[0].data.drawingOverrides.de;
  expect(version.svgMarkup).toContain('Sonne über dem See');
  if (transfer === 'changed CSV') expect(version.svgMarkupMobile).toContain('720 900');
  await expect(page.locator('#el-undo-btn')).toBeDisabled();

  await page.locator('#el-mode-tab-translate').click();
  await item.getByRole('button', { name: 'Tekening uit de brontaal gebruiken' }).click();
  await expect.poll(drawing).toBeUndefined();
  await page.locator('#el-mode-tab-edit').click();
  await page.locator('#el-redo-btn').click();
  await expect.poll(async () => (await read()).title).toBe('Hernoemd');
  await page.reload();
  await page.locator('#el-mode-tab-translate').click();
  await expect(item).toHaveAttribute('data-state', 'missing');
  expect(await drawing()).toBeUndefined();
}

for (const transfer of ['without import', 'unchanged CSV', 'changed CSV']) {
  test('renaming, translating and removing a drawing respect the undo history, ' + transfer, async ({ academyPage, academyOrigin, request }) => {
    await drawingHistory(academyPage, academyOrigin, request, transfer);
  });
}

test('the last untranslated drawing stays actionable after the last text is translated', async ({ academyPage: page, academyOrigin, request }) => {
  const { editor } = await course(request, academyOrigin, draft => {
    withDrawing(draft);
    for (const row of Model.extractTranslationRows(draft, 'nl', 'de')) row.locObj.de = 'DE ' + row.source;
  });
  let release;
  const held = new Promise(resolve => { release = resolve; });
  await page.route('**/api/academy/drawing-versions**', async route => { await held; await route.continue(); });
  await page.goto(editor + '?modus=vertalen&taal=de&filter=alle');
  await page.locator('#el-tr-filter-host .el-dd-trigger').click();
  await page.getByRole('option', { name: 'Nog te vertalen' }).click();
  await expect(page.locator('.el-tr-row')).toHaveCount(0);
  await expect(page.locator('.el-tr-drawing[data-state="checking"]')).toBeVisible();
  await expect(page.locator('.el-tr-complete')).toHaveCount(0);
  release();
  const missing = page.locator('.el-tr-drawing[data-state="missing"]');
  await expect(missing).toBeVisible();
  await expect(page.locator('.el-tr-complete')).toHaveCount(0);
  await page.locator('#el-tr-next-missing').click();
  await expect(missing.getByRole('button').first()).toBeFocused();
});

for (const entry of ['course', 'index']) {
  test('the general translation link from the ' + entry + ' exposes missing text', async ({ academyPage: page, academyOrigin, request }) => {
    const { url, editor } = await course(request, academyOrigin, draft => { draft.startPage.title.de = ''; });
    await page.goto(entry === 'course' ? url + '#vertalingen' : academyOrigin + '/vertalingen');
    const link = entry === 'course' ? page.locator('#xc-translate')
      : page.locator('a.btn[href*="' + editor.replace(academyOrigin, '') + '?modus=vertalen&taal=de"]');
    await link.click();
    await expect(page.locator(titleField)).toBeVisible();
    await expect(page.locator(titleField)).toHaveValue('');
    await page.goto(editor + '?modus=vertalen&taal=de&filter=controleren');
    await expect(page.locator(titleField)).toHaveValue('');
    await expect(page.locator('.el-tr-complete')).toBeHidden();
  });
}

test('the Dutch draft of a German course opens and exports in the requested direction', async ({ academyPage: page, academyOrigin, request }) => {
  const { editor, read } = await course(request, academyOrigin, draft => {
    draft.defaultLanguage = 'de';
    draft.enabledLanguages = ['de'];
    draft.startPage.title.nl = '';
  });
  await page.goto(editor + '?modus=vertalen&taal=nl&filter=alle');
  await expect(page.locator(titleField)).toHaveValue('');
  const csv = await exportCsv(page);
  expect(csv.split('\n')[0]).toContain('target_nl');
  expect((await read()).enabledLanguages).toEqual(['de']);
});

for (const lang of ['nl', 'de']) {
  test('video translation labels follow the ' + lang + ' interface', async ({ academyPage: page, academyOrigin, request }) => {
    await page.context().addCookies([{ name: 'xped-language', value: lang, url: academyOrigin }]);
    const { editor } = await course(request, academyOrigin, draft => {
      const video = Model.createBlock('video');
      video.data.url = 'https://youtu.be/aaaaaaaaaaa';
      draft.modules[0].steps[0].blocks = [video];
    });
    await page.goto(editor + '?modus=vertalen&taal=de&filter=alle');
    const card = page.locator('.el-tr-media-card');
    await expect(card.locator('strong')).toHaveText(lang === 'nl' ? 'Video’s en media (DE)' : 'Videos und Medien (DE)');
    await expect(card.locator('label')).toContainText(lang === 'nl' ? 'Station 1 · Stap 1 · Videolink' : 'Station 1 · Schritt 1 · Videolink');
    await expect(card.locator('p')).toContainText(lang === 'nl' ? 'ondertiteling in het Duits.' : 'Untertiteln auf Deutsch ein.');
  });

  test('the archived English notice fits on narrow phones in ' + lang, async ({ academyPage: page, academyOrigin, request }) => {
    await page.context().addCookies([{ name: 'xped-language', value: lang, url: academyOrigin }]);
    const { editor } = await course(request, academyOrigin, draft => {
      draft.enabledLanguages.push('en');
      draft.startPage.title.en = 'Welcome';
    });
    await page.goto(editor + '?modus=vertalen&taal=de&filter=alle');
    const notice = page.locator('#academy-legacy-language');
    await expect(notice).toBeVisible();
    for (const [width, height] of [[360, 800], [375, 667], [390, 844], [430, 932]]) {
      await page.setViewportSize({ width, height });
      // WebKit can deliver the resize event one frame after Playwright changes the viewport.
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      const box = await notice.boundingBox();
      await expect(page.locator('#el-tr-autosave')).toBeHidden();
      const progress = await page.locator('#el-tr-progress').boundingBox();
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      expect(box.y).toBeGreaterThanOrEqual(progress.y + progress.height);
    }
  });
}
