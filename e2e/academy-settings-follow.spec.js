// The settings beside the slide always show the texts as they are on the slide, without loading the page again.
const { test, expect } = require('./helpers/academy-service');
const Model = require('../static/js/elearning-model');

const AUTH = { Authorization: 'Bearer academy-preview-token' };

async function openBlock(page, request, origin, block) {
  await page.setViewportSize({ width: 1440, height: 900 });
  const draft = Model.createExpeditionPreset('blank', 'Zijbalk', 'nl');
  draft.modules[0].steps[0].blocks = [block];
  const response = await request.post(origin + '/api/elearning/expeditions', { headers: AUTH, data: draft });
  expect(response.ok(), await response.text()).toBe(true);
  const { expedition: course } = await response.json();
  await page.goto(origin + '/expedities/' + course.id + '/bewerken?module=' + course.modules[0].id + '&step=' + course.modules[0].steps[0].id);
  const wrap = page.locator('.el-canvas-block-wrap').first();
  const toggle = wrap.locator('.el-block-properties');
  if (await toggle.getAttribute('aria-pressed') === 'false') await toggle.click();
  const settings = page.locator('#el-inspector-body');
  const names = settings.locator('.el-option-context');
  await expect(names.first()).toBeVisible();
  return {
    settings, names,
    slide: field => wrap.locator('[data-slide-text="' + field + '"]'),
    wrap,
    saved: async () => (await (await request.get(origin + '/api/elearning/expeditions/' + course.id, { headers: AUTH })).json())
      .expedition.modules[0].steps[0].blocks[0].data,
  };
}

function balance() {
  const block = Object.assign(Model.createBlock('balance_scale'), { id: 'blk_balance' });
  const shown = block.data.factors.filter(factor => !factor.hidden);
  block.data.factors = shown.filter(factor => factor.category === 'load').slice(0, 2)
    .concat(shown.filter(factor => factor.category === 'resource').slice(0, 2));
  ['Een', 'Twee', 'Drie', 'Vier'].forEach((name, index) => {
    Object.assign(block.data.factors[index], { id: 'item' + (index + 1), label: { nl: name, en: name, de: name } });
  });
  return block;
}

test('an item typed on the slide changes in the settings on every key, also when the author goes there at once', async ({
  academyPage: page, academyOrigin, request,
}) => {
  const { settings, names, slide } = await openBlock(page, request, academyOrigin, balance());
  await expect(names).toHaveText(['Een', 'Twee', 'Drie', 'Vier']);
  // The clock stands still from here on: the name does not wait for a pause in the typing, and the panel is not drawn
  // again while a slow computer is still on its way to the field.
  await page.clock.install();
  await page.clock.pauseAt(Date.now() + 1000);
  await slide('factorLabel:item1').fill('Drukke dagen');
  await expect(names).toHaveText(['Drukke dagen', 'Twee', 'Drie', 'Vier']);
  await slide('factorLabel:item2').fill('Weinig begrip');
  const question = settings.getByRole('table', { name: 'Twee' }).getByRole('textbox', { name: 'Vraag' });
  await question.click();
  await question.press('ControlOrMeta+a');
  await expect(names).toHaveText(['Drukke dagen', 'Weinig begrip', 'Drie', 'Vier']);
  // Working in the settings goes on where it was; the names on its buttons follow after that.
  await page.clock.runFor(2000);
  await question.pressSequentially('Hoe vaak?');
  await expect(question).toBeFocused();
  await expect(question).toHaveValue('Hoe vaak?');
  await slide('factorLabel:item3').click();
  await page.clock.runFor(2000);
  await expect(settings.getByRole('table', { name: 'Weinig begrip' }).getByRole('textbox', { name: 'Vraag' })).toHaveValue('Hoe vaak?');
  await expect(settings.getByRole('table', { name: 'Twee' })).toHaveCount(0);
  await expect(settings.getByRole('button', { name: /Drukke dagen/ }).first()).toBeVisible();
  // Emptying a name says so here too.
  await slide('factorLabel:item3').fill('');
  await expect(names.nth(2)).not.toHaveText('Drie');
});

test('adding, removing, moving, changing side or category, undo and the table all show in the settings', async ({
  academyPage: page, academyOrigin, request,
}) => {
  const { settings, names, slide, wrap, saved } = await openBlock(page, request, academyOrigin, balance());
  const cards = settings.locator('.el-insp-card, .el-inspector-card').filter({ has: page.locator('.el-option-context') });
  await expect(cards).toHaveCount(4);
  const same = async () => {
    await expect.poll(async () => {
      const data = await saved();
      return JSON.stringify(data.factors.map(factor => factor.label.nl)) === JSON.stringify(await names.allTextContents());
    }).toBe(true);
  };

  await cards.nth(1).getByRole('button', { name: /omhoog/i }).click();
  await expect(names).toHaveText(['Twee', 'Een', 'Drie', 'Vier']);
  await same();

  // The item's menu on the slide: the other side, then another category.
  const tile = wrap.locator('[data-factor-id="item1"]');
  await expect(cards.nth(1)).toContainText('Belasting');
  await tile.locator('.el-factor-category').click();
  await page.getByRole('menuitem', { name: /Belastbaarheid/ }).click();
  await expect(cards.nth(1).getByRole('button', { name: /^Kant/ })).toContainText('Belastbaarheid');
  await tile.locator('.el-factor-category').click();
  await page.getByRole('menuitemradio', { name: 'Overige' }).click();
  // The settings follow the order of the slide: Overige is the last group of its side.
  await expect(names).toHaveText(['Twee', 'Drie', 'Vier', 'Een']);
  await expect(cards.nth(3).getByRole('button', { name: /^Categorie/ })).toContainText('Overige');
  await expect(cards.nth(3).getByRole('button', { name: /omhoog/i })).toBeDisabled();

  await tile.locator('.el-item-menu').click();
  await page.getByRole('menuitem', { name: 'Verwijderen' }).click();
  await expect(names).toHaveText(['Twee', 'Drie', 'Vier']);
  await page.locator('#el-undo-btn').click();
  await expect(names).toHaveText(['Twee', 'Drie', 'Vier', 'Een']);
  await page.locator('#el-redo-btn').click();
  await expect(names).toHaveText(['Twee', 'Drie', 'Vier']);

  await settings.getByRole('button', { name: 'Item toevoegen' }).click();
  await expect(names).toHaveCount(4);
  await page.keyboard.type('Vijf');
  await expect(names).toHaveText(['Twee', 'Drie', 'Vier', 'Vijf']);

  await settings.getByRole('button', { name: 'Items bewerken' }).click();
  const dialog = page.getByRole('dialog', { name: 'Items van de weegschaal' });
  await dialog.locator('tbody tr.el-items-row').first().getByRole('textbox', { name: 'Item' }).fill('Uit de tabel');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(names).toHaveText(['Uit de tabel', 'Drie', 'Vier', 'Vijf']);
  await expect(slide('factorLabel:item2')).toHaveText('Uit de tabel');
  await same();
});

test('the names of the sides and the tips typed on the slide show in their fields, and a side by its new name', async ({
  academyPage: page, academyOrigin, request,
}) => {
  const { settings, wrap, slide } = await openBlock(page, request, academyOrigin, balance());
  await wrap.locator('.xb-panel-title [contenteditable], .xb-panel-title[contenteditable]').first().fill('Wat veel vraagt');
  await expect(settings.getByRole('textbox', { name: 'Linkerlabel voor belasting' })).toHaveValue('Wat veel vraagt');
  await expect(settings.getByRole('button', { name: /^Kant/ }).first()).toContainText('Wat veel vraagt');
  await wrap.locator('.xped-balance-tip-wrap [contenteditable]').first().fill('Doe het in stappen.');
  await expect(settings.locator('[data-field-key="overloadTip"]')).toHaveValue('Doe het in stappen.');
  await settings.getByRole('textbox', { name: 'Rechterlabel voor belastbaarheid' }).fill('Wat helpt');
  await slide('factorLabel:item1').click();
  await expect(settings.getByRole('button', { name: /^Kant/ }).last()).toContainText('Wat helpt');
});

test('the answers of a question follow in the settings as well', async ({ academyPage: page, academyOrigin, request }) => {
  const block = Object.assign(Model.createBlock('mcq'), { id: 'blk_question' });
  const { settings, names, wrap } = await openBlock(page, request, academyOrigin, block);
  await wrap.locator('.xped-option-label').first().fill('Elke dag');
  await settings.locator('input, textarea').first().focus();
  await expect(names.first()).toHaveText('Elke dag');
});

test('undo with the keyboard on the slide still takes back all that was typed, not one letter', async ({ academyPage: page, academyOrigin, request }) => {
  const { settings, names, slide, wrap } = await openBlock(page, request, academyOrigin, balance());
  const side = wrap.locator('.xb-panel-title [contenteditable], .xb-panel-title[contenteditable]').first();
  const field = settings.getByRole('textbox', { name: 'Linkerlabel voor belasting' });
  for (const [text, shown] of [[slide('factorLabel:item1'), names.first()], [side, field]]) {
    const before = await text.textContent();
    const same = value => (shown === field ? expect(shown).toHaveValue(value) : expect(shown).toHaveText(value));
    await text.click();
    // macOS and Linux have different keys for the end of a line.
    await text.evaluate(node => getSelection().collapse(node, node.childNodes.length));
    await page.keyboard.type(' erbij');
    await expect(text).toHaveText(before + ' erbij');
    await page.keyboard.press('ControlOrMeta+z');
    await expect(text).toHaveText(before);
    await same(before);
    // The settings have it at once when the author goes there.
    await text.click();
    await page.keyboard.type(' toch');
    await settings.getByRole('textbox', { name: 'Rechterlabel voor belastbaarheid' }).focus();
    await same(await text.textContent());
    await expect(text).toContainText(' toch');
  }
});
