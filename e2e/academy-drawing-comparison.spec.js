const { test, expect } = require('./helpers/academy-service');
const Model = require('../static/js/elearning-model');

const headers = { Authorization: 'Bearer academy-preview-token' };
const sun = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360"><circle cx="385" cy="122" r="95" fill="#FFD617" stroke="#062940" stroke-width="8"/>'
  + '<path d="M170 220 A42 42 0 0 1 198 145 A76 76 0 0 1 342 145 A42 42 0 0 1 370 220 Z" fill="#fff" stroke="#062940" stroke-width="8"/>'
  + '<text x="320" y="317" text-anchor="middle" font-size="46" fill="#062940">Zon onder wolken</text></svg>';

async function course(request, origin, { translated = false, phone = false } = {}) {
  const draft = Model.createExpeditionPreset('blank', 'Weer', 'nl', { academy: true });
  draft.enabledLanguages = ['nl', 'de'];
  draft.startPage.title = { nl: 'Welkom', de: 'Hallo' };
  const block = Model.createBlock('custom_visual');
  Object.assign(block.data, { preset: 'custom-svg', svgMarkup: sun, alt: { nl: 'Zon', de: 'Sonne' } });
  if (translated) block.data.drawingOverrides = { de: { svgMarkup: sun.replace('Zon onder wolken', 'Sonne') } };
  if (phone) block.data.drawingOverrides.de.svgMarkupMobile = sun.replace('Zon onder wolken', 'Mobil');
  draft.modules[0].steps[0].blocks = [block];
  const api = origin + '/api/elearning/expeditions';
  const made = await request.post(api, { headers, data: draft });
  expect(made.status()).toBe(201);
  const { id } = (await made.json()).expedition;
  const endpoint = api + '/' + id;
  const sharing = await request.post(endpoint + '/sharing', { headers, data: { action: 'create_grant', targetLanguage: 'de' } });
  const read = async () => (await (await request.get(endpoint, { headers })).json()).expedition;
  return {
    author: origin + '/expedities/' + id + '/bewerken?modus=vertalen&taal=de&filter=alle',
    invite: origin + (await sharing.json()).grant.urlPath,
    translation: endpoint + '/translations', read,
    saved: async () => (await read()).modules[0].steps[0].blocks[0].data.drawingOverrides?.de?.svgMarkup,
  };
}

async function edit(page, caption, { adjust = false, phone = false } = {}) {
  const item = page.locator('.el-tr-drawing');
  await item.getByRole('button', { name: adjust ? /Kleuren en teksten|Farben und Texte/ : /Duitse versie maken|Deutsche Version erstellen/ }).click();
  const dialog = page.getByRole('dialog');
  if (phone) await dialog.getByRole('group', { name: 'Voorbeeld' }).getByRole('button', { name: 'Telefoon', exact: true }).click();
  const input = dialog.getByLabel(/^(Tekst|Text) 1$/);
  await input.fill(caption);
  await input.press('Tab');
  return dialog.getByRole('button', { name: /Op de dia zetten|Auf die Folie setzen/ });
}

async function submit(page, endpoint, button, status) {
  const saved = page.waitForResponse(response => response.url() === endpoint && response.request().method() === 'POST');
  await button.click();
  expect((await saved).status()).toBe(status);
}

for (const german of [false, true]) {
  test('two people translating the same drawing can compare both pictures and choose ' + (german ? 'their draft' : 'the saved version'), async ({ academyPage: page, academyOrigin, request }, testInfo) => {
    const { author, invite, translation, saved } = await course(request, academyOrigin);
    const second = await page.context().newPage();
    await second.route('**/*', route => new URL(route.request().url()).origin === academyOrigin ? route.continue() : route.abort());
    await page.context().addCookies([{ name: 'xped-language', value: german ? 'de' : 'nl', url: academyOrigin }]);
    await page.addInitScript(lang => sessionStorage.setItem('xped-language-checked:studio-owner', lang), german ? 'de' : 'nl');
    const [first, last] = german ? [second, page] : [page, second];
    await last.emulateMedia({ colorScheme: german ? 'dark' : 'light' });
    await last.setViewportSize(german ? { width: 1280, height: 800 } : { width: 375, height: 667 });
    await page.goto(author);
    await second.goto(invite);
    const a = await edit(first, 'Sonne unter Wolken');
    const b = await edit(last, 'Goldene Sonne');
    await submit(first, translation, a, 200);
    await submit(last, translation, b, 409);
    expect(await saved()).toContain('Sonne unter Wolken');
    const conflict = last.getByRole('dialog', { name: german ? 'Diese Zeichnung wurde inzwischen geändert.' : 'Deze tekening is intussen gewijzigd.' });
    await expect(conflict).toBeVisible();
    await expect(conflict.locator('svg text')).toHaveText(['Sonne unter Wolken', 'Goldene Sonne']);
    const keep = conflict.getByRole('button', { name: german ? 'Gespeicherte Version behalten' : 'Opgeslagen versie behouden' });
    const mine = conflict.getByRole('button', { name: german ? 'Meine Version verwenden' : 'Mijn versie gebruiken' });
    await expect(keep).toBeInViewport({ ratio: 1 });
    await expect(mine).toBeInViewport({ ratio: 1 });
    await testInfo.attach('illustrated choice', { body: await last.screenshot(), contentType: 'image/png' });
    if (german) await conflict.getByRole('button', { name: 'Schließen' }).click();
    else await last.keyboard.press('Escape');
    await expect(conflict).toBeHidden();
    const compare = last.getByRole('button', { name: german ? 'Übersetzungen vergleichen' : 'Vertalingen vergelijken' });
    await expect(compare).toBeFocused();
    await last.keyboard.press('Enter');
    await expect(conflict.locator('svg text')).toHaveText(['Sonne unter Wolken', 'Goldene Sonne']);
    await (german ? mine : keep).press('Enter');
    await expect(conflict).toBeHidden();
    const chosen = german ? 'Goldene Sonne' : 'Sonne unter Wolken';
    await expect.poll(saved).toContain(chosen);
    await expect(last.locator('.el-tr-drawing-art svg text')).toHaveText(chosen);
    await second.close();
  });
}

// Another contributor saves the same translated picture through their current course.
async function updatePicture(request, course, caption, { withText = false, phone = false } = {}) {
  const block = (await course.read()).modules[0].steps[0].blocks[0];
  const { svgMarkup, svgMarkupMobile, drawingOverrides } = block.data;
  const art = sun.replace('Zon onder wolken', caption);
  const desired = phone ? { svgMarkup: drawingOverrides.de.svgMarkup, svgMarkupMobile: art } : { svgMarkup: art };
  const response = await request.post(course.translation, { headers, data: {
    targetLanguage: 'de',
    mediaUpdates: { [block.id]: desired },
    textUpdates: withText ? { 'startPage.title': 'Tag' } : {},
    originals: {
      text: withText ? { 'startPage.title': { source: 'Welkom', target: 'Hallo' } } : {},
      media: { [block.id]: { source: { svgMarkup, svgMarkupMobile }, target: drawingOverrides?.de || null } },
    },
  } });
  expect(response.status()).toBe(200);
}

test('a later save asks again before replacing the picture and keeps other fields through a retry', async ({ academyPage: page, academyOrigin, request }) => {
  const data = await course(request, academyOrigin, { translated: true });
  await page.goto(data.invite);
  const mine = await edit(page, 'Goldene Sonne', { adjust: true });
  await updatePicture(request, data, 'Helle Sonne', { withText: true });
  await submit(page, data.translation, mine, 409);
  const comparison = page.getByRole('dialog', { name: 'Deze tekening is intussen gewijzigd.' });
  await expect(comparison.locator('svg text')).toHaveText(['Helle Sonne', 'Goldene Sonne']);
  await page.keyboard.press('Escape');
  const title = page.locator('[data-field-key="startPage.title"] textarea');
  await title.fill('Guten Tag');
  await page.locator('#el-tr-save-btn').click();
  await updatePicture(request, data, 'Sommersonne');
  const useMine = comparison.getByRole('button', { name: 'Mijn versie gebruiken' });
  await submit(page, data.translation, useMine, 409);
  expect(await data.saved()).toContain('Sommersonne');
  await expect(comparison.locator('svg text')).toHaveText(['Sommersonne', 'Goldene Sonne']);
  await useMine.click();
  const text = page.getByRole('region', { name: 'Vertalingen vergelijken' });
  await expect(text).toContainText('Guten Tag');
  await expect(text.getByText('Tag', { exact: true })).toBeVisible();
  await page.route(data.translation, route => route.fulfill({ status: 503, json: { error: 'Offline' } }), { times: 1 });
  await text.getByRole('button', { name: 'Mijn vertaling opslaan' }).click();
  await expect(page.locator('#el-tr-autosave')).toHaveText('Niet-opgeslagen vertaling');
  await expect(page.locator('.el-tr-drawing-art svg text')).toHaveText('Goldene Sonne');
  expect(await data.saved()).toContain('Sommersonne');
  await submit(page, data.translation, page.locator('#el-tr-save-btn'), 200);
  expect(await data.saved()).toContain('Goldene Sonne');
  expect((await data.read()).startPage.title.de).toBe('Guten Tag');
});

test('removing a translation compares the newer drawing with the source and honors that choice', async ({ academyPage: page, academyOrigin, request }) => {
  const data = await course(request, academyOrigin, { translated: true });
  await page.goto(data.author);
  const item = page.locator('.el-tr-drawing');
  await expect(item.locator('svg text')).toHaveText('Sonne');
  await updatePicture(request, data, 'Helle Sonne');
  await submit(page, data.translation, item.getByRole('button', { name: 'Tekening uit de brontaal gebruiken' }), 409);
  const comparison = page.getByRole('dialog', { name: 'Deze tekening is intussen gewijzigd.' });
  await expect(comparison.locator('svg text')).toHaveText(['Helle Sonne', 'Zon onder wolken']);
  await submit(page, data.translation, comparison.getByRole('button', { name: 'Mijn versie gebruiken' }), 200);
  await expect(item.locator('svg text')).toHaveText('Zon onder wolken');
  expect(await data.saved()).toBeUndefined();
});

test('the comparison opens on the phone artwork when the wide versions match', async ({ academyPage: page, academyOrigin, request }) => {
  const data = await course(request, academyOrigin, { translated: true, phone: true });
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto(data.invite);
  const mine = await edit(page, 'Goldene Sonne', { adjust: true, phone: true });
  await updatePicture(request, data, 'Sommer', { phone: true });
  await submit(page, data.translation, mine, 409);
  const comparison = page.getByRole('dialog', { name: 'Deze tekening is intussen gewijzigd.' });
  await expect(comparison.locator('svg text')).toHaveText(['Sommer', 'Goldene Sonne']);
  await comparison.getByRole('button', { name: 'Teksten in de tekening' }).click();
  await expect(comparison.locator('figcaption')).toHaveText(['Sommer', 'Goldene Sonne']);
  await expect(comparison.getByRole('button', { name: 'Teksten in de tekening' })).toHaveAttribute('aria-expanded', 'true');
  await expect(comparison.locator('figcaption').first()).toBeInViewport();
  await comparison.getByRole('button', { name: 'Dia', exact: true }).click();
  await expect(comparison.locator('svg text')).toHaveText(['Sonne', 'Sonne']);
  await submit(page, data.translation, comparison.getByRole('button', { name: 'Mijn versie gebruiken' }), 200);
  expect((await data.read()).modules[0].steps[0].blocks[0].data.drawingOverrides.de.svgMarkupMobile).toContain('Goldene Sonne');
});

test('a different save finishing while the drawing is open cannot move its starting point', async ({ academyPage: page, academyOrigin, request }) => {
  const data = await course(request, academyOrigin, { translated: true });
  await page.goto(data.invite);
  let release;
  const hold = new Promise(resolve => { release = resolve; });
  await page.route(data.translation, async route => { await hold; await route.continue(); }, { times: 1 });
  const title = page.locator('[data-field-key="startPage.title"] textarea');
  const sent = page.waitForRequest(data.translation);
  await title.fill('Herzlich willkommen');
  await sent;
  const mine = await edit(page, 'Goldene Sonne', { adjust: true });
  await updatePicture(request, data, 'Sommersonne');
  release();
  await expect(page.locator('.el-tr-drawing-art svg text')).toHaveText('Sommersonne');
  await submit(page, data.translation, mine, 409);
  const comparison = page.getByRole('dialog', { name: 'Deze tekening is intussen gewijzigd.' });
  await expect(comparison.locator('svg text')).toHaveText(['Sommersonne', 'Goldene Sonne']);
  await comparison.getByRole('button', { name: 'Opgeslagen versie behouden' }).click();
  await expect(title).toHaveValue('Herzlich willkommen');
  expect(await data.saved()).toContain('Sommersonne');
});
