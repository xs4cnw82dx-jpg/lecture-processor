const { test, expect } = require('./helpers/academy-service');

/* Behaviour that Safari once handled differently; the same checks run in every browser. */

const AUTH = { Authorization: 'Bearer academy-preview-token' };

async function course(request, origin, deliveryMode) {
  const { expedition: starter } = await (await request.get(origin + '/api/academy/starters/wij-teams-live', { headers: AUTH })).json();
  const { expedition } = await (await request.post(origin + '/api/elearning/expeditions', { headers: AUTH, data: { ...starter, deliveryMode } })).json();
  return expedition;
}

test('a choice in a menu of the editor sticks, and focus that the page moves elsewhere closes the menu', async ({ academyPage: page, academyOrigin, request }) => {
  const expedition = await course(request, academyOrigin, 'presentation');
  const saved = async () => (await (await request.get(academyOrigin + '/api/elearning/expeditions/' + expedition.id, { headers: AUTH })).json()).expedition;
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(academyOrigin + '/expedities/' + expedition.id + '/bewerken');
  await page.locator('#el-nav-start-page').click();
  await page.getByRole('tab', { name: 'Instellingen', exact: true }).click();
  const kind = page.locator('#el-inspector-body .el-field').filter({ hasText: 'Soort' }).getByRole('button');

  // In Safari a pressed button does not take the focus; the workspace around the menu does. The choice still counts.
  await kind.click();
  await expect(kind).toHaveAttribute('aria-expanded', 'true');
  await page.getByRole('option', { name: 'E-learning én presentatie', exact: true }).click();
  await expect(kind).toHaveText('E-learning én presentatie');
  await expect.poll(async () => (await saved()).deliveryMode).toBe('hybrid');

  // The page itself moving the focus to the workspace, as after a problem with saving, closes an open menu.
  await kind.click();
  await expect(kind).toHaveAttribute('aria-expanded', 'true');
  await page.locator('#el-mode-edit').evaluate(workspace => workspace.focus());
  await expect(kind).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByRole('option', { name: 'Interactieve presentatie', exact: true })).toBeHidden();
});

test('background questions take the room of the line under them while the results are shown', async ({ academyPage: page, academyOrigin, request }) => {
  const expedition = await course(request, academyOrigin, 'presentation');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(academyOrigin + '/expedities/' + expedition.id + '/presenteren');
  await expect(page.locator('.xp-qr-code-big')).toBeVisible();
  const code = (await page.locator('.xp-qr-code-big').textContent()).replace(/\s+/g, '').trim();
  const { slides } = await (await request.get(academyOrigin + '/api/elearning/expeditions/' + expedition.id + '/live-sessions', { headers: AUTH })).json();
  const index = slides.findIndex(slide => slide.stepId === 'stp_over') + 1;
  expect((await request.patch(academyOrigin + '/api/elearning/live-sessions/' + code, { headers: AUTH, data: { currentSlideIndex: index } })).ok()).toBe(true);
  await expect(page.locator('#xp-slide-counter')).toHaveText(new RegExp('^' + index + ' /'), { timeout: 8000 });
  const card = page.locator('.xp-canvas .xp-live-chart-card[data-poll="profile_form"]');
  const status = card.locator(':scope > .xp-poll-status');
  // Room below the questions, in canvas pixels: from their lower edge to the inner edge of the card.
  const roomBelow = () => card.evaluate(node => {
    const scale = node.closest('.xp-canvas').getBoundingClientRect().height / 720;
    const questions = node.querySelector('.xp-profile-poll').getBoundingClientRect();
    const style = getComputedStyle(node);
    const inner = node.getBoundingClientRect().bottom - (parseFloat(style.paddingBottom) + parseFloat(style.borderBottomWidth)) * scale;
    return (inner - questions.bottom) / scale;
  });

  await expect(status).toBeVisible();
  const asking = await roomBelow();
  await page.locator('#xp-btn-results').click();
  await expect(status).toBeHidden();
  // Without its line the card has nothing below the questions.
  expect(Math.abs(await roomBelow())).toBeLessThanOrEqual(1);
  await page.locator('#xp-btn-results').click();
  await expect(status).toBeVisible();
  expect(Math.abs(await roomBelow() - asking)).toBeLessThanOrEqual(1);
  await page.locator('#xp-btn-results').click();
  await expect(status).toBeHidden();
  expect(Math.abs(await roomBelow())).toBeLessThanOrEqual(1);
});
