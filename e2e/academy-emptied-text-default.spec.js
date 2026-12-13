// A text on the page that the author empties with the keyboard shows its default again at once, as an empty text does
// when the page opens, and stores nothing; typing in it again works.
const { test, expect } = require('./helpers/academy-service');

const AUTH = { Authorization: 'Bearer academy-preview-token' };

async function openStartPage(page, request, origin, kind) {
  const { expedition: starter } = await (await request.get(origin + '/api/academy/starters/wij-teams-live', { headers: AUTH })).json();
  const created = await request.post(origin + '/api/elearning/expeditions', { headers: AUTH, data: { ...starter, deliveryMode: kind } });
  expect(created.ok()).toBe(true);
  const { expedition } = await created.json();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(origin + '/expedities/' + expedition.id + '/bewerken');
  await page.locator('#el-nav-start-page').click();
  await expect(page.locator('#el-mode-edit')).toHaveJSProperty('inert', false);
  await expect(page.locator('#el-save-state')).toHaveText('Opgeslagen');
  const startPage = async () => (await (await request.get(origin + '/api/elearning/expeditions/' + expedition.id, { headers: AUTH })).json()).expedition.startPage;
  return { startPage };
}

// What an empty text shows in its place: its placeholder, drawn before it while it has no content at all.
const shownDefault = locator => locator.evaluate(node => node.matches(':empty') ? getComputedStyle(node, '::before').content : null);

/* Writes `words` in the text with the keyboard, then takes them out again as an author does: select all, delete, and
   click elsewhere. Checks that the default shows right after deleting and after leaving, and that typing works again. */
async function writeAndEmpty(page, field, value, words, hint) {
  await field.click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type(words);
  await expect.poll(value).toBe(words);
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.press('Backspace');
  await expect.poll(() => shownDefault(field)).toBe(JSON.stringify(hint));
  await expect(field).toBeFocused();
  await page.locator('#el-canvas-crumb').click();
  await expect.poll(() => shownDefault(field)).toBe(JSON.stringify(hint));
  await expect.poll(value).toBe('');
  // Typing in it again works.
  await field.click();
  await page.keyboard.type('Weer');
  await expect(field).toHaveText('Weer');
  await expect.poll(value).toBe('Weer');
}

test('a heading of the start page emptied with the keyboard shows its built-in text again, and stores nothing', async ({ academyPage: page, academyOrigin, request }) => {
  const { startPage } = await openStartPage(page, request, academyOrigin, 'elearning');
  const route = page.locator('#el-canvas-card .xped-route-intro h2');
  await writeAndEmpty(page, route, async () => (await startPage()).routeTitle?.nl, 'Onze route', 'Jouw xPEDitieroute');
});

test('the subtitle emptied with the keyboard shows its hint again, and stores nothing', async ({ academyPage: page, academyOrigin, request }) => {
  const { startPage } = await openStartPage(page, request, academyOrigin, 'elearning');
  const subtitle = page.locator('#el-canvas-card .xped-hero-subtitle');
  await writeAndEmpty(page, subtitle, async () => (await startPage()).subtitle.nl, 'Welkom', 'Schrijf een kort welkomstwoord…');
});

test('the heading above the QR code emptied with the keyboard shows the room\'s words again, and stores nothing', async ({ academyPage: page, academyOrigin, request }) => {
  const { startPage } = await openStartPage(page, request, academyOrigin, 'presentation');
  const heading = page.locator('#el-canvas-card .xp-lobby .xp-qr-heading');
  await writeAndEmpty(page, heading, async () => (await startPage()).scanToJoin?.nl, 'Scan de code', 'Scan met je telefoon');
});
