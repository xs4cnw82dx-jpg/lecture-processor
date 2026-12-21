const { test, expect } = require('./helpers/academy-service');

const headers = { Authorization: 'Bearer academy-preview-token' };

async function createCourse(request, origin) {
  const { expedition } = await (await request.post(origin + '/api/elearning/expeditions', {
    headers, data: { title: 'Meer bewegen op het werk', deliveryMode: 'elearning' },
  })).json();
  return expedition.id;
}

async function openResults(page, request, origin, report = false) {
  const id = await createCourse(request, origin);
  await page.goto(origin + (report ? '/expedities/' + id : '') + '/resultaten');
  await expect(page.locator(report ? '.academy-report-exports > summary' : '#ao-period-toggle')).toBeVisible();
}

// Seek through the browser's own animation so the assertion also works on slow CI workers.
async function checkMotion(page, trigger, selector) {
  const panel = page.locator(selector);
  for (const opening of [true, false]) {
    const [early, late] = await page.locator(trigger).evaluate((button, selector) => {
      button.click();
      const panel = document.querySelector(selector);
      return [.25, .75].map(progress => {
        for (const animation of panel.getAnimations()) {
          animation.currentTime = animation.effect.getComputedTiming().duration * progress;
        }
        return panel.getClientRects().length ? Number(getComputedStyle(panel).opacity) : 0;
      });
    }, selector);
    const label = selector + (opening ? ' opens' : ' closes');
    expect.soft(opening ? late - early : early - late, label).toBeGreaterThan(0);
    expect.soft(Math.min(early, late), label).toBeGreaterThan(0);
    expect.soft(Math.max(early, late), label).toBeLessThan(1);
    if (opening) await expect(panel).toHaveCSS('opacity', '1');
    else await expect(panel).toBeHidden();
  }
}

test('export, group and date menus ease in and out', async ({academyPage: page, academyOrigin, request}) => {
  await openResults(page, request, academyOrigin, true);
  await checkMotion(page, '.academy-report-exports > summary', '.academy-export-panel');
  await checkMotion(page, '#academy-groups-summary', '#academy-report-groups');
  await checkMotion(page, '.ac-own-period > summary', '#academy-date-filter');
});

test('the expedition status menu eases in and out', async ({academyPage: page, academyOrigin, request}) => {
  const id = await createCourse(request, academyOrigin);
  await page.goto(academyOrigin + '/expedities');
  const row = '[data-expedition-row="' + id + '"] ';
  await checkMotion(page, row + '.ac-course-state.is-interactive', row + '.ac-status-menu');
});

test('the account and custom date popovers ease in and out', async ({academyPage: page, academyOrigin, request}) => {
  await openResults(page, request, academyOrigin);
  await checkMotion(page, '#ac-settings-toggle', '#ac-settings-popover');
  await page.locator('#ao-period-toggle').click();
  await checkMotion(page, '#ao-custom', '#ao-dates');
});

test('a click outside the group actions does not restart the dismissal after focus leaves', async ({academyPage: page, academyOrigin, request}) => {
  const id = await createCourse(request, academyOrigin);
  const shared = await request.post(academyOrigin + '/api/elearning/expeditions/' + id + '/sharing', {
    headers, data: { enabled: true, groups: [{ name: 'Noord', slug: 'noord' }] },
  });
  expect(shared.ok()).toBe(true);
  await page.goto(academyOrigin + '/expedities/' + id + '#delen');
  const group = page.locator('#xc-groups li').first();
  const trigger = group.getByRole('button', {name: 'Opties voor Noord'});
  await trigger.press('ArrowDown');
  const menu = group.getByRole('menu');
  await expect(menu).toHaveCSS('opacity', '1');
  const values = await menu.evaluate(async panel => {
    const outside = document.querySelector('#ac-settings-toggle');
    outside.focus();
    // Let the browser process focusout before the pointer is released.
    await new Promise(resolve => setTimeout(resolve, 0));
    const [exit] = panel.getAnimations();
    exit.currentTime = exit.effect.getComputedTiming().duration / 4;
    const before = Number(getComputedStyle(panel).opacity);
    outside.click();
    return { before, after: Number(getComputedStyle(panel).opacity) };
  });
  expect(values.after).toBeLessThanOrEqual(values.before);
  await expect(menu).toBeHidden();
  await page.keyboard.press('Escape');
  await trigger.click();
  await group.getByRole('menuitem', {name: 'Bewerken'}).click();
  await expect(page.locator('#xc-dialog').getByLabel('Groepsnaam')).toHaveValue('Noord');
});

test('reopening a closing export menu keeps its position and keyboard control', async ({academyPage: page, academyOrigin, request}) => {
  await openResults(page, request, academyOrigin, true);
  const trigger = page.locator('.academy-report-exports > summary');
  const panel = page.locator('.academy-export-panel');
  await trigger.press('Enter');
  await expect(panel).toHaveCSS('opacity', '1');
  const reversal = await trigger.evaluate(button => {
    const panel = document.querySelector('.academy-export-panel');
    button.click();
    const [exit] = panel.getAnimations();
    exit.currentTime = exit.effect.getComputedTiming().duration / 4;
    const disabled = panel.inert;
    const before = panel.getBoundingClientRect().top;
    button.click();
    return { disabled, jump: Math.abs(panel.getBoundingClientRect().top - before) };
  });
  expect(reversal.disabled).toBe(true);
  expect(reversal.jump).toBeLessThan(1);
  await expect(panel).toHaveCSS('opacity', '1');
  await page.locator('#el-resp-export-xlsx').focus();
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  await expect(panel).toBeHidden();
});

test('reduced motion opens and dismisses all three controls immediately', async ({academyPage: page, academyOrigin, request}) => {
  await page.emulateMedia({reducedMotion: 'reduce'});
  await openResults(page, request, academyOrigin, true);
  for (const [trigger, selector] of [
    ['.academy-report-exports > summary', '.academy-export-panel'],
    ['#ac-settings-toggle', '#ac-settings-popover'],
    ['#ao-period-toggle', '#ao-period'],
  ]) {
    if (selector === '#ao-period') await page.goto(academyOrigin + '/resultaten');
    await expect(page.locator(trigger)).toBeVisible();
    const states = await page.locator(trigger).evaluate((button, selector) => {
      const panel = document.querySelector(selector);
      const toggle = () => {
        button.click();
        return { visible: panel.closest('details')?.open ?? !panel.hidden, animations: panel.getAnimations().length };
      };
      return [toggle(), toggle()];
    }, selector);
    expect(states).toEqual([{visible: true, animations: 0}, {visible: false, animations: 0}]);
  }
});

for (const width of [375, 1440]) {
  test('period filters collapse once without rebounding at ' + width, async ({academyPage: page, academyOrigin, request}) => {
    await page.setViewportSize({width, height: 900});
    await openResults(page, request, academyOrigin);
    const sizes = await page.locator('#ao-period-toggle').evaluate(async button => {
      const row = document.querySelector('#ao-period');
      const height = () => document.querySelector('#ao-filters').getBoundingClientRect().height;
      await document.fonts.ready;
      const closed = height();
      button.click();
      await Promise.all(row.getAnimations().map(motion => motion.finished));
      const full = height();
      button.click();
      const [motion] = row.getAnimations();
      motion.currentTime = motion.effect.getComputedTiming().duration / 2;
      const halfway = height();
      button.click();
      const reversed = height();
      button.click();
      // Check the last frame *before* a queued finish handler can hide the row.
      row.getAnimations()[0].finish();
      const end = height();
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return { closed, full, halfway, reversed, end, settled: height() };
    });
    expect(sizes.halfway).toBeLessThan(sizes.full);
    expect(sizes.halfway).toBeGreaterThan(sizes.closed);
    expect(Math.abs(sizes.reversed - sizes.halfway)).toBeLessThanOrEqual(1);
    expect(Math.abs(sizes.end - sizes.closed)).toBeLessThanOrEqual(1);
    expect(sizes.settled).toBe(sizes.closed);
  });
}
