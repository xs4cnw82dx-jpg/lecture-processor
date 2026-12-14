const { test, expect } = require('./helpers/academy-service');
const Model = require('../static/js/elearning-model');

const title = 'Een nieuw perspectief op bewegen';
async function createCourse(request, origin) {
  const draft = Model.createExpeditionPreset('blank', title, 'nl');
  draft.enabledLanguages = ['nl', 'de'];
  const response = await request.post(origin + '/api/elearning/expeditions', {
    headers: { Authorization: 'Bearer academy-preview-token' }, data: draft,
  });
  expect(response.ok()).toBeTruthy();
  return origin + '/expedities/' + (await response.json()).expedition.id;
}

async function currentSection(page, href) {
  await expect(page.locator('#ac-rail a[aria-current]')).toHaveAttribute('href', href, { timeout: 2500 });
}

test('a report opened in Results stays there through filtering and reload, with a way back', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await createCourse(request, academyOrigin);
  await page.goto(course + '/resultaten?van=resultaten&days=7');
  await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
  await currentSection(page, '/resultaten');
  await expect(page.locator('#academy-report-tabs')).toBeHidden();
  await expect(page.locator('.ac-crumbs [aria-current]')).toHaveText(title);
  await expect(page.locator('#el-resp-period')).toHaveValue('7');
  await page.locator('#ac-report-tabs button[data-tab="questions"]').click();
  await page.reload();
  await expect(page.locator('#ac-report-tabs [aria-selected="true"]')).toHaveAttribute('data-tab', 'questions');
  await currentSection(page, '/resultaten');
  await expect(page.getByRole('link', {name:'Expeditie openen'})).toHaveJSProperty('href', course);
  await page.locator('.ac-crumbs a[href="/resultaten"]').click();
  await expect(page).toHaveURL(academyOrigin + '/resultaten');
});

test('from Translations the workspace returns directly to the translation list', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await createCourse(request, academyOrigin);
  await page.goto(course + '/bewerken?modus=vertalen&taal=de&van=vertalingen');
  await expect(page.locator('#el-mode-translate')).toBeVisible();
  await currentSection(page, '/vertalingen');
  const back = page.locator('#el-back-link');
  await expect(back).toHaveAccessibleName('Terug naar Vertalingen');
  await back.click();
  await expect(page).toHaveURL(academyOrigin + '/vertalingen');
});

test('the course tabs still lead back to the course, including from the translation workspace', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await createCourse(request, academyOrigin);
  await page.goto(course + '/resultaten');
  await expect(page.locator('#academy-report-tabs')).toBeVisible();
  await currentSection(page, '/expedities');
  await page.locator('#academy-report-tabs a[href$="#vertalingen"]').click();
  await page.locator('#xc-translate').click();
  await expect(page.locator('#el-mode-translate')).toBeVisible();
  await currentSection(page, '/vertalingen');
  await page.locator('#el-back-link').click();
  await expect(page).toHaveURL(course + '#vertalingen');
  await expect(page.locator('#xc-vertalingen')).toBeVisible();
  await currentSection(page, '/expedities');
});

test('a narrow report leaves room for the name and offers a useful next step when the filter is empty', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await createCourse(request, academyOrigin);
  await page.context().addCookies([{name:'xped-language', value:'de', url:academyOrigin}]);
  await page.setViewportSize({width:375, height:667});
  await page.goto(course + '/resultaten?van=resultaten&days=7');
  const heading = page.getByRole('heading', { name: title, exact: true });
  const actions = page.locator('#ac-groups-open');
  await expect(heading).toBeVisible();
  await expect(actions).toBeVisible();
  const box = await heading.boundingBox();
  expect((await actions.boundingBox()).y).toBeGreaterThanOrEqual(box.y + box.height);
  const back = page.locator('.ac-crumbs a[href="/resultaten"]');
  expect(await back.evaluate(link => link.scrollWidth <= link.clientWidth)).toBe(true);
  await expect(page.locator('#el-resp-kpis button')).toHaveCount(1);
  await page.locator('#el-resp-kpis button').click();
  await expect(page).not.toHaveURL(/days=/);
  await expect(page).toHaveURL(/van=resultaten/);
});

test('editing a commented step returns to Comments in the same report and period', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await createCourse(request, academyOrigin);
  const api = academyOrigin + '/api/elearning/expeditions/' + course.split('/').pop();
  const response = await request.post(api + '/sharing', {
    headers: { Authorization: 'Bearer academy-preview-token' },
    data: { action: 'update_public', enabled: true, collectResponses: true, allowStepComments: true },
  });
  const publicURL = academyOrigin + '/api/elearning/public/' + (await response.json()).share.token;
  const { expedition } = await (await request.get(publicURL)).json();
  const stepId = expedition.modules[0].steps[0].id;
  const submitted = await request.post(publicURL + '/responses', { data: {
    sessionId: 'lrn_step_comment_01', visitedStepIds: [stepId], consent: true, collectionVersion: expedition.shareOptions.collectionVersion,
    language: 'nl', stepComments: [{ stepId, comment: 'Kun je dit toelichten?' }],
  } });
  expect(submitted.ok()).toBe(true);
  await page.goto(course + '/resultaten?van=resultaten&days=7');
  const comments = page.locator('#ac-report-tabs button[data-tab="comments"]');
  await comments.click();
  await page.locator('#el-resp-comments a').click();
  const back = page.locator('#el-back-link');
  const returnLink = page.locator('#el-return-responses-link');
  await expect(returnLink).toHaveAttribute('href', /resultaten\?/);
  const target = new URL(await returnLink.getAttribute('href'), academyOrigin);
  expect(Object.fromEntries(target.searchParams)).toMatchObject({days: '7', van: 'resultaten', tab: 'comments'});
  await back.click();
  await currentSection(page, '/resultaten');
  await expect(comments).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#el-resp-comments')).toContainText('Kun je dit toelichten?');
});

test('an unavailable translation task sends the author back to the translation list', async ({ academyPage: page, academyOrigin }) => {
  await page.goto(academyOrigin + '/expedities/exp_missing/bewerken?modus=vertalen&van=vertalingen');
  const action = page.locator('.el-editor-unavailable a');
  await expect(action).toHaveAttribute('href', '/vertalingen');
  await expect(action).toHaveAccessibleName('Terug naar Vertalingen');
  await action.click();
  await expect(page).toHaveURL(academyOrigin + '/vertalingen');
});
