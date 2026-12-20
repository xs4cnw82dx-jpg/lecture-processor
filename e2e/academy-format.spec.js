const { test, expect } = require('./helpers/academy-service');
const Model = require('../static/js/elearning-model');
const headers = { Authorization: 'Bearer academy-preview-token' };

async function open(page, origin, request, blocks, live = false) {
  const draft = Model.createExpeditionPreset('blank', 'Opmaak', 'nl', { academy: true });
  if (live) draft.deliveryMode = 'presentation';
  const step = draft.modules[0].steps[0];
  const choice = Model.createBlock('mcq');
  const story = Model.createBlock('richtext');
  step.title = {nl: 'Jouw eerste stap', de: 'Dein erster Schritt'};
  choice.data.question = {nl: 'Wat kies jij?'};
  choice.data.options[0].label = {nl: 'Vandaag of morgen'};
  story.data.body = {nl: 'Rustig beginnen'};
  step.blocks = blocks || [choice, story];
  const api = origin + '/api/elearning/expeditions';
  const { expedition } = await (await request.post(api, {headers, data: draft})).json();
  const mod = expedition.modules[0];
  await page.setViewportSize({width: 1330, height: 900});
  await page.goto(origin + '/expedities/' + expedition.id + '/bewerken?module=' + mod.id + '&step=' + mod.steps[0].id);
  await expect(page.locator('#el-exp-title')).toBeEnabled();
  return async () => (await (await request.get(api + '/' + expedition.id, {headers})).json()).expedition.modules[0].steps[0];
}

async function select(field, start, end) {
  await field.focus();
  await field.evaluate((node, [a,b]) => {
    const text = node.firstChild.firstChild || node.firstChild;
    document.getSelection().setBaseAndExtent(text, a, text, b);
  }, [start, end]);
}

test('step, prompt and choice emphasis survives autosave, reload and translation fallback', async ({academyPage: page, academyOrigin, request}) => {
  const stored = await open(page, academyOrigin, request);
  const title = page.locator('#el-canvas-card .xped-step-title');
  const prompt = page.locator('#el-canvas-card h3.xped-question-text');
  const label = page.locator('#el-canvas-card .xped-option-label').first();
  await select(title, 5, 11);
  await page.keyboard.press('Meta+i');
  await expect(title.locator('em')).toHaveText('eerste');
  await select(prompt, 4, 8);
  await page.keyboard.press('Control+u');
  await expect(prompt.locator('u')).toHaveText('kies');
  await select(label, 0, 7);
  await page.locator('.ac-inline-tools:visible').getByRole('button', {name:'Vetgedrukte tekst'}).click();
  await page.keyboard.press('Control+i');
  await expect(label.locator('strong em')).toHaveText('Vandaag');
  await expect.poll(async () => (await stored()).blocks[0].data.options[0].label._format?.nl).toEqual([{start:0,end:7,style:3}]);
  expect((await stored()).title).toMatchObject({nl:'Jouw eerste stap',de:'Dein erster Schritt',_format:{nl:[{start:5,end:11,style:2}]}});
  await page.reload();
  await expect(title.locator('em')).toHaveText('eerste');
  await expect(prompt.locator('u')).toHaveText('kies');
  await expect(label.locator('strong em')).toHaveText('Vandaag');
  await page.locator('#el-edit-lang-host .el-dd-trigger').click();
  await page.getByRole('option', {name:/Deutsch/}).click();
  await expect(title).toHaveText('Dein erster Schritt');
  await expect(title.locator('em')).toHaveCount(0);
  await expect(label.locator('strong em')).toHaveText('Vandaag');
});

test('paragraph supports combined emphasis including the keyboard and persists literal punctuation', async ({academyPage: page, academyOrigin, request}) => {
  await open(page, academyOrigin, request);
  const body = page.locator('#el-canvas-card .xped-richtext-editor');
  await select(body, 0, 6);
  await page.keyboard.press('Control+i');
  await page.keyboard.press('Meta+u');
  await expect(body.locator('i,em')).toHaveText('Rustig');
  await expect(body.locator('u')).toHaveText('Rustig');
  await body.evaluate(node => document.getSelection().collapse(node.firstElementChild, node.firstElementChild.childNodes.length));
  await page.keyboard.insertText(' **_test_++!');
  await expect(page.locator('#el-save-state')).toHaveText('Opgeslagen');
  await page.reload();
  await expect(body).toHaveText('Rustig beginnen **_test_++!');
  await expect(body.locator('em')).toHaveText('Rustig');
  await expect(body.locator('u')).toHaveText('Rustig');
});

test('typing with a shortcut, switching it off and later editing preserve the styled words', async ({academyPage: page, academyOrigin, request}) => {
  const stored = await open(page, academyOrigin, request);
  const title = page.locator('#el-canvas-card .xped-step-title');
  await select(title, 5, 5);
  await page.keyboard.press('Control+i');
  await page.keyboard.type('mooie');
  await page.keyboard.press('Control+i');
  await page.keyboard.type(' ');
  await expect(title).toHaveText('Jouw mooie eerste stap');
  await expect(title.locator('em')).toHaveText('mooie');
  await select(title, 0, 4);
  await page.keyboard.insertText('Een');
  await expect.poll(async () => (await stored()).title._format?.nl).toEqual([{start:4, end:9, style:2}]);
  await page.reload();
  await expect(title.locator('em')).toHaveText('mooie');
  await expect(title).toHaveText('Een mooie eerste stap');
});

test('story names, shared figures and individual table cells retain emphasis and their plain values', async ({academyPage: page, academyOrigin, request}) => {
  const story = Model.createBlock('story');
  story.data.speakerName = ' Els de Wit';
  const table = Model.createBlock('data_table');
  table.data.rows[0].values = ['Iedere dag', '9%'];
  const figure = Model.createBlock('stat_highlight');
  figure.data.value = '62%';
  const stored = await open(page, academyOrigin, request, [story, figure, table]);
  const name = page.locator('#el-canvas-card .xped-story-meta > strong');
  const percent = page.locator('#el-canvas-card .xped-stat-value');
  await select(name, 1, 4);
  await page.keyboard.press('Meta+u');
  await expect(name.locator('u')).toHaveText('Els');
  await select(percent, 0, 3);
  await page.keyboard.press('Control+i');
  await expect(percent.locator('em')).toHaveText('62%');
  await page.locator('#el-canvas-card [data-wrap-block-id="' + table.id + '"]').click({position:{x:4,y:4}});
  await page.locator('[data-insp=block]').click();
  const cell = page.locator('#el-inspector').getByRole('textbox', {name:'Kolom 1',exact:true}).first();
  await expect(cell).toHaveValue('Iedere dag');
  await cell.selectText();
  await page.keyboard.press('Control+b');
  await expect(page.locator('#el-canvas-card .xped-table-value strong')).toHaveText('Iedere dag');
  await expect.poll(async () => (await stored()).blocks[2].data.rows[0]._format).toBeTruthy();
  await page.reload();
  await expect(name.locator('u')).toHaveText('Els');
  await expect(percent.locator('em')).toHaveText('62%');
  await expect(page.locator('#el-canvas-card .xped-table-value strong')).toHaveText('Iedere dag');
  expect((await stored()).blocks[2].data.rows[0].values).toEqual(['Iedere dag', '9%']);
});

test('speaker notes keep their own emphasis when the author changes language', async ({academyPage: page, academyOrigin, request}) => {
  const stored = await open(page, academyOrigin, request, [Model.createBlock('mcq')], true);
  const notes = page.locator('#el-presenter-notes');
  await page.locator('#el-presenter-notes-drawer summary').click();
  await notes.fill('Bespreek de antwoorden');
  await notes.selectText();
  await notes.press('Meta+u');
  await expect.poll(async () => (await stored()).presenterNotes?._format?.nl).toEqual([{start:0,end:22,style:4}]);
  await page.locator('#el-edit-lang-host .el-dd-trigger').click();
  await page.getByRole('option', {name:/Deutsch/}).click();
  await expect(page.locator('#el-presenter-notes-source-text u')).toHaveText('Bespreek de antwoorden');
  await notes.fill('Antworten');
  await notes.selectText();
  await notes.press('Control+i');
  await expect.poll(async () => (await stored()).presenterNotes?._format).toEqual({
    nl: [{start:0,end:22,style:4}], de:[{start:0,end:9,style:2}]
  });
});

test('editing a translation retires just its old emphasis across author saves and undo', async ({academyPage: page, academyOrigin, request}) => {
  const block = Model.createBlock('mcq');
  const nl = [{start:0, end:3, style:2}];
  block.data.question = {nl:'Wat kies jij?', de:'Hallo Welt', _format:{nl, de:[{start:6, end:10, style:1}]}};
  const stored = await open(page, academyOrigin, request, [block]);
  const question = async () => (await stored()).blocks[0].data.question;
  expect((await question())._format).toEqual(block.data.question._format);
  await page.locator('#el-exp-title').fill('Nieuwe naam');
  await page.locator('#el-mode-tab-translate').click();
  const field = page.locator('[data-field-key$=".question"] textarea').first();
  await expect(field).toHaveValue('Hallo Welt');
  await field.fill('Guten Tag allerseits');
  await expect.poll(async () => (await question()).de).toBe('Guten Tag allerseits');
  await page.locator('#el-mode-tab-edit').click();
  await page.locator('#el-exp-title').fill('Nog een naam');
  await expect(page.locator('#el-save-state')).toHaveText('Opgeslagen');
  expect((await question())._format).toEqual({nl});
  await page.locator('#el-undo-btn').click();
  await page.locator('#el-undo-btn').click();
  await expect(page.locator('#el-exp-title')).toHaveValue('Opmaak');
  await expect(page.locator('#el-save-state')).toHaveText('Opgeslagen');
  expect(await question()).toMatchObject({de:'Guten Tag allerseits'});
  expect((await question())._format).toEqual({nl});
});

test('duplicating a long step keeps emphasis on the original words only', async ({academyPage: page, academyOrigin, request}) => {
  await open(page, academyOrigin, request);
  const title = page.locator('#el-canvas-card .xped-step-title');
  await title.fill('  ' + 'W'.repeat(298));
  await select(title, 0, 300);
  await page.keyboard.press('Meta+u');
  await expect(title.locator('u')).toHaveCount(1);
  await page.locator('.el-step-row').first().click({button:'right'});
  await page.getByRole('menuitem', {name:'Stap dupliceren'}).click();
  await expect(title).toHaveText('W'.repeat(292) + ' (kopie)');
  await expect(title.locator('u')).toHaveText('W'.repeat(292));
  await expect(page.locator('#el-save-state')).toHaveText('Opgeslagen');
  await page.reload();
  await page.locator('.el-step-row').filter({hasText:'(kopie)'}).click();
  await expect(title.locator('u')).toHaveText('W'.repeat(292));
});
