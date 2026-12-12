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

test('dashboard filters, statistics and keyboard course links use one overview request per period', async ({page,academyOrigin}) => {
  const reads=[];
  await page.route('**/api/academy/overview*',route => {
    const params = new URL(route.request().url()).searchParams;
    reads.push(params);
    const week = params.get('days') === '7' ? {current:{...totals,sessions:3,medianSeconds:null},previous:{...totals,sessions:1,medianSeconds:null}} : {};
    return route.fulfill({json:overview([course('pijn','Pijn begrijpen'),course('bewegen','Weer bewegen')],week)});
  });
  await page.goto(academyOrigin);
  await expect(page.locator('.ao-metric-big')).toHaveText('58%');
  await expect(page.locator('.ao-split-counts')).toContainText('nog bezig');
  const cards = page.locator('#ao-kpis');
  // The completion rate has its own card, so it is not repeated among the figures beside it.
  await expect(cards.getByRole('button')).toHaveCount(3);
  await expect(cards.locator('[data-metric="completion"]')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Voltooiingsgraad 58% · 7 afgerond, 5 nog bezig · 0 pp t.o.v. vorige periode' })).toHaveAttribute('aria-pressed', 'false');
  await expect(cards.getByRole('button', {name:/Gestarte sessies/})).toContainText('+4 t.o.v. vorige periode');
  await expect(cards.locator('svg,canvas,img,[role="img"]')).toHaveCount(0);
  await expect(page.getByText('De tekeningen maakten het duidelijk.')).toBeVisible();
  await page.getByRole('button',{name:'7 dagen',exact:true}).click();
  await expect(page).toHaveURL(/days=7/);
  await expect(page.locator('#ao-rows tr')).toHaveCount(2);
  expect(reads.map(q=>q.get('days'))).toEqual([null,'7']);
  await expect(cards.getByRole('button',{name:/Gestarte sessies/})).toContainText('+2 t.o.v. vorige periode');
  // A figure without an earlier value has no comparison line instead of a repeated "no data" text.
  await expect(cards.getByRole('button',{name:/Mediane actieve tijd/})).not.toContainText('t.o.v.');
  await expect(page.getByText('Geen vergelijkingsgegevens')).toHaveCount(0);
  await page.getByRole('button',{name:'Routes tonen'}).click();
  await expect(page.locator('#ao-rows [role="img"]')).toHaveCount(2);
  const links=page.locator('#ao-rows .ao-course-link');
  await links.first().focus();
  await page.keyboard.press('j');
  await expect(links.nth(1)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/expedities\/bewegen$/);
});

test('the custom period stays selected when its date picker closes', async ({page,academyOrigin}) => {
  await page.route('**/api/academy/overview*', route => route.fulfill({json:overview([course('pilot','Pilot')])}));
  await page.goto(academyOrigin + '/?from=2026-11-01&to=2026-11-28');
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
  await expect(page.getByRole('link',{name:'Te controleren (1) · DE · Gesunde Bewegung'})).toHaveAttribute('href','/expedities/pilot/bewerken?modus=vertalen&taal=de&filter=controleren');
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


test('authors can review pending translations and see their own private cover after sorting', async ({page,academyOrigin}) => {
  const courses = [course('alpha','Alfa','owner'),course('beta','Beta','edit'),course('done','Klaar','owner')];
  courses[0].coverMedia = {kind:'asset',assetId:'uploaded-cover'};
  courses[2].languageCoverage.de.needsReview = 0;
  const requests = [];
  await page.route('**/api/academy/overview*',route=>route.fulfill({json:overview(courses)}));
  await page.route('**/api/elearning/expeditions/alpha/assets/uploaded-cover',route=>{
    requests.push(route.request().headers().authorization);
    return route.fulfill({contentType:'image/png',body:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3xUAAAAASUVORK5CYII=','base64')});
  });
  await page.goto(academyOrigin);
  for (const {id,title} of courses.slice(0,2)) {
    await expect(page.getByRole('link',{name:'Te controleren (1) · DE · '+title})).toHaveAttribute('href','/expedities/'+id+'/bewerken?modus=vertalen&taal=de&filter=controleren');
  }
  await expect(page.getByRole('row').filter({hasText:'Klaar'}).getByRole('link',{name:/Te controleren/})).toHaveCount(0);
  const image = page.getByRole('link',{name:'Alfa',exact:true}).locator('img');
  await image.scrollIntoViewIfNeeded();
  await expect.poll(()=>image.evaluate(img => img.currentSrc.startsWith('blob:') && img.naturalWidth)).toBe(1);
  await page.getByRole('button',{name:'Expeditie',exact:true}).click();
  await expect.poll(()=>image.evaluate(img => img.currentSrc.startsWith('blob:') && img.naturalWidth)).toBe(1);
  expect(requests).toEqual(['Bearer academy-preview-token']);
});

test('five populated course rows fit beneath the summary at desktop size', async ({page,academyOrigin}) => {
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
  await page.goto(academyOrigin);
  await expect(page.locator('#ao-completion')).toContainText('3 nog bezig');
  await page.locator('[data-metric="completion"]').click();
  await expect(page.locator('#ao-rows')).toContainText('Net gestart');
  await expect(page.locator('#ao-rows')).not.toContainText('Alleen bijeenkomst');
  courses = [live];
  current = live.metrics;
  await page.reload();
  await expect(page.locator('#ao-completion')).toContainText('geen zelfstandig gestarte sessies');
});

test('a long course name in the participation chart keeps its count on the first line', async ({page,academyOrigin}) => {
  const long = { ...course('lang', 'Rugklachten op de werkvloer en wat een team samen kan doen om weer goed te bewegen'), metrics: { ...totals, sessions: 6 } };
  const short = { ...course('kort', 'Pijn'), metrics: { ...totals, sessions: 7 } };
  await page.setViewportSize({ width: 1512, height: 982 });
  await page.route('**/api/academy/overview*', route => route.fulfill({ json: overview([short, long]) }));
  await page.goto(academyOrigin);
  const label = page.locator('.ao-distribution-label').filter({ hasText: 'Rugklachten' });
  const [name, count] = await label.evaluate(row => [...row.children].map(part => part.getBoundingClientRect().toJSON()));
  expect(name.height).toBeGreaterThan(count.height * 1.5);
  expect(Math.abs(name.top - count.top)).toBeLessThan(4);
  expect(count.left).toBeGreaterThanOrEqual(name.right);
});
