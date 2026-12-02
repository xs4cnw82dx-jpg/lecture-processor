const { test, expect, prepareAcademyPage } = require('./helpers/academy-preview');

const course = (id, title, extra = {}) => ({
  id, title, role:'owner', moduleCount:2, stepCount:3, updatedAt:1780000000,
  defaultLanguage:'nl', enabledLanguages:['nl'], languageCoverage:{}, ...extra,
});

test.beforeEach(async ({page, academyOrigin}) => {
  await prepareAcademyPage(page, academyOrigin);
  await page.setViewportSize({width:1440, height:900});
});

test('the status menu works with the keyboard and keeps focus on the course after a change', async ({page, academyOrigin}) => {
  const expeditions = [course('a', 'Eerste halte', {shareEnabled:true, collectResponses:true}), course('b', 'Tweede halte')];
  const writes = [];
  await page.route('**/api/elearning/expeditions', route => route.fulfill({json:{expeditions, canCreate:true, folders:[]}}));
  await page.route('**/api/elearning/expeditions/a/sharing', route => {
    writes.push(route.request().postDataJSON());
    return route.fulfill({json:{share:{enabled:false, collectResponses:false}}});
  });
  await page.goto(academyOrigin + '/expedities');
  const row = page.locator('[data-expedition-row="a"]');
  const trigger = row.getByRole('button', {name:'Verzamelt resultaten · Status wijzigen'});
  const options = row.getByRole('menuitemradio');
  await trigger.focus();
  await page.keyboard.press('Enter');
  await expect(options.first()).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(options.last()).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(options.first()).toBeFocused();
  await page.keyboard.press('End');
  await expect(options.nth(2)).toBeFocused();
  await page.keyboard.press('Home');
  await expect(options.first()).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(row.getByRole('menu')).toBeHidden();
  await expect(trigger).toBeFocused();
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');

  await page.keyboard.press('ArrowDown');
  await expect(options.first()).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(row.getByRole('button', {name:'Concept · Status wijzigen'})).toBeFocused();
  expect(writes).toEqual([{action:'update_public', enabled:false, collectResponses:false}]);
});

test('a pending deletion keeps its dialog open and shows a gateway failure in Dutch', async ({page, academyOrigin}) => {
  await page.route('**/api/elearning/expeditions', route => route.fulfill({json:{expeditions:[course('a', 'Eerste halte')], canCreate:true, folders:[]}}));
  await page.route('**/outline-results', route => route.fulfill({json:{totalSessions:0, steps:{}}}));
  let answer;
  const answered = new Promise(resolve => { answer = resolve; });
  await page.route('**/api/elearning/expeditions/a', async route => {
    if (route.request().method() !== 'DELETE') return route.fallback();
    await answered;
    return route.fulfill({status:502, contentType:'text/html', body:'<html><body>Bad gateway</body></html>'});
  });
  await page.goto(academyOrigin + '/expedities');
  await page.locator('[data-expedition-row="a"]').getByRole('button', {name:/^Meer acties voor /}).click();
  await page.getByRole('menuitem', {name:'Verwijderen', exact:true}).click();
  const dialog = page.locator('#el-delete-dialog');
  const confirm = dialog.locator('#el-delete-confirm');
  await expect(confirm).toBeEnabled();
  await confirm.click();
  await expect(dialog.locator('#el-delete-cancel')).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  answer();
  await expect(dialog.getByRole('alert')).toHaveText('Het verzoek is niet gelukt.');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('#el-delete-cancel')).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
});

test('an import of a file that is not JSON explains the problem in Dutch', async ({page, academyOrigin}) => {
  await page.route('**/api/elearning/expeditions', route => route.fulfill({json:{expeditions:[course('a', 'Eerste halte')], canCreate:true, folders:[]}}));
  await page.goto(academyOrigin + '/expedities');
  await expect(page.locator('#el-import-json-btn')).toBeVisible();
  await page.locator('#el-import-json-input').setInputFiles({name:'cursus.json', mimeType:'application/json', buffer:Buffer.from('geen json')});
  await expect(page.locator('#el-import-error')).toHaveText('Dit bestand bevat geen geldige JSON.');
});
