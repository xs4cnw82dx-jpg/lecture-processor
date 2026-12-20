const { test, expect, signIn } = require('./helpers/academy-service');
const Model = require('../static/js/elearning-model');

const headers = { Authorization: 'Bearer academy-preview-token' };
const drawing = '<svg viewBox="0 0 120 50"><circle cy="25" cx="105" r="10" fill="#087051">' +
  '<animate attributeName="cx" from="15" to="105" dur="8s" repeatCount="indefinite"/>' +
  '<animate attributeName="r" from="8" to="10" dur="4000ms"/></circle></svg>';

function block(type, data) {
  const made = Model.createBlock(type);
  Object.assign(made.data, data);
  return made;
}

async function create(page, origin, first, kind = 'presentation') {
  const draft = Model.createExpeditionPreset('blank', 'Animaties', 'nl', { academy: true });
  draft.deliveryMode = kind;
  const station = draft.modules[0];
  const step = blocks => ({ ...Model.createStep('Uitleg'), status: 'ready', blocks });
  station.steps = [
    step(first),
    step([block('myth_fact', { statement: { nl: 'Eens of oneens?' } })]),
    step([block('custom_visual', { preset: 'percentage', percentage: 42.5 })]),
    step([block('richtext', { body: { nl: 'Laatste stap' } })]),
  ];
  const second = Model.createModule('blank', 1);
  second.steps = [step([block('richtext')]), step([block('stat_highlight', { motion: { trigger: 'click' } })])];
  draft.modules.push(second);
  const api = origin + '/api/elearning/expeditions';
  const result = await page.request.post(api, { headers, data: draft });
  expect(result.status()).toBe(201);
  const { id } = (await result.json()).expedition;
  const url = origin + '/expedities/' + id;
  async function stored() {
    const saved = await page.request.get(api + '/' + id, { headers });
    return (await saved.json()).expedition.modules[0].steps[0].blocks[0].data;
  }
  return { editor: url + '/bewerken?step=' + station.steps[0].id, stage: url + '/presenteren', notes: url + '/presentator', stored };
}

// Compare the visible geometry, text and colour in the very same frame. A bar that runs on a
// separate CSS transition or continues to move ahead while the number waits will fail this.
async function figureAt(card, goal) {
  const frame = () => card.evaluate(node => {
    const value = node.querySelector('.xp-stat-value, .xped-stat-value, .xped-chart-number');
    const fill = node.querySelector('svg:is(.xp-stat-bar, .xped-stat-bar, .xped-summary-bar) rect');
    return {
      count: parseFloat(value.textContent.replace(',', '.')),
      width: 100 * fill.getBoundingClientRect().width / fill.ownerSVGElement.getBoundingClientRect().width,
      sameInk: getComputedStyle(value).color === getComputedStyle(fill).fill,
    };
  });
  if (goal === 'moving') {
    await expect.poll(async () => {
      const snap = await frame();
      return snap.sameInk && snap.count > 0 && snap.count < 37 && Math.abs(snap.count - snap.width) <= 1;
    }, { intervals: [20, 40, 60] }).toBe(true);
  } else {
    await expect.poll(async () => (await frame()).count).toBe(goal);
    const snap = await frame();
    expect(snap.width).toBeCloseTo(goal, 1);
    expect(snap.sameInk).toBeTruthy();
  }
}

async function lineAt(slide, portion) {
  const line = slide.locator('.xp-slide-header svg');
  await expect.poll(() => line.evaluate(svg =>
    svg.querySelector('rect').getBoundingClientRect().width / svg.closest('header').getBoundingClientRect().width
  )).toBeCloseTo(portion, 3);
}

test('the editor keeps the figure and bar linked, previews speed and delay and saves the timing', async ({ academyPage: page, academyOrigin }) => {
  const { editor, stored } = await create(page, academyOrigin, [block('stat_highlight')]);
  await page.setViewportSize({ width: 1512, height: 827 });
  await page.goto(editor);
  const figure = page.locator('#el-canvas-card .xped-stat-highlight');
  const number = figure.locator('.xped-stat-value');
  await number.click();
  await figureAt(figure, 37);
  const inspector = page.locator('#el-inspector');
  const width = inspector.getByRole('textbox', { name: 'Balkpercentage (0-100)' });
  await number.fill('54%');
  await expect(width).toHaveValue('54');
  await figureAt(figure, 54);
  await width.fill('37');
  await figureAt(figure, 37);
  await inspector.getByRole('button', { name: 'Clicker' }).click();
  await inspector.getByRole('button', { name: '2×' }).click();
  await expect(inspector.getByRole('spinbutton', { name: 'Duur (s)' })).toHaveValue('0.8');
  await inspector.getByRole('spinbutton', { name: 'Wachttijd (s)' }).fill('0.4');
  await inspector.getByRole('button', { name: 'Testen' }).click();
  await figureAt(figure, 0);
  await figureAt(figure, 'moving');
  await figureAt(figure, 37);
  await expect.poll(stored).toMatchObject({ value: '37%', percent: 37, motion: { trigger: 'click', duration: .8, delay: .4 } });
  await page.reload();
  await number.click();
  await expect(inspector.getByRole('button', { name: 'Clicker' })).toHaveAttribute('aria-pressed', 'true');
  await expect(inspector.getByRole('button', { name: '2×' })).toHaveAttribute('aria-pressed', 'true');
  await page.locator('#el-mode-tab-preview').click();
  const screen = page.locator('#el-preview-container');
  const card = screen.locator('.xp-stat-card');
  await lineAt(screen, .25);
  await figureAt(card, 0);
  await page.keyboard.press('PageDown');
  await figureAt(card, 'moving');
  await figureAt(card, 37);
  await page.getByRole('button', { name: 'Opnieuw afspelen' }).click();
  await figureAt(card, 0);
  await page.keyboard.press('ArrowRight');
  await lineAt(screen, .5);
  await screen.locator('.el-beamer-bar [aria-pressed]').click();
  await lineAt(screen, .5);
  await page.keyboard.press('ArrowRight');
  await lineAt(screen, .75);
  await figureAt(screen.locator('.xped-chart'), 42.5);
  await page.keyboard.press('ArrowRight');
  await lineAt(screen, 1);
  await page.keyboard.press('ArrowRight');
  await lineAt(screen, .5);
  await page.keyboard.press('PageUp');
  await lineAt(screen, 1);
  await page.locator('#el-preview-reset').click();
  await lineAt(screen, .25);
  await figureAt(card, 0);
});

test('the presenter clicker plays a waiting figure, keeps the line on reveal and follows jumps and back', async ({ academyPage: page, academyOrigin }) => {
  const { stage } = await create(page, academyOrigin, [block('stat_highlight', { motion: { trigger: 'click', duration: .9 } })]);
  await page.goto(stage);
  const screen = page.locator('#xp-stage');
  await page.locator('#xp-btn-next').click();
  await lineAt(screen, .25);
  await figureAt(screen.locator('.xp-stat-card'), 0);
  await page.keyboard.press('PageDown');
  await figureAt(screen.locator('.xp-stat-card'), 'moving');
  await expect(page.locator('#xp-slide-counter')).toHaveText('1 / 6');
  await figureAt(screen.locator('.xp-stat-card'), 37);
  await page.locator('#xp-btn-motion').click();
  await figureAt(screen.locator('.xp-stat-card'), 'moving');
  await page.keyboard.press('PageDown');
  await lineAt(screen, .5);
  await page.locator('#xp-btn-results').click();
  await page.locator('#xp-btn-reveal').click();
  await lineAt(screen, .5);
  await page.keyboard.press('End');
  await expect(page.locator('#xp-slide-counter')).toHaveText('6 / 6');
  await lineAt(screen, 1);
  await page.locator('#xp-btn-next').click();
  await expect(page.locator('#xp-end-dialog')).toBeHidden();
  await page.locator('#xp-btn-next').click();
  await expect(page.locator('#xp-end-dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#xp-end-dialog')).toBeHidden();
  await page.keyboard.press('PageUp');
  await lineAt(screen, .5);
  await page.keyboard.press('Home');
  await lineAt(screen, .25);
  await figureAt(screen.locator('.xp-stat-card'), 0);
});

test('a pasted SVG waits for the clicker and takes its new duration and loop without changing its code', async ({ academyPage: page, academyOrigin }) => {
  const { editor, stored } = await create(page, academyOrigin, [block('custom_visual', { preset: 'custom-svg', svgMarkup: drawing })]);
  await page.goto(editor);
  await page.locator('#el-canvas-card .xped-custom-svg-art').click();
  const controls = page.locator('#el-inspector');
  await expect(controls.getByRole('spinbutton', { name: 'Duur (s)' })).toHaveValue('8');
  await controls.getByRole('switch', { name: 'Blijven herhalen' }).uncheck();
  await controls.getByRole('button', { name: 'Clicker' }).click();
  await controls.getByRole('spinbutton', { name: 'Duur (s)' }).fill('0.8');
  await expect.poll(stored).toMatchObject({ motion: { trigger: 'click', duration: .8, loop: false } });
  expect((await stored()).svgMarkup).toContain('dur="8s"');
  await page.locator('#el-mode-tab-preview').click();
  const svg = page.locator('#el-preview-container .xped-custom-svg-art');
  const centre = () => svg.evaluate(node => node.querySelector('circle').cx.animVal.value);
  await expect.poll(() => svg.evaluate(node => node.animationsPaused())).toBe(true);
  const tracks = await svg.evaluate(node => Array.from(node.querySelectorAll('animate'), track => track.getSimpleDuration()));
  expect(tracks[0]).toBeCloseTo(.8);
  expect(tracks[1]).toBeCloseTo(.4);
  await expect.poll(centre).toBeCloseTo(15, 0);
  await page.keyboard.press('PageDown');
  await expect.poll(centre).toBeCloseTo(105, 0);
  await page.getByRole('button', { name: 'Opnieuw afspelen' }).click();
  await expect.poll(centre).toBeLessThan(95);
  await expect.poll(centre).toBeCloseTo(105, 0);
});

test('the presenter can play a waiting figure from the connected notes window and replay with P', async ({ academyPage: page, academyOrigin }) => {
  const { stage, notes } = await create(page, academyOrigin, [block('stat_highlight', { motion: { trigger: 'click', duration: .8 } })]);
  await page.goto(stage);
  await page.locator('#xp-btn-next').click();
  const card = page.locator('#xp-stage .xp-stat-card');
  await figureAt(card, 0);
  const remote = await page.context().newPage();
  await signIn(remote, academyOrigin);
  await remote.goto(notes);
  const button = remote.locator('#xpn-motion');
  await expect(button).toHaveAccessibleName('Animatie afspelen');
  await button.click();
  await expect(button).toHaveAccessibleName('Opnieuw afspelen');
  await page.bringToFront();
  await figureAt(card, 37);
  await page.keyboard.press('p');
  await figureAt(card, 'moving');
  await remote.close();
});

test('a learner can play and replay a waiting figure in the dark course preview', async ({ academyPage: page, academyOrigin }) => {
  const { editor } = await create(page, academyOrigin, [block('stat_highlight', { motion: { trigger: 'click' } })], 'elearning');
  await page.goto(editor);
  await page.locator('#el-mode-tab-preview').click();
  const screen = page.locator('#el-preview-container');
  const card = screen.locator('.xped-stat-highlight');
  await figureAt(card, 0);
  const ink = () => card.locator('.xped-stat-value').evaluate(node => getComputedStyle(node).color);
  const light = await ink();
  await page.locator('[data-academy-preview-appearance="dark"]').first().click();
  await expect.poll(ink).not.toBe(light);
  await screen.getByRole('button', { name: 'Animatie afspelen' }).click();
  await figureAt(card, 'moving');
  await figureAt(card, 37);
  await screen.getByRole('button', { name: 'Opnieuw afspelen' }).click();
  await figureAt(card, 'moving');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await figureAt(card, 37);
  await expect(screen.getByRole('button', { name: 'Opnieuw afspelen' })).toBeHidden();
});

test('reduced motion keeps the drawing’s original timing available to the author', async ({ academyPage: page, academyOrigin }) => {
  const { editor } = await create(page, academyOrigin, [block('custom_visual', { preset: 'custom-svg', svgMarkup: drawing })]);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(editor);
  const art = page.locator('#el-canvas-card .xped-custom-svg-art');
  await art.click();
  await expect(art.locator('animate')).toHaveCount(0);
  const inspector = page.locator('#el-inspector');
  await expect(inspector.getByRole('spinbutton', { name: 'Duur (s)' })).toHaveValue('8');
  await expect(inspector.getByRole('switch', { name: 'Blijven herhalen' })).toBeChecked();
  await expect(inspector.getByRole('button', { name: 'Testen' })).toBeHidden();
});

test('with reduced motion slides show the final percentage and advance immediately', async ({ academyPage: page, academyOrigin }) => {
  const { stage } = await create(page, academyOrigin, [block('stat_highlight', { motion: { trigger: 'click', delay: 10, loop: true } })]);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(stage);
  await page.locator('#xp-btn-next').click();
  const screen = page.locator('#xp-stage');
  await figureAt(screen.locator('.xp-stat-card'), 37);
  await expect(page.locator('#xp-btn-motion')).toBeHidden();
  await lineAt(screen, .25);
  expect(await screen.locator('.xp-slide-header').evaluate(node => node.getAnimations({ subtree: true }).length)).toBe(0);
  await page.keyboard.press('PageDown');
  await lineAt(screen, .5);
});

test.describe('a touch screen in German', () => {
  test.use({ hasTouch: true, viewport: { width: 375, height: 812 } });
  test('the author can start and stop a loop and turn playback off', async ({ academyPage: page, academyOrigin }) => {
    const { editor, stored } = await create(page, academyOrigin, [block('stat_highlight')]);
    await page.context().addCookies([{ name: 'xped-language', value: 'de', url: academyOrigin }]);
    await page.goto(editor);
    await page.locator('#ac-small-go').tap();
    await page.locator('#el-canvas-card .xped-stat-value').tap();
    await page.locator('.el-block-properties').tap();
    const controls = page.locator('#el-inspector');
    await controls.getByRole('switch', { name: 'Fortlaufend wiederholen' }).tap();
    await controls.getByRole('button', { name: 'Testen' }).tap();
    const figure = page.locator('#el-canvas-card .xped-stat-highlight');
    await figureAt(figure, 'moving');
    await figureAt(figure, 37);
    await figureAt(figure, 'moving');
    await page.getByRole('button', { name: 'Animation stoppen' }).tap();
    await figureAt(figure, 37);
    await page.locator('.el-block-properties').tap();
    await controls.getByRole('button', { name: 'Aus', exact: true }).tap();
    await expect.poll(stored).toMatchObject({ motion: { trigger: 'off', loop: true } });
    await page.locator('#el-mode-tab-preview').tap();
    await figureAt(page.locator('#el-preview-container .xp-stat-card'), 37);
    await expect(page.locator('#el-mode-preview .el-motion-button')).toBeHidden();
  });
});
