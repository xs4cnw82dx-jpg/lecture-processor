const { test, expect, signIn } = require('./helpers/academy-service');

test('a theme picked in search updates both sets of appearance controls', async ({ academyPage: page, academyOrigin }) => {
  await page.goto(academyOrigin + '/instellingen');
  await page.locator('main [data-academy-theme=light]').click();
  await page.keyboard.press('Control+k');
  const dialog = page.getByRole('dialog', { name: 'Zoek een pagina' });
  await dialog.getByRole('combobox').fill('Donkere weergave');
  await dialog.getByText('Donkere weergave', { exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.locator('[data-academy-theme=dark][aria-pressed=true]')).toHaveCount(2);
  await expect(page.locator('[data-academy-theme=light][aria-pressed=true]')).toHaveCount(0);
});

test('a translator cannot start creating drawings or folders in the authors’ library', async ({ page, academyOrigin }) => {
  await signIn(page, academyOrigin, { uid: 'preview-translator', email: 'translator@example.test', token: 'academy-preview-translator' });
  await page.goto(academyOrigin + '/tekeningen');
  await expect(page.locator('#xd-status')).toContainText('Alleen auteurs');
  for (const id of ['#xd-new', '#xd-new-folder', '#xd-retry', '#xd-search']) await expect(page.locator(id)).toBeHidden();
});

for (const status of [503, 200]) {
  test('drawing actions recover after retrying an empty library response with status ' + status, async ({ academyPage: page, academyOrigin }) => {
    await page.route('**/api/academy/drawings?light=1', route => route.fulfill({ status, json: {} }), { times: 1 });
    await page.goto(academyOrigin + '/tekeningen');
    await expect(page.locator('#xd-retry')).toBeVisible();
    for (const id of ['#xd-new', '#xd-new-folder']) await expect(page.locator(id)).toBeDisabled();
    await page.locator('#xd-retry').click();
    await expect(page.locator('#xd-new-folder')).toBeEnabled();
    await page.locator('#xd-new').click();
    await expect(page.getByRole('dialog', { name: 'Nieuwe tekening' })).toBeVisible();
  });
}

test('search also changes the theme in the course editor without a Studio header', async ({ academyPage: page, academyOrigin, request }) => {
  const title = 'Voorbereiden';
  const created = await request.post(academyOrigin + '/api/elearning/expeditions', {
    headers: { Authorization: 'Bearer academy-preview-token' }, data: { title },
  });
  const { expedition } = await created.json();
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto(academyOrigin + '/expedities/' + expedition.id + '/bewerken');
  await expect(page.locator('#el-exp-title')).toHaveValue(title);
  await page.keyboard.press('Control+k');
  const dialog = page.getByRole('dialog', { name: 'Zoek een pagina' });
  await dialog.getByRole('combobox').fill('Donkere weergave');
  await dialog.getByText('Donkere weergave', { exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
});
