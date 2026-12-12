const { test, expect } = require('./helpers/academy-service');
const Model = require('../static/js/elearning-model.js');

const AUTH = { Authorization: 'Bearer academy-preview-token' };

async function sharedCourse(request, origin, title = 'Opslaan zonder verlies') {
  const step = id => ({ id, title: { nl: id }, blocks: [] });
  const course = { title, defaultLanguage: 'nl', enabledLanguages: ['nl'], startPage: { title: { nl: title } },
    modules: [{ id: 'station', title: { nl: 'Station' }, visibleToLearners: true, steps: [step('first'), step('second')] }] };
  const { expedition } = await (await request.post(origin + '/api/elearning/expeditions', { headers: AUTH, data: course })).json();
  const shared = await request.post(origin + '/api/elearning/expeditions/' + expedition.id + '/sharing', {
    headers: AUTH, data: { action: 'update_public', enabled: true, collectResponses: true } });
  return { id: expedition.id, token: (await shared.json()).share.token };
}

test('a learner save that is turned away is sent again after Retry-After and when the browser is back online', async ({ academyPage: page, academyOrigin, request }) => {
  const { token } = await sharedCourse(request, academyOrigin);
  const sent = [];
  let refuse = 2;
  await page.route('**/api/elearning/public/' + token + '/responses', async route => {
    sent.push({ at: Date.now(), body: route.request().postDataJSON() });
    if (refuse > 0) {
      refuse -= 1;
      return route.fulfill({ status: 429, headers: { 'Retry-After': '1' }, json: { error: 'Too many requests' } });
    }
    return route.continue();
  });
  await page.goto(academyOrigin + '/start/' + token + '?lang=nl');
  await page.getByRole('button', { name: 'Start de xPEDitie' }).click();
  await page.getByRole('radio', { name: new RegExp(Model.ui('nl', 'consentShare')) }).check();
  await page.getByRole('button', { name: Model.ui('nl', 'next'), exact: true }).click();
  // The first send is refused; the second follows after Retry-After and is refused again; the third succeeds.
  await expect.poll(() => sent.length, { timeout: 15_000 }).toBeGreaterThanOrEqual(3);
  expect(sent[1].at - sent[0].at).toBeGreaterThanOrEqual(900);
  expect(sent[2].body.visitedStepIds).toContain('first');

  // Offline: the failed save waits for the connection, then goes out at once.
  await page.unroute('**/api/elearning/public/' + token + '/responses');
  let offline = true;
  const later = [];
  await page.route('**/api/elearning/public/' + token + '/responses', route => {
    later.push(route.request().postDataJSON());
    return offline ? route.abort('internetdisconnected') : route.continue();
  });
  await page.getByRole('button', { name: Model.ui('nl', 'next'), exact: true }).click();
  await expect.poll(() => later.length).toBeGreaterThanOrEqual(1);
  offline = false;
  const before = later.length;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect.poll(() => later.length).toBeGreaterThan(before);
  expect(later.at(-1).visitedStepIds).toEqual(expect.arrayContaining(['first', 'second']));
});

test('a learner step shows the station under its title, not as a line above it', async ({ academyPage: page, academyOrigin, request }) => {
  const { token } = await sharedCourse(request, academyOrigin, 'Titels zonder bovenregel');
  await page.goto(academyOrigin + '/start/' + token + '?lang=nl');
  await page.getByRole('button', { name: 'Start de xPEDitie' }).click();
  await page.getByRole('radio', { name: new RegExp(Model.ui('nl', 'consentPrivate')) }).check();
  await page.getByRole('button', { name: Model.ui('nl', 'next'), exact: true }).click();
  const title = page.locator('.xped-step-title');
  const station = page.locator('.xped-step-crumb');
  await expect(title).toHaveText('first');
  const [titleBox, stationBox] = [await title.boundingBox(), await station.boundingBox()];
  expect(stationBox.y).toBeGreaterThan(titleBox.y + titleBox.height - 1);
  // The brand button's name starts with what it shows.
  await expect(page.locator('#el-player-home-btn')).toHaveAccessibleName(/^Academy\b/);
  await expect(page.locator('#el-comfort-trigger')).toHaveAccessibleName(/^Aa\b/);
});

test('a German report names steps "Schritt" and keeps its sentences whole', async ({ academyPage: page, academyOrigin, request }) => {
  const { id, token } = await sharedCourse(request, academyOrigin, 'Bericht auf Deutsch');
  const course = await (await request.get(academyOrigin + '/api/elearning/expeditions/' + id, { headers: AUTH })).json();
  course.expedition.modules[0].steps[1].blocks = [{ id: 'quiz', type: 'mcq', data: { question: { nl: '' }, options: [
    { id: 'a', label: { nl: 'A' }, isCorrect: true }, { id: 'b', label: { nl: 'B' } }] }, settings: { allowMultiple: true } }];
  await page.route('**/api/elearning/expeditions/' + id + '/responses*', async route => {
    const response = await route.fetch();
    const data = await response.json();
    data.expedition = course.expedition;
    data.blockStats = { quiz: { count: 1, counts: { a: 1 } } };
    return route.fulfill({ response, json: data });
  });
  await page.context().addCookies([{ name: 'xped-language', value: 'de', url: academyOrigin }]);
  await page.goto(academyOrigin + '/expedities/' + id + '/resultaten?tab=questions');
  const card = page.locator('#el-resp-blocks [data-block="quiz"]');
  await expect(card).toContainText('Station 1 · Schritt 2');
  await expect(card).not.toContainText('Querrichtung');
  await expect(card).toContainText('Anteil von 1 Person.');
  expect(token).toBeTruthy();
});

test('removing a filter chip also clears the Academy select that showed it', async ({ academyPage: page, academyOrigin, request }) => {
  const { id } = await sharedCourse(request, academyOrigin, 'Filters terugzetten');
  await page.goto(academyOrigin + '/expedities/' + id + '/resultaten?language=de&kind=live');
  const chips = page.locator('#academy-filter-chips');
  await expect(page.locator('#el-resp-lang-button')).toContainText('Deutsch');
  await chips.getByRole('button', { name: /DE/ }).click();
  await expect(page.locator('#el-resp-lang-button')).toContainText('Alle talen');
  await expect(page.locator('#academy-report-kind-button')).toContainText('Bijeenkomsten');
  await chips.getByRole('button', { name: /Bijeenkomsten/ }).click();
  await expect(page.locator('#academy-report-kind-button')).toContainText('Alle soorten');
});

test('comparing groups loads each column once and explains when there is nothing to compare', async ({ academyPage: page, academyOrigin, request }) => {
  const { id } = await sharedCourse(request, academyOrigin, 'Vergelijken zonder groepen');
  const asked = [];
  page.on('request', item => { if (item.url().includes('/' + id + '/responses?')) asked.push(new URL(item.url()).search); });
  await page.goto(academyOrigin + '/expedities/' + id + '/resultaten?tab=compare');
  const compare = page.locator('#ac-report-compare');
  await expect(compare.locator('.ac-empty')).toContainText('Maak groepen aan om te vergelijken');
  await expect(compare.getByRole('button', { name: 'Groepen beheren' })).toBeVisible();
  // Switching to months needs one request per month column, and ticking one more month asks only for that month.
  await compare.locator('#ac-compare-by-button').click();
  await page.getByRole('option', { name: 'Maanden', exact: true }).click();
  await expect(compare.locator('.ac-compare-results')).not.toContainText('De resultaten worden bijgewerkt');
  const before = asked.length;
  await compare.locator('.ac-compare-picks input').nth(2).check();
  await expect.poll(() => asked.length).toBe(before + 1);
  await compare.locator('.ac-compare-picks input').nth(2).uncheck();
  await compare.locator('.ac-compare-picks input').nth(2).check();
  // The columns are drawn once every month has its numbers, so any question for them has been sent.
  await expect(compare.locator('.ac-compare-results')).not.toContainText('De resultaten worden bijgewerkt');
  expect(asked.length).toBe(before + 1);
  await expect(page).toHaveURL(/compare=month/);
});

test('the help page has contents, every topic and highlighted button names', async ({ academyPage: page, academyOrigin }) => {
  await page.goto(academyOrigin + '/hulp');
  await expect(page.getByRole('navigation', { name: 'Onderwerpen' }).getByRole('link')).toHaveCount(9);
  await expect(page.locator('#presenteren')).toContainText('Presenteren');
  await expect(page.locator('#resultaten .ac-ui-name').first()).toHaveText('Resultaten');
});

test('a course that no longer exists says so once and offers the way back', async ({ academyPage: page, academyOrigin }) => {
  await page.goto(academyOrigin + '/expedities/bestaat-niet');
  const notice = page.locator('#xc-state-notice');
  await expect(notice).toContainText('Deze expeditie bestaat niet meer');
  await expect(notice.getByRole('link', { name: 'Naar expedities' })).toHaveAttribute('href', '/expedities');
  await expect(page.locator('#xc-retry')).toBeHidden();
});

test('an unticked confirmation box gets a Dutch message after its label', async ({ academyPage: page, academyOrigin }) => {
  await page.goto(academyOrigin + '/instellingen');
  await page.getByRole('button', { name: 'Account verwijderen' }).click();
  const box = page.locator('#acct-consent');
  await page.getByRole('button', { name: 'Account definitief verwijderen' }).click();
  const message = page.locator('.app-validation-error');
  await expect(message).toHaveText('Vink dit vakje aan om verder te gaan.');
  await expect(box).toHaveAttribute('aria-invalid', 'true');
  // The message follows the whole label, so the box and its text stay on one line.
  expect(await message.evaluate(node => node.previousElementSibling?.tagName)).toBe('LABEL');
  await box.check();
  await expect(message).toHaveCount(0);
});
