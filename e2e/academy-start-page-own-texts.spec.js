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
  await editorReady(page);
}
// The editor takes typing once it knows it has the editing turn and has nothing left to save.
async function editorReady(page) {
  await expect(page.locator('#el-mode-edit')).toHaveJSProperty('inert', false);
  await expect(page.locator('#el-save-state')).toHaveText('Opgeslagen');
}

// How strongly the hint of an empty text shows: 1 is as the text itself, less is a faded placeholder.
const hintStrength = locator => locator.evaluate(node => Number(getComputedStyle(node, '::before').opacity));
/* Where the lock of the anonymity line stands: the distance between its middle and the middle of the first line of the
   words beside it, in parts of that line's height. */
const lockOffset = locator => locator.evaluate(line => {
  const lock = line.querySelector('svg').getBoundingClientRect();
  const range = document.createRange();
  range.selectNodeContents(line.querySelector('.xp-anonymous-text'));
  const first = [...range.getClientRects()].filter(rect => rect.width > 0)[0];
  return Math.abs((lock.top + lock.height / 2) - (first.top + first.height / 2)) / first.height;
});

const linesOf = locator => locator.evaluate(node => {
  const range = document.createRange();
  range.selectNodeContents(node);
  return new Set([...range.getClientRects()].filter(rect => rect.width > 0).map(rect => Math.round(rect.top))).size;
});

const canvas = page => page.locator('#el-canvas-card');
const lobbyIn = page => canvas(page).locator('.el-beamer-screen .xp-lobby');
const sides = lobby => lobby.locator('.xp-lobby-join .xp-join-words');

test('the heading, promise and join line of the waiting screen are written on it, kept, undone and given back', async ({ academyPage: page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  // Without a title or subtitle of its own: the room then reads the course's name and the invitation to scan.
  const course = await makeCourse(request, academyOrigin, 'presentation', starter => {
    starter.startPage.title = text('');
    starter.startPage.subtitle = text('');
  });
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
  // The room sees these words, so they show as they will look: the title is the course's name.
  const title = lobby.locator('.xp-lobby-title');
  const subtitle = lobby.locator('.xp-lobby-sub');
  await expect(title).toHaveAttribute('data-placeholder', course.title);
  await expect(subtitle).toHaveAttribute('data-placeholder', 'Pak je telefoon erbij en scan de QR-code!');
  for (const hint of [title, subtitle, heading, promise, before, after]) expect(await hintStrength(hint)).toBe(1);
  // Going into a text and out again without typing keeps the room's words out of the course.
  for (const part of [title, subtitle, heading, before]) await part.click();
  await page.keyboard.press('Tab');
  await expect(page.locator('#el-save-state')).toHaveText('Opgeslagen');
  for (const field of ['scanToJoin', 'anonymousNotice', 'joinLine']) expect((await saved())[field]).toBeUndefined();
  expect([(await saved()).title.nl, (await saved()).subtitle.nl]).toEqual(['', '']);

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
  await editorReady(page);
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

test('a join line is stored as it shows: a typed mark of the address goes, and the line keeps to its limit', async ({ academyPage: page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const host = new URL(academyOrigin).host;
  // As a translation import can leave it: a long line without the place of the address.
  const long = 'Open de website van de bijeenkomst en vul daar de code in die je hiernaast ziet staan. '.repeat(4).slice(0, 295).trim();
  const course = await makeCourse(request, academyOrigin, 'presentation', starter => { starter.startPage.joinLine = text(long); });
  const saved = async () => (await stored(request, academyOrigin, course)).startPage.joinLine.nl;
  await openStartPage(page, academyOrigin, course);
  const lobby = lobbyIn(page);
  const before = lobby.getByRole('textbox', { name: 'Tekst voor het webadres' });
  const after = lobby.getByRole('textbox', { name: 'Tekst na het webadres' });
  await expect(before).toHaveText(long);
  // One more letter at the end takes the line, with the place of the address, over its 300 characters: the letters
  // over it go, the author hears the limit, and the line is saved.
  await before.evaluate(node => {
    node.focus();
    const range = document.createRange();
    range.selectNodeContents(node);
    range.collapse(false);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
  });
  await page.keyboard.type('x');
  await expect(page.getByText('Deze tekst kan hoogstens 300 tekens hebben.')).toBeVisible();
  await expect(page.locator('#el-save-state')).toHaveText('Opgeslagen');
  await expect.poll(async () => [...(await saved())].length).toBeGreaterThan(290);
  expect([...(await saved())].length).toBeLessThanOrEqual(300);
  expect(await saved()).toBe((await before.textContent()).trim() + ' {address}');

  // A mark of the address typed on a side is no second address: it goes from the screen as from the course.
  await before.fill('Of ga naar');
  await after.fill('en {address}');
  await expect(after).toHaveText('en');
  await expect(lobby.locator('.xp-lobby-join')).toHaveText('Of ga naar ' + host + '/doe-mee en');
  await expect.poll(saved).toBe('Of ga naar {address} en');
});

test('typing on the short side of a full join line still saves: the long side gives up the letters over the limit', async ({ academyPage: page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  // As a translation import can leave it: a long line without the place of the address, so all of it stands before
  // the address and the side after it is empty.
  const long = 'Open de website van de bijeenkomst en vul daar de code in die je hiernaast ziet staan. '.repeat(4).slice(0, 295).trim();
  const course = await makeCourse(request, academyOrigin, 'presentation', starter => { starter.startPage.joinLine = text(long); });
  const saved = async () => (await stored(request, academyOrigin, course)).startPage.joinLine.nl;
  await openStartPage(page, academyOrigin, course);
  const lobby = lobbyIn(page);
  const before = lobby.getByRole('textbox', { name: 'Tekst voor het webadres' });
  const after = lobby.getByRole('textbox', { name: 'Tekst na het webadres' });
  await expect(before).toHaveText(long);
  await expect(after).toHaveText('');
  // A letter after the address takes the line, with the place of the address, over its 300 characters. The letter has
  // no room, so the long side before the address gives up the rest; the author hears the limit and the line is saved.
  await after.focus();
  await page.keyboard.type('x');
  await expect(page.getByText('Deze tekst kan hoogstens 300 tekens hebben.')).toBeVisible();
  await expect(page.locator('#el-save-state')).toHaveText('Opgeslagen');
  await expect(page.getByText('Niet opgeslagen')).toHaveCount(0);
  await expect.poll(saved).not.toBe(long);
  const line = await saved();
  expect([...line].length).toBeLessThanOrEqual(300);
  expect(line).toBe((await before.textContent()).trim() + ' {address}' + ((await after.textContent()).trim() ? ' ' + (await after.textContent()).trim() : ''));
  expect(long.startsWith((await before.textContent()).trim())).toBe(true);
  expect([...(await before.textContent()).trim()].length).toBeLessThan([...long].length);
  // Once the line has room again, letters after the address stay.
  await before.fill('Of ga naar');
  await after.fill('en typ de code.');
  await expect.poll(saved).toBe('Of ga naar {address} en typ de code.');
});

test('a join line written in the course\'s language and edited in another takes that language\'s words on the side not typed', async ({ academyPage: page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const course = await makeCourse(request, academyOrigin, 'presentation', starter => {
    starter.enabledLanguages = ['nl', 'de'];
    starter.startPage.joinLine = text('Of open {address} en typ de code.');
  });
  await openStartPage(page, academyOrigin, course);
  await page.locator('#el-edit-lang-host .el-dd-trigger').click();
  await page.getByRole('option', { name: /Deutsch/ }).click();
  await expect(page.locator('#el-canvas-crumb')).toHaveText('Wachtscherm · DE');
  const lobby = lobbyIn(page);
  const before = lobby.getByRole('textbox', { name: 'Tekst voor het webadres' });
  const after = lobby.getByRole('textbox', { name: 'Tekst na het webadres' });
  // Not translated yet: the Dutch words show, marked so.
  await expect(before).toHaveText('Of open');
  await expect(after).toHaveText('en typ de code.');
  await expect(after).toHaveClass(/el-untranslated/);
  await before.fill('Öffnen Sie');
  // The other side is no longer Dutch: it has the German words the beamer has without a line of its own.
  await expect(after).toHaveText('und geben Sie diesen Code ein.');
  await expect(after).not.toHaveClass(/el-untranslated/);
  await expect.poll(async () => (await stored(request, academyOrigin, course)).startPage.joinLine)
    .toMatchObject({ nl: 'Of open {address} en typ de code.', de: 'Öffnen Sie {address} und geben Sie diesen Code ein.' });
});

test('the editor\'s fit note names the texts above the QR code when those are what gets smaller or does not fit', async ({ academyPage: page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const course = await makeCourse(request, academyOrigin, 'presentation');
  await openStartPage(page, academyOrigin, course);
  const lobby = lobbyIn(page);
  const note = page.locator('#el-readability-bar .el-beamer-fit');
  await expect(note).toHaveText('Past op de beamer');
  await lobby.locator('.xp-qr-heading').fill('Richt de camera van je telefoon op deze grote QR-code en doe meteen met ons mee!');
  await lobby.locator('.xp-anonymous-text').fill('Je doet anoniem mee: we vragen geen naam of e-mailadres, en niemand in de zaal of op het podium ziet wie wat antwoordt.');
  await expect(note).toHaveText('De teksten boven de QR-code staan kleiner, en de QR-code ook, om te passen. Kortere teksten blijven groot.');
  // Wide letters at the limits of both texts do not fit even at the smallest size; the title and subtitle do.
  await lobby.locator('.xp-qr-heading').fill('WWWWWWW MMMMMMM '.repeat(5).slice(0, 80));
  await lobby.locator('.xp-anonymous-text').fill('WWWWWWW MMMMMMM '.repeat(8).slice(0, 120));
  await expect(note).toHaveText('De teksten boven de QR-code passen niet op het wachtscherm. Maak de kop of de zin over anonieme deelname korter.');
  await lobby.locator('.xp-qr-heading').fill('');
  await lobby.locator('.xp-anonymous-text').fill('');
  await expect(note).toHaveText('Past op de beamer');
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
  expect(await linesOf(lobby.locator('.xp-anonymous-text'))).toBeGreaterThan(1);
  expect(await lockOffset(lobby.locator('.xp-anonymous'))).toBeLessThan(0.2);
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
  // The lock stands beside the first line of a line that runs on, in the dialog as on the waiting screen.
  expect(await lockOffset(dialog.locator('.xp-anonymous'))).toBeLessThan(0.2);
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
  // Without a subtitle, which learners then do not see.
  const course = await makeCourse(request, academyOrigin, 'elearning', starter => { starter.startPage.subtitle = text(''); });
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
  // Learners see these words, so they show as they will look; the subtitle keeps its faded hint.
  for (const hint of [route, count, highlights]) expect(await hintStrength(hint)).toBe(1);
  expect(await hintStrength(canvas(page).locator('.xped-hero-subtitle'))).toBeLessThan(1);
  await route.click();
  await count.click();
  await page.keyboard.press('Tab');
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
  await editorReady(page);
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

test('a course for both switches its start page to the waiting screen, whose texts are written on there', async ({ academyPage: page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const course = await makeCourse(request, academyOrigin, 'hybrid');
  await openStartPage(page, academyOrigin, course);
  const views = page.locator('#el-start-view');
  const pageView = views.getByRole('radio', { name: 'Startpagina' });
  const lobbyView = views.getByRole('radio', { name: 'Wachtscherm' });
  await expect(views).toBeVisible();
  await expect(views).toHaveAccessibleName('Startpagina of wachtscherm');
  await expect(pageView).toHaveAttribute('aria-checked', 'true');
  await expect(canvas(page).locator('.xped-hero-band')).toBeVisible();
  await expect(lobbyIn(page)).toHaveCount(0);

  // With the keyboard, as the other switches: the arrow goes to the waiting screen, as a presentation shows it.
  await pageView.focus();
  await page.keyboard.press('ArrowRight');
  await expect(lobbyView).toHaveAttribute('aria-checked', 'true');
  await expect(lobbyView).toBeFocused();
  const lobby = lobbyIn(page);
  await expect(lobby).toBeVisible();
  await expect(page.locator('#el-canvas-crumb')).toHaveText('Wachtscherm · NL');
  await expect(page.locator('#el-inspector-body .el-insp-section-title').first()).toHaveText('Wachtscherm');
  await expect(page.locator('#el-readability-bar .el-beamer-fit')).toHaveText('Past op de beamer');
  // The outline keeps calling it the start page, and the width of the canvas is a beamer's.
  await expect(page.locator('#el-nav-start-page')).toHaveText('Startpagina');
  await expect(page.locator('#el-vp-mobile')).toBeHidden();

  await lobby.locator('.xp-qr-heading').fill('Scan en doe mee');
  await expect.poll(async () => (await stored(request, academyOrigin, course)).startPage.scanToJoin?.nl).toBe('Scan en doe mee');
  // The choice stays while the editor is open: a step and back shows the waiting screen again.
  await page.locator('.el-step-row').first().click();
  await expect(views).toBeHidden();
  await page.locator('#el-nav-start-page').click();
  await expect(lobbyView).toHaveAttribute('aria-checked', 'true');
  await expect(lobby.locator('.xp-qr-heading')).toHaveText('Scan en doe mee');
  await views.getByRole('radio', { name: 'Startpagina' }).click();
  await expect(canvas(page).locator('.xped-hero-band')).toBeVisible();

  await page.reload();
  await page.locator('#el-nav-start-page').click();
  await editorReady(page);
  await expect(pageView).toHaveAttribute('aria-checked', 'true');
  await lobbyView.click();
  await expect(lobbyIn(page).locator('.xp-qr-heading')).toHaveText('Scan en doe mee');
  await page.goto(academyOrigin + '/expedities/' + course.id + '/presenteren');
  await expect(page.locator('.xp-lobby .xp-qr-heading')).toHaveText('Scan en doe mee');

  // A course on its own and a presentation have no switch.
  for (const kind of ['elearning', 'presentation']) {
    await openStartPage(page, academyOrigin, await makeCourse(request, academyOrigin, kind));
    await expect(page.locator('#el-start-view')).toBeHidden();
  }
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
  await row('routeTitle').locator('textarea').press('Meta+s');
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
