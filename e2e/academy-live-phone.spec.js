const { test, expect } = require('./helpers/academy-service');

const AUTH = { Authorization: 'Bearer academy-preview-token' };

// A course with every kind of question a phone can answer, next to the starter's own slides.
async function liveCourse(request, origin, change, { collect = false } = {}) {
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
  if (collect) {
    const sharing = await request.post(origin + '/api/elearning/expeditions/' + expedition.id + '/sharing', {
      headers: AUTH, data: { action: 'update_public', enabled: true, collectResponses: true },
    });
    expect(sharing.ok()).toBe(true);
  }
  const started = await (await request.post(origin + '/api/elearning/expeditions/' + expedition.id + '/live-sessions', { headers: AUTH, data: {} })).json();
  const room = origin + '/api/elearning/live-sessions/' + started.session.code;
  // Open the projector as a real presenter would. Its slide changes then
  // use the meeting's allowance, separate from creating courses in this worker.
  const state = () => request.get(room + '/presenter-state', { headers: AUTH });
  expect((await state()).ok()).toBe(true);
  const patch = async data => {
    const response = Object.keys(data).length ? await request.patch(room, { headers: AUTH, data }) : await state();
    expect(response.status()).toBe(200);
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
    // The phone's own language decides, as for a participant who scans the code.
    const { context, page } = await phone(browser, { viewport: { width, height: 664 }, locale: language === 'de' ? 'de-DE' : 'nl-NL' });
    const problems = label => page.evaluate(name => {
      const visible = node => node.offsetParent && getComputedStyle(node).visibility !== 'hidden';
      return {
        name,
        wider: document.documentElement.scrollWidth > innerWidth,
        // "feit.option" and the like are names from the code, never text for people.
        codes: (document.body.innerText.match(/\b[a-z]+(?:\.[a-zA-Z][\w-]*)+\b/g) || []).filter(word => !word.startsWith('xped.academy')),
        // A box inside a label is tapped through its label.
        small: [...document.querySelectorAll('main button, main input, main textarea, #xl-status button')].filter(node => visible(node))
          .map(node => node.closest('label') || node).filter(node => node.offsetHeight < 44 || node.offsetWidth < 44).map(node => node.className),
        // Only fields that take text make an iPhone zoom in.
        zooms: [...document.querySelectorAll('main input:not([type=checkbox]):not([type=radio]), main textarea')].filter(node => visible(node) && parseFloat(getComputedStyle(node).fontSize) < 16).map(node => node.className),
        // Every box has the Academy's own look.
        native: [...document.querySelectorAll('main input[type=checkbox], main input[type=radio]')].filter(node => visible(node) && getComputedStyle(node).appearance !== 'none').map(node => node.parentElement.className),
      };
    }, label);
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
        expect(await problems(String(index))).toMatchObject(clean);
        // The balance also with a panel open, in the group that has an item of one's own.
        if (question?.type === 'balance_scale') {
          await page.locator('.xb-panel.is-active .xb-tile:not(.is-add)').first().click();
          await expect(page.locator('.xb-sheet.is-open')).toBeVisible();
          expect(await problems('balance panel ' + index)).toMatchObject(clean);
          await page.locator('.xb-panel.is-active .xb-tile.is-add').first().click();
          await expect(page.locator('.xb-sheet.is-open .xb-input')).toBeVisible();
          expect(await problems('balance own item ' + index)).toMatchObject(clean);
          await page.keyboard.press('Escape');
        }
      }
      await live.patch({ status: 'ended' });
      await expect(page.locator('.xl-ended-card')).toBeVisible({ timeout: 8000 });
      expect(await problems('ended')).toMatchObject(clean);
    } finally { await context.close(); }
  });
}

test('opening a meeting is anonymous and joining gives only that meeting a phone identity', async ({ academyOrigin, browser, request }) => {
  const first = await liveCourse(request, academyOrigin, undefined, { collect: true });
  const second = await liveCourse(request, academyOrigin);
  const { context, page } = await phone(browser);
  const polls = [];
  page.on('request', req => {
    if (req.method() === 'GET' && req.url().includes('/api/elearning/public/live/')) {
      polls.push({ url: new URL(req.url()), member: req.headers()['x-xped-participant'] });
    }
  });
  try {
    await page.goto(academyOrigin + '/doe-mee');
    await page.evaluate(() => localStorage.setItem('xped_live_sid', 'old_unjoined_phone'));
    for (const meeting of [first, second]) {
      await page.goto(academyOrigin + '/doe-mee/' + meeting.code);
      const join = page.getByRole('button', { name: 'Doe mee' });
      await expect(join).toBeVisible();
      if (meeting === first) await expect(page.locator('.xl-privacy-line')).toContainText('de taal van de getoonde vragen en het uur waarin je antwoordt');
      expect((await meeting.patch({})).participantCount).toBe(0);
      expect(polls.at(-1).member).toBeUndefined();
      expect(await page.evaluate(code => localStorage.getItem('xped-live:' + code), meeting.code)).toBeNull();
      await join.click();
      await expect.poll(async () => (await meeting.patch({})).participantCount).toBe(1);
    }
    expect(polls.every(poll => !poll.url.search)).toBe(true);
    expect(new Set(polls.map(poll => poll.member).filter(Boolean)).size).toBe(2);
    expect(polls.every(poll => poll.member !== 'old_unjoined_phone')).toBe(true);
    const expires = await page.evaluate(code => JSON.parse(localStorage.getItem('xped-live:' + code)).expiresAt, second.code);
    expect(expires).toBeGreaterThan(Date.now());
    await page.reload();
    await expect(page.locator('.xl-wait-card')).toBeVisible();
    expect(await page.evaluate(code => JSON.parse(localStorage.getItem('xped-live:' + code)).expiresAt, second.code)).toBe(expires);
    // Erasing the meeting from the phone is offered on the closing card, not while it runs.
    await expect(page.getByText('Wis deze bijeenkomst van dit apparaat', { exact: true })).toHaveCount(0);
    await second.patch({ status: 'ended' });
    await expect(page.getByRole('heading', { name: 'Bedankt voor het meedoen!' })).toBeVisible({ timeout: 8000 });
    await page.getByText('Wis deze bijeenkomst van dit apparaat', { exact: true }).click();
    await page.getByRole('button', { name: 'Wis van dit apparaat' }).click();
    await expect(page.getByRole('heading', { name: 'Deze sessie is afgelopen' })).toBeVisible();
    await expect(page.locator('#xl-status-text')).toHaveText('Deze bijeenkomst is van dit apparaat gewist.');
    expect(await page.evaluate(code => localStorage.getItem('xped-live:' + code), second.code)).toBeNull();
    await page.goto(academyOrigin + '/doe-mee/' + first.code);
    await expect(page.locator('.xl-wait-card')).toBeVisible();
  } finally { await context.close(); }
});

test('single choice uses one Tab stop and arrow keys select and send an answer', async ({ academyOrigin, browser, request }) => {
  const meeting = await liveCourse(request, academyOrigin);
  const { context, page } = await phone(browser);
  try {
    await meeting.patch({ currentSlideIndex: meeting.index('blk_9_1') });
    await page.goto(academyOrigin + '/doe-mee/' + meeting.code);
    await page.getByRole('button', { name: 'Doe mee' }).click();
    const radios = page.locator('[data-block-id="blk_9_1"]').getByRole('radio');
    await radios.first().focus();
    await page.keyboard.press('ArrowRight');
    await expect(radios.nth(1)).toBeFocused();
    await expect(radios.nth(1)).toHaveAttribute('aria-checked', 'true');
    await expect(page.locator('#xl-status-text')).toHaveText('Verstuurd · je kunt nog wijzigen');
    expect(await radios.evaluateAll(options => options.filter(option => option.tabIndex === 0).length)).toBe(1);
    await page.keyboard.press('Home');
    await expect(radios.first()).toHaveAttribute('aria-checked', 'true');
    await page.keyboard.press('ArrowUp');
    await expect(radios.last()).toBeFocused();
    await page.keyboard.press('Tab');
    expect(await radios.evaluateAll(options => options.includes(document.activeElement))).toBe(false);
  } finally { await context.close(); }
});

test('a bilingual phone sends the language of the question it shows', async ({ academyOrigin, browser, request }) => {
  const meeting = await liveCourse(request, academyOrigin, course => {
    course.enabledLanguages = ['nl', 'de'];
    function translate(value) {
      if (!value || typeof value !== 'object') return;
      if (typeof value.nl === 'string' && value.nl) value.de = 'Geprüfter Text';
      for (const child of Object.values(value)) translate(child);
    }
    translate(course);
  }, { collect: true });
  const { context, page } = await phone(browser, { locale: 'de-DE' });
  try {
    await meeting.patch({ currentSlideIndex: meeting.index('blk_9_1') });
    await page.goto(academyOrigin + '/doe-mee/' + meeting.code);
    await expect(page.locator('.xl-privacy-line')).toContainText('die Sprache der angezeigten Fragen und die Stunde, in der Sie antworten');
    await page.getByRole('button', { name: 'Mitmachen' }).click();
    const question = page.locator('[data-block-id="blk_9_1"]');
    await expect(question.getByRole('heading')).toHaveText('Geprüfter Text');
    const submission = page.waitForRequest(req => req.method() === 'POST' && req.url().endsWith('/answer'));
    await question.getByRole('radio').first().click();
    expect((await submission).postDataJSON().language).toBe('de');
    await expect(page.getByText('Diese Veranstaltung vom Gerät löschen', { exact: true })).toHaveCount(0);
    await meeting.patch({ status: 'ended' });
    await expect(page.getByRole('heading', { name: 'Danke fürs Mitmachen!' })).toBeVisible({ timeout: 8000 });
    await page.getByText('Diese Veranstaltung vom Gerät löschen', { exact: true }).click();
    await page.getByRole('button', { name: 'Vom Gerät löschen' }).click();
    await expect(page.locator('#xl-status-text')).toHaveText('Diese Veranstaltung wurde von diesem Gerät gelöscht.');
  } finally { await context.close(); }
});

test('upgrading a phone keeps its older meeting answers and the original local deadline', async ({ academyOrigin, browser, request }) => {
  const meeting = await liveCourse(request, academyOrigin);
  await meeting.patch({ currentSlideIndex: meeting.index('blk_9_1') });
  const { context, page } = await phone(browser);
  const old = 'older_phone_membership';
  const at = Date.now() - 3 * 86400000;
  try {
    await request.post(academyOrigin + '/api/elearning/public/live/' + meeting.code + '/answer', {
      data: { sessionId: old, blockId: 'blk_9_1', value: 'opt_9_b' },
    });
    await page.goto(academyOrigin + '/doe-mee');
    await page.evaluate(({ code, old, at }) => {
      localStorage.setItem('xped_live_sid', old);
      localStorage.setItem('xped-live:' + code, JSON.stringify({ at, kept: {}, drafts: {} }));
    }, { code: meeting.code, old, at });
    await page.goto(academyOrigin + '/doe-mee/' + meeting.code);
    await expect(page.locator('[data-option="opt_9_b"]')).toHaveAttribute('aria-checked', 'true');
    const stored = await page.evaluate(code => ({
      legacy: localStorage.getItem('xped_live_sid'), meeting: JSON.parse(localStorage.getItem('xped-live:' + code)),
    }), meeting.code);
    expect(stored.legacy).toBeNull();
    expect(stored.meeting.sid).not.toBe(old);
    expect(stored.meeting.expiresAt).toBe(at + 7 * 86400000);
    await page.reload();
    await expect(page.locator('[data-option="opt_9_b"]')).toHaveAttribute('aria-checked', 'true');
    expect((await meeting.patch({})).participantCount).toBe(1);
  } finally { await context.close(); }
});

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
    const pictures = page.locator('.xl-ended-cards .xs-card img');
    await expect(pictures.first()).toBeAttached();
    const decoded = await pictures.evaluateAll(images => Promise.all(images.map(async image => {
      await image.decode();
      return image.naturalWidth > 0 && image.naturalHeight > 0;
    })));
    expect(decoded.length).toBeGreaterThan(0);
    expect(decoded.every(Boolean)).toBe(true);
    await expect(page.getByText('Wis deze bijeenkomst van dit apparaat', { exact: true })).toBeVisible();
    await page.evaluate(code => {
      const saved = JSON.parse(localStorage.getItem('xped-live:' + code));
      localStorage.setItem('xped-live:' + code, JSON.stringify({ ...saved, expiresAt: Date.now() - 1 }));
    }, live.code);
    await page.reload();
    await expect.poll(() => page.evaluate(code => localStorage.getItem('xped-live:' + code), live.code)).toBeNull();
  } finally { await context.close(); }
});

test('the phone offers to erase the meeting only on its closing card, with its buttons in reach', async ({ academyOrigin, browser, request }) => {
  const live = await liveCourse(request, academyOrigin);
  const { context, page } = await phone(browser, { viewport: { width: 375, height: 812 } });
  const option = page.getByText('Wis deze bijeenkomst van dit apparaat', { exact: true });
  const erase = page.getByRole('button', { name: 'Wis van dit apparaat' });
  const questions = ['mcq', 'image_choice', 'profile_form', 'myth_fact', 'scale', 'wordcloud', 'ranking', 'reflection', 'balance_scale', 'mini_plan'];
  const info = live.slides.findIndex(slide => !slide.blocks.some(block => questions.includes(block.type))) + 1;
  try {
    await page.goto(academyOrigin + '/doe-mee/' + live.code);
    await expect(page.getByRole('button', { name: 'Doe mee' })).toBeVisible();
    await expect(option).toHaveCount(0);
    await page.getByRole('button', { name: 'Doe mee' }).tap();
    await expect(page.locator('.xl-wait-card')).toBeVisible();
    await expect(option).toHaveCount(0);
    await live.patch({ currentSlideIndex: live.index('blk_9_1') });
    await page.locator('[data-block-id="blk_9_1"]').getByRole('radio').first().tap();
    await expect(page.locator('#xl-status-text')).toHaveText('Verstuurd · je kunt nog wijzigen');
    await expect(option).toHaveCount(0);
    await live.patch({ currentSlideIndex: info });
    await expect(page.locator('.xl-info-card')).toBeVisible({ timeout: 8000 });
    await expect(option).toHaveCount(0);

    await live.patch({ status: 'ended' });
    await expect(page.getByRole('heading', { name: 'Bedankt voor het meedoen!' })).toBeVisible({ timeout: 8000 });
    // On the closing card, under the take-home actions.
    await expect(page.locator('.xl-ended-card').getByText('Wis deze bijeenkomst van dit apparaat', { exact: true })).toBeVisible();
    const pdf = page.getByRole('button', { name: 'Bewaar als PDF' });
    await expect(pdf).toBeVisible({ timeout: 15000 });
    // Measure both in the same frame, even when the pictures are just arriving.
    const [optionY, pdfY] = await option.evaluate((summary, button) =>
      [summary.getBoundingClientRect().top, button.getBoundingClientRect().top], await pdf.elementHandle());
    expect(optionY).toBeGreaterThan(pdfY);
    expect((await option.boundingBox()).height).toBeGreaterThanOrEqual(44);
    await expect(erase).toBeHidden();

    // Opened, its buttons show in full, clear of the status line at the foot of the screen.
    await option.click();
    await expect.poll(() => erase.evaluate(button => {
      const box = button.getBoundingClientRect();
      return box.bottom <= innerHeight && button.contains(document.elementFromPoint(box.x + box.width / 2, box.bottom - 3));
    })).toBe(true);
    for (const name of ['Annuleren', 'Wis van dit apparaat']) {
      expect((await page.getByRole('button', { name }).boundingBox()).height).toBeGreaterThanOrEqual(44);
    }
    // Escape and "Annuleren" close it again and leave the focus on the option.
    await page.keyboard.press('Escape');
    await expect(erase).toBeHidden();
    await expect(option).toBeFocused();
    await option.click();
    await page.getByRole('button', { name: 'Annuleren' }).click();
    await expect(erase).toBeHidden();
    await expect(option).toBeFocused();
    expect(await page.evaluate(code => localStorage.getItem('xped-live:' + code), live.code)).not.toBeNull();

    await option.click();
    await erase.click();
    await expect(page.getByRole('heading', { name: 'Deze sessie is afgelopen' })).toBeVisible();
    await expect(page.locator('#xl-status-text')).toHaveText('Deze bijeenkomst is van dit apparaat gewist.');
    expect(await page.evaluate(code => localStorage.getItem('xped-live:' + code), live.code)).toBeNull();
    await expect(option).toHaveCount(0);
  } finally { await context.close(); }
});

test('pictures arriving during an erase action keep the intended tap and visible controls', async ({ academyOrigin, browser, request }) => {
  const live = await liveCourse(request, academyOrigin);
  const { context, page } = await phone(browser, { viewport: { width: 375, height: 812 } });
  try {
    await page.addInitScript(() => {
      const encode = HTMLCanvasElement.prototype.toBlob;
      window.pictures = [];
      HTMLCanvasElement.prototype.toBlob = function (callback, ...args) {
        encode.call(this, blob => window.pictures.push(() => callback(blob)), ...args);
      };
      window.print = () => { window.printed = true; };
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => { window.copied = true; } } });
    });
    await page.goto(academyOrigin + '/doe-mee/' + live.code);
    await page.getByRole('button', { name: 'Doe mee' }).tap();
    await live.patch({ status: 'ended' });
    const option = page.getByText('Wis deze bijeenkomst van dit apparaat', { exact: true });
    const cancel = page.getByRole('button', { name: 'Annuleren' });
    const erase = page.getByRole('button', { name: 'Wis van dit apparaat' });
    for (const action of ['open', 'expanding', 'read', 'no focus', 'scroll away', 'cancel', 'erase']) {
      const height = action === 'expanding' ? 900 : action === 'scroll away' ? 667 : 812;
      await page.setViewportSize({ width: 375, height });
      if (action !== 'open') await page.reload();
      await option.waitFor();
      await page.waitForFunction(() => window.pictures.length === 2);
      if (action !== 'open' && action !== 'expanding') {
        await option.tap();
        await expect(erase).toBeInViewport({ ratio: 0.99 });
      }
      if (action === 'expanding') {
        // The confirmation fits initially, but the page is still too short to scroll the full picture height.
        await option.evaluate(summary => summary.parentElement.addEventListener('toggle', () => {
          window.pictures.forEach(finish => finish());
        }, { once: true }));
        await option.tap();
      } else if (action === 'read' || action === 'no focus' || action === 'scroll away') {
        if (action === 'no focus') await option.blur();
        if (action === 'scroll away') {
          const offscreen = await erase.evaluate(button => {
            window.scrollTo(0, 0);
            const bounds = button.getBoundingClientRect();
            return bounds.top + bounds.height / 2 > innerHeight;
          });
          expect(offscreen).toBe(true);
        }
        await page.evaluate(() => window.pictures.forEach(finish => finish()));
      } else {
        const target = action === 'open' ? option : action === 'cancel' ? cancel : erase;
        await target.evaluate(() => document.addEventListener('pointerdown', () => {
          window.pictures.forEach(finish => finish());
        }, { capture: true, once: true }));
        await target.tap();
      }
      if (action === 'erase') {
        await expect(page.getByRole('heading', { name: 'Deze sessie is afgelopen' })).toBeVisible();
        break;
      }
      await expect(page.locator('.xs-card img')).toHaveCount(2);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      if (action === 'expanding' || action === 'scroll away') {
        await option.evaluate(async summary => {
          const opening = summary.parentElement.getAnimations({ subtree: true });
          await Promise.allSettled(opening.map(animation => animation.finished));
          await new Promise(resolve => requestAnimationFrame(resolve));
        });
      }
      if (action === 'cancel') {
        await expect(erase).toBeHidden();
        await expect(option).toBeFocused();
        await expect(option).toBeInViewport({ ratio: 0.99 });
      } else if (action === 'scroll away') {
        // A transition ending after the pictures arrive must not pull the reader back.
        expect(await page.evaluate(() => scrollY)).toBe(0);
      } else {
        await expect(cancel).toBeInViewport({ ratio: 0.99 });
        await expect(erase).toBeInViewport({ ratio: 0.99 });
        if (action === 'expanding') expect(await erase.evaluate(button => {
          const box = button.getBoundingClientRect();
          return button.contains(document.elementFromPoint(box.x + box.width / 2, box.bottom - 3));
        })).toBe(true);
      }
      expect(await page.evaluate(() => !!(window.printed || window.copied))).toBe(false);
    }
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

// The question the phone asks the server for the state of the session, not an answer.
const askingForState = url => /^\/api\/elearning\/public\/live\/[A-Za-z0-9]+$/.test(url.pathname);

test('a code with letters that codes never have is explained, and an unknown code is told apart', async ({ academyOrigin, browser }) => {
  const { context, page } = await phone(browser);
  try {
    await page.goto(academyOrigin + '/doe-mee');
    const field = page.getByRole('textbox', { name: 'Sessiecode' });
    const notice = page.locator('#xl-code-error');
    await field.fill('AAA111');
    await expect(notice).toHaveText('Deze code is niet gevonden. Kijk nog eens naar het scherm: een code heeft geen 0, 1, I of O.');
    await expect(notice).toHaveClass(/ac-notice/);
    await expect(field).toHaveAttribute('aria-invalid', 'true');
    await expect(field).toHaveAttribute('aria-describedby', 'xl-code-error');
    await field.fill('AAA22');
    await expect(notice).toBeHidden();
    await expect(field).not.toHaveAttribute('aria-invalid');
    await page.getByRole('button', { name: 'Open sessie' }).tap();
    await expect(notice).toHaveText('Vul een code van 6 tekens in.');
    await field.fill('AAA222');
    await page.getByRole('button', { name: 'Open sessie' }).tap();
    await expect(page.locator('#xl-code-error')).toHaveText('Deze code is niet gevonden. Kijk nog eens naar het scherm.');
    // A code with those letters in the address gets the same explanation.
    await page.goto(academyOrigin + '/doe-mee/AAA1O1');
    await expect(page.locator('#xl-code-error')).toHaveText('Deze code is niet gevonden. Kijk nog eens naar het scherm: een code heeft geen 0, 1, I of O.');
  } finally { await context.close(); }
});

test('somebody who opens the code of a finished session hears that it is over', async ({ academyOrigin, browser, request }) => {
  const live = await liveCourse(request, academyOrigin);
  await live.patch({ status: 'ended' });
  const { context, page } = await phone(browser);
  try {
    await page.goto(academyOrigin + '/doe-mee/' + live.code);
    await expect(page.getByRole('heading', { name: 'Deze sessie is afgelopen' })).toBeFocused();
    await expect(page.getByText('Bedankt voor het meedoen!')).toHaveCount(0);
    await page.getByRole('button', { name: 'Andere code invullen' }).tap();
    await expect(page.getByRole('textbox', { name: 'Sessiecode' })).toBeVisible();
  } finally { await context.close(); }
});

test('a server that restarts is waited for instead of called a wrong code', async ({ academyOrigin, browser, request }) => {
  const live = await liveCourse(request, academyOrigin);
  const { context, page } = await phone(browser);
  try {
    let down = true;
    await page.route(askingForState, route => (down ? route.fulfill({ status: 502, contentType: 'text/html', body: '<html><body>Bad gateway</body></html>' }) : route.continue()));
    await page.goto(academyOrigin + '/doe-mee/' + live.code);
    await expect(page.getByRole('heading', { name: 'Verbinden…' })).toBeVisible();
    await expect(page.getByText('Deze code is niet gevonden. Kijk nog eens naar het scherm.')).toHaveCount(0);
    down = false;
    await expect(page.getByRole('button', { name: 'Doe mee' })).toBeVisible({ timeout: 12_000 });
  } finally { await context.close(); }
});

test('a phone stops asking once its session is gone and keeps its closing card', async ({ academyOrigin, browser, request }) => {
  const live = await liveCourse(request, academyOrigin);
  const { context, page } = await phone(browser);
  try {
    await page.clock.install();
    await page.goto(academyOrigin + '/doe-mee/' + live.code);
    await page.getByRole('button', { name: 'Doe mee' }).tap();
    await expect(page.getByRole('heading', { name: 'Je bent verbonden!' })).toBeVisible();
    let asked = 0;
    await page.route(askingForState, route => {
      asked += 1;
      return route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: 'This live session was not found.' }) });
    });
    await page.clock.runFor(3000);
    await expect(page.locator('.xl-ended-card')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Bedankt voor het meedoen!' })).toBeVisible();
    const before = asked;
    await page.clock.runFor(120_000);
    // One more trip to the server: a question asked during those two minutes would have arrived before it.
    await page.evaluate(() => fetch('/healthz').then(response => response.status));
    expect(asked).toBe(before);
  } finally { await context.close(); }
});

test('a new question takes the focus and is read out', async ({ academyOrigin, browser, request }) => {
  const live = await liveCourse(request, academyOrigin);
  const { context, page } = await phone(browser);
  try {
    await page.goto(academyOrigin + '/doe-mee/' + live.code);
    await page.getByRole('button', { name: 'Doe mee' }).tap();
    await live.patch({ currentSlideIndex: live.index('blk_multi') });
    await expect(page.getByRole('heading', { name: 'Wat geeft jou rust?' })).toBeFocused({ timeout: 8000 });
    await expect(page.locator('#xl-announce')).toHaveText('Nieuwe vraag: Wat geeft jou rust?');
    // A status that changes is read out from the same place.
    await page.locator('[data-block-id="blk_multi"]').getByRole('checkbox', { name: 'Muziek' }).tap();
    await expect(page.locator('#xl-announce')).toHaveText('Verstuurd · je kunt nog wijzigen');
  } finally { await context.close(); }
});

test('quick taps keep the last choice, and a text is sent once', async ({ academyOrigin, browser, request }) => {
  const live = await liveCourse(request, academyOrigin);
  const { context, page } = await phone(browser);
  try {
    await page.goto(academyOrigin + '/doe-mee/' + live.code);
    await page.getByRole('button', { name: 'Doe mee' }).tap();
    await live.patch({ currentSlideIndex: live.index('blk_9_1') });
    const radios = page.locator('[data-block-id="blk_9_1"]').getByRole('radio');
    await expect(radios.first()).toBeVisible({ timeout: 8000 });
    const sent = [];
    let answer;
    const held = new Promise(resolve => { answer = resolve; });
    await page.route('**/answer', async route => {
      sent.push(JSON.parse(route.request().postData()).value);
      if (sent.length === 1) await held;
      await route.continue();
    });
    const first = await radios.nth(0).getAttribute('data-option');
    const second = await radios.nth(1).getAttribute('data-option');
    await radios.nth(0).tap();
    await expect.poll(() => sent.length).toBe(1);
    await radios.nth(1).tap();
    // Timers run in order: once this one has run, a second request would have been sent.
    await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 50)));
    expect(sent).toEqual([first]);
    answer();
    await expect.poll(() => sent).toEqual([first, second]);
    await expect(page.locator('#xl-status-text')).toHaveText('Verstuurd · je kunt nog wijzigen');
    await expect.poll(async () => (await live.patch({})).aggregates.blk_9_1.counts).toEqual({ [second]: 1 });

    await live.patch({ currentSlideIndex: live.index('blk_open') });
    await page.locator('.xl-textarea').fill('Meer bewegen');
    let release;
    const slow = new Promise(resolve => { release = resolve; });
    await page.unroute('**/answer');
    await page.route('**/answer', async route => { await slow; await route.continue(); });
    const button = page.getByRole('button', { name: 'Verstuur antwoord' });
    await button.tap();
    await expect(button).toBeDisabled();
    release();
    await expect(button).toBeEnabled();
    await expect(page.locator('#xl-status-text')).toHaveText('Verstuurd · je kunt nog wijzigen');
  } finally { await context.close(); }
});

test('an own mini-plan step is a ticked row that can be unticked and ticked again', async ({ academyOrigin, browser, request }) => {
  const live = await liveCourse(request, academyOrigin);
  const { context, page } = await phone(browser);
  const goals = async () => ((await live.patch({ resultsVisible: true })).aggregates.blk_15_1.goals || []).map(goal => goal.text);
  try {
    await page.goto(academyOrigin + '/doe-mee/' + live.code);
    await page.getByRole('button', { name: 'Doe mee' }).tap();
    await live.patch({ currentSlideIndex: live.index('blk_15_1') });
    const plan = page.locator('[data-block-id="blk_15_1"]');
    const count = plan.getByRole('status');
    const field = plan.getByRole('textbox');
    const add = plan.getByRole('button', { name: 'Toevoegen' });
    await plan.getByRole('checkbox').first().tap();
    await field.fill('Elke avond even stretchen');
    await add.tap();
    // The own step stands in the list of suggestions, ticked like them.
    const own = plan.locator('.xl-choice-list .xl-choice-btn.is-own');
    await expect(own).toHaveCount(1);
    await expect(plan.getByRole('checkbox', { name: 'Elke avond even stretchen' })).toHaveAttribute('aria-checked', 'true');
    await expect(own.locator('.xl-choice-mark.is-box')).toHaveCount(1);
    await expect(plan.locator('.xl-word-chip')).toHaveCount(0);
    await expect(count).toHaveText('2 van 3 gekozen');
    await expect.poll(goals).toEqual(['Elke avond even stretchen']);

    // Unticking frees its place; the row stays, to tick again.
    await own.tap();
    await expect(own).toHaveAttribute('aria-checked', 'false');
    await expect(count).toHaveText('1 van 3 gekozen');
    await expect.poll(goals).toEqual([]);
    // Typing it again ticks that row instead of adding a second one.
    await field.fill('  elke avond EVEN stretchen ');
    await add.tap();
    await expect(own).toHaveCount(1);
    await expect(own).toHaveAttribute('aria-checked', 'true');
    await expect(field).toHaveValue('');
    await expect(count).toHaveText('2 van 3 gekozen');
    await expect.poll(goals).toEqual(['Elke avond even stretchen']);
    // Typing a step that is ticked already leads to its row and says so.
    await field.fill('Elke avond even stretchen');
    await add.tap();
    await expect(own).toBeFocused();
    await expect(count).toHaveText('Deze stap heb je al gekozen.');
    await expect(own).toHaveCount(1);

    // A step may be as long as the screen in the room keeps it.
    const long = 'Elke ochtend tien minuten wandelen voor het werk. '.repeat(7).slice(0, 300);
    await field.click();
    await page.keyboard.insertText(long + ' en nog meer');
    await expect(field).toHaveValue(long);
    await add.tap();
    await expect(own).toHaveCount(2);
    await expect(count).toHaveText('3 van 3 gekozen');
    await expect.poll(goals).toEqual(['Elke avond even stretchen', long.trim()]);
    // With three chosen, an unticked step waits for a free place.
    await own.first().tap();
    await expect(count).toHaveText('2 van 3 gekozen');
    await plan.getByRole('checkbox').nth(1).tap();
    await own.first().tap();
    await expect(own.first()).toHaveAttribute('aria-checked', 'false');
    await expect(plan.getByText('Je kunt er 3 kiezen.')).toBeVisible();
  } finally { await context.close(); }
});

test('the line that says an answer is sent is slim, and its button to try again is easy to tap', async ({ academyOrigin, browser, request }) => {
  const live = await liveCourse(request, academyOrigin);
  const { context, page } = await phone(browser);
  const box = locator => locator.evaluate(node => node.getBoundingClientRect().toJSON());
  try {
    await page.goto(academyOrigin + '/doe-mee/' + live.code);
    await page.getByRole('button', { name: 'Doe mee' }).tap();
    await live.patch({ currentSlideIndex: live.index('blk_9_1') });
    const radios = page.locator('[data-block-id="blk_9_1"]').getByRole('radio');
    await radios.first().tap();
    const status = page.locator('#xl-status');
    await expect(page.locator('#xl-status-text')).toHaveText('Verstuurd · je kunt nog wijzigen');
    expect((await box(status)).height).toBeLessThanOrEqual(40);
    // At the end of the page the privacy link is not under the line.
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const link = page.getByRole('link', { name: 'Privacy' });
    expect(await link.evaluate(node => {
      const rect = node.getBoundingClientRect();
      return node.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
    })).toBe(true);

    await context.setOffline(true);
    await radios.nth(1).tap();
    const retry = page.getByRole('button', { name: 'Opnieuw' });
    await expect(retry).toBeVisible();
    const button = await box(retry);
    expect(button.height).toBeGreaterThanOrEqual(44);
    expect(button.width).toBeGreaterThanOrEqual(44);
    const line = await box(status);
    expect(button.top).toBeGreaterThanOrEqual(line.top);
    expect(button.bottom).toBeLessThanOrEqual(line.bottom);
    await context.setOffline(false);
    await expect(page.locator('#xl-status-text')).toHaveText('Verstuurd · je kunt nog wijzigen', { timeout: 12_000 });
    await expect(retry).toBeHidden();
  } finally { await context.close(); }
});

test('once the right answer is shown a phone keeps its answer, until the presenter takes the answer away', async ({ academyOrigin, browser, request }) => {
  const live = await liveCourse(request, academyOrigin);
  const { context, page } = await phone(browser);
  const counts = async () => (await live.patch({})).aggregates.blk_9_1.counts;
  try {
    await page.goto(academyOrigin + '/doe-mee/' + live.code);
    await page.getByRole('button', { name: 'Doe mee' }).tap();
    await live.patch({ currentSlideIndex: live.index('blk_9_1') });
    const radios = page.locator('[data-block-id="blk_9_1"]').getByRole('radio');
    await radios.first().tap();
    await expect(page.locator('#xl-status-text')).toHaveText('Verstuurd · je kunt nog wijzigen');

    await live.patch({ resultsVisible: true, revealCorrect: true });
    await expect(page.locator('#xl-status-text')).toHaveText('Gesloten · het juiste antwoord staat op het scherm', { timeout: 8000 });
    await expect(page.locator('#xl-status')).toHaveAttribute('data-kind', 'locked');
    await expect(radios.nth(1)).toHaveClass(/is-correct/);
    for (const radio of await radios.all()) await expect(radio).toBeDisabled();
    // A phone that still runs older code and taps anyway is refused by the server.
    const sid = await page.evaluate(code => JSON.parse(localStorage.getItem('xped-live:' + code)).sid, live.code);
    const late = await request.post(academyOrigin + '/api/elearning/public/live/' + live.code + '/answer', { data: { sessionId: sid, blockId: 'blk_9_1', value: 'opt_9_b' } });
    expect(late.status()).toBe(409);
    expect(await counts()).toMatchObject({ opt_9_a: 1 });
    expect((await counts()).opt_9_b || 0).toBe(0);
    // With the results hidden the room has still seen the answer: the answers stay closed.
    await live.patch({ resultsVisible: false });
    await expect(page.locator('#xl-status-text')).toHaveText('De antwoorden zijn gesloten', { timeout: 8000 });

    await live.patch({ resultsVisible: true, revealCorrect: false });
    await expect(page.locator('#xl-status-text')).toHaveText('Verstuurd · je kunt nog wijzigen', { timeout: 8000 });
    await radios.nth(1).tap();
    await expect.poll(async () => (await counts()).opt_9_b || 0).toBe(1);
  } finally { await context.close(); }
});

test('Privacy on the phone explains what applies to participants and leads back to the session', async ({ academyOrigin, browser, request }) => {
  const live = await liveCourse(request, academyOrigin);
  await live.patch({ currentSlideIndex: live.index('blk_9_1') });
  const { context, page } = await phone(browser);
  try {
    // The code is typed on the page, so the address of the session is only known there.
    await page.goto(academyOrigin + '/doe-mee');
    await page.getByRole('textbox', { name: 'Sessiecode' }).fill(live.code);
    await page.getByRole('button', { name: 'Open sessie' }).tap();
    await page.getByRole('button', { name: 'Doe mee' }).tap();
    await expect(page.locator('[data-block-id="blk_9_1"]')).toBeVisible();
    const link = page.getByRole('link', { name: 'Privacy' });
    // The word is small; a finger anywhere in the 44 by 44 px around it still opens it.
    expect(await link.evaluate(node => {
      const box = node.getBoundingClientRect();
      const [x, y] = [box.left + box.width / 2, box.top + box.height / 2];
      return [[x, y - 21], [x, y + 21], [x - 21, y], [x + 21, y]].every(([left, top]) => node.contains(document.elementFromPoint(left, top)));
    })).toBe(true);
    await link.tap();
    await expect(page).toHaveURL(academyOrigin + '/doe-mee/' + live.code + '/privacy');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Privacy');
    await expect(page.getByRole('heading', { name: 'Meedoen aan een live bijeenkomst' })).toBeVisible();
    // It sends people to the closing card for erasing, where the phone offers it.
    await expect(page.getByText('aan het einde van de bijeenkomst op het slotscherm ‘Wis deze bijeenkomst van dit apparaat’')).toBeVisible();
    await expect(page.getByText('Terug naar de studio')).toHaveCount(0);
    await expect(page.getByText('Instellingen')).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const back = page.getByRole('link', { name: 'Terug naar de sessie' });
    expect((await back.boundingBox()).height).toBeGreaterThanOrEqual(44);
    await back.tap();
    // Back in the session as it was: joined, on the question that is on the screen.
    await expect(page).toHaveURL(academyOrigin + '/doe-mee/' + live.code);
    await expect(page.locator('[data-block-id="blk_9_1"]')).toBeVisible({ timeout: 8000 });
    await expect(page.locator('.xl-welcome-card')).toHaveCount(0);
  } finally { await context.close(); }
});

test('the background questions say "Deelname is anoniem" once, with the lock of the join screen', async ({ academyOrigin, browser, request }) => {
  // An intro written before the line existed ends with the same sentence; one that says it inside a sentence keeps it.
  // A course in German has its own texts; the phone then speaks German as well.
  const withIntro = (language, intro) => liveCourse(request, academyOrigin, course => {
    if (language === 'de') Object.assign(course, { defaultLanguage: 'de', enabledLanguages: ['de'] });
    const profile = course.modules.flatMap(module => module.steps).find(step => step.id === 'stp_profile').blocks[0];
    profile.data.intro = { nl: '', de: '', en: '', [language]: intro };
  });
  const cases = [
    ['nl', 'Dit helpt ons om de resultaten te begrijpen. Deelname is anoniem.', 'Dit helpt ons om de resultaten te begrijpen.', 'Deelname is anoniem'],
    ['nl', 'Je kunt elke vraag overslaan en je deelname is anoniem.', 'Je kunt elke vraag overslaan en je deelname is anoniem.', 'Deelname is anoniem'],
    ['de', 'Das hilft uns, die Ergebnisse zu verstehen. Die Teilnahme ist anonym.', 'Das hilft uns, die Ergebnisse zu verstehen.', 'Die Teilnahme ist anonym'],
    ['de', 'Sie können jede Frage überspringen, und die Teilnahme ist anonym.', 'Sie können jede Frage überspringen, und die Teilnahme ist anonym.', 'Die Teilnahme ist anonym'],
  ];
  for (const [language, written, intro, line] of cases) {
    const live = await withIntro(language, written);
    await live.patch({ currentSlideIndex: live.index('blk_profile') });
    const { context, page } = await phone(browser, { locale: language === 'de' ? 'de-DE' : 'nl-NL' });
    try {
      await page.goto(academyOrigin + '/doe-mee/' + live.code);
      await page.locator('.xl-welcome-card .xl-cta-btn').tap();
      const card = page.locator('[data-block-id="blk_profile"]');
      await expect(card.locator('.xl-info-text'), language + ': ' + intro).toHaveText(intro);
      await expect(card.locator('.xl-anonymous')).toHaveText(line);
      await expect(card.locator('.xl-anonymous svg')).toHaveCount(1);
    } finally { await context.close(); }
  }
});

test('the right answer closes only its own question: a written answer on the same slide still goes', async ({ academyOrigin, browser, request }) => {
  const text = nl => ({ nl, de: '', en: '' });
  const live = await liveCourse(request, academyOrigin, course => {
    course.modules[0].steps.push({ id: 'stp_mixed', title: text('Fabel of feit, en waarom'), blocks: [
      { id: 'blk_mixed_mf', type: 'myth_fact', data: { statement: text('Rust is altijd beter dan bewegen.'), correctAnswer: 'myth', explanation: text('Bewegen helpt meestal.') } },
      { id: 'blk_mixed_why', type: 'reflection', data: { prompt: text('Waarom denk je dat?') } },
    ] });
  });
  const { context, page } = await phone(browser);
  try {
    await page.goto(academyOrigin + '/doe-mee/' + live.code);
    await page.getByRole('button', { name: 'Doe mee' }).tap();
    await live.patch({ currentSlideIndex: live.index('blk_mixed_mf') });
    const statement = page.locator('[data-block-id="blk_mixed_mf"]');
    const why = page.locator('[data-block-id="blk_mixed_why"]');
    await statement.getByRole('radio', { name: 'Feit' }).tap();
    await expect(page.locator('#xl-status-text')).toContainText('Verstuurd');
    await live.patch({ resultsVisible: true, revealCorrect: true });
    await expect(statement.locator('[data-closed-note]')).toHaveText('Gesloten · het juiste antwoord staat op het scherm', { timeout: 8000 });
    await expect(statement.getByRole('radio', { name: 'Fabel' })).toBeDisabled();
    await expect(why.locator('textarea')).toBeEnabled();
    await expect(why.locator('[data-closed-note]')).toHaveCount(0);
    await why.locator('textarea').fill('Omdat ik dan minder pijn voel.');
    await why.getByRole('button', { name: 'Verstuur antwoord' }).tap();
    await expect(page.locator('#xl-status-text')).toHaveText('Verstuurd · je kunt nog wijzigen');
    const aggregates = (await live.patch({})).aggregates;
    expect(aggregates.blk_mixed_why.count).toBe(1);
    expect(aggregates.blk_mixed_mf.counts).toMatchObject({ fact: 1 });
    // Taking the right answer away opens the question again.
    await live.patch({ revealCorrect: false });
    await expect(statement.locator('[data-closed-note]')).toHaveCount(0, { timeout: 8000 });
    await expect(statement.getByRole('radio', { name: 'Fabel' })).toBeEnabled();
  } finally { await context.close(); }
});

test('"Kopieer als tekst" keeps questions whole, the balance\'s sides and scores and the ends of a scale, and says so when copying fails', async ({ academyOrigin, browser, browserName, request }) => {
  test.skip(browserName !== 'chromium', 'Only Chromium lets a test grant the page access to the clipboard, which this test reads back.');
  const live = await liveCourse(request, academyOrigin);
  const { context, page } = await phone(browser);
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: academyOrigin });
  try {
    await page.goto(academyOrigin + '/doe-mee/' + live.code);
    await page.getByRole('button', { name: 'Doe mee' }).tap();
    const status = page.locator('#xl-status-text');
    await live.patch({ currentSlideIndex: live.index('blk_3_1') });
    await page.locator('[data-block-id="blk_3_1"]').getByRole('radio', { name: 'Fabel' }).tap();
    await expect(status).toContainText('Verstuurd');
    await live.patch({ currentSlideIndex: live.index('blk_13_1') });
    await page.locator('[data-block-id="blk_13_1"]').getByRole('radio', { name: '3' }).tap();
    await expect(status).toContainText('Verstuurd');
    await live.patch({ currentSlideIndex: live.index('blk_11_1') });
    const tile = page.locator('.xb-panel.is-active .xb-tile:not(.is-add)').first();
    const item = (await tile.innerText()).trim();
    await tile.click();
    await page.locator('.xb-sheet.is-open').getByRole('radio', { name: '4' }).check();
    await page.locator('.xb-sheet.is-open').getByRole('button', { name: 'Klaar' }).click();
    await expect(status).toContainText('Verstuurd', { timeout: 8000 });
    await live.patch({ status: 'ended' });
    const copy = page.getByRole('menuitem', { name: /Kopieer als tekst/ });
    // The pictures appear above the button and can move it during a tap.
    await expect(page.locator('.xl-ended-cards .xs-card img').first()).toBeVisible({ timeout: 10_000 });
    await page.getByRole('button', { name: 'Meer opties' }).tap();
    await copy.tap();
    await expect(page.getByText('Tekst gekopieerd.', { exact: true })).toBeVisible();
    const text = await page.evaluate(() => navigator.clipboard.readText());
    expect(text).not.toMatch(/[?.!]:\n/);
    expect(text).toContain('Meer pijn betekent altijd meer schade in je lichaam.\n- Fabel');
    expect(text).toMatch(/\nBelasting:\n- .+, 4 van 5/);
    expect(text).toContain(item.split('\n')[0]);
    expect(text).toMatch(/\n- 3 \(0 = .+, 10 = .+\)/);

    await page.evaluate(() => Object.defineProperty(navigator.clipboard, 'writeText', { value: () => Promise.reject(new Error('Clipboard disabled')) }));
    await page.getByRole('button', { name: 'Meer opties' }).tap();
    await copy.tap();
    const notice = page.getByRole('alert').filter({ hasText: 'Kopiëren is niet gelukt.' });
    await expect(notice).toHaveClass(/ac-notice/);
    await expect(notice).toHaveAttribute('data-tone', 'error');
    const manual = page.getByRole('textbox', { name: 'Kopieer als tekst' });
    await expect(manual).toBeFocused();
    await expect(manual).toHaveValue(text);
  } finally { await context.close(); }
});

// Hold the reply on its way back to the phone, after the room counted the answer.
async function holdFirstAnswer(page) {
  let release, accepted;
  const waiting = new Promise(resolve => { release = resolve; });
  const received = new Promise(resolve => { accepted = resolve; });
  await page.route('**/answer', async route => {
    const response = await route.fetch();
    accepted(response.status());
    await waiting;
    await route.fulfill({ response });
  }, { times: 1 });
  return { received, release };
}

test('a late send keeps the newer reflection draft through reload', async ({ academyOrigin, browser, request }) => {
  const live = await liveCourse(request, academyOrigin);
  await live.patch({ currentSlideIndex: live.index('blk_open') });
  const { context, page } = await phone(browser, { viewport: { width: 375, height: 667 } });
  const held = await holdFirstAnswer(page);
  try {
    await page.goto(academyOrigin + '/doe-mee/' + live.code);
    await page.getByRole('button', { name: 'Doe mee' }).click();
    const text = page.getByRole('textbox', { name: 'Wat neem je mee?' });
    const send = page.getByRole('button', { name: 'Verstuur antwoord' });
    await text.fill('Eerste tekst');
    await send.click();
    expect(await held.received).toBe(200);
    await text.fill('Nieuwe tekst');
    held.release();
    await expect(send).toBeEnabled();
    await expect(page.locator('#xl-status-text')).toHaveText('Nog niet verstuurd.');
    await page.reload();
    await expect(text).toHaveValue('Nieuwe tekst');
    await expect(page.locator('#xl-status-text')).toHaveText('Nog niet verstuurd.');
    await send.click();
    await expect(page.locator('#xl-status-text')).toContainText('Verstuurd');
    await page.reload();
    await expect(text).toHaveValue('Nieuwe tekst');
    await expect(page.locator('#xl-status-text')).toContainText('Verstuurd');
    await text.fill('Ander idee');
    await expect(page.locator('#xl-status-text')).toHaveText('Nog niet verstuurd.');
  } finally { held.release(); await context.close(); }
});

test('a late send reaches the closing pictures, paper and copy without moving focus', async ({ academyOrigin, browser, request }) => {
  const live = await liveCourse(request, academyOrigin, undefined, { collect: true });
  await live.patch({ currentSlideIndex: live.index('blk_open') });
  const { context, page } = await phone(browser, { viewport: { width: 390, height: 844 } });
  const held = await holdFirstAnswer(page);
  try {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async value => { window.copied = value; } } });
    });
    await page.goto(academyOrigin + '/doe-mee/' + live.code);
    await page.getByRole('button', { name: 'Doe mee' }).click();
    await page.getByRole('textbox', { name: 'Wat neem je mee?' }).fill('Laatste antwoord');
    await page.getByRole('button', { name: 'Verstuur antwoord' }).click();
    expect(await held.received).toBe(200);
    await live.patch({ status: 'ended' });
    const copy = page.getByRole('menuitem', { name: 'Kopieer als tekst' });
    await expect(page.locator('.xs-card img').first()).toBeVisible({ timeout: 10000 });
    const first = page.locator('.xs-keep input').first();
    await first.uncheck();
    await page.getByRole('button', { name: 'Meer opties' }).tap();
    await copy.tap();
    await expect(page.getByText('Tekst gekopieerd.', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Meer opties' }).focus();
    held.release();
    await expect(page.locator('.xs-print')).toContainText('Laatste antwoord');
    await expect(page.locator('.xs-card img[alt*="Laatste antwoord"]')).toBeVisible();
    await expect(first).not.toBeChecked();
    await expect(page.getByRole('button', { name: 'Meer opties' })).toBeFocused();
    await expect(page.getByText('Tekst gekopieerd.', { exact: true })).toBeHidden();
    await page.getByRole('button', { name: 'Meer opties' }).click();
    await copy.click();
    await expect.poll(() => page.evaluate(() => window.copied)).toContain('Laatste antwoord');
  } finally { held.release(); await context.close(); }
});

for (const action of ['copy', 'print']) {
  test('a late reply keeps the pressed ' + action + ' button and includes the accepted answer', async ({ academyOrigin, browser, request }) => {
    const live = await liveCourse(request, academyOrigin, undefined, { collect: true });
    await live.patch({ currentSlideIndex: live.index('blk_open') });
    const { context, page } = await phone(browser, { viewport: { width: 375, height: 667 } });
    const held = await holdFirstAnswer(page);
    try {
      await page.addInitScript(() => {
        Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => { window.kept = text; } } });
        window.print = () => { window.kept = document.querySelector('.xs-print').textContent; };
        // Hold the original two pictures, but allow the replacement set to finish during the press.
        const encode = HTMLCanvasElement.prototype.toBlob;
        window.pictures = 0;
        HTMLCanvasElement.prototype.toBlob = function (callback, ...args) {
          encode.call(this, blob => { if (++window.pictures > 2) callback(blob); }, ...args);
        };
      });
      await page.goto(academyOrigin + '/doe-mee/' + live.code);
      await page.getByRole('button', { name: 'Doe mee' }).tap();
      await page.getByRole('textbox', { name: 'Wat neem je mee?' }).fill('Laatste antwoord');
      await page.getByRole('button', { name: 'Verstuur antwoord' }).tap();
      expect(await held.received).toBe(200);
      await live.patch({ status: 'ended' });
      const button = page.getByRole(action === 'copy' ? 'menuitem' : 'button', { name: action === 'copy' ? 'Kopieer als tekst' : 'Bewaar als PDF' });
      await page.waitForFunction(() => window.pictures === 2);
      if (action === 'copy') await page.getByRole('button', { name: 'Meer opties' }).tap();
      const { x, y, width, height } = await button.boundingBox();
      await page.mouse.move(x + width / 2, y + height / 2);
      await page.mouse.down();
      held.release();
      await page.waitForFunction(() => window.pictures === 5);
      await page.mouse.up();
      await expect(page.locator('.xs-card img[alt*="Laatste antwoord"]')).toBeVisible();
      expect(await page.evaluate(() => window.kept)).toContain('Laatste antwoord');
      if (action === 'copy') await expect(page.getByText('Tekst gekopieerd.', { exact: true })).toBeVisible();
    } finally { held.release(); await context.close(); }
  });
}

test('a late send updates the selected take-home text while copying by hand', async ({ academyOrigin, browser, request }) => {
  const live = await liveCourse(request, academyOrigin, undefined, { collect: true });
  await live.patch({ currentSlideIndex: live.index('blk_open') });
  const { context, page } = await phone(browser, { viewport: { width: 375, height: 667 } });
  const held = await holdFirstAnswer(page);
  try {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', { value: undefined });
      // Neither the first pictures nor their replacements can finish before the manual field opens.
      const ready = new Promise(resolve => { window.releasePictures = resolve; });
      const encode = HTMLCanvasElement.prototype.toBlob;
      HTMLCanvasElement.prototype.toBlob = function (callback, ...args) {
        encode.call(this, blob => ready.then(() => callback(blob)), ...args);
      };
    });
    await page.goto(academyOrigin + '/doe-mee/' + live.code);
    await page.getByRole('button', { name: 'Doe mee' }).click();
    const draft = page.getByRole('textbox', { name: 'Wat neem je mee?' });
    await draft.fill('Laatste antwoord');
    await page.getByRole('button', { name: 'Verstuur antwoord' }).click();
    expect(await held.received).toBe(200);
    await draft.fill('Niet verstuurd');
    await live.patch({ status: 'ended' });
    const copy = page.getByRole('menuitem', { name: 'Kopieer als tekst' });
    const manual = page.getByRole('textbox', { name: 'Kopieer als tekst' });
    await page.getByRole('button', { name: 'Meer opties' }).click();
    await copy.click();
    await expect(manual).toBeFocused();
    await expect(manual).toBeInViewport({ ratio: 0.99 });
    await expect(manual).not.toHaveValue(/Laatste antwoord/);
    held.release();
    await expect(manual).toHaveValue(/Laatste antwoord/);
    await expect(page.locator('.xs-card img')).toHaveCount(0);
    await page.evaluate(() => window.releasePictures());
    await expect(page.locator('.xs-print')).toContainText('Laatste antwoord');
    await expect(manual).toBeFocused();
    await expect(manual).toBeInViewport({ ratio: 0.99 });
    await expect(manual).toHaveValue(/Laatste antwoord/);
    await expect(manual).not.toHaveValue(/Niet verstuurd/);
    expect(await manual.evaluate(field => field.value.slice(field.selectionStart, field.selectionEnd))).toBe(await manual.inputValue());
    await page.getByRole('button', { name: 'Meer opties' }).click();
    await copy.click();
    await expect(manual).toHaveCount(1);
    await expect(manual).toBeFocused();
  } finally { held.release(); await context.close(); }
});

test('two late replies keep the newest cards when the first set of pictures finishes last', async ({ academyOrigin, browser, request }) => {
  const live = await liveCourse(request, academyOrigin, course => {
    const step = course.modules.flatMap(module => module.steps).find(item => item.id === 'stp_open');
    step.blocks.push({ id: 'blk_next', type: 'reflection', data: { prompt: { nl: 'Wat ga je doen?' } } });
  }, { collect: true });
  await live.patch({ currentSlideIndex: live.index('blk_open') });
  const { context, page } = await phone(browser);
  try {
    await page.goto(academyOrigin + '/doe-mee/' + live.code);
    await page.getByRole('button', { name: 'Doe mee' }).click();
    // Let both answers reach the room, but delay the replies on the phone.
    await page.evaluate(() => {
      const request = window.fetch;
      window.replies = [];
      window.fetch = async (...args) => {
        const reply = await request(...args);
        if (!reply.url.endsWith('/answer')) return reply;
        return new Promise(resolve => window.replies.push(() => resolve(reply)));
      };
    });
    for (const [id, text] of [['blk_open', 'Meer bewegen'], ['blk_next', 'Samen wandelen']]) {
      const card = page.locator(`[data-block-id="${id}"]`);
      await card.getByRole('textbox').fill(text);
      const received = page.waitForResponse(r => r.url().endsWith('/answer'));
      await card.getByRole('button', { name: 'Verstuur antwoord' }).click();
      expect((await received).status()).toBe(200);
    }
    await live.patch({ status: 'ended' });
    const first = page.locator('.xs-keep input').first();
    await first.uncheck();
    // Let the browser finish the next picture only after the remaining pictures are ready.
    await page.evaluate(() => {
      const encode = HTMLCanvasElement.prototype.toBlob;
      HTMLCanvasElement.prototype.toBlob = function (callback, ...args) {
        HTMLCanvasElement.prototype.toBlob = encode;
        encode.call(this, blob => { window.finishPicture = () => callback(blob); }, ...args);
      };
    });
    await page.evaluate(() => window.replies[0]());
    await page.waitForFunction(() => !!window.finishPicture);
    await expect(first).not.toBeChecked();
    await page.evaluate(() => window.replies[1]());
    await expect(page.locator('.xs-print')).toContainText('Samen wandelen');
    await page.evaluate(() => window.finishPicture());
    await expect(page.locator('.xs-panel')).toHaveCount(1);
    await expect(page.locator('.xs-print')).toContainText('Meer bewegen');
    await expect(page.locator('.xs-card img[alt*="Samen wandelen"]')).toBeVisible();
    await expect(first).not.toBeChecked();
  } finally { await context.close(); }
});

test('ranking arrows stay legible in dark mode', async ({ academyOrigin, browser, request }) => {
  const live = await liveCourse(request, academyOrigin);
  await live.patch({ currentSlideIndex: live.index('blk_rank') });
  const { context, page } = await phone(browser, { viewport: { width: 360, height: 800 }, colorScheme: 'dark' });
  try {
    await page.goto(academyOrigin + '/doe-mee/' + live.code);
    await page.getByRole('button', { name: 'Doe mee' }).click();
    const arrow = page.getByRole('button', { name: 'Slaap omlaag' });
    await expect(arrow).toBeEnabled();
    for (const colorScheme of ['dark', 'light']) {
      await page.emulateMedia({ colorScheme });
      await expect(page.locator('body')).toHaveAttribute('data-learner-appearance', colorScheme);
      const contrast = await arrow.evaluate(button => {
        const luminance = rgb => rgb.match(/\d+/g).slice(0, 3).map(c => Number(c) / 255)
          .map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
          .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
        const ink = luminance(getComputedStyle(button.querySelector('svg')).stroke);
        const paper = luminance(getComputedStyle(button).backgroundColor);
        return (Math.max(ink, paper) + 0.05) / (Math.min(ink, paper) + 0.05);
      });
      expect(contrast, colorScheme).toBeGreaterThanOrEqual(3);
    }
  } finally { await context.close(); }
});

test('ranking counts the initial order only on request and still sends moves automatically', async ({ academyOrigin, browser, request }) => {
  const live = await liveCourse(request, academyOrigin);
  await live.patch({ currentSlideIndex: live.index('blk_rank') });
  const first = await phone(browser, { viewport: { width: 360, height: 800 }, colorScheme: 'dark' });
  const other = await phone(browser);
  const counts = async () => (await live.patch({})).aggregates.blk_rank;
  try {
    for (const { page } of [first, other]) {
      await page.goto(academyOrigin + '/doe-mee/' + live.code);
      await page.getByRole('button', { name: 'Doe mee' }).tap();
      await expect(page.getByRole('button', { name: 'Slaap omlaag' })).toBeVisible();
    }
    expect((await counts()).count).toBe(0);
    const send = first.page.getByRole('button', { name: 'Verstuur antwoord' });
    await expect(send).toBeVisible();
    await send.tap();
    await expect.poll(counts).toMatchObject({ count: 1, scores: { itm_0: 3, itm_1: 2, itm_2: 1 } });
    await other.page.getByRole('button', { name: 'Slaap omlaag' }).tap();
    await expect.poll(counts).toMatchObject({ count: 2, scores: { itm_0: 5, itm_1: 5, itm_2: 2 } });
    await first.page.getByRole('button', { name: 'Steun omhoog' }).tap();
    await expect.poll(counts).toMatchObject({ count: 2, scores: { itm_0: 5, itm_1: 4, itm_2: 3 } });
  } finally { await first.context.close(); await other.context.close(); }
});

test('a missed vote waits for an explicit retry when the question reopens', async ({ academyOrigin, browser, request }) => {
  const live = await liveCourse(request, academyOrigin);
  await live.patch({ currentSlideIndex: live.index('blk_3_1') });
  const { context, page } = await phone(browser, { viewport: { width: 390, height: 844 } });
  const missed = 'Je antwoord is niet verstuurd. De vraag is gesloten.';
  const requests = [];
  page.on('request', req => { if (req.url().endsWith('/answer')) requests.push(req.postDataJSON().value); });
  try {
    await page.goto(academyOrigin + '/doe-mee/' + live.code);
    await page.getByRole('button', { name: 'Doe mee' }).tap();
    const choice = page.getByRole('radio', { name: 'Fabel' });
    const retry = page.getByRole('button', { name: 'Opnieuw', exact: true });
    const status = page.locator('#xl-status-text');
    await expect(choice).toBeEnabled();
    await context.setOffline(true);
    await choice.tap();
    await expect(retry).toBeVisible();
    await live.patch({ currentSlideIndex: live.index('blk_9_1') });
    await context.setOffline(false);
    await expect(page.locator('[data-block-id="blk_9_1"]')).toBeVisible({ timeout: 8000 });
    await expect(status).toHaveText(missed);
    await expect(retry).toBeHidden();
    await live.patch({ currentSlideIndex: live.index('blk_3_1'), votingLocked: true });
    await expect(choice).toBeDisabled({ timeout: 8000 });
    await expect(retry).toBeHidden();
    await page.reload();
    await expect(choice).toBeDisabled();
    await live.patch({ votingLocked: false });
    await expect(choice).toHaveAttribute('aria-checked', 'true', { timeout: 8000 });
    await expect(retry).toBeVisible();
    expect((await live.patch({})).aggregates.blk_3_1.count).toBe(0);
    expect(requests).toEqual(['myth']);
    await retry.tap();
    await expect(status).toHaveText('Verstuurd · je kunt nog wijzigen');
    expect((await live.patch({})).aggregates.blk_3_1.counts).toEqual({ myth: 1 });
    await page.reload();
    await expect(choice).toHaveAttribute('aria-checked', 'true');
    await expect(retry).toBeHidden();
  } finally { await context.close(); }
});

test('a dropped ranking submission recovers once while the question stays open', async ({ academyOrigin, browser, request }) => {
  const live = await liveCourse(request, academyOrigin);
  await live.patch({ currentSlideIndex: live.index('blk_rank') });
  const { context, page } = await phone(browser);
  try {
    await page.goto(academyOrigin + '/doe-mee/' + live.code);
    await page.getByRole('button', { name: 'Doe mee' }).tap();
    let attempts = 0;
    await page.route('**/answer', route => ++attempts === 1 ? route.abort('internetdisconnected') : route.continue());
    await page.getByRole('button', { name: 'Verstuur antwoord' }).tap();
    await expect(page.locator('#xl-status-text')).toContainText('Verstuurd', { timeout: 10_000 });
    expect(attempts).toBe(2);
    await expect(page.getByRole('button', { name: 'Opnieuw', exact: true })).toBeHidden();
    expect((await live.patch({})).aggregates.blk_rank).toMatchObject({ count: 1, scores: { itm_0: 3, itm_1: 2, itm_2: 1 } });
  } finally { await context.close(); }
});

for (const timing of ['before', 'after']) {
  test(`a ranking keeps its retry when the next vote fails ${timing} the ranking reopens`, async ({ academyOrigin, browser, request }) => {
    const live = await liveCourse(request, academyOrigin);
    await live.patch({ currentSlideIndex: live.index('blk_rank') });
    const { context, page } = await phone(browser, { viewport: { width: 375, height: 667 } });
    const moveTo = async id => {
      await live.patch({ currentSlideIndex: live.index(id) });
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
      await expect(page.locator(`[data-block-id="${id}"]`)).toBeVisible();
    };
    try {
      await page.goto(academyOrigin + '/doe-mee/' + live.code);
      await page.getByRole('button', { name: 'Doe mee' }).tap();
      const choice = page.getByRole('radio', { name: 'Fabel' });
      const retry = page.getByRole('button', { name: 'Opnieuw', exact: true });
      const status = page.locator('#xl-status-text');
      // A room refresh can retry a dropped answer. Keep submissions down until the phone sees the next slide.
      const missAnswer = async (control, nextSlide) => {
        const drop = route => route.abort('internetdisconnected');
        await page.route('**/answer', drop);
        await control.tap();
        await expect(retry).toBeVisible();
        await moveTo(nextSlide);
        await page.unroute('**/answer', drop);
      };
      await missAnswer(page.getByRole('button', { name: 'Verstuur antwoord' }), 'blk_3_1');
      await expect(status).toHaveText('Je antwoord is niet verstuurd. De vraag is gesloten.');
      if (timing === 'before') {
        await missAnswer(choice, 'blk_rank');
      } else {
        await page.route('**/answer', async route => {
          await moveTo('blk_rank');
          await route.continue();
        }, { times: 1 });
        const response = page.waitForResponse(r => r.url().endsWith('/answer'));
        await choice.tap();
        expect((await response).status()).toBe(400);
      }
      await page.waitForResponse(r => r.url().endsWith('/' + live.code) && r.request().method() === 'GET');
      await expect(status).toHaveText('Nog niet verstuurd. Je antwoord blijft bewaard.');
      await expect(retry).toBeVisible();
      expect((await live.patch({})).aggregates.blk_rank.count).toBe(0);
      await retry.tap();
      await expect(status).toContainText('Verstuurd');
      expect((await live.patch({})).aggregates.blk_rank.scores).toEqual({ itm_0: 3, itm_1: 2, itm_2: 1 });
      await moveTo('blk_3_1');
      await expect(choice).toHaveAttribute('aria-checked', 'true');
      expect((await live.patch({})).aggregates.blk_3_1.count).toBe(0);
      await retry.tap();
      await expect(status).toContainText('Verstuurd');
      expect((await live.patch({})).aggregates.blk_3_1.counts).toEqual({ myth: 1 });
    } finally { await context.close(); }
  });
}

test('a vote refused while the presenter locks the slide keeps its selection until retry', async ({ academyOrigin, browser, request }) => {
  const live = await liveCourse(request, academyOrigin);
  await live.patch({ currentSlideIndex: live.index('blk_3_1') });
  const { context, page } = await phone(browser);
  try {
    await page.goto(academyOrigin + '/doe-mee/' + live.code);
    await page.getByRole('button', { name: 'Doe mee' }).tap();
    const choice = page.getByRole('radio', { name: 'Fabel' });
    const retry = page.getByRole('button', { name: 'Opnieuw', exact: true });
    await page.route('**/answer', async route => {
      await live.patch({ votingLocked: true });
      await expect(choice).toBeDisabled({ timeout: 8000 });
      await route.continue();
    }, { times: 1 });
    await choice.tap();
    await expect(page.locator('#xl-status-text')).toHaveText('Je antwoord is niet verstuurd. De vraag is gesloten.', { timeout: 8000 });
    await expect(choice).toHaveAttribute('aria-checked', 'true');
    await expect(retry).toBeHidden();
    await live.patch({ votingLocked: false });
    await retry.tap();
    await expect(page.locator('#xl-status-text')).toContainText('Verstuurd');
    expect((await live.patch({})).aggregates.blk_3_1.counts).toEqual({ myth: 1 });
  } finally { await context.close(); }
});

test('a vote and its retry survive refusals before the phone sees the lock or next slide', async ({ academyOrigin, browser, request }) => {
  const live = await liveCourse(request, academyOrigin);
  const slide = live.index('blk_3_1');
  await live.patch({ currentSlideIndex: slide });
  const { context, page } = await phone(browser);
  try {
    await page.clock.install();
    // Give this phone a long interval so a live update cannot already
    // have disabled the very control we want to press before the lock arrives.
    await page.route(academyOrigin + '/api/elearning/public/live/' + live.code, async route => {
      const response = await route.fetch();
      await route.fulfill({ response, headers: { ...response.headers(), 'x-poll-after': '8' } });
    });
    await page.goto(academyOrigin + '/doe-mee/' + live.code);
    await page.getByRole('button', { name: 'Doe mee' }).tap();
    const choice = page.getByRole('radio', { name: 'Fabel' });
    const retry = page.getByRole('button', { name: 'Opnieuw', exact: true });
    const status = page.locator('#xl-status-text');
    await expect(choice).toBeEnabled();
    // Let the POST discover the change before the phone's next scheduled poll.
    await page.clock.pauseAt(Date.now() + 1000);
    for (const lock of [true, false]) {
      await live.patch(lock ? { votingLocked: true } : { currentSlideIndex: live.index('blk_9_1') });
      const response = page.waitForResponse(r => r.url().endsWith('/answer'));
      await (lock ? choice : retry).tap();
      await page.clock.runFor(100);
      expect((await response).status()).toBe(lock ? 409 : 400);
      if (lock) await expect(choice).toBeDisabled();
      else await expect(page.locator('[data-block-id="blk_9_1"]')).toBeVisible();
      await expect(status).toHaveText('Je antwoord is niet verstuurd. De vraag is gesloten.');
      await expect(retry).toBeHidden();
      await live.patch({ currentSlideIndex: slide, votingLocked: false });
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
      await expect(choice).toHaveAttribute('aria-checked', 'true');
      await expect(retry).toBeVisible();
    }
    await page.reload();
    await expect(choice).toHaveAttribute('aria-checked', 'true');
    expect((await live.patch({})).aggregates.blk_3_1.count).toBe(0);
    await retry.tap();
    await page.clock.runFor(100);
    await expect(status).toContainText('Verstuurd');
    expect((await live.patch({})).aggregates.blk_3_1.counts).toEqual({ myth: 1 });
  } finally { await context.close(); }
});

test('invalid votes and full questions are refused without offering a retry', async ({ academyOrigin, browser, request }) => {
  const live = await liveCourse(request, academyOrigin);
  await live.patch({ currentSlideIndex: live.index('blk_3_1') });
  const { context, page } = await phone(browser);
  try {
    await page.goto(academyOrigin + '/doe-mee/' + live.code);
    await page.getByRole('button', { name: 'Doe mee' }).tap();
    const choice = page.getByRole('radio', { name: 'Fabel' });
    await page.route('**/answer', route => route.continue({
      postData: JSON.stringify({ ...route.request().postDataJSON(), value: 'invalid' }),
    }), { times: 1 });
    await choice.tap();
    await expect(page.locator('#xl-status-text')).toHaveText('Kies of vul een geldig antwoord in.');
    await expect(choice).toHaveAttribute('aria-checked', 'false');
    await page.route('**/answer', route => route.fulfill({
      status: 409, json: { error: 'This question has received the most answers it can take.' },
    }), { times: 1 });
    await choice.tap();
    await expect(page.locator('#xl-status-text')).toHaveText('Op deze vraag kunnen geen nieuwe antwoorden meer bij.');
    await expect(choice).toHaveAttribute('aria-checked', 'false');
    await page.reload();
    await expect(choice).toHaveAttribute('aria-checked', 'false');
    await expect(page.getByRole('button', { name: 'Opnieuw' })).toBeHidden();
  } finally { await context.close(); }
});

test('a full-screen drawing closes for the next question and at session end', async ({ academyOrigin, browser, request }) => {
  const live = await liveCourse(request, academyOrigin, course => { blockIn(course, 'blk_4_2').data.svgMarkupMobile = ''; });
  const { context, page } = await phone(browser, { viewport: { width: 375, height: 667 } });
  try {
    await live.patch({ currentSlideIndex: live.index('blk_4_2') });
    await page.goto(academyOrigin + '/doe-mee/' + live.code);
    await page.getByRole('button', { name: 'Doe mee' }).tap();
    const open = page.getByRole('button', { name: 'Bekijk de tekening' });
    const viewer = page.getByRole('dialog');
    await open.tap();
    await live.patch({ currentSlideIndex: live.index('blk_9_1') });
    await expect(page.locator('[data-block-id="blk_9_1"]')).toBeVisible({ timeout: 8000 });
    await expect(viewer).toBeHidden();
    await expect(page.locator('.xl-question-title')).toBeFocused();
    await live.patch({ currentSlideIndex: live.index('blk_4_2') });
    await open.tap();
    await live.patch({ status: 'ended' });
    await expect(page.locator('.xl-ended-card')).toBeVisible({ timeout: 8000 });
    await expect(viewer).toBeHidden();
    await expect(page.getByRole('heading', { name: 'Bedankt voor het meedoen!' })).toBeFocused();
  } finally { await context.close(); }
});

test('a single numeric choice starts sending at once, rapid corrections coalesce', async ({academyOrigin, browser, request}) => {
  const live = await liveCourse(request, academyOrigin);
  await live.patch({ currentSlideIndex: live.index('blk_13_1') });
  const { context, page } = await phone(browser);
  try {
    await page.clock.install();
    await page.goto(academyOrigin + '/doe-mee/' + live.code);
    await page.locator('.xl-welcome-card .xl-cta-btn').click();
    const buttons = page.locator('[data-block-id="blk_13_1"] .xl-number');
    await expect(buttons.first()).toBeVisible();
    await page.clock.pauseAt(new Date(Date.now() + 1500));
    const sent = [];
    page.on('request', req => { if (req.url().endsWith('/answer')) sent.push(req.postDataJSON().value); });
    await buttons.nth(7).dispatchEvent('click');
    await page.clock.runFor(30);
    await expect.poll(() => sent, {timeout: 2000}).toEqual([7]);
    await buttons.nth(8).dispatchEvent('click');
    await buttons.nth(9).dispatchEvent('click');
    await page.clock.runFor(60);
    expect(sent).toEqual([7]);
    await page.clock.runFor(500);
    await expect.poll(() => sent).toEqual([7, 9]);
    await expect.poll(async () => (await live.patch({})).aggregates.blk_13_1.average).toBe(9);
  } finally { await context.close(); }
});

test('a joined phone follows a change request and keeps a server pause when coming back online', async ({academyOrigin, browser, request}) => {
  const live = await liveCourse(request, academyOrigin);
  const { context, page } = await phone(browser);
  const path = academyOrigin + '/api/elearning/public/live/' + live.code;
  try {
    await page.clock.install();
    const attempts = [];
    await page.route(path, async route => {
      const headers = route.request().headers();
      if (!headers['if-none-match'] || !headers['x-xped-participant']) return route.continue();
      attempts.push(headers.prefer);
      if (attempts.length === 1) return route.fulfill({ status:429, headers:{ 'Retry-After':'12' }, body:'' });
      await route.continue();
    });
    await page.goto(academyOrigin + '/doe-mee/' + live.code);
    await page.locator('.xl-welcome-card .xl-cta-btn').click();
    await expect(page.locator('.xl-wait-card')).toBeVisible();
    await expect.poll(() => attempts).toEqual(['wait=2']);
    await page.clock.pauseAt(new Date(Date.now() + 1500));
    await live.patch({currentSlideIndex:live.index('blk_9_1')});
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await page.clock.runFor(7000);
    expect(attempts).toHaveLength(1);
    await page.clock.runFor(6000);
    await expect(page.locator('[data-block-id="blk_9_1"]')).toBeVisible();
    expect(attempts).toHaveLength(2);
  } finally { await context.close(); }
});
