const { test, expect, signIn } = require('./helpers/academy-service');
const Model = require('../static/js/elearning-model');

test('a course tab opens the editor, Escape stays in it, and the back link returns to that tab after a saved change', async ({ academyPage: page, academyOrigin, request }) => {
  const title = 'Samen leren';
  const options = { headers: { Authorization: 'Bearer academy-preview-token' }, data: Model.createExpeditionPreset('blank', title, 'nl') };
  const created = await request.post(academyOrigin + '/api/elearning/expeditions', options);
  expect(created.ok()).toBeTruthy();
  const { expedition } = await created.json();
  const course = academyOrigin + '/expedities/' + expedition.id;
  const endpoint = '**/api/elearning/expeditions/' + expedition.id;
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(course + '#delen');
  await expect(page.locator('#xc-delen')).toBeVisible();
  await page.locator('#xc-edit').click();
  const back = page.locator('#el-back-link');
  const rail = page.getByRole('navigation', { name: 'Hoofdnavigatie' });
  const input = page.locator('#el-exp-title');
  await expect(input).toBeEnabled();
  await expect(rail).toBeVisible();
  await expect(page.locator('#ac-nav-toggle')).toBeHidden();
  await expect(back).toHaveJSProperty('href', course + '#delen');
  await expect(page).toHaveTitle('Bewerken · Samen leren · xPED Academy');
  await page.locator('#el-add-module-btn').click();
  await expect(page.locator('#el-module-recipe-dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#el-module-recipe-dialog')).toBeHidden();
  await expect(input).toBeVisible();

  let allowSave = false;
  await page.route(endpoint, route => route.request().method() === 'PUT' && !allowSave
    ? route.fulfill({status:503, json:{error:'Tijdelijk niet bereikbaar'}}) : route.continue());
  await input.fill('Samen leren onderweg');
  const status = page.locator('#el-save-state');
  await expect(status).toHaveText('Opslaan…');
  await input.press('Escape');
  await expect(input).toBeFocused();
  await expect(status).toHaveText('Niet opgeslagen');
  await page.locator('[data-mode="edit"]').click();
  // Escape never leaves the editor; the back link asks in the Academy's own dialog while a save fails.
  const browserDialogs = [];
  page.on('dialog', dialog => { browserDialogs.push(dialog.type()); dialog.dismiss(); });
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(/\/bewerken/);
  await back.click();
  const confirm = page.getByRole('dialog', { name: 'Wijzigingen niet opgeslagen' });
  await expect(confirm).toBeVisible();
  await confirm.getByRole('button', { name: 'Annuleren' }).click();
  await expect(confirm).toBeHidden();
  await expect(page).toHaveURL(/\/bewerken/);
  await expect(input).toHaveValue('Samen leren onderweg');
  allowSave = true;
  await page.locator('#el-save-retry').click();
  await expect(status).toHaveText('Opgeslagen');
  await expect(page).toHaveTitle('Bewerken · Samen leren onderweg · xPED Academy');
  await status.focus();
  await expect(page.getByRole('tooltip')).toContainText(/Laatst opgeslagen om \d{2}:\d{2}/);
  await page.locator('[data-mode="edit"]').focus();
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(/\/bewerken/);
  await back.click();
  await expect(page).toHaveURL(course + '#delen');
  await expect(page.locator('#xc-delen')).toBeVisible();
  await expect(page.locator('#xc-title')).toHaveText('Samen leren onderweg');
  expect(browserDialogs).toEqual([]);

  // From the version history the way back leads to the version history.
  await page.goto(course + '#versies');
  await expect(page.locator('#xc-versies')).toBeVisible();
  await page.locator('#xc-edit').click();
  await expect(input).toBeEnabled();
  await expect(back).toHaveJSProperty('href', course + '#versies');
  await back.click();
  await expect(page).toHaveURL(course + '#versies');
  await expect(page.locator('#xc-versies')).toBeVisible();
});

test('the content-language selector follows the saved fields of the active course', async ({academyPage: page, academyOrigin, request}) => {
  const headers = {Authorization:'Bearer academy-preview-token'};
  const draft = Model.createExpeditionPreset('blank', 'Taaldekking', 'nl');
  draft.enabledLanguages = ['nl', 'de'];
  const response = await request.post(academyOrigin + '/api/elearning/expeditions', { headers, data:draft });
  expect(response.ok()).toBeTruthy();
  const {expedition} = await response.json();
  const url = academyOrigin + '/expedities/' + expedition.id;
  async function germanCoverage() {
    const courses = await (await request.get(academyOrigin + '/api/elearning/expeditions', {headers})).json();
    const counts = courses.expeditions.find(course => course.id === expedition.id).languageCoverage.de;
    return new Intl.NumberFormat('nl-NL', {style:'percent'}).format((counts.translated-counts.needsReview)/counts.total);
  }
  const before = await germanCoverage();
  // From this width the selector names the content language in full.
  await page.setViewportSize({width:1600, height:900});
  await page.goto(url + '/bewerken');
  await expect(page.locator('#el-exp-title')).toBeEnabled();
  const lang = page.getByRole('button', {name:/^Inhoudstaal:/});
  await lang.click();
  await page.getByRole('option', {name:'Deutsch (DE) · '+before, exact:true}).click();
  await expect(lang).toHaveText('Inhoudstaal: DE · '+before);
  const subtitle = page.locator('#el-canvas-card .xped-hero-subtitle');
  const previous = expedition.startPage.subtitle.de;
  await subtitle.fill(previous ? '' : 'Ein neuer Untertitel');
  await expect(page.locator('#el-save-state')).toHaveText('Opgeslagen');
  const after = await germanCoverage();
  expect(after).not.toBe(before);
  await expect(lang).toHaveText('Inhoudstaal: DE · '+after);
  await page.setViewportSize({width:900,height:900});
  await page.locator('#ac-nav-toggle').click();
  await expect(page.getByRole('dialog',{name:'Werkruimte'})).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog',{name:'Werkruimte'})).toBeHidden();
  await expect(page.locator('#el-exp-title')).toBeVisible();
});

test('the editor toolbar supports keyboard selection and reversing the translation languages', async ({academyPage: page, academyOrigin, request}) => {
  const created = await request.post(academyOrigin + '/api/elearning/expeditions', {
    headers:{Authorization:'Bearer academy-preview-token'}, data:Model.createExpeditionPreset('blank','Keuzelijsten','nl')
  });
  expect(created.ok()).toBeTruthy();
  const {expedition} = await created.json();
  await page.goto(academyOrigin + '/expedities/' + expedition.id + '/bewerken');
  await expect(page.locator('#el-exp-title')).toBeEnabled();
  async function check(host) {
    const picker = page.locator(host);
    const trigger = picker.getByRole('button');
    await expect(trigger).toHaveAttribute('aria-haspopup','listbox');
    await trigger.press('Enter');
    const list = picker.getByRole('listbox');
    const chosen = list.getByRole('option',{selected:true});
    await expect(chosen).toBeFocused();
    await chosen.press('Escape');
    await expect(trigger).toBeFocused();
  }
  await check('#el-edit-lang-host');
  await page.locator('[data-mode=translate]').click();
  await check('#el-tr-filter-host');
  const swap = page.getByRole('button', { name: 'Talen omwisselen' });
  const source = page.locator('#el-tr-source-host');
  const target = page.locator('#el-tr-target-host');
  await expect(source).toHaveText('Nederlands');
  await expect(target).toHaveText('Duits');
  await swap.press('Enter');
  await expect(source).toHaveText('Duits');
  await expect(target).toHaveText('Nederlands');
  await expect(swap).toBeFocused();
  await page.locator('[data-mode=preview]').click();
  await check('#el-preview-lang-host');
});


async function longCourse(academyOrigin, request, { withJump = false } = {}) {
  const course = Model.createExpeditionPreset('blank','Lange route','nl');
  course.modules = Array.from({length:10}, (_, i) => {
    const station = Model.createModule('blank', i);
    station.title.nl = 'Bestemming ' + (i + 1);
    return station;
  });
  course.modules[0].steps.push(Model.createStep('Tweede stap','Second step'));
  if (withJump) {
    const [first, second] = course.modules[0].steps;
    const question = Model.createBlock('mcq');
    first.blocks = [question];
    first.branching = [{blockId:question.id, operator:'equals', value:question.data.options[0].id, targetStepId:second.id}];
  }
  const created = await request.post(academyOrigin + '/api/elearning/expeditions', {
    headers:{Authorization:'Bearer academy-preview-token'}, data:course
  });
  expect(created.ok()).toBeTruthy();
  const {expedition} = await created.json();
  const step = expedition.modules[0].steps[0].id;
  const editor = academyOrigin + '/expedities/' + expedition.id + '/bewerken?module=' + expedition.modules[0].id + '&step=' + step;
  const endpoint = academyOrigin + '/api/elearning/expeditions/' + expedition.id;
  return { editor, step, endpoint };
}

test('the station inspector waits until the editing turn is known', async ({academyPage: page, academyOrigin, request}) => {
  const {editor, endpoint} = await longCourse(academyOrigin, request);
  await page.setViewportSize({width:1440,height:900});
  let release;
  const held = new Promise(resolve => { release = resolve; });
  await page.route(endpoint + '/lease', async route => {
    const response = await route.fetch();
    await held;
    await route.fulfill({ response });
  }, { times: 1 });
  const loading = page.waitForRequest(endpoint + '/lease');
  await page.goto(editor);
  await loading;
  const station = page.locator('#el-insp-step');
  try {
    await expect(page.locator('#el-exp-title')).toBeDisabled();
    await station.focus();
    await page.keyboard.press('Enter');
    await expect(station).not.toBeFocused();
    await expect(station).toHaveAttribute('aria-selected', 'false');
  } finally {
    release();
  }
  await expect(page.locator('#el-exp-title')).toBeEnabled();
  await station.press('Enter');
  await expect(page.getByRole('button', {name:'Naar een ander station verplaatsen'})).toBeVisible();
});

test('a failed initial editing check still lets the author read the course and try again', async ({academyPage: page, academyOrigin, request}) => {
  const {editor, endpoint} = await longCourse(academyOrigin, request);
  await page.setViewportSize({width:1440,height:900});
  await page.route(endpoint + '/lease', route => route.fulfill({
    status: 503, json: { error: 'Tijdelijk niet bereikbaar' },
  }), { times: 1 });
  await page.goto(editor);
  await expect(page.locator('#el-lease-banner')).toContainText('Tijdelijk niet bereikbaar');
  await page.locator('#el-insp-step').press('Enter');
  const name = page.getByRole('textbox', {name:'Naam van het station (NL)'});
  await expect(name).toHaveValue('Bestemming 1');
  await expect(name).not.toBeEditable();
  const picker = page.getByRole('button', {name:'Naar een ander station verplaatsen'});
  await expect(picker).toHaveCount(0);
  await page.locator('#el-takeover-btn').press('Enter');
  await expect(name).toBeEditable();
  await picker.press('Enter');
  await expect(page.getByRole('combobox', {name:'Opties doorzoeken'})).toBeFocused();
});

async function openStationSearch(page, editor, viewport) {
  await page.setViewportSize(viewport);
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.goto(editor);
  if (viewport.width < 500) {
    await page.locator('#ac-small-go').click();
    await page.locator('.el-pane-btn[data-pane="inspector"]').click();
  }
  const station = page.locator('#el-insp-step');
  await station.click();
  const picker = page.getByRole('button', {name:'Naar een ander station verplaatsen'});
  await picker.scrollIntoViewIfNeeded();
  await expect(picker).toBeInViewport({ratio:1});
  await picker.press('Enter');
  const search = page.getByRole('combobox',{name:'Opties doorzoeken'});
  await expect(search).toBeFocused();
  await search.fill('Bestemming 9');
  return { station, picker, search };
}

async function expectVisibleFocus(control) {
  await expect(control).toBeFocused();
  await expect(control).toBeInViewport({ratio:1});
  await expect.poll(() => control.evaluate(node => {
    const {x, y, width, height} = node.getBoundingClientRect();
    return node.contains(document.elementFromPoint(x + width / 2, y + height / 2));
  })).toBe(true);
}

for (const viewport of [{width:1440,height:900}, {width:375,height:667}, {width:360,height:800}]) {
  test(`losing the editing turn during a search keeps the Station tab in view at ${viewport.width}px`, async ({academyPage: page, academyOrigin, request}) => {
    const {editor, endpoint} = await longCourse(academyOrigin, request);
    await page.clock.install();
    const { station } = await openStationSearch(page, editor, viewport);
    const taken = await request.post(endpoint + '/lease', {
      headers: {Authorization:'Bearer academy-preview-token', 'X-Elearning-Session':'ses_second_author_tab'},
      data: {action:'acquire', takeover:true},
    });
    expect((await taken.json()).granted).toBe(true);
    await page.clock.fastForward('00:41');
    await expect(page.locator('#el-mode-edit')).toHaveAttribute('data-read-only', '');
    await expectVisibleFocus(station);
    await page.keyboard.press('Enter');
    await expectVisibleFocus(station);
    await expect(page.getByRole('textbox', {name:'Naam van het station (NL)'})).not.toBeEditable();
  });
}

async function moveByKeyboard(page, academyOrigin, request, viewport, options) {
  const {editor, step, endpoint} = await longCourse(academyOrigin, request, options);
  const { picker, search } = await openStationSearch(page, editor, viewport);
  const match = page.getByRole('option',{name:'Bestemming 9',exact:true});
  await expect(match).toBeVisible();
  await search.press('Enter');
  await expectVisibleFocus(picker);
  await page.keyboard.press('Enter');
  await expect(search).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('#el-save-state')).toHaveText('Opgeslagen');
  await expect.poll(async () => {
    const saved = await request.get(endpoint, {headers:{Authorization:'Bearer academy-preview-token'}});
    const { modules } = (await saved.json()).expedition;
    return [modules[8].steps.some(row => row.id === step), modules.flatMap(mod => mod.steps).length];
  }).toEqual([true, 11]);
}

test('an editor can find a destination station by typing in a long course', async ({academyPage: page, academyOrigin, request}) => {
  await moveByKeyboard(page, academyOrigin, request, {width:1440,height:900});
});

test('moving a step keeps focus on its station picker on a phone', async ({academyPage: page, academyOrigin, request}) => {
  await moveByKeyboard(page, academyOrigin, request, {width:375,height:667});
});

test('a jump warning after moving a step keeps its station picker in view on a phone', async ({academyPage: page, academyOrigin, request}) => {
  await moveByKeyboard(page, academyOrigin, request, {width:375,height:667}, {withJump:true});
});

test('an existing breathing block keeps its selected mode while new Academy blocks use the current catalog', async ({academyPage: page, academyOrigin, request}) => {
  const draft = Model.createExpeditionPreset('blank', 'Bestaande ademcirkel', 'nl');
  const block = Model.createBlock('custom_visual');
  block.data.preset = 'breathing-circle';
  draft.modules[0].steps[0].blocks = [block];
  const response = await request.post(academyOrigin + '/api/elearning/expeditions', {
    headers: {Authorization:'Bearer academy-preview-token'}, data: draft,
  });
  expect(response.ok()).toBeTruthy();
  const {expedition} = await response.json();
  const station = expedition.modules[0];
  const step = station.steps[0];
  await page.goto(academyOrigin + '/expedities/' + expedition.id + '/bewerken?module=' + station.id + '&step=' + step.id);
  await page.locator('[data-insp=block]').click();
  const mode = page.getByRole('button', {name:'Weergave', exact:true}).filter({hasText:'Ingebouwd: langzaam ademhalen'});
  await mode.click();
  await expect(page.getByRole('option', {name:'Ingebouwd: langzaam ademhalen'})).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Escape');
  await page.getByRole('button', {name:'Blok aan het einde toevoegen'}).click();
  const picker = page.locator('#el-block-picker-dialog');
  const categories = picker.getByRole('group', {name:'Blokcategorieën'});
  const pain = categories.getByRole('button', {name:'Oefeningen voor pijneducatie'});
  await pain.click();
  await expect(pain).toBeFocused();
  await expect(pain).toHaveAttribute('aria-pressed', 'true');
  const search = picker.getByRole('searchbox');
  await search.fill('prozent');
  await expect(picker.locator('[data-picker-key=percentage]')).toHaveCount(0);
  await categories.getByRole('button', {name:'Alle', exact:true}).click();
  await expect(picker.locator('[data-picker-key=percentage]')).toBeVisible();
  await search.fill('atemkreis');
  await expect(picker.locator('[data-picker-key=breathing-circle]')).toHaveCount(0);
  await expect(picker.locator('#el-picker-insert')).toBeDisabled();
});

test('going to another page and back in the same tab continues editing at once, a second tab has to ask', async ({academyPage: page, academyOrigin, request}) => {
  const created = await request.post(academyOrigin + '/api/elearning/expeditions', {
    headers:{Authorization:'Bearer academy-preview-token'}, data:Model.createExpeditionPreset('blank','Heen en weer','nl')
  });
  const editor = academyOrigin + '/expedities/' + (await created.json()).expedition.id + '/bewerken';
  await page.goto(editor);
  await expect(page.locator('#el-exp-title')).toBeEnabled();
  await page.goto(academyOrigin + '/expedities');
  await page.goto(editor);
  await expect(page.locator('#el-exp-title')).toBeEnabled();
  await expect(page.locator('#el-lease-banner')).toBeHidden();
  const second = await page.context().newPage();
  await signIn(second, academyOrigin);
  await second.goto(editor);
  await expect(second.locator('#el-lease-banner')).toBeVisible();
  await second.close();
});
