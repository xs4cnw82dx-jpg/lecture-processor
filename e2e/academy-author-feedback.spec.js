const { test, expect } = require('./helpers/academy-service');
const Model = require('../static/js/elearning-model');

const headers = { Authorization: 'Bearer academy-preview-token' };
const text = (nl, de) => Model.loc(nl, '', de);
const field = (where, name) => where.getByRole('textbox', { name, exact: true });

async function expectReadableFields(group) {
  await group.scrollIntoViewIfNeeded();
  expect(await group.getByRole('textbox').evaluateAll(fields => fields.every(input =>
    input.getBoundingClientRect().height >= 44 && input.scrollHeight <= input.clientHeight + 1 && input.getBoundingClientRect().right <= innerWidth))).toBe(true);
}

async function edit(page, request, origin, blocks, deliveryMode = 'hybrid', lang = 'nl') {
  const course = Model.createExpeditionPreset('blank', 'Vragen', lang, { academy: true });
  course.enabledLanguages = ['nl', 'de'];
  course.deliveryMode = deliveryMode;
  const step = course.modules[0].steps[0];
  step.blocks = blocks;
  const api = origin + '/api/elearning/expeditions';
  const response = await request.post(api, { headers, data: course });
  expect(response.ok(), await response.text()).toBe(true);
  const { expedition } = await response.json();
  const url = api + '/' + expedition.id;
  const read = async () => (await (await request.get(url, { headers })).json()).expedition.modules[0].steps[0].blocks;
  await page.goto(origin + '/expedities/' + expedition.id + '/bewerken?step=' + step.id);
  if (page.viewportSize().width < 700) await page.locator('#ac-small-go').click();
  await expect(page.locator('#el-exp-title')).toBeEnabled();
  const canvas = page.locator('#el-canvas-card');
  const inspector = page.locator('#el-inspector-body');
  const toggle = canvas.locator('.el-block-properties').first();
  if (await toggle.getAttribute('aria-pressed') === 'false' || !await inspector.isVisible()) await toggle.click();
  return { canvas, inspector, read, url };
}

async function switchToGerman(page) {
  await page.locator('#el-edit-lang-host .el-dd-trigger').click();
  await page.locator('#el-edit-lang-host .el-dd-item').filter({ hasText: 'Deutsch' }).click();
}

function balanceBlock() {
  const balance = Model.createBlock('balance_scale');
  balance.data.factors = [
    { id: 'f_sleep', label: text('Slecht slapen', 'Schlechter Schlaf'), category: 'load', domain: 'bio' },
    { id: 'f_walk', label: text('Wandelen', 'Spazieren'), category: 'resource', domain: 'bio' },
  ];
  return balance;
}

test('balance questions and end labels in the settings and full table reach both sides on the phone', async ({ academyPage: page, academyOrigin, request }, info) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const { inspector, read, url } = await edit(page, request, academyOrigin, [balanceBlock()]);
  const [load, resource] = ['Slecht slapen', 'Wandelen'].map(name => inspector.getByRole('table', { name, exact: true }));
  const low = group => field(group, 'Wat betekent 1?');
  const high = group => field(group, 'Wat betekent 5?');
  await expect(field(load, 'Vraag')).toHaveAttribute('placeholder', 'Hoeveel speelt dit nu mee?');
  await expect(field(resource, 'Vraag')).toHaveAttribute('placeholder', 'Hoeveel helpt dit je nu?');
  for (const group of [load, resource]) await expect(low(group)).toHaveAttribute('placeholder', 'Een beetje');
  await expect(high(load)).toHaveAttribute('placeholder', 'Heel sterk');
  await expect(high(resource)).toHaveAttribute('placeholder', 'Heel veel');
  await expectReadableFields(load);
  await field(load, 'Vraag').fill('Hoe vaak slaap je slecht?');
  await field(load, 'Vraag').press('Tab');
  await expect(low(load)).toBeFocused();
  await low(load).fill('Bijna nooit');
  await high(load).fill('Elke nacht');
  await high(load).press('Enter');
  await expect(high(load)).toHaveValue('Elke nacht');
  await high(load).selectText();
  await high(load).press('ControlOrMeta+b');
  await high(load).blur();
  await inspector.locator('.el-insp-card').first().screenshot({ path: info.outputPath('balance-words.png') });
  await low(resource).fill('Soms');
  await high(resource).fill('x'.repeat(90));
  await expect(high(resource)).toHaveValue('x'.repeat(80));
  await high(resource).fill('Dagelijks');
  await inspector.getByRole('button', { name: 'Items bewerken' }).click();
  const rows = page.getByRole('dialog').locator('tbody .el-items-row');
  await expect(high(rows.first())).toHaveValue('Elke nacht');
  await expect(low(rows.last())).toHaveValue('Soms');
  await field(rows.last(), 'Vraag').fill('Hoe vaak wandel je?');
  await page.keyboard.press('Escape');
  await expect(field(resource, 'Vraag')).toHaveValue('Hoe vaak wandel je?');
  await expect.poll(async () => (await read())[0].data.factors).toMatchObject([
    { question: { nl: 'Hoe vaak slaap je slecht?' }, lowLabel: { nl: 'Bijna nooit' }, highLabel: { nl: 'Elke nacht' } },
    { question: { nl: 'Hoe vaak wandel je?' }, lowLabel: { nl: 'Soms' }, highLabel: { nl: 'Dagelijks' } },
  ]);
  await page.reload();
  await expect(high(load)).toHaveValue('Elke nacht');
  await switchToGerman(page);
  const translated = inspector.getByRole('table', { name: 'Schlechter Schlaf', exact: true });
  await expect(high(translated)).toHaveValue('');
  await expect(high(translated)).toHaveAttribute('placeholder', 'Elke nacht');
  await high(translated).fill('Jede Nacht');
  await expect.poll(async () => (await read())[0].data.factors[0].highLabel).toMatchObject({ nl: 'Elke nacht', de: 'Jede Nacht' });

  const shared = await request.post(url + '/sharing', { headers, data: { action: 'update_public', enabled: true, collectResponses: false } });
  const { share } = await shared.json();
  await page.setViewportSize({ width: 375, height: 760 });
  await page.goto(academyOrigin + '/start/' + share.token + '?lang=nl');
  await page.locator('.xped-hero-cta-row button').click();
  const sheet = page.locator('.xb-sheet.is-open');
  await page.getByRole('button', { name: /^Slecht slapen,/ }).click();
  await expect(sheet.getByRole('radiogroup')).toHaveAccessibleName('Hoe vaak slaap je slecht?');
  await expect(sheet.locator('.xb-ends span')).toHaveText(['1 · Bijna nooit', '5 · Elke nacht']);
  await expect(sheet.locator('.xb-ends strong')).toHaveText('Elke nacht');
  await page.keyboard.press('Escape');
  await page.getByRole('tab', { name: /^Belastbaarheid/ }).click();
  await page.getByRole('button', { name: /^Wandelen,/ }).click();
  await expect(sheet.getByRole('radiogroup')).toHaveAccessibleName('Hoe vaak wandel je?');
  await expect(sheet.locator('.xb-ends span')).toHaveText(['1 · Soms', '5 · Dagelijks']);
});

test('German score defaults stay readable in the mobile inspector, and clearing a label restores its default', async ({ academyPage: page, academyOrigin, request }, info) => {
  await page.context().addCookies([{ name: 'xped-language', value: 'de', url: academyOrigin }]);
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.setViewportSize({ width: 375, height: 812 });
  const { inspector, read } = await edit(page, request, academyOrigin, [balanceBlock()], 'hybrid', 'de');
  const group = inspector.getByRole('table', { name: 'Schlechter Schlaf' });
  await expect(field(group, 'Frage')).toHaveAttribute('placeholder', 'Wie stark spielt das gerade mit?');
  const high = field(group, 'Was bedeutet 5?');
  await expect(high).toHaveAttribute('placeholder', 'Sehr stark');
  await high.fill('Jede Nacht');
  await expect.poll(async () => (await read())[0].data.factors[0].highLabel?.de).toBe('Jede Nacht');
  await high.clear();
  await high.blur();
  await expect(high).toHaveAttribute('placeholder', 'Sehr stark');
  await expect.poll(async () => (await read())[0].data.factors[0].highLabel).toBeUndefined();
  await expect(field(inspector.getByRole('table', { name: 'Spazieren' }), 'Was bedeutet 5?')).toHaveAttribute('placeholder', 'Sehr viel');
  await expectReadableFields(group);
  await page.screenshot({ path: info.outputPath('mobile-score-fields.png') });
});

test('the example under a statement matches a participant’s actual reveal, including a blank explanation', async ({ academyPage: page, academyOrigin, request, browser }, info) => {
  const statement = Model.createBlock('myth_fact');
  Object.assign(statement.data, { statement: text('Elke dag is gelijk.', 'Jeder Tag ist gleich.'), answerPair: 'truth', correctAnswer: 'myth' });
  const { canvas, inspector, read, url } = await edit(page, request, academyOrigin, [statement]);
  const example = canvas.locator('.xped-feedback-box');
  const explanation = field(inspector, 'Toelichting');
  await expect(explanation).toBeVisible();
  await expect(example.locator('.xped-feedback-lead')).toHaveText('Toelichting');
  await expect(example.locator('p')).toHaveText(['Jouw keuze: Waar']);
  await explanation.fill('Elke dag kan anders zijn.');
  await explanation.selectText();
  await explanation.press('ControlOrMeta+i');
  await expect(example.locator('p')).toHaveText(['Elke dag kan anders zijn.', 'Jouw keuze: Waar']);
  await expect(example.locator('em')).toHaveText('Elke dag kan anders zijn.');
  await explanation.blur();
  await page.screenshot({ path: info.outputPath('answer-example.png') });
  await switchToGerman(page);
  await expect(explanation).toHaveValue('');
  await expect(example.locator('.xped-feedback-lead')).toHaveText('Erläuterung');
  await expect(example.locator('p')).toHaveText(['Elke dag kan anders zijn.', 'Ihre Auswahl: Wahr']);
  await explanation.fill('Jeder Tag kann anders sein.');
  await expect.poll(async () => (await read())[0].data.explanation).toMatchObject({ nl: 'Elke dag kan anders zijn.', de: 'Jeder Tag kann anders sein.' });
  await page.reload();
  await expect(example.locator('p')).toHaveText(['Elke dag kan anders zijn.', 'Jouw keuze: Waar']);
  const expected = await example.innerText();
  const started = await (await request.post(url + '/live-sessions', { headers, data: {} })).json();
  const patch = async data => {
    const response = await request.patch(academyOrigin + '/api/elearning/live-sessions/' + started.session.code, { headers, data });
    expect(response.ok(), await response.text()).toBe(true);
  };
  await patch({ currentSlideIndex: 1 });
  const phone = await browser.newPage({ viewport: { width: 375, height: 760 }, hasTouch: true });
  try {
    await phone.goto(academyOrigin + '/doe-mee/' + started.session.code);
    await phone.locator('.xl-welcome-card .xl-cta-btn').tap();
    await phone.getByRole('radio', { name: 'Waar', exact: true }).tap();
    await expect(phone.locator('#xl-status-text')).toContainText('Verstuurd');
    await expect(phone.locator('.xl-explanation')).toHaveCount(0);
    await patch({ resultsVisible: true, revealCorrect: true });
    await expect(phone.locator('.xl-explanation')).toHaveText(expected, { useInnerText: true, timeout: 8000 });
    await expect(phone.locator('.xl-explanation em')).toHaveText('Elke dag kan anders zijn.');
    await expect(phone.locator('.xped-option-key:visible').filter({ hasText: 'Juiste antwoord' })).toHaveCount(1);
  } finally { await phone.close(); }
});

test('the live choice example follows edited labels and the answer key without changing the learner response', async ({ academyPage: page, academyOrigin, request }) => {
  const quiz = Model.createBlock('mcq');
  quiz.data.graded = true;
  quiz.data.options[1].isCorrect = true;
  const { canvas, inspector } = await edit(page, request, academyOrigin, [quiz]);
  await field(inspector, 'Toelichting').fill('Dit is de uitleg.');
  const example = canvas.locator('.xped-feedback-box');
  await expect(example.locator('p')).toHaveText(['Dit is de uitleg.', 'Jouw keuze: Optie 1']);
  await canvas.locator('.xped-option-label').first().fill('Eerste keuze');
  await expect(example.locator('p')).toHaveText(['Dit is de uitleg.', 'Jouw keuze: Eerste keuze']);
  const checkboxes = inspector.getByRole('switch', { name: 'Markeren als juist antwoord' });
  await checkboxes.first().check();
  await checkboxes.last().uncheck();
  await expect(example.locator('p')).toHaveText(['Dit is de uitleg.', 'Jouw keuze: Optie 2']);
  await expect(canvas.locator('.xped-option-btn.is-selected')).toHaveCount(0);
});

test('a self-paced example uses the specific feedback for the sampled answer, then the general explanation', async ({ academyPage: page, academyOrigin, request }) => {
  const quiz = Model.createBlock('mcq');
  quiz.data.graded = true;
  quiz.data.explanation = text('Algemene toelichting');
  quiz.data.options[1].isCorrect = true;
  quiz.data.options[0].feedback = text('Dit hoort bij de eerste optie.');
  const { canvas, inspector } = await edit(page, request, academyOrigin, [quiz], 'elearning');
  const example = canvas.locator('.xped-feedback-box');
  await expect(example.locator('p')).toHaveText(['Dit hoort bij de eerste optie.']);
  await field(inspector, 'Feedback per antwoordoptie (optioneel)').first().clear();
  await expect(example.locator('p')).toHaveText(['Algemene toelichting']);
});
