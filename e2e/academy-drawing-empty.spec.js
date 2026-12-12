const { test, expect } = require('./helpers/academy-service');

for (const language of ['nl', 'de']) {
  test('drawing empty states explain the current folder and recover from search in ' + language, async ({ academyPage: page, academyOrigin, request }, info) => {
    const headers = { Authorization: 'Bearer academy-preview-token' };
    const name = 'Audit ' + language;
    // The section of the interface's language opens first; the folder stands in that section.
    await request.post(academyOrigin + '/api/academy/drawing-folders', { headers, data: { name, language } });
    await page.context().addCookies([{ name: 'xped-language', value: language, url: academyOrigin }]);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(academyOrigin + '/tekeningen');
    await page.locator('.xd-folder', { hasText: name }).click();
    const empty = page.locator('#xd-empty');
    const search = page.locator('#xd-search');
    await expect(empty).toContainText(name);
    await empty.getByRole('button').click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await search.fill('xped-xyz');
    await expect(empty.getByRole('heading')).toHaveText(language === 'nl' ? 'Geen tekening gevonden' : 'Keine Zeichnung gefunden');
    await expect(empty).toContainText('xped-xyz');
    await expect(empty).toContainText(name);
    for (const width of [375, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      for (const theme of ['light', 'dark']) {
        await page.evaluate(value => document.documentElement.setAttribute('data-theme', value), theme);
        const bounds = await empty.boundingBox();
        expect(bounds.x).toBeGreaterThanOrEqual(0);
        expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
        await empty.screenshot({ animations: 'disabled', path: info.outputPath('drawing-search-' + width + '-' + theme + '.png') });
      }
    }
    await empty.getByRole('button').click();
    await expect(search).toHaveValue('');
    await expect(search).toBeFocused();
    await page.locator('.xd-folder[data-folder="-"]').click();
    await expect(empty).toContainText(language === 'nl' ? 'Geen verwijderde tekeningen' : 'Keine gelöschten Zeichnungen');
    await empty.getByRole('button').click();
    await expect(page.locator('.xd-folder[data-folder="*"]')).toHaveAttribute('aria-current', 'true');
    await expect(page.locator('.xd-card').first()).toBeVisible();
  });
}

test('a fresh visit offers to finish an interrupted folder removal', async ({ academyPage: page, academyOrigin, request }, info) => {
  const headers = { Authorization: 'Bearer academy-preview-token' };
  const { folder } = await (await request.post(academyOrigin + '/api/academy/drawing-folders', { headers, data: { name: 'Oude schetsen' } })).json();
  await page.route('**/api/academy/drawings?light=1', async route => {
    const response = await route.fetch();
    const library = await response.json();
    library.closingFolders = library.folders.filter(item => item.id === folder.id);
    library.folders = library.folders.filter(item => item.id !== folder.id);
    await route.fulfill({ response, json: library });
  });
  await page.goto(academyOrigin + '/tekeningen');
  const retry = page.getByRole('button', { name: 'Verwijderen van ‘Oude schetsen’ afronden' });
  await expect(retry).toBeVisible({ timeout: 5000 });
  await expect(page.locator('.xd-folder', { hasText: folder.name })).toHaveCount(0);
  for (const width of [375, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    for (const theme of ['light', 'dark']) {
      await page.evaluate(value => document.documentElement.setAttribute('data-theme', value), theme);
      const bounds = await retry.boundingBox();
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
      await page.locator('#xd-folder-recovery').screenshot({ animations: 'disabled', path: info.outputPath('folder-retry-' + width + '-' + theme + '.png') });
    }
  }
  await retry.click();
  await expect(retry).toHaveCount(0);
  const result = await (await request.get(academyOrigin + '/api/academy/drawings?light=1', { headers })).json();
  expect(result.folders.map(item => item.id)).not.toContain(folder.id);
});

test('filing the final loose drawing returns the author to all drawings', async ({ academyPage: page, academyOrigin, request }) => {
  const headers = { Authorization: 'Bearer academy-preview-token' };
  const folderName = 'Opgeborgen schetsen ' + Date.now();
  const addedFolder = await request.post(academyOrigin + '/api/academy/drawing-folders', { headers, data: { name: folderName } });
  expect(addedFolder.ok()).toBe(true);
  const { drawing } = await (await request.post(academyOrigin + '/api/academy/drawings', { headers, data: {
    title: 'Laatste losse schets', svgMarkup: '<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="20"/></svg>',
  } })).json();
  await page.route('**/api/academy/drawings?light=1', async route => {
    const response = await route.fetch();
    const library = await response.json();
    library.drawings = library.drawings.filter(item => item.folder || item.id === drawing.id);
    await route.fulfill({ response, json: library });
  });
  await page.goto(academyOrigin + '/tekeningen');
  await page.locator('.xd-folder[data-folder=""]').click();
  await page.locator('.xd-card-open', { hasText: drawing.title }).click();
  const editor = page.getByRole('dialog');
  await editor.locator('.app-select-button').click();
  await page.getByRole('option', { name: folderName, exact: true }).click();
  await editor.getByRole('button', { name: 'Opslaan', exact: true }).click();
  await expect(page.locator('.xd-folder[data-folder="*"]')).toHaveAttribute('aria-current', 'true', { timeout: 5000 });
  await expect(page.locator('.xd-card-open', { hasText: drawing.title })).toBeVisible();
});
