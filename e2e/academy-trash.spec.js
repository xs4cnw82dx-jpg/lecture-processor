const { test, expect } = require('./helpers/academy-service');

test('the owner can delete from the course page and undo it in the library', async ({ academyPage: page, academyOrigin, request }) => {
  const headers = { Authorization: 'Bearer academy-preview-token' };
  const { expedition: starter } = await (await request.get(academyOrigin + '/api/academy/starters/wij-teams-live', { headers })).json();
  starter.title = 'Weg en weer terug';
  const { expedition } = await (await request.post(academyOrigin + '/api/elearning/expeditions', { headers, data: starter })).json();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(academyOrigin + '/expedities/' + expedition.id);
  await page.locator('.xc-trash-link').click();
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

test('an open erase dialog cannot erase a newly trashed version of the course', async ({ academyPage: page, academyOrigin, request }) => {
  const headers = { Authorization: 'Bearer academy-preview-token' };
  const title = 'Opnieuw in de prullenbak';
  const created = await request.post(academyOrigin + '/api/elearning/expeditions', { headers, data: { title } });
  expect(created.ok()).toBe(true);
  const { expedition } = await created.json();
  const trash = academyOrigin + '/api/academy/courses/' + expedition.id + '/trash';
  expect((await request.post(trash, { headers, data: {} })).ok()).toBe(true);
  await page.goto(academyOrigin + '/expedities?toon=prullenbak');
  await page.getByRole('button', { name: 'Definitief verwijderen · ' + title }).click();
  const dialog = page.getByRole('dialog', { name: 'Definitief verwijderen?' });
  await dialog.getByRole('checkbox').check();

  // The dialog stays open on this screen while the owner restores and re-trashes from another screen.
  expect((await request.delete(trash, { headers })).ok()).toBe(true);
  expect((await request.post(trash, { headers, data: {} })).ok()).toBe(true);
  await dialog.getByRole('button', { name: 'Definitief verwijderen', exact: true }).click();
  await expect(dialog.getByRole('alert')).toHaveText('De prullenbak is intussen gewijzigd. Open de prullenbak opnieuw en probeer het nog eens.');
  expect((await request.delete(trash, { headers })).ok()).toBe(true);
  expect((await request.get(academyOrigin + '/api/elearning/expeditions/' + expedition.id, { headers })).ok()).toBe(true);
});
