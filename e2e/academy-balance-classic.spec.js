// The classic view of the balance: a chip per item, a tap for a little, medium or a lot. It keeps scores,
// so the beamer, the cards and switching back to the scores from 1 to 5 work as before.
const { test, expect, signIn } = require('./helpers/academy-service');
const { createRequire } = require('node:module');

const Model = createRequire(__filename)('../static/js/elearning-model.js');
const AUTH = { Authorization: 'Bearer academy-preview-token' };
const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 };
const text = nl => ({ nl, de: '', en: '' });

function balanceBlock(change) {
  const block = Object.assign(Model.createBlock('balance_scale'), { id: 'blk_balance' });
  block.data.scaleStyle = 'classic';
  if (change) change(block.data);
  return block;
}
const factor = (block, nl) => block.data.factors.find(item => item.label.nl === nl);

async function createCourse(request, origin, block, change) {
  const draft = Model.createExpeditionPreset('blank', 'Balans', 'nl');
  draft.modules[0].steps[0].blocks = [block];
  if (change) change(draft);
  const created = await request.post(origin + '/api/elearning/expeditions', { headers: AUTH, data: draft });
  expect(created.ok(), await created.text()).toBe(true);
  return (await created.json()).expedition;
}

async function liveSession(request, origin, block, change) {
  const course = await createCourse(request, origin, block, change);
  const started = await (await request.post(origin + '/api/elearning/expeditions/' + course.id + '/live-sessions', { headers: AUTH, data: {} })).json();
  const code = started.session.code;
  expect((await request.patch(origin + '/api/elearning/live-sessions/' + code, { headers: AUTH, data: { currentSlideIndex: 1 } })).ok()).toBe(true);
  return { course, code };
}

async function joinOnPhone(browser, origin, code, options = {}) {
  const context = await browser.newContext({ ...PHONE, ...options });
  const page = await context.newPage();
  await page.goto(origin + '/doe-mee/' + code);
  await page.locator('.xl-welcome-card .xl-cta-btn').click();
  await expect(page.locator('.xb-picker')).toBeVisible({ timeout: 8000 });
  return { context, page };
}

// One tap on a chip, and the answer the phone sends for it.
async function tap(page, chip) {
  const sent = page.waitForRequest(req => req.url().includes('/answer') && req.method() === 'POST');
  await chip.tap();
  return (await sent).postDataJSON().value;
}

async function aggregate(request, origin, code) {
  const state = await (await request.get(origin + '/api/elearning/live-sessions/' + code + '/presenter-state', { headers: AUTH })).json();
  return state.aggregates.blk_balance;
}

test.describe('on a phone', () => {
  test.use(PHONE);

  test('the guidance keeps the emphasis for the current result even when both texts match', async ({ academyPage: page, academyOrigin, request }) => {
    const tip = style => ({ nl: 'Wat helpt vandaag?', _format: { nl: [{ start: 4, end: 9, style }] } });
    const block = balanceBlock(data => {
      data.overloadTip = tip(1);
      data.balancedTip = tip(2);
    });
    const { code } = await liveSession(request, academyOrigin, block);
    await page.goto(academyOrigin + '/doe-mee/' + code);
    await page.locator('.xl-welcome-card .xl-cta-btn').click();
    const chip = page.getByRole('tabpanel').getByRole('button').first();
    await chip.tap();
    await page.getByRole('tab', { name: /^Belastbaarheid/ }).tap();
    await chip.tap();
    await expect(page.locator('.xb-advice em')).toHaveText('helpt');
    await page.getByRole('tab', { name: /^Belasting/ }).tap();
    await chip.tap();
    await expect(page.locator('.xb-advice strong')).toHaveText('helpt');
    await expect(page.locator('.xb-advice em')).toHaveCount(0);
  });

  test('a tap goes from not chosen to a little, medium and a lot and back, and is sent as the score 1, 3 or 5', async ({ academyOrigin, browser, request }) => {
    const block = balanceBlock();
    const { code } = await liveSession(request, academyOrigin, block);
    const { context, page } = await joinOnPhone(browser, academyOrigin, code);
    try {
      const sleep = factor(block, 'Slecht slapen');
      await expect(page.locator('.xb-intro')).toHaveText('Tik om te kiezen. Tik nog eens om het meer te laten meetellen.');
      await expect(page.locator('.xb-tile')).toHaveCount(0);
      const chip = page.locator('.xb-panel.is-active .xb-chip').first();
      await expect(chip).toHaveAccessibleName('Slecht slapen, niet gekozen');
      await expect(chip).toHaveAttribute('aria-pressed', 'false');
      const box = await chip.boundingBox();
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.width).toBeGreaterThanOrEqual(44);
      const filled = () => chip.locator('.xb-bars i').evaluateAll(bars => bars.map(bar => getComputedStyle(bar).backgroundColor))
        .then(colours => colours.filter(colour => colour === colours[0]).length);

      expect(await tap(page, chip)).toEqual({ _v: 2, [sleep.id]: 1 });
      await expect(chip).toHaveAccessibleName('Slecht slapen, een beetje');
      await expect(chip).toHaveAttribute('aria-pressed', 'true');
      await expect(chip).toHaveAttribute('data-level', '1');
      expect(await filled()).toBe(1);
      await expect(page.locator('.xb-status')).toHaveText('Meer belasting');
      await expect(page.getByRole('tab', { name: 'Belasting 1' })).toBeVisible();

      expect(await tap(page, chip)).toEqual({ _v: 2, [sleep.id]: 3 });
      await expect(chip).toHaveAccessibleName('Slecht slapen, gemiddeld');
      expect(await filled()).toBe(2);
      expect(await tap(page, chip)).toEqual({ _v: 2, [sleep.id]: 5 });
      await expect(chip).toHaveAccessibleName('Slecht slapen, veel');
      await expect(chip).toHaveAttribute('data-level', '3');
      // The tap kept the focus on the chip; the chips were not drawn again.
      await expect(chip).toBeFocused();
      expect(await tap(page, chip)).toEqual({ _v: 2 });
      await expect(chip).toHaveAccessibleName('Slecht slapen, niet gekozen');
      await expect(chip).toHaveAttribute('aria-pressed', 'false');
      await expect(page.locator('.xb-status')).toHaveText('Kies hieronder wat bij jou speelt');
    } finally { await context.close(); }
  });

  test('an item of your own has a name and a group, starts at medium and never drops to not chosen', async ({ academyOrigin, browser, request }) => {
    const { code } = await liveSession(request, academyOrigin, balanceBlock());
    const { context, page } = await joinOnPhone(browser, academyOrigin, code);
    try {
      await page.getByRole('tab', { name: /^Belastbaarheid/ }).tap();
      const panel = page.locator('.xb-panel.is-active');
      // The field has the focus within the tap that opens the form, so a phone shows its keyboard.
      await page.evaluate(() => {
        document.addEventListener('click', event => {
          if (event.target.closest('.xb-add-summary')) window.focusInTap = document.activeElement.className;
        });
      });
      await panel.getByText('+ Zelf toevoegen').tap();
      expect(await page.evaluate(() => window.focusInTap)).toBe('xb-input');
      const name = panel.getByRole('textbox', { name: 'Wat wil je toevoegen bij Belastbaarheid?' });
      await expect(name).toBeFocused();
      // Nothing filled in: the problem is named next to the field.
      await panel.getByRole('button', { name: 'Toevoegen' }).tap();
      await expect(name).toHaveAttribute('aria-invalid', 'true');
      await expect(name).toHaveAccessibleDescription('Vul eerst in wat je wilt toevoegen.');
      const groups = panel.getByRole('group', { name: 'Bij welke categorie past het?' });
      await expect(groups.getByRole('button', { name: 'Gedachten en gevoel' })).toHaveAttribute('aria-pressed', 'true');
      await groups.getByRole('button', { name: 'Overige' }).tap();
      await expect(groups.getByRole('button', { name: 'Overige' })).toHaveAttribute('aria-pressed', 'true');
      await expect(groups.getByRole('button', { name: 'Gedachten en gevoel' })).toHaveAttribute('aria-pressed', 'false');
      await name.fill('Zingen in een koor');
      await expect(name).not.toHaveAttribute('aria-invalid');
      const sent = page.waitForRequest(req => req.url().includes('/answer') && req.method() === 'POST');
      await panel.getByRole('button', { name: 'Toevoegen' }).tap();
      const added = (await sent).postDataJSON().value;
      expect(added).toEqual({ _v: 2, _custom: [{ id: expect.stringMatching(/^c_/), label: 'Zingen in een koor', category: 'resource', domain: 'other', score: 3 }] });
      const own = panel.getByRole('button', { name: 'Zingen in een koor, gemiddeld' });
      await expect(own).toHaveAttribute('data-group', 'other');
      await expect(own).toHaveAttribute('data-tone', 'coral');
      await expect(page.locator('.xb-status')).toHaveText('Sterke belastbaarheid');
      await expect(panel.locator('details.xb-add')).not.toHaveAttribute('open');
      // A lot, then a little again: an item of one's own is never 'not chosen'.
      expect((await tap(page, own))._custom[0].score).toBe(5);
      const little = panel.getByRole('button', { name: 'Zingen in een koor, veel' });
      expect((await tap(page, little))._custom[0].score).toBe(1);
      await expect(panel.getByRole('button', { name: 'Zingen in een koor, een beetje' })).toBeVisible();
      // The cross takes it away.
      const remove = panel.getByRole('button', { name: 'Weghalen: Zingen in een koor' });
      expect((await remove.boundingBox()).width).toBeGreaterThanOrEqual(44);
      expect(await tap(page, remove)).toEqual({ _v: 2 });
      await expect(panel.getByText('Zingen in een koor')).toHaveCount(0);
      await expect(panel.locator('.xb-add-summary')).toBeFocused();
      // It is not on the other side either.
      await page.getByRole('tab', { name: /^Belasting/ }).tap();
      await expect(page.locator('.xb-panel.is-active').getByText('Zingen in een koor')).toHaveCount(0);
    } finally { await context.close(); }
  });

  test('chips have the colours of their groups, Overige the colour the author chose with its white ring', async ({ academyOrigin, browser, request }) => {
    const block = balanceBlock(data => {
      data.otherColor = 'psycho';
      data.factors.push({ id: 'opt_care', label: text('Mantelzorg'), category: 'load', domain: 'coral' });
    });
    const { code } = await liveSession(request, academyOrigin, block);
    const { context, page } = await joinOnPhone(browser, academyOrigin, code);
    try {
      const colour = name => page.getByRole('button', { name: name + ', niet gekozen' }).locator('.xb-dot')
        .evaluate(dot => [getComputedStyle(dot).backgroundColor, getComputedStyle(dot).boxShadow]);
      const [sleep, worry, work, care] = await Promise.all(['Slecht slapen', 'Zorgen of piekeren', 'Werkdruk', 'Mantelzorg'].map(colour));
      expect(new Set([sleep[0], worry[0], work[0]]).size).toBe(3);
      // Overige has the colour of Gedachten en gevoel here, so its dot has a white ring.
      expect(care[0]).toBe(worry[0]);
      expect(care[1]).toContain('rgb(255, 255, 255)');
      expect(worry[1]).toBe('none');
    } finally { await context.close(); }
  });
});

test.describe('on a phone in both languages', () => {
  for (const [language, width] of [['nl', 360], ['nl', 390], ['de', 360], ['de', 390]]) {
    test(`the classic view fits a ${width} pixel phone in ${language} without cut words`, async ({ academyOrigin, browser, request }) => {
      const block = balanceBlock(data => {
        data.factors.push({ id: 'opt_care', label: { nl: 'Mantelzorg voor een ouder', de: 'Pflege eines Elternteils', en: '' }, category: 'load', domain: 'coral' });
      });
      const { code } = await liveSession(request, academyOrigin, block, draft => { draft.enabledLanguages = ['nl', 'de']; });
      const context = await browser.newContext({ ...PHONE, viewport: { width, height: 740 }, locale: language === 'de' ? 'de-DE' : 'nl-NL' });
      const page = await context.newPage();
      try {
        await page.goto(academyOrigin + '/doe-mee/' + code);
        await page.locator('.xl-welcome-card .xl-cta-btn').click();
        await expect(page.locator('.xb-picker')).toBeVisible({ timeout: 8000 });
        const problems = () => page.evaluate(() => {
          const visible = node => node.offsetParent && getComputedStyle(node).visibility !== 'hidden';
          // A word that is broken over two lines has two boxes.
          const cut = [...document.querySelectorAll('.xb-chip-name, .xb-area span, .xb-tab-name, .xb-add-summary')].filter(visible).flatMap(node => {
            const found = [];
            const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
            const range = document.createRange();
            for (let part = walker.nextNode(); part; part = walker.nextNode()) {
              let at = 0;
              for (const word of part.data.split(/(\s+)/)) {
                range.setStart(part, at);
                range.setEnd(part, at + word.length);
                if (word.trim() && range.getClientRects().length > 1) found.push(word);
                at += word.length;
              }
            }
            return found;
          });
          return {
            wider: document.documentElement.scrollWidth > innerWidth,
            cut,
            small: [...document.querySelectorAll('main button, main input, main summary')].filter(visible)
              .filter(node => node.offsetHeight < 44 || node.offsetWidth < 44).map(node => node.className),
            zooms: [...document.querySelectorAll('main input')].filter(node => visible(node) && parseFloat(getComputedStyle(node).fontSize) < 16).map(node => node.className),
          };
        });
        const clean = { wider: false, cut: [], small: [], zooms: [] };
        const chips = page.locator('.xb-panel.is-active .xb-chip');
        for (const index of [0, 1, 1, 2, 2, 2]) await chips.nth(index).tap();
        expect(await problems()).toEqual(clean);
        await page.locator('.xb-panel.is-active .xb-add-summary').tap();
        await expect(page.locator('.xb-panel.is-active .xb-input')).toBeFocused();
        await page.locator('.xb-panel.is-active .xb-input').fill('Lange autoritten');
        await page.locator('.xb-panel.is-active .xb-area').last().tap();
        await page.locator('.xb-panel.is-active .xb-add-button').tap();
        await expect(page.locator('.xb-panel.is-active .xb-own')).toHaveCount(1);
        await page.locator('.xb-panel.is-active .xb-add-summary').tap();
        expect(await problems()).toEqual(clean);
        await page.getByRole('tab', { name: /^(Belastbaarheid|Belastbarkeit)/ }).tap();
        expect(await problems()).toEqual(clean);
      } finally { await context.close(); }
    });
  }
});

test.describe('what people take home from the classic view', () => {
  test.use(PHONE);

  test('the summary and the PDF name the level people chose instead of a score', async ({ academyPage: page, academyOrigin, request }) => {
    const course = await createCourse(request, academyOrigin, balanceBlock());
    const { share } = await (await request.post(academyOrigin + '/api/elearning/expeditions/' + course.id + '/sharing', {
      headers: AUTH, data: { action: 'update_public', enabled: true, collectResponses: false } })).json();
    await page.goto(academyOrigin + '/start/' + share.token);
    await page.getByRole('button', { name: 'Start de xPEDitie' }).click();
    for (const name of ['Slecht slapen', 'Moe zijn', 'Moe zijn', 'Werkdruk', 'Werkdruk', 'Werkdruk']) await page.locator('.xb-panel.is-active .xb-chip').filter({ hasText: name }).click();
    await page.getByRole('tab', { name: /^Belastbaarheid/ }).click();
    await page.locator('.xb-panel.is-active .xb-chip').filter({ hasText: 'Wandelen' }).click();
    await page.getByRole('button', { name: 'Afronden', exact: true }).click();
    await expect(page.locator('.el-summary-balance-col')).toHaveText([
      'BelastingMoe zijn (gemiddeld)Slecht slapen (een beetje)Werkdruk (veel)', 'BelastbaarheidWandelen (een beetje)']);
    await expect(page.locator('.xs-card')).not.toHaveCount(0, { timeout: 15_000 });
    await page.evaluate(() => { window.print = () => {}; });
    await page.getByRole('button', { name: 'Bewaar als PDF' }).click();
    await expect(page.locator('.xs-print-sides li')).toHaveText(['Moe zijn (gemiddeld)', 'Slecht slapen (een beetje)', 'Werkdruk (veel)', 'Wandelen (een beetje)']);
  });

  test('a live phone keeps the levels on its closing screen', async ({ academyOrigin, browser, request }) => {
    const { code } = await liveSession(request, academyOrigin, balanceBlock());
    const { context, page } = await joinOnPhone(browser, academyOrigin, code);
    try {
      const chip = page.locator('.xb-panel.is-active .xb-chip').filter({ hasText: 'Werkdruk' });
      await tap(page, chip);
      expect((await tap(page, chip))).toEqual(expect.objectContaining({ _v: 2 }));
      await expect(chip).toHaveAccessibleName('Werkdruk, gemiddeld');
      expect((await request.patch(academyOrigin + '/api/elearning/live-sessions/' + code, { headers: AUTH, data: { status: 'ended' } })).ok()).toBe(true);
      await expect(page.locator('.xl-ended-card')).toBeVisible({ timeout: 8000 });
      await expect(page.locator('.xl-ended-cards .xs-card')).not.toHaveCount(0, { timeout: 15_000 });
      await page.evaluate(() => { window.print = () => {}; });
      await page.getByRole('button', { name: 'Bewaar als PDF' }).tap();
      await expect(page.locator('.xs-print-sides li')).toHaveText(['Werkdruk (gemiddeld)']);
    } finally { await context.close(); }
  });
});

test('the beamer draws a classic phone the same as a phone with scores', async ({ academyPage: page, academyOrigin, browser, request }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const classic = balanceBlock();
  const sleep = factor(classic, 'Slecht slapen'), work = factor(classic, 'Werkdruk'), walk = factor(classic, 'Wandelen');
  const classicLive = await liveSession(request, academyOrigin, classic);
  const scoresLive = await liveSession(request, academyOrigin, balanceBlock(data => { data.scaleStyle = 'scores'; }));
  // A classic phone: medium for Slecht slapen, a lot for Werkdruk, a little for Wandelen.
  const { context, page: phone } = await joinOnPhone(browser, academyOrigin, classicLive.code);
  try {
    for (const name of ['Slecht slapen', 'Slecht slapen', 'Werkdruk', 'Werkdruk', 'Werkdruk']) await phone.locator('.xb-panel.is-active .xb-chip').filter({ hasText: name }).tap();
    await phone.getByRole('tab', { name: /^Belastbaarheid/ }).tap();
    await phone.locator('.xb-panel.is-active .xb-chip').filter({ hasText: 'Wandelen' }).tap();
    // Quick taps send one answer, with the scores of the levels.
    await expect.poll(async () => (await aggregate(request, academyOrigin, classicLive.code)).factors, { timeout: 8000 })
      .toEqual({ [sleep.id]: { people: 1, total: 3 }, [work.id]: { people: 1, total: 5 }, [walk.id]: { people: 1, total: 1 } });
  } finally { await context.close(); }
  const scores = { _v: 2, [sleep.id]: 3, [work.id]: 5, [walk.id]: 1 };
  // A phone with scores sends the same scores, by hand, to a balance with scores.
  const sent = await request.post(academyOrigin + '/api/elearning/public/live/' + scoresLive.code + '/answer', { data: { sessionId: 'lrn_scores_1', blockId: 'blk_balance', value: scores } });
  expect(sent.ok(), await sent.text()).toBe(true);
  const classicTotal = await aggregate(request, academyOrigin, classicLive.code);
  expect(await aggregate(request, academyOrigin, scoresLive.code)).toEqual(classicTotal);

  const drawn = async course => {
    await page.goto(academyOrigin + '/expedities/' + course.id + '/presenteren');
    await page.locator('#xp-btn-group').click();
    const scale = page.locator('.xp-balance-drawing svg');
    await expect(scale.locator('.xped-balance-ball')).toHaveCount(3, { timeout: 8000 });
    return scale.evaluate(svg => [svg.getAttribute('data-tilt'), svg.getAttribute('aria-label'),
      [...svg.querySelectorAll('.xped-balance-ball')].map(ball => ball.getAttribute('transform'))]);
  };
  const fromClassic = await drawn(classicLive.course);
  expect(fromClassic[1]).toMatch(/Werkdruk/);
  expect(await drawn(scoresLive.course)).toEqual(fromClassic);
});

test('an author switches the view, the canvas shows it, and the answers on a phone stay as they were', async ({ academyPage: page, academyOrigin, browser, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const block = balanceBlock(data => { data.scaleStyle = 'scores'; });
  const course = await createCourse(request, academyOrigin, block);
  const { share } = await (await request.post(academyOrigin + '/api/elearning/expeditions/' + course.id + '/sharing', {
    headers: AUTH, data: { action: 'update_public', enabled: true, collectResponses: false } })).json();
  const ids = Object.fromEntries(['Slecht slapen', 'Moe zijn', 'Werkdruk', 'Wandelen'].map(name => [name, factor(block, name).id]));
  const saved = async () => (await (await request.get(academyOrigin + '/api/elearning/expeditions/' + course.id, { headers: AUTH })).json())
    .expedition.modules[0].steps[0].blocks[0].data.scaleStyle;

  // A phone that answered with scores: 2 and 4 on Belasting, 5 on Wandelen and an item of its own at 1.
  const answer = { _v: 2, [ids['Slecht slapen']]: 2, [ids['Moe zijn']]: 4, [ids.Wandelen]: 5,
    _custom: [{ id: 'c_koor', label: 'Koor', category: 'resource', domain: 'other', score: 1 }] };
  const learner = await browser.newContext(PHONE);
  await signIn(learner, academyOrigin);
  await learner.addInitScript(([key, value]) => {
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({ answers: { blk_balance: value } }));
  }, ['xped_el_progress_' + share.token, answer]);
  const phone = await learner.newPage();
  const open = async () => {
    await phone.goto(academyOrigin + '/start/' + share.token);
    await phone.getByRole('button', { name: /^(Start|Verder)/ }).first().click();
    await expect(phone.locator('.xb-picker')).toBeVisible();
  };
  const kept = () => phone.evaluate(prefix => Object.keys(localStorage).filter(key => key.startsWith(prefix))
    .map(key => JSON.parse(localStorage.getItem(key)).answers).find(answers => answers && answers.blk_balance)?.blk_balance, 'xped_el_progress_' + share.token + ':group:');

  try {
    await open();
    await expect(phone.getByRole('button', { name: 'Slecht slapen, 2 van 5' })).toBeVisible();

    // The setting, with its help, in the balance's settings; the canvas shows the chips at once.
    await page.goto(academyOrigin + '/expedities/' + course.id + '/bewerken?module=' + course.modules[0].id + '&step=' + course.modules[0].steps[0].id);
    await page.locator('#el-insp-block').click();
    const settings = page.locator('#el-inspector-body');
    const view = settings.getByRole('group', { name: 'Weergave' });
    await expect(view).toHaveAccessibleDescription('Je kunt altijd wisselen: de antwoorden blijven bewaard.');
    const scoresChoice = view.getByRole('button', { name: 'Nieuw: keuze 1 t/m 5 per item' });
    const classicChoice = view.getByRole('button', { name: 'Klassiek: tikken, 3 gewichten' });
    await expect(scoresChoice).toHaveAttribute('aria-pressed', 'true');
    const canvas = page.locator('.el-canvas-block-wrap').first();
    await expect(canvas.locator('.xb-tile').first()).toBeVisible();
    await classicChoice.click();
    await expect.poll(saved, { timeout: 15_000 }).toBe('classic');
    await expect(canvas.locator('.xb-chip').first()).toBeVisible();
    await expect(canvas.locator('.xb-tile')).toHaveCount(0);
    await expect(settings.getByRole('group', { name: 'Weergave' }).getByRole('button', { name: 'Klassiek: tikken, 3 gewichten' })).toHaveAttribute('aria-pressed', 'true');

    // The phone shows the scores as levels: 2 is medium, 4 and 5 are a lot, 1 is a little.
    await open();
    await expect(phone.getByRole('button', { name: 'Slecht slapen, gemiddeld' })).toHaveAttribute('aria-pressed', 'true');
    await expect(phone.getByRole('button', { name: 'Moe zijn, veel' })).toBeVisible();
    await phone.getByRole('tab', { name: /^Belastbaarheid/ }).click();
    await expect(phone.getByRole('button', { name: 'Wandelen, veel' })).toBeVisible();
    await expect(phone.getByRole('button', { name: 'Koor, een beetje' })).toBeVisible();
    // A tap on another chip sends the others as they were.
    await phone.getByRole('tab', { name: /^Belasting/ }).click();
    await phone.getByRole('button', { name: 'Werkdruk, niet gekozen' }).click();
    await expect.poll(kept).toEqual({ ...answer, [ids.Werkdruk]: 1 });

    // Back to the scores from 1 to 5: nothing was lost.
    await page.locator('#el-inspector-body').getByRole('group', { name: 'Weergave' }).getByRole('button', { name: 'Nieuw: keuze 1 t/m 5 per item' }).click();
    await expect.poll(saved, { timeout: 15_000 }).toBe('scores');
    await open();
    await expect(phone.getByRole('button', { name: 'Slecht slapen, 2 van 5' })).toBeVisible();
    await expect(phone.getByRole('button', { name: 'Moe zijn, 4 van 5' })).toBeVisible();
    await expect(phone.getByRole('button', { name: 'Werkdruk, 1 van 5' })).toBeVisible();
    await phone.getByRole('tab', { name: /^Belastbaarheid/ }).click();
    await expect(phone.getByRole('button', { name: 'Wandelen, 5 van 5' })).toBeVisible();
    await expect(phone.getByRole('button', { name: 'Koor, 1 van 5' })).toBeVisible();
  } finally { await learner.close(); }
});
