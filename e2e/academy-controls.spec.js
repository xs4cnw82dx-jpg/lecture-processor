const { test, expect } = require('@playwright/test');
const { startAcademyServer } = require('./helpers/academy-server');
const Model = require('../static/js/elearning-model');
let origin, server, course;

test.beforeAll(async () => {
  server = await startAcademyServer();
  origin = server.origin;
  const created = await fetch(origin + '/api/elearning/expeditions', { method: 'POST',
    headers: { Authorization: 'Bearer academy-preview-token', 'Content-Type': 'application/json' },
    body: JSON.stringify(Model.createExpeditionPreset('bps-skeleton', 'Kleine stappen vooruit', 'nl')) });
  expect(created.ok).toBe(true);
  course = (await created.json()).expedition;
});
test.afterAll(async () => {
  await server?.stop();
});
test.beforeEach(async ({ page }) => {
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.addInitScript(() => {
    let app;
    const user = { uid: 'studio-owner', email: 'studio@example.test', emailVerified: true, getIdToken: async () => 'academy-preview-token' };
    const auth = { currentUser: user, onAuthStateChanged(fn) { queueMicrotask(() => fn(user)); return () => {}; } };
    window.firebase = { app() { if (!app) throw new Error('Missing test app'); return app; }, initializeApp(options) { return app = { options }; }, auth: () => auth };
  });
});

test('course tabs stay on one scrolling row on a phone and show which edge hides more tabs', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto(origin + '/expedities/' + course.id);
  const tabs = page.locator('nav.xc-tabs');
  await expect(tabs).toHaveClass(/academy-tab-row/);
  const tops = await tabs.locator('a').evaluateAll(links => links.map(link => Math.round(link.getBoundingClientRect().top)));
  expect(new Set(tops).size).toBe(1);
  expect(await tabs.evaluate(row => row.scrollWidth > row.clientWidth)).toBe(true);
  await expect(tabs).toHaveClass(/academy-tabs-end/);
  await expect(tabs).not.toHaveClass(/academy-tabs-start/);
  await tabs.evaluate(row => { row.scrollLeft = row.scrollWidth; });
  await expect(tabs).toHaveClass(/academy-tabs-start/);
  await expect(tabs).not.toHaveClass(/academy-tabs-end/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('typing in an open action menu jumps to the matching item', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(origin + '/expedities');
  const row = page.locator('.el-exp-row').filter({ hasText: course.title });
  await row.locator('.el-dd-trigger').click();
  const menu = page.getByRole('menu');
  await expect(menu).toBeVisible();
  const items = await menu.getByRole('menuitem').allTextContents();
  const target = items.map(text => text.trim()).find((text, index) => index > 0 && text);
  await page.keyboard.press(target[0].toLocaleLowerCase('nl'));
  await expect(menu.getByRole('menuitem', { name: target, exact: true })).toBeFocused();
});

test('every keyboard stop on the overview shows the shared focus ring', async ({ page, browserName }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(origin + '/');
  await page.locator('main').waitFor();
  // On macOS WebKit, Option+Tab includes links and buttons in keyboard navigation.
  const next = browserName === 'webkit' && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab';
  const seen = [];
  for (let stop = 0; stop < 18; stop++) {
    await page.keyboard.press(next);
    const state = await page.evaluate(() => {
      const node = document.activeElement;
      if (!node || node === document.body) return null;
      const style = getComputedStyle(node);
      return { name: (node.getAttribute('aria-label') || node.textContent || node.tagName).trim().slice(0, 40),
        visible: (style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) >= 2) || style.boxShadow !== 'none' };
    });
    if (state) seen.push(state);
  }
  expect(seen.length).toBeGreaterThan(5);
  expect(seen.filter(stop => !stop.visible)).toEqual([]);
});

test('a long-running create action shows one announced busy state and returns to normal on failure', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  let release;
  const held = new Promise(resolve => { release = resolve; });
  await page.route(origin + '/api/elearning/expeditions', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    await held;
    return route.fulfill({ status: 503, json: { error: 'Tijdelijk niet beschikbaar.' } });
  });
  await page.goto(origin + '/expedities');
  await page.locator('#el-new-expedition-btn').click();
  await page.locator('#el-new-title').fill('Een rustige start');
  const confirm = page.locator('#el-create-confirm');
  // Layout width, unaffected by the dialog's opening scale animation.
  const width = await confirm.evaluate(button => button.offsetWidth);
  await confirm.click();
  await expect(confirm).toHaveAttribute('aria-busy', 'true');
  await expect(confirm).toBeDisabled();
  await expect(page.getByRole('status').filter({ hasText: /^Bezig: / })).toBeAttached();
  expect(await confirm.evaluate(button => button.offsetWidth)).toBe(width);
  release();
  await expect(confirm).not.toHaveAttribute('aria-busy', 'true');
  await expect(confirm).toBeEnabled();
});

// The down arrow turns up when the panel opens. Read its vertical direction in the rendered view.
function panelArrowDirection(summary) {
  return summary.locator('.app-disclosure-chevron').evaluate(arrow => {
    const transform = getComputedStyle(arrow).transform;
    return transform === 'none' ? 1 : new DOMMatrixReadOnly(transform).d;
  });
}

test('Academy disclosures animate normally and open immediately with reduced motion', async ({ page, request }) => {
  const created = await request.post(origin + '/api/elearning/expeditions', {
    headers: { Authorization: 'Bearer academy-preview-token' },
    data: { title: 'Begrippen', enabledLanguages: ['nl', 'de'], startPage: { title: { nl: 'Start' } } },
  });
  expect(created.status()).toBe(201);
  const { expedition } = await created.json();
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto(origin + '/expedities/' + expedition.id + '/bewerken?modus=vertalen&taal=de');
  const glossary = page.locator('#el-tr-glossary');
  const summary = glossary.locator('summary');
  const addTerm = glossary.getByRole('button', { name: 'Begrip toevoegen' });
  const arrowDirection = () => panelArrowDirection(summary);
  await expect(summary).toBeVisible();
  // Chromium animates the native details content. WebKit animates the element itself.
  async function toggle() {
    await glossary.evaluate(details => {
      details.firstFrame = new Promise(resolve => {
        details.addEventListener('click', () => requestAnimationFrame(() => {
          if (CSS.supports('interpolate-size', 'allow-keywords')) {
            const content = getComputedStyle(details, '::details-content');
            resolve(content.transitionProperty.includes('block-size') ? parseFloat(content.transitionDuration) * 1000 : 0);
          } else {
            const resize = details.getAnimations().find(animation => animation.effect.getKeyframes().some(frame => frame.height));
            resolve(resize?.effect.getTiming().duration || 0);
          }
        }), { once: true });
      });
    });
    await summary.press('Enter');
    return glossary.evaluate(details => details.firstFrame);
  }
  await summary.focus();
  const native = await page.evaluate(() => CSS.supports('interpolate-size', 'allow-keywords'));
  expect(await arrowDirection()).toBe(1);
  expect(await toggle()).toBe(native ? 180 : 240);
  await expect(addTerm).toBeVisible();
  await expect.poll(arrowDirection).toBeCloseTo(-1, 4);
  await expect(summary).toBeFocused();
  await glossary.evaluate(async details => { await Promise.all(details.getAnimations().map(a => a.finished)); });
  expect(await toggle()).toBe(180);
  if (!native) {
    // The fallback keeps the panel open during collapse. Its arrow should already be turning.
    const synced = await glossary.evaluate(details => !details.open ||
      details.querySelector('.app-disclosure-chevron').getAnimations().length > 0);
    expect(synced).toBe(true);
  }
  await expect(addTerm).toBeHidden();
  await expect.poll(arrowDirection).toBeCloseTo(1, 4);
  await expect(glossary).not.toHaveAttribute('open', '');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  expect(await toggle()).toBe(0);
  expect(await arrowDirection()).toBeCloseTo(-1, 4);
  await expect(addTerm).toBeVisible();
  expect(await toggle()).toBe(0);
  expect(await arrowDirection()).toBeCloseTo(1, 4);
  await expect(addTerm).toBeHidden();
  await expect(summary).toBeFocused();
  // The rounded panel clips its contents. A focused summary can still have an invisible outline.
  const ring = await summary.evaluate(label => {
    const panel = label.parentElement;
    const style = getComputedStyle(label);
    const width = parseFloat(style.outlineWidth);
    const outside = width + parseFloat(style.outlineOffset);
    const box = label.getBoundingClientRect();
    const bounds = panel.getBoundingClientRect();
    const space = Math.min(box.top - bounds.top, bounds.bottom - box.bottom,
      box.left - bounds.left, bounds.right - box.right);
    return { visible: label.matches(':focus-visible'), width, fits: outside <= space };
  });
  expect(ring.visible).toBe(true);
  expect(ring.width).toBeGreaterThanOrEqual(2);
  expect(ring.fits).toBe(true);
});

test('changing reduced motion mid-animation keeps the trash arrow in sync when filtering', async ({ page, request }) => {
  const headers = { Authorization: 'Bearer academy-preview-token' };
  const created = await request.post(origin + '/api/elearning/expeditions', { headers, data: { title: 'Oud werk' } });
  expect(created.status()).toBe(201);
  const { expedition } = await created.json();
  expect((await request.post(origin + '/api/academy/courses/' + expedition.id + '/trash', { headers, data: {} })).ok()).toBe(true);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto(origin + '/expedities');
  const panel = page.locator('#ac-trash');
  const summary = panel.locator('summary');
  await summary.press('Enter');
  // Hold WebKit's opening animation while changing the preference, even on a busy runner.
  await panel.evaluate(details => details.getAnimations()
    .filter(a => a.effect.getKeyframes().some(frame => frame.height)).forEach(a => a.pause()));
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.keyboard.press('Space');
  await expect(panel).not.toHaveAttribute('open', '');
  for (const name of ['Prullenbak', 'Actieve expedities']) {
    await page.locator('#ac-library-archived-button').click();
    await page.locator('#ac-library-archived-menu').getByRole('option', { name, exact: true }).click();
  }
  await expect(panel.getByRole('button', { name: 'Terugzetten · Oud werk' })).toBeVisible();
  await expect(summary.locator('.app-disclosure-chevron')).toBeVisible();
  expect(await panelArrowDirection(summary)).toBeCloseTo(-1, 4);
});

test('an editor value picker opens as a listbox on the chosen value and jumps by typing', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(origin + '/expedities/' + course.id + '/bewerken');
  await page.locator('#el-inspector').getByRole('tab', { name: 'Talen', exact: true }).click();
  const trigger = page.getByRole('button', { name: 'Standaardtaal bij ontbrekende vertaling' });
  await expect(trigger).toHaveAttribute('aria-haspopup', 'listbox');
  await expect(trigger).toBeVisible();
  await trigger.click();
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  const list = page.getByRole('listbox');
  await expect(list).toBeVisible();
  const chosen = list.getByRole('option', { selected: true });
  await expect(chosen).toHaveCount(1);
  await expect(chosen).toBeFocused();
  const chosenLabel = (await chosen.textContent()).trim();
  const labels = (await list.getByRole('option').allTextContents()).map(text => text.trim());
  const initial = label => label[0].toLocaleLowerCase('nl');
  const target = labels.find(label => label && initial(label) !== initial(chosenLabel));
  await page.keyboard.press(initial(target));
  await expect(list.getByRole('option', { name: target, exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(list).toBeHidden();
  await expect(trigger).toBeFocused();
  await expect(trigger).toContainText(chosenLabel);
});

test('preview switches are single-choice groups that follow the arrow keys', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(origin + '/expedities/' + course.id + '/bewerken');
  await page.locator('[data-mode=preview]').click();
  const width = page.locator('.el-vp-width-switch');
  await expect(width).toHaveAttribute('role', 'radiogroup');
  // An e-learning course is seen on a laptop or a phone; the arrow keys go round those two.
  await expect(width.getByRole('radio')).toHaveCount(2);
  const [laptop, phone] = [width.getByRole('radio').nth(0), width.getByRole('radio').nth(1)];
  await expect(laptop).toHaveAttribute('aria-checked', 'true');
  await expect(phone).toHaveAttribute('tabindex', '-1');
  await laptop.focus();
  await page.keyboard.press('ArrowRight');
  await expect(phone).toHaveAttribute('aria-checked', 'true');
  await expect(phone).toBeFocused();
  await expect(laptop).toHaveAttribute('aria-checked', 'false');
  await expect(page.locator('.ac-phone-device iframe')).toHaveAttribute('width', '390');
  await page.keyboard.press('ArrowRight');
  await expect(laptop).toHaveAttribute('aria-checked', 'true');
  await expect(laptop).toBeFocused();
  const look = page.locator('.el-vp-switch').filter({ has: page.locator('[data-academy-preview-appearance]') });
  const dark = look.getByRole('radio').last();
  await look.getByRole('radio', { checked: true }).focus();
  await page.keyboard.press('End');
  await expect(dark).toHaveAttribute('aria-checked', 'true');
  await expect(page.locator('#el-preview-container')).toHaveAttribute('data-learner-appearance', 'dark');
});

async function expectPaintedThumb(group) {
  const active = group.getByRole('radio', { checked: true });
  const thumb = group.locator('.academy-segment-thumb');
  await expect(active).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  const image = (await thumb.screenshot()).toString('base64');
  const [sample, surface, track] = await thumb.evaluate(async (el, encoded) => {
    const bytes = Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext('2d');
    context.drawImage(bitmap, 0, 0);
    const pixel = context.getImageData(Math.floor(bitmap.width / 2), 4, 1, 1).data;
    bitmap.close();
    return [`rgb(${pixel[0]}, ${pixel[1]}, ${pixel[2]})`, getComputedStyle(el).backgroundColor, getComputedStyle(el.parentElement).backgroundColor];
  }, image);
  expect(sample).toBe(surface);
  expect(sample).not.toBe(track);
}

test('the selection thumb slides to the actual width of the next label and respects reduced motion', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto(origin + '/expedities/' + course.id + '/bewerken');
  await page.getByRole('tab', { name: 'Voorbeeld' }).click();
  const group = page.locator('.el-vp-width-switch');
  const thumb = group.locator('.academy-segment-thumb');
  const radios = group.getByRole('radio');
  const selected = group.getByRole('radio', { checked: true });
  const alignmentError = async () => {
    const [slider, label] = await Promise.all([thumb.boundingBox(), selected.boundingBox()]);
    if (!slider || !label) return Infinity;
    return Math.max(...['x', 'y', 'width', 'height'].map(key => Math.abs(slider[key] - label[key])));
  };
  await expect.poll(alignmentError).toBeLessThan(1.1);
  expect(Math.abs((await radios.first().boundingBox()).width - (await radios.last().boundingBox()).width)).toBeGreaterThan(5);
  await thumb.evaluate(el => el.addEventListener('transitionrun', event => {
    if (event.propertyName === 'transform') el.dataset.observedDuration = el.getAnimations()
      .find(animation => animation.transitionProperty === 'transform')?.effect.getTiming().duration;
  }));
  await radios.first().press('End');
  await expect(radios.last()).toBeChecked();
  await expect(thumb).toHaveAttribute('data-observed-duration', '150');
  await expect.poll(alignmentError).toBeLessThan(1.1);
  await expectPaintedThumb(group);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await radios.last().press('Home');
  await expect(radios.first()).toBeChecked();
  expect(await thumb.evaluate(el => getComputedStyle(el).transitionProperty)).toBe('none');
  expect(await thumb.evaluate(el => el.getAnimations().length)).toBe(0);
  await expect.poll(alignmentError).toBeLessThan(1.1);
});

test('the learner text-size switch visibly paints its selected thumb', async ({ page }) => {
  const sharing = await page.request.post(origin + '/api/elearning/expeditions/' + course.id + '/sharing', {
    headers: { Authorization: 'Bearer academy-preview-token' }, data: { action: 'update_public', enabled: true }
  });
  expect(sharing.ok()).toBe(true);
  const token = (await sharing.json()).share.token;
  await page.goto(origin + '/start/' + token);
  await page.getByRole('button', { name: 'Leescomfort' }).click();
  const size = page.locator('.el-text-scale-group');
  await size.getByRole('radio', { checked: true }).press('End');
  await expect(size.getByRole('radio').last()).toBeChecked();
  await expectPaintedThumb(size);
});
