const { test, expect } = require('./helpers/academy-service');

// Check the movement separately from the colour change on the button.
async function useSwitch(group, next, selected = 'aria-pressed') {
  await expect(next).toBeVisible();
  await group.evaluate(async row => {
    await document.fonts.ready;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    row.addEventListener('transitionrun', event => {
      if (event.propertyName !== 'transform') return;
      row.dataset.slide = String(event.target.getAnimations().find(animation =>
        animation.transitionProperty === 'transform')?.effect.getTiming().duration);
    });
  });
  await next.press('Enter');
  await expect(next).toHaveAttribute(selected, 'true');
  await expect(next).toBeFocused();
  await expect(group).toHaveAttribute('data-slide', '150');
  await expectAligned(group, next);
}

async function expectAligned(group, selected) {
  const marker = group.locator('.academy-segment-thumb');
  await expect(marker).toHaveCount(1);
  await expect(selected).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect.poll(async () => {
    const [bar, button] = await Promise.all([marker.boundingBox(), selected.boundingBox()]);
    if (!bar || !button) return Infinity;
    return Math.max(...['x', 'y', 'width', 'height'].map(key => Math.abs(bar[key] - button[key])));
  }).toBeLessThan(1.1);
}

test('the Team filter keeps keyboard focus and moves the selection even when its row wraps', async ({ academyPage: page, academyOrigin }) => {
  await page.setViewportSize({ width: 320, height: 667 });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto(academyOrigin + '/team');
  const filter = page.locator('.xc-team-filters');
  const invited = filter.getByRole('button').last();
  await expect(invited).toHaveCSS('font-weight', '500');
  await page.evaluate(() => document.fonts.ready);
  const widths = () => filter.getByRole('button').evaluateAll(buttons => buttons.map(button => button.offsetWidth));
  const initial = await widths();
  await useSwitch(filter, invited);
  await expect(invited).toHaveCSS('font-weight', '600');
  expect(await widths()).toEqual(initial);
  await page.setViewportSize({ width: 1512, height: 982 });
  await expectAligned(filter, invited);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const first = filter.getByRole('button').first();
  await first.press('Enter');
  await expect(first).toHaveAttribute('aria-pressed', 'true');
  await expect(first).toBeFocused();
  await expectAligned(filter, first);
  expect(await filter.locator('.academy-segment-thumb').evaluate(el => el.getAnimations().length)).toBe(0);
});

test('drawing language and newly opened drawing controls slide between their options', async ({ academyPage: page, academyOrigin }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto(academyOrigin + '/tekeningen');
  const languages = page.locator('#xd-sections');
  await useSwitch(languages, languages.getByRole('button').last());
  for (let attempt = 0; attempt < 2; attempt++) {
    await page.locator('#xd-new').click();
    const dialog = page.getByRole('dialog');
    const shape = dialog.locator('.xd-segments').first();
    await useSwitch(shape, shape.getByRole('button').last());
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  }
});

test('report section selection follows the active tab and its keyboard navigation', async ({ academyPage: page, academyOrigin, request }) => {
  const created = await request.post(academyOrigin + '/api/elearning/expeditions', {
    headers: { Authorization: 'Bearer academy-preview-token' }, data: { title: 'Resultaten' },
  });
  expect(created.ok()).toBe(true);
  const { expedition } = await created.json();
  await page.setViewportSize({ width: 375, height: 667 });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto(academyOrigin + '/expedities/' + expedition.id + '/resultaten');
  const tabs = page.locator('#ac-report-tabs');
  const questions = tabs.getByRole('tab').nth(1);
  await useSwitch(tabs, questions, 'aria-selected');
  await questions.press('ArrowLeft');
  const first = tabs.getByRole('tab').first();
  await expect(first).toHaveAttribute('aria-selected', 'true');
  await expect(first).toBeFocused();
  await expectAligned(tabs, first);
});

test('reordering questions keeps the answered-only filter and the selected order', async ({ academyPage: page, academyOrigin, request }) => {
  const headers = { Authorization: 'Bearer academy-preview-token' };
  const path = academyOrigin + '/api/elearning/expeditions';
  const steps = [1, 2, 3].map(n => ({
    id: 's' + n, title: { nl: 'Stap ' + n }, blocks: [{ id: 'q' + n, type: 'myth_fact',
      data: { statement: { nl: 'Stelling ' + n }, correctAnswer: 'myth' } }],
  }));
  const { expedition } = await (await request.post(path, { headers, data: {
    title: 'Vragen', defaultLanguage: 'nl', modules: [{ id: 'm1', title: { nl: 'Start' }, domain: 'bio', steps }],
  } })).json();
  const { share } = await (await request.post(path + '/' + expedition.id + '/sharing', {
    headers, data: { action: 'update_public', enabled: true, collectResponses: true },
  })).json();
  const learner = academyOrigin + '/api/elearning/public/' + share.token;
  const { collectionVersion } = (await (await request.get(learner)).json()).expedition.shareOptions;
  const saved = await request.post(learner + '/responses', { data: {
    sessionId: 'lrn_answers_01', consent: true, collectionVersion, visitedStepIds: ['s1', 's2'], answers: { q1: 'myth', q2: 'fact' },
  } });
  expect(saved.ok()).toBe(true);
  await page.setViewportSize({ width: 375, height: 667 });
  await page.goto(academyOrigin + '/expedities/' + expedition.id + '/resultaten?tab=questions');
  const filter = page.getByRole('checkbox', { name: 'Alleen vragen met antwoorden' });
  const cards = page.locator('#el-resp-blocks > .ac-question:visible');
  await expect(filter).toBeChecked();
  await expect(cards.first()).toContainText('Stelling 2');
  const order = page.locator('#el-resp-order').getByRole('group');
  await order.getByRole('button').first().press('Enter');
  await expect(cards.first()).toContainText('Stelling 1');
  await expect(filter).toBeChecked();
  await filter.uncheck();
  await expect(cards).toHaveCount(3);
  await expectAligned(order, order.getByRole('button').first());
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});

test('the sidebar clears the title immediately on resize and still slides when folded', async ({ academyPage: page, academyOrigin }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.setViewportSize({ width: 768, height: 768 });
  await page.goto(academyOrigin + '/team');
  await expect(page.locator('.xc-team-filters')).toBeVisible();
  const rail = page.locator('#ac-rail');
  const fold = page.locator('#ac-fold');
  for (const folded of [false, true]) {
    await expect(rail).toBeHidden();
    await page.evaluate(() => {
      const rail = document.getElementById('ac-rail');
      const heading = document.querySelector('main h1');
      window.railOverlap = new Promise(resolve => {
        window.addEventListener('resize', () => {
          const samples = [];
          function sample() {
            samples.push(rail.getBoundingClientRect().right - heading.getBoundingClientRect().left);
            if (document.body.getAnimations().length) requestAnimationFrame(sample);
            else resolve(Math.max(...samples));
          }
          sample();
        }, { once: true });
      });
    });
    await page.setViewportSize({ width: 1280, height: 768 });
    await expect(rail).toBeVisible();
    expect(await page.evaluate(() => window.railOverlap)).toBeLessThanOrEqual(0);
    await rail.evaluate(node => node.addEventListener('transitionrun', event => {
      if (event.target === node && event.propertyName === 'width') node.dataset.moved = 'yes';
    }));
    await fold.press('Enter');
    await expect(fold).toHaveAttribute('aria-expanded', String(folded));
    await expect(rail).toHaveAttribute('data-moved', 'yes');
    await rail.evaluate(async node => {
      await Promise.all(node.getAnimations().map(movement => movement.finished));
      delete node.dataset.moved;
    });
    if (!folded) await page.setViewportSize({ width: 768, height: 768 });
  }
});
