const { test, expect } = require('@playwright/test');
const Model = require('../static/js/elearning-model.js');

async function openCourse(page, url, token) {
  const bodies = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/api/elearning/public/' + token + '/responses') bodies.push(request.postDataJSON());
  });
  await page.clock.install();
  await page.goto(url + '?lang=nl');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Op weg met pijn');
  await page.clock.pauseAt(Date.now() + 60_000);
  return bodies;
}

async function consentToShare(page) {
  await page.getByRole('button', { name: 'Start de xPEDitie' }).click();
  await page.getByRole('radio', { name: new RegExp(Model.ui('nl', 'consentShare')) }).check();
  await expect(page.getByText(Model.ui('nl', 'authorAccess'))).toBeVisible();
  await page.getByRole('button', { name: Model.ui('nl', 'next'), exact: true }).click();
}

async function hidePage(page) {
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
}

test('a new Lecture Processor sharing choice sends progress without measuring time', async ({page}) => {
  const token = 'synthetic-lecture-processor';
  const course = Model.createExpeditionPreset('showcase', 'Op weg met pijn', 'nl');
  course.shareOptions = {collectResponses:true, collectionVersion:'one'};
  const endpoint = '**/api/elearning/public/' + token;
  await page.route('https://**', route => route.abort());
  await page.route(endpoint, route => route.fulfill({json:{expedition:course}}));
  await page.route(endpoint + '/responses', route => route.fulfill({json:{saved:true}}));
  const bodies = await openCourse(page, '/elearning/p/' + token, token);
  await consentToShare(page);
  await page.clock.runFor(30_000);
  await page.getByRole('button', {name:Model.ui('nl','next'),exact:true}).click();
  await page.clock.runFor(1_000);
  await hidePage(page);
  await expect.poll(() => bodies.some(body => body.visitedStepIds?.length > 0)).toBe(true);
  expect(bodies.every(body => body.stepSeconds === undefined && body.activeTimeDisclosure === undefined)).toBe(true);
});
