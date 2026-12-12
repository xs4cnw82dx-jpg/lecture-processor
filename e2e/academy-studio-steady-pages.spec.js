const { test, expect } = require('./helpers/academy-service');

const AUTH = { Authorization: 'Bearer academy-preview-token' };
const OFFLINE = { nl: 'Geen verbinding. Controleer je internet en probeer het opnieuw.',
  de: 'Keine Verbindung. Bitte prüfen Sie Ihre Internetverbindung und versuchen Sie es erneut.' };

async function course(request, origin, title = 'Rug en werk') {
  const step = id => ({ id, title: { nl: id }, blocks: [] });
  const picture = { kind: 'xped', staticPath: '/static/images/xped/academy-library.webp' };
  const data = { title, defaultLanguage: 'nl', enabledLanguages: ['nl'], startPage: { title: { nl: title }, heroMedia: picture },
    modules: [{ id: 'station', title: { nl: 'Station' }, visibleToLearners: true, steps: [step('first'), step('second')] }] };
  const created = await request.post(origin + '/api/elearning/expeditions', { headers: AUTH, data });
  return (await created.json()).expedition.id;
}

async function language(page, origin, code) {
  await page.context().addCookies([{ name: 'xped-language', value: code, url: origin }]);
}

/* Every Academy request fails as it does without a network. */
async function offline(page) {
  await page.route(/\/api\/(academy|elearning)\//, route => route.request().url().includes('/preferences') ? route.continue() : route.abort('internetdisconnected'));
}

test('a dropped connection is explained in the page language on the library, course, results and team pages', async ({ academyPage: page, academyOrigin, request }) => {
  const id = await course(request, academyOrigin);
  await offline(page);
  for (const path of ['/expedities', '/expedities/' + id, '/expedities/' + id + '#delen', '/expedities/' + id + '/resultaten', '/team']) {
    await page.goto(academyOrigin + path);
    await expect(page.getByText(OFFLINE.nl).first()).toBeVisible();
    await expect(page.getByText(/Failed to fetch|Load failed|NetworkError/)).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Opnieuw proberen|Probeer opnieuw/ }).first()).toBeVisible();
  }
  await language(page, academyOrigin, 'de');
  await page.goto(academyOrigin + '/expedities/' + id + '/resultaten');
  await expect(page.getByText(OFFLINE.de)).toBeVisible();
});

// A course with a picture, as courses made from a template have: its hero has the same height before and after loading.
test('the results page keeps its tabs and filters in place while it loads, and offers the version history', async ({ academyPage: page, academyOrigin, request }) => {
  const id = await course(request, academyOrigin);
  let release;
  const held = new Promise(resolve => { release = resolve; });
  await page.route(/\/responses(\?|$)/, async route => { await held; await route.continue(); });
  await page.goto(academyOrigin + '/expedities/' + id + '/resultaten');
  await expect(page.locator('#el-response-actions')).toBeVisible();
  const places = () => page.evaluate(() => ['#academy-report-tabs', '.ac-filter-bar', '#ac-report-tabs']
    .map(selector => Math.round(document.querySelector(selector).getBoundingClientRect().top)));
  const before = await places();
  release();
  await expect(page.locator('#el-response-report')).toBeVisible();
  await expect(page.locator('#academy-report-actions')).toBeVisible();
  expect(await places()).toEqual(before);
  expect(await page.evaluate(() => scrollY)).toBe(0);
  const versions = page.locator('#academy-report-tabs').getByRole('link', { name: 'Versiegeschiedenis' });
  await expect(versions).toBeVisible();
  await expect(versions).toHaveAttribute('href', '/expedities/' + id + '#versies');
});

test('results of a course that is gone say so and lead back to the library', async ({ academyPage: page, academyOrigin }) => {
  await page.goto(academyOrigin + '/expedities/exp_doesnotexist1/resultaten');
  const notice = page.locator('#el-resp-notice');
  await expect(notice).toContainText('Deze expeditie bestaat niet meer, of de link klopt niet.');
  await expect(notice.getByRole('link', { name: 'Naar expedities' })).toHaveAttribute('href', '/expedities');
  await expect(notice.getByRole('button', { name: 'Opnieuw proberen' })).toBeHidden();
  for (const part of ['#el-response-actions', '#ac-report-tabs', '#academy-report-tabs', '#academy-report-actions']) await expect(page.locator(part)).toBeHidden();
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('the German period filter shows its whole value and step details stack each label above its value', async ({ academyPage: page, academyOrigin }) => {
    const loc = value => ({ nl: value, en: value, de: value });
    const time = { median: 44, p25: 41, p75: 48, count: 6 };
    const block = { id: 'q', type: 'mcq', settings: {}, data: { question: loc('Wat klopt?'), graded: true,
      options: [{ id: 'a', label: loc('Dit'), isCorrect: true }, { id: 'b', label: loc('Dat') }] } };
    const data = { expedition: { id: 'phone', title: 'Kurs', defaultLanguage: 'nl', modules: [{ id: 'm', title: loc('Station'), steps: [{ id: 's', title: loc('Schritt'), blocks: [block] }] }] },
      cohorts: [], pilotFeedback: [], stepComments: [], summary: { totalSessions: 6, completedSessions: 6, completionRate: 100, timedSessions: 6, activeSeconds: time },
      stations: [{ moduleId: 'm', moduleTitle: loc('Station'), reached: 6, time }],
      funnel: [{ moduleId: 'm', moduleTitle: loc('Station'), stepId: 's', stepTitle: loc('Schritt'), reached: 6, continued: 6, previousReached: 6, lostFromPrevious: 0, time }],
      weekly: [], blockStats: { q: { type: 'mcq', count: 6, counts: { a: 3, b: 3 }, correctAnswers: 3, gradedAnswers: 6 } } };
    await page.route('**/api/elearning/expeditions/phone/responses*', route => route.fulfill({ json: data }));
    await language(page, academyOrigin, 'de');
    await page.goto(academyOrigin + '/expedities/phone/resultaten');
    const period = page.locator('#el-resp-period-value');
    await expect(period).toHaveText('Gesamter Zeitraum');
    expect(await period.evaluate(value => value.scrollWidth <= value.clientWidth)).toBe(true);
    await page.getByRole('tab', { name: 'Fragen' }).click();
    await page.getByRole('button', { name: 'Schritt ansehen' }).first().click();
    const pairs = await page.locator('#academy-step-details dl').evaluate(list => [...list.querySelectorAll('dt')]
      .map(term => [term.getBoundingClientRect(), term.nextElementSibling.getBoundingClientRect()]).map(([label, value]) => value.top >= label.bottom - 1 && label.width > 200));
    expect(pairs.length).toBeGreaterThan(2);
    expect(pairs.every(Boolean)).toBe(true);
  });

  test('library menus open where every choice can be tapped, and the folder menu shares its row', async ({ academyPage: page, academyOrigin, request }) => {
    for (const title of ['Eerste route', 'Tweede route', 'Derde route']) await course(request, academyOrigin, title);
    await page.goto(academyOrigin + '/expedities');
    const select = page.locator('#academy-folder-bar .app-select');
    const folderMenu = page.locator('#academy-folder-menu');
    await expect(folderMenu).toBeVisible();
    const [selectBox, menuBox] = [await select.boundingBox(), await folderMenu.boundingBox()];
    expect(Math.abs(selectBox.y - menuBox.y)).toBeLessThan(2);

    await page.locator('[data-expedition-row] .el-exp-card-actions [aria-haspopup="menu"]').first().click();
    const sheet = page.locator('.el-dd-menu.is-sheet');
    await expect(sheet).toBeVisible();
    const covered = await sheet.evaluate(menu => [...menu.querySelectorAll('[role=menuitem]')].filter(item => {
      const box = item.getBoundingClientRect();
      const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      return !top || !item.contains(top);
    }).map(item => item.textContent.trim()));
    expect(covered).toEqual([]);
    await page.keyboard.press('Escape');

    // A status chip near the bottom of the screen opens its menu upwards.
    const chip = page.locator('.ac-course-state.is-interactive').last();
    await chip.evaluate(element => window.scrollBy(0, element.getBoundingClientRect().bottom - innerHeight + 20));
    await chip.click();
    const menu = page.locator('.ac-status-menu:not([hidden])');
    await expect(menu).toHaveClass(/is-up/);
    const box = await menu.boundingBox();
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(844);
  });
});

test('a library search without results is an empty state with the way back', async ({ academyPage: page, academyOrigin, request }) => {
  await course(request, academyOrigin, 'Eerste route');
  await course(request, academyOrigin, 'Tweede route');
  await page.goto(academyOrigin + '/expedities');
  await page.getByRole('searchbox').fill('zzzz');
  const empty = page.locator('#el-dash-grid > .ac-empty');
  await expect(empty.locator('.ac-empty-title')).toHaveText('Geen expedities gevonden');
  await expect(empty.locator('.ac-empty-text')).toHaveText('Geen titel bevat ‘zzzz’. Probeer een ander woord of wis je zoekopdracht.');
  // The count line is not shown twice; screen readers still hear it.
  await expect(page.locator('#el-dash-status')).toHaveText('Geen expedities gevonden');
  expect(await page.locator('#el-dash-status').evaluate(status => status.getBoundingClientRect().width)).toBeLessThanOrEqual(1);
  await empty.getByRole('button', { name: 'Zoekopdracht wissen' }).click();
  await expect(page.getByRole('searchbox')).toBeFocused();
  await expect(page.locator('[data-expedition-row]').first()).toBeVisible();
});

test('the results index never scrolls the page sideways between a phone and a wide screen', async ({ academyPage: page, academyOrigin, request }) => {
  await course(request, academyOrigin, 'Een expeditie met een lange titel over werk en herstel');
  await language(page, academyOrigin, 'de');
  for (const width of [768, 900, 1024, 1250]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(academyOrigin + '/resultaten');
    await expect(page.locator('.ac-index-table')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    // Every figure of a course is on screen, not behind a scrollbar.
    expect(await page.locator('.ac-index-table-wrap').evaluate(wrap => wrap.scrollWidth <= wrap.clientWidth + 1)).toBe(true);
  }
});
