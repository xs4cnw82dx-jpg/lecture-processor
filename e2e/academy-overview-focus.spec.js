const { test, expect, prepareAcademyPage } = require('./helpers/academy-preview');

const totals = {sessions:12, ownPaceSessions:12, completed:7, completion:58.3, measured:6, medianSeconds:270, active:2};
const overview = {
  canCreate:true, studioAdmin:true, period:{from:'2026-11-01', to:'2026-11-28'}, cohorts:['default'],
  current:totals, previous:totals, feedback:[],
  courses:[{id:'pijn', title:'Pijn begrijpen', role:'owner', enabledLanguages:['nl'], defaultLanguage:'nl',
    languageCoverage:{nl:{translated:10, total:10}}, stations:[{title:{nl:'Start'}, steps:3}], estimate:12,
    updatedAt:1787350000, metrics:totals, owner:'studio@example.test', shareEnabled:true}],
};

test.beforeEach(async ({page, academyOrigin}) => {
  await prepareAcademyPage(page, academyOrigin);
  await page.route('**/api/academy/preferences', route => route.fulfill({json:{language:null}}));
});

test('changing the period keeps the filters on screen and focus on the chosen period', async ({page, academyOrigin}) => {
  let answer;
  await page.route('**/api/academy/overview*', async route => {
    if (new URL(route.request().url()).searchParams.get('days') === '7') {
      await new Promise(resolve => { answer = resolve; });
    }
    return route.fulfill({json:overview});
  });
  await page.goto(academyOrigin + '/resultaten');
  await page.locator('#ao-period-toggle').click();
  const week = page.getByRole('button', {name:'7 dagen', exact:true});
  await expect(week).toBeVisible();
  await week.focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => typeof answer).toBe('function');
  await expect(week).toBeVisible();
  await expect(week).toBeFocused();
  await expect(week).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#ao-stats')).toHaveAttribute('aria-busy', 'true');
  answer();
  await expect(page.locator('#ao-stats')).toHaveAttribute('aria-busy', 'false');
  await expect(week).toHaveAttribute('aria-pressed', 'true');
  await expect(week).toBeFocused();
  await expect(page.locator('#ao-rows tr')).toHaveCount(1);
});

test('a failed period change moves focus to the retry button', async ({page, academyOrigin}) => {
  await page.route('**/api/academy/overview*', route => new URL(route.request().url()).searchParams.get('days') === '90'
    ? route.fulfill({status:504, contentType:'text/html', body:'<html>Gateway timeout</html>'})
    : route.fulfill({json:overview}));
  await page.goto(academyOrigin + '/resultaten');
  await page.locator('#ao-period-toggle').click();
  await page.getByRole('button', {name:'90 dagen', exact:true}).click();
  await expect(page.getByRole('button', {name:'Opnieuw proberen'})).toBeFocused();
});

test('closing the page search forgets the highlighted destination', async ({page, academyOrigin}) => {
  await page.route('**/api/academy/overview*', route => route.fulfill({json:overview}));
  await page.goto(academyOrigin);
  await expect(page.locator('#ao-rows tr')).toHaveCount(1);
  const selected = page.locator('#ac-search [role="option"][aria-selected="true"]');
  const search = page.getByRole('combobox', {name:'Zoek een pagina'});
  await page.keyboard.press('Control+k');
  await expect(search).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(selected).toHaveCount(1);
  await expect(search).toHaveAttribute('aria-activedescendant', /./);
  await page.keyboard.press('Escape');
  await expect(page.locator('#ac-search')).toBeHidden();
  await expect(selected).toHaveCount(0);
  await page.keyboard.press('Control+k');
  await expect(search).toBeFocused();
  await expect(selected).toHaveCount(0);
  await expect(search).not.toHaveAttribute('aria-activedescendant', /./);
});

test('a keydown without a key, as sent by browser autofill, is ignored', async ({page, academyOrigin}) => {
  await page.route('**/api/academy/overview*', route => route.fulfill({json:overview}));
  await page.goto(academyOrigin);
  await expect(page.locator('#ao-rows tr')).toHaveCount(1);
  const thrown = await page.evaluate(() => {
    const messages = [];
    const record = event => messages.push(event.message);
    window.addEventListener('error', record);
    const select = document.querySelector('.app-select-upgraded [aria-haspopup]');
    for (const target of [document.body, select, document.getElementById('ac-jump')]) {
      target.dispatchEvent(new Event('keydown', {bubbles:true}));
    }
    window.removeEventListener('error', record);
    return messages;
  });
  expect(thrown).toEqual([]);
});
