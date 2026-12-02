const { test, expect } = require('./helpers/academy-service');
const Model = require('../static/js/elearning-model');

async function createCourse(request, academyOrigin, title, preset = 'blank') {
  const created = await request.post(academyOrigin + '/api/elearning/expeditions', {
    headers: { Authorization: 'Bearer academy-preview-token' }, data: Model.createExpeditionPreset(preset, title, 'nl'),
  });
  expect(created.ok()).toBeTruthy();
  return (await created.json()).expedition;
}

test('participant settings are named in Dutch and can be switched on from the block picker', async ({academyPage: page, academyOrigin, request}) => {
  await page.setViewportSize({width:1440, height:900});
  const course = await createCourse(request, academyOrigin, 'Deelnemersroute');
  await page.goto(academyOrigin + '/expedities/' + course.id + '/bewerken');
  await expect(page.locator('#el-exp-title')).toBeEnabled();
  await page.locator('.el-step-row').first().click();
  const inspector = page.locator('#el-inspector');
  for (const name of ['Antwoorden verzamelen', 'Groepsresultaten tonen', 'Feedback na afloop vragen', 'Opmerkingen bij stappen toestaan']) {
    await expect(inspector.getByRole('checkbox', {name, exact:true})).not.toBeChecked();
  }

  const picker = page.getByRole('dialog', {name:'Blok toevoegen'});
  await page.getByRole('button', {name:/^Deze stap opbouwen/}).click();
  await expect(picker.getByRole('button', {name:'Deelnemers en feedback', exact:true})).toBeVisible();
  await picker.getByRole('button', {name:'Deelnemers en feedback', exact:true}).click();
  await picker.locator('[data-picker-key="__pilot_feedback"]').click();
  const enable = picker.locator('#el-picker-insert');
  await expect(enable).toHaveText('Inschakelen: Feedback na afloop vragen');
  await enable.click();
  await expect(picker).toBeHidden();
  await expect(inspector.getByRole('checkbox', {name:'Feedback na afloop vragen', exact:true})).toBeChecked();
  await expect(inspector.getByRole('checkbox', {name:'Antwoorden verzamelen', exact:true})).toBeChecked();
  const saved = await request.get(academyOrigin + '/api/elearning/expeditions/' + course.id + '/sharing', {
    headers: { Authorization: 'Bearer academy-preview-token' },
  });
  expect((await saved.json()).share).toMatchObject({collectResponses:true, collectPilotFeedback:true});

  // A setting that is already on is no longer offered.
  await page.getByRole('button', {name:/^Deze stap opbouwen/}).click();
  await expect(picker.locator('[data-picker-key="__step_comments"]')).toBeVisible();
  await expect(picker.locator('[data-picker-key="__pilot_feedback"]')).toHaveCount(0);
});

test('translation mode names itself in the interface language', async ({academyPage: page, academyOrigin, request}) => {
  const course = await createCourse(request, academyOrigin, 'Vertaalroute');
  await page.goto(academyOrigin + '/expedities/' + course.id + '/bewerken?modus=vertalen&taal=de');
  await expect(page).toHaveTitle('Vertalen · Vertaalroute · xPED Academy');
  await expect(page.locator('.ac-editor-view')).toHaveText('Vertalen');
});

test('typing in a block field leaves the outline in place, a new station name redraws it', async ({academyPage: page, academyOrigin, request}) => {
  await page.setViewportSize({width:1440, height:900});
  const course = await createCourse(request, academyOrigin, 'Schrijfroute', 'showcase');
  await page.goto(academyOrigin + '/expedities/' + course.id + '/bewerken');
  await expect(page.locator('#el-exp-title')).toBeEnabled();
  const firstRow = page.locator('.el-step-row').first();
  await firstRow.click();
  await page.locator('#el-canvas-card [data-block-id]').first().click();
  await page.locator('[data-insp=block]').click();
  const outlineRow = await firstRow.elementHandle();
  const field = page.locator('#el-inspector').locator('textarea, input[type=text]').first();
  await field.click();
  await field.press('End');
  await field.pressSequentially(' extra');
  await expect(page.locator('#el-save-state')).toHaveText('Opgeslagen');
  expect(await outlineRow.evaluate(node => node.isConnected)).toBe(true);

  await page.locator('[data-insp=step]').click();
  await page.locator('#el-inspector').getByRole('textbox', {name:'Naam van het station (NL)'}).fill('Eerste kennismaking');
  await expect(page.locator('.el-module-title-btn').first()).toHaveText('Eerste kennismaking');
  expect(await outlineRow.evaluate(node => node.isConnected)).toBe(false);
});
