const { test, expect, signIn } = require('./helpers/academy-service');

const AUTH = { Authorization: 'Bearer academy-preview-token' };
const text = (nl, de = '') => ({ nl, de, en: '' });

/* The WIJ-teams starter as a course of its own, changed by `change`, on the beamer at the start screen. */
async function present(page, origin, request, change = () => {}, starterId = 'wij-teams-live') {
  const { expedition: starter } = await (await request.get(origin + '/api/academy/starters/' + starterId, { headers: AUTH })).json();
  change(starter);
  const { expedition } = await (await request.post(origin + '/api/elearning/expeditions', { headers: AUTH, data: starter })).json();
  await page.goto(origin + '/expedities/' + expedition.id + '/presenteren');
  await expect(page.locator('.xp-lobby .xp-qr-code-big')).toBeVisible();
  const { session, slides } = await (await request.get(origin + '/api/elearning/expeditions/' + expedition.id + '/live-sessions', { headers: AUTH })).json();
  const goTo = async index => {
    expect((await request.patch(origin + '/api/elearning/live-sessions/' + session.code, { headers: AUTH, data: { currentSlideIndex: index } })).ok()).toBe(true);
    await expect(page.locator('#xp-slide-counter')).toHaveText(new RegExp('^' + index + ' /'), { timeout: 8000 });
  };
  const slideOf = stepId => slides.findIndex(slide => slide.stepId === stepId) + 1;
  return { expedition, code: session.code, slides, goTo, slideOf };
}

// Answers of phones that joined through the public live API.
async function answerAs(request, origin, code, blockId, answers) {
  const live = origin + '/api/elearning/public/live/' + code;
  for (const [sid, value] of answers) {
    await request.get(live + '?sid=' + sid);
    expect((await request.post(live + '/answer', { data: { sessionId: sid, blockId, value } })).ok()).toBe(true);
  }
}

// One step in front of the others.
const firstStep = (course, step) => course.modules[0].steps.unshift(step);

// Keep an older snapshot in flight after the room has accepted a vote.
async function holdSnapshot(page, url) {
  let release, captured;
  const pending = new Promise(resolve => { release = resolve; });
  const ready = new Promise(resolve => { captured = resolve; });
  await page.route(url, async route => {
    // Capture a full reply even if the screen already has an ETag for that state.
    const response = await route.fetch(route.request().method() === 'GET'
      ? { headers: { ...route.request().headers(), 'if-none-match': '"earlier"' } } : {});
    captured();
    await pending;
    await route.fulfill({ response });
  }, { times: 1 });
  return { ready, release };
}

test('Next during a delayed slide change checks for votes submitted after the slide was opened', async ({ academyPage: page, academyOrigin, request }) => {
  const { code } = await present(page, academyOrigin, request, course => {
    const all = course.modules.flatMap(module => module.steps);
    course.modules = [{ ...course.modules[0], steps: ['stp_3', 'stp_13'].map(id => all.find(step => step.id === id)) }];
  });
  const room = academyOrigin + '/api/elearning/live-sessions/' + code;
  const held = await holdSnapshot(page, room);
  try {
    await page.keyboard.press('ArrowRight');
    await held.ready;
    await answerAs(request, academyOrigin, code, 'blk_3_1', [['lrn_fast_vote', 'fact']]);
    await expect(page.locator('.xp-vote-pill')).toHaveText('0 antwoorden');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
  } finally { held.release(); }
  await expect(page.locator('[data-option="fact"] .xp-bar-val')).toHaveText('1');
  const phone = async () => (await request.get(academyOrigin + '/api/elearning/public/live/' + code + '?sid=lrn_fast_vote')).json();
  await expect.poll(phone).toMatchObject({ slideIndex: 1, resultsVisible: true, votingLocked: false, revealCorrect: false });
  await page.keyboard.press('ArrowRight');
  await expect.poll(phone).toMatchObject({ slideIndex: 1, revealCorrect: true, votingLocked: true });
});

test('a late empty count cannot reveal a graded question on a different part', async ({ academyPage: page, academyOrigin, request }) => {
  const { code } = await present(page, academyOrigin, request, course => {
    const all = course.modules.flatMap(module => module.steps);
    const first = all.find(step => step.id === 'stp_9');
    first.blocks.push(...all.find(step => step.id === 'stp_3').blocks);
    course.modules = [{ ...course.modules[0], steps: [first] }];
  });
  const room = academyOrigin + '/api/elearning/live-sessions/' + code;
  await Promise.all([page.waitForResponse(room), page.keyboard.press('ArrowRight')]);
  await expect(page.locator('.xp-slide-part')).toHaveText('Deel 1 van 2');
  const held = await holdSnapshot(page, room + '/presenter-state');
  try {
    await page.keyboard.press('ArrowRight');
    await held.ready;
    // Another device turns the page while the first device waits for the count.
    const change = await request.patch(room, { headers: AUTH, data: { slidePart: 1 } });
    expect(change.ok()).toBe(true);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(page.locator('.xp-slide-part')).toHaveText('Deel 2 van 2');
    const late = page.waitForResponse(room + '/presenter-state');
    held.release();
    expect((await late).ok()).toBe(true);
    await answerAs(request, academyOrigin, code, 'blk_3_1', [['lrn_split_vote', 'fact']]);
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('[data-option="fact"] .xp-bar-val')).toHaveText('1');
    await expect(page.locator('.xp-bar-row.is-correct')).toHaveCount(0);
  } finally { held.release(); }
});

test('Next just after Back rechecks the last part and leaves a question open if the count fails', async ({ academyPage: page, academyOrigin, request }) => {
  const { code } = await present(page, academyOrigin, request, course => {
    const all = course.modules.flatMap(module => module.steps);
    const first = all.find(step => step.id === 'stp_9');
    first.blocks.push(...all.find(step => step.id === 'stp_3').blocks);
    course.modules = [{ ...course.modules[0], steps: [first, all.find(step => step.id === 'stp_13')] }];
  });
  const room = academyOrigin + '/api/elearning/live-sessions/' + code;
  await Promise.all([page.waitForResponse(room), page.keyboard.press('End')]);
  const held = await holdSnapshot(page, room);
  try {
    await page.keyboard.press('ArrowLeft');
    await held.ready;
    await expect(page.locator('.xp-slide-part')).toHaveText('Deel 2 van 2');
    await answerAs(request, academyOrigin, code, 'blk_3_1', [['lrn_back_vote', 'fact']]);
    await page.route(room + '/presenter-state', route => route.fulfill({ status: 503, json: {} }));
    await page.keyboard.press('ArrowRight');
  } finally { held.release(); }
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(page.locator('.xp-bar-row.is-correct')).toHaveCount(0);
  await expect(page.locator('#xp-btn-results')).toHaveAttribute('aria-pressed', 'false');
  await page.unroute(room + '/presenter-state');
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('[data-option="fact"] .xp-bar-val')).toHaveText('1');
  await expect(page.locator('.xp-bar-row.is-correct')).toHaveCount(0);
});

test('a slow zero check from linked notes opens one local end dialog without a second request', async ({ academyPage: page, academyOrigin, request }) => {
  const { expedition, code } = await present(page, academyOrigin, request, course => {
    const scale = course.modules.flatMap(module => module.steps).find(step => step.id === 'stp_13');
    course.modules = [{ ...course.modules[0], steps: [scale] }];
  });
  const room = academyOrigin + '/api/elearning/live-sessions/' + code;
  await Promise.all([page.waitForResponse(room), page.keyboard.press('ArrowRight')]);
  const notes = await page.context().newPage();
  await signIn(notes, academyOrigin);
  await notes.clock.install();
  await notes.goto(academyOrigin + '/expedities/' + expedition.id + '/presentator');
  await expect(notes.locator('#xpn-qr')).toBeVisible();
  const reads = [];
  notes.on('request', req => { if (req.url().startsWith(room)) reads.push(req.url()); });
  const held = await holdSnapshot(page, room + '/presenter-state');
  try {
    await notes.keyboard.press('ArrowRight');
    await held.ready;
    await notes.clock.fastForward(800);
    await expect(notes.locator('#xpn-end-dialog')).toBeHidden();
    await notes.keyboard.press('ArrowRight');
  } finally { held.release(); }
  await expect(notes.locator('#xpn-end-dialog')).toBeVisible();
  await expect(page.locator('#xp-end-dialog')).toBeHidden();
  expect(reads).toEqual([]);
});

test('a pause from the server also covers checking for a vote with Next', async ({ academyPage: page, academyOrigin, request }) => {
  const { code } = await present(page, academyOrigin, request, course => {
    const scale = course.modules.flatMap(module => module.steps).find(step => step.id === 'stp_13');
    course.modules = [{ ...course.modules[0], steps: [scale] }];
  });
  const room = academyOrigin + '/api/elearning/live-sessions/' + code;
  await Promise.all([page.waitForResponse(room), page.keyboard.press('ArrowRight')]);
  await expect(page.locator('.xp-vote-pill')).toHaveText('0 antwoorden');
  const checks = [];
  await page.route(room + '/presenter-state', async route => {
    checks.push(route.request().headers().prefer || 'check');
    await route.fulfill({ status: 429, headers: { 'Retry-After': '30' }, json: {} });
  });
  const paused = page.waitForResponse(r => r.url() === room + '/presenter-state' && r.status() === 429);
  await page.keyboard.press('ArrowRight');
  await (await paused).finished();
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(page.locator('.xp-vote-pill')).toHaveText('0 antwoorden');
  expect(checks).toHaveLength(1);
});

for (const screen of ['projector', 'linked notes', 'remote notes']) {
  test('Next on the ' + screen + ' finds a new vote on the last scale before asking to end', async ({ academyPage: page, academyOrigin, request, browser }) => {
    const { expedition, code } = await present(page, academyOrigin, request, course => {
      const scale = course.modules.flatMap(module => module.steps).find(step => step.id === 'stp_13');
      course.modules = [{ ...course.modules[0], steps: [scale] }];
    });
    const room = academyOrigin + '/api/elearning/live-sessions/' + code;
    await Promise.all([page.waitForResponse(room), page.keyboard.press('ArrowRight')]);
    const remote = screen === 'remote notes';
    const device = remote ? await browser.newContext() : page.context();
    const driver = screen === 'projector' ? page : await device.newPage();
    let held;
    try {
      if (driver !== page) {
        await signIn(driver, academyOrigin);
        await driver.goto(academyOrigin + '/expedities/' + expedition.id + '/presentator');
        await expect(driver.locator('#xpn-now .xp-vote-pill')).toHaveText('0 antwoorden');
        if (!remote) await expect(driver.locator('#xpn-qr')).toBeVisible();
      }
      const reader = remote ? driver : page;
      held = await holdSnapshot(reader, room + '/presenter-state');
      if (remote) await reader.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      else await reader.evaluate(() => window.dispatchEvent(new Event('online')));
      await held.ready;
      await answerAs(request, academyOrigin, code, 'blk_13_1', [['lrn_last_vote', 6]]);
      const stage = driver.locator(driver === page ? '#xp-stage' : '#xpn-now');
      await expect(stage.locator('.xp-vote-pill')).toHaveText('0 antwoorden');
      await driver.keyboard.press('ArrowRight');
      await expect(stage.locator('.xp-scale-avg')).toContainText('6');
      held.release();
      await expect(driver.getByRole('dialog')).toBeHidden();
      await driver.keyboard.press('ArrowRight');
      await expect(driver.getByRole('dialog', { name: 'Sessie afronden?' })).toBeVisible();
      if (driver !== page) await expect(page.locator('#xp-end-dialog')).toBeHidden();
      const phone = await request.get(academyOrigin + '/api/elearning/public/live/' + code + '?sid=lrn_last_vote');
      expect(await phone.json()).toMatchObject({ status: 'active', resultsVisible: true, revealCorrect: false });
    } finally {
      held?.release();
      if (remote) await device.close();
    }
  });
}

for (const truth of [false, true]) {
  test('Next shows live votes, then closes the ' + (truth ? 'true/false' : 'multiple choice') + ' question before advancing', async ({ academyPage: page, academyOrigin, request }) => {
    await page.setViewportSize({ width: 1512, height: 827 });
    await page.emulateMedia({ colorScheme: truth ? 'dark' : 'light' });
    const { goTo, code, slides } = await present(page, academyOrigin, request, course => {
      const all = course.modules.flatMap(module => module.steps);
      const first = all.find(step => step.id === (truth ? 'stp_3' : 'stp_9'));
      if (truth) first.blocks[0].data.answerPair = 'truth';
      course.modules = [{ ...course.modules[0], steps: [first, all.find(step => step.id === 'stp_13')] }];
    });
    const block = slides[0].blocks[0];
    const answer = truth ? 'fact' : 'opt_9_a';
    const correct = truth ? 'myth' : 'opt_9_b';
    const phone = async () => (await request.get(academyOrigin + '/api/elearning/public/live/' + code + '?sid=lrn_vote_01')).json();
    await goTo(1);
    await answerAs(request, academyOrigin, code, block.id, [['lrn_vote_01', answer]]);
    await expect(page.locator('.xp-vote-pill')).toHaveText('1 antwoord');
    const next = page.locator('#xp-btn-next');
    const marked = page.locator('.xp-bar-row.is-correct');
    if (truth) await next.click();
    else {
      // Holding a clicker button must never skip the open voting phase.
      await page.keyboard.down('ArrowRight');
      await page.keyboard.down('ArrowRight');
      await page.keyboard.up('ArrowRight');
    }
    await expect(page.locator('[data-option="' + answer + '"] .xp-bar-val')).toHaveText('1');
    await expect(marked).toHaveCount(0);
    await expect.poll(phone).toMatchObject({ slideIndex: 1, resultsVisible: true, votingLocked: false, revealCorrect: false });
    await page.screenshot({ path: test.info().outputPath('voting-open.png'), animations: 'disabled' });
    await answerAs(request, academyOrigin, code, block.id, [['lrn_vote_02', answer]]);
    await expect(page.locator('[data-option="' + answer + '"] .xp-bar-val')).toHaveText('2');
    await page.keyboard.press('Space');
    await expect(marked).toHaveAttribute('data-option', correct);
    await expect(page.locator('.xp-live-explanation')).toBeVisible();
    await expect.poll(phone).toMatchObject({ slideIndex: 1, votingLocked: true, revealCorrect: true, closedQuestions: [block.id] });
    await page.screenshot({ path: test.info().outputPath('answer-shown.png'), animations: 'disabled' });
    await next.click();
    await expect(page.locator('#xp-slide-counter')).toHaveText('2 / 2');
    await expect.poll(phone).toMatchObject({ slideIndex: 2, resultsVisible: false, votingLocked: false, revealCorrect: false });
    await answerAs(request, academyOrigin, code, 'blk_13_1', [['lrn_vote_01', 7]]);
    await expect(page.locator('.xp-vote-pill')).toHaveText('1 antwoord');
    await page.keyboard.press('PageDown');
    await expect(page.locator('.xp-scale-avg')).toContainText('7');
    await expect(page.locator('#xp-btn-reveal')).toBeHidden();
    await expect.poll(phone).toMatchObject({ status: 'active', resultsVisible: true, votingLocked: false });
    await page.keyboard.press('ArrowRight');
    await expect(page.getByRole('dialog', { name: 'Sessie afronden?' })).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('finish.png'), animations: 'disabled' });
    expect(await phone()).toMatchObject({ status: 'active', slideIndex: 2 });
  });
}

test('a classic mini-plan with written steps needs Show results even when some votes are preset choices', async ({ academyPage: page, academyOrigin, request }) => {
  const { goTo, code } = await present(page, academyOrigin, request, course => {
    const plan = course.modules.flatMap(module => module.steps).find(step => step.id === 'stp_15');
    course.modules = [{ ...course.modules[0], steps: [plan] }];
  });
  await goTo(1);
  const own = 'Samen met mijn buurvrouw een blokje om';
  await answerAs(request, academyOrigin, code, 'blk_15_1', [['lrn_plan_01', { ids: ['sug_wandelen'], custom: [own] }]]);
  await expect(page.locator('.xp-vote-pill')).toHaveText('1 antwoord');
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#xp-end-dialog')).toBeVisible();
  await expect(page.locator('.xp-answer-card')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.locator('#xp-btn-results').click();
  await expect(page.locator('.xp-answer-card')).toContainText(own);
  await expect(page.locator('[data-option="sug_wandelen"] .xp-bar-val')).toHaveText('1');
});

test('the last unanswered mini-plan offers confirmation with every forward control and keeps phones connected until confirmed', async ({ academyPage: page, academyOrigin, request }) => {
  const { goTo, code } = await present(page, academyOrigin, request, course => {
    const plan = course.modules.flatMap(module => module.steps).find(step => step.id === 'stp_15');
    course.modules = [{ ...course.modules[0], steps: [plan] }];
  });
  await goTo(1);
  const phone = async () => (await request.get(academyOrigin + '/api/elearning/public/live/' + code + '?sid=lrn_plan_01')).json();
  const dialog = page.getByRole('dialog', { name: 'Sessie afronden?' });
  const next = page.locator('#xp-btn-next');
  await expect(next).toBeEnabled();
  for (const key of ['ArrowRight', 'Space', 'PageDown']) {
    await page.locator('#xp-stage').focus();
    await page.keyboard.down(key);
    await page.keyboard.down(key);
    await page.keyboard.up(key);
    await expect(dialog.getByRole('button', { name: 'Nog niet' })).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await dialog.getByRole('button', { name: 'Nog niet' }).click();
    await expect(dialog).toBeHidden();
    expect(await phone()).toMatchObject({ status: 'active', slideIndex: 1, resultsVisible: false });
  }
  await next.click();
  await dialog.getByRole('button', { name: 'Sessie afronden' }).click();
  await expect(page.locator('.xp-ended')).toBeVisible();
  await expect.poll(phone).toMatchObject({ status: 'ended' });
});

test('a long question with nine choices stands whole on a small beamer, its title and choices smaller', async ({ academyPage: page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const { goTo } = await present(page, academyOrigin, request, course => firstStep(course, {
    id: 'stp_long', title: text('Arbeitsunfähigkeitsbescheinigungsverfahren en een hele lange titel die over twee of drie regels doorloopt op het scherm'),
    blocks: [{ id: 'blk_long', type: 'mcq', data: {
      question: text('Welke van deze Rückenschmerzbewältigungsstrategien en arbeitsplatzbezogene Gesundheitsförderungsmaßnahmen werkt volgens het onderzoek het best bij langdurige lage rugpijn bij kantoormedewerkers?'),
      graded: true,
      options: Array.from({ length: 9 }, (_, i) => ({ id: 'lo_' + i, label: text('Optie ' + (i + 1) + ' met een vrij lange omschrijving die doorloopt'), isCorrect: i === 2 })),
    } }],
  }));
  await goTo(1);
  const layout = () => page.evaluate(() => {
    const column = document.querySelector('.xp-slide-column');
    const card = document.querySelector('.xp-live-chart-card').getBoundingClientRect();
    const rows = [...document.querySelectorAll('.xp-bar-row')].map(row => row.getBoundingClientRect());
    return {
      cut: column.scrollHeight > column.clientHeight + 1 || rows.some(row => row.bottom > card.bottom + 0.5),
      columns: new Set(rows.map(row => Math.round(row.left))).size,
      title: parseFloat(getComputedStyle(document.querySelector('.xp-slide-title')).zoom) || 1,
    };
  });
  for (const [width, height] of [[1280, 720], [1024, 768]]) {
    await page.setViewportSize({ width, height });
    for (const results of [false, true]) {
      if (results !== (await page.locator('#xp-btn-results').getAttribute('aria-pressed') === 'true')) await page.keyboard.press('r');
      await expect(page.locator('#xp-btn-results')).toHaveAttribute('aria-pressed', String(results));
      // Every choice is on the screen, in two columns, and the title gave up room for them.
      await expect.poll(layout, { message: width + '×' + height + (results ? ' with results' : '') }).toMatchObject({ cut: false, columns: 2 });
      expect((await layout()).title).toBeLessThan(1);
    }
  }
});

test('long written answers stop after a few lines, so a page holds two rows, and the presenter opens one whole', async ({ academyPage: page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  const { goTo, code } = await present(page, academyOrigin, request, course => firstStep(course, {
    id: 'stp_open', title: text('Wat neem je mee naar je werk?'),
    blocks: [{ id: 'blk_open', type: 'reflection', data: { prompt: text('Wat neem je mee naar je werk?') } }],
  }));
  await goTo(1);
  const long = 'Ik neem mee dat bewegen veilig is, ook als het pijn doet. Kleine stappen, elke dag een beetje meer, en niet wachten tot alles weg is. Arbeitsunfähigkeitsbescheinigungsverfahren';
  const answer = i => (i % 5 === 0 ? long + ' ' + i : 'Antwoord ' + i + ': meer pauzes en wandelen');
  await answerAs(request, academyOrigin, code, 'blk_open', Array.from({ length: 34 }, (_, i) => ['lrn_long_' + String(i).padStart(2, '0'), answer(i)]));
  await page.locator('#xp-btn-results').click();
  await expect(page.locator('.xp-answer-card')).toHaveCount(34, { timeout: 8000 });
  const label = page.locator('.xp-slide-part');
  const rows = () => page.evaluate(() => new Set([...document.querySelectorAll('.xp-answer-card')].filter(card => !card.hidden)
    .map(card => Math.round(card.getBoundingClientRect().top))).size);
  await expect(label).toHaveText(/^Antwoorden 1–\d+ van 34$/);
  expect(await rows()).toBeGreaterThanOrEqual(2);

  // The first answer is cut short; its whole text opens over the slide and closes with Escape.
  const first = page.locator('.xp-answer-card').first();
  await expect(first.getByRole('button', { name: 'Lees verder' })).toBeVisible();
  await expect(page.locator('.xp-answer-card').nth(1).getByRole('button', { name: 'Lees verder' })).toBeHidden();
  await first.getByRole('button', { name: 'Lees verder' }).click();
  const dialog = page.getByRole('dialog', { name: 'Wat neem je mee naar je werk?' });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.xp-card-dialog-text')).toHaveText(long + ' 0');
  // Arrows do not turn the page under an open answer.
  await page.keyboard.press('ArrowRight');
  await expect(label).toHaveText(/^Antwoorden 1–/);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  // All 34 answers in a handful of presses, each page of whole cards.
  let presses = 0;
  while (!/–34 van 34$|^Antwoord 34 van 34$/.test(await label.textContent())) {
    const before = await label.textContent();
    await page.keyboard.press('ArrowRight');
    await expect(label).not.toHaveText(before, { timeout: 6000 });
    presses++;
    expect(presses).toBeLessThan(8);
  }
});

test('a word cloud counts its pages in words, and long words break with a hyphen in the language of the question', async ({ academyPage: page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const { goTo, code } = await present(page, academyOrigin, request, course => firstStep(course, {
    id: 'stp_word', title: text('Een woord'), blocks: [{ id: 'blk_word', type: 'wordcloud', data: { question: text('Eén woord voor pijn') } }],
  }));
  await goTo(1);
  await answerAs(request, academyOrigin, code, 'blk_word', Array.from({ length: 45 }, (_, i) => ['lrn_word_' + String(i).padStart(2, '0'), [i % 5 ? 'woord' + i : 'Gezondheidsbevorderingsmaatregelen']]));
  await page.locator('#xp-btn-results').click();
  // 45 people gave 37 different words; a page counts the words.
  await expect(page.locator('.xp-slide-part')).toHaveText(/^Woorden 1–\d+ van 37$/, { timeout: 8000 });
  await expect(page.locator('.xp-vote-pill')).toHaveText('45 antwoorden');
  await expect(page.locator('.xp-card-wall')).toHaveAttribute('lang', 'nl');
  expect(await page.locator('.xp-answer-card').first().evaluate(card => getComputedStyle(card).hyphens)).toBe('auto');
});

test('a clicker goes through the three sides of a biopsychosocial block, whose names the room can read', async ({ academyPage: page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 1512, height: 982 });
  const { goTo, slides, code } = await present(page, academyOrigin, request, () => {}, 'bedrijven-fysiek');
  const index = slides.findIndex(slide => slide.blocks.some(block => block.type === 'bps_triad')) + 1;
  await goTo(index);
  // The server keeps the division, so a presenter screen on another device shows the same sides.
  await expect.poll(async () => (await (await request.get(academyOrigin + '/api/elearning/live-sessions/' + code + '/presenter-state', { headers: AUTH })).json()).session.slideParts?.count).toBe(3);
  const tabs = page.locator('#xp-stage .xped-bps-tab');
  await expect(tabs).toHaveCount(3);
  // On the beamer the tabs only show which side is on the screen; the presenter goes on with Volgende.
  await expect(page.locator('#xp-stage [role="tab"]')).toHaveCount(0);
  for (const size of await tabs.evaluateAll(nodes => nodes.map(node => parseFloat(getComputedStyle(node).fontSize) * node.closest('.xp-canvas-box').getBoundingClientRect().width / node.closest('.xp-canvas').offsetWidth))) {
    expect(size).toBeGreaterThanOrEqual(18);
  }
  const shown = page.locator('#xp-stage .xped-bps-tab.is-active');
  const names = await tabs.allTextContents();
  const zooms = new Set();
  for (let side = 0; side < 3; side++) {
    await expect(shown).toHaveText(names[side]);
    zooms.add(await page.locator('.xp-slide-content').getAttribute('data-zoom'));
    await expect(shown).toHaveAttribute('aria-current', 'true');
    await expect(page.locator('.xp-slide-part')).toHaveText('Deel ' + (side + 1) + ' van 3');
    await expect(page.locator('#xp-slide-counter')).toHaveText(new RegExp('^' + index + ' /'));
    await page.keyboard.press('PageDown');
  }
  await expect(page.locator('#xp-slide-counter')).toHaveText(new RegExp('^' + (index + 1) + ' /'));
  // The text keeps one size from side to side.
  expect(zooms.size).toBe(1);
  // Back from the next slide arrives at the last side.
  await page.keyboard.press('PageUp');
  await expect(shown).toHaveText(names[2]);
});

test('a story before the three sides keeps them at one size, also when the first side needs smaller text', async ({ academyPage: page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const quote = 'Ik dacht dat ik moest wachten tot de pijn weg was. Mijn fysiotherapeut liet zien dat bewegen veilig is, ook als het nog een beetje pijn doet. Nu wandel ik elke dag een rondje, en de dagen dat het minder gaat horen er ook bij. Op mijn werk vroeg ik eerst nergens om, omdat ik bang was dat ze me dan niet meer zouden inroosteren. Nu zeg ik het als een dienst te zwaar wordt, en mijn teamleider denkt mee over een rustiger begin van de week. Thuis plannen we samen de boodschappen, zodat ik niet alles in één keer hoef te tillen. Het gaat niet elke dag goed, maar ik weet nu dat een slechte dag geen terugval is en dat ik de volgende ochtend gewoon weer een klein stukje verder kan.';
  const { goTo, slides } = await present(page, academyOrigin, request, course => firstStep(course, {
    id: 'stp_story_sides', title: text('Wat speelt er mee?'),
    blocks: [
      { id: 'blk_story', type: 'story', data: { quote: text(quote), speakerName: 'Esther', speakerRole: text('Werkt in de zorg') } },
      { id: 'blk_sides', type: 'bps_triad', data: { title: text('Drie kanten'), intro: text('Bekijk de drie kanten die samen bepalen hoe vol jouw emmer zit.'),
        bioBody: text('Spieren en gewrichten die moe zijn na een lange dienst.'),
        psychoBody: text('Zorgen over de pijn en over wat de dag nog vraagt.'),
        socialBody: text('Collega’s die meedenken, en thuis tijd om bij te komen.') } },
    ],
  }));
  await goTo(1);
  const zooms = [];
  for (let side = 0; side < 3; side++) {
    await expect(page.locator('.xp-slide-part')).toHaveText('Deel ' + (side + 1) + ' van 3');
    zooms.push(await page.locator('.xp-slide-content').getAttribute('data-zoom'));
    // Every side stands whole on the slide.
    expect(await page.locator('.xp-slide-column').evaluate(column => column.scrollHeight <= column.clientHeight + 1)).toBe(true);
    await page.keyboard.press('ArrowRight');
  }
  await expect(page.locator('#xp-slide-counter')).toHaveText('2 / ' + slides.length);
  expect(new Set(zooms).size, zooms.join(', ')).toBe(1);
});

test('a lost connection is said in the presenter\'s words, the bar says the counts may be behind, and both go when it is back', async ({ academyPage: page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const { goTo } = await present(page, academyOrigin, request);
  await goTo(1);
  const chip = page.locator('#xp-connection');
  await expect(chip).toBeHidden();
  // The server does not answer for a while: after two tries the bar says so, and a screen reader hears it.
  let failing = true;
  await page.route('**/presenter-state*', route => (failing ? route.fulfill({ status: 503, body: '' }) : route.continue()));
  await expect(chip).toBeVisible({ timeout: 15_000 });
  await expect(chip).toHaveText('Verbinding hapert');
  await expect(page.locator('#xp-live-status')).toHaveText('Verbinding hapert');
  failing = false;
  await expect(chip).toBeHidden({ timeout: 20_000 });
  await page.unroute('**/presenter-state*');

  // No network at all: a click says so in Dutch, not in the words of the browser.
  await page.context().setOffline(true);
  await page.keyboard.press('ArrowRight');
  const toast = page.locator('.ac-toast');
  await expect(toast).toContainText('Geen verbinding. Controleer je internet en probeer het opnieuw.');
  await expect(toast).not.toContainText(/fetch|Load failed/i);
  await expect(page.locator('#xp-slide-counter')).toHaveText(/^1 \//);
  // The pointer on the message keeps it; the first answer of the server after the connection is back takes it away.
  await toast.hover();
  await page.context().setOffline(false);
  await expect(toast).toHaveCount(0, { timeout: 20_000 });
});

test('the counts are read out now and then, and the presenter screen leaves the asking to the beamer in this browser', async ({ academyPage: page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const { expedition, goTo, code, slides } = await present(page, academyOrigin, request);
  await goTo(1);
  const block = slides[0].blocks.find(item => item.type === 'wordcloud' || item.type === 'mcq' || item.type === 'myth_fact');
  await answerAs(request, academyOrigin, code, block.id, [['lrn_count_01', block.type === 'wordcloud' ? ['moe'] : block.type === 'myth_fact' ? 'myth' : [block.data.options[0].id]]]);
  await expect(page.locator('#xp-live-status')).toHaveText('1 deelnemer, 1 antwoord', { timeout: 15_000 });

  const notes = await page.context().newPage();
  await signIn(notes, academyOrigin);
  let asked = 0;
  notes.on('request', req => { if (req.url().includes('/presenter-state')) asked++; });
  await notes.goto(academyOrigin + '/expedities/' + expedition.id + '/presentator');
  await expect(notes.locator('#xpn-slide-number')).toHaveText('Dia 1 van ' + slides.length);
  const before = asked;
  // While the beamer asks the server five times, the presenter screen does not ask at all.
  for (let polls = 0; polls < 5; polls++) await page.waitForRequest(req => req.url().includes('/presenter-state'), { timeout: 15_000 });
  expect(asked).toBe(before);
  await notes.close();
});

test('the shortcuts name the keys of a clicker, Space, Home and End, which go to the first and last slide', async ({ academyPage: page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const { goTo, slides, expedition } = await present(page, academyOrigin, request);
  await page.locator('#xp-btn-keys').click();
  const keys = page.locator('#xp-keys-dialog');
  for (const [key, label] of [['PgUp PgDn', 'Vorige of volgende stap met een clicker'], ['Spatie', 'Volgende stap'], ['Home End', 'Eerste of laatste dia']]) {
    await expect(keys.locator('dt').getByText(key, { exact: true })).toBeVisible();
    await expect(keys.locator('dd').getByText(label, { exact: true })).toBeVisible();
  }
  await page.keyboard.press('Escape');
  await goTo(3);
  // A module name that fits needs no tooltip.
  await page.locator('#xp-station-pill').hover();
  await expect(page.locator('#xp-station-pill')).not.toHaveAttribute('title', /.*/);
  await page.keyboard.press('End');
  await expect(page.locator('#xp-slide-counter')).toHaveText(slides.length + ' / ' + slides.length);
  await page.keyboard.press('Home');
  await expect(page.locator('#xp-slide-counter')).toHaveText('1 / ' + slides.length);
  // The start screen stays one press of the arrow before the first slide.
  await page.keyboard.press('Home');
  await expect(page.locator('#xp-slide-counter')).toHaveText('1 / ' + slides.length);
  await page.keyboard.press('ArrowLeft');
  await expect(page.locator('#xp-slide-counter')).toHaveText('Wachtscherm');

  // The presenter screen takes the same keys, Space included.
  const notes = await page.context().newPage();
  await signIn(notes, academyOrigin);
  await notes.goto(academyOrigin + '/expedities/' + expedition.id + '/presentator');
  await expect(notes.locator('#xpn-slide-number')).toHaveText('Wachtscherm');
  await notes.keyboard.press(' ');
  await expect(page.locator('#xp-slide-counter')).toHaveText('1 / ' + slides.length);
  await notes.keyboard.press('End');
  await expect(page.locator('#xp-slide-counter')).toHaveText(slides.length + ' / ' + slides.length);
  await notes.keyboard.press('Home');
  await expect(page.locator('#xp-slide-counter')).toHaveText('1 / ' + slides.length);
  await notes.close();
});

test('closed answers are a chip with a lock, a cut module name can be read whole, and points of a picture are large', async ({ academyPage: page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const long = 'Station 1: een heel erg lange naam voor deze module die niet in de bovenbalk past en nog langer doorgaat';
  const point = (id, label, x, y) => ({ id, label: text(label), detail: text('Uitleg bij ' + label + '.'), x, y, color: '#0072CE' });
  const { goTo } = await present(page, academyOrigin, request, course => {
    course.modules[0].title = text(long);
    course.modules[0].steps.splice(1, 0, { id: 'stp_points', title: text('Drie punten'), blocks: [{ id: 'blk_points', type: 'hotspot', settings: {}, data: {
      title: text(''), instruction: text('Klik op een punt.'), mode: 'explore', alt: text('Een afbeelding met punten'),
      media: { kind: 'xped', assetId: '', staticPath: '/static/images/xped/xped-brein-mascotte-met-gloeilamp.png' },
      pins: [point('pin_a', 'Het brein weegt', 30, 30), point('pin_b', 'Het lampje', 60, 50), point('pin_c', 'De omgeving', 40, 80)],
    } }] });
  });
  await goTo(1);
  // Pointing at a name that ends in "…" shows it whole.
  await page.locator('#xp-station-pill').hover();
  await expect(page.locator('#xp-station-pill')).toHaveAttribute('title', long);
  await page.locator('#xp-btn-lock').click();
  const status = page.locator('.xp-poll-status');
  await expect(status).toHaveText('De antwoorden zijn gesloten');
  await expect(status).toHaveClass(/is-closed/);
  await expect(status.locator('svg')).toHaveCount(1);
  expect(await status.evaluate(node => getComputedStyle(node).fontWeight)).toBe('700');

  await goTo(2);
  const sizes = await page.locator('#xp-stage .xped-hotspot-fallback .xped-btn').evaluateAll(nodes => nodes.map(node => {
    let zoom = 1;
    for (let at = node; at; at = at.parentElement) zoom *= parseFloat(getComputedStyle(at).zoom) || 1;
    return parseFloat(getComputedStyle(node).fontSize) * zoom;
  }));
  expect(sizes.length).toBeGreaterThan(0);
  for (const size of sizes) expect(size).toBeGreaterThanOrEqual(18);
});

test('in dark mode the room still sees a light QR dialog and the closing card\'s buttons in their usual looks', async ({ academyPage: page, academyOrigin, request }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.setViewportSize({ width: 1512, height: 982 });
  await present(page, academyOrigin, request);
  await page.locator('#xp-btn-qr').click();
  const dialog = page.locator('#xp-qr-dialog');
  await expect(dialog).toBeVisible();
  const colours = await dialog.evaluate(node => ({ surface: getComputedStyle(node).backgroundColor, address: getComputedStyle(node.querySelector('.xp-qr-url')).color }));
  expect(colours).toEqual({ surface: 'rgb(255, 255, 255)', address: 'rgb(18, 45, 63)' });
  await page.keyboard.press('Escape');
  await page.locator('#xp-btn-end').click();
  await page.locator('#xp-end-confirm').click();
  const restart = page.locator('.xp-ended-actions .btn.primary');
  await expect(restart).toBeVisible();
  expect(await restart.evaluate(node => { const style = getComputedStyle(node); return [style.backgroundColor, style.color, style.fontWeight]; }))
    .toEqual(['rgb(6, 41, 64)', 'rgb(255, 255, 255)', '700']);
});

test('reloaded after the end, the beamer shows the closing card; the next session starts from its button', async ({ academyPage: page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const { expedition, code } = await present(page, academyOrigin, request);
  await page.locator('#xp-btn-end').click();
  await page.locator('#xp-end-confirm').click();
  await expect(page.locator('.xp-ended-title')).toHaveText('Bedankt voor het meedoen!');
  await page.reload();
  await expect(page.locator('.xp-ended-title')).toHaveText('Bedankt voor het meedoen!');
  const restart = page.getByRole('button', { name: 'Nieuwe sessie starten' });
  await expect(restart).toBeFocused();
  // Nothing runs until the presenter asks for the next session.
  expect((await (await request.get(academyOrigin + '/api/elearning/expeditions/' + expedition.id + '/live-sessions', { headers: AUTH })).json()).session).toBeNull();
  await restart.click();
  await expect(page.locator('.xp-lobby .xp-qr-code-big')).toBeVisible();
  await expect(page.locator('.xp-lobby .xp-qr-code-big')).not.toHaveText(code.slice(0, 3) + ' ' + code.slice(3));
  // A reload of the next session's beamer stays in that session.
  const next = await page.locator('.xp-lobby .xp-qr-code-big').textContent();
  await page.reload();
  await expect(page.locator('.xp-lobby .xp-qr-code-big')).toHaveText(next);
});

test('after the end, Presenteren on the course page starts the next session at once, also in the tab of the beamer', async ({ academyPage: page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const { expedition, code } = await present(page, academyOrigin, request);
  await page.locator('#xp-btn-end').click();
  await page.locator('#xp-end-confirm').click();
  await expect(page.locator('.xp-ended-title')).toBeVisible();
  // Back to the course in the same tab, and from there to the beamer.
  await page.goto(academyOrigin + '/expedities/' + expedition.id);
  await page.getByRole('link', { name: 'Presenteren', exact: true }).click();
  await expect(page.locator('.xp-lobby .xp-qr-code-big')).toBeVisible();
  await expect(page.locator('.xp-lobby .xp-qr-code-big')).not.toHaveText(code.slice(0, 3) + ' ' + code.slice(3));
  await expect(page.locator('.xp-ended')).toHaveCount(0);
});

test('the room reads the language that is presented, while the presenter keeps their own; phones join in it', async ({ academyPage: page, academyOrigin, browser, request }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  // A German course, presented by a Dutch presenter, without a subtitle on its waiting screen.
  const { code } = await present(page, academyOrigin, request, course => {
    const german = value => {
      if (Array.isArray(value)) return value.forEach(german);
      if (!value || typeof value !== 'object') return;
      if (typeof value.nl === 'string') value.de = value.de || value.nl;
      Object.values(value).forEach(german);
    };
    german(course);
    course.defaultLanguage = 'de';
    course.enabledLanguages = ['de'];
    course.startPage.subtitle = text('', '');
  });
  const lobby = page.locator('.xp-lobby');
  await expect(lobby.locator('.xp-qr-heading')).toHaveText('Mit dem Handy scannen');
  await expect(lobby.locator('.xp-lobby-sub')).toHaveText('Nehmen Sie Ihr Telefon und scannen Sie den QR-Code!');
  const host = new URL(academyOrigin).host;
  await expect(lobby.locator('.xp-lobby-join')).toHaveText('Oder gehen Sie zu ' + host + '/doe-mee und geben Sie diesen Code ein.');
  await expect(page.locator('#xp-slide-counter')).toHaveText('Wartebildschirm');
  await expect(page.locator('#xp-btn-next .xp-dock-label')).toHaveText('Volgende');
  // The session keeps the language it is presented in, for the phones.
  const { session } = await (await request.get(academyOrigin + '/api/elearning/live-sessions/' + code + '/presenter-state', { headers: AUTH })).json();
  expect(session.language).toBe('de');
  // A phone set to Dutch joins in the language that is presented.
  const phone = await browser.newContext({ viewport: { width: 390, height: 664 }, hasTouch: true, isMobile: true, locale: 'nl-NL' });
  await phone.route('**/*', route => new URL(route.request().url()).origin === academyOrigin ? route.continue() : route.abort());
  try {
    const joining = await phone.newPage();
    await joining.goto(academyOrigin + '/doe-mee/' + code);
    await expect(joining.locator('html')).toHaveAttribute('lang', 'de');
    await expect(joining.locator('.xl-welcome-card .xl-cta-btn')).toHaveText('Mitmachen');
  } finally { await phone.close(); }
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#xp-participant-pill')).toHaveText(/^\d+ (Person|Personen)$/);
  await expect(page.locator('.xp-live-empty')).toHaveText('Teilnehmende können jetzt auf dem Smartphone antworten');
  await expect(page.locator('.xp-vote-pill')).toHaveText('0 Antworten');
});

for (const [width, height] of [[1024, 768], [1280, 720], [1920, 1080]]) {
  test(`the waiting screen has a large QR code and says how to join without it at ${width} × ${height}`, async ({ academyPage: page, academyOrigin, request }) => {
    await page.setViewportSize({ width, height });
    await present(page, academyOrigin, request);
    const lobby = page.locator('.xp-lobby');
    await expect(lobby.locator('.xp-lobby-join')).toContainText(new URL(academyOrigin).host + '/doe-mee');
    const box = await lobby.evaluate(node => {
      const rect = el => node.querySelector(el).getBoundingClientRect();
      const svg = node.querySelector('.xp-qr-box svg');
      const [x, , size] = svg.getAttribute('viewBox').split(' ').map(Number);
      const path = svg.querySelector('path').getBBox();
      return { screen: node.getBoundingClientRect(), card: rect('.xp-lobby-qr-card'), qr: rect('.xp-qr-box'), code: rect('.xp-qr-code-big'),
        quiet: path.x - x, size, modules: path.width, fits: node.dataset.fits };
    });
    // The card stays on the screen, the code below the QR code is as wide as it, and the QR code keeps two squares of white.
    expect(box.card.bottom).toBeLessThanOrEqual(box.screen.bottom + 1);
    expect(box.card.top).toBeGreaterThanOrEqual(box.screen.top - 1);
    expect(Math.abs(box.code.width - box.qr.width)).toBeLessThanOrEqual(1);
    expect(box.quiet).toBeGreaterThanOrEqual(2);
    expect(box.modules / box.size).toBeGreaterThan(0.85);
    expect(box.qr.width / box.card.width).toBeGreaterThan(0.85);
    expect(box.fits).toBe('true');
  });
}
