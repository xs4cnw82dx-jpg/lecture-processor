const { test, expect } = require('./helpers/academy-service');
const Model = require('../static/js/elearning-model');

const png = { name: 'route.png', mimeType: 'image/png', buffer: Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=', 'base64',
) };

test('cover changes wait for confirmation and reuse the upload when saving is retried', async ({ academyPage: page, academyOrigin, request }) => {
  const created = await request.post(academyOrigin + '/api/elearning/expeditions', {
    headers: {Authorization: 'Bearer academy-preview-token'}, data: Model.createExpeditionPreset('blank', 'Omslag testen', 'nl'),
  });
  expect(created.ok()).toBe(true);
  const {expedition} = await created.json();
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
