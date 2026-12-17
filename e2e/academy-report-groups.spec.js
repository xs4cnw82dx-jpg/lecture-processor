const { test, expect, signIn } = require('./helpers/academy-service');

const AUTH = { Authorization: 'Bearer academy-preview-token' };

// Two live meetings for two groups, with one question answered differently.
async function meetings(request, origin) {
  const { expedition: starter } = await (await request.get(origin + '/api/academy/starters/wij-teams-live', { headers: AUTH })).json();
  const { expedition } = await (await request.post(origin + '/api/elearning/expeditions', { headers: AUTH, data: starter })).json();
  const api = origin + '/api/elearning/expeditions/' + expedition.id;
  await request.post(api + '/sharing', { headers: AUTH, data: { action: 'update_public', enabled: true, collectResponses: true, groups: [{ name: 'Beijum' }, { name: 'Selwerd' }] } });
  for (const [group, people, answer] of [['beijum', 3, 'myth'], ['selwerd', 2, 'fact']]) {
    const { session, slides } = await (await request.post(api + '/live-sessions', { headers: AUTH, data: { forceNew: true, cohort: group } })).json();
    const index = slides.findIndex(slide => slide.blocks.some(block => block.type === 'myth_fact'));
    const block = slides[index].blocks.find(item => item.type === 'myth_fact');
    await request.patch(origin + '/api/elearning/live-sessions/' + session.code, { headers: AUTH, data: { currentSlideIndex: index + 1 } });
    const { collectionVersion } = await (await request.get(origin + '/api/elearning/public/live/' + session.code + '?sid=lrn_report_01')).json();
    for (let phone = 0; phone < people; phone++) {
      const sent = await request.post(origin + '/api/elearning/public/live/' + session.code + '/answer', { data: {
        sessionId: 'lrn_report_' + group + phone, blockId: block.id, value: answer, consent: true, collectionVersion } });
      expect((await sent.json()).stored).toBe(true);
    }
    await request.patch(origin + '/api/elearning/live-sessions/' + session.code, { headers: AUTH, data: { status: 'ended' } });
  }
  return expedition;
}

for (const width of [390, 1280]) {
  test('two groups are compared with their numbers at ' + width + ' px', async ({ academyPage: page, academyOrigin, request }) => {
    await page.setViewportSize({ width, height: 900 });
    const course = await meetings(request, academyOrigin);
    await page.goto(academyOrigin + '/expedities/' + course.id + '/resultaten');
    await expect(page.locator('#ac-report-meetings tbody tr')).toHaveCount(2);
    await expect(page.locator('#ac-report-meetings')).not.toContainText('live-');
    await expect(page.locator('#el-resp-kpis')).toContainText('100%');
    await page.getByRole('tab', { name: 'Vergelijken' }).click();
    const lines = page.locator('.ac-compare-card').first().locator('dt:has-text("Fabel") + dd, dt:has-text("Fabel") + dd + dd');
    await expect(lines).toHaveText(['Beijum: 100%3', 'Selwerd: 0%0']);
    await expect(page.locator('.ac-compare-picks')).toContainText('3 deelnemers');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.reload();
    await expect(page.getByRole('tab', { name: 'Vergelijken' })).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('.ac-compare-card')).toHaveCount(1);
  });
}

test('the removal dialog counts the whole meeting when the report shows only one participant', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await meetings(request, academyOrigin);
  const api = academyOrigin + '/api/elearning/expeditions/' + course.id;
  // A date selection includes just the last participant of the two from Selwerd.
  await page.route(url => url.href.startsWith(api + '/responses'), async route => {
    const response = await route.fetch();
    const json = await response.json();
    const meeting = json.meetings.find(item => item.group === 'selwerd');
    if (meeting) meeting.participants = 1;
    await route.fulfill({ response, json });
  });
  await page.goto(academyOrigin + '/expedities/' + course.id + '/resultaten');
  const row = page.locator('#ac-report-meetings tbody tr').filter({ has: page.locator('select option:checked', { hasText: 'Selwerd' }) });
  await expect(row.locator('td').nth(1)).toHaveText('1');
  const remove = row.getByRole('button', { name: 'Verwijderen' });
  const dialog = page.locator('#ac-erase-meeting');
  await page.route(api + '/meetings/*/participants', route => route.fulfill({ status: 503, json: {} }), { times: 1 });
  await remove.click();
  await expect(remove).toBeEnabled();
  await expect(dialog).toBeHidden();
  // The number may still match after a reset, but the report is for different answers.
  await page.route(api + '/meetings/*/participants', async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), version: 'different' } });
  }, { times: 1 });
  await remove.click();
  await expect(page.getByText('De statistieken zijn gewijzigd. Open het rapport opnieuw.')).toBeVisible();
  await expect(dialog).toBeHidden();
  await remove.click();
  await expect(dialog).toContainText('2 deelnemers');
  await dialog.getByRole('checkbox').check();
  await dialog.locator('[type=submit]').click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('#ac-report-meetings tbody tr')).toHaveCount(1);
  expect((await (await request.get(api + '/responses', { headers: AUTH })).json()).meetings.map(item => item.group)).toEqual(['beijum']);
});

test('a meeting moves to another group and groups are merged and archived on the results page', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await meetings(request, academyOrigin);
  await page.goto(academyOrigin + '/expedities/' + course.id + '/resultaten');
  const groups = page.locator('#el-resp-groups');
  await expect(groups.getByRole('row').filter({ hasText: 'Beijum' })).toContainText('3');
  // The meeting's group is an Academy select, not the browser's own list.
  const meetingGroup = page.locator('#ac-report-meetings tbody tr').filter({ has: page.locator('select option:checked', { hasText: 'Selwerd' }) }).locator('.app-select-button');
  await expect(meetingGroup).toHaveCount(1);
  await meetingGroup.click();
  await page.getByRole('option', { name: 'Beijum', exact: true }).click();
  await expect(groups.getByRole('row').filter({ hasText: 'Beijum' })).toContainText('5');
  await page.getByRole('button', { name: 'Groepen beheren' }).click();
  const dialog = page.getByRole('dialog', { name: 'Groepen beheren' });
  await dialog.getByLabel('Nieuwe groep').fill('Oosterpark');
  await dialog.getByRole('button', { name: 'Toevoegen' }).click();
  await expect(dialog.getByRole('textbox', { name: 'Naam van groep Oosterpark' })).toBeVisible();
  await dialog.locator('.ac-group-row').filter({ has: page.getByRole('textbox', { name: 'Naam van groep Oosterpark' }) }).getByRole('button', { name: 'Verwijderen' }).click();
  await dialog.getByRole('button', { name: 'Verwijderen bevestigen' }).click();
  await expect(dialog.getByRole('textbox', { name: 'Naam van groep Oosterpark' })).toHaveCount(0);
  await dialog.locator('.ac-group-row').first().getByRole('button', { name: 'Archiveren' }).click();
  await expect(dialog.locator('.ac-group-row').first().getByRole('button', { name: 'Terugzetten' })).toBeVisible();
});

test('adding a group from an older report keeps a colleague’s new group', async ({ academyPage: page, academyOrigin, request }) => {
  const { expedition } = await (await request.post(academyOrigin + '/api/elearning/expeditions', {
    headers: AUTH, data: { title: 'Collega’s' },
  })).json();
  const api = academyOrigin + '/api/elearning/expeditions/' + expedition.id;
  await page.goto(academyOrigin + '/expedities/' + expedition.id + '/resultaten');
  await page.getByRole('button', { name: 'Groepen beheren' }).click();
  const dialog = page.getByRole('dialog', { name: 'Groepen beheren' });
  expect((await request.post(api + '/groups', { headers: AUTH, data: { add: 'Groningen' } })).ok()).toBe(true);
  await dialog.getByLabel('Nieuwe groep').fill('Drenthe');
  await dialog.getByRole('button', { name: 'Toevoegen' }).click();
  await expect(dialog.getByRole('textbox', { name: 'Naam van groep Drenthe' })).toBeVisible();
  await expect(dialog.getByRole('textbox', { name: 'Naam van groep Groningen' })).toBeVisible();
});

test('a late response protects its group and explains the alternatives in German', async ({ academyPage: page, academyOrigin, request }) => {
  const { expedition } = await (await request.post(academyOrigin + '/api/elearning/expeditions', {
    headers: AUTH, data: { title: 'Gruppenergebnisse' },
  })).json();
  const api = academyOrigin + '/api/elearning/expeditions/' + expedition.id;
  const { share } = await (await request.post(api + '/sharing', { headers: AUTH, data: {
    action: 'update_public', enabled: true, collectResponses: true, groups: [{ name: 'West' }],
  } })).json();
  await page.context().addCookies([{ name: 'xped-language', value: 'de', url: academyOrigin }]);
  await page.goto(academyOrigin + '/expedities/' + expedition.id + '/resultaten');
  await page.getByRole('button', { name: 'Gruppen verwalten' }).click();
  const dialog = page.getByRole('dialog', { name: 'Gruppen verwalten' });
  await dialog.getByRole('button', { name: 'Löschen', exact: true }).click();
  const learner = academyOrigin + '/api/elearning/public/' + share.token;
  const { collectionVersion } = (await (await request.get(learner)).json()).expedition.shareOptions;
  expect((await request.post(learner + '/responses', { data: {
    sessionId: 'lrn_late_group', cohort: 'west', consent: true, collectionVersion,
  } })).ok()).toBe(true);
  await dialog.getByRole('button', { name: 'Entfernen bestätigen' }).click();
  await expect(dialog.getByRole('alert')).toHaveText('Diese Gruppe hat Ergebnisse. Archivieren Sie die Gruppe oder führen Sie sie mit einer anderen Gruppe zusammen.');
  expect((await (await request.get(api + '/responses', { headers: AUTH })).json()).cohortMeta.west.name).toBe('West');
});

test('Sharing preserves a report editor’s newer group and reports conflicting renames', async ({ academyPage: page, academyOrigin, request }) => {
  const { expedition } = await (await request.post(academyOrigin + '/api/elearning/expeditions', {
    headers: AUTH, data: { title: 'Samen groepen beheren' },
  })).json();
  const path = '/expedities/' + expedition.id;
  const api = academyOrigin + '/api/elearning/expeditions/' + expedition.id;
  const editor = { Authorization: 'Bearer academy-preview-editor' };
  expect((await request.post(api + '/sharing', { headers: AUTH, data: {
    action: 'add_member', email: 'editor@example.test', role: 'edit',
  } })).ok()).toBe(true);
  await page.goto(academyOrigin + path);
  await page.getByRole('link', { name: 'Delen en toegang', exact: true }).click();
  await expect(page.getByRole('switch', { name: /Antwoorden verzamelen/ })).not.toBeChecked();
  await page.getByRole('button', { name: 'Groep toevoegen' }).click();
  const dialog = page.locator('#xc-dialog');
  await dialog.getByLabel('Groepsnaam').fill('Drenthe');
  expect((await request.post(api + '/groups', { headers: editor, data: { add: 'Groningen' } })).ok()).toBe(true);
  await dialog.getByRole('button', { name: 'Opslaan' }).click();
  const items = page.locator('#xc-groups li');
  await expect(items).toHaveCount(2);
  await expect(page.getByRole('switch', { name: /Antwoorden verzamelen/ })).not.toBeChecked();
  const row = items.filter({ hasText: 'Drenthe' });
  await row.getByRole('button', { name: 'Opties voor Drenthe' }).click();
  await row.getByRole('menuitem', { name: 'Bewerken' }).click();
  expect((await request.post(api + '/groups', { headers: editor, data: { update: {
    slug: 'drenthe', field: 'name', previous: 'Drenthe', value: 'Assen',
  } } })).ok()).toBe(true);
  await dialog.getByLabel('Groepsnaam').fill('Emmen');
  const saving = page.waitForResponse(resp => resp.url() === api + '/sharing' && resp.request().method() === 'POST');
  await dialog.getByRole('button', { name: 'Opslaan' }).click();
  expect((await saving).status()).toBe(409);
  await expect(dialog.getByRole('alert')).toBeVisible();
  await page.reload();
  await expect(items.filter({ hasText: 'Assen' })).toBeVisible();
  const groningen = items.filter({ hasText: 'Groningen' });
  await groningen.getByRole('button', { name: 'Opties voor Groningen' }).click();
  await groningen.getByRole('menuitem', { name: 'Verwijderen' }).click();
  await dialog.getByRole('button', { name: 'Annuleren' }).click();
  await expect(dialog).toBeHidden();
  await expect(groningen).toBeVisible();
  await groningen.getByRole('button', { name: 'Opties voor Groningen' }).click();
  await groningen.getByRole('menuitem', { name: 'Verwijderen' }).click();
  await dialog.getByRole('button', { name: 'Bevestigen' }).click();
  await expect(groningen).toHaveCount(0);
  await expect(items.filter({ hasText: 'Assen' })).toBeVisible();
});

test('two editors keep each other’s meeting links and group edits from older report tabs', async ({academyPage: owner, browser, academyOrigin, request}) => {
  const course = await meetings(request, academyOrigin);
  const api = academyOrigin + '/api/elearning/expeditions/' + course.id;
  expect((await request.post(api + '/sharing', {headers: AUTH, data: {
    action: 'add_member', email: 'editor@example.test', role: 'edit',
  }})).ok()).toBe(true);
  const second = await browser.newContext();
  try {
    await signIn(second, academyOrigin, {uid:'preview-editor', email:'editor@example.test', token:'academy-preview-editor'});
    const editor = await second.newPage();
    const url = academyOrigin + '/expedities/' + course.id + '/resultaten';
    await Promise.all([owner.goto(url), editor.goto(url)]);
    const initial = await (await request.get(api + '/responses', {headers: AUTH})).json();
    const [west, east] = ['Beijum', 'Selwerd'].map(name => initial.meetings.find(meeting => meeting.group === name.toLowerCase()));
    async function move(page, from, to) {
      const row = page.locator('#ac-report-meetings tbody tr').filter({ has: page.locator('select option:checked', {hasText:from}) });
      await row.locator('.app-select-button').click();
      const saved = page.waitForResponse(resp => resp.url() === api + '/groups' && resp.request().method() === 'POST');
      await page.getByRole('option', {name:to, exact:true}).click();
      const response = await saved;
      expect(response.ok()).toBe(true);
      expect(response.request().postDataJSON().resultsVersion).toBe(initial.statisticsReset.version);
    }
    await move(editor, 'Selwerd', 'Beijum');
    await move(owner, 'Beijum', 'Selwerd');
    const linked = (await (await request.get(api + '/responses', {headers: AUTH})).json()).linkedMeetings;
    expect(linked).toMatchObject({[west.id]:'selwerd', [east.id]:'beijum'});
    await Promise.all([owner, editor].map(p => p.getByRole('button', {name:'Groepen beheren'}).click()));
    const dialog = owner.getByRole('dialog', {name:'Groepen beheren'});
    const other = editor.getByRole('dialog', {name:'Groepen beheren'});
    await other.getByLabel('Nieuwe groep').fill('Groningen');
    await other.getByRole('button', {name:'Toevoegen'}).click();
    await expect(other.getByRole('textbox', {name:'Naam van groep Groningen'})).toBeVisible();
    const name = dialog.getByRole('textbox', {name:'Naam van groep Beijum'});
    await name.fill('West');
    await name.press('Tab');
    await expect(dialog.getByRole('textbox', {name:'Naam van groep West'})).toBeVisible();
    await expect(dialog.getByRole('textbox', {name:'Naam van groep Groningen'})).toBeVisible();
    await other.locator('.ac-group-row').filter({has: editor.getByRole('textbox', {name:'Naam van groep Selwerd'})})
      .getByRole('button', {name:'Archiveren'}).click();
    await expect(other.getByRole('textbox', {name:'Naam van groep West'})).toBeVisible();
    await expect(other.getByRole('button', {name:'Terugzetten'})).toBeVisible();
  } finally { await second.close(); }
});
