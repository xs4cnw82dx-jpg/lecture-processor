const { test, expect } = require('./helpers/academy-service');

for (const language of ['nl', 'de']) {
  test('drawing empty states explain the current folder and recover from search in ' + language, async ({ academyPage: page, academyOrigin, request }, info) => {
    const headers = { Authorization: 'Bearer academy-preview-token' };
    const name = 'Audit ' + language;
    await request.post(academyOrigin + '/api/academy/drawing-folders', { headers, data: { name } });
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
