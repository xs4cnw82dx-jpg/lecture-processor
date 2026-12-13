const { test, expect } = require('./helpers/academy-service');
const Model = require('../static/js/elearning-model');

const AUTH = { Authorization: 'Bearer academy-preview-token' };

/* Every visible control that still has the look of the browser instead of the Academy's own. */
const browserLook = page => page.evaluate(() => {
  const visible = node => {
    const box = node.getBoundingClientRect();
    return box.width > 3 && box.height > 3 && getComputedStyle(node).visibility !== 'hidden' && !node.closest('.app-select-native, .sr-only');
  };
  const own = [...document.querySelectorAll('input:is([type=range], [type=checkbox], [type=radio], [type=file], [type=color]), select, progress, meter')]
    .filter(node => visible(node) && getComputedStyle(node).appearance !== 'none');
  const buttons = [...document.querySelectorAll('button')]
    .filter(node => visible(node) && (getComputedStyle(node).backgroundColor === 'rgb(239, 239, 239)' || getComputedStyle(node).borderTopStyle === 'outset'));
  return own.concat(buttons).map(node => node.tagName.toLowerCase() + ' ' + (node.type || '') + ' ' + (node.id || node.className || node.textContent.trim()));
});

test('no screen of an author or a participant shows a control with the look of the browser', async ({ academyPage: page, academyOrigin, request }) => {
  test.setTimeout(90000);
  const text = nl => ({ nl, de: '', en: '' });
  const draft = Model.createExpeditionPreset('blank', 'Eigen knoppen', 'nl');
  const types = Model.BLOCK_CATALOG.map(entry => entry.type);
  draft.modules[0].steps = types.map((type, index) => ({ id: 'stp_own' + index, title: text('Stap ' + type), blocks: [Object.assign(Model.createBlock(type), { id: 'blk_own' + index })] }));
  const picture = { kind: 'xped', assetId: '', staticPath: Model.XPED_ASSETS[0].path };
  for (const step of draft.modules[0].steps) {
    if (step.blocks[0].type === 'image') Object.assign(step.blocks[0].data, { media: picture, crop: true, cropRatio: '16:9' });
    if (step.blocks[0].type === 'story') step.blocks[0].data.media = picture;
  }
  const { expedition } = await (await request.post(academyOrigin + '/api/elearning/expeditions', { headers: AUTH, data: draft })).json();
  const { share } = await (await request.post(academyOrigin + '/api/elearning/expeditions/' + expedition.id + '/sharing', {
    headers: AUTH, data: { action: 'update_public', enabled: true, collectResponses: true, groups: [{ name: 'Beijum' }] } })).json();
  const found = [];
  const check = async where => { for (const control of await browserLook(page)) found.push(where + ': ' + control); };

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(academyOrigin + '/expedities');
  await expect(page.locator('.ac-kind-badge').first()).toBeVisible();
  await check('library');
  await page.locator('#el-new-expedition-btn').click();
  await check('new course');
  await page.goto(academyOrigin + '/expedities/' + expedition.id + '/resultaten');
  await expect(page.getByRole('tab', { name: 'Vragen' })).toBeVisible();
  await check('report');
  // Only the title of a page is set in Nohemi; figures and headings are not.
  expect(await page.evaluate(() => [...document.querySelectorAll('main h2, main h3, main dd, main th, main td')].filter(node => node.getClientRects().length && getComputedStyle(node).fontFamily.startsWith('Nohemi')).map(node => node.textContent.trim().slice(0, 40)))).toEqual([]);

  await page.goto(academyOrigin + '/expedities/' + expedition.id + '/bewerken');
  const settings = page.locator('[data-insp=block]');
  for (let index = 0; index < types.length; index++) {
    await page.locator('.el-step-row').nth(index).click();
    // Each step selects its only block. Its top edge can move behind the toolbar as a picture loads.
    await expect(page.locator('#el-canvas-card .is-selected[data-wrap-block-id="blk_own' + index + '"]')).toBeVisible();
    await settings.click();
    await expect(settings).toHaveAttribute('aria-selected', 'true');
    await check('editor ' + types[index]);
  }
  await page.getByRole('button', { name: 'Instellingen van deze stap' }).click();
  await check('step settings');

  for (const path of ['presenteren', 'presentator']) {
    await page.goto(academyOrigin + '/expedities/' + expedition.id + '/' + path);
    await expect(page.locator('.xp-lobby')).toBeVisible({ timeout: 8000 });
    await check(path);
  }
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto(academyOrigin + '/start/' + share.token);
  await page.locator('.xped-hero-band button').first().click();
  await expect(page.getByRole('radio').first()).toBeVisible();
  await check('consent');
  expect(found).toEqual([]);
});
