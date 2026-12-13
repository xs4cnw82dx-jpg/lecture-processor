const { test, expect } = require('./helpers/academy-service');

const loc = value => ({ nl: value, en: value, de: value });
const quartiles = (median, p25, p75, count) => ({ median, p25, p75, count });

function reportData() {
  const modules = [{ id: 'mod1', title: loc('Opening'), estimatedMinutes: 5, steps: [{ id: 's1', title: loc('Vraag'), blocks: [] }] }];
  return {
    expedition: { id: 'visual', title: 'Pilotroute', defaultLanguage: 'nl', modules },
    cohorts: ['default', 'coaches', 'group-b'], stepComments: [],
    pilotFeedback: [{ cohort: 'coaches', language: 'de', clarity: 4, engagement: 5, comment: 'Gut erklärt' }],
    summary: { totalSessions: 4, completedSessions: 2, completionRate: 50, timedSessions: 2, activeSeconds: quartiles(300, 200, 400, 2) },
    stations: [{ moduleId: 'mod1', moduleTitle: loc('Opening'), reached: 4, estimatedMinutes: 5, time: quartiles(300, 200, 400, 2) }],
    funnel: [{ moduleId: 'mod1', moduleTitle: loc('Opening'), stepId: 's1', stepTitle: loc('Vraag'), reached: 4, time: quartiles(300, 200, 400, 2) }],
    weekly: [], blockStats: {},
  };
}

test('filter chips show readable dates and keep keyboard focus when one is removed', async ({academyPage: page, academyOrigin}) => {
  await page.setViewportSize({width:1280, height:900});
  await page.route('**/api/elearning/expeditions/visual/responses*', route => route.fulfill({json:reportData()}));
  await page.goto(academyOrigin + '/expedities/visual/resultaten?cohort=coaches&cohort=group-b&from=2026-10-01&to=2026-10-31');
  const chips = page.locator('#academy-filter-chips');
  await expect(chips.getByRole('button')).toHaveText(['coaches ×', 'group-b ×', 'Vanaf 1 okt 2026 ×', 'T/m 31 okt 2026 ×']);
  await chips.getByRole('button', {name:/coaches/}).focus();
  await page.keyboard.press('Enter');
  await expect(page).not.toHaveURL(/cohort=coaches/);
  await expect(chips.getByRole('button')).toHaveCount(3);
  await expect(chips.getByRole('button', {name:/group-b/})).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).not.toHaveURL(/cohort=group-b/);
  await expect(chips.getByRole('button', {name:/Vanaf 1 okt 2026/})).toBeFocused();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await expect(chips).toBeHidden();
  await expect(page.locator('details.academy-filter-menu > summary').first()).toBeFocused();
});

async function openCustomPeriod(page) {
  await page.locator('#el-resp-period-button').press('ArrowUp');
  await page.keyboard.press('Enter');
  await expect(page.locator('#academy-date-filter')).toBeVisible();
}

async function expectExports(page, query) {
  for (const ext of ['csv', 'xlsx']) {
    await page.locator('.academy-report-exports > summary').click();
    const [response, download] = await Promise.all([
      page.waitForResponse(r => r.url().includes('/responses/export.' + ext)),
      page.waitForEvent('download'),
      page.locator('#el-resp-export-' + ext).click(),
    ]);
    expect(response.ok()).toBe(true);
    expect(await download.failure()).toBeNull();
    expect.soft(new URL(response.url()).search).toBe(query);
  }
}

test('CSV and Excel keep the last successful period after cancelling or failing a change', async ({academyPage: page, academyOrigin, request}) => {
  const { expedition } = await (await request.post(academyOrigin + '/api/elearning/expeditions', {
    headers: { Authorization: 'Bearer academy-preview-token' }, data: { title: 'Resultaten per periode' },
  })).json();
  await page.goto(academyOrigin + '/expedities/' + expedition.id + '/resultaten?days=7');
  const week = page.locator('[data-filter="days=7"]');
  await expect(week).toBeVisible();
  await openCustomPeriod(page);
  await page.keyboard.press('Escape');
  await expect(week).toBeVisible();
  await expectExports(page, '?days=7');

  await openCustomPeriod(page);
  const dates = page.locator('#academy-date-filter');
  await dates.locator('.app-date-trigger').first().click();
  await dates.locator('[data-date]').first().click();
  // Opening Export dismisses the date panel without applying its draft.
  await expectExports(page, '?days=7');
  await expect(page).toHaveURL(/\?days=7$/);
  await page.route('**/responses?days=30', route => route.fulfill({ status: 503, json: {} }));
  await page.locator('#el-resp-period-button').click();
  await page.locator('#el-resp-period-menu [data-value="30"]').click();
  await expect(page.locator('#el-resp-notice')).toBeVisible();
  await expectExports(page, '?days=7');

  await openCustomPeriod(page);
  await expect(dates.locator('[name=from]')).toHaveValue('');
  await dates.locator('.app-date-trigger').first().click();
  await dates.getByRole('button', { name: 'Vorige maand' }).click();
  await expect(dates).toBeVisible();
  const first = dates.locator('[data-date]').first();
  const from = await first.getAttribute('data-date');
  await first.click();
  await dates.locator('.app-date-trigger').last().click();
  const last = dates.locator('[data-date]').last();
  const to = await last.getAttribute('data-date');
  await last.click();
  await dates.locator('[type=submit]').click();
  await expect(page.locator('[data-filter="to=' + to + '"]')).toBeVisible();
  await expectExports(page, '?from=' + from + '&to=' + to);
});

for (const language of ['nl', 'de']) {
  test('custom dates reopen with visible keyboard focus after cancelling and applying in ' + language, async ({academyPage: page, academyOrigin}) => {
    await page.context().addCookies([{ name: 'xped-language', value: language, url: academyOrigin }]);
    if (language === 'de') await page.setViewportSize({ width: 375, height: 667 });
    await page.route('**/api/elearning/expeditions/visual/responses*', route => route.fulfill({ json: reportData() }));
    await page.goto(academyOrigin + '/expedities/visual/resultaten?days=7');
    await expect(page.locator('[data-filter="days=7"]')).toBeVisible();
    const period = page.locator('#el-resp-period-button');
    const dates = page.locator('#academy-date-filter');
    const start = dates.locator('.app-date-trigger').first();
    await openCustomPeriod(page);
    await expect(start).toBeFocused();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Escape');
    await expect(start).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(period).toBeFocused();
    await expect(page.locator('#el-resp-period')).toHaveValue('7');

    await openCustomPeriod(page);
    await start.click();
    const previous = dates.getByRole('button', { name: language === 'nl' ? 'Vorige maand' : 'Vorheriger Monat' });
    await previous.click();
    await expect(previous).toBeFocused();
    const day = dates.locator('[data-date]').first();
    const selected = await day.getAttribute('data-date');
    await day.click();
    await dates.locator('[type=submit]').click();
    await expect(page.locator('[data-filter="from=' + selected + '"]')).toBeVisible();
    await expect(period).toBeFocused();
    await openCustomPeriod(page);
    await expect(start).toBeFocused();
    await expect(dates.locator('[name=from]')).toHaveValue(selected);
    await page.keyboard.press('Escape');
    const edit = page.getByLabel(language === 'nl' ? 'Datumbereik' : 'Datumsbereich', { exact: true });
    expect((await edit.boundingBox()).height).toBeGreaterThanOrEqual(40);
    await edit.click();
    await expect(start).toBeFocused();
    await expect(dates.locator('[name=from]')).toHaveValue(selected);
  });
}

test('pilot feedback and the estimate editor use Dutch labels and messages', async ({academyPage: page, academyOrigin}) => {
  await page.setViewportSize({width:1280, height:900});
  await page.route('**/api/elearning/expeditions/visual/responses*', route => route.fulfill({json:reportData()}));
  await page.route('**/api/academy/courses/visual/stations/mod1/estimate', route => route.fulfill({
    status:502, contentType:'text/html', body:'<html><body>Bad gateway</body></html>',
  }));
  await page.goto(academyOrigin + '/expedities/visual/resultaten?tab=comments');
  await expect(page.locator('#el-resp-feedback')).toContainText('Duidelijkheid: 4/5 · Betrokkenheid: 5/5 — Gut erklärt');
  await page.getByRole('tab', {name:'Verloop'}).click();
  await page.getByRole('button', {name:/^Richttijd wijzigen · Opening/}).click();
  await page.getByRole('spinbutton', {name:'Richttijd in minuten'}).fill('8');
  await page.getByRole('button', {name:'Opslaan', exact:true}).click();
  await expect(page.getByText('De richttijd kon niet worden opgeslagen.')).toBeVisible();
});

test('a gateway error while loading results is explained in Dutch', async ({academyPage: page, academyOrigin}) => {
  await page.route('**/api/elearning/expeditions/visual/responses*', route => route.fulfill({
    status:504, contentType:'text/html', body:'<html><body>Gateway timeout</body></html>',
  }));
  await page.goto(academyOrigin + '/expedities/visual/resultaten');
  // The failure is a notice with its retry inside, not a bare line of text.
  const notice = page.locator('#el-resp-notice');
  await expect(notice).toHaveAttribute('data-tone', 'error');
  await expect(notice.getByRole('alert').or(notice)).toContainText('De reacties konden niet worden geladen.');
  await expect(notice.getByRole('button', {name:'Opnieuw proberen'})).toBeVisible();
  await page.locator('.academy-report-exports > summary').click();
  await expect(page.locator('#el-resp-export-csv')).toBeDisabled();
  await expect(page.locator('#el-resp-export-xlsx')).toBeDisabled();
});

for (const language of ['nl', 'de']) {
  test('the empty feedback tab distinguishes settings and filters in ' + language, async ({ academyPage: page, academyOrigin }) => {
    await page.setViewportSize({ width: language === 'nl' ? 375 : 1280, height: 900 });
    await page.emulateMedia({ colorScheme: language === 'nl' ? 'dark' : 'light' });
    await page.context().addCookies([{ name: 'xped-language', value: language, url: academyOrigin }]);
    let enabled = false;
    const workspaceRequests = [];
    page.on('request', request => { if (request.url().endsWith('/workspace')) workspaceRequests.push(request.url()); });
    await page.route('**/api/elearning/expeditions/visual/responses*', route => {
      const data = reportData();
      data.pilotFeedback = [];
      Object.assign(data.expedition, { role: 'owner', collectPilotFeedback: enabled, shareEnabled: true,
        collectResponses: true, deliveryMode: 'presentation', coverMedia: { kind: 'none' } });
      return route.fulfill({ json: data });
    });
    const path = academyOrigin + '/expedities/visual/resultaten?tab=comments';
    await page.goto(path);
    const feedback = page.locator('#el-resp-feedback');
    await expect(feedback).toContainText(language === 'nl' ? 'Feedback na afloop staat uit' : 'Abschlussfeedback ist ausgeschaltet');
    await expect(page.locator('#academy-report-present')).toBeVisible();
    expect(workspaceRequests).toEqual([]);
    enabled = true;
    await page.reload();
    await expect(feedback).toContainText(language === 'nl' ? 'Nog niemand heeft feedback gegeven' : 'Bisher hat niemand Feedback gegeben');
    await page.goto(path + '&language=de');
    await expect(feedback).toContainText(language === 'nl' ? 'Geen feedback voor deze selectie' : 'Kein Feedback für diese Auswahl');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize().width);
    const bottomPadding = await feedback.evaluate(el => el.closest('section').getBoundingClientRect().bottom - el.getBoundingClientRect().bottom);
    expect(bottomPadding).toBeLessThan(32);
    await feedback.getByRole('button').click();
    await expect(feedback).toContainText(language === 'nl' ? 'Nog niemand heeft feedback gegeven' : 'Bisher hat niemand Feedback gegeben');
  });
}

for (const [language, message] of [
  ['nl', 'Dit Excel-bestand is te groot. Download de CSV of kies een kortere periode.'],
  ['de', 'Diese Excel-Datei ist zu groß. Laden Sie die CSV-Datei herunter oder wählen Sie einen kürzeren Zeitraum.'],
]) {
  test('a workbook size limit leaves the filtered CSV download ready for the keyboard in ' + language, async ({academyPage: page, academyOrigin}) => {
    await page.context().addCookies([{ name: 'xped-language', value: language, url: academyOrigin }]);
    await page.route('**/api/elearning/expeditions/visual/responses*', route => route.fulfill({ json: reportData() }));
    await page.route('**/responses/export.xlsx?*', route => route.fulfill({ status: 422, json: {
      error_code: 'workbook_too_large', error: 'This workbook is too large. Download the CSV or choose a shorter period.',
    } }));
    const csvRequests = [];
    await page.route('**/responses/export.csv?*', route => {
      csvRequests.push(new URL(route.request().url()).searchParams.get('cohort'));
      return route.fulfill({ body: 'Nr;Groep\n1;coaches\n', contentType: 'text/csv' });
    });
    await page.goto(academyOrigin + '/expedities/visual/resultaten?cohort=coaches');
    await page.locator('.academy-report-exports > summary').click();
    await page.locator('#el-resp-export-xlsx').click();
    await expect(page.getByText(message)).toBeVisible();
    await expect(page.locator('#el-resp-export-csv')).toBeFocused();
    const download = page.waitForEvent('download');
    await page.keyboard.press('Enter');
    expect((await download).suggestedFilename()).toMatch(/\.csv$/);
    expect(csvRequests).toEqual(['coaches']);
  });
}

for (const width of [375, 1280]) {
  test('a sparse report keeps the answered-question filter next to the first result at ' + width + ' px', async ({academyPage: page, academyOrigin, request}) => {
    const headers = { Authorization: 'Bearer academy-preview-token' };
    const api = academyOrigin + '/api/elearning/expeditions';
    const modules = [1, 2, 3].map(n => ({
      id: 'm' + n, title: loc('Station ' + n), domain: 'bio', steps: [{
        id: 's' + n, title: loc('Stap ' + n), blocks: [{
          id: 'q' + n, type: 'myth_fact', data: { statement: loc('Stelling ' + n), correctAnswer: 'myth' },
        }],
      }],
    }));
    const { expedition } = await (await request.post(api, { headers, data: { title: 'Drie stations', defaultLanguage: 'nl', modules } })).json();
    const { share } = await (await request.post(api + '/' + expedition.id + '/sharing', {
      headers, data: { action: 'update_public', enabled: true, collectResponses: true },
    })).json();
    const learner = academyOrigin + '/api/elearning/public/' + share.token;
    const { collectionVersion } = (await (await request.get(learner)).json()).expedition.shareOptions;
    const saved = await request.post(learner + '/responses', { data: {
      sessionId: 'lrn_sparse_group', consent: true, collectionVersion, visitedStepIds: ['s1'], answers: { q1: 'myth' },
    } });
    expect(saved.ok()).toBe(true);

    await page.setViewportSize({ width, height: 900 });
    await page.goto(academyOrigin + '/expedities/' + expedition.id + '/resultaten');
    const kpis = page.locator('#el-resp-kpis');
    await expect(kpis.getByRole('heading').first()).toBeVisible();
    const spareHeight = await kpis.evaluate(el => el.getBoundingClientRect().bottom - el.lastElementChild.getBoundingClientRect().bottom);
    expect(spareHeight).toBeLessThan(32);
    await page.getByRole('tab', {name:'Vergelijken'}).click();
    const manage = page.locator('#ac-report-compare').getByRole('button', {name:'Groepen beheren'});
    await expect(manage).toBeVisible();
    expect((await manage.boundingBox()).height).toBeLessThan(60);
    await page.getByRole('tab', { name: 'Vragen' }).click();
    const toggle = page.getByRole('checkbox', { name: 'Alleen vragen met antwoorden' });
    const cards = page.locator('#el-resp-blocks > .ac-question:visible');
    await expect(toggle).toBeChecked();
    await expect(cards).toHaveCount(1);
    await expect(cards.first()).toContainText('Stelling 1');
    const report = await page.locator('#el-response-report').boundingBox();
    const label = await page.getByText('Alleen vragen met antwoorden', { exact: true }).boundingBox();
    const first = await cards.first().boundingBox();
    expect(label.y - report.y).toBeLessThan(32);
    expect(first.y - label.y - label.height).toBeLessThan(32);
    await toggle.uncheck();
    await expect(cards).toHaveCount(3);
    await toggle.check();
    await expect(cards).toHaveCount(1);
  });
}
