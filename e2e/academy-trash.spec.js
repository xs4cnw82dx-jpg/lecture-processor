const { test, expect } = require('./helpers/academy-service');

test('the owner can delete from the course page and undo it in the library', async ({ academyPage: page, academyOrigin, request }) => {
  const headers = { Authorization: 'Bearer academy-preview-token' };
  const { expedition: starter } = await (await request.get(academyOrigin + '/api/academy/starters/wij-teams-live', { headers })).json();
  starter.title = 'Weg en weer terug';
  const { expedition } = await (await request.post(academyOrigin + '/api/elearning/expeditions', { headers, data: starter })).json();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(academyOrigin + '/expedities/' + expedition.id);
  await page.getByRole('link', { name: 'Expeditie verwijderen…' }).click();
  await page.locator('#xc-instellingen').getByRole('button', { name: 'Naar prullenbak' }).click();
  const dialog = page.getByRole('dialog', { name: 'Naar de prullenbak?' });
  await expect(dialog).toContainText('Weg en weer terug');
  await dialog.getByRole('button', { name: 'Naar prullenbak' }).click();
  await expect(page).toHaveURL(academyOrigin + '/expedities');
  const row = page.locator('[data-expedition-row="' + expedition.id + '"]');
  await expect(page.locator('#ac-trash')).toBeVisible();
  await expect(row).toHaveCount(0);
  await page.getByRole('button', { name: 'Ongedaan maken' }).click();
  await expect(row).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
