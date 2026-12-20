const { test, expect, signIn } = require('./helpers/academy-service');

const headers = { Authorization: 'Bearer academy-preview-token' };
const text = (nl, de) => ({ nl, de });

async function createCourse(request, origin, { incomplete = false } = {}) {
  const created = await request.post(origin + '/api/elearning/expeditions', { headers, data: {
    title: 'Rust', defaultLanguage: 'nl', enabledLanguages: ['nl', 'de'], deliveryMode: 'hybrid',
    startPage: { title: text('Mijn week', 'Meine Woche'), subtitle: text('Kies een stap', 'Schritt wählen') },
    modules: [{ id: 'm', title: text('Bewegen', 'Bewegung'), steps: [{
      id: 'step_one', title: text('Starten', 'Anfangen'), presenterNotes: { nl: 'Eigen notitie' },
      blocks: [{ id: 'plan', type: 'mini_plan', settings: { saveToSummary: true },
        data: { title: text('Wat doe je?', 'Was machen Sie?'), maxSelect: 1, allowCustom: false,
          suggestions: [{ id: 'walk', label: text('Wandelen', 'Spazieren gehen') },
            { id: 'rest', label: text('Rusten', incomplete ? '' : 'Ausruhen') }] } }],
    }, {
      id: 'step_two', title: text('Tot slot', 'Zum Schluss'),
      blocks: [{ id: 'reflect', type: 'reflection', data: { prompt: text('Wat helpt?', 'Was hilft?') } }],
    }] }],
  } });
  expect(created.status(), await created.text()).toBe(201);
  const { expedition } = await created.json();
  const api = origin + '/api/elearning/expeditions/' + expedition.id;
  const sharing = await request.post(api + '/sharing', { headers, data: {
    action: 'update_public', enabled: true, collectResponses: true, allowStepComments: true,
    groups: [{ name: 'Fysio Noord', slug: 'noord' }],
  } });
  expect(sharing.ok(), await sharing.text()).toBe(true);
  const { share } = await sharing.json();
  return { api, overview: origin + '/expedities/' + expedition.id, start: origin + '/start/' + share.token + '?cohort=noord' };
}

async function choose(page, language) {
  await page.locator('.xp-language').click();
  const picker = page.locator('.xp-language-picker');
  await expect(picker).toBeVisible();
  await expect(picker.getByRole('button', { pressed: true })).toBeFocused();
  await page.screenshot({ path: test.info().outputPath('switch-to-' + language + '.png'), animations: 'disabled' });
  await picker.getByRole('button', { name: language === 'nl' ? 'Nederlands' : 'Deutsch' }).click();
  await expect(picker).toBeHidden();
  await expect(page.locator('html')).toHaveAttribute('lang', language);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}

test('one untranslated choice keeps a live launch Dutch without a language prompt', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await createCourse(request, academyOrigin, { incomplete: true });
  await page.goto(course.overview);
  await page.locator('#xc-present').click();
  await expect(page.locator('.xp-lobby-title')).toHaveText('Mijn week');
  const code = (await page.locator('.xp-lobby .xp-qr-code-big').innerText()).replace(/\s/g, '');
  await page.goto(academyOrigin + '/doe-mee/' + code);
  await expect(page.getByRole('button', { name: 'Doe mee' })).toBeVisible();
  await expect(page.locator('.xp-language')).toBeHidden();
});

const roomText = {
  nl: { lang: 'nl', locale: 'nl-NL', label: 'Nederlands', title: 'Mijn week', join: 'Doe mee', plan: 'Wat doe je?', walk: 'Wandelen', reflect: 'Wat helpt?' },
  de: { lang: 'de', locale: 'de-DE', label: 'Deutsch', title: 'Meine Woche', join: 'Mitmachen', plan: 'Was machen Sie?', walk: 'Spazieren gehen', reflect: 'Was hilft?' },
};

for (const roomLanguage of ['nl', 'de']) {
  test('bilingual ' + roomLanguage + ' launch, resumed screens and independent phones with translated cards', async ({
    academyPage: beamer, academyOrigin, request, browser,
  }) => {
    const original = roomText[roomLanguage];
    const chosen = roomText[roomLanguage === 'nl' ? 'de' : 'nl'];
    const course = await createCourse(request, academyOrigin);
    await beamer.goto(course.overview);
    await beamer.locator('#xc-present').click();
    const dialog = beamer.getByRole('dialog');
    await expect(dialog.getByRole('radio', { name: 'Nederlands' })).toBeChecked();
    await dialog.getByRole('radio', { name: original.label }).check();
    await expect(dialog.getByRole('radio', { name: chosen.label })).not.toBeChecked();
    await beamer.screenshot({ path: test.info().outputPath('presentation.png'), animations: 'disabled' });
    await dialog.getByRole('button', { name: 'Presenteren' }).click();
    await expect(beamer.locator('.xp-lobby-title')).toHaveText(original.title);
    const roomCode = beamer.locator('.xp-lobby .xp-qr-code-big');
    const code = (await roomCode.innerText()).replace(/\s/g, '');
    const room = academyOrigin + '/api/elearning/live-sessions/' + code;
    await beamer.reload();
    await expect(beamer.locator('.xp-lobby-title')).toHaveText(original.title);
    expect((await roomCode.innerText()).replace(/\s/g, '')).toEqual(code);
    const notes = await beamer.context().newPage();
    await signIn(notes, academyOrigin);
    await notes.goto(course.overview + '/presentator');
    await expect(notes.locator('#xpn-now .xp-lobby-title')).toHaveText(original.title);
    await beamer.locator('#xp-btn-next').click();
    await expect(notes.locator('#xpn-now')).toContainText(original.plan);
    const phones = await Promise.all([chosen, original].map(({ locale }) =>
      browser.newContext({ locale, viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true })));
    try {
      const [phone, second] = await Promise.all(phones.map(context => context.newPage()));
      const votes = [];
      phone.on('request', req => { if (req.method() === 'POST' && req.url().endsWith('/answer')) votes.push(req.postDataJSON()); });
      await Promise.all([phone, second].map(async target => {
        await target.goto(academyOrigin + '/doe-mee/' + code);
        await target.getByRole('button', { name: original.join }).click();
        await expect(target.getByRole('heading', { name: original.plan })).toBeVisible();
      }));
      await phone.getByText(original.walk, { exact: true }).click();
      await choose(phone, chosen.lang);
      await expect.poll(() => votes.map(vote => vote.language)).toEqual([original.lang]);
      await expect(phone.getByRole('heading', { name: chosen.plan })).toBeVisible();
      await expect(phone.locator('#xl-privacy-link')).toHaveAttribute('href', '/doe-mee/' + code + '/privacy?lang=' + chosen.lang);
      await phone.reload();
      await expect(phone.getByRole('heading', { name: chosen.plan })).toBeVisible();
      await expect(second.getByRole('heading', { name: original.plan })).toBeVisible();
      await expect(beamer.locator('#xp-stage')).toContainText(original.plan);
      await expect(beamer.locator('#xp-btn-results')).toContainText('(1)', { timeout: 8000 });
      await beamer.locator('#xp-btn-next').click();
      await expect(beamer.locator('[data-option="walk"] .xp-bar-val')).toHaveText('1');
      await beamer.locator('#xp-btn-next').click();
      await expect(phone.getByRole('heading', { name: chosen.reflect })).toBeVisible({ timeout: 8000 });
      await expect(second.getByRole('heading', { name: original.reflect })).toBeVisible({ timeout: 8000 });
      const presented = await (await request.get(room + '/presenter-state', { headers })).json();
      expect(presented.session.language).toBe(original.lang);
      expect(presented.participantCount).toBe(2);
      expect(votes).toHaveLength(1);
      expect((await request.patch(room, { headers, data: { status: 'ended' } })).ok()).toBe(true);
      await expect(phone.locator('.xs-card img[alt*="' + chosen.walk + '"]')).toHaveCount(1, { timeout: 10000 });
      await choose(phone, original.lang);
      await expect(phone.locator('.xs-card img[alt*="' + original.walk + '"]')).toHaveCount(1);
      // A previous choice belongs to the old room, not the next one on this phone.
      const fresh = await request.post(course.api + '/live-sessions', { headers, data: { forceNew: true, initialLanguage: chosen.lang } });
      const { session } = await fresh.json();
      expect(session.code).not.toBe(code);
      await phone.goto(academyOrigin + '/doe-mee/' + session.code);
      await expect(phone.getByRole('button', { name: chosen.join })).toBeVisible();
    } finally { await Promise.all(phones.map(context => context.close())); }
  });
}

test('a step accepted just before a reload still appears on the translated live card', async ({ page, academyOrigin, request }) => {
  const course = await createCourse(request, academyOrigin);
  const started = await request.post(course.api + '/live-sessions', { headers, data: { initialLanguage: 'de' } });
  const { session } = await started.json();
  const room = academyOrigin + '/api/elearning/live-sessions/' + session.code;
  await request.patch(room, { headers, data: { currentSlideIndex: 1 } });
  await page.goto(academyOrigin + '/doe-mee/' + session.code);
  await page.getByRole('button', { name: 'Mitmachen' }).click();
  // The room counts the vote, but the phone reloads before it sees the reply.
  let release, accepted;
  const held = new Promise(resolve => { release = resolve; });
  const recorded = new Promise(resolve => { accepted = resolve; });
  await page.route('**/answer', async route => {
    const response = await route.fetch();
    accepted(response.ok());
    await held;
    await route.fulfill({ response });
  }, { times: 1 });
  try {
    await page.getByText('Spazieren gehen', { exact: true }).click();
    await choose(page, 'nl');
    expect(await recorded).toBe(true);
    await page.reload();
  } finally { release(); }
  await expect(page.getByRole('checkbox', { name: 'Wandelen' })).toBeChecked();
  await expect(page.locator('#xl-status-retry')).toBeHidden();
  await request.patch(room, { headers, data: { status: 'ended' } });
  await expect(page.locator('.xs-card img[alt*="Wandelen"]')).toHaveCount(1, { timeout: 10000 });
  await choose(page, 'de');
  await expect(page.locator('.xs-card img[alt*="Spazieren gehen"]')).toHaveCount(1);
});

test('a bilingual self-paced participant stays on the same step, with the same private draft and group URL', async ({
  page, request, academyOrigin,
}) => {
  const course = await createCourse(request, academyOrigin);
  const sent = [];
  page.on('request', req => { if (req.method() === 'POST' && req.url().endsWith('/responses')) sent.push(req.url()); });
  await page.setViewportSize({ width: 320, height: 750 });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto(course.start + '&lang=nl');
  await page.locator('.xped-hero-cta-row button').click();
  await page.locator('.el-consent-card input[value=private]').check();
  await page.locator('.el-consent-card [type=submit]').click();
  await page.getByText('Wandelen', { exact: true }).click();
  await page.locator('.el-player-nav .xped-btn-primary').click();
  const field = page.locator('main textarea').first();
  await field.fill('Steun vragen');
  await choose(page, 'de');
  await expect(page).toHaveURL(course.start + '&lang=de');
  await expect(page.getByText('Was hilft?')).toBeVisible();
  await expect(field).toHaveValue('Steun vragen');
  await expect(page.locator('.academy-player-footer a')).toHaveAttribute('href', /lang=de/);
  await page.setViewportSize({ width: 1120, height: 820 });
  await choose(page, 'nl');
  await expect(field).toHaveValue('Steun vragen');
  expect(sent).toHaveLength(0);
});
