const { test, expect } = require('./helpers/academy-service');

const headers = { Authorization: 'Bearer academy-preview-token' };
const folders = '/api/academy/folders';
const courses = '/api/elearning/expeditions';

for (const language of ['nl', 'de']) {
  const phone = language === 'de';
  test.describe('Folder actions in ' + language, () => {
    test.use({ hasTouch: phone, viewport: phone ? { width: 375, height: 667 } : { width: 1440, height: 900 } });
    test('a shortcut manages the named folder and removing it keeps its course', async ({ academyPage: page, academyOrigin, request }, info) => {
      const read = async url => (await request.get(academyOrigin + url, { headers })).json();
      const name = 'Praktijk ' + Date.now();
      const { id } = await (await request.post(academyOrigin + folders, { headers, data: { name } })).json();
      const { expedition } = await (await request.post(academyOrigin + courses, { headers, data: { title: name + ' · les' } })).json();
      await request.put(academyOrigin + '/api/academy/expeditions/' + expedition.id + '/folder', { headers, data: { folderId: id } });
      await request.put(academyOrigin + folders + '/pinned', { headers, data: { folders: [] } });
      await page.context().addCookies([{ name: 'xped-language', value: language, url: academyOrigin }]);
      await page.emulateMedia({ colorScheme: phone ? 'dark' : 'light', reducedMotion: phone ? 'reduce' : 'no-preference' });
      await page.goto(academyOrigin + '/expedities');
      const select = page.locator('#academy-folder-filter-button');
      const option = page.getByRole('option', { name, exact: true });
      const general = page.locator('#academy-folder-menu .el-dd-trigger');
      const pin = page.getByRole('menuitem', { name: phone ? 'Ordner anheften' : 'Map vastpinnen', exact: true });
      const shortcuts = page.locator('#academy-folder-pins');
      const unpin = shortcuts.getByRole('menuitem', { name: phone ? 'Ordner lösen' : 'Map losmaken' });
      const shortcut = page.getByRole('button', { name, exact: true });
      const more = page.getByRole('button', { name: (phone ? 'Optionen für Ordner ' : 'Opties voor map ') + name });
      const remove = shortcuts.getByRole('menuitem', { name: phone ? 'Ordner löschen' : 'Map verwijderen' });
      const activate = locator => phone ? locator.tap() : locator.click();
      await activate(select);
      if (phone) {
        await activate(option);
        await activate(general);
      } else {
        await option.click({ button: 'right' });
        await expect(page.locator('#academy-folder-filter')).toHaveValue('*');
      }
      await activate(pin);
      await expect(shortcut).toBeVisible();
      await expect(shortcut.locator('svg')).toBeVisible();
      if (phone) await more.tap();
      else await shortcut.press('Shift+F10');
      await expect(unpin).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(more).toBeFocused();
      if (phone) await more.tap();
      else await shortcut.click({ button: 'right' });
      await activate(unpin);
      await expect(shortcut).toHaveCount(0);
      if (!phone) {
        await select.click();
        await option.click();
      }
      await activate(general);
      await activate(pin);
      await activate(more);
      await expect(remove).toBeVisible();
      await expect(remove).toBeInViewport({ ratio: 1 });
      await page.screenshot({ path: info.outputPath('folder-menu-' + language + '.png'), animations: 'disabled' });
      await activate(remove);
      const dialog = page.getByRole('dialog');
      await expect(dialog).toContainText(name);
      await expect(dialog).toContainText(phone ? 'Ohne Ordner' : 'Zonder map');
      await expect(page.locator('#academy-folder-cancel')).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
      await expect(shortcut).toBeVisible();
      await activate(more);
      await activate(remove);
      await activate(page.locator('#academy-folder-confirm'));
      await expect(shortcut).toHaveCount(0);
      await expect(page.getByRole('link', { name: expedition.title, exact: true })).toBeVisible();
      const listing = await read(courses);
      expect(listing.folders.map(folder => folder.id)).not.toContain(id);
      expect(listing.expeditions.find(course => course.id === expedition.id).folderId || '').toBe('');
      const after = (await read(courses + '/' + expedition.id)).expedition;
      expect(after.modules).toEqual(expedition.modules);
      expect(after.share).toEqual(expedition.share);
      expect(after.revision).toBe(expedition.revision);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    });

    test('a drawing and its folder show the same tint before the folder name', async ({ academyPage: page, academyOrigin }, info) => {
      await page.context().addCookies([{ name: 'xped-language', value: language, url: academyOrigin }]);
      await page.emulateMedia({ colorScheme: phone ? 'dark' : 'light' });
      await page.goto(academyOrigin + '/tekeningen');
      const label = phone ? 'Bilderfrage' : 'Plaatjesvraag';
      const folder = page.locator('.xd-folder', { hasText: label });
      await (phone ? folder.tap() : folder.click());
      const card = page.locator('.xd-card', { hasText: label }).first();
      const icon = folder.locator('svg');
      await expect(icon).toBeVisible();
      const caption = card.locator('small', { hasText: label });
      await expect(caption.locator('svg')).toBeVisible();
      await expect(caption.locator('svg')).toHaveCSS('color', await icon.evaluate(node => getComputedStyle(node).color));
      for (const container of [folder, caption]) {
        expect(await container.evaluate(node => {
          const text = document.createRange();
          text.selectNodeContents(node.querySelector('.xd-folder-name') || node.lastChild);
          return node.querySelector('svg').getBoundingClientRect().right <= text.getBoundingClientRect().left;
        })).toBe(true);
      }
      await expect(card.locator('.xd-card-art svg')).toBeVisible();
      await page.screenshot({ path: info.outputPath('drawing-folders-' + language + '.png'), animations: 'disabled' });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    });
  });
}
