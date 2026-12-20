const { test, expect } = require('./helpers/academy-service');
const Model = require('../static/js/elearning-model');

const headers = { Authorization: 'Bearer academy-preview-token' };
const text = (nl, de = nl) => ({ nl, de });
const heavy = text('Wat zou je vandaag kunnen verlichten?', 'Was könnte Sie heute entlasten?');
const even = text('Wat helpt je om dit vast te houden?', 'Was hilft Ihnen, das beizubehalten?');

async function create(request, origin, { lang = 'nl', enabled = true, classic = false, noCards = false, feedback, enabledLanguages = [lang] } = {}) {
  const block = Model.createBlock('balance_scale');
  block.data.scaleStyle = classic ? 'classic' : 'scores';
  block.data.overloadTip = heavy;
  block.data.balancedTip = even;
  const startPage = { title: text('Balans', 'Gleichgewicht'), feedback };
  if (!noCards) startPage.takeaway = { points: [{ id: 'keep', label: text('Mijn aandachtspunt', 'Mein Ziel') }] };
  const creation = await request.post(origin + '/api/elearning/expeditions', { headers, data: {
    title: 'Balans', deliveryMode: 'hybrid', defaultLanguage: lang, enabledLanguages, startPage,
    modules: [{ id: 'module', title: text('Station'), steps: [
      { id: 'step', title: text('Mijn balans', 'Meine Balance'), blocks: noCards ? [] : [block] },
    ] }],
  } });
  expect(creation.ok(), await creation.text()).toBe(true);
  const { expedition } = await creation.json();
  const api = origin + '/api/elearning/expeditions/' + expedition.id;
  const { share } = await (await request.post(api + '/sharing', { headers, data: {
    action: 'update_public', enabled: true, collectResponses: true, collectPilotFeedback: enabled, allowStepComments: enabled,
  } })).json();
  return {
    api, id: expedition.id,
    report: async () => (await request.get(api + '/responses', { headers })).json(),
    async open(page, live, choice = 'share') {
      if (!live) {
        await page.goto(origin + '/start/' + share.token + '?lang=' + lang);
        await page.locator('.xped-hero-cta-row button').click();
        await page.locator('.el-consent-card input[value=' + choice + ']').check();
        await page.locator('.el-consent-card [type=submit]').click();
        return () => page.locator('.el-player-nav .xped-btn-primary').click();
      }
      const { session } = await (await request.post(api + '/live-sessions', { headers, data: {} })).json();
      const patch = async data => expect((await request.patch(origin + '/api/elearning/live-sessions/' + session.code, { headers, data })).ok()).toBe(true);
      await patch({ currentSlideIndex: 1 });
      await page.goto(origin + '/doe-mee/' + session.code + '?lang=' + lang);
      if (enabled) await expect(page.locator('.xl-privacy-line')).toContainText(lang === 'nl' ? 'Opmerkingen' : 'Kommentare');
      await page.locator('.xl-welcome-card .xl-cta-btn').click();
      return () => patch({ status: 'ended' });
    },
  };
}

async function submitComment(page) {
  const comment = page.locator('.ac-step-comment');
  await comment.getByRole('button').first().click();
  const panel = comment.locator('.el-review-panel');
  await panel.getByRole('textbox').fill('Extra uitleg');
  await panel.getByRole('button').click();
  await expect(panel.getByRole('status')).toBeVisible();
}

async function rate(page, number) {
  await page.locator('.xb-sheet.is-open').getByRole('radio', { name: String(number), exact: true }).tap();
}

async function expectScoreControlsInView(page) {
  await expect.poll(() => page.locator('.xb-sheet.is-open').evaluate(sheet => {
    const controls = sheet.querySelectorAll('input, button:not([hidden])');
    return [...controls].every(node => {
      const { x, width, top, bottom } = node.getBoundingClientRect();
      return [top + 4, bottom - 4].every(y => node.contains(document.elementFromPoint(x + width / 2, y)));
    });
  })).toBe(true);
}

test.describe('participant phones', () => {
  test.use({ viewport: { width: 375, height: 667 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' });

  for (const live of [true, false]) {
    const mode = live ? 'live' : 'self-paced';

    test(mode + ' advice waits for both sides and a closed score panel, then follows changed and cleared scores', async ({ academyPage: page, academyOrigin, request }) => {
      const lang = live ? 'nl' : 'de';
      await page.emulateMedia({ colorScheme: live ? 'light' : 'dark' });
      const course = await create(request, academyOrigin, { lang });
      await course.open(page, live);
      await expect(page.locator('.xb-intro')).toContainText(live ? '1 tot 5' : '1 bis 5');
      const advice = page.locator('.xb-advice');
      const activeTile = page.locator('.xb-panel.is-active .xb-tile:not(.is-add)').first();
      const done = page.locator('.xb-sheet.is-open .xb-done');
      await activeTile.tap();
      await expect(advice).toBeHidden();
      await rate(page, 4);
      await expect(advice).toBeHidden();
      await expectScoreControlsInView(page);
      await expect(page.locator('.xb-sheet.is-open').getByRole('radio', { name: '4' })).toBeFocused();
      await done.tap();
      await expect(advice).toBeHidden();
      await page.locator('.xb-tab').last().tap();
      await activeTile.tap();
      await rate(page, 4);
      await expect(advice).toBeHidden();
      await expectScoreControlsInView(page);
      await done.tap();
      await expect(advice).toHaveText(even[lang]);
      await expect(advice).toBeVisible();
      await advice.scrollIntoViewIfNeeded();
      await expect(advice).toBeInViewport({ ratio: 1 });
      expect(await advice.evaluate(node => node.getBoundingClientRect().top >
        document.querySelector('.xb-panels').getBoundingClientRect().bottom)).toBe(true);
      const balanced = await advice.evaluate(node => getComputedStyle(node).backgroundColor);
      await activeTile.tap();
      await expect(advice).toBeHidden();
      await rate(page, 1);
      await expect(advice).toBeHidden();
      await page.keyboard.press('Escape');
      await expect(advice).toHaveText(heavy[lang]);
      await expect(advice).toBeVisible();
      expect(await advice.evaluate(node => getComputedStyle(node).backgroundColor)).not.toBe(balanced);
      await activeTile.tap();
      await page.locator('.xb-sheet.is-open .xb-remove').tap();
      await expect(advice).toBeHidden();
      await page.locator('.xb-tab').first().tap();
      await activeTile.tap();
      await page.locator('.xb-sheet.is-open .xb-remove').tap();
      await expect(advice).toBeHidden();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    });

    test(mode + ' comments and feedback reach only the report and preserve downloads', async ({ academyPage: page, academyOrigin, request }) => {
      await page.emulateMedia({ colorScheme: live ? 'light' : 'dark' });
      const course = await create(request, academyOrigin);
      const finish = await course.open(page, live);
      await page.locator('.xb-panel.is-active .xb-tile:not(.is-add)').first().tap();
      await rate(page, 3);
      if (live) await expect(page.locator('#xl-status-text')).toContainText('Verstuurd');
      await submitComment(page);
      expect((await course.report()).stepComments.map(row => row.comment)).toEqual(['Extra uitleg']);
      await finish();
      const strip = page.locator('.xs-strip');
      await expect(strip.locator('.xs-card img')).toHaveCount(2, { timeout: 8000 });
      await expect(strip.locator('img').last()).toHaveAttribute('alt', /Slecht slapen/);
      const actions = page.locator('.xs-buttons').getByRole('button');
      await expect(actions).toHaveCount(3);
      await expect(actions.nth(0)).toHaveAccessibleName('Bewaar de afbeeldingen');
      await expect(actions.nth(1)).toHaveAccessibleName('Bewaar als PDF');
      await expect(actions.nth(2)).toHaveAccessibleName(/Pas je weegschaal later aan/);
      const styles = await actions.evaluateAll(buttons => buttons.map(button => {
        const { backgroundColor, border, color, height, width } = getComputedStyle(button);
        return { backgroundColor, border, color, height, width };
      }));
      expect(styles[0]).toEqual(styles[1]);
      expect(styles[1]).toEqual(styles[2]);
      await strip.getByRole('checkbox').first().uncheck();
      const images = () => strip.locator('img').evaluateAll(nodes => nodes.map(node => node.src));
      const original = await images();
      const open = page.getByRole('button', { name: 'Volgende', exact: true });
      const back = page.getByRole('button', { name: 'Terug naar de eindkaarten' });
      const form = page.locator('.el-pilot-card');
      await expect(form).toBeHidden();
      await expect(open).toHaveAccessibleDescription(/vrijwillig/);
      await strip.evaluate(node => { node.scrollLeft = node.scrollWidth; });
      const position = await strip.evaluate(node => node.scrollLeft);
      expect(position).toBeGreaterThan(0);
      await open.tap();
      await expect(strip).toBeHidden();
      await expect(form.locator('h2')).toBeInViewport();
      const choice = form.getByRole('group').first().getByRole('button', { name: '4' });
      await choice.tap();
      await form.getByRole('textbox').fill('Bedankt');
      await back.tap();
      await expect(form).toBeHidden();
      await expect(strip).toBeInViewport();
      await expect.poll(() => strip.evaluate(node => node.scrollLeft)).toEqual(position);
      await expect(strip.getByRole('checkbox').first()).not.toBeChecked();
      await open.tap();
      await expect(choice).toHaveAttribute('aria-pressed', 'true');
      await expect(form.getByRole('textbox')).toHaveValue('Bedankt');
      await form.locator('.el-pilot-submit').tap();
      await expect(form.getByRole('status')).toHaveText('Bedankt voor je feedback!');
      await back.tap();
      await expect(open).toBeHidden();
      expect(await images()).toEqual(original);
      await expect(strip.getByRole('checkbox').first()).not.toBeChecked();
      await expect(page.locator('.xs-save')).toBeEnabled();
      await expect(page.locator('.xs-pdf')).toBeEnabled();
      await page.evaluate(() => { window.print = () => {}; });
      await page.locator('.xs-pdf').tap();
      await expect(page.locator('.xs-print-sides li')).toHaveText(['Slecht slapen, 3 van 5']);
      const report = await course.report();
      expect(report.stepComments).toHaveLength(1);
      expect(report.pilotFeedback).toEqual([expect.objectContaining({ clarity: 4, comment: 'Bedankt' })]);
      expect(report.summary.completedSessions).toBe(live ? 0 : 1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    });

    test(mode + ' can skip feedback without submitting a draft', async ({ academyPage: page, academyOrigin, request }) => {
      const course = await create(request, academyOrigin);
      const finish = await course.open(page, live);
      await finish();
      await page.getByRole('button', { name: 'Volgende', exact: true }).tap();
      const form = page.locator('.ac-feedback');
      await form.getByRole('textbox').fill('Mijn eigen notitie');
      await form.getByRole('button', { name: 'Feedback overslaan' }).tap();
      await expect(form.getByRole('heading', { name: 'Je bent klaar!' })).toBeVisible();
      await expect(form.getByRole('textbox')).toBeHidden();
      await form.getByRole('button', { name: 'Terug naar de eindkaarten' }).tap();
      await expect(page.locator('.xs-strip')).toBeVisible();
      expect((await course.report()).pilotFeedback).toHaveLength(0);
    });

    test(mode + ' with no permission shows neither comments nor feedback', async ({ academyPage: page, academyOrigin, request }) => {
      const course = await create(request, academyOrigin, { enabled: !live });
      const finish = await course.open(page, live, 'private');
      await expect(page.locator('.xb-picker')).toBeVisible();
      await expect(page.locator('.el-review-wrap')).toHaveCount(0);
      await finish();
      await expect(page.locator('.xs-panel')).toBeVisible({ timeout: 8000 });
      await expect(page.locator('.el-pilot-card, .ac-feedback-open')).toHaveCount(0);
    });

    test(mode + ' uses the course wording and keeps the response after a failed attempt', async ({ academyPage: page, academyOrigin, request }) => {
      const feedback = {
        title: text('Je ervaring', 'Ihre Erfahrung'), intro: text('Vertel over de oefening.', 'Erzählen Sie uns von der Übung.'),
        clarity: text('Was de opdracht duidelijk?', 'War die Aufgabe klar?'),
        engagement: text('Was dit interessant?', 'War das interessant?'),
        comment: text('Wat heb je geleerd?', 'Was haben Sie gelernt?'), thanks: text('Bedankt!', 'Dankeschön!'),
      };
      const course = await create(request, academyOrigin, { lang: 'de', feedback });
      const finish = await course.open(page, live);
      await expect(page.locator('.ac-step-comment')).toBeVisible();
      await finish();
      await page.getByRole('button', { name: 'Weiter', exact: true }).tap();
      const form = page.getByRole('region', { name: feedback.title.de });
      await expect(form.getByText(feedback.intro.de)).toBeVisible();
      await expect(form.getByRole('group', { name: feedback.clarity.de })).toBeVisible();
      await expect(form.getByRole('group', { name: feedback.engagement.de })).toBeVisible();
      const comment = form.getByLabel(feedback.comment.de);
      await comment.fill('Gut erklärt.');
      const offline = route => route.request().postDataJSON()?.pilotFeedback ? route.abort() : route.fallback();
      const posts = '**/api/elearning/public/**';
      await page.route(posts, offline);
      await form.getByRole('button', { name: 'Feedback senden' }).tap();
      await expect(form.getByRole('alert')).toBeVisible();
      await expect(comment).toHaveValue('Gut erklärt.');
      expect((await course.report()).pilotFeedback).toHaveLength(0);
      await page.unroute(posts, offline);
      await form.getByRole('button', { name: 'Feedback senden' }).tap();
      await expect(form.getByRole('status')).toHaveText(feedback.thanks.de);
      await page.reload();
      if (!live) {
        await page.locator('.xped-hero-cta-row button').click();
        await finish();
      }
      await expect(page.getByRole('status').filter({ hasText: feedback.thanks.de })).toBeVisible();
      expect((await course.report()).pilotFeedback).toEqual([expect.objectContaining({ comment: 'Gut erklärt.' })]);
    });
  }

  test('classic chips recalculate and clear the guidance without opening a score panel', async ({ academyPage: page, academyOrigin, request }) => {
    const course = await create(request, academyOrigin, { classic: true });
    await course.open(page, true);
    const chip = page.locator('.xb-panel.is-active .xb-chip').first();
    await chip.tap();
    await expect(page.locator('.xb-advice')).toBeHidden();
    await page.getByRole('tab', { name: /^Belastbaarheid/ }).tap();
    await chip.tap();
    await expect(page.locator('.xb-advice')).toHaveText(even.nl);
    await page.getByRole('tab', { name: /^Belasting/ }).tap();
    await chip.tap();
    await expect(page.locator('.xb-advice')).toHaveText(heavy.nl);
    for (let n = 0; n < 2; n++) await chip.tap();
    await expect(page.locator('.xb-advice')).toBeHidden();
  });

  test('an unsent comment on an information slide stays private and focused when the presenter switches languages', async ({ academyPage: page, academyOrigin, request }) => {
    const course = await create(request, academyOrigin, { noCards: true, enabledLanguages: ['nl', 'de'] });
    await course.open(page, true);
    await expect(page.locator('.xl-info-card h1')).toHaveText('Mijn balans');
    const panel = page.locator('.ac-step-comment');
    await panel.getByRole('button').first().tap();
    const field = panel.getByRole('textbox');
    await field.fill('Alleen bij verzenden');
    const code = new URL(page.url()).pathname.split('/').pop();
    const change = await request.post(academyOrigin + '/api/preview/live-sessions/' + code + '/language', { data: { language: 'de' } });
    expect(change.ok()).toBe(true);
    await expect(page.locator('.xl-info-card h1')).toHaveText('Meine Balance', { timeout: 8000 });
    await expect(field).toBeFocused();
    await expect(field).toHaveValue('Alleen bij verzenden');
    expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('Alleen bij verzenden');
    expect((await course.report()).stepComments).toHaveLength(0);
    await panel.locator('.el-review-panel').getByRole('button').tap();
    await expect(panel.getByRole('status')).toBeVisible();
    expect((await course.report()).stepComments).toEqual([expect.objectContaining({ stepTitle: 'Meine Balance', comment: 'Alleen bij verzenden' })]);
  });

  test('without any download there is still a keyboard route to feedback and back', async ({ academyPage: page, academyOrigin, request }) => {
    const course = await create(request, academyOrigin, { noCards: true });
    const finish = await course.open(page, false);
    await finish();
    await expect(page.locator('.xs-panel')).toHaveCount(0);
    await page.getByRole('button', { name: 'Volgende', exact: true }).press('Enter');
    await expect(page.locator('.el-pilot-card h2')).toBeFocused();
    await page.getByRole('button', { name: 'Terug naar de samenvatting' }).press('Enter');
    await expect(page.locator('.xped-completion-card h1')).toBeFocused();
  });
});

for (const live of [true, false]) {
  test((live ? 'live' : 'self-paced') + ' phone preview lets authors try both forms without sending data', async ({ academyPage: page, academyOrigin, request }) => {
    const course = await create(request, academyOrigin);
    await page.setViewportSize({ width: 1440, height: 900 });
    const posted = [];
    page.on('request', req => { if (req.method() === 'POST' && req.url().includes('/api/elearning/public/')) posted.push(req.url()); });
    await page.goto(academyOrigin + '/expedities/' + course.id + '/bewerken');
    await page.locator('.el-step-row').first().click();
    await page.getByRole('tab', { name: 'Voorbeeld', exact: true }).click();
    await page.getByRole('radio', { name: live ? 'Tijdens de presentatie' : 'Zelf volgen' }).click();
    await page.locator('#el-pv-mobile').click();
    const frame = page.frameLocator('.ac-phone-device iframe');
    if (live) await frame.getByRole('button', { name: 'Doe mee' }).click();
    else {
      await frame.getByRole('radio', { name: /Ja, ik deel/ }).check();
      await frame.locator('.el-consent-card [type=submit]').click();
    }
    await submitComment(frame);
    if (live) await page.getByRole('button', { name: 'Volgende stap' }).click();
    else await frame.locator('.el-player-nav .xped-btn-primary').click();
    await frame.getByRole('button', { name: 'Volgende', exact: true }).click();
    const form = frame.locator('.el-pilot-card');
    await form.getByRole('textbox').fill('Voorbeeld');
    await form.locator('.el-pilot-submit').click();
    await expect(form.getByRole('status')).toBeVisible();
    expect(posted).toEqual([]);
    expect((await course.report()).summary.totalSessions).toBe(0);
    expect((await (await request.get(course.api + '/live-sessions', { headers })).json()).session).toBeNull();
  });
}
