const { test, expect, signIn } = require('./helpers/academy-service');
const Model = require('../static/js/elearning-model');

const AUTH = { Authorization: 'Bearer academy-preview-token' };

async function sharedCourse(request, origin) {
  const draft = Model.createExpeditionPreset('blank', 'Ontwerpcontrole', 'nl');
  const { expedition } = await (await request.post(origin + '/api/elearning/expeditions', { headers: AUTH, data: draft })).json();
  const { share } = await (await request.post(origin + '/api/elearning/expeditions/' + expedition.id + '/sharing', {
    headers: AUTH, data: { action: 'update_public', enabled: true, collectResponses: false } })).json();
  return { id: expedition.id, token: share.token };
}

/* WCAG contrast of an element's text against the first opaque background behind it. */
const readability = (page, selector) => page.evaluate(selector => {
  const rgb = value => (value.match(/[\d.]+/g) || []).map(Number);
  const luminance = ([r, g, b]) => [r, g, b].map(c => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; })
    .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
  const ratio = (a, b) => { const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
  return [...document.querySelectorAll(selector)].map(node => {
    let host = node; let background = [0, 0, 0, 0];
    while (host && (background.length > 3 && background[3] === 0)) {
      background = rgb(getComputedStyle(host).backgroundColor);
      host = host.parentElement;
    }
    return { text: node.textContent.trim().slice(0, 40), contrast: Math.round(ratio(rgb(getComputedStyle(node).color), background) * 100) / 100 };
  });
}, selector);

const NOTICES = `<div id="design-sample">
  <div class="ac-notice" data-tone="info" role="status"><p class="ac-notice-text">Ter informatie</p></div>
  <div class="ac-notice" data-tone="success" role="status"><p class="ac-notice-text">Opgeslagen</p></div>
  <div class="ac-notice" data-tone="warning" role="status"><p class="ac-notice-text">Let op</p></div>
  <div class="ac-notice" data-tone="error" role="alert"><p class="ac-notice-text">Opslaan lukte niet</p></div>
  <p class="ac-notice ac-notice-inline" data-tone="error">Vul een naam in.</p>
  <p class="field-error" role="alert">Deze naam bestaat al.</p>
  <div class="ac-empty"><p class="ac-empty-title">Nog geen groepen</p><p class="ac-empty-text">Maak eerst een groep.</p></div>
</div>`;

for (const colorScheme of ['light', 'dark']) {
  test(`notices and empty states are finished components in the Studio and for learners (${colorScheme})`, async ({ academyPage: page, academyOrigin, request }) => {
    const course = await sharedCourse(request, academyOrigin);
    await page.emulateMedia({ colorScheme });
    for (const path of ['/privacy', '/start/' + course.token, '/start/bestaat-niet']) {
      await page.goto(academyOrigin + path);
      await page.evaluate(markup => (document.querySelector('main') || document.body).insertAdjacentHTML('afterbegin', markup), NOTICES);
      const looks = await page.evaluate(() => [...document.querySelectorAll('#design-sample :is(.ac-notice, .field-error)')].map(node => {
        const own = getComputedStyle(node); const icon = getComputedStyle(node, '::before');
        return { tone: node.dataset.tone || node.className, background: own.backgroundColor, icon: icon.webkitMaskImage || icon.maskImage, width: icon.width };
      }));
      for (const look of looks) {
        expect(look.background, path + ' ' + look.tone).not.toBe('rgba(0, 0, 0, 0)');
        expect(look.icon, path + ' ' + look.tone).toContain('data:image/svg+xml');
      }
      expect(new Set(looks.slice(0, 4).map(look => look.background)).size, path).toBe(4);
      for (const { text, contrast } of await readability(page, '#design-sample :is(.ac-notice, .field-error, .ac-empty-title, .ac-empty-text)')) {
        expect(contrast, path + ' ' + text).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
}

test('selected answers, balance buttons and save buttons stay readable in the learner dark mode', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await sharedCourse(request, academyOrigin);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto(academyOrigin + '/start/' + course.token);
  await expect(page.locator('body')).toHaveAttribute('data-learner-appearance', 'dark');
  await page.evaluate(() => document.querySelector('main').insertAdjacentHTML('afterbegin', `<div id="design-sample">
    <button class="xped-profile-option is-selected">Ja</button>
    <div class="xb-picker"><div class="xb-sheet is-open"><div class="xb-sheet-clip"><div class="xb-sheet-body"><div class="xb-sheet-actions">
      <button class="xped-btn xped-btn-primary xb-done">Toevoegen</button></div></div></div></div>
      <div class="xb-tabs"><button class="xb-tab" role="tab" aria-selected="true">Belasting</button></div></div>
    <div class="xs-actions"><button class="xped-btn xped-btn-secondary xs-save">Bewaar kaart</button></div>
    <button class="xped-option-btn is-selected">Gekozen</button>
  </div>`));
  const results = await readability(page, '#design-sample button');
  expect(results).toHaveLength(5);
  for (const { text, contrast } of results) expect(contrast, text).toBeGreaterThanOrEqual(4.5);
});

test('buttons show hover and disabled states, and a small button is smaller', async ({ academyPage: page, academyOrigin }) => {
  await page.goto(academyOrigin + '/privacy');
  await page.evaluate(() => document.querySelector('main').insertAdjacentHTML('afterbegin', `<div id="design-sample">
    <button class="btn" id="plain">Gewoon</button><button class="btn small" id="small">Klein</button>
    <button class="btn primary" id="primary">Primair</button><button class="btn primary" id="primary-off" disabled>Primair</button>
    <button class="btn danger" id="danger">Verwijderen</button><button class="btn danger" id="danger-off" disabled>Verwijderen</button>
    <button class="el-btn" id="editor">Editor</button><button class="el-btn el-btn-sm" id="editor-small">Klein</button><button class="el-btn" id="editor-off" disabled>Uit</button>
  </div>`));
  const look = id => page.locator('#' + id).evaluate(node => {
    const style = getComputedStyle(node);
    return { opacity: style.opacity, cursor: style.cursor, background: style.backgroundColor, height: node.getBoundingClientRect().height, font: style.fontSize };
  });
  for (const [on, off] of [['primary', 'primary-off'], ['danger', 'danger-off'], ['editor', 'editor-off']]) {
    const enabled = await look(on); const disabled = await look(off);
    expect(Number(disabled.opacity), off).toBeLessThan(Number(enabled.opacity));
    expect(disabled.cursor, off).toBe('not-allowed');
  }
  const rest = await look('plain');
  await page.locator('#plain').hover();
  await expect.poll(async () => (await look('plain')).background).not.toBe(rest.background);
  const [plain, small, editor, editorSmall] = await Promise.all(['plain', 'small', 'editor', 'editor-small'].map(look));
  expect(small.height).toBeLessThan(plain.height);
  // The editor's buttons follow the same recipe.
  expect([editor.height, editor.font]).toEqual([plain.height, plain.font]);
  expect([editorSmall.height, editorSmall.font]).toEqual([small.height, small.font]);
});

test('learner checkboxes and the scale slider use the Academy look, and the header focus ring is visible', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await sharedCourse(request, academyOrigin);
  await page.goto(academyOrigin + '/start/' + course.token);
  await page.evaluate(() => document.querySelector('main').insertAdjacentHTML('afterbegin', `<div id="design-sample">
    <label class="xs-keep"><input type="checkbox" checked> Bewaren</label>
    <input type="range" class="xped-range" min="1" max="10" value="5" aria-label="Schaal">
  </div>`));
  const looks = await page.locator('#design-sample input').evaluateAll(nodes => nodes.map(node => getComputedStyle(node).appearance));
  expect(looks).toEqual(['none', 'none']);
  // The header is light, so its focus ring is the course blue, not the yellow of a dark header.
  await page.locator('.el-player-header button').first().focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  const ring = await page.evaluate(() => {
    const rgb = value => (value.match(/[\d.]+/g) || []).map(Number);
    const luminance = ([r, g, b]) => [r, g, b].map(c => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; })
      .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
    const focused = document.activeElement;
    const [hi, lo] = [luminance(rgb(getComputedStyle(focused).outlineColor)), luminance(rgb(getComputedStyle(document.querySelector('.el-player-header')).backgroundColor))].sort((a, b) => b - a);
    return { inHeader: !!focused.closest('.el-player-header'), style: getComputedStyle(focused).outlineStyle, contrast: (hi + 0.05) / (lo + 0.05) };
  });
  expect(ring.inHeader).toBe(true);
  expect(ring.style).toBe('solid');
  expect(ring.contrast).toBeGreaterThanOrEqual(3);
});

test('a message stays at the edge of the screen while a dialog is open, clear of its buttons', async ({ academyPage: page, academyOrigin }) => {
  for (const [width, height] of [[1280, 771], [390, 844]]) {
    await page.setViewportSize({ width, height });
    await page.goto(academyOrigin + '/expedities');
    await expect(page.locator('#el-new-expedition-btn')).toBeVisible();
    await page.evaluate(() => window.Xped.ux.toast('Gearchiveerd. Je vindt de expeditie terug onder Archief.', { type: 'success', duration: 20000 }));
    await page.locator('#el-new-expedition-btn').click();
    const dialog = page.locator('#el-create-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('.ac-toast-stack .ac-toast')).toBeVisible();
    // One close control: the drawn cross, without a second icon inside the button.
    const close = dialog.locator('.el-dialog-header .el-icon-btn');
    expect(await close.evaluate(node => [...node.children].filter(child => getComputedStyle(child).display !== 'none').length)).toBe(0);
    expect(await close.evaluate(node => getComputedStyle(node, '::before').content)).not.toBe('none');
    await expect.poll(() => dialog.evaluate(node => getComputedStyle(node).transform)).toBe('none');
    const boxes = await page.evaluate(() => {
      const box = node => node.getBoundingClientRect().toJSON();
      return { toast: box(document.querySelector('.ac-toast-stack')), buttons: [...document.querySelectorAll('#el-create-dialog button')].filter(node => node.getClientRects().length).map(box) };
    });
    expect(boxes.toast.top, width + ' px').toBeGreaterThanOrEqual(0);
    expect(boxes.toast.bottom, width + ' px').toBeLessThanOrEqual(height);
    for (const button of boxes.buttons) {
      const apart = boxes.toast.right <= button.left || boxes.toast.left >= button.right || boxes.toast.bottom <= button.top || boxes.toast.top >= button.bottom;
      expect(apart, width + ' px ' + JSON.stringify(button)).toBe(true);
    }
    // The main action stays in view without scrolling the dialog.
    const confirm = await page.locator('#el-create-confirm').boundingBox();
    expect(confirm.y + confirm.height).toBeLessThanOrEqual(height);
    await page.keyboard.press('Escape');
  }
});

test('the dark course preview keeps its headings readable on a laptop and on a phone', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await sharedCourse(request, academyOrigin);
  await page.goto(academyOrigin + '/expedities/' + course.id + '/bewerken?modus=voorbeeld');
  await page.locator('[data-academy-preview-appearance="dark"]').first().click();
  const heading = page.locator('#el-preview-container h2, #el-preview-container h3').filter({ hasText: 'xPEDitieroute' }).first();
  await expect(heading).toBeVisible();
  for (const { text, contrast } of await readability(page, '#el-preview-container :is(h2, h3)')) {
    expect(contrast, 'Laptop: ' + text).toBeGreaterThanOrEqual(4.5);
  }
  // The phone shows the participant's own page as a phone set to dark does.
  await page.getByRole('radio', { name: 'Telefoon' }).click();
  const phone = page.frameLocator('.ac-phone-device iframe');
  await expect(phone.locator('h2, h3').filter({ hasText: 'xPEDitieroute' }).first()).toBeVisible();
  await expect(phone.locator('body')).toHaveAttribute('data-learner-appearance', 'dark');
  const frame = page.frames().find(item => item.url().includes('/telefoonvoorbeeld/'));
  // The page fades to its dark background, as it does on a phone.
  await expect.poll(async () => Math.min(...(await readability(frame, ':is(h2, h3)')).map(item => item.contrast))).toBeGreaterThanOrEqual(4.5);
});

test('on a touch screen every Studio control is at least 44 pixels high', async ({ browser, academyOrigin }) => {
  const { signIn } = require('./helpers/academy-service');
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
  const page = await context.newPage();
  await signIn(page, academyOrigin);
  await page.goto(academyOrigin + '/instellingen');
  await expect(page.locator('main .ac-choice button').first()).toBeVisible();
  const small = await page.evaluate(() => [...document.querySelectorAll('.ac-bar button, main .ac-choice button, main .btn')]
    .filter(node => node.getClientRects().length)
    .map(node => ({ name: node.textContent.trim() || node.getAttribute('aria-label'), height: Math.round(node.getBoundingClientRect().height) }))
    .filter(({ height }) => height < 44));
  expect(small).toEqual([]);
  await context.close();
});

/* Weights that an element asks for between Regular and Bold, which only Studio pages load. */
const inBetweenWeights = page => page.evaluate(() => [...document.querySelectorAll('body, body *')]
  .map(node => ({ node: node.tagName.toLowerCase() + (node.getAttribute('class') ? '.' + node.getAttribute('class').trim().split(/\s+/).join('.') : ''), weight: Number(getComputedStyle(node).fontWeight) }))
  .filter(({ weight }) => weight > 400 && weight < 700));

test('learner pages use only the self-hosted Regular and Bold, and the Studio keeps its medium weights', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await sharedCourse(request, academyOrigin);
  const external = [];
  page.on('request', item => { if (['font', 'stylesheet'].includes(item.resourceType()) && new URL(item.url()).origin !== academyOrigin) external.push(item.url()); });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(academyOrigin + '/start/' + course.token);
  await expect(page.locator('main')).toBeVisible();
  await page.evaluate(() => document.querySelector('main').insertAdjacentHTML('afterbegin', `<div id="design-sample">
    <button class="xped-option-btn">Antwoord</button><div class="xb-picker"><button class="xb-tile"><span class="xb-tile-name">Werkdruk</span></button>
      <button class="xb-tile is-add"><span class="xb-tile-name">+ Zelf toevoegen</span></button></div>
    <p class="xped-limit-meta">Nog 20 tekens</p>
  </div>`));
  expect(await inBetweenWeights(page)).toEqual([]);
  // A semibold answer button is Bold here; the medium product name beside the logo is Regular.
  const weight = selector => page.locator(selector).first().evaluate(node => getComputedStyle(node).fontWeight);
  expect([await weight('#design-sample .xped-option-btn'), await weight('.el-player-product')]).toEqual(['700', '400']);

  await page.goto(academyOrigin + '/doe-mee');
  await expect(page.locator('#xl-main')).not.toBeEmpty();
  await page.evaluate(() => document.querySelector('#xl-main').insertAdjacentHTML('afterbegin',
    '<div id="design-sample"><button class="xl-choice-btn">Ja</button><span class="xl-rank-text">Slapen</span><button class="btn">Verder</button></div>'));
  expect(await inBetweenWeights(page)).toEqual([]);
  expect(external).toEqual([]);

  // Studio pages also load General Sans 500 and 600, and use them.
  await page.goto(academyOrigin + '/privacy');
  await page.evaluate(() => document.querySelector('main').insertAdjacentHTML('afterbegin',
    '<div id="design-sample"><button class="btn">Gewoon</button><p class="ac-empty-title">Nog niets</p></div>'));
  const studio = await page.locator('#design-sample > *').evaluateAll(nodes => nodes.map(node => getComputedStyle(node).fontWeight));
  expect(studio).toEqual(['500', '600']);
});

/* How far the ink of the text lies from the middle of its pill, across and up, in CSS pixels. Only the straight
   middle of the pill is read: its round ends show what lies behind it. */
async function inkOffset(pill) {
  const image = (await pill.screenshot()).toString('base64');
  return pill.evaluate(async (node, encoded) => {
    const bytes = Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext('2d');
    context.drawImage(bitmap, 0, 0);
    const { data, width, height } = context.getImageData(0, 0, bitmap.width, bitmap.height);
    bitmap.close();
    const scale = width / node.getBoundingClientRect().width;
    const from = Math.ceil(height / 2);
    const to = width - Math.ceil(height / 2);
    const light = (x, y) => { const i = (y * width + x) * 4; return data[i] + data[i + 1] + data[i + 2]; };
    let low = Infinity, high = -Infinity;
    for (let y = 2; y < height - 2; y++) for (let x = from; x < to; x++) { low = Math.min(low, light(x, y)); high = Math.max(high, light(x, y)); }
    const ink = { top: height, bottom: -1, left: width, right: -1 };
    for (let y = 2; y < height - 2; y++) for (let x = from; x < to; x++) {
      if (light(x, y) < (low + high) / 2) continue;
      ink.top = Math.min(ink.top, y); ink.bottom = Math.max(ink.bottom, y);
      ink.left = Math.min(ink.left, x); ink.right = Math.max(ink.right, x);
    }
    return {
      across: Math.abs(ink.left - (width - 1 - ink.right)) / 2 / scale,
      up: Math.abs(ink.top - (height - 1 - ink.bottom)) / 2 / scale,
    };
  }, image);
}

test('the number of a scale stands in the middle of its pill, in the editor and for the learner', async ({ browser, academyOrigin, request }) => {
  const draft = Model.createExpeditionPreset('blank', 'Schaalcontrole', 'nl');
  const scale = Model.createBlock('scale');
  scale.data.question = { nl: 'Hoe zeker voel je je?', en: '', de: '' };
  // Up to eleven numbers are buttons to tap; a longer scale keeps the slider with its pill.
  scale.data.max = 20;
  draft.modules[0].steps[0].blocks = [scale];
  const { expedition } = await (await request.post(academyOrigin + '/api/elearning/expeditions', { headers: AUTH, data: draft })).json();
  const { share } = await (await request.post(academyOrigin + '/api/elearning/expeditions/' + expedition.id + '/sharing', {
    headers: AUTH, data: { action: 'update_public', enabled: true, collectResponses: false } })).json();
  // Twice the pixels, so half a pixel can be seen.
  const context = await browser.newContext({ deviceScaleFactor: 2, viewport: { width: 1280, height: 900 } });
  await signIn(context, academyOrigin);
  const page = await context.newPage();
  try {
    await page.goto(academyOrigin + '/expedities/' + expedition.id + '/bewerken');
    await page.locator('.el-step-row').first().click();
    const inEditor = page.locator('.xped-scale-value-pill').first();
    await expect(inEditor).toHaveText('10');
    const editor = await inkOffset(inEditor);
    expect(editor.up, 'editor').toBeLessThanOrEqual(1);
    expect(editor.across, 'editor').toBeLessThanOrEqual(1);

    await page.goto(academyOrigin + '/start/' + share.token);
    await page.getByRole('button', { name: 'Start de xPEDitie' }).click();
    await page.getByRole('button', { name: 'Kies midden (10)' }).click();
    const inPlayer = page.locator('.xped-scale-value-pill');
    await expect(inPlayer).toHaveText('10');
    const player = await inkOffset(inPlayer);
    expect(player.up, 'player').toBeLessThanOrEqual(1);
    expect(player.across, 'player').toBeLessThanOrEqual(1);
  } finally { await context.close(); }
});
