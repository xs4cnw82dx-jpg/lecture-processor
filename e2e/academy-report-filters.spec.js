const { test, expect } = require('./helpers/academy-service');

const loc = value => ({ nl: value, en: value, de: value });
const quartiles = (median, p25, p75, count) => ({ median, p25, p75, count });

function reportData() {
  const modules = [{ id: 'mod1', title: loc('Opening'), estimatedMinutes: 5, steps: [{ id: 's1', title: loc('Vraag'), blocks: [] }] }];
  return {
    expedition: { id: 'visual', title: 'Pilotroute', defaultLanguage: 'nl', modules },
    cohorts: ['default', 'coaches', 'group-b'], stepComments: [],
    pilotFeedback: [{ cohort: 'coaches', language: 'de', clarity: 4, engagement: 5, comment: 'Gut erklärt' }],
    summary: { totalSessions: 4, completedSessions: 2, completionRate: 50, timedSessions: 2, activeSeconds: quartiles(300, 200, 400, 2) },
    stations: [{ moduleId: 'mod1', moduleTitle: loc('Opening'), reached: 4, estimatedMinutes: 5, time: quartiles(300, 200, 400, 2) }],
    funnel: [{ moduleId: 'mod1', moduleTitle: loc('Opening'), stepId: 's1', stepTitle: loc('Vraag'), reached: 4, time: quartiles(300, 200, 400, 2) }],
    weekly: [], blockStats: {},
  };
}

test('filter chips show readable dates and keep keyboard focus when one is removed', async ({academyPage: page, academyOrigin}) => {
  await page.setViewportSize({width:1280, height:900});
  await page.route('**/api/elearning/expeditions/visual/responses*', route => route.fulfill({json:reportData()}));
  await page.goto(academyOrigin + '/expedities/visual/resultaten?cohort=coaches&cohort=group-b&from=2026-10-01&to=2026-10-31');
  const chips = page.locator('#academy-filter-chips');
  await expect(chips.getByRole('button')).toHaveText(['coaches ×', 'group-b ×', 'Vanaf 1 okt 2026 ×', 'T/m 31 okt 2026 ×']);
  await chips.getByRole('button', {name:/coaches/}).focus();
  await page.keyboard.press('Enter');
  await expect(page).not.toHaveURL(/cohort=coaches/);
  await expect(chips.getByRole('button')).toHaveCount(3);
  await expect(chips.getByRole('button', {name:/group-b/})).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).not.toHaveURL(/cohort=group-b/);
  await expect(chips.getByRole('button', {name:/Vanaf 1 okt 2026/})).toBeFocused();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await expect(chips).toBeHidden();
  await expect(page.locator('details.academy-filter-menu > summary').first()).toBeFocused();
});

test('pilot feedback and the estimate editor use Dutch labels and messages', async ({academyPage: page, academyOrigin}) => {
  await page.setViewportSize({width:1280, height:900});
  await page.route('**/api/elearning/expeditions/visual/responses*', route => route.fulfill({json:reportData()}));
  await page.route('**/api/academy/courses/visual/stations/mod1/estimate', route => route.fulfill({
    status:502, contentType:'text/html', body:'<html><body>Bad gateway</body></html>',
  }));
  await page.goto(academyOrigin + '/expedities/visual/resultaten?tab=comments');
  await expect(page.locator('#el-resp-feedback')).toContainText('Duidelijkheid: 4/5 · Betrokkenheid: 5/5 — Gut erklärt');
  await page.getByRole('tab', {name:'Verloop'}).click();
  await page.getByRole('button', {name:/^Richttijd wijzigen · Opening/}).click();
  await page.getByRole('spinbutton', {name:'Richttijd in minuten'}).fill('8');
  await page.getByRole('button', {name:'Opslaan', exact:true}).click();
  await expect(page.getByText('De richttijd kon niet worden opgeslagen.')).toBeVisible();
});

test('a gateway error while loading results is explained in Dutch', async ({academyPage: page, academyOrigin}) => {
  await page.route('**/api/elearning/expeditions/visual/responses*', route => route.fulfill({
    status:504, contentType:'text/html', body:'<html><body>Gateway timeout</body></html>',
  }));
  await page.goto(academyOrigin + '/expedities/visual/resultaten');
  // The failure is a notice with its retry inside, not a bare line of text.
  const notice = page.locator('#el-resp-notice');
  await expect(notice).toHaveAttribute('data-tone', 'error');
  await expect(notice.getByRole('alert').or(notice)).toContainText('De reacties konden niet worden geladen.');
  await expect(notice.getByRole('button', {name:'Opnieuw proberen'})).toBeVisible();
});
