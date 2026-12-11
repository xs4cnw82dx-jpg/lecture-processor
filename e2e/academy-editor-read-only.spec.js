const { test, expect } = require('./helpers/academy-service');

const AUTH = { Authorization: 'Bearer academy-preview-token' };
const COLLEAGUE = { Authorization: 'Bearer academy-preview-editor', 'X-Elearning-Session': 'ses_colleague_tab' };
const AUTHOR_NOTE = 'Foto vervangen door een eigen beeld.';
const SPEAKER_NOTE = 'Vraag de zaal eerst wat ze zelf denken.';

/* A presentation shared with a co-author, who opened it in the editor first and so has the editing turn. The fourth
   step of the first station has notes for colleagues and speaker notes. */
async function courseInColleagueHands(request, origin) {
  const { expedition: starter } = await (await request.get(origin + '/api/academy/starters/wij-teams-live', { headers: AUTH })).json();
  Object.assign(starter.modules[0].steps[3], { authorNotes: AUTHOR_NOTE, presenterNotes: SPEAKER_NOTE });
  const created = await request.post(origin + '/api/elearning/expeditions', { headers: AUTH, data: starter });
  expect(created.ok()).toBe(true);
  const course = (await created.json()).expedition;
  expect((await request.post(origin + '/api/elearning/expeditions/' + course.id + '/sharing', {
    headers: AUTH, data: { action: 'add_member', email: 'editor@example.test', role: 'edit' },
  })).ok()).toBe(true);
  const turn = await (await request.post(origin + '/api/elearning/expeditions/' + course.id + '/lease', {
    headers: COLLEAGUE, data: { action: 'acquire' },
  })).json();
  expect(turn.granted).toBe(true);
  return Object.assign(course, { colleagueTurn: turn.lease_token });
}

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

test('while a co-author edits, every part of the editor opens and scrolls, and nothing changes or is sent', async ({ academyPage: page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const course = await courseInColleagueHands(request, academyOrigin);
  const writes = writesOf(page);
  await page.goto(academyOrigin + '/expedities/' + course.id + '/bewerken');
  const banner = page.locator('#el-lease-banner');
  await expect(banner).toContainText('editor bewerkt deze expeditie');
  await expect(banner).toContainText('Je kunt alles bekijken, maar niets wijzigen.');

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

test('what a co-author saves appears for the reader without a reload', async ({ academyPage: page, academyOrigin, request }) => {
  await page.clock.install();
  await page.setViewportSize({ width: 1280, height: 800 });
  const course = await courseInColleagueHands(request, academyOrigin);
  await page.goto(academyOrigin + '/expedities/' + course.id + '/bewerken');
  await expect(page.locator('#el-lease-banner')).toBeVisible();
  const outline = page.locator('#el-outline');
  await expect(outline).toContainText(course.modules[0].steps[0].title.nl);

  // The co-author renames the first step and saves.
  const saved = await stored(request, academyOrigin, course);
  saved.modules[0].steps[0].title.nl = 'Wat is pijn voor jou?';
  const put = await request.put(academyOrigin + '/api/elearning/expeditions/' + course.id, {
    headers: COLLEAGUE, data: { ...saved, lease_token: course.colleagueTurn, base_revision: saved.revision },
  });
  expect(put.ok()).toBe(true);
  await page.clock.fastForward('00:21');
  await expect(outline.locator('.el-step-row', { hasText: 'Wat is pijn voor jou?' })).toBeVisible();
  await expect(page.locator('#el-mode-edit')).toHaveAttribute('data-read-only', '');
});

test('when the saved version cannot be fetched during a take-over, the editor stays open to read and can try again', async ({ academyPage: page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const course = await courseInColleagueHands(request, academyOrigin);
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
  const first = dialog.getByRole('textbox', { name: 'Item' }).first();
  await expect(first).toHaveValue(balance.data.factors[0].label.nl);
  await first.click();
  await page.keyboard.type('xyz');
  await expect(first).toHaveValue(balance.data.factors[0].label.nl);
  await expect(dialog.getByRole('button', { name: 'Item toevoegen' })).toBeHidden();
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

for (const [language, text] of [['nl', 'Je kunt alles bekijken, maar niets wijzigen.'], ['de', 'Sie können alles ansehen, aber nichts ändern.']]) {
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
