const { test, expect } = require('./helpers/academy-service');
const Model = require('../static/js/elearning-model');

const AUTH = { Authorization: 'Bearer academy-preview-token' };
const COLLEAGUE = { Authorization: 'Bearer academy-preview-editor', 'X-Elearning-Session': 'ses_colleague_tab' };
const AUTHOR_NOTE = 'Foto vervangen door een eigen beeld.';
const SPEAKER_NOTE = 'Vraag de zaal eerst wat ze zelf denken.';

/* A presentation shared with a co-author. The fourth step of the first station has notes for colleagues and speaker
   notes. */
async function sharedCourse(request, origin) {
  const { expedition: starter } = await (await request.get(origin + '/api/academy/starters/wij-teams-live', { headers: AUTH })).json();
  Object.assign(starter.modules[0].steps[3], { authorNotes: AUTHOR_NOTE, presenterNotes: SPEAKER_NOTE });
  const created = await request.post(origin + '/api/elearning/expeditions', { headers: AUTH, data: starter });
  expect(created.ok()).toBe(true);
  const course = (await created.json()).expedition;
  expect((await request.post(origin + '/api/elearning/expeditions/' + course.id + '/sharing', {
    headers: AUTH, data: { action: 'add_member', email: 'editor@example.test', role: 'edit' },
  })).ok()).toBe(true);
  return course;
}

// The co-author opens the course in the editor of their own and so gets the editing turn, or takes it over.
async function colleagueTakesTurn(request, origin, course, takeover = false) {
  const turn = await (await request.post(origin + '/api/elearning/expeditions/' + course.id + '/lease', {
    headers: COLLEAGUE, data: { action: 'acquire', takeover },
  })).json();
  expect(turn.granted).toBe(true);
  course.colleagueTurn = turn.lease_token;
}

async function courseInColleagueHands(request, origin) {
  const course = await sharedCourse(request, origin);
  await colleagueTakesTurn(request, origin, course);
  return course;
}

// The co-author saves the course with the first step renamed.
async function colleagueRenamesFirstStep(request, origin, course, title) {
  const saved = await stored(request, origin, course);
  saved.modules[0].steps[0].title.nl = title;
  const put = await request.put(origin + '/api/elearning/expeditions/' + course.id, {
    headers: COLLEAGUE, data: { ...saved, lease_token: course.colleagueTurn, base_revision: saved.revision },
  });
  expect(put.ok()).toBe(true);
}

/* Moves the clock in small steps until done() holds. The editor plans each question about the turn after the answer to
   the last one, so one long jump could pass before the next question is planned. */
async function waitWithClock(page, done) {
  await expect.poll(async () => {
    if (await done()) return true;
    await page.clock.fastForward('00:10');
    return done();
  }, { timeout: 15_000 }).toBe(true);
}

// What the editor sends besides the course itself when it saves.
const SAVE_FIELDS = ['lease_token', 'base_revision', 'editedLanguage', 'compactReply'];

async function stored(request, origin, course) {
  return (await (await request.get(origin + '/api/elearning/expeditions/' + course.id, { headers: AUTH })).json()).expedition;
}

// Every request that would change the course; asking for the editing turn is how the editor learns who has it.
function writesOf(page) {
  const writes = [];
  page.on('request', req => {
    if (!['GET', 'HEAD'].includes(req.method()) && !req.url().endsWith('/lease')) writes.push(req.method() + ' ' + new URL(req.url()).pathname);
  });
  return writes;
}

test('while a co-author edits, every part of the editor opens and scrolls, and nothing changes or is sent', async ({ academyPage: page, academyOrigin, request, browserName }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const course = await courseInColleagueHands(request, academyOrigin);
  const writes = writesOf(page);
  await page.goto(academyOrigin + '/expedities/' + course.id + '/bewerken');
  const banner = page.locator('#el-lease-banner');
  await expect(banner).toContainText('editor bewerkt deze expeditie');
  await expect(banner).toContainText('Je kunt alles bekijken en vertalen, maar verder niets wijzigen.');

  // The outline scrolls with the wheel down to the last station, whose steps can be shown.
  const outline = page.locator('#el-outline');
  await outline.hover();
  await page.mouse.wheel(0, 2000);
  await expect.poll(() => outline.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
  const last = course.modules[3];
  const lastStep = last.steps[last.steps.length - 1];
  await outline.locator('.el-step-row', { hasText: lastStep.title.nl }).click();
  await expect(page.locator('#el-canvas-card h1')).toHaveText(lastStep.title.nl);
  await expect(page.locator('#el-canvas-crumb')).toContainText('Station 4');
  // The end cards show, and their page does not ask to click to change a text.
  await page.locator('#el-nav-end-cards').click();
  await expect(page.locator('#el-canvas-card .ec-intro')).toHaveText(/De antwoorden zijn voorbeelden\.$/);
  await expect(page.locator('#el-canvas-card .ec-intro')).not.toContainText('Klik op een titel');

  // Step 4 of the first station shows on the canvas; its title takes no typing.
  const step = course.modules[0].steps[3];
  await outline.locator('.el-step-row', { hasText: step.title.nl }).click();
  const title = page.locator('#el-canvas-card h1');
  await expect(title).toHaveText(step.title.nl);
  await expect(page.locator('#el-canvas-crumb')).toContainText('Stap 4 van 7');
  await title.click();
  await page.keyboard.type('xyz');
  await expect(title).toHaveText(step.title.nl);
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.locator('#el-undo-btn')).toBeDisabled();
  // Nothing on the slide or around it adds, moves or deletes.
  await expect(page.locator('#el-add-module-btn')).toBeHidden();
  await expect(page.locator('#el-canvas-card').getByRole('button', { name: /toevoegen|verwijderen|verplaatsen|dupliceren/i })).toHaveCount(0);

  // Both notes open and can be read, not changed.
  await page.locator('#el-notes-drawer summary').click();
  const authorNotes = page.locator('#el-author-notes');
  await expect(authorNotes).toBeVisible();
  await expect(authorNotes).toHaveValue(AUTHOR_NOTE);
  await authorNotes.click();
  await page.keyboard.type(' En meer.');
  await expect(authorNotes).toHaveValue(AUTHOR_NOTE);
  await page.locator('#el-presenter-notes-drawer summary').click();
  await expect(page.locator('#el-presenter-notes')).toBeVisible();
  await expect(page.locator('#el-presenter-notes')).toHaveValue(SPEAKER_NOTE);

  // Every tab of the settings opens; a field shows its value and keeps it.
  const inspector = page.locator('#el-inspector');
  await inspector.getByRole('tab', { name: 'Station' }).click();
  const stationName = inspector.getByRole('textbox', { name: /Naam van het station/ });
  await expect(stationName).toHaveValue(course.modules[0].title.nl);
  await stationName.click();
  await page.keyboard.type('xyz');
  await expect(stationName).toHaveValue(course.modules[0].title.nl);
  // With the keyboard on it, the field keeps the look of a value that cannot be changed.
  expect(await stationName.evaluate(node => getComputedStyle(node).backgroundColor)).not.toBe('rgb(255, 255, 255)');
  // The switches and choices that follow can be reached with the keyboard, say they are unavailable, and stay as set.
  await page.keyboard.press(browserName === 'webkit' && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab');
  expect(await page.evaluate(() => document.activeElement.getAttribute('aria-disabled'))).toBe('true');
  const visible = inspector.getByRole('switch', { name: /Zichtbaar via de deelnemerslink/ });
  await expect(visible).toHaveAttribute('aria-disabled', 'true');
  const wasVisible = await visible.isChecked();
  await visible.focus();
  await expect(visible).toBeFocused();
  await page.keyboard.press('Space');
  // A click by pointer, which Playwright otherwise holds back on a control that says it is unavailable.
  await visible.click({ force: true });
  expect(await visible.isChecked()).toBe(wasVisible);
  // Keys that only move the page still reach it from there.
  await page.evaluate(() => { window.pageKeys = 0; document.addEventListener('keydown', event => { if (event.key === 'PageDown') window.pageKeys++; }); });
  await visible.focus();
  await page.keyboard.press('PageDown');
  expect(await page.evaluate(() => window.pageKeys)).toBe(1);
  await inspector.getByRole('tab', { name: 'Vormgeving' }).click();
  await expect(inspector.getByRole('button', { name: /Warm zand/ })).toHaveAttribute('aria-pressed', 'true');
  await inspector.getByRole('tab', { name: 'Talen' }).click();
  await expect(page.locator('#el-inspector-body')).toContainText('Talen');

  // The step's settings open too, and lead to the speaker notes.
  await page.getByRole('button', { name: 'Instellingen van deze stap' }).click();
  const stepDialog = page.getByRole('dialog', { name: 'Instellingen van deze stap' });
  await expect(stepDialog).toContainText('Op de beamer');
  await stepDialog.getByRole('button', { name: 'Naar de spreeknotities' }).click();
  await expect(stepDialog).toBeHidden();
  await expect(page.locator('#el-presenter-notes')).toBeFocused();

  // The content language and the preview work as for anyone who reads.
  await page.locator('#el-edit-lang-host .el-dd-trigger').click();
  await page.getByRole('option', { name: /Deutsch/ }).click();
  await expect(page.locator('#el-canvas-crumb')).toContainText('· DE');
  await page.getByRole('tab', { name: 'Voorbeeld' }).click();
  await expect(page.locator('#el-mode-preview')).toBeVisible();
  await expect(page.locator('#el-present-btn')).toBeVisible();

  expect(writes).toEqual([]);
  const saved = await stored(request, academyOrigin, course);
  expect(saved.revision).toBe(course.revision);
  expect(saved.modules[0].steps[3].title.nl).toBe(step.title.nl);
  expect(saved.modules[0].steps[3].authorNotes).toBe(AUTHOR_NOTE);

  // Nothing typed while reading waits in the page either: after taking over, the first save carries only the new edit.
  await page.getByRole('tab', { name: 'Maken' }).click();
  await banner.getByRole('button', { name: 'Bewerking overnemen' }).click();
  await expect(banner).toBeHidden();
  const firstSave = page.waitForRequest(req => req.method() === 'PUT' && new URL(req.url()).pathname === '/api/elearning/expeditions/' + course.id);
  await page.locator('#el-author-notes').fill('Nieuw');
  const sent = JSON.parse((await firstSave).postData());
  SAVE_FIELDS.forEach(field => delete sent[field]);
  const expected = JSON.parse(JSON.stringify(saved));
  expected.modules[0].steps[3].authorNotes = 'Nieuw';
  Model.syncCheckups(expected);
  expect(sent).toEqual(expected);
});

test('taking over the editing turn makes the editor editable again without a reload', async ({ academyPage: page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const course = await courseInColleagueHands(request, academyOrigin);
  const station = course.modules[0];
  await page.goto(academyOrigin + '/expedities/' + course.id + '/bewerken?module=' + station.id + '&step=' + station.steps[3].id);
  const banner = page.locator('#el-lease-banner');
  await expect(banner).toBeVisible();
  await expect(page.locator('#el-author-notes')).not.toBeEditable();

  await banner.getByRole('button', { name: 'Bewerking overnemen' }).click();
  await expect(banner).toBeHidden();
  // The keyboard continues at the workspace, and a screen reader hears that the course can be changed again.
  await expect(page.locator('#el-mode-edit')).toBeFocused();
  await expect(page.locator('#el-outline-live')).toHaveText('Je kunt nu bewerken.');
  await expect(page.locator('#el-add-module-btn')).toBeVisible();
  const title = page.locator('#el-canvas-card h1');
  await title.click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type('Pijn is echt');
  await expect(page.locator('#el-save-state')).toHaveText('Opgeslagen');
  await page.locator('#el-notes-drawer summary').click();
  await page.locator('#el-author-notes').fill('Nieuwe notitie');
  await expect(page.locator('#el-save-state')).toHaveText('Opgeslagen');
  await expect.poll(async () => {
    const step = (await stored(request, academyOrigin, course)).modules[0].steps[3];
    return [step.title.nl, step.authorNotes];
  }).toEqual(['Pijn is echt', 'Nieuwe notitie']);
});

test('what a co-author saves appears for the reader without a reload, and the notice speaks only when the editing turn changes', async ({ academyPage: page, academyOrigin, request }) => {
  await page.clock.install();
  await page.setViewportSize({ width: 1280, height: 800 });
  const course = await courseInColleagueHands(request, academyOrigin);
  const asked = [];
  const fetched = [];
  page.on('request', req => {
    const path = new URL(req.url()).pathname;
    if (path.endsWith('/revision')) asked.push(path);
    if (req.method() === 'GET' && path === '/api/elearning/expeditions/' + course.id) fetched.push(path);
  });
  await page.goto(academyOrigin + '/expedities/' + course.id + '/bewerken');
  const banner = page.locator('#el-lease-banner');
  await expect(banner).toContainText('editor bewerkt deze expeditie');
  const outline = page.locator('#el-outline');
  await expect(outline).toContainText(course.modules[0].steps[0].title.nl);
  // How often the notice, a live region, is written while the course is followed.
  await page.evaluate(() => {
    window.noticeWrites = 0;
    new MutationObserver(records => { window.noticeWrites += records.length; })
      .observe(document.getElementById('el-lease-message'), { childList: true, characterData: true, subtree: true });
  });

  // Nothing changed: the editor asks, and the notice stays as it is.
  await waitWithClock(page, () => asked.length >= 2);
  expect(await page.evaluate(() => window.noticeWrites)).toBe(0);

  // The co-author saves: the renamed step appears where the reader is.
  await colleagueRenamesFirstStep(request, academyOrigin, course, 'Wat is pijn voor jou?');
  const renamed = outline.locator('.el-step-row', { hasText: 'Wat is pijn voor jou?' });
  await waitWithClock(page, async () => await renamed.count() === 1);
  await expect(page.locator('#el-mode-edit')).toHaveAttribute('data-read-only', '');
  expect(await page.evaluate(() => window.noticeWrites)).toBe(0);

  // A hidden tab does not ask.
  await page.evaluate(() => Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }));
  const whileShown = asked.length;
  await page.clock.fastForward('01:05');
  expect(asked.length).toBe(whileShown);
  await page.evaluate(() => { delete document.visibilityState; });
  await waitWithClock(page, () => asked.length > whileShown);

  // The co-author closes the editor: the notice says nobody edits now, and its button takes the turn.
  expect((await request.post(academyOrigin + '/api/elearning/expeditions/' + course.id + '/lease', {
    headers: COLLEAGUE, data: { action: 'release' },
  })).ok()).toBe(true);
  await waitWithClock(page, async () => (await banner.textContent()).includes('Niemand bewerkt deze expeditie nu.'));
  await expect(banner).toHaveAttribute('data-tone', 'info');
  await banner.getByRole('button', { name: 'Bewerken', exact: true }).click();
  await expect(banner).toBeHidden();
  await expect(page.locator('#el-mode-edit')).not.toHaveAttribute('data-read-only', '');
  await expect(page.locator('#el-mode-edit')).toBeFocused();

  // With the editing turn the editor no longer draws a saved version; it only checks that it still has the turn.
  const drawnBefore = fetched.length;
  const checkedBefore = asked.length;
  await waitWithClock(page, () => asked.length > checkedBefore + 1);
  expect(fetched.length).toBe(drawnBefore);
});

test('the course is not replaced while this tab has edits of its own that are not saved', async ({ academyPage: page, academyOrigin, request }) => {
  await page.clock.install();
  await page.setViewportSize({ width: 1280, height: 800 });
  const course = await sharedCourse(request, academyOrigin);
  const station = course.modules[0];
  const fetched = [];
  page.on('request', req => {
    if (req.method() === 'GET' && new URL(req.url()).pathname === '/api/elearning/expeditions/' + course.id) fetched.push(req.url());
  });
  await page.route(url => url.pathname === '/api/elearning/expeditions/' + course.id, route => (
    route.request().method() === 'PUT' ? route.fulfill({ status: 503, json: { error: 'Tijdelijk niet bereikbaar' } }) : route.continue()));
  await page.goto(academyOrigin + '/expedities/' + course.id + '/bewerken?module=' + station.id + '&step=' + station.steps[3].id);
  await expect(page.locator('#el-exp-title')).toBeEnabled();
  await page.locator('#el-notes-drawer summary').click();
  await page.locator('#el-author-notes').fill('Mijn notitie');
  await page.clock.fastForward('00:01');
  await expect(page.locator('#el-save-state')).toHaveText('Niet opgeslagen');

  // The co-author takes over and saves; this tab learns it at its next check of the turn.
  await colleagueTakesTurn(request, academyOrigin, course, true);
  await colleagueRenamesFirstStep(request, academyOrigin, course, 'Wat is pijn voor jou?');
  await page.clock.fastForward('00:41');
  await expect(page.locator('#el-lease-banner')).toContainText('editor bewerkt deze expeditie');
  await expect(page.locator('#el-mode-edit')).toHaveAttribute('data-read-only', '');
  // The reader can hear who has the turn again without fetching the other
  // author's course, either in the revision response or in a separate request.
  fetched.length = 0;
  const [check] = await Promise.all([
    page.waitForResponse(resp => resp.url().endsWith('/revision') && resp.ok() && !resp.request().headers()['x-xped-cursor']),
    page.evaluate(() => window.dispatchEvent(new Event('online'))),
  ]);
  expect(await check.json()).not.toHaveProperty('expedition');
  await page.clock.fastForward('01:05');
  expect(fetched).toEqual([]);
  await expect(page.locator('#el-author-notes')).toHaveValue('Mijn notitie');
  await expect(page.locator('#el-outline')).not.toContainText('Wat is pijn voor jou?');
  await expect(page.getByRole('button', { name: 'Mijn concept downloaden' })).toBeVisible();
});

test('when the turn goes to a co-author, what was open to change the course closes and the editor reads', async ({ academyPage: page, academyOrigin, request }) => {
  await page.clock.install();
  await page.setViewportSize({ width: 1280, height: 800 });
  const course = await sharedCourse(request, academyOrigin);
  const writes = writesOf(page);
  const station = course.modules[0];
  await page.goto(academyOrigin + '/expedities/' + course.id + '/bewerken?module=' + station.id + '&step=' + station.steps[3].id);
  await expect(page.locator('#el-exp-title')).toBeEnabled();
  await page.getByRole('button', { name: 'Blok aan het einde toevoegen' }).click();
  const picker = page.locator('#el-block-picker-dialog');
  await expect(picker).toBeVisible();

  await colleagueTakesTurn(request, academyOrigin, course, true);
  await page.clock.fastForward('00:41');
  await expect(picker).toBeHidden();
  await expect(page.locator('#el-lease-banner')).toContainText('editor bewerkt deze expeditie');
  await expect(page.locator('#el-mode-edit')).toHaveAttribute('data-read-only', '');
  await expect(page.locator('#el-canvas-card h1')).not.toHaveAttribute('contenteditable', /.+/);

  // The station dialog closes as well, when it was open.
  await page.locator('#el-lease-banner').getByRole('button', { name: 'Bewerking overnemen' }).click();
  await expect(page.locator('#el-lease-banner')).toBeHidden();
  await page.getByRole('button', { name: 'Station toevoegen' }).click();
  const recipe = page.locator('#el-module-recipe-dialog');
  await expect(recipe).toBeVisible();
  await colleagueTakesTurn(request, academyOrigin, course, true);
  await page.clock.fastForward('00:41');
  await expect(recipe).toBeHidden();
  await expect(page.locator('#el-mode-edit')).toHaveAttribute('data-read-only', '');
  expect(writes).toEqual([]);
});

test('when the saved version cannot be fetched during a take-over, the editor stays open to read and can try again', async ({ academyPage: page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const course = await courseInColleagueHands(request, academyOrigin);
  // The reader has not received the latest save yet when they take over.
  await page.route(url => url.pathname.endsWith('/revision'), route => route.abort('internetdisconnected'));
  await page.goto(academyOrigin + '/expedities/' + course.id + '/bewerken');
  const banner = page.locator('#el-lease-banner');
  await expect(banner).toBeVisible();
  // The co-author saves, so taking over fetches the saved version; that fetch fails once.
  const saved = await stored(request, academyOrigin, course);
  saved.modules[0].steps[0].title.nl = 'Wat is pijn voor jou?';
  expect((await request.put(academyOrigin + '/api/elearning/expeditions/' + course.id, {
    headers: COLLEAGUE, data: { ...saved, lease_token: course.colleagueTurn, base_revision: saved.revision },
  })).ok()).toBe(true);
  let failures = 1;
  await page.route(url => url.pathname === '/api/elearning/expeditions/' + course.id, route => (
    route.request().method() === 'GET' && failures-- > 0 ? route.fulfill({ status: 503, json: { error: 'Tijdelijk niet bereikbaar' } }) : route.continue()));
  await banner.getByRole('button', { name: 'Bewerking overnemen' }).click();
  await expect(banner).toContainText('Tijdelijk niet bereikbaar');
  const workspace = page.locator('#el-mode-edit');
  await expect(workspace).toHaveJSProperty('inert', false);
  await expect(workspace).toHaveAttribute('data-read-only', '');
  const outline = page.locator('#el-outline');
  await outline.hover();
  await page.mouse.wheel(0, 600);
  await expect.poll(() => outline.evaluate(node => node.scrollTop)).toBeGreaterThan(0);

  await banner.getByRole('button', { name: 'Bewerking overnemen' }).click();
  await expect(banner).toBeHidden();
  await expect(workspace).not.toHaveAttribute('data-read-only', '');
  await expect(outline.locator('.el-step-row', { hasText: 'Wat is pijn voor jou?' })).toBeVisible();
});

test('after an error in the editing notice, the next check says again who edits', async ({ academyPage: page, academyOrigin, request }) => {
  await page.clock.install();
  await page.setViewportSize({ width: 1280, height: 800 });
  const course = await courseInColleagueHands(request, academyOrigin);
  await page.goto(academyOrigin + '/expedities/' + course.id + '/bewerken');
  const banner = page.locator('#el-lease-banner');
  await expect(banner).toContainText('editor bewerkt deze expeditie');
  let failures = 1;
  await page.route(url => url.pathname.endsWith('/lease'), route => (
    failures-- > 0 ? route.fulfill({ status: 503, json: { error: 'Tijdelijk niet bereikbaar' } }) : route.continue()));
  await banner.getByRole('button', { name: 'Bewerking overnemen' }).click();
  await expect(banner).toContainText('Tijdelijk niet bereikbaar');
  await page.clock.fastForward('00:21');
  await expect(banner).toContainText('editor bewerkt deze expeditie');
});

test('the table of balance items opens to read while a co-author edits, and scrolls', async ({ academyPage: page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const course = await courseInColleagueHands(request, academyOrigin);
  const writes = writesOf(page);
  const station = course.modules.find(mod => mod.steps.some(step => step.blocks.some(block => block.type === 'balance_scale')));
  const step = station.steps.find(candidate => candidate.blocks.some(block => block.type === 'balance_scale'));
  const balance = step.blocks.find(block => block.type === 'balance_scale');
  await page.goto(academyOrigin + '/expedities/' + course.id + '/bewerken?module=' + station.id + '&step=' + step.id);
  await expect(page.locator('#el-lease-banner')).toBeVisible();
  await page.locator('[data-wrap-block-id="' + balance.id + '"]').click();
  await page.getByRole('button', { name: 'Items bekijken' }).click();
  const dialog = page.getByRole('dialog', { name: 'Items van de weegschaal' });
  await expect(dialog).toContainText('editor bewerkt deze expeditie');
  // The table is read, so it does not speak of saving or filling in.
  await expect(dialog).toContainText('Grijze tekst is wat deelnemers zien zolang er niets is ingevuld.');
  await expect(dialog).not.toContainText('Wijzigingen worden meteen opgeslagen.');
  const first = dialog.locator('tr[data-factor-id="' + balance.data.factors[0].id + '"]').getByRole('textbox', { name: 'Item' });
  // While reading, the dots show their colour and open nothing.
  await expect(dialog.locator('tbody .xb-dot')).toHaveCount(balance.data.factors.length);
  await expect(dialog.getByRole('button', { name: /^Categorie van / })).toHaveCount(0);
  await expect(first).toHaveValue(balance.data.factors[0].label.nl);
  await first.click();
  await page.keyboard.type('xyz');
  await expect(first).toHaveValue(balance.data.factors[0].label.nl);
  await expect(dialog.getByRole('button', { name: 'Item toevoegen' })).toBeHidden();
  // A list changed directly, as assistive software may do, shows its stored choice again.
  const list = dialog.locator('select[data-read-only]').first();
  const stored = await list.inputValue();
  expect(await list.evaluate(node => {
    node.value = [...node.options].find(option => option.value !== node.value).value;
    node.dispatchEvent(new Event('change', { bubbles: true }));
    return node.value;
  })).toBe(stored);
  const table = dialog.locator('.el-items-scroll');
  await table.hover();
  await page.mouse.wheel(0, 600);
  await expect.poll(() => table.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
  expect(writes).toEqual([]);
});

/* The warning icon of the notice stands in its own column, left of every line of text. */
async function iconClearsText(page) {
  return page.locator('#el-lease-banner').evaluate(banner => {
    const icon = getComputedStyle(banner, '::before');
    const iconRight = banner.getBoundingClientRect().left + banner.clientLeft + parseFloat(icon.left) + parseFloat(icon.width);
    const lines = [...banner.querySelectorAll('.ac-notice-text')].filter(line => line.getClientRects().length);
    return { lines: lines.length, clear: lines.every(line => line.getBoundingClientRect().left >= iconRight + 4) };
  });
}

for (const [language, text] of [['nl', 'Je kunt alles bekijken en vertalen, maar verder niets wijzigen.'], ['de', 'Sie können alles ansehen und übersetzen, aber sonst nichts ändern.']]) {
  test(`the icon of the editing notice stands clear of its text (${language})`, async ({ academyPage: page, academyOrigin, request }) => {
    const course = await courseInColleagueHands(request, academyOrigin);
    await page.context().addCookies([{ name: 'xped-language', value: language, url: academyOrigin }]);
    // On a phone the tip about a laptop joins the notice as a second line.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(academyOrigin + '/expedities/' + course.id + '/bewerken');
    const banner = page.locator('#el-lease-banner');
    await expect(banner).toContainText(text);
    await expect(page.locator('#el-lease-small')).toBeVisible();
    expect(await iconClearsText(page)).toEqual({ lines: 2, clear: true });
    for (const width of [1280, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      expect(await iconClearsText(page)).toEqual({ lines: 2, clear: true });
    }
  });
}
