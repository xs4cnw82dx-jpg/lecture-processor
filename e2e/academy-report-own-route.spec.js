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
    if (language === 'de') {
      await page.setViewportSize({ width: 360, height: 800 });
      await page.emulateMedia({ colorScheme: 'dark' });
    }
    const url = academyOrigin + '/expedities/' + course.id + '/resultaten';
    await page.goto(url);
    const people = page.locator('#el-resp-kpis dt').first();
    await expect(people).toContainText(language === 'nl' ? 'Deelnemers' : 'Teilnehmende');
    expect(await people.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await expect(people.getByRole('button')).toHaveAccessibleName(language === 'nl' ? 'Uitleg bij Deelnemers' : 'Erklärung zu „Teilnehmende“');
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

for (const language of ['nl', 'de']) {
  test('word cloud mentions and participant counts stay distinct in ' + language, async ({ academyPage: page, academyOrigin, request }) => {
    const api = academyOrigin + '/api/elearning/expeditions';
    const steps = ['s1', 's2'].map(id => ({
      id, title: loc(id), blocks: [{ id: 'q' + id, type: 'wordcloud', data: { question: loc('Woord bij ' + id) } }],
    }));
    const { expedition } = await (await request.post(api, { headers: AUTH, data: {
      title: 'Woordwolken', defaultLanguage: 'nl', modules: [{ id: 'mod_a', title: loc('Station'), domain: 'bio', steps }],
    } })).json();
    const { share } = await (await request.post(api + '/' + expedition.id + '/sharing', { headers: AUTH,
      data: { action: 'update_public', enabled: true, collectResponses: true, groups: [{ name: 'Oost' }, { name: 'West' }] } })).json();
    const learner = academyOrigin + '/api/elearning/public/' + share.token;
    const { collectionVersion } = (await (await request.get(learner)).json()).expedition.shareOptions;
    // The first question has one participant repeating a word, the second has two people entering it once each.
    for (const [cohort, answers] of [
      ['oost', { qs1: ['Pijn', 'pijn', 'slaap'], qs2: ['pijn'] }],
      ['west', { qs2: ['Pijn'] }],
    ]) {
      const sent = await request.post(learner + '/responses', { data: {
        sessionId: 'lrn_cloud_' + cohort, cohort, consent: true, collectionVersion, visitedStepIds: ['s1', 's2'], answers,
      } });
      expect(sent.ok()).toBe(true);
    }
    await page.context().addCookies([{ name: 'xped-language', value: language, url: academyOrigin }]);
    await page.setViewportSize({ width: 360, height: 800 });
    await page.emulateMedia({ colorScheme: language === 'de' ? 'dark' : 'light' });
    await page.goto(academyOrigin + '/expedities/' + expedition.id + '/resultaten');
    await page.getByRole('tab', { name: language === 'nl' ? 'Vragen' : 'Fragen' }).click();
    const first = page.getByRole('article').filter({ hasText: 'Woord bij s1' });
    const second = page.getByRole('article').filter({ hasText: 'Woord bij s2' });
    await expect(first).toContainText(language === 'nl' ? '1 deelnemer' : '1 Person');
    await expect(second).toContainText(language === 'nl' ? '2 deelnemers' : '2 Personen');
    const repeated = language === 'nl' ? 'pijn (2 vermeldingen)' : 'pijn (2 Nennungen)';
    await expect(first).toContainText(repeated);
    const contrast = await first.locator('.xped-word-chip').first().evaluate(chip => {
      const luminance = colour => colour.match(/\d+/g).slice(0, 3).map(c => Number(c) / 255)
        .map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
        .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
      const style = getComputedStyle(chip);
      const [dark, light] = [luminance(style.color), luminance(style.backgroundColor)].sort((a, b) => a - b);
      return (light + 0.05) / (dark + 0.05);
    });
    expect(contrast).toBeGreaterThanOrEqual(4.5);
    await expect(second).toContainText(repeated);
    await expect(first).toContainText(language === 'nl' ? 'slaap (1 vermelding)' : 'slaap (1 Nennung)');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.getByRole('tab', { name: language === 'nl' ? 'Vergelijken' : 'Vergleichen' }).click();
    const comparison = page.locator('.ac-compare-card').filter({ hasText: 'Woord bij s1' });
    await expect(comparison).toContainText(repeated);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}
