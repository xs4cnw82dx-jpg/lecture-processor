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
  await openStartPage(page, request, academyOrigin, 'presentation', starter => {
    starter.startPage.title = { nl: '', de: '', en: '' };
    starter.startPage.subtitle = { nl: '', de: '', en: '' };
  });
  await expect(lobby(page).locator('.xp-lobby-title')).toHaveAttribute('data-placeholder', 'Titel op het wachtscherm');
  await expect(lobby(page).locator('.xp-lobby-title')).toHaveText('');
  await expect(lobby(page).locator('.xp-lobby-sub')).toHaveAttribute('data-placeholder', 'Korte tekst onder de titel');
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
