const { test, expect, signIn } = require('./helpers/academy-service');
const Model = require('../static/js/elearning-model');

const AUTH = { Authorization: 'Bearer academy-preview-token' };
const DUTCH = 'DOEL: Uitleg.\nWAT JE ZEGT: "Welkom allemaal."';
const GERMAN = 'ZIEL: Erklärung.\nWAS SIE SAGEN: "Willkommen."';
const TEAM_NOTE = 'Foto vervangen door een eigen beeld.';

/* A presentation in Dutch with German as second language. The first step has Dutch speaker notes, stored as one plain
   text as older courses do, and a note for colleagues. The second step has speaker notes in Dutch and German, the
   German ones to be checked after a change in the Dutch ones. The third step has German notes only. */
async function presentation(request, origin) {
  const draft = Model.createExpeditionPreset('blank', 'Notities', 'nl', { academy: true });
  draft.deliveryMode = 'presentation';
  draft.enabledLanguages = ['nl', 'de'];
  const steps = draft.modules[0].steps;
  steps.push(Model.createStep('Tweede stap'), Model.createStep('Derde stap'));
  steps[0].title = { nl: 'Eerste stap', de: 'Erster Schritt' };
  steps[1].title = { nl: 'Tweede stap', de: 'Zweiter Schritt' };
  steps[2].title = { nl: 'Derde stap', de: 'Dritter Schritt' };
  Object.assign(steps[0], { presenterNotes: DUTCH, authorNotes: TEAM_NOTE });
  steps[1].presenterNotes = { nl: 'DOEL: Afsluiten.', de: 'ZIEL: Abschluss.', _review: { de: true } };
  steps[2].presenterNotes = { de: 'ZIEL: Nur Deutsch.' };
  const created = await request.post(origin + '/api/elearning/expeditions', { headers: AUTH, data: draft });
  expect(created.status()).toBe(201);
  const course = (await created.json()).expedition;
  const station = course.modules[0];
  return { course, api: origin + '/api/elearning/expeditions/' + course.id, station, notesKey: step => 'mod.' + station.id + '.stp.' + station.steps[step].id + '.presenterNotes' };
}

async function storedNotes(request, api, step) {
  return (await (await request.get(api, { headers: AUTH })).json()).expedition.modules[0].steps[step].presenterNotes;
}

// Every text participants read gets German, so German is offered to them; the speaker notes stay as they are.
async function offerGerman(request, api) {
  const { expedition } = await (await request.get(api, { headers: AUTH })).json();
  const textUpdates = Object.fromEntries(Model.extractTranslationRows(expedition, 'nl', 'de')
    .filter(row => !row.notes && !row.target.trim()).map(row => [row.key, 'DE ' + row.source]));
  expect((await request.post(api + '/translations', { headers: AUTH, data: { targetLanguage: 'de', textUpdates } })).status()).toBe(200);
}

async function chooseOption(page, host, name) {
  const picker = page.locator(host);
  await picker.getByRole('button').or(picker.getByRole('combobox')).first().click();
  await page.getByRole('option', { name }).click();
}

test('in the German view of Maken the speaker notes field writes German and shows the Dutch notes until then', async ({ academyPage: page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const { course, api, station } = await presentation(request, academyOrigin);
  await page.goto(academyOrigin + '/expedities/' + course.id + '/bewerken?module=' + station.id + '&step=' + station.steps[0].id);
  const drawer = page.locator('#el-presenter-notes-drawer');
  const status = drawer.locator('summary #el-presenter-notes-status');
  const field = page.locator('#el-presenter-notes');
  const shown = page.locator('#el-presenter-notes-source');
  await expect(drawer).toBeVisible();
  await expect(status).toBeHidden();
  if (!(await drawer.evaluate(node => node.open))) await drawer.locator('summary').click();
  await expect(field).toHaveValue(DUTCH);
  await expect(shown).toBeHidden();

  // Opening notes in another language shows the original without extra status badges.
  await drawer.locator('summary').click();
  await expect(drawer).not.toHaveAttribute('open');
  await chooseOption(page, '#el-edit-lang-host', /DE/);
  await expect(status).toBeHidden();
  await drawer.locator('summary').click();
  await expect(field).toHaveValue('');
  await expect(field).toHaveAttribute('lang', 'de');
  await expect(shown).toBeVisible();
  await expect(shown).toHaveAttribute('lang', 'nl');
  await expect(shown.locator('.el-notes-source-label')).toContainText('Nog niet vertaald');
  await expect(page.locator('#el-presenter-notes-source-text')).toHaveText(DUTCH);

  // While typing, the Dutch notes stay in view as the text being translated.
  await field.fill(GERMAN);
  await expect(shown.locator('.el-notes-source-label')).toHaveText('Brontekst · NL');
  await expect(status).toBeHidden();
  await expect.poll(() => storedNotes(request, api, 0)).toMatchObject({ nl: DUTCH, de: GERMAN });

  await chooseOption(page, '#el-edit-lang-host', /NL/);
  await expect(field).toHaveValue(DUTCH);
  await expect(shown).toBeHidden();
  await chooseOption(page, '#el-edit-lang-host', /DE/);
  await expect(field).toHaveValue(GERMAN);
  await expect(shown).toBeHidden();
  await expect(status).toBeHidden();

  // When the original changed, show it alongside the previous German text.
  await page.locator('.el-step-row').nth(1).click();
  await expect(field).toHaveValue('ZIEL: Abschluss.');
  await expect(status).toBeHidden();
  await expect(shown).toBeVisible();
  await expect(shown.locator('.el-notes-source-label')).toHaveText('Brontekst · NL');
  await expect(page.locator('#el-presenter-notes-source-text')).toHaveText('DOEL: Afsluiten.');

  // In the course's own language, notes in another language only are no translation to wait for.
  await chooseOption(page, '#el-edit-lang-host', /NL/);
  await page.locator('.el-step-row').nth(2).click();
  await expect(field).toHaveValue('');
  await expect(shown).toBeHidden();
  await expect(status).toBeHidden();
});

test('a translator translates speaker notes, reads no notes for colleagues, and the progress for participants stays apart', async ({ academyPage: page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const { api, notesKey } = await presentation(request, academyOrigin);
  const grant = await request.post(api + '/sharing', { headers: AUTH, data: { action: 'create_grant', targetLanguage: 'de' } });
  await page.goto(academyOrigin + (await grant.json()).grant.urlPath);
  const row = page.locator('.el-tr-row[data-field-key="' + notesKey(0) + '"]');
  await expect(row.locator('.el-tr-row-head strong')).toHaveText('Station 1 · Stap 1 · Spreeknotities');
  await expect(row.locator('.el-tr-source')).toHaveText(DUTCH);
  const previous = page.locator('.el-tr-row[data-field-key="' + notesKey(1) + '"]');
  await expect(previous.locator('textarea')).toHaveValue('');
  await expect(previous.getByText('ZIEL: Abschluss.')).toBeVisible();
  await expect(page.getByText(TEAM_NOTE)).toHaveCount(0);
  const progress = page.locator('#el-tr-progress');
  await expect(progress).toContainText(' · Spreeknotities: 1 / 3');
  const participants = (await progress.textContent()).split(' · ')[0];
  expect(participants).toMatch(/^DE: \d+ \/ \d+ vertaald$/);

  await row.locator('textarea').fill(GERMAN);
  await expect(page.locator('#el-tr-autosave')).toHaveText('Opgeslagen');
  await expect(progress).toContainText(' · Spreeknotities: 2 / 3');
  expect((await progress.textContent()).split(' · ')[0]).toBe(participants);
  await expect.poll(() => storedNotes(request, api, 0)).toMatchObject({ nl: DUTCH, de: GERMAN });
  const stored = (await (await request.get(api, { headers: AUTH })).json()).expedition.modules[0].steps[0];
  expect(stored.authorNotes).toBe(TEAM_NOTE);
});

test('an author translates speaker notes in Vertalen, reached from the translations of the course page', async ({ academyPage: page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.context().addCookies([{ name: 'xped-language', value: 'de', url: academyOrigin }]);
  const { course, api, notesKey } = await presentation(request, academyOrigin);
  await page.goto(academyOrigin + '/expedities/' + course.id + '#vertalingen');
  await expect(page.locator('#xc-coverage')).toContainText('Sprechernotizen: 1 von 3 übersetzt');
  // Listed are the notes still to translate or to check; the German-only notes of the third step are done.
  const listed = page.locator('.xc-translation-row.is-notes');
  await expect(listed).toHaveCount(2);
  await expect(listed.first().locator('.xc-tr-kind')).toHaveText('Sprechernotizen');
  await listed.first().getByRole('link').click();

  const row = page.locator('.el-tr-row[data-field-key="' + notesKey(0) + '"]');
  await expect(row.locator('.el-tr-row-head strong')).toHaveText('Station 1 · Schritt 1 · Sprechernotizen');
  await expect(row.locator('textarea')).toBeFocused();
  await row.locator('textarea').fill(GERMAN);
  await expect.poll(() => storedNotes(request, api, 0)).toMatchObject({ nl: DUTCH, de: GERMAN });
  await expect(page.locator('#el-tr-progress')).toContainText('Sprechernotizen: 2 / 3');
});

test('a German presenter of a course not yet offered in German reads the Dutch notes beside the Dutch slides', async ({ academyPage: page, academyOrigin, request }) => {
  const { course, api } = await presentation(request, academyOrigin);
  const { session } = await (await request.post(api + '/live-sessions', { headers: AUTH, data: {} })).json();
  await request.patch(academyOrigin + '/api/elearning/live-sessions/' + session.code, { headers: AUTH, data: { currentSlideIndex: 2 } });
  await page.context().addCookies([{ name: 'xped-language', value: 'de', url: academyOrigin }]);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(academyOrigin + '/expedities/' + course.id + '/presentator');
  await expect(page.locator('#xpn-slide-number')).toHaveText('Folie 2 von 3');
  await expect(page.locator('#xpn-slide-title')).toHaveText('Tweede stap');
  await expect(page.locator('#xpn-notes')).toHaveText('DOEL: Afsluiten.');
  await expect(page.locator('#xpn-notes')).toHaveAttribute('lang', 'nl');
  await expect(page.locator('#xpn-notes-state')).toBeHidden();
});

test('the presenter screen and the beamer show the notes in the language of the slides and say when they are not', async ({ academyPage: page, academyOrigin, request, browser }) => {
  const { course, api } = await presentation(request, academyOrigin);
  await offerGerman(request, api);
  const { session, expedition } = await (await request.post(api + '/live-sessions', { headers: AUTH, data: {} })).json();
  expect(expedition.enabledLanguages).toEqual(['nl', 'de']);
  await request.patch(academyOrigin + '/api/elearning/live-sessions/' + session.code, { headers: AUTH, data: { currentSlideIndex: 3 } });

  await page.context().addCookies([{ name: 'xped-language', value: 'de', url: academyOrigin }]);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(academyOrigin + '/expedities/' + course.id + '/presentator');
  const notes = page.locator('#xpn-notes');
  const state = page.locator('#xpn-notes-state');
  await expect(page.locator('#xpn-slide-number')).toHaveText('Folie 3 von 3');
  await expect(page.locator('#xpn-slide-title')).toHaveText('Dritter Schritt');
  await expect(notes).toHaveText('ZIEL: Nur Deutsch.');
  await expect(notes).toHaveAttribute('lang', 'de');
  await expect(state).toBeHidden();
  await page.getByRole('button', { name: 'Vorherige Folie' }).click();
  await expect(page.locator('#xpn-slide-title')).toHaveText('Zweiter Schritt');
  await expect(notes).toHaveText('ZIEL: Abschluss.');
  await expect(state).toHaveText('Die niederländischen Notizen wurden geändert');
  await expect(state).toHaveAttribute('data-tone', 'review');
  await page.getByRole('button', { name: 'Vorherige Folie' }).click();
  await expect(page.locator('#xpn-slide-title')).toHaveText('Erster Schritt');
  // Not translated yet: the Dutch notes, in their parts, and a line that says so.
  await expect(notes.locator('.xp-note')).toHaveText(['DOEL: Uitleg.', 'WAT JE ZEGT: "Welkom allemaal."']);
  await expect(notes).toHaveAttribute('lang', 'nl');
  await expect(state).toHaveText('Noch nicht übersetzt · NL');
  await expect(state).toHaveAttribute('data-tone', 'missing');
  await expect(notes).not.toContainText(TEAM_NOTE);

  // A Dutch presenter of the same session reads the Dutch notes.
  const dutch = await browser.newContext({ viewport: { width: 1024, height: 768 } });
  await signIn(dutch, academyOrigin);
  const other = await dutch.newPage();
  await other.goto(academyOrigin + '/expedities/' + course.id + '/presentator');
  await expect(other.locator('#xpn-slide-number')).toHaveText('Dia 1 van 3');
  await expect(other.locator('#xpn-notes .xp-note').first()).toHaveText('DOEL: Uitleg.');
  await expect(other.locator('#xpn-notes-state')).toBeHidden();
  await other.getByRole('button', { name: 'Volgende dia' }).click();
  await expect(other.locator('#xpn-notes')).toHaveText('DOEL: Afsluiten.');
  await expect(other.locator('#xpn-notes-state')).toBeHidden();
  // Slides in the course's own language wait for no translation, also when only German notes were written.
  await other.getByRole('button', { name: 'Volgende dia' }).click();
  await expect(other.locator('#xpn-notes')).toHaveText('ZIEL: Nur Deutsch.');
  await expect(other.locator('#xpn-notes')).toHaveAttribute('lang', 'de');
  await expect(other.locator('#xpn-notes-state')).toBeHidden();
  await dutch.close();

  // The beamer's own notes follow the same language.
  await page.goto(academyOrigin + '/expedities/' + course.id + '/presenteren');
  await expect(page.locator('#xp-slide-counter')).toHaveText('3 / 3');
  await page.locator('#xp-btn-notes').click();
  await expect(page.locator('#xp-notes-body')).toHaveText('ZIEL: Nur Deutsch.');
  await expect(page.locator('#xp-notes-body')).toHaveAttribute('lang', 'de');
});
