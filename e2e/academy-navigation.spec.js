const { test, expect, prepareAcademyPage } = require('./helpers/academy-preview');

test.beforeEach(async ({ page, academyOrigin }) => { await prepareAcademyPage(page, academyOrigin); });

for (const width of [1440,390]) {
  test('preferences float above the page without moving the header at ' + width, async ({ page, academyOrigin }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(academyOrigin + '/expedities');
    const header = page.locator('[data-ac-header]');
    const toggle = page.locator('#ac-settings-toggle');
    const panel = page.locator('#ac-settings-popover');
    const initial = await header.boundingBox();
    // Capture intermediate animation frames. The old disclosure briefly grew to
    // four times its height and then returned to its initial size.
    const heights = await header.evaluate(node => {
      const trigger = node.querySelector('#ac-settings-toggle');
      const samples = [node.getBoundingClientRect().height];
      trigger.click();
      return new Promise(resolve => {
        const start = performance.now();
        function collect() {
          samples.push(node.getBoundingClientRect().height);
          if (performance.now() - start < 330) requestAnimationFrame(collect);
          else resolve(samples);
        }
        requestAnimationFrame(collect);
      });
    });
    expect(Math.max(...heights) - Math.min(...heights)).toBeLessThanOrEqual(1);
    await expect(panel).toBeVisible();
    expect((await panel.boundingBox()).y).toBeGreaterThan(initial.y + initial.height - 3);
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await panel.getByRole('button', { name: 'Nederlands' }).focus();
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
    await expect(toggle).toBeFocused();
    await toggle.click();
    // Click the heading's leading edge: on a phone the open menu covers the rest of it.
    await page.getByRole('heading').first().click({ position: { x: 2, y: 2 } });
    await expect(panel).toBeHidden();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });
}

test('an open settings menu stays open while a first page load finishes', async ({ page, academyOrigin }) => {
  // A deferred image keeps window.load/pageshow pending while the toolbar is interactive.
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  await page.route('**/static/images/xped/logo_nl.svg*', async route => { await pending; await route.continue(); });
  try {
    await page.goto(academyOrigin + '/expedities', {waitUntil:'domcontentloaded'});
    await page.locator('#ac-settings-toggle').click();
    await expect(page.locator('#ac-settings-popover')).toBeVisible();
    release();
    await page.waitForLoadState('load');
    await expect(page.locator('#ac-settings-popover')).toBeVisible();
  } finally { release(); }
});

test('desktop navigation, collapsed rail and keyboard page search', async ({ page, academyOrigin }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(academyOrigin + '/expedities');
  const rail = page.locator('#ac-rail');
  await expect(rail.getByRole('link', { name: 'Expedities' })).toHaveAttribute('aria-current','page');
  const initialWidth = (await rail.boundingBox()).width;
  await page.getByRole('button', { name: 'Zijbalk inklappen' }).click();
  // The rail animates its width, so wait for the folded size.
  await expect.poll(async () => (await rail.boundingBox()).width).toBeLessThan(initialWidth);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Zijbalk uitklappen' })).toBeVisible();
  await page.keyboard.press('Control+k');
  const finder = page.getByRole('dialog', { name: 'Zoek een pagina' });
  await expect(finder).toBeVisible();
  await finder.getByRole('combobox').fill('vertal');
  await expect(finder.getByRole('option')).toHaveCount(1);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(academyOrigin + '/vertalingen');
  await expect(page.getByRole('heading', { name: 'Vertalingen', exact: true })).toBeVisible();
});

test('mobile drawer traps focus and returns it to the opener', async ({ page, academyOrigin }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(academyOrigin + '/expedities');
  const opener = page.getByRole('button', { name: 'Navigatie openen' });
  await opener.click();
  const drawer = page.getByRole('dialog', { name: 'Werkruimte' });
  await expect(drawer).toBeVisible();
  for (let n = 0; n < 12; n++) {
    await page.keyboard.press('Tab');
    expect(await drawer.evaluate(node => node.contains(document.activeElement))).toBe(true);
  }
  await page.keyboard.press('Escape');
  await expect(drawer).toHaveCount(0);
  await expect(opener).toBeFocused();
  await opener.click();
  await drawer.getByRole('link', { name: 'Instellingen' }).click();
  await expect(page).toHaveURL(academyOrigin + '/instellingen');
  await expect(page.getByRole('heading', { name:'Instellingen',exact:true })).toBeVisible();
});

test('the results and translation indexes show the courses available to each role, with their figures', async ({ page, academyOrigin }) => {
  const overview = {canCreate:true, studioAdmin:false, cohorts:[], feedback:[],
    period:{from:'2026-11-05', to:'2026-12-04'}, current:{sessions:12}, previous:{sessions:0}, courses:[
    {id:'one', title:'Een route', role:'owner', deliveryMode:'elearning', enabledLanguages:['nl','de'], defaultLanguage:'nl', shareEnabled:true, collectResponses:true,
      languageCoverage:{de:{total:20, translated:12, needsReview:2}}, metrics:{sessions:16, ownPaceSessions:12, completed:9, completion:75, medianSeconds:540}},
    {id:'two', title:'Eine Route', role:'translate', enabledLanguages:['nl','de'], defaultLanguage:'de', dueDate:'2026-12-20',
      languageCoverage:{nl:{total:10, translated:4, needsReview:0}}},
    {id:'gone', title:'Verwijderd', role:'owner', deletionPending:true},
  ]};
  await page.route('**/api/academy/overview*', route => route.fulfill({json:overview}));
  await page.route('**/api/academy/translations', route => route.fulfill({json:{courses:overview.courses}}));
  await page.goto(academyOrigin + '/resultaten');
  const reportRows = page.locator('#ao-rows tr');
  await expect(reportRows).toHaveCount(1);
  await expect(reportRows.first().getByRole('link', { name: 'Een route', exact: true })).toHaveAttribute('href','/expedities/one/resultaten?van=resultaten');
  await expect(reportRows.first()).toContainText('Verzamelt resultaten');
  await expect(reportRows.first()).toContainText('16');
  await expect(reportRows.first().locator('[data-column=completion] small')).toHaveText('9 / 12');
  await expect(reportRows.first()).toContainText('75%');
  await page.goto(academyOrigin + '/vertalingen');
  const rows = page.locator('.ac-index-table tbody tr');
  await expect(rows).toHaveCount(2);
  const owned = rows.filter({ hasText: 'Een route' });
  await expect(owned).toContainText('10 van 20 teksten vertaald');
  await expect(owned.getByRole('link', {name:/10 teksten te vertalen/})).toHaveText('Vertalen');
  await expect(owned.getByRole('link', { name: 'Een route', exact: true })).toHaveAttribute('href','/expedities/one/bewerken?modus=vertalen&taal=de&van=vertalingen');
  const translated = rows.filter({ hasText: 'Eine Route' });
  await expect(translated.getByRole('link', { name: 'Eine Route', exact: true })).toHaveAttribute('href','/expedities/two/bewerken?modus=vertalen&taal=nl&van=vertalingen');
  await expect(translated).toContainText('20 dec 2026');
});

test('the public xPED wordmark follows the theme and fits beside the German settings button', async ({ page, academyOrigin }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.context().addCookies([{name:'xped-language', value:'de', url:academyOrigin}]);
  await page.emulateMedia({colorScheme:'light'});
  await page.goto(academyOrigin + '/privacy');
  const header = page.locator('header');
  const brand = header.getByRole('link', { name: 'xPED Academy, zur Übersicht' });
  const mark = brand.locator('img:visible');
  await expect(mark).toHaveCount(1);
  await mark.evaluate(image => image.decode());
  await expect(mark).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(brand).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  const settings = header.getByRole('button',{name:'Einstellungen'});
  for (const width of [390, 375, 360, 320]) {
    await page.setViewportSize({ width, height: 844 });
    const left = await brand.boundingBox();
    const right = await settings.boundingBox();
    expect(left.x + left.width).toBeLessThan(right.x);
    expect(right.x + right.width).toBeLessThanOrEqual(width - left.x + 1);
    await settings.click();
    const menu = await header.locator('#ac-settings-popover').boundingBox();
    expect(menu.x).toBeGreaterThanOrEqual(0);
    expect(menu.x + menu.width).toBeLessThanOrEqual(width - left.x + 1);
    await page.keyboard.press('Escape');
  }
  const lightAsset = await mark.getAttribute('src');
  await page.emulateMedia({colorScheme:'dark'});
  await expect(page.locator('html')).toHaveAttribute('data-theme','dark');
  await expect(mark).toHaveCount(1);
  await expect(mark).not.toHaveAttribute('src',lightAsset);
  await mark.evaluate(image => image.decode());
  await expect(brand).toHaveCSS('background-color','rgba(0, 0, 0, 0)');
});


test('a tablet user can open help from the navigation drawer', async ({page,academyOrigin}) => {
  await page.setViewportSize({ width: 900, height: 850 });
  await page.goto(academyOrigin + '/expedities');
  await page.getByRole('button',{name:'Navigatie openen'}).click();
  await page.getByRole('dialog',{name:'Werkruimte'}).getByRole('link',{name:'Hulp'}).click();
  await expect(page.getByRole('heading',{name:'Hulp',exact:true})).toBeVisible();
  await page.getByRole('navigation', { name: 'Onderwerpen' }).getByRole('link', { name: 'Teksten vertalen' }).click();
  await expect(page.getByRole('link',{name:'Naar vertalingen'})).toHaveAttribute('href','/vertalingen');
});
