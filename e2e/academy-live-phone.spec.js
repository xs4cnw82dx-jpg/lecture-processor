const { test, expect } = require('./helpers/academy-service');

const AUTH = { Authorization: 'Bearer academy-preview-token' };

// A course with every kind of question a phone can answer, next to the starter's own slides.
async function liveCourse(request, origin, change) {
  const { expedition: starter } = await (await request.get(origin + '/api/academy/starters/wij-teams-live', { headers: AUTH })).json();
  const text = nl => ({ nl, de: '', en: '' });
  starter.modules.push({ id: 'mod_more', title: text('Extra vragen'), domain: 'general', estimatedMinutes: 5, visibleToLearners: true, steps: [
    { id: 'stp_multi', title: text('Meer antwoorden'), blocks: [{ id: 'blk_multi', type: 'mcq', settings: { allowMultiple: true }, data: { question: text('Wat geeft jou rust?'), graded: false,
      options: ['Wandelen', 'Muziek', 'Koffie met iemand'].map((label, i) => ({ id: 'opt_' + i, label: text(label), isCorrect: false })) } }] },
    { id: 'stp_rank', title: text('Volgorde'), blocks: [{ id: 'blk_rank', type: 'ranking', data: { question: text('Wat is belangrijk?'),
      items: ['Slaap', 'Beweging', 'Steun'].map((label, i) => ({ id: 'itm_' + i, label: text(label) })) } }] },
    { id: 'stp_pictures', title: text('Waarom voelen mensen pijn?'), blocks: [{ id: 'blk_pictures', type: 'image_choice', settings: { allowMultiple: true }, data: { question: text('Waarom voelen mensen pijn?'),
      options: ['Er is schade', 'Er is geen schade', 'Allebei kan'].map((label, i) => ({ id: 'pic_' + i, label: text(label), detail: text('Een korte uitleg bij dit plaatje.'),
        media: { kind: 'xped', staticPath: '/static/images/xped/xped-jan.png' } })) } }] },
    { id: 'stp_profile', title: text('Over jou'), blocks: [{ id: 'blk_profile', type: 'profile_form', data: { title: text('Vertel iets over jezelf'),
      questions: [{ id: 'q_work', label: text('Werk je?') }], options: ['Ja', 'Nee'].map(label => ({ id: 'w_' + label, question: 'q_work', label: text(label) })) } }] },
    { id: 'stp_table', title: text('Wat zegt een scan?'), blocks: [{ id: 'blk_table', type: 'data_table', data: { title: text('Zichtbaar zonder klachten'),
      columns: ['20 jaar', '50 jaar', '80 jaar'].map((label, i) => ({ id: 'col_' + i, label: text(label) })),
      rows: [{ id: 'row_1', label: text('Veranderde tussenwervelschijf'), values: ['37%', '80%', '96%'] }] } }] },
    { id: 'stp_open', title: text('In je eigen woorden'), blocks: [{ id: 'blk_open', type: 'reflection', data: { prompt: text('Wat neem je mee?') } }] },
  ] });
  if (change) change(starter);
  const created = await request.post(origin + '/api/elearning/expeditions', { headers: AUTH, data: starter });
  expect(created.ok(), await created.text()).toBe(true);
  const { expedition } = await created.json();
  const started = await (await request.post(origin + '/api/elearning/expeditions/' + expedition.id + '/live-sessions', { headers: AUTH, data: {} })).json();
  const patch = async data => {
    const response = await request.patch(origin + '/api/elearning/live-sessions/' + started.session.code, { headers: AUTH, data });
    expect(response.ok()).toBe(true);
    return response.json();
  };
  return { code: started.session.code, slides: started.slides, patch, index: id => started.slides.findIndex(slide => slide.blocks.some(block => block.id === id)) + 1 };
}

async function phone(browser, options = {}) {
  const context = await browser.newContext({ viewport: { width: 390, height: 664 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2, ...options });
  return { context, page: await context.newPage() };
}

for (const [language, width] of [['nl', 390], ['nl', 360], ['de', 390], ['de', 430]]) {
  test('every live screen fits a ' + width + ' px phone without codes or tiny buttons in ' + language, async ({ academyOrigin, browser, request }) => {
    test.setTimeout(120_000);
    const live = await liveCourse(request, academyOrigin);
    const { context, page } = await phone(browser, { viewport: { width, height: 664 } });
    await context.addCookies([{ name: 'xped-language', value: language, url: academyOrigin }]);
    const problems = label => page.evaluate(([name, checkSize]) => {
      const visible = node => node.offsetParent && getComputedStyle(node).visibility !== 'hidden';
      return {
        name,
        wider: document.documentElement.scrollWidth > innerWidth,
        // "feit.option" and the like are names from the code, never text for people.
        codes: (document.body.innerText.match(/\b[a-z]+(?:\.[a-zA-Z][\w-]*)+\b/g) || []).filter(word => !word.startsWith('xped.academy')),
        // A box inside a label is tapped through its label.
        small: checkSize ? [...document.querySelectorAll('main button, main input, main textarea, #xl-status button')].filter(node => visible(node))
          .map(node => node.closest('label') || node).filter(node => node.offsetHeight < 44 || node.offsetWidth < 44).map(node => node.className) : [],
        // Only fields that take text make an iPhone zoom in.
        zooms: [...document.querySelectorAll('main input:not([type=checkbox]):not([type=radio]), main textarea')].filter(node => visible(node) && parseFloat(getComputedStyle(node).fontSize) < 16).map(node => node.className),
        // Every box has the Academy's own look.
        native: [...document.querySelectorAll('main input[type=checkbox], main input[type=radio]')].filter(node => visible(node) && getComputedStyle(node).appearance !== 'none').map(node => node.parentElement.className),
      };
    }, [label, !label.startsWith('balance')]);
    const clean = { wider: false, codes: [], small: [], zooms: [], native: [] };
    try {
      await page.goto(academyOrigin + '/doe-mee');
      await expect(page.locator('.xl-code-input')).toBeVisible();
      expect(await problems('code')).toMatchObject(clean);
      await page.goto(academyOrigin + '/doe-mee/' + live.code);
      await page.locator('.xl-welcome-card .xl-cta-btn').click();
      for (let index = 1; index <= live.slides.length; index++) {
        const { blocks, title } = live.slides[index - 1];
        await live.patch({ currentSlideIndex: index });
        const question = blocks.find(block => ['mcq', 'image_choice', 'profile_form', 'myth_fact', 'scale', 'wordcloud', 'ranking', 'reflection', 'balance_scale', 'mini_plan'].includes(block.type));
        if (question) await expect(page.locator('[data-block-id="' + question.id + '"]')).toBeVisible({ timeout: 8000 });
        else await expect(page.locator('.xl-info-card h1')).toHaveText(title.nl, { timeout: 8000 });
        expect(await problems((question?.type === 'balance_scale' ? 'balance ' : '') + index)).toMatchObject(clean);
      }
      await live.patch({ status: 'ended' });
      await expect(page.locator('.xl-ended-card')).toBeVisible({ timeout: 8000 });
      expect(await problems('ended')).toMatchObject(clean);
    } finally { await context.close(); }
  });
}

test('one tap is enough, and a reload loses neither the place nor the closing card', async ({ academyOrigin, browser, request }) => {
  const live = await liveCourse(request, academyOrigin);
  const { context, page } = await phone(browser);
  const counted = async id => (await live.patch({})).aggregates[id];
  try {
    await page.goto(academyOrigin + '/doe-mee/' + live.code);
    await page.getByRole('button', { name: 'Doe mee' }).tap();
    await live.patch({ currentSlideIndex: live.index('blk_15_1') });
    const steps = page.locator('[data-block-id="blk_15_1"]');
    const plan = live.slides[live.index('blk_15_1') - 1].blocks.find(block => block.id === 'blk_15_1');
    const label = id => plan.data.suggestions.find(option => option.id === id).label.nl;
    for (const name of ['sug_wandelen', 'sug_leuk', 'sug_praten'].map(label)) {
      await steps.getByRole('checkbox', { name }).tap();
    }
    await expect(page.locator('#xl-status-text')).toHaveText('Verstuurd · je kunt nog wijzigen');
    await expect.poll(async () => (await counted('blk_15_1')).counts.sug_wandelen).toBe(1);
    // A fourth choice explains itself instead of doing nothing.
    const full = steps.getByRole('checkbox', { name: label('sug_slaap') });
    await full.tap();
    await expect(full).toHaveAttribute('aria-checked', 'false');
    await expect(steps.getByText('Je kunt er 3 kiezen.')).toBeVisible();

    await page.reload();
    await expect(steps.getByRole('checkbox', { name: label('sug_leuk') })).toHaveAttribute('aria-checked', 'true');
    await expect(page.locator('.xl-welcome-card')).toHaveCount(0);

    await live.patch({ status: 'ended' });
    await expect(page.locator('.xl-ended-card')).toBeVisible({ timeout: 8000 });
    await page.reload();
    await expect(page.locator('.xl-ended-card')).toBeVisible();
    const kept = await page.evaluate(code => JSON.parse(localStorage.getItem('xped-live:' + code)).kept.blk_15_1.items, live.code);
    expect(kept).toContain(label('sug_praten'));
    // The cards are drawn after the page has loaded; wait until they stand still before tapping below them.
    await expect.poll(() => page.locator('.xl-ended-cards .xs-card img').evaluateAll(pictures => pictures.length > 0 && pictures.every(picture => picture.complete))).toBe(true);
    await page.getByRole('button', { name: 'Wis mijn antwoorden van deze telefoon' }).tap();
    await expect(page.locator('.xl-ended-card')).toHaveCount(0);
    expect(await page.evaluate(code => localStorage.getItem('xped-live:' + code), live.code)).toBeNull();
  } finally { await context.close(); }
});

test('several answers, a word limit and an order all reach the screen', async ({ academyOrigin, browser, request }) => {
  const live = await liveCourse(request, academyOrigin, course => { course.modules[0].steps[0].blocks[0].data.maxWords = 2; });
  const { context, page } = await phone(browser);
  const aggregate = async id => (await live.patch({})).aggregates[id];
  try {
    await page.goto(academyOrigin + '/doe-mee/' + live.code);
    await page.getByRole('button', { name: 'Doe mee' }).tap();
    await live.patch({ currentSlideIndex: live.index('blk_1_1') });
    for (const word of ['moe', 'lastig']) {
      await page.locator('.xl-word-form input').fill(word);
      await page.locator('.xl-word-form button').tap();
      await expect(page.locator('.xl-word-chip', { hasText: word })).toBeVisible();
    }
    await expect(page.locator('.xl-word-form')).toBeHidden();
    await page.getByRole('button', { name: 'Verwijder moe' }).tap();
    await expect(page.locator('.xl-word-form')).toBeVisible();
    await expect.poll(async () => (await aggregate('blk_1_1')).words.map(item => item.word)).toEqual(['lastig']);

    await live.patch({ currentSlideIndex: live.index('blk_multi') });
    const multi = page.locator('[data-block-id="blk_multi"]');
    await expect(multi).toContainText('Meerdere antwoorden mogelijk');
    await multi.getByRole('checkbox', { name: 'Wandelen' }).tap();
    await multi.getByRole('checkbox', { name: 'Muziek' }).tap();
    await expect.poll(async () => (await aggregate('blk_multi')).counts).toMatchObject({ opt_0: 1, opt_1: 1 });
    expect((await aggregate('blk_multi')).count).toBe(1);
    await multi.getByRole('checkbox', { name: 'Wandelen' }).tap();
    await expect.poll(async () => (await aggregate('blk_multi')).counts.opt_0 || 0).toBe(0);

    await live.patch({ currentSlideIndex: live.index('blk_rank') });
    await page.getByRole('button', { name: 'Steun omhoog' }).tap();
    await expect(page.locator('#xl-status-text')).toContainText('Verstuurd');
    const scores = (await aggregate('blk_rank')).scores;
    expect(scores.itm_2).toBeGreaterThan(scores.itm_1);
  } finally { await context.close(); }
});

test('an answer given without a connection arrives later, and typed text outlives a slide change', async ({ academyOrigin, browser, request }) => {
  const live = await liveCourse(request, academyOrigin);
  const { context, page } = await phone(browser);
  try {
    await page.goto(academyOrigin + '/doe-mee/' + live.code);
    await page.getByRole('button', { name: 'Doe mee' }).tap();
    await live.patch({ currentSlideIndex: live.index('blk_9_1') });
    const choice = page.locator('[data-block-id="blk_9_1"]').getByRole('radio').nth(1);
    await expect(choice).toBeVisible({ timeout: 8000 });
    await context.setOffline(true);
    await choice.tap();
    await expect(page.locator('#xl-status-text')).toContainText('Je antwoord blijft bewaard');
    await expect(choice).toHaveAttribute('aria-checked', 'true');
    await context.setOffline(false);
    await expect(page.locator('#xl-status-text')).toContainText('Verstuurd', { timeout: 12_000 });
    await expect.poll(async () => (await live.patch({})).aggregates.blk_9_1.counts.opt_9_b).toBe(1);
    // The room sees the right answer, and so does the phone.
    await live.patch({ resultsVisible: true, revealCorrect: true });
    await expect(choice).toHaveClass(/is-correct/, { timeout: 8000 });
    await expect(page.locator('.xl-explanation')).toBeVisible();

    await live.patch({ currentSlideIndex: live.index('blk_open') });
    await page.locator('.xl-textarea').fill('Rustig opbouwen');
    // Closing the answers leaves the text alone.
    await live.patch({ votingLocked: true });
    await expect(page.locator('#xl-status-text')).toHaveText('De antwoorden zijn gesloten', { timeout: 8000 });
    await expect(page.locator('.xl-textarea')).toHaveValue('Rustig opbouwen');
    await expect(page.locator('.xl-textarea')).toBeDisabled();
    await live.patch({ currentSlideIndex: live.index('blk_rank') });
    await expect(page.locator('#xl-status-text')).toContainText('Je tekst is bewaard', { timeout: 8000 });
    await live.patch({ currentSlideIndex: live.index('blk_open') });
    await expect(page.locator('.xl-textarea')).toHaveValue('Rustig opbouwen', { timeout: 8000 });
  } finally { await context.close(); }
});

const blockIn = (course, id) => course.modules.flatMap(module => module.steps).flatMap(step => step.blocks).find(block => block.id === id);

test('a drawing opens at a readable size', async ({ academyOrigin, browser, request }) => {
  // Without an upright version for phones, the wide drawing opens on request.
  const live = await liveCourse(request, academyOrigin, course => { blockIn(course, 'blk_4_2').data.svgMarkupMobile = ''; });
  const { context, page } = await phone(browser);
  try {
    await page.goto(academyOrigin + '/doe-mee/' + live.code);
    await page.getByRole('button', { name: 'Doe mee' }).tap();
    await live.patch({ currentSlideIndex: live.index('blk_4_2') });
    await page.getByRole('button', { name: 'Bekijk de tekening' }).tap();
    const drawing = page.locator('.xl-viewer-image');
    await expect.poll(() => drawing.evaluate(img => img.naturalWidth)).toBeGreaterThan(0);
    expect((await drawing.boundingBox()).width).toBeGreaterThanOrEqual(900);
    await page.getByRole('button', { name: 'Sluiten' }).tap();
    await expect(page.locator('#xl-viewer')).toBeHidden();
  } finally { await context.close(); }
});

test('a drawing or picture on the phone keeps the sentence under it on the big screen', async ({ academyOrigin, browser, request }) => {
  const live = await liveCourse(request, academyOrigin);
  const { context, page } = await phone(browser);
  const card = page.locator('.xl-info-card');
  const captionOf = id => live.slides[live.index(id) - 1].blocks.find(block => block.id === id).data.caption.nl;
  try {
    await page.goto(academyOrigin + '/doe-mee/' + live.code);
    await page.getByRole('button', { name: 'Doe mee' }).tap();
    for (const [id, art] of [['blk_8b_1', '.xl-info-drawing'], ['blk_2_2', '.xl-info-image']]) {
      await live.patch({ currentSlideIndex: live.index(id) });
      await expect(card.locator(art)).toBeVisible({ timeout: 8000 });
      await expect(card.locator('.xl-info-caption')).toHaveText(captionOf(id));
      // The sentence follows the picture it belongs to.
      expect(await card.evaluate((node, selector) => Boolean(node.querySelector(selector).compareDocumentPosition(node.querySelector('.xl-info-caption')) & Node.DOCUMENT_POSITION_FOLLOWING), art)).toBe(true);
    }
  } finally { await context.close(); }
});
