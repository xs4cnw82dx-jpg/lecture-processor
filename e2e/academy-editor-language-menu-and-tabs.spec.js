const { test, expect } = require('./helpers/academy-service');

const AUTH = { Authorization: 'Bearer academy-preview-token' };
const TABS = {
  nl: ['Instellingen', 'Station', 'Vormgeving', 'Talen'],
  de: ['Einstellungen', 'Station', 'Gestaltung', 'Sprachen'],
};

// The editor on the step with the word cloud (stp_1 of the starter), with the word cloud chosen, in this language.
async function openEditor(page, origin, request, size, language = 'nl') {
  await page.context().addCookies([{ name: 'xped-language', value: language, url: origin }]);
  const { expedition: starter } = await (await request.get(origin + '/api/academy/starters/wij-teams-live', { headers: AUTH })).json();
  const { expedition } = await (await request.post(origin + '/api/elearning/expeditions', { headers: AUTH, data: starter })).json();
  const order = expedition.modules.flatMap(module => module.steps.map(step => step.id));
  await page.setViewportSize(size);
  await page.goto(origin + '/expedities/' + expedition.id + '/bewerken');
  await page.locator('.el-step-row').nth(order.indexOf('stp_1')).click();
  const toggle = page.locator('#el-canvas-card .el-block-properties').first();
  if (await toggle.getAttribute('aria-pressed') === 'false') await toggle.click();
  await expect(page.locator('#el-inspector-body .el-insp-section-title').first()).toBeVisible();
}

// Where the text of an element starts and ends on the screen, without its padding.
const textBox = locator => locator.evaluate(node => {
  const range = document.createRange();
  range.selectNodeContents(node);
  const r = range.getBoundingClientRect();
  return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, height: r.height };
});

// Until the menu has finished appearing: it grows into place.
const appeared = menu => menu.evaluate(node => Promise.all(node.getAnimations({ subtree: true }).map(animation => animation.finished.catch(() => {}))));

for (const size of [{ width: 1440, height: 900 }, { width: 1024, height: 768 }]) {
  test(`the chosen content language and its check share one line at ${size.width} px`, async ({ academyPage: page, academyOrigin, request }) => {
    await openEditor(page, academyOrigin, request, size);
    await page.locator('#el-edit-lang-host .el-dd-trigger').click();
    const menu = page.locator('#el-edit-lang-host .el-dd-menu');
    await appeared(menu);
    const chosen = page.getByRole('option', { name: /Nederlands \(NL\)/ });
    const other = page.getByRole('option', { name: /Deutsch \(DE\)/ });
    await expect(chosen).toHaveAttribute('aria-selected', 'true');
    const label = await textBox(chosen.locator('span').first());
    const check = await chosen.locator('.el-dd-check').boundingBox();
    const row = await chosen.boundingBox();
    // The chosen row is as high as the other one, and its check stands beside the label at the end of the row.
    expect(Math.abs(row.height - (await other.boundingBox()).height)).toBeLessThanOrEqual(1);
    expect(Math.abs((check.y + check.height / 2) - (label.top + label.height / 2))).toBeLessThanOrEqual(2);
    expect(check.x).toBeGreaterThan(label.right);
    expect(check.x + check.width).toBeLessThanOrEqual(row.x + row.width);
    // The menu stays inside the window.
    const box = await menu.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(size.width);
    // Choosing with the keyboard still works.
    await page.keyboard.press('ArrowDown');
    await expect(other).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.locator('#el-edit-lang-host .el-dd-trigger')).toBeFocused();
  });
}

// What the row of tabs shows: where each label stands, and whether the row scrolls and fades at an edge.
const tabRow = row => row.evaluate(node => {
  const box = node.getBoundingClientRect();
  const range = document.createRange();
  return {
    left: box.left, right: box.left + node.clientWidth, scrolled: node.scrollLeft,
    scrollable: node.scrollWidth - node.clientWidth > 1,
    fadeStart: node.classList.contains('academy-tabs-start'), fadeEnd: node.classList.contains('academy-tabs-end'),
    labels: [...node.querySelectorAll('[role="tab"]')].map(tab => {
      range.selectNodeContents(tab);
      const r = range.getBoundingClientRect();
      const t = tab.getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top, tabLeft: t.left, tabRight: t.right, selected: tab.getAttribute('aria-selected') === 'true',
        line: parseFloat(getComputedStyle(tab).borderBottomWidth) };
    }),
  };
});

const cases = [['nl', 1920, 1080], ['nl', 1440, 900], ['nl', 1280, 800], ['nl', 1024, 768], ['de', 1280, 800], ['de', 1024, 768]];
for (const [language, width, height] of cases) {
  test(`the settings tabs start in line with the settings below them and stay readable at ${width} px (${language})`, async ({ academyPage: page, academyOrigin, request }) => {
    await openEditor(page, academyOrigin, request, { width, height }, language);
    const row = page.locator('.el-inspector [role="tablist"]');
    await expect(row.getByRole('tab')).toHaveText(TABS[language]);
    const heading = await textBox(page.locator('#el-inspector-body .el-insp-section-title').first());
    for (const name of [TABS[language][0], TABS[language][3]]) {
      await row.getByRole('tab', { name, exact: true }).click();
      await expect(row.getByRole('tab', { name, exact: true })).toHaveAttribute('aria-selected', 'true');
      // The row may scroll after the click, and then shows at which edge more tabs wait.
      await expect(async () => {
        const view = await tabRow(row);
        // All four on one line, apart.
        view.labels.forEach(label => expect(Math.abs(label.top - view.labels[0].top)).toBeLessThanOrEqual(1));
        view.labels.slice(1).forEach((label, index) => expect(label.left - view.labels[index].right).toBeGreaterThanOrEqual(4.5));
        // A label is never cut off unseen: what does not fit is reached by scrolling, with a fade on that side.
        for (const label of view.labels) {
          if (label.right > view.right + 0.5) expect(view.scrollable && view.fadeEnd).toBe(true);
          if (label.left < view.left - 0.5) expect(view.scrollable && view.fadeStart).toBe(true);
        }
        // The chosen tab is wholly in view, clear of the fades, with its line under its label.
        const chosen = view.labels.find(label => label.selected);
        expect(chosen.left).toBeGreaterThanOrEqual(view.left + (view.fadeStart ? 32 : 0) - 0.5);
        expect(chosen.right).toBeLessThanOrEqual(view.right - (view.fadeEnd ? 32 : 0) + 0.5);
        expect(chosen.line).toBeGreaterThan(0);
        expect(chosen.tabLeft).toBeLessThanOrEqual(chosen.left);
        expect(chosen.tabRight).toBeGreaterThanOrEqual(chosen.right);
        expect(chosen.left - chosen.tabLeft).toBeLessThanOrEqual(6);
        // Unscrolled, the first label starts where the text of the panel starts.
        if (view.scrolled === 0) expect(Math.abs(view.labels[0].left - heading.left)).toBeLessThanOrEqual(1);
      }).toPass({ timeout: 3000 });
    }
  });
}
