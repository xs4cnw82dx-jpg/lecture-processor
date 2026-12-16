// One palette per expedition. The same choices apply to stations, steps and the items of the balance.
const { test, expect } = require('./helpers/academy-service');
const Model = require('../static/js/elearning-model');
const AUTH = { Authorization: 'Bearer academy-preview-token' };
const RUST = 'rgb(51, 102, 85)';

async function openBalance(page, origin, classic = false) {
  const draft = Model.createExpeditionPreset('blank', 'Weegschaal', 'nl');
  draft.deliveryMode = 'hybrid';
  const balance = Object.assign(Model.createBlock('balance_scale'), { id: 'blk_balance' });
  if (classic) balance.data.scaleStyle = 'classic';
  balance.data.factors = balance.data.factors.filter(item => !item.hidden).slice(0, 4);
  draft.modules[0].steps[0].blocks = [balance];
  const created = await page.request.post(origin + '/api/elearning/expeditions', { headers: AUTH, data: draft });
  expect(created.ok(), await created.text()).toBe(true);
  const { expedition } = await created.json();
  const mod = expedition.modules[0], step = mod.steps[0];
  await page.goto(origin + '/expedities/' + expedition.id + '/bewerken?module=' + mod.id + '&step=' + step.id);
  const tile = page.locator('.xb-picker.is-editing [data-factor-id]').filter({ hasText: 'Slecht slapen' });
  await expect(tile).toBeVisible();
  return {
    api: origin + '/api/elearning/expeditions/' + expedition.id, id: expedition.id,
    station: page.locator('[data-color-for="station:' + mod.id + '"]'),
    step: page.locator('[data-color-for="step:' + step.id + '"]'),
    tile, dot: tile.locator('.el-factor-category'),
  };
}

test('a named category follows the station, step override, balance, preview, projector and participant', async ({ academyPage: page, academyOrigin: origin, browser }) => {
  const { api, id, station, step, dot } = await openBalance(page, origin);
  await station.click();
  await page.getByRole('menuitem', { name: 'Nieuwe categorie' }).click();
  const dialog = page.getByRole('dialog', { name: 'Categorieën van deze expeditie' });
  const names = dialog.getByPlaceholder('Naam', { exact: true });
  for (const [index, title] of ['Bio', 'Psycho', 'Sociaal'].entries()) await expect(names.nth(index)).toHaveValue(title);
  await names.first().fill('Lijf');
  await names.last().fill('Rust');
  const hex = dialog.getByRole('textbox', { name: 'Kleurcode · Rust' });
  await hex.fill('bad colour');
  await dialog.getByRole('button', { name: 'Opslaan' }).click();
  await expect(hex).toHaveAttribute('aria-invalid', 'true');
  await hex.fill('#336655');
  await dialog.getByRole('button', { name: 'Opslaan' }).click();
  const rust = page.getByRole('menuitemradio', { name: 'Rust' });
  await rust.click();
  await expect(station.locator('.xped-domain-dot')).toHaveCSS('background-color', RUST);
  await expect(step.locator('.xped-domain-dot')).toHaveCSS('background-color', RUST);
  await step.click();
  await page.getByRole('menuitemradio', { name: 'Lijf' }).click();
  await expect(step.locator('.xped-domain-dot')).not.toHaveCSS('background-color', RUST);
  await expect(station.locator('.xped-domain-dot')).toHaveCSS('background-color', RUST);
  await step.click();
  await page.getByRole('menuitemradio', { name: 'Zelfde als station' }).click();
  await dot.click();
  await rust.click();
  await expect(dot.locator('.xb-dot')).toHaveCSS('background-color', RUST);
  await expect.poll(async () => {
    const { expedition } = await (await page.request.get(api, { headers: AUTH })).json();
    const mod = expedition.modules[0];
    return mod.domain.startsWith('cat_') && mod.steps[0].blocks[0].data.factors[0].domain === mod.domain;
  }).toBe(true);
  await page.reload();
  await expect(step.locator('.xped-domain-dot')).toHaveCSS('background-color', RUST);
  await dot.click();
  await page.getByRole('menuitem', { name: 'Categorieën bewerken' }).click();
  await expect(names.last()).toHaveValue('Rust');
  await names.last().fill('Rust en herstel');
  await dialog.getByRole('button', { name: 'Opslaan' }).click();
  await expect(page.getByRole('menuitemradio', { name: 'Rust en herstel' })).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('Escape');
  // Make the step's choice explicit. The preview and projector must honour it when the station changes.
  await step.click();
  await rust.click();
  await station.click();
  await page.getByRole('menuitemradio', { name: 'Lijf' }).click();
  await expect(station.locator('.xped-domain-dot')).not.toHaveCSS('background-color', RUST);
  await expect(step.locator('.xped-domain-dot')).toHaveCSS('background-color', RUST);
  await page.locator('.el-mode-tab[data-mode="preview"]').click();
  await expect(page.locator('.xped-card:visible').filter({ has: page.locator('.xb-picker') })).toHaveCSS('border-top-color', RUST);
  await expect(page.locator('.xb-group-title:visible').filter({ hasText: 'Rust en herstel' })).toBeVisible();
  await expect.poll(async () => {
    const { expedition } = await (await page.request.get(api, { headers: AUTH })).json();
    const mod = expedition.modules[0];
    return mod.domain === 'bio' && mod.steps[0].domain === expedition.theme.categories.at(-1).id;
  }).toBe(true);
  const started = await (await page.request.post(api + '/live-sessions', { headers: AUTH, data: {} })).json();
  const code = started.session.code;
  await page.request.patch(origin + '/api/elearning/live-sessions/' + code, { headers: AUTH, data: { currentSlideIndex: 1 } });
  await page.goto(origin + '/expedities/' + id + '/presenteren');
  await expect(page.locator('#xp-station-pill')).toHaveCSS('border-inline-start-color', RUST);
  const legend = page.locator('.xp-balance-legend-item').filter({ hasText: 'Rust en herstel' });
  await expect(legend.locator('.xb-dot')).toHaveCSS('background-color', RUST);
  const phone = await browser.newPage({ viewport: { width: 375, height: 667 }, hasTouch: true });
  try {
    await phone.goto(origin + '/doe-mee/' + code);
    await phone.locator('.xl-welcome-card .xl-cta-btn').click();
    await expect(phone.locator('.xb-group-title').filter({ hasText: 'Rust en herstel' }).first()).toBeVisible();
    await expect(phone.locator('.xb-tile').filter({ hasText: 'Slecht slapen' }).locator('.xb-dot')).toHaveCSS('background-color', RUST);
  } finally { await phone.close(); }
});

test('a click opens the picker, a drag moves a factor, and the keyboard can choose a group or the other side', async ({ academyPage: page, academyOrigin }) => {
  const { tile, dot } = await openBalance(page, academyOrigin);
  const id = await tile.getAttribute('data-factor-id');
  const group = name => page.getByRole('menuitemradio', { name });
  await dot.click();
  await expect(group('Lichaam')).toHaveAttribute('aria-checked', 'true');
  await expect(tile).toHaveAttribute('data-group', 'bio');
  await page.keyboard.press('Escape');
  await expect(dot).toBeFocused();
  const destination = page.locator('.xb-group[data-group="psycho"]').first();
  await destination.scrollIntoViewIfNeeded();
  await tile.locator('.el-factor-grip').dragTo(destination);
  await expect(tile).toHaveAttribute('data-group', 'psycho');
  await expect(tile).toHaveAttribute('data-factor-id', id);
  await page.locator('#el-undo-btn').click();
  await expect(tile).toHaveAttribute('data-group', 'bio');
  await dot.press('Enter');
  await page.keyboard.press('ArrowDown');
  await expect(group('Gedachten en gevoel')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(tile).toHaveAttribute('data-group', 'psycho');
  await expect(dot).toBeFocused();
  await dot.press('Enter');
  await page.keyboard.press('End');
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitem', { name: 'Verplaats naar Belastbaarheid' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('.xb-panel[data-side="resource"]').getByText('Slecht slapen')).toBeVisible();
  await expect(tile).toHaveAttribute('data-group', 'psycho');
});

test.describe('classic balance on a phone', () => {
  test.use({ viewport: { width: 375, height: 667 }, hasTouch: true, isMobile: true, colorScheme: 'dark', reducedMotion: 'reduce' });
  test('a touch chooses the group explicitly in German, with the entire menu on screen', async ({ academyPage: page, academyOrigin }) => {
    await page.context().addCookies([{ name: 'xped-language', value: 'de', url: academyOrigin }]);
    await page.addInitScript(() => sessionStorage.setItem('xped-language-checked:studio-owner', 'de'));
    const { tile, dot } = await openBalance(page, academyOrigin, true);
    await dot.tap();
    await expect(tile).toHaveAttribute('data-group', 'bio');
    await expect(page.getByRole('menuitem', { name: 'Neue Kategorie' })).toBeVisible();
    const bounds = await page.locator('.el-color-popover').boundingBox();
    expect(bounds.y).toBeGreaterThan(0);
    expect(bounds.y + bounds.height).toBeLessThan(667);
    await page.getByRole('menuitemradio').nth(2).tap();
    await expect(tile).toHaveAttribute('data-group', 'social');
    await expect(dot).toBeInViewport();
  });
});
