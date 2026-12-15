const { test, expect, prepareAcademyPage } = require('./helpers/academy-preview');

const totals = {sessions: 12, ownPaceSessions: 12, completed: 7, completion: 58.3, measured: 6, medianSeconds: 270, active: 2};
const course = (id,title,role='owner') => ({id,title,role,enabledLanguages:['nl','de'],defaultLanguage:'nl',
  languageCoverage:{nl:{translated:10,total:10},de:{translated:5,total:10,needsReview:1}},
  stations:[{title:{nl:'Start'},steps:3}],estimate:12,updatedAt:1787350000,metrics:totals,owner:'studio@example.test',shareEnabled:true});
function overview(courses, extras={}) {
  return {canCreate:true,studioAdmin:true,period:{from:'2026-11-01',to:'2026-11-28'},courses,
    cohorts:['default','onderzoek'],current:totals,previous:{...totals,sessions:8},
    feedback:[{id:'pijn',title:'Pijn begrijpen',comment:'De tekeningen maakten het duidelijk.',at:1787350000}],...extras};
}
test.beforeEach(async ({page,academyOrigin}) => {
  await prepareAcademyPage(page,academyOrigin);
  await page.route('**/api/academy/preferences',route=>route.fulfill({json:{language:null}}));
});

test('first-run templates create a private Dutch expedition and open its editor', async ({page,academyOrigin}) => {
  await page.route('**/api/academy/overview*',route=>route.fulfill({json:overview([])}));
  const bodies=[];
  await page.route('**/api/elearning/expeditions',route => {
    bodies.push(route.request().postDataJSON());
    return route.fulfill({status:201,json:{expedition:{id:'nieuwe-route'}}});
  });
  await page.goto(academyOrigin);
  await expect(page.getByRole('heading',{name:'Nog geen expedities'})).toBeVisible();
  await expect(page.locator('[data-preset]')).toHaveCount(3);
  await page.getByRole('button',{name:/Drie stations/}).click();
  await expect(page).toHaveURL(/\/expedities\/nieuwe-route\/bewerken$/);
  expect(bodies).toHaveLength(1);
  expect(bodies[0].defaultLanguage).toBe('nl');
  expect(bodies[0].modules).toHaveLength(3);
});

test('results filters, statistics and keyboard course links use one overview request per period', async ({page,academyOrigin}) => {
  const reads=[];
  await page.route('**/api/academy/overview*',route => {
    const params = new URL(route.request().url()).searchParams;
    reads.push(params);
    const week = params.get('days') === '7' ? {current:{...totals,sessions:3,medianSeconds:null},previous:{...totals,sessions:1,medianSeconds:null}} : {};
    return route.fulfill({json:overview([course('pijn','Pijn begrijpen'),course('bewegen','Weer bewegen')],week)});
  });
  await page.goto(academyOrigin + '/resultaten');
  await expect(page.locator('#ao-completion .ao-metric-big')).toHaveText('58%');
  await expect(page.locator('#ao-completion .ao-split-counts')).toContainText('nog bezig');
  const cards = page.locator('#ao-kpis');
  // The completion rate has its own card, so it is not repeated among the figures beside it.
  await expect(cards.getByRole('button')).toHaveCount(3);
  await expect(cards.locator('[data-metric="completion"]')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Voltooiingsgraad 58% · 7 afgerond, 5 nog bezig · 0 pp t.o.v. vorige periode' })).toHaveAttribute('aria-pressed', 'false');
  await expect(cards.getByRole('button', {name:/Gestarte sessies/})).toContainText('+4 t.o.v. vorige periode');
  await expect(cards.locator('svg,canvas,img,[role="img"]')).toHaveCount(0);
  await expect(page.getByText('De tekeningen maakten het duidelijk.')).toBeVisible();
  await page.locator('#ao-period-toggle').click();
  await page.getByRole('button',{name:'7 dagen',exact:true}).click();
  await expect(page).toHaveURL(/days=7/);
  await expect(page.locator('#ao-rows tr')).toHaveCount(2);
  expect(reads.map(q=>q.get('days'))).toEqual([null,'7']);
  await expect(cards.getByRole('button',{name:/Gestarte sessies/})).toContainText('+2 t.o.v. vorige periode');
  // A figure without an earlier value has no comparison line instead of a repeated "no data" text.
  await expect(cards.getByRole('button',{name:/Mediane actieve tijd/})).not.toContainText('t.o.v.');
  await expect(page.getByText('Geen vergelijkingsgegevens')).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Routes tonen'})).toHaveCount(0);
  await expect(page.locator('#ao-rows .ao-distribution progress')).toHaveCount(2);
  const links=page.locator('#ao-rows .ao-course-link');
  await links.first().focus();
  await page.keyboard.press('j');
  await expect(links.nth(1)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/expedities\/bewegen\/resultaten\?van=resultaten&days=7$/);
});

test('a saved overview link opens results and a custom period stays selected after closing its date picker', async ({page,academyOrigin}) => {
  await page.route('**/api/academy/overview*', route => route.fulfill({json:overview([course('pilot','Pilot')])}));
  await page.goto(academyOrigin + '/?from=2026-11-01&to=2026-11-28');
  await expect(page).toHaveURL(/\/resultaten\?from=/);
  const custom = page.getByRole('button', {name:'Aangepast'});
  const week = page.getByRole('button', {name:'7 dagen', exact:true});
  await expect(custom).toHaveAttribute('aria-expanded', 'true');
  await expect(custom).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await expect(custom).toBeFocused();
  await expect(custom).toHaveAttribute('aria-expanded', 'false');
  await expect(custom).toHaveAttribute('aria-pressed', 'true');
  await week.click();
  await expect(week).toHaveAttribute('aria-pressed', 'true');
  await expect(custom).toHaveAttribute('aria-pressed', 'false');
  await custom.click();
  await page.locator('#ao-dates button[type="submit"]').click();
  await expect(page).toHaveURL(/from=2026-11-01/);
  await expect(custom).toHaveAttribute('aria-expanded', 'false');
  await expect(custom).toHaveAttribute('aria-pressed', 'true');
});

test('the signed-in account button still identifies the settings it opens', async ({page,academyOrigin}) => {
  await page.route('**/api/academy/overview*', route => route.fulfill({json:overview([])}));
  await page.goto(academyOrigin);
  const settings = page.getByRole('button', {name:/Studio.*Instellingen/});
  await settings.click();
  await expect(settings).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByRole('link', {name:'Privacy',exact:true})).toBeVisible();
});

test('translator home, pending state, retry and a course-free invited account', async ({page,academyOrigin}) => {
  let reads=0;
  const t=course('pilot','Gesunde Bewegung','translate'); delete t.metrics;
  await page.route('**/api/academy/overview*',async route => {
    reads++;
    if (reads===1) return route.fulfill({status:503,json:{}});
    return route.fulfill({json:overview(reads===2 ? [t] : [],{canCreate:false,studioAdmin:false})});
  });
  await page.goto(academyOrigin);
  await page.getByRole('button',{name:'Opnieuw proberen'}).click();
  await expect(page.getByRole('heading',{name:'Mijn vertaalopdrachten'})).toBeVisible();
  await expect(page.getByRole('heading',{name:'Recente feedback'})).toBeHidden();
  await expect(page.getByRole('link',{name:'Gesunde Bewegung',exact:true})).toBeVisible();
  await expect(page.getByRole('link',{name:'DE · 6 teksten te vertalen · Gesunde Bewegung'})).toHaveAttribute('href','/expedities/pilot/bewerken?modus=vertalen&taal=de&filter=untranslated');
  await page.reload();
  await expect(page.getByRole('heading',{name:'Toegang op uitnodiging'})).toBeVisible();
  await expect(page.locator('[data-preset]').first()).toBeHidden();
});

test('an admin can dismiss the archived-language notice for previously translated courses', async ({page,academyOrigin}) => {
  const legacy = course('historisch','Historische expeditie');
  legacy.enabledLanguages.push('en');
  legacy.languageCoverage.en = {translated:2,total:3};
  await page.route('**/api/academy/overview*',route=>route.fulfill({json:overview([legacy,course('nieuw','Nieuwe expeditie')])}));
  await page.goto(academyOrigin);
  const archive = page.getByRole('region',{name:'Eerder gemaakte Engelse vertalingen'});
  await expect(archive.getByRole('link')).toHaveCount(1);
  await expect(archive.getByRole('link',{name:'Historische expeditie'})).toHaveAttribute('href','/expedities/historisch');
  await archive.getByRole('button',{name:'Melding verbergen'}).click();
  await expect(archive).toBeHidden();
  await page.reload();
  await expect(page.locator('#ao-courses').getByRole('link',{name:'Nieuwe expeditie',exact:true})).toBeVisible();
  await expect(archive).toBeHidden();
});


test('authors can continue translations, preview each course and see their own private cover after sorting', async ({page,academyOrigin,browserName}) => {
  const courses = [course('alpha','Alfa','owner'),course('beta','Beta','edit'),course('done','Klaar','owner')];
  courses[0].coverMedia = {kind:'asset',assetId:'uploaded-cover'};
  courses[2].languageCoverage.de = {translated:10, total:10};
  const requests = [];
  // WebKit sends our own blob URLs through the network filter as well.
  await page.route('blob:' + academyOrigin + '/**',route => route.continue());
  await page.route('**/api/academy/overview*',route=>route.fulfill({json:overview(courses)}));
  await page.route('**/api/elearning/expeditions/alpha/assets/uploaded-cover',route=>{
    requests.push(route.request().headers().authorization);
    return route.fulfill({contentType:'image/png',body:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgXSX/HwADVAHOnf4d3gAAAABJRU5ErkJggg==','base64')});
  });
  await page.goto(academyOrigin);
  for (const {id,title} of courses.slice(0,2)) {
    await expect(page.getByRole('link',{name:'DE · 6 teksten te vertalen · '+title})).toHaveAttribute('href','/expedities/'+id+'/bewerken?modus=vertalen&taal=de&filter=untranslated');
  }
  await expect(page.getByRole('row').filter({hasText:'Klaar'}).getByRole('link',{name:/te vertalen/})).toHaveCount(0);
  const preview = page.getByRole('link', {name:'Voorbeeld · Alfa'});
  await expect(preview).toHaveAttribute('href','/expedities/alpha/bewerken?modus=voorbeeld');
  await expect(preview.locator('svg')).toBeVisible();
  expect(await preview.evaluate(link => parseFloat(getComputedStyle(link).borderTopWidth))).toBeGreaterThan(0);
  await preview.focus();
  await page.keyboard.press(browserName === 'webkit' && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab');
  await expect(page.getByRole('link',{name:'Editor openen · Alfa'})).toBeFocused();
  const image = page.getByRole('link',{name:'Alfa',exact:true}).locator('img');
  await image.scrollIntoViewIfNeeded();
  await expect.poll(()=>image.evaluate(img => img.currentSrc.startsWith('blob:') && img.naturalWidth)).toBe(1);
  await page.getByRole('button',{name:'Expeditie',exact:true}).click();
  await expect.poll(()=>image.evaluate(img => img.currentSrc.startsWith('blob:') && img.naturalWidth)).toBe(1);
  expect(requests).toEqual(['Bearer academy-preview-token']);
});

test('five recent expeditions fit with their actions at desktop size', async ({page,academyOrigin}) => {
  await page.setViewportSize({width:1440,height:900});
  const courses = ['Pijn begrijpen','Bewegen met vertrouwen','Slapen en rust','Herstelmomenten','Ruimte voor adem']
    .map((title,i) => course(String(i),title));
  await page.route('**/api/academy/overview*',route => route.fulfill({json:overview(courses)}));
  await page.goto(academyOrigin);
  const fifth = page.locator('#ao-rows tr').nth(4);
  await expect(fifth).toBeVisible();
  const row = await fifth.boundingBox();
  expect(row.y + row.height).toBeLessThanOrEqual(900);
});

test('completion counts self-paced sessions and includes zero completion in the metric filter', async ({ page, academyOrigin }) => {
  const mixed = { ...course('mixed', 'Gemengde route'), metrics: { ...totals, sessions: 8, ownPaceSessions: 2, completed: 1, completion: 50 } };
  const zero = { ...course('zero', 'Net gestart'), metrics: { ...totals, sessions: 2, ownPaceSessions: 2, completed: 0, completion: 0 } };
  const live = { ...course('live', 'Alleen bijeenkomst'), metrics: { ...totals, sessions: 3, ownPaceSessions: 0, completed: 0, completion: null } };
  let courses = [mixed, zero, live];
  let current = { ...totals, sessions: 13, ownPaceSessions: 4, completed: 1, completion: 25 };
  await page.route('**/api/academy/overview*', route => route.fulfill({ json: overview(courses, { current }) }));
  await page.goto(academyOrigin + '/resultaten');
  await expect(page.locator('#ao-completion')).toContainText('3 nog bezig');
  await page.locator('[data-metric="completion"]').click();
  await expect(page.locator('#ao-rows')).toContainText('Net gestart');
  await expect(page.locator('#ao-rows')).not.toContainText('Alleen bijeenkomst');
  courses = [live];
  current = live.metrics;
  await page.reload();
  await expect(page.locator('#ao-completion')).toContainText('Geen zelfstandige sessies');
});

test('a long course name wraps without pushing the participation count off screen', async ({page,academyOrigin}) => {
  const long = { ...course('lang', 'Rugklachten op de werkvloer en wat een team samen kan doen om weer goed te bewegen'), metrics: { ...totals, sessions: 6 } };
  const short = { ...course('kort', 'Pijn'), metrics: { ...totals, sessions: 7 } };
  await page.setViewportSize({ width: 1512, height: 982 });
  await page.route('**/api/academy/overview*', route => route.fulfill({ json: overview([short, long]) }));
  await page.goto(academyOrigin + '/resultaten');
  const label = page.getByRole('row').filter({ hasText: 'Rugklachten' });
  const name = await label.locator('.ao-course-link').boundingBox();
  const count = await label.locator('.ao-distribution').boundingBox();
  expect(name.height).toBeGreaterThan(count.height * 1.5);
  expect(count.x).toBeGreaterThanOrEqual(name.x + name.width);
  expect(count.x + count.width).toBeLessThan(1512);
  await expect(label.locator('.ao-distribution')).toHaveText('6');
});

test('home opens work directly without loading a period, analytics or a duplicate library link', async ({page,academyOrigin}) => {
  const author = course('a','De eerste stap');
  const translator = course('b','Naar buiten','translate');
  const reads=[];
  await page.route('**/api/academy/overview*',route => {
    reads.push(new URL(route.request().url()).searchParams.get('view'));
    return route.fulfill({ json: overview([author, translator]) });
  });
  await page.goto(academyOrigin);
  const main = page.getByRole('main');
  await expect(main.getByRole('link',{name:'De eerste stap',exact:true})).toBeVisible();
  expect(reads).toEqual(['work']);
  await expect(main.getByRole('link',{name:'Alle expedities',exact:true})).toHaveCount(0);
  await expect(main.getByRole('button',{name:/Routes tonen|30 dagen/})).toHaveCount(0);
  await expect(main.getByText('Gestarte sessies')).toHaveCount(0);
  await expect(main.getByRole('link',{name:'Editor openen · De eerste stap'})).toHaveAttribute('href','/expedities/a/bewerken');
  await expect(main.getByRole('link',{name:'Vertalen · Naar buiten',exact:true})).toHaveAttribute('href','/expedities/b/bewerken?modus=vertalen&taal=de');
  await expect(main.getByRole('link',{name:'Editor openen · Naar buiten'})).toHaveCount(0);
});

test('results keep selected filters in this tab, pass them to reports and discard slow older responses', async ({page,academyOrigin}) => {
  const hybrid = {...course('hybrid','Vrij bewegen'),deliveryMode:'hybrid'};
  const self = course('self','Eigen tempo');
  let release;
  await page.route('**/api/academy/overview*',async route => {
    const params = new URL(route.request().url()).searchParams;
    if (params.get('days') === '7') await new Promise(resolve => { release = resolve; });
    const courses = params.get('kind') === 'live' ? [hybrid, {...self,metrics:{sessions:0}}] : [hybrid,self];
    const current = {...totals,sessions:params.get('days') === '7' ? 77 : params.get('days') === '90' ? 90 : 30};
    return route.fulfill({json:overview(courses,{current})});
  });
  await page.goto(academyOrigin+'/resultaten');
  await page.locator('#ao-period-toggle').click();
  const week = page.getByRole('button',{name:'7 dagen',exact:true});
  await expect(week).toBeVisible();
  await week.click();
  await expect.poll(() => typeof release).toBe('function');
  try {
    await expect(week).toHaveAttribute('aria-pressed','true');
    await page.getByRole('button',{name:'90 dagen',exact:true}).click();
    await expect(page.locator('[data-metric=sessions] strong')).toHaveText('90');
  } finally { release(); }
  await page.getByRole('button',{name:'Interactieve presentatie',exact:true}).click();
  await expect(page.locator('#ao-rows tr')).toHaveCount(1);
  await expect(page.locator('[data-metric=sessions] strong')).toHaveText('90');
  const route = page.getByRole('link',{name:'Vrij bewegen',exact:true});
  const href = new URL(await route.getAttribute('href'), academyOrigin);
  expect(href.pathname).toBe('/expedities/hybrid/resultaten');
  expect(Object.fromEntries(href.searchParams)).toEqual({van:'resultaten',days:'90',kind:'live'});
  await page.goto(academyOrigin+'/resultaten');
  await expect(week).toHaveAttribute('aria-pressed','false');
  await expect(page.getByRole('button',{name:'90 dagen',exact:true})).toHaveAttribute('aria-pressed','true');
  await expect(page.getByRole('button',{name:'Interactieve presentatie',exact:true})).toHaveAttribute('aria-pressed','true');
  await expect(page.locator('#ao-rows tr')).toHaveCount(1);
});

test('the mobile comparison remembers the chosen group and local search without sending the search term', async ({page,academyOrigin}) => {
  await page.setViewportSize({width:360,height:800});
  const reads=[];
  await page.route('**/api/academy/overview*',route => {
    reads.push(new URL(route.request().url()).searchParams);
    return route.fulfill({ json: overview([course('a','De eerste stap'),course('b','Ruimte voor adem')]) });
  });
  await page.goto(academyOrigin + '/resultaten');
  await page.locator('#ao-filters .app-select-button').click();
  await page.getByRole('option',{name:'onderzoek'}).click();
  await expect(page.locator('#ao-rows .ao-course-link').first()).toHaveAttribute('href',/cohort=onderzoek/);
  const search = page.locator('#ao-search');
  const controls = page.locator('.ao-order');
  expect(await search.evaluate(input => parseFloat(getComputedStyle(input).fontSize))).toBeGreaterThanOrEqual(16);
  expect(Math.abs((await search.boundingBox()).width - (await controls.boundingBox()).width)).toBeLessThan(2);
  await search.fill('adem');
  await expect(page.locator('#ao-rows tr')).toHaveCount(1);
  await page.locator('[data-metric="medianSeconds"]').click();
  await page.goto(academyOrigin + '/resultaten');
  await expect(search).toHaveValue('adem');
  await expect(page.locator('#ao-filters .app-select-button')).toHaveText('onderzoek');
  await expect(page.locator('[data-metric="medianSeconds"]')).toHaveAttribute('aria-pressed','true');
  await expect(page.locator('#ao-rows tr')).toHaveCount(1);
  await expect(page.locator('#ao-rows')).toContainText('Ruimte voor adem');
  expect(reads.map(query => query.get('cohort'))).toEqual([null,'onderzoek','onderzoek']);
  expect(reads.join()).not.toContain('adem');
  await page.locator('#ao-clear-metric').click();
  await search.fill('geen enkele titel');
  await page.locator('#ao-show-all').click();
  await expect(search).toHaveValue('');
  await expect(search).toBeFocused();
  await expect(page.locator('#ao-rows tr')).toHaveCount(2);
});

test('browser Back restores a search and metric after selecting the group before the period', async ({page,academyOrigin}) => {
  await page.route('**/api/academy/overview*',route =>
    route.fulfill({ json: overview([course('a','De eerste stap'),course('b','Ruimte voor adem')]) }));
  await page.goto(academyOrigin + '/resultaten');
  await page.locator('#ao-filters .app-select-button').click();
  await page.getByRole('option',{name:'onderzoek'}).click();
  await page.locator('#ao-filters button[data-kind=self]').click();
  await page.locator('#ao-period-toggle').click();
  await page.locator('#ao-filters button[data-days="7"]').click();
  const search = page.locator('#ao-search');
  await search.fill('adem');
  const sessions = page.locator('[data-metric="sessions"]');
  await sessions.click();
  const report = page.locator('#ao-rows .ao-course-link');
  await expect(report).toHaveCount(1);
  await report.click();
  await expect(page).toHaveURL(/\/expedities\/b\/resultaten/);
  await page.goBack();
  await expect(sessions).toHaveAttribute('aria-pressed','true');
  await expect(search).toHaveValue('adem');
  await expect(report).toHaveCount(1);
  await expect(report).toHaveText('Ruimte voor adem');
});

test('completion highlights only a group whose self-paced sessions all finished', async ({page,academyOrigin}) => {
  let completed = 0;
  await page.route('**/api/academy/overview*',route => {
    const current = {...totals,completed,completion:100 * completed / totals.ownPaceSessions};
    return route.fulfill({ json: overview([{...course('a','Start'),metrics:current}],{current}) });
  });
  for (completed of [0,6,12]) {
    await page.goto(academyOrigin + '/resultaten');
    const card = page.locator('#ao-completion button');
    await expect(card.locator('strong')).toHaveText((100 * completed / totals.ownPaceSessions) + '%');
    const neutral = await page.locator('[data-metric="sessions"]').evaluate(button => getComputedStyle(button).backgroundColor);
    const background = await card.evaluate(button => getComputedStyle(button).backgroundColor);
    expect(background === neutral).toBe(completed !== totals.ownPaceSessions);
  }
});

test('a collecting course with no answers needs no setup and a filtered view offers a reset', async ({page,academyOrigin}) => {
  const current = {...totals,sessions:0,ownPaceSessions:0,completed:0,measured:0};
  const item = {...course('fresh','Begin'),metrics:current,shareEnabled:true,collectResponses:true};
  await page.route('**/api/academy/overview*',route=>route.fulfill({ json:overview([item],{current,previous:current}) }));
  await page.goto(academyOrigin + '/resultaten');
  const panel = page.locator('#ao-no-sessions');
  await expect(panel).toContainText('Je verzamelt antwoorden');
  await expect(panel).not.toContainText('Delen en toegang');
  const period = page.locator('#ao-period-toggle');
  await period.click();
  await page.getByRole('button',{name:'7 dagen',exact:true}).click();
  await panel.getByRole('button',{name:'Wis filters'}).click();
  await expect(panel).toContainText('Je verzamelt antwoorden');
  await expect(page).toHaveURL(academyOrigin + '/resultaten');
  await period.click();
  await expect(page.locator('#ao-period')).toBeHidden();
  await page.emulateMedia({reducedMotion:'reduce'});
  await period.click();
  await expect(page.locator('#ao-period')).toBeVisible();
  expect(await page.locator('#ao-period').evaluate(node=>node.getAnimations().length)).toBe(0);
});

test('equal meetings stay distinguishable from the results list to the selected report', async ({page,academyOrigin}) => {
  const item = course('route','Pijn begrijpen');
  const ids = ['live-20261215-xyz123', 'live-20261215-abc234'];
  item.activity = ids.map(meeting => ({cohort:'default',meeting,sessions:2,at:1797332400}));
  const meetings = ids.slice().reverse().map(id => ({id,group:'default',participants:2,answered:2,at:1797332400}));
  await page.route('**/api/academy/overview*',route=>route.fulfill({json:overview([item])}));
  await page.route('**/api/elearning/expeditions/route/responses*',route=>route.fulfill({json:{
    expedition:{id:'route',title:item.title,defaultLanguage:'nl',deliveryMode:'presentation',modules:[]},
    meetings,summary:{totalSessions:2,liveSessions:2},stations:[],funnel:[],blockStats:{},weekly:[],
  }}));
  for (const [i,label] of ['Sessie B','Sessie A'].entries()) {
    await page.goto(academyOrigin + '/resultaten');
    const link = page.getByRole('region',{name:'Groepen en sessies'}).getByRole('link').filter({hasText:label});
    await expect(link).toHaveCount(1);
    await expect(link).not.toContainText('live-');
    await link.click();
    expect(new URL(page.url()).searchParams.get('meeting')).toBe(ids[i]);
    await expect(page.locator('#academy-filter-chips')).toContainText(label);
    const names = page.locator('#ac-report-meetings tbody th');
    await expect(names).toHaveCount(2);
    await expect(names.nth(1 - i)).toContainText(label);
    await expect(names.nth(i)).not.toContainText(label);
  }
});

test('results start with groups and meetings across all dates and open each exact selection', async ({page,academyOrigin}) => {
  const item = course('route','Pijn begrijpen');
  item.activity = [
    {cohort:'west',name:'Team West',sessions:12,completed:8,medianSeconds:1039,at:1755662400},
    {cohort:'west',name:'Team West',meeting:'live-20261215-abc234',sessions:23,at:1797332400,presentationSeconds:2421},
  ];
  const payload = overview([item],{period:{all:true,from:'2026-11-16',to:'2026-12-15'},cohorts:['west'],cohortNames:{west:'Team West'}});
  await page.route('**/api/academy/overview*',route=>route.fulfill({json:payload}));
  await page.goto(academyOrigin + '/resultaten');
  const list = page.getByRole('region',{name:'Groepen en sessies'});
  await expect(list).toBeVisible();
  await expect(page.getByRole('button',{name:'7 dagen',exact:true})).toBeHidden();
  const links = list.getByRole('link');
  await expect(links).toHaveCount(2);
  await expect(links.first()).toContainText('Team West');
  await expect(links.first()).toContainText('23 deelnemers');
  await expect(links.first()).toContainText('40:21');
  await expect(links.last()).toContainText('8 afgerond');
  await expect(links.last()).toContainText('17:19');
  for (const [link,kind] of [[links.first(),'live'],[links.last(),'self']]) {
    const url = new URL(await link.getAttribute('href'), academyOrigin);
    expect(url.pathname).toBe('/expedities/route/resultaten');
    expect(Object.fromEntries(url.searchParams)).toEqual({van:'resultaten',cohort:'west',kind,...(kind==='live'?{meeting:'live-20261215-abc234'}:{})});
  }
  await expect(page.locator('#ao-cohort option[value=west]')).toHaveText('Team West');
});

test('older sessions stay searchable on a phone and filters survive returning to results', async ({page,academyOrigin}) => {
  await page.setViewportSize({width:360,height:800});
  const item = course('route','Pijn begrijpen');
  item.activity = Array.from({length:8},(_,index) => ({
    cohort:'groep-' + index,name:'Groep ' + index,sessions:12,completed:index,medianSeconds:null,at:1755662400-index,
  }));
  const reads=[];
  await page.route('**/api/academy/overview*',route=>{
    reads.push(route.request().url());
    return route.fulfill({json:overview([item])});
  });
  await page.goto(academyOrigin + '/resultaten?days=90');
  const list = page.getByRole('region',{name:'Groepen en sessies'});
  const links = list.getByRole('link');
  await expect(links).toHaveCount(6);
  const groupButton = page.locator('#ao-filters .app-select-button');
  expect((await groupButton.boundingBox()).height).toBeGreaterThanOrEqual(44);
  await list.getByRole('button',{name:/Meer tonen/}).click();
  await expect(links).toHaveCount(8);
  await expect(links.nth(6)).toBeFocused();
  const search = list.getByRole('searchbox');
  await search.fill('groep 9');
  await expect(links).toHaveCount(0);
  await list.getByRole('button',{name:'Filter verwijderen'}).click();
  await expect(search).toBeFocused();
  await search.fill('groep 7');
  await expect(links).toHaveCount(1);
  await expect(links).toContainText('Niet gemeten');
  await expect(links).toHaveAttribute('href',/days=90&cohort=groep-7&kind=self/);
  expect(reads).toHaveLength(1);
  await links.click();
  await page.goBack();
  await expect(search).toHaveValue('groep 7');
  await expect(links).toHaveCount(1);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
});

test('a large history offers a shorter period and hides personal estimates for live-only results', async ({page,academyOrigin}) => {
  const item={...course('route','Pijn begrijpen'),deliveryMode:'presentation'};
  item.activity = [{cohort:'default',sessions:23,at:1797332400,meeting:'live-20261215-abc234'}];
  item.metrics = {...totals,sessions:23,ownPaceSessions:0,completed:0,completion:null,measured:0,medianSeconds:null};
  await page.route('**/api/academy/overview*',route=>{
    if (!new URL(route.request().url()).searchParams.has('days')) return route.fulfill({status:422,json:{error_code:'report_too_large'}});
    return route.fulfill({json:overview([item],{current:item.metrics,previous:{sessions:0}})});
  });
  await page.goto(academyOrigin + '/resultaten');
  await expect(page.getByText(/te veel sessies/)).toBeVisible();
  await page.getByRole('button',{name:'7 dagen',exact:true}).click();
  await expect(page.getByRole('region',{name:'Groepen en sessies'})).toContainText('23 deelnemers');
  await expect(page.getByRole('region',{name:'Groepen en sessies'})).toContainText('Zonder groep');
  await expect(page.getByText(/te veel sessies/)).toBeHidden();
  await expect(page.locator('#ao-stats')).not.toContainText('Mediane actieve tijd');
  await expect(page.locator('#ao-rows [data-column=medianSeconds]')).toHaveCount(0);
  await expect(page.locator('#ao-completion')).toBeHidden();
});
