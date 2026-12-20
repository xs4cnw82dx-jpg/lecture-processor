const { test, expect, signIn } = require('./helpers/academy-service');

const AUTH = { Authorization: 'Bearer academy-preview-token' };

async function presentation(request, origin, groups = []) {
  const { expedition: starter } = await (await request.get(origin + '/api/academy/starters/wij-teams-live', { headers: AUTH })).json();
  const { expedition } = await (await request.post(origin + '/api/elearning/expeditions', { headers: AUTH, data: starter })).json();
  const api = origin + '/api/elearning/expeditions/' + expedition.id;
  if (groups.length) await request.post(api + '/sharing', { headers: AUTH, data: { action: 'update_public', enabled: true, collectResponses: true, groups } });
  return { expedition, api, total: starter.modules.flatMap(module => module.steps).length };
}
const seconds = text => text.split(':').reduce((sum, part) => sum * 60 + Number(part), 0);

for (const width of [375, 1280]) for (const scheme of ['light', 'dark']) {
  test('the waiting notes screen identifies the course and returns to it at ' + width + ' in ' + scheme, async ({ academyPage: page, academyOrigin, request }, testInfo) => {
    const de = scheme === 'dark';
    await page.emulateMedia({ colorScheme: scheme });
    await page.setViewportSize({ width, height: 820 });
    await page.context().addCookies([{ name: 'xped-language', value: de ? 'de' : 'nl', url: academyOrigin }]);
    const title = 'Pijn begrijpen · Een ochtend over bewegen en herstel';
    const course = await request.post(academyOrigin + '/api/elearning/expeditions', { headers: AUTH, data: { title, deliveryMode: 'presentation' } });
    const url = academyOrigin + '/expedities/' + (await course.json()).expedition.id;
    await page.goto(url + '/presentator');
    const wait = page.getByRole('main', { name: de ? 'Sprechernotizen' : 'Spreeknotities' });
    await expect(wait.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(wait.getByText(title, { exact: true })).toBeVisible();
    await expect(wait.getByRole('status')).toContainText(de ? 'Warten auf die Präsentation' : 'Wachten op de presentatie');
    const back = wait.getByRole('link', { name: de ? 'Zurück zur Expedition' : 'Terug naar expeditie', exact: true });
    await expect(back).toHaveAttribute('href', new URL(url).pathname);
    await back.focus();
    await expect(back).toBeFocused();
    expect(await wait.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await testInfo.attach('presenter-notes-waiting', { body: await page.screenshot(), contentType: 'image/png' });
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(url);
  });
}

test('waiting notes keep course context private and remove it when access ends', async ({ academyPage: page, academyOrigin, request }) => {
  const { expedition } = await presentation(request, academyOrigin);
  const url = academyOrigin + '/expedities/' + expedition.id;
  const queries = [];
  let release;
  const hold = new Promise(resolve => { release = resolve; });
  let allowed = true;
  await page.route('**/live-sessions*', async route => {
    const first = !queries.length;
    queries.push(new URL(route.request().url()).searchParams.get('context'));
    if (first) await hold;
    if (!allowed) return route.fulfill({ status: 403, json: { error: 'Forbidden' } });
    await route.continue();
  });
  await page.clock.install();
  await page.goto(url + '/presentator');
  await expect.poll(() => queries.length).toBe(1);
  const waiting = page.locator('#xpn-wait');
  await expect(waiting.getByText(expedition.title, { exact: true })).toHaveCount(0);
  release();
  await expect(waiting.getByText(expedition.title, { exact: true })).toBeVisible();
  await page.clock.runFor(19000);
  await expect.poll(() => queries).toEqual(['1', null]);
  await expect(waiting.getByText(expedition.title, { exact: true })).toBeVisible();
  allowed = false;
  await page.clock.runFor(19000);
  await expect(waiting.getByRole('link', { name: 'Inloggen', exact: true })).toBeVisible();
  await expect(waiting.getByText(expedition.title, { exact: true })).toHaveCount(0);
  await expect(waiting.getByRole('link', { name: 'Naar de expedities' })).toHaveAttribute('href', '/expedities');
});

test('the presenter screen shows now and next, steers the beamer and keeps its clock after a reload', async ({ academyPage: beamer, academyOrigin, request }) => {
  const { expedition, total } = await presentation(request, academyOrigin);
  const notes = await beamer.context().newPage();
  await signIn(notes, academyOrigin);
  await notes.setViewportSize({ width: 1512, height: 860 });
  await notes.goto(academyOrigin + '/expedities/' + expedition.id + '/presentator');
  await expect(notes.getByText('Start de presentatie op het grote scherm.')).toBeVisible();
  await notes.getByRole('link', { name: 'Terug naar expeditie', exact: true }).focus();

  await beamer.goto(academyOrigin + '/expedities/' + expedition.id + '/presenteren');
  await expect(notes.getByRole('heading', { name: 'Presentatorscherm' })).toBeVisible({ timeout: 8000 });
  await expect(notes.getByRole('heading', { name: 'Presentatorscherm' })).toBeFocused();
  await expect(notes.locator('#xpn-now .xp-lobby-title')).toBeVisible();
  await expect(notes.locator('#xpn-timer')).toHaveText('00:00');
  await expect(notes.getByRole('button', { name: 'Start' })).toBeVisible();

  await notes.getByRole('button', { name: 'Volgende dia' }).click();
  await expect(beamer.locator('#xp-slide-counter')).toHaveText('1 / ' + total);
  await expect(notes.locator('#xpn-slide-number')).toHaveText('Dia 1 van ' + total);
  const upcoming = await notes.locator('#xpn-next-title').textContent();
  await expect(notes.locator('#xpn-upcoming .xp-slide')).toHaveCount(1);
  await beamer.locator('#xp-btn-next').click();
  await expect(notes.locator('#xpn-slide-title')).toHaveText(upcoming);

  // The clock started with the first slide, also for a screen that opens later.
  await expect.poll(async () => seconds(await notes.locator('#xpn-timer').textContent())).toBeGreaterThan(2);
  const before = seconds(await notes.locator('#xpn-timer').textContent());
  await notes.reload();
  await expect.poll(async () => seconds(await notes.locator('#xpn-timer').textContent())).toBeGreaterThanOrEqual(before);
  await notes.getByRole('button', { name: 'Pauze' }).click();
  await expect(notes.getByRole('button', { name: 'Start' })).toBeVisible();
  const paused = await notes.locator('#xpn-timer').textContent();
  await notes.reload();
  await expect(notes.getByRole('button', { name: 'Start' })).toBeVisible();
  await expect(notes.locator('#xpn-timer')).toHaveText(paused);
  await notes.close();
});

test('a phone is the remote control without a beamer in the same browser', async ({ academyPage: page, academyOrigin, request }) => {
  const { expedition, api, total } = await presentation(request, academyOrigin);
  const { session, slides } = await (await request.post(api + '/live-sessions', { headers: AUTH, data: {} })).json();
  const now = async () => (await (await request.get(api + '/live-sessions', { headers: AUTH })).json()).session;
  await page.setViewportSize({ width: 390, height: 664 });
  await page.goto(academyOrigin + '/expedities/' + expedition.id + '/presentator');
  await page.getByRole('button', { name: 'Volgende dia' }).click();
  await expect(page.locator('#xpn-slide-number')).toHaveText('Dia 1 van ' + total);
  expect((await now()).currentSlideIndex).toBe(1);
  await page.getByRole('button', { name: 'Toon resultaten' }).click();
  await expect(page.getByRole('button', { name: 'Verberg resultaten' })).toHaveAttribute('aria-pressed', 'true');
  expect((await now()).resultsVisible).toBe(true);

  // Nobody has joined yet, so nobody can be picked for the balance.
  const balance = slides.findIndex(slide => slide.blocks.some(block => block.type === 'balance_scale')) + 1;
  await request.patch(academyOrigin + '/api/elearning/live-sessions/' + session.code, { headers: AUTH, data: { currentSlideIndex: balance } });
  await expect(page.getByRole('button', { name: 'Eén deelnemer' })).toBeDisabled({ timeout: 6000 });
  await request.get(academyOrigin + '/api/elearning/public/live/' + session.code + '?sid=lrn_remote_01');
  await expect(page.getByRole('button', { name: 'Eén deelnemer' })).toBeEnabled({ timeout: 6000 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  for (const name of ['Volgende dia', 'Vorige dia', 'Pauze']) {
    expect((await page.getByRole('button', { name }).boundingBox()).height).toBeGreaterThanOrEqual(44);
  }
});

test('the group of a meeting is chosen on the start screen', async ({ academyPage: page, academyOrigin, request }) => {
  const { expedition, api } = await presentation(request, academyOrigin, [{ name: 'Beijum' }, { name: 'Selwerd' }]);
  await page.setViewportSize({ width: 1440, height: 860 });
  await page.goto(academyOrigin + '/expedities/' + expedition.id + '/presenteren');
  await page.locator('#xp-group-choice .app-select-button').click();
  await page.getByRole('option', { name: 'Selwerd' }).click();
  await expect(page.locator('#xp-group-choice .app-select-button')).toHaveText('Selwerd');
  await expect.poll(async () => (await (await request.get(api + '/live-sessions', { headers: AUTH })).json()).session.cohort).toBe('selwerd');
  await page.locator('#xp-btn-next').click();
  await expect(page.locator('#xp-group-choice')).toBeHidden();
});

test('a presenter adds a group on the start screen, and the results open on that meeting', async ({ academyPage: page, academyOrigin, request }) => {
  const { expedition, api } = await presentation(request, academyOrigin, [{ name: 'Beijum' }]);
  await page.setViewportSize({ width: 1440, height: 860 });
  await page.goto(academyOrigin + '/expedities/' + expedition.id + '/presenteren');
  await page.locator('#xp-group-select-button').click();
  await page.getByRole('option', { name: 'Nieuwe groep…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Nieuwe groep' });
  await dialog.getByLabel('Naam van de groep').fill('Oosterpark');
  await dialog.getByRole('button', { name: 'Toevoegen' }).click();
  await expect(page.locator('#xp-group-select-button')).toHaveText('Oosterpark');
  const read = async () => (await request.get(api + '/live-sessions', { headers: AUTH })).json();
  await expect.poll(async () => (await read()).session.cohort).toBe('oosterpark');
  const running = await read();
  expect([running.session.cohort, running.expedition.groups.map(group => group.name)]).toEqual(['oosterpark', ['Beijum', 'Oosterpark']]);

  // One answer, the end of the session, and then the button to the results.
  const index = running.slides.findIndex(slide => slide.blocks.some(block => block.type === 'myth_fact'));
  const live = academyOrigin + '/api/elearning/public/live/' + running.session.code;
  await request.patch(academyOrigin + '/api/elearning/live-sessions/' + running.session.code, { headers: AUTH, data: { currentSlideIndex: index + 1 } });
  const { collectionVersion } = await (await request.get(live + '?sid=lrn_results_01')).json();
  const sent = await request.post(live + '/answer', { data: { sessionId: 'lrn_results_01', blockId: running.slides[index].blocks.find(block => block.type === 'myth_fact').id, value: 'myth', consent: true, collectionVersion } });
  expect((await sent.json()).stored).toBe(true);
  await page.locator('#xp-btn-end').click();
  await page.locator('#xp-end-confirm').click();
  await page.getByRole('link', { name: 'Naar resultaten' }).click();
  await expect(page.locator('#el-resp-kpis')).toContainText('100%');
  await expect(page.locator('#ac-report-meetings tbody tr')).toHaveCount(1);
  // The same meeting under the name that older links used, and from the button in the table.
  for (const query of ['?cohort=' + running.session.meeting, '?meeting=' + running.session.meeting]) {
    await page.goto(academyOrigin + '/expedities/' + expedition.id + '/resultaten' + query);
    await expect(page.locator('#el-resp-kpis')).toContainText('100%');
    await expect(page.getByText('Invalid time value')).toHaveCount(0);
  }
  await page.goto(academyOrigin + '/expedities/' + expedition.id + '/resultaten');
  await page.locator('#ac-report-meetings').getByRole('button', { name: /Bekijk/ }).click();
  await expect(page.getByRole('tab', { name: 'Vragen' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#el-response-report')).toContainText('Meer pijn betekent altijd');
});

test('after the end both screens offer the next session and the results, and the next one starts from the presenter screen', async ({ academyPage: beamer, academyOrigin, request }) => {
  const { expedition, api } = await presentation(request, academyOrigin, [{ name: 'Beijum' }]);
  const notes = await beamer.context().newPage();
  await signIn(notes, academyOrigin);
  await notes.setViewportSize({ width: 1512, height: 860 });
  await notes.goto(academyOrigin + '/expedities/' + expedition.id + '/presentator');
  await beamer.setViewportSize({ width: 1440, height: 900 });
  await beamer.goto(academyOrigin + '/expedities/' + expedition.id + '/presenteren');
  await expect(notes.getByRole('heading', { name: 'Presentatorscherm' })).toBeVisible({ timeout: 8000 });
  const { session } = await (await request.get(api + '/live-sessions', { headers: AUTH })).json();
  await notes.getByRole('button', { name: 'Volgende dia' }).click();
  await expect(beamer.locator('#xp-slide-counter')).toHaveText(/^1 \//);

  await beamer.locator('#xp-btn-end').click();
  await beamer.locator('#xp-end-confirm').click();
  const ended = notes.getByRole('region', { name: 'Sessie afgerond' });
  await expect(ended).toBeVisible();
  // Notes, clock and slide buttons belong to the session that is over.
  for (const id of ['#xpn-notes', '#xpn-timer', '#xpn-next-title', '#xpn-prev', '#xpn-next', '#xpn-target']) await expect(notes.locator(id)).toBeHidden();
  const results = '/expedities/' + expedition.id + '/resultaten?meeting=' + session.meeting;
  await expect(ended.getByRole('link', { name: 'Naar resultaten' })).toHaveAttribute('href', results);
  await expect(beamer.getByRole('link', { name: 'Naar resultaten' })).toHaveAttribute('href', results);
  await expect(ended.getByRole('button', { name: 'Nieuwe sessie starten' })).toBeFocused();

  await ended.getByRole('button', { name: 'Nieuwe sessie starten' }).click();
  // The beamer in this browser starts the next session, and this screen follows it.
  await expect(beamer.locator('.xp-qr-code-big')).toBeVisible();
  const next = (await beamer.locator('.xp-qr-code-big').textContent()).replace(/\s+/g, '');
  expect(next).not.toBe(session.code);
  await expect(notes.locator('#xpn-slide-number')).toHaveText('Wachtscherm');
  await expect(ended).toBeHidden();
  expect((await (await request.get(api + '/live-sessions', { headers: AUTH })).json()).session.code).toBe(next);
});

test('a presenter screen without a session asks the server rarely, and nothing after the end', async ({ academyPage: page, academyOrigin, request }) => {
  const { expedition, api } = await presentation(request, academyOrigin);
  const asked = { running: 0, state: 0 };
  page.on('request', sent => {
    const path = new URL(sent.url()).pathname;
    if (path.endsWith('/live-sessions') && sent.method() === 'GET') asked.running += 1;
    if (path.endsWith('/presenter-state')) asked.state += 1;
  });
  // One more trip to the server: a question asked before it has arrived by then.
  const settle = () => page.evaluate(() => fetch('/healthz').then(response => response.status));
  await page.clock.install();
  await page.goto(academyOrigin + '/expedities/' + expedition.id + '/presentator');
  await expect(page.getByText('Start de presentatie op het grote scherm.')).toBeVisible();
  await expect.poll(() => asked.running).toBe(1);
  await page.clock.runFor(14_000);
  await settle();
  expect(asked.running).toBe(1);
  await page.clock.runFor(5000);
  await expect.poll(() => asked.running).toBe(2);

  const { session } = await (await request.post(api + '/live-sessions', { headers: AUTH, data: {} })).json();
  await page.clock.runFor(19_000);
  await expect(page.getByRole('heading', { name: 'Presentatorscherm' })).toBeVisible();
  await request.patch(academyOrigin + '/api/elearning/live-sessions/' + session.code, { headers: AUTH, data: { status: 'ended' } });
  await page.clock.runFor(2500);
  await expect(page.getByRole('region', { name: 'Sessie afgerond' })).toBeVisible();
  await settle();
  const before = { ...asked };
  await page.clock.runFor(120_000);
  await settle();
  expect(asked).toEqual(before);
});

test('a next session that does not start gives the button back with a notice', async ({ academyPage: beamer, academyOrigin, request }) => {
  const { expedition } = await presentation(request, academyOrigin);
  const notes = await beamer.context().newPage();
  await signIn(notes, academyOrigin);
  await notes.clock.install();
  await notes.goto(academyOrigin + '/expedities/' + expedition.id + '/presentator');
  await beamer.setViewportSize({ width: 1440, height: 900 });
  await beamer.goto(academyOrigin + '/expedities/' + expedition.id + '/presenteren');
  await expect(notes.getByRole('heading', { name: 'Presentatorscherm' })).toBeVisible({ timeout: 8000 });
  await beamer.locator('#xp-btn-end').click();
  await beamer.locator('#xp-end-confirm').click();
  const ended = notes.getByRole('region', { name: 'Sessie afgerond' });
  await expect(ended).toBeVisible();
  // Keep the first request in flight until the remote's pending state has been observed.
  let releaseFirst;
  const firstResponse = new Promise(resolve => { releaseFirst = resolve; });
  let starts = 0;
  await beamer.route('**/live-sessions', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    starts += 1;
    if (starts > 1) return route.continue();
    await firstResponse;
    return route.fulfill({ status: 502, contentType: 'text/html', body: '<html><body>Bad gateway</body></html>' });
  });
  const restart = ended.getByRole('button', { name: 'Nieuwe sessie starten' });
  try {
    await restart.click();
    await expect.poll(() => starts).toBe(1);
    await expect(restart).toBeDisabled();
    await notes.keyboard.press('Enter');
  } finally { releaseFirst(); }
  await expect(beamer.getByRole('alert')).toContainText('De presentatie kon niet starten.');
  await notes.clock.runFor(10_000);
  await expect(ended.getByRole('alert')).toContainText('De presentatie kon niet starten.');
  await expect(restart).toBeEnabled();
  await restart.click();
  await expect(ended).toBeHidden();
  expect(starts).toBe(2);
});

test('the presenter screen counts the answers, ends the session behind the same question, and has a wide Volgende on a phone', async ({ academyPage: page, academyOrigin, request }) => {
  const { expedition, api } = await presentation(request, academyOrigin);
  const { session, slides } = await (await request.post(api + '/live-sessions', { headers: AUTH, data: {} })).json();
  const live = academyOrigin + '/api/elearning/public/live/' + session.code;
  const question = slides.findIndex(slide => slide.stepId === 'stp_9') + 1;
  await request.patch(academyOrigin + '/api/elearning/live-sessions/' + session.code, { headers: AUTH, data: { currentSlideIndex: question } });
  for (const sid of ['lrn_count_01', 'lrn_count_02']) {
    await request.get(live + '?sid=' + sid);
    await request.post(live + '/answer', { data: { sessionId: sid, blockId: 'blk_9_1', value: 'opt_9_a' } });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(academyOrigin + '/expedities/' + expedition.id + '/presentator');
  // The same words and count as the beamer's button.
  await expect(page.locator('#xpn-results')).toHaveText('Toon resultaten (2)', { timeout: 8000 });
  await expect(page.locator('#xpn-counts')).toHaveText('2 deelnemers · 2 antwoorden');
  const forward = page.getByRole('button', { name: 'Volgende', exact: true });
  await expect(forward).toHaveAccessibleDescription('Toon resultaten');
  const next = await forward.boundingBox();
  const back = await page.getByRole('button', { name: 'Vorige dia' }).boundingBox();
  expect(next.width).toBeGreaterThan(back.width * 1.5);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await forward.click();
  await expect(page.locator('#xpn-results')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#xpn-lock')).toHaveAttribute('aria-pressed', 'false');
  await expect(forward).toHaveAccessibleDescription('Toon juiste antwoord');
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#xpn-lock')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#xpn-now .xp-bar-row.is-correct')).toBeVisible();
  await page.keyboard.press('PageDown');
  await expect(page.locator('#xpn-slide-number')).toHaveText('Dia ' + (question + 1) + ' van ' + slides.length);

  // Ending asks first; "Nog niet" keeps the session running.
  const end = page.getByRole('button', { name: 'Sessie afronden' });
  expect((await end.boundingBox()).height).toBeGreaterThanOrEqual(44);
  await end.click();
  const dialog = page.getByRole('dialog', { name: 'Sessie afronden?' });
  await dialog.getByRole('button', { name: 'Nog niet' }).click();
  await expect(dialog).toBeHidden();
  expect((await (await request.get(api + '/live-sessions', { headers: AUTH })).json()).session.status).toBe('active');
  await end.click();
  await dialog.getByRole('button', { name: 'Sessie afronden' }).click();
  await expect(page.getByRole('heading', { name: 'Sessie afgerond' })).toBeVisible({ timeout: 8000 });
  await expect.poll(async () => (await (await request.get(academyOrigin + '/api/elearning/live-sessions/' + session.code + '/presenter-state', { headers: AUTH })).json()).session.status).toBe('ended');
});

test('a remote presenter can show a picture answer without votes and cancel the final confirmation locally', async ({ academyPage: page, academyOrigin, request }) => {
  const { expedition, api } = await presentation(request, academyOrigin);
  const { session, slides } = await (await request.post(api + '/live-sessions', { headers: AUTH, data: {} })).json();
  const url = academyOrigin + '/api/elearning/live-sessions/' + session.code;
  await request.patch(url, { headers: AUTH, data: { currentSlideIndex: slides.length } });
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(academyOrigin + '/expedities/' + expedition.id + '/presentator');
  const next = page.locator('#xpn-next');
  await expect(next).toHaveAccessibleDescription('Toon juiste antwoord');
  await next.click();
  await expect(page.locator('#xpn-now .xped-picture-card.is-correct')).toHaveAttribute('data-option', 'opt_allebei');
  await expect(next).toHaveAttribute('aria-haspopup', 'dialog');
  const dialog = page.getByRole('dialog', { name: 'Sessie afronden?' });
  for (const colorScheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme });
    await page.keyboard.press('Space');
    await expect(dialog.getByRole('button', { name: 'Nog niet' })).toBeFocused();
    await page.screenshot({ path: test.info().outputPath('remote-finish-' + colorScheme + '.png'), animations: 'disabled' });
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  }
  expect((await (await request.get(url + '/presenter-state', { headers: AUTH })).json()).session)
    .toMatchObject({ status: 'active', currentSlideIndex: slides.length, revealCorrect: true });
});

test('speaker notes on the presenter screen are parts with their lead in bold', async ({ academyPage: page, academyOrigin, request }) => {
  const { expedition, api } = await presentation(request, academyOrigin);
  const { session, slides } = await (await request.post(api + '/live-sessions', { headers: AUTH, data: {} })).json();
  await request.patch(academyOrigin + '/api/elearning/live-sessions/' + session.code, { headers: AUTH, data: { currentSlideIndex: slides.findIndex(slide => slide.stepId === 'stp_9') + 1 } });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(academyOrigin + '/expedities/' + expedition.id + '/presentator');
  const notes = page.locator('#xpn-notes');
  await expect(notes.locator('.xp-note-lead').first()).toHaveText('DOEL:', { timeout: 8000 });
  expect(await notes.locator('.xp-note').count()).toBeGreaterThan(2);
  const look = await notes.locator('.xp-note-lead').first().evaluate(node => ({ weight: Number(getComputedStyle(node).fontWeight), size: getComputedStyle(node).fontSize, text: getComputedStyle(node.parentElement).fontSize }));
  // Bold, in the size of the notes.
  expect(look.weight).toBeGreaterThanOrEqual(700);
  expect(look.size).toBe(look.text);
});
