const { test, expect } = require('./helpers/academy-service');

const AUTH = { Authorization: 'Bearer academy-preview-token' };
const ENDPOINT = '/api/academy/error-reports';
const FIELDS = ['column', 'file', 'language', 'line', 'message', 'route', 'stack', 'version'];

/* A script of the Studio's own that fails as it runs, served from the script folder. Each name fails with its own
   message, so a test can tell two errors apart. */
async function serveFailingScripts(page) {
  await page.route(/\/static\/js\/test-failure-[a-z]+\.js(\?.*)?$/, route => {
    const name = new URL(route.request().url()).pathname.split('/').pop();
    const message = name.includes('second') ? 'Second failure'
      : 'Kapot bij https://xped.academy/vertalen/geheim-token-42 voor jan@example.test';
    return route.fulfill({ contentType: 'text/javascript',
      body: `function renderOutline() { throw new TypeError(${JSON.stringify(message)}); }\nrenderOutline();\n` });
  });
}

async function runScript(page, name) {
  const failed = page.waitForEvent('pageerror');
  await page.evaluate(src => {
    const script = document.createElement('script');
    script.src = src;
    document.head.append(script);
  }, '/static/js/' + name);
  await failed;
}

function reportsOf(page) {
  const sent = [];
  page.on('request', request => { if (new URL(request.url()).pathname === ENDPOINT) sent.push(request); });
  return sent;
}

async function course(request, origin) {
  const created = await request.post(origin + '/api/elearning/expeditions', { headers: AUTH, data: {
    title: 'Pijn begrijpen', defaultLanguage: 'nl', enabledLanguages: ['nl'],
    modules: [{ id: 'mod_a', title: { nl: 'Station A' }, domain: 'bio', estimatedMinutes: 5, visibleToLearners: true,
      steps: [{ id: 's1', title: { nl: 'Uitleg' }, blocks: [{ id: 'b1', type: 'richtext', data: { html: { nl: '<p>Hallo</p>' } } }] }] }],
  } });
  expect(created.ok()).toBe(true);
  const { expedition } = await created.json();
  const shared = await request.post(origin + '/api/elearning/expeditions/' + expedition.id + '/sharing', {
    headers: AUTH, data: { action: 'update_public', enabled: true, collectResponses: false } });
  expect(shared.ok()).toBe(true);
  const live = await request.post(origin + '/api/elearning/expeditions/' + expedition.id + '/live-sessions', { headers: AUTH, data: {} });
  return { id: expedition.id, token: (await shared.json()).share.token, code: (await live.json()).session.code };
}

for (const [route, path, ready] of [
  ['academy.library', () => '/expedities', page => page.getByRole('table', { name: 'Expedities' })],
  ['academy.builder', ({ id }) => '/expedities/' + id + '/bewerken', page => page.locator('#el-outline, .el-outline').first()],
]) {
  test(`a failing script on ${route} sends one report with only the allowed fields`, async ({ academyPage: page, academyOrigin, request }) => {
    const sent = reportsOf(page);
    await serveFailingScripts(page);
    await page.goto(academyOrigin + path(await course(request, academyOrigin)));
    await expect(ready(page)).toBeVisible();
    const answered = page.waitForResponse(response => new URL(response.url()).pathname === ENDPOINT);
    await runScript(page, 'test-failure-first.js');
    expect((await answered).status()).toBe(204);
    // The same error again sends nothing; a different one does, after it.
    await runScript(page, 'test-failure-first.js?again');
    const second = page.waitForResponse(response => new URL(response.url()).pathname === ENDPOINT);
    await runScript(page, 'test-failure-second.js');
    await second;
    expect(sent).toHaveLength(2);
    const [first, other] = sent.map(item => item.postDataJSON());
    expect(Object.keys(first).sort()).toEqual(FIELDS);
    expect(first).toMatchObject({ file: 'test-failure-first.js', line: 1, route, language: 'nl', version: 'dev' });
    expect(first.message).toMatch(/^(Uncaught )?TypeError: Kapot bij \[url\] voor \[email\]$/);
    expect(first.column).toBeGreaterThan(0);
    expect(first.stack[0]).toMatch(/^renderOutline test-failure-first\.js:1:\d+$/);
    expect(JSON.stringify(first)).not.toMatch(/geheim|jan@|Pijn begrijpen|127\.0\.0\.1/);
    expect(other.message).toMatch(/Second failure$/);
    expect(sent[0].headers().authorization).toBe('Bearer academy-preview-token');
  });
}

test('learner pages, the live phone and the beamer send no reports', async ({ academyPage: page, academyOrigin, request }) => {
  const sent = reportsOf(page);
  await serveFailingScripts(page);
  const { id, token, code } = await course(request, academyOrigin);
  const beamer = '/expedities/' + id + '/presenteren';
  for (const [path, ready] of [
    ['/start/' + token, () => page.getByRole('button', { name: 'Start de xPEDitie' })],
    ['/doe-mee/' + code, () => page.locator('.xl-welcome-card')],
    [beamer, () => page.locator('.xp-lobby .xp-qr-code-big')],
  ]) {
    await page.goto(academyOrigin + path);
    await expect(ready()).toBeVisible();
    await expect(page.locator('script[src*="academy-error-report"]')).toHaveCount(0);
    await runScript(page, 'test-failure-first.js');
    // The beamer keeps a request open for new votes. Observe a full update
    // after the error instead of expecting all traffic to stop.
    if (path === beamer) {
      await page.waitForResponse(academyOrigin + '/api/elearning/live-sessions/' + code + '/presenter-state');
    } else {
      await page.waitForLoadState('networkidle');
    }
  }
  expect(sent).toEqual([]);
});
