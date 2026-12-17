const { test, expect } = require('./helpers/academy-service');

const headers = { Authorization: 'Bearer academy-preview-token' };
const pulse = '<animate attributeName="r" values="1;5;1" dur="1s" repeatCount="indefinite"/>';
const svg = track => '<svg viewBox="0 0 20 20"><circle fill="#007ACC" cx="10" cy="10" r="5">' + track + '</circle></svg>';

test('the studio detects playable SVG tracks, including motion on the phone alone, and filters within a folder', async ({ academyPage: page, academyOrigin, request }, info) => {
  const api = academyOrigin + '/api/academy/';
  const folder = (await (await request.post(api + 'drawing-folders', { headers, data: { name: 'Beweging' } })).json()).folder.id;
  for (const [title, phone, animated] of [['Stip', '', false], ['Vergrotende stip', svg(pulse), true]]) {
    const saved = await request.post(api + 'drawings', { headers, data: { title, folder, svgMarkup: svg(''), svgMarkupMobile: phone } });
    expect((await saved.json()).drawing.isAnimated).toBe(animated);
  }
  await page.goto(academyOrigin + '/tekeningen');
  await page.locator('.xd-folder', { hasText: 'Beweging' }).click();
  await expect(page.locator('.xd-grid .xd-card')).toHaveCount(2);
  const samples = [pulse, '<animateTransform attributeName="transform" type="translate" values="0 0;12 1" dur="500ms"/>',
    '<animate attributeName="r" to="4" dur="2s"/>', '', pulse.replace('1s', '0s'), pulse.replace('1;5;1', '1;1;1'),
    '<animate attributeName="r" to="5" dur="2s"/>', pulse.replace('indefinite', '0'), pulse.replace('"r"', '"width"')];
  const valid = await page.evaluate(examples => examples.map(window.XpedDrawingColors.hasMotion), samples.map(svg));
  expect(valid).toEqual([true, true, true, false, false, false, false, false, false]);
  const kinds = page.getByRole('group', { name: 'Soort afbeelding' });
  await kinds.getByRole('button', { name: /Animaties/ }).click();
  await expect(page.locator('.xd-grid .xd-card')).toHaveCount(1);
  await expect(page.locator('.xd-grid .xd-card')).toContainText('Vergrotende stip');
  await expect(page.locator('.xd-grid .xd-card')).toContainText('Animatie');
  await expect(page.locator('.xd-card-art svg animate')).toHaveCount(1);
  await page.screenshot({ path: info.outputPath('motion.png'), animations: 'disabled' });
  await page.getByRole('button', { name: 'Nieuwe tekening of animatie' }).click();
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Animatie', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await kinds.getByRole('button', { name: /Tekeningen/ }).click();
  await expect(page.locator('.xd-grid .xd-card strong')).toHaveText('Stip');
  await page.locator('#xd-search').fill('vergrotende');
  await page.getByRole('button', { name: 'Alles tonen' }).click();
  await expect(page.locator('.xd-grid .xd-card strong')).toHaveText('Vergrotende stip');
  await expect(page.locator('.xd-card-art svg')).toBeVisible();
  await expect(page.locator('.xd-card-art svg animate')).toHaveCount(0);
});

for (const language of ['nl', 'de']) {
  const phone = language === 'de';
  test.describe(language + ' studio', () => {
    test.use(phone ? { viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true } :
      { viewport: { width: 1440, height: 960 } });
    test.beforeEach(async ({ academyPage: page, academyOrigin }) => {
      await page.context().addCookies([{ name: 'xped-language', value: language, url: academyOrigin }]);
      await page.emulateMedia({ colorScheme: phone ? 'dark' : 'light' });
    });

    test('folder colour and name can change together, cancel and persist across views', async ({ academyPage: page, academyOrigin }, info) => {
      await page.goto(academyOrigin + '/tekeningen');
      const label = phone ? 'Bilderfrage' : 'Plaatjesvraag';
      const folder = page.locator('.xd-folder', { hasText: label });
      const button = page.getByRole('button', { name: (phone ? 'Optionen für ' : 'Opties voor ') + label });
      const edit = phone ? 'Ordner bearbeiten' : 'Map bewerken';
      const dialog = page.getByRole('dialog', { name: edit });
      const save = dialog.getByRole('button', { name: phone ? 'Speichern' : 'Opslaan', exact: true });
      const code = dialog.getByLabel(phone ? 'Eigener Farbcode' : 'Eigen kleurcode');
      const name = dialog.getByLabel(phone ? 'Name des Ordners' : 'Naam van de map');
      if (phone) {
        await button.tap();
        await page.getByRole('menuitem', { name: edit }).tap();
      } else await folder.click({ button: 'right' });
      await name.fill('Annuleren');
      await dialog.getByRole('button', { name: phone ? 'Blau' : 'Blauw', exact: true }).click();
      await expect(code).toHaveValue('#007acc');
      await page.screenshot({ path: info.outputPath('picker.png'), animations: 'disabled' });
      await page.keyboard.press('Escape');
      await expect(folder).toBeVisible();
      await expect(folder.locator('svg path')).not.toHaveAttribute('fill', '#007acc');
      await folder.click();
      await page.locator('#xd-folder-rename').click();
      await expect(name).toHaveValue(label);
      await code.fill('invalid');
      await save.click();
      await expect(code).toHaveAttribute('aria-invalid', 'true');
      await code.fill('#BB46CF');
      await name.fill(label + ' Extra');
      await save.click();
      await expect(page.locator('#xd-shelf-title')).toHaveText(label + ' Extra');
      await page.reload();
      await folder.click();
      await expect(folder.locator('svg path')).toHaveAttribute('fill', '#bb46cf');
      await expect(page.locator('.xd-card-folder svg path').first()).toHaveAttribute('fill', '#bb46cf');
      await expect(page.locator('.xd-card-art svg').first()).toBeVisible();
      await page.screenshot({ path: info.outputPath('shelf.png'), animations: 'disabled' });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      // Restore the starter folder so other specs can run against the same server.
      await button.focus();
      await button.press('Enter');
      await page.getByRole('menuitem', { name: edit }).press('Enter');
      await name.fill(label);
      await dialog.getByRole('button', { name: 'Automatisch' }).click();
      await save.click();
      await expect(page.locator('#xd-shelf-title')).toHaveText(label);
    });

    test('all nine help topics open directly and page search still works by mouse and keyboard', async ({ academyPage: page, academyOrigin }, info) => {
      await page.goto(academyOrigin + '/tekeningen');
      const header = page.locator('.ac-bar');
      await header.getByRole('link', { name: phone ? 'Hilfe' : 'Hulp' }).click();
      const topics = page.getByRole('navigation', { name: phone ? 'Themen' : 'Onderwerpen' }).getByRole('link');
      await expect(topics).toHaveCount(9);
      await page.screenshot({ path: info.outputPath('help.png'), animations: 'disabled', fullPage: true });
      for (const link of await topics.all()) {
        const title = await link.textContent();
        await link.click();
        await expect(page.locator('.ac-help-topic:visible h2')).toHaveText(title);
        await expect(page.locator('.ac-help-topic:visible p').first()).toBeVisible();
        await page.getByRole('link', { name: phone ? 'Alle Themen' : 'Alle onderwerpen' }).click();
      }
      await page.goto(academyOrigin + '/hulp#tekeningen');
      await expect(page.locator('#tekeningen')).toBeVisible();
      await page.screenshot({ path: info.outputPath('topic.png'), animations: 'disabled' });
      const finder = page.getByRole('dialog', { name: phone ? 'Seite suchen' : 'Zoek een pagina' });
      await header.locator('#ac-search-trigger').click();
      await expect(finder.getByRole('combobox')).toBeFocused();
      await page.keyboard.press('Escape');
      await page.keyboard.press('Control+k');
      await expect(finder.getByRole('combobox')).toBeFocused();
      await finder.getByRole('combobox').fill(phone ? 'Zeichnungen' : 'Tekeningen');
      // Courses can legitimately have the same title as this page.
      await finder.getByRole('option', { name: phone ? 'Zeichnungen' : 'Tekeningen', exact: true })
        .and(finder.locator('a[href="/tekeningen"]')).click();
      await expect(page).toHaveURL(academyOrigin + '/tekeningen');
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    });
  });
}
