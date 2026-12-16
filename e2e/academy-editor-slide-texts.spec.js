// A background question's wording, balance factors, points on a picture and sources are typed on the slide only;
// the settings show each text and keep what the slide does not have.
const { test, expect } = require('./helpers/academy-service');
const { createRequire } = require('node:module');

const Model = createRequire(__filename)('../static/js/elearning-model.js');
const AUTH = { Authorization: 'Bearer academy-preview-token' };
const text = nl => ({ nl, de: '', en: '' });
const SIZES = [[1280, 900], [390, 844]];
const EMPTY = 'Nog leeg. Typ de tekst op de dia.';

// One step per list of blocks.
async function createCourse(request, origin, steps) {
  const draft = Model.createExpeditionPreset('blank', 'Teksten op de dia', 'nl');
  draft.modules[0].steps = steps.map((blocks, index) => Object.assign({}, draft.modules[0].steps[0], {
    id: 'stp_' + index, title: text('Stap ' + (index + 1)), blocks }));
  const response = await request.post(origin + '/api/elearning/expeditions', { headers: AUTH, data: draft });
  expect(response.ok(), await response.text()).toBe(true);
  return (await response.json()).expedition;
}

const savedBlock = async (request, origin, course, step, index = 0) => {
  const response = await request.get(origin + '/api/elearning/expeditions/' + course.id, { headers: AUTH });
  return (await response.json()).expedition.modules[0].steps[step].blocks[index];
};

async function openStep(page, origin, course, step) {
  await page.goto(origin + '/expedities/' + course.id + '/bewerken?module=' + course.modules[0].id + '&step=stp_' + step);
  const block = page.locator('.el-canvas-block-wrap').first();
  const toggle = block.locator('.el-block-properties');
  if (await toggle.getAttribute('aria-pressed') === 'false') await toggle.click();
  return block;
}

// A card in the settings by its heading, and the texts it shows from the slide.
const card = (page, title) => page.locator('#el-inspector-body .el-insp-card').filter({ hasText: new RegExp('^' + title + '(?!\\d)') });
const shown = (page, title) => card(page, title).locator('.el-option-context');

/* From the block on the slide the keyboard reaches `field` with Tab. On a phone the settings' own
   "Op het werkblad bekijken" brings the keyboard to the block; on a wide screen the test puts it there. */
async function reach(page, block, field, from) {
  if (from) await from.focus();
  else if (page.viewportSize().width < 700) await page.getByRole('button', { name: 'Op het werkblad bekijken' }).click();
  else await block.evaluate(node => { node.tabIndex = -1; node.focus(); });
  for (let presses = 0; presses < 30; presses += 1) {
    if (await field.evaluate(node => node === document.activeElement)) return;
    await page.keyboard.press('Tab');
  }
  throw new Error('The keyboard did not reach the field');
}

async function retype(page, field, value) {
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type(value);
  await expect(field).toHaveText(value);
}

// "Add" in the settings puts the keyboard on the new entry's text on the slide, on a phone in the slide pane.
async function addOnSlide(page, block, button, field, value) {
  if (page.viewportSize().width < 700) await block.locator('.el-block-properties').click();
  const add = page.locator('#el-inspector-body').getByRole('button', { name: button, exact: true });
  await add.focus();
  await page.keyboard.press('Enter');
  await expect(field).toBeFocused();
  await expect(field).toBeInViewport();
  await page.keyboard.type(value);
}

for (const [width, height] of SIZES) {
  test(`a background question's wording is typed on the slide only (${width} px)`, async ({ academyPage: page, academyOrigin, request }) => {
    await page.setViewportSize({ width, height });
    const profile = Object.assign(Model.createBlock('profile_form'), { id: 'blk_profile' });
    const course = await createCourse(request, academyOrigin, [[profile]]);
    const block = await openStep(page, academyOrigin, course, 0);
    const settings = page.locator('#el-inspector-body');

    await expect(settings.getByRole('textbox', { name: 'Vraag', exact: true })).toHaveCount(0);
    await expect(shown(page, 'Vraag 1').first()).toHaveText(profile.data.questions[0].label.nl);

    const question = block.getByRole('textbox', { name: 'Vraag 1', exact: true });
    await reach(page, block, question);
    await retype(page, question, 'Hoe oud ben je?');
    // Its choices are still named by the question's own words.
    await expect(block.getByRole('group', { name: 'Hoe oud ben je?', exact: true })).toHaveCount(1);
    await expect.poll(async () => (await savedBlock(request, academyOrigin, course, 0)).data.questions[0].label.nl, { timeout: 15_000 })
      .toBe('Hoe oud ben je?');
    // Once typing pauses, the settings show the new wording.
    await expect(shown(page, 'Vraag 1').first()).toHaveText('Hoe oud ben je?');

    const next = profile.data.questions.length + 1;
    const added = block.getByRole('textbox', { name: 'Vraag ' + next, exact: true });
    await addOnSlide(page, block, '+ Vraag toevoegen', added, 'Heb je kinderen?');
    await expect.poll(async () => (await savedBlock(request, academyOrigin, course, 0)).data.questions.at(-1).label.nl, { timeout: 15_000 })
      .toBe('Heb je kinderen?');
  });

  test(`balance factors are named on the slide only (${width} px)`, async ({ academyPage: page, academyOrigin, request }) => {
    await page.setViewportSize({ width, height });
    const balance = Object.assign(Model.createBlock('balance_scale'), { id: 'blk_balance' });
    balance.data.factors = balance.data.factors.slice(0, 4);
    const second = balance.data.factors[1];
    const course = await createCourse(request, academyOrigin, [[balance]]);
    const block = await openStep(page, academyOrigin, course, 0);
    const settings = page.locator('#el-inspector-body');

    await expect(settings.getByRole('textbox', { name: 'Label', exact: true })).toHaveCount(0);
    await expect(shown(page, 'Item 2')).toHaveText(second.label.nl);
    // What the slide does not have stays in the settings.
    await expect(card(page, 'Item 2').getByText('Verbergen voor deelnemers')).toHaveCount(1);

    const factor = block.getByRole('textbox', { name: 'Item 2', exact: true });
    await reach(page, block, factor);
    await expect(factor).toHaveText(second.label.nl);
    await retype(page, factor, 'Slecht slapen door pijn');
    await expect.poll(async () => (await savedBlock(request, academyOrigin, course, 0)).data.factors[1].label.nl, { timeout: 15_000 })
      .toBe('Slecht slapen door pijn');
    await expect(shown(page, 'Item 2')).toHaveText('Slecht slapen door pijn');

    await addOnSlide(page, block, '+ Item toevoegen', block.getByRole('textbox', { name: 'Item 5', exact: true }), 'Steun van vrienden');
    await expect.poll(async () => (await savedBlock(request, academyOrigin, course, 0)).data.factors.at(-1).label.nl, { timeout: 15_000 })
      .toBe('Steun van vrienden');
  });

  test(`the texts of a point on a picture are typed on the slide only (${width} px)`, async ({ academyPage: page, academyOrigin, request }) => {
    await page.setViewportSize({ width, height });
    const hotspot = Object.assign(Model.createBlock('hotspot'), { id: 'blk_hotspot' });
    hotspot.data.pins = [
      { id: 'pin_back', label: text('Onderrug'), detail: text('Hier zit vaak de pijn.'), x: 30, y: 40, color: '#0072CE' },
      { id: 'pin_knee', label: text('Knie'), detail: text(''), x: 60, y: 70, color: '#009C67' },
    ];
    const course = await createCourse(request, academyOrigin, [[hotspot]]);
    const block = await openStep(page, academyOrigin, course, 0);
    const settings = page.locator('#el-inspector-body');

    await expect(settings.getByRole('textbox', { name: 'Titel van het punt' })).toHaveCount(0);
    await expect(settings.getByRole('textbox', { name: 'Uitleg bij het punt' })).toHaveCount(0);
    await expect(shown(page, 'Punt 1')).toHaveText(['Onderrug', 'Hier zit vaak de pijn.']);
    await expect(shown(page, 'Punt 2')).toHaveText(['Knie', EMPTY]);

    // The keyboard chooses the second point on the slide, then reaches its texts.
    const knee = block.getByRole('button', { name: '2. Knie' });
    await reach(page, block, knee);
    await page.keyboard.press('Enter');
    await expect(knee).toHaveAttribute('aria-pressed', 'true');
    await expect(block.getByRole('textbox', { name: 'Titel van punt 2', exact: true })).toHaveText('Knie');
    const detail = block.getByRole('textbox', { name: 'Uitleg bij punt 2', exact: true });
    await reach(page, block, detail, knee);
    await page.keyboard.type('Pijn na lang zitten.');
    await expect.poll(async () => (await savedBlock(request, academyOrigin, course, 0)).data.pins[1].detail.nl, { timeout: 15_000 })
      .toBe('Pijn na lang zitten.');
    await expect(shown(page, 'Punt 2')).toHaveText(['Knie', 'Pijn na lang zitten.']);
  });

  test(`sources are typed on the slide only (${width} px)`, async ({ academyPage: page, academyOrigin, request }) => {
    await page.setViewportSize({ width, height });
    const sources = Object.assign(Model.createBlock('sources'), { id: 'blk_sources' });
    sources.data.items = [
      { id: 'src_moseley', citation: text('Moseley GL. Explain Pain. 2013.'), url: '' },
      { id: 'src_louw', citation: text('Louw A. 2016.'), url: '' },
    ];
    const course = await createCourse(request, academyOrigin, [[sources]]);
    const block = await openStep(page, academyOrigin, course, 0);
    const settings = page.locator('#el-inspector-body');

    await expect(settings.getByRole('textbox', { name: /Citaat/ })).toHaveCount(0);
    await expect(shown(page, 'Bron 1')).toHaveText('Moseley GL. Explain Pain. 2013.');
    // The link stays in the settings.
    await expect(card(page, 'Bron 1').getByRole('textbox', { name: /DOI of URL/ })).toHaveCount(1);

    // The source box is open while editing, so the keyboard reaches each citation without opening it first.
    const citation = block.getByRole('textbox', { name: 'Bron 2', exact: true });
    await reach(page, block, citation);
    await expect(citation).toBeVisible();
    await retype(page, citation, 'Louw A, Zimney K. Pain neuroscience education. 2016.');
    await expect.poll(async () => (await savedBlock(request, academyOrigin, course, 0)).data.items[1].citation.nl, { timeout: 15_000 })
      .toBe('Louw A, Zimney K. Pain neuroscience education. 2016.');
    await expect(shown(page, 'Bron 2')).toHaveText('Louw A, Zimney K. Pain neuroscience education. 2016.');

    await addOnSlide(page, block, '+ Bron toevoegen', block.getByRole('textbox', { name: 'Bron 3', exact: true }), 'Nijs J. 2014.');
    await expect.poll(async () => (await savedBlock(request, academyOrigin, course, 0)).data.items.at(-1).citation.nl, { timeout: 15_000 })
      .toBe('Nijs J. 2014.');
  });
}

test('choosing a point in the settings shows its texts on the slide and keeps the keyboard on the button', async ({ academyPage: page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const hotspot = Object.assign(Model.createBlock('hotspot'), { id: 'blk_hotspot' });
  hotspot.data.pins = [
    { id: 'pin_back', label: text('Onderrug'), detail: text(''), x: 30, y: 40, color: '#0072CE' },
    { id: 'pin_knee', label: text('Knie'), detail: text(''), x: 60, y: 70, color: '#009C67' },
  ];
  const course = await createCourse(request, academyOrigin, [[hotspot]]);
  const block = await openStep(page, academyOrigin, course, 0);
  const choose = page.locator('#el-inspector-body').getByRole('button', { name: 'Punt 2', exact: true });
  await choose.focus();
  await page.keyboard.press('Enter');
  await expect(choose).toBeFocused();
  await expect(choose).toHaveAttribute('aria-pressed', 'true');
  await expect(block.getByRole('textbox', { name: 'Titel van punt 2', exact: true })).toHaveText('Knie');
  await expect(block.getByRole('button', { name: '2. Knie' })).toHaveAttribute('aria-pressed', 'true');
});

test('on a phone, choosing a point in the settings list keeps the keyboard on the list', async ({ academyPage: page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const hotspot = Object.assign(Model.createBlock('hotspot'), { id: 'blk_hotspot' });
  hotspot.data.pins = [
    { id: 'pin_back', label: text('Onderrug'), detail: text(''), x: 30, y: 40, color: '#0072CE' },
    { id: 'pin_knee', label: text('Knie'), detail: text(''), x: 60, y: 70, color: '#009C67' },
  ];
  const course = await createCourse(request, academyOrigin, [[hotspot]]);
  const block = await openStep(page, academyOrigin, course, 0);
  const list = page.locator('#el-inspector-body .xped-phone-pin-selector .el-dd-trigger');
  await list.click();
  await page.getByRole('option', { name: '2. Knie' }).click();
  await expect(list).toBeFocused();
  await expect(list).toContainText('2. Knie');
  await expect(shown(page, 'Punt 2')).toHaveText(['Knie', EMPTY]);
  await page.getByRole('button', { name: 'Op het werkblad bekijken' }).click();
  await expect(block.getByRole('textbox', { name: 'Titel van punt 2', exact: true })).toHaveText('Knie');
});

test('while editing another language the settings say which of these texts are not translated yet', async ({ academyPage: page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const profile = Object.assign(Model.createBlock('profile_form'), { id: 'blk_profile' });
  profile.data.questions[0].label = { nl: 'Leeftijd?', de: 'Alter?', en: '' };
  profile.data.questions[1].label = text('Woonplaats?');
  const balance = Object.assign(Model.createBlock('balance_scale'), { id: 'blk_balance' });
  balance.data.factors = balance.data.factors.slice(0, 2);
  balance.data.factors[0].label = { nl: 'Moe zijn', de: 'Müde sein', en: '' };
  balance.data.factors[1].label = text('Werkdruk');
  const hotspot = Object.assign(Model.createBlock('hotspot'), { id: 'blk_hotspot' });
  hotspot.data.pins = [{ id: 'pin_back', label: text('Onderrug'), detail: text(''), x: 30, y: 40, color: '#0072CE' }];
  const sources = Object.assign(Model.createBlock('sources'), { id: 'blk_sources' });
  sources.data.items = [{ id: 'src_moseley', citation: text('Moseley GL. 2013.'), url: '' }];
  const course = await createCourse(request, academyOrigin, [[profile], [balance], [hotspot], [sources]]);

  const german = async step => {
    await openStep(page, academyOrigin, course, step);
    await page.locator('#el-edit-lang-host .el-dd-trigger').click();
    await page.getByRole('option', { name: /Deutsch/ }).click();
  };
  await german(0);
  await expect(shown(page, 'Vraag 1').first()).toHaveText('Alter?');
  await expect(shown(page, 'Vraag 2').first()).toHaveText('Nog niet vertaald: Woonplaats?');
  await german(1);
  await expect(shown(page, 'Item 1')).toHaveText('Müde sein');
  await expect(shown(page, 'Item 2')).toHaveText('Nog niet vertaald: Werkdruk');
  await german(2);
  await expect(shown(page, 'Punt 1')).toHaveText(['Nog niet vertaald: Onderrug', EMPTY]);
  await expect(shown(page, 'Punt 1').first()).toHaveClass(/xped-caption/);
  await german(3);
  await expect(shown(page, 'Bron 1')).toHaveText('Nog niet vertaald: Moseley GL. 2013.');
});
