const { test, expect } = require('./helpers/academy-service');
const Model = require('../static/js/elearning-model');

const headers = { Authorization: 'Bearer academy-preview-token' };

async function editor({ academyPage: page, academyOrigin, request }, options = {}) {
  const { lang = 'nl', blocks = ['richtext'], width = 1366, height = 800, prepare } = options;
  await page.context().addCookies([{ name: 'xped-language', value: lang, url: academyOrigin }]);
  await page.setViewportSize({ width, height });
  const draft = Model.createExpeditionPreset('blank', 'Studio', lang, { academy: true });
  draft.enabledLanguages = [lang];
  draft.deliveryMode = 'hybrid';
  const station = draft.modules[0];
  const step = station.steps[0];
  step.blocks = blocks.map(type => Model.createBlock(type));
  station.steps.push(Model.createStep('Verder'));
  if (prepare) prepare(step, station);
  const api = academyOrigin + '/api/elearning/expeditions';
  const response = await request.post(api, { data: draft, headers });
  expect(response.status(), await response.text()).toBe(201);
  const { expedition } = await response.json();
  await page.goto(academyOrigin + '/expedities/' + expedition.id + '/bewerken?step=' + step.id);
  if (width < 600) await page.locator('#ac-small-go').click();
  await expect(page.locator('#el-exp-title')).toBeEnabled();
  await expect(page.locator('#el-canvas-card .xped-step-title')).toBeVisible();
  const saved = async () => (await (await request.get(api + '/' + expedition.id, { headers })).json()).expedition;
  return { read: async () => (await saved()).modules[0], saved, page };
}

async function fitsViewport(menu) {
  await expect.poll(() => menu.evaluate(el => {
    const rect = el.getBoundingClientRect();
    return rect.left >= 10 && rect.top >= 10 && rect.right <= innerWidth - 10 && rect.bottom <= innerHeight - 10 &&
      el.scrollWidth <= el.clientWidth + 1 && [...el.querySelectorAll('[role=option]')].every(item => item.scrollWidth <= item.clientWidth + 1);
  })).toBe(true);
}

test('lists wrap inside short windows and the keyboard can choose a long post', async ({ academyPage, academyOrigin, request }) => {
  const long = 'Schmerzbewältigungsstrategien'.repeat(3);
  const posts = Array.from({ length: 10 }, (_, n) => ({
    shortcode: 'Cpost00' + n, title_nl: 'Bewegen ' + n, title_de: long + ' ' + n,
  }));
  await academyPage.route('**/xped-instagram-posts.json*', route => route.fulfill({ json: posts }));
  const { page, read } = await editor({ academyPage, academyOrigin, request }, {
    lang: 'de', width: 1280, height: 480, blocks: ['balance_scale'],
    prepare: step => { step.blocks[0].data.factors = step.blocks[0].data.factors.slice(0, 2).map(({ post, postTitle, ...factor }) => factor); },
  });
  const inspector = page.locator('#el-inspector-body');
  const short = inspector.getByRole('button', { name: 'Seite', exact: true }).first();
  await short.click();
  const list = inspector.getByRole('listbox');
  await fitsViewport(list);
  await page.keyboard.press('End');
  await expect(list.getByRole('option').last()).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(short).toBeFocused();

  await inspector.getByRole('button', { name: 'Instagram-Beiträge' }).press('Enter');
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('button', { name: /^Beitrag wählen/ }).first()).toBeFocused();
  await page.keyboard.press('Enter');
  const search = dialog.getByRole('searchbox', { name: 'Beitrag suchen' });
  await expect(search).toBeFocused();
  // A long title wraps, at every width.
  for (const size of [{ width: 1280, height: 480 }, { width: 980, height: 535 }]) {
    await page.setViewportSize(size);
    await expect(search).toBeInViewport({ ratio: 1 });
    await expect.poll(() => dialog.evaluate(node => [node, ...node.querySelectorAll('.el-posts, .el-posts-results, .el-posts-choice')]
      .every(part => part.scrollWidth <= part.clientWidth + 1))).toBe(true);
  }
  await search.fill('7');
  await page.keyboard.press('Tab');
  const choice = dialog.getByRole('button', { name: long + ' 7' });
  await expect(choice).toBeFocused();
  await expect(choice).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Enter');
  await expect(dialog.getByRole('button', { name: /^Anderer Beitrag/ })).toBeFocused();
  await expect(dialog.getByRole('listitem').first()).toContainText(long + ' 7');
  await expect.poll(async () => (await read()).steps[0].blocks[0].data.factors[0].post).toBe('Cpost007');
});

test('the station label above the step remains editable and draft status stays in the step settings', async ({ academyPage, academyOrigin, request }) => {
  const { page, read } = await editor({ academyPage, academyOrigin, request }, {
    prepare(step, station) {
      step.status = 'draft';
      station.title.nl = 'Eerste station';
      station.domain = 'coral';
    },
  });
  const canvas = page.locator('#el-canvas-card');
  const label = canvas.getByRole('textbox', { name: 'Naam van het station' });
  const row = page.locator('.el-step-row').first();
  const title = await canvas.locator('.xped-step-title').boundingBox();
  const station = await label.boundingBox();
  expect(station.y + station.height).toBeLessThan(title.y);
  expect(await label.evaluate(node => parseFloat(getComputedStyle(node.parentElement).borderInlineStartWidth))).toBeGreaterThan(1);
  await label.fill('Kennis maken');
  await label.press('Tab');
  await expect(page.locator('.el-module-title-btn').first()).toHaveText('Kennis maken');
  await expect.poll(async () => (await read()).title.nl).toBe('Kennis maken');
  const colour = canvas.locator('[data-color-for="canvas"]');
  await colour.press('Enter');
  await expect(colour).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Escape');
  await expect(colour).toBeFocused();
  await expect(row.locator('.el-status-dot')).toHaveCount(0);
  await page.locator('#ac-step-settings').click();
  const status = page.getByRole('button', { name: 'Status van de inhoud' });
  await expect(status).toHaveText('Concept in bewerking');
  await status.click();
  await page.getByRole('option', { name: 'Te beoordelen door collega' }).click();
  await page.locator('#ac-step-done').click();
  await expect(row.getByRole('img', { name: 'Status: Te beoordelen door collega' })).toBeVisible();
});

test('comments still require an explicit choice and leave the step settings button unmarked', async ({ academyPage, academyOrigin, request }) => {
  const { page, saved } = await editor({ academyPage, academyOrigin, request });
  await page.locator('.el-add-block-row .el-add-block-btn').click();
  const dialog = page.locator('#el-block-picker-dialog');
  await dialog.locator('[data-picker-key="__step_comments"]').dblclick();
  await expect(dialog).toBeVisible();
  expect((await saved()).share.collectResponses).toBe(false);
  await dialog.locator('#el-picker-insert').click();
  await expect.poll(async () => (await saved()).share).toMatchObject({ collectResponses: true, allowStepComments: true });
  const settings = page.locator('#ac-step-settings');
  await expect(settings).toBeVisible();
  expect(await settings.evaluate(node => getComputedStyle(node, '::after').content)).toBe('none');
});

test('both notes grow and shrink on open, paste, resize and step change', async ({ academyPage, academyOrigin, request }) => {
  const original = 'Een lange toelichting bij de oefening. '.repeat(27);
  const { page, read } = await editor({ academyPage, academyOrigin, request }, {
    prepare(step) {
      step.authorNotes = original;
      step.presenterNotes = { nl: original };
    },
  });
  const notes = page.locator('#el-stage-footer textarea');
  const icon = page.locator('.el-step-row').first().getByRole('img', { name: 'Notities voor collega’s' });
  await expect(icon).toBeVisible();
  for (const summary of await page.locator('#el-stage-footer summary').all()) await summary.click();
  const fit = () => expect.poll(() => notes.evaluateAll(fields => fields.map(el => el.clientHeight > 0 && el.scrollHeight <= el.clientHeight + 1))).toEqual([true, true]);
  await fit();
  const wide = await notes.first().evaluate(el => el.clientHeight);
  await page.setViewportSize({ width: 375, height: 812 });
  await fit();
  await expect.poll(() => notes.first().evaluate(el => el.clientHeight)).toBeGreaterThan(wide);
  await page.setViewportSize({ width: 1366, height: 800 });
  for (const field of await notes.all()) {
    await field.fill('');
    await field.focus();
    await page.keyboard.insertText('Een regel tekst\n'.repeat(23));
  }
  await fit();
  const tall = await notes.first().evaluate(el => el.clientHeight);
  await expect.poll(async () => (await read()).steps[0].presenterNotes.nl.trim().split('\n').length).toBe(23);
  await page.locator('.el-step-row').nth(1).click();
  await expect(notes.first()).toHaveValue('');
  await expect.poll(() => notes.first().evaluate(el => el.clientHeight)).toBeLessThan(tall / 2);
  await page.locator('.el-step-row').first().click();
  await fit();
  await notes.first().fill('');
  await expect(icon).toHaveCount(0);
});

for (const [lang, width, touch] of [['nl', 1280, false], ['de', 375, true]]) {
  test.describe('picture columns at ' + width, () => {
    test.use({ hasTouch: touch, reducedMotion: 'reduce', colorScheme: touch ? 'dark' : 'light' });
    test('a single click previews the centred labels, then one action inserts one block', async ({ academyPage, academyOrigin, request }) => {
      const { page, read } = await editor({ academyPage, academyOrigin, request }, { lang, width });
      if (touch) {
        await page.setViewportSize({ width: 320, height: 728 });
        const tools = await page.locator('#ac-step-tools').boundingBox();
        expect(tools.x + tools.width).toBeLessThanOrEqual(320);
        await page.setViewportSize({ width, height: 812 });
      }
      const open = page.locator('.el-add-block-row .el-add-block-btn');
      await (touch ? open.tap() : open.click());
      const choice = page.locator('[data-picker-key="image_cards"]');
      await (touch ? choice.tap() : choice.click());
      const labels = page.locator('#el-picker-preview .xped-picture-label');
      await expect(labels).toHaveText(['Links', lang === 'de' ? 'Mitte' : 'Midden', 'Rechts']);
      expect(await labels.evaluateAll(async nodes => {
        await document.fonts.ready;
        return nodes.every(label => {
          const range = document.createRange();
          range.selectNodeContents(label);
          const text = range.getBoundingClientRect();
          const card = label.closest('.xped-picture-card').getBoundingClientRect();
          return text.left > card.left && text.right < card.right && Math.abs(text.left + text.right - card.left - card.right) < 3;
        });
      })).toBe(true);
      await expect(page.locator('#el-canvas-card [data-wrap-block-id]')).toHaveCount(1);
      if (touch) await page.locator('#el-picker-insert').tap();
      else await choice.dblclick();
      await expect(page.locator('#el-block-picker-dialog')).toBeHidden();
      await expect.poll(async () => (await read()).steps[0].blocks.map(b => b.type)).toEqual(['richtext', 'image_cards']);
    });
  });
}

test('block settings toggle the panel, yield space to the canvas and follow the active tab', async ({ academyPage, academyOrigin, request }) => {
  const { page } = await editor({ academyPage, academyOrigin, request });
  const button = page.getByRole('button', { name: 'Blokeigenschappen' });
  const inspector = page.locator('#el-inspector');
  const stage = page.locator('#el-stage');
  const width = (await stage.boundingBox()).width;
  await expect(button).toHaveAttribute('aria-pressed', 'true');
  await button.press('Enter');
  await expect(button).toHaveAttribute('aria-pressed', 'false');
  await expect(inspector).toBeHidden();
  expect((await stage.boundingBox()).width).toBeGreaterThan(width);
  await expect(button).toBeFocused();
  await button.press('Enter');
  await expect(inspector).toBeVisible();
  await expect(button).toHaveAttribute('aria-pressed', 'true');
  await page.locator('#el-insp-step').click();
  await expect(button).toHaveAttribute('aria-pressed', 'false');
  await button.click();
  await expect(page.locator('#el-insp-block')).toHaveAttribute('aria-selected', 'true');
  await button.click();
  await page.locator('.el-step-row').last().click();
  await expect(inspector).toBeVisible();
});

test('a clipboard snapshot pastes into an empty step, separate from duplicate, undo and redo', async ({ academyPage, academyOrigin, request }) => {
  const { page, read } = await editor({ academyPage, academyOrigin, request }, {
    blocks: ['mcq'],
    prepare: step => { step.blocks[0].data.question.nl = 'Eerste versie'; },
  });
  const canvas = page.locator('#el-canvas-card');
  const blocks = canvas.locator('[data-wrap-block-id]');
  await canvas.getByRole('button', { name: 'Blok kopiëren' }).click();
  await expect(page.locator('.ac-toast').filter({ hasText: 'Blok gekopieerd.' })).toBeVisible();
  await expect(blocks).toHaveCount(1);
  await expect(page.locator('#el-undo-btn')).toBeDisabled();
  await canvas.locator('.xped-question-text').fill('Tweede versie');
  await canvas.getByRole('button', { name: 'Blok dupliceren' }).click();
  await expect(blocks).toHaveCount(2);
  await expect(canvas.locator('.xped-question-text')).toHaveText(['Tweede versie', 'Tweede versie']);
  await page.locator('.ac-toast').filter({ hasText: 'Blok gedupliceerd.' }).getByRole('button', { name: 'Ongedaan maken' }).click();
  await expect(blocks).toHaveCount(1);
  await page.locator('.el-step-row').last().click();
  await canvas.getByRole('button', { name: 'Blok plakken' }).click();
  await expect(canvas.locator('.xped-question-text')).toHaveText('Eerste versie');
  await expect(page.locator('.ac-toast').filter({ hasText: 'Blok geplakt.' })).toBeVisible();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(blocks).toHaveCount(0);
  await page.locator('#el-redo-btn').click();
  await expect(blocks).toHaveCount(1);
  await canvas.getByRole('button', { name: 'Hier plakken' }).click();
  await expect.poll(async () => (await read()).steps.map(s => s.blocks.length)).toEqual([1, 2]);
  const all = (await read()).steps.flatMap(s => s.blocks);
  expect(new Set(all.map(block => block.id)).size).toBe(3);
  expect(all.map(block => block.data.question.nl)).toEqual(['Tweede versie', 'Eerste versie', 'Eerste versie']);
});

test('keyboard copy and paste insert after the chosen block without intercepting text edits', async ({ academyPage, academyOrigin, request }) => {
  const { page, read } = await editor({ academyPage, academyOrigin, request }, {
    lang: 'de', blocks: ['mcq', 'richtext'],
    prepare: step => { step.blocks[0].data.question.de = 'Was wissen Sie bereits?'; },
  });
  const canvas = page.locator('#el-canvas-card');
  await canvas.getByRole('button', { name: 'Block kopieren' }).press('ControlOrMeta+c');
  await expect(canvas.getByRole('button', { name: 'Block einfügen' })).toBeVisible();
  const heading = canvas.getByRole('heading', { name: 'Was wissen Sie bereits?' });
  await heading.focus();
  // The text field keeps the browser's paste action. Do not involve the system clipboard.
  expect(await heading.evaluate(node => node.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'v', ctrlKey: true, bubbles: true, cancelable: true,
  })))).toBe(true);
  await expect(canvas.locator('[data-wrap-block-id]')).toHaveCount(2);
  await canvas.getByRole('button', { name: 'Block kopieren' }).press('ControlOrMeta+v');
  await expect.poll(async () => (await read()).steps[0].blocks.map(b => b.type)).toEqual(['mcq', 'mcq', 'richtext']);
  await page.locator('.el-step-row').last().click();
  await page.keyboard.press('ControlOrMeta+v');
  await expect.poll(async () => (await read()).steps[1].blocks.map(b => b.type)).toEqual(['mcq']);
});
