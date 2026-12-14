const { test, expect } = require('./helpers/academy-preview');

const memberEmail = 'reviewer+west@example.test';
const courseId = 'course-49aa';

test.beforeEach(async ({page, academyOrigin}) => {
  await page.route('**/*', route => new URL(route.request().url()).origin === academyOrigin ? route.continue() : route.abort());
  await page.addInitScript(() => {
    const observers = new Set();
    const user = uid => uid && ({uid, emailVerified:true, getIdToken:async () => uid});
    const waiting = sessionStorage.getItem('fixture-delay-auth') === 'yes';
    const auth = {
      currentUser:waiting ? null : user(sessionStorage.getItem('fixture-member') || 'member-a'),
      onAuthStateChanged(fn) {
        observers.add(fn);
        if (!waiting) queueMicrotask(() => fn(this.currentUser));
        return () => observers.delete(fn);
      },
    };
    window.fixtureAuthObserverCount = () => observers.size;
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

async function showFinder(page, name = 'Zoek een pagina') {
  await page.waitForLoadState('load');
  await page.keyboard.press('Control+k');
  const finder = page.getByRole('dialog', {name});
  await expect(finder).toBeVisible();
  return finder;
}

function payload(title, admin = true) {
  return {canCreate:admin, studioAdmin:admin, items:title ? [{type:'course',course:courseId,title,role:'owner'}] : [],
    people:admin ? [memberEmail] : []};
}

for (const [language, search, help] of [['nl', 'Zoek een pagina', 'Hulp'], ['de', 'Seite suchen', 'Hilfe']]) {
  test('Finder opens Help by keyboard in ' + language, async ({page, academyOrigin}) => {
    await page.context().addCookies([{name:'xped-language', value:language, url:academyOrigin}]);
    await page.route('**/api/academy/navigation', route => route.fulfill({json:payload('', false)}));
    await page.goto(academyOrigin + '/instellingen');
    const finder = await showFinder(page, search);
    const query = finder.getByRole('combobox');
    await query.fill(help.toLowerCase());
    const option = finder.getByRole('option', {name:help, exact:true});
    await expect(option).toBeVisible();
    await query.press('ArrowDown');
    await expect(option).toHaveAttribute('aria-selected', 'true');
    await query.press('Enter');
    await expect(page).toHaveURL(academyOrigin + '/hulp');
    await expect(page.getByRole('heading', {name:help, level:1})).toBeVisible();
  });
}

test.describe('Touch search', () => {
  test.use({viewport:{width:375, height:667}, hasTouch:true, isMobile:true});

  test('Help fits alongside the close button without triggering phone input zoom', async ({page, academyOrigin}) => {
    await page.route('**/api/academy/navigation', route => route.fulfill({json:payload('', false)}));
    await page.goto(academyOrigin + '/instellingen');
    await page.getByRole('button', {name:/Zoek een pagina/}).tap();
    const finder = page.getByRole('dialog', {name:'Zoek een pagina'});
    const query = finder.getByRole('combobox');
    await expect(query).toBeFocused();
    // iOS Safari zooms in when a focused input renders below 16 CSS pixels.
    expect(await query.evaluate(input => parseFloat(getComputedStyle(input).fontSize))).toBeGreaterThanOrEqual(16);
    await query.fill('Hulp');
    await expect(finder.getByRole('button')).toBeInViewport({ratio:1});
    await finder.getByRole('option', {name:'Hulp', exact:true}).tap();
    await expect(page).toHaveURL(academyOrigin + '/hulp');
  });
});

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
    const before = await selected.elementHandle();
    release();
    // The answer redraws the list: read the highlight from the new list, not from the one before it.
    await expect.poll(() => before.evaluate(node => node.isConnected)).toBe(false);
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
  let release;
  const nextMember = new Promise(resolve => { release = resolve; });
  await page.route('**/api/academy/navigation', async route => {
    const member = route.request().headers().authorization.replace('Bearer ', '');
    if (member === 'member-c') await nextMember;
    return route.fulfill({json:payload('Route van ' + member, member !== 'member-c')});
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

  try {
    await page.evaluate(() => window.selectFixtureMember('member-c'));
    await expect(selected).toHaveCount(0);
    await expect(team).toBeHidden();
    const reports = finder.locator('[data-ac-pages] > a[href="/resultaten"]');
    await expect(reports).toBeHidden();
    release();
    await expect(reports).toBeVisible();
    await expect(team).toBeHidden();
    await expect(query).not.toHaveAttribute('aria-activedescendant', /./);
  } finally { release(); }
});

test('refreshing a long list preserves where the reader scrolled and the keyboard choice', async ({ page, academyOrigin }) => {
  const items = Array.from({ length: 22 }, (_, i) => ({
    type: 'course', course: 'pad-' + i, title: 'Wandelpad ' + i, role: 'translate',
  }));
  let release, started;
  const refresh = new Promise(resolve => { release = resolve; });
  const refreshing = new Promise(resolve => { started = resolve; });
  let hold = false, outage = false;
  await page.route('**/api/academy/navigation', async route => {
    if (outage) return route.fulfill({ status: 503, json: {} });
    if (hold) { started(); await refresh; }
    return route.fulfill({ json: { canCreate: false, studioAdmin: false, items, people: [] } });
  });
  try {
    await page.goto(academyOrigin + '/expedities');
    const finder = await showFinder(page);
    const query = finder.getByRole('combobox');
    const list = finder.getByRole('listbox');
    const selected = finder.locator('[aria-selected="true"]');
    await query.fill('wandelpad');
    await expect(finder.getByRole('option')).toHaveCount(items.length);
    await query.press('ArrowDown');
    await expect(selected).toHaveText('Wandelpad 0');
    await list.hover();
    await page.mouse.wheel(0, 550);
    const scrollTop = () => list.evaluate(el => el.scrollTop);
    await expect.poll(scrollTop).toBeGreaterThan(200);
    const readingAt = await scrollTop();
    hold = true;
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await refreshing;
    expect(await scrollTop()).toBe(readingAt);
    items[0].title = 'Wandelpad vernieuwd';
    release();
    await expect(selected).toHaveText(items[0].title);
    expect(await scrollTop()).toBe(readingAt);
    await expect(query).toHaveAttribute('aria-activedescendant', await selected.getAttribute('id'));
    await query.press('ArrowDown');
    await expect(selected).toHaveText('Wandelpad 1');
    await expect.poll(scrollTop).toBeLessThan(readingAt);

    await page.mouse.wheel(0, 550);
    await expect.poll(scrollTop).toBeGreaterThan(200);
    const beforeOutage = await scrollTop();
    outage = true;
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    const retry = finder.getByRole('button', { name: 'Opnieuw proberen' });
    await expect(retry).toBeVisible();
    await expect(finder.getByRole('option')).toHaveCount(0);
    outage = false;
    await retry.click();
    await expect(selected).toHaveText('Wandelpad 1');
    expect(await scrollTop()).toBe(beforeOutage);
  } finally { release(); }
});

test('a destination withdrawn by a successful refresh needs a new keyboard selection when it returns', async ({ page, academyOrigin }) => {
  let items = [{ type: 'course', course: 'noord', title: 'Wandelpad Noord', role: 'translate' }];
  await page.route('**/api/academy/navigation', route => route.fulfill({ json: { canCreate: false, studioAdmin: false, items, people: [] } }));
  await page.goto(academyOrigin + '/expedities');
  const finder = await showFinder(page);
  const query = finder.getByRole('combobox');
  await query.fill('wandelpad');
  const choice = finder.getByRole('option', { name: 'Wandelpad Noord' });
  await expect(choice).toBeVisible();
  await query.press('ArrowDown');
  await expect(choice).toHaveAttribute('aria-selected', 'true');
  const removed = items.pop();
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(finder.locator('[data-ac-no-results]')).toBeVisible();
  await expect(query).not.toHaveAttribute('aria-activedescendant', /./);
  items.push(removed);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(choice).toBeVisible();
  await expect(choice).toHaveAttribute('aria-selected', 'false');
  await query.press('ArrowDown');
  await expect(choice).toHaveAttribute('aria-selected', 'true');
});

test('reopening search does not register additional account observers', async ({ page, academyOrigin }) => {
  await page.route('**/api/academy/navigation', route => route.fulfill({ json: payload('Zonroute') }));
  await page.goto(academyOrigin + '/expedities');
  const open = async () => {
    const finder = await showFinder(page);
    await finder.getByRole('combobox').fill('zonroute');
    await expect(finder.getByRole('option', { name: 'Zonroute', exact: true })).toBeVisible();
  };
  await open();
  const observers = await page.evaluate(() => window.fixtureAuthObserverCount());
  for (let i = 0; i < 3; i++) {
    await page.keyboard.press('Escape');
    await expect(page.locator('#ac-search')).toBeHidden();
    await open();
  }
  expect(await page.evaluate(() => window.fixtureAuthObserverCount())).toBe(observers);
});

test('a permission change immediately clears previous results and replaces an older in-flight refresh', async ({ page, academyOrigin }) => {
  const allowed = { canCreate:true, studioAdmin:true, courses:[{id:courseId, role:'owner'}] };
  const withdrawn = { canCreate:false, studioAdmin:false, courses:[] };
  const reportAccess = detail => page.evaluate(access => window.dispatchEvent(new CustomEvent('academy:workspace-access', { detail: access })), detail);
  let releaseOld, releaseNew, startedOld, startedNew;
  const old = new Promise(resolve => { releaseOld = resolve; });
  const latest = new Promise(resolve => { releaseNew = resolve; });
  const oldStarted = new Promise(resolve => { startedOld = resolve; });
  const newStarted = new Promise(resolve => { startedNew = resolve; });
  let version = 'initial';
  await page.route('**/api/academy/navigation', async route => {
    const answer = version;
    if (answer === 'old') { startedOld(); await old; }
    if (answer === 'withdrawn') { startedNew(); await latest; }
    return route.fulfill({ json: answer === 'withdrawn' ? payload('', false) : payload('Besloten pad') });
  });
  try {
    await page.goto(academyOrigin + '/expedities');
    await reportAccess(allowed);
    const finder = await showFinder(page);
    const query = finder.getByRole('combobox');
    await query.fill('besloten');
    const choice = finder.getByRole('option', { name:'Besloten pad', exact:true });
    await expect(choice).toBeVisible();
    version = 'old';
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await oldStarted;
    version = 'withdrawn';
    await reportAccess(withdrawn);
    await newStarted;
    await expect(choice).toHaveCount(0);
    releaseOld();
    releaseNew();
    await expect(finder.locator('[data-ac-no-results]')).toBeVisible();
    await expect(choice).toHaveCount(0);
    await query.fill('team');
    await expect(finder.getByRole('option', { name:'Team', exact:true })).toHaveCount(0);
  } finally { releaseOld(); releaseNew(); }
});

test('a late administrator hint cannot override a directory denial on the same page', async ({ page, academyOrigin }) => {
  let release, started;
  const pending = new Promise(resolve => { release = resolve; });
  const loading = new Promise(resolve => { started = resolve; });
  await page.route('**/api/academy/preferences*', async route => {
    started(); await pending;
    return route.fulfill({json:{language:null, studioAdmin:true}});
  });
  await page.route('**/api/academy/navigation', route => route.fulfill({status:403, json:{}}));
  try {
    await page.goto(academyOrigin + '/tekeningen');
    await loading;
    const team = page.locator('#ac-rail a[href="/team"]');
    const finder = await showFinder(page);
    await expect(finder.getByRole('button', {name:'Opnieuw proberen'})).toBeVisible();
    const completed = page.waitForResponse(r => new URL(r.url()).pathname === '/api/academy/preferences');
    release();
    await (await completed).finished();
    await page.keyboard.press('Escape');
    await expect(team).toBeHidden();
  } finally { release(); }
});

test('a slow account check cannot grant Team to a different signed-in editor', async ({ page, academyOrigin }) => {
  let release, started;
  const pending = new Promise(resolve => { release = resolve; });
  const loading = new Promise(resolve => { started = resolve; });
  const from = (response, member) => new URL(response.url()).pathname === '/api/academy/preferences' &&
    response.request().headers().authorization === 'Bearer ' + member;
  await page.route('**/api/academy/preferences*', async route => {
    const admin = route.request().headers().authorization === 'Bearer member-a';
    if (admin) { started(); await pending; }
    return route.fulfill({json:{language:null, studioAdmin:admin}});
  });
  try {
    await page.goto(academyOrigin + '/tekeningen');
    await loading;
    const team = page.locator('#ac-rail a[href="/team"]');
    const checkedEditor = page.waitForResponse(r => from(r, 'member-b'));
    await page.evaluate(() => window.selectFixtureMember('member-b'));
    await (await checkedEditor).finished();
    const lateAdmin = page.waitForResponse(r => from(r, 'member-a'));
    release();
    await (await lateAdmin).finished();
    await expect(team).toBeHidden();
    const checkedAdmin = page.waitForResponse(r => from(r, 'member-a'));
    await page.evaluate(() => window.selectFixtureMember('member-a'));
    await (await checkedAdmin).finished();
    await expect(team).toBeVisible();
    await page.evaluate(() => window.selectFixtureMember(null));
    await expect(team).toBeHidden();
  } finally { release(); }
});

test('a failed account check keeps Team hidden until Finder confirms admin access', async ({ page, academyOrigin }) => {
  await page.route('**/api/academy/preferences*', route => route.fulfill({status:503, json:{}}));
  await page.route('**/api/academy/navigation', route => route.fulfill({json:payload('Werkruimte')}));
  const failure = page.waitForResponse(r => new URL(r.url()).pathname === '/api/academy/preferences');
  await page.goto(academyOrigin + '/tekeningen');
  expect((await failure).status()).toBe(503);
  const team = page.locator('#ac-rail a[href="/team"]');
  await expect(team).toBeHidden();
  await showFinder(page);
  await expect(page.locator('#ac-search a[href="/team"]')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(team).toBeVisible();
});

test('Team stays in the sidebar between pages while access is being checked', async ({page, academyOrigin}) => {
  await page.addInitScript(() => {
    window.sidebarFrames = [];
    function measure() {
      const rail = document.getElementById('ac-rail');
      const team = rail?.querySelector('a[href="/team"]');
      if (team && rail.getClientRects().length) window.sidebarFrames.push(team.getBoundingClientRect().width);
      if (window.sidebarFrames.length < 300) requestAnimationFrame(measure);
    }
    requestAnimationFrame(measure);
  });
  const team = page.locator('#ac-rail a[href="/team"]');
  await page.route('**/api/academy/preferences*', route => route.fulfill({json:{studioAdmin:true}}));
  await page.goto(academyOrigin + '/instellingen');
  await expect(team).toBeVisible();

  for (const [path, endpoint] of [['/expedities', 'preferences'], ['/', 'overview']]) {
    if (path === '/') {
      await page.getByRole('button', {name:'Zijbalk inklappen'}).click();
      await expect.poll(() => page.locator('#ac-rail').evaluate(rail => rail.getAnimations().length)).toBe(0);
    }
    const width = (await team.boundingBox()).width;
    let release;
    const pending = new Promise(resolve => { release = resolve; });
    const check = page.waitForRequest(req => new URL(req.url()).pathname === '/api/academy/' + endpoint);
    await page.route('**/api/academy/' + endpoint + '*', async route => {
      await pending;
      return route.fulfill({json:{studioAdmin:true,canCreate:true,courses:[]}});
    }, {times:1});
    try {
      await page.locator('#ac-rail a.ac-route[href="' + path + '"]').click();
      await check;
      await page.waitForLoadState('load');
      const frames = await page.evaluate(() => new Promise(resolve => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve(window.sidebarFrames)));
      }));
      expect(frames.length).toBeGreaterThan(0);
      expect([...new Set(frames)]).toEqual([width]);
      // A pending role check can keep the row painted without exposing a destination.
      expect(await team.evaluate(link => { link.focus(); return link === document.activeElement; })).toBe(false);
    } finally { release(); }
    await expect.poll(() => team.evaluate(link => { link.focus(); return link === document.activeElement; })).toBe(true);
  }
});

test('the Team row disappears on a denied check or an account change during navigation', async ({page, academyOrigin}) => {
  const team = page.locator('#ac-rail a[href="/team"]');
  await page.route('**/api/academy/preferences*', route => route.fulfill({json:{studioAdmin:true}}));
  for (const [path, endpoint, outcome] of [
    ['/tekeningen', 'preferences', 'revoked'], ['/hulp', 'preferences', 'offline'],
    ['/', 'overview', 'offline'], ['/team', 'team', 'denied'], ['/expedities', 'preferences', 'signout'],
  ]) {
    await page.goto(academyOrigin + '/instellingen');
    await expect(team).toBeVisible();
    let release;
    const pending = new Promise(resolve => { release = resolve; });
    const checked = page.waitForRequest(req => new URL(req.url()).pathname === '/api/academy/' + endpoint);
    await page.route('**/api/academy/' + endpoint + '*', async route => {
      await pending;
      if (outcome === 'offline') return route.abort();
      if (outcome === 'denied') return route.fulfill({status:403, json:{}});
      return route.fulfill({json:{studioAdmin:outcome === 'signout'}});
    }, {times:1});
    try {
      await page.locator('#ac-rail a.ac-route[href="' + path + '"]').click();
      await checked;
      expect(await team.isVisible()).toBe(true);
      if (outcome === 'signout') {
        await page.evaluate(() => window.selectFixtureMember(null));
        await expect(team).toBeHidden();
      }
    } finally { release(); }
    await expect(team).toBeHidden();
  }
});

test('rapid sidebar clicks before sign-in finishes keep the Team row for the original loading period', async ({page, academyOrigin}) => {
  await page.clock.install();
  await page.route('**/api/academy/preferences*', route => route.fulfill({json:{studioAdmin:true}}));
  await page.goto(academyOrigin + '/instellingen');
  const team = page.locator('#ac-rail a[href="/team"]');
  await expect(team).toBeVisible();
  await page.evaluate(() => sessionStorage.setItem('fixture-delay-auth', 'yes'));
  for (const path of ['/hulp', '/tekeningen', '/expedities']) {
    await page.locator('#ac-rail a[href="' + path + '"]').click();
    await page.waitForLoadState('load');
    expect(await team.isVisible()).toBe(true);
    await team.focus();
    await expect(team).not.toBeFocused();
    if (path === '/hulp') await page.clock.fastForward(4000);
  }
  // Following another link must not restart the ten-second loading period.
  await page.clock.fastForward(6500);
  await expect(team).toBeHidden();
  await page.evaluate(() => window.selectFixtureMember('member-a'));
  await expect(team).toBeVisible();
  await team.focus();
  await expect(team).toBeFocused();
});
