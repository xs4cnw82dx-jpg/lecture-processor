const { test, expect } = require('./helpers/academy-service');

const AUTH = { Authorization: 'Bearer academy-preview-token' };

// Opens the step with this id: by default the step with text and a picture. The starter is a presentation.
async function open(page, request, origin, stepId = 'stp_2', kind = 'presentation') {
  const { expedition: starter } = await (await request.get(origin + '/api/academy/starters/wij-teams-live', { headers: AUTH })).json();
  const { expedition } = await (await request.post(origin + '/api/elearning/expeditions', { headers: AUTH, data: { ...starter, deliveryMode: kind } })).json();
  const order = starter.modules.flatMap(module => module.steps.map(step => step.id));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(origin + '/expedities/' + expedition.id + '/bewerken');
  await page.locator('.el-step-row').nth(order.indexOf(stepId)).click();
  const saved = async () => (await (await request.get(origin + '/api/elearning/expeditions/' + expedition.id, { headers: AUTH })).json()).expedition;
  const savedStep = async () => (await saved()).modules.flatMap(module => module.steps).find(step => step.id === stepId);
  return { expedition, order, saved, savedStep };
}

test('the settings of a step are one click away, and the beamer layout is saved', async ({ academyPage: page, academyOrigin, request }) => {
  const { savedStep } = await open(page, request, academyOrigin);
  await page.getByRole('button', { name: 'Instellingen van deze stap' }).click();
  const dialog = page.getByRole('dialog', { name: 'Instellingen van deze stap' });
  await dialog.getByRole('button', { name: 'In het midden' }).click();
  await expect(dialog.getByRole('button', { name: 'In het midden' })).toHaveAttribute('aria-pressed', 'true');
  await expect(dialog.getByRole('button', { name: 'In het midden' })).toBeFocused();
  await dialog.getByRole('textbox', { name: 'Tekst op de telefoon' }).fill('Luister even mee.');
  // Settings for the whole course are on the course page; speaker notes have their one place below the slide.
  await expect(dialog.getByRole('switch')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Naar de spreeknotities' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('#el-presenter-notes')).toBeFocused();
  await page.locator('#el-presenter-notes').fill('Eerst even stil zijn.');
  await expect.poll(async () => {
    const step = await savedStep();
    return [step.titleAlign, step.presenterNotes?.nl, step.phoneText?.nl];
  }).toEqual(['center', 'Eerst even stil zijn.', 'Luister even mee.']);
});

test('the phone preview is the page of a participant at the width of a real phone', async ({ academyPage: page, academyOrigin, request }) => {
  // A course for both, so the phone shows the room and the participant on their own.
  const { expedition, order } = await open(page, request, academyOrigin, 'stp_1', 'hybrid');
  await page.getByRole('tab', { name: 'Voorbeeld', exact: true }).click();
  await page.getByRole('radio', { name: 'Tijdens de presentatie' }).click();
  await page.locator('#el-pv-mobile').click();
  const frame = page.frameLocator('.ac-phone-device iframe');
  // In the room a participant joins first, on the screen that says that taking part is anonymous.
  await expect(frame.locator('.xl-anonymous')).toBeVisible();
  await frame.getByRole('button', { name: 'Doe mee' }).click();
  await expect(frame.locator('.xl-word-form input[type="text"]')).toBeVisible();
  expect(await frame.locator('body').evaluate(() => [innerWidth, innerHeight])).toEqual([390, 664]);
  await frame.locator('.xl-word-form input[type="text"]').fill('voorbeeldwoord');
  await frame.locator('.xl-word-form button[type="submit"]').click();
  await expect(frame.locator('.xl-word-chip')).toContainText('voorbeeldwoord');
  // Past the questions that follow, to the first step with text and a picture.
  for (let step = order.indexOf('stp_1'); step < order.indexOf('stp_2'); step++) await page.getByRole('button', { name: 'Volgende stap' }).click();
  await expect(frame.locator('.xl-info-card')).toBeVisible();
  // On their own, on the phone too, at the same step.
  await page.getByRole('radio', { name: 'Zelf volgen' }).click();
  await page.locator('#el-pv-mobile').click();
  await expect(frame.locator('.xped-step-title')).toHaveText('Jouw pijn is altijd 100% echt');
  await expect(page.locator('.ac-phone-notes li').first()).toBeVisible();
  // Trying it out leaves nothing behind: no session, no answers and nothing in this browser.
  expect((await (await request.get(academyOrigin + '/api/elearning/expeditions/' + expedition.id + '/live-sessions', { headers: AUTH })).json()).session).toBeNull();
  expect(await page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('xped-live:') || key.startsWith('xped_el_progress')))).toEqual([]);
});

test('the phone preview behaves as a participant who shares answers', async ({ academyPage: page, academyOrigin, request }) => {
  const { expedition: starter } = await (await request.get(academyOrigin + '/api/academy/starters/wij-teams-live', { headers: AUTH })).json();
  const { expedition } = await (await request.post(academyOrigin + '/api/elearning/expeditions', { headers: AUTH, data: { ...starter, deliveryMode: 'elearning' } })).json();
  await request.post(academyOrigin + '/api/elearning/expeditions/' + expedition.id + '/sharing', {
    headers: AUTH, data: { action: 'update_public', enabled: true, collectResponses: true, allowStepComments: true },
  });
  const order = starter.modules.flatMap(module => module.steps.map(step => step.id));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(academyOrigin + '/expedities/' + expedition.id + '/bewerken');
  await page.locator('.el-step-row').nth(order.indexOf('stp_2')).click();
  await page.getByRole('tab', { name: 'Voorbeeld', exact: true }).click();
  await page.locator('#el-pv-mobile').click();
  const frame = page.frameLocator('.ac-phone-device iframe');
  // The participant is asked first, as on their own phone, and shares.
  await frame.getByRole('radio', { name: /Ja, ik deel/ }).click();
  await frame.locator('.el-consent-card').getByRole('button', { name: 'Volgende' }).click();
  // A participant who shares answers can leave a comment on a step; the preview shows that too.
  await expect(frame.locator('.el-review-wrap')).toBeVisible();
});

test('only the Academy itself can show the phone page in a frame', async ({ academyOrigin, request }) => {
  for (const [path, ancestors] of [['/telefoonvoorbeeld/zelf', "frame-ancestors 'self'"], ['/telefoonvoorbeeld/presentatie', "frame-ancestors 'self'"], ['/doe-mee', "frame-ancestors 'none'"]]) {
    const response = await request.get(academyOrigin + path);
    expect(response.status()).toBe(200);
    expect(response.headers()['content-security-policy']).toContain(ancestors);
  }
  expect((await request.get(academyOrigin + '/telefoonvoorbeeld/iets')).status()).toBe(404);
});

test('a picture is whole until the author moves it inside a frame', async ({ academyPage: page, academyOrigin, request }) => {
  const { savedStep } = await open(page, request, academyOrigin);
  const picture = page.locator('#el-canvas-card .xped-block-image');
  await picture.click();
  await page.locator('[data-insp=block]').click();
  const settings = page.locator('#el-inspector');
  await expect(settings.getByRole('button', { name: 'Hele afbeelding' })).toHaveAttribute('aria-pressed', 'true');
  await expect(picture.locator('img')).toHaveCSS('object-fit', 'contain');
  await settings.getByRole('button', { name: 'Uitsnede' }).click();
  await settings.getByRole('button', { name: '21:9' }).click();
  const editor = settings.locator('.el-crop-editor');
  await expect(editor.locator('img')).toHaveJSProperty('complete', true);
  const box = await editor.locator('.xped-crop').boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 20, { steps: 4 });
  await page.mouse.up();
  await settings.getByRole('slider').fill('150');
  const image = async () => (await savedStep()).blocks.find(block => block.type === 'image').data;
  await expect.poll(async () => (await image()).cropZoom).toBe(150);
  const moved = await image();
  expect(moved.cropRatio).toBe('21:9');
  expect(moved.focalY).toBeLessThan(50);
  await editor.focus();
  await editor.press('ArrowDown');
  await expect.poll(async () => (await image()).focalY).toBe(moved.focalY + 2);
  await page.reload();
  const shown = picture.locator('.xped-crop');
  await expect(shown).toHaveAttribute('data-ratio', '21-9');
  const size = await shown.boundingBox();
  expect(Math.abs(size.width / size.height - 21 / 9)).toBeLessThan(0.02);
  await editor.dblclick();
  await expect.poll(async () => (await image()).cropZoom).toBe(100);
});

test('the sharing page reminds of pictures without a description, and a decoration needs none', async ({ academyPage: page, academyOrigin, request }) => {
  const { expedition } = await open(page, request, academyOrigin);
  const sharing = academyOrigin + '/expedities/' + expedition.id + '#delen';
  const settings = page.locator('#el-inspector');
  const picture = async () => {
    await page.locator('#el-canvas-card .xped-block-image').click();
    await page.locator('[data-insp=block]').click();
  };
  await picture();
  await settings.getByRole('textbox', { name: 'Alternatieve tekst' }).fill('');
  await expect(page.locator('#el-save-state')).toHaveText('Opgeslagen');
  await page.goto(sharing);
  await expect(page.locator('#xc-undescribed')).toContainText('1 afbeelding heeft nog geen beschrijving');
  await page.getByRole('link', { name: 'Laat de eerste zien' }).click();
  await picture();
  await settings.getByRole('switch', { name: /Alleen versiering/ }).check();
  await expect(page.locator('#el-save-state')).toHaveText('Opgeslagen');
  await page.goto(sharing);
  await expect(page.locator('#xc-learner-link')).not.toBeEmpty();
  await expect(page.locator('#xc-undescribed')).toHaveCount(0);
});

test('a question with answers is deleted only after a warning', async ({ academyPage: page, academyOrigin, request }) => {
  const { expedition } = await (await request.post(academyOrigin + '/api/elearning/expeditions', { headers: AUTH, data: {
    title: 'Met antwoorden', defaultLanguage: 'nl', enabledLanguages: ['nl'],
    modules: [{ id: 'mod_a', title: { nl: 'Station' }, steps: [{ id: 's1', title: { nl: 'Stap' }, blocks: [
      { id: 'blk_q', type: 'myth_fact', data: { statement: { nl: 'Rust helpt altijd' }, correctAnswer: 'myth' } }] }] }] } })).json();
  const { share } = await (await request.post(academyOrigin + '/api/elearning/expeditions/' + expedition.id + '/sharing', { headers: AUTH, data: { action: 'update_public', enabled: true, collectResponses: true } })).json();
  const open = academyOrigin + '/api/elearning/public/' + share.token;
  const { collectionVersion } = (await (await request.get(open)).json()).expedition.shareOptions;
  expect((await request.post(open + '/responses', { data: { sessionId: 'lrn_answered_1', consent: true, collectionVersion, answers: { blk_q: 'myth' } } })).ok()).toBe(true);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(academyOrigin + '/expedities/' + expedition.id + '/bewerken');
  await page.locator('.el-step-row').first().click();
  const block = page.locator('[data-wrap-block-id="blk_q"]');
  await block.click({ position: { x: 4, y: 4 } });
  await page.getByRole('button', { name: 'Blok verwijderen' }).click();
  const warning = page.getByRole('dialog', { name: 'Vraag met antwoorden verwijderen?' });
  await expect(warning).toContainText('1 deelnemer heeft deze vraag beantwoord');
  await warning.getByRole('button', { name: 'Annuleren' }).click();
  await expect(block).toBeVisible();
  await expect(warning).toHaveCount(0);
  await block.getByRole('button', { name: 'Blok verwijderen' }).click();
  await warning.getByRole('button', { name: 'Blok verwijderen' }).click();
  await expect(block).toHaveCount(0);
});

test('the beamer settings say that they change only the beamer, in the dialog and in the panel', async ({ academyPage: page, academyOrigin, request }) => {
  await open(page, request, academyOrigin);
  const note = 'Deze instellingen veranderen alleen de beamer. De dia in de editor blijft hetzelfde; bekijk het resultaat in het voorbeeld Beamer (16:9).';
  await page.getByRole('button', { name: 'Instellingen van deze stap' }).click();
  const dialog = page.getByRole('dialog', { name: 'Instellingen van deze stap' });
  const inDialog = dialog.locator('.el-beamer-settings .ac-notice[data-tone="warning"]');
  await expect(inDialog).toHaveText(note);
  // It comes before the choices it is about.
  expect(await inDialog.evaluate(node => node.compareDocumentPosition(node.parentElement.querySelector('.el-choice-row')) & Node.DOCUMENT_POSITION_FOLLOWING)).toBeTruthy();
  await dialog.getByRole('button', { name: 'Klaar' }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole('tab', { name: 'Station', exact: true }).click();
  await expect(page.locator('#el-inspector-body .el-beamer-settings .ac-notice[data-tone="warning"]')).toHaveText(note);
  // The note names the preview that shows the beamer, as that preview names itself.
  await page.getByRole('tab', { name: 'Voorbeeld' }).click();
  const preview = page.locator('#el-pv-beamer');
  expect(note).toContain(await preview.textContent());
  await preview.click();
  await expect(page.locator('#el-preview-container .xp-slide')).toBeVisible();
});

test('the beamer preview shows the bar the room sees and the wide slide, with example results that add up', async ({ academyPage: page, academyOrigin, request }) => {
  const { order } = await open(page, request, academyOrigin, 'stp_9');
  await page.getByRole('tab', { name: 'Voorbeeld' }).click();
  await page.locator('#el-pv-beamer').click();
  const screen = page.locator('.el-beamer-screen');
  await expect(screen.locator('.xp-station-pill')).toHaveText('Station 2: Het slimme alarmsysteem');
  await expect(screen.locator('.xp-slide-counter')).toHaveText((order.indexOf('stp_9') + 1) + ' / ' + order.length);
  await expect(screen.locator('.xped-code')).toHaveText(/^[A-Z2-9]{3} [A-Z2-9]{3}$/);
  // A 16:9 beamer loses height to the bar, so the slide is wider than 16:9, as in the room.
  const shape = await screen.evaluate(node => {
    const box = node.getBoundingClientRect();
    const canvas = node.querySelector('.xp-canvas-box').getBoundingClientRect();
    return { screen: box.width / box.height, slide: canvas.width / canvas.height, bar: node.querySelector('.xp-stage-topbar').getBoundingClientRect().height / box.height };
  });
  expect(Math.abs(shape.screen - 16 / 9)).toBeLessThan(0.02);
  expect(shape.slide).toBeGreaterThan(16 / 9 + 0.05);
  expect(shape.bar).toBeLessThan(0.09);
  await page.getByRole('button', { name: 'Toon voorbeeldresultaten' }).click();
  const total = Number((await screen.locator('.xp-vote-pill').textContent()).match(/\d+/)[0]);
  const people = (await screen.locator('.xp-bar-val').allTextContents()).map(value => Number(value.match(/^\d+$/)[0]));
  expect(people.reduce((a, b) => a + b, 0)).toBe(total);

  // Written answers and background questions show example answers too.
  for (const [stepId, check] of [['stp_over', async () => {
    await expect(screen.locator('.xp-profile-question:not([hidden]) .xp-bar-val').first()).toHaveText(/^\d+$/);
    // The preview turns the pages of the results before it goes to another step.
    const label = screen.locator('.xp-slide-part');
    await expect(label).toHaveText(/^Vra(ag|gen) 1/);
    const first = await screen.locator('.xp-profile-question:not([hidden]) h3').first().textContent();
    await page.locator('.el-beamer-bar').getByRole('button', { name: /Volgende/ }).click();
    await expect(label).not.toHaveText(/^Vra(ag|gen) 1/);
    await expect(screen.locator('.xp-profile-question:not([hidden]) h3').first()).not.toHaveText(first);
    await expect(screen.locator('.xp-slide-counter')).toHaveText((order.indexOf('stp_over') + 1) + ' / ' + order.length);
  }],
    ['stp_check', async () => expect(screen.locator('.xp-picture-value').first()).toHaveText(/^Begin: \d+$/)]]) {
    await page.getByRole('tab', { name: 'Maken' }).click();
    await page.locator('.el-step-row').nth(order.indexOf(stepId)).click();
    await page.getByRole('tab', { name: 'Voorbeeld' }).click();
    await page.getByRole('button', { name: 'Toon voorbeeldresultaten' }).click();
    await check();
  }
});
