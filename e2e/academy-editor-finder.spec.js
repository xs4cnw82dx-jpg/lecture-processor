const { test, expect, signIn } = require('./helpers/academy-service');

const owner = { Authorization: 'Bearer academy-preview-token' };
const editor = { uid: 'preview-editor', email: 'editor@example.test', token: 'academy-preview-editor' };

function gate() {
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  return { pending, release };
}

for (const entry of ['editor', 'drawings']) {
  for (const admin of [false, true]) {
    test('the closed Finder sidebar checks Team access for a direct ' + entry + ' visit by ' + (admin ? 'an administrator' : 'an editor'), async ({ page, academyOrigin, request }) => {
      const uid = admin ? 'studio-owner' : editor.uid;
      const language = entry === 'editor' ? 'de' : 'nl';
      await signIn(page, academyOrigin, admin ? undefined : editor);
      await page.context().addCookies([{ name: 'xped-language', value: language, url: academyOrigin }]);
      let destination = '/tekeningen';
      if (entry === 'editor') {
        const created = await request.post(academyOrigin + '/api/elearning/expeditions', {headers:owner, data:{title:'Groepsroute'}});
        expect(created.status()).toBe(201);
        const {expedition} = await created.json();
        const granted = await request.post(academyOrigin + '/api/elearning/expeditions/' + expedition.id + '/sharing', {
          headers:owner, data:{action:'add_member', email:editor.email, role:'edit'},
        });
        expect(granted.ok()).toBe(true);
        destination = '/expedities/' + expedition.id + '/bewerken';
        // A returning tab has already read its saved language.
        await page.addInitScript(({uid, language}) => sessionStorage.setItem('xped-language-checked:' + uid, language), {uid, language});
      }
      const pending = gate();
      const expensive = [];
      let reads = 0;
      page.on('request', req => {
        const path = new URL(req.url()).pathname;
        if (['/api/academy/navigation', '/api/academy/overview', '/api/academy/team', '/api/elearning/expeditions'].includes(path)) expensive.push(path);
      });
      await page.route('**/api/academy/preferences*', async route => {
        reads++;
        await pending.pending;
        return route.continue();
      });
      try {
        await page.goto(academyOrigin + destination);
        const rail = page.locator('#ac-rail');
        const team = rail.locator('a[href="/team"]');
        await expect(rail).toBeVisible();
        await expect(team).toBeHidden();
        await expect(page.locator('#ac-search')).toBeHidden();
        const checked = page.waitForResponse(r => new URL(r.url()).pathname === '/api/academy/preferences');
        pending.release();
        const data = await (await checked).json();
        expect(data.studioAdmin).toBe(admin);
        if (entry === 'editor') expect(data).not.toHaveProperty('language');
        else expect(data).toHaveProperty('language');
        if (admin) await expect(team).toBeVisible();
        else await expect(team).toBeHidden();
        await expect(rail.locator('a[href="/resultaten"]')).toBeVisible();
        await expect(rail.locator('a[href="/vertalingen"]')).toBeVisible();
        expect(reads).toBe(1);
        expect(expensive).toEqual([]);
        if (admin) {
          await team.click();
          await expect(page).toHaveURL(academyOrigin + '/team');
          await expect(page.locator('#xc-team-count')).toBeVisible();
        }
      } finally { pending.release(); }
    });
  }
}

for (const entry of ['editor', 'home']) {
  test('the first signed-in search loads on demand and a later outage recovers on ' + entry, async ({ page, academyOrigin, request }) => {
    const title = 'Wandelroute ' + entry;
    const created = await request.post(academyOrigin + '/api/elearning/expeditions', { headers: owner, data: { title } });
    expect(created.status()).toBe(201);
    const { expedition } = await created.json();
    const shared = await request.post(academyOrigin + '/api/elearning/expeditions/' + expedition.id + '/sharing', {
      headers: owner, data: { action: 'add_member', email: editor.email, role: 'edit' },
    });
    expect(shared.ok()).toBe(true);
    await signIn(page, academyOrigin, editor);
    const language = entry === 'editor' ? 'nl' : 'de';
    await page.context().addCookies([{ name: 'xped-language', value: language, url: academyOrigin }]);

    const hold = gate();
    const first = gate();
    let requests = 0, outage = false;
    await page.route('**/api/academy/navigation', async route => {
      requests++;
      first.release();
      await hold.pending;
      if (outage) return route.abort('failed');
      return route.continue();
    });
    const course = '/expedities/' + expedition.id;
    try {
      await page.goto(academyOrigin + (entry === 'editor' ? course + '/bewerken' : '/'));
      if (entry === 'editor') await expect(page.locator('#el-exp-title')).toHaveValue(title);
      else await expect(page.locator('#ao-rows')).toContainText(title);
      const dialog = page.locator('#ac-search');
      const notice = dialog.locator('[data-ac-directory-error] [role="status"]');
      await expect(dialog).toBeHidden();
      expect(requests).toBe(0);
      await expect(notice).toBeEmpty();

      await page.keyboard.press('Control+k');
      await first.pending;
      const query = dialog.getByRole('combobox');
      await expect(query).toBeFocused();
      await expect(notice).toBeHidden();
      await expect(dialog.getByRole('option', { name: 'Team', exact: true })).toBeHidden();
      await query.fill(title);
      const loaded = page.waitForResponse(response => response.url().endsWith('/api/academy/navigation'));
      hold.release();
      expect((await loaded).status()).toBe(200);
      const choice = dialog.locator('a[href="' + course + '"]');
      await expect(choice).toHaveText(title);
      expect(requests).toBe(1);

      outage = true;
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await expect(notice).toBeVisible();
      await expect(notice).toContainText(language === 'nl' ? 'niet worden geladen' : 'nicht geladen werden');
      await expect(choice).toHaveCount(0);
      outage = false;
      await dialog.locator('[data-ac-directory-error] button').click();
      await expect(choice).toBeVisible();
      await expect(notice).toBeEmpty();
      await expect(notice).toBeHidden();
      expect(requests).toBe(3);
      await choice.click();
      await expect(page).toHaveURL(academyOrigin + course);
    } finally { hold.release(); }
  });
}

test('opening Finder while the actual overview loads shares the in-flight directory request', async ({ academyPage: page, academyOrigin, request }) => {
  const title = 'Gedeelde eerste aanvraag';
  const created = await request.post(academyOrigin + '/api/elearning/expeditions', { headers: owner, data: { title } });
  expect(created.status()).toBe(201);
  const overview = gate(), directory = gate(), started = gate();
  let requests = 0;
  await page.route('**/api/academy/overview*', async route => { await overview.pending; return route.continue(); });
  await page.route('**/api/academy/navigation', async route => {
    requests++;
    started.release();
    await directory.pending;
    return route.continue();
  });
  try {
    await page.goto(academyOrigin);
    await page.keyboard.press('Control+k');
    await started.pending;
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('combobox').fill(title);
    overview.release();
    await expect(page.locator('#ao-rows')).toContainText(title);
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    directory.release();
    await expect(dialog.getByRole('option', { name: title, exact: true })).toBeVisible();
    expect(requests).toBe(1);
  } finally { overview.release(); directory.release(); }
});

test('Team keeps its place across course tabs, editor, reload and browser history while access is pending', async ({academyPage: page, academyOrigin, request}) => {
  const created = await request.post(academyOrigin + '/api/elearning/expeditions', {
    headers: owner, data: {title: 'Navigatie'},
  });
  expect(created.status()).toBe(201);
  const {expedition} = await created.json();
  const course = academyOrigin + '/expedities/' + expedition.id;
  const team = page.locator('#ac-rail a[href="/team"]');
  await page.addInitScript(() => {
    window.teamFrames = [];
    function measure() {
      const rail = document.getElementById('ac-rail');
      const link = rail?.querySelector('a[href="/team"]');
      if (link && rail.getClientRects().length) window.teamFrames.push(link.getBoundingClientRect().width);
      if (window.teamFrames.length < 300) requestAnimationFrame(measure);
    }
    requestAnimationFrame(measure);
  });
  await page.goto(course);
  await expect(team).toBeVisible();

  const tab = suffix => page.locator('.xc-tabs a[href$="' + suffix + '"]').click();
  async function check(navigate) {
    const wait = gate();
    await page.route(/\/api\/academy\/(preferences|courses\/[^/]+\/workspace)(\?.*)?$/, async route => {
      await wait.pending;
      return route.continue();
    }, {times: 1});
    try {
      await navigate();
      await page.waitForLoadState('load');
      const frames = await page.evaluate(() => new Promise(resolve => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve(window.teamFrames)));
      }));
      expect(frames.length).toBeGreaterThan(0);
      expect(Math.min(...frames)).toBeGreaterThan(0);
      await team.focus();
      await expect(team).not.toBeFocused();
    } finally { wait.release(); }
    await expect.poll(() => team.evaluate(link => { link.focus(); return link === document.activeElement; })).toBe(true);
  }

  await check(() => tab('/resultaten'));
  await check(() => page.goBack());
  await check(() => page.goForward());
  await check(() => tab('#delen'));
  await check(() => page.reload());
  await check(() => page.locator('#xc-edit').click());
  await check(() => page.locator('#el-back-link').click());
});

for (const [stage, resource, confirmed] of [
  ['during the account lookup'],
  ['before Finder loads', /\/static\/js\/academy-finder(\.min)?\.js(\?.*)?$/],
  ['after confirmation with images still loading', /\/static\/images\/xped\/logo[^/]*\.svg(\?.*)?$/, true],
]) {
  test('a second navigation ' + stage + ' preserves the Team row', async ({academyPage: page, academyOrigin}) => {
    const team = page.locator('#ac-rail a[href="/team"]');
    await page.goto(academyOrigin + '/instellingen');
    await expect(team).toBeVisible();

    const wait = gate();
    const file = gate();
    const preferences = '**/api/academy/preferences*';
    if (resource) await page.route(resource, async route => {
      await file.pending;
      return route.continue();
    }, {times: 1});
    const holdAccount = () => page.route(preferences, async route => {
      await wait.pending;
      return route.continue();
    });
    try {
      if (!confirmed) await holdAccount();
      const first = page.waitForRequest(resource || preferences);
      await page.locator('#ac-rail a[href="/hulp"]').click({noWaitAfter: true});
      await page.waitForURL(academyOrigin + '/hulp', {waitUntil: 'commit'});
      await first;
      await expect(team).toBeVisible();
      if (confirmed) {
        await expect(team).toHaveJSProperty('inert', false);
        await holdAccount();
      }
      const second = page.waitForRequest(preferences);
      await page.locator('#ac-rail a[href="/tekeningen"]').click({noWaitAfter: true});
      await page.waitForURL(academyOrigin + '/tekeningen', {waitUntil: 'commit'});
      file.release();
      await second;
      await page.waitForLoadState('load');
      expect(await team.isVisible()).toBe(true);
      await team.focus();
      await expect(team).not.toBeFocused();
    } finally { file.release(); wait.release(); }
    await expect.poll(() => team.evaluate(link => { link.focus(); return link === document.activeElement; })).toBe(true);
  });
}

test('opening Finder with the sign-in library unavailable hides member-only links', async ({page, academyOrigin}) => {
  await page.route('**/*', route => new URL(route.request().url()).origin === academyOrigin ? route.continue() : route.abort());
  await page.goto(academyOrigin + '/hulp');
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.locator('#ac-search-trigger').click();
  await expect(page.locator('#ac-jump')).toBeFocused();
  for (const destination of ['/team', '/resultaten', '/vertalingen']) {
    await expect(page.locator('#ac-rail a[href="' + destination + '"]')).toBeHidden({timeout:1500});
  }
  expect(errors).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(page.locator('#ac-search')).toBeHidden();
});
