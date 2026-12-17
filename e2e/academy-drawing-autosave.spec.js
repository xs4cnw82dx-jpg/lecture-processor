const { test, expect } = require('./helpers/academy-service');

const headers = { Authorization: 'Bearer academy-preview-token' };
const art = (title, phone, animate) => '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 '
  + (phone ? '420 720' : '1120 500') + '"><rect width="100%" height="100%" fill="#FAF8F4"/>'
  + '<circle cx="130" cy="90" r="44" fill="#FFD617">'
  + (animate ? '<animate attributeName="r" from="18" to="56" dur="4s"/>' : '')
  + '</circle><g transform="translate(30 145) scale(.8)"><text x="50" y="130" font-size="21">'
  + title + '</text></g></svg>';

async function fixture(request, origin, animate = false) {
  const title = 'Ochtend ' + Date.now();
  const drawings = origin + '/api/academy/drawings';
  const response = await request.post(drawings, { headers, data: {
    title, svgMarkup: art(title, false, animate), svgMarkupMobile: art('Telefoon', true, animate),
    ...(animate && { motion: { trigger: 'click', duration: 4, delay: 0.5, loop: true } }),
  } });
  expect(response.status()).toBe(201);
  const { drawing } = await response.json();
  const url = drawings + '/' + drawing.id;
  const get = async endpoint => (await request.get(endpoint, { headers })).json();
  const original = async () => (await get(url)).drawing;
  const create = async () => {
    const courses = origin + '/api/elearning/expeditions';
    const result = await request.post(courses, { headers, data: { title, defaultLanguage: 'nl',
      modules: [{ id: 'm1', title: { nl: title }, steps: [
        { id: 'st1', title: { nl: 'Oefening' }, blocks: [{ id: 'art', type: 'custom_visual', data: {
          preset: 'custom-svg', libraryId: drawing.id, svgMarkup: drawing.svgMarkup,
          svgMarkupMobile: drawing.svgMarkupMobile, motion: drawing.motion,
        } }] },
      ] }],
    } });
    expect(result.status()).toBe(201);
    const { expedition } = await result.json();
    const course = courses + '/' + expedition.id;
    const read = async () => (await get(course)).expedition;
    const copies = async () => (await get(drawings)).drawings.filter(item => item.fromCourse?.id === expedition.id);
    return { course, read, copies, pageUrl: origin + '/expedities/' + expedition.id + '/bewerken?module=m1&step=st1' };
  };
  return { title, url, drawing, original, create };
}

async function openSlide(page, pageUrl) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(pageUrl);
  await page.locator('.el-drawing-tools').getByRole('button', { name: 'Kleuren en teksten' }).click();
  return page.getByRole('dialog', { name: 'Kleuren en teksten' });
}

async function editLabel(editor, text) {
  // WebKit's Playwright box omits ancestor SVG group transforms. Click the
  // visible word at its rendered coordinates once the dialog has opened.
  await editor.evaluate(dialog => Promise.all(dialog.getAnimations().map(anim => anim.finished)));
  const word = editor.locator('.xd-stage svg text').first();
  await word.scrollIntoViewIfNeeded();
  const point = await word.evaluate(node => {
    const box = node.getBoundingClientRect();
    return [box.x + box.width / 2, box.y + box.height / 2];
  });
  await editor.page().mouse.click(...point);
  const input = editor.locator('.xd-inline-text');
  await input.fill(text);
  await input.press('Enter');
}

async function checkAlignment(editor) {
  await expect.poll(async () => editor.locator('.xd-stage').evaluate(node => {
    const box = node.querySelector('.xd-pick-box').getBoundingClientRect();
    const label = node.querySelector('svg text').getBoundingClientRect();
    return Math.max(...['left', 'top', 'right', 'bottom'].map(side =>
      Math.abs(Math.abs(label[side] - box[side]) - 4)));
  })).toBeLessThan(1.5);
}

test('a slide saves its own animation and phone drawing, then updates the original only on confirmation',
  async ({ academyPage: page, academyOrigin, request }, info) => {
    const { drawing, original, create } = await fixture(request, academyOrigin, true);
    const { pageUrl, copies, read } = await create();
    const editor = await openSlide(page, pageUrl);
    const status = editor.locator('.xd-save-status');
    await expect(status).toContainText('automatisch');
    await editLabel(editor, 'Nieuwe ochtend');
    await checkAlignment(editor);
    await expect(status).toContainText('Opgeslagen op deze dia');
    expect((await read()).modules[0].steps[0].blocks[0].data.svgMarkup).toContain('Nieuwe ochtend');
    const [copy] = await copies();
    expect(copy.motion).toEqual(drawing.motion);
    expect(copy.svgMarkup).toContain('<animate ');
    await page.screenshot({ path: info.outputPath('slide-autosave.png'), animations: 'disabled' });
    await editor.getByRole('button', { name: 'Telefoon', exact: true }).click();
    await editLabel(editor, 'Op de telefoon');
    await checkAlignment(editor);
    // Close via the header before the debounce expires.
    await editor.locator('.el-dialog-header button').click();
    await expect(editor).toBeHidden();
    expect((await copies()).map(row => row.id)).toEqual([copy.id]);
    expect((await copies())[0].svgMarkupMobile).toContain('Op de telefoon');
    expect(await original()).toEqual(drawing);

    await openSlide(page, pageUrl);
    await expect(editor.locator('.xd-stage text')).toHaveText('Nieuwe ochtend');
    const update = editor.getByRole('button', { name: 'Origineel bijwerken' });
    await update.click();
    const confirm = page.locator('.xd-confirm');
    await confirm.getByRole('button', { name: 'Annuleren' }).click();
    expect(await original()).toEqual(drawing);
    await update.click();
    await confirm.getByRole('button', { name: 'Origineel bijwerken' }).click();
    await expect(status).toContainText('Origineel bijgewerkt');
    const published = await original();
    expect(published.svgMarkup).toContain('Nieuwe ochtend');
    expect(published.svgMarkupMobile).toContain('Op de telefoon');
    expect(published.motion).toEqual(drawing.motion);
    expect((await read()).modules[0].steps[0].blocks[0].data.libraryUpdatedAt).toBe(published.updatedAt);
    await editLabel(editor, 'Alleen de dia');
    await expect(status).toContainText('Opgeslagen op deze dia');
    const latest = await copies();
    expect(latest.map(row => row.id)).toEqual([copy.id]);
    expect(latest[0].svgMarkup).toContain('Alleen de dia');
    expect(await original()).toEqual(published);
    await editor.locator('.el-dialog-header button').click();
    await expect(editor).toBeHidden();
    await openSlide(page, pageUrl);
    await update.click();
    await confirm.getByRole('button', { name: 'Origineel bijwerken' }).click();
    await expect(status).toContainText('Origineel bijgewerkt');
    expect((await original()).svgMarkup).toContain('Alleen de dia');
  });

test('reopening a slide retains the original revision after a colleague replaces its art under the same title',
  async ({ academyPage: page, academyOrigin, request }) => {
    const { drawing, original, url, create } = await fixture(request, academyOrigin);
    const { pageUrl, read, copies } = await create();
    const editor = await openSlide(page, pageUrl);
    const status = editor.locator('.xd-save-status');
    const update = editor.getByRole('button', { name: 'Origineel bijwerken' });
    await expect(update).toBeEnabled();
    await editLabel(editor, 'Voor de dia');
    await expect(status).toContainText('Opgeslagen op deze dia');
    await editor.locator('.el-dialog-header button').click();
    await expect(editor).toBeHidden();
    expect((await read()).modules[0].steps[0].blocks[0].data.libraryUpdatedAt).toBe(drawing.updatedAt);
    const newer = await request.put(url, { headers, data: {
      ...drawing, baseUpdatedAt: drawing.updatedAt, svgMarkup: art('Werk van een collega', false, false),
    } });
    expect(newer.ok()).toBe(true);
    await openSlide(page, pageUrl);
    await expect(editor.locator('.xd-stage text')).toHaveText('Voor de dia');
    await update.click();
    await page.locator('.xd-confirm').getByRole('button', { name: 'Origineel bijwerken' }).click();
    await expect(status).toContainText('Het origineel is gewijzigd');
    await editor.locator('.el-dialog-header button').click();
    await expect(editor).toBeHidden();

    // Retrying a failed lookup must not adopt the colleague's latest revision either.
    await page.route(url, route => route.fulfill({ status: 503, json: { error: 'Offline' } }), { times: 1 });
    await openSlide(page, pageUrl);
    await expect(status).toContainText('Het origineel is niet beschikbaar');
    const recovered = page.waitForResponse(response => response.url() === url && response.ok());
    await update.click();
    await recovered;
    await update.click();
    await page.locator('.xd-confirm').getByRole('button', { name: 'Origineel bijwerken' }).click();
    await expect(status).toContainText('Het origineel is gewijzigd');
    expect((await original()).svgMarkup).toContain('Werk van een collega');
    expect((await copies())[0].svgMarkup).toContain('Voor de dia');
  });

test('retry targets the failed destination and a later original change survives a publish attempt',
  async ({ academyPage: page, academyOrigin, request }, info) => {
    const { drawing, original, url, create } = await fixture(request, academyOrigin);
    const { course, pageUrl, read, copies } = await create();
    await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
    const editor = await openSlide(page, pageUrl);
    const status = editor.locator('.xd-save-status');
    const update = editor.getByRole('button', { name: 'Origineel bijwerken' });
    await expect(update).toBeEnabled();
    let attempts = 0;
    await page.route(course, async route => {
      if (route.request().method() !== 'PUT') return route.continue();
      attempts++;
      if (attempts === 1) return route.fulfill({ status: 503, json: { error: 'Offline' } });
      if (attempts !== 3) return route.continue();
      const response = await route.fetch();
      const body = await response.json();
      return route.fulfill({ response, json: { ...body, drawingRetention: { state: 'failed' } } });
    });
    await editLabel(editor, 'Eerst');
    await expect(status).toContainText('Opslaan op de dia is niet bevestigd');
    const retry = editor.locator('.xd-save-retry');
    await retry.click();
    await expect(status).toContainText('Opgeslagen op deze dia');
    await editLabel(editor, 'Daarna');
    await expect(status).toContainText('De dia is opgeslagen');
    const revision = (await read()).revision;
    await page.screenshot({ path: info.outputPath('retry-library.png'), animations: 'disabled' });
    await retry.click();
    await expect(status).toContainText('Opgeslagen op deze dia');
    expect((await read()).revision).toBe(revision);
    await expect(page.locator('#el-notice-drawings[data-tone=warning]')).toBeHidden();
    expect(attempts).toBe(3);
    expect(await copies()).toHaveLength(1);
    await request.put(url, { headers, data: { ...drawing, title: 'Gewijzigd door collega' } });
    await update.click();
    await page.locator('.xd-confirm').getByRole('button', { name: 'Origineel bijwerken' }).click();
    await expect(status).toContainText('Het origineel is gewijzigd');
    expect((await original()).title).toBe('Gewijzigd door collega');
    expect((await copies())[0].svgMarkup).toContain('Daarna');
  });

test('library edits survive slow saves, keep the outline aligned on resize, and recover from failure',
  async ({ academyPage: page, academyOrigin, request }, info) => {
    const { drawing, title, url, original } = await fixture(request, academyOrigin);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(academyOrigin + '/tekeningen');
    await page.locator('#xd-search').fill(title);
    await page.locator('.xd-card[data-drawing-id="' + drawing.id + '"] .xd-card-open').click();
    const editor = page.getByRole('dialog', { name: 'Tekening bewerken' });
    const status = editor.locator('.xd-save-status');
    let count = 0;
    let release;
    const wait = new Promise(resolve => { release = resolve; });
    await page.route(url, async route => {
      if (route.request().method() !== 'PUT') return route.continue();
      count++;
      if (count === 1) await wait;
      if (count === 3) return route.fulfill({ status: 503, json: { error: 'Offline' } });
      return route.continue();
    });
    await editLabel(editor, 'Tijdelijk');
    await expect.poll(() => count).toBe(1);
    await editLabel(editor, 'Naar buiten');
    release();
    await expect(status).toContainText('Opgeslagen in de bibliotheek');
    expect((await original()).svgMarkup).toContain('Naar buiten');
    await editor.locator('.xd-picked').getByLabel('Grootte (px)').fill('33');
    await editor.locator('.xd-picked').getByLabel('Grootte (px)').press('Tab');
    await checkAlignment(editor);
    await expect(status).toContainText('Opslaan in de bibliotheek is niet gelukt');
    await editor.locator('.xd-save-retry').click();
    await expect(status).toContainText('Opgeslagen in de bibliotheek');
    expect((await original()).svgMarkup).toContain('font-size="33"');
    await page.setViewportSize({ width: 375, height: 760 });
    await checkAlignment(editor);
    await editor.locator('.xd-autosave').scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('phone-autosave.png'), animations: 'disabled' });
    await editor.getByLabel('Titel').fill('Naar buiten');
    await editor.locator('.el-dialog-header button').click();
    await expect(editor).toBeHidden();
    expect((await original()).title).toBe('Naar buiten');
  });
