const { test, expect } = require('./helpers/academy-service');
const Model = require('../static/js/elearning-model');

const headers = { Authorization: 'Bearer academy-preview-token' };
const text = (nl, de = nl) => ({ nl, de });
const action = (id, nl, de) => ({ id, label: text(nl, de) });
const next = page => page.locator('.el-player-nav .xped-btn-primary').click();
const written = page => page.locator('.xp-mini-privacy input');
const byAction = (page, name) => page.getByRole('group', { name, exact: true });
const select = (page, name) => page.getByRole('checkbox', { name, exact: true }).click();

async function publish(request, origin, { collect = true, follow = true, summary = true } = {}) {
  const block = Model.createBlock('mini_plan');
  block.id = 'plan';
  block.settings.saveToSummary = summary;
  Object.assign(block.data, {
    title: text('Mijn eerste stap', 'Mein erster Schritt'),
    intro: text('Kies een kleine stap voor deze week.', 'Wählen Sie einen kleinen Schritt für diese Woche.'),
    planVersion: 2, maxSelect: 3, allowCustom: true, followUpEnabled: follow,
    suggestions: [action('walk', 'Wandelen', 'Spazieren gehen'), action('sleep', 'Beter slapen', 'Besser schlafen')],
    followUps: [
      action('when', 'Wanneer?', 'Wann?'), action('help', 'Wat helpt?', 'Was hilft?'),
      { ...action('route', 'Welke route?', 'Welcher Weg?'), actionId: 'walk' },
      { ...action('bedtime', 'Hoe laat naar bed?', 'Wann ins Bett?'), actionId: 'sleep' },
    ],
  });
  const result = await request.post(origin + '/api/elearning/expeditions', { headers, data: {
    title: 'Miniplan', defaultLanguage: 'nl', enabledLanguages: ['nl', 'de'], deliveryMode: 'hybrid',
    modules: [{ id: 'm', title: text('Bewegen'), steps: [{ id: 's', title: text('Voor deze week'), blocks: [block] }] }],
  } });
  expect(result.status(), await result.text()).toBe(201);
  const { id } = (await result.json()).expedition;
  const api = origin + '/api/elearning/expeditions/' + id;
  const sharing = await request.post(api + '/sharing', { headers, data: {
    action: 'update_public', enabled: true, collectResponses: collect,
  } });
  expect(sharing.ok()).toBe(true);
  const { share } = await sharing.json();
  return { api, id, url: origin + '/start/' + share.token, key: 'xped_el_progress_' + share.token + ':group:default' };
}

async function start(page, url, consent) {
  await page.goto(url);
  await page.locator('.xped-hero-cta-row button').click();
  if (consent) {
    const card = page.locator('.el-consent-card');
    await expect(card).toContainText('Voor je eigen tekst in Miniplan 2.0 kies je apart');
    await card.locator('input[value=' + consent + ']').check();
    await card.locator('[type=submit]').click();
  }
  await expect(page.locator('.xp-mini')).toBeVisible();
}

function submissions(page) {
  const answers = [];
  page.on('request', req => {
    if (req.method() !== 'POST' || !/\/(responses|answer)$/.test(req.url())) return;
    const body = req.postDataJSON();
    answers.push(body);
  });
  return answers;
}

async function report(request, course) {
  const response = await request.get(course.api + '/responses', { headers });
  expect(response.ok()).toBe(true);
  return (await response.json()).blockStats.plan;
}

async function add(page, text) {
  await page.locator('.xp-mini input[type="text"]').fill(text);
  await page.getByRole('button', { name: 'Toevoegen' }).click();
}

async function switchTo(page, language) {
  await page.locator('.xp-language').click();
  await page.locator('.xp-language-option[lang=' + language + ']').click();
  await expect(page.locator('html')).toHaveAttribute('lang', language);
}

async function personalCard(page, question, detail) {
  const picture = page.locator('.xs-card img[alt*="' + detail + '"]');
  await expect(picture).toHaveCount(1, { timeout: 12000 });
  const pair = question + '\n  • ' + detail;
  expect(await picture.getAttribute('alt')).toContain(pair);
  // Capture what would go to the clipboard without copying the synthetic writing to the host.
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: async text => { window.copiedPlan = text; } },
  }));
  await page.getByRole('button', { name: 'Meer opties' }).click();
  await page.getByRole('menuitem', { name: 'Kopieer als tekst' }).click();
  await expect.poll(() => page.evaluate(() => window.copiedPlan)).toContain(pair);
  await page.evaluate(() => { window.print = () => {}; });
  await page.getByRole('button', { name: 'Bewaar als PDF' }).click();
  const paper = page.locator('.xs-print-steps');
  await expect(paper.getByText(question, { exact: true })).toHaveCount(1);
  await expect(paper.getByText(detail, { exact: true })).toHaveCount(1);
}

test('self-paced plans stay private across reload, edits, and personal image, copy and print', async ({ page, academyOrigin, request }) => {
  const course = await publish(request, academyOrigin);
  const sent = submissions(page);
  await page.setViewportSize({ width: 375, height: 812 });
  await start(page, course.url, 'share');
  await select(page, 'Wandelen');
  await select(page, 'Beter slapen');
  await add(page, 'Mijn eigen idee');
  await expect(written(page)).not.toBeChecked();
  await page.locator('.xp-mini').screenshot({ path: test.info().outputPath('choices.png') });
  await next(page);
  const walk = byAction(page, 'Wandelen');
  const sleep = byAction(page, 'Beter slapen');
  await walk.getByLabel('Wanneer?').fill('Mijn ochtend');
  await walk.getByLabel('Welke route?').fill('Mijn park');
  await sleep.getByLabel('Wanneer?').fill('Mijn avond');
  await sleep.getByLabel('Hoe laat naar bed?').fill('Mijn tijd');
  await byAction(page, 'Mijn eigen idee').getByLabel('Wat helpt?').fill('Mijn hulp');
  await expect(walk.getByLabel('Hoe laat naar bed?')).toHaveCount(0);
  await expect(sleep.getByLabel('Welke route?')).toHaveCount(0);
  await expect(written(page)).not.toBeChecked();
  await expect.poll(() => sent.some(body => body.answers?.plan?.ids?.length === 2)).toBe(true);
  const saved = await page.evaluate(key => JSON.parse(localStorage.getItem(key)), course.key);
  expect(saved.sharedAnswers.plan).toEqual({ ids: ['walk', 'sleep'], custom: [], details: [], shareDetails: false });
  await switchTo(page, 'de');
  await expect(byAction(page, 'Besser schlafen').getByLabel('Wann?')).toHaveValue('Mijn avond');
  await expect(byAction(page, 'Spazieren gehen').getByLabel('Welcher Weg?')).toHaveValue('Mijn park');
  await expect(written(page)).not.toBeChecked();
  await switchTo(page, 'nl');
  await start(page, course.url);
  await expect(sleep.getByLabel('Hoe laat naar bed?')).toHaveValue('Mijn tijd');
  await expect(written(page)).not.toBeChecked();
  await page.locator('.el-player-nav .xped-btn-secondary').click();
  await select(page, 'Wandelen');
  await next(page);
  await expect(walk).toHaveCount(0);
  await expect(sleep.getByLabel('Wanneer?')).toHaveValue('Mijn avond');
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 780 });
    await page.locator('.xp-mini').screenshot({ path: test.info().outputPath('self-' + width + '.png') });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  await next(page);
  await personalCard(page, 'Hoe laat naar bed?', 'Mijn tijd');
  await expect(page.locator('.xs-print-steps')).toContainText('Mijn hulp');
  await expect(page.locator('.xs-print-steps')).not.toContainText('Mijn park');
  expect(JSON.stringify(sent)).not.toContain('Mijn ');
  await expect.poll(() => report(request, course)).toMatchObject({ count: 1, counts: { sleep: 1 }, sharedActions: [] });
});

test('returning to a replaced plan keeps private actions out of the original plan', async ({ page, academyOrigin, request }) => {
  const { api, url } = await publish(request, academyOrigin);
  const sent = submissions(page);
  await start(page, url, 'share');
  await add(page, 'Privé op mijn telefoon');
  const author = { ...headers, 'X-Elearning-Session': 'replace-plan' };
  const lease = await request.post(api + '/lease', { headers: author, data: { action: 'acquire' } });
  expect(lease.ok(), await lease.text()).toBe(true);
  const { expedition } = await (await request.get(api, { headers })).json();
  delete expedition.modules[0].steps[0].blocks[0].data.planVersion;
  const changed = await request.put(api, { headers: author, data: {
    ...expedition, lease_token: (await lease.json()).lease_token, base_revision: expedition.revision,
  } });
  expect(changed.ok(), await changed.text()).toBe(true);
  await page.reload();
  await page.locator('.xped-hero-cta-row button').click();
  await page.getByRole('button', { name: 'Wandelen', exact: true }).click();
  await expect.poll(() => sent.at(-1)?.answers?.plan?.ids).toEqual(['walk']);
  expect(JSON.stringify(sent)).not.toContain('Privé op mijn telefoon');
  await expect(page.getByText('Privé op mijn telefoon')).toHaveCount(0);
});

test('opt-in shares only chosen actions and matching answers, including a reindexed own action', async ({ page, academyOrigin, request }) => {
  const course = await publish(request, academyOrigin);
  const sent = submissions(page);
  await start(page, course.url, 'share');
  await select(page, 'Wandelen');
  await add(page, 'Eerste eigen stap');
  await add(page, 'Tweede eigen stap');
  await next(page);
  await byAction(page, 'Wandelen').getByLabel('Welke route?').fill('De brug');
  await byAction(page, 'Eerste eigen stap').getByLabel('Wanneer?').fill('Dinsdag');
  await byAction(page, 'Tweede eigen stap').getByLabel('Wanneer?').fill('Woensdag');
  await page.locator('.el-player-nav .xped-btn-secondary').click();
  await select(page, 'Eerste eigen stap');
  await next(page);
  await written(page).check();
  await expect.poll(() => sent.at(-1)?.answers?.plan).toEqual({
    ids: ['walk'], custom: ['Tweede eigen stap'], shareDetails: true,
    details: [
      { actionId: 'walk', questionId: 'route', text: 'De brug' },
      { actionId: 'own:0', questionId: 'when', text: 'Woensdag' },
    ],
  });
  expect(JSON.stringify(sent)).not.toContain('Dinsdag');
  await expect.poll(() => report(request, course)).toMatchObject({
    counts: { walk: 1 }, sharedActionCount: 2,
    sharedActions: [
      { actionId: 'walk', details: [{ questionId: 'route', text: 'De brug' }] },
      { actionId: 'own:0', custom: 'Tweede eigen stap', details: [{ questionId: 'when', text: 'Woensdag' }] },
    ],
  });
  await written(page).uncheck();
  await expect.poll(() => sent.at(-1)?.answers?.plan).toEqual({ ids: ['walk'], custom: [], details: [], shareDetails: false });
  await expect(byAction(page, 'Tweede eigen stap').getByLabel('Wanneer?')).toHaveValue('Woensdag');
  await expect.poll(() => report(request, course)).toMatchObject({ count: 1, counts: { walk: 1 }, sharedActions: [] });
});

test('collection and follow-ups can each be disabled without losing the choice screen', async ({ page, academyOrigin, request }) => {
  const sent = submissions(page);
  const course = await publish(request, academyOrigin, { collect: false, follow: false, summary: false });
  await start(page, course.url);
  await select(page, 'Wandelen');
  await add(page, 'Eigen tekst');
  await expect(written(page)).toHaveCount(0);
  await next(page);
  await expect(page.getByText('Je hebt deze xPEDitie afgerond.')).toBeVisible();
  expect(await page.locator('body').innerText()).not.toContain('Eigen tekst');
  expect(sent).toHaveLength(0);
});

test('a participant declining general sharing can still finish and keep their personal plan', async ({ page, academyOrigin, request }) => {
  const course = await publish(request, academyOrigin);
  const sent = submissions(page);
  await start(page, course.url, 'private');
  await select(page, 'Wandelen');
  await next(page);
  await byAction(page, 'Wandelen').getByLabel('Welke route?').fill('Naar mijn zus');
  await expect(written(page)).toHaveCount(0);
  await next(page);
  await expect(page.locator('.xs-card img[alt*="Naar mijn zus"]')).toHaveCount(1, { timeout: 12000 });
  expect(sent).toHaveLength(0);
});

test('withdrawing written consent before a failed self-paced save retries keeps the draft on this device', async ({ page, academyOrigin, request }) => {
  const course = await publish(request, academyOrigin);
  await start(page, course.url, 'share');
  let offline = true;
  await page.route('**/responses', route => offline
    ? route.fulfill({ status: 503, headers: { 'Retry-After': '60' }, json: {} }) : route.continue());
  await select(page, 'Wandelen');
  await add(page, 'Met mijn buur');
  await next(page);
  await byAction(page, 'Wandelen').getByLabel('Welke route?').fill('Naar de markt');
  const failed = page.waitForResponse(response => response.status() === 503
    && response.request().postDataJSON().answers?.plan?.shareDetails === true);
  await written(page).check();
  await failed;
  const retries = submissions(page);
  await written(page).uncheck();
  offline = false;
  await page.reload();
  await page.locator('.xped-hero-cta-row button').click();
  await expect(written(page)).not.toBeChecked();
  await expect(byAction(page, 'Wandelen').getByLabel('Welke route?')).toHaveValue('Naar de markt');
  await expect.poll(() => report(request, course)).toMatchObject({ count: 1, counts: { walk: 1 }, sharedActions: [] });
  expect(retries.length).toBeGreaterThan(0);
  expect(JSON.stringify(retries)).not.toMatch(/Naar de markt|Met mijn buur/);
});

test('a self-paced retry respects withdrawal in a different tab', async ({ page, academyOrigin, request }) => {
  const course = await publish(request, academyOrigin);
  await page.clock.install();
  await start(page, course.url, 'share');
  await select(page, 'Wandelen');
  await next(page);
  await byAction(page, 'Wandelen').getByLabel('Wanneer?').fill('Mijn tijd');
  await expect.poll(() => report(request, course)).toMatchObject({ count: 1 });
  await page.route('**/responses', route => route.fulfill({ status: 429, headers: { 'Retry-After': '8' }, json: {} }), { times: 1 });
  const limited = page.waitForResponse(response => response.status() === 429);
  await written(page).check();
  await limited;
  const second = await page.context().newPage();
  await start(second, course.url);
  await expect(written(second)).toBeChecked();
  const revoked = second.waitForResponse(response => response.url().endsWith('/responses') && response.ok()
    && response.request().postDataJSON().answers?.plan?.shareDetails === false);
  await written(second).uncheck();
  await revoked;
  const retried = submissions(page);
  await page.clock.fastForward(11000);
  await page.reload();
  await page.locator('.xped-hero-cta-row button').click();
  await expect(written(page)).not.toBeChecked();
  await expect(byAction(page, 'Wandelen').getByLabel('Wanneer?')).toHaveValue('Mijn tijd');
  expect(JSON.stringify(retried)).not.toContain('Mijn tijd');
  expect(await report(request, course)).toMatchObject({ counts: { walk: 1 }, sharedActionCount: 0 });
});

async function openRoom(request, origin, options) {
  const { api } = await publish(request, origin, options);
  const started = await request.post(api + '/live-sessions', { headers, data: {} });
  expect(started.ok(), await started.text()).toBe(true);
  const { session, slides } = await started.json();
  const url = origin + '/api/elearning/live-sessions/' + session.code;
  const patch = async data => {
    const response = await request.patch(url, { headers, data });
    expect(response.ok(), await response.text()).toBe(true);
  };
  await patch({ currentSlideIndex: 1 + slides.findIndex(slide => slide.blocks.some(block => block.id === 'plan')) });
  return {
    api, patch, code: session.code,
    async state() { return (await request.get(url + '/presenter-state', { headers })).json(); },
    async join(page) {
      await page.goto(origin + '/doe-mee/' + session.code);
      await expect(page.locator('.xl-privacy-line')).toContainText('Bij Miniplan 2.0 ziet de groep alleen');
      await page.locator('.xl-welcome-card .xl-cta-btn').click();
      await expect(page.locator('.xp-mini')).toBeVisible();
    },
  };
}

test('two live participants keep different private cards and the projector receives only totals, including after a retry', async ({ browser, academyOrigin, request }) => {
  test.setTimeout(60_000);
  const room = await openRoom(request, academyOrigin);
  const phones = await Promise.all([375, 390].map(width => browser.newContext({
    viewport: { width, height: 812 }, hasTouch: true, isMobile: true,
  })));
  try {
    const [mine, theirs] = await Promise.all(phones.map(context => context.newPage()));
    const myRequests = submissions(mine);
    const sharedRequests = submissions(theirs);
    await Promise.all([room.join(mine), room.join(theirs)]);
    let offline = true;
    await mine.route('**/answer', route => offline ? route.abort() : route.continue());
    for (const [page, custom, detail] of [[mine, 'Mijn eigen idee', 'Mijn park'], [theirs, 'Samen koken', 'De brug']]) {
      await select(page, 'Wandelen');
      await add(page, custom);
      await page.getByRole('button', { name: 'Volgende' }).click();
      await byAction(page, 'Wandelen').getByLabel('Welke route?').fill(detail);
      await byAction(page, custom).getByLabel('Wanneer?').fill('Na de lunch');
      await expect(written(page)).not.toBeChecked();
    }
    await mine.screenshot({ path: test.info().outputPath('live-questions.png'), fullPage: true });
    await written(theirs).check();
    await expect.poll(() => sharedRequests.at(-1)?.value?.details).toContainEqual({ actionId: 'walk', questionId: 'route', text: 'De brug' });
    await expect(mine.locator('#xl-status-retry')).toBeVisible();
    const local = await mine.evaluate(code => JSON.parse(localStorage.getItem('xped-live:' + code)), room.code);
    expect(local.unsent.plan.value).toEqual({ ids: ['walk'], custom: [], details: [], shareDetails: false });
    offline = false;
    await mine.reload();
    await expect(byAction(mine, 'Wandelen').getByLabel('Welke route?')).toHaveValue('Mijn park');
    await expect(written(mine)).not.toBeChecked();
    await mine.locator('#xl-status-retry').click();
    await expect.poll(async () => (await room.state()).aggregates.plan?.counts?.walk).toBe(2);
    await switchTo(mine, 'de');
    await expect(byAction(mine, 'Spazieren gehen').getByLabel('Welcher Weg?')).toHaveValue('Mijn park');
    await expect(written(mine)).not.toBeChecked();
    await expect(mine.locator('.xp-mini-privacy')).toContainText('Meine eigenen Texte');
    await switchTo(mine, 'nl');
    await switchTo(theirs, 'de');
    await expect(written(theirs)).toBeChecked();
    await switchTo(theirs, 'nl');
    await room.patch({ resultsVisible: true });
    const presented = await room.state();
    expect(presented.aggregates.plan).toEqual({ type: 'mini_plan', count: 2, counts: { walk: 2 } });
    expect(JSON.stringify(presented)).not.toMatch(/De brug|Samen koken|Mijn park|Mijn eigen idee|Na de lunch/);
    expect(JSON.stringify(myRequests)).not.toMatch(/Mijn park|Mijn eigen idee|Na de lunch/);
    await expect.poll(() => report(request, room)).toMatchObject({
      count: 2, counts: { walk: 2 }, sharedActionCount: 2,
      sharedActions: [
        { actionId: 'walk', details: [{ questionId: 'route', text: 'De brug' }] },
        { actionId: 'own:0', custom: 'Samen koken', details: [{ questionId: 'when', text: 'Na de lunch' }] },
      ],
    });
    await mine.getByRole('button', { name: 'Afronden' }).click();
    await expect(mine.locator('.xp-mini-item').first()).toContainText('Mijn park');
    await room.patch({ status: 'ended' });
    await personalCard(mine, 'Welke route?', 'Mijn park');
    await personalCard(theirs, 'Welke route?', 'De brug');
    await expect(mine.locator('.xs-print-steps')).not.toContainText('Samen koken');
    await expect(theirs.locator('.xs-print-steps')).not.toContainText('Mijn park');
  } finally { await Promise.all(phones.map(context => context.close())); }
});

test('withdrawing the last shared action leaves a private custom plan intact across a live lock and reload', async ({ page, academyOrigin, request }) => {
  const room = await openRoom(request, academyOrigin);
  const sent = submissions(page);
  await room.join(page);
  await add(page, 'Eigen actie');
  await written(page).check();
  await expect.poll(() => sent.at(-1)?.value?.custom).toEqual(['Eigen actie']);
  await expect(page.locator('#xl-status-text')).toContainText('Verstuurd');
  expect((await room.state()).aggregates.plan.count).toBe(0);
  await written(page).uncheck();
  await expect.poll(() => sent.at(-1)?.value).toEqual({ ids: [], custom: [], details: [], shareDetails: false });
  await expect(page.locator('#xl-status')).toBeHidden();
  await page.getByRole('button', { name: 'Volgende' }).click();
  const field = byAction(page, 'Eigen actie').getByLabel('Wanneer?');
  await field.fill('Deze ochtend');
  await room.patch({ votingLocked: true });
  await expect(field).toBeDisabled({ timeout: 8000 });
  await room.patch({ votingLocked: false });
  await expect(field).toBeEnabled({ timeout: 8000 });
  expect(sent).toHaveLength(2);
  await page.reload();
  await expect(field).toHaveValue('Deze ochtend');
  await expect(written(page)).not.toBeChecked();
  const report = await (await request.get(room.api + '/responses', { headers })).json();
  expect(JSON.stringify(report)).not.toMatch(/Eigen actie|Deze ochtend/);
});

test('withdrawing in another live tab cancels an earlier Retry-After and replaces the local draft', async ({ page, academyOrigin, request }) => {
  const room = await openRoom(request, academyOrigin);
  await page.clock.install();
  await room.join(page);
  await select(page, 'Wandelen');
  await page.getByRole('button', { name: 'Volgende' }).click();
  await byAction(page, 'Wandelen').getByLabel('Wanneer?').fill('Eerst delen');
  await expect.poll(() => report(request, room)).toMatchObject({ count: 1 });
  await page.route('**/answer', route => route.fulfill({ status: 429, headers: { 'Retry-After': '4' }, json: {} }), { times: 1 });
  const limited = page.waitForResponse(response => response.status() === 429);
  await written(page).check();
  await limited;
  const retried = submissions(page);
  const second = await page.context().newPage();
  await second.goto(page.url());
  await expect(written(second)).toBeChecked();
  const revoked = second.waitForResponse(response => response.url().endsWith('/answer') && response.ok());
  await written(second).uncheck();
  await revoked;
  await expect.poll(() => report(request, room)).toMatchObject({ counts: { walk: 1 }, sharedActionCount: 0 });
  await page.clock.fastForward(6000);
  await expect(written(page)).not.toBeChecked();
  await byAction(second, 'Wandelen').getByLabel('Wanneer?').fill('Nu privé');
  await expect(byAction(page, 'Wandelen').getByLabel('Wanneer?')).toHaveValue('Nu privé');
  // A non-plan save from the first tab must not resurrect its earlier checked state.
  await switchTo(page, 'de');
  await second.reload();
  await expect(written(second)).not.toBeChecked();
  await expect(second.locator('.xp-mini textarea').first()).toHaveValue('Nu privé');
  expect(retried).toHaveLength(0);
  expect(await report(request, room)).toMatchObject({ counts: { walk: 1 }, sharedActionCount: 0 });
});

for (const own of [false, true]) {
  test('an earlier in-flight opt-in cannot undo a later live withdrawal ' + (own ? 'of the last action' : 'of the details'), async ({ page, academyOrigin, request }) => {
    const room = await openRoom(request, academyOrigin);
    // Simulate a suspended tab that has not received its storage events yet.
    if (own) await page.addInitScript(() => window.addEventListener('storage', event => event.stopImmediatePropagation()));
    await room.join(page);
    if (own) await add(page, 'Privéstap');
    else await select(page, 'Wandelen');
    await page.getByRole('button', { name: 'Volgende' }).click();
    await page.locator('.xp-mini textarea').first().fill('Oude tekst');
    let release;
    const held = new Promise(resolve => { release = resolve; });
    await page.route('**/answer', async route => {
      if (route.request().postDataJSON().value.shareDetails) await held;
      await route.continue();
    });
    const sent = page.waitForRequest(req => req.url().endsWith('/answer') && req.postDataJSON().value.shareDetails);
    await written(page).check();
    await sent;
    const second = await page.context().newPage();
    await second.goto(page.url());
    await expect(written(second)).toBeChecked();
    const revoked = second.waitForResponse(response => response.url().endsWith('/answer') && response.ok());
    await written(second).uncheck();
    await revoked;
    if (own) await switchTo(page, 'de');
    const returned = page.waitForResponse(response => response.url().endsWith('/answer'));
    release();
    await returned;
    await expect(written(page)).not.toBeChecked();
    expect(await report(request, room)).toMatchObject({ count: own ? 0 : 1, sharedActionCount: 0 });
    const snapshot = await second.evaluate(code => JSON.parse(localStorage.getItem('xped-live:' + code)), room.code);
    expect(snapshot.unsent.plan).toBeUndefined();
    expect(snapshot.planDrafts.plan.shareDetails).toBe(false);
    const url = academyOrigin + '/api/elearning/public/live/' + room.code;
    const phone = await request.get(url, { headers: { 'X-Xped-Participant': snapshot.sid } });
    expect((await phone.json()).myAnswers.plan).toEqual(own ? undefined : { ids: ['walk'], custom: [], details: [], shareDetails: false });
    // Sharing again must still work when the participant explicitly chooses it.
    await written(second).check();
    await expect.poll(() => report(request, room)).toMatchObject({ count: 1, sharedActionCount: 1 });
  });
}

test('a live room without collection counts suggestions but never sends private writing', async ({ page, academyOrigin, request }) => {
  const room = await openRoom(request, academyOrigin, { collect: false });
  const sent = submissions(page);
  await room.join(page);
  await select(page, 'Wandelen');
  await add(page, 'Privé');
  await page.getByRole('button', { name: 'Volgende' }).click();
  await byAction(page, 'Wandelen').getByLabel('Welke route?').fill('Mijn route');
  await expect(written(page)).toHaveCount(0);
  await expect.poll(async () => (await room.state()).aggregates.plan?.counts?.walk).toBe(1);
  await page.reload();
  await expect(byAction(page, 'Wandelen').getByLabel('Welke route?')).toHaveValue('Mijn route');
  expect(JSON.stringify(sent)).not.toMatch(/Privé|Mijn route/);
});

test('editor previews use the same questions on a laptop and live phone without submitting simulated answers', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await publish(request, academyOrigin, { collect: false });
  const sent = submissions(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(academyOrigin + '/expedities/' + course.id + '/bewerken');
  await page.locator('.el-step-row').first().click();
  await page.getByRole('tab', { name: 'Voorbeeld', exact: true }).click();
  await page.getByRole('radio', { name: 'Zelf volgen' }).click();
  const laptop = page.locator('#el-preview-container');
  await select(laptop, 'Beter slapen');
  await next(laptop);
  await expect(byAction(laptop, 'Beter slapen').getByLabel('Hoe laat naar bed?')).toBeVisible();
  await expect(laptop.getByLabel('Welke route?')).toHaveCount(0);
  await laptop.locator('.el-player-nav .xped-btn-secondary').click();
  await expect(laptop.getByRole('checkbox', { name: 'Beter slapen' })).toBeChecked();
  await page.getByRole('radio', { name: 'Tijdens de presentatie' }).click();
  await page.locator('#el-pv-mobile').click();
  const phone = page.frameLocator('.ac-phone-device iframe');
  await phone.getByRole('button', { name: 'Doe mee' }).click();
  await select(phone, 'Wandelen');
  await phone.getByRole('button', { name: 'Volgende' }).click();
  await byAction(phone, 'Wandelen').getByLabel('Welke route?').fill('Mijn voorbeeldroute');
  await phone.getByRole('button', { name: 'Afronden' }).click();
  await expect(phone.locator('.xp-mini-item')).toContainText('Mijn voorbeeldroute');
  await page.locator('.ac-phone-device').screenshot({ path: test.info().outputPath('preview.png') });
  expect(sent).toHaveLength(0);
  expect((await report(request, course)).count).toBe(0);
});
