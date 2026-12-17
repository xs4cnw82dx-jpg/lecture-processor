const { test, expect } = require('./helpers/academy-service');

const headers = { Authorization: 'Bearer academy-preview-token' };
const path = '/api/elearning/expeditions';
const svg = (label, phone = false) => '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 '
  + (phone ? '360 640' : '640 360') + '"><text x="10" y="55" font-size="24">' + label + '</text>'
  + '<circle cx="160" cy="150" r="44"><animate attributeName="r" from="18" to="56" dur="4s"/></circle></svg>';

async function setup(page, request, origin, language = 'nl') {
  const title = 'Oefening ' + Date.now();
  const { expedition } = await (await request.post(origin + path, { headers, data: {
    title, defaultLanguage: language, enabledLanguages: ['nl', 'de'],
    modules: [{ id: 'm1', title: { nl: 'Studio' }, steps: [
      { id: 'other', title: { nl: 'Start', de: 'Start' }, blocks: [] },
      { id: 'art', title: { nl: 'Beweging', de: 'Bewegung' }, blocks: [
        { id: 'animation', type: 'custom_visual', data: { preset: 'custom-svg' } },
      ] },
    ] }],
  } })).json();
  const id = expedition.id;
  const url = origin + path + '/' + id;
  await page.context().addCookies([{ name: 'xped-language', value: language, url: origin }]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(origin + '/expedities/' + id + '/bewerken');
  const step = page.locator('.el-step-row[data-step-id="art"]');
  await step.click();
  const wide = page.getByLabel(language === 'nl' ? 'Liggende tekening voor de dia (SVG)' : 'Liegende Zeichnung für die Folie (SVG)');
  await expect(wide).toBeAttached();
  if (!await wide.isVisible()) await page.locator('details', { has: wide }).last().locator('summary').first().click();
  const read = async () => (await (await request.get(url, { headers })).json()).expedition;
  const list = async () => {
    const data = await (await request.get(origin + '/api/academy/drawings', { headers })).json();
    return data.drawings.filter(item => item.fromCourse?.id === id);
  };
  return { id, title, step, url, wide, read, list };
}

test('removing a step during a slow save keeps the complete animation and its phone drawing', async ({ academyPage: page, academyOrigin, request }, info) => {
  const { title, step, url, wide, read, list } = await setup(page, request, academyOrigin);
  let release;
  const wait = new Promise(resolve => { release = resolve; });
  let arrived = false;
  await page.route(url, async route => {
    if (route.request().method() === 'PUT' && !arrived) {
      arrived = true;
      await wait;
    }
    await route.continue();
  });
  const notice = page.locator('#el-notice-drawings');
  await wide.fill(svg(title));
  await page.getByLabel('Staande tekening voor de telefoon (SVG, optioneel)').fill(svg(title + ' mobiel', true));
  await page.locator('#ac-step-tools').getByRole('button', { name: 'Stap verwijderen' }).click();
  await expect.poll(() => arrived).toBe(true);
  await expect(step).toBeVisible();
  await expect(notice).toBeHidden();
  release();
  await expect(step).toHaveCount(0);
  await expect(notice).toContainText('Ook bewaard in Tekeningen');
  await expect.poll(async () => (await read()).modules[0].steps.map(s => s.id)).toEqual(['other']);
  const drawings = await list();
  expect(drawings).toHaveLength(1);
  expect(drawings[0].svgMarkup).toContain('<animate ');
  expect(drawings[0].svgMarkupMobile).toContain(title + ' mobiel');
  expect(drawings[0].svgMarkupMobile).toContain('360 640');
  const link = notice.getByRole('link', { name: 'Tekeningen openen' });
  await expect(link).toHaveAttribute('href', '/tekeningen#' + drawings[0].id);
  await page.screenshot({ path: info.outputPath('confirmed.png'), animations: 'disabled' });
  await notice.getByRole('button', { name: 'Sluiten' }).click();
  await expect(notice).toBeHidden();
  // Undo the deletion, change the artwork and check that the welcome tip did not repeat.
  await page.locator('#el-undo-btn').click();
  await step.click();
  if (!await wide.isVisible()) await page.locator('details', { has: wide }).last().locator('summary').first().click();
  await wide.fill(svg(title + ' tweede'));
  await expect.poll(async () => (await list())[0].svgMarkup).toContain(title + ' tweede');
  await expect(notice).toBeHidden();
  await page.goto(academyOrigin + '/tekeningen#' + drawings[0].id);
  const drawing = page.locator('.xd-card[data-drawing-id="' + drawings[0].id + '"]');
  await expect(drawing.locator('.xd-card-open')).toBeFocused();
  await expect(drawing.locator('.xd-card-art')).toContainText(title + ' tweede');
});

test('a failed library check stops block removal until a retry, preserving the saved course', async ({ academyPage: page, academyOrigin, request }, info) => {
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  const { id, title, wide, read, list } = await setup(page, request, academyOrigin, 'de');
  const endpoint = academyOrigin + '/api/academy/expeditions/' + id + '/drawings/keep';
  await page.route(endpoint, route => route.fulfill({ status: 503, json: { error: 'Offline' } }), { times: 1 });
  await wide.fill(svg(title));
  const remove = page.getByRole('button', { name: 'Block löschen' });
  await remove.click();
  const notice = page.locator('#el-notice-drawings');
  await expect(notice).toContainText('noch nicht bestätigt');
  await expect(notice).toHaveAttribute('data-tone', 'warning');
  await expect(wide).toHaveValue(svg(title));
  const revision = (await read()).revision;
  await page.screenshot({ path: info.outputPath('retry.png'), animations: 'disabled' });
  await notice.getByRole('button', { name: 'Erneut versuchen' }).click();
  await expect(notice).toBeHidden();
  expect((await read()).revision).toBe(revision);
  await remove.click();
  await expect.poll(async () => (await read()).modules[0].steps[1].blocks).toHaveLength(0);
  const saved = await list();
  expect(saved).toHaveLength(1);
  expect(saved[0].language).toBe('de');
  expect(saved[0].svgMarkup).toContain('<animate ');
  await page.context().addCookies([{ name: 'xped-language', value: 'nl', url: academyOrigin }]);
  await page.goto(academyOrigin + '/tekeningen#' + saved[0].id);
  await expect(page.locator('#xd-sections [aria-pressed=true]')).toContainText('Deutsch');
  await expect(page.locator('.xd-card-open').filter({ hasText: title })).toBeFocused();
});

test('picking a stored animation also restores its playback choices on the step', async ({ academyPage: page, academyOrigin, request }) => {
  const motion = { trigger: 'click', duration: 2, delay: 0.5, loop: true };
  const name = 'Zon ' + Date.now();
  const { drawing } = await (await request.post(academyOrigin + '/api/academy/drawings', { headers, data: {
    title: name, svgMarkup: svg(name), svgMarkupMobile: svg(name, true), motion,
  } })).json();
  const { read, list } = await setup(page, request, academyOrigin);
  await page.getByRole('button', { name: 'Kies uit Tekeningen' }).click();
  await page.locator('.xd-card-open').filter({ hasText: name }).click();
  await expect.poll(async () => (await read()).modules[0].steps[1].blocks[0].data.motion).toEqual(motion);
  const stored = (await read()).modules[0].steps[1].blocks[0].data;
  expect(stored.libraryId).toBe(drawing.id);
  expect(stored.libraryUpdatedAt).toBe(drawing.updatedAt);
  expect(stored.svgMarkupMobile).toContain('360 640');
  expect(await list()).toHaveLength(0);
  await expect(page.locator('#el-notice-drawings')).toBeHidden();
});

for (const [type, action] of [['image_cards', 'step'], ['image_choice', 'picture'], ['image_cards', 'picture']]) {
  test(type + ' keeps a pasted animation before immediately removing its ' + action, async ({ academyPage: page, academyOrigin, request }) => {
    const Model = require('../static/js/elearning-model');
    const label = type + '-' + action + Date.now();
    const draft = Model.createExpeditionPreset('blank', label, 'nl');
    const blocks = [Model.createBlock(type)];
    draft.modules[0].steps = [
      { id: 'keep', title: { nl: 'Start' }, blocks: [] },
      { id: 'remove', title: { nl: label }, blocks },
    ];
    const { expedition } = await (await request.post(academyOrigin + path, { headers, data: draft })).json();
    const url = academyOrigin + path + '/' + expedition.id;
    const steps = async () => (await (await request.get(url, { headers })).json()).expedition.modules[0].steps;
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(academyOrigin + '/expedities/' + expedition.id + '/bewerken?module=' + expedition.modules[0].id + '&step=remove');
    const input = page.getByLabel('Of plak een tekening (SVG)').first();
    const remove = action === 'step' ? page.locator('#ac-step-tools').getByRole('button', { name: 'Stap verwijderen' })
      : page.locator('#el-inspector-body .el-list-tool.is-danger').first();
    const reject = type === 'image_cards' && action === 'picture';
    if (reject) await page.route('**/drawings/keep', route => route.abort(), { times: 1 });
    await input.fill(svg(label));
    await remove.click();
    if (reject) {
      await expect(page.locator('#el-notice-drawings[data-tone=warning]')).toBeVisible();
      await expect(input).toHaveValue(svg(label));
      await remove.click();
    }
    await expect.poll(async () => action === 'step' ? (await steps()).length : (await steps())[1].blocks[0].data.options.length)
      .toBe(action === 'step' ? 1 : 2);
    const { drawings } = await (await request.get(academyOrigin + '/api/academy/drawings', { headers })).json();
    const own = drawings.filter(d => d.fromCourse?.id === expedition.id);
    expect(own).toHaveLength(1);
    expect(own[0].svgMarkup).toContain(label);
    expect(own[0].svgMarkup).toContain('<animate ');
  });
}
