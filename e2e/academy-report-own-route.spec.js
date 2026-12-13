const { test, expect } = require('./helpers/academy-service');

const AUTH = { Authorization: 'Bearer academy-preview-token' };
const loc = value => ({ nl: value });

/* One course followed alone by two learners and in a live meeting by three phones. */
async function mixedCourse(request, origin, extraStarts = 0) {
  const steps = [1, 2, 3].map(n => ({ id: 's' + n, title: loc('Stap ' + n), blocks: [
    { id: 'q' + n, type: 'myth_fact', data: { statement: loc('Pijn is schade.'), correctAnswer: 'myth' } }] }));
  const created = await request.post(origin + '/api/elearning/expeditions', { headers: AUTH, data: {
    title: 'Gemengde route', defaultLanguage: 'nl', modules: [{ id: 'mod_a', title: loc('Station'), domain: 'bio', steps }] } });
  const { expedition } = await created.json();
  const api = origin + '/api/elearning/expeditions/' + expedition.id;
  const { share } = await (await request.post(api + '/sharing', { headers: AUTH,
    data: { action: 'update_public', enabled: true, collectResponses: true } })).json();
  const learner = origin + '/api/elearning/public/' + share.token;
  const { collectionVersion: version } = (await (await request.get(learner)).json()).expedition.shareOptions;
  // One learner finishes; the other stops after the first step.
  for (const [sessionId, visitedStepIds, completed] of [['lrn_alone_finish', ['s1', 's2', 's3'], true], ['lrn_alone_stops', ['s1'], false]]) {
    const saved = await request.post(learner + '/responses', { data: { sessionId, visitedStepIds, completed, consent: true, collectionVersion: version } });
    expect(saved.ok()).toBe(true);
  }
  for (let index = 0; index < extraStarts; index++) {
    const saved = await request.post(learner + '/responses', { data: {
      sessionId: 'lrn_extra_start_' + index, visitedStepIds: ['s1'], consent: true, collectionVersion: version,
    } });
    expect(saved.ok()).toBe(true);
  }
  const { session } = await (await request.post(api + '/live-sessions', { headers: AUTH, data: { forceNew: true } })).json();
  const live = origin + '/api/elearning/public/live/' + session.code;
  for (const slide of [1, 2, 3]) {
    await request.patch(origin + '/api/elearning/live-sessions/' + session.code, { headers: AUTH, data: { currentSlideIndex: slide } });
    const { collectionVersion } = await (await request.get(live + '?sid=lrn_live_phone0')).json();
    for (const phone of [0, 1, 2]) {
      const sent = await request.post(live + '/answer', { data: {
        sessionId: 'lrn_live_phone' + phone, blockId: 'q' + slide, value: 'myth', consent: true, collectionVersion } });
      expect((await sent.json()).stored).toBe(true);
    }
  }
  return expedition;
}

for (const [language, help] of [
  ['nl', 'Afgeronde sessies als aandeel van de zelfstandig gestarte sessies.'],
  ['de', 'Anteil der abgeschlossenen Sitzungen an allen im eigenen Tempo gestarteten Sitzungen.'],
]) {
  test('weekly completion and its definition agree with independent participation in ' + language, async ({ academyPage: page, academyOrigin, request }) => {
    const course = await mixedCourse(request, academyOrigin);
    await page.context().addCookies([{ name: 'xped-language', value: language, url: academyOrigin }]);
    if (language === 'de') await page.setViewportSize({ width: 360, height: 800 });
    const url = academyOrigin + '/expedities/' + course.id + '/resultaten';
    await page.goto(url);
    const completion = page.locator('#el-resp-kpis .el-split-figure').filter({ has: page.locator('.ac-tile-of') });
    await completion.getByRole('button').click();
    await expect.soft(completion).toContainText(help);
    const bars = page.locator('#el-resp-trend .el-chart-row');
    await expect(bars.first()).toContainText('5');
    await expect(bars.last()).toContainText(language === 'nl' ? '1 van 2' : '1 von 2');
    await expect.soft(bars.last()).toContainText(/50\s*%/);
    await expect.soft(bars.last().locator('progress')).toHaveJSProperty('position', 0.5);
    await page.goto(url + '?kind=live');
    await expect(bars.first()).toContainText('3');
    await expect(page.locator('#el-resp-trend')).not.toContainText('%');
  });
}

test('one completion out of sixteen is rounded identically in both figures', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await mixedCourse(request, academyOrigin, 14);
  await page.goto(academyOrigin + '/expedities/' + course.id + '/resultaten');
  const completion = page.locator('#el-resp-kpis .el-split-figure').filter({ has: page.locator('.ac-tile-of') });
  const week = page.locator('#el-resp-trend .el-chart-row').last();
  await expect(completion).toContainText(/6,2\s*%/);
  await expect(week).toContainText('1 van 16');
  await expect(week).toContainText(/6,2\s*%/);
});

test('people in a live meeting reach the steps but never count as stopping there', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await mixedCourse(request, academyOrigin);
  await page.goto(academyOrigin + '/expedities/' + course.id + '/resultaten');
  await page.getByRole('tab', { name: 'Verloop' }).click();
  const stations = page.locator('#academy-station-report');
  await stations.getByRole('button', { name: 'Station', exact: true }).click();
  // Columns: name, reached, continued, stopped.
  const figures = async name => (await stations.getByRole('row').filter({ has: page.getByRole('button', { name, exact: true }) })
    .getByRole('cell').allTextContents()).slice(1, 4);
  expect(await figures('Stap 1')).toEqual(['5', '1', '1']);
  expect(await figures('Stap 2')).toEqual(['4', '1', '0']);
  expect(await figures('Stap 3')).toEqual(['4', '1', '0']);
  await stations.getByRole('button', { name: 'Stap 1', exact: true }).click();
  const details = page.getByRole('dialog');
  await expect(details.locator('dt', { hasText: 'Verder gegaan' }).locator('+ dd')).toHaveText('1 / 2');
});

test('a course whose removal has started shows that in the trash instead of a restore button', async ({ academyPage: page, academyOrigin }) => {
  const trash = [
    { id: 'kept', title: 'Nog terug te zetten', stepCount: 3, trashedAt: 1, daysLeft: 12, erasing: false },
    { id: 'going', title: 'Wordt gewist', stepCount: 2, trashedAt: 1, daysLeft: 0, erasing: true },
  ];
  await page.route('**/api/elearning/expeditions', route => route.fulfill({ json: { expeditions: [], canCreate: true, folders: [], trash } }));
  await page.goto(academyOrigin + '/expedities');
  await page.locator('#ac-trash summary').click();
  const item = title => page.locator('#ac-trash-list tbody tr').filter({ hasText: title });
  await expect(item('Nog terug te zetten').getByRole('button', { name: 'Terugzetten · Nog terug te zetten' })).toBeVisible();
  await expect(item('Wordt gewist')).toContainText('Wordt verwijderd');
  await expect(item('Wordt gewist').getByRole('button', { name: /^Terugzetten/ })).toHaveCount(0);
});
