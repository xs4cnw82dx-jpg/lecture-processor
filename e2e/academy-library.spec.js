const { test, expect, prepareAcademyPage } = require('./helpers/academy-preview');

const items = [
  { id:'a', title:'Eerste halte', shareEnabled:true, collectResponses:true },
  { id:'b', title:'Tweede halte', hasPublished:true },
  { id:'c', title:'Derde halte', role:'translate' },
].map(row => ({
  role:'owner', moduleCount:2, stepCount:3, updatedAt:1780000000,
  defaultLanguage:'nl', enabledLanguages:['nl','de'], languageCoverage:{de:{total:10,translated:8,needsReview:2}},
  ...row
}));

test('an author navigates the visible courses, opens permitted actions and checks translated totals', async ({page,academyOrigin}) => {
  await prepareAcademyPage(page,academyOrigin);
  await page.route('**/api/elearning/expeditions',r => r.fulfill({json:{expeditions:items,canCreate:true,studioAdmin:false,folders:[]}}));
  await page.setViewportSize({width:1440,height:900});
  await page.goto(academyOrigin+'/expedities');
  const table = page.getByRole('table', { name:'Expedities' });
  const first = table.getByRole('row').filter({hasText:'Eerste halte'});
  const second = table.getByRole('row').filter({hasText:'Tweede halte'});
  const third = table.getByRole('row').filter({hasText:'Derde halte'});
  const title = row => row.locator('h2 a');
  await expect(first).toContainText('Verzamelt resultaten');
  await expect(second).toContainText('Gepauzeerd');
  await expect(third).toContainText('Concept');
  await expect(first.locator('.el-exp-thumb img')).toHaveAttribute('src',/academy-.*\.webp/);
  await title(first).focus();
  await page.keyboard.press('j');
  await expect(title(second)).toBeFocused();
  await page.keyboard.press('.');
  await expect(second.getByRole('menuitem').first()).toBeFocused();
  await page.keyboard.press('Escape');
  await page.keyboard.press('j');
  await expect(title(third)).toBeFocused();
  await page.keyboard.press('.');
  await expect(third.getByRole('menu')).toHaveCount(0);
  await page.keyboard.press('k');
  await page.keyboard.press('?');
  await expect(page.getByRole('dialog',{name:/Sneltoetsen/})).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(title(second)).toBeFocused();
  await table.getByRole('button',{name:'Expeditie',exact:true}).click();
  await expect(table.locator('tbody tr').first()).toHaveAttribute('data-expedition-row','c');
  const search = page.locator('#el-dash-search');
  await search.fill('j');
  await expect(search).toHaveValue('j');
  await expect(table).toHaveCount(0);
  await search.fill('Tweede');
  await expect(table.locator('tbody tr')).toHaveCount(1);
  const coverage = second.getByRole('button',{name:'DE 60%'});
  await coverage.click();
  await expect(second).toContainText('6 van 10 teksten vertaald');
  await expect(second).not.toContainText('te controleren');
  await coverage.click();
  await page.setViewportSize({width:390,height:844});
  await expect(second).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await title(second).press('Enter');
  await expect(page).toHaveURL(academyOrigin+'/expedities/b');
});

test('only a fully translated language is announced as 100 percent', async ({page,academyOrigin}) => {
  await prepareAcademyPage(page,academyOrigin);
  const expeditions = [0,1].map((needsReview, i) => ({
    ...items[i],languageCoverage:{de:{total:205,translated:205,needsReview}},
  }));
  await page.route('**/api/elearning/expeditions',r => r.fulfill({json:{expeditions,canCreate:true,studioAdmin:false,folders:[]}}));
  await page.goto(academyOrigin+'/expedities');
  await expect(page.getByRole('button',{name:'DE 100%',exact:true})).toHaveCount(1);
  const last = page.getByRole('button',{name:'DE 99%',exact:true});
  await expect(last).toHaveAttribute('title','99%');
  await last.click();
  await expect(page.getByText('DE · 204 van 205 teksten vertaald')).toBeVisible();
});

test('a course goes to the trash first and comes back from there', async ({page,academyOrigin}) => {
  await prepareAcademyPage(page,academyOrigin);
  const trashed = new Map();
  await page.route('**/api/elearning/expeditions',r => r.fulfill({json:{canCreate:true,folders:[],
    expeditions:items.filter(item => !trashed.has(item.id)),
    trash:[...trashed.values()].map(item => ({id:item.id,title:item.title,stepCount:3,trashedAt:1,daysLeft:30}))}}));
  let erased = '', counted = 0;
  await page.route('**/api/academy/courses/*/trash', async route => {
    const request = route.request(), id = new URL(request.url()).pathname.split('/')[4];
    if (request.method() === 'POST') trashed.set(id, items.find(item => item.id === id));
    if (request.method() === 'DELETE') trashed.delete(id);
    if (request.method() === 'GET') {
      counted++;
      return counted === 1 ? route.fulfill({json:{results:17,files:2}}) : route.fulfill({status:503,json:{error:'Tijdelijk niet beschikbaar'}});
    }
    return route.fulfill({json:{ok:true}});
  });
  await page.route('**/api/elearning/expeditions/a', route => { erased = route.request().method(); trashed.delete('a'); return route.fulfill({json:{deleted:true}}); });
  await page.goto(academyOrigin+'/expedities');
  const row = page.locator('[data-expedition-row="a"]');
  const remove = async () => {
    await row.getByRole('button', {name:/^Meer acties voor /}).click();
    await page.getByRole('menuitem',{name:'Naar prullenbak',exact:true}).click();
    const dialog = page.getByRole('dialog', {name:'Naar de prullenbak?'});
    await expect(dialog).toContainText('Je resultaten blijven bewaard');
    await dialog.getByRole('button', {name:'Naar prullenbak'}).click();
    await expect(dialog).toBeHidden();
    await expect(row).toHaveCount(0);
  };
  await expect(page.locator('#ac-trash')).toBeHidden();
  await remove();
  await page.getByRole('button', {name:'Ongedaan maken'}).click();
  await expect(row).toBeVisible();
  await expect(page.locator('#ac-trash')).toBeHidden();

  await remove();
  await page.locator('#ac-trash summary').click();
  await expect(page.locator('#ac-trash')).toContainText('Nog 30 dagen');
  await page.getByRole('button', {name:/^Definitief verwijderen · /}).click();
  const erase = page.getByRole('dialog', {name:'Definitief verwijderen?'});
  const effect = erase.locator('#ac-erase-effect');
  await expect(effect).toContainText('17 opgeslagen resultaten zijn na verwijdering niet meer toegankelijk');
  // Nothing can be erased before the owner ticks the box.
  await expect(erase.getByRole('button', {name:'Definitief verwijderen'})).toBeDisabled();
  await erase.getByRole('checkbox').check();
  await expect(erase.getByRole('button', {name:'Definitief verwijderen'})).toBeEnabled();
  await erase.getByRole('checkbox').uncheck();
  await expect(erase.getByRole('button', {name:'Definitief verwijderen'})).toBeDisabled();
  expect(erased).toBe('');
  await erase.getByRole('button', {name:'Annuleren'}).click();
  await expect(erase).toBeHidden();
  await page.getByRole('button', {name:/^Definitief verwijderen · /}).click();
  await expect(effect).toContainText('alle opgeslagen resultaten verdwijnen');
  await erase.getByRole('checkbox').check();
  await erase.getByRole('button', {name:'Definitief verwijderen'}).click();
  await expect(erase).toBeHidden();
  expect(erased).toBe('DELETE');
  await expect(page.locator('#ac-trash')).toBeHidden();
});

test('an author filters a long folder list with an editable keyboard combobox', async ({page, academyOrigin}) => {
  await prepareAcademyPage(page, academyOrigin);
  const folders = ['Rood','Oranje','Geel','Groen','Blauw licht','Blauw donker','Paars','Grijs'].map((name, i) => ({id:'map-' + i, name}));
  const expeditions = items.map((course, i) => ({...course, role:'owner', folderId: folders[i + 3].id}));
  await page.route('**/api/elearning/expeditions', route => route.fulfill({json:{expeditions, folders, canCreate:true, studioAdmin:false}}));
  await page.goto(academyOrigin + '/expedities');
  const trigger = page.locator('#academy-folder-filter-button');
  await trigger.click();
  const search = page.getByRole('combobox', {name:'Opties doorzoeken'});
  await expect(search).toBeFocused();
  await search.fill('niet gevonden');
  await expect(page.getByRole('status').filter({hasText:'Geen opties gevonden'})).toBeVisible();
  await expect(search).not.toHaveAttribute('aria-activedescendant', /./);
  await search.fill('blauw');
  const list = page.getByRole('listbox');
  await expect(list.getByRole('option')).toHaveCount(2);
  const dark = list.getByRole('option', {name:'Blauw donker'});
  await search.press('ArrowDown');
  await expect(search).toBeFocused();
  await expect(search).toHaveAttribute('aria-activedescendant', await dark.getAttribute('id'));
  await search.press('Enter');
  await expect(trigger).toBeFocused();
  await expect(trigger).toContainText('Blauw donker');
  await expect(page.getByRole('table', {name:'Expedities'}).getByRole('heading')).toHaveText(['Derde halte']);
  await trigger.press('Enter');
  await expect(search).toHaveValue('');
  await search.fill('groen');
  await search.press('Escape');
  await expect(trigger).toBeFocused();
  await expect(trigger).toContainText('Blauw donker');
});

test('quick rename refreshes a conflicting title and confirms the new value before retrying', async ({page, academyOrigin}) => {
  await prepareAcademyPage(page, academyOrigin);
  let title = 'Oude titel';
  const writes = [];
  await page.route('**/api/elearning/expeditions', route => route.fulfill({
    json: {canCreate:true, folders:[], expeditions:[{...items[0], title}]},
  }));
  await page.route('**/api/academy/courses/a/title', route => {
    const body = route.request().postDataJSON();
    writes.push(body);
    if (writes.length === 1) {
      title = 'Intussen gewijzigd';
      return route.fulfill({status:409, json:{error:'De titel is gewijzigd.'}});
    }
    title = body.title;
    return route.fulfill({json:{title}});
  });
  await page.goto(academyOrigin+'/expedities');
  const row = page.locator('[data-expedition-row=a]');
  const rename = async () => {
    await row.getByRole('button', {name:/^Meer acties voor /}).click();
    await page.getByRole('menuitem', {name:'Titel wijzigen'}).click();
  };
  const dialog = page.getByRole('dialog', {name:'Titel wijzigen'});
  const input = dialog.getByRole('textbox');
  const save = dialog.getByRole('button', {name:'Opslaan'});
  await rename();
  await expect(input).toHaveValue('Oude titel');
  await input.fill('Gewenste titel');
  await save.click();
  await expect(dialog).toBeHidden();
  await expect(row).toContainText('Intussen gewijzigd');
  await rename();
  await expect(input).toHaveValue('Intussen gewijzigd');
  await input.fill('Nieuwe titel');
  await save.click();
  await expect(row).toContainText('Nieuwe titel');
  expect(writes).toEqual([
    {title:'Gewenste titel', previousTitle:'Oude titel'},
    {title:'Nieuwe titel', previousTitle:'Intussen gewijzigd'},
  ]);
});
