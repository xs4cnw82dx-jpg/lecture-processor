const { test, expect } = require('./helpers/academy-service');
const Model = require('../static/js/elearning-model');

const headers = { Authorization: 'Bearer academy-preview-token' };

async function openTranslation(page, origin, request, language) {
  await page.context().addCookies([{ name: 'xped-language', value: language, url: origin }]);
  const draft = Model.createExpeditionPreset('blank', 'Taalcursus', 'nl', { academy: true });
  draft.enabledLanguages = ['nl', 'de'];
  draft.startPage.title = { nl: 'Welkom', de: 'Hallo' };
  draft.startPage.subtitle = { nl: 'Lees verder', de: 'Untertitel' };
  const created = await request.post(origin + '/api/elearning/expeditions', { headers, data: draft });
  expect(created.status()).toBe(201);
  const course = origin + '/api/elearning/expeditions/' + (await created.json()).expedition.id;
  const grant = await request.post(course + '/sharing', { headers, data: { action: 'create_grant', targetLanguage: 'de' } });
  await page.goto(origin + (await grant.json()).grant.urlPath);
  await expect(page.locator('[data-field-key="startPage.title"] textarea')).toHaveValue('Hallo');
  return course;
}

async function makeSheet(request, course, currentTitle, encodedTitle) {
  const download = await request.get(course + '/translations/export.csv?source=nl&target=de', { headers });
  expect(download.ok()).toBe(true);
  const rows = (await download.text()).replace(/^\uFEFF/, '').split(/\r?\n/);
  const cells = rows.find(row => row.startsWith('startPage.title,')).split(',');
  const targetColumn = rows[0].split(',').indexOf('target_de');
  expect(cells[targetColumn]).toBe(currentTitle);
  // Keep the genuine export's version columns. Use ASCII location text in both historical encodings.
  cells[1] = 'Start';
  return Buffer.concat([
    Buffer.from(rows[0] + '\r\n' + cells.slice(0, targetColumn).join(',') + ','),
    encodedTitle,
    Buffer.from(',' + cells.slice(targetColumn + 1).join(',') + '\r\n')
  ]);
}

async function chooseFile(page, buffer) {
  const menu = page.locator('details.el-tr-transfer');
  await menu.locator('summary').click();
  const choosing = page.waitForEvent('filechooser');
  await page.locator('#el-tr-import-csv-btn').click();
  await (await choosing).setFiles({ name: 'vertalingen.csv', mimeType: 'text/csv', buffer });
}

function isImport(request) {
  return request.method() === 'POST' && new URL(request.url()).pathname.endsWith('/translations/import');
}

for (const sample of [
  { width: 1280, language: 'nl', theme: 'light', encoding: 'macintosh', bytes: [0x9f, 0xa7], word: 'Grüße' },
  { width: 375, language: 'de', theme: 'dark', encoding: 'windows-1252', bytes: [0xfc, 0xdf], word: 'Grüße' }
]) {
  test('compares, cancels and imports real Excel text in ' + sample.encoding, async ({ academyPage: page, academyOrigin, request }, testInfo) => {
    await page.emulateMedia({ colorScheme: sample.theme });
    await page.setViewportSize({ width: sample.width, height: 900 });
    const course = await openTranslation(page, academyOrigin, request, sample.language);
    const imports = [];
    page.on('request', req => { if (isImport(req)) imports.push(req); });
    const subtitle = page.locator('[data-field-key="startPage.subtitle"] textarea');
    await subtitle.fill('Neuer Untertitel');
    const lead = 'In der letzten Zeile des Briefes steht: Herzliche ';
    const sheet = await makeSheet(request, course, 'Hallo', Buffer.concat([Buffer.from(lead + 'Gr'), Buffer.from(sample.bytes), Buffer.from('e')]));
    await chooseFile(page, sheet);
    const dialog = page.getByRole('dialog', { name: sample.language === 'de' ? 'Welcher Text ist richtig?' : 'Welke tekst klopt?' });
    await expect(dialog).toBeVisible();
    const mac = dialog.getByRole('radio', { name: /MacRoman/ });
    const windows = dialog.getByRole('radio', { name: /Windows-1252/ });
    await expect(mac).not.toBeChecked();
    await expect(windows).not.toBeChecked();
    const wanted = sample.encoding === 'macintosh' ? mac : windows;
    await expect(wanted).toHaveAccessibleDescription(/Herzliche Grüße/);
    await expect(sample.encoding === 'macintosh' ? windows : mac).not.toHaveAccessibleDescription(/Herzliche Grüße/);
    const submit = dialog.getByRole('button', { name: sample.language === 'de' ? 'Importieren' : 'Importeren', exact: true });
    await expect(submit).toBeDisabled();
    const screenshot = testInfo.outputPath('encoding-' + sample.language + '-' + sample.width + '.png');
    await page.screenshot({ path: screenshot, animations: 'disabled' });
    await testInfo.attach('encoding choice', { path: screenshot, contentType: 'image/png' });
    if (sample.language === 'de') await page.keyboard.press('Escape');
    else await dialog.getByRole('button', { name: 'Annuleren' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.locator('details.el-tr-transfer summary')).toBeFocused();
    await expect(subtitle).toHaveValue('Neuer Untertitel');
    expect(imports).toHaveLength(0);

    await chooseFile(page, sheet);
    await wanted.check();
    const uploading = page.waitForResponse(response => isImport(response.request()));
    await submit.click();
    expect((await uploading).status()).toBe(200);
    expect(imports).toHaveLength(1);
    expect(imports[0].postDataBuffer().toString('latin1')).toContain('name="encoding"\r\n\r\n' + sample.encoding);
    const saved = (await (await request.get(course, { headers })).json()).expedition.startPage;
    expect(saved.title.de).toBe(lead + sample.word);
    expect(saved.title.nl).toBe('Welkom');
    expect(saved.subtitle.de).toBe('Neuer Untertitel');
  });
}

test('marks undefined Windows bytes and requires a deliberate Mac import', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await openTranslation(page, academyOrigin, request, 'nl');
  const sheet = await makeSheet(request, course, 'Hallo', Buffer.from([0x81, 0x72, 0x68, 0x75, 0x73]));
  await chooseFile(page, sheet);
  const dialog = page.getByRole('dialog', { name: 'Welke tekst klopt?' });
  const windows = dialog.getByRole('radio', { name: /Windows-1252/ });
  await expect(windows).toBeDisabled();
  await expect(windows).toHaveAccessibleDescription(/niet lezen/);
  const mac = dialog.getByRole('radio', { name: /MacRoman/ });
  await expect(mac).toHaveAccessibleDescription(/Århus/);
  await expect(mac).not.toBeChecked();
  const submit = dialog.getByRole('button', { name: 'Importeren' });
  await expect(submit).toBeDisabled();
  await mac.check();
  const uploading = page.waitForResponse(response => isImport(response.request()));
  await submit.click();
  expect((await uploading).status()).toBe(200);
  await expect(page.locator('[data-field-key="startPage.title"] textarea')).toHaveValue('Århus');
});

test('imports standard UTF-8 directly and rejects a damaged UTF-8 BOM file', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await openTranslation(page, academyOrigin, request, 'nl');
  const field = page.locator('[data-field-key="startPage.title"] textarea');
  let title = 'Hallo';
  for (const [next, bom] of [['Welkom terug', false], ['Grüße', false], ['Café', true], ['broken', true]]) {
    const value = next === 'broken' ? Buffer.from([0x81]) : Buffer.from(next);
    const sheet = await makeSheet(request, course, title, value);
    const uploading = page.waitForResponse(response => isImport(response.request()));
    await chooseFile(page, bom ? Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), sheet]) : sheet);
    const response = await uploading;
    expect(response.status()).toBe(next === 'broken' ? 400 : 200);
    expect(response.request().postDataBuffer().toString('latin1')).not.toContain('name="encoding"');
    await expect(page.getByRole('dialog', { name: 'Welke tekst klopt?' })).toBeHidden();
    if (next !== 'broken') title = next;
    else await expect(page.getByText('Dit CSV-bestand kan niet worden gelezen.', { exact: false })).toBeVisible();
    await expect(field).toHaveValue(title);
  }
});

test('rejects an oversized file before upload and skips the choice when both readings are identical', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await openTranslation(page, academyOrigin, request, 'nl');
  const imports = [];
  page.on('request', req => { if (isImport(req)) imports.push(req); });
  await chooseFile(page, Buffer.alloc(2 * 1024 * 1024 + 1, 0x41));
  await expect(page.getByText('Dit CSV-bestand is te groot.', { exact: false })).toBeVisible();
  expect(imports).toHaveLength(0);
  const sheet = await makeSheet(request, course, 'Hallo', Buffer.from([0xa3, 0x35]));
  const uploading = page.waitForResponse(response => isImport(response.request()));
  await chooseFile(page, sheet);
  expect((await uploading).status()).toBe(200);
  expect(imports).toHaveLength(1);
  await expect(page.getByRole('dialog', { name: 'Welke tekst klopt?' })).toBeHidden();
  await expect(page.locator('[data-field-key="startPage.title"] textarea')).toHaveValue('£5');
});
