const { test, expect } = require('./helpers/academy-service');

async function load(page, origin, query = '', override = {}) {
  const title = { nl: 'Oefenen' }, name = { nl: 'Start hier' };
  const time = { median: 81, count: 3, p25: 66, p75: 109 };
  const station = { moduleId: 'm', moduleTitle: title, reached: 6, continued: 2, lost: 1, estimatedMinutes: 5,
    time, presentationSeconds: 225, timedMeetings: 1 };
  const step = { ...station, stepId: 's', stepTitle: name, estimatedMinutes: null, presentationSeconds: 112 };
  const data = {
    expedition: { id: 'visual', title: 'Samen leren', defaultLanguage: 'nl', deliveryMode: 'hybrid',
      modules: [{ id: 'm', title, steps: [{ id: 's', title: name, blocks: [] }] }] },
    summary: { totalSessions: 6, liveSessions: 3, activeSeconds: time, timedMeetings: 1, presentationSeconds: 225 },
    stations: [station], funnel: [step], blockStats: {}, weekly: [],
    ...override,
  };
  await page.route('**/api/elearning/expeditions/visual/responses*', route => route.fulfill({ json: data }));
  await page.goto(origin + '/expedities/visual/resultaten?van=resultaten' + query);
}

test('figure hints work by pointer, keyboard and tap without moving the next panel', async ({ academyPage: page, academyOrigin, browserName }) => {
  await load(page, academyOrigin);
  const info = page.locator('#el-resp-kpis .academy-metric-info').first();
  const tip = page.getByRole('tooltip').filter({ hasText: 'Privésessies' });
  await expect(info).toBeVisible();
  const top = () => page.locator('#el-resp-kpis').evaluate(panel => panel.offsetHeight);
  const height = await top();
  await info.hover();
  await expect(tip).toBeVisible();
  await info.click();
  await page.mouse.move(0, 0);
  await expect(tip).toBeVisible();
  expect(await top()).toEqual(height);
  await page.keyboard.press('Escape');
  await expect(tip).toBeHidden();
  await page.locator('#el-resp-kpis .academy-metric-info').nth(1).focus();
  await page.keyboard.press(browserName === 'webkit' && process.platform === 'darwin' ? 'Alt+Shift+Tab' : 'Shift+Tab');
  await expect(info).toBeFocused();
  await expect(tip).toBeVisible();
  await page.getByRole('tab', { name: 'Verloop' }).click();
  await expect(tip).toBeHidden();
});

test('a step has its own removable time target and changes never alter the station or room time', async ({ academyPage: page, academyOrigin }) => {
  const saves = [];
  await page.route('**/api/academy/courses/visual/stations/m/steps/s/estimate', route => {
    const data = route.request().postDataJSON();
    saves.push(data);
    return route.fulfill({ json: { moduleId: 'm', stepId: 's', estimatedMinutes: data.estimatedMinutes } });
  });
  await load(page, academyOrigin);
  await expect(page.locator('#el-resp-kpis .academy-metric-value').first()).toHaveText('6');
  const panel = page.locator('#academy-station-report');
  await expect(panel.getByRole('table', { includeHidden: true })).toHaveCount(0);
  await page.getByRole('tab', { name: 'Verloop' }).click();
  await panel.getByRole('button', { name: 'Oefenen', exact: true }).click();
  const row = panel.getByRole('row').filter({ hasText: 'Start hier' });
  await expect(row).toContainText('1:21 min');
  await expect(row).toContainText('1:52 min');
  const target = row.getByRole('button', { name: /Richttijd.*Start hier/ });
  await target.click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('spinbutton').fill('2');
  await dialog.getByRole('button', { name: 'Opslaan' }).click();
  await expect(target).toHaveText('2 min');
  await expect(target).toBeFocused();
  await expect(row).toContainText('−0:39 min');
  await expect(panel.getByRole('button', { name: /Richttijd.*Oefenen/ })).toHaveText('5 min');
  await target.click();
  await dialog.getByRole('button', { name: 'Richttijd verwijderen' }).click();
  await expect(row).not.toContainText('−0:39 min');
  expect(saves).toEqual([{ estimatedMinutes: 2, previousMinutes: null }, { estimatedMinutes: null, previousMinutes: 2 }]);
});

test('meeting filters show the elapsed presentation clock without e-learning targets', async ({ academyPage: page, academyOrigin }) => {
  await load(page, academyOrigin, '&tab=progress&kind=live');
  const panel = page.locator('#academy-station-report');
  await expect(panel.getByRole('button', { name: 'Presentatietijd' })).toBeVisible();
  await expect(panel).toContainText('3:45 min');
  await expect(panel).not.toContainText('Richttijd');
  await expect(page.locator('#el-resp-time')).not.toContainText('1:21 min');
});

test('authors can plan each presentation step before anyone joins', async ({ academyPage: page, academyOrigin }) => {
  const saved = [];
  await page.route('**/api/academy/courses/visual/stations/m/steps/s/estimate', route => {
    const data = route.request().postDataJSON();
    saved.push(data);
    return route.fulfill({ json: { estimatedMinutes: data.estimatedMinutes } });
  });
  await load(page, academyOrigin, '&tab=progress', {
    summary: { totalSessions: 0 },
    expedition: { id: 'visual', title: 'Samen leren', defaultLanguage: 'nl', deliveryMode: 'presentation',
      modules: [{ id: 'm', steps: [{ id: 's', blocks: [] }] }] },
  });
  const panel = page.locator('#academy-station-report');
  await expect(panel.getByRole('heading', { name: 'Tijd plannen' })).toBeVisible();
  await expect(page.locator('#el-resp-funnel-card')).toBeHidden();
  const step = panel.getByRole('button', { name: /Tijd instellen · Start hier/ });
  await step.click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('spinbutton', { name: 'Geplande tijd in minuten' }).fill('3');
  await dialog.getByRole('button', { name: 'Opslaan' }).click();
  const changed = panel.getByRole('button', { name: /Tijd wijzigen · Start hier/ });
  await expect(changed).toHaveText('3 min');
  await expect(panel.getByRole('button', { name: /Tijd wijzigen · Oefenen/ })).toHaveText('5 min');
  await changed.click();
  await dialog.getByRole('button', { name: 'Geplande tijd verwijderen' }).click();
  await expect(step).toBeVisible();
  expect(saved).toEqual([{ planning: true, estimatedMinutes: 3, previousMinutes: null },
    { planning: true, estimatedMinutes: null, previousMinutes: 3 }]);
});

test('the station headers explain the numbers where authors read them', async ({ academyPage: page, academyOrigin }) => {
  await load(page, academyOrigin, '&tab=progress');
  const panel = page.locator('#academy-station-report');
  const heading = panel.getByRole('button', { name: 'Bereikt', exact: true });
  await heading.hover();
  const tip = panel.getByRole('tooltip').filter({ hasText: /dit onderdeel openden/ });
  await expect(tip).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(tip).toBeHidden();
  await heading.click();
  await expect(panel.locator('[aria-sort=descending]')).toContainText('Bereikt');
});

test('a concurrent target edit leaves the previous measurement and the entered value in place', async ({ academyPage: page, academyOrigin }) => {
  const submitted = [];
  await page.route('**/api/academy/courses/visual/stations/m/estimate', route => {
    submitted.push(route.request().postDataJSON());
    return route.fulfill({ status: 409, json: { error: 'A newer version was saved by a collaborator. Reload before saving.' } });
  });
  await load(page, academyOrigin, '&tab=progress&kind=self');
  const panel = page.locator('#academy-station-report');
  await expect(panel).not.toContainText('Presentatietijd');
  const target = panel.getByRole('button', { name: /Richttijd wijzigen · Oefenen/ });
  await target.click();
  const dialog = page.getByRole('dialog');
  const input = dialog.getByRole('spinbutton');
  await input.fill('121');
  await dialog.getByRole('button', { name: 'Opslaan' }).click();
  await expect(input).toBeFocused();
  await input.fill('12');
  await input.press('Enter');
  await expect(dialog.getByRole('alert')).toContainText('Een collega');
  await expect(input).toHaveValue('12');
  await page.keyboard.press('Escape');
  await expect(target).toHaveText('5 min');
  expect(submitted).toEqual([{ estimatedMinutes: 12, previousMinutes: 5 }]);
});

test('same-minute meetings use group labels in the original filter and the list', async ({ academyPage: page, academyOrigin }) => {
  const meetings = ['west', 'oost'].map((group, i) => ({
    id: 'live-20261215-abcd0' + i, at: 1797332400, group, participants: 2, answered: 1,
  }));
  const cohortMeta = { west: { name: 'Westelijke groep' }, oost: { name: 'Oostelijke groep' } };
  await load(page, academyOrigin, '&meeting=' + meetings[0].id, { meetings, cohortMeta });
  await expect(page.locator('#academy-filter-chips')).toContainText('Westelijke groep');
  const titles = page.locator('#ac-report-meetings tbody th');
  await expect(titles.first()).toContainText('Westelijke groep');
  await expect(titles.last()).toContainText('Oostelijke groep');
  const table = page.locator('#ac-report-meetings .ac-groups-table-wrap');
  for (const width of [1280, 1024, 768, 650, 375]) {
    await page.setViewportSize({width, height: 800});
    await expect.poll(() => table.evaluate(node => node.scrollWidth - node.clientWidth)).toBe(0);
  }
});

test.describe('phone results', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 375, height: 667 } });
  test('tapping an explanation opens it once and tapping outside dismisses it', async ({ academyPage: page, academyOrigin }) => {
    await load(page, academyOrigin, '&tab=progress');
    const info = page.getByRole('button', { name: 'Uitleg bij P75' });
    await info.tap();
    const tip = page.getByRole('tooltip').filter({ hasText: 'drie van de vier' });
    await expect(tip).toBeVisible();
    const bounds = await tip.boundingBox();
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(375);
    await page.locator('.ac-duration-title').first().tap();
    await expect(tip).toBeHidden();
    const station = page.locator('#academy-station-report');
    await station.getByRole('button', { name: 'Uitleg bij Bereikt' }).tap();
    const reached = station.getByRole('tooltip').filter({ hasText: 'dit onderdeel openden' });
    await expect(reached).toBeVisible();
    await station.getByRole('button', { name: 'Uitleg bij Bereikt' }).tap();
    await expect(reached).toBeHidden();
  });
});
