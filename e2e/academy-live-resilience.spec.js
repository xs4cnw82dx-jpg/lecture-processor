const { test, expect, signIn } = require('./helpers/academy-service');

const AUTH = { Authorization: 'Bearer academy-preview-token' };

// The WIJ-teams starter as a course of its own, with a running session on the given slide.
async function liveCourse(request, origin) {
  const { expedition: starter } = await (await request.get(origin + '/api/academy/starters/wij-teams-live', { headers: AUTH })).json();
  const created = await request.post(origin + '/api/elearning/expeditions', { headers: AUTH, data: starter });
  expect(created.ok()).toBe(true);
  const { expedition } = await created.json();
  const started = await (await request.post(origin + '/api/elearning/expeditions/' + expedition.id + '/live-sessions', { headers: AUTH, data: {} })).json();
  const code = started.session.code;
  const patch = async data => {
    const response = await request.patch(origin + '/api/elearning/live-sessions/' + code, { headers: AUTH, data });
    expect(response.ok()).toBe(true);
    return response.json();
  };
  const index = type => started.slides.findIndex(slide => slide.blocks.some(block => block.type === type)) + 1;
  return { expedition, code, slides: started.slides, patch, index };
}

async function joinedPhone(browser, origin, code) {
  const context = await browser.newContext({ viewport: { width: 390, height: 664 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  const page = await context.newPage();
  return { context, page, join: async () => {
    await page.goto(origin + '/doe-mee/' + code);
    await page.getByRole('button', { name: 'Doe mee' }).click();
  } };
}

/* A colleague edits the question on the slide: from its next question to the server on, the phone gets the question
   as `edit` left it. The answer is made once, before it is needed: one that is fetched for every question breaks the
   test when the phone closes while it is on its way. */
async function editedSlide(page, request, url, edit) {
  const asked = await page.waitForRequest(url);
  const response = await request.get(url, { headers: { ...asked.headers(), 'if-none-match': '' } });
  expect(response.status()).toBe(200);
  const body = await response.json();
  edit(body.currentSlide.blocks);
  const headers = { ...response.headers(), etag: '"bewerkt"' };
  await page.route(url, route => route.fulfill({ status: 200, headers, json: body }));
}

const fact = page => page.locator('.xl-question-card .xl-choice-btn').filter({ hasText: 'Feit' });

test('a phone sends its answer again to a server that lost it, so the room keeps counting it', async ({ academyOrigin, browser, request }) => {
  const live = await liveCourse(request, academyOrigin);
  const slide = live.index('myth_fact');
  await live.patch({ currentSlideIndex: slide });
  const { context, page, join } = await joinedPhone(browser, academyOrigin, live.code);
  try {
    await join();
    await fact(page).click();
    await expect(page.locator('#xl-status-text')).toHaveText('Verstuurd · je kunt nog wijzigen');
    const block = live.slides[slide - 1].blocks.find(item => item.type === 'myth_fact').id;

    // The server restarts: its answer to the next question has a new tag and no longer knows this phone's answer.
    const pollUrl = academyOrigin + '/api/elearning/public/live/' + live.code;
    let lost = 0;
    await page.route(pollUrl, async route => {
      const response = await route.fetch({ headers: { ...route.request().headers(), 'if-none-match': '' } });
      const body = await response.json();
      lost++;
      await route.fulfill({ response, headers: { ...response.headers(), etag: '"na-herstart-' + lost + '"' }, json: { ...body, myAnswers: {} } });
    });
    const again = await page.waitForRequest(req => req.method() === 'POST' && req.url().endsWith('/answer'), { timeout: 10_000 });
    expect(again.postDataJSON()).toMatchObject({ blockId: block, value: 'fact' });
    await page.unroute(pollUrl);
    // The phone keeps showing its answer, and the presenter still counts it once.
    await expect(fact(page)).toHaveAttribute('aria-checked', 'true');
    await expect(page.locator('#xl-status-text')).toHaveText('Verstuurd · je kunt nog wijzigen');
    const state = await (await request.get(academyOrigin + '/api/elearning/live-sessions/' + live.code + '/presenter-state', { headers: AUTH })).json();
    expect(state.aggregates[block].counts).toEqual({ fact: 1 });
  } finally { await context.close(); }
});

test('a phone back online asks for the slide at once, and an answer that crossed the next slide shows that slide', async ({ academyOrigin, browser, request }) => {
  const live = await liveCourse(request, academyOrigin);
  const slide = live.index('myth_fact');
  await live.patch({ currentSlideIndex: slide });
  const { context, page, join } = await joinedPhone(browser, academyOrigin, live.code);
  try {
    // The phone's own clock stands still: it asks the server only when the test moves the clock, or by itself.
    await page.clock.install();
    await join();
    await expect(fact(page)).toBeVisible();
    await page.clock.pauseAt(Date.now() + 1000);

    await context.setOffline(true);
    for (let turn = 0; turn < 4; turn++) await page.clock.runFor(31_000);
    await expect(page.locator('#xl-status-text')).toHaveText('Even geen verbinding. Je antwoord blijft bewaard.');
    await live.patch({ currentSlideIndex: slide + 1 });
    await context.setOffline(false);
    await expect(page.locator('.xl-info-card')).toBeVisible();
    await expect(fact(page)).toHaveCount(0);
    await expect(page.locator('#xl-status-text')).toBeHidden();

    // Back on the question; the presenter moves on before the next question to the server.
    await live.patch({ currentSlideIndex: slide });
    await page.clock.runFor(31_000);
    await expect(fact(page)).toBeVisible();
    await live.patch({ currentSlideIndex: slide + 1 });
    await fact(page).click();
    // The tap is refused because the slide moved on; the phone shows that slide without waiting for its turn.
    await page.clock.runFor(500);
    await expect(page.locator('.xl-info-card')).toBeVisible();
    await expect(fact(page)).toHaveCount(0);
    await expect(page.locator('#xl-status-text')).toHaveText('Je antwoord is niet verstuurd. De vraag is gesloten.');
  } finally { await context.close(); }
});

test('a phone told to wait sends its answer by itself and does not offer a button that cannot help', async ({ academyOrigin, browser, request }) => {
  const live = await liveCourse(request, academyOrigin);
  await live.patch({ currentSlideIndex: live.index('myth_fact') });
  const { context, page, join } = await joinedPhone(browser, academyOrigin, live.code);
  try {
    // Everything the status line says, and whether it offers its button, is written down as it happens.
    await page.addInitScript(() => {
      window.statusLines = [];
      new MutationObserver(() => {
        const text = document.getElementById('xl-status-text');
        const retry = document.getElementById('xl-status-retry');
        const line = (text && text.textContent) + (retry && !retry.hidden ? ' [button]' : '');
        if (text && window.statusLines[window.statusLines.length - 1] !== line) window.statusLines.push(line);
      }).observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
    });
    await join();
    let asked = 0;
    await page.route('**/answer', route => (++asked === 1
      ? route.fulfill({ status: 429, headers: { 'Retry-After': '1' }, json: { error: 'Please wait a moment before trying again.' } })
      : route.continue()));
    await fact(page).click();
    await expect(page.locator('#xl-status-text')).toHaveText('Verstuurd · je kunt nog wijzigen', { timeout: 8000 });
    expect(asked).toBe(2);
    const said = await page.evaluate(() => window.statusLines.filter(Boolean));
    expect(said.slice(-2)).toEqual(['Versturen…', 'Verstuurd · je kunt nog wijzigen']);
    expect(said.filter(line => line.includes('[button]') || line.startsWith('Nog niet verstuurd'))).toEqual([]);
  } finally { await context.close(); }
});

test('an edit of the course during the presentation reaches the beamer and the phones, which stay on the same slide', async ({ academyPage: page, academyOrigin, browser, request }) => {
  test.setTimeout(120_000);
  const live = await liveCourse(request, academyOrigin);
  const slide = live.index('myth_fact');
  const shown = live.slides[slide - 1];
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(academyOrigin + '/expedities/' + live.expedition.id + '/presenteren');
  await live.patch({ currentSlideIndex: slide });
  const stage = page.locator('#xp-stage');
  const counter = page.locator('#xp-slide-counter');
  await expect(counter).toHaveText(slide + ' / ' + live.slides.length);
  const { context, page: phone, join } = await joinedPhone(browser, academyOrigin, live.code);
  try {
    await join();
    await expect(fact(phone)).toBeVisible();

    // A colleague adds a slide at the start and rewrites the statement on the slide that is shown.
    const editing = { ...AUTH, 'X-Elearning-Session': 'colleague-tab' };
    const turn = await (await request.post(academyOrigin + '/api/elearning/expeditions/' + live.expedition.id + '/lease', { headers: editing, data: { takeover: true } })).json();
    const course = (await (await request.get(academyOrigin + '/api/elearning/expeditions/' + live.expedition.id, { headers: AUTH })).json()).expedition;
    const added = { ...structuredClone(course.modules[0].steps[0]), id: 'stp_added', title: { nl: 'Een nieuw begin', de: '', en: '' }, blocks: [] };
    course.modules[0].steps.unshift(added);
    const statement = course.modules.flatMap(station => station.steps).find(step => step.id === shown.stepId).blocks.find(block => block.type === 'myth_fact');
    statement.data.statement = { ...statement.data.statement, nl: 'Pijn is altijd een teken van schade.' };
    const saved = await request.put(academyOrigin + '/api/elearning/expeditions/' + live.expedition.id, {
      headers: editing, data: { ...course, lease_token: turn.lease_token, base_revision: course.revision, editedLanguage: 'nl' },
    });
    expect(saved.ok(), await saved.text()).toBe(true);

    // Within the time the server takes to read the course again, the beamer follows its slide to the new number.
    await expect(counter).toHaveText((slide + 1) + ' / ' + (live.slides.length + 1), { timeout: 45_000 });
    await expect(stage).toContainText('Pijn is altijd een teken van schade.');
    await expect(phone.locator('.xl-question-card')).toContainText('Pijn is altijd een teken van schade.', { timeout: 15_000 });
    await fact(phone).click();
    await expect(phone.locator('#xl-status-text')).toHaveText('Verstuurd · je kunt nog wijzigen');
    await expect(page.locator('#xp-btn-results')).toContainText('1');
  } finally { await context.close(); }
});

// A colleague's edit of the course, saved with the editing turn of another tab.
async function editCourse(request, origin, id, change) {
  const editing = { ...AUTH, 'X-Elearning-Session': 'colleague-tab' };
  const turn = await (await request.post(origin + '/api/elearning/expeditions/' + id + '/lease', { headers: editing, data: { takeover: true } })).json();
  const course = (await (await request.get(origin + '/api/elearning/expeditions/' + id, { headers: AUTH })).json()).expedition;
  change(course.modules[0].steps);
  const saved = await request.put(origin + '/api/elearning/expeditions/' + id, {
    headers: editing, data: { ...course, lease_token: turn.lease_token, base_revision: course.revision, editedLanguage: 'nl' },
  });
  expect(saved.ok(), await saved.text()).toBe(true);
}

for (const [name, change, shift] of [
  ['adds a slide before it', steps => steps.unshift({ ...structuredClone(steps[0]), id: 'stp_added', title: { nl: 'Nieuw', de: '', en: '' }, blocks: [] }), 1],
  ['removes a slide before it', steps => steps.splice(1, 1), -1],
]) {
  test('two beamers keep the room on its slide when a colleague ' + name, async ({ academyPage: first, academyOrigin, browser, request }) => {
    test.setTimeout(120_000);
    const live = await liveCourse(request, academyOrigin);
    const slide = live.index('myth_fact');
    const shown = live.slides[slide - 1].stepId;
    await live.patch({ currentSlideIndex: slide });
    const other = await browser.newContext();
    const second = await other.newPage();
    await signIn(second, academyOrigin);
    try {
      for (const page of [first, second]) {
        await page.setViewportSize({ width: 1280, height: 800 });
        await page.goto(academyOrigin + '/expedities/' + live.expedition.id + '/presenteren');
        await expect(page.locator('#xp-slide-counter')).toHaveText(slide + ' / ' + live.slides.length);
      }
      // Each beamer fetches the new slides of its session once the server has read the edited course.
      const fetched = page => page.waitForResponse(response => response.url().includes('/presenter-state?slides=1') && response.ok(), { timeout: 60_000 });
      const both = Promise.all([fetched(first), fetched(second)]);
      await editCourse(request, academyOrigin, live.expedition.id, change);
      await both;
      const counter = (slide + shift) + ' / ' + (live.slides.length + shift);
      for (const page of [first, second]) {
        await expect(page.locator('#xp-slide-counter')).toHaveText(counter);
        await expect(page.locator('#xp-stage')).toContainText('Meer pijn betekent altijd meer schade');
      }
      const state = async () => (await (await request.get(academyOrigin + '/api/elearning/live-sessions/' + live.code + '/presenter-state', { headers: AUTH })).json()).session;
      expect(await state()).toMatchObject({ currentSlideIndex: slide + shift, currentStepId: shown });
      await second.keyboard.press('ArrowRight');
      await expect(second.locator('.xp-bar-row.is-correct')).toBeVisible();
      // The next slide is the one after it in the edited course, whichever beamer the presenter uses.
      await second.keyboard.press('ArrowRight');
      await expect(first.locator('#xp-slide-counter')).toHaveText((slide + shift + 1) + ' / ' + (live.slides.length + shift));
      expect((await state()).currentStepId).toBe(live.slides[slide].stepId);
    } finally { await other.close(); }
  });
}

test('a participant typing an answer keeps the keyboard when a colleague edits that question', async ({ academyOrigin, browser, request }) => {
  const live = await liveCourse(request, academyOrigin);
  const slide = live.index('wordcloud');
  const block = live.slides[slide - 1].blocks.find(item => item.type === 'wordcloud');
  await live.patch({ currentSlideIndex: slide });
  const { context, page, join } = await joinedPhone(browser, academyOrigin, live.code);
  try {
    await join();
    const field = page.locator('.xl-word-form input[type="text"]');
    await field.click();
    await page.keyboard.type('Vermoeid');
    // From the next question on, the server sends the question as the colleague rewrote it.
    await editedSlide(page, request, academyOrigin + '/api/elearning/public/live/' + live.code, blocks => {
      const edited = blocks.find(item => item.id === block.id);
      edited.data.question = { ...edited.data.question, nl: 'Welk woord past bij jouw week?' };
    });
    await expect(page.locator('.xl-question-card')).toContainText('Welk woord past bij jouw week?', { timeout: 10_000 });
    await expect(field).toBeFocused();
    await expect(field).toHaveValue('Vermoeid');
    await page.keyboard.type(' en blij');
    await expect(field).toHaveValue('Vermoeid en blij');
  } finally { await context.close(); }
});

test('a participant keeps the choice in focus when a colleague removes a choice above it', async ({ academyOrigin, browser, request }) => {
  const live = await liveCourse(request, academyOrigin);
  const slide = live.index('mcq');
  const block = live.slides[slide - 1].blocks.find(item => item.type === 'mcq');
  const [removed, kept] = block.data.options;
  await live.patch({ currentSlideIndex: slide });
  const { context, page, join } = await joinedPhone(browser, academyOrigin, live.code);
  try {
    await join();
    const option = id => page.locator('.xl-question-card .xl-choice-btn[data-option="' + id + '"]');
    await option(kept.id).focus();
    // The colleague takes the first choice away; the server sends the question without it from now on.
    await editedSlide(page, request, academyOrigin + '/api/elearning/public/live/' + live.code, blocks => {
      const edited = blocks.find(item => item.id === block.id);
      edited.data.options = edited.data.options.filter(item => item.id !== removed.id);
    });
    await expect(option(removed.id)).toHaveCount(0, { timeout: 10_000 });
    await expect(option(kept.id)).toBeFocused();
    const sent = page.waitForRequest(req => req.method() === 'POST' && req.url().endsWith('/answer'));
    await page.keyboard.press('Enter');
    expect((await sent).postDataJSON()).toMatchObject({ blockId: block.id, value: kept.id });
  } finally { await context.close(); }
});

for (const outcome of ['arrives', 'fails']) {
  test('a slide chosen while the beamer fetches the edited slides ' + (outcome === 'arrives' ? 'is the slide it shows' : 'and refused leaves the beamer where the room is'), async ({ academyPage: page, academyOrigin, request }) => {
    test.setTimeout(120_000);
    const live = await liveCourse(request, academyOrigin);
    const slide = live.index('myth_fact');
    const total = live.slides.length + 1;
    await live.patch({ currentSlideIndex: slide, resultsVisible: true, revealCorrect: true });
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(academyOrigin + '/expedities/' + live.expedition.id + '/presenteren');
    const counter = page.locator('#xp-slide-counter');
    await expect(counter).toHaveText(slide + ' / ' + live.slides.length);
    // The server answers the request for the new slides at once; the beamer gets that answer only after a click.
    let asked, release;
    const refetched = new Promise(resolve => { asked = resolve; });
    const held = new Promise(resolve => { release = resolve; });
    await page.route(/\/presenter-state\?slides=1$/, async route => {
      const response = await route.fetch();
      asked();
      await held;
      await route.fulfill({ response });
    });
    // The click reaches the server, or is refused, only after the new slides are on the beamer.
    let clicked, answer;
    const sent = new Promise(resolve => { clicked = resolve; });
    const replied = new Promise(resolve => { answer = resolve; });
    const roomUrl = academyOrigin + '/api/elearning/live-sessions/' + live.code;
    // Let the projector send its page layout independently of the delayed click.
    const navigation = req => req.method() === 'PATCH' && 'currentSlideIndex' in req.postDataJSON();
    await page.route(roomUrl, async route => {
      if (!navigation(route.request())) return route.fallback();
      const response = outcome === 'arrives' ? await route.fetch() : null;
      clicked();
      await replied;
      await (response ? route.fulfill({ response }) : route.fulfill({ status: 500, json: { error: 'Tijdelijk niet bereikbaar' } }));
    });
    await editCourse(request, academyOrigin, live.expedition.id, steps => steps.unshift({ ...structuredClone(steps[0]), id: 'stp_added', title: { nl: 'Nieuw', de: '', en: '' }, blocks: [] }));
    await refetched;
    await page.keyboard.press('ArrowRight');
    await sent;
    // Every number the counter shows from here on is written down, also one that is replaced at once.
    await page.evaluate(() => {
      window.counterLines = [];
      new MutationObserver(records => records.forEach(record => record.addedNodes.forEach(node => window.counterLines.push(node.textContent))))
        .observe(document.getElementById('xp-slide-counter'), { childList: true });
    });
    release();
    // Until the answer to the click arrives, the beamer shows the slide the click chose, at its new number.
    const chosen = (slide + 2) + ' / ' + total;
    await expect(counter).toHaveText(chosen);
    const navigationReply = page.waitForResponse(res => res.url() === roomUrl && navigation(res.request()));
    // Observe the first fresh read from the instant of the refusal. Waiting
    // until the counter has settled can miss that response on a fast network.
    const nextRead = outcome === 'fails' && page.waitForResponse(response => response.url() === roomUrl + '/presenter-state');
    answer();
    expect((await navigationReply).status()).toBe(outcome === 'arrives' ? 200 : 500);
    const server = async () => (await (await request.get(roomUrl + '/presenter-state', { headers: AUTH })).json()).session;
    if (outcome === 'arrives') {
      await expect.poll(async () => (await server()).slideParts?.slide).toBe(slide + 2);
      await expect(counter).toHaveText(chosen);
      expect([...new Set(await page.evaluate(() => window.counterLines))]).toEqual([chosen]);
      expect(await server()).toMatchObject({ currentSlideIndex: slide + 2, currentStepId: live.slides[slide].stepId });
      return;
    }
    // Refused: the beamer shows where the room still is, and its next question to the server gets a whole answer.
    expect(await server()).toMatchObject({ currentSlideIndex: slide + 1, currentStepId: live.slides[slide - 1].stepId });
    const room = (slide + 1) + ' / ' + total;
    await expect(counter).toHaveText(room);
    expect((await nextRead).status()).toBe(200);
    await expect(counter).toHaveText(room);
    const lines = await page.evaluate(() => window.counterLines);
    expect(lines.filter((line, index) => line !== lines[index - 1])).toEqual([chosen, room]);
  });
}
