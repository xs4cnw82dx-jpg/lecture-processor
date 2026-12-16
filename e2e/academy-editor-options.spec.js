// The text of a choice is typed on the slide only; the settings show it and keep what the slide does not.
const { test, expect } = require('./helpers/academy-service');
const { createRequire } = require('node:module');

const Model = createRequire(__filename)('../static/js/elearning-model.js');
const AUTH = { Authorization: 'Bearer academy-preview-token' };
const text = nl => ({ nl, de: '', en: '' });

async function createCourse(request, origin, blocks) {
  const draft = Model.createExpeditionPreset('blank', 'Keuzes op de dia', 'nl');
  draft.modules[0].steps = blocks.map((block, index) => Object.assign({}, draft.modules[0].steps[0], {
    id: 'stp_' + index, title: text('Stap ' + (index + 1)), blocks: [block] }));
  const response = await request.post(origin + '/api/elearning/expeditions', { headers: AUTH, data: draft });
  expect(response.ok(), await response.text()).toBe(true);
  return (await response.json()).expedition;
}

const savedBlock = async (request, origin, course, step) => {
  const response = await request.get(origin + '/api/elearning/expeditions/' + course.id, { headers: AUTH });
  return (await response.json()).expedition.modules[0].steps[step].blocks[0];
};

async function openStep(page, origin, course, step) {
  await page.goto(origin + '/expedities/' + course.id + '/bewerken?module=' + course.modules[0].id + '&step=stp_' + step);
  const block = page.locator('.el-canvas-block-wrap').first();
  const toggle = block.locator('.el-block-properties');
  if (await toggle.getAttribute('aria-pressed') === 'false') await toggle.click();
  return block;
}

// Tab from the question until the keyboard reaches `field`; a keyboard user gets there without a mouse.
async function tabTo(page, start, field) {
  await start.focus();
  for (let presses = 0; presses < 12; presses += 1) {
    if (await field.evaluate(node => node === document.activeElement)) return;
    await page.keyboard.press('Tab');
  }
  throw new Error('The keyboard did not reach the field');
}

test('the options of a question are typed on the slide with the keyboard; the settings only show them', async ({ academyPage: page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const question = Object.assign(Model.createBlock('mcq'), { id: 'blk_mcq' });
  question.data.question = text('Hoe vaak beweeg je?');
  question.data.options[0].label = text('Nooit');
  question.data.options[1].label = text('Soms');
  question.data.graded = true;
  const course = await createCourse(request, academyOrigin, [question]);
  const block = await openStep(page, academyOrigin, course, 0);
  const settings = page.locator('#el-inspector-body');

  // The settings keep what the slide does not have, and name the option without a second field for its text.
  await expect(settings.getByRole('textbox', { name: 'Label' })).toHaveCount(0);
  await expect(settings.locator('.el-insp-card').filter({ hasText: 'Optie A' })).toContainText('Nooit');
  await expect(settings.getByLabel('Markeren als juist antwoord')).toHaveCount(2);
  await expect(settings.getByRole('textbox', { name: 'Feedback per antwoordoptie (optioneel)' })).toHaveCount(2);

  // On the slide each option is a named text field that the keyboard reaches; a space stays a space.
  const second = block.getByRole('textbox', { name: 'Optie B' });
  await tabTo(page, block.getByRole('heading', { name: 'Hoe vaak beweeg je?' }), second);
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('Elke dag een uur');
  await expect(second).toHaveText('Elke dag een uur');
  await expect.poll(async () => (await savedBlock(request, academyOrigin, course, 0)).data.options[1].label.nl, { timeout: 15_000 })
    .toBe('Elke dag een uur');
  // Once typing pauses, the settings show the new text too.
  await expect(settings.locator('.el-insp-card').filter({ hasText: 'Optie B' })).toContainText('Elke dag een uur');
});

test('pictures and background questions keep their texts on the slide, with their order and remove buttons in the settings', async ({ academyPage: page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const pictures = Object.assign(Model.createBlock('image_choice'), { id: 'blk_pictures' });
  const profile = Object.assign(Model.createBlock('profile_form'), { id: 'blk_profile' });
  const course = await createCourse(request, academyOrigin, [pictures, profile]);
  const settings = page.locator('#el-inspector-body');

  let block = await openStep(page, academyOrigin, course, 0);
  const firstLabel = pictures.data.options[0].label.nl;
  await expect(settings.getByRole('textbox', { name: 'Label' })).toHaveCount(0);
  await expect(settings.getByRole('textbox', { name: 'Korte uitleg (optioneel)' })).toHaveCount(0);
  await expect(settings.locator('.el-insp-card').filter({ hasText: 'Plaatje 1' })).toContainText(firstLabel);
  await expect(settings.getByRole('button', { name: /Plaatje 1/ })).not.toHaveCount(0);
  const detail = block.getByRole('textbox', { name: 'Korte uitleg bij plaatje 1' });
  await detail.click();
  await page.keyboard.type('De onderrug');
  await expect.poll(async () => (await savedBlock(request, academyOrigin, course, 0)).data.options[0].detail.nl, { timeout: 15_000 })
    .toBe('De onderrug');

  block = await openStep(page, academyOrigin, course, 1);
  const choice = block.getByRole('textbox', { name: 'Keuze 1' }).first();
  const firstChoice = profile.data.options[0].label.nl;
  await expect(choice).toHaveText(firstChoice);
  await expect(settings.getByRole('textbox', { name: 'Keuze 1' })).toHaveCount(0);
  await expect(settings.locator('.el-option-row').first()).toContainText(firstChoice);
  await choice.click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('Geen opleiding');
  await expect.poll(async () => (await savedBlock(request, academyOrigin, course, 1)).data.options[0].label.nl, { timeout: 15_000 })
    .toBe('Geen opleiding');
});

test('while editing another language the settings say which choices are not translated yet', async ({ academyPage: page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const question = Object.assign(Model.createBlock('mcq'), { id: 'blk_mcq' });
  question.data.options[0].label = { nl: 'Nooit', de: 'Nie', en: '' };
  question.data.options[1].label = text('Soms');
  const course = await createCourse(request, academyOrigin, [question]);
  await openStep(page, academyOrigin, course, 0);
  await page.locator('#el-edit-lang-host .el-dd-trigger').click();
  await page.getByRole('option', { name: /Deutsch/ }).click();
  const settings = page.locator('#el-inspector-body');
  await expect(settings.locator('.el-insp-card').filter({ hasText: 'Optie A' }).locator('.el-option-context')).toHaveText('Nie');
  const untranslated = settings.locator('.el-insp-card').filter({ hasText: 'Optie B' }).locator('.el-option-context');
  await expect(untranslated).toHaveText('Nog niet vertaald: Soms');
  await expect(untranslated).toHaveClass(/xped-caption/);
});

for (const [width, height] of [[1280, 900], [390, 844]]) {
  test(`a choice added in the settings is typed on the slide straight away (${width} px)`, async ({ academyPage: page, academyOrigin, request }) => {
    await page.setViewportSize({ width, height });
    const pictures = Object.assign(Model.createBlock('image_choice'), { id: 'blk_pictures' });
    const profile = Object.assign(Model.createBlock('profile_form'), { id: 'blk_profile' });
    const course = await createCourse(request, academyOrigin, [pictures, profile]);
    const settings = page.locator('#el-inspector-body');

    let block = await openStep(page, academyOrigin, course, 0);
    const addPicture = settings.getByRole('button', { name: '+ Plaatje toevoegen' });
    await addPicture.focus();
    await page.keyboard.press('Enter');
    const newPicture = block.getByRole('textbox', { name: 'Plaatje ' + (pictures.data.options.length + 1), exact: true });
    await expect(newPicture).toBeFocused();
    await expect(newPicture).toBeInViewport();
    await page.keyboard.type('Een knie');
    await expect.poll(async () => (await savedBlock(request, academyOrigin, course, 0)).data.options.at(-1).label.nl, { timeout: 15_000 })
      .toBe('Een knie');

    block = await openStep(page, academyOrigin, course, 1);
    const firstQuestion = profile.data.questions[0];
    const shown = profile.data.options.filter(option => option.question === firstQuestion.id).length;
    await settings.getByRole('button', { name: '+ Keuze toevoegen' }).first().focus();
    await page.keyboard.press('Enter');
    const newChoice = block.getByRole('group', { name: firstQuestion.label.nl }).getByRole('textbox', { name: 'Keuze ' + (shown + 1), exact: true });
    await expect(newChoice).toBeFocused();
    await expect(newChoice).toBeInViewport();
    await page.keyboard.type('Promotie');
    await expect.poll(async () => {
      const saved = await savedBlock(request, academyOrigin, course, 1);
      return saved.data.options.filter(option => option.question === firstQuestion.id).at(-1).label.nl;
    }, { timeout: 15_000 }).toBe('Promotie');
  });
}

for (const width of [1280, 375]) {
  test('a pointer can move a video to the next step from the bottom of the inspector at ' + width, async ({ academyPage: page, academyOrigin, request }) => {
    await page.setViewportSize({ width, height: width === 1280 ? 850 : 812 });
    await page.addInitScript(() => sessionStorage.setItem('xped-small-screen', '1'));
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const video = Model.createBlock('video');
    const textBlock = Model.createBlock('richtext');
    const course = await createCourse(request, academyOrigin, [video, textBlock]);
    await openStep(page, academyOrigin, course, 0);
    const settings = page.locator('#el-inspector-body');
    await settings.locator('.el-more-options summary').click();
    const picker = settings.getByRole('button', { name: /Blok naar een andere stap verplaatsen/ });
    await picker.click();
    const option = page.getByRole('option', { name: /Stap 2/ });
    await expect(option).toBeInViewport({ ratio: 1 });
    await option.click();
    await settings.getByRole('button', { name: 'Blok hierheen verplaatsen' }).click();
    await expect.poll(async () => {
      const response = await request.get(academyOrigin + '/api/elearning/expeditions/' + course.id, { headers: AUTH });
      const { expedition } = await response.json();
      return expedition.modules[0].steps.map(step => step.blocks.map(block => block.id));
    }).toEqual([[], [textBlock.id, video.id]]);
  });
}
