// "Teksten": the fixed words of a balance, typed by the author on the slide or on a tab next to the items.
const { test, expect } = require('./helpers/academy-service');
const { createRequire } = require('node:module');

const Model = createRequire(__filename)('../static/js/elearning-model.js');
const AUTH = { Authorization: 'Bearer academy-preview-token' };
const STANDARD = 'Tik op wat bij jou speelt en kies een score van 1 tot 5. Speelt iets niet? Sla het dan over.';
const text = (nl, de = '') => ({ nl, en: '', de });

async function createCourse(request, origin, words = {}) {
  const draft = Model.createExpeditionPreset('blank', 'Weegschaal', 'nl');
  const balance = Object.assign(Model.createBlock('balance_scale'), { id: 'blk_balance' });
  balance.data.factors = [['sleep', 'Slecht slapen', 'load', 'bio'], ['walk', 'Wandelen', 'resource', 'bio']]
    .map(([id, name, category, domain]) => ({ id, label: text(name), category, domain }));
  Object.assign(balance.data, words);
  draft.modules[0].steps[0].blocks = [balance];
  const response = await request.post(origin + '/api/elearning/expeditions', { headers: AUTH, data: draft });
  expect(response.ok(), await response.text()).toBe(true);
  return (await response.json()).expedition;
}
async function openEditor(page, origin, course) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(origin + '/expedities/' + course.id + '/bewerken?module=' + course.modules[0].id + '&step=' + course.modules[0].steps[0].id);
  const toggle = page.locator('.el-canvas-block-wrap').first().locator('.el-block-properties');
  if (await toggle.getAttribute('aria-pressed') === 'false') await toggle.click();
  return page.locator('#el-inspector-body');
}
const saved = (request, origin, course, key) => expect.poll(async () => {
  const response = await request.get(origin + '/api/elearning/expeditions/' + course.id, { headers: AUTH });
  return (await response.json()).expedition.modules[0].steps[0].blocks[0].data[key]?.nl;
}, { timeout: 15_000 });

test('an author types the line above the items and the line on the scale on the slide', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await createCourse(request, academyOrigin);
  await openEditor(page, academyOrigin, course);
  const slide = page.locator('#el-canvas-card');
  const hint = slide.getByRole('textbox', { name: 'Uitleg boven de items' });
  // Empty, it shows what participants see.
  await expect.poll(() => hint.evaluate(node => getComputedStyle(node, '::before').content)).toBe(JSON.stringify(STANDARD));
  await hint.click();
  await page.keyboard.type('Kies wat bij jou past.');
  await saved(request, academyOrigin, course, 'textChooseScore').toBe('Kies wat bij jou past.');
  await slide.getByRole('textbox', { name: 'Zolang er niets gekozen is' }).click();
  await page.keyboard.type('Begin hieronder');
  await saved(request, academyOrigin, course, 'textEmpty').toBe('Begin hieronder');
});

test('every other word has a field on its own tab, and an emptied field brings the standard text back', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await createCourse(request, academyOrigin, { textDone: text('Sluiten') });
  const settings = await openEditor(page, academyOrigin, course);
  await settings.getByRole('button', { name: 'Teksten', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Items van de weegschaal' });
  await expect(dialog.getByRole('tab', { name: 'Teksten' })).toHaveAttribute('aria-selected', 'true');
  const hint = dialog.getByRole('textbox', { name: 'Uitleg boven de items' });
  await expect(hint).toBeFocused();
  await expect(hint).toHaveAttribute('placeholder', STANDARD);

  await dialog.getByRole('textbox', { name: 'Vraag bij belasting', exact: true }).fill('Hoe erg speelt dit mee?');
  await saved(request, academyOrigin, course, 'textLoadQuestion').toBe('Hoe erg speelt dit mee?');
  const done = dialog.getByRole('textbox', { name: 'Knop om te sluiten' });
  await expect(done).toHaveValue('Sluiten');
  await done.fill('');
  await expect(done).toHaveAttribute('placeholder', 'Klaar');
  await saved(request, academyOrigin, course, 'textDone').toBe('');

  // The grey question of an item follows, and the arrows go round the three tabs.
  await dialog.getByRole('tab', { name: 'Teksten' }).press('ArrowLeft');
  await expect(dialog.getByRole('tab', { name: 'Items' })).toBeFocused();
  await expect(dialog.locator('[data-factor-id="sleep"] [data-items-field="question"] textarea')).toHaveAttribute('placeholder', 'Hoe erg speelt dit mee?');
  await dialog.getByRole('tab', { name: 'Items' }).press('ArrowLeft');
  await expect(dialog.getByRole('tab', { name: 'Instagram-posts' })).toBeFocused();
});

test('a participant reads the words of the author, and the standard text everywhere else', async ({ academyPage: page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const course = await createCourse(request, academyOrigin, {
    textChooseScore: text('Kies wat bij jou past.'), textEmpty: text('Begin hieronder'), textHeavier: text('Het is nu zwaar'),
    textLoadQuestion: text('Hoe erg speelt dit mee?'), textLoadLow: text('Nauwelijks'), textAddTile: text('Iets anders'), textDone: text('Sluiten'),
  });
  const { share } = await (await request.post(academyOrigin + '/api/elearning/expeditions/' + course.id + '/sharing', { headers: AUTH, data: {
    action: 'update_public', enabled: true, collectResponses: false } })).json();
  await page.goto(academyOrigin + '/start/' + share.token + '?lang=nl');
  await page.locator('.xped-hero-cta-row button').click();
  await expect(page.locator('.xb-tap-hint')).toHaveText('Kies wat bij jou past.');
  await expect(page.locator('.xb-status')).toHaveText('Begin hieronder');
  await page.locator('.xb-panel.is-active').getByRole('button', { name: /Slecht slapen/ }).click();
  const sheet = page.locator('.xb-sheet.is-open');
  await expect(sheet.locator('.xb-question')).toHaveText('Hoe erg speelt dit mee?');
  await expect(sheet.locator('.xb-ends')).toContainText('1 · Nauwelijks');
  await expect(sheet.locator('.xb-ends')).toContainText('5 · Heel sterk');
  await sheet.locator('.xb-score').nth(3).click();
  await expect(sheet.getByRole('radio', { name: '4', exact: true })).toBeChecked();
  await expect(page.locator('.xb-status')).toHaveText('Het is nu zwaar');
  await sheet.getByRole('button', { name: 'Sluiten' }).click();
  await expect(page.locator('.xb-panel.is-active .xb-tile.is-add').first()).toHaveText('Iets anders');
});
