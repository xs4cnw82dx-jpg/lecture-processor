const { test, expect, signIn } = require('./helpers/academy-service');
const Model = require('../static/js/elearning-model');

const AUTH = { Authorization: 'Bearer academy-preview-token' };
const text = nl => ({ nl, de: '', en: '' });
const NAME = 'Sterk aan het werk: pijn, belasting en herstel in de bouw, de zorg, de logistiek en de schoonmaak';

async function makeCourse(request, origin, extra = {}) {
  const block = type => Model.createBlock(type);
  const course = {
    title: NAME, defaultLanguage: 'nl', enabledLanguages: ['nl', 'de'], deliveryMode: 'hybrid',
    modules: [
      { id: 'mod_a', title: text('Hard werk, slim alarm'), steps: [
        { id: 'stp_a', title: text('Het verhaal van Mark op vrijdagmiddag na een lange week'), authorNotes: 'Nabespreken', blocks: [block('richtext')] },
        { id: 'stp_b', title: text('Pijn is een alarm, geen schademeter'), blocks: [block('mcq')] },
        { id: 'stp_c', title: text('Scans, slijtage en de autoband-misvatting'), blocks: [block('hotspot')] },
      ] },
      { id: 'mod_b', title: text('Hoe sterk is jouw rug echt?'), steps: [
        { id: 'stp_d', title: text('Anatomie-lesje'), blocks: [block('richtext')] },
        { id: 'stp_e', title: text('De Poortwachter in je ruggenmerg'), blocks: [block('richtext')] },
      ] },
    ],
    ...extra,
  };
  const response = await request.post(origin + '/api/elearning/expeditions', { headers: AUTH, data: course });
  expect(response.ok()).toBeTruthy();
  return (await response.json()).expedition;
}

async function readCourse(request, origin, id) {
  return (await (await request.get(origin + '/api/elearning/expeditions/' + id, { headers: AUTH })).json()).expedition;
}

// The language of the Studio, as a returning author who already chose it.
async function speak(page, origin, language) {
  await page.context().addCookies([{ name: 'xped-language', value: language, url: origin }]);
  await page.addInitScript(lang => sessionStorage.setItem('xped-language-checked:studio-owner', lang), language);
}

const focusedIs = (page, selector) => page.evaluate(sel => document.activeElement === document.querySelector(sel), selector);

for (const [width, language] of [[1024, 'nl'], [1024, 'de'], [1280, 'de'], [1512, 'nl']]) {
  test(`the top bar keeps every mode tab clickable and shortens a long name at ${width}px (${language})`, async ({ academyPage: page, academyOrigin, request }) => {
    const course = await makeCourse(request, academyOrigin);
    await speak(page, academyOrigin, language);
    await page.setViewportSize({ width, height: 800 });
    await page.goto(academyOrigin + '/expedities/' + course.id + '/bewerken?step=stp_a');
    await expect(page.locator('#el-present-btn')).toBeVisible();
    await expect(page.locator('#el-share-btn')).toBeVisible();
    await expect(page.locator('#el-save-state')).not.toHaveText(/…$/);

    // Each mode tab is what a click at its centre reaches, and nothing in the bar covers another part of it.
    for (const tab of await page.locator('.el-mode-tab').all()) {
      expect(await tab.evaluate(node => {
        const box = node.getBoundingClientRect();
        return node.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
      })).toBe(true);
    }
    const boxes = await page.locator('.el-topbar').evaluate(bar => ['#el-back-link', '#el-title-shown', '#el-save-state', '.el-mode-tabs',
      '#el-edit-lang-host .el-dd-trigger', '#el-undo-btn', '#el-present-btn', '#el-share-btn']
      .map(selector => { const { x, width, top, bottom } = bar.querySelector(selector).getBoundingClientRect(); return { selector, x, right: x + width, top, bottom }; }));
    for (const [index, one] of boxes.entries()) {
      expect(one.x, one.selector).toBeGreaterThanOrEqual(0);
      expect(one.right, one.selector).toBeLessThanOrEqual(width);
      for (const other of boxes.slice(index + 1)) {
        const apart = one.right <= other.x + 1 || other.right <= one.x + 1 || one.bottom <= other.top + 1 || other.bottom <= one.top + 1;
        expect(apart, one.selector + ' and ' + other.selector).toBe(true);
      }
    }

    // The name ends in "…" in its room; pointing at it shows the whole name, writing in it shows the field itself.
    const shown = page.locator('#el-title-shown');
    await expect(shown).toHaveText(NAME);
    expect(await shown.evaluate(node => node.scrollWidth > node.clientWidth && getComputedStyle(node).textOverflow === 'ellipsis')).toBe(true);
    expect((await shown.boundingBox()).width).toBeGreaterThan(60);
    await page.locator('#el-exp-title').hover();
    await expect(page.locator('#academy-control-tip')).toHaveText(NAME);
    await page.locator('#el-exp-title').click();
    await expect(shown).toHaveCSS('visibility', 'hidden');
    await expect(page.locator('#academy-control-tip')).toBeHidden();

    // Presenting shows its name, which says what it does next to Voorbeeld.
    const present = page.getByRole('link', { name: language === 'de' ? 'Präsentieren' : 'Presenteren' });
    await expect(present).toBeVisible();
    expect(await present.locator('.el-present-name').evaluate(node => node.getBoundingClientRect().width > 40 && node.scrollWidth <= node.clientWidth)).toBe(true);

    // Switching modes leaves the mode tabs where they are.
    const tabsAt = () => page.locator('.el-mode-tabs').evaluate(node => Math.round(node.getBoundingClientRect().x));
    const where = [await tabsAt()];
    for (const mode of ['translate', 'preview', 'edit']) {
      await page.locator('.el-mode-tab[data-mode="' + mode + '"]').click();
      await expect(page.locator('.el-mode-tab[data-mode="' + mode + '"]')).toHaveAttribute('aria-selected', 'true');
      where.push(await tabsAt());
    }
    expect(new Set(where).size, where.join()).toBe(1);
    // Translation has an independent history. Preview leaves these tools out of the keyboard order.
    await page.locator('.el-mode-tab[data-mode="translate"]').click();
    const undo = page.locator('#el-undo-btn');
    await expect(undo).toBeVisible();
    await expect(undo).toBeDisabled();
    expect(await undo.evaluate(node => node.inert)).toBe(false);
    await page.locator('.el-mode-tab[data-mode="preview"]').click();
    await expect(undo).toBeHidden();
    expect(await page.locator('#el-undo-btn').evaluate(node => node.inert)).toBe(true);
  });
}

test('at 1024px in German a long save state stands under the name and leaves the name its room', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await makeCourse(request, academyOrigin);
  await speak(page, academyOrigin, 'de');
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.goto(academyOrigin + '/expedities/' + course.id + '/bewerken');
  await expect(page.locator('#el-save-state')).toHaveText('Gespeichert');
  const second = await page.context().newPage();
  await signIn(second, academyOrigin);
  await second.setViewportSize({ width: 1024, height: 768 });
  await second.goto(academyOrigin + '/expedities/' + course.id + '/bewerken');
  await expect(second.locator('#el-save-state')).toHaveText('Anderswo geöffnet');
  const boxes = await second.evaluate(() => {
    const box = id => document.getElementById(id).getBoundingClientRect();
    return { name: box('el-title-shown'), state: box('el-save-state'), tabs: document.querySelector('.el-mode-tabs').getBoundingClientRect() };
  });
  expect(boxes.name.width).toBeGreaterThan(120);
  expect(boxes.state.top).toBeGreaterThanOrEqual(boxes.name.bottom - 2);
  expect(boxes.state.right).toBeLessThanOrEqual(boxes.tabs.left);
  expect(boxes.name.right).toBeLessThanOrEqual(boxes.tabs.left);
});

test('with forced colours the name in the bar is drawn once, by its field', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await makeCourse(request, academyOrigin);
  await page.emulateMedia({ forcedColors: 'active' });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(academyOrigin + '/expedities/' + course.id + '/bewerken');
  await expect(page.locator('#el-title-shown')).toHaveCSS('visibility', 'hidden');
  expect(await page.locator('#el-exp-title').evaluate(node => getComputedStyle(node).color)).not.toMatch(/rgba\(.*, 0\)$/);
});

test('the dot between the visibility and the save state stays outside a save state in colour', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await makeCourse(request, academyOrigin);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(academyOrigin + '/expedities/' + course.id + '/bewerken');
  await expect(page.locator('#el-save-state')).toHaveText('Opgeslagen');
  const second = await page.context().newPage();
  await signIn(second, academyOrigin);
  await second.setViewportSize({ width: 1280, height: 800 });
  await second.goto(academyOrigin + '/expedities/' + course.id + '/bewerken');
  const chip = second.locator('#el-save-state');
  await expect(chip).toHaveText('Elders geopend');
  const parts = await second.evaluate(() => {
    const status = document.getElementById('el-save-state');
    return {
      dot: getComputedStyle(document.getElementById('el-share-visibility'), '::after').content,
      inside: getComputedStyle(status, '::before').content,
      tinted: getComputedStyle(status).backgroundColor !== 'rgba(0, 0, 0, 0)',
    };
  });
  expect(parts.dot).toMatch(/^"·"/);
  expect(parts).toMatchObject({ inside: 'none', tinted: true });
  // In Vertalen the bar has no save state of its own, and no dot either.
  await second.getByRole('tab', { name: 'Vertalen' }).click();
  await expect(chip).toBeHidden();
  expect(await second.evaluate(() => getComputedStyle(document.getElementById('el-share-visibility'), '::after').content)).toBe('none');
});

test('the mode tabs are one Tab stop: the arrow keys move between them and Enter opens one', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await makeCourse(request, academyOrigin);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(academyOrigin + '/expedities/' + course.id + '/bewerken?step=stp_a');
  const tabs = page.getByRole('tablist', { name: 'Werkruimte' }).getByRole('tab');
  await expect(tabs).toHaveCount(3);
  await expect(page.getByRole('main', { name: 'Maken' })).toBeVisible();
  expect(await tabs.evaluateAll(nodes => nodes.map(node => node.tabIndex))).toEqual([0, -1, -1]);

  await tabs.nth(0).focus();
  await page.keyboard.press('ArrowRight');
  await expect(tabs.nth(1)).toBeFocused();
  await expect(tabs.nth(0)).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('End');
  await expect(tabs.nth(2)).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(tabs.nth(0)).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(tabs.nth(2)).toBeFocused();
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tabpanel', { name: 'Vertalen' })).toBeVisible();
  await expect(tabs.nth(1)).toBeFocused();
  expect(await tabs.evaluateAll(nodes => nodes.map(node => node.tabIndex))).toEqual([-1, 0, -1]);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Space');
  await expect(page.getByRole('tabpanel', { name: 'Voorbeeld' })).toBeVisible();
});

test('the keyboard passes a step in one Tab stop, stays on a step it chooses and reaches its colour and move buttons', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await makeCourse(request, academyOrigin);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(academyOrigin + '/expedities/' + course.id + '/bewerken?step=stp_b');
  await expect(page.locator('.el-step-row[data-step-id="stp_b"]')).toHaveAttribute('aria-current', 'step');

  // From the first step: past the chosen step's colour, name and move buttons, then straight to the next name.
  await page.locator('.el-step-row[data-step-id="stp_a"]').focus();
  const order = [];
  for (let press = 0; press < 5; press++) {
    await page.keyboard.press('Tab');
    order.push(await page.evaluate(() => {
      const node = document.activeElement;
      return node.dataset.stepId || node.dataset.colorFor || (node.dataset.moveStep && node.dataset.moveStep + ':' + node.dataset.dir) || node.className;
    }));
  }
  expect(order).toEqual(['step:stp_b', 'stp_b', 'stp_b:up', 'stp_b:down', 'stp_c']);

  // Enter chooses the step; the keyboard stays on it and its colour button is the stop before it.
  await page.keyboard.press('Enter');
  await expect(page.locator('.el-step-row[data-step-id="stp_c"]')).toHaveAttribute('aria-current', 'step');
  expect(await focusedIs(page, '.el-step-row[data-step-id="stp_c"]')).toBe(true);
  await page.keyboard.press('Shift+Tab');
  expect(await focusedIs(page, '[data-color-for="step:stp_c"]')).toBe(true);

  // The colour menu takes the keyboard: the arrow keys move, Escape and Tab return to the button, Enter chooses.
  const menu = page.getByRole('menu', { name: 'Kies kleurthema' });
  await page.keyboard.press('Enter');
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('menuitemradio', { name: 'Zelfde als station' })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(menu.getByRole('menuitemradio').nth(1)).toBeFocused();
  await page.keyboard.press('End');
  await expect(menu.getByRole('menuitemradio').last()).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  expect(await focusedIs(page, '[data-color-for="step:stp_c"]')).toBe(true);
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await expect(menu).toHaveCount(0);
  expect(await focusedIs(page, '[data-color-for="step:stp_c"]')).toBe(true);
  await page.keyboard.press('Enter');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect(menu.getByRole('menuitemradio').nth(2)).toBeFocused();
  const chosen = await menu.getByRole('menuitemradio').nth(2).textContent();
  await page.keyboard.press('Enter');
  await expect(menu).toHaveCount(0);
  await expect(page.locator('[data-color-for="step:stp_c"] .xped-domain-dot')).toHaveClass(/domain-psycho/);
  expect(chosen).toMatch(/^Psychologisch/);
  expect(await focusedIs(page, '[data-color-for="step:stp_c"]')).toBe(true);
  await expect.poll(async () => (await readCourse(request, academyOrigin, course.id)).modules[0].steps[2].domain).toBe('psycho');
});

test('the colour menu of a step is as tall as its colours and opens beside its dot', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await makeCourse(request, academyOrigin);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(academyOrigin + '/expedities/' + course.id + '/bewerken?step=stp_b');
  const dot = page.locator('[data-color-for="step:stp_b"]');
  await dot.click();
  const menu = page.getByRole('menu', { name: 'Kies kleurthema' });
  await expect(menu).toBeVisible();
  const items = menu.getByRole('menuitemradio');
  await expect(items).toHaveCount(6);
  const box = await menu.boundingBox();
  const anchor = await dot.boundingBox();
  const last = await items.last().boundingBox();
  expect(box.height).toBeLessThan(320);
  expect(last.y + last.height).toBeLessThanOrEqual(box.y + box.height);
  expect(box.y + box.height).toBeLessThanOrEqual(800);
  expect(Math.abs(box.y - (anchor.y + anchor.height))).toBeLessThan(24);
});

test('step names use the whole row: the move buttons come up over the end of the row under the pointer', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await makeCourse(request, academyOrigin);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(academyOrigin + '/expedities/' + course.id + '/bewerken?step=stp_b');
  for (const id of ['stp_a', 'stp_b']) {
    const line = page.locator('.el-step-line[data-line-step-id="' + id + '"]');
    const room = await line.evaluate(node => node.getBoundingClientRect().right - node.querySelector('.el-step-row').getBoundingClientRect().right);
    expect(room, id).toBeLessThanOrEqual(4);
  }
  const moves = page.locator('.el-step-line[data-line-step-id="stp_a"] > .el-rail-move');
  await expect(moves).toHaveCSS('opacity', '0');
  await page.locator('.el-step-row[data-step-id="stp_a"]').hover();
  await expect(moves).toHaveCSS('opacity', '1');
  // They stop before the note at the end of the row.
  const ends = await page.locator('.el-step-line[data-line-step-id="stp_a"]').evaluate(line => ({
    moves: line.querySelector(':scope > .el-rail-move').getBoundingClientRect().right,
    note: line.querySelector('.el-note-icon').getBoundingClientRect().left,
  }));
  expect(ends.moves).toBeLessThanOrEqual(ends.note);
  // On the chosen step they come up when the keyboard reaches them, not while it is on the name.
  const chosen = page.locator('.el-step-line[data-line-step-id="stp_b"] > .el-rail-move');
  await page.mouse.move(700, 500);
  await page.locator('.el-step-row[data-step-id="stp_b"]').focus();
  await expect(chosen).toHaveCSS('opacity', '0');
  await page.locator('[data-move-step="stp_b"][data-dir="up"]').focus();
  await expect(chosen).toHaveCSS('opacity', '1');
  await page.locator('[data-move-step="stp_a"][data-dir="down"]').click();
  await expect.poll(async () => (await readCourse(request, academyOrigin, course.id)).modules[0].steps.map(step => step.id)).toEqual(['stp_b', 'stp_a', 'stp_c']);
});

test('a point on a picture has its name and its icon buttons on one line', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await makeCourse(request, academyOrigin);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(academyOrigin + '/expedities/' + course.id + '/bewerken?step=stp_a');
  // Choosing the step in the outline chooses its picture with points, and shows the settings of its points.
  await page.locator('.el-step-row[data-step-id="stp_c"]').click();
  const card = page.locator('#el-inspector .el-insp-card[data-pin-id]').first();
  await expect(card).toBeVisible();
  const head = card.locator('.el-insp-card-head');
  const name = head.getByRole('button', { name: 'Punt 1', exact: true });
  const remove = head.getByRole('button', { name: 'Punt 1 verwijderen' });
  await expect(head.getByRole('button', { name: 'Punt 1 omhoog' })).toBeDisabled();
  const rows = await head.locator('button').evaluateAll(nodes => nodes.map(node => { const box = node.getBoundingClientRect(); return [Math.round(box.top), Math.round(box.height)]; }));
  expect(new Set(rows.map(row => row.join())).size).toBe(1);
  expect(await name.evaluate(node => node.getBoundingClientRect().height)).toBeLessThan(40);
  const before = (await readCourse(request, academyOrigin, course.id)).modules[0].steps[2].blocks[0].data.pins.length;
  await remove.click();
  await expect.poll(async () => (await readCourse(request, academyOrigin, course.id)).modules[0].steps[2].blocks[0].data.pins.length).toBe(before - 1);
});

test('the kind of question reads in full in its field and explains itself in the list', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await makeCourse(request, academyOrigin);
  await speak(page, academyOrigin, 'de');
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(academyOrigin + '/expedities/' + course.id + '/bewerken?step=stp_a');
  await page.locator('.el-step-row[data-step-id="stp_b"]').click();
  const kind = page.locator('#el-inspector').getByRole('button', { name: 'Fragetyp' });
  await expect(kind).toHaveText(/Umfrage/);
  expect(await kind.locator('.el-dd-label').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  await kind.click();
  await expect(page.getByRole('option', { name: /Wissensfrage/ })).toContainText('Mit einer richtigen Antwort');
  await page.getByRole('option', { name: /Wissensfrage/ }).click();
  await expect(kind).toHaveText(/Wissensfrage/);
  await expect.poll(async () => (await readCourse(request, academyOrigin, course.id)).modules[0].steps[1].blocks[0].data.graded).toBe(true);
});

test('Vertalen in German names an answer\'s text and heads its live preview like the texts beside it', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await makeCourse(request, academyOrigin);
  await speak(page, academyOrigin, 'de');
  await page.setViewportSize({ width: 1512, height: 900 });
  await page.goto(academyOrigin + '/expedities/' + course.id + '/bewerken?modus=vertalen');
  await expect(page.locator('#el-translate-rows')).toContainText('Option 1 · Beschriftung');
  await expect(page.locator('#el-translate-rows')).not.toContainText('Etikettierung');
  const label = page.locator('.el-tr-preview-label > span').first();
  expect(await label.evaluate(node => node.innerText)).toBe('Live-Schrittvorschau');
});

test('a translator\'s bar shows the Academy and the name of the expedition in full when there is room', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await makeCourse(request, academyOrigin, { title: 'Sterk aan het werk' });
  const invitation = await request.post(academyOrigin + '/api/elearning/expeditions/' + course.id + '/sharing', {
    headers: AUTH, data: { action: 'create_grant', role: 'translate', targetLanguage: 'de' },
  });
  expect(invitation.ok()).toBe(true);
  const { grant } = await invitation.json();
  for (const width of [1280, 1512]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(academyOrigin + grant.urlPath);
    await expect(page.locator('#el-mode-translate')).toBeVisible();
    // The link opens this translation only: the bar shows the Academy's logo, with no way into the studio.
    await expect(page.locator('.el-grant-brand')).toBeVisible();
    await expect(page.locator('#el-back-link')).toBeHidden();
    await expect(page.locator('.el-topbar').getByRole('link')).toHaveCount(0);
    const name = page.locator('#el-title-shown');
    await expect(name).toBeVisible();
    expect(await name.evaluate(item => item.scrollWidth <= item.clientWidth), 'name at ' + width).toBe(true);
    await expect(name).toHaveText('Sterk aan het werk');
  }
});

test('the end cards show their sample lines in the language of the course, not of the editor', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await makeCourse(request, academyOrigin);
  await speak(page, academyOrigin, 'de');
  // What the editor sends to the card maker is what the preview draws.
  await page.addInitScript(() => {
    window.__cards = [];
    let maker;
    Object.defineProperty(window, 'XpedSummaryCard', {
      configurable: true,
      get: () => maker,
      set(value) {
        const make = value.makeCards;
        maker = Object.assign(value, { makeCards(content) { window.__cards.push(JSON.parse(JSON.stringify(content))); return make.apply(this, arguments); } });
      },
    });
  });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(academyOrigin + '/expedities/' + course.id + '/bewerken?step=stp_a');
  await page.locator('#el-nav-end-cards').click();
  await expect.poll(() => page.evaluate(() => window.__cards.length)).toBeGreaterThan(0);
  const content = await page.evaluate(() => window.__cards.at(-1));
  expect(content.lang).toBe('nl');
  expect(content.points).toEqual(['Hier komt je eerste kernpunt.']);
  expect(content.help[0].name).toBe('Hier komt de eerste hulpregel.');
  expect(content.answers[0].items).toEqual(['Voorbeeldantwoord']);
});

test('the step settings never show two lines above Klaar', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await makeCourse(request, academyOrigin);
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(academyOrigin + '/expedities/' + course.id + '/bewerken?step=stp_b');
  await page.getByRole('button', { name: 'Instellingen van deze stap' }).click();
  const dialog = page.locator('#ac-step-dialog');
  await expect(dialog).toBeVisible();
  const footer = dialog.locator('.el-dialog-body > .el-dash-actions');
  const line = () => footer.evaluate(node => getComputedStyle(node).borderTopColor);
  const body = dialog.locator('.el-dialog-body');
  expect(await body.evaluate(node => node.scrollHeight > node.clientHeight + 40)).toBe(true);
  // While more settings follow, Klaar has no line of its own; the settings fade out under the space above it.
  expect(await line()).toMatch(/rgba\(.*, 0\)$/);
  await body.evaluate(node => { node.scrollTop = node.scrollHeight; });
  // At the end its line closes the last section, which has none of its own.
  await expect.poll(line).not.toMatch(/rgba\(.*, 0\)$/);
  expect(await dialog.locator('#ac-step-dialog-body > section').last().evaluate(node => getComputedStyle(node).borderBottomWidth)).toBe('0px');
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test('fields are at least 16px, so Safari does not zoom in, and the outline\'s colour dots are a finger wide', async ({ academyPage: page, academyOrigin, request }) => {
    const course = await makeCourse(request, academyOrigin);
    await page.goto(academyOrigin + '/expedities/' + course.id + '/bewerken?step=stp_a');
    await page.locator('#ac-small-go').click();
    await expect(page.locator('#el-canvas-card .el-inline-edit').first()).toBeVisible();
    const small = () => page.evaluate(() => [...document.querySelectorAll('input:not([type=checkbox], [type=radio], [type=range], [type=hidden]), textarea, select, [contenteditable]:not([contenteditable=false])')]
      .filter(node => node.getClientRects().length && parseFloat(getComputedStyle(node).fontSize) < 16)
      .map(node => (node.id || node.className) + ' ' + getComputedStyle(node).fontSize));
    expect(await small()).toEqual([]);
    await page.locator('.el-pane-btn[data-pane="inspector"]').click();
    expect(await small()).toEqual([]);
    await page.locator('.el-pane-btn[data-pane="outline"]').click();
    const dots = await page.locator('.el-outline-rail .el-dot-trigger').evaluateAll(nodes => nodes.map(node => { const box = node.getBoundingClientRect(); return [box.width, box.height]; }));
    expect(dots.length).toBeGreaterThan(4);
    for (const [width, height] of dots) {
      expect(width).toBeGreaterThanOrEqual(44);
      expect(height).toBeGreaterThanOrEqual(44);
    }
  });
});

test.describe('on a touch tablet beside the canvas', () => {
  test.use({ viewport: { width: 1180, height: 820 }, isMobile: true, hasTouch: true });

  test('only the chosen step and its station show their move buttons, so every name keeps its row', async ({ academyPage: page, academyOrigin, request }) => {
    const course = await makeCourse(request, academyOrigin);
    await page.goto(academyOrigin + '/expedities/' + course.id + '/bewerken?step=stp_b');
    await expect(page.locator('.el-step-row[data-step-id="stp_b"]')).toHaveAttribute('aria-current', 'step');
    const widths = await page.locator('.el-outline-rail').evaluate(rail => ({
      steps: [...rail.querySelectorAll('.el-step-title')].map(node => node.getBoundingClientRect().width),
      stations: [...rail.querySelectorAll('.el-module-title-btn')].map(node => node.getBoundingClientRect().width),
    }));
    for (const width of [...widths.steps, ...widths.stations]) expect(width).toBeGreaterThan(80);
    // The chosen step's buttons are a finger wide; the others stay in reach of a screen reader.
    const chosen = page.getByRole('button', { name: 'Stap Pijn is een alarm, geen schademeter omlaag verplaatsen' });
    await expect(chosen).toBeVisible();
    expect((await chosen.boundingBox()).width).toBeGreaterThanOrEqual(44);
    await expect(page.getByRole('button', { name: 'Stap Anatomie-lesje omlaag verplaatsen' })).toHaveCount(1);
    await chosen.tap();
    await expect.poll(async () => (await readCourse(request, academyOrigin, course.id)).modules[0].steps.map(step => step.id)).toEqual(['stp_a', 'stp_c', 'stp_b']);
  });
});
