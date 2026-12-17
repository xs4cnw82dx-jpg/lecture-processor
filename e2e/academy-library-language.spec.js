const { test, expect } = require('./helpers/academy-service');

for (const language of ['nl', 'de']) {
  test('folder validation and settings export instructions match the interface in ' + language, async ({ academyPage: page, academyOrigin, request }) => {
    const nl = language === 'nl';
    const headers = { Authorization: 'Bearer academy-preview-token' };
    const { expedition } = await (await request.post(academyOrigin + '/api/elearning/expeditions', {
      headers, data: { title: 'Taalcontrole', enabledLanguages: ['nl', 'de'] },
    })).json();
    await page.context().addCookies([{ name: 'xped-language', value: language, url: academyOrigin }]);
    await page.goto(academyOrigin + '/expedities');
    await page.getByRole('button', { name: nl ? 'Mapacties' : 'Ordneraktionen' }).click();
    await page.getByRole('menuitem', { name: nl ? 'Nieuwe map' : 'Neuer Ordner' }).click();
    await page.locator('#academy-folder-name').fill('Account review');
    await page.locator('#academy-folder-confirm').click();
    await expect(page.locator('#academy-folder-error')).toHaveText(nl
      ? 'Kies een andere mapnaam. ‘Account review’ is gereserveerd.'
      : 'Wählen Sie einen anderen Ordnernamen. „Account review“ ist reserviert.');
    await page.goto(academyOrigin + '/instellingen');
    const menuName = nl ? 'Meer acties voor deze expeditie' : 'Weitere Aktionen für diese Expedition';
    const exportName = nl ? 'Inhoud exporteren' : 'Inhalt exportieren';
    const help = page.locator('#acct-controls section').filter({ has: page.locator('#acct-export') });
    await expect(help).toContainText(menuName);
    await expect(help).toContainText(exportName);
    await page.goto(academyOrigin + '/expedities/' + expedition.id + '/bewerken');
    await page.getByRole('button', { name: menuName }).click();
    await expect(page.getByRole('menuitem', { name: exportName })).toBeVisible();
  });
}
