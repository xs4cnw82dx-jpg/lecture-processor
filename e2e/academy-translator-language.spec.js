const { test, expect } = require('./helpers/academy-service');
const Model = require('../static/js/elearning-model');

const headers = { Authorization: 'Bearer academy-preview-token' };

for (const filter of ['Nog te vertalen', 'Alle velden']) {
  test('typing continues in a focused field after a concurrent save under ' + filter, async ({ academyPage: page, academyOrigin, request }) => {
    const draft = Model.createExpeditionPreset('blank', 'Taal', 'nl', { academy: true });
    const review = filter === 'Alle velden';
    draft.startPage.title = { nl: 'Titel', de: 'Titel' };
    draft.startPage.subtitle = { nl: 'Ondertitel', de: review ? 'Alt' : '', _review: review ? { de: true } : {} };
    const created = await request.post(academyOrigin + '/api/elearning/expeditions', { headers, data: draft });
    const id = (await created.json()).expedition.id;
    const course = academyOrigin + '/api/elearning/expeditions/' + id;
    const grant = await request.post(course + '/sharing', { headers, data: { action: 'create_grant', targetLanguage: 'de' } });
    await page.goto(academyOrigin + (await grant.json()).grant.urlPath);
    const picker = page.locator('#el-tr-filter-host');
    await picker.getByRole('button').or(picker.getByRole('combobox')).first().click();
    await page.getByRole('option', { name: filter, exact: true }).click();
    const field = page.locator('[data-field-key="startPage.subtitle"] textarea');
    await expect(field).toBeVisible();
    expect((await request.post(course + '/translations', { headers, data: { targetLanguage: 'de', textUpdates: { 'startPage.title': 'Geändert' },
      originals: { text: { 'startPage.title': { source: 'Titel', target: 'Titel' } } } } })).status()).toBe(200);
    await field.fill('Unter');
    await expect(page.locator('#el-tr-autosave')).toHaveText('Opgeslagen');
    await expect(field).toBeFocused();
    await page.keyboard.type('titel');
    await expect(field).toHaveValue('Untertitel');
    await expect.poll(async () => (await (await request.get(course, { headers })).json()).expedition.startPage.subtitle.de).toBe('Untertitel');
    await page.locator('#el-tr-next-missing').focus();
    if (review) await expect(field).toHaveValue('Untertitel');
    else await expect(field).toHaveCount(0);
  });
}

for (const { source, target } of [{ source: 'de', target: 'nl' }, { source: 'nl', target: 'de' }]) {
  test('a translator of a ' + source + ' course works on ' + target + ' and cannot pick the source language', async ({ academyPage: page, academyOrigin, request }) => {
    const draft = Model.createExpeditionPreset('blank', 'Taalcursus', source, { academy: true });
    draft.enabledLanguages = ['nl', 'de'];
    const created = await request.post(academyOrigin + '/api/elearning/expeditions', { headers, data: draft });
    expect(created.status()).toBe(201);
    const id = (await created.json()).expedition.id;
    await page.route('**/api/elearning/expeditions/' + id, async route => {
      const response = await route.fetch();
      const body = await response.json();
      body.expedition.role = 'translate';
      await route.fulfill({ response, json: body });
    });
    await page.goto(academyOrigin + '/expedities/' + id + '/bewerken');
    await expect(page.locator('#el-tr-target-host')).toHaveText(target === 'de' ? 'Duits' : 'Nederlands');
    await expect(page.locator('.el-tr-row textarea').first()).toHaveAttribute('lang', target);
    await expect(page.locator('.el-tr-row .el-tr-source').first()).toHaveAttribute('lang', source);
    await expect(page.locator('.el-tr-pairing')).toBeVisible();
    await expect(page.locator('.el-tr-pairing').getByRole('button')).toHaveCount(0);
    await expect(page.locator('.el-tr-pairing').getByRole('combobox')).toHaveCount(0);
  });
}

test('a translator sees disjoint changes and can edit a video twice before resolving a competing video change', async ({ academyPage: page, academyOrigin, request }) => {
  const draft = Model.createExpeditionPreset('blank', 'Beeld', 'nl', { academy: true });
  draft.startPage.title = { nl: 'Welkom', de: 'Hallo' };
  draft.startPage.subtitle = { nl: 'Ondertitel', de: 'Beginn' };
  const video = Model.createBlock('video');
  video.data.url = 'https://youtu.be/aaaaaaaaaaa';
  draft.modules[0].steps[0].blocks = [video];
  const created = await request.post(academyOrigin + '/api/elearning/expeditions', { headers, data: draft });
  const course = academyOrigin + '/api/elearning/expeditions/' + (await created.json()).expedition.id;
  const grant = await request.post(course + '/sharing', { headers, data: { action: 'create_grant', targetLanguage: 'de' } });
  await page.goto(academyOrigin + (await grant.json()).grant.urlPath);
  const subtitle = page.locator('[data-field-key="startPage.subtitle"] textarea');
  await expect(subtitle).toHaveValue('Beginn');
  expect((await request.post(course + '/translations', { headers, data: { targetLanguage: 'de', textUpdates: { 'startPage.subtitle': 'Neue Einleitung' },
    originals: { text: { 'startPage.subtitle': { source: 'Ondertitel', target: 'Beginn' } } } } })).status()).toBe(200);
  const statuses = page.locator('#el-tr-autosave');
  const link = page.locator('#el-media-translation-' + video.id);
  async function save(url) {
    const written = page.waitForResponse(response => response.url() === course + '/translations' && response.request().method() === 'POST');
    await link.fill(url);
    return (await written).status();
  }
  expect(await save('https://youtu.be/bbbbbbbbbbb')).toBe(200);
  await expect(statuses).toHaveText('Opgeslagen');
  await expect(subtitle).toHaveValue('Neue Einleitung');
  await expect(link).toBeFocused();
  expect(await save('https://youtu.be/ccccccccccc')).toBe(200);
  await expect(statuses).toHaveText('Opgeslagen');
  expect((await request.post(course + '/translations', { headers, data: { targetLanguage: 'de', mediaUpdates: { [video.id]: 'https://youtu.be/ddddddddddd' },
    originals: { media: { [video.id]: { source: video.data.url, target: 'https://youtu.be/ccccccccccc' } } } } })).status()).toBe(200);
  expect(await save('https://youtu.be/eeeeeeeeeee')).toBe(409);
  const panel = page.getByRole('region', { name: 'Vertalingen vergelijken' });
  await expect(panel).toContainText('https://youtu.be/ddddddddddd');
  await expect(panel).toContainText('https://youtu.be/eeeeeeeeeee');
  await panel.getByRole('button', { name: 'Opgeslagen versie gebruiken' }).click();
  await expect(link).toHaveValue('https://youtu.be/ddddddddddd');
});

for (const width of [1280, 375]) for (const appearance of ['light', 'dark']) {
  test('a translator compares simultaneous edits and decides which to save at ' + width + ' in ' + appearance, async ({ academyPage: page, academyOrigin, request }, testInfo) => {
    const german = appearance === 'dark';
    await page.emulateMedia({ colorScheme: appearance });
    await page.setViewportSize({ width, height: 900 });
    await page.context().addCookies([{ name: 'xped-language', value: german ? 'de' : 'nl', url: academyOrigin }]);
    const draft = Model.createExpeditionPreset('blank', 'Taalcursus', 'nl', { academy: true });
    draft.startPage.title = { nl: 'Welkom', de: 'Hallo' };
    const created = await request.post(academyOrigin + '/api/elearning/expeditions', { headers, data: draft });
    const id = (await created.json()).expedition.id;
    const course = academyOrigin + '/api/elearning/expeditions/' + id;
    const grant = await request.post(course + '/sharing', { headers, data: { action: 'create_grant', targetLanguage: 'de' } });
    await page.goto(academyOrigin + (await grant.json()).grant.urlPath);
    const field = page.locator('[data-field-key="startPage.title"] textarea');
    await expect(field).toHaveValue('Hallo');
    expect((await request.post(course + '/translations', {
      headers, data: { targetLanguage: 'de', textUpdates: { 'startPage.title': 'Willkommen' },
        originals: { text: { 'startPage.title': { source: 'Welkom', target: 'Hallo' } } } },
    })).status()).toBe(200);
    await field.fill('Guten Tag');
    const panel = page.getByRole('region', { name: german ? 'Übersetzungen vergleichen' : 'Vertalingen vergelijken' });
    await expect(panel).toBeVisible();
    await expect(panel).toContainText('Guten Tag');
    await expect(panel).toContainText('Willkommen');
    await expect(panel).toContainText('Welkom');
    expect(await panel.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    await testInfo.attach('translation-comparison', { body: await panel.screenshot(), contentType: 'image/png' });
    const useSaved = width === 375;
    const choice = panel.getByRole('button', { name: useSaved
      ? (german ? 'Gespeicherte Version verwenden' : 'Opgeslagen versie gebruiken')
      : (german ? 'Meine Übersetzung speichern' : 'Mijn vertaling opslaan') });
    await choice.focus();
    await page.keyboard.press('Enter');
    await expect(panel).toBeHidden();
    await expect(field).toHaveValue(useSaved ? 'Willkommen' : 'Guten Tag');
    await expect.poll(async () => (await (await request.get(course, { headers })).json()).expedition.startPage.title.de)
      .toBe(useSaved ? 'Willkommen' : 'Guten Tag');
  });
}
