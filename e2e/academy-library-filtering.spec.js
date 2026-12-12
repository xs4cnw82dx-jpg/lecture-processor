const { test, expect, prepareAcademyPage } = require('./helpers/academy-preview');

const course = (id, title, extra = {}) => ({ id, title, role: 'owner', moduleCount: 1, stepCount: 2,
  defaultLanguage: 'nl', enabledLanguages: ['nl'], languageCoverage: {}, updatedAt: 1780000000, ...extra });

test.beforeEach(async ({ page, academyOrigin }) => {
  await prepareAcademyPage(page, academyOrigin);
  const expeditions = [course('a', 'Gedeelde les', { shareEnabled: true, collectResponses: true }),
    course('b', 'Andere les'), course('c', 'Dubbel programma', { archived: true, deliveryMode: 'hybrid' })];
  const trash = [{ id: 'old', title: 'Eerste archiefstuk', stepCount: 1, daysLeft: 21 },
    { id: 'recent', title: 'Tweede archiefstuk', stepCount: 2, daysLeft: 28 }];
  await page.route('**/api/elearning/expeditions', route => route.fulfill({ json: { expeditions, trash, canCreate: true, folders: [] } }));
});

test('archived hybrid courses appear under either component type', async ({ page, academyOrigin }) => {
  await page.goto(academyOrigin + '/expedities?toon=archief');
  for (const kind of ['elearning', 'presentation', 'hybrid']) {
    await page.locator('#ac-library-kind').selectOption(kind, { force: true });
    await expect(page.getByRole('link', { name: 'Dubbel programma' })).toBeVisible();
  }
});

test('trash search filters and counts its own list, then clears without leaving the trash', async ({ page, academyOrigin }) => {
  await page.goto(academyOrigin + '/expedities?toon=prullenbak');
  const search = page.locator('#el-dash-search');
  const trash = page.locator('#ac-trash');
  await expect(trash.locator('tbody tr')).toHaveCount(2);
  await search.fill('Tweede');
  await expect(trash.locator('tbody tr')).toHaveCount(1);
  await expect(trash.locator('tbody')).toHaveText(/Tweede archiefstuk/);
  await expect(trash).toContainText('1 van 2');
  await search.fill('onbekend');
  await expect(trash.locator('tbody tr')).toHaveCount(0);
  await expect(trash).toContainText('onbekend');
  await trash.getByRole('button', { name: 'Zoekopdracht wissen' }).click();
  await expect(search).toHaveValue('');
  await expect(search).toBeFocused();
  await expect(trash.locator('tbody tr')).toHaveCount(2);
});

test('the expanded trash below active courses filters on the same search', async ({ page, academyOrigin }) => {
  await page.goto(academyOrigin + '/expedities');
  const search = page.locator('#el-dash-search');
  const trash = page.locator('#ac-trash');
  await search.fill('Tweede');
  await trash.locator('summary').click();
  await expect(trash.locator('tbody tr')).toHaveCount(1, { timeout: 3000 });
  await expect(trash.locator('summary')).toContainText('Prullenbak (1 van 2)');
  await expect(trash.locator('tbody')).toHaveText(/Tweede archiefstuk/);
  await page.locator('#el-dash-grid > .ac-empty').getByRole('button', { name: 'Zoekopdracht wissen' }).click();
  await expect(search).toHaveValue('');
  await expect(search).toBeFocused();
  await expect(trash.locator('summary')).toContainText('Prullenbak (2)', { timeout: 2000 });
  await expect(trash.locator('tbody tr')).toHaveCount(2);
  await expect(page.getByRole('link', { name: 'Gedeelde les' })).toBeVisible();
  await search.fill('onbekend');
  await expect(trash.locator('tbody tr')).toHaveCount(0);
  await expect(trash.locator('summary')).toContainText('Prullenbak (0 van 2)');
  await trash.getByRole('button', { name: 'Zoekopdracht wissen' }).click();
  await expect(search).toHaveValue('');
  await expect(search).toBeFocused();
  await expect(trash.locator('tbody tr')).toHaveCount(2);
});

for (const language of ['nl', 'de']) {
  test('phone library controls and roles have room in ' + language, async ({ page, academyOrigin }, info) => {
    await page.context().addCookies([{ name: 'xped-language', value: language, url: academyOrigin }]);
    await page.setViewportSize({ width: 375, height: 812 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(academyOrigin + '/expedities');
    const row = page.locator('[data-expedition-row="a"]');
    await expect(row).toBeVisible();
    for (const width of [320, 375, 390, 1280]) {
      await page.setViewportSize({ width, height: 812 });
      const state = await row.locator('.ac-course-state').boundingBox();
      const role = await row.locator('[data-column="role"] span').boundingBox();
      expect(state.y + state.height <= role.y + 1 || state.x + state.width <= role.x + 1).toBe(true);
      const labels = await page.locator('#ac-library-filters .app-select-label').evaluateAll(nodes =>
        nodes.map(node => node.scrollWidth - node.clientWidth));
      expect(labels.length).toBe(2);
      expect(Math.max(...labels)).toBeLessThanOrEqual(1);
      if (width === 375 || width === 1280) {
        for (const theme of ['light', 'dark']) {
          await page.evaluate(value => window.Xped.i18n.setTheme(value), theme);
          await page.screenshot({ animations: 'disabled', path: info.outputPath('library-' + width + '-' + theme + '.png') });
        }
      }
    }
  });
}
