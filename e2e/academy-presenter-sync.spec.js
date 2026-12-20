const { test, expect, signIn } = require('./helpers/academy-service');

const AUTH = { Authorization: 'Bearer academy-preview-token' };
const text = nl => ({ nl, de: '', en: '' });
const codeOf = async page => (await page.locator('.xp-lobby .xp-qr-code-big').innerText()).replace(/\s/g, '');

// The server has applied the request. Only its reply to this screen is still in flight.
async function holdReply(page, url, matches = () => true) {
  let release, started;
  const pending = new Promise(resolve => { release = resolve; });
  const ready = new Promise(resolve => { started = resolve; });
  await page.route(url, async route => {
    if (!matches(route.request())) return route.continue();
    const response = await route.fetch();
    started();
    await pending;
    await route.fulfill({ response });
  });
  return { ready, release };
}

async function meeting(page, origin, request, firstQuestion) {
  const { expedition: course } = await (await request.get(origin + '/api/academy/starters/wij-teams-live', { headers: AUTH })).json();
  const all = course.modules.flatMap(module => module.steps);
  const steps = ['stp_3', 'stp_9'].map(id => all.find(step => step.id === id));
  if (firstQuestion) steps.unshift(firstQuestion);
  course.modules = [{ ...course.modules[0], steps }];
  const { expedition } = await (await request.post(origin + '/api/elearning/expeditions', { headers: AUTH, data: course })).json();
  const url = origin + '/expedities/' + expedition.id;
  await page.goto(url + '/presenteren');
  await expect(page.locator('.xp-lobby .xp-qr-code-big')).toBeVisible();
  const code = await codeOf(page);
  const open = async (path, context = page.context()) => {
    const other = await context.newPage();
    await signIn(other, origin);
    await other.goto(url + path);
    if (path === '/presentator') await expect(other.locator('#xpn-next')).toBeVisible();
    else await expect(other.locator('#xp-stage-shell')).toBeVisible();
    return other;
  };
  return {
    api: origin + '/api/elearning/expeditions/' + expedition.id,
    live: origin + '/api/elearning/live-sessions/' + code,
    phone: origin + '/api/elearning/public/live/' + code,
    open, code,
  };
}

test('a remote presenter can advance without revealing the previous question on the next one', async ({ academyPage: page, academyOrigin, request, browser }) => {
  const { open, live, phone } = await meeting(page, academyOrigin, request);
  const device = await browser.newContext({ viewport: { width: 375, height: 667 }, hasTouch: true });
  const pending = await holdReply(page, live, req => req.postDataJSON().currentSlideIndex === 1);
  try {
    const remote = await open('/presentator', device);
    await page.keyboard.press('PageDown');
    await pending.ready;
    await page.keyboard.press('r');
    await page.keyboard.press('a');
    await expect(remote.locator('#xpn-results')).toBeVisible();
    await remote.locator('#xpn-next').tap();
    await expect(remote.locator('#xpn-now .xp-bar-row.is-correct')).toBeVisible();
    await remote.locator('#xpn-next').tap();
    const state = async () => (await request.get(phone + '?sid=lrn_remote_test')).json();
    await expect.poll(async () => (await state()).slideIndex).toBe(2);
    pending.release();
    await expect(page.locator('#xp-slide-counter')).toHaveText('2 / 2');
    expect(await state()).toMatchObject({ slideIndex: 2, resultsVisible: false, revealCorrect: false, votingLocked: false });
    await expect(page.locator('#xp-btn-lock')).toHaveAttribute('aria-pressed', 'false');
  } finally {
    pending.release();
    await device.close();
  }
});

test('a duplicate Next from the notes window cannot skip a manually started reveal', async ({ academyPage: page, academyOrigin, request }) => {
  const { open, phone } = await meeting(page, academyOrigin, request);
  const notes = await open('/presentator');
  await expect(notes.locator('#xpn-qr')).toBeVisible();
  await page.keyboard.press('PageDown');
  await page.locator('#xp-btn-results').click();
  await expect(notes.locator('#xpn-results')).toHaveAttribute('aria-pressed', 'true');
  // Both presses leave this window before the projector can send the new state back.
  await notes.locator('#xpn-next').evaluate(button => { button.click(); button.click(); });
  await expect(page.locator('.xp-bar-row.is-correct')).toBeVisible();
  const room = async () => (await request.get(phone + '?sid=lrn_dupe_01')).json();
  await expect.poll(room).toMatchObject({ slideIndex: 1, resultsVisible: true, votingLocked: true });
  // Hiding the results after a reveal leaves the votes closed and the answer already discussed.
  await page.locator('#xp-btn-results').click();
  await expect.poll(room).toMatchObject({ slideIndex: 1, resultsVisible: false, votingLocked: true });
  await page.keyboard.press('ArrowRight');
  await expect.poll(room).toMatchObject({ slideIndex: 2, resultsVisible: false, votingLocked: false });
});

test('an older reply cannot reopen a graded question on a remote control', async ({ academyPage: page, academyOrigin, request, browser }) => {
  const { open, live, phone } = await meeting(page, academyOrigin, request);
  await Promise.all([page.waitForResponse(live), page.keyboard.press('PageDown')]);
  const sessionId = 'lrn_older_vote';
  await request.get(phone + '?sid=' + sessionId);
  const result = await request.post(phone + '/answer', { data: { sessionId, blockId: 'blk_3_1', value: 'myth' } });
  expect(result.ok()).toBe(true);
  const device = await browser.newContext({ viewport: { width: 375, height: 812 } });
  try {
    const remote = await open('/presentator', device);
    await expect(remote.locator('#xpn-results')).toContainText('(1)');
    const showingVotes = req => req.postDataJSON().resultsVisible && !req.postDataJSON().revealCorrect;
    const held = await holdReply(remote, live, showingVotes);
    try {
      await remote.keyboard.press('ArrowRight');
      await held.ready;
      // The next poll confirms the totals first. The presenter can already show the answer.
      await expect(remote.locator('#xpn-results')).toHaveAttribute('aria-pressed', 'true');
      await remote.keyboard.press('ArrowRight');
      const lock = remote.locator('#xpn-lock');
      await expect(lock).toHaveAttribute('aria-pressed', 'true');
      const late = remote.waitForResponse(response => response.url() === live && showingVotes(response.request()));
      held.release();
      await (await late).finished();
      await expect(lock).toHaveAttribute('aria-pressed', 'true');
      await expect(remote.locator('#xpn-now .xp-bar-row.is-correct')).toBeVisible();
    } finally { held.release(); }
  } finally { await device.close(); }
});

for (const action of ['reveal', 'lock', 'reveal after advancing']) {
  test('slow slide change keeps the ' + action + ' on the intended question', async ({ academyPage: page, academyOrigin, request }) => {
    const { live, phone } = await meeting(page, academyOrigin, request);
    let release, started;
    const pending = new Promise(resolve => { release = resolve; });
    const first = new Promise(resolve => { started = resolve; });
    await page.route(live, async route => {
      if (route.request().postDataJSON().currentSlideIndex === 1) {
        started();
        await pending;
      }
      await route.continue();
    });
    const later = action === 'reveal after advancing';
    try {
      await page.keyboard.press('PageDown');
      await first;
      if (later) await page.keyboard.press('End');
      for (const key of action === 'lock' ? ['l'] : ['r', 'a']) await page.keyboard.press(key);
      if (!later) await page.keyboard.press('End');
      await expect(page.locator('#xp-slide-counter')).toHaveText('2 / 2');
    } finally { release(); }

    // Check what phones receive after the server has processed the commands.
    const state = async () => (await request.get(phone + '?sid=lrn_queue_test')).json();
    await expect.poll(async () => (await state()).slideIndex).toBe(2);
    if (later) await expect.poll(async () => (await state()).revealCorrect).toBe(true);
    expect(await state()).toMatchObject({ resultsVisible: later, revealCorrect: later, votingLocked: later });
    await expect(page.locator('#xp-btn-lock')).toHaveAttribute('aria-pressed', String(later));
  });
}

test('the notes window can put away the QR code and a restart leaves only the new code', async ({ academyPage: page, academyOrigin, request }) => {
  const { open, code } = await meeting(page, academyOrigin, request);
  const notes = await open('/presentator');
  const qr = page.locator('#xp-qr-dialog');
  await notes.locator('#xpn-next').click();
  await notes.locator('#xpn-qr').click();
  await expect(qr).toBeVisible();
  await notes.locator('#xpn-qr').click();
  await expect(qr).toBeHidden();
  await notes.locator('#xpn-qr').click();
  await expect(qr).toBeVisible();
  await notes.locator('#xpn-end').click();
  await notes.locator('#xpn-end-confirm').click();
  await expect(page.locator('.xp-ended')).toBeVisible();
  await expect(qr).toBeHidden();
  await expect(qr.locator('svg, .xp-qr-code-big')).toHaveCount(0);
  await notes.locator('#xpn-restart').click();
  await expect(page.locator('.xp-lobby')).toBeVisible();
  const next = await codeOf(page);
  expect(next).not.toBe(code);
  await expect(page.locator('.xp-qr-code-big')).toHaveCount(1);
  const phone = await page.context().newPage();
  await phone.goto(academyOrigin + '/doe-mee/' + next);
  await phone.locator('.xl-welcome-card .xl-cta-btn').click();
  await expect(phone.locator('.xl-wait-card')).toBeVisible();
});

test('the closing card clears the speaker notes and ignores the notes shortcut', async ({ academyPage: page, academyOrigin, request }) => {
  await meeting(page, academyOrigin, request);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('n');
  const drawer = page.locator('#xp-notes-drawer');
  await expect(drawer).toBeVisible();
  await expect(page.locator('#xp-notes-body')).not.toBeEmpty();
  await page.locator('#xp-btn-end').click();
  await page.locator('#xp-end-confirm').click();
  await expect(page.locator('.xp-ended')).toBeVisible();
  await expect(page.locator('#xp-end-dialog')).toBeHidden();
  await page.keyboard.press('n');
  await expect(drawer).toBeHidden();
  await expect(page.locator('#xp-notes-body')).toBeEmpty();
});

test('an earlier closing screen cannot take commands for a new session in a second tab', async ({ academyPage: old, academyOrigin, request }) => {
  const { open, code, api } = await meeting(old, academyOrigin, request);
  await old.locator('#xp-btn-end').click();
  await old.locator('#xp-end-confirm').click();
  await expect.poll(async () => (await (await request.get(api + '/live-sessions', { headers: AUTH })).json()).session).toBeNull();
  const current = await open('/presenteren');
  const next = await codeOf(current);
  expect(next).not.toBe(code);
  const notes = await open('/presentator');
  await expect(notes.locator('#xpn-now .xp-qr-code-big')).toHaveText(next.slice(0, 3) + ' ' + next.slice(3));
  await notes.locator('#xpn-next').click();
  await expect(current.locator('#xp-slide-counter')).toHaveText('1 / 2');
  await notes.locator('#xpn-qr').click();
  await expect(current.locator('#xp-qr-dialog')).toBeVisible();
  await expect(old.locator('#xp-qr-dialog')).toBeHidden();
  await expect(old.locator('.xp-ended')).toBeVisible();
});

async function editLobby(request, api) {
  const headers = { ...AUTH, 'X-Elearning-Session': 'colleague-tab' };
  const turn = await (await request.post(api + '/lease', { headers, data: { takeover: true } })).json();
  const { expedition } = await (await request.get(api, { headers })).json();
  expedition.startPage.title = text('Laatste versie');
  expedition.startPage.scanToJoin = text('Pak je camera');
  const saved = await request.put(api, {
    headers, data: { ...expedition, lease_token: turn.lease_token, base_revision: expedition.revision, editedLanguage: 'nl' },
  });
  expect(saved.ok()).toBe(true);
}

test('edits to the waiting screen reach the projector, the open QR dialog and the notes preview', async ({ academyPage: page, academyOrigin, request }) => {
  const { open, api } = await meeting(page, academyOrigin, request);
  const notes = await open('/presentator');
  await page.keyboard.press('q');
  await expect(page.locator('#xp-qr-dialog')).toBeVisible();
  await editLobby(request, api);
  await notes.locator('#xpn-timer-toggle').click();
  for (const view of [notes.locator('#xpn-now'), page.locator('#xp-stage')]) {
    await expect(view.locator('.xp-lobby-title')).toHaveText('Laatste versie');
    await expect(view.locator('.xp-qr-heading')).toHaveText('Pak je camera');
  }
  await expect(page.locator('#xp-qr-dialog-title')).toHaveText('Pak je camera');
});

test('a late slide refresh in notes cannot take control away from the next session', async ({ academyPage: old, academyOrigin, request }) => {
  const { open, api, live, code } = await meeting(old, academyOrigin, request);
  const notes = await open('/presentator');
  const url = live + '/presenter-state?slides=1';
  const pending = await holdReply(notes, url);
  try {
    await editLobby(request, api);
    await notes.locator('#xpn-timer-toggle').click();
    await pending.ready;
    await old.locator('#xp-btn-end').click();
    await old.locator('#xp-end-confirm').click();
    await expect.poll(async () => (await (await request.get(api + '/live-sessions', { headers: AUTH })).json()).session).toBeNull();
    const current = await open('/presenteren');
    const next = await codeOf(current);
    expect(next).not.toBe(code);
    const qr = notes.locator('#xpn-now .xp-qr-code-big');
    const label = next.slice(0, 3) + ' ' + next.slice(3);
    await expect(qr).toHaveText(label);
    const delivered = notes.waitForResponse(url);
    pending.release();
    await (await delivered).finished();
    await notes.locator('#xpn-next').click();
    await expect(current.locator('#xp-slide-counter')).toHaveText('1 / 2');
    await expect(old.locator('.xp-ended')).toBeVisible();
  } finally { pending.release(); }
});

for (const action of ['hides the answer', 'hides results', 'changes slide', 'ends the session', 'receives an edited answer', 'moderates during a slide refresh']) {
  test('the projector clears the enlarged answer when a second screen ' + action, async ({ academyPage: page, academyOrigin, request }) => {
    const { phone, open, live, api } = await meeting(page, academyOrigin, request, {
      id: 'stp_open', title: text('Wat neem je mee?'),
      blocks: [{ id: 'blk_open', type: 'reflection', data: { prompt: text('Wat neem je mee?') } }],
    });
    const second = await open('/presenteren');
    await page.keyboard.press('PageDown');
    await expect(second.locator('#xp-slide-counter')).toHaveText('1 / 3');
    const sid = 'lrn_read_card';
    const send = async value => {
      const result = await request.post(phone + '/answer', { data: { sessionId: sid, blockId: 'blk_open', value } });
      expect(result.ok()).toBe(true);
    };
    await request.get(phone + '?sid=' + sid);
    const answer = 'Ik neem mee dat kleine stappen mij verder helpen. '.repeat(7).trim();
    await send(answer);
    await page.keyboard.press('r');
    await page.locator('.xp-read-card').click();
    const dialog = page.locator('#xp-card-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('#xp-card-dialog-text')).toHaveText(answer);
    const card = second.locator('.xp-answer-card');
    await expect(card).toContainText(answer);
    if (action === 'moderates during a slide refresh') {
      const url = live + '/presenter-state?slides=1';
      const pending = await holdReply(page, url);
      try {
        await editLobby(request, api);
        await second.locator('#xp-btn-lock').click();
        await pending.ready;
        await card.locator('.xp-hide-card').click();
        await expect(dialog).toBeHidden({ timeout: 8000 });
        await expect(page.locator('#xp-stage')).not.toContainText(answer);
        await second.locator('#xp-btn-end').click();
        await second.locator('#xp-end-confirm').click();
        await expect(page.locator('.xp-ended')).toBeVisible();
        const delivered = page.waitForResponse(url);
        pending.release();
        await (await delivered).finished();
        await expect(page.locator('.xp-ended')).toBeVisible();
      } finally { pending.release(); }
    }
    if (action === 'hides the answer') await card.locator('.xp-hide-card').click();
    if (action === 'hides results') await second.locator('#xp-btn-results').click();
    if (action === 'changes slide') await second.keyboard.press('ArrowRight');
    if (action === 'ends the session') {
      await second.locator('#xp-btn-end').click();
      await second.locator('#xp-end-confirm').click();
    }
    if (action === 'receives an edited answer') await send('Nieuwe versie');
    await expect(dialog).toBeHidden({ timeout: 8000 });
    await expect(dialog.locator('#xp-card-dialog-text')).toBeEmpty();
    await expect(page.locator('#xp-stage')).not.toContainText(answer);
  });
}
