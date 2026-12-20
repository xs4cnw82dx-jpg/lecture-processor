const {test, expect} = require('./helpers/academy-service');

const headers = {Authorization: 'Bearer academy-preview-token', 'X-Elearning-Session': 'learner-review'};
const step = (id, name) => ({id, title: {nl: name, de: name}, blocks: []});
const station = (id, name, steps) => ({id, title: {nl: name, de: name}, steps});

async function publish(request, origin, modules, shareOptions = {}) {
  const created = await request.post(origin + '/api/elearning/expeditions', {headers, data: {
    title: 'Oefenroute', defaultLanguage: 'nl', enabledLanguages: ['nl', 'de'], modules,
  }});
  expect(created.status()).toBe(201);
  const {expedition} = await created.json();
  const api = origin + '/api/elearning/expeditions/' + expedition.id;
  const sharing = await request.post(api + '/sharing', {headers, data: {
    action: 'update_public', enabled: true, collectResponses: false, ...shareOptions,
  }});
  expect(sharing.ok()).toBe(true);
  const {share} = await sharing.json();
  return {api, token: share.token, key: 'xped_el_progress_' + share.token + ':group:default'};
}

test('resume tracks the same step across stations and recovers when a station is removed', async ({academyPage: page, academyOrigin, request}) => {
  const first = step('begin', 'Begin hier'), second = step('lezen', 'Lees verder'), third = step('slot', 'Laatste stap');
  const course = await publish(request, academyOrigin, [station('een', 'Eerste station', [first, second]), station('twee', 'Tweede station', [third])]);
  await page.goto(academyOrigin + '/start/' + course.token);
  const start = () => page.locator('.xped-hero-cta-row button').click();
  await start();
  await page.locator('.el-player-nav .xped-btn-primary').click();
  await expect(page.locator('.xped-step-title')).toHaveText('Lees verder');
  expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key)).lastStepId, course.key)).toBe('lezen');
  const lease = await request.post(course.api + '/lease', {headers, data: {action: 'acquire'}});
  const {lease_token} = await lease.json();
  async function revise(modules) {
    const {expedition} = await (await request.get(course.api, {headers})).json();
    const saved = await request.put(course.api, {headers, data: {...expedition, modules, base_revision: expedition.revision, lease_token}});
    expect(saved.status(), await saved.text()).toBe(200);
    await page.reload();
    await start();
  }
  await revise([station('twee', 'Tweede station', [third, second]), station('een', 'Eerste station', [first])]);
  await expect(page.locator('.xped-step-title')).toHaveText('Lees verder');
  await expect(page.locator('.xped-step-crumb')).toHaveText('Tweede station');
  await revise([station('een', 'Eerste station', [first])]);
  await expect(page.locator('.xped-step-title')).toHaveText('Begin hier');
});

test('older progress resumes at its numeric place and the phone Home button stays named after resizing', async ({academyPage: page, academyOrigin, request}) => {
  const course = await publish(request, academyOrigin, [station('een', 'Station', [step('begin', 'Anfang'), step('einde', 'Ziel')])]);
  await page.goto(academyOrigin + '/start/' + course.token + '?lang=de');
  await page.evaluate(key => localStorage.setItem(key, JSON.stringify({lang: 'de', lastModIdx: 0, lastStepIdx: 1, visitedStepIds: ['einde']})), course.key);
  await page.reload();
  for (const width of [320, 375, 430, 1280]) {
    await page.setViewportSize({width, height: 800});
    await expect(page.locator('#el-player-home-btn')).toHaveAccessibleName(/Zur Startseite/);
  }
  await page.locator('.xped-hero-cta-row button').click();
  await expect(page.locator('.xped-step-title')).toHaveText('Ziel');
  expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key)).lastStepId, course.key)).toBe('einde');
});

test('a learner can keep a full comment draft and finish with optional, meaningful feedback', async ({academyPage: page, academyOrigin, request}) => {
  const course = await publish(request, academyOrigin, [station('een', 'Station', [step('begin', 'Begin hier')])],
    {collectResponses: true, collectPilotFeedback: true, allowStepComments: true});
  await page.setViewportSize({width: 375, height: 812});
  await page.goto(academyOrigin + '/start/' + course.token);
  const start = () => page.locator('.xped-hero-cta-row button').click();
  await start();
  const consent = page.locator('.el-consent-card');
  await consent.locator('input[value=share]').check();
  await consent.locator('[type=submit]').click();
  await expect(page.locator('.xped-step-title')).toBeVisible();
  await expect.poll(() => page.evaluate(key => JSON.parse(localStorage.getItem(key)).visitedStepIds, course.key)).toContain('begin');
  // Simulate a returning reviewer who has already sent the maximum number of comments.
  await page.addInitScript(key => {
    const saved = JSON.parse(localStorage.getItem(key));
    saved.stepComments = Array.from({length: 60}, (_, n) => ({stepId: 'begin', comment: 'Opmerking ' + n}));
    localStorage.setItem(key, JSON.stringify(saved));
  }, course.key);
  await page.reload();
  await start();
  await page.locator('.el-review-wrap > button').click();
  const panel = page.locator('.el-review-panel');
  await panel.getByRole('textbox').fill('Mijn volgende opmerking');
  await panel.getByRole('button').click();
  await expect(panel.getByRole('textbox')).toHaveValue('Mijn volgende opmerking');
  await expect(panel.getByText(/60 stapopmerkingen/)).toBeVisible();
  for (const [width, scheme] of [[375, 'light'], [375, 'dark'], [1280, 'light'], [1280, 'dark']]) {
    await page.setViewportSize({width, height: 812});
    await page.emulateMedia({colorScheme: scheme});
    await page.locator('.el-review-wrap').screenshot({path: test.info().outputPath('comment-' + width + '-' + scheme + '.png')});
  }
  const size = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
  expect(await size()).toBe(true);
  await page.locator('.el-player-nav .xped-btn-primary').click();
  await page.locator('.ac-feedback-open').click();
  const pilot = page.locator('.el-pilot-card');
  await pilot.getByRole('textbox').fill('   ');
  await pilot.locator('.el-pilot-submit').click();
  await expect(pilot.getByRole('alert')).toHaveText('Kies een beoordeling of schrijf een opmerking.');
  await expect(pilot.getByRole('textbox')).toBeFocused();
  await pilot.getByRole('group').first().getByRole('button', {name:'3', exact:true}).click();
  await pilot.locator('.el-pilot-submit').click();
  await expect(pilot.getByRole('status')).toBeVisible();
  const report = await (await request.get(course.api + '/responses', {headers})).json();
  expect(report.pilotFeedback).toHaveLength(1);
  expect(report.pilotFeedback[0].clarity).toBe(3);
  expect(report.summary.completedSessions).toBe(1);
});
