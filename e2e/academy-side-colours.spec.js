// The anonymous promise on the phone as on the beamer, the status of a translation, and one pair of colours for
// the two sides of the balance on the phone and the beamer.
const { test, expect } = require('./helpers/academy-service');
const { createRequire } = require('node:module');

const Model = createRequire(__filename)('../static/js/elearning-model.js');
const AUTH = { Authorization: 'Bearer academy-preview-token' };
const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 };
const LOAD = '#b0453c';
const RESOURCE = '#0f7a5c';

async function liveCourse(request, origin, change) {
  const draft = Model.createExpeditionPreset('blank', 'Kleuren', 'nl');
  draft.deliveryMode = 'presentation';
  const block = Object.assign(Model.createBlock('balance_scale'), { id: 'blk_balance' });
  if (change) change(block.data);
  draft.modules[0].steps[0].blocks = [block];
  const created = await request.post(origin + '/api/elearning/expeditions', { headers: AUTH, data: draft });
  expect(created.ok(), await created.text()).toBe(true);
  const { expedition } = await created.json();
  const started = await (await request.post(origin + '/api/elearning/expeditions/' + expedition.id + '/live-sessions', { headers: AUTH, data: {} })).json();
  return { course: expedition, code: started.session.code };
}

const rgb = hex => 'rgb(' + [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16)).join(', ') + ')';

test('the phone says "Deelname is anoniem" with the lock and the green of the beamer, without a pill', async ({ academyPage: page, academyOrigin, request, browser }) => {
  const { course, code } = await liveCourse(request, academyOrigin);
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(academyOrigin + '/expedities/' + course.id + '/presenteren');
  const beamer = page.locator('.xp-lobby-qr-card .xp-anonymous');
  await expect(beamer).toHaveText('Deelname is anoniem');
  const look = node => node.evaluate(line => ({
    icon: [...line.querySelectorAll('svg path')].map(path => path.getAttribute('d')),
    colour: getComputedStyle(line).color,
    background: getComputedStyle(line).backgroundColor,
    padding: getComputedStyle(line).padding,
  }));
  const onBeamer = await look(beamer);

  const context = await browser.newContext(PHONE);
  try {
    const phone = await context.newPage();
    await phone.goto(academyOrigin + '/doe-mee/' + code);
    const line = phone.locator('.xl-welcome-card .xl-anonymous');
    await expect(line).toHaveText('Deelname is anoniem');
    await expect(line.locator('svg')).toHaveAttribute('aria-hidden', 'true');
    const onPhone = await look(line);
    expect(onPhone.icon).toEqual(onBeamer.icon);
    expect(onPhone.icon.length).toBeGreaterThan(0);
    expect(onPhone.colour).toBe(onBeamer.colour);
    expect(onPhone.background).toBe('rgba(0, 0, 0, 0)');
    expect(onPhone.padding).toBe('0px');
    // The icon sits on the line of the text, at the size of a phone.
    const [icon, text] = await Promise.all([line.locator('svg').boundingBox(), line.boundingBox()]);
    expect(icon.height).toBeLessThanOrEqual(text.height);
    expect(Math.abs(icon.y + icon.height / 2 - (text.y + text.height / 2))).toBeLessThan(2);
  } finally { await context.close(); }
});

test('the translation preview explains original text and keeps old translations out until reused', async ({ academyPage: page, academyOrigin, request }) => {
  const draft = Model.createExpeditionPreset('blank', 'Vertalen', 'nl');
  draft.enabledLanguages = ['nl', 'de'];
  draft.startPage.title = { nl: 'Het pad', de: 'Der Weg', en: '', _review: { de: true } };
  draft.startPage.subtitle = { nl: 'Een begin', de: '', en: '' };
  const created = await request.post(academyOrigin + '/api/elearning/expeditions', { headers: AUTH, data: draft });
  const { expedition } = await created.json();
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(academyOrigin + '/expedities/' + expedition.id + '/bewerken?modus=vertalen&taal=de&filter=alle');

  const title = page.locator('[data-field-key="startPage.title"]');
  await expect(title.locator('textarea')).toHaveValue('');
  await expect(page.locator('.el-tr-row .el-tr-status')).toHaveCount(0);
  await expect(page.locator('#el-tr-progress')).not.toContainText('te controleren');
  await expect(page.locator('#el-tr-preview-fallback')).toContainText('Nederlands');
  await expect(page.locator('#el-tr-preview-stage')).toContainText('Het pad');
  await expect(page.locator('#el-tr-preview-stage')).not.toContainText('Der Weg');

  // The untranslated subtitle shows in Dutch in the preview, marked as Dutch, without a badge.
  await page.locator('.el-tr-row[data-field-key="startPage.subtitle"] textarea').focus();
  const stage = page.locator('#el-tr-preview-stage');
  await expect(stage.getByText('Een begin')).toHaveAttribute('lang', 'nl');
  await expect(stage.getByText('Vertaling incompleet')).toHaveCount(0);
  await expect(stage.locator('.el-tr-fallback-pill')).toHaveCount(0);
  // Typing a translation makes the field done.
  await page.locator('.el-tr-row[data-field-key="startPage.subtitle"] textarea').fill('Ein Anfang');
  await expect(stage.getByText('Ein Anfang')).toHaveAttribute('lang', 'de');
  await title.getByRole('button', { name: 'Vorige vertaling gebruiken' }).click();
  await expect(stage.getByText('Der Weg')).toHaveAttribute('lang', 'de');
});

test('the dishes and the names of the sides have one pair of colours on the phone and the beamer, also with old stored defaults', async ({ academyPage: page, academyOrigin, request, browser }) => {
  // The colours that were the defaults before, as an import could have stored them.
  const { course, code } = await liveCourse(request, academyOrigin, data => { data.colors = { loadText: '#ffb3ab', resourcePan: '#1fe4a9' }; });
  await request.patch(academyOrigin + '/api/elearning/live-sessions/' + code, { headers: AUTH, data: { currentSlideIndex: 1 } });
  const dish = (scope, side) => scope.locator('.xped-balance-dish.is-' + side + ' > path[fill]:not([fill="none"])');

  const context = await browser.newContext(PHONE);
  try {
    const phone = await context.newPage();
    await phone.goto(academyOrigin + '/doe-mee/' + code);
    await phone.locator('.xl-welcome-card .xl-cta-btn').click();
    const picker = phone.locator('.xb-picker');
    await expect(picker).toBeVisible({ timeout: 8000 });
    await expect(dish(picker, 'load')).toHaveAttribute('fill', LOAD);
    await expect(dish(picker, 'resource')).toHaveAttribute('fill', RESOURCE);
    // The chosen tab has the colour of its side, with white letters.
    const load = phone.getByRole('tab', { name: /^Belasting/ });
    await expect(load).toHaveCSS('background-color', rgb(LOAD));
    await expect(load).toHaveCSS('color', 'rgb(255, 255, 255)');
    await expect(load).toHaveCSS('font-weight', '400');
    await phone.getByRole('tab', { name: /^Belastbaarheid/ }).click();
    await expect(phone.getByRole('tab', { name: /^Belastbaarheid/ })).toHaveCSS('background-color', rgb(RESOURCE));
    await expect(load).not.toHaveCSS('background-color', rgb(LOAD));
  } finally { await context.close(); }

  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(academyOrigin + '/expedities/' + course.id + '/presenteren');
  const stage = page.locator('.xp-balance-drawing svg');
  await expect(dish(stage, 'load')).toHaveAttribute('fill', LOAD, { timeout: 8000 });
  await expect(dish(stage, 'resource')).toHaveAttribute('fill', RESOURCE);
  // The names in the corners are tags in the same colours, with white letters that read on the projector.
  for (const [side, colour, name] of [['load', LOAD, 'Belasting'], ['resource', RESOURCE, 'Belastbaarheid']]) {
    const tag = stage.locator('.xped-balance-tag[data-side="' + side + '"]');
    await expect(tag.locator('text')).toHaveText(name);
    await expect(tag.locator('rect')).toHaveAttribute('fill', colour);
    await expect(tag.locator('text')).toHaveAttribute('fill', '#ffffff');
    await expect(tag.locator('text')).toHaveAttribute('font-weight', '500');
    // Measure both in SVG coordinates. WebKit's screen box for a <text> can span the whole drawing.
    await expect.poll(() => tag.evaluate(group => {
      const box = group.querySelector('rect').getBBox();
      const word = group.querySelector('text').getBBox();
      return word.width > 0 && word.x > box.x && word.x + word.width < box.x + box.width
        && Math.abs(word.x + word.width / 2 - box.x - box.width / 2) < 1;
    })).toBe(true);
  }
});

test('in the learner\'s dark appearance a chosen tab keeps white letters on its side colour', async ({ academyOrigin, browser, request }) => {
  const draft = Model.createExpeditionPreset('blank', 'Donker', 'nl');
  draft.modules[0].steps[0].blocks = [Object.assign(Model.createBlock('balance_scale'), { id: 'blk_balance' })];
  const { expedition } = await (await request.post(academyOrigin + '/api/elearning/expeditions', { headers: AUTH, data: draft })).json();
  const { share } = await (await request.post(academyOrigin + '/api/elearning/expeditions/' + expedition.id + '/sharing', {
    headers: AUTH, data: { action: 'update_public', enabled: true, collectResponses: false } })).json();
  const context = await browser.newContext({ ...PHONE, colorScheme: 'dark' });
  try {
    const page = await context.newPage();
    await page.goto(academyOrigin + '/start/' + share.token);
    await page.getByRole('button', { name: 'Start de xPEDitie' }).click();
    await expect(page.locator('body')).toHaveAttribute('data-learner-appearance', 'dark');
    for (const [name, colour] of [['Belasting', LOAD], ['Belastbaarheid', RESOURCE]]) {
      const tab = page.getByRole('tab', { name: new RegExp('^' + name) });
      await tab.click();
      await expect(tab).toHaveCSS('background-color', rgb(colour));
      await expect(tab).toHaveCSS('color', 'rgb(255, 255, 255)');
    }
    // The dishes keep their colours on the dark page.
    await expect(page.locator('.xped-balance-dish.is-load > path[fill]:not([fill="none"])')).toHaveAttribute('fill', LOAD);
  } finally { await context.close(); }
});
