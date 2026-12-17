const { test, expect } = require('./helpers/academy-service');
const headers = { Authorization: 'Bearer academy-preview-token' };

async function publish(request, origin, collectResponses = true) {
  const created = await request.post(origin + '/api/elearning/expeditions', { headers, data: {
    title: 'Samen op pad', deliveryMode: 'elearning', modules: [{ id: 'm', title: { nl: 'Oefenen' }, steps: [
      { id: 'eerste', title: { nl: 'Start hier' }, blocks: [] },
      { id: 'tweede', title: { nl: 'Bijna klaar' }, blocks: [] },
    ] }],
  } });
  expect(created.status()).toBe(201);
  const { expedition } = await created.json();
  const api = origin + '/api/elearning/expeditions/' + expedition.id;
  const shared = await request.post(api + '/sharing', { headers, data: {
    enabled: true, collectResponses, groups: [
      { name: 'Fysio Noord · najaar', slug: 'noord' },
      { name: 'Huisartsen Zuid', slug: 'zuid' },
      { name: 'Workshop Utrecht', slug: 'utrecht', paused: true },
    ],
  } });
  expect(shared.ok()).toBe(true);
  const { share } = await shared.json();
  const start = origin + '/start/' + share.token;
  return { api, start, group: start + '?cohort=noord', path: origin + '/expedities/' + expedition.id + '#delen' };
}

const start = page => page.locator('.xped-hero-cta-row button').click();
const advance = page => page.locator('.el-player-nav .xped-btn-primary').click();
const options = card => card.getByRole('button', { name: /^Opties voor/ }).click();

test('a renamed group keeps the same link, QR downloads and collection choice', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await publish(request, academyOrigin, false);
  await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: async text => { window.copiedLink = text; } },
  }));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(course.path);
  const grid = page.locator('#xc-groups');
  const first = grid.locator('li').first();
  await expect(first.getByText('0 gedeelde sessies')).toBeVisible();
  await grid.scrollIntoViewIfNeeded();
  await expect(first.locator('a svg[role=img]')).toBeVisible();
  await expect(first.locator('a', { has: page.locator('svg[role=img]') })).toHaveAttribute('href', course.group);
  const code = first.locator('svg[role=img] path');
  const originalCode = await code.getAttribute('d');
  expect(originalCode).toBe(await page.evaluate(url => window.XpedElearningQR.createSvgElement(url).querySelector('path').getAttribute('d'), course.group));
  const trigger = first.getByRole('button', { name: /^Opties voor/ });
  await trigger.focus();
  await page.keyboard.press('ArrowDown');
  await expect(first.getByRole('menuitem', { name: 'Resultaten' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  await options(first);
  await first.getByRole('menuitem', { name: 'Bewerken' }).click();
  const dialog = page.locator('#xc-dialog');
  await dialog.getByLabel('Groepsnaam').fill('Fysiotherapie Noord · voorjaar');
  await dialog.getByRole('button', { name: 'Opslaan' }).click();
  await expect(dialog).toBeHidden();
  await expect(first.getByText('Fysiotherapie Noord · voorjaar')).toBeVisible();
  await expect(code).toHaveAttribute('d', originalCode);
  await expect(page.getByRole('switch', { name: /Antwoorden verzamelen/ })).not.toBeChecked();
  await first.getByRole('button', { name: 'Link kopiëren' }).click();
  expect(await page.evaluate(() => window.copiedLink)).toBe(course.group);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.emulateMedia({ colorScheme: 'dark' });
  await first.scrollIntoViewIfNeeded();
  await first.getByRole('button', { name: 'QR-code' }).click();
  await expect(page.getByRole('dialog', { name: /QR-code/ })).toBeInViewport({ ratio: 1 });
  for (const type of ['SVG', 'PNG']) {
    const downloaded = page.waitForEvent('download');
    await page.getByRole('button', { name: type + ' downloaden' }).click();
    const file = await downloaded;
    expect(file.suggestedFilename()).toBe('xped-qr-noord.' + type.toLowerCase());
    expect(await file.failure()).toBeNull();
  }
  await page.keyboard.press('Escape');
  await expect(first.locator('a[href*="/resultaten"]').first()).toHaveAttribute('href', /\/resultaten\?cohort=noord&kind=self$/);
  for (const width of [320, 375, 768, 1280]) {
    await page.setViewportSize({ width, height: 812 });
    expect(await grid.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  }
  const report = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname.endsWith('/responses') && url.searchParams.get('cohort') === 'noord' && url.searchParams.get('kind') === 'self';
  });
  await first.getByRole('link', { name: '0 gedeelde sessies' }).click();
  expect((await (await report).json()).summary.totalSessions).toBe(0);
});

test('group pause lets private and shared learners finish but rejects a stale start and a foreign draft', async ({ academyPage: owner, browser, academyOrigin, request }) => {
  const course = await publish(request, academyOrigin);
  await owner.goto(course.path);
  const first = owner.locator('#xc-groups li').first();
  const learners = await Promise.all(['private', 'share', 'new'].map(() => browser.newPage({ viewport: { width: 375, height: 812 } })));
  const [privateLearner, sharingLearner, newLearner] = learners;
  try {
    async function join(page, url, choice) {
      await page.goto(url);
      await start(page);
      await page.locator('.el-consent-card input[value="' + choice + '"]').check();
      await page.locator('.el-consent-card [type=submit]').click();
      await expect(page.locator('.xped-step-title')).toHaveText('Start hier');
      await advance(page);
      await expect(page.locator('.xped-step-title')).toHaveText('Bijna klaar');
    }
    await Promise.all([
      join(privateLearner, course.group, 'private'), join(sharingLearner, course.group, 'share'),
      join(newLearner, course.start + '?cohort=zuid', 'private'),
    ]);
    await newLearner.goto(course.group);
    await expect(newLearner.locator('.xped-hero-cta-row button')).toBeVisible();
    await options(first);
    await first.getByRole('menuitem', { name: 'Groep pauzeren' }).click();
    await expect(first.getByText('Gepauzeerd')).toBeVisible();
    await start(newLearner);
    const paused = newLearner.getByRole('heading', { name: 'Deze groep is gepauzeerd' });
    await expect(paused).toBeVisible();
    await newLearner.reload();
    await expect(paused).toBeVisible();
    for (const page of [privateLearner, sharingLearner]) {
      await page.reload();
      await start(page);
      await expect(page.locator('.xped-step-title')).toHaveText('Bijna klaar');
      await advance(page);
      await expect(page.locator('.el-summary-finish')).toBeVisible();
    }
    const report = async () => (await (await request.get(course.api + '/responses?cohort=noord&kind=self', { headers })).json()).summary;
    await expect.poll(report).toMatchObject({ totalSessions: 1, completedSessions: 1 });
    await owner.reload();
    await expect(first.getByText('1 gedeelde sessie')).toBeVisible();
    await options(first);
    await first.getByRole('menuitem', { name: 'Groep hervatten' }).click();
    await expect(first.getByText('Actief')).toBeVisible();
    await newLearner.reload();
    await start(newLearner);
    await expect(newLearner.locator('.el-consent-card')).toBeVisible();
    expect(await report()).toMatchObject({ totalSessions: 1, completedSessions: 1 });
  } finally { await Promise.all(learners.map(page => page.close())); }
});

test('a printed QR link follows the merged group pause and still resumes private progress', async ({ academyPage: owner, academyOrigin, request, browser }) => {
  const course = await publish(request, academyOrigin, false);
  await owner.goto(course.path);
  const cards = owner.locator('#xc-groups li');
  const oldCard = cards.filter({ hasText: 'Huisartsen Zuid' });
  await oldCard.scrollIntoViewIfNeeded();
  const qr = oldCard.locator('a', { has: owner.locator('svg[role=img]') });
  const url = await qr.getAttribute('href');
  expect(url).toBe(course.start + '?cohort=zuid');
  await expect(qr.locator('path')).toHaveAttribute('d', await owner.evaluate(link =>
    window.XpedElearningQR.createSvgElement(link).querySelector('path').getAttribute('d'), url));
  const learner = await browser.newPage();
  const newcomer = await browser.newPage();
  try {
    await learner.goto(url);
    await start(learner);
    await advance(learner);
    await expect(learner.locator('.xped-step-title')).toHaveText('Bijna klaar');
    const merge = await request.post(course.api + '/groups', { headers, data: {
      update: { slug: 'zuid', field: 'mergedInto', previous: '', value: 'noord' },
    } });
    expect(merge.ok()).toBe(true);
    await owner.reload();
    const destination = cards.filter({ hasText: 'Fysio Noord' });
    await options(destination);
    await expect(oldCard).toHaveCount(0);
    await destination.getByRole('menuitem', { name: 'Groep pauzeren' }).click();
    await expect(destination.getByText('Gepauzeerd')).toBeVisible();
    expect((await newcomer.goto(url)).status()).toBe(410);
    await expect(newcomer.getByRole('heading', { name: 'Deze groep is gepauzeerd' })).toBeVisible();
    await learner.reload();
    await start(learner);
    await expect(learner.locator('.xped-step-title')).toHaveText('Bijna klaar');
    await advance(learner);
    await expect(learner.locator('.el-summary-finish')).toBeVisible();
    await options(destination);
    await destination.getByRole('menuitem', { name: 'Groep hervatten' }).click();
    await expect(destination.getByText('Actief')).toBeVisible();
    await newcomer.reload();
    await start(newcomer);
    await expect(newcomer.locator('.xped-step-title')).toHaveText('Start hier');
  } finally { await Promise.all([learner.close(), newcomer.close()]); }
});

test('private e-learning without collection also resumes while a group is paused', async ({ academyPage: owner, academyOrigin, request, browser }) => {
  const course = await publish(request, academyOrigin, false);
  await owner.context().addCookies([{ name: 'xped-language', value: 'de', url: academyOrigin }]);
  await owner.setViewportSize({ width: 320, height: 812 });
  await owner.goto(course.path);
  const learner = await browser.newPage();
  const starts = [], submissions = [];
  learner.on('request', req => {
    if (req.url().endsWith('/start')) starts.push(req.postDataJSON());
    if (req.url().endsWith('/responses')) submissions.push(req);
  });
  try {
    await learner.goto(course.start + '?groep=noord');
    await start(learner);
    await expect(learner.locator('.xped-step-title')).toHaveText('Start hier');
    await advance(learner);
    await expect(learner.locator('.xped-step-title')).toHaveText('Bijna klaar');
    expect(starts).toEqual([{ cohort: 'noord' }]);
    const card = owner.locator('#xc-groups li').first();
    await card.getByRole('button', { name: /Optionen für/ }).click();
    await card.getByRole('menuitem', { name: 'Gruppe pausieren' }).click();
    await expect(card.getByText('Pausiert')).toBeVisible();
    await expect(card.getByText('0 geteilte Sitzungen')).toBeVisible();
    await card.getByRole('button', { name: 'QR-Code' }).click();
    await expect(owner.getByRole('dialog', { name: /QR-Code/ })).toContainText('Wer schon angefangen hat');
    await expect(owner.getByRole('dialog', { name: /QR-Code/ })).toBeInViewport({ ratio: 1 });
    await learner.reload();
    await start(learner);
    await expect(learner.locator('.xped-step-title')).toHaveText('Bijna klaar');
    await advance(learner);
    await expect(learner.locator('.el-summary-finish')).toBeVisible();
    expect(submissions).toEqual([]);
  } finally { await learner.close(); }
});
