const { test, expect } = require('./helpers/academy-service');

const AUTH = { Authorization: 'Bearer academy-preview-token' };

// Two live meetings for two groups, with one question answered differently.
async function meetings(request, origin) {
  const { expedition: starter } = await (await request.get(origin + '/api/academy/starters/wij-teams-live', { headers: AUTH })).json();
  const { expedition } = await (await request.post(origin + '/api/elearning/expeditions', { headers: AUTH, data: starter })).json();
  const api = origin + '/api/elearning/expeditions/' + expedition.id;
  await request.post(api + '/sharing', { headers: AUTH, data: { action: 'update_public', enabled: true, collectResponses: true, groups: [{ name: 'Beijum' }, { name: 'Selwerd' }] } });
  for (const [group, people, answer] of [['beijum', 3, 'myth'], ['selwerd', 2, 'fact']]) {
    const { session, slides } = await (await request.post(api + '/live-sessions', { headers: AUTH, data: { forceNew: true, cohort: group } })).json();
    const index = slides.findIndex(slide => slide.blocks.some(block => block.type === 'myth_fact'));
    const block = slides[index].blocks.find(item => item.type === 'myth_fact');
    await request.patch(origin + '/api/elearning/live-sessions/' + session.code, { headers: AUTH, data: { currentSlideIndex: index + 1 } });
    const { collectionVersion } = await (await request.get(origin + '/api/elearning/public/live/' + session.code + '?sid=lrn_report_01')).json();
    for (let phone = 0; phone < people; phone++) {
      const sent = await request.post(origin + '/api/elearning/public/live/' + session.code + '/answer', { data: {
        sessionId: 'lrn_report_' + group + phone, blockId: block.id, value: answer, consent: true, collectionVersion } });
      expect((await sent.json()).stored).toBe(true);
    }
    await request.patch(origin + '/api/elearning/live-sessions/' + session.code, { headers: AUTH, data: { status: 'ended' } });
  }
  return expedition;
}

for (const width of [390, 1280]) {
  test('two groups are compared with their numbers at ' + width + ' px', async ({ academyPage: page, academyOrigin, request }) => {
    await page.setViewportSize({ width, height: 900 });
    const course = await meetings(request, academyOrigin);
    await page.goto(academyOrigin + '/expedities/' + course.id + '/resultaten');
    await expect(page.locator('#ac-report-meetings tbody tr')).toHaveCount(2);
    await expect(page.locator('#ac-report-meetings')).not.toContainText('live-');
    await expect(page.locator('#el-resp-kpis')).toContainText('100%');
    await page.getByRole('tab', { name: 'Vergelijken' }).click();
    const lines = page.locator('.ac-compare-card').first().locator('dt:has-text("Fabel") + dd, dt:has-text("Fabel") + dd + dd');
    await expect(lines).toHaveText(['Beijum: 100%3', 'Selwerd: 0%0']);
    await expect(page.locator('.ac-compare-picks')).toContainText('3 deelnemers');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.reload();
    await expect(page.getByRole('tab', { name: 'Vergelijken' })).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('.ac-compare-card')).toHaveCount(1);
  });
}

test('a meeting moves to another group and groups are merged and archived on the results page', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await meetings(request, academyOrigin);
  await page.goto(academyOrigin + '/expedities/' + course.id + '/resultaten');
  const groups = page.locator('#el-resp-groups');
  await expect(groups.getByRole('row').filter({ hasText: 'Beijum' })).toContainText('3');
  // The meeting's group is an Academy select, not the browser's own list.
  const meetingGroup = page.locator('#ac-report-meetings tbody tr').filter({ has: page.locator('select option:checked', { hasText: 'Selwerd' }) }).locator('.app-select-button');
  await expect(meetingGroup).toHaveCount(1);
  await meetingGroup.click();
  await page.getByRole('option', { name: 'Beijum', exact: true }).click();
  await expect(groups.getByRole('row').filter({ hasText: 'Beijum' })).toContainText('5');
  await page.getByRole('button', { name: 'Groepen beheren' }).click();
  const dialog = page.getByRole('dialog', { name: 'Groepen beheren' });
  await dialog.getByLabel('Nieuwe groep').fill('Oosterpark');
  await dialog.getByRole('button', { name: 'Toevoegen' }).click();
  await expect(dialog.getByRole('textbox', { name: 'Naam van groep Oosterpark' })).toBeVisible();
  await dialog.locator('.ac-group-row').filter({ has: page.getByRole('textbox', { name: 'Naam van groep Oosterpark' }) }).getByRole('button', { name: 'Verwijderen' }).click();
  await expect(dialog.getByRole('textbox', { name: 'Naam van groep Oosterpark' })).toHaveCount(0);
  await dialog.locator('.ac-group-row').first().getByRole('button', { name: 'Archiveren' }).click();
  await expect(dialog.locator('.ac-group-row').first().getByRole('button', { name: 'Terugzetten' })).toBeVisible();
});

test('adding a group from an older report keeps a colleague’s new group', async ({ academyPage: page, academyOrigin, request }) => {
  const { expedition } = await (await request.post(academyOrigin + '/api/elearning/expeditions', {
    headers: AUTH, data: { title: 'Collega’s' },
  })).json();
  const api = academyOrigin + '/api/elearning/expeditions/' + expedition.id;
  await page.goto(academyOrigin + '/expedities/' + expedition.id + '/resultaten');
  await page.getByRole('button', { name: 'Groepen beheren' }).click();
  const dialog = page.getByRole('dialog', { name: 'Groepen beheren' });
  expect((await request.post(api + '/groups', { headers: AUTH, data: { add: 'Groningen' } })).ok()).toBe(true);
  await dialog.getByLabel('Nieuwe groep').fill('Drenthe');
  await dialog.getByRole('button', { name: 'Toevoegen' }).click();
  await expect(dialog.getByRole('textbox', { name: 'Naam van groep Drenthe' })).toBeVisible();
  await expect(dialog.getByRole('textbox', { name: 'Naam van groep Groningen' })).toBeVisible();
});
