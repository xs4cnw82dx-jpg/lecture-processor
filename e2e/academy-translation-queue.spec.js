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
  await expect(first).toContainText('11 van 50 teksten vertaald');
  await expect(first.getByRole('link', {name: /39.*te vertalen/i})).toHaveAttribute('href',
    '/expedities/one/bewerken?modus=vertalen&taal=de&van=vertalingen&filter=untranslated');
  await expect(page.getByRole('columnheader')).toHaveCount(5);
  await expect(page.getByRole('button',{name:'Te controleren',exact:true})).toHaveCount(0);
  await expect(first.getByRole('link', {name: /39.*te vertalen/i})).toHaveText('Vertalen');
  const second = page.getByRole('row').filter({ hasText: 'Über Schmerzen' });
  await expect(second).toContainText('13 van 20 teksten vertaald');
  await expect(second).toContainText('Nog niet zichtbaar voor deelnemers');
  await expect(second.getByText('Geen datum')).toHaveAccessibleDescription('Alleen de eigenaar kan de streefdatum wijzigen.');
  await expect(page.getByRole('row').filter({hasText: /Über Schmerzen|Afronding/}).getByRole('button')).toHaveCount(0);
  await expect(second.getByRole('link', {name:/7 teksten te vertalen/})).toHaveAttribute('href',
    '/expedities/two/bewerken?modus=vertalen&taal=nl&van=vertalingen&filter=untranslated');

  const search = page.getByRole('searchbox', { name: 'Expedities zoeken' });
  await search.fill('uber');
  const remaining = page.getByRole('button', { name: 'Te vertalen', exact: true });
  await remaining.click();
  await expect(first).toHaveCount(0);
  await expect(second).toBeVisible();
  await page.goto(academyOrigin + '/expedities');
  await page.goto(academyOrigin + '/vertalingen');
  await expect(search).toHaveValue('uber');
  await expect(remaining).toHaveAttribute('aria-pressed','true');
  await expect(second).toBeVisible();
  await page.getByRole('button', {name:'Vertaald', exact:true}).click();
  await page.getByRole('button', {name:'Filters wissen'}).click();
  await expect(search).toHaveValue('');
  await expect(first).toBeVisible();
  await page.getByRole('button', {name:'Vertaald', exact:true}).click();
  await expect(page.getByRole('row').filter({hasText:'Afronding'})).toContainText('1 van 1 tekst vertaald');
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
    await page.getByRole('button', {name:'Zu übersetzen',exact:true}).tap();
    await expect(page.getByRole('row').filter({hasText:'Über Schmerzen'})).toBeVisible();
    await expect(page.getByRole('row').filter({hasText:'Afronding'})).toHaveCount(0);
    await expect(page.getByRole('link',{name:/7 Texte/})).toHaveAttribute('href', /filter=untranslated/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  });
});

test('the translation list opens only unfinished texts and updates on return', async ({academyPage: page, academyOrigin, request}) => {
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
  const remaining = page.getByRole('button', {name:'Te vertalen', exact:true});
  await remaining.click();
  await expect(row).toContainText('7 van 8 teksten vertaald');
  // Covers load as the row comes into view. A long worklist can put this course below the fold.
  await row.scrollIntoViewIfNeeded();
  await expect.poll(() => row.locator('img').evaluateAll(images => images.some(image => image.naturalWidth > 0))).toBe(true);
  await row.getByRole('link', {name:/1 tekst te vertalen/}).click();
  await expect(page.locator('.el-tr-row')).toHaveCount(1);
  const field = page.locator('[data-field-key="startPage.subtitle"] textarea');
  await expect(field).toHaveValue('');
  const saved = page.waitForResponse(endpoint);
  await field.fill('Erster Schritt');
  expect((await saved).ok()).toBeTruthy();
  await back.click();
  await expect(page).toHaveURL(hub);
  await expect(remaining).toHaveAttribute('aria-pressed', 'true');
  await expect(row).toHaveCount(0);
  await page.getByRole('button', {name:'Vertaald', exact:true}).click();
  await expect(row).toContainText('8 van 8 teksten vertaald');
  await row.getByRole('link',{name:/Openen · Op weg naar werk/}).click();
  await expect(field).toHaveValue('Erster Schritt');
  await expect(page.locator('[data-field-key="startPage.title"] textarea')).toHaveValue('Hallo');
});

test('older Dutch wording never fills an empty German original on the course page', async ({academyPage: page, academyOrigin, request}) => {
  const create = await request.post(academyOrigin + '/api/elearning/expeditions', {
    headers, data: {title:'Uit de praktijk', defaultLanguage:'de', enabledLanguages:['nl','de'],
      startPage: {routeTitle: {de:'',nl:'Verouderde route',_review:{nl:true}}}},
  });
  expect(create.status()).toBe(201);
  const {id} = (await create.json()).expedition;
  await page.goto(academyOrigin + '/expedities/' + id + '#vertalingen');
  const table = page.locator('#xc-translation-rows');
  await expect(table.getByText('Geen eigen brontekst')).toBeVisible();
  await expect(table).not.toContainText('Verouderde route');
  await expect(table.getByRole('link',{name:/Verouderde route/})).toHaveCount(0);
  await expect(table.getByRole('link',{name:/Vertalen · Tekst [0-9]+/})).toBeVisible();
});

test('one remaining count covers blank and older text, and keeps the original when a suggestion is used', async ({academyPage: page, academyOrigin, request}) => {
  const title = 'Samen onderweg';
  const create = await request.post(academyOrigin + '/api/elearning/expeditions', {
    headers, data: {title, defaultLanguage: 'nl', enabledLanguages: ['nl','de'],
      startPage: { title: {nl: 'Welkom terug', de: 'Willkommen', _review:{de:true}}, subtitle: {nl: 'Vertrek'} }},
  });
  expect(create.status()).toBe(201);
  const {id} = (await create.json()).expedition;
  const api = academyOrigin + '/api/elearning/expeditions/' + id;
  await page.goto(academyOrigin + '/vertalingen');
  const row = page.getByRole('row').filter({ hasText: title });
  await expect(row).toContainText('6 van 8 teksten vertaald');
  await row.getByRole('link', {name:/2 teksten te vertalen/}).click();
  await expect(page.locator('.el-tr-row')).toHaveCount(2);
  const field = page.locator('[data-field-key="startPage.title"]');
  await expect(field.locator('textarea')).toHaveValue('');
  await expect(field).toContainText('Willkommen');
  const saved = page.waitForResponse(api + '/translations');
  await field.getByRole('button', {name:'Vorige vertaling gebruiken'}).click();
  expect((await saved).ok()).toBeTruthy();
  await page.getByRole('link', {name:'Terug naar Vertalingen'}).click();
  await expect(row).toContainText('7 van 8 teksten vertaald');
  await row.getByRole('link', {name:/1 tekst te vertalen/}).click();
  await expect(page.locator('.el-tr-row')).toHaveCount(1);
  await expect(page.locator('[data-field-key="startPage.subtitle"] textarea')).toHaveValue('');
  const {expedition} = await (await request.get(api, {headers})).json();
  expect(expedition.startPage.title).toMatchObject({nl:'Welkom terug',de:'Willkommen'});
});
