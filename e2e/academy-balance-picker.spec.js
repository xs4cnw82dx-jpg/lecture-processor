// The balance on a phone: tiles per group, a panel under the row of a tapped tile with a score from 1 to 5,
// items of one's own, older answers, the beamer and the posts on the take-home cards.
const { test, expect } = require('./helpers/academy-service');
const { createRequire } = require('node:module');

const Model = createRequire(__filename)('../static/js/elearning-model.js');
const AUTH = { Authorization: 'Bearer academy-preview-token' };
const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 };
const text = nl => ({ nl, de: '', en: '' });

function balanceBlock(change) {
  const block = Object.assign(Model.createBlock('balance_scale'), { id: 'blk_balance' });
  if (change) change(block.data);
  return block;
}
const factor = (block, nl) => block.data.factors.find(item => item.label.nl === nl);

async function createCourse(request, origin, block) {
  const draft = Model.createExpeditionPreset('blank', 'Balans', 'nl');
  draft.modules[0].steps[0].blocks = [block];
  const created = await request.post(origin + '/api/elearning/expeditions', { headers: AUTH, data: draft });
  expect(created.ok(), await created.text()).toBe(true);
  return (await created.json()).expedition;
}

async function liveSession(request, origin, block) {
  const course = await createCourse(request, origin, block);
  const started = await (await request.post(origin + '/api/elearning/expeditions/' + course.id + '/live-sessions', { headers: AUTH, data: {} })).json();
  const code = started.session.code;
  const moved = await request.patch(origin + '/api/elearning/live-sessions/' + code, { headers: AUTH, data: { currentSlideIndex: 1 } });
  expect(moved.ok()).toBe(true);
  return { course, code };
}

async function openOnPhone(browser, origin, code, previousId) {
  const context = await browser.newContext(PHONE);
  const page = await context.newPage();
  if (previousId) {
    // Earlier phones kept the device credential and a record for each meeting they had joined.
    await page.goto(origin + '/doe-mee');
    await page.evaluate(({ code, previousId }) => {
      localStorage.setItem('xped_live_sid', previousId);
      localStorage.setItem('xped-live:' + code, JSON.stringify({ at: Date.now(), consentVersion: '', kept: {}, drafts: {} }));
    }, { code, previousId });
  }
  await page.goto(origin + '/doe-mee/' + code);
  if (!previousId) await page.locator('.xl-welcome-card .xl-cta-btn').click();
  await expect(page.locator('.xb-picker')).toBeVisible({ timeout: 8000 });
  return { context, page };
}

async function selfPaced(page, request, origin, block) {
  const course = await createCourse(request, origin, block);
  const { share } = await (await request.post(origin + '/api/elearning/expeditions/' + course.id + '/sharing', {
    headers: AUTH, data: { action: 'update_public', enabled: true, collectResponses: false } })).json();
  await page.goto(origin + '/start/' + share.token);
  await page.getByRole('button', { name: 'Start de xPEDitie' }).click();
  await expect(page.locator('.xb-picker')).toBeVisible();
}

test.describe('on a phone', () => {
  test.use(PHONE);

  test('a tapped tile opens its panel under its own row, takes the focus and gives it back', async ({ academyPage: page, academyOrigin, request }) => {
    await selfPaced(page, request, academyOrigin, balanceBlock(data => {
      factor({ data }, 'Moe zijn').question = text('Hoe moe ben je overdag?');
      // An item without a question and end labels of its own asks those of its side.
      const worry = factor({ data }, 'Zorgen of piekeren');
      delete worry.question;
      delete worry.lowLabel;
      delete worry.highLabel;
    }));
    const group = page.locator('.xb-panel.is-active .xb-group').filter({ hasText: 'Gedachten en gevoel' });
    const tiles = group.locator('.xb-tile');
    // The first tile of the second row: the panel opens below that row and above the third.
    const tile = tiles.nth(2);
    await expect(tile).toHaveAttribute('aria-expanded', 'false');
    await tile.click();
    const sheet = page.locator('.xb-sheet.is-open');
    await expect(tile).toHaveAttribute('aria-expanded', 'true');
    await expect(tile).toHaveAttribute('aria-controls', await sheet.getAttribute('id'));
    const [own, mate, below, panel] = await Promise.all([tile, tiles.nth(3), tiles.nth(4), sheet].map(node => node.boundingBox()));
    expect(mate.y).toBeCloseTo(own.y, 0);
    expect(panel.y).toBeGreaterThanOrEqual(own.y + own.height);
    expect(below.y).toBeGreaterThanOrEqual(panel.y + panel.height - 1);
    // The focus moves into the panel; the panel asks the item's own question or the side's question.
    await expect(sheet.getByRole('radio', { name: '1' })).toBeFocused();
    await expect(sheet.getByRole('radiogroup')).toHaveAccessibleName('Hoeveel speelt dit nu mee?');
    await expect(sheet.locator('.xb-ends')).toHaveText('1 · Een beetje5 · Heel sterk');
    await page.keyboard.press('Escape');
    await expect(page.locator('.xb-sheet')).toHaveCount(0);
    await expect(tile).toBeFocused();
    await expect(tile).toHaveAttribute('aria-expanded', 'false');

    // Another tile swaps the panel; a second tap on that tile closes it again.
    const tired = page.getByRole('button', { name: 'Moe zijn, nog geen score' });
    await tired.click();
    await expect(page.locator('.xb-sheet.is-open .xb-question')).toHaveText('Hoe moe ben je overdag?');
    await tiles.first().click();
    await expect(page.locator('.xb-sheet.is-open .xb-question')).toHaveText('Hoeveel houdt angst je tegen om te bewegen?');
    await expect(page.locator('.xb-sheet.is-open .xb-ends')).toHaveText('1 · Een beetje5 · Heel veel');
    await expect(page.locator('.xb-sheet.is-open')).toHaveCount(1);
    await tiles.first().click();
    await expect(page.locator('.xb-sheet')).toHaveCount(0);
    // Escape on the tile itself closes its panel too.
    await tired.click();
    await tired.focus();
    await page.keyboard.press('Escape');
    await expect(page.locator('.xb-sheet')).toHaveCount(0);
    await expect(tired).toBeFocused();
    // Each tile to add something names its group.
    await expect(group.locator('.xb-tile.is-add')).toHaveAccessibleName('Zelf toevoegen bij Gedachten en gevoel');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });

  test('a tile with the focus is never hidden under the scale that stays at the top', async ({ academyPage: page, academyOrigin, request }) => {
    await selfPaced(page, request, academyOrigin, balanceBlock());
    const uncovered = () => page.evaluate(() => {
      const node = document.activeElement;
      const box = node.getBoundingClientRect();
      return node.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
    });
    // From the last tile back up with Shift+Tab, while the scale stays at the top.
    await page.locator('.xb-panel.is-active .xb-tile').last().focus();
    await expect(page.locator('.xb-head')).toHaveClass(/is-stuck/);
    for (let step = 0; step < 12; step++) {
      await page.keyboard.press('Shift+Tab');
      if (!await page.evaluate(() => !!document.activeElement.closest('.xb-panels'))) break;
      expect(await uncovered(), await page.evaluate(() => document.activeElement.textContent)).toBe(true);
    }
    // A closed panel gives the focus back to a tile that had scrolled away under the scale.
    const tile = page.getByRole('button', { name: 'Werkdruk, nog geen score' });
    await tile.click();
    await expect(page.locator('.xb-sheet.is-open')).toBeVisible();
    await page.evaluate(() => {
      const box = document.querySelector('.xb-tile.is-open').getBoundingClientRect();
      window.scrollBy(0, box.top - 80);
    });
    await page.keyboard.press('Escape');
    await expect(tile).toBeFocused();
    expect(await uncovered()).toBe(true);
  });

  test('a score the author hid is neither shown nor kept again', async ({ academyPage: page, academyOrigin, request }) => {
    const block = balanceBlock(data => { factor({ data }, 'Slecht slapen').hidden = true; });
    const course = await createCourse(request, academyOrigin, block);
    const { share } = await (await request.post(academyOrigin + '/api/elearning/expeditions/' + course.id + '/sharing', {
      headers: AUTH, data: { action: 'update_public', enabled: true, collectResponses: false } })).json();
    const sleep = factor(block, 'Slecht slapen'), tired = factor(block, 'Moe zijn');
    await page.addInitScript(([key, answer]) => {
      if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({ answers: { blk_balance: answer } }));
    }, ['xped_el_progress_' + share.token, { _v: 2, [sleep.id]: 4, [tired.id]: 2 }]);
    await page.goto(academyOrigin + '/start/' + share.token);
    await page.getByRole('button', { name: /^(Start|Verder)/ }).first().click();
    await expect(page.getByRole('button', { name: 'Moe zijn, 2 van 5' })).toBeVisible();
    await expect(page.locator('.xb-picker').getByText('Slecht slapen')).toHaveCount(0);
    await expect(page.locator('.xb-drawing svg')).not.toHaveAttribute('aria-label', /Slecht slapen/);
    await page.getByRole('button', { name: 'Moe zijn, 2 van 5' }).click();
    await page.locator('.xb-sheet.is-open').getByRole('radio', { name: '3' }).check();
    // What the player keeps on the phone for this course.
    const kept = () => page.evaluate(prefix => Object.keys(localStorage).filter(key => key.startsWith(prefix))
      .map(key => JSON.parse(localStorage.getItem(key)).answers).find(answers => answers && answers.blk_balance)?.blk_balance, 'xped_el_progress_' + share.token + ':group:');
    await expect.poll(kept).toEqual({ _v: 2, [tired.id]: 3 });
  });
});

test.describe('on a small phone', () => {
  test.use({ ...PHONE, viewport: { width: 320, height: 640 } });

  test('the panel keeps its five buttons, its labels and Klaar inside, and the tabs their whole names', async ({ academyPage: page, academyOrigin, request }) => {
    await selfPaced(page, request, academyOrigin, balanceBlock());
    for (const name of await page.locator('.xb-tab-name').all()) {
      expect(await name.evaluate(node => node.scrollWidth <= node.clientWidth && node.getClientRects().length === 1)).toBe(true);
    }
    expect(await page.locator('.xb-tab').evaluateAll(tabs => tabs.map(tab => tab.offsetHeight <= 56))).toEqual([true, true]);
    await page.getByRole('button', { name: 'Slecht slapen, nog geen score' }).click();
    const sheet = page.locator('.xb-sheet.is-open');
    await expect(sheet).toBeVisible();
    const body = await sheet.locator('.xb-sheet-body').boundingBox();
    for (const part of [sheet.locator('.xb-score').first(), sheet.locator('.xb-score').last(), sheet.locator('.xb-ends span').last(), sheet.getByRole('button', { name: 'Klaar' })]) {
      const box = await part.boundingBox();
      expect(box.x).toBeGreaterThanOrEqual(body.x);
      expect(box.x + box.width).toBeLessThanOrEqual(body.x + body.width + 0.5);
    }
    // Still a round button of at least 40 pixels.
    const five = await sheet.locator('.xb-score').last().boundingBox();
    expect(five.width).toBeGreaterThanOrEqual(40);
    expect(Math.abs(five.width - five.height)).toBeLessThan(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
});

test.describe('on a phone on its side', () => {
  test.use({ ...PHONE, viewport: { width: 844, height: 390 } });

  test('the scale scrolls away with the page, so an open panel fits on the screen', async ({ academyPage: page, academyOrigin, request }) => {
    await selfPaced(page, request, academyOrigin, balanceBlock());
    await expect(page.locator('.xb-head')).toHaveCSS('position', 'static');
    await page.getByRole('button', { name: 'Werkdruk, nog geen score' }).click();
    const sheet = page.locator('.xb-sheet.is-open');
    await expect.poll(async () => {
      const box = await sheet.boundingBox();
      return box.y >= 0 && box.y + box.height <= 390;
    }).toBe(true);
  });

  test('the name field, scores and add button are reachable together in landscape', async ({ academyPage: page, academyOrigin, request }) => {
    await selfPaced(page, request, academyOrigin, balanceBlock());
    await page.getByRole('button', { name: 'Zelf toevoegen bij Lichaam' }).tap();
    const form = page.locator('.xb-sheet.is-open form');
    await expect(form.getByRole('textbox')).toBeFocused();
    await expect.poll(() => form.evaluate(node => {
      const { top, bottom } = node.getBoundingClientRect();
      return top >= document.querySelector('.el-player-header').getBoundingClientRect().bottom && bottom <= innerHeight;
    })).toBe(true);
    await form.getByRole('textbox').fill('Reistijd');
    await form.getByRole('radio', { name: '3' }).tap();
    await form.getByRole('button', { name: 'Toevoegen' }).tap();
    await expect(page.getByRole('button', { name: 'Reistijd, 3 van 5' })).toBeFocused();
  });
});

test.describe('on a phone, scores, own items and tips', () => {
  test.use(PHONE);

  test('a score shows on its tile, moves the scale without rebuilding the tiles and is sent as a score', async ({ academyOrigin, browser, request }) => {
    const block = balanceBlock();
    const { code } = await liveSession(request, academyOrigin, block);
    const { context, page } = await openOnPhone(browser, academyOrigin, code);
    try {
      const sleep = factor(block, 'Slecht slapen');
      const tile = page.getByRole('button', { name: 'Slecht slapen, nog geen score' });
      await tile.click();
      const sent = page.waitForRequest(req => req.url().includes('/answer') && req.method() === 'POST');
      await page.locator('.xb-sheet.is-open').getByRole('radio', { name: '4' }).check();
      const body = (await sent).postDataJSON();
      expect(body.value).toEqual({ _v: 2, [sleep.id]: 4 });
      // The same tile, its dot now a badge with the score: the focus stayed in the panel.
      await expect(page.getByRole('button', { name: 'Slecht slapen, 4 van 5' })).toHaveAttribute('aria-expanded', 'true');
      await expect(page.locator('.xb-tile[data-score="4"] .xb-badge')).toHaveText('4');
      await expect(page.locator('.xb-sheet.is-open').getByRole('radio', { name: '4' })).toBeFocused();
      await expect(page.locator('.xb-status')).toHaveText('Meer belasting');
      await expect(page.locator('.xb-drawing .xped-balance-figure')).toHaveAttribute('data-side', 'load');
      await expect(page.getByRole('tab', { name: 'Belasting 1' })).toBeVisible();
      await page.locator('.xb-sheet.is-open').getByRole('button', { name: 'Klaar' }).click();
      await expect(page.getByRole('button', { name: 'Slecht slapen, 4 van 5' })).toBeFocused();

      // Weghalen takes the score away again.
      await page.getByRole('button', { name: 'Slecht slapen, 4 van 5' }).click();
      const removed = page.waitForRequest(req => req.url().includes('/answer') && req.method() === 'POST');
      await page.locator('.xb-sheet.is-open').getByRole('button', { name: 'Weghalen' }).click();
      expect((await removed).postDataJSON().value).toEqual({ _v: 2 });
      await expect(page.getByRole('button', { name: 'Slecht slapen, nog geen score' })).toBeFocused();
    } finally { await context.close(); }
  });

  test('an item of your own lands on the side and in the group where you added it', async ({ academyOrigin, browser, request }) => {
    const { code } = await liveSession(request, academyOrigin, balanceBlock());
    const { context, page } = await openOnPhone(browser, academyOrigin, code);
    try {
      await page.getByRole('tab', { name: /^Belastbaarheid/ }).click();
      const social = page.locator('.xb-panel.is-active .xb-group').filter({ hasText: 'Omgeving en werk' });
      await social.getByRole('button', { name: 'Zelf toevoegen bij Omgeving en werk' }).click();
      const sheet = page.locator('.xb-sheet.is-open');
      await expect(sheet.locator('.xb-sheet-title')).toHaveText('Nieuw bij Belastbaarheid · Omgeving en werk');
      const name = sheet.getByRole('textbox', { name: 'Wat wil je toevoegen?' });
      await expect(name).toBeFocused();
      await expect(name).toHaveAttribute('placeholder', 'Bijvoorbeeld: lange autoritten');
      // Nothing filled in: both problems are named next to their field.
      await sheet.getByRole('button', { name: 'Toevoegen' }).click();
      await expect(name).toHaveAttribute('aria-invalid', 'true');
      await expect(name).toHaveAccessibleDescription('Vul eerst in wat je wilt toevoegen.');
      await expect(sheet.locator('.ac-notice[data-tone="error"]').last()).toHaveText('Kies een score van 1 tot 5.');
      await expect(name).toBeFocused();
      await name.fill('Koffie met een collega');
      await sheet.getByRole('button', { name: 'Toevoegen' }).click();
      await expect(sheet.getByRole('radio', { name: '1' })).toBeFocused();
      await sheet.getByRole('radio', { name: '3' }).check();
      const sent = page.waitForRequest(req => req.url().includes('/answer') && req.method() === 'POST');
      await sheet.getByRole('button', { name: 'Toevoegen' }).click();
      const own = (await sent).postDataJSON().value._custom;
      expect(own).toEqual([expect.objectContaining({ label: 'Koffie met een collega', category: 'resource', domain: 'social', score: 3 })]);
      const added = social.getByRole('button', { name: 'Koffie met een collega, 3 van 5' });
      await expect(added).toBeFocused();
      await expect(page.locator('.xb-status')).toHaveText('Sterke belastbaarheid');
      // It is not on the other side.
      await page.getByRole('tab', { name: /^Belasting/ }).click();
      await expect(page.locator('.xb-panel.is-active').getByText('Koffie met een collega')).toHaveCount(0);
    } finally { await context.close(); }
  });

  test('a phone that answered before scores sees a level 3 as a score of 5', async ({ academyOrigin, browser, request }) => {
    const block = balanceBlock();
    const { code } = await liveSession(request, academyOrigin, block);
    const sid = 'lrn_balance_old_phone';
    const sleep = factor(block, 'Slecht slapen'), walk = factor(block, 'Wandelen');
    const old = await request.post(academyOrigin + '/api/elearning/public/live/' + code + '/answer', {
      data: { sessionId: sid, blockId: block.id, value: { [sleep.id]: 3, [walk.id]: 1 } } });
    expect(old.ok(), await old.text()).toBe(true);
    const { context, page } = await openOnPhone(browser, academyOrigin, code, sid);
    try {
      await expect(page.getByRole('button', { name: 'Slecht slapen, 5 van 5' })).toBeVisible();
      await page.getByRole('tab', { name: /^Belastbaarheid/ }).click();
      await expect(page.getByRole('button', { name: 'Wandelen, 1 van 5' })).toBeVisible();
      // The first change sends scores, with the old ones turned into scores.
      await page.getByRole('button', { name: 'Wandelen, 1 van 5' }).click();
      const sent = page.waitForRequest(req => req.url().includes('/answer') && req.method() === 'POST');
      await page.locator('.xb-sheet.is-open').getByRole('radio', { name: '2' }).check();
      expect((await sent).postDataJSON().value).toEqual({ _v: 2, [sleep.id]: 5, [walk.id]: 2 });
    } finally { await context.close(); }
  });

  test('without motion the panel is there at once', async ({ academyPage: page, academyOrigin, request }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await selfPaced(page, request, academyOrigin, balanceBlock());
    await page.getByRole('button', { name: 'Slecht slapen, nog geen score' }).click();
    const sheet = page.locator('.xb-sheet');
    const [duration, height, inner] = await sheet.evaluate(node => [getComputedStyle(node).transitionDuration, node.getBoundingClientRect().height, node.firstElementChild.scrollHeight]);
    expect(duration.split(',').every(part => parseFloat(part) === 0)).toBe(true);
    expect(Math.abs(height - inner)).toBeLessThan(2);
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
  });

  test('a post for what counts a lot is a link on the closing screen, and the cards are made when the code cannot load', async ({ academyPage: page, academyOrigin, request }) => {
    let asked = 0;
    await page.route(/qrcode-generator/, route => { asked += 1; return route.abort(); });
    await selfPaced(page, request, academyOrigin, balanceBlock(data => {
      const sleep = factor({ data }, 'Slecht slapen');
      sleep.post = 'DAbCdEfGhIj';
      sleep.postTitle = text('Beter slapen met pijn');
      factor({ data }, 'Werkdruk').post = 'CzYxWvUtSrQ';
      factor({ data }, 'Moe zijn').post = 'Hidden_Low1';
    }));
    const score = async (name, value) => {
      await page.getByRole('button', { name: name + ', nog geen score' }).click();
      await page.locator('.xb-sheet.is-open').getByRole('radio', { name: String(value) }).check();
    };
    await score('Slecht slapen', 5);
    await score('Werkdruk', 4);
    await score('Moe zijn', 3);
    await page.getByRole('button', { name: 'Afronden', exact: true }).click();
    await expect(page.locator('.xs-card')).toHaveCount(2, { timeout: 15_000 });
    expect(asked).toBeGreaterThan(0);
    // Two posts: a closed box that opens like the sources, with their number in its line.
    const tips = page.locator('.xs-tips');
    // The heading is there for screen readers only; the line of the box says it on the screen.
    await expect(tips.getByRole('heading')).toHaveText('Tips bij wat voor jou veel meetelt');
    expect((await tips.getByRole('heading').boundingBox()).width).toBeLessThanOrEqual(1);
    await expect(page.getByRole('region', { name: 'Tips bij wat voor jou veel meetelt' })).toHaveCount(1);
    const box = tips.locator('details');
    const line = box.locator('summary');
    await expect(line).toHaveText('Tips bij wat voor jou veel meetelt (2)');
    await expect(box).not.toHaveAttribute('open');
    const links = tips.getByRole('link');
    await expect(links.first()).toBeHidden();
    expect((await line.boundingBox()).height).toBeGreaterThanOrEqual(44);
    await line.focus();
    await page.keyboard.press('Enter');
    await expect(box).toHaveAttribute('open');
    await expect(links).toHaveCount(2);
    await expect(links.first()).toBeVisible();
    await expect(links.first()).toHaveAccessibleName('Beter slapen met pijn, opent Instagram');
    await expect(links.first()).toHaveAttribute('href', 'https://www.instagram.com/p/DAbCdEfGhIj/');
    await expect(links.nth(1)).toHaveAccessibleName('Meer over Werkdruk, opent Instagram');
    for (const link of await links.all()) {
      await expect(link).toHaveAttribute('target', '_blank');
      await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
      await expect(link).toHaveAttribute('referrerpolicy', 'no-referrer');
      expect((await link.boundingBox()).height).toBeGreaterThanOrEqual(44);
    }
    await expect(links.first()).toContainText('@xpeditie.pijn');
    await expect(links.first()).toContainText('Beter slapen met pijn · Bekijk op Instagram');
    // The card with the posts names them, with their address instead of a code.
    const pictures = await page.locator('.xs-card img').evaluateAll(images => images.map(image => [image.naturalWidth, image.alt]));
    expect(pictures[1][0]).toBe(1080);
    expect(pictures[1][1]).toContain('Tips bij wat voor jou veel meetelt');
    expect(pictures[1][1]).toContain('instagram.com/p/CzYxWvUtSrQ');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
});

// The closing screen of a course whose balance was answered on this phone before.
async function closingScreen(page, request, origin, change, scores) {
  // The standard items link posts of their own; here only the items a test names have a post.
  const block = balanceBlock(data => {
    data.factors.forEach(item => { delete item.post; delete item.postTitle; });
    change(data);
  });
  const course = await createCourse(request, origin, block);
  const { share } = await (await request.post(origin + '/api/elearning/expeditions/' + course.id + '/sharing', {
    headers: AUTH, data: { action: 'update_public', enabled: true, collectResponses: false } })).json();
  const answer = { _v: 2 };
  for (const [name, score] of Object.entries(scores)) answer[factor(block, name).id] = score;
  await page.addInitScript(([key, value]) => {
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({ answers: { blk_balance: value } }));
  }, ['xped_el_progress_' + share.token, answer]);
  await page.goto(origin + '/start/' + share.token);
  await page.getByRole('button', { name: /^(Start|Verder)/ }).first().click();
  await expect(page.locator('.xb-picker')).toBeVisible();
  await page.getByRole('button', { name: 'Afronden', exact: true }).click();
}

test.describe('the posts on the closing screen of a phone', () => {
  test.use(PHONE);

  test('five posts: a closed box with their number, all five inside, two picture cards with posts and all five in the PDF', async ({ academyPage: page, academyOrigin, request }) => {
    const posts = { 'Slecht slapen': 'Post_Sleep1', 'Moe zijn': 'Post_Tired2', 'Zorgen of piekeren': 'Post_Worry3', Werkdruk: 'Post_Work04', Geldzaken: 'Post_Money5' };
    await closingScreen(page, request, academyOrigin, data => {
      for (const [name, post] of Object.entries(posts)) factor({ data }, name).post = post;
    }, { 'Slecht slapen': 5, 'Moe zijn': 5, 'Zorgen of piekeren': 4, Werkdruk: 4, Geldzaken: 4 });
    // The balance card and two cards with posts: three on the first, two on the second.
    await expect(page.locator('.xs-card')).toHaveCount(3, { timeout: 15_000 });
    const pictures = await page.locator('.xs-card img').evaluateAll(images => images.map(image => image.alt));
    const withPosts = pictures.filter(alt => alt.includes('Tips bij wat voor jou veel meetelt'));
    expect(withPosts).toHaveLength(2);
    expect(withPosts[0]).toMatch(/Post_Sleep1.*Post_Tired2.*Post_Worry3/);
    expect(withPosts[1]).toMatch(/Post_Work04.*Post_Money5/);
    expect(withPosts[1]).not.toContain('Post_Sleep1');

    const tips = page.locator('.xs-tips');
    const line = tips.locator('summary');
    await expect(line).toHaveText('Tips bij wat voor jou veel meetelt (5)');
    await expect(tips.getByRole('heading', { name: 'Tips bij wat voor jou veel meetelt' })).toHaveCount(1);
    await expect(tips.locator('details')).not.toHaveAttribute('open');
    await expect(tips.getByRole('link').first()).toBeHidden();
    await line.click();
    await expect(tips.locator('details')).toHaveAttribute('open');
    const links = tips.getByRole('link');
    await expect(links).toHaveCount(5);
    for (const link of await links.all()) {
      await expect(link).toBeVisible();
      expect((await link.boundingBox()).height).toBeGreaterThanOrEqual(44);
    }
    expect(await links.evaluateAll(all => all.map(link => link.href))).toEqual(Object.values(posts).map(post => 'https://www.instagram.com/p/' + post + '/'));
    // A second tap closes it again.
    await line.click();
    await expect(tips.locator('details')).not.toHaveAttribute('open');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

    // The page for paper and PDF names every post.
    await page.evaluate(() => { window.print = () => {}; });
    await page.getByRole('button', { name: 'Bewaar als PDF' }).click();
    await expect(page.locator('.xs-print a[href^="https://www.instagram.com/p/"]')).toHaveCount(5);
  });

  test('one post stands under its heading without a box, and without posts there is no block at all', async ({ academyPage: page, academyOrigin, request }) => {
    await closingScreen(page, request, academyOrigin, data => { factor({ data }, 'Werkdruk').post = 'Post_Work04'; }, { Werkdruk: 5, 'Slecht slapen': 4 });
    await expect(page.locator('.xs-card')).toHaveCount(2, { timeout: 15_000 });
    const tips = page.locator('.xs-tips');
    await expect(tips.getByRole('heading')).toHaveText('Tips bij wat voor jou veel meetelt');
    await expect(tips.locator('details, summary')).toHaveCount(0);
    await expect(tips.getByRole('link')).toHaveCount(1);
    await expect(tips.getByRole('link')).toBeVisible();
    await expect(tips.getByRole('link')).toHaveAccessibleName('Meer over Werkdruk, opent Instagram');

    // A score of 3 or less, or an item without a post, brings no tips.
    await closingScreen(page, request, academyOrigin, data => { factor({ data }, 'Werkdruk').post = 'Post_Work04'; }, { Werkdruk: 3, 'Slecht slapen': 5 });
    await expect(page.locator('.xs-card')).toHaveCount(1, { timeout: 15_000 });
    await expect(page.locator('.xs-tips')).toHaveCount(0);
  });
});

test('the codes on the tips card are drawn in whole pixels', async ({ academyPage: page, academyOrigin, request }) => {
  await page.addInitScript(() => {
    window.drawn = { squares: 0, halves: [] };
    const fill = CanvasRenderingContext2D.prototype.fillRect;
    CanvasRenderingContext2D.prototype.fillRect = function (...box) {
      window.drawn.squares += 1;
      if (box.some(value => !Number.isInteger(value))) window.drawn.halves.push(box);
      return fill.apply(this, box);
    };
  });
  await selfPaced(page, request, academyOrigin, balanceBlock(data => { factor({ data }, 'Werkdruk').post = 'CzYxWvUtSrQ'; }));
  await page.getByRole('button', { name: 'Werkdruk, nog geen score' }).click();
  await page.locator('.xb-sheet.is-open').getByRole('radio', { name: '5' }).check();
  await page.getByRole('button', { name: 'Afronden', exact: true }).click();
  await expect(page.locator('.xs-card')).toHaveCount(2, { timeout: 15_000 });
  const drawn = await page.evaluate(() => window.drawn);
  // Hundreds of squares of the code, and not one on half a pixel.
  expect(drawn.squares).toBeGreaterThan(200);
  expect(drawn.halves).toEqual([]);
});

test('the beamer legend has the group Overige in the colour the author chose', async ({ academyPage: page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const block = balanceBlock(data => {
    data.otherColor = 'social';
    data.factors.push({ id: 'opt_care', label: text('Mantelzorg'), category: 'load', domain: 'coral' });
  });
  const { course, code } = await liveSession(request, academyOrigin, block);
  for (const [index, score] of [5, 2].entries()) {
    await request.post(academyOrigin + '/api/elearning/public/live/' + code + '/answer', {
      data: { sessionId: 'lrn_beamer_' + index, blockId: block.id, value: { _v: 2, opt_care: score } } });
  }
  await page.goto(academyOrigin + '/expedities/' + course.id + '/presenteren');
  const legend = page.locator('.xp-balance-legend');
  await expect(legend).toHaveText(/Lichaam\s*Gedachten en gevoel\s*Omgeving en werk\s*Overige/, { timeout: 8000 });
  const other = legend.locator('.xp-balance-legend-item[data-group="other"] .xb-dot');
  await expect(other).toHaveAttribute('data-tone', 'social');
  // Overige has the colour of Omgeving en werk here, so its dot has a white ring.
  await expect(other).toHaveCSS('box-shadow', /rgb\(255, 255, 255\)/);
  await expect(legend.locator('.xp-balance-legend-item[data-group="social"] .xb-dot')).toHaveCSS('box-shadow', 'none');
  await page.locator('#xp-btn-group').click();
  // The ball of Overige has the colour chosen for the group.
  const scale = page.locator('.xp-balance-drawing svg');
  await expect(scale.locator('.xped-balance-ball')).toHaveCount(1, { timeout: 8000 });
  const fill = await scale.locator('.xped-balance-ball circle:not([stroke])').getAttribute('fill');
  const stop = await scale.evaluate((svg, id) => svg.querySelector(id + ' stop').getAttribute('stop-color'), fill.slice(4, -1));
  expect(stop).toBe('#ffd617');
  await expect(scale.locator('.xped-balance-ball circle[stroke="#ffffff"]')).toHaveCount(1);
  await expect(page.getByRole('img', { name: /Mantelzorg/ })).toBeVisible();
});

test('a click on a tile that is partly under the scale at the top opens its panel', async ({ academyPage: page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await selfPaced(page, request, academyOrigin, balanceBlock());
  const tile = page.getByRole('button', { name: 'Bang om te bewegen, nog geen score' });
  // The scale sticks at the top; the page goes down until the scale covers the top third of the tile.
  const place = () => page.evaluate(() => {
    const head = document.querySelector('.xb-head').getBoundingClientRect();
    const node = document.querySelector('[aria-label="Bang om te bewegen, nog geen score"]').getBoundingClientRect();
    window.scrollTo({ top: window.scrollY + node.top - (head.bottom - node.height / 3), behavior: 'instant' });
  });
  // The scale may change its height as the page goes down; place again until placing moves nothing.
  let placed = '';
  await expect.poll(async () => {
    await place();
    const now = JSON.stringify(await Promise.all([tile.boundingBox(), page.locator('.xb-head').boundingBox()]));
    const still = now === placed;
    placed = now;
    return still;
  }).toBe(true);
  const [box, head] = await Promise.all([tile.boundingBox(), page.locator('.xb-head').boundingBox()]);
  expect(box.y).toBeLessThan(head.y + head.height);
  expect(box.y + box.height / 2).toBeGreaterThan(head.y + head.height);
  // The mouse presses on the part that shows, just under the scale; the panel opens under the tile's row.
  await page.mouse.click(box.x + box.width / 2, head.y + head.height + 5);
  await expect(page.locator('.xb-sheet.is-open .xb-question')).toHaveText('Hoeveel houdt angst je tegen om te bewegen?');
  await expect(tile).toHaveAttribute('aria-expanded', 'true');
});
