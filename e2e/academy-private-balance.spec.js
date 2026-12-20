const { test, expect } = require('./helpers/academy-service');
const Model = require('../static/js/elearning-model');

const headers = { Authorization: 'Bearer academy-preview-token' };
const api = '/api/academy/private-balances/';
const phone = { viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' };
const button = (where, name) => where.getByRole('button', { name, exact: true });
const code = '0426';

async function openCourse(page, request, origin, { live = false, several = false, included = true, lang = 'nl' } = {}) {
  const steps = (several ? ['Thuis', 'Op mijn werk', 'Niet meenemen'] : ['Thuis']).map((name, i) => {
    const block = Model.createBlock('balance_scale');
    block.settings.saveToSummary = included && i !== 2;
    block.data.title = { nl: name, de: 'Zu Hause' };
    block.data.scaleStyle = i === 1 ? 'classic' : 'scores';
    block.data.factors[2].hidden = true;
    return { id: 'step' + i, title: { nl: name, de: 'Zu Hause' }, blocks: [block] };
  });
  const result = await request.post(origin + '/api/elearning/expeditions', { headers, data: {
    title: 'Oefening', deliveryMode: 'hybrid', defaultLanguage: lang, enabledLanguages: [lang],
    startPage: { takeaway: { points: [{ id: 'tip', label: { nl: 'Even rust', de: 'Etwas Ruhe' } }] } },
    modules: [{ id: 'station', title: { nl: 'Mijn dag', de: 'Mein Tag' }, steps }],
  } });
  expect(result.ok(), await result.text()).toBe(true);
  const { expedition } = await result.json();
  const route = origin + '/api/elearning/expeditions/' + expedition.id;
  const { share } = await (await request.post(route + '/sharing', { headers, data: {
    action: 'update_public', enabled: true, collectResponses: true, collectPilotFeedback: true,
  } })).json();
  const report = async () => (await request.get(route + '/responses', { headers })).json();
  if (live) {
    const { session } = await (await request.post(route + '/live-sessions', { headers, data: {} })).json();
    const patch = async data => expect((await request.patch(origin + '/api/elearning/live-sessions/' + session.code, { headers, data })).ok()).toBe(true);
    await patch({ currentSlideIndex: 1 });
    await page.goto(origin + '/doe-mee/' + session.code);
    await page.locator('.xl-welcome-card .xl-cta-btn').click();
    return { report, finish: () => patch({ status: 'ended' }) };
  }
  await page.goto(origin + '/start/' + share.token + '?lang=' + lang);
  await page.locator('.xped-hero-cta-row button').click();
  await page.locator('.el-consent-card input[value=share]').check();
  await page.locator('.el-consent-card [type=submit]').click();
  return { report, finish: () => page.locator('.el-player-nav .xped-btn-primary').click() };
}

async function rate(page, score) {
  const sheet = page.locator('.xb-sheet.is-open');
  await sheet.getByRole('radio', { name: String(score), exact: true }).check();
}

async function createLink(page, verify = false) {
  const trigger = page.locator('.xs-private');
  await trigger.click();
  const dialog = page.locator('dialog[open]');
  const fields = dialog.locator('input');
  if (verify) {
    await expect(trigger).toContainText('Pas je weegschaal later aan');
    await expect(dialog).toContainText('Ook de beheerder');
    await expect(fields.first()).toHaveAttribute('type', 'password');
    await fields.first().fill('123');
    await fields.last().fill('123');
    await dialog.locator('[type=submit]').click();
    await expect(dialog.getByRole('status')).toContainText('precies 4');
    await fields.first().fill(code);
    await fields.last().fill('0000');
    await dialog.locator('[type=submit]').click();
    await expect(fields.last()).toBeFocused();
    await expect(dialog.getByRole('status')).toContainText('verschillen');
    await expect(fields.first()).toHaveValue(code);
    await button(dialog, 'Terug naar je kaarten').click();
    await trigger.click();
    await expect(fields.first()).toHaveValue('');
  }
  await fields.first().fill(code);
  await fields.last().fill(code);
  const created = page.waitForRequest(req => req.url().endsWith(api + 'create'));
  await dialog.locator('[type=submit]').click();
  const address = dialog.locator('.xp-private-url');
  await expect(address).toBeVisible({ timeout: 10000 });
  const link = await address.inputValue();
  const body = (await created).postDataJSON();
  expect(Object.keys(body).sort()).toEqual(['envelope', 'grant', 'proof']);
  expect(JSON.stringify(body)).not.toContain(new URL(link).hash.split('.')[1]);
  expect(JSON.stringify(body)).not.toContain('Slecht slapen');
  await expect(dialog.locator('a')).toHaveAttribute('href', link);
  return link;
}

async function unlock(page, link, pin = code) {
  await page.goto(link);
  await page.locator('#xb-private-main input').fill(pin);
  await page.locator('#xb-private-main button[type=submit]').click();
}

test.describe('A private copy across devices', () => {
  test.use(phone);
  for (const live of [true, false]) {
    test((live ? 'live' : 'self-paced') + ' keeps the original response separate from edits and optional feedback', async ({
      academyPage: page, academyOrigin, request, browser,
    }) => {
      const course = await openCourse(page, request, academyOrigin, { live });
      const calls = [];
      page.on('request', req => { if (req.url().includes(api)) calls.push(req.url()); });
      await button(page, 'Slecht slapen, nog geen score').click();
      await rate(page, 4);
      const selected = page.locator('.xb-sheet.is-open .xb-score').nth(3);
      const look = node => [getComputedStyle(node).backgroundColor, getComputedStyle(node).color, getComputedStyle(node).borderRadius];
      const originalStyle = await selected.evaluate(look);
      await button(page, 'Klaar').click();
      await button(page, 'Zelf toevoegen bij Lichaam').click();
      await page.locator('.xb-sheet.is-open').getByRole('textbox').fill('Mijn eigen keuze');
      await rate(page, 3);
      const posted = live && page.waitForResponse(r => r.url().includes('/answer') && r.request().postData()?.includes('Mijn eigen keuze'));
      await button(page.locator('.xb-sheet.is-open'), 'Toevoegen').click();
      if (live) expect((await posted).ok()).toBeTruthy();
      await course.finish();
      await expect(page.locator('.xs-private')).toBeVisible({ timeout: 10000 });
      await expect(page.locator('.xs-save')).toHaveText('Bewaar de afbeeldingen');
      if (!live) await expect.poll(async () => (await course.report()).summary.completedSessions).toBe(1);
      const original = await course.report();
      const stats = Object.values(original.blockStats)[0];
      expect(stats.factors.std_sleep).toEqual({ people: 1, total: 4 });
      const link = await createLink(page, true);
      expect(calls).toEqual([academyOrigin + api + 'create']);
      expect(new URL(link).hash).toMatch(/^#[\w-]{22}\.[\w-]{43}$/);
      const device = await browser.newContext(phone);
      try {
        const personal = await device.newPage();
        const endpoints = [];
        personal.on('request', req => {
          if (req.url().includes('/api/')) endpoints.push(new URL(req.url()).pathname);
        });
        await unlock(personal, link, '5555');
        await expect(personal.getByRole('status')).toContainText('klopt niet');
        await expect(personal.locator('.xb-picker')).toHaveCount(0);
        await unlock(personal, link);
        await expect(button(personal, 'Mijn eigen keuze, 3 van 5')).toBeVisible();
        await button(personal, 'Slecht slapen, 4 van 5').click();
        expect(await personal.locator('.xb-sheet.is-open .xb-score').nth(3).evaluate(look)).toEqual(originalStyle);
        await rate(personal, 2);
        await button(personal, 'Klaar').click();
        await button(personal, 'Moe zijn, nog geen score').click();
        await rate(personal, 1);
        await button(personal, 'Wijzigingen opslaan').click();
        await expect(personal.locator('.xp-private-status')).toContainText('opgeslagen');
        await personal.reload();
        await expect(personal.locator('.xb-picker')).toHaveCount(0);
        await unlock(personal, link);
        await expect(button(personal, 'Slecht slapen, 2 van 5')).toBeVisible();
        await expect(button(personal, 'Moe zijn, 1 van 5')).toBeVisible();
        expect(endpoints).toEqual(['read', 'read', 'open', 'save', 'read', 'open'].map(name => api + name));
        expect(await personal.evaluate(() => JSON.stringify(localStorage))).not.toContain('Mijn eigen keuze');
        expect(await personal.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        const after = await course.report();
        expect(after.summary).toEqual(original.summary);
        expect(after.blockStats).toEqual(original.blockStats);
        await button(page.locator('dialog[open]'), 'Volgende').click();
        const feedback = page.locator('.ac-feedback');
        await feedback.getByRole('textbox').fill('Bedankt');
        await feedback.locator('.el-pilot-submit').click();
        await expect(feedback.getByRole('status')).toContainText('Bedankt');
        expect((await course.report()).pilotFeedback).toEqual([expect.objectContaining({ comment: 'Bedankt' })]);
        personal.once('dialog', dialog => dialog.accept());
        await button(personal, 'Privékopie verwijderen').click();
        await expect(personal.locator('main')).toContainText('verwijderd');
        await unlock(personal, link);
        await expect(personal.getByRole('status')).toContainText('verlopen of verwijderd');
      } finally { await device.close(); }
    });
  }
});

test('one link keeps both scoring styles, excludes a hidden exercise and rejects conflicting or paused edits', async ({
  academyPage: page, academyOrigin, request, browser,
}) => {
  const course = await openCourse(page, request, academyOrigin, { several: true });
  await button(page, 'Slecht slapen, nog geen score').click();
  await rate(page, 4);
  await course.finish();
  const old = page.locator('.xb-panel.is-active .xb-chip').first();
  await old.click();
  await course.finish();
  await button(page, 'Slecht slapen, nog geen score').click();
  await rate(page, 3);
  await course.finish();
  const link = await createLink(page);
  await unlock(page, link);
  const selector = page.locator('main select');
  await expect(selector.locator('option')).toHaveText(['1 · Thuis', '2 · Op mijn werk']);
  await selector.selectOption('1');
  await expect(old).toHaveAttribute('data-level', '1');
  await old.click();
  await selector.selectOption('0');
  await button(page, 'Slecht slapen, 4 van 5').click();
  await rate(page, 2);
  const admin = async action => {
    const url = academyOrigin + api + 'settings';
    const { revision } = await (await request.get(url, { headers })).json();
    const res = await request.post(url, { headers, data: { action, revision, confirm: true } });
    expect(res.ok(), await res.text()).toBe(true);
  };
  const save = button(page, 'Wijzigingen opslaan');
  await admin('pause');
  await save.click();
  await expect(page.locator('.xp-private-status')).toContainText('gepauzeerd');
  await admin('resume');
  const other = await browser.newPage();
  try {
    await unlock(other, link);
    await button(other, 'Slecht slapen, 4 van 5').click();
    await rate(other, 1);
    await save.click();
    await expect(page.locator('.xp-private-status')).toHaveText('Je wijzigingen zijn opgeslagen.');
    await button(other, 'Wijzigingen opslaan').click();
    await expect(other.locator('.xp-private-status')).toContainText('ergens anders gewijzigd');
    await page.reload();
    await unlock(page, link);
    await expect(button(page, 'Slecht slapen, 2 van 5')).toBeVisible();
    await selector.selectOption('1');
    await expect(old).toHaveAttribute('data-level', '2');
    await admin('deleteAll');
    await old.click();
    await save.click();
    await expect(page.locator('.xp-private-status')).toContainText('verwijderd');
  } finally { await other.close(); }
});

test('the private option respects the author setting', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await openCourse(page, request, academyOrigin, { included: false });
  await button(page, 'Slecht slapen, nog geen score').click();
  await rate(page, 4);
  await course.finish();
  await expect(page.locator('.xs-save')).toBeEnabled();
  await expect(page.locator('.xs-private')).toHaveCount(0);
});

test('German on a small dark screen keeps the link and return controls in German', async ({
  academyPage: page, academyOrigin, request,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.emulateMedia({ colorScheme: 'dark' });
  const course = await openCourse(page, request, academyOrigin, { lang: 'de' });
  await page.locator('.xb-panel.is-active .xb-tile').first().click();
  await rate(page, 2);
  await course.finish();
  await expect(page.locator('.xs-private')).toContainText('Waage später anpassen');
  const link = await createLink(page);
  expect(await page.locator('dialog[open]').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  await unlock(page, link);
  await expect(page.locator('h1')).toHaveText('Meine Waage');
  await expect(page.locator('.xb-panel.is-active .xb-tile').first()).toContainText('Schlecht schlafen');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
