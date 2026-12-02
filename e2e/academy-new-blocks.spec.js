const { test, expect } = require('./helpers/academy-service');
const { createRequire } = require('node:module');

const Model = createRequire(__filename)('../static/js/elearning-model.js');
const AUTH = { Authorization: 'Bearer academy-preview-token' };
const text = nl => ({ nl, de: '', en: '' });
const picture = (id, label, file, isCorrect = false) => ({
  id, label: text(label), detail: text(''), alt: text(label), isCorrect,
  media: { kind: 'xped', assetId: '', staticPath: '/static/images/xped/' + file },
});
const START = { id: 'blk_start', type: 'image_choice', settings: { allowMultiple: true }, data: {
  question: text('Waarom voelen mensen pijn?'), graded: false,
  options: [picture('opt_damage', 'Er is schade', 'xped-jan.png'), picture('opt_none', 'Er is geen schade', 'xped-brein-mascotte-met-gloeilamp.png'), picture('opt_both', 'Allebei kan', 'xped-esther.png', true)],
} };
const CHECK = { id: 'blk_check', type: 'image_choice', settings: {}, data: {
  question: text('Wat denk je nu?'), checkupOf: 'blk_start', graded: true, explanation: text('Pijn is altijd echt.'), options: [] } };
const TABLE = { id: 'blk_table', type: 'data_table', data: { title: text('Zichtbaar op een scan'), bars: true,
  columns: ['20 jaar', '50 jaar', '80 jaar'].map((label, i) => ({ id: 'col_' + i, label: text(label) })),
  rows: [{ id: 'row_1', label: text('Veranderde tussenwervelschijf'), values: ['37%', '80%', '96%'] }] } };

async function createCourse(request, origin, blocks) {
  const draft = Model.createExpeditionPreset('blank', 'Nieuwe blokken', 'nl');
  draft.modules[0].steps = blocks.map((block, index) => Object.assign({}, draft.modules[0].steps[0], {
    id: 'stp_' + index, title: text('Stap ' + (index + 1)), blocks: block ? [block] : [] }));
  const response = await request.post(origin + '/api/elearning/expeditions', { headers: AUTH, data: draft });
  expect(response.ok(), await response.text()).toBe(true);
  return (await response.json()).expedition;
}

test('an author adds the background questions, takes a choice out and finds that again after a reload', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await createCourse(request, academyOrigin, [null]);
  const address = academyOrigin + '/expedities/' + course.id + '/bewerken?module=' + course.modules[0].id + '&step=stp_0';
  const saved = async () => (await (await request.get(academyOrigin + '/api/elearning/expeditions/' + course.id, { headers: AUTH })).json()).expedition.modules[0].steps[0].blocks[0];
  await page.goto(address);
  await page.getByRole('button', { name: /^Deze stap opbouwen/ }).click();
  const picker = page.locator('#el-block-picker-dialog');
  await picker.getByRole('searchbox').fill('opleiding');
  await picker.locator('[data-picker-key="profile_form"]').click();
  await picker.locator('#el-picker-insert').click();
  const block = page.locator('.el-canvas-block-wrap .xped-block-profile_form');
  await expect(block.getByText('Heb je de pensioenleeftijd bereikt?')).toBeVisible();
  await page.locator('[data-insp=block]').click();
  const choices = block.locator('.xped-profile-question').last().locator('.xped-profile-option');
  await expect(choices).toHaveText(['Nee, nog niet', 'Ja', 'Zeg ik liever niet']);
  await page.locator('#el-inspector-body').getByRole('button', { name: /verwijderen/i }).last().click();
  await expect(choices).toHaveText(['Nee, nog niet', 'Ja']);
  await expect.poll(async () => (await saved())?.data.options.at(-1).retired, { timeout: 15_000 }).toBe(true);
  await page.reload();
  await expect(choices).toHaveText(['Nee, nog niet', 'Ja']);
  expect((await saved()).data.options.at(-1).label.nl).toBe('Zeg ik liever niet');
});

test('the picture question comes back at the end and the beamer shows begin and now', async ({ academyPage: page, academyOrigin, request, browser }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const course = await createCourse(request, academyOrigin, [START, CHECK]);
  await page.goto(academyOrigin + '/expedities/' + course.id + '/presenteren');
  const code = (await page.locator('.xp-qr-code-big').textContent()).replace(/\s/g, '');
  const patch = data => request.patch(academyOrigin + '/api/elearning/live-sessions/' + code, { headers: AUTH, data });
  const context = await browser.newContext({ viewport: { width: 390, height: 664 }, hasTouch: true, isMobile: true });
  const phone = await context.newPage();
  try {
    await phone.goto(academyOrigin + '/doe-mee/' + code);
    await phone.locator('.xl-welcome-card .xl-cta-btn').click();
    await patch({ currentSlideIndex: 1 });
    const first = phone.locator('[data-block-id="blk_start"]');
    await first.getByRole('checkbox', { name: /Er is schade/ }).click();
    await expect(phone.locator('#xl-status-text')).toContainText('Verstuurd');
    await patch({ currentSlideIndex: 2 });
    const second = phone.locator('[data-block-id="blk_check"]');
    await second.getByRole('checkbox', { name: /Allebei kan/ }).click();
    await expect(phone.locator('#xl-status-text')).toContainText('Verstuurd');
    await patch({ resultsVisible: true, revealCorrect: true });
    const cards = page.locator('.xp-slide .xped-picture-card');
    await expect(cards.nth(0)).toContainText('Begin: 100% (1)', { timeout: 8000 });
    await expect(cards.nth(0)).toContainText('Nu: 0% (0)');
    await expect(cards.nth(2)).toContainText('Nu: 100% (1)');
    await expect(cards.nth(2)).toHaveClass(/is-correct/);
    await expect(page.locator('.xp-live-explanation')).toHaveText('Pijn is altijd echt.');
    // Nothing on the slide lies over something else.
    const [card, note] = [await cards.nth(2).boundingBox(), await page.locator('.xp-live-explanation').boundingBox()];
    expect(card.y + card.height).toBeLessThanOrEqual(note.y);
  } finally { await context.close(); }
});

test('people who go through the course alone answer with pictures and buttons on a phone', async ({ academyPage: page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 390, height: 664 });
  const course = await createCourse(request, academyOrigin, [START, Model.createBlock('profile_form'), TABLE]);
  const { share } = await (await request.post(academyOrigin + '/api/elearning/expeditions/' + course.id + '/sharing', {
    headers: AUTH, data: { action: 'update_public', enabled: true, collectResponses: false } })).json();
  await page.goto(academyOrigin + '/start/' + share.token);
  await page.getByRole('button', { name: 'Start de xPEDitie' }).click();
  const choice = page.getByRole('checkbox', { name: /Er is geen schade/ });
  await choice.click();
  await expect(choice).toHaveAttribute('aria-checked', 'true');
  await page.getByRole('button', { name: /volgende/i }).click();
  const work = page.getByRole('radiogroup').nth(1).getByRole('radio');
  await work.first().click();
  await expect(work.first()).toHaveAttribute('aria-checked', 'true');
  await work.nth(1).click();
  await expect(work.first()).toHaveAttribute('aria-checked', 'false');
  await page.getByRole('button', { name: /volgende/i }).click();
  await expect(page.getByRole('cell', { name: '80%' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
