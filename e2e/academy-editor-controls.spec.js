const { test, expect } = require('./helpers/academy-service');
const Model = require('../static/js/elearning-model');
const headers = { Authorization: 'Bearer academy-preview-token' };

async function course(request, origin, prepare = () => {}) {
  const draft = Model.createExpeditionPreset('blank', 'Studio', 'nl', { academy: true });
  draft.enabledLanguages = ['nl'];
  draft.deliveryMode = 'elearning';
  const station = draft.modules[0];
  const step = station.steps[0];
  step.blocks = [Model.createBlock('richtext')];
  prepare(draft, station, step);
  const api = origin + '/api/elearning/expeditions';
  const result = await request.post(api, { headers, data: draft });
  expect(result.status(), await result.text()).toBe(201);
  const { id } = (await result.json()).expedition;
  const endpoint = api + '/' + id;
  const editor = origin + '/expedities/' + id + '/bewerken?step=' + step.id;
  async function share(collectResponses) {
    const response = await request.post(endpoint + '/sharing', { headers, data: { action: 'update_public', enabled: true, collectResponses } });
    expect(response.ok(), await response.text()).toBeTruthy();
    return (await response.json()).share.token;
  }
  async function read() {
    return (await (await request.get(endpoint, { headers })).json()).expedition;
  }
  return { editor, endpoint, read, share };
}

async function open(page, editor, origin, lang = 'nl') {
  await page.context().addCookies([{ name: 'xped-language', value: lang, url: origin }]);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(editor);
  await expect(page.locator('#el-exp-title')).toBeEnabled();
}

for (const key of ['Enter', 'Space']) {
  test('selecting a question with ' + key + ' keeps the choice and leaves collection off', async ({ academyPage: page, academyOrigin, request, browserName }) => {
    const { editor, read } = await course(request, academyOrigin, draft => { draft.deliveryMode = 'hybrid'; });
    await open(page, editor, academyOrigin);
    const before = (await read()).share;
    expect(before).toMatchObject({ enabled: false, collectResponses: false });
    await page.locator('.el-add-block-btn').first().click();
    const card = page.locator('[data-picker-key="mcq"]');
    await card.focus();
    await page.keyboard.press(key);
    if (key === 'Space') {
      const action = page.locator('#el-picker-insert');
      await expect(action).toBeFocused();
      const tab = browserName === 'webkit' && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab';
      await page.keyboard.press('Shift+' + tab);
      await page.keyboard.press(tab);
      await expect(action).toBeFocused();
      await expect(action).toHaveAccessibleName('Toevoegen: Meerkeuzevraag of peiling');
      await expect(card).toHaveAttribute('aria-pressed', 'true');
      await page.keyboard.press('Enter');
    }
    await expect(page.locator('#el-block-picker-dialog')).toBeHidden();
    await expect.poll(async () => (await read()).modules[0].steps[0].blocks.map(block => block.type)).toEqual(['richtext', 'mcq']);
    expect((await read()).share).toEqual(before);
  });
}

function germanCourse(draft, station, step) {
  draft.defaultLanguage = 'de';
  draft.enabledLanguages = ['de'];
  draft.startPage.title = { de: 'Einstieg' };
  draft.startPage.subtitle = { de: 'Überblick' };
  draft.startPage.highlights = [];
  station.title = { de: 'Station 1' };
  step.title = { de: 'Einstieg' };
}

test('a German question shows the option labels that the author inserts', async ({ academyPage: page, academyOrigin, request }) => {
  const { editor, read } = await course(request, academyOrigin, germanCourse);
  await open(page, editor, academyOrigin, 'de');
  await page.locator('.el-add-block-btn').first().click();
  const choice = page.locator('[data-picker-key="mcq"]');
  await choice.click();
  const labels = ['Option 1', 'Option 2'];
  await expect(page.locator('#el-picker-preview .xped-option-label')).toHaveText(labels);
  await choice.press('Enter');
  await expect.poll(async () => (await read()).modules[0].steps[0].blocks[1]?.data.options.map(o => o.label.de)).toEqual(labels);
});

const stationTitles = {
  blank: ['Schritt 1'],
  'myth-buster': ['Fakt oder Mythos?', 'Was bedeutet das für Sie?'],
  'video-reflection': ['Kurzes Erklärvideo', 'Kurz innehalten'],
  'ask-teach-reflect': ['Frage zum Einstieg', 'Erklärung und Video', 'Kurze Reflexion'],
  'pain-science': ['Biopsychosozialer Überblick', 'Check-in und Quellen'],
  'action-balance': ['Belastung und Belastbarkeit', 'Ihr Mini-Plan'],
};

test('a German course uses German for new steps and all six station templates in the Dutch studio', async ({ academyPage: page, academyOrigin, request }) => {
  const { editor, read, share } = await course(request, academyOrigin, germanCourse);
  await open(page, editor, academyOrigin);
  await page.locator('.el-quiet-add-step').click();
  for (const recipe of Object.keys(stationTitles)) {
    await page.locator('#el-add-module-btn').click();
    await page.locator('[data-recipe="' + recipe + '"]').click();
  }
  await expect.poll(async () => (await read()).modules.length).toBe(7);
  const { modules } = await read();
  expect(modules[0].steps.map(step => step.title.de)).toEqual(['Einstieg', 'Schritt 2']);
  expect(modules.slice(1).map(mod => mod.steps.map(step => step.title.de))).toEqual(Object.values(stationTitles));
  const blocks = modules.slice(1).flatMap(mod => mod.steps.flatMap(step => step.blocks));
  expect(blocks.filter(block => block.type === 'callout').map(block => block.data.title.de)).toEqual(Array(3).fill('Wichtige Erkenntnis'));
  const incomplete = Model.extractTranslationRows({ modules: modules.slice(1) }, 'nl', 'de').filter(row => row.source && !row.target);
  expect(incomplete.map(row => row.location)).toEqual([]);
  await page.reload();
  await expect(page.locator('.el-step-row').filter({ hasText: 'Fakt oder Mythos?' })).toBeVisible();
  const token = await share(false);
  const start = await page.goto(academyOrigin + '/start/' + token + '?lang=de');
  expect(start.status()).toBe(200);
  await page.locator('.xped-hero-cta-row button').click();
  await page.locator('.el-player-nav .xped-btn-primary').click();
  await expect(page.locator('.xped-step-title')).toHaveText('Schritt 2');
});

test('German station labels and duplicate action describe the editing operation', async ({ academyPage: page, academyOrigin, request }) => {
  const { editor } = await course(request, academyOrigin, (draft, mod, step) => {
    germanCourse(draft, mod, step);
    mod.steps.push(Model.createStep('Zwei'));
    draft.modules.push(Model.createModule('blank', 1));
  });
  await open(page, editor, academyOrigin, 'de');
  await expect(page.getByRole('button', { name: 'Block duplizieren' })).toBeVisible();
  await page.locator('#el-insp-step').click();
  const inspector = page.locator('#el-inspector-body');
  await expect(inspector.getByRole('textbox', { name: 'Name der Station (DE)' })).toBeVisible();
  await expect(inspector.getByRole('button', { name: 'In eine andere Station verschieben' })).toBeVisible();
  await page.locator('#el-add-module-btn').click();
  await expect(page.getByRole('dialog').getByRole('textbox', { name: 'Name der Station' })).toBeFocused();
});

async function submitAnswer(request, origin, share, answers) {
  const api = origin + '/api/elearning/public/' + await share(true);
  const { collectionVersion } = (await (await request.get(api)).json()).expedition.shareOptions;
  const data = { consent: true, sessionId: 'lrn_earlier_1', collectionVersion, answers };
  expect((await request.post(api + '/responses', { data })).ok()).toBeTruthy();
}

for (const scenario of ['collection disabled', 'lookup failed']) {
  test('questions with previous answers require a check with ' + scenario, async ({ academyPage: page, academyOrigin, request }) => {
    const question = Model.createBlock('myth_fact');
    question.data.statement.nl = 'Eén is één';
    const { editor, share, read } = await course(request, academyOrigin, (draft, mod, step) => {
      step.blocks = [question];
      mod.steps.push(Model.createStep('Twee'));
      draft.modules.push(Model.createModule('blank', 1));
    });
    await submitAnswer(request, academyOrigin, share, { [question.id]: 'myth' });
    if (scenario === 'collection disabled') await share(false);
    await open(page, editor, academyOrigin);
    const remove = page.locator('#el-canvas-card .el-block-delete');
    if (scenario === 'lookup failed') {
      const lookup = '**/outline-results?block=*';
      await page.route(lookup, route => route.fulfill({ status: 503, json: { error: 'Offline' } }));
      await remove.click();
      await expect(page.getByText('Kan de antwoorden niet controleren. Probeer het opnieuw.').first()).toBeVisible();
      await expect(page.locator('#el-confirm-dialog')).toBeHidden();
      await expect(remove).toBeEnabled();
      await page.unroute(lookup);
    }
    await remove.click();
    const warning = page.getByRole('dialog', { name: 'Vraag met antwoorden verwijderen?' });
    await expect(warning).toContainText('1 deelnemer heeft deze vraag beantwoord');
    await warning.getByRole('button', { name: 'Annuleren' }).click();
    expect((await read()).modules[0].steps[0].blocks[0].id).toBe(question.id);
  });
}

test('a saved hotspot choice is protected when deleting its block, step or station by keyboard', async ({ academyPage: page, academyOrigin, request }) => {
  const hotspot = Model.createBlock('hotspot');
  const pin = hotspot.data.pins[0];
  pin.label = { nl: 'Zeester', de: 'Seestern' };
  const { editor, endpoint, share } = await course(request, academyOrigin, (draft, mod, step) => {
    step.blocks = [hotspot];
    mod.steps.push(Model.createStep('Twee'));
    draft.modules.push(Model.createModule('blank', 1));
  });
  await submitAnswer(request, academyOrigin, share, { [hotspot.id]: pin.id });
  await share(false);
  const csv = async () => (await request.get(endpoint + '/responses/export.csv', { headers })).text();
  expect(await csv()).toContain('Zeester');
  await open(page, editor, academyOrigin, 'de');
  const dialog = page.getByRole('dialog');
  const cancel = dialog.getByRole('button', { name: 'Abbrechen' });
  await page.locator('#el-canvas-card .el-block-delete').press('Enter');
  await expect(dialog).toContainText('1 Person hat diese Frage beantwortet');
  await cancel.press('Enter');
  await page.locator('#el-insp-step').click();
  const inspector = page.locator('#el-inspector-body');
  await inspector.getByRole('button', { name: 'Schritt löschen' }).press('Enter');
  await expect(dialog).toContainText('1 Person hat Fragen in diesem Schritt beantwortet');
  await cancel.press('Enter');
  await inspector.getByRole('button', { name: 'Station löschen' }).press('Enter');
  await dialog.getByRole('radio', { name: 'Zusammen mit der Station löschen' }).press('Space');
  await expect(dialog.getByText('1 Person hat Fragen in dieser Station beantwortet', { exact: false })).toBeVisible();
  await cancel.press('Enter');
  await expect(dialog).toHaveCount(0);
  expect(await csv()).toContain('Zeester');
});

for (const first of ['step', 'block']) {
  test('late answer counts cannot replace the open ' + first + ' confirmation', async ({ academyPage: page, academyOrigin, request }) => {
    const a = Model.createBlock('myth_fact');
    const b = Model.createBlock('mcq');
    const { editor, share, read } = await course(request, academyOrigin, (draft, mod, step) => {
      step.blocks = [a];
      mod.steps.push({ ...Model.createStep('Twee'), blocks: [b] });
    });
    await submitAnswer(request, academyOrigin, share, { [a.id]: 'myth', [b.id]: b.data.options[0].id });
    await share(false);
    await open(page, editor, academyOrigin, 'de');
    const held = new Map();
    await page.route('**/outline-results?block=*', async route => {
      const response = await route.fetch();
      const id = new URL(route.request().url()).searchParams.get('block');
      await new Promise(resolve => held.set(id, resolve));
      await route.fulfill({ response });
    });
    async function release(id) {
      const arriving = page.waitForResponse(response => response.url().endsWith('outline-results?block=' + id));
      held.get(id)();
      await (await arriving).finished();
    }
    await page.locator('#ac-step-delete').press('Enter');
    await expect.poll(() => held.has(a.id)).toBe(true);
    await page.locator('.el-step-row').nth(1).click();
    await page.locator('#el-canvas-card .el-block-delete').press('Enter');
    await expect.poll(() => held.has(b.id)).toBe(true);
    const stepFirst = first === 'step';
    await release(stepFirst ? a.id : b.id);
    const dialog = page.getByRole('dialog');
    const title = stepFirst ? 'Schritt mit Antworten löschen?' : 'Frage mit Antworten löschen?';
    await expect(dialog).toHaveAccessibleName(title);
    await release(stepFirst ? b.id : a.id);
    await expect(dialog).toHaveAccessibleName(title);
    await page.locator('#el-confirm-ok').press('Enter');
    await expect.poll(async () => (await read()).modules[0].steps.map(step => step.blocks.map(block => block.id)))
      .toEqual(stepFirst ? [[b.id]] : [[a.id], []]);
  });
}

test('removing a conditional answer warns first and the rule can be repaired, cleared and undone', async ({ academyPage: page, academyOrigin, request }) => {
  const { editor, read, share } = await course(request, academyOrigin, (draft, mod, step) => {
    const question = Model.createBlock('mcq');
    question.data.question.nl = 'Kies een kleur';
    question.data.options = ['Rood', 'Groen', 'Blauw'].map((nl, index) => ({ id: 'opt_' + index, label: { nl } }));
    step.blocks = [question];
    mod.steps.push(Model.createStep('Tweede'), Model.createStep('Derde'));
    step.branching = [{ blockId: question.id, operator: 'equals', value: 'opt_0', targetStepId: mod.steps[2].id }];
  });
  await open(page, editor, academyOrigin);
  await page.locator('#el-insp-block').click();
  const inspector = page.locator('#el-inspector-body');
  const remove = inspector.getByRole('button', { name: 'Verwijderen', exact: true }).first();
  await expect(remove).toHaveAccessibleDescription(/sprong/);
  await remove.press('Enter');
  const icon = page.locator('.el-step-row').first().getByRole('img', { name: 'Optie voor de sprong ontbreekt' });
  await expect(icon).toBeVisible();
  await expect(inspector.getByText(/^De optie voor deze sprong ontbreekt/)).toBeFocused();
  await page.locator('#el-undo-btn').click();
  await expect(icon).toHaveCount(0);
  await expect(remove).toHaveAccessibleDescription(/sprong/);
  await remove.press('Enter');
  await page.locator('#el-insp-step').click();
  const clear = inspector.getByRole('button', { name: 'Ongeldige regel verwijderen' });
  await expect(clear).toBeVisible();
  await clear.press('Enter');
  await expect(icon).toHaveCount(0);
  await page.locator('#el-undo-btn').click();
  await expect(icon).toBeVisible();
  const select = inspector.getByRole('button', { name: 'Als de deelnemer deze optie kiest' });
  await expect(select).toHaveAccessibleDescription(/De optie voor deze sprong ontbreekt/);
  await expect(select).toHaveAttribute('aria-invalid', 'true');
  await select.press('Enter');
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('option', { name: 'Groen', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(icon).toHaveCount(0);
  await expect(clear).toHaveCount(0);
  await expect.poll(async () => (await read()).modules[0].steps[0].branching[0]?.value).toBe('opt_1');
  const token = await share(false);
  await page.goto(academyOrigin + '/start/' + token);
  await page.locator('.xped-hero-cta-row button').click();
  await page.getByRole('radio', { name: /Groen/ }).click();
  await page.locator('.el-player-nav .xped-btn-primary').click();
  await expect(page.locator('.xped-step-title')).toHaveText('Derde');
});

// Relative luminance after compositing the control with the surface behind it.
const contrast = node => node.evaluate(button => {
  const rgba = value => value.match(/[\d.]+/g).map(Number);
  const mix = (top, bottom, amount) => bottom.map((channel, index) => top[index] * amount + channel * (1 - amount));
  let background = [255, 255, 255];
  const ancestors = [];
  for (let node = button.parentElement; node; node = node.parentElement) ancestors.unshift(node);
  for (const ancestor of ancestors) {
    const fill = rgba(getComputedStyle(ancestor).backgroundColor);
    background = mix(fill, background, fill[3] ?? 1);
  }
  const style = getComputedStyle(button);
  const fill = rgba(style.backgroundColor);
  const surface = mix(fill, background, (fill[3] ?? 1) * Number(style.opacity));
  const ink = mix(rgba(style.color), background, Number(style.opacity));
  const light = rgb => rgb.map(value => value / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4)
    .reduce((sum, value, index) => sum + value * [.2126, .7152, .0722][index], 0);
  const [low, high] = [light(surface), light(ink)].sort((a, b) => a - b);
  return (high + .05) / (low + .05);
});

test('the add step control stays readable at rest, on hover and with keyboard focus', async ({ academyPage: page, academyOrigin, request }) => {
  const { editor } = await course(request, academyOrigin);
  await open(page, editor, academyOrigin);
  const add = page.locator('.el-quiet-add-step');
  for (const colorScheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    await page.mouse.move(0, 0);
    await expect.poll(() => contrast(add)).toBeGreaterThanOrEqual(4.5);
    await add.hover();
    await expect.poll(() => contrast(add)).toBeGreaterThanOrEqual(4.5);
    await page.mouse.move(0, 0);
    await add.focus();
    await expect.poll(() => contrast(add)).toBeGreaterThanOrEqual(4.5);
  }
});
