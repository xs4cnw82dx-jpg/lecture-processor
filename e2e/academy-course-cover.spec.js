const { test, expect, signIn } = require('./helpers/academy-service');
const Model = require('../static/js/elearning-model');

const png = { name: 'route.png', mimeType: 'image/png', buffer: Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=', 'base64',
) };

async function createCourse(request, academyOrigin) {
  const created = await request.post(academyOrigin + '/api/elearning/expeditions', {
    headers: {Authorization: 'Bearer academy-preview-token'}, data: Model.createExpeditionPreset('blank', 'Omslag testen', 'nl'),
  });
  expect(created.ok()).toBe(true);
  return (await created.json()).expedition;
}

test('cover changes wait for confirmation and reuse the upload when saving is retried', async ({ academyPage: page, academyOrigin, request }) => {
  const expedition = await createCourse(request, academyOrigin);
  const original = expedition.startPage.heroMedia;
  const assetPath = '**/api/elearning/expeditions/' + expedition.id + '/assets';
  const saves = [];
  let uploads = 0;
  await page.route(assetPath, route => { uploads++; return route.fulfill({status: 201, json:{ asset: { id: 'saved-image', kind: 'image' } }}); });
  await page.route(assetPath + '/saved-image', route => route.fulfill({contentType: 'image/png', body: png.buffer}));
  await page.route('**/api/academy/courses/' + expedition.id + '/cover', route => {
    saves.push(route.request().postDataJSON());
    return saves.length === 1 ? route.fulfill({status:503,json:{error:'Probeer opnieuw'}})
      : route.fulfill({json:{cover:saves[saves.length - 1].cover}});
  });
  await page.goto(academyOrigin + '/expedities/' + expedition.id);
  const open = page.getByRole('button', {name:'Afbeelding wijzigen'});
  const dialog = page.getByRole('dialog', {name: 'Afbeelding wijzigen'});
  await open.click();
  const pictures = dialog.locator('.xc-cover-choice img');
  expect(await pictures.count()).toBe(10);
  const catalog = new Set(Model.XPED_ASSETS.map(asset => asset.path));
  const decoded = await pictures.evaluateAll(async images => {
    await Promise.all(images.map(img => img.decode()));
    return images.map(img => [new URL(img.src).pathname, img.naturalWidth]);
  });
  for (const [path, width] of decoded) { expect(catalog.has(path)).toBe(true); expect(width).toBeGreaterThan(0); }
  await dialog.locator('input[type=file]').setInputFiles(png);
  await dialog.getByText(png.name).waitFor();
  await dialog.getByRole('button',{name:'Annuleren'}).click();
  await expect(dialog).toBeHidden();
  expect(uploads).toBe(0);
  await open.click();
  await dialog.locator('input[type=file]').setInputFiles(png);
  const submit = dialog.getByRole('button',{name:'Opslaan'});
  await submit.click();
  await expect(dialog.getByRole('alert')).toHaveText('Probeer opnieuw');
  expect(uploads).toBe(1);
  await submit.click();
  await expect(dialog).toBeHidden();
  expect(uploads).toBe(1);
  const payload = { previousCover: original, cover: {kind:'asset',assetId:'saved-image',staticPath:''} };
  expect(saves).toEqual([payload, payload]);
  await expect(page.locator('#xc-cover-image')).toBeVisible();
});

for (const [language, label, width, height] of [
  ['nl', 'Afbeelding wijzigen', 1512, 982],
  ['de', 'Titelbild ändern', 375, 667],
]) {
  test.describe('cover picker in ' + language, () => {
    test.use({ viewport: { width, height }, hasTouch: language === 'de', colorScheme: language === 'de' ? 'dark' : 'light' });
    test('the filtered report opens the course cover picker once', async ({ academyPage: page, academyOrigin, request }) => {
      const { id } = await createCourse(request, academyOrigin);
      const course = academyOrigin + '/expedities/' + id;
      const report = course + '/resultaten?days=7';
      await page.context().addCookies([{ name: 'xped-language', value: language, url: academyOrigin }]);
      await page.goto(report);
      const link = page.getByRole('link', { name: label });
      if (language === 'nl') await link.click();
      else await link.press('Enter');
      const dialog = page.getByRole('dialog', { name: label });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole('button', { name: language === 'nl' ? 'Annuleren' : 'Abbrechen' })).toBeFocused();
      // Only the picture grid should scroll, so the focused button and the title remain fully visible.
      expect(await dialog.evaluate(el => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
      await expect(page).toHaveURL(course + '#overzicht');
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
      const opener = page.getByRole('button', { name: label });
      await expect(opener).toBeFocused();
      await page.reload();
      await expect(opener).toBeVisible();
      await expect(dialog).toBeHidden();
      await page.goBack();
      await expect(page).toHaveURL(report);
      await expect(page.locator('[data-filter="days=7"]')).toBeVisible();
    });
  });
}

test('a report cover link does not open the editor for a translator', async ({ academyPage: owner, academyOrigin, request }) => {
  const { id } = await createCourse(request, academyOrigin);
  const translator = { uid: 'preview-translator', email: 'translator@example.test', token: 'academy-preview-translator' };
  const shared = await request.post(academyOrigin + '/api/elearning/expeditions/' + id + '/sharing', {
    headers: { Authorization: 'Bearer academy-preview-token' },
    data: { action: 'add_member', email: translator.email, role: 'translate', targetLanguage: 'de' },
  });
  expect(shared.ok()).toBe(true);
  const course = academyOrigin + '/expedities/' + id;
  await owner.goto(course + '/resultaten');
  const coverLink = owner.getByRole('link', { name: 'Afbeelding wijzigen' });
  await expect(coverLink).toBeVisible();
  const page = await owner.context().newPage();
  await signIn(page, academyOrigin, translator);
  await page.goto(new URL(await coverLink.getAttribute('href'), academyOrigin).href);
  await expect(page.getByRole('heading', { name: 'Omslag testen' })).toBeVisible();
  await expect(page).toHaveURL(course + '#vertalingen');
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(page.getByRole('button', { name: 'Afbeelding wijzigen' })).toHaveCount(0);
});
