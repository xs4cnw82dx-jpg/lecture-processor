// Drawings in two languages: a section per language on /tekeningen, a linked German version to change the words of,
// a picker that shows the course's own language first, and German learners, phones and the beamer that see German words.
const { test, expect } = require('./helpers/academy-service');
const Model = require('../static/js/elearning-model.js');

const AUTH = { Authorization: 'Bearer academy-preview-token' };
const SUN = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1120 500"><rect width="1120" height="500" fill="#FAF8F4"/>'
  + '<circle cx="560" cy="200" r="110" fill="#FFD617"/><text x="560" y="440" text-anchor="middle" font-size="40" fill="#062940">Zon boven zee</text></svg>';
const SUN_DE = SUN.replace('Zon boven zee', 'Sonne über dem Meer');
const text = (nl, de) => ({ nl, de: de || '', en: '' });

async function drawing(request, origin, fields) {
  const made = await request.post(origin + '/api/academy/drawings', { headers: AUTH, data: fields });
  expect(made.ok(), await made.text()).toBe(true);
  return (await made.json()).drawing;
}
async function builtIn(request, origin, id) {
  await request.get(origin + '/api/academy/drawings?light=1', { headers: AUTH });
  return (await (await request.get(origin + '/api/academy/drawings/' + id, { headers: AUTH })).json()).drawing;
}
const visual = (id, data) => ({ id, type: 'custom_visual', settings: {},
  data: Object.assign({ preset: 'custom-svg', title: text(''), caption: text(''), alt: text('Tekening', 'Zeichnung') }, data) });

/* A course with one step per block. `translated`: every text also in German, so learners get it in German. */
async function course(request, origin, blocks, options = {}) {
  const lang = options.language || 'nl';
  const draft = Model.createExpeditionPreset('blank', 'Tekeningen', lang);
  const first = draft.modules[0].steps[0];
  draft.deliveryMode = 'hybrid';
  draft.defaultLanguage = lang;
  draft.enabledLanguages = options.languages || [lang];
  draft.modules[0].steps = blocks.map((block, index) => Object.assign({}, first, { id: 'stp_' + block.id, title: text('Stap ' + (index + 1)), blocks: [block] }));
  if (lang === 'de') {
    (function german(value) {
      if (!value || typeof value !== 'object') return;
      if (typeof value.nl === 'string') { value.de = value.de || value.nl || ''; value.nl = ''; }
      for (const child of Object.values(value)) german(child);
    })(draft);
  }
  if (options.translated) {
    (function translate(value) {
      if (!value || typeof value !== 'object') return;
      if (typeof value.nl === 'string' && value.nl && !value.de) value.de = 'Deutsch: ' + value.nl;
      for (const child of Object.values(value)) translate(child);
    })(draft);
  }
  const made = await request.post(origin + '/api/elearning/expeditions', { headers: AUTH, data: draft });
  expect(made.ok(), await made.text()).toBe(true);
  return (await made.json()).expedition;
}
async function blockData(request, origin, courseId, blockId) {
  const answer = await (await request.get(origin + '/api/elearning/expeditions/' + courseId, { headers: AUTH })).json();
  return (answer.expedition || answer).modules.flatMap(mod => mod.steps).flatMap(step => step.blocks).find(block => block.id === blockId).data;
}

test('the drawings page has a section per language, and a Dutch drawing gets a linked German version to change its words', async ({ academyPage: page, academyOrigin, request }) => {
  const title = 'Zon ' + Date.now();
  const sun = await drawing(request, academyOrigin, { title, svgMarkup: SUN, alt: 'Een gele zon boven de zee.' });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(academyOrigin + '/tekeningen');
  const sections = page.locator('#xd-sections button');
  // The section of the interface's language comes first and is open; the drawings that come with the Academy are in both.
  await expect(sections.first()).toHaveAttribute('aria-pressed', 'true');
  await expect(sections.first()).toContainText('Nederlands');
  await expect(page.locator('.xd-folder', { hasText: 'Plaatjesvraag' })).toContainText('3');
  await sections.filter({ hasText: 'Deutsch' }).click();
  await expect(page.locator('.xd-folder', { hasText: 'Bilderfrage' })).toContainText('3');
  await expect(page.locator('.xd-folder', { hasText: 'Plaatjesvraag' })).toHaveCount(0);
  const german = page.locator('.xd-card', { has: page.locator('strong', { hasText: /^Vom Reiz zum Schmerz$/ }) });
  await expect(german.getByRole('button', { name: /Nederlandse versie/ })).toBeVisible();

  await sections.filter({ hasText: 'Nederlands' }).click();
  const card = page.locator('.xd-card', { has: page.locator('strong', { hasText: title }) });
  const makeGerman = async () => {
    await card.locator('.xd-card-open').click();
    await page.getByRole('dialog', { name: 'Tekening bewerken' }).getByRole('button', { name: 'Duitse versie maken' }).click();
  };
  // The German version opens as a copy with its words, which is what changes; closing it makes nothing.
  await makeGerman();
  const editor = page.getByRole('dialog', { name: 'Duitse versie maken' });
  await expect(editor.locator('.xd-texts')).toHaveAttribute('open', '');
  await editor.getByRole('button', { name: 'Annuleren' }).click();
  await expect(editor).toBeHidden();
  const untouched = await (await request.get(academyOrigin + '/api/academy/drawings?light=1', { headers: AUTH })).json();
  expect(untouched.drawings.find(item => item.id === sun.id).linked).toEqual({});
  expect(untouched.drawings.some(item => (item.linked || {}).nl === sun.id)).toBe(false);

  await makeGerman();
  await editor.getByLabel('Titel').fill('Sonne ' + title);
  const words = editor.getByLabel('Tekst 1');
  await expect(words).toHaveValue('Zon boven zee');
  await words.fill('Sonne über dem Meer');
  await words.press('Tab');
  await expect(editor.locator('.xd-stage svg text')).toHaveText('Sonne über dem Meer');
  await editor.getByRole('button', { name: 'Opslaan' }).click();
  await expect(editor).toBeHidden();
  // Saved, it stands in the German section.
  await expect(sections.filter({ hasText: 'Deutsch' })).toHaveAttribute('aria-pressed', 'true');

  const copy = page.locator('.xd-card', { has: page.locator('strong', { hasText: 'Sonne ' + title }) });
  await expect(copy).toHaveCount(1);
  // Each version shows the other and opens it in its own section.
  await copy.getByRole('button', { name: /Nederlandse versie/ }).click();
  await expect(sections.filter({ hasText: 'Nederlands' })).toHaveAttribute('aria-pressed', 'true');
  const original = page.getByRole('dialog', { name: 'Tekening bewerken' });
  await expect(original.getByLabel('Titel')).toHaveValue(title);
  // A change not saved yet is not lost without asking.
  await original.getByLabel('Titel').fill(title + ' gewijzigd');
  await original.getByRole('button', { name: 'Duitse versie openen' }).click();
  const question = page.getByRole('dialog', { name: 'Wijzigingen niet opgeslagen' });
  await expect(question).toBeVisible();
  await question.getByRole('button', { name: 'Annuleren' }).click();
  await expect(original.getByLabel('Titel')).toHaveValue(title + ' gewijzigd');
  await original.getByRole('button', { name: 'Annuleren' }).click();
  await expect(page.locator('.xd-card', { has: page.locator('strong', { hasText: title }) }).first().getByRole('button', { name: 'Duitse versie', exact: true })).toBeVisible();

  const library = await (await request.get(academyOrigin + '/api/academy/drawings?light=1', { headers: AUTH })).json();
  const version = library.drawings.find(item => item.title === 'Sonne ' + title);
  expect(version.language).toBe('de');
  expect(version.linked).toEqual({ nl: sun.id });
  expect(library.drawings.find(item => item.id === sun.id).linked).toEqual({ de: version.id });
  const code = (await (await request.get(academyOrigin + '/api/academy/drawings/' + version.id, { headers: AUTH })).json()).drawing.svgMarkup;
  expect(code).toContain('Sonne über dem Meer');
});

test('a German version someone made while the author was making one opens instead, once the author agrees', async ({ academyPage: page, academyOrigin, request }) => {
  const title = 'Wolk ' + Date.now();
  const cloud = await drawing(request, academyOrigin, { title, svgMarkup: SUN.replace('Zon boven zee', 'Wolk') });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(academyOrigin + '/tekeningen');
  await page.locator('.xd-card', { has: page.locator('strong', { hasText: title }) }).locator('.xd-card-open').click();
  await page.getByRole('dialog', { name: 'Tekening bewerken' }).getByRole('button', { name: 'Duitse versie maken' }).click();
  const editor = page.getByRole('dialog', { name: 'Duitse versie maken' });
  await editor.getByLabel('Titel').fill('Wolke von mir');
  // A colleague saves a German version first.
  const theirs = await request.post(academyOrigin + '/api/academy/drawings/' + cloud.id + '/versions', { headers: AUTH,
    data: { language: 'de', title: 'Wolke von Kollegin', svgMarkup: SUN.replace('Zon boven zee', 'Wolke') } });
  expect(theirs.status()).toBe(201);
  await editor.getByRole('button', { name: 'Opslaan' }).click();
  const notice = editor.locator('.xd-exists');
  await expect(notice).toContainText('Iemand heeft net een Duitse versie gemaakt.');
  const open = notice.getByRole('button', { name: 'Duitse versie openen' });
  await expect(open).toBeFocused();
  // Opening theirs drops what the author made here: asked first.
  await open.click();
  const question = page.getByRole('dialog', { name: 'Wijzigingen niet opgeslagen' });
  await question.getByRole('button', { name: 'Annuleren' }).click();
  await expect(editor.getByLabel('Titel')).toHaveValue('Wolke von mir');
  await open.click();
  await question.getByRole('button', { name: 'Duitse versie openen' }).click();
  await expect(editor).toBeHidden();
  const version = page.getByRole('dialog', { name: 'Tekening bewerken' });
  await expect(version.getByLabel('Titel')).toHaveValue('Wolke von Kollegin');
  await expect(page.locator('#xd-sections button', { hasText: 'Deutsch' })).toHaveAttribute('aria-pressed', 'true');
  // Only their version exists.
  const listed = await (await request.get(academyOrigin + '/api/academy/drawings?light=1', { headers: AUTH })).json();
  expect(listed.drawings.filter(item => (item.linked || {}).nl === cloud.id).map(item => item.title)).toEqual(['Wolke von Kollegin']);
});

test('the picker shows the drawings of the course\'s own language first, and a linked version comes along', async ({ academyPage: page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const title = 'Zon ' + Date.now();
  const sun = await drawing(request, academyOrigin, { title, svgMarkup: SUN });
  await request.post(academyOrigin + '/api/academy/drawings/' + sun.id + '/versions', { headers: AUTH, data: { language: 'de', title: 'Sonne', svgMarkup: SUN_DE } });
  const placeholder = id => ({ id, type: 'custom_visual', settings: {}, data: { preset: 'placeholder' } });
  const picker = page.getByRole('dialog', { name: 'Kies een tekening' });
  const tabs = picker.locator('.xd-language-tabs button');
  const card = name => picker.locator('.xd-card-open', { has: page.locator('strong', { hasText: name }) });

  // A German course: the German drawings first.
  const german = await course(request, academyOrigin, [placeholder('blk_de')], { language: 'de' });
  await page.goto(academyOrigin + '/expedities/' + german.id + '/bewerken');
  await page.locator('.el-step-row[data-step-id="stp_blk_de"]').click();
  await page.getByRole('button', { name: 'Kies uit Tekeningen' }).click();
  await expect(tabs.first()).toContainText('Deutsch');
  await expect(tabs.first()).toHaveAttribute('aria-pressed', 'true');
  await expect(picker.getByRole('button', { name: 'Das Alarmsystem', exact: true })).toBeVisible();
  await expect(card(/^Van prikkel naar pijn$/)).toHaveCount(0);
  await card(/^Vom Reiz zum Schmerz$/).click();
  await expect(picker).toBeHidden();
  await expect.poll(async () => (await blockData(request, academyOrigin, german.id, 'blk_de')).libraryId).toBe('tek_prikkel-naar-pijn-de');
  const placed = await blockData(request, academyOrigin, german.id, 'blk_de');
  expect(placed.svgMarkup).toContain('Weitergeben');
  // Its German description goes along for screen readers.
  expect(placed.alt.de).toContain('Ihr Gehirn');

  // A Dutch course that also has German: the Dutch drawings first; a drawing with a German version takes it along.
  const dutch = await course(request, academyOrigin, [placeholder('blk_nl')], { languages: ['nl', 'de'] });
  await page.goto(academyOrigin + '/expedities/' + dutch.id + '/bewerken');
  await page.locator('.el-step-row[data-step-id="stp_blk_nl"]').click();
  await page.getByRole('button', { name: 'Kies uit Tekeningen' }).click();
  await expect(tabs.first()).toContainText('Nederlands');
  await expect(tabs.first()).toHaveAttribute('aria-pressed', 'true');
  await expect(card(/^Vom Reiz zum Schmerz$/)).toHaveCount(0);
  await card(title).click();
  await expect(picker).toBeHidden();
  await expect.poll(async () => (await blockData(request, academyOrigin, dutch.id, 'blk_nl')).libraryId).toBe(sun.id);
  const both = await blockData(request, academyOrigin, dutch.id, 'blk_nl');
  expect(both.svgMarkup).toContain('Zon boven zee');
  expect(both.drawingOverrides.de.svgMarkup).toContain('Sonne über dem Meer');

  // In the German view the step shows its German drawing, and the picker opens on German drawings.
  await page.locator('#el-edit-lang-host .el-dd-trigger').click();
  await page.getByRole('option', { name: /Deutsch/ }).click();
  await expect(page.locator('#el-canvas-card svg text').filter({ hasText: 'Sonne über dem Meer' }).first()).toBeVisible();
  await expect(page.locator('.el-drawing-language')).toHaveText('Deze stap heeft een eigen tekening voor deze taal.');
  await page.getByRole('button', { name: 'Kies uit Tekeningen' }).click();
  await expect(tabs.first()).toContainText('Deutsch');
  // The German version of the step's drawing leads, with a note.
  await expect(picker.locator('.xd-card').first()).toContainText('Versie van de tekening op deze stap');
  await page.keyboard.press('Escape');
});

test('translating names drawings with Dutch words, and a German version made there is what German learners get', async ({ academyPage: page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const prikkel = await builtIn(request, academyOrigin, 'tek_prikkel-naar-pijn');
  const title = 'Zee ' + Date.now();
  const sea = await drawing(request, academyOrigin, { title, svgMarkup: SUN.replace('Zon boven zee', 'Zee') });
  const made = await course(request, academyOrigin, [
    visual('blk_builtin', { svgMarkup: prikkel.svgMarkup, svgMarkupMobile: prikkel.svgMarkupMobile }),
    visual('blk_sun', { svgMarkup: SUN }),
    visual('blk_sea', { svgMarkup: sea.svgMarkup, libraryId: sea.id }),
  ], { languages: ['nl', 'de'], translated: true });
  // The answer whether a drawing comes with the Academy waits until the test lets it through.
  let answer;
  const answered = new Promise(resolve => { answer = resolve; });
  await page.route('**/api/academy/drawing-versions**', async route => { await answered; await route.continue(); });
  await page.goto(academyOrigin + '/expedities/' + made.id + '/bewerken?modus=vertalen&taal=de&filter=alle');
  const drawings = page.locator('.el-tr-drawings');
  const builtInItem = drawings.locator('.el-tr-drawing[data-block-id="blk_builtin"]');
  const sunItem = drawings.locator('.el-tr-drawing[data-block-id="blk_sun"]');
  const seaItem = drawings.locator('.el-tr-drawing[data-block-id="blk_sea"]');
  const progress = page.locator('#el-tr-progress');
  // Until the answer is in, the drawing is neither missing nor done, and the progress leaves it out.
  await expect(builtInItem).toHaveAttribute('data-state', 'checking');
  await expect(builtInItem.locator('.el-tr-status')).toHaveText('Taalversie zoeken…');
  await expect(sunItem).toHaveAttribute('data-state', 'checking');
  const textProgress = (await progress.textContent()).split(' · ')[0];
  await expect(progress).not.toContainText('Tekeningen:');
  answer();
  // The drawing that comes with the Academy has its German version; the other one says what to do.
  await expect(builtInItem).toHaveAttribute('data-state', 'builtIn');
  // All three drawings were being checked.
  await expect(progress).toContainText('Tekeningen: 1 / 3');
  await expect(progress).toContainText(textProgress);
  await expect(builtInItem.locator('svg text').filter({ hasText: 'Weitergeben' })).toHaveCount(1);
  await expect(sunItem).toHaveAttribute('data-state', 'missing');
  await expect(sunItem).toContainText('Deze tekening bevat Nederlandse woorden. Kies of maak een Duitse versie.');
  await expect(progress).toContainText(/DE: (\d+) \/ (\d+)/);

  await sunItem.getByRole('button', { name: 'Duitse versie maken' }).click();
  const editor = page.getByRole('dialog', { name: 'Duitse versie maken' });
  await editor.getByLabel('Tekst 1').fill('Sonne über dem Meer');
  await editor.getByLabel('Tekst 1').press('Tab');
  const saved = page.waitForRequest(req => req.method() === 'POST' && req.url().endsWith('/translations'));
  await editor.getByRole('button', { name: 'Op de dia zetten' }).click();
  expect(Object.keys((await saved).postDataJSON().mediaUpdates)).toEqual(['blk_sun']);
  await expect(sunItem).toHaveAttribute('data-state', 'own');
  await expect(progress).toContainText('Tekeningen: 2 / 3');
  await expect(progress).toContainText(textProgress);
  await expect.poll(async () => ((await blockData(request, academyOrigin, made.id, 'blk_sun')).drawingOverrides || {}).de?.svgMarkup || '')
    .toContain('Sonne über dem Meer');
  // The Dutch drawing stays as it was.
  expect((await blockData(request, academyOrigin, made.id, 'blk_sun')).svgMarkup).toContain('Zon boven zee');

  // A drawing from the library gets a German version there, linked to it, which this step uses. Closing it makes nothing.
  await seaItem.getByRole('button', { name: 'Duitse versie maken' }).click();
  const library = page.getByRole('dialog', { name: 'Duitse versie maken' });
  await expect(library.getByLabel('Titel')).toHaveValue(title);
  await library.getByRole('button', { name: 'Annuleren' }).click();
  await expect(library).toBeHidden();
  await expect(seaItem).toHaveAttribute('data-state', 'missing');
  const before = await (await request.get(academyOrigin + '/api/academy/drawings?light=1', { headers: AUTH })).json();
  expect(before.drawings.some(item => (item.linked || {}).nl === sea.id)).toBe(false);
  await seaItem.getByRole('button', { name: 'Duitse versie maken' }).click();
  await expect(library.getByLabel('Titel')).toHaveValue(title);
  await library.getByLabel('Titel').fill('Meer ' + title);
  await library.getByLabel('Tekst 1').fill('Meer');
  await library.getByLabel('Tekst 1').press('Tab');
  await library.getByRole('button', { name: 'Opslaan' }).click();
  await expect(seaItem).toHaveAttribute('data-state', 'own');
  await expect(progress).toContainText('Tekeningen: 3 / 3');
  await expect(progress).toContainText(textProgress);
  const listed = await (await request.get(academyOrigin + '/api/academy/drawings?light=1', { headers: AUTH })).json();
  const version = listed.drawings.find(item => item.title === 'Meer ' + title);
  expect(version).toMatchObject({ language: 'de', linked: { nl: sea.id } });
  await expect.poll(async () => ((await blockData(request, academyOrigin, made.id, 'blk_sea')).drawingOverrides || {}).de?.libraryId || '').toBe(version.id);
});

test('a missing drawing is actionable even when all other course translations are complete', async ({academyPage: page, academyOrigin, request}) => {
  const made = await course(request, academyOrigin, [
    visual('blk_sun', {svgMarkup: SUN}),
  ], {languages: ['nl', 'de'], translated: true});
  await page.goto(academyOrigin + '/expedities/' + made.id + '#vertalingen');
  await expect(page.locator('#xc-coverage')).toContainText('Tekeningen: 0 / 1');
  await page.getByRole('link', {name: 'Tekeningen met woorden · 0 / 1'}).click();
  await expect(page.locator('#el-tr-drawings-title')).toBeInViewport();
  await expect(page.locator('.el-tr-drawing[data-block-id="blk_sun"]')).toHaveAttribute('data-state', 'missing');
});

test('in the German view of Maken, "Duitse versie maken" makes the German version of a library drawing for the step', async ({ academyPage: page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const title = 'Zon ' + Date.now();
  const sun = await drawing(request, academyOrigin, { title, svgMarkup: SUN });
  const made = await course(request, academyOrigin, [visual('blk_sun', { svgMarkup: SUN, libraryId: sun.id })], { languages: ['nl', 'de'] });
  await page.goto(academyOrigin + '/expedities/' + made.id + '/bewerken');
  await page.locator('.el-step-row[data-step-id="stp_blk_sun"]').click();
  await page.locator('#el-edit-lang-host .el-dd-trigger').click();
  await page.getByRole('option', { name: /Deutsch/ }).click();
  await expect(page.locator('.el-drawing-language')).toHaveText('Deze tekening bevat Nederlandse woorden. Kies of maak een Duitse versie.');
  await page.locator('.el-drawing-tools').getByRole('button', { name: 'Duitse versie maken' }).click();
  const editor = page.getByRole('dialog', { name: 'Duitse versie maken' });
  await editor.getByLabel('Tekst 1').fill('Sonne über dem Meer');
  await editor.getByLabel('Tekst 1').press('Tab');
  await editor.getByRole('button', { name: 'Opslaan' }).click();
  await expect(page.locator('#el-canvas-card svg text').filter({ hasText: 'Sonne über dem Meer' }).first()).toBeVisible();
  await expect(page.locator('.el-drawing-language')).toHaveText('Deze stap heeft een eigen tekening voor deze taal.');
  const listed = await (await request.get(academyOrigin + '/api/academy/drawings?light=1', { headers: AUTH })).json();
  const version = listed.drawings.find(item => item.linked && item.linked.nl === sun.id);
  expect(version.language).toBe('de');
  await expect.poll(async () => ((await blockData(request, academyOrigin, made.id, 'blk_sun')).drawingOverrides || {}).de?.libraryId || '').toBe(version.id);
  // The Dutch view keeps the Dutch drawing.
  expect((await blockData(request, academyOrigin, made.id, 'blk_sun')).svgMarkup).toContain('Zon boven zee');
});

test('German learners, phones and the beamer see the German drawings of a translated course', async ({ academyPage: page, academyOrigin, browser, request }) => {
  const prikkel = await builtIn(request, academyOrigin, 'tek_prikkel-naar-pijn');
  const made = await course(request, academyOrigin, [
    visual('blk_builtin', { svgMarkup: prikkel.svgMarkup, svgMarkupMobile: prikkel.svgMarkupMobile }),
    visual('blk_own', { svgMarkup: SUN, drawingOverrides: { de: { svgMarkup: SUN_DE } } }),
  ], { languages: ['nl', 'de'], translated: true });
  const { share } = await (await request.post(academyOrigin + '/api/elearning/expeditions/' + made.id + '/sharing', {
    headers: AUTH, data: { action: 'update_public', enabled: true, collectResponses: false } })).json();
  const drawingText = locator => locator.locator('svg text');

  // A learner on their own, in German.
  const learner = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  try {
    const player = await learner.newPage();
    await player.route('**/*', route => new URL(route.request().url()).origin === academyOrigin ? route.continue() : route.abort());
    await player.goto(academyOrigin + '/start/' + share.token + '?lang=de');
    await player.getByRole('button', { name: 'xPEDition starten' }).click();
    await expect(drawingText(player.locator('.xped-visual-stage')).filter({ hasText: 'Weitergeben' }).first()).toBeAttached();
    await expect(drawingText(player.locator('.xped-visual-stage')).filter({ hasText: 'Doorgeven' })).toHaveCount(0);
  } finally { await learner.close(); }

  // The beamer of a German presenter, and a German phone.
  await page.context().addCookies([{ name: 'xped-language', value: 'de', url: academyOrigin }]);
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(academyOrigin + '/expedities/' + made.id + '/presenteren');
  const code = (await page.locator('.xp-qr-code-big').textContent()).replace(/\s+/g, '');
  const show = async index => {
    const moved = await request.patch(academyOrigin + '/api/elearning/live-sessions/' + code, { headers: AUTH, data: { currentSlideIndex: index } });
    expect(moved.ok()).toBe(true);
  };
  await show(1);
  await expect(drawingText(page.locator('.xp-stage-block')).filter({ hasText: 'Weitergeben' }).first()).toBeVisible();
  // A German phone: the join page speaks the phone's language while the session names none.
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, locale: 'de-DE' });
  try {
    await phone.addCookies([{ name: 'xped-language', value: 'de', url: academyOrigin }]);
    const participant = await phone.newPage();
    await participant.route('**/*', route => new URL(route.request().url()).origin === academyOrigin ? route.continue() : route.abort());
    await participant.goto(academyOrigin + '/doe-mee/' + code);
    await participant.getByRole('button', { name: 'Mitmachen' }).click();
    const upright = participant.locator('.xl-info-drawing');
    await expect.poll(async () => decodeURIComponent(await upright.getAttribute('src') || '')).toContain('Weitergeben');
    await show(2);
    await expect(drawingText(page.locator('.xp-stage-block')).filter({ hasText: 'Sonne über dem Meer' })).toBeVisible();
    // The wide drawing opens on the phone in German too.
    await participant.getByRole('button', { name: 'Zeichnung ansehen' }).click();
    await expect.poll(async () => decodeURIComponent(await participant.locator('.xl-viewer-image').getAttribute('src') || '')).toContain('Sonne über dem Meer');
  } finally { await phone.close(); }
});
