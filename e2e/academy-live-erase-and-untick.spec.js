const { test, expect, signIn } = require('./helpers/academy-service');

const AUTH = { Authorization: 'Bearer academy-preview-token' };
const SHOTS = process.env.ACADEMY_SHOTS_DIR || '';

// The WIJ-teams starter as a course of its own that keeps the answers of the room.
async function collectingCourse(request, origin) {
  const { expedition: starter } = await (await request.get(origin + '/api/academy/starters/wij-teams-live', { headers: AUTH })).json();
  const { expedition } = await (await request.post(origin + '/api/elearning/expeditions', { headers: AUTH, data: starter })).json();
  const api = origin + '/api/elearning/expeditions/' + expedition.id;
  const shared = await request.post(api + '/sharing', { headers: AUTH, data: { action: 'update_public', enabled: true, collectResponses: true } });
  expect(shared.ok()).toBe(true);
  return { expedition, api };
}

async function runningSession(request, origin, api) {
  await expect.poll(async () => (await (await request.get(api + '/live-sessions', { headers: AUTH })).json()).session?.code ?? null).not.toBeNull();
  return (await (await request.get(api + '/live-sessions', { headers: AUTH })).json());
}

async function joinedPhone(browser, origin, code) {
  const context = await browser.newContext({ viewport: { width: 390, height: 664 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  const page = await context.newPage();
  await page.goto(origin + '/doe-mee/' + code);
  await page.getByRole('button', { name: 'Doe mee' }).click();
  return { context, page };
}

const slideOf = (slides, type, id) => slides.findIndex(slide => slide.blocks.some(block => block.type === type && (!id || block.id === id))) + 1;
const presenterState = async (request, origin, code) =>
  (await (await request.get(origin + '/api/elearning/live-sessions/' + code + '/presenter-state', { headers: AUTH })).json());

test('erasing a meeting during its presentation ends it on the beamer and the phones, and it stays gone', async ({ academyPage: beamer, academyOrigin, request, browser }) => {
  const { expedition, api } = await collectingCourse(request, academyOrigin);
  await beamer.setViewportSize({ width: 1280, height: 720 });
  await beamer.goto(academyOrigin + '/expedities/' + expedition.id + '/presenteren');
  const { session, slides } = await runningSession(request, academyOrigin, api);
  await request.patch(academyOrigin + '/api/elearning/live-sessions/' + session.code, { headers: AUTH, data: { currentSlideIndex: slideOf(slides, 'myth_fact') } });
  const { context, page: phone } = await joinedPhone(browser, academyOrigin, session.code);
  try {
    await phone.locator('.xl-question-card .xl-choice-btn').filter({ hasText: 'Feit' }).click();
    await expect(phone.locator('#xl-status-text')).toHaveText('Verstuurd · je kunt nog wijzigen');
    await expect(beamer.locator('#xp-btn-results')).toContainText('Toon resultaten (1)');

    // The author erases the rehearsal on the results page while the beamer still shows it.
    const report = await beamer.context().newPage();
    await signIn(report, academyOrigin);
    await report.goto(academyOrigin + '/expedities/' + expedition.id + '/resultaten');
    await report.locator('#ac-report-meetings').getByRole('button', { name: 'Verwijderen' }).click();
    const dialog = report.locator('#ac-erase-meeting');
    await expect(dialog).toContainText('Loopt de presentatie van deze bijeenkomst nog, dan stopt die.');
    if (SHOTS) await dialog.screenshot({ path: SHOTS + '/erase-dialog-nl.png' });
    await dialog.getByRole('checkbox').check();
    await dialog.locator('[type=submit]').click();
    await expect(dialog).toBeHidden();
    await expect(report.locator('#ac-report-meetings tbody tr')).toHaveCount(0);

    // The beamer and the phone show that it is over, and nothing the room sent stays.
    await expect(beamer.locator('.xp-ended')).toBeVisible({ timeout: 10_000 });
    await expect(phone.getByRole('heading', { name: 'Bedankt voor het meedoen!' })).toBeVisible({ timeout: 15_000 });
    await expect(phone.locator('.xl-question-card')).toHaveCount(0);
    if (SHOTS) {
      await beamer.screenshot({ path: SHOTS + '/beamer-after-erase-1280.png' });
      await phone.screenshot({ path: SHOTS + '/phone-after-erase-390.png' });
    }
    const state = await presenterState(request, academyOrigin, session.code);
    expect(state.session.status).toBe('ended');
    expect(state.answeredCount).toBe(0);
    await report.reload();
    await expect(report.locator('#ac-report-meetings tbody tr')).toHaveCount(0);
  } finally { await context.close(); }
});

test('unticking every choice on a phone takes its answer back, on the phone and on the beamer', async ({ academyOrigin, request, browser }) => {
  const { api } = await collectingCourse(request, academyOrigin);
  const { session, slides } = await (await request.post(api + '/live-sessions', { headers: AUTH, data: {} })).json();
  await request.patch(academyOrigin + '/api/elearning/live-sessions/' + session.code, { headers: AUTH, data: { currentSlideIndex: slideOf(slides, 'image_choice', 'blk_beeld') } });
  const { context, page: phone } = await joinedPhone(browser, academyOrigin, session.code);
  try {
    const choice = phone.locator('.xl-question-card .xl-choice-btn').first();
    await choice.click();
    await expect(phone.locator('#xl-status-text')).toHaveText('Verstuurd · je kunt nog wijzigen');
    await expect.poll(async () => (await presenterState(request, academyOrigin, session.code)).answeredCount).toBe(1);

    await choice.click();
    await expect(choice).toHaveAttribute('aria-checked', 'false');
    await expect(phone.locator('#xl-status-text')).toBeHidden();
    await expect.poll(async () => (await presenterState(request, academyOrigin, session.code)).answeredCount).toBe(0);
    if (SHOTS) await phone.screenshot({ path: SHOTS + '/phone-after-untick-390.png' });
    // Full answers to its next questions, as after a server restart, lack the choice: the phone does not send
    // the empty choice again as if the server had lost it.
    const pollUrl = academyOrigin + '/api/elearning/public/live/' + session.code;
    let full = 0;
    await phone.route(pollUrl, async route => {
      const response = await route.fetch({ headers: { ...route.request().headers(), 'if-none-match': '' } });
      await route.fulfill({ response, headers: { ...response.headers(), etag: '"volledig-' + (full + 1) + '"' } });
      full++;
    }, { times: 2 });
    let sent = 0;
    phone.on('request', req => { if (req.method() === 'POST' && req.url().endsWith('/answer')) sent++; });
    await expect.poll(() => full, { timeout: 20_000 }).toBeGreaterThanOrEqual(2);
    expect(sent).toBe(0);
    await expect(phone.locator('#xl-status-text')).toBeHidden();
    await expect(choice).toHaveAttribute('aria-checked', 'false');
  } finally { await context.close(); }
});

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aM1sAAAAASUVORK5CYII=', 'base64');

test('a picture that storage could not give yet appears once the learner page asks for it again', async ({ academyOrigin, request, page }) => {
  const { expedition: starter } = await (await request.get(academyOrigin + '/api/academy/starters/wij-teams-live', { headers: AUTH })).json();
  const picture = starter.modules.flatMap(module => module.steps).find(step => step.id === 'stp_2').blocks.find(block => block.type === 'image');
  const draft = { ...starter, title: 'Een plaatje', modules: [{ ...starter.modules[0], steps: [{ ...starter.modules[0].steps[0], blocks: [picture] }] }] };
  const { expedition } = await (await request.post(academyOrigin + '/api/elearning/expeditions', { headers: AUTH, data: draft })).json();
  const { share } = await (await request.post(academyOrigin + '/api/elearning/expeditions/' + expedition.id + '/sharing', {
    headers: AUTH, data: { action: 'update_public', enabled: true, collectResponses: false } })).json();
  // The learner gets the course with an uploaded picture, which storage is too slow to give the first two times.
  await page.route(url => url.pathname === '/start/' + share.token, async route => {
    const response = await route.fetch();
    const html = await response.text();
    const embedded = /(<script type="application\/json" id="academy-initial-course">)([\s\S]*?)(<\/script>)/;
    const [, open, json, close] = html.match(embedded);
    const course = JSON.parse(json);
    course.modules[0].steps[0].blocks[0].data.media = { kind: 'asset', assetId: 'ast_later' };
    await route.fulfill({ response, body: html.replace(embedded, () => open + JSON.stringify(course).replace(/</g, '\\u003c') + close) });
  });
  let asked = 0;
  await page.route(url => url.pathname.endsWith('/assets/ast_later'), route => {
    // The server answers a question without the file from what it knows of it, without storage.
    if (route.request().method() === 'HEAD') return route.fulfill({ headers: { 'Content-Type': 'image/png', 'Content-Length': String(PNG.length) } });
    return ++asked <= 2
      ? route.fulfill({ status: 503, headers: { 'Retry-After': '2' }, json: { error: 'Media storage is temporarily unavailable.' } })
      : route.fulfill({ contentType: 'image/png', body: PNG });
  });
  await page.goto(academyOrigin + '/start/' + share.token);
  await page.getByRole('button', { name: 'Start de bijeenkomst' }).click();
  const shown = page.locator('img[src*="/assets/ast_later"]');
  await expect.poll(() => shown.evaluate(img => img.complete && img.naturalWidth), { timeout: 15_000 }).toBe(1);
  expect(asked).toBe(3);
});

test('a picture that is gone is not asked for again on the learner page', async ({ academyOrigin, request, page }) => {
  const { expedition: starter } = await (await request.get(academyOrigin + '/api/academy/starters/wij-teams-live', { headers: AUTH })).json();
  const picture = starter.modules.flatMap(module => module.steps).find(step => step.id === 'stp_2').blocks.find(block => block.type === 'image');
  const draft = { ...starter, title: 'Een plaatje', modules: [{ ...starter.modules[0], steps: [{ ...starter.modules[0].steps[0], blocks: [picture] }] }] };
  const { expedition } = await (await request.post(academyOrigin + '/api/elearning/expeditions', { headers: AUTH, data: draft })).json();
  const { share } = await (await request.post(academyOrigin + '/api/elearning/expeditions/' + expedition.id + '/sharing', {
    headers: AUTH, data: { action: 'update_public', enabled: true, collectResponses: false } })).json();
  await page.route(url => url.pathname === '/start/' + share.token, async route => {
    const response = await route.fetch();
    const html = await response.text();
    const embedded = /(<script type="application\/json" id="academy-initial-course">)([\s\S]*?)(<\/script>)/;
    const [, open, json, close] = html.match(embedded);
    const course = JSON.parse(json);
    course.modules[0].steps[0].blocks[0].data.media = { kind: 'asset', assetId: 'ast_gone' };
    await route.fulfill({ response, body: html.replace(embedded, () => open + JSON.stringify(course).replace(/</g, '\\u003c') + close) });
  });
  const asked = { GET: 0, HEAD: 0 };
  await page.route(url => url.pathname.endsWith('/assets/ast_gone'), route => {
    asked[route.request().method()] += 1;
    return route.fulfill({ status: 404, json: { error: 'Asset not found.' } });
  });
  await page.clock.install();
  await page.goto(academyOrigin + '/start/' + share.token);
  await page.getByRole('button', { name: 'Start de bijeenkomst' }).click();
  await expect.poll(() => asked.HEAD).toBe(1);
  await page.clock.runFor(10_000);
  expect(asked).toEqual({ GET: 1, HEAD: 1 });
});

test('a picture that storage could not give yet appears in the editor once it asks for it again', async ({ academyPage: page, academyOrigin, request }) => {
  const { expedition: starter } = await (await request.get(academyOrigin + '/api/academy/starters/wij-teams-live', { headers: AUTH })).json();
  const picture = starter.modules.flatMap(module => module.steps).find(step => step.id === 'stp_2').blocks.find(block => block.type === 'image');
  const draft = { ...starter, title: 'Een plaatje', modules: [{ ...starter.modules[0], steps: [{ ...starter.modules[0].steps[0], blocks: [picture] }] }] };
  const { expedition } = await (await request.post(academyOrigin + '/api/elearning/expeditions', { headers: AUTH, data: draft })).json();
  const course = '/api/elearning/expeditions/' + expedition.id;
  // The editor gets the course with an uploaded picture, which storage is too slow to give the first two times.
  await page.route(url => url.pathname === course, async route => {
    if (route.request().method() !== 'GET') return route.continue();
    const response = await route.fetch();
    const body = await response.json();
    body.expedition.modules[0].steps[0].blocks[0].data.media = { kind: 'asset', assetId: 'ast_later' };
    return route.fulfill({ response, json: body });
  });
  let asked = 0;
  await page.route(url => url.pathname === course + '/assets/ast_later', route => {
    if (route.request().method() === 'HEAD') return route.fulfill({ headers: { 'Content-Type': 'image/png', 'Content-Length': String(PNG.length) } });
    return ++asked <= 2
      ? route.fulfill({ status: 503, headers: { 'Retry-After': '2' }, json: { error: 'Media storage is temporarily unavailable.' } })
      : route.fulfill({ contentType: 'image/png', body: PNG });
  });
  await page.goto(academyOrigin + '/expedities/' + expedition.id + '/bewerken');
  await page.getByText('Waar denk jij aan bij het woord pijn?', { exact: false }).first().click();
  await expect.poll(() => asked, { timeout: 15_000 }).toBe(3);
  await expect.poll(() => page.evaluate(() => Array.from(document.images).some(img => img.src.startsWith('blob:') && img.complete && img.naturalWidth === 1)), { timeout: 10_000 }).toBe(true);
  await expect(page.getByText('Kon media niet laden.')).toHaveCount(0);
});
