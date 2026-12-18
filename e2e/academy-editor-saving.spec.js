const { test, expect } = require('./helpers/academy-service');
const Model = require('../static/js/elearning-model');

const AUTH = { Authorization: 'Bearer academy-preview-token' };

// A course on the isolated server with one station and one step holding these blocks.
async function createCourse(request, origin, title, blocks = [], change) {
  const draft = Model.createExpeditionPreset('blank', title, 'nl');
  draft.modules[0].steps[0].blocks = blocks;
  if (change) change(draft);
  const created = await request.post(origin + '/api/elearning/expeditions', { headers: AUTH, data: draft });
  expect(created.ok()).toBeTruthy();
  return (await created.json()).expedition;
}

async function stored(request, origin, id) {
  return (await (await request.get(origin + '/api/elearning/expeditions/' + id, { headers: AUTH })).json()).expedition;
}

async function openStep(page, origin, course) {
  await page.setViewportSize({ width: 1440, height: 900 });
  const station = course.modules[0];
  await page.goto(origin + '/expedities/' + course.id + '/bewerken?module=' + station.id + '&step=' + station.steps[0].id);
  await expect(page.locator('#el-exp-title')).toBeEnabled();
}

function block(type, change) {
  const made = Model.createBlock(type);
  if (change) change(made.data, made);
  return made;
}

test('the number of a figure card saves as typed on the slide and in the settings, which keep the keyboard', async ({ academyPage: page, academyOrigin, request }) => {
  const figure = block('stat_highlight');
  const course = await createCourse(request, academyOrigin, 'Cijfers', [figure]);
  await openStep(page, academyOrigin, course);
  const status = page.locator('#el-save-state');
  const number = page.locator('#el-canvas-card .xped-stat-value');
  await number.click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type('45%');
  await expect(status).toHaveText('Opgeslagen');
  await expect.poll(async () => (await stored(request, academyOrigin, course.id)).modules[0].steps[0].blocks[0].data.value).toBe('45%');

  // A paste that ends in an emoji is cut by character, never in half of one.
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.insertText('x'.repeat(23) + '😀😀');
  await expect(number).toHaveText('x'.repeat(23) + '😀');
  await expect(status).toHaveText('Opgeslagen');
  await expect.poll(async () => (await stored(request, academyOrigin, course.id)).modules[0].steps[0].blocks[0].data.value).toBe('x'.repeat(23) + '😀');
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type('45%');
  await expect(status).toHaveText('Opgeslagen');

  await page.locator('[data-insp=block]').click();
  const field = page.locator('#el-inspector').getByRole('textbox', { name: 'Cijfer of percentage' });
  await expect(field).toHaveValue('45%');
  await field.fill('');
  await field.pressSequentially('7 van 10');
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('7 van 10');
  await expect(number).toHaveText('7 van 10');
  // The server keeps 24 characters; the field stops there too.
  await field.fill('1234567890123456789012345');
  await expect(field).toHaveValue('123456789012345678901234');
  const bar = page.locator('#el-inspector').getByRole('textbox', { name: 'Balkpercentage (0-100)' });
  await bar.fill('');
  await bar.pressSequentially('45');
  await expect(bar).toBeFocused();
  await expect(bar).toHaveValue('45');
  await expect(status).toHaveText('Opgeslagen');
  const saved = (await stored(request, academyOrigin, course.id)).modules[0].steps[0].blocks[0].data;
  expect(saved).toMatchObject({ value: '123456789012345678901234', percent: 45 });
});

test('table cells stop at the length the server keeps, and a refused save names and opens the field', async ({ academyPage: page, academyOrigin, request }) => {
  const table = block('data_table', data => { data.rows[0].values = ['enkel', 'twee']; });
  const course = await createCourse(request, academyOrigin, 'Tabelroute', [table]);
  await openStep(page, academyOrigin, course);
  const status = page.locator('#el-save-state');
  await page.locator('#el-canvas-card [data-wrap-block-id="' + table.id + '"]').click({ position: { x: 4, y: 4 } });
  await page.locator('[data-insp=block]').click();
  const inspector = page.locator('#el-inspector');
  const paste = inspector.getByRole('textbox', { name: 'Plak een tabel uit Excel' });
  // Column names keep up to 400 characters, cells 40.
  const longName = 'Aantal patiënten in de eerste behandelweek';
  await paste.fill('Groep\t' + longName + '\tProcent\nPatiënten\t' + 'x'.repeat(60) + '\t12');
  await expect(page.getByText('Deze tekst kan hoogstens 40 tekens hebben.')).toBeVisible();
  await expect(status).toHaveText('Opgeslagen');
  let data = (await stored(request, academyOrigin, course.id)).modules[0].steps[0].blocks[0].data;
  expect(data.columns[0].label.nl).toBe(longName);
  expect(data.rows[0].values).toEqual(['x'.repeat(40), '12']);
  const cell = inspector.getByRole('textbox', { name: 'Procent' });
  await cell.fill('y'.repeat(41));
  await expect(cell).toHaveValue('y'.repeat(40));
  await expect(status).toHaveText('Opgeslagen');

  // A value the editor cannot catch, such as one from an older editor, is named by the server.
  const endpoint = '**/api/elearning/expeditions/' + course.id;
  await page.route(endpoint, async route => {
    if (route.request().method() !== 'PUT') return route.continue();
    const body = route.request().postDataJSON();
    body.modules[0].steps[0].blocks[0].data.rows[0].values[1] = 'z'.repeat(41);
    return route.continue({ postData: JSON.stringify(body) });
  });
  const title = page.locator('#el-canvas-card .xped-step-title');
  await title.click();
  await page.keyboard.type(' en meer');
  const notice = page.locator('#el-notice-save');
  await expect(notice).toHaveAttribute('role', 'alert');
  await expect(notice).toHaveAttribute('data-tone', 'error');
  await expect(notice).toContainText('Een tekst is te lang om op te slaan: 41 tekens, hoogstens 40.');
  await expect(status).toHaveText('Niet opgeslagen');
  await expect(cell).toBeFocused();
  await expect(cell).toHaveAttribute('aria-invalid', 'true');
  await expect(cell).toHaveAccessibleDescription('Een tekst is te lang om op te slaan: 41 tekens, hoogstens 40. Maak hem korter, dan wordt weer opgeslagen.');
  await expect(notice.getByRole('button', { name: 'Toon het veld' })).toBeVisible();
  await page.unroute(endpoint);
  await page.locator('#el-save-retry').click();
  await expect(status).toHaveText('Opgeslagen');
  await expect(notice).toHaveCount(0);
  await expect(cell).not.toHaveAttribute('aria-invalid', 'true');
  data = (await stored(request, academyOrigin, course.id)).modules[0].steps[0];
  expect(data.title.nl).toContain(' en meer');
});

test('a save after a translator saved merges and stores both without a reload', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await createCourse(request, academyOrigin, 'Samen bewerken', [], draft => { draft.enabledLanguages = ['nl', 'de']; });
  await openStep(page, academyOrigin, course);
  const translated = await request.post(academyOrigin + '/api/elearning/expeditions/' + course.id + '/translations', {
    headers: AUTH, data: { targetLanguage: 'de', textUpdates: { 'startPage.title': 'Gemeinsam bearbeiten' } },
  });
  expect(translated.ok()).toBeTruthy();
  const conflicts = [];
  page.on('response', response => { if (response.request().method() === 'PUT' && response.status() === 409) conflicts.push(response.url()); });
  const title = page.locator('#el-canvas-card .xped-step-title');
  await title.click();
  await page.keyboard.press('End');
  await page.keyboard.type(' twee');
  await expect(page.locator('#el-save-state')).toHaveText('Opgeslagen');
  expect(conflicts).toHaveLength(1);
  await expect(page.locator('#el-notice-save')).toHaveCount(0);
  await expect(page.locator('#el-lease-banner')).toBeHidden();
  const saved = await stored(request, academyOrigin, course.id);
  expect(saved.startPage.title.de).toBe('Gemeinsam bearbeiten');
  expect(saved.modules[0].steps[0].title.nl).toMatch(/ twee$/);
});

test('leaving right after a translator saved waits for the merged save and goes without a question', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await createCourse(request, academyOrigin, 'Snel na vertaling', [], draft => { draft.enabledLanguages = ['nl', 'de']; });
  await openStep(page, academyOrigin, course);
  expect((await request.post(academyOrigin + '/api/elearning/expeditions/' + course.id + '/translations', {
    headers: AUTH, data: { targetLanguage: 'de', textUpdates: { 'startPage.title': 'Schnell weg' } },
  })).ok()).toBeTruthy();
  const saves = [];
  page.on('response', response => { if (response.request().method() === 'PUT') saves.push(response.status()); });
  const dialogs = [];
  page.on('dialog', dialog => { dialogs.push(dialog.type()); dialog.dismiss(); });
  const title = page.locator('#el-canvas-card .xped-step-title');
  await title.click();
  await page.keyboard.press('End');
  await page.keyboard.type(' weg');
  await page.locator('#el-back-link').click();
  await expect(page).toHaveURL(academyOrigin + '/expedities/' + course.id);
  expect(saves).toEqual([409, 200]);
  expect(dialogs).toEqual([]);
  const saved = await stored(request, academyOrigin, course.id);
  expect(saved.modules[0].steps[0].title.nl).toMatch(/ weg$/);
  expect(saved.startPage.title.de).toBe('Schnell weg');
});

test('every way out saves first: Presenteren right after typing opens the beamer with the edit and no browser question', async ({ academyPage: page, academyOrigin, request }) => {
  // Presenteren is there for a course that is presented.
  const course = await createCourse(request, academyOrigin, 'Snel weg', [], draft => { draft.deliveryMode = 'presentation'; });
  await openStep(page, academyOrigin, course);
  const dialogs = [];
  page.on('dialog', dialog => { dialogs.push(dialog.type()); dialog.dismiss(); });
  const title = page.locator('#el-canvas-card .xped-step-title');
  await title.click();
  await page.keyboard.press('End');
  await page.keyboard.type(' snel');
  await page.locator('#el-present-btn').click();
  await expect(page).toHaveURL(/\/presenteren/);
  expect(dialogs).toEqual([]);
  expect((await stored(request, academyOrigin, course.id)).modules[0].steps[0].title.nl).toMatch(/ snel$/);
});

test('a page that goes away sends its pending save at once, in a request that outlives the page', async ({ academyPage: page, academyOrigin, request }) => {
  await page.addInitScript(() => {
    const send = window.fetch;
    window.sentSaves = [];
    window.fetch = (url, options) => {
      if (options && options.method === 'PUT') window.sentSaves.push(Boolean(options.keepalive));
      return send(url, options);
    };
  });
  const course = await createCourse(request, academyOrigin, 'Weg op de telefoon');
  await openStep(page, academyOrigin, course);
  const title = page.locator('#el-canvas-card .xped-step-title');
  await title.click();
  await page.keyboard.press('End');
  await page.keyboard.type(' later');
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect.poll(() => page.evaluate(() => window.sentSaves)).toEqual([true]);
  await expect.poll(async () => (await stored(request, academyOrigin, course.id)).modules[0].steps[0].title.nl).toMatch(/ later$/);
});

test('a page that goes away while a save is under way sends its newest edits beside it', async ({ academyPage: page, academyOrigin, request }) => {
  await page.addInitScript(() => {
    const send = window.fetch;
    window.sentSaves = [];
    window.fetch = (url, options) => {
      if (options && options.method === 'PUT') window.sentSaves.push(Boolean(options.keepalive));
      return send(url, options);
    };
  });
  const course = await createCourse(request, academyOrigin, 'Weg tijdens opslaan');
  let release;
  const held = new Promise(resolve => { release = resolve; });
  let first = true;
  await page.route('**/api/elearning/expeditions/' + course.id, async route => {
    if (route.request().method() === 'PUT' && first) { first = false; await held; }
    return route.continue();
  });
  await openStep(page, academyOrigin, course);
  const title = page.locator('#el-canvas-card .xped-step-title');
  await title.click();
  await page.keyboard.press('End');
  await page.keyboard.type(' een');
  await expect.poll(() => page.evaluate(() => window.sentSaves)).toEqual([false]);
  await page.keyboard.type(' twee');
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })));
  await expect.poll(() => page.evaluate(() => window.sentSaves)).toEqual([false, true]);
  await expect.poll(async () => (await stored(request, academyOrigin, course.id)).modules[0].steps[0].title.nl).toMatch(/ een twee$/);
  // The earlier save then meets the newer revision, takes the turn again and merges; nothing is lost.
  release();
  await expect(page.locator('#el-save-state')).toHaveText('Opgeslagen');
  expect((await stored(request, academyOrigin, course.id)).modules[0].steps[0].title.nl).toMatch(/ een twee$/);
});

test('a tab hidden while a save is under way saves its newest edits after that save', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await createCourse(request, academyOrigin, 'Verborgen tijdens opslaan');
  let release;
  const held = new Promise(resolve => { release = resolve; });
  let first = true;
  const answers = [];
  await page.route('**/api/elearning/expeditions/' + course.id, async route => {
    if (route.request().method() !== 'PUT') return route.continue();
    // The first save reaches the server; only its answer waits.
    const response = await route.fetch();
    answers.push(response.status());
    if (first) { first = false; await held; }
    return route.fulfill({ response });
  });
  await openStep(page, academyOrigin, course);
  const title = page.locator('#el-canvas-card .xped-step-title');
  await title.click();
  await page.keyboard.press('End');
  await page.keyboard.type(' een');
  await expect.poll(async () => (await stored(request, academyOrigin, course.id)).modules[0].steps[0].title.nl).toMatch(/ een$/);
  await page.keyboard.type(' twee');
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  release();
  await expect.poll(async () => (await stored(request, academyOrigin, course.id)).modules[0].steps[0].title.nl).toMatch(/ een twee$/);
  await expect(page.locator('#el-save-state')).toHaveText('Opgeslagen');
  expect(answers).toEqual([200, 200]);
});

test('translations go out once when a page is hidden and then goes away, and never beside a translation save', async ({ academyPage: page, academyOrigin, request }) => {
  await page.addInitScript(() => {
    const send = window.fetch;
    window.sentTranslations = [];
    window.fetch = (url, options) => {
      if (String(url).endsWith('/translations') && options && options.method === 'POST') window.sentTranslations.push(Boolean(options.keepalive));
      return send(url, options);
    };
  });
  const course = await createCourse(request, academyOrigin, 'Vertalen onderweg', [], draft => { draft.enabledLanguages = ['nl', 'de']; });
  let release;
  const held = new Promise(resolve => { release = resolve; });
  let first = true;
  await page.route('**/api/elearning/expeditions/' + course.id + '/translations', async route => {
    if (first) { first = false; await held; }
    return route.continue();
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(academyOrigin + '/expedities/' + course.id + '/bewerken?modus=vertalen&taal=de&filter=alle');
  const field = page.locator('[data-field-key="startPage.title"] textarea');
  await field.fill('Erste Fassung');
  await expect.poll(() => page.evaluate(() => window.sentTranslations)).toEqual([false]);
  // Going away while that save is under way sends nothing beside it: it could arrive after the newer text.
  await field.fill('Zweite Fassung');
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })));
  release();
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
  await expect.poll(() => page.evaluate(() => window.sentTranslations)).toEqual([false, false]);
  await expect.poll(async () => (await stored(request, academyOrigin, course.id)).startPage.title.de).toBe('Zweite Fassung');
  // Hidden, then gone: the text goes out once, in a request that outlives the page.
  await field.fill('Dritte Fassung');
  // The browser fires the two events as separate tasks.
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })));
  await expect.poll(async () => (await stored(request, academyOrigin, course.id)).startPage.title.de).toBe('Dritte Fassung');
  expect(await page.evaluate(() => window.sentTranslations)).toEqual([false, false, true]);
});

test('Escape closes an open section, then lets go of the chosen block, and never leaves the editor', async ({ academyPage: page, academyOrigin, request }) => {
  const text = block('richtext');
  const course = await createCourse(request, academyOrigin, 'Escape-route', [text]);
  await openStep(page, academyOrigin, course);
  const url = page.url();
  const wrap = page.locator('[data-wrap-block-id="' + text.id + '"]');
  await wrap.click({ position: { x: 4, y: 4 } });
  await expect(wrap).toHaveClass(/is-selected/);
  await page.locator('[data-insp=block]').click();
  const more = page.locator('#el-inspector details.el-more-options');
  await more.locator('summary').click();
  await expect(more).toHaveAttribute('open', '');
  await page.keyboard.press('Escape');
  await expect(more).not.toHaveAttribute('open', '');
  await expect(more.locator('summary')).toBeFocused();
  await expect(wrap).toHaveClass(/is-selected/);
  await wrap.getByRole('button', { name: 'Blokeigenschappen' }).focus();
  // The first Escape closes the tooltip of the focused button, the next lets go of the block.
  await expect(page.getByRole('tooltip')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('tooltip')).toBeHidden();
  await expect(wrap).toHaveClass(/is-selected/);
  await page.keyboard.press('Escape');
  await expect(wrap).not.toHaveClass(/is-selected/);
  await expect(wrap).toBeFocused();
  await page.keyboard.press('Escape');
  expect(page.url()).toBe(url);
});

test('steps and stations with answers ask first, the last station stays, and focus stays on a toggled switch', async ({ academyPage: page, academyOrigin, request }) => {
  const question = block('myth_fact', data => { data.statement = Model.loc('Rust helpt altijd', '', ''); });
  const course = await createCourse(request, academyOrigin, 'Met antwoorden', [question], draft => {
    draft.modules[0].steps.push(Model.createStep('Tweede stap', 'Second step'));
    draft.modules.push(Model.createModule('blank', 1));
  });
  const { share } = await (await request.post(academyOrigin + '/api/elearning/expeditions/' + course.id + '/sharing', {
    headers: AUTH, data: { action: 'update_public', enabled: true, collectResponses: true },
  })).json();
  const open = academyOrigin + '/api/elearning/public/' + share.token;
  const { collectionVersion } = (await (await request.get(open)).json()).expedition.shareOptions;
  const answer = { sessionId: 'lrn_station_1', consent: true, collectionVersion, answers: { [question.id]: 'myth' } };
  expect((await request.post(open + '/responses', { data: answer })).ok()).toBe(true);
  await openStep(page, academyOrigin, course);
  const inspector = page.locator('#el-inspector');
  await page.locator('[data-insp=step]').click();

  const visible = inspector.getByRole('switch', { name: 'Zichtbaar via de deelnemerslink' });
  await visible.focus();
  await page.keyboard.press('Space');
  await expect(visible).not.toBeChecked();
  await expect(visible).toBeFocused();

  await inspector.getByRole('button', { name: 'Stap verwijderen' }).click();
  const stepWarning = page.getByRole('dialog', { name: 'Stap met antwoorden verwijderen?' });
  await expect(stepWarning).toContainText('1 deelnemer heeft vragen in deze stap beantwoord');
  await stepWarning.getByRole('button', { name: 'Annuleren' }).click();
  await expect(page.locator('.el-step-row')).toHaveCount(3);

  await inspector.getByRole('button', { name: 'Station verwijderen' }).click();
  const stationWarning = page.getByRole('dialog', { name: 'Station verwijderen?' });
  // Moving the steps keeps the answers; deleting them as well warns first.
  await stationWarning.getByRole('radio', { name: 'Samen met het station verwijderen' }).check();
  await expect(stationWarning).toContainText('1 deelnemer heeft vragen in dit station beantwoord');
  await stationWarning.getByRole('button', { name: 'Station verwijderen' }).click();
  await expect(page.locator('.el-step-row')).toHaveCount(1);
  await expect(page.locator('#el-nav-start-page')).toBeFocused();

  await page.locator('.el-step-row').first().click();
  await page.locator('[data-insp=step]').click();
  await expect(inspector.getByRole('button', { name: 'Station verwijderen' })).toBeDisabled();
  await expect(inspector.locator('.ac-notice').filter({ hasText: 'Een expeditie houdt minstens één station.' })).toBeVisible();
});

test('the course shows how full it is, end cards change nothing by being opened, and a lost turn offers the draft', async ({ academyPage: page, academyOrigin, request }) => {
  await page.clock.install();
  const course = await createCourse(request, academyOrigin, 'Volle route');
  const endpoint = '**/api/elearning/expeditions/' + course.id;
  let full = true;
  await page.route(endpoint, async route => {
    if (route.request().method() !== 'PUT') return route.continue();
    const response = await route.fetch();
    const json = await response.json();
    if (full && json.documentLimit) json.documentBytes = Math.round(json.documentLimit * 0.85);
    return route.fulfill({ response, json });
  });
  await openStep(page, academyOrigin, course);
  await page.locator('#el-nav-end-cards').click();
  await expect(page.locator('#el-canvas-card .ec-page')).toBeVisible();
  await page.locator('#el-nav-start-page').click();
  const title = page.locator('#el-canvas-card h1');
  await title.click();
  await page.keyboard.type(' vol');
  await expect(page.locator('#el-save-state')).toHaveText('Opgeslagen');
  const size = page.locator('#el-notice-size');
  await expect(size).toHaveAttribute('data-tone', 'warning');
  await expect(size).toContainText('Deze expeditie is voor 85% vol.');
  expect((await stored(request, academyOrigin, course.id)).startPage.takeaway).toBeUndefined();
  full = false;
  await page.keyboard.type('!');
  await expect(page.locator('#el-save-state')).toHaveText('Opgeslagen');
  await expect(size).toHaveCount(0);

  // Another browser takes over while an edit is not saved yet: the draft can still be kept.
  await page.unroute(endpoint);
  await page.route(endpoint, route => route.request().method() === 'PUT'
    ? route.fulfill({ status: 503, json: { error: 'Tijdelijk niet bereikbaar' } }) : route.continue());
  await page.keyboard.type('?');
  await expect(page.locator('#el-save-state')).toHaveText('Niet opgeslagen');
  const taken = await request.post(academyOrigin + '/api/elearning/expeditions/' + course.id + '/lease', {
    headers: { ...AUTH, 'X-Elearning-Session': 'ses_other_tab' }, data: { action: 'acquire', takeover: true },
  });
  expect((await taken.json()).granted).toBe(true);
  // Coming back to the tab a while later renews the editing turn at once.
  await page.clock.fastForward('00:20');
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(page.locator('#el-lease-banner')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Mijn concept downloaden' })).toBeVisible();
});

test('a drawing changed while a colleague saved lands in the course, and one that is too long is not put on the slide', async ({ academyPage: page, academyOrigin, request }) => {
  await page.clock.install();
  const sun = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1120 500"><circle cx="560" cy="250" r="100" fill="#FFD617"/></svg>';
  const art = block('custom_visual', data => { data.preset = 'custom-svg'; data.svgMarkup = sun; });
  const course = await createCourse(request, academyOrigin, 'Tekenroute', [art], draft => { draft.enabledLanguages = ['nl', 'de']; });
  await openStep(page, academyOrigin, course);
  await page.locator('[data-wrap-block-id="' + art.id + '"]').click({ position: { x: 4, y: 4 } });
  await page.locator('[data-insp=block]').click();
  await page.getByRole('button', { name: 'Kleuren en teksten' }).click();
  const studio = page.getByRole('dialog', { name: 'Kleuren en teksten' });
  const code = studio.locator('.xd-code');
  const paste = text => code.evaluate((field, value) => {
    field.value = value;
    field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertFromPaste' }));
  }, text);

  // Over the limit once cleaned: the button stays off and says why.
  await paste(sun.replace('</svg>', '<rect width="2" height="2"/>'.repeat(1700) + '</svg>'));
  const apply = studio.getByRole('button', { name: 'Op de dia zetten' });
  await expect(apply).toBeDisabled();
  await expect(studio.getByRole('alert')).toContainText('Deze tekening is te lang om te bewaren: hoogstens 45.000 tekens.');

  // A translator saves meanwhile; coming back to the tab brings in that version.
  expect((await request.post(academyOrigin + '/api/elearning/expeditions/' + course.id + '/translations', {
    headers: AUTH, data: { targetLanguage: 'de', textUpdates: { 'startPage.title': 'Zeichnungen' } },
  })).ok()).toBeTruthy();
  const reloaded = page.waitForResponse(response => response.request().method() === 'GET'
    && response.url().endsWith('/api/elearning/expeditions/' + course.id));
  await page.clock.fastForward('00:20');
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await reloaded;
  await expect(page.locator('#el-exp-title')).toBeEnabled();
  const moon = sun.replace('#FFD617', '#76F6CF');
  await paste(moon);
  await expect(apply).toBeEnabled();
  await apply.click();
  await expect(studio).toBeHidden();
  await expect(page.locator('#el-save-state')).toHaveText('Opgeslagen');
  await expect.poll(async () => (await stored(request, academyOrigin, course.id)).modules[0].steps[0].blocks[0].data.svgMarkup).toContain('#76F6CF');
  expect((await stored(request, academyOrigin, course.id)).startPage.title.de).toBe('Zeichnungen');
});

test('resetting a custom feedback question restores both template languages without reloading', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await createCourse(request, academyOrigin, 'Eigen vraag', [], draft => {
    draft.startPage.feedback = {title: {nl: 'Eigen vraag?'}};
  });
  await openStep(page, academyOrigin, course);
  await page.locator('#el-nav-feedback').click();
  const original = page.locator('.ec-feedback [data-field-key="startPage.feedback.title"]');
  await expect(original).toHaveValue('Eigen vraag?');
  await original.clear();
  await page.locator('#el-mode-tab-translate').click();
  await expect(page.locator('.el-tr-row[data-field-key="startPage.feedback.title"] textarea')).toHaveValue('Wie war diese Expedition für Sie?');
});

test('authors can edit and try the feedback page without activating collection or sending a response', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await createCourse(request, academyOrigin, 'Einde');
  await openStep(page, academyOrigin, course);
  const writes = [];
  page.on('request', req => {
    if (req.method() === 'POST' && /\/(sharing|feedback)(\?|$)/.test(req.url())) writes.push(req.url());
  });
  const button = page.locator('#el-nav-end-cards + #el-nav-feedback');
  await button.click();
  const heading = page.getByLabel('Titel', { exact: true }).and(page.locator('.ec-feedback input'));
  const fields = page.locator('.ec-feedback-fields').locator('input, textarea');
  await expect(fields).toHaveCount(6);
  expect(await fields.evaluateAll(nodes => nodes.map(field => field.value))).toEqual([
    'Hoe was deze expeditie voor jou?', 'Je kiest zelf welke vragen je beantwoordt.',
    'Hoe duidelijk vond je de uitleg?', 'Hoe goed hield de expeditie je aandacht vast?',
    'Wat ging goed en wat kan beter?', 'Bedankt voor je feedback!',
  ]);
  await heading.fill('Wat neem je mee?');
  await page.getByLabel('Bedankje', { exact: true }).fill('Dank voor je tijd!');
  await page.getByRole('button', { name: 'Formulier bekijken' }).click();
  const form = page.locator('.ec-feedback-preview .ac-feedback');
  await expect(form.getByRole('heading')).toHaveText('Wat neem je mee?');
  await form.locator('textarea').fill('Voorbeeld');
  await form.getByRole('button', { name: 'Verstuur feedback' }).click();
  await expect(form).toContainText('Dank voor je tijd!');
  await expect.poll(async () => (await stored(request, academyOrigin, course.id)).startPage.feedback?.thanks?.nl).toBe('Dank voor je tijd!');
  expect(writes).toEqual([]);
  await page.reload();
  await button.click();
  await expect(heading).toHaveValue('Wat neem je mee?');
  await heading.clear();
  await heading.blur();
  await expect(heading).toHaveValue('Hoe was deze expeditie voor jou?');
  await expect.poll(async () => (await stored(request, academyOrigin, course.id)).startPage.feedback.title.nl)
    .toBe('Hoe was deze expeditie voor jou?');
});
