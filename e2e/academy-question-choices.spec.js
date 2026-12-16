const { test, expect, signIn } = require('./helpers/academy-service');
const Model = require('../static/js/elearning-model');
const headers = { Authorization: 'Bearer academy-preview-token' };
const text = (nl, de) => Model.loc(nl, '', de);
const button = (where, name) => where.getByRole('button', { name, exact: true });
const field = (where, name) => where.getByRole('textbox', { name, exact: true });

async function course(request, origin, { custom = false, separate = false } = {}) {
  const draft = Model.createExpeditionPreset('blank', 'Vragen', 'nl', { academy: true });
  draft.enabledLanguages = ['nl', 'de'];
  draft.deliveryMode = 'hybrid';
  const step = draft.modules[0].steps[0];
  draft.startPage.title = text('Vragen', 'Fragen');
  draft.startPage.subtitle = text('Begin', 'Start');
  draft.startPage.highlights = [];
  draft.modules[0].title = text('Station', 'Station');
  step.title = text('Stap 1', 'Schritt 1');
  const statement = Model.createBlock('myth_fact');
  statement.data.statement = text('Stelling', 'Aussage');
  statement.data.explanation = text('Een uitleg', 'Eine Erklärung');
  if (custom) Object.assign(statement.data, {
    answerPair: 'custom', mythLabel: text('Dichtbij', 'Nah'), factLabel: text('Ver weg', 'Weit weg'),
  });
  const scale = Model.createBlock('scale');
  scale.data.question = text('Hoeveel?', 'Wie viel?');
  if (custom) Object.assign(scale.data, { max: 3, minLabel: text('Nooit', 'Nie'), maxLabel: text('Vaak', 'Oft') });
  step.blocks = separate ? [statement] : [statement, scale];
  if (separate) draft.modules[0].steps.push({ ...step, id: 'step_two', blocks: [scale] });
  const api = origin + '/api/elearning/expeditions';
  const response = await request.post(api, { headers, data: draft });
  expect(response.status(), await response.text()).toBe(201);
  const { expedition } = await response.json();
  const endpoint = api + '/' + expedition.id;
  const path = origin + '/expedities/' + expedition.id;
  const read = async () => (await (await request.get(endpoint, { headers })).json()).expedition.modules[0].steps[0].blocks;
  async function share(collectResponses) {
    const shared = await request.post(endpoint + '/sharing', { headers, data: { action: 'update_public', enabled: true, collectResponses } });
    return (await shared.json()).share.token;
  }
  return { path, read, editor: path + '/bewerken?step=' + step.id, share, statement, scale };
}

async function setup(page, editor, name) {
  await page.goto(editor);
  await expect(page.locator('#el-exp-title')).toBeEnabled();
  await page.locator('#el-canvas-card').getByText(name, { exact: true }).click();
  return page.locator('#el-inspector-body');
}

test('the statement key follows the actual answer labels, with stable IDs across a pair change and translation', async ({ academyPage: page, academyOrigin, request }) => {
  const { editor, read } = await course(request, academyOrigin);
  const inspector = await setup(page, editor, 'Stelling');
  const choices = page.locator('#el-canvas-card .xped-myth-btn');
  await expect(choices).toHaveText(['Fabel', 'Feit']);
  await expect(button(inspector, 'Juiste antwoord Fabel')).toBeVisible();
  await button(inspector, 'Antwoorden Fabel / Feit').press('Enter');
  await page.getByRole('option', { name: 'Waar / Niet waar' }).click();
  await expect(choices).toHaveText(['Waar', 'Niet waar']);
  await button(inspector, 'Juiste antwoord Niet waar').click();
  await page.getByRole('option', { name: 'Waar', exact: true }).press('Enter');
  await expect.poll(async () => (await read())[0].data.correctAnswer).toBe('fact');
  await button(inspector, 'Antwoorden Waar / Niet waar').click();
  await page.getByRole('option', { name: 'Eigen antwoorden' }).click();
  await field(inspector, 'Eerste antwoord').fill('Dichtbij');
  await field(inspector, 'Tweede antwoord').fill('Ver weg');
  await expect(button(inspector, 'Juiste antwoord Ver weg')).toBeVisible();
  await expect(choices).toHaveText(['Dichtbij', 'Ver weg']);
  await page.locator('#el-edit-lang-host .el-dd-trigger').click();
  await page.locator('#el-edit-lang-host .el-dd-item').filter({ hasText: 'Deutsch' }).click();
  await expect(field(inspector, 'Eerste antwoord')).toHaveValue('');
  await field(inspector, 'Eerste antwoord').fill('Nah');
  await field(inspector, 'Tweede antwoord').fill('Weit weg');
  await expect(choices).toHaveText(['Nah', 'Weit weg']);
  await expect(button(inspector, 'Juiste antwoord Weit weg')).toBeVisible();
  await expect.poll(async () => (await read())[0].data).toMatchObject({
    answerPair: 'custom', mythLabel: { nl: 'Dichtbij', de: 'Nah' }, factLabel: { nl: 'Ver weg', de: 'Weit weg' }, correctAnswer: 'fact',
  });
  await page.reload();
  await expect(choices).toHaveText(['Dichtbij', 'Ver weg']);
});

test('a personal scale survives another sign-in, and edits and deletion leave applied scales intact', async ({ academyPage: page, browser, academyOrigin, request }) => {
  const first = await course(request, academyOrigin);
  const inspector = await setup(page, first.editor, 'Hoeveel?');
  await inspector.getByRole('radio', { name: '0–3' }).press('Space');
  await expect(page.locator('#el-canvas-card .xped-number')).toHaveText(['0', '1', '2', '3']);
  await field(inspector, 'Label bij de laagste waarde').fill('Nooit');
  await field(inspector, 'Label bij de hoogste waarde').fill('Vaak');
  await button(inspector, 'Opslaan als…').click();
  const form = page.getByRole('dialog');
  await expect(field(form, 'Naam van de schaal')).toBeFocused();
  await field(form, 'Naam van de schaal').fill('Frequentie');
  await field(form, 'Bij 0 (DE)').fill('Nie');
  await field(form, 'Bij 3 (DE)').fill('Oft');
  await button(form, 'Opslaan').press('Enter');
  await expect(form).toBeHidden();
  await expect.poll(async () => (await first.read())[1].data).toMatchObject({ max: 3, minLabel: { nl: 'Nooit' }, maxLabel: { nl: 'Vaak' } });

  const other = await course(request, academyOrigin);
  const context = await browser.newContext({ colorScheme: 'dark', reducedMotion: 'reduce', hasTouch: true });
  try {
    await signIn(context, academyOrigin);
    await context.addCookies([{ name: 'xped-language', value: 'de', url: academyOrigin }]);
    const second = await context.newPage();
    const settings = await setup(second, other.editor, 'Hoeveel?');
    const saved = button(settings, 'Meine Skalen');
    await saved.tap();
    const dialog = second.locator('.el-scales-dialog');
    await expect(dialog).toContainText('Frequentie · 0–3');
    await button(dialog, 'Bearbeiten').tap();
    await field(dialog, 'Name der Skala').fill('Wekelijks');
    await dialog.getByRole('radio', { name: '0–5' }).check();
    await field(dialog, 'Bei 5 (NL)').fill('Altijd');
    await button(dialog, 'Speichern').tap();
    await expect(dialog).toBeHidden();
    await saved.tap();
    await expect(dialog).toContainText('Wekelijks · 0–5');
    await button(dialog, 'Verwenden').tap();
    await expect(second.locator('#el-canvas-card .xped-number')).toHaveCount(6);
    await expect.poll(async () => (await other.read())[1].data).toMatchObject({ max: 5, minLabel: { nl: 'Nooit', de: 'Nie' }, maxLabel: { nl: 'Altijd', de: 'Oft' } });
    await saved.tap();
    await button(dialog, 'Löschen').tap();
    await button(second.locator('#el-confirm-dialog'), 'Löschen').tap();
    await expect(dialog).not.toContainText('Wekelijks');
    await dialog.press('Escape');
    await saved.tap();
    await expect(dialog).toContainText('noch keine Skalen');
    expect((await other.read())[1].data.max).toBe(5);
    expect((await first.read())[1].data).toMatchObject({ max: 3, maxLabel: { nl: 'Vaak' } });
  } finally { await context.close(); }
});

test('a phone uses translated statement feedback and keeps a zero with its range on the take-home card', async ({ academyOrigin, browser, request }) => {
  const draft = await course(request, academyOrigin, { custom: true });
  const token = await draft.share(false);
  const context = await browser.newContext({ viewport: { width: 375, height: 667 }, hasTouch: true, isMobile: true });
  try {
    const page = await context.newPage();
    await page.goto(academyOrigin + '/start/' + token + '?lang=de');
    await page.locator('.xped-hero-cta-row button').tap();
    await expect(page.locator('.xped-myth-btn')).toHaveText(['Nah', 'Weit weg']);
    await button(page, 'Weit weg').tap();
    await expect(page.locator('.xped-myth-btn.is-correct')).toHaveText('Nah');
    await expect(page.locator('.xped-feedback-box')).toContainText('Weit weg');
    await expect(page.locator('.xped-feedback-text')).toContainText('Nah');
    await expect(page.locator('.xped-number')).toHaveText(['0', '1', '2', '3']);
    await page.getByRole('radio', { name: '0', exact: true }).tap();
    await expect(page.locator('.xped-scale-labels')).toContainText('3 · Oft');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.locator('.el-player-nav .xped-btn-primary').tap();
    await expect(page.locator('.xs-print')).toContainText('0 (0–3)');
    await expect(page.locator('.xs-print')).toContainText('Weit weg');
  } finally { await context.close(); }
});

test('German slides and a Dutch phone use the same labels, IDs and range during a live reveal', async ({ academyPage: page, browser, academyOrigin, request }) => {
  const draft = await course(request, academyOrigin, { custom: true, separate: true });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.context().addCookies([{ name: 'xped-language', value: 'de', url: academyOrigin }]);
  await page.goto(draft.path + '/presenteren');
  const bigCode = page.locator('.xp-qr-code-big');
  await expect(bigCode).toBeVisible();
  const code = (await bigCode.textContent()).replace(/\s+/g, '');
  async function patch(data) {
    const result = await request.patch(academyOrigin + '/api/elearning/live-sessions/' + code, { headers, data });
    expect(result.ok()).toBe(true);
    return result.json();
  }
  const context = await browser.newContext({ viewport: { width: 375, height: 667 }, hasTouch: true, isMobile: true, locale: 'nl-NL', reducedMotion: 'reduce' });
  try {
    const phone = await context.newPage();
    await phone.goto(academyOrigin + '/doe-mee/' + code);
    await phone.locator('.xl-welcome-card .xl-cta-btn').tap();
    await patch({ currentSlideIndex: 1, language: 'de' });
    await expect(page.locator('.xp-bar-label')).toHaveText(['Nah', 'Weit weg'], { timeout: 8000 });
    await expect(phone.locator('.xl-choice-btn')).toHaveText(['Nah', 'Weit weg'], { timeout: 8000 });
    await phone.getByRole('radio', { name: 'Weit weg' }).tap();
    await expect(phone.locator('#xl-status-text')).toContainText('Gesendet');
    const revealed = await patch({ resultsVisible: true, revealCorrect: true });
    expect(revealed.aggregates[draft.statement.id].counts).toEqual({ fact: 1 });
    await expect(page.locator('.is-correct .xp-bar-label')).toContainText('Nah', { timeout: 8000 });
    await expect(phone.locator('.xl-choice-btn.is-correct')).toContainText('Nah', { timeout: 8000 });
    await expect(phone.locator('.xl-explanation')).toContainText('Weit weg');
    await patch({ currentSlideIndex: 2 });
    await expect(phone.locator('.xl-number')).toHaveText(['0', '1', '2', '3'], { timeout: 8000 });
    await expect(page.locator('.xp-scale-tick')).toHaveText(['0', '1', '2', '3'], { timeout: 8000 });
    await phone.getByRole('radio', { name: '3', exact: true }).tap();
    await expect(phone.locator('#xl-status-text')).toContainText('Gesendet');
    const ended = await patch({ status: 'ended' });
    expect(ended.session.status).toBe('ended');
    await expect(phone.locator('.xs-print')).toContainText('3 (0–3)', { timeout: 8000 });
    await expect(phone.locator('.xs-print')).toContainText('Weit weg');
  } finally { await context.close(); }
});

test('the question report uses the authored labels and the real scale range', async ({ academyPage: page, academyOrigin, request }) => {
  const draft = await course(request, academyOrigin, { custom: true });
  const publicApi = academyOrigin + '/api/elearning/public/' + await draft.share(true);
  const { collectionVersion } = (await (await request.get(publicApi)).json()).expedition.shareOptions;
  const data = { consent: true, sessionId: 'lrn_earlier_01', collectionVersion, answers: { [draft.statement.id]: 'myth', [draft.scale.id]: 0 } };
  expect((await request.post(publicApi + '/responses', { data })).ok()).toBe(true);
  await page.goto(draft.path + '/resultaten?tab=questions');
  const report = page.locator('#el-resp-blocks');
  await expect(report.locator('.el-chart-label')).toHaveText(['Dichtbij', 'Ver weg']);
  await expect(report).toContainText('0–3');
  await expect(report).toContainText('100%');
});
