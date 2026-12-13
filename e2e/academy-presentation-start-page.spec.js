const path = require('path');
const { test, expect } = require('./helpers/academy-service');

const AUTH = { Authorization: 'Bearer academy-preview-token' };

/* A course of this type from the starter of a meeting, changed by `change`, opened in the editor on its start page. */
async function openStartPage(page, request, origin, kind, change = () => {}) {
  const { expedition: starter } = await (await request.get(origin + '/api/academy/starters/wij-teams-live', { headers: AUTH })).json();
  change(starter);
  const { expedition } = await (await request.post(origin + '/api/elearning/expeditions', { headers: AUTH, data: { ...starter, deliveryMode: kind } })).json();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(origin + '/expedities/' + expedition.id + '/bewerken');
  await page.locator('#el-nav-start-page').click();
  const saved = async () => (await (await request.get(origin + '/api/elearning/expeditions/' + expedition.id, { headers: AUTH })).json()).expedition;
  return { expedition, saved };
}

const canvas = page => page.locator('#el-canvas-card');
const panel = page => page.locator('#el-inspector-body');
const lobby = page => canvas(page).locator('.el-beamer-screen .xp-lobby');

async function chooseKind(page, name) {
  await page.getByRole('tab', { name: 'Instellingen', exact: true }).click();
  await panel(page).locator('.el-field').filter({ hasText: 'Soort' }).getByRole('button').click();
  await page.getByRole('option', { name, exact: true }).click();
}

test('a presentation\'s start page is its waiting screen, written on as the beamer shows it', async ({ academyPage: page, academyOrigin, request }) => {
  const { saved } = await openStartPage(page, request, academyOrigin, 'presentation');
  await expect(page.locator('#el-nav-start-page')).toHaveText('Wachtscherm');
  await expect(page.locator('#el-canvas-crumb')).toHaveText('Wachtscherm · NL');
  // The beamer's own waiting screen: the title, the subtitle and the picture beside the QR code and the example code.
  await expect(lobby(page).locator('.xp-lobby-title')).toHaveText('Begrijp je pijn, stap voor stap');
  await expect(lobby(page).locator('.xp-lobby-art img')).toBeVisible();
  await expect(lobby(page).locator('.xp-qr-box svg')).toBeVisible();
  await expect(lobby(page).locator('.xp-qr-code-big')).toHaveText('ABC 234');
  await expect(canvas(page).locator('.xp-slide-counter')).toHaveText('Wachtscherm');
  // Nothing of the page for people on their own: no start button, highlights, route or intro video.
  await expect(canvas(page).locator('.xped-hero-band, .xped-hero-highlights, .el-route-map')).toHaveCount(0);
  await expect(panel(page).getByRole('heading', { name: 'Wachtscherm' }).or(panel(page).locator('.el-insp-section-title', { hasText: 'Wachtscherm' }))).toBeVisible();
  await expect(panel(page).getByText('Link naar een introductievideo (YouTube of Vimeo)')).toHaveCount(0);
  await expect(panel(page).getByRole('button', { name: 'Kernpunt aan startpagina toevoegen' })).toHaveCount(0);
  await expect(panel(page).locator('.el-completion-settings')).toHaveCount(0);
  // The end cards have their own place in the outline.
  await expect(panel(page).getByRole('button', { name: 'Eindkaarten bewerken' })).toHaveCount(0);
  await expect(page.locator('#el-readability-bar .el-beamer-fit')).toHaveText('Past op de beamer');
  // The canvas width belongs to pages; a beamer has one.
  await expect(page.locator('#el-vp-mobile')).toBeHidden();

  // The title and the subtitle are written on the screen itself.
  const title = lobby(page).locator('.xp-lobby-title');
  const subtitle = lobby(page).locator('.xp-lobby-sub');
  await expect(title).toHaveAttribute('contenteditable', 'plaintext-only');
  await title.fill('Samen sterker na pijn');
  await subtitle.fill('Scan de code en doe mee.');
  await expect.poll(async () => {
    const { startPage } = await saved();
    return [startPage.title.nl, startPage.subtitle.nl];
  }).toEqual(['Samen sterker na pijn', 'Scan de code en doe mee.']);
  // Enter finishes the title.
  await title.click();
  await page.keyboard.press('Enter');
  await expect(title).not.toBeFocused();

  // The beamer of the preview shows the same waiting screen.
  await page.getByRole('tab', { name: 'Voorbeeld', exact: true }).click();
  await page.getByRole('radio', { name: 'Wachtscherm' }).click();
  const beamer = page.locator('#el-preview-container .xp-lobby');
  await expect(beamer.locator('.xp-lobby-title')).toHaveText('Samen sterker na pijn');
  await expect(beamer.locator('.xp-lobby-sub')).toHaveText('Scan de code en doe mee.');
});

test('an empty title or subtitle of the waiting screen says what goes there', async ({ academyPage: page, academyOrigin, request }) => {
  const { expedition, saved } = await openStartPage(page, request, academyOrigin, 'presentation', starter => {
    starter.startPage.title = { nl: '', de: '', en: '' };
    starter.startPage.subtitle = { nl: '', de: '', en: '' };
  });
  // Without a title the beamer shows the name of the course, so the editor shows that name as the hint.
  await expect(lobby(page).locator('.xp-lobby-title')).toHaveAttribute('data-placeholder', expedition.title);
  await expect(lobby(page).locator('.xp-lobby-title')).toHaveText('');
  // Without a subtitle the beamer invites the room to scan the code; the editor shows that invitation as the hint,
  // and keeps it out of the course.
  await expect(lobby(page).locator('.xp-lobby-sub')).toHaveAttribute('data-placeholder', 'Pak je telefoon erbij en scan de QR-code!');
  await expect(lobby(page).locator('.xp-lobby-sub')).toHaveText('');
  // How to join without the camera stands below it. Its words are hints as well; the address between them is not
  // written on.
  const join = lobby(page).locator('.xp-lobby-join');
  await expect(join.locator('.xp-join-words').first()).toHaveAttribute('data-placeholder', 'Of ga naar');
  await expect(join.locator('.xp-join-words').last()).toHaveAttribute('data-placeholder', 'en vul deze code in.');
  await expect(join.locator('strong')).toHaveText(new URL(academyOrigin).host + '/doe-mee');
  await expect(join.locator('strong')).not.toHaveAttribute('contenteditable', /.*/);
  expect((await saved()).startPage.subtitle.nl).toBe('');
});

test('the picture of the waiting screen is chosen in the panel', async ({ academyPage: page, academyOrigin, request }) => {
  const { saved } = await openStartPage(page, request, academyOrigin, 'presentation');
  const before = (await saved()).startPage.heroMedia.staticPath;
  await panel(page).locator('.el-asset-library summary').click();
  const other = panel(page).locator('.el-asset-thumb[aria-pressed="false"]:has(img)').first();
  await other.click();
  await expect.poll(async () => (await saved()).startPage.heroMedia.staticPath).not.toBe(before);
  const chosen = (await saved()).startPage.heroMedia.staticPath.replace(/\.(png|webp)$/, '');
  await expect.poll(() => lobby(page).locator('.xp-lobby-art img').evaluate(img => img.currentSrc || img.src)).toContain(chosen.split('/').pop());
});

test('a presentation keeps the start page for people on their own, and a course for both shows it again', async ({ academyPage: page, academyOrigin, request }) => {
  const video = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
  const { saved } = await openStartPage(page, request, academyOrigin, 'presentation', starter => { starter.startPage.heroVideoUrl = video; });
  await expect(lobby(page)).toBeVisible();
  await chooseKind(page, 'E-learning én presentatie');
  await expect.poll(async () => (await saved()).deliveryMode).toBe('hybrid');
  // The canvas changes at once, with the highlights and the start button, and the panel with the video link.
  await expect(lobby(page)).toHaveCount(0);
  await expect(canvas(page).locator('.xped-hero-band')).toBeVisible();
  await expect(canvas(page).locator('.xped-hero-highlights li')).not.toHaveCount(0);
  await expect(page.locator('#el-nav-start-page')).toHaveText('Startpagina');
  await expect(panel(page).getByLabel('Link naar een introductievideo (YouTube of Vimeo)')).toHaveValue(video);
  // Back to a presentation: the waiting screen again, and nothing was lost.
  await chooseKind(page, 'Interactieve presentatie');
  await expect(lobby(page)).toBeVisible();
  const course = await saved();
  expect(course.startPage.heroVideoUrl).toBe(video);
  expect(course.startPage.highlights.length).toBeGreaterThan(0);
});

test('a course for both keeps its start page and leads to its waiting screen; an e-learning start page is as it was', async ({ academyPage: page, academyOrigin, request }) => {
  await openStartPage(page, request, academyOrigin, 'hybrid');
  await expect(canvas(page).locator('.xped-hero-band')).toBeVisible();
  await expect(panel(page).locator('.el-live-start-note')).toContainText('wachtscherm');
  await panel(page).getByRole('button', { name: 'Wachtscherm bekijken' }).click();
  await expect(page.getByRole('radio', { name: 'Tijdens de presentatie' })).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByRole('radio', { name: 'Wachtscherm' })).toHaveAttribute('aria-checked', 'true');
  await expect(page.locator('#el-preview-container .el-beamer-screen .xp-lobby')).toBeVisible();

  await openStartPage(page, request, academyOrigin, 'elearning');
  await expect(page.locator('#el-nav-start-page')).toHaveText('Startpagina');
  await expect(canvas(page).locator('.xped-hero-band')).toBeVisible();
  await expect(lobby(page)).toHaveCount(0);
  await expect(panel(page).locator('.el-live-start-note')).toHaveCount(0);
  await expect(panel(page).getByRole('button', { name: 'Wachtscherm bekijken' })).toHaveCount(0);
  await expect(page.locator('#el-vp-mobile')).toBeVisible();
});

test('the results page and the library offer Presenteren for courses that are presented', async ({ academyPage: page, academyOrigin, request }) => {
  const { expedition: starter } = await (await request.get(academyOrigin + '/api/academy/starters/wij-teams-live', { headers: AUTH })).json();
  const make = async (kind, title) => (await (await request.post(academyOrigin + '/api/elearning/expeditions', {
    headers: AUTH, data: { ...starter, title, deliveryMode: kind } })).json()).expedition;
  const elearning = await make('elearning', 'Zelf door de pijn');
  const presentation = await make('presentation', 'Avond over pijn');
  await page.setViewportSize({ width: 1440, height: 900 });
  const present = page.locator('#academy-report-present');

  await page.goto(academyOrigin + '/expedities/' + presentation.id + '/resultaten');
  await expect(present).toBeVisible();
  await expect(present).toHaveText('Presenteren');
  await page.goto(academyOrigin + '/expedities/' + elearning.id + '/resultaten');
  await expect(page.locator('#academy-report-editor')).toBeVisible();
  await expect(present).toBeHidden();
  // Your own presentation of it that still runs is continued from here.
  expect((await request.post(academyOrigin + '/api/elearning/expeditions/' + elearning.id + '/live-sessions', { headers: AUTH, data: {} })).ok()).toBe(true);
  await page.reload();
  await expect(present).toBeVisible();
  await expect(present).toHaveText('Ga verder met presenteren');

  await page.goto(academyOrigin + '/expedities');
  const actions = async title => {
    const row = page.getByRole('row').filter({ hasText: title });
    await row.getByRole('button', { name: 'Meer acties voor ' + title }).click();
    const items = row.getByRole('menuitem');
    await expect(items.first()).toBeVisible();
    const names = (await items.allInnerTexts()).map(item => item.trim());
    await page.keyboard.press('Escape');
    return names;
  };
  expect(await actions('Avond over pijn')).toContain('Presenteren');
  expect(await actions('Zelf door de pijn')).not.toContain('Presenteren');
});

test('the author\'s line breaks in the subtitle stay, on the preview beamer and in the room', async ({ academyPage: page, academyOrigin, request }) => {
  const { expedition, saved } = await openStartPage(page, request, academyOrigin, 'presentation');
  const lines = locator => locator.evaluate(node => {
    const range = document.createRange();
    range.selectNodeContents(node);
    return new Set([...range.getClientRects()].map(rect => Math.round(rect.top))).size;
  });
  // Enter in the subtitle starts a new line, as it does in a text field.
  const subtitle = lobby(page).locator('.xp-lobby-sub');
  await subtitle.fill('Welkom allemaal.');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Scan de code.');
  await expect.poll(async () => (await saved()).startPage.subtitle.nl).toBe('Welkom allemaal.\nScan de code.');

  await page.getByRole('tab', { name: 'Voorbeeld', exact: true }).click();
  await page.getByRole('radio', { name: 'Wachtscherm' }).click();
  const beamer = page.locator('#el-preview-container .xp-lobby-sub');
  await expect(beamer).toHaveText(/Welkom allemaal\.\s+Scan de code\./);
  await expect(beamer).toHaveCSS('white-space', 'pre-line');
  expect(await lines(beamer)).toBe(2);
  await page.goto(academyOrigin + '/expedities/' + expedition.id + '/presenteren');
  const room = page.locator('.xp-lobby-sub');
  await expect(room).toHaveText(/Welkom allemaal\.\s+Scan de code\./);
  expect(await lines(room)).toBe(2);
});

test('long texts on the waiting screen get smaller to fit beside the QR code, and the editor says so', async ({ academyPage: page, academyOrigin, request }) => {
  const words = 'Een lange zin over pijn, over het alarm in het lichaam en over wat je zelf kunt doen. ';
  // The longest title and subtitle the fields allow.
  await openStartPage(page, request, academyOrigin, 'presentation', starter => {
    starter.startPage.title = { nl: words.repeat(4).slice(0, 300).trim(), de: '', en: '' };
    starter.startPage.subtitle = { nl: words.repeat(12).slice(0, 1000).trim(), de: '', en: '' };
  });
  const screen = lobby(page);
  const note = page.locator('#el-readability-bar .el-beamer-fit');
  await expect(screen).toHaveAttribute('data-fits', 'true');
  expect(Number(await screen.getAttribute('data-fit'))).toBeLessThan(100);
  // The canvas, as wide as the editor allows, makes it fit; on the narrowest beamer, 1280 wide, it does not.
  await expect(note).toHaveText('Deze tekst past niet op het wachtscherm. Maak de titel of de ondertitel korter.');
  // The picture makes room first, rather than shrinking to a thumbnail.
  await expect(screen.locator('.xp-lobby-art')).toBeHidden();
  // The texts stay in their column, clear of the QR code, and within the screen.
  const boxes = await screen.evaluate(node => {
    const box = element => element.getBoundingClientRect();
    return { title: box(node.querySelector('.xp-lobby-title')), sub: box(node.querySelector('.xp-lobby-sub')), card: box(node.querySelector('.xp-lobby-qr-card')), screen: box(node) };
  });
  expect(Math.max(boxes.title.right, boxes.sub.right)).toBeLessThanOrEqual(boxes.card.left);
  expect(boxes.title.top).toBeGreaterThanOrEqual(boxes.screen.top - 1);
  expect(boxes.sub.bottom).toBeLessThanOrEqual(boxes.screen.bottom + 1);
  // Line after line does not fit even at the smallest size: the editor asks for a shorter text.
  await screen.locator('.xp-lobby-sub').fill('Regel\n'.repeat(40).trim());
  await expect(note).toHaveText('Deze tekst past niet op het wachtscherm. Maak de titel of de ondertitel korter.');
  await expect(screen).toHaveAttribute('data-fits', 'false');
  // Short again: full size, with the picture.
  await screen.locator('.xp-lobby-title').fill('Samen sterker');
  await screen.locator('.xp-lobby-sub').fill('Scan de code.');
  await expect(note).toHaveText('Past op de beamer');
  await expect(screen).toHaveAttribute('data-fit', '100');
  await expect(screen.locator('.xp-lobby-art')).toBeVisible();
});

test('a stale "Ga verder met presenteren" on the results page never starts a new presentation', async ({ academyPage: page, academyOrigin, request }) => {
  const { expedition: starter } = await (await request.get(academyOrigin + '/api/academy/starters/wij-teams-live', { headers: AUTH })).json();
  const { expedition } = await (await request.post(academyOrigin + '/api/elearning/expeditions', { headers: AUTH, data: { ...starter, deliveryMode: 'elearning' } })).json();
  const live = '/api/elearning/expeditions/' + expedition.id + '/live-sessions';
  const status = async () => (await (await request.get(academyOrigin + '/api/elearning/expeditions/' + expedition.id + '/live-status', { headers: AUTH })).json()).session;
  const started = await (await request.post(academyOrigin + live, { headers: AUTH, data: {} })).json();
  await page.clock.install();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(academyOrigin + '/expedities/' + expedition.id + '/resultaten');
  const present = page.locator('#academy-report-present');
  await expect(present).toHaveText('Ga verder met presenteren');
  // Stopped elsewhere; the button still stands, but following it checks first and leads nowhere.
  expect((await request.patch(academyOrigin + '/api/elearning/live-sessions/' + started.session.code, { headers: AUTH, data: { status: 'ended' } })).ok()).toBe(true);
  await present.click();
  await expect(present).toBeHidden();
  await expect(page).toHaveURL(/\/resultaten/);
  expect(await status()).toBeNull();

  // Coming back into view asks again, at most once in five seconds.
  const again = await (await request.post(academyOrigin + live, { headers: AUTH, data: {} })).json();
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.clock.fastForward(5_100);
  await expect(present).toHaveText('Ga verder met presenteren');
  await expect(present).toBeVisible();
  // While it runs, the button continues it.
  await present.click();
  await expect(page).toHaveURL(/\/presenteren/);
  await expect(page.locator('.xp-qr-code-big')).toHaveText(again.session.code.slice(0, 3) + ' ' + again.session.code.slice(3));
});

test('the waiting screen fits its texts again once the font arrives, also when the presenter did not wait for it', async ({ academyPage: page, academyOrigin, request }) => {
  const { expedition: starter } = await (await request.get(academyOrigin + '/api/academy/starters/wij-teams-live', { headers: AUTH })).json();
  // The title font arrives as a narrower font. Meanwhile the screen uses General Sans, the next font it names. Both come with
  // the app, so on every machine this title fits at full size once the font is there, and one step smaller before.
  const title = 'Samen sterker worden na pijn in het dagelijks leven '.repeat(8).slice(0, 190).trim();
  const narrow = path.join(__dirname, '..', 'static', 'fonts', 'books', 'comicneue-ComicNeue-Bold.woff2');
  const titleFont = '**/xped-Nohemi-Bold.woff2*';
  const make = async () => (await (await request.post(academyOrigin + '/api/elearning/expeditions', { headers: AUTH, data: {
    ...starter, deliveryMode: 'presentation', startPage: { ...starter.startPage, title: { nl: title, de: '', en: '' } } } })).json()).expedition;
  await page.setViewportSize({ width: 1512, height: 982 });
  const screen = page.locator('.xp-lobby');
  // With its font at once.
  await page.route(titleFont, route => route.fulfill({ path: narrow, contentType: 'font/woff2' }));
  await page.goto(academyOrigin + '/expedities/' + (await make()).id + '/presenteren');
  await expect(screen).toHaveAttribute('data-fit', '100');
  // With its font held back longer than the presenter waits for it.
  await page.goto('about:blank');
  await page.unroute(titleFont);
  let release;
  const held = new Promise(resolve => { release = resolve; });
  await page.route(titleFont, async route => { await held; await route.fulfill({ path: narrow, contentType: 'font/woff2' }); });
  await page.goto(academyOrigin + '/expedities/' + (await make()).id + '/presenteren', { waitUntil: 'commit' });
  await expect(screen).toBeVisible({ timeout: 10_000 });
  await expect(screen).toHaveAttribute('data-fit', '88');
  release();
  await expect(screen).toHaveAttribute('data-fit', '100');
});

test('when a stale "Ga verder met presenteren" goes, the focus goes to Bewerken', async ({ academyPage: page, academyOrigin, request }) => {
  const { expedition: starter } = await (await request.get(academyOrigin + '/api/academy/starters/wij-teams-live', { headers: AUTH })).json();
  const { expedition } = await (await request.post(academyOrigin + '/api/elearning/expeditions', { headers: AUTH, data: { ...starter, deliveryMode: 'elearning' } })).json();
  const live = academyOrigin + '/api/elearning/expeditions/' + expedition.id + '/live-sessions';
  const end = async code => expect((await request.patch(academyOrigin + '/api/elearning/live-sessions/' + code, { headers: AUTH, data: { status: 'ended' } })).ok()).toBe(true);
  const first = await (await request.post(live, { headers: AUTH, data: {} })).json();
  await page.clock.install();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(academyOrigin + '/expedities/' + expedition.id + '/resultaten');
  const present = page.locator('#academy-report-present');
  const edit = page.locator('#academy-report-editor');
  await expect(present).toHaveText('Ga verder met presenteren');
  // From the keyboard: Enter on the button of a presentation that ended meanwhile.
  await end(first.session.code);
  await present.focus();
  await page.keyboard.press('Enter');
  await expect(present).toBeHidden();
  await expect(edit).toBeFocused();
  // While looking elsewhere: the check on coming back hides the focused button.
  const second = await (await request.post(live, { headers: AUTH, data: {} })).json();
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.clock.fastForward(5_100);
  await expect(present).toBeVisible();
  await present.focus();
  await end(second.session.code);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.clock.fastForward(5_100);
  await expect(present).toBeHidden();
  await expect(edit).toBeFocused();
});

test('the editor\'s fit note speaks for the narrowest beamer, as the presenter on a 16:9 screen shows it', async ({ academyPage: page, academyOrigin, request }) => {
  // A title that fits at full size on a wide screen, but not on a beamer of 1280 × 720.
  const title = 'Samen sterker worden na pijn in het dagelijks leven '.repeat(8).slice(0, 210).trim();
  const { expedition } = await openStartPage(page, request, academyOrigin, 'presentation', starter => {
    starter.startPage.title = { nl: title, de: '', en: '' };
  });
  await expect(page.locator('#el-readability-bar .el-beamer-fit')).toHaveText('De tekst staat kleiner om naast de QR-code te passen. Een kortere tekst blijft groot.');
  // The presenter on a laptop of 1512 × 982 indeed makes it smaller.
  await page.setViewportSize({ width: 1512, height: 982 });
  await page.goto(academyOrigin + '/expedities/' + expedition.id + '/presenteren');
  await expect(page.locator('.xp-lobby')).toHaveAttribute('data-fit', '88');
});
