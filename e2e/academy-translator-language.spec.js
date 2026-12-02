const { test, expect } = require('./helpers/academy-service');
const Model = require('../static/js/elearning-model');

const headers = { Authorization: 'Bearer academy-preview-token' };

for (const { source, target } of [{ source: 'de', target: 'nl' }, { source: 'nl', target: 'de' }]) {
  test('a translator of a ' + source + ' course works on ' + target + ' and cannot pick the source language', async ({ academyPage: page, academyOrigin, request }) => {
    const draft = Model.createExpeditionPreset('blank', 'Taalcursus', source, { academy: true });
    draft.enabledLanguages = ['nl', 'de'];
    const created = await request.post(academyOrigin + '/api/elearning/expeditions', { headers, data: draft });
    expect(created.status()).toBe(201);
    const id = (await created.json()).expedition.id;
    await page.route('**/api/elearning/expeditions/' + id, async route => {
      const response = await route.fetch();
      const body = await response.json();
      body.expedition.role = 'translate';
      await route.fulfill({ response, json: body });
    });
    await page.goto(academyOrigin + '/expedities/' + id + '/bewerken');
    const picker = page.locator('#el-tr-target-host');
    await expect(picker).toContainText(target.toUpperCase());
    await picker.getByRole('button').or(picker.getByRole('combobox')).first().click();
    const options = page.getByRole('option');
    await expect(options).toHaveCount(1);
    await expect(options.first()).toContainText(target.toUpperCase());
  });
}
