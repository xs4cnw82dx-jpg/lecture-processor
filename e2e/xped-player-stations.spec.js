const { test, expect } = require('@playwright/test');
const Model = require('../static/js/elearning-model.js');

const coursePath = '/elearning/p/synthetic-route';
const apiPath = '**/api/elearning/public/synthetic-route';

async function openCourse(page, course) {
  await page.route(apiPath, route => route.fulfill({ json: { expedition: course } }));
  await page.route(apiPath + '/responses', route => route.fulfill({ json: { ok: true } }));
  await page.goto(coursePath + '?lang=nl');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Op weg met pijn');
}

function station(title, stepTitles) {
  const base = Model.createExpeditionPreset('blank', title).modules[0];
  return {
    ...base, id: 'station-' + title, title: { nl: title, en: title, de: '' },
    steps: stepTitles.map(name => {
      const text = Model.createBlock('richtext');
      text.data.body = { nl: 'Uitleg bij ' + name, en: '', de: '' };
      return { ...Model.createStep(name, name), id: 'step-' + name, blocks: [text] };
    }),
  };
}

test('a station without steps is passed over in both directions', async ({ page }) => {
  const course = Model.createExpeditionPreset('blank', 'Op weg met pijn');
  course.enabledLanguages = ['nl'];
  course.modules = [station('Eerste halte', ['Begin', 'Midden']), station('Lege halte', []), station('Laatste halte', ['Slot'])];
  await openCourse(page, course);
  const title = page.locator('#el-player-main .xped-step-title');

  await page.getByRole('button', { name: /Lege halte/ }).click();
  await expect(title).toHaveText('Slot');
  await expect(page.getByRole('button', { name: 'Afronden', exact: true })).toBeVisible();

  // Going back from the first step after the empty station lands on the last step before it.
  await page.getByRole('button', { name: 'Vorige' }).click();
  await expect(title).toHaveText('Midden');

  await page.getByRole('button', { name: 'Volgende', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Station afgerond!' })).toBeVisible();
  await expect(page.getByText('Volgende: Laatste halte (~5 min)')).toBeVisible();
  await page.getByRole('button', { name: 'Door naar het volgende station' }).click();
  await expect(title).toHaveText('Slot');
});

test('the summary lists what someone put on both sides of the balance', async ({ page }) => {
  // Keep the score control in place while the sheet opens and scrolls into view.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const course = Model.createExpeditionPreset('blank', 'Op weg met pijn');
  course.enabledLanguages = ['nl'];
  course.modules[0].steps[0].blocks = [Model.createBlock('balance_scale')];
  await openCourse(page, course);
  await page.getByRole('button', { name: 'Start de xPEDitie' }).click();
  const score = async (name, value) => {
    await page.getByRole('button', { name: name + ', nog geen score' }).click();
    await page.locator('.xb-sheet.is-open').getByRole('radio', { name: String(value) }).check();
  };
  await score('Slecht slapen', 2);
  await score('Geldzaken', 4);
  await page.getByRole('tab', { name: /^Belastbaarheid/ }).click();
  await score('Sporten', 1);
  await page.getByRole('button', { name: 'Afronden', exact: true }).click();
  await expect(page.locator('.el-summary-balance-col')).toHaveText(['BelastingSlecht slapen, 2 van 5Geldzaken, 4 van 5', 'BelastbaarheidSporten, 1 van 5']);
});
