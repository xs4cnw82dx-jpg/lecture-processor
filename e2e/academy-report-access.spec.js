const { test, expect } = require('./helpers/academy-service');

async function createCourse(origin, request) {
  const response = await request.post(origin + '/api/elearning/expeditions', {
    headers: { Authorization: 'Bearer academy-preview-token' }, data: {title: 'Starten met bewegen'},
  });
  expect(response.ok()).toBe(true);
  return (await response.json()).expedition.id;
}

test('a fast overview still shows Team when the navigation loads last', async ({academyPage: page, academyOrigin, request}) => {
  await createCourse(academyOrigin, request);
  // Simulate the cached work list arriving before a slow navigation script.
  await page.route(/\/static\/js\/academy-finder(\.min)?\.js(\?.*)?$/, async route => {
    await new Promise(resolve => setTimeout(resolve, 450));
    await route.continue();
  }, {times: 1});
  await page.goto(academyOrigin + '/');
  await expect(page.locator('#ao-rows tr').first()).toBeVisible();
  const team = page.locator('#ac-rail a[href="/team"]');
  await expect(team).toHaveJSProperty('inert', false, {timeout:3000});
  await expect(team).toBeVisible();
  await team.click();
  await expect(page).toHaveURL(academyOrigin + '/team');
});

test('the comparison date field keeps the calendar open after a month change', async ({academyPage: page, academyOrigin, request}) => {
  await createCourse(academyOrigin, request);
  await page.setViewportSize({width:375, height:667});
  await page.goto(academyOrigin + '/resultaten');
  await page.locator('#ao-period-toggle').click();
  await page.locator('#ao-custom').click();
  const dates = page.locator('#ao-dates');
  await dates.locator('.app-date-trigger').first().click();
  const panel = dates.locator('.app-date-panel:visible');
  const previous = panel.getByRole('button', {name:'Vorige maand'});
  const label = panel.locator('.app-date-heading strong');
  const original = await label.textContent();
  await previous.click();
  await expect(previous).toBeFocused({timeout:1500});
  await expect(label).not.toHaveText(original);
  const day = panel.locator('[data-date]:enabled').first();
  const value = await day.getAttribute('data-date');
  await day.click();
  await expect(page.locator('#ao-from')).toHaveValue(value);
  await dates.locator('button[type=submit]').click();
  await expect.poll(() => new URL(page.url()).searchParams.get('from')).toBe(value);
});

test('the complete selected report tab stays onscreen when using the keyboard on a phone', async ({academyPage: page, academyOrigin, request}) => {
  const id = await createCourse(academyOrigin, request);
  await page.setViewportSize({width:375, height:667});
  await page.goto(academyOrigin + '/expedities/' + id + '/resultaten?van=resultaten&tab=comments');
  const row = page.locator('#ac-report-tabs');
  const selected = row.getByRole('tab', {selected:true});
  await expect(selected).toBeVisible();
  for (const tab of ['comments','overview','questions','compare','progress','comments']) {
    await expect(selected).toHaveAttribute('data-tab',tab);
    await expect.poll(() => selected.evaluate(el => {
      const area = el.parentElement.getBoundingClientRect();
      const bounds = el.getBoundingClientRect();
      return Math.max(area.left - bounds.left, bounds.right - area.right);
    }), {timeout:1400}).toBeLessThanOrEqual(1);
    await selected.press('ArrowRight');
    await expect(selected).toBeFocused();
  }
});
