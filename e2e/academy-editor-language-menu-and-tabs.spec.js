const { test, expect } = require('./helpers/academy-service');

const AUTH = { Authorization: 'Bearer academy-preview-token' };

// The editor on the step with the word cloud (stp_1 of the starter), with the word cloud chosen.
async function openEditor(page, origin, request, size) {
  const { expedition: starter } = await (await request.get(origin + '/api/academy/starters/wij-teams-live', { headers: AUTH })).json();
  const { expedition } = await (await request.post(origin + '/api/elearning/expeditions', { headers: AUTH, data: starter })).json();
  const order = expedition.modules.flatMap(module => module.steps.map(step => step.id));
  await page.setViewportSize(size);
  await page.goto(origin + '/expedities/' + expedition.id + '/bewerken');
  await page.locator('.el-step-row').nth(order.indexOf('stp_1')).click();
  await page.locator('#el-canvas-card .el-block-properties').first().click();
  await expect(page.locator('#el-inspector-body').getByText('Woordenwolk', { exact: true })).toBeVisible();
}

// Where the text of an element starts and ends on the screen, without its padding.
const textBox = locator => locator.evaluate(node => {
  const range = document.createRange();
  range.selectNodeContents(node);
  const r = range.getBoundingClientRect();
  return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, height: r.height };
});

for (const size of [{ width: 1440, height: 900 }, { width: 1024, height: 768 }]) {
  test(`the chosen content language and its check share one line at ${size.width} px`, async ({ academyPage: page, academyOrigin, request }) => {
    await openEditor(page, academyOrigin, request, size);
    await page.locator('#el-edit-lang-host .el-dd-trigger').click();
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
    const menu = await page.locator('#el-edit-lang-host .el-dd-menu').boundingBox();
    expect(menu.x).toBeGreaterThanOrEqual(0);
    expect(menu.x + menu.width).toBeLessThanOrEqual(size.width);
    // Choosing with the keyboard still works.
    await page.keyboard.press('ArrowDown');
    await expect(other).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.locator('#el-edit-lang-host .el-dd-trigger')).toBeFocused();
  });
}

for (const size of [{ width: 1920, height: 1080 }, { width: 1440, height: 900 }, { width: 1280, height: 800 }, { width: 1024, height: 768 }]) {
  test(`the tabs of the settings start in line with the settings below them at ${size.width} px`, async ({ academyPage: page, academyOrigin, request }) => {
    await openEditor(page, academyOrigin, request, size);
    const tabs = page.locator('.el-inspector [role="tab"]');
    await expect(tabs).toHaveText(['Instellingen', 'Station', 'Vormgeving', 'Talen']);
    const heading = await textBox(page.locator('#el-inspector-body').getByText('Woordenwolk', { exact: true }));
    for (const name of ['Instellingen', 'Talen']) {
      await page.getByRole('tab', { name, exact: true }).click();
      const labels = [];
      for (let index = 0; index < 4; index++) labels.push(await textBox(tabs.nth(index)));
      // The first label starts where the text of the panel starts, and all four stand on one line, apart.
      expect(Math.abs(labels[0].left - heading.left)).toBeLessThanOrEqual(1);
      labels.forEach(label => expect(Math.abs(label.top - labels[0].top)).toBeLessThanOrEqual(1));
      labels.slice(1).forEach((label, index) => expect(label.left - labels[index].right).toBeGreaterThanOrEqual(4.5));
      // Every tab can be seen without scrolling the row, "Talen" included.
      const row = page.locator('.el-inspector [role="tablist"]');
      expect(await row.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
      expect(labels[3].right).toBeLessThanOrEqual((await row.boundingBox()).x + (await row.boundingBox()).width);
      // The line under the chosen tab lies under its label.
      const chosen = page.getByRole('tab', { name, exact: true });
      await expect(chosen).toHaveAttribute('aria-selected', 'true');
      const tab = await chosen.boundingBox();
      const label = labels[name === 'Talen' ? 3 : 0];
      expect(tab.x).toBeLessThanOrEqual(label.left);
      expect(tab.x + tab.width).toBeGreaterThanOrEqual(label.right);
      expect(label.left - tab.x).toBeLessThanOrEqual(6);
      expect(await chosen.evaluate(node => parseFloat(getComputedStyle(node).borderBottomWidth))).toBeGreaterThan(0);
    }
  });
}
