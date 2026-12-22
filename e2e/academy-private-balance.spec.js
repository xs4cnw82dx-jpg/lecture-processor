const { test, expect } = require('./helpers/academy-service');
const Model = require('../static/js/elearning-model');
const { readFile } = require('node:fs/promises');

const headers = { Authorization: 'Bearer academy-preview-token' };
const api = '/api/academy/private-balances/';
const phone = { viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' };
const button = (where, name) => where.getByRole('button', { name, exact: true });
const code = '0426';

test.use({ reducedMotion: 'reduce' });

async function openCourse(page, request, origin, { live = false, several = false, included = true, lang = 'nl' } = {}) {
  const steps = (several ? ['Thuis', 'Op mijn werk', 'Niet meenemen'] : ['Thuis']).map((name, i) => {
    const block = Model.createBlock('balance_scale');
    block.settings.saveToSummary = included && i !== 2;
    block.data.title = { nl: name, de: 'Zu Hause' };
    block.data.scaleStyle = i === 1 ? 'classic' : 'scores';
    if (several && !i) {
      block.data.loadLabel.nl = 'Kost energie';
      block.data.resourceLabel.nl = 'Geeft energie';
      block.data.colors = { loadText: '#473faf', loadPan: '#8452aa', resourceText: '#006644', resourcePan: '#116644' };
    }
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

async function maskedCode(field) {
  await expect(field).toHaveAttribute('type', 'text');
  await expect(field).toHaveAttribute('autocomplete', 'off');
  await expect(field).toHaveAttribute('inputmode', 'numeric');
  // iOS also treats a text box with the browser's password mask as an account password.
  await expect(field).toHaveCSS('-webkit-text-security', 'none');
  await field.focus();
  await field.page().keyboard.insertText(code);
  await expect(field).toHaveValue('••••');
  const toggle = field.locator('..').getByRole('button');
  await toggle.click();
  await expect(field).toHaveCSS('-webkit-text-security', 'none');
  await expect(field).toHaveValue(code);
  await toggle.click();
  await expect(field).toHaveValue('••••');
}

async function createLink(page, verify = false) {
  const trigger = page.locator('.xs-private');
  await trigger.click();
  const dialog = page.locator('dialog[open]');
  const fields = dialog.locator('input');
  if (verify) {
    await expect(trigger).toContainText('Pas je weegschaal later aan');
    await expect(dialog).toContainText('Ook de beheerder');
    await maskedCode(fields.first());
    await maskedCode(fields.last());
    await fields.first().fill('123');
    await fields.last().fill('123');
    await dialog.locator('[type=submit]').click();
    await expect(dialog.getByRole('status')).toContainText('precies 4');
    await fields.first().fill(code);
    await expect(dialog.locator('#xp-private-code-error')).toBeEmpty();
    await fields.last().fill('0000');
    await dialog.locator('[type=submit]').click();
    await expect(fields.last()).toBeFocused();
    await expect(dialog.getByRole('status')).toContainText('verschillen');
    await expect(fields.first()).toHaveValue('••••');
    await fields.last().fill(code);
    await expect(dialog.locator('#xp-private-code-error')).toBeEmpty();
    await expect(fields.last()).not.toHaveAttribute('aria-invalid', 'true');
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

async function unlock(page, link, pin = code, verify = false) {
  await page.goto(link);
  const field = page.locator('#xb-private-main input');
  if (verify) await maskedCode(field);
  else await field.fill(pin);
  await page.locator('#xb-private-main button[type=submit]').click();
}

test.describe('A private copy across devices', () => {
  test.use(phone);
  test('tapping Show keeps late hardware digits and the selection in the active code field', async ({
    academyPage: page, academyOrigin, request,
  }) => {
    const course = await openCourse(page, request, academyOrigin);
    await button(page, 'Slecht slapen, nog geen score').click();
    await rate(page, 4);
    await course.finish();
    await page.locator('.xs-private').click();
    const dialog = page.getByRole('dialog');
    const first = dialog.getByLabel('Kies een code van 4 cijfers', { exact: true });
    const second = dialog.getByLabel('Herhaal je code', { exact: true });
    const showFirst = first.locator('..').getByRole('button');
    const showSecond = second.locator('..').getByRole('button');
    expect((await showFirst.boundingBox()).height).toBeGreaterThanOrEqual(48);
    await first.tap();
    await page.keyboard.type('36a');
    // Safari can finish delivering the burst after the tap on Show.
    await showFirst.tap();
    await page.keyboard.press('9');
    await expect(first).toHaveValue('369');
    // Both taps near the top edge of the field must register, including a quick hide.
    await showFirst.tap({ position: { x: 15, y: 1 } });
    await expect(first).toHaveValue('•••');
    await showFirst.tap({ position: { x: 15, y: 1 } });
    await expect(first).toHaveValue('369');
    await first.evaluate(input => input.setSelectionRange(1, 2));
    await showFirst.tap();
    await page.keyboard.press('1');
    await expect(first).toHaveValue('•••');
    await second.tap();
    await page.keyboard.type('05');
    await showFirst.tap();
    await page.keyboard.press('2');
    await expect(first).toHaveValue('319');
    await expect(second).toHaveValue('•••');
    await showSecond.click();
    await page.keyboard.press('4');
    await expect(second).toHaveValue('0524');
    // An intentional keyboard focus change must still work. No keys are
    // forwarded from a button to an input the participant has left.
    await showFirst.focus();
    await page.keyboard.press('Space');
    await page.keyboard.press('8');
    await expect(showFirst).toBeFocused();
    await expect(first).toHaveValue('•••');
    await expect(second).toHaveValue('0524');
  });

  test('autosave and retry stay below the choices as the participant scrolls', async ({
    academyPage: page, academyOrigin, request,
  }) => {
    await revisit(page, request, academyOrigin);
    const status = page.locator('.xp-private-sync').getByRole('status');
    const retry = button(page, 'Opnieuw proberen');
    const choice = button(page, 'Werkdruk, nog geen score');
    async function checkChoice() {
      // Bring the choice into the bottom of the screen without Playwright
      // scrolling it away from an overlapping control before a tap.
      const reachable = await choice.evaluate(tile => {
        const rect = tile.getBoundingClientRect();
        scrollBy(0, rect.top + rect.height / 2 - innerHeight + 24);
        const { left, top, width, height } = tile.getBoundingClientRect();
        return tile.contains(document.elementFromPoint(left + width / 2, top + height / 2));
      });
      expect(reachable).toBe(true);
      await expect(status).not.toBeInViewport();
    }

    await expect(status).toContainText('Automatisch opslaan');
    await checkChoice();
    await page.route(academyOrigin + api + 'save', route => route.abort('internetdisconnected'), { times: 1 });
    await button(page, 'Slecht slapen, 4 van 5').click();
    await rate(page, 2);
    await expect(status).toContainText('Controleer je verbinding');
    await checkChoice();
    await retry.focus();
    await expect(retry).toBeInViewport();
    await expect(status).toBeInViewport();
    await retry.press('Enter');
    await expect(status).toHaveText('Je wijzigingen zijn opgeslagen.');
    await checkChoice();
  });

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
        await unlock(personal, link, code, true);
        await expect(button(personal, 'Mijn eigen keuze, 3 van 5')).toBeVisible();
        await button(personal, 'Slecht slapen, 4 van 5').click();
        expect(await personal.locator('.xb-sheet.is-open .xb-score').nth(3).evaluate(look)).toEqual(originalStyle);
        await rate(personal, 2);
        await button(personal, 'Klaar').click();
        await button(personal, 'Moe zijn, nog geen score').click();
        await rate(personal, 1);
        await expect(button(personal, 'Wijzigingen opslaan')).toHaveCount(0);
        await expect(personal.locator('.xp-private-status')).toHaveText('Je wijzigingen zijn opgeslagen.');
        await personal.reload();
        await expect(personal.locator('.xb-picker')).toHaveCount(0);
        await unlock(personal, link);
        await expect(button(personal, 'Slecht slapen, 2 van 5')).toBeVisible();
        await expect(button(personal, 'Moe zijn, 1 van 5')).toBeVisible();
        expect(endpoints.filter(path => path === api + 'save').length).toBeGreaterThan(0);
        expect(endpoints.filter(path => path !== api + 'save')).toEqual(['read', 'read', 'open', 'read', 'open'].map(name => api + name));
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

async function revisit(page, request, academyOrigin, several = false) {
  const course = await openCourse(page, request, academyOrigin, { several });
  await button(page, 'Slecht slapen, nog geen score').click();
  await rate(page, 4);
  await course.finish();
  if (several) {
    await page.locator('.xb-panel.is-active .xb-chip').first().click();
    await course.finish();
    await button(page, 'Slecht slapen, nog geen score').click();
    await rate(page, 3);
    await course.finish();
  }
  const link = await createLink(page);
  await unlock(page, link);
  await expect(button(page, 'Slecht slapen, 4 van 5')).toBeVisible();
  return link;
}

test('one link keeps both scoring styles, excludes a hidden exercise and rejects conflicting or paused edits', async ({
  academyPage: page, academyOrigin, request, browser,
}) => {
  const link = await revisit(page, request, academyOrigin, true);
  const old = page.locator('.xb-panel.is-active .xb-chip').first();
  const admin = async action => {
    const url = academyOrigin + api + 'settings';
    const { revision } = await (await request.get(url, { headers })).json();
    const res = await request.post(url, { headers, data: { action, revision, confirm: true } });
    expect(res.ok(), await res.text()).toBe(true);
  };
  const selector = page.locator('main select');
  await expect(selector.locator('option')).toHaveText(['1 · Thuis', '2 · Op mijn werk']);
  await admin('pause');
  try {
    await selector.selectOption('1');
    await expect(old).toHaveAttribute('data-level', '1');
    await old.click();
    await selector.selectOption('0');
    await button(page, 'Slecht slapen, 4 van 5').click();
    await rate(page, 2);
    await expect(page.locator('.xp-private-status')).toContainText('gepauzeerd');
  } finally { await admin('resume'); }
  const other = await browser.newPage({ reducedMotion: 'reduce' });
  try {
    await unlock(other, link);
    await expect(button(other, 'Slecht slapen, 4 van 5')).toBeVisible();
    await button(page, 'Opnieuw proberen').click();
    await expect(page.locator('.xp-private-status')).toHaveText('Je wijzigingen zijn opgeslagen.');
    await button(other, 'Slecht slapen, 4 van 5').click();
    await rate(other, 1);
    await expect(other.locator('.xp-private-status')).toContainText('ergens anders gewijzigd');
    await rate(other, 5);
    await expect(other.locator('.xp-private-status')).toContainText('ergens anders gewijzigd');
    await expect(button(other, 'Opnieuw proberen')).toHaveCount(0);
    await page.reload();
    await unlock(page, link);
    await expect(button(page, 'Slecht slapen, 2 van 5')).toBeVisible();
    await selector.selectOption('1');
    await expect(old).toHaveAttribute('data-level', '2');
    await admin('deleteAll');
    await old.click();
    await expect(page.locator('.xp-private-status')).toContainText('verwijderd');
  } finally { await other.close(); }
});

test('a slow save serializes later changes and Close waits for the last revision', async ({
  academyPage: page, academyOrigin, request,
}) => {
  const link = await revisit(page, request, academyOrigin);
  const status = page.locator('.xp-private-status');
  await expect(status).toContainText('Automatisch');
  let release;
  const wait = new Promise(resolve => { release = resolve; });
  const writes = [];
  await page.route(academyOrigin + api + 'save', async route => {
    writes.push(route.request().postDataJSON());
    if (writes.length === 1) await wait;
    await route.continue();
  });
  await button(page, 'Slecht slapen, 4 van 5').click();
  const pending = await page.locator('.xb-sheet.is-open').evaluate(sheet => {
    const scores = sheet.querySelectorAll('input[type=radio]');
    scores[0].click();
    scores[1].click();
    return document.querySelector('.xp-private-status').textContent;
  });
  expect(pending).toContain('Opslaan begint zo');
  await expect.poll(() => writes.length).toBe(1);
  await expect(status).toHaveText('Wijzigingen opslaan…');
  // The page may still be scrolling smoothly to the opened panel; in WebKit that movement can undo this one.
  await expect(async () => {
    await status.evaluate(node => node.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await expect(status).toBeInViewport({ timeout: 500 });
  }).toPass({ timeout: 5000 });
  await rate(page, 3);
  await rate(page, 5);
  await button(page, 'Sluiten').click();
  await expect(button(page, 'Sluiten')).toBeDisabled();
  expect(writes).toHaveLength(1);
  expect(await page.evaluate(() => dispatchEvent(new Event('beforeunload', { cancelable: true })))).toBe(false);
  release();
  await expect(button(page, 'Weegschaal openen')).toBeVisible();
  expect(writes.map(r => r.revision)).toEqual([1, 2]);
  expect(writes[1].envelope).not.toBe(writes[0].envelope);
  for (const body of writes) {
    expect(Object.keys(body).sort()).toEqual(['envelope', 'handle', 'proof', 'revision']);
    expect(JSON.stringify(body)).not.toContain('Slecht slapen');
  }
  await unlock(page, link);
  await expect(button(page, 'Slecht slapen, 5 van 5')).toBeVisible();
});

test('rapid edits and beforeunload save the newest scores even when timers cannot run', async ({
  academyPage: page, academyOrigin, request,
}) => {
  const link = await revisit(page, request, academyOrigin);
  const save = academyOrigin + api + 'save';
  const writes = [];
  page.on('request', req => { if (req.url() === save) writes.push(req.postDataJSON()); });
  await button(page, 'Slecht slapen, 4 van 5').click();
  await page.clock.install();
  await page.clock.pauseAt(Date.now() + 1000);
  // A phone can terminate a foreground tab before firing any exit event.
  for (const name of ['5', '3']) {
    await page.locator('.xb-sheet.is-open').getByRole('radio', { name }).evaluate(node => node.click());
    await expect(page.locator('.xp-private-status')).toHaveText('Je wijzigingen zijn opgeslagen.');
  }
  const warned = await page.locator('.xb-sheet.is-open').evaluate(sheet => {
    const scores = sheet.querySelectorAll('input[type=radio]');
    scores[0].click();
    const allowed = dispatchEvent(new Event('beforeunload', { cancelable: true }));
    // The participant chose to stay and made a correction while encryption
    // was still running. Only the last selection should reach the server.
    scores[1].click();
    return !allowed;
  });
  expect(warned).toBe(true);
  await expect(page.locator('.xp-private-status')).toHaveText('Je wijzigingen zijn opgeslagen.');
  await page.clock.resume();
  expect(writes.map(r => r.revision)).toEqual([1, 2, 3]);
  expect(Object.keys(writes[0]).sort()).toEqual(['envelope', 'handle', 'proof', 'revision']);
  await page.reload();
  await unlock(page, link);
  await expect(button(page, 'Slecht slapen, 2 van 5')).toBeVisible();
});

test('retry recognizes a lost save reply and continues with only the newer local changes', async ({
  academyPage: page, academyOrigin, request,
}) => {
  const link = await revisit(page, request, academyOrigin);
  const save = academyOrigin + api + 'save';
  const writes = [];
  page.on('request', req => { if (req.url() === save) writes.push(req.postDataJSON().revision); });
  await page.route(save, async route => {
    const response = await route.fetch();
    if (response.ok()) await route.abort('failed');
    else await route.fulfill({ response });
  }, { times: 2 });
  const status = page.locator('.xp-private-status');
  await button(page, 'Slecht slapen, 4 van 5').click();
  await rate(page, 1);
  await expect(status).toContainText('Nog niet opgeslagen');
  await button(page, 'Opnieuw proberen').click();
  await expect(status).toHaveText('Je wijzigingen zijn opgeslagen.');
  expect(writes).toEqual([1]);
  await rate(page, 2);
  await expect(status).toContainText('Nog niet opgeslagen');
  await rate(page, 3);
  await button(page, 'Opnieuw proberen').click();
  await expect(status).toHaveText('Je wijzigingen zijn opgeslagen.');
  expect(writes).toEqual([1, 2, 3]);
  await page.reload();
  await unlock(page, link);
  await expect(button(page, 'Slecht slapen, 3 van 5')).toBeVisible();
});

test('retry never accepts a different device’s ciphertext as a lost reply', async ({
  academyPage: page, academyOrigin, request, browser,
}) => {
  const link = await revisit(page, request, academyOrigin);
  const save = academyOrigin + api + 'save';
  const writes = [];
  page.on('request', req => { if (req.url() === save) writes.push(req.postDataJSON().revision); });
  await page.route(save, route => route.abort('failed'), { times: 1 });
  await button(page, 'Slecht slapen, 4 van 5').click();
  await rate(page, 2);
  await expect(page.locator('.xp-private-status')).toContainText('Nog niet opgeslagen');
  const other = await browser.newPage({ reducedMotion: 'reduce' });
  try {
    await unlock(other, link);
    await button(other, 'Slecht slapen, 4 van 5').click();
    await rate(other, 3);
    await expect(other.locator('.xp-private-status')).toHaveText('Je wijzigingen zijn opgeslagen.');
    await rate(page, 5);
    await button(page, 'Opnieuw proberen').click();
    await expect(page.locator('.xp-private-status')).toContainText('ergens anders gewijzigd');
    await expect(button(page, 'Opnieuw proberen')).toHaveCount(0);
    expect(writes).toEqual([1]);
    await other.reload();
    await unlock(other, link);
    await expect(button(other, 'Slecht slapen, 3 van 5')).toBeVisible();
  } finally { await other.close(); }
});

test('failed close keeps edits in memory for retry, then pagehide flushes and locks immediately', async ({
  academyPage: page, academyOrigin, request,
}) => {
  const link = await revisit(page, request, academyOrigin);
  const save = academyOrigin + api + 'save';
  let fail;
  const delayed = new Promise(resolve => { fail = resolve; });
  await page.route(save, async route => {
    await delayed;
    await route.abort('failed');
  }, { times: 1 });
  await button(page, 'Slecht slapen, 4 van 5').click();
  await rate(page, 2);
  await button(page, 'Sluiten').click();
  await expect(button(page, 'Sluiten')).toBeDisabled();
  fail();
  await expect(page.locator('.xp-private-status')).toContainText('Nog niet opgeslagen');
  await expect(button(page, 'Slecht slapen, 2 van 5')).toBeVisible();
  page.once('dialog', dialog => dialog.dismiss());
  await button(page, 'Sluiten').click();
  await rate(page, 3);
  await button(page, 'Opnieuw proberen').click();
  await expect(page.locator('.xp-private-status')).toHaveText('Je wijzigingen zijn opgeslagen.');
  await page.route(save, route => route.abort('internetdisconnected'), { times: 1 });
  await rate(page, 5);
  await expect(page.locator('.xp-private-status')).toContainText('Controleer je verbinding');
  await button(page, 'Opnieuw proberen').scrollIntoViewIfNeeded();
  await expect(button(page, 'Opnieuw proberen')).toBeInViewport();
  expect(await page.evaluate(() => document.querySelector('.xb-sheet.is-open').getBoundingClientRect().bottom
    <= document.querySelector('.xp-private-sync').getBoundingClientRect().top)).toBe(true);
  await page.evaluate(() => dispatchEvent(new Event('online')));
  await expect(page.locator('.xp-private-status')).toHaveText('Je wijzigingen zijn opgeslagen.');
  await page.reload();
  await unlock(page, link);
  await button(page, 'Slecht slapen, 5 van 5').click();
  const pending = page.waitForResponse(save);
  await rate(page, 1);
  await page.evaluate(() => dispatchEvent(new Event('pagehide')));
  await expect(page.locator('.xb-picker')).toHaveCount(0);
  await expect(page.locator('main input')).toHaveValue('');
  expect((await pending).ok()).toBe(true);
  await unlock(page, link);
  await expect(button(page, 'Slecht slapen, 1 van 5')).toBeVisible();
});

test('a numeric code stays masked during corrections, range replacement and paste', async ({
  academyPage: page, academyOrigin,
}) => {
  await page.goto(academyOrigin + '/mijn-weegschaal?lang=nl#' + 'a'.repeat(22) + '.' + 'b'.repeat(43));
  const field = page.getByLabel('Je code van 4 cijfers', { exact: true });
  await field.pressSequentially('01a26');
  await expect(field).toHaveValue('••••');
  await field.press('ArrowLeft');
  await field.press('ArrowLeft');
  await field.press('Backspace');
  await expect(field).toHaveValue('•••');
  await field.press('x');
  await field.press('4');
  await button(page, 'Toon').click();
  await expect(field).toHaveValue(code);
  await button(page, 'Verberg').click();
  await expect(field).toHaveValue('••••');
  await field.evaluate(input => { input.focus(); input.setSelectionRange(1, 3); });
  await page.keyboard.insertText('53');
  await button(page, 'Toon').click();
  await expect(field).toHaveValue('0536');
  // Show retains the caret just after the replacement. Home scrolls the
  // page on WebKit, so use native left arrows to reach the first digit.
  await expect(field).toBeFocused();
  await expect(field).toHaveJSProperty('selectionStart', 3);
  for (let step = 0; step < 3; step++) await field.press('ArrowLeft');
  await field.press('Delete');
  await expect(field).toHaveValue('536');
  await field.fill('0789');
  await button(page, 'Verberg').click();
  await expect(field).toHaveValue('••••');
  await field.fill('');
  await page.keyboard.insertText(code);
  await expect(field).toHaveValue('••••');
  await button(page, 'Toon').click();
  await expect(field).toHaveValue(code);
});

test('downloaded pictures match the edited scale with its custom labels, colours and personal choices', async ({
  academyPage: page, academyOrigin, request,
}) => {
  await revisit(page, request, academyOrigin, true);
  const writes = [];
  page.on('request', req => { if (req.url() === academyOrigin + api + 'save') writes.push(req.postDataJSON().revision); });
  const image = button(page, 'Bewaar als afbeelding');
  const download = async () => {
    const [file] = await Promise.all([page.waitForEvent('download'), image.click()]);
    expect(file.suggestedFilename()).toMatch(/\.jpg$/);
    return readFile(await file.path());
  };
  const before = await download();
  await button(page, 'Zelf toevoegen bij Lichaam').click();
  await page.locator('.xb-sheet.is-open').getByRole('textbox').pressSequentially('Mijn avonddienst');
  await rate(page, 3);
  expect(writes).toEqual([]);
  await button(page.locator('.xb-sheet.is-open'), 'Toevoegen').click();
  const edited = await download();
  await expect(page.locator('.xp-private-status')).toHaveText('Je wijzigingen zijn opgeslagen.');
  expect(writes).toEqual([1]);
  expect(edited.equals(before)).toBe(false);
  // Compare the actual JPEG with a card made independently from the expected selections.
  const reference = await page.evaluate(async () => {
    const data = { factors: [{ id: 'sleep', label: 'Slecht slapen', category: 'load', domain: 'bio' }] };
    const value = { _v: 2, sleep: 4, _custom: [{ label: 'Mijn avonddienst', score: 3, domain: 'bio', category: 'load' }] };
    const [card] = await window.XpedSummaryCard.makeCards({
      lang: 'nl', title: 'Thuis', titles: { balance: 'Mijn weegschaal' },
      balance: {
        sides: window.XpedBalance.sidesOf(data, value, label => label),
        titles: { load: 'Kost energie', resource: 'Geeft energie' },
        colors: { loadText: '#473faf', loadPan: '#8452aa', resourceText: '#006644', resourcePan: '#116644' },
      },
    });
    const reader = new FileReader();
    return new Promise(resolve => {
      reader.onload = () => resolve(reader.result.split(',')[1]);
      reader.readAsDataURL(card.blob);
    });
  });
  expect(edited.equals(Buffer.from(reference, 'base64'))).toBe(true);
  const selector = page.locator('main select');
  await selector.selectOption('1');
  expect((await download()).equals(edited)).toBe(false);
  await selector.selectOption('0');
  expect((await download()).equals(edited)).toBe(true);
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain('Mijn avonddienst');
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
  await expect(button(page, 'Als Bild speichern')).toBeEnabled();
  await page.locator('.xb-panel.is-active .xb-tile').first().click();
  await rate(page, 5);
  await expect(page.locator('.xp-private-status')).toHaveText('Ihre Änderungen sind gespeichert.');
  await page.route(academyOrigin + api + 'save', route => route.abort('internetdisconnected'), { times: 1 });
  await rate(page, 3);
  const retry = button(page, 'Erneut versuchen');
  await retry.scrollIntoViewIfNeeded();
  // The longer German label should fit without breaking a word inside the button.
  expect(await retry.evaluate(node => {
    const label = document.createRange();
    label.selectNodeContents(node);
    return label.getClientRects().length;
  })).toBe(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await retry.click();
  await expect(page.locator('.xp-private-status')).toHaveText('Ihre Änderungen sind gespeichert.');
});
