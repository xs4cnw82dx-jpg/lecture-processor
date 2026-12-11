const { test, expect, signIn } = require('./helpers/academy-service');
const Model = require('../static/js/elearning-model');

const AUTH = { Authorization: 'Bearer academy-preview-token' };
const DUTCH = 'DOEL: Uitleg.\nWAT JE ZEGT: "Welkom allemaal."';
const GERMAN = 'ZIEL: Erklärung.\nWAS SIE SAGEN: "Willkommen."';
const TEAM_NOTE = 'Foto vervangen door een eigen beeld.';

/* A presentation in Dutch with German as second language. The first step has Dutch speaker notes, stored as one plain
   text as older courses do, and a note for colleagues; the second step has speaker notes in Dutch and German. */
async function presentation(request, origin) {
  const draft = Model.createExpeditionPreset('blank', 'Notities', 'nl', { academy: true });
  draft.deliveryMode = 'presentation';
  draft.enabledLanguages = ['nl', 'de'];
  const steps = draft.modules[0].steps;
  steps.push(Model.createStep('Tweede stap'));
  steps[0].title = { nl: 'Eerste stap', de: 'Erster Schritt' };
  steps[1].title = { nl: 'Tweede stap', de: 'Zweiter Schritt' };
  Object.assign(steps[0], { presenterNotes: DUTCH, authorNotes: TEAM_NOTE });
  steps[1].presenterNotes = { nl: 'DOEL: Afsluiten.', de: 'ZIEL: Abschluss.' };
  const created = await request.post(origin + '/api/elearning/expeditions', { headers: AUTH, data: draft });
  expect(created.status()).toBe(201);
  const course = (await created.json()).expedition;
  const station = course.modules[0];
  return { course, api: origin + '/api/elearning/expeditions/' + course.id, station, notesKey: step => 'mod.' + station.id + '.stp.' + station.steps[step].id + '.presenterNotes' };
}

async function storedNotes(request, api, step) {
  return (await (await request.get(api, { headers: AUTH })).json()).expedition.modules[0].steps[step].presenterNotes;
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
  const field = page.locator('#el-presenter-notes');
  const shown = page.locator('#el-presenter-notes-source');
  await expect(drawer).toBeVisible();
  if (!(await drawer.evaluate(node => node.open))) await drawer.locator('summary').click();
  await expect(field).toHaveValue(DUTCH);
  await expect(shown).toBeHidden();

  await chooseOption(page, '#el-edit-lang-host', /DE/);
  await expect(field).toHaveValue('');
  await expect(field).toHaveAttribute('lang', 'de');
  await expect(shown).toBeVisible();
  await expect(shown).toHaveAttribute('lang', 'nl');
  await expect(shown).toContainText('Nog niet vertaald');
  await expect(page.locator('#el-presenter-notes-source-text')).toHaveText(DUTCH);

  await field.fill(GERMAN);
  await expect.poll(() => storedNotes(request, api, 0)).toMatchObject({ nl: DUTCH, de: GERMAN });

  await chooseOption(page, '#el-edit-lang-host', /NL/);
  await expect(field).toHaveValue(DUTCH);
  await expect(shown).toBeHidden();
  await chooseOption(page, '#el-edit-lang-host', /DE/);
  await expect(field).toHaveValue(GERMAN);
  await expect(shown).toBeHidden();
});

test('a translator translates speaker notes, reads no notes for colleagues, and the progress for participants stays apart', async ({ academyPage: page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const { api, notesKey } = await presentation(request, academyOrigin);
  const grant = await request.post(api + '/sharing', { headers: AUTH, data: { action: 'create_grant', targetLanguage: 'de' } });
  await page.goto(academyOrigin + (await grant.json()).grant.urlPath);
  const row = page.locator('.el-tr-row[data-field-key="' + notesKey(0) + '"]');
  await expect(row.locator('.el-tr-row-head strong')).toHaveText('Station 1 · Stap 1 · Spreeknotities');
  await expect(row.locator('.el-tr-source')).toHaveText(DUTCH);
  await expect(page.locator('.el-tr-row[data-field-key="' + notesKey(1) + '"] textarea')).toHaveValue('ZIEL: Abschluss.');
  await expect(page.getByText(TEAM_NOTE)).toHaveCount(0);
  const progress = page.locator('#el-tr-progress');
  await expect(progress).toContainText('Spreeknotities: 1 van 2 vertaald');
  const participants = (await progress.textContent()).split(' · ')[0];

  await row.locator('textarea').fill(GERMAN);
  await expect(page.locator('#el-tr-autosave')).toHaveText('Opgeslagen');
  await expect(progress).toContainText('Spreeknotities: 2 van 2 vertaald');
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
  await expect(page.locator('#xc-coverage')).toContainText('Sprechernotizen: 1 von 2 übersetzt');
  const listed = page.locator('.xc-translation-row.is-notes');
  await expect(listed).toHaveCount(1);
  await expect(listed.locator('.xc-tr-kind')).toHaveText('Sprechernotizen');
  await listed.getByRole('link').click();

  const row = page.locator('.el-tr-row[data-field-key="' + notesKey(0) + '"]');
  await expect(row.locator('.el-tr-row-head strong')).toHaveText('Station 1 · Schritt 1 · Sprechernotizen');
  await expect(row.locator('textarea')).toBeFocused();
  await row.locator('textarea').fill(GERMAN);
  await expect.poll(() => storedNotes(request, api, 0)).toMatchObject({ nl: DUTCH, de: GERMAN });
  await expect(page.locator('#el-tr-progress')).toContainText('Sprechernotizen: 2 von 2 übersetzt');
});

test('the presenter screen and the beamer show the notes in the language being presented, and Dutch until translated', async ({ academyPage: page, academyOrigin, request, browser }) => {
  const { course, api } = await presentation(request, academyOrigin);
  const started = await request.post(api + '/live-sessions', { headers: AUTH, data: {} });
  const { session } = await started.json();
  await request.patch(academyOrigin + '/api/elearning/live-sessions/' + session.code, { headers: AUTH, data: { currentSlideIndex: 2 } });

  await page.context().addCookies([{ name: 'xped-language', value: 'de', url: academyOrigin }]);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(academyOrigin + '/expedities/' + course.id + '/presentator');
  const notes = page.locator('#xpn-notes');
  await expect(page.locator('#xpn-slide-number')).toHaveText('Folie 2 von 2');
  await expect(notes).toHaveText('ZIEL: Abschluss.');
  await page.getByRole('button', { name: 'Vorherige Folie' }).click();
  await expect(page.locator('#xpn-slide-number')).toHaveText('Folie 1 von 2');
  // Not translated yet: the Dutch notes, in their parts.
  await expect(notes.locator('.xp-note')).toHaveText(['DOEL: Uitleg.', 'WAT JE ZEGT: "Welkom allemaal."']);
  await expect(notes).not.toContainText(TEAM_NOTE);

  // A Dutch presenter of the same session reads the Dutch notes.
  const dutch = await browser.newContext({ viewport: { width: 1024, height: 768 } });
  await signIn(dutch, academyOrigin);
  const other = await dutch.newPage();
  await other.goto(academyOrigin + '/expedities/' + course.id + '/presentator');
  await expect(other.locator('#xpn-slide-number')).toHaveText('Dia 1 van 2');
  await expect(other.locator('#xpn-notes .xp-note').first()).toHaveText('DOEL: Uitleg.');
  await other.getByRole('button', { name: 'Volgende dia' }).click();
  await expect(other.locator('#xpn-notes')).toHaveText('DOEL: Afsluiten.');

  // The beamer's own notes follow the same language.
  await page.goto(academyOrigin + '/expedities/' + course.id + '/presenteren');
  await expect(page.locator('#xp-slide-counter')).toHaveText('2 / 2');
  await page.locator('#xp-btn-notes').click();
  await expect(page.locator('#xp-notes-body')).toHaveText('ZIEL: Abschluss.');
  await dutch.close();
});
