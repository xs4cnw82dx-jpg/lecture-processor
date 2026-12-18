const { test, expect } = require('./helpers/academy-service');
const headers = { Authorization: 'Bearer academy-preview-token' };

async function makeCourse(request, origin) {
  const title = { nl: 'Mijn stappen', de: 'Meine Schritte' };
  const draft = { title: 'Dag voor dag', defaultLanguage: 'nl', enabledLanguages: ['nl', 'de'],
    startPage: { title, takeaway: { points: [{ id: 'keep', label: {nl: 'Een klein begin', de: 'Ein kleiner Anfang'} }],
      titles: { plan: {nl:'Mijn stap', de:'Mein Schritt'}, plans: title },
      help: [{id:'desk', label:{nl:'De praktijk', de:'Die Praxis'}, detail:{nl:'Bel ons'}}] } },
    modules: [{ id: 'active', title, steps: [{id: 'today', title, blocks: [{ id: 'plan', type: 'mini_plan', data: {
      title, planVersion: 2, suggestions: [{id: 'walk', label: {nl:'Wandelen', de:'Spazieren'}}, {id:'rest', label:{nl:'Rust',de:'Ruhe'}}],
      followUps: [{id: 'when', label: {nl:'Wanneer?', de:'Wann?'}}, {id: 'where', actionId: 'walk', label: {nl:'Welke route?', de:'Welche Strecke?'}}],
    } }] }] }] };
  const made = await request.post(origin + '/api/elearning/expeditions', {headers, data: draft});
  expect(made.status()).toBe(201);
  return origin + '/expedities/' + (await made.json()).expedition.id;
}

test('the translation tab links to the correct card, including a help description', async ({academyPage: page, academyOrigin, request}) => {
  const course = await makeCourse(request, academyOrigin);
  await page.goto(course + '#vertalingen');
  const section = page.locator('#xc-translation-rows').getByRole('region', {name:'Eindkaarten'});
  await section.getByRole('link', {name:/Bel ons/}).click({timeout:6000});
  const field = page.locator('[data-field-key="startPage.takeaway.desk.detail"] textarea');
  await expect(field).toBeFocused();
  await field.fill('Rufen Sie uns an');
  await expect.poll(async () => (await (await request.get(course.replace('/expedities/', '/api/elearning/expeditions/'), {headers})).json())
    .expedition.startPage.takeaway.help[0].detail.de).toBe('Rufen Sie uns an');
  await page.reload();
  await expect(field).toHaveValue('Rufen Sie uns an');
});

test('all six feedback texts can be translated and previewed before editing the form', async ({academyPage: page, academyOrigin, request}) => {
  const course = await makeCourse(request, academyOrigin);
  await page.setViewportSize({width: 1490, height: 900});
  await page.goto(course + '#vertalingen');
  await page.locator('#xc-review-only').uncheck();
  const section = page.locator('#xc-translation-rows').getByRole('region', {name:'Feedback'});
  await expect(section.getByRole('link')).toHaveCount(6);
  await section.getByRole('link', {name:/Hoe was deze expeditie voor jou/}).click();
  const field = page.locator('[data-field-key="startPage.feedback.title"] textarea');
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('Wie war diese Expedition für Sie?');
  const heading = page.locator('#el-tr-preview-stage .ac-feedback').getByRole('heading');
  await expect(heading).toHaveText('Wie war diese Expedition für Sie?');
  const saved = async () => (await (await request.get(course.replace('/expedities/', '/api/elearning/expeditions/'), {headers})).json())
    .expedition.startPage.feedback.title.de;
  await field.fill('Ihre Meinung?');
  await expect(heading).toHaveText('Ihre Meinung?');
  await expect.poll(saved).toBe('Ihre Meinung?');
  await field.clear();
  await field.blur();
  await expect(field).toHaveValue('Wie war diese Expedition für Sie?');
  await expect.poll(saved).toBe('Wie war diese Expedition für Sie?');
});

test('authors preview singular and plural German cards, with each question in its own context', async ({academyPage: page, academyOrigin, request}) => {
  const course = await makeCourse(request, academyOrigin);
  await page.setViewportSize({width: 1490, height: 900});
  await page.goto(course + '/bewerken?modus=vertalen&taal=de&filter=alle');
  const cards = page.locator('.el-tr-group').filter({has: page.locator('summary', {hasText: 'Eindkaarten'})});
  await expect(cards).toHaveCount(1);
  await expect(cards.locator('.el-tr-row')).toHaveCount(5);
  for (const [key, name] of [['plan', 'Mein Schritt'], ['plans', 'Meine Schritte']]) {
    await cards.locator('[data-field-key="startPage.takeaway.titles.' + key + '"] textarea').focus();
    await expect(page.locator('#el-tr-preview-stage').getByRole('img', {name, exact:true})).toBeVisible();
  }
  await expect(page.locator('[data-field-key$=".followUps.when.label"]')).toHaveCount(1);
  await expect(page.locator('[data-field-key$=".followUps.where.label"] strong')).toContainText('Wandelen');
  await page.locator('[data-field-key$=".followUps.where.label"] textarea').focus();
  const preview = page.locator('#el-tr-preview-stage');
  await expect(preview.getByRole('group', {name:'Spazieren'})).toBeVisible();
  await expect(preview.getByRole('textbox', {name:'Welche Strecke?'})).toHaveAttribute('readonly', '');
  await expect(preview.getByRole('textbox', {name:'Wann?'})).toBeVisible();
  await page.setViewportSize({width: 375, height: 812});
  await cards.locator('[data-field-key="startPage.takeaway.keep.label"] .el-tr-field-preview').click();
  await expect(page.locator('#el-tr-preview-dialog img').first()).toBeVisible();
  expect(await page.locator('#el-tr-preview-dialog').evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThan(2);
});
