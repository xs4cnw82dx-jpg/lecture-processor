// The texts around the title of a course's start page and waiting screen, in the course's own words: written on the
// page in the editor, kept, undone, given back to the built-in words when emptied, and shown to learners and the room.
const { test, expect, signIn } = require('./helpers/academy-service');

const AUTH = { Authorization: 'Bearer academy-preview-token' };
const COLLEAGUE = { Authorization: 'Bearer academy-preview-editor', 'X-Elearning-Session': 'ses_colleague_tab' };
const TRANSLATOR = { uid: 'preview-translator', email: 'translator@example.test', token: 'academy-preview-translator' };
const text = (nl, de = '') => ({ nl, de, en: '' });

/* The WIJ-teams starter as a course of its own of this kind, changed by `change`. */
async function makeCourse(request, origin, kind, change = () => {}) {
  const { expedition: starter } = await (await request.get(origin + '/api/academy/starters/wij-teams-live', { headers: AUTH })).json();
  change(starter);
  const created = await request.post(origin + '/api/elearning/expeditions', { headers: AUTH, data: { ...starter, deliveryMode: kind } });
  expect(created.ok(), await created.text()).toBe(true);
  return (await created.json()).expedition;
}
const stored = async (request, origin, course) =>
  (await (await request.get(origin + '/api/elearning/expeditions/' + course.id, { headers: AUTH })).json()).expedition;

async function openStartPage(page, origin, course) {
  await page.goto(origin + '/expedities/' + course.id + '/bewerken');
  await page.locator('#el-nav-start-page').click();
  await expect(page.locator('#el-save-state')).toHaveText('Opgeslagen');
}

const canvas = page => page.locator('#el-canvas-card');
const lobbyIn = page => canvas(page).locator('.el-beamer-screen .xp-lobby');
const sides = lobby => lobby.locator('.xp-lobby-join .xp-join-words');

test('the heading, promise and join line of the waiting screen are written on it, kept, undone and given back', async ({ academyPage: page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const course = await makeCourse(request, academyOrigin, 'presentation');
  const saved = async () => (await stored(request, academyOrigin, course)).startPage;
  const host = new URL(academyOrigin).host;
  await openStartPage(page, academyOrigin, course);
  const lobby = lobbyIn(page);
  const heading = lobby.locator('.xp-qr-heading');
  const promise = lobby.locator('.xp-anonymous-text');
  // The parts of a line are fields with a name.
  const before = lobby.getByRole('textbox', { name: 'Tekst voor het webadres' });
  const after = lobby.getByRole('textbox', { name: 'Tekst na het webadres' });
  const address = lobby.locator('.xp-lobby-join strong');
  await expect(lobby.getByRole('textbox', { name: 'Zin over anonieme deelname' })).toHaveClass(/xp-anonymous-text/);

  // Without words of its own, each text shows the room's words as its hint, and opening the editor stores nothing.
  await expect(heading).toHaveAttribute('data-placeholder', 'Scan met je telefoon');
  await expect(heading).toHaveText('');
  await expect(promise).toHaveAttribute('data-placeholder', 'Deelname is anoniem');
  await expect(before).toHaveAttribute('data-placeholder', 'Of ga naar');
  await expect(after).toHaveAttribute('data-placeholder', 'en vul deze code in.');
  await expect(address).toHaveText(host + '/doe-mee');
  await expect(address).not.toHaveAttribute('contenteditable', /.*/);
  for (const field of ['scanToJoin', 'anonymousNotice', 'joinLine']) expect((await saved())[field]).toBeUndefined();

  await heading.fill('Scan de code en doe mee');
  await promise.fill('Niemand ziet wie wat antwoordt');
  // Writing on one side of the address keeps the words of the other side.
  await after.fill('en typ de code van zes tekens.');
  await expect(before).toHaveText('Of ga naar');
  await expect(lobby.locator('.xp-lobby-join')).toHaveText('Of ga naar ' + host + '/doe-mee en typ de code van zes tekens.');
  await expect.poll(async () => {
    const start = await saved();
    return [start.scanToJoin?.nl, start.anonymousNotice?.nl, start.joinLine?.nl];
  }).toEqual(['Scan de code en doe mee', 'Niemand ziet wie wat antwoordt', 'Of ga naar {address} en typ de code van zes tekens.']);
  // The live count and the code stay the screen's own.
  await expect(lobby.locator('.xp-lobby-count-text')).not.toHaveAttribute('contenteditable', /.*/);
  await expect(lobby.locator('.xp-qr-code-big')).not.toHaveAttribute('contenteditable', /.*/);

  await page.reload();
  await page.locator('#el-nav-start-page').click();
  await expect(heading).toHaveText('Scan de code en doe mee');
  await expect(promise).toHaveText('Niemand ziet wie wat antwoordt');
  await expect(before).toHaveText('Of ga naar');
  await expect(after).toHaveText('en typ de code van zes tekens.');

  // Undo takes back the last text written.
  await before.fill('Of open');
  await expect.poll(async () => (await saved()).joinLine.nl).toBe('Of open {address} en typ de code van zes tekens.');
  await page.locator('#el-undo-btn').click();
  await expect(before).toHaveText('Of ga naar');
  await expect.poll(async () => (await saved()).joinLine.nl).toBe('Of ga naar {address} en typ de code van zes tekens.');

  // Emptied, a text is the room's own again.
  await heading.fill('');
  await before.fill('');
  await after.fill('');
  await expect(before).toHaveAttribute('data-placeholder', 'Of ga naar');
  await expect(after).toHaveAttribute('data-placeholder', 'en vul deze code in.');
  await expect.poll(async () => {
    const start = await saved();
    return [start.scanToJoin.nl, start.joinLine.nl];
  }).toEqual(['', '']);

  // The preview's beamer shows the room's words where the course has none, and the course's where it has them.
  await page.getByRole('tab', { name: 'Voorbeeld', exact: true }).click();
  await page.getByRole('radio', { name: 'Wachtscherm' }).click();
  const beamer = page.locator('#el-preview-container .xp-lobby');
  await expect(beamer.locator('.xp-qr-heading')).toHaveText('Scan met je telefoon');
  await expect(beamer.locator('.xp-anonymous')).toHaveText('Niemand ziet wie wat antwoordt');
  await expect(beamer.locator('.xp-lobby-join')).toHaveText('Of ga naar ' + host + '/doe-mee en vul deze code in.');
});

test('the beamer shows the course\'s words wherever it says them, with the address always whole and bold', async ({ academyPage: page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const host = new URL(academyOrigin).host;
  const course = await makeCourse(request, academyOrigin, 'presentation', starter => Object.assign(starter.startPage, {
    scanToJoin: text('Richt de camera van je telefoon op deze grote QR-code en doe meteen met ons mee!'),
    anonymousNotice: text('Je doet anoniem mee: we vragen geen naam of e-mailadres, en niemand in de zaal of op het podium ziet wie wat antwoordt.'),
    joinLine: text('Lukt scannen niet? Open dan de browser op je telefoon, ga naar {address} en typ daar de code van zes tekens over die je rechts onder de QR-code ziet staan. Je hoeft niets te installeren.'),
  }));
  await page.goto(academyOrigin + '/expedities/' + course.id + '/presenteren');
  const lobby = page.locator('.xp-lobby');
  await expect(lobby.locator('.xp-qr-code-big')).toBeVisible();
  await expect(lobby.locator('.xp-qr-heading')).toHaveText('Richt de camera van je telefoon op deze grote QR-code en doe meteen met ons mee!');
  await expect(lobby.locator('.xp-anonymous')).toHaveText('Je doet anoniem mee: we vragen geen naam of e-mailadres, en niemand in de zaal of op het podium ziet wie wat antwoordt.');
  await expect(lobby.locator('.xp-lobby-join')).toHaveText('Lukt scannen niet? Open dan de browser op je telefoon, ga naar ' + host + '/doe-mee en typ daar de code van zes tekens over die je rechts onder de QR-code ziet staan. Je hoeft niets te installeren.');
  const address = lobby.locator('.xp-lobby-join strong');
  await expect(address).toHaveText(host + '/doe-mee');
  await expect(address).toHaveCSS('font-weight', '700');
  await expect(lobby.locator('.xp-lobby-count-text')).toHaveText('Nog niemand verbonden');
  // The longest texts fit: the card beside them steps down and stays on the screen, with a large QR code still.
  await expect(lobby).toHaveAttribute('data-fits', 'true');
  expect(Number(await lobby.getAttribute('data-card'))).toBeLessThan(100);
  const box = await lobby.evaluate(node => {
    const rect = selector => node.querySelector(selector).getBoundingClientRect();
    return { screen: node.getBoundingClientRect(), card: rect('.xp-lobby-qr-card'), qr: rect('.xp-qr-box'), copy: rect('.xp-lobby-copy') };
  });
  expect(box.card.top).toBeGreaterThanOrEqual(box.screen.top - 1);
  expect(box.card.bottom).toBeLessThanOrEqual(box.screen.bottom + 1);
  expect(box.qr.width / box.card.width).toBeGreaterThan(0.55);
  expect(box.copy.right).toBeLessThanOrEqual(box.card.left);

  // The presenter's QR dialog and a question about someone's background say the same words.
  await page.locator('#xp-btn-qr').click();
  const dialog = page.locator('#xp-qr-dialog');
  await expect(dialog.locator('#xp-qr-dialog-title')).toHaveText('Richt de camera van je telefoon op deze grote QR-code en doe meteen met ons mee!');
  await expect(dialog.locator('.xp-anonymous')).toHaveText('Je doet anoniem mee: we vragen geen naam of e-mailadres, en niemand in de zaal of op het podium ziet wie wat antwoordt.');
  await expect(dialog.locator('.xp-qr-url')).toHaveText(host + '/doe-mee');
  await page.keyboard.press('Escape');
  const { session, slides } = await (await request.get(academyOrigin + '/api/elearning/expeditions/' + course.id + '/live-sessions', { headers: AUTH })).json();
  const about = slides.findIndex(slide => slide.stepId === 'stp_over') + 1;
  expect((await request.patch(academyOrigin + '/api/elearning/live-sessions/' + session.code, { headers: AUTH, data: { currentSlideIndex: about } })).ok()).toBe(true);
  await expect(page.locator('.xp-live-chart-card .xp-anonymous')).toHaveText('Je doet anoniem mee: we vragen geen naam of e-mailadres, en niemand in de zaal of op het podium ziet wie wat antwoordt.');
});

test('a join line without the place of the address still shows the address, after its words', async ({ academyPage: page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const host = new URL(academyOrigin).host;
  // As a translation could arrive without the mark.
  const course = await makeCourse(request, academyOrigin, 'presentation', starter => {
    starter.startPage.joinLine = text('Of open de website en vul de code in:');
  });
  await page.goto(academyOrigin + '/expedities/' + course.id + '/presenteren');
  const line = page.locator('.xp-lobby .xp-lobby-join');
  await expect(line).toHaveText('Of open de website en vul de code in: ' + host + '/doe-mee');
  await expect(line.locator('strong')).toHaveText(host + '/doe-mee');
});

test('the headings and the route line of an e-learning start page are written on it, kept, undone and given back, and learners see them', async ({ academyPage: page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const course = await makeCourse(request, academyOrigin, 'elearning');
  const saved = async () => (await stored(request, academyOrigin, course)).startPage;
  await openStartPage(page, academyOrigin, course);
  const route = canvas(page).locator('.xped-route-intro h2');
  const count = canvas(page).getByRole('textbox', { name: 'Lengte van de route' });
  const highlights = canvas(page).locator('.xped-highlights-section h2');

  // The built-in texts are the hints; the automatic route line says what learners see without a line of its own.
  await expect(route).toHaveAttribute('data-placeholder', 'Jouw xPEDitieroute');
  await expect(route).toHaveText('');
  await expect(count).toHaveAttribute('data-placeholder', /^4 stations · ~\d+ min$/);
  await expect(count).toHaveText('');
  await expect(highlights).toHaveAttribute('data-placeholder', 'Wat je kunt verwachten');
  for (const field of ['routeTitle', 'routeCount', 'highlightsTitle']) expect((await saved())[field]).toBeUndefined();

  await route.fill('Onze route vandaag');
  await count.fill('Vier korte stations, samen een uur');
  await highlights.fill('Dit neem je mee');
  await expect.poll(async () => {
    const start = await saved();
    return [start.routeTitle?.nl, start.routeCount?.nl, start.highlightsTitle?.nl];
  }).toEqual(['Onze route vandaag', 'Vier korte stations, samen een uur', 'Dit neem je mee']);
  // Enter finishes a heading.
  await route.click();
  await page.keyboard.press('Enter');
  await expect(route).not.toBeFocused();

  await page.reload();
  await page.locator('#el-nav-start-page').click();
  await expect(route).toHaveText('Onze route vandaag');
  await expect(count).toHaveText('Vier korte stations, samen een uur');
  await expect(highlights).toHaveText('Dit neem je mee');

  await highlights.fill('Wat je leert');
  await expect.poll(async () => (await saved()).highlightsTitle.nl).toBe('Wat je leert');
  await page.locator('#el-undo-btn').click();
  await expect(highlights).toHaveText('Dit neem je mee');
  await expect.poll(async () => (await saved()).highlightsTitle.nl).toBe('Dit neem je mee');

  // Emptied, the route line counts the stations again.
  await count.fill('');
  await expect.poll(async () => (await saved()).routeCount.nl).toBe('');
  await expect(count).toHaveAttribute('data-placeholder', /^4 stations · ~\d+ min$/);

  // Learners read the course's words, also above the route in the player's dialog.
  const shared = await request.post(academyOrigin + '/api/elearning/expeditions/' + course.id + '/sharing', {
    headers: AUTH, data: { action: 'update_public', enabled: true, collectResponses: false } });
  expect(shared.ok()).toBe(true);
  await page.goto(academyOrigin + '/start/' + (await shared.json()).share.token);
  await expect(page.locator('.xped-route-intro h2')).toHaveText('Onze route vandaag');
  await expect(page.locator('.xped-route-count')).toHaveText(/^4 stations · ~\d+ min$/);
  await expect(page.locator('.xped-highlights-section h2')).toHaveText('Dit neem je mee');
  await expect(page.locator('[contenteditable]')).toHaveCount(0);
  await page.locator('.xped-hero-cta-row .xped-btn').click();
  await page.getByRole('button', { name: 'Route' }).click();
  await expect(page.locator('#el-player-route-title')).toHaveText('Onze route vandaag');
});

test('a German course offers the German built-in texts on its start page and waiting screen', async ({ academyPage: page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const german = starter => {
    const copy = value => {
      if (Array.isArray(value)) return value.forEach(copy);
      if (!value || typeof value !== 'object') return;
      if (typeof value.nl === 'string') value.de = value.de || value.nl;
      Object.values(value).forEach(copy);
    };
    copy(starter);
    starter.defaultLanguage = 'de';
    starter.enabledLanguages = ['de'];
  };
  const learning = await makeCourse(request, academyOrigin, 'elearning', german);
  await openStartPage(page, academyOrigin, learning);
  await expect(canvas(page).locator('.xped-route-intro h2')).toHaveAttribute('data-placeholder', 'Ihre Expeditionsroute');
  await expect(canvas(page).locator('.xped-route-count')).toHaveAttribute('data-placeholder', /^4 Stationen · ~\d+ Min\.?$/);
  await expect(canvas(page).locator('.xped-highlights-section h2')).toHaveAttribute('data-placeholder', 'Was Sie erwartet');

  const presented = await makeCourse(request, academyOrigin, 'presentation', german);
  await openStartPage(page, academyOrigin, presented);
  const lobby = lobbyIn(page);
  await expect(lobby.locator('.xp-qr-heading')).toHaveAttribute('data-placeholder', 'Mit dem Handy scannen');
  await expect(lobby.locator('.xp-anonymous-text')).toHaveAttribute('data-placeholder', 'Die Teilnahme ist anonym');
  await expect(sides(lobby).first()).toHaveAttribute('data-placeholder', 'Oder gehen Sie zu');
  await expect(sides(lobby).last()).toHaveAttribute('data-placeholder', 'und geben Sie diesen Code ein.');
});

test('a translator translates the course\'s own texts in the list, and cannot write on the pages', async ({ page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const course = await makeCourse(request, academyOrigin, 'hybrid', starter => Object.assign(starter.startPage, {
    routeTitle: text('Onze route vandaag'), scanToJoin: text('Scan de code'), joinLine: text('Of open {address} en typ de code.'),
  }));
  expect((await request.post(academyOrigin + '/api/elearning/expeditions/' + course.id + '/sharing', {
    headers: AUTH, data: { action: 'add_member', email: TRANSLATOR.email, role: 'translate', targetLanguage: 'de' },
  })).ok()).toBe(true);
  await signIn(page, academyOrigin, TRANSLATOR);
  await page.goto(academyOrigin + '/expedities/' + course.id + '/bewerken');
  await expect(page.getByRole('tab', { name: 'Vertalen' })).toHaveAttribute('aria-selected', 'true');
  const row = key => page.locator('.el-tr-row[data-field-key="startPage.' + key + '"]');
  await expect(row('routeTitle').locator('.el-tr-row-head strong')).toHaveText('Startpagina · Kop van de route');
  await expect(row('scanToJoin').locator('.el-tr-row-head strong')).toHaveText('Wachtscherm · Kop boven de QR-code');
  await expect(row('joinLine').locator('.el-tr-row-head strong')).toHaveText('Wachtscherm · Zin met het webadres');
  // Texts the course leaves to the built-in words have nothing to translate.
  await expect(row('highlightsTitle')).toHaveCount(0);
  await row('joinLine').locator('textarea').fill('Oder öffnen Sie {address} und geben Sie den Code ein.');
  await row('routeTitle').locator('textarea').fill('Unsere Route heute');
  await page.locator('#el-tr-save-btn').click();
  await expect.poll(async () => {
    const start = (await stored(request, academyOrigin, course)).startPage;
    return [start.joinLine.de, start.routeTitle.de];
  }).toEqual(['Oder öffnen Sie {address} und geben Sie den Code ein.', 'Unsere Route heute']);
  // The preview of the start page beside the list shows the translation and is not written on.
  await row('routeTitle').locator('textarea').focus();
  const preview = page.locator('#el-tr-preview-stage');
  await expect(preview.locator('.xped-route-intro h2')).toHaveText('Unsere Route heute');
  await expect(preview.locator('[contenteditable]')).toHaveCount(0);
});

test('while a co-author edits, the texts of the start page and the waiting screen cannot be written on', async ({ academyPage: page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const kind of ['presentation', 'hybrid']) {
    const course = await makeCourse(request, academyOrigin, kind);
    expect((await request.post(academyOrigin + '/api/elearning/expeditions/' + course.id + '/sharing', {
      headers: AUTH, data: { action: 'add_member', email: 'editor@example.test', role: 'edit' },
    })).ok()).toBe(true);
    const turn = await (await request.post(academyOrigin + '/api/elearning/expeditions/' + course.id + '/lease', {
      headers: COLLEAGUE, data: { action: 'acquire', takeover: false },
    })).json();
    expect(turn.granted).toBe(true);
    await page.goto(academyOrigin + '/expedities/' + course.id + '/bewerken');
    await expect(page.locator('#el-lease-banner')).toContainText('editor bewerkt deze expeditie');
    await page.locator('#el-nav-start-page').click();
    if (kind === 'presentation') {
      const lobby = lobbyIn(page);
      await expect(lobby.locator('.xp-qr-heading')).toHaveText('Scan met je telefoon');
      await expect(lobby.locator('.xp-anonymous')).toHaveText('Deelname is anoniem');
      await expect(lobby.locator('.xp-lobby-join')).toHaveText('Of ga naar ' + new URL(academyOrigin).host + '/doe-mee en vul deze code in.');
    } else {
      await expect(canvas(page).locator('.xped-route-intro h2')).toHaveText('Jouw xPEDitieroute');
      await expect(canvas(page).locator('.xped-highlights-section h2')).toHaveText('Wat je kunt verwachten');
    }
    await expect(canvas(page).locator('[contenteditable]')).toHaveCount(0);
  }
});
