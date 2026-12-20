const { test, expect } = require('./helpers/academy-service');
const Model = require('../static/js/elearning-model');
const headers = { Authorization: 'Bearer academy-preview-token' };

function marked(nl, word, style = 7) {
  const start = nl.lastIndexOf(word);
  return { nl, _format: { nl: [{ start, end: start + word.length, style }] } };
}

async function save(request, origin, steps, { bilingual = false, startPage } = {}) {
  const draft = Model.createExpeditionPreset('blank', 'Opmaak', 'nl', { academy: true });
  draft.deliveryMode = 'presentation';
  const station = draft.modules[0];
  if (startPage) Object.assign(draft.startPage, startPage);
  if (bilingual) {
    draft.enabledLanguages = ['nl', 'de'];
    draft.startPage.title = { nl: 'Opmaak', de: 'Formatierung' };
    draft.startPage.subtitle = { nl: 'Begin', de: 'Start' };
    draft.startPage.highlights = [];
    station.title = { nl: 'Station', de: 'Station' };
  }
  station.steps = steps.map((step, index) => ({ ...station.steps[0], id: 'step_' + index, ...step }));
  const response = await request.post(origin + '/api/elearning/expeditions', { headers, data: draft });
  expect(response.status(), await response.text()).toBe(201);
  return (await response.json()).expedition;
}

async function present(room, request, academyOrigin, course) {
  await room.goto(academyOrigin + '/expedities/' + course.id + '/presenteren');
  await expect(room.locator('.xp-lobby .xp-qr-code-big')).toBeVisible();
  const code = (await room.locator('.xp-lobby .xp-qr-code-big').textContent()).replace(/\s/g, '');
  const patch = async data => {
    const response = await request.patch(academyOrigin + '/api/elearning/live-sessions/' + code, { headers, data });
    expect(response.ok(), await response.text()).toBe(true);
  };
  return { patch, join: academyOrigin + '/doe-mee/' + code, stage: room.locator('#xp-stage') };
}

test('speaker notes keep emphasis on the intended occurrence across paragraph breaks', async ({ academyPage: room, academyOrigin, request }) => {
  const nl = 'Eerste alinea.\n\nTweede alinea met nadruk.\nDOEL: Herhaal.\n\nHerhaal.\n  DOEL : Herhaal.';
  const repeated = nl.indexOf('\n\nHerhaal.') + 2;
  const presenterNotes = marked(nl, 'nadruk', 2);
  presenterNotes._format.nl.push(
    { start: repeated, end: repeated + 'Herhaal'.length, style: 4 },
    ...marked(nl, 'DOEL', 2)._format.nl,
    ...marked(nl, 'Herhaal', 1)._format.nl,
  );
  const course = await save(request, academyOrigin, [{
    title: { nl: 'Spreektekst' }, blocks: [Model.createBlock('mcq')], presenterNotes,
  }]);
  const { patch } = await present(room, request, academyOrigin, course);
  await patch({ currentSlideIndex: 1 });
  const parts = room.locator('#xp-notes-body .xp-note');
  await expect(parts).toHaveCount(3, { timeout: 8000 });
  await expect(parts.first().locator('em')).toHaveText('nadruk');
  await expect(parts.nth(1).locator('u')).toHaveText('Herhaal');
  const before = await parts.nth(1).locator('u').evaluate(node => {
    const range = document.createRange();
    range.selectNodeContents(node.closest('p'));
    range.setEndBefore(node);
    return range.toString();
  });
  expect(before).toBe('DOEL: Herhaal.\n');
  await expect(parts.nth(1).locator('em')).toHaveCount(0);
  await expect(parts.last().locator('.xp-note-lead em')).toHaveText('DOEL');
  await expect(parts.last().locator('span strong')).toHaveText('Herhaal');
});

test('the room and the phone show the same emphasis in a question, answers and explanation', async ({ academyPage: room, academyOrigin, request, browser }) => {
  const question = Model.createBlock('mcq');
  Object.assign(question.data, {
    question: marked('🍂 Wat neem je mee?', 'neem'),
    graded: true,
    explanation: marked('Kies wat bij je past.', 'bij je', 2),
  });
  Object.assign(question.data.options[0], { label: marked('Mijn <plan>', '<plan>', 4), isCorrect: true });
  const course = await save(request, academyOrigin, [{
    title: marked('De laatste stap: 🍂 Wat neem je mee?', 'laatste', 2), blocks: [question],
    presenterNotes: marked('DOEL: Eerst stemmen.\nVRAAG: Wie wil iets delen?', 'iets delen', 4),
  }], { startPage: {
    title: marked('Welkom op de cursus', 'cursus', 4),
    scanToJoin: marked('Scan deze code', 'Scan', 2),
    joinLine: marked('Open met code {address} code', 'code', 4),
  } });
  const { patch, join, stage } = await present(room, request, academyOrigin, course);
  await expect(stage.locator('.xp-lobby-title u')).toHaveText('cursus');
  await expect(stage.locator('.xp-qr-heading em')).toHaveText('Scan');
  await expect(stage.locator('.xp-join-words').first().locator('u')).toHaveCount(0);
  await expect(stage.locator('.xp-join-words').last().locator('u')).toHaveText('code');
  await patch({ currentSlideIndex: 1 });
  const phone = await browser.newPage({ viewport: { width: 375, height: 667 }, colorScheme: 'dark', hasTouch: true });
  try {
    await phone.goto(join);
    await expect(phone.locator('.xl-welcome-card .xl-title u')).toHaveText('cursus');
    await phone.getByRole('button', { name: 'Doe mee' }).tap();
    await expect(stage.locator('.xp-slide-title')).toHaveText('De laatste stap', { timeout: 8000 });
    await expect(stage.locator('.xp-slide-title em')).toHaveText('laatste');
    await expect(room.locator('#xp-notes-body .xp-note u')).toHaveText('iets delen');
    await expect(phone.getByText('Wie wil iets delen?', { exact: false })).toHaveCount(0);
    for (const [view, heading, answer] of [[stage, '.xp-live-question', '.xp-bar-label'], [phone, '.xl-question-title', '.xl-choice-text']]) {
      await expect(view.locator(heading)).toHaveText(question.data.question.nl);
      const word = view.locator(heading + ' strong em u');
      await expect(word).toHaveText('neem');
      await expect(word).toHaveCSS('font-style', 'italic');
      await expect(word).toHaveCSS('text-decoration-line', 'underline');
      await expect(view.locator(answer + ' u')).toHaveText('<plan>');
      await expect(view.locator(answer + ' plan')).toHaveCount(0);
    }
    const choice = phone.getByRole('radio', { name: 'Mijn <plan>' });
    const sent = phone.waitForResponse(response => response.url().endsWith('/answer'));
    await choice.tap();
    expect((await (await sent).json()).value).toBe(question.data.options[0].id);
    await patch({ resultsVisible: true, revealCorrect: true });
    await expect(stage.locator('.xp-live-explanation em')).toHaveText('bij je', { timeout: 8000 });
    await expect(phone.locator('.xl-explanation em')).toHaveText('bij je', { timeout: 8000 });
    await expect(stage.locator('.is-correct .xp-bar-label u')).toHaveText('<plan>');
    await expect(phone.locator('.is-correct .xl-choice-text u')).toHaveText('<plan>');
    await expect(phone.locator('.xl-your-choice u')).toHaveText('<plan>');
    await room.screenshot({ path: test.info().outputPath('room.png'), animations: 'disabled' });
    await phone.screenshot({ path: test.info().outputPath('phone-dark.png'), animations: 'disabled' });
    // The projected heading uses a font with no italic face. An em can compute to italic yet appear upright.
    const title = stage.locator('.xp-slide-title');
    const italic = await title.screenshot({ animations: 'disabled' });
    await title.evaluate(node => node.replaceChildren(node.textContent));
    const plain = await title.screenshot({ animations: 'disabled' });
    expect(italic.equals(plain)).toBe(false);
  } finally { await phone.close(); }
});

for (const existing of [false, true]) {
  test('formatting both sides of ' + (existing ? 'a saved' : 'a new') + ' join line survives editing and reload', async ({ academyPage: page, academyOrigin, request }) => {
    const startPage = existing ? { joinLine: { nl: 'Open {address} en typ de code.' } } : {};
    const course = await save(request, academyOrigin, [{ title: { nl: 'Voorbeeld' }, blocks: [Model.createBlock('callout')] }], { startPage });
    await page.goto(academyOrigin + '/expedities/' + course.id + '/bewerken');
    await page.locator('#el-nav-start-page').click();
    const line = page.locator('#el-canvas-card .xp-lobby-join');
    const before = line.getByRole('textbox', { name: 'Tekst voor het webadres' });
    const after = line.getByRole('textbox', { name: 'Tekst na het webadres' });
    if (!existing) await after.fill('en typ de code.');
    await after.press('ControlOrMeta+a');
    await after.press('ControlOrMeta+u');
    await expect(after.locator('u')).toHaveText('en typ de code.');
    // Lengthening the first half must move the underline with the second half.
    await before.fill('Ga naar de website');
    await before.press('ControlOrMeta+a');
    await before.press('ControlOrMeta+i');
    await expect(before.locator('em')).toHaveText('Ga naar de website');
    await expect.poll(async () => {
      const response = await request.get(academyOrigin + '/api/elearning/expeditions/' + course.id, { headers });
      const saved = (await response.json()).expedition.startPage.joinLine;
      return saved?._format?.nl?.map(run => [saved.nl.slice(run.start, run.end), run.style]);
    }).toEqual([['Ga naar de website', 2], ['en typ de code.', 4]]);
    await page.reload();
    await page.locator('#el-nav-start-page').click();
    await expect(before.locator('em')).toHaveText('Ga naar de website');
    await expect(after.locator('u')).toHaveText('en typ de code.');
    await expect(line.locator(':scope > strong')).toHaveText(new URL(academyOrigin).host + '/doe-mee');
  });
}

test('formatting follows the chosen language and excludes generated scale labels', async ({ academyPage: room, academyOrigin, request, browser }) => {
  const bilingual = (nl, de) => ({ nl, de, _format: {
    nl: [{ start: 0, end: nl.length, style: 2 }],
    de: [{ start: 0, end: de.length, style: 4 }],
  } });
  const statement = Model.createBlock('myth_fact');
  Object.assign(statement.data, {
    statement: bilingual('Dit lukt.', 'Das klappt.'),
    answerPair: 'custom', mythLabel: bilingual('Niet nu', 'Jetzt nicht'), factLabel: bilingual('Nu', 'Jetzt'),
  });
  const scale = Model.createBlock('scale');
  Object.assign(scale.data, {
    question: bilingual('Hoe vaak?', 'Wie oft?'), minLabel: bilingual('Nooit', 'Nie'), maxLabel: bilingual('10 · Altijd', '10 · Immer'),
  });
  const course = await save(request, academyOrigin, [
    { title: { nl: 'Dit lukt.', de: 'Das klappt.' }, blocks: [statement] },
    { title: { nl: 'Frequentie', de: 'Häufigkeit' }, blocks: [scale] },
  ], { bilingual: true });
  const { patch, join, stage } = await present(room, request, academyOrigin, course);
  await patch({ currentSlideIndex: 1, language: 'de' });
  const phone = await browser.newPage({ viewport: { width: 375, height: 667 }, locale: 'nl-NL' });
  try {
    await phone.goto(join);
    await phone.getByRole('button', { name: 'Mitmachen' }).click();
    await expect(stage.locator('.xp-slide-title u')).toHaveText('Das klappt.', { timeout: 8000 });
    await expect(stage.locator('.xp-bar-label u')).toHaveText(['Jetzt nicht', 'Jetzt']);
    await expect(phone.locator('.xl-choice-text u')).toHaveText(['Jetzt nicht', 'Jetzt']);
    await phone.locator('.xp-language').click();
    await phone.getByRole('button', { name: 'Nederlands' }).click();
    await expect(phone.locator('.xl-choice-text em')).toHaveText(['Niet nu', 'Nu']);
    await expect(phone.locator('.xl-choice-text u')).toHaveCount(0);
    await patch({ currentSlideIndex: 2 });
    await expect(stage.locator('.xp-scale-ends > span')).toHaveText(['0 · Nie', '10 · Immer'], { timeout: 8000 });
    await expect(stage.locator('.xp-scale-ends u')).toHaveText(['Nie', '10 · Immer']);
    await expect(phone.locator('.xl-scale-ends > span')).toHaveText(['0 · Nooit', '10 · Altijd'], { timeout: 8000 });
    await expect(phone.locator('.xl-scale-ends em')).toHaveText(['Nooit', '10 · Altijd']);
    await phone.screenshot({ path: test.info().outputPath('phone-light.png'), animations: 'disabled' });
  } finally { await phone.close(); }
});

test('the editor previews preserve formatted excerpts and use the author’s own phone text when present', async ({ academyPage: page, academyOrigin, request }) => {
  const block = Model.createBlock('callout');
  block.data.body = marked('Eén.\nTwee woorden. Drie. Vier.', 'woorden');
  const next = Model.createBlock('callout');
  next.data.body = marked('Alleen op de beamer.', 'beamer', 4);
  const rich = Model.createBlock('richtext');
  rich.data.body.nl = '## Begin\n**Een [i][u]stuk[/u][/i] tekst**. [Lees meer](https://example.test/). A_b > 0.';
  const course = await save(request, academyOrigin, [
    { title: marked('Een nieuw begin', 'nieuw', 2), blocks: [block] },
    { title: { nl: 'Op je telefoon' }, phoneText: marked('Kies een doel.', 'doel', 1), blocks: [next] },
    { title: { nl: 'Een tekst' }, blocks: [rich] },
  ]);
  await page.goto(academyOrigin + '/expedities/' + course.id + '/bewerken?step=step_0');
  await page.getByRole('tab', { name: 'Voorbeeld', exact: true }).click();
  await expect(page.locator('.el-beamer-screen .xp-slide-title em')).toHaveText('nieuw');
  await page.getByRole('radio', { name: 'Telefoon', exact: true }).click();
  const phone = page.frameLocator('.ac-phone-device iframe');
  await phone.getByRole('button', { name: 'Doe mee' }).click();
  await expect(phone.locator('.xl-title em')).toHaveText('nieuw');
  await expect(phone.locator('.xl-info-text')).toHaveText('Eén. Twee woorden. Drie.');
  await expect(phone.locator('.xl-info-text strong em u')).toHaveText('woorden');
  await page.keyboard.press('ArrowRight');
  await expect(phone.locator('.xl-info-text')).toHaveText('Kies een doel.');
  await expect(phone.locator('.xl-info-text strong')).toHaveText('doel');
  await page.keyboard.press('ArrowRight');
  await expect(phone.locator('.xl-info-text')).toHaveText('Begin Een stuk tekst. Lees meer. A_b > 0.');
  await expect(phone.locator('.xl-info-text strong em u')).toHaveText('stuk');
  await expect(phone.locator('.xl-info-text a')).toHaveCount(0);
});
