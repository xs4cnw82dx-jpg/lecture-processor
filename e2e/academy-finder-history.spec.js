const { test, expect } = require('./helpers/academy-preview');

const memberEmail = 'reviewer+west@example.test';
const courseId = 'course-49aa';

test.beforeEach(async ({page, academyOrigin}) => {
  await page.route('**/*', route => new URL(route.request().url()).origin === academyOrigin ? route.continue() : route.abort());
  await page.addInitScript(() => {
    const observers = new Set();
    const user = uid => uid && ({uid, emailVerified:true, getIdToken:async () => uid});
    const auth = {
      currentUser:user(sessionStorage.getItem('fixture-member') || 'member-a'),
      onAuthStateChanged(fn) { observers.add(fn); queueMicrotask(() => fn(this.currentUser)); return () => observers.delete(fn); },
    };
    window.selectFixtureMember = uid => {
      auth.currentUser = user(uid);
      sessionStorage.setItem('fixture-member', uid || '');
      observers.forEach(fn => fn(auth.currentUser));
    };
    let app;
    window.firebase = {
      app() { if (!app) throw new Error('Not initialized'); return app; },
      initializeApp(options) { app = {options}; return app; },
      auth: () => auth,
    };
  });
});

async function showFinder(page) {
  await page.waitForLoadState('load');
  await page.keyboard.press('Control+k');
  const finder = page.getByRole('dialog', {name:'Zoek een pagina'});
  await expect(finder).toBeVisible();
  return finder;
}

function payload(title, admin = true) {
  return {canCreate:admin, studioAdmin:admin, items:title ? [{type:'course',course:courseId,title,role:'owner'}] : [],
    people:admin ? [memberEmail] : []};
}

test('Finder explains an unavailable directory and retries the same search', async ({page, academyOrigin}) => {
  let available = false;
  await page.route('**/api/academy/navigation', route => available
    ? route.fulfill({json:payload('Een besloten wandeling')}) : route.fulfill({status:503, json:{}}));
  await page.goto(academyOrigin + '/expedities');
  const finder = await showFinder(page);
  const search = finder.getByRole('combobox');
  await search.fill('besloten');
  const retry = finder.getByRole('button', {name:'Opnieuw proberen'});
  await expect(retry).toBeVisible();
  await expect(finder.locator('[data-ac-no-results]')).toBeHidden();
  await search.fill('instelling');
  await expect(finder.getByRole('option', {name:'Instellingen', exact:true})).toBeVisible();
  await search.fill('besloten');
  available = true;
  await retry.click();
  await expect(search).toHaveValue('besloten');
  await expect(search).toBeFocused();
  await expect(finder.getByRole('option', {name:'Een besloten wandeling', exact:true})).toBeVisible();
  await expect(retry).toBeHidden();
});

test('Enter opens the course selected before a failed refresh and a delayed retry', async ({page, academyOrigin}) => {
  const items = ['Noord', 'Zuid'].map(name => ({
    type: 'course', course: name.toLowerCase(), title: 'Wandelroute ' + name, role: 'translate',
  }));
  const directory = {canCreate: false, studioAdmin: false, items, people: []};
  let unavailable = false;
  let retryPending;
  let release;
  await page.route('**/api/academy/navigation', async route => {
    if (unavailable) return route.fulfill({status: 503, json: {}});
    if (retryPending) await retryPending;
    await route.fulfill({json: directory});
  });
  await page.goto(academyOrigin + '/expedities');
  const finder = await showFinder(page);
  const query = finder.getByRole('combobox');
  const selected = finder.locator('[role="option"][aria-selected="true"]');
  await query.fill('wandelroute');
  await expect(finder.getByRole('option')).toHaveCount(2);
  await query.press('ArrowDown');
  await query.press('ArrowDown');
  await expect(selected).toHaveText('Wandelroute Zuid');

  unavailable = true;
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  const retry = finder.getByRole('button', {name: 'Opnieuw proberen'});
  await expect(retry).toBeVisible();
  await expect(finder.locator('[data-ac-no-results]')).toBeHidden();
  await expect(selected).toHaveCount(0);
  await retry.click();
  await expect(retry).toBeVisible();

  unavailable = false;
  retryPending = new Promise(resolve => { release = resolve; });
  try {
    await retry.click();
    await expect(retry).toBeHidden();
    await expect(query).toBeFocused();
    await expect(query).toHaveValue('wandelroute');
    await expect(finder.getByRole('option')).toHaveCount(0);
    release();
    await expect(selected).toHaveText('Wandelroute Zuid');
    await expect(query).toHaveAttribute('aria-activedescendant', await selected.getAttribute('id'));
    await query.press('Enter');
    await expect(page).toHaveURL(academyOrigin + '/expedities/zuid');
  } finally { release(); }
});

test('Finder reopens recent destinations in the same tab using current names and permissions', async ({page, academyOrigin}) => {
  let title = 'Een besloten wandeling';
  let admin = true;
  await page.route('**/api/academy/navigation', route => route.fulfill({json:payload(title, admin)}));
  await page.goto(academyOrigin + '/expedities');
  let finder = await showFinder(page);
  await finder.getByRole('combobox').fill('besloten');
  await finder.getByRole('option', {name:title, exact:true}).click();
  await expect(page).toHaveURL(academyOrigin + '/expedities/' + courseId);

  title = 'De hernoemde wandeling';
  finder = await showFinder(page);
  let recent = finder.locator('[data-ac-recent]');
  await expect(recent.getByRole('option')).toHaveText(title);
  await expect(finder.getByRole('option').first()).toHaveText(title);
  await finder.getByRole('combobox').fill('reviewer');
  await finder.getByRole('option', {name:memberEmail}).click();
  await expect(page).toHaveURL(academyOrigin + '/team?persoon=' + encodeURIComponent(memberEmail));
  await page.reload();
  finder = await showFinder(page);
  recent = finder.locator('[data-ac-recent]');
  await expect(recent.getByRole('option')).toHaveText([memberEmail, title]);
  await page.keyboard.press('ArrowDown');
  await expect(finder.getByRole('combobox')).toBeFocused();
  await expect(finder.getByRole('combobox')).toHaveAttribute('aria-activedescendant', await recent.getByRole('option').first().getAttribute('id'));

  const stored = await page.evaluate(() => JSON.stringify(sessionStorage));
  for (const identifyingText of [memberEmail, encodeURIComponent(memberEmail), title, 'Een besloten wandeling']) {
    expect(stored).not.toContain(identifyingText);
  }
  await finder.getByRole('combobox').fill('instelling');
  await finder.getByRole('option', {name:'Instellingen',exact:true}).click();
  await expect(page).toHaveURL(academyOrigin + '/instellingen');
  admin = false;
  title = '';
  finder = await showFinder(page);
  recent = finder.locator('[data-ac-recent]');
  await expect(recent.getByRole('option')).toHaveText(['Instellingen']);
  await expect(finder.getByRole('option', {name:memberEmail})).toHaveCount(0);
  await expect(finder.getByRole('option', {name:'Instellingen',exact:true})).toHaveCount(1);
});

test('a delayed search cannot restore the previous member’s history after an account switch or sign-out', async ({page, academyOrigin}) => {
  let paused = false, release;
  const pending = new Promise(resolve => { release = resolve; });
  let previousRequest = false;
  await page.route('**/api/academy/navigation', async route => {
    const owner = route.request().headers().authorization === 'Bearer member-a';
    if (owner && paused) { previousRequest = true; await pending; }
    await route.fulfill({json:payload(owner ? 'Oude route' : 'Nieuwe route', owner)});
  });
  await page.goto(academyOrigin + '/expedities');
  let finder = await showFinder(page);
  await finder.getByRole('combobox').fill('oude route');
  await finder.getByRole('option', {name:'Oude route',exact:true}).click();
  await expect(page).toHaveURL(academyOrigin + '/expedities/' + courseId);
  paused = true;
  finder = await showFinder(page);
  try {
    await expect.poll(() => previousRequest).toBe(true);
    await expect(finder.locator('[data-ac-recent]')).toBeHidden();
    await page.evaluate(() => window.selectFixtureMember('member-b'));
    await finder.getByRole('combobox').fill('nieuwe route');
    await expect(finder.getByRole('option', {name:'Nieuwe route',exact:true})).toBeVisible();
    release();
    await finder.getByRole('combobox').fill('');
    await expect(finder.locator('[data-ac-recent]')).toBeHidden();
    await finder.getByRole('combobox').fill('oude route');
    await expect(finder.getByRole('option', {name:'Oude route',exact:true})).toHaveCount(0);
    await finder.getByRole('combobox').fill('nieuwe route');
    await finder.getByRole('option', {name:'Nieuwe route',exact:true}).click();
    await showFinder(page);
    await expect(finder.locator('[data-ac-recent] a')).toHaveText(['Nieuwe route']);
    await page.evaluate(() => window.selectFixtureMember(null));
    await expect(finder.locator('[data-ac-recent]')).toBeHidden();
    expect(await page.evaluate(() => sessionStorage.getItem('xped.finder.history'))).toBeNull();
  } finally { release(); }
});

test('an author can select from a long permission-scoped course and person list without leaving the search field', async ({page, academyOrigin}) => {
  const courses = Array.from({length:12}, (_, i) => ({type:'course',course:'course-' + i,title:'Leermodule ' + i,role:'owner'}));
  const people = Array.from({length:10}, (_, i) => 'teamlid' + i + '@example.test');
  await page.route('**/api/academy/navigation', route => route.fulfill({json:{canCreate:true, studioAdmin:true, items:courses, people}}));
  await page.goto(academyOrigin + '/expedities');
  let finder = await showFinder(page);
  const query = finder.getByRole('combobox');
  await query.fill('leermodule 11');
  const course = finder.getByRole('option',{name:'Leermodule 11',exact:true});
  await expect(course).toBeVisible();
  await query.press('ArrowUp');
  await expect(query).toBeFocused();
  await expect(query).toHaveAttribute('aria-activedescendant',await course.getAttribute('id'));
  await query.press('Enter');
  await expect(page).toHaveURL(academyOrigin + '/expedities/course-11');
  finder = await showFinder(page);
  const search = finder.getByRole('combobox');
  await search.fill('teamlid9');
  await expect(finder.getByRole('option')).toHaveCount(1);
  await search.press('ArrowDown');
  await search.press('Enter');
  await expect(page).toHaveURL(academyOrigin + '/team?persoon=' + encodeURIComponent(people[9]));
});

test('destinations that arrive late leave the highlighted page in place', async ({page, academyOrigin}) => {
  let release = () => {}, held = false, pending = Promise.resolve();
  await page.route('**/api/academy/navigation', async route => {
    held = true;
    await pending;
    await route.fulfill({json:payload('Een besloten wandeling')});
  });
  await page.goto(academyOrigin + '/expedities');
  let finder = await showFinder(page);
  await finder.getByRole('combobox').fill('besloten');
  await finder.getByRole('option', {name:'Een besloten wandeling', exact:true}).click();
  await expect(page).toHaveURL(academyOrigin + '/expedities/' + courseId);

  pending = new Promise(resolve => { release = resolve; });
  held = false;
  finder = await showFinder(page);
  try {
    await expect.poll(() => held).toBe(true);
    await page.keyboard.press('ArrowUp');
    const selected = finder.locator('[role="option"][aria-selected="true"]');
    await expect(selected).toHaveText('Instellingen');
    release();
    await expect(finder.locator('[data-ac-recent]').getByRole('option')).toHaveText('Een besloten wandeling');
    await expect(selected).toHaveText('Instellingen');
    await expect(finder.getByRole('combobox')).toHaveAttribute('aria-activedescendant', await selected.getAttribute('id'));
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(academyOrigin + '/instellingen');
  } finally { release(); }
});

test('refreshing the results keeps the highlighted course until the question changes', async ({page, academyOrigin}) => {
  const courses = Array.from({length:4}, (_, i) => ({type:'course',course:'course-' + i,title:'Leermodule ' + i,role:'translate'}));
  let release = () => {}, pending = Promise.resolve(), requests = 0;
  await page.route('**/api/academy/navigation', async route => {
    requests += 1;
    await pending;
    await route.fulfill({json:{canCreate:false, studioAdmin:false, items:courses, people:[]}});
  });
  await page.goto(academyOrigin + '/expedities');
  const finder = await showFinder(page);
  const query = finder.getByRole('combobox');
  const selected = finder.locator('[role="option"][aria-selected="true"]');
  const refresh = async () => {
    const before = requests;
    pending = new Promise(resolve => { release = resolve; });
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect.poll(() => requests).toBeGreaterThan(before);
  };
  try {
    await query.fill('leermodule');
    await expect(finder.getByRole('option')).toHaveCount(4);
    for (let i = 0; i < 3; i += 1) await query.press('ArrowDown');
    await expect(selected).toHaveText('Leermodule 2');
    await refresh();
    release();
    await expect(selected).toHaveText('Leermodule 2');
    await expect(query).toHaveAttribute('aria-activedescendant', await selected.getAttribute('id'));

    await refresh();
    await query.fill('leermodul');
    release();
    await expect(finder.getByRole('option')).toHaveCount(4);
    await expect(selected).toHaveCount(0);
    await expect(query).not.toHaveAttribute('aria-activedescendant', /./);
  } finally { release(); }
});

test('signing in keeps the highlighted page, while switching accounts clears it', async ({page, academyOrigin}) => {
  await page.route('**/api/academy/navigation', route => {
    const member = route.request().headers().authorization.replace('Bearer ', '');
    return route.fulfill({json:payload('Route van ' + member)});
  });
  await page.goto(academyOrigin + '/expedities');
  await page.evaluate(() => window.selectFixtureMember(null));
  const finder = await showFinder(page);
  const query = finder.getByRole('combobox');
  const selected = finder.locator('[role="option"][aria-selected="true"]');
  const team = finder.getByRole('option', {name:'Team', exact:true});
  await expect(team).toBeHidden();
  await page.keyboard.press('ArrowUp');
  await expect(selected).toHaveText('Instellingen');
  await page.evaluate(() => window.selectFixtureMember('member-b'));
  await expect(team).toBeVisible();
  await expect(selected).toHaveText('Instellingen');
  await expect(query).toHaveAttribute('aria-activedescendant', await selected.getAttribute('id'));

  await page.evaluate(() => window.selectFixtureMember('member-c'));
  await expect(selected).toHaveCount(0);
  await expect(query).not.toHaveAttribute('aria-activedescendant', /./);
  await expect(team).toBeVisible();
  await expect(selected).toHaveCount(0);
});
