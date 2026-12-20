// One look for the live phone (/doe-mee) and the self-paced player on a phone: the same controls for the same
// question, one chosen style, one family of buttons, and the same ways to keep the take-home card.
const { test, expect } = require('./helpers/academy-service');
const Model = require('../static/js/elearning-model');

const AUTH = { Authorization: 'Bearer academy-preview-token' };
const text = nl => ({ nl, de: '', en: '' });

function choiceBlock(id, labels, settings = {}) {
  const block = Model.createBlock('mcq');
  block.id = id;
  block.settings = Object.assign(block.settings || {}, settings);
  block.data.question = text('Wat geeft jou rust?');
  block.data.options = labels.map((label, index) => ({ id: id + '_' + index, label: text(label), isCorrect: false, feedback: text('') }));
  return block;
}
function scaleBlock() {
  const block = Model.createBlock('scale');
  block.id = 'blk_scale';
  block.data.question = text('Hoeveel vertrouwen heb je?');
  block.settings.showPeerResults = false;
  return block;
}
function profileBlock() {
  const block = Model.createBlock('profile_form');
  block.id = 'blk_profile';
  block.data.questions = [{ id: 'q_work', label: text('Werk je?') }];
  block.data.options = ['Ja', 'Nee'].map(label => ({ id: 'w_' + label, question: 'q_work', label: text(label) }));
  return block;
}

// A course with one step per list of blocks, shared with learners and started as a live session.
async function course(request, origin, steps, change) {
  const draft = Model.createExpeditionPreset('blank', 'Eén product', 'nl');
  const first = draft.modules[0].steps[0];
  draft.modules[0].steps = steps.map((blocks, index) => Object.assign({}, first, { id: 'stp_' + index, title: text('Stap ' + (index + 1)), blocks }));
  if (change) change(draft);
  const created = await request.post(origin + '/api/elearning/expeditions', { headers: AUTH, data: draft });
  expect(created.ok(), await created.text()).toBe(true);
  const { expedition } = await created.json();
  const { share } = await (await request.post(origin + '/api/elearning/expeditions/' + expedition.id + '/sharing', {
    headers: AUTH, data: { action: 'update_public', enabled: true, collectResponses: false } })).json();
  const started = await (await request.post(origin + '/api/elearning/expeditions/' + expedition.id + '/live-sessions', { headers: AUTH, data: {} })).json();
  const patch = async data => {
    const response = await request.patch(origin + '/api/elearning/live-sessions/' + started.session.code, { headers: AUTH, data });
    expect(response.ok()).toBe(true);
    return response.json();
  };
  const slide = id => started.slides.findIndex(item => item.blocks.some(block => block.id === id)) + 1;
  return { token: share.token, code: started.session.code, patch, slide };
}

// Without motion, so a colour is read when it is final.
async function phone(browser, width = 390, options = {}) {
  const context = await browser.newContext({ viewport: { width, height: 760 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce', ...options });
  return { context, page: await context.newPage() };
}

async function joinLive(page, origin, live) {
  await page.goto(origin + '/doe-mee/' + live.code);
  await page.getByRole('button', { name: 'Doe mee' }).tap();
  await expect(page.getByRole('heading', { name: 'Je bent verbonden!' })).toBeVisible();
}

async function startPlayer(page, origin, live) {
  await page.goto(origin + '/start/' + live.token);
  await page.getByRole('button', { name: 'Start de xPEDitie' }).click();
}

// WCAG contrast of a text against what is behind it, as it is seen: faded parents fade both towards the white card.
const readable = locator => locator.evaluate(node => {
  const rgba = value => { const parts = (value.match(/[\d.]+/g) || []).map(Number); return parts.length === 3 ? parts.concat(1) : parts; };
  let alpha = 1;
  for (let parent = node; parent && !parent.matches('.xl-card'); parent = parent.parentElement) alpha *= Number(getComputedStyle(parent).opacity);
  let host = node;
  let back = rgba(getComputedStyle(host).backgroundColor);
  while (host && back[3] === 0) { host = host.parentElement; back = rgba(getComputedStyle(host).backgroundColor); }
  const seen = colour => colour.slice(0, 3).map(channel => channel * alpha + 255 * (1 - alpha));
  const luminance = colour => colour.map(c => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; })
    .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
  const [hi, lo] = [luminance(seen(rgba(getComputedStyle(node).color))), luminance(seen(back))].sort((a, b) => b - a);
  return (hi + 0.05) / (lo + 0.05);
});

// How a control looks: the colours, the corners and the size that tell a learner what it is and what is chosen.
const look = locator => locator.evaluate(node => {
  const style = getComputedStyle(node);
  return { background: style.backgroundColor, color: style.color, radius: parseFloat(style.borderTopLeftRadius), height: Math.round(node.getBoundingClientRect().height) };
});

test('a choice, a number, a pill and a button look the same on the live phone and in the player', async ({ academyOrigin, browser, request }) => {
  test.setTimeout(90_000);
  const live = await course(request, academyOrigin, [[choiceBlock('blk_rest', ['Wandelen', 'Muziek', 'Koffie met iemand']), scaleBlock(), profileBlock()]]);
  const surfaces = {};
  for (const surface of ['live', 'player']) {
    const { context, page } = await phone(browser);
    try {
      if (surface === 'live') {
        // The primary button before joining is the same pill as the player's.
        await page.goto(academyOrigin + '/doe-mee/' + live.code);
        const join = await look(page.getByRole('button', { name: 'Doe mee' }));
        await page.getByRole('button', { name: 'Doe mee' }).tap();
        await live.patch({ currentSlideIndex: live.slide('blk_rest') });
        surfaces[surface] = { button: join };
      } else {
        await startPlayer(page, academyOrigin, live);
        surfaces[surface] = { button: await look(page.getByRole('button', { name: 'Afronden', exact: true })) };
      }
      const rows = page.getByRole('radiogroup', { name: 'Wat geeft jou rust?' }).getByRole('radio');
      await expect(rows).toHaveCount(3, { timeout: 8000 });
      const open = await look(rows.nth(0));
      await rows.nth(1).tap();
      await expect(rows.nth(1)).toHaveAttribute('aria-checked', 'true');
      const numbers = page.getByRole('radiogroup', { name: 'Hoeveel vertrouwen heb je?' }).getByRole('radio');
      // Numbers to tap from 0 to 10, in both.
      await expect(numbers).toHaveCount(11);
      await numbers.nth(3).tap();
      await expect(numbers.nth(3)).toHaveAttribute('aria-checked', 'true');
      const pill = page.getByRole('radio', { name: 'Nee' });
      await pill.tap();
      await expect(pill).toHaveAttribute('aria-checked', 'true');
      Object.assign(surfaces[surface], { open, chosen: await look(rows.nth(1)), number: await look(numbers.nth(3)), pill: await look(pill) });
      // A ring at the end of a row says one answer can be chosen.
      await expect(rows.first().locator('.xped-option-mark')).toBeVisible();
    } finally { await context.close(); }
  }
  const { live: phoneLook, player } = surfaces;
  expect(phoneLook.chosen).toEqual(player.chosen);
  expect(phoneLook.open.background).toBe(player.open.background);
  expect(phoneLook.open.radius).toBe(player.open.radius);
  expect([phoneLook.number.background, phoneLook.number.radius]).toEqual([player.number.background, player.number.radius]);
  // One chosen style: a row, a number and a pill share the colour of a chosen answer.
  for (const chosen of [phoneLook.number, phoneLook.pill, player.number, player.pill]) expect(chosen.background).toBe(phoneLook.chosen.background);
  expect(phoneLook.chosen.background).not.toBe(phoneLook.open.background);
  // One family of buttons: pills of one height.
  expect(phoneLook.button.height).toBe(player.button.height);
  expect(phoneLook.button.radius).toBeGreaterThanOrEqual(phoneLook.button.height / 2);
  expect(player.button.radius).toBeGreaterThanOrEqual(player.button.height / 2);
});

test('once the right answer is shown, the phone marks its own wrong choice and says what it chose', async ({ academyOrigin, browser, request }) => {
  const quiz = choiceBlock('blk_quiz', ['Er is schade', 'Het alarm staat gevoelig']);
  quiz.data.question = text('Wat past hier het best bij?');
  quiz.data.graded = true;
  quiz.data.options[1].isCorrect = true;
  quiz.data.explanation = text('Slaap en drukte maken het alarm gevoeliger.');
  const live = await course(request, academyOrigin, [[quiz]]);
  const { context, page } = await phone(browser);
  try {
    await joinLive(page, academyOrigin, live);
    await live.patch({ currentSlideIndex: live.slide('blk_quiz') });
    const [wrong, right] = [0, 1].map(index => page.locator('[data-block-id="blk_quiz"]').getByRole('radio').nth(index));
    await wrong.tap();
    await expect(page.locator('#xl-status-text')).toHaveText('Verstuurd · je kunt nog wijzigen');
    await live.patch({ resultsVisible: true, revealCorrect: true });
    await expect(wrong).toHaveClass(/is-incorrect/, { timeout: 8000 });
    await expect(right).toHaveClass(/is-correct/);
    await expect(right).toContainText('Juiste antwoord');
    const explanation = page.locator('.xl-explanation');
    await expect(explanation).toContainText('Slaap en drukte maken het alarm gevoeliger.');
    await expect(explanation).toContainText('Jouw keuze: Er is schade');
    // The wrong choice no longer looks chosen: it has the colour of a wrong answer, as in the player.
    const [wrongLook, rightLook] = await Promise.all([look(wrong), look(right)]);
    expect(wrongLook.background).not.toBe(rightLook.background);
    // The answers are closed now, yet the question does not fade: "Juiste antwoord" stays readable.
    await expect(wrong).toBeDisabled();
    await expect(right).toBeDisabled();
    for (const words of [right.locator('.xped-option-key'), wrong.locator('.xped-option-label')]) {
      expect(await readable(words)).toBeGreaterThanOrEqual(4.5);
    }
  } finally { await context.close(); }
});

test('the status line looks like a notice in every state', async ({ academyOrigin, browser, request }) => {
  const live = await course(request, academyOrigin, [[choiceBlock('blk_rest', ['Wandelen', 'Muziek'])]]);
  const { context, page } = await phone(browser);
  const status = page.locator('#xl-status');
  const line = async () => status.evaluate(node => ({
    tone: node.dataset.tone, background: getComputedStyle(node).backgroundColor, sign: getComputedStyle(node, '::before').maskImage || getComputedStyle(node, '::before').webkitMaskImage,
  }));
  try {
    await joinLive(page, academyOrigin, live);
    await live.patch({ currentSlideIndex: live.slide('blk_rest') });
    const choices = page.locator('[data-block-id="blk_rest"]').getByRole('radio');
    await choices.first().tap();
    await expect(page.locator('#xl-status-text')).toHaveText('Verstuurd · je kunt nog wijzigen');
    const sent = await line();
    await context.setOffline(true);
    await choices.nth(1).tap();
    await expect(page.locator('#xl-status-text')).toContainText('Je antwoord blijft bewaard');
    const failed = await line();
    await context.setOffline(false);
    await expect(page.locator('#xl-status-text')).toHaveText('Verstuurd · je kunt nog wijzigen', { timeout: 12_000 });
    await live.patch({ votingLocked: true });
    await expect(page.locator('#xl-status-text')).toHaveText('De antwoorden zijn gesloten', { timeout: 8000 });
    const closed = await line();
    expect([sent.tone, failed.tone, closed.tone]).toEqual(['success', 'warning', 'info']);
    expect(new Set([sent.background, failed.background, closed.background]).size).toBe(3);
    for (const state of [sent, failed, closed]) expect(state.sign).toContain('url(');
  } finally { await context.close(); }
});

// Words that are split over two lines without a hyphen.
const brokenWords = (page, selector) => page.evaluate(selector => {
  const broken = [];
  for (const node of document.querySelectorAll(selector)) {
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const textNode = walker.currentNode;
      for (const match of textNode.textContent.matchAll(/\p{L}{4,}/gu)) {
        const range = document.createRange();
        range.setStart(textNode, match.index);
        range.setEnd(textNode, match.index + match[0].length);
        if (new Set([...range.getClientRects()].map(rect => Math.round(rect.top))).size > 1) broken.push(match[0]);
      }
    }
  }
  return broken;
}, selector);

test('picture choices keep their words whole on a 320 px phone, live and in the player', async ({ academyOrigin, browser, request }) => {
  test.setTimeout(90_000);
  const pictures = Model.createBlock('image_choice');
  pictures.id = 'blk_pictures';
  pictures.settings = Object.assign(pictures.settings || {}, { allowMultiple: true });
  pictures.data.question = text('Waarom denk je dat mensen pijn voelen?');
  pictures.data.options = [['Er is schade in het lichaam', 'Bijvoorbeeld een wond of een gebroken bot.'], ['Allebei kan', 'Pijn kan er zijn met en zonder schade.']]
    .map(([label, detail], index) => ({ id: 'pic_' + index, label: text(label), detail: text(detail), alt: text(''), isCorrect: false, media: { kind: 'xped', staticPath: '/static/images/xped/xped-jan.png' }, svgMarkup: '' }));
  const live = await course(request, academyOrigin, [[pictures]]);
  for (const surface of ['live', 'player']) {
    const { context, page } = await phone(browser, 320);
    try {
      if (surface === 'live') {
        await joinLive(page, academyOrigin, live);
        await live.patch({ currentSlideIndex: live.slide('blk_pictures') });
      } else await startPlayer(page, academyOrigin, live);
      const cards = page.getByRole('checkbox');
      await expect(cards).toHaveCount(2, { timeout: 8000 });
      await cards.first().tap();
      await expect(cards.first()).toHaveAttribute('aria-checked', 'true');
      expect(await brokenWords(page, '.xped-picture-label, .xped-picture-detail'), surface).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), surface).toBe(true);
    } finally { await context.close(); }
  }
});

test('with text twice as large, the balance and the code in the header still fit the phone', async ({ academyOrigin, browser, request }) => {
  const balance = Model.createBlock('balance_scale');
  balance.id = 'blk_balance';
  const live = await course(request, academyOrigin, [[balance]]);
  const { context, page } = await phone(browser);
  try {
    await joinLive(page, academyOrigin, live);
    await live.patch({ currentSlideIndex: live.slide('blk_balance') });
    await expect(page.getByRole('tab', { name: /^Belastbaarheid/ })).toBeVisible({ timeout: 8000 });
    // The browser cannot apply the phone's own text size, so every text size is doubled instead.
    await page.evaluate(() => {
      const nodes = [...document.querySelectorAll('body, body *')];
      const sizes = nodes.map(node => parseFloat(getComputedStyle(node).fontSize));
      nodes.forEach((node, index) => node.style.setProperty('font-size', sizes[index] * 2 + 'px'));
    });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    const code = page.locator('#xl-code-badge');
    expect(await code.evaluate(node => { const range = document.createRange(); range.selectNodeContents(node); return new Set([...range.getClientRects()].map(rect => Math.round(rect.top))).size; })).toBe(1);
    // Both tabs are whole, each on a line of its own.
    const tabs = await page.getByRole('tab').evaluateAll(nodes => nodes.map(node => { const box = node.getBoundingClientRect(); return { right: box.right, top: Math.round(box.top) }; }));
    for (const tab of tabs) expect(tab.right).toBeLessThanOrEqual(390);
    expect(tabs[0].top).not.toBe(tabs[1].top);
  } finally { await context.close(); }
});

test('the own step of the mini-plan has the same field, hint and button live and in the player', async ({ academyOrigin, browser, request }) => {
  test.setTimeout(90_000);
  const plan = Model.createBlock('mini_plan');
  plan.id = 'blk_plan';
  const live = await course(request, academyOrigin, [[plan]]);
  const seen = {};
  for (const surface of ['live', 'player']) {
    const { context, page } = await phone(browser);
    try {
      if (surface === 'live') {
        await joinLive(page, academyOrigin, live);
        await live.patch({ currentSlideIndex: live.slide('blk_plan') });
      } else await startPlayer(page, academyOrigin, live);
      const field = page.getByRole('textbox', { name: 'Of typ je eigen kleine stap…' });
      await expect(field).toBeVisible({ timeout: 8000 });
      const add = page.getByRole('button', { name: 'Toevoegen' });
      // The whole hint fits in the field, and the button stands under it.
      seen[surface] = await field.evaluate((input, button) => {
        const style = getComputedStyle(input);
        const context2d = document.createElement('canvas').getContext('2d');
        context2d.font = style.font;
        const room = input.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
        return { fits: context2d.measureText(input.placeholder).width <= room, below: button.getBoundingClientRect().top >= input.getBoundingClientRect().bottom, radius: style.borderTopLeftRadius };
      }, await add.elementHandle());
      seen[surface].button = await look(add);
    } finally { await context.close(); }
  }
  expect(seen.live).toEqual({ fits: true, below: true, radius: seen.player.radius, button: seen.player.button });
  expect(seen.player).toMatchObject({ fits: true, below: true });
});

test('the ways to keep the card stand together, with copying, live and in the player', async ({ academyOrigin, browser, request }) => {
  test.setTimeout(90_000);
  const plan = Model.createBlock('mini_plan');
  plan.id = 'blk_plan';
  const live = await course(request, academyOrigin, [[plan]]);
  const order = page => page.locator('.xs-panel').evaluate(panel => ({
    buttons: [...panel.querySelectorAll('.xs-buttons button')].map(button => button.textContent.trim()),
    tipsAfter: [...panel.children].findIndex(node => node.matches('.xs-tips, .xs-tips-box')) === -1
      || [...panel.children].findIndex(node => node.matches('.xs-tips, .xs-tips-box')) > [...panel.children].findIndex(node => node.matches('.xs-buttons')),
  }));
  for (const surface of ['live', 'player']) {
    const { context, page } = await phone(browser);
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    try {
      if (surface === 'live') {
        await joinLive(page, academyOrigin, live);
        await live.patch({ currentSlideIndex: live.slide('blk_plan') });
        await page.getByRole('checkbox').first().tap();
        await expect(page.locator('#xl-status-text')).toHaveText('Verstuurd · je kunt nog wijzigen');
        await live.patch({ status: 'ended' });
      } else {
        await startPlayer(page, academyOrigin, live);
        await page.getByRole('button', { name: plan.data.suggestions[0].label.nl }).click();
        await page.getByRole('button', { name: 'Afronden', exact: true }).click();
      }
      await expect(page.locator('.xs-card img').first()).toBeVisible({ timeout: 15_000 });
      expect(await order(page)).toEqual({ buttons: ['Bewaar de afbeeldingen', 'Bewaar als PDF'], tipsAfter: true });
      const [save, pdf] = await Promise.all(['Bewaar de afbeeldingen', 'Bewaar als PDF'].map(name => look(page.getByRole('button', { name }))));
      expect(save).toEqual(pdf);
      const more = page.getByRole('button', { name: 'Meer opties' });
      const copy = page.getByRole('menuitem', { name: 'Kopieer als tekst' });
      await expect(copy).toBeHidden();
      await more.click();
      await expect(copy).toBeFocused();
      await copy.press('Escape');
      await expect(more).toBeFocused();
      await expect(copy).toBeHidden();
      await more.click();
      await copy.click();
      await expect(copy).toBeHidden();
      const notice = page.locator('.xs-status');
      await expect(notice).toHaveText('Tekst gekopieerd.');
      await expect(notice).toHaveAttribute('data-tone', 'success');
      await expect(notice).toHaveClass(/ac-notice/);
      if (surface === 'player') {
        // The way back is a quiet button below the card's own buttons.
        const returnFromCard = page.locator('#el-player-main').getByRole('button', { name: 'Terug naar startpagina', exact: true });
        expect((await look(returnFromCard)).background).toBe(pdf.background);
      }
    } finally { await context.close(); }
  }
});

test('the code field shows a hint in words, and the waiting card has no decoration', async ({ academyOrigin, browser, request }) => {
  const live = await course(request, academyOrigin, [[choiceBlock('blk_rest', ['Wandelen', 'Muziek'])]]);
  const { context, page } = await phone(browser);
  try {
    await page.goto(academyOrigin + '/doe-mee');
    await expect(page.getByRole('textbox', { name: 'Sessiecode' })).toHaveAttribute('placeholder', '6 tekens');
    await joinLive(page, academyOrigin, live);
    expect(await page.locator('.xl-wait-card > *').evaluateAll(nodes => nodes.filter(node => !node.textContent.trim()).length)).toBe(0);
  } finally { await context.close(); }
});
