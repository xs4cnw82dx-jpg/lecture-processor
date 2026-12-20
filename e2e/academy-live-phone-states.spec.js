const fs = require('fs');
const path = require('path');
const { test, expect } = require('./helpers/academy-service');

const AUTH = { Authorization: 'Bearer academy-preview-token' };
const PICTURE = fs.readFileSync(path.join(__dirname, '..', 'static/images/xped/gesprek-aan-tafel-met-flipover-600.webp'));
// The question the phone asks the server for the state of the session, not an answer or a picture.
const askingForState = url => /^\/api\/elearning\/public\/live\/[A-Za-z0-9]+$/.test(url.pathname);
const blockIn = (course, id) => course.modules.flatMap(module => module.steps).flatMap(step => step.blocks).find(block => block.id === id);

// Every text of the course in German as well, so a German phone shows the German course.
function inGerman(node, words) {
  if (Array.isArray(node)) return node.forEach(item => inGerman(item, words));
  if (!node || typeof node !== 'object') return;
  const keys = Object.keys(node);
  if (keys.includes('nl') && keys.every(key => ['nl', 'de', 'en', '_review'].includes(key))) {
    delete node._review;
    if (node.nl && !node.de) node.de = words[node.nl] || (node.nl.startsWith('<') ? node.nl : 'DE ' + node.nl);
    return;
  }
  Object.values(node).forEach(item => inGerman(item, words));
}

// The WIJ-teams starter as a running session; the wide drawing has no version for phones.
async function liveCourse(request, origin, change) {
  const { expedition: starter } = await (await request.get(origin + '/api/academy/starters/wij-teams-live', { headers: AUTH })).json();
  blockIn(starter, 'blk_4_2').data.svgMarkupMobile = '';
  if (change) change(starter);
  const created = await request.post(origin + '/api/elearning/expeditions', { headers: AUTH, data: starter });
  expect(created.ok(), await created.text()).toBe(true);
  const { expedition } = await created.json();
  const started = await (await request.post(origin + '/api/elearning/expeditions/' + expedition.id + '/live-sessions', { headers: AUTH, data: {} })).json();
  const patch = async data => {
    const response = await request.patch(origin + '/api/elearning/live-sessions/' + started.session.code, { headers: AUTH, data });
    expect(response.ok()).toBe(true);
    return response.json();
  };
  return { id: expedition.id, code: started.session.code, patch, index: id => started.slides.findIndex(slide => slide.blocks.some(block => block.id === id)) + 1 };
}

// A phone set to Dutch, or to German: the live pages speak the phone's own language.
async function phone(browser, { language = 'nl', ...options } = {}) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 664 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2, locale: language === 'de' ? 'de-DE' : 'nl-NL', ...options,
  });
  return { context, page: await context.newPage() };
}

async function join(page, origin, code) {
  await page.goto(origin + '/doe-mee/' + code);
  await page.locator('.xl-welcome-card .xl-cta-btn').tap();
}

test('pictures an author uploaded for a picture question show on the phone', async ({ academyOrigin, browser, browserName, request }) => {
  const live = await liveCourse(request, academyOrigin);
  const { context, page } = await phone(browser);
  // The preview keeps no uploads: the session names uploaded pictures for the question, and their address serves a known file.
  await page.route(url => askingForState(url), async route => {
    // Playwright's WebKit cannot pass on a 304 reply; there the question goes without the phone's ETag, so the
    // server sends the session itself. Chromium passes the phone's question on as it is.
    const { 'if-none-match': _etag, ...withoutEtag } = route.request().headers();
    const response = await route.fetch(browserName === 'webkit' ? { headers: withoutEtag } : {});
    const data = response.status() === 200 ? await response.json() : null;
    const question = data?.currentSlide?.blocks.find(block => block.id === 'blk_beeld');
    if (!question) return route.fulfill({ response });
    question.data.options.forEach((option, index) => { option.media = { kind: 'asset', assetId: 'ast_upload_' + index, staticPath: '' }; option.svgMarkup = ''; });
    return route.fulfill({ response, json: data });
  });
  const asked = [];
  let busy = 1;
  await page.route('**/api/elearning/public/live/*/assets/**', route => {
    const where = new URL(route.request().url()).pathname;
    asked.push(where);
    // The last picture is gone, as after the session or once its author removed it.
    if (where.endsWith('ast_upload_2')) return route.fulfill({ status: 404, contentType: 'application/json', body: '{}' });
    // Storage cannot give the second picture the first time; it is still there.
    if (where.endsWith('ast_upload_1') && route.request().method() === 'GET' && busy-- > 0) {
      return route.fulfill({ status: 503, headers: { 'Retry-After': '1' }, contentType: 'application/json', body: '{}' });
    }
    return route.fulfill({ status: 200, contentType: 'image/webp', body: route.request().method() === 'HEAD' ? '' : PICTURE });
  });
  try {
    await join(page, academyOrigin, live.code);
    await live.patch({ currentSlideIndex: live.index('blk_beeld') });
    const pictures = page.locator('[data-block-id="blk_beeld"] .xped-picture-art img');
    await expect(page.locator('[data-block-id="blk_beeld"] .xped-picture-card')).toHaveCount(3, { timeout: 8000 });
    // The second picture arrives once storage gives it; the third one is gone and leaves no broken image.
    await expect(pictures).toHaveCount(2, { timeout: 10000 });
    await expect.poll(() => pictures.evaluateAll(images => images.length === 2 && images.every(image => image.complete && image.naturalWidth > 0)), { timeout: 10000 }).toBe(true);
    // Asked, asked about without the picture, and asked again.
    expect(asked.filter(where => where.endsWith('ast_upload_1')).length).toBeGreaterThanOrEqual(3);
    expect([...new Set(asked)].sort()).toEqual([0, 1, 2].map(index => '/api/elearning/public/live/' + live.code + '/assets/ast_upload_' + index));
  } finally {
    // A question to the server that is still on its way when the test ends is left alone.
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await context.close();
  }
});

test('a phone that finds the session full says so before any question, sends nothing, and keeps asking', async ({ academyOrigin, browser, request }) => {
  const live = await liveCourse(request, academyOrigin);
  await live.patch({ currentSlideIndex: live.index('blk_9_1') });
  // Phones on the same network as the test's phone, until the network has no place left.
  let phones = 0;
  let full = '';
  while (!full && phones < 2000) {
    const replies = await Promise.all(Array.from({ length: 50 }, () => request.get(academyOrigin + '/api/elearning/public/live/' + live.code, {
      headers: { 'X-Xped-Participant': 'lrn_' + (++phones).toString(16).padStart(32, '0') },
    })));
    full = (await Promise.all(replies.map(reply => reply.json()))).map(data => data.full).find(Boolean) || '';
  }
  expect(full).toBe('network');
  const { context, page } = await phone(browser);
  // Whether a question was on the screen at any moment.
  await page.addInitScript(() => {
    window.questionShown = false;
    new MutationObserver(() => { window.questionShown ||= !!document.querySelector('.xl-question-card'); })
      .observe(document, { childList: true, subtree: true });
  });
  const answers = [];
  page.on('request', req => { if (req.method() === 'POST') answers.push(req.url()); });
  try {
    await join(page, academyOrigin, live.code);
    await expect(page.getByRole('heading', { name: 'Deze sessie is vol' })).toBeFocused();
    await expect(page.locator('.xl-wait-card')).toContainText('Probeer het via mobiele data. Komt er een plek vrij, dan doe je vanzelf mee.');
    await expect(page.locator('#xl-announce')).toHaveText('Deze sessie is vol');
    // The phone keeps asking, so it gets in once a place frees up.
    await page.waitForRequest(req => req.method() === 'GET' && askingForState(new URL(req.url())), { timeout: 15000 });
    await expect(page.getByRole('heading', { name: 'Deze sessie is vol' })).toBeVisible();
    expect(await page.evaluate(() => window.questionShown)).toBe(false);
    expect(answers).toEqual([]);
  } finally { await context.close(); }
});

test('a word given twice in other capitals takes no second place', async ({ academyOrigin, browser, request }) => {
  const live = await liveCourse(request, academyOrigin);
  const { context, page } = await phone(browser);
  const sent = [];
  page.on('request', req => { if (req.method() === 'POST' && req.url().endsWith('/answer')) sent.push(req.postDataJSON().value); });
  try {
    await join(page, academyOrigin, live.code);
    await live.patch({ currentSlideIndex: live.index('blk_1_1') });
    const card = page.locator('[data-block-id="blk_1_1"]');
    const field = card.locator('.xl-text-input');
    const line = card.locator('.xped-limit-meta');
    await field.fill('Pijn');
    await field.press('Enter');
    await expect(page.locator('#xl-status-text')).toHaveText('Verstuurd · je kunt nog wijzigen');
    await field.fill('  PIJN ');
    await field.press('Enter');
    await expect(line).toHaveText('Dit woord staat er al.');
    await expect(line).toHaveClass(/is-warn/);
    await expect(page.locator('#xl-announce')).toHaveText('Dit woord staat er al.');
    await expect(field).toHaveValue('  PIJN ');
    await expect(card.locator('.xl-word-chip')).toHaveCount(1);
    // Typing on puts the count back; another word goes as always.
    await field.fill('Pijnlijk');
    await expect(line).toHaveText('1 van 3 woorden');
    await field.press('Enter');
    await expect(card.locator('.xl-word-chip')).toHaveCount(2);
    await expect.poll(() => sent).toEqual([['Pijn'], ['Pijn', 'Pijnlijk']]);
  } finally { await context.close(); }
});

test('a table on the phone has its own title, and long German column names stay apart within the card', async ({ academyOrigin, browser, request }) => {
  const names = ['Belastbarkeit', 'Nervensystem', 'Arbeitsalltag', 'Bewegungsangst', 'Rückenschmerzen'];
  const title = 'Gesehen auf einem Scan bei Menschen ohne Rückenschmerzen';
  const live = await liveCourse(request, academyOrigin, course => {
    const table = blockIn(course, 'blk_6_tabel').data;
    table.columns = names.map((name, index) => ({ id: 'col_' + index, label: { nl: (20 + index * 15) + ' jaar', de: name, en: '' } }));
    table.rows.forEach(row => { row.values = ['37%', '68%', '80%', '88%', '96%']; });
    course.enabledLanguages = ['nl', 'de'];
    inGerman(course, { [table.title.nl]: title });
  });
  const { context, page } = await phone(browser, { language: 'de', viewport: { width: 360, height: 640 } });
  try {
    await join(page, academyOrigin, live.code);
    await live.patch({ currentSlideIndex: live.index('blk_6_tabel') });
    const card = page.locator('.xl-info-card');
    await expect(card.getByRole('heading', { level: 2 })).toHaveText(title, { timeout: 8000 });
    await expect(card.locator('.xl-table-row').first().locator('span')).toHaveText(names.map(name => new RegExp('^' + name)));
    const problems = await card.evaluate(node => {
      const edge = node.getBoundingClientRect();
      const cells = [...node.querySelectorAll('.xl-table-row span')];
      const boxes = cells.map(cell => cell.getBoundingClientRect());
      const name = index => cells[index].firstChild.textContent;
      return {
        outside: boxes.map((box, index) => (box.left < edge.left || box.right > edge.right ? name(index) : '')).filter(Boolean),
        cut: cells.filter(cell => cell.scrollWidth > cell.clientWidth + 1).map(cell => cell.firstChild.textContent),
        overlapping: boxes.flatMap((box, index) => boxes.slice(index + 1).map((other, step) => (
          box.left < other.right - 1 && other.left < box.right - 1 && box.top < other.bottom - 1 && other.top < box.bottom - 1 ? name(index) + '/' + name(index + step + 1) : ''
        ))).filter(Boolean),
      };
    });
    expect(problems).toEqual({ outside: [], cut: [], overlapping: [] });
  } finally { await context.close(); }
});

test('the phone chosen for the balance is told so by its screen reader, the others that someone was chosen', async ({ academyPage: presenter, academyOrigin, browser, request }) => {
  const live = await liveCourse(request, academyOrigin);
  const chosen = await phone(browser);
  const other = await phone(browser);
  try {
    await presenter.setViewportSize({ width: 1440, height: 900 });
    await presenter.goto(academyOrigin + '/expedities/' + live.id + '/presenteren');
    await expect(presenter.locator('.xp-qr-code-big')).toBeVisible();
    await join(chosen.page, academyOrigin, live.code);
    await join(other.page, academyOrigin, live.code);
    await live.patch({ currentSlideIndex: live.index('blk_11_1') });
    // The presenter's choice falls on the phone that filled in the balance.
    await chosen.page.locator('.xb-panel.is-active .xb-tile:not(.is-add)').first().click({ timeout: 8000 });
    await chosen.page.locator('.xb-sheet.is-open .xb-score').nth(3).click();
    await expect(chosen.page.locator('#xl-status-text')).toHaveText('Verstuurd · je kunt nog wijzigen');
    await expect(presenter.locator('#xp-btn-spotlight')).toBeEnabled({ timeout: 8000 });
    await presenter.locator('#xp-btn-spotlight').click();
    await expect(chosen.page.locator('.xl-spotlight-host-banner')).toBeVisible({ timeout: 8000 });
    await expect(chosen.page.locator('#xl-announce')).toHaveText('Jij bent nu gekozen! De groep kijkt mee op het scherm.');
    await expect(other.page.locator('#xl-announce')).toHaveText('Iemand uit de groep is nu gekozen', { timeout: 8000 });
  } finally {
    await chosen.context.close();
    await other.context.close();
  }
});

test('a wide drawing on an upright phone says that it slides sideways, and turned sideways the phone shows it whole', async ({ academyOrigin, browser, request }) => {
  const live = await liveCourse(request, academyOrigin);
  const { context, page } = await phone(browser);
  try {
    await join(page, academyOrigin, live.code);
    await live.patch({ currentSlideIndex: live.index('blk_4_2') });
    await page.getByRole('button', { name: 'Bekijk de tekening' }).tap();
    const viewer = page.locator('#xl-viewer');
    const body = page.locator('#xl-viewer-body');
    const hint = page.locator('#xl-viewer-hint');
    await expect(hint).toHaveText('Veeg opzij of draai je telefoon om de hele tekening te zien.');
    await expect(viewer).toHaveAccessibleDescription('Veeg opzij of draai je telefoon om de hele tekening te zien.');
    // More of the drawing is on the right; once slid to the end, it is on the left.
    await expect(body).toHaveAttribute('data-more', 'end');
    await body.evaluate(node => { node.scrollLeft = node.scrollWidth; });
    await expect(body).toHaveAttribute('data-more', 'start');
    await page.setViewportSize({ width: 664, height: 390 });
    await expect(hint).toBeHidden();
    await expect(body).toHaveAttribute('data-more', '');
    await expect(viewer).not.toHaveAttribute('aria-describedby');
    const overflow = () => body.evaluate(node => node.scrollWidth - node.clientWidth);
    await expect.poll(overflow).toBeLessThanOrEqual(1);
    // Turning back must restore the readable width. Turn again while scrolled to the right.
    await page.setViewportSize({ width: 390, height: 664 });
    await expect(hint).toBeVisible();
    await expect.poll(overflow).toBeGreaterThan(1);
    await body.evaluate(node => { node.scrollLeft = node.scrollWidth; });
    await expect(body).toHaveAttribute('data-more', 'start');
    await page.setViewportSize({ width: 664, height: 390 });
    await expect.poll(overflow).toBeLessThanOrEqual(1);
    await expect(hint).toBeHidden();
    await page.getByRole('button', { name: 'Sluiten' }).tap();
    await expect(viewer).toBeHidden();
  } finally { await context.close(); }
});

test('held sideways, the header, the answers line and the drawing stay clear of the camera', async ({ academyOrigin, browser, browserName, request }) => {
  test.skip(browserName !== 'chromium', 'Only Chromium can stand in for the safe area of a phone.');
  const live = await liveCourse(request, academyOrigin);
  const { context, page } = await phone(browser, { viewport: { width: 844, height: 390 } });
  try {
    const devtools = await context.newCDPSession(page);
    const emulated = await devtools.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 0, left: 47, right: 47, bottom: 21 } }).then(() => true, () => false);
    test.skip(!emulated, 'This Chromium cannot stand in for the safe area of a phone.');
    const inside = async selector => {
      const box = await page.locator(selector).boundingBox();
      return box.x >= 47 && box.x + box.width <= 844 - 47;
    };
    await join(page, academyOrigin, live.code);
    await live.patch({ currentSlideIndex: live.index('blk_9_1') });
    await page.locator('[data-block-id="blk_9_1"] [role=radio]').first().tap({ timeout: 8000 });
    await expect(page.locator('#xl-status-text')).toHaveText('Verstuurd · je kunt nog wijzigen');
    for (const selector of ['.xl-live-logo', '#xl-code-badge', '#xl-main', '#xl-status-text']) expect(await inside(selector), selector).toBe(true);
    await live.patch({ currentSlideIndex: live.index('blk_4_2') });
    await page.getByRole('button', { name: 'Bekijk de tekening' }).tap({ timeout: 8000 });
    for (const selector of ['#xl-viewer-close', '.xl-viewer-image']) expect(await inside(selector), selector).toBe(true);
  } finally { await context.close(); }
});

test('the phone shows the course in the language the presenter presents in, and follows a switch', async ({ academyOrigin, browser, browserName, request }) => {
  const live = await liveCourse(request, academyOrigin, course => {
    course.enabledLanguages = ['nl', 'de'];
    inGerman(course, {});
  });
  // The presenter's screen stores the language on the session; the preview writes it there directly.
  const presentIn = async language => {
    const stored = await request.post(academyOrigin + '/api/preview/live-sessions/' + live.code + '/language', { data: { language } });
    expect(stored.ok()).toBe(true);
  };
  await live.patch({ currentSlideIndex: live.index('blk_9_1') });
  await presentIn('de');
  const { context, page } = await phone(browser);
  const sent = [];
  page.on('request', req => { if (req.method() === 'POST' && req.url().endsWith('/answer')) sent.push(req.postDataJSON().language); });
  // A question with the phone's ETag; Playwright's WebKit reports its 304 reply as 200 with the body the phone already has.
  const askedWithEtag = response => askingForState(new URL(response.url())) && !!response.request().headers()['if-none-match'];
  try {
    // A phone set to Dutch opens a session presented in German: the page is German too.
    await join(page, academyOrigin, live.code);
    await expect(page.locator('html')).toHaveAttribute('lang', 'de');
    const question = page.locator('[data-block-id="blk_9_1"]');
    await expect(question.getByRole('heading')).toHaveText(/^DE /, { timeout: 8000 });
    await question.getByRole('radio').first().click();
    await expect(page.locator('#xl-status-text')).toHaveText('Gesendet · Sie können noch ändern');
    expect(sent).toEqual(['de']);
    // While nothing changes the phone asks with its ETag and hears that nothing changed.
    const unchanged = await page.waitForResponse(askedWithEtag, { timeout: 15000 });
    if (browserName !== 'webkit') expect(unchanged.status()).toBe(304);
    // The presenter switches to Dutch: the next question to the server brings the session anew, in Dutch, with the answer kept.
    // In Chromium the first reply after the switch is the fresh one; in WebKit the 304 replies also look like 200s.
    const changed = page.waitForResponse(async response => askedWithEtag(response) && response.status() === 200
      && (browserName !== 'webkit' || (await response.json()).language === 'nl'), { timeout: 15000 });
    await presentIn('nl');
    expect((await (await changed).json()).language).toBe('nl');
    await expect(question.getByRole('heading')).not.toHaveText(/^DE /, { timeout: 8000 });
    await expect(question.getByRole('radio').first()).toHaveAttribute('aria-checked', 'true');
  } finally { await context.close(); }
});

test('a phone in dark mode shows the session dark, and one\'s own wrong choice stays readable once the right one is shown', async ({ academyOrigin, browser, request }) => {
  const contrast = locator => locator.evaluate(node => {
    const luminance = colour => {
      const [r, g, b] = colour.match(/[\d.]+/g).slice(0, 3).map(value => {
        const channel = Number(value) / 255;
        return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const ink = luminance(getComputedStyle(node).color);
    let box = node;
    while (getComputedStyle(box).backgroundColor === 'rgba(0, 0, 0, 0)') box = box.parentElement;
    const paper = luminance(getComputedStyle(box).backgroundColor);
    return (Math.max(ink, paper) + 0.05) / (Math.min(ink, paper) + 0.05);
  });
  for (const colorScheme of ['dark', 'light']) {
    const live = await liveCourse(request, academyOrigin);
    // Without the short colour change of a chosen card, so its colours are measured as they end.
    const { context, page } = await phone(browser, { colorScheme, reducedMotion: 'reduce' });
    try {
      await join(page, academyOrigin, live.code);
      await expect(page.locator('body')).toHaveAttribute('data-learner-appearance', colorScheme);
      await expect.poll(() => contrast(page.locator('.xl-wait-card h1')), { message: colorScheme }).toBeGreaterThanOrEqual(4.5);
      for (const [block, label] of [['blk_9_1', '.xped-option-label'], ['blk_check', '.xped-picture-detail']]) {
        await live.patch({ currentSlideIndex: live.index(block), revealCorrect: false, resultsVisible: false });
        const wrong = page.locator(`[data-block-id="${block}"] .xl-choice-btn`).first();
        await wrong.click({ timeout: 8000 });
        await expect(page.locator('#xl-status-text')).toHaveText('Verstuurd · je kunt nog wijzigen');
        await live.patch({ revealCorrect: true, resultsVisible: true });
        await expect(wrong).toHaveClass(/is-incorrect/, { timeout: 8000 });
        await expect.poll(() => contrast(wrong.locator(label)), { message: colorScheme + ' ' + block }).toBeGreaterThanOrEqual(4.5);
      }
      // The privacy page for participants follows the phone as well.
      await page.goto(academyOrigin + '/doe-mee/' + live.code + '/privacy');
      await expect(page.locator('body')).toHaveAttribute('data-learner-appearance', colorScheme);
      for (const text of ['main h1', 'main p', 'main .btn']) {
        await expect.poll(() => contrast(page.locator(text).first()), { message: colorScheme + ' privacy ' + text }).toBeGreaterThanOrEqual(4.5);
      }
    } finally { await context.close(); }
  }
});
