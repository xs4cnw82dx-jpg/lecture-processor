// Statements that turn into their positive counterpart: making them, turning them, presenting them.
const { test, expect, signIn } = require('./helpers/academy-service');
const Model = require('../static/js/elearning-model');

const AUTH = { Authorization: 'Bearer academy-preview-token' };
const text = nl => ({ nl, de: '', en: '' });

async function createCourse(request, origin, stepBlocks, change) {
  const draft = Model.createExpeditionPreset('blank', 'Taal over pijn', 'nl');
  const first = draft.modules[0].steps[0];
  draft.modules[0].steps = stepBlocks.map((blocks, index) => Object.assign({}, first, { id: 'stp_' + index, title: text('Stap ' + (index + 1)), blocks }));
  if (change) change(draft);
  const response = await request.post(origin + '/api/elearning/expeditions', { headers: AUTH, data: draft });
  expect(response.ok(), await response.text()).toBe(true);
  const course = (await response.json()).expedition;
  const api = origin + '/api/elearning/expeditions/' + course.id;
  return {
    course,
    url: origin + '/expedities/' + course.id,
    editor: origin + '/expedities/' + course.id + '/bewerken?module=' + course.modules[0].id + '&step=stp_0',
    steps: async () => (await (await request.get(api, { headers: AUTH })).json()).expedition.modules[0].steps,
    async start() {
      const response = await request.post(api + '/sharing', { headers: AUTH, data: { action: 'update_public', enabled: true, collectResponses: false } });
      return origin + '/start/' + (await response.json()).share.token;
    },
  };
}
const pressed = buttons => buttons.evaluateAll(all => all.map(button => button.getAttribute('aria-pressed') === 'true'));
// How much of the border is blue, from 0 to 1, and whether the check has closed it.
const blue = page => page.locator('.xped-flip-line path').first().evaluate(path => Math.round((1 - parseFloat(getComputedStyle(path).strokeDashoffset) / 100.5) * 100) / 100);
const closed = page => page.locator('.xped-flip-done').evaluate(check => check.getBoundingClientRect().width > 20);
const noSidewaysScroll = page => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

test('a maker finds the block, sees an example and adds, changes, moves and removes statements', async ({ academyPage: page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const { editor, steps } = await createCourse(request, academyOrigin, [[], []]);
  await page.goto(editor);
  await page.getByRole('button', { name: /^Deze stap opbouwen/ }).click();
  const picker = page.locator('#el-block-picker-dialog');
  await picker.getByRole('searchbox').fill('nocebo');
  await picker.locator('[data-picker-key="statement_flip"]').click();
  await expect(picker.getByText('Mijn spieren zijn zwak')).toBeVisible();
  await picker.locator('#el-picker-insert').click();

  const canvas = page.locator('#el-canvas-card');
  const box = name => canvas.getByRole('textbox', { name, exact: true });
  await expect(box('Negatieve uitspraak 1')).toHaveText('Ik sta scheef');
  await expect(box('Positieve tegenhanger 1')).toHaveText('Elk lijf is anders, dit betekent niet dat het verkeerd is.');
  await box('Kop van de positieve kant').fill('Zo kan het ook');
  await box('Negatieve uitspraak 2').fill('Ik ben zwak');
  await box('Positieve tegenhanger 2').fill('Je wordt sterker.');
  await page.keyboard.press('Tab');

  const panel = page.locator('#el-inspector-body');
  await panel.getByRole('button', { name: '+ Uitspraak toevoegen' }).click();
  await expect(box('Negatieve uitspraak 5')).toBeFocused();
  await page.keyboard.type('Ik ben te oud');
  await box('Positieve tegenhanger 5').fill('Bewegen helpt op elke leeftijd.');
  await page.keyboard.press('Tab');
  await panel.getByRole('button', { name: /omhoog.*Uitspraak 5|Uitspraak 5.*omhoog/i }).click();
  await panel.getByRole('button', { name: /verwijder.*Uitspraak 1|Uitspraak 1.*verwijder/i }).click();
  const order = ['Ik ben zwak', 'Mijn knie heeft slijtage', 'Ik ben te oud', 'Mijn bekken of rug is instabiel'];
  const stored = async () => (await steps())[0].blocks[0]?.data;
  await expect.poll(async () => (await stored())?.items.map(pair => pair.label.nl), { timeout: 15_000 }).toEqual(order);
  await page.locator('.ac-toast').filter({ hasText: 'Uitspraak verwijderd.' }).getByRole('button', { name: 'Ongedaan maken' }).click();
  await expect.poll(async () => (await stored()).items.map(pair => pair.label.nl), { timeout: 15_000 }).toEqual(['Ik sta scheef', ...order]);

  await page.reload();
  await expect(box('Negatieve uitspraak 2')).toHaveText('Ik ben zwak');
  await expect(box('Positieve tegenhanger 2')).toHaveText('Je wordt sterker.');
  await expect(box('Kop van de positieve kant')).toHaveText('Zo kan het ook');
  expect((await stored()).positiveTitle.nl).toBe('Zo kan het ook');
});

test('a copied block keeps its own statements and works in the preview', async ({ academyPage: page, academyOrigin, request }) => {
  const { editor, steps } = await createCourse(request, academyOrigin, [[Model.createBlock('statement_flip')], []]);
  await page.goto(editor);
  const canvas = page.locator('#el-canvas-card');
  await canvas.getByRole('button', { name: 'Blok dupliceren' }).click();
  await expect(canvas.locator('[data-wrap-block-id]')).toHaveCount(2);
  await canvas.getByRole('textbox', { name: 'Negatieve uitspraak 1', exact: true }).last().fill('Alleen in de kopie');
  await page.keyboard.press('Tab');
  await expect.poll(async () => (await steps())[0].blocks.map(block => block.data.items[0].label.nl), { timeout: 15_000 })
    .toEqual(['Ik sta scheef', 'Alleen in de kopie']);
  await page.locator('#el-mode-tab-preview').click();
  const statement = page.getByRole('button', { name: 'Alleen in de kopie' });
  await statement.click();
  await expect(page.getByRole('button', { name: 'Elk lijf is anders, dit betekent niet dat het verkeerd is.' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: 'Ik sta scheef' })).toHaveAttribute('aria-pressed', 'false');
});

test('translating a counterpart shows that side in the preview', async ({ academyPage: page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { course, url } = await createCourse(request, academyOrigin, [[Model.createBlock('statement_flip')]], draft => { draft.enabledLanguages = ['nl', 'de']; });
  const block = course.modules[0].steps[0].blocks[0];
  const key = 'mod.' + course.modules[0].id + '.stp.stp_0.blk.' + block.id + '.items.' + block.data.items[0].id + '.';
  await page.goto(url + '/bewerken?modus=vertalen&taal=de&veld=' + key + 'detail');
  await expect(page.locator('[data-field-key="' + key + 'detail"] textarea')).toBeFocused();
  await expect(page.locator('.xped-flip-btn').first()).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.xped-flip-btn').nth(1)).toHaveAttribute('aria-pressed', 'false');
});

test('a participant turns statements with the mouse and the keyboard, each on its own', async ({ academyPage: page, academyOrigin, request }) => {
  const unfinished = Model.createBlock('statement_flip');
  unfinished.data.items.push({ id: 'opt_half', label: text('Zonder tegenhanger'), detail: text('') });
  const { start } = await createCourse(request, academyOrigin, [[unfinished]]);
  await page.goto(await start());
  await page.getByRole('button', { name: 'Start de xPEDitie' }).click();
  await expect(page.getByText('Klik op een blokje.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Negatieve uitspraken/gedachten' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Positieve uitspraken/gedachten' })).toBeVisible();
  const buttons = page.locator('.xped-flip-btn');
  await expect(buttons).toHaveCount(4);
  const heights = () => buttons.evaluateAll(all => all.map(button => button.getBoundingClientRect().height));
  const before = await heights();
  expect(Math.min(...before)).toBeGreaterThanOrEqual(58);

  await page.getByRole('button', { name: 'Mijn spieren zijn zwak', exact: true }).click();
  const turned = page.getByRole('button', { name: 'Je spieren kunnen sterker worden en we bouwen het op.', exact: true });
  await expect(turned).toHaveAttribute('aria-pressed', 'true');
  expect(await pressed(buttons)).toEqual([false, true, false, false]);
  await expect(page.locator('.xped-block-statement_flip [aria-live="polite"]')).toHaveText('Je spieren kunnen sterker worden en we bouwen het op.');

  await turned.focus();
  await page.keyboard.press('Space');
  await expect(page.getByRole('button', { name: 'Mijn spieren zijn zwak', exact: true })).toHaveAttribute('aria-pressed', 'false');
  await buttons.nth(3).focus();
  await page.keyboard.press('Enter');
  await expect(buttons.nth(3)).toBeFocused();
  expect(await pressed(buttons)).toEqual([false, false, false, true]);
  // The border turns blue bit by bit; a check closes it when all are turned.
  const spoken = page.locator('.xped-block-statement_flip [aria-live="polite"]');
  for (const [index, part] of [[0, 0.5], [1, 0.75]]) {
    await buttons.nth(index).click();
    await expect.poll(() => blue(page)).toBe(part);
    expect(await closed(page)).toBe(false);
  }
  await expect(spoken).not.toContainText('Alle uitspraken');
  await buttons.nth(2).click();
  expect(await pressed(buttons)).toEqual([true, true, true, true]);
  await expect.poll(() => blue(page)).toBe(1);
  await expect.poll(() => closed(page)).toBe(true);
  await expect(spoken).toContainText('Alle uitspraken zijn omgedraaid.');
  await buttons.nth(2).click();
  await expect.poll(() => blue(page)).toBe(0.75);
  await expect.poll(() => closed(page)).toBe(false);
  await buttons.nth(2).click();
  // Turning never makes the page jump.
  expect(await heights()).toEqual(before);
});

for (const width of [320, 390]) test('statements fit a phone of ' + width + ' pixels and turn on a tap', async ({ browser, academyOrigin, request }) => {
  const { start } = await createCourse(request, academyOrigin, [[Model.createBlock('statement_flip')]]);
  const context = await browser.newContext({ viewport: { width, height: 700 }, hasTouch: true, isMobile: true });
  try {
    const page = await context.newPage();
    await page.goto(await start());
    await page.getByRole('button', { name: 'Start de xPEDitie' }).tap();
    const buttons = page.locator('.xped-flip-btn');
    await buttons.first().tap();
    await expect(buttons.first()).toHaveAttribute('aria-pressed', 'true');
    expect(await noSidewaysScroll(page)).toBe(true);
    const boxes = await buttons.evaluateAll(all => all.map(button => button.getBoundingClientRect().toJSON()));
    expect(new Set(boxes.map(box => box.x)).size).toBe(1);
    // No word of a heading is cut in two, also with larger letters.
    const cutWords = () => page.locator('.xped-flip-head > span:last-child').evaluateAll(headings => headings.flatMap(heading => {
      const walker = document.createTreeWalker(heading, NodeFilter.SHOW_TEXT), cut = [];
      while (walker.nextNode()) for (const word of walker.currentNode.data.matchAll(/[\p{L}]+/gu)) {
        const range = document.createRange();
        range.setStart(walker.currentNode, word.index);
        range.setEnd(walker.currentNode, word.index + word[0].length);
        if (new Set([...range.getClientRects()].map(rect => Math.round(rect.top))).size > 1) cut.push(word[0]);
      }
      return cut;
    }));
    expect(await page.locator('.xped-flip-head').allTextContents()).toEqual(['Negatieve uitspraken/gedachten', 'Positieve uitspraken/gedachten']);
    expect(await cutWords()).toEqual([]);
    await page.locator('.xped-flip-head').evaluateAll(heads => heads.forEach(head => { head.style.fontSize = '26px'; }));
    expect(await cutWords()).toEqual([]);
  } finally { await context.close(); }
});

test('the big screen turns statements one by one, the notes follow and a phone has its own list', async ({ academyPage: beamer, academyOrigin, request, browser }) => {
  test.setTimeout(60_000);
  await beamer.setViewportSize({ width: 1440, height: 900 });
  const { url } = await createCourse(request, academyOrigin, [[Model.createBlock('statement_flip')], []]);
  const notes = await beamer.context().newPage();
  await signIn(notes, academyOrigin);
  await notes.goto(url + '/presentator');
  await beamer.goto(url + '/presenteren');
  const code = (await beamer.locator('.xp-qr-code-big').textContent()).replace(/\s/g, '');
  const next = beamer.locator('#xp-btn-next');
  await next.click();
  const counter = beamer.locator('#xp-slide-counter');
  await expect(counter).toHaveText('1 / 2');
  const statements = beamer.locator('.xp-slide .xped-flip-btn');
  await expect(statements).toHaveCount(4);
  const mirrored = notes.locator('#xpn-now .xped-flip-btn');
  await expect(mirrored).toHaveCount(4, { timeout: 8000 });

  // A click on the slide turns any statement and turns it back.
  await statements.nth(2).click();
  await expect.poll(() => pressed(mirrored)).toEqual([false, false, true, false]);
  await statements.nth(2).click();
  await expect.poll(() => pressed(mirrored)).toEqual([false, false, false, false]);
  // "Volgende" turns what the room has not seen yet, and only then goes on.
  await next.click();
  await expect.poll(() => pressed(statements)).toEqual([true, false, false, false]);
  await notes.getByRole('button', { name: 'Volgende', exact: true }).click();
  await expect.poll(() => pressed(statements)).toEqual([true, true, false, false]);
  await expect.poll(() => pressed(mirrored)).toEqual([true, true, false, false]);
  await next.click();
  await expect.poll(() => pressed(statements)).toEqual([true, true, false, true]);
  await expect(counter).toHaveText('1 / 2');

  const context = await browser.newContext({ viewport: { width: 390, height: 700 }, hasTouch: true, isMobile: true });
  try {
    const phone = await context.newPage();
    await phone.goto(academyOrigin + '/doe-mee/' + code);
    await phone.locator('.xl-welcome-card .xl-cta-btn').tap();
    const own = phone.locator('.xped-flip-btn');
    await expect(own).toHaveCount(4);
    await own.nth(2).tap();
    expect(await pressed(own)).toEqual([false, false, true, false]);
    expect(await noSidewaysScroll(phone)).toBe(true);
    // There is something to do on this phone, so it does not say to only look at the big screen.
    const onlyLook = phone.getByText('Op deze dia hoef je niets in te vullen.');
    await expect(onlyLook).toHaveCount(0);
    await next.click();
    await expect(counter).toHaveText('2 / 2');
    await expect(onlyLook).toBeVisible({ timeout: 8000 });
    await expect(own).toHaveCount(0, { timeout: 8000 });
    expect(await pressed(own)).toEqual([]);
    await beamer.locator('#xp-btn-prev').click();
    await expect(own).toHaveCount(4, { timeout: 8000 });
    expect(await pressed(own)).toEqual([false, false, true, false]);
    await expect.poll(() => blue(phone)).toBe(0.25);
  } finally { await context.close(); }
});
