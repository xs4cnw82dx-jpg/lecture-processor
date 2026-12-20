const { test, expect } = require('./helpers/academy-service');
const Model = require('../static/js/elearning-model');

test.use({ viewport: { width: 375, height: 667 }, hasTouch: true, isMobile: true, reducedMotion: 'no-preference' });

test.beforeEach(async ({ academyPage: page, academyOrigin, request }) => {
  const headers = { Authorization: 'Bearer academy-preview-token' };
  const draft = Model.createExpeditionPreset('blank', 'Balans', 'nl');
  const block = Model.createBlock('balance_scale');
  block.data.overloadTip.nl = block.data.overloadTip.nl.repeat(4);
  draft.modules[0].steps[0].blocks = [block];
  const api = academyOrigin + '/api/elearning';
  const { expedition } = await (await request.post(api + '/expeditions', { headers, data: draft })).json();
  const { session } = await (await request.post(api + '/expeditions/' + expedition.id + '/live-sessions', { headers, data: {} })).json();
  await request.patch(api + '/live-sessions/' + session.code, { headers, data: { currentSlideIndex: 1 } });
  await page.goto(academyOrigin + '/doe-mee/' + session.code);
  await page.locator('.xl-welcome-card .xl-cta-btn').click();
  await page.getByRole('button', { name: /Slecht slapen/ }).tap();
  await page.locator('.xb-sheet.is-open').evaluate(sheet => Promise.all(sheet.getAnimations().map(anim => anim.finished)));
});

test('the next row reaches its final position before the score panel disappears', async ({ academyPage: page }) => {
  const panel = page.locator('.xb-sheet');
  const frames = await panel.evaluate(sheet => {
    const above = sheet.previousElementSibling;
    const below = sheet.nextElementSibling;
    const gap = () => below.getBoundingClientRect().top - above.getBoundingClientRect().bottom;
    const open = gap();
    sheet.querySelector('.xb-done').click();
    // Sample the layout independently of frame rate. A fixed gap or padding left behind at
    // the end of the animation makes the following row jump once more on removal.
    const closing = sheet.getAnimations();
    function at(fraction) {
      for (const animation of closing) {
        animation.pause();
        animation.currentTime = fraction * animation.effect.getTiming().duration;
      }
      return gap();
    }
    const middle = at(0.5);
    const last = at(0.99);
    for (const animation of closing) animation.finish();
    return { open, middle, last };
  });
  await expect(panel).toHaveCount(0);
  const finalGap = await page.locator('.xb-panel.is-active .xb-tile.is-add').first().evaluate(tile =>
    tile.getBoundingClientRect().top - tile.previousElementSibling.getBoundingClientRect().bottom);
  expect(frames.middle).toBeLessThan(frames.open);
  expect(frames.middle).toBeGreaterThan(finalGap);
  expect(Math.abs(frames.last - finalGap)).toBeLessThan(2);
});

for (const input of ['touch', 'keyboard']) {
  test('Klaar brings the tile back without a jump after scoring by ' + input, async ({ academyPage: page }) => {
    const panel = page.locator('.xb-sheet');
    const score = panel.getByRole('radio', { name: '4' });
    if (input === 'touch') await score.tap();
    else await score.press('Space');
    const tile = page.getByRole('button', { name: 'Slecht slapen, 4 van 5' });
    const done = panel.getByRole('button', { name: 'Klaar' });
    await done.evaluate(async button => {
      // Let the scale settle after selecting a score.
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const target = document.querySelector('.xb-tile.is-open');
      const head = document.querySelector('.xb-head');
      const top = () => target.getBoundingClientRect().top;
      let start;
      button.addEventListener('click', () => {
        // Reproduce a tile behind the sticky scale after the browser has scrolled Klaar into view.
        scrollBy({ top: top() - head.offsetHeight + 64, behavior: 'instant' });
        start = top();
        target.dataset.covered = String(head.getBoundingClientRect().bottom - start);
      }, true);
      button.addEventListener('click', () => { target.dataset.jump = String(Math.abs(top() - start)); });
    });
    // A pointer click on iOS may leave the previous keyboard focus indication intact.
    if (input === 'touch') await done.tap();
    else await done.dispatchEvent('click', { detail: 1 });
    await expect(tile).toBeFocused();
    expect(parseFloat(await tile.getAttribute('data-covered'))).toBeGreaterThan(30);
    expect(parseFloat(await tile.getAttribute('data-jump'))).toBeLessThan(2);
    await expect(panel).toHaveCount(0);
    await expect.poll(() => tile.evaluate(target =>
      target.getBoundingClientRect().top >= document.querySelector('.xb-head').getBoundingClientRect().bottom)).toBe(true);
  });
}

test('switching sides moves the selection and slides the new options in, unless motion is reduced', async ({ academyPage: page }) => {
  const tabs = page.getByRole('tablist');
  const frames = await tabs.evaluate(list => {
    const [load, resource] = list.querySelectorAll('button');
    const left = load.getBoundingClientRect().left;
    const right = resource.getBoundingClientRect().left;
    resource.click();
    const panel = document.getElementById(resource.getAttribute('aria-controls'));
    const move = node => node.getAnimations({ subtree: true }).find(animation =>
      animation.effect.getKeyframes().some(frame => frame.transform));
    const highlight = move(list);
    const options = move(panel);
    if (!highlight || !options) return null;
    const sample = (animation, time) => {
      animation.pause();
      animation.currentTime = animation.effect.getTiming().duration * time;
      return animation.effect.target.getBoundingClientRect().left;
    };
    const middle = sample(highlight, 0.5);
    const start = sample(options, 0);
    const end = sample(options, 1);
    highlight.finish();
    options.finish();
    return { left, middle, right, start, end };
  });
  expect(frames).not.toBeNull();
  expect(frames.middle).toBeGreaterThan(frames.left + 4);
  expect(frames.middle).toBeLessThan(frames.right - 4);
  expect(frames.start).toBeGreaterThan(frames.end);
  await expect(page.getByRole('tabpanel')).toHaveAccessibleName(/^Belastbaarheid/);
  await expect(page.locator('.xb-sheet')).toHaveCount(0);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.getByRole('tab', { name: /^Belastbaarheid/ }).press('ArrowLeft');
  await expect(page.getByRole('tab', { name: /^Belasting/ })).toBeFocused();
  await expect(page.getByRole('tabpanel')).toHaveAccessibleName(/^Belasting/);
  expect(await page.locator('.xb-tabs, .xb-panel.is-active').evaluateAll(nodes =>
    nodes.flatMap(node => node.getAnimations({ subtree: true })).length)).toBe(0);
});

for (const [width, height] of [[1280, 720], [844, 390], [568, 320]]) {
  test('guidance stays below all choices at ' + width + '×' + height, async ({ academyPage: page }) => {
    await page.setViewportSize({ width, height });
    const sheet = page.locator('.xb-sheet.is-open');
    await sheet.getByRole('radio', { name: '5' }).tap();
    await page.getByRole('tab', { name: /^Belastbaarheid/ }).tap();
    await page.locator('.xb-panel.is-active .xb-tile').first().tap();
    await sheet.getByRole('radio', { name: '1' }).tap();
    await expect(page.locator('.xb-advice')).toBeHidden();
    await expect.poll(() => sheet.evaluate(node => {
      const tile = document.querySelector('.xb-tile.is-open').getBoundingClientRect();
      const scale = document.querySelector('.xb-head').getBoundingClientRect();
      const status = document.querySelector('.xl-status').getBoundingClientRect();
      return tile.top >= Math.max(0, scale.bottom) && node.getBoundingClientRect().bottom <= (status.top || innerHeight);
    })).toBe(true);
    await sheet.getByRole('button', { name: 'Klaar' }).tap();
    const advice = page.locator('.xb-advice');
    await expect(advice).toBeVisible();
    await advice.scrollIntoViewIfNeeded();
    expect(await advice.evaluate(node => {
      const last = document.querySelector('.xb-panels').getBoundingClientRect();
      return node.getBoundingClientRect().top > last.bottom && node.scrollHeight <= node.clientHeight;
    })).toBe(true);
  });
}
