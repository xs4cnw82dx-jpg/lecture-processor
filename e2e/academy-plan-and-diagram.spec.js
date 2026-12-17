const { test, expect } = require('./helpers/academy-service');
const Model = require('../static/js/elearning-model');
const { readFile } = require('node:fs/promises');
const { createHash } = require('node:crypto');
const headers = { Authorization: 'Bearer academy-preview-token' };

async function openEditor(page, request, origin, blocks = [], width = 1440) {
  const draft = Model.createExpeditionPreset('blank', 'Mijn route', 'nl', { academy: true });
  draft.deliveryMode = 'elearning';
  const step = draft.modules[0].steps[0];
  step.blocks = blocks;
  const api = origin + '/api/elearning/expeditions';
  const created = await request.post(api, { data: draft, headers });
  expect(created.status(), await created.text()).toBe(201);
  const { expedition } = await created.json();
  const endpoint = api + '/' + expedition.id;
  await page.setViewportSize({ width, height: 900 });
  await page.goto(origin + '/expedities/' + expedition.id + '/bewerken?step=' + step.id);
  if (width < 600) await page.locator('#ac-small-go').click();
  await expect(page.locator('#el-canvas-card .xped-step-title')).toBeVisible();
  return {
    canvas: page.locator('#el-canvas-card'),
    read: async () => (await (await request.get(endpoint, { headers })).json()).expedition.modules[0].steps[0].blocks,
    start: async () => {
      const result = await request.post(endpoint + '/sharing', {
        headers, data: { action: 'update_public', enabled: true, collectResponses: false },
      });
      await page.goto(origin + '/start/' + (await result.json()).share.token);
      await page.getByRole('button', { name: 'Start de xPEDitie' }).click();
    },
  };
}

async function insert(page, key) {
  await page.getByRole('button', { name: 'Blok toevoegen', exact: true }).click();
  const card = page.locator('[data-picker-key="' + key + '"]');
  await card.click();
  await expect(card).toHaveAttribute('aria-pressed', 'true');
  await page.locator('#el-picker-insert').click();
  await expect(page.locator('#el-block-picker-dialog')).toBeHidden();
}

const removeFromMenu = page => page.getByRole('menuitem', { name: 'Verwijderen', exact: true }).click();

test('Miniplan 2.0 keeps extra questions with their action through drag, toggle, duplication and removal', async ({ academyPage: page, academyOrigin, request }) => {
  const { canvas, read } = await openEditor(page, request, academyOrigin);
  await insert(page, 'mini_plan_v2');
  const actions = canvas.locator('.el-plan-action');
  const shared = canvas.locator('.el-plan-shared');
  await expect(shared.getByRole('textbox')).toHaveText([
    'Wat ga ik doen?', 'Wanneer ga ik het doen?', 'Hoe weet ik dat het lukt?', 'Welke obstakels zijn er?',
  ]);
  await shared.getByRole('textbox').nth(1).fill('Wanneer?');
  await shared.getByRole('button', { name: 'Vraag voor alle acties toevoegen' }).click();
  await shared.getByRole('textbox').last().fill('Wie helpt mij?');
  await actions.first().getByRole('textbox').first().fill('Wandelen');
  await expect(page.locator('#el-inspector-body').getByRole('textbox', { name: 'Voorgestelde stap 1' })).toHaveValue('Wandelen');
  await actions.first().getByRole('button', { name: 'Extra vraag bij Wandelen' }).click();
  await actions.first().getByRole('textbox').nth(1).fill('Welke route ga ik lopen?');
  await actions.nth(1).getByRole('textbox').fill('Beter slapen');
  await actions.nth(1).getByRole('button', { name: 'Extra vraag bij Beter slapen' }).click();
  await actions.nth(1).getByRole('textbox').nth(1).fill('Hoe laat ga ik naar bed?');
  await actions.first().locator('.el-factor-grip').dragTo(actions.nth(1));
  await expect(actions.first().getByRole('textbox')).toHaveText(['Beter slapen', 'Hoe laat ga ik naar bed?']);
  await shared.getByRole('switch').click();
  await expect(canvas.locator('.el-plan-question')).toHaveCount(0);
  await expect.poll(async () => (await read())[0]?.data.followUpEnabled).toBe(false);
  await page.reload();
  await shared.getByRole('switch').click();
  await expect(shared.getByRole('textbox').nth(1)).toHaveText('Wanneer?');
  await expect(shared.getByRole('textbox').last()).toHaveText('Wie helpt mij?');
  await expect(actions.nth(1).getByRole('textbox')).toHaveText(['Wandelen', 'Welke route ga ik lopen?']);
  await actions.first().getByRole('textbox').first().click();
  await canvas.getByRole('button', { name: 'Blok dupliceren' }).click();
  await expect(canvas.locator('.el-plan-author')).toHaveCount(2);
  await actions.first().getByRole('textbox').first().click({ button: 'right' });
  await removeFromMenu(page);
  await expect.poll(async () => (await read()).map(b => b.data.suggestions.length)).toEqual([2, 3]);
  const [original, copy] = await read();
  expect(original.id).not.toBe(copy.id);
  for (const { data } of [original, copy]) {
    expect(data.planVersion).toBe(2);
    expect(data.followUpEnabled).toBe(true);
    expect(data.followUps.filter(q => !q.actionId)).toHaveLength(5);
    const walking = data.suggestions.find(sug => sug.label.nl === 'Wandelen');
    expect(data.followUps.find(q => q.actionId === walking.id).label.nl).toBe('Welke route ga ik lopen?');
  }
  expect(original.data.followUps).toHaveLength(6);
  expect(copy.data.followUps.find(q => q.actionId === copy.data.suggestions[0].id).label.nl).toBe('Hoe laat ga ik naar bed?');
});

test('the original plan has editable, draggable choices and keeps its original format', async ({ academyPage: page, academyOrigin, request }) => {
  const { canvas, read } = await openEditor(page, request, academyOrigin);
  await insert(page, 'mini_plan');
  await expect(canvas.locator('.el-plan-shared')).toHaveCount(0);
  const actions = canvas.locator('.el-plan-action');
  await actions.first().getByRole('textbox').fill('Koffie met een vriend');
  await actions.first().locator('.el-factor-grip').dragTo(actions.last());
  await expect(actions.last().getByRole('textbox')).toHaveText('Koffie met een vriend');
  await canvas.getByRole('button', { name: 'Actie toevoegen' }).click();
  await actions.last().getByRole('textbox').fill('Een dutje');
  await expect.poll(async () => (await read())[0]?.data.suggestions.slice(-2).map(s => s.label.nl)).toEqual(['Koffie met een vriend', 'Een dutje']);
  expect((await read())[0].data.planVersion).toBeUndefined();
});

test('the percentage, inspector, animation, saved diagram and single source agree', async ({ academyPage: page, academyOrigin, request }) => {
  const { canvas, read, start } = await openEditor(page, request, academyOrigin);
  await insert(page, 'percentage');
  const number = canvas.getByRole('textbox', { name: 'Percentage (0–100)' });
  const inspector = page.locator('#el-inspector-body');
  const field = inspector.getByRole('spinbutton', { name: 'Percentage (0–100)' });
  const bar = canvas.getByRole('progressbar');
  for (const text of ['0', '50%', '100', '63,75']) {
    const value = text.replace('%', '').replace(',', '.');
    await number.fill(text);
    await number.press('Enter');
    await expect(bar).toHaveAttribute('aria-valuenow', value);
    await expect(bar.locator('rect')).toHaveAttribute('width', value + '%');
    await expect(field).toHaveValue(value);
  }
  await number.fill('101');
  await expect(number).toHaveAttribute('aria-invalid', 'true');
  await number.press('Tab');
  await expect(number).toHaveText('63,75%');
  await canvas.locator('.xped-motion-play').click();
  await expect(number).not.toHaveText('63,75%');
  await expect(number).toHaveText('63,75%');
  await expect(bar.locator('rect')).toHaveAttribute('width', '63.75%');
  await field.fill('37');
  await expect(number).toHaveText('37%');
  await canvas.getByRole('textbox', { name: 'Bronvermelding' }).fill('Het onderzoek');
  await canvas.getByRole('textbox', { name: 'Bronlink of DOI' }).fill('10.1234/voorbeeld');
  await expect(inspector.getByRole('textbox', { name: 'Bronvermelding' })).toHaveValue('Het onderzoek');
  await expect.poll(async () => (await read())[0]?.data.sourceUrl).toBe('https://doi.org/10.1234/voorbeeld');
  await start();
  await expect(page.locator('.xped-chart-number')).toHaveText('37%');
  await page.locator('.xped-sources-summary').click();
  const source = page.locator('.xped-sources-box a[href="https://doi.org/10.1234/voorbeeld"]');
  await expect(source).toHaveCount(1);
  await expect(page.locator('.xped-sources-box')).toContainText('Het onderzoek');
});

for (const style of ['classic', 'scores']) {
  test('balance ' + style + ' supports dots, right-click, undo and keyboard, preserving other factors', async ({ academyPage: page, academyOrigin, request }) => {
    const balance = Model.createBlock('balance_scale');
    balance.data.scaleStyle = style;
    const { canvas, read } = await openEditor(page, request, academyOrigin, [balance]);
    const tiles = canvas.locator('[data-factor-id]');
    const ids = await tiles.evaluateAll(nodes => nodes.map(n => n.dataset.factorId));
    const first = tiles.first();
    await first.getByRole('textbox').click({ button: 'right' });
    await removeFromMenu(page);
    await expect(tiles).toHaveCount(ids.length - 1);
    await page.keyboard.press('ControlOrMeta+z');
    await expect(tiles).toHaveCount(ids.length);
    await first.locator('.el-item-menu').click();
    await removeFromMenu(page);
    await expect(first).toHaveAttribute('data-factor-id', ids[1]);
    await first.locator('.el-item-menu').press('Shift+F10');
    await removeFromMenu(page);
    await expect(tiles).toHaveCount(ids.length - 2);
    await expect.poll(async () => (await read())[0]?.data.factors.map(f => f.id).sort()).toEqual(ids.slice(2).sort());
    await page.reload();
    await expect(tiles).toHaveCount(ids.length - 2);
  });
}

test('removing a scored item from the slide offers to hide it and preserves its ID', async ({ academyPage: page, academyOrigin, request }) => {
  const balance = Model.createBlock('balance_scale');
  const { canvas, read } = await openEditor(page, request, academyOrigin, [balance]);
  const tile = canvas.locator('[data-factor-id]').first();
  const id = await tile.getAttribute('data-factor-id');
  await page.route(url => url.pathname.endsWith('/outline-results') && url.searchParams.get('factor') === id,
    route => route.fulfill({ json: { answers: 2 } }));
  await tile.locator('.el-item-menu').click();
  await removeFromMenu(page);
  const warning = page.getByRole('dialog').getByRole('status').filter({ hasText: 'Dit item heeft al antwoorden' });
  await warning.getByRole('button', { name: 'Verbergen', exact: true }).click();
  await expect.poll(async () => (await read())[0].data.factors.find(f => f.id === id)?.hidden).toBe(true);
});

test('a narrow editor keeps the action controls usable and the second balance heading with its own items', async ({ academyPage: page, academyOrigin, request }) => {
  const { canvas } = await openEditor(page, request, academyOrigin, [
    Model.createBlock('mini_plan', { planVersion: 2 }), Model.createBlock('balance_scale'),
  ], 375);
  const first = canvas.locator('.el-plan-action').first();
  await first.getByRole('button', { name: /^Extra vraag bij/ }).click();
  await first.getByRole('textbox').last().fill('Hoe laat?');
  await expect(first).toContainText('Hoe laat?');
  await first.locator('.el-item-menu').first().click();
  await page.getByRole('menuitem', { name: 'Omlaag' }).click();
  await expect(canvas.locator('.el-plan-action').nth(1)).toContainText('Hoe laat?');
  const spacing = await canvas.locator('.xb-panels').evaluate(n => {
    const [left, right] = n.querySelectorAll('.xb-panel');
    const heading = right.querySelector('.xb-panel-title').getBoundingClientRect();
    return { before: heading.top - left.getBoundingClientRect().bottom, after: right.querySelector('.xb-group').getBoundingClientRect().top - heading.bottom };
  });
  expect(spacing.before).toBeGreaterThan(spacing.after);
  expect(await canvas.locator('.el-plan-row, [data-factor-id]').evaluateAll(nodes => nodes.every(n => n.scrollWidth <= n.clientWidth + 1))).toBe(true);
});

test('the JPEG preview and download use bold General Sans only for the two balance headings', async ({ academyPage: page, academyOrigin, request }) => {
  await page.addInitScript(() => {
    window.drawn = [];
    window.previews = new Map();
    const create = URL.createObjectURL.bind(URL);
    URL.createObjectURL = blob => {
      const url = create(blob);
      if (blob.type === 'image/jpeg') window.previews.set(url, blob);
      return url;
    };
    const paint = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, ...args) {
      if (this.canvas.width === 1080) window.drawn.push([text, this.font]);
      return paint.call(this, text, ...args);
    };
  });
  const balance = Model.createBlock('balance_scale');
  balance.data.factors[0].label.nl = 'Extra druk';
  const { start } = await openEditor(page, request, academyOrigin, [balance]);
  await start();
  await page.locator('.xb-panel.is-active .xb-tile').filter({ hasText: 'Extra druk' }).click();
  await page.locator('.xb-sheet.is-open .xb-score').nth(1).click();
  await page.getByRole('button', { name: 'Afronden', exact: true }).click();
  const preview = page.locator('.xs-card img').first();
  await expect(preview).toBeVisible();
  const drawn = await page.evaluate(() => Object.fromEntries(window.drawn));
  for (const name of ['Belasting', 'Belastbaarheid']) expect(drawn[name]).toMatch(/(?:bold|700).*General Sans/);
  expect(drawn['Extra druk']).not.toMatch(/bold|700/);
  const hash = await preview.evaluate(async img => {
    const bytes = await window.previews.get(img.src).arrayBuffer();
    return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));
  });
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('.xs-save').click()]);
  expect([...createHash('sha256').update(await readFile(await download.path())).digest()]).toEqual(hash);
});
