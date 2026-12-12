const { test, expect } = require('./helpers/academy-service');
const Model = require('../static/js/elearning-model');

const AUTH = { Authorization: 'Bearer academy-preview-token' };

async function balanceCourse(request, origin) {
  const draft = Model.createExpeditionPreset('blank', 'Balans', 'nl');
  draft.enabledLanguages = ['nl', 'de'];
  draft.modules[0].steps[0].blocks = [Model.createBlock('balance_scale')];
  const created = await request.post(origin + '/api/elearning/expeditions', { headers: AUTH, data: draft });
  expect(created.status()).toBe(201);
  return (await created.json()).expedition.id;
}

for (const [studio, preview, words] of [
  ['nl', 'Deutsch (DE)', { load: 'Belastung', resource: 'Belastbarkeit', save: 'In Ihren Fotos sichern' }],
  ['de', 'Nederlands (NL)', { load: 'Belasting', resource: 'Belastbaarheid', save: 'Bewaar in je foto’s' }],
]) {
  test(`the editor previews the balance in ${preview} from the catalogue in a ${studio} Studio`, async ({ academyPage: page, academyOrigin, request, context }) => {
    await context.addCookies([{ name: 'xped-language', value: studio, url: academyOrigin }]);
    const id = await balanceCourse(request, academyOrigin);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(academyOrigin + '/expedities/' + id + '/bewerken?modus=voorbeeld');
    const container = page.locator('#el-preview-container');
    await expect(container).toBeVisible();
    await page.locator('#el-preview-lang-host button').first().click();
    await page.getByRole('option', { name: preview }).click();
    await expect(container).toHaveAttribute('lang', studio === 'nl' ? 'de' : 'nl');
    await container.getByRole('button', { name: /xPEDition starten|Start de xPEDitie/ }).click();
    await expect(container.getByRole('tab', { name: new RegExp('^' + words.load + '\\b') })).toBeVisible();
    await expect(container.getByRole('tab', { name: new RegExp('^' + words.resource + '\\b') })).toBeVisible();
    // The take-home card speaks the previewed language too.
    expect(await page.evaluate(lang => window.XpedSummaryCard.words(lang).save, studio === 'nl' ? 'de' : 'nl')).toBe(words.save);
  });
}
