const { test, expect } = require('./helpers/academy-service');
const Model = require('../static/js/elearning-model');

test.use({ viewport: { width: 375, height: 667 }, hasTouch: true, isMobile: true, reducedMotion: 'no-preference' });

test.beforeEach(async ({ academyPage: page, academyOrigin, request }) => {
  const headers = { Authorization: 'Bearer academy-preview-token' };
  const draft = Model.createExpeditionPreset('blank', 'Balans', 'nl');
  draft.modules[0].steps[0].blocks = [Model.createBlock('balance_scale')];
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
      // Let the sticky advice settle after selecting a score.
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
