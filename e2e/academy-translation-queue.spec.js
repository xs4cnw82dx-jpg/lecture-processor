const { test, expect } = require('./helpers/academy-service');

const headers = { Authorization: 'Bearer academy-preview-token' };
const work = [
  { id: 'one', title: 'Eerste stap', role: 'owner', defaultLanguage: 'nl', enabledLanguages: ['nl','de'],
    languageCoverage: { de: { total: 50, translated: 11, needsReview: 0 } } },
  { id: 'two', title: 'Über Schmerzen', role: 'translate', deliveryMode: 'presentation',
    defaultLanguage: 'de', enabledLanguages: ['de'], pendingLanguages: ['nl'],
    languageCoverage: { nl: { total: 20, translated: 15, needsReview: 2 } } },
  { id: 'three', title: 'Afronding', role: 'edit', defaultLanguage: 'nl', enabledLanguages: ['nl','de'],
    languageCoverage: { de: { total: 1, translated: 1, needsReview: 0 } } },
  { id: 'four', title: 'Over de drempel', role: 'owner', defaultLanguage: 'de', enabledLanguages: ['de'] },
];

test('the translation list links directly to outstanding work and restores filters after returning', async ({academyPage: page, academyOrigin}) => {
  await page.route('**/api/academy/translations', route => route.fulfill({ json: { courses: work } }));
  await page.goto(academyOrigin + '/vertalingen');
  await expect(page.getByText('3 vertalingen · 1 andere expeditie')).toBeVisible();
  await expect(page.getByText('Alleen de eigenaar kan de streefdatum wijzigen.')).toBeVisible();
  const first = page.getByRole('row').filter({ hasText: 'Eerste stap' });
  await expect(first).toContainText('11 van 50 teksten klaar');
  await expect(first.getByRole('link', {name: /39.*te vertalen/i})).toHaveAttribute('href',
    '/expedities/one/bewerken?modus=vertalen&taal=de&van=vertalingen&filter=untranslated');
  await expect(first.getByRole('cell').filter({ hasText: /^0$/ })).toBeVisible();
  const second = page.getByRole('row').filter({ hasText: 'Über Schmerzen' });
  await expect(second).toContainText('13 van 20 teksten klaar');
  await expect(second).toContainText('Nog niet zichtbaar voor deelnemers');
  await expect(second.getByText('Geen datum')).toHaveAccessibleDescription('Alleen de eigenaar kan de streefdatum wijzigen.');
  await expect(page.getByRole('row').filter({hasText: /Über Schmerzen|Afronding/}).getByRole('button')).toHaveCount(0);
  await expect(second.getByRole('link', {name:/2 teksten te controleren/})).toHaveAttribute('href',
    '/expedities/two/bewerken?modus=vertalen&taal=nl&van=vertalingen&filter=needs_review');

  const search = page.getByRole('searchbox', { name: 'Expedities zoeken' });
  await search.fill('uber');
  const review = page.getByRole('button', { name: 'Te controleren', exact: true });
  await review.click();
  await expect(first).toHaveCount(0);
  await expect(second).toBeVisible();
  await page.goto(academyOrigin + '/expedities');
  await page.goto(academyOrigin + '/vertalingen');
  await expect(search).toHaveValue('uber');
  await expect(review).toHaveAttribute('aria-pressed','true');
  await expect(second).toBeVisible();
  await page.getByRole('button', {name:'Klaar', exact:true}).click();
  await page.getByRole('button', {name:'Filters wissen'}).click();
  await expect(search).toHaveValue('');
  await expect(first).toBeVisible();
  await page.getByRole('button', {name:'Klaar', exact:true}).click();
  await expect(page.getByRole('row').filter({hasText:'Afronding'})).toContainText('1 van 1 tekst klaar');
  await expect(page.getByRole('row').filter({hasText:/Eerste stap|Über Schmerzen/})).toHaveCount(0);
  await page.getByRole('button', {name:'Alle', exact:true}).click();
  await search.fill('drempel');
  await expect(page.getByRole('link', {name:'Over de drempel',exact:true})).toHaveAttribute('href',
    '/expedities/four/bewerken?modus=vertalen&taal=nl&van=vertalingen');
});

test('an owner can pick, correct and clear a deadline on the list without opening the editor', async ({academyPage: page, academyOrigin, request}) => {
  const title = 'Door de eerste drempel';
  const create = await request.post(academyOrigin + '/api/elearning/expeditions', {
    headers, data: {title, defaultLanguage: 'de', enabledLanguages: ['de','nl'], startPage: { title: {de: 'Start'} }},
  });
  expect(create.status()).toBe(201);
  const {id} = (await create.json()).expedition;
  const endpoint = academyOrigin + '/api/academy/courses/' + id;
  const hub = academyOrigin + '/vertalingen';
  await page.goto(hub);
  const row = page.getByRole('row').filter({ hasText: title });
  const calendar = row.getByRole('button', {name:/Streefdatum.*Door de eerste/});
  await calendar.click();
  const active = page.locator('.app-date-panel:not([hidden])');
  const today = await active.locator('[aria-current="date"]').getAttribute('data-date');
  const save = page.waitForResponse(endpoint + '/translation-date');
  await active.getByRole('button',{name:'Vandaag',exact:true}).click();
  expect((await save).status()).toBe(200);
  const read = async () => (await (await request.get(endpoint + '/workspace', {headers})).json()).dueDate;
  expect(await read()).toBe(today);
  await expect(calendar).toBeFocused();
  await expect(page).toHaveURL(hub);
  const todayLabel = await calendar.innerText();
  await page.goto(academyOrigin + '/expedities/' + id + '#vertalingen');
  await expect(page.locator('#xc-deadline')).toHaveValue(today);
  await page.goto(hub);
  await expect(calendar).toHaveText(todayLabel);
  await page.route(endpoint + '/translation-date', route => route.abort(), {times:1});
  await calendar.click();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  await expect(row.getByRole('alert')).toBeVisible();
  await expect(row.locator('input[type=date]')).toHaveValue(today);
  await expect(calendar).toHaveText(todayLabel);
  await calendar.click();
  await page.keyboard.press('ArrowRight');
  const tomorrow = await active.locator('[data-date]:focus').getAttribute('data-date');
  expect(tomorrow).not.toBe(today);
  await page.keyboard.press('Enter');
  await expect.poll(read).toBe(tomorrow);
  await expect(row.getByRole('alert')).toHaveCount(0);
  await calendar.click();
  await active.getByRole('button', {name:'Wissen', exact:true}).click();
  await expect.poll(read).toBeNull();
  await expect(calendar).toContainText('Kies een datum');
  await expect(page).toHaveURL(hub);
});

test('clearing a deadline only moves unassigned, unpublished work out of the active list', async ({academyPage: page, academyOrigin, request}) => {
  const library = academyOrigin + '/api/elearning/expeditions';
  async function schedule(title, linked) {
    const response = await request.post(library, {headers, data: {
      title, defaultLanguage: 'de', enabledLanguages: ['de'], startPage: { title: {de: 'Hallo'} },
    }});
    expect(response.status()).toBe(201);
    const {id} = (await response.json()).expedition;
    if (linked) {
      const link = await request.post(library + '/' + id + '/sharing', {
        headers, data: {action: 'create_grant', targetLanguage: 'nl'},
      });
      expect(link.status()).toBe(201);
    }
    const endpoint = academyOrigin + '/api/academy/courses/' + id + '/translation-date';
    const saved = await request.post(endpoint, {headers, data: {language: 'nl', date: '2030-01-02'}});
    expect(saved.ok()).toBeTruthy();
    return async () => {
      const row = page.getByRole('row').filter({ hasText: title });
      await row.getByRole('button', {name: /Streefdatum/}).click();
      const cleared = page.waitForResponse(endpoint);
      await row.getByRole('button', {name: 'Wissen', exact: true}).click();
      expect((await cleared).ok()).toBeTruthy();
    };
  }
  const project = 'Taalweek ' + test.info().repeatEachIndex;
  const clearLinked = await schedule(project + ' samen', true);
  const clearOnlyDate = await schedule(project + ' letterlijk', false);
  const clearFiltered = await schedule(project + ' op afstand', false);
  await page.goto(academyOrigin + '/vertalingen');
  await page.getByRole('searchbox', {name:'Expedities zoeken'}).fill(project);
  await expect(page.getByText('3 vertalingen', {exact:true})).toBeVisible();
  await clearLinked();
  const linked = page.getByRole('row').filter({hasText: project + ' samen'});
  await expect(linked.getByRole('button', {name:/Streefdatum/})).toContainText('Kies een datum');
  await clearOnlyDate();
  const other = page.getByRole('region', {name: 'Ook te vertalen'});
  await expect(other.getByRole('link', {name: project + ' letterlijk', exact: true})).toBeFocused();
  await expect(page.getByText('2 vertalingen · 1 andere expeditie')).toBeVisible();
  const missing = page.getByRole('button', {name:'Te vertalen', exact:true});
  await missing.click();
  await clearFiltered();
  await expect(missing).toBeFocused();
  await expect(page.getByText('1 vertaling', {exact: true})).toBeVisible();
  await expect(other).toBeHidden();
  await page.getByRole('button', {name:'Alle', exact:true}).click();
  await expect(other.getByRole('listitem')).toHaveCount(2);
  await expect(linked).toBeVisible();
  await page.reload();
  await expect(page.getByText('1 vertaling · 2 andere expedities')).toBeVisible();
  await expect(linked).toBeVisible();
});

test.describe('translation list on a phone', () => {
  test.use({viewport:{width:375,height:667}, hasTouch:true, isMobile:true});

  test('a failed translation list can be retried on a German phone without losing the narrow layout', async ({academyPage: page, academyOrigin}) => {
    await page.emulateMedia({colorScheme:'dark'});
    await page.context().addCookies([{name:'xped-language', value:'de', url:academyOrigin}]);
    let pending = true;
    await page.route('**/api/academy/translations', route => route.fulfill(pending ? {status:503} : {json:{courses:work}}));
    await page.goto(academyOrigin + '/vertalingen');
    await expect(page.getByRole('alert')).toContainText('Expeditionen');
    pending = false;
    await page.getByRole('button', {name:'Erneut versuchen'}).click();
    const search = page.getByRole('searchbox');
    await search.tap();
    await expect(search).toBeFocused();
    expect(await search.evaluate(input => parseFloat(getComputedStyle(input).fontSize))).toBeGreaterThanOrEqual(16);
    await page.getByRole('button', {name:'Zu prüfen',exact:true}).tap();
    await expect(page.getByRole('row').filter({hasText:'Über Schmerzen'})).toBeVisible();
    await expect(page.getByRole('row').filter({hasText:'Eerste stap'})).toHaveCount(0);
    await expect(page.getByRole('link',{name:/2 Texte/})).toHaveAttribute('href', /filter=needs_review/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  });
});

test('the worklist tracks review and approval in the translation workspace', async ({academyPage: page, academyOrigin, request}) => {
  const title = 'Op weg naar werk';
  const create = await request.post(academyOrigin + '/api/elearning/expeditions', {
    headers, data: {title, defaultLanguage: 'nl', enabledLanguages: ['nl','de'],
      startPage: { title: {nl: 'Welkom', de: 'Hallo'}, subtitle: {nl: 'Eerste stap'} }},
  });
  expect(create.status()).toBe(201);
  const {id} = (await create.json()).expedition;
  const endpoint = academyOrigin + '/api/elearning/expeditions/' + id + '/translations';
  const hub = academyOrigin + '/vertalingen';
  await page.goto(hub);
  const row = page.getByRole('row').filter({ hasText: title });
  const back = page.getByRole('link', {name:'Terug naar Vertalingen'});
  const field = page.locator('[data-field-key="startPage.title"]');
  const review = page.getByRole('button', {name:'Te controleren', exact:true});
  await expect(row).toContainText('1 van 2 teksten klaar');
  await expect.poll(() => row.locator('img').evaluateAll(images => images.some(image => image.naturalWidth > 0))).toBe(true);
  await row.getByRole('link', {name:title, exact:true}).click();
  await expect(field.locator('textarea')).toHaveValue('Hallo');
  const progress = page.locator('#el-tr-progress');
  await expect(progress).toContainText('1 / 2');
  const flag = page.waitForResponse(endpoint);
  await field.getByRole('button', {name:'Laten controleren'}).click();
  expect((await flag).ok()).toBeTruthy();
  await expect(progress).toContainText('0 / 2');
  await back.click();
  await expect(page).toHaveURL(hub);
  await review.click();
  await expect(row).toContainText('0 van 2 teksten klaar');
  await row.getByRole('link', {name:/1 tekst te controleren/}).click();
  await expect(page.locator('.el-tr-row')).toHaveCount(1);
  await expect(field).toHaveAttribute('data-status', 'needs_review');
  const approve = page.waitForResponse(endpoint);
  await field.getByRole('button', {name:'Vertaling goedkeuren'}).click();
  expect((await approve).ok()).toBeTruthy();
  await expect(progress).toContainText('1 / 2');
  await back.click();
  await expect(review).toHaveAttribute('aria-pressed', 'true');
  await expect(row).toHaveCount(0);
  await page.getByRole('button', {name:'Alle', exact:true}).click();
  await expect(row).toContainText('1 van 2 teksten klaar');
  await row.getByRole('link', {name:/1 tekst te vertalen/}).click();
  await expect(page.locator('.el-tr-row')).toHaveCount(1);
  await expect(page.locator('[data-field-key="startPage.subtitle"]')).toHaveAttribute('data-status', 'untranslated');
});
