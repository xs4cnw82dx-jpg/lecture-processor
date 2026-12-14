// The learner's screens on a phone: fills that stay readable in light and dark, full-size targets,
// words that stay whole, and a page for a link that no longer opens in the learner's own colours.
const { test, expect } = require('./helpers/academy-service');
const Model = require('../static/js/elearning-model');

const AUTH = { Authorization: 'Bearer academy-preview-token' };
const text = (nl, de = '') => ({ nl, de, en: '' });

function block(type, data, settings) {
  const made = Model.createBlock(type);
  Object.assign(made.data, data);
  Object.assign(made.settings, settings || {});
  return made;
}
const words = (nl, de) => block('richtext', { body: text('<p>' + nl + '</p>', de ? '<p>' + de + '</p>' : '') });

// Fill incidental labels too so the course is available in both languages.
function bilingual(draft) {
  draft.enabledLanguages = ['nl', 'de'];
  draft.startPage.ctaLabel = text('Start de xPEDitie', 'xPEDition starten');
  function fill(node) {
    if (!node || typeof node !== 'object') return;
    if (node.nl && typeof node.nl === 'string' && 'de' in node && !node.de) node.de = node.nl;
    else Object.values(node).forEach(fill);
  }
  fill(draft);
}

// A course shared with learners: one station per entry, each with its steps of blocks.
async function shareCourse(request, origin, stations, change, collectResponses = false) {
  const draft = Model.createExpeditionPreset('blank', 'Op je telefoon', 'nl');
  draft.modules = stations.map((station, index) => {
    const module = Model.createModule('blank', index);
    module.title = station.title || module.title;
    module.estimatedMinutes = station.minutes || 5;
    module.steps = (station.steps || [[words('Tekst')]]).map((blocks, at) => Object.assign(Model.createStep('Stap ' + (at + 1)), { blocks, status: 'draft' }));
    return module;
  });
  if (change) change(draft);
  const created = await request.post(origin + '/api/elearning/expeditions', { headers: AUTH, data: draft });
  expect(created.ok(), await created.text()).toBe(true);
  const { expedition } = await created.json();
  const shared = await request.post(origin + '/api/elearning/expeditions/' + expedition.id + '/sharing', {
    headers: AUTH, data: { action: 'update_public', enabled: true, collectResponses } });
  expect(shared.ok()).toBe(true);
  return { id: expedition.id, token: (await shared.json()).share.token };
}

async function phone(browser, { width = 390, height = 844, scheme = 'light', language = 'nl', origin } = {}) {
  const context = await browser.newContext({
    viewport: { width, height }, hasTouch: true, isMobile: true, colorScheme: scheme, reducedMotion: 'reduce',
    locale: language === 'de' ? 'de-DE' : 'nl-NL',
  });
  if (origin) await context.addCookies([{ name: 'xped-language', value: language, url: origin }]);
  return { context, page: await context.newPage() };
}

async function startCourse(page, origin, course, start = 'Start de xPEDitie') {
  await page.goto(origin + '/start/' + course.token);
  await page.getByRole('button', { name: start }).click();
}

// WCAG contrast of a text against the first solid background behind it.
const contrast = locator => locator.evaluate(node => {
  const rgba = value => { const parts = (value.match(/[\d.]+/g) || []).map(Number); return parts.length === 3 ? parts.concat(1) : parts; };
  let host = node;
  let back = rgba(getComputedStyle(host).backgroundColor);
  while (back[3] === 0 && host.parentElement) { host = host.parentElement; back = rgba(getComputedStyle(host).backgroundColor); }
  const luminance = colour => colour.slice(0, 3).map(c => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; })
    .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
  const [high, low] = [luminance(rgba(getComputedStyle(node).color)), luminance(back)].sort((a, b) => b - a);
  return (high + 0.05) / (low + 0.05);
});
const height = locator => locator.evaluate(node => node.getBoundingClientRect().height);
// The lines the end of a text, from its last "(", is laid out on.
const linesOfEnd = locator => locator.evaluate(node => {
  const textNode = [...node.childNodes].find(child => child.nodeType === 3 && child.textContent.includes('('));
  const range = document.createRange();
  range.setStart(textNode, textNode.textContent.lastIndexOf('('));
  range.setEnd(textNode, textNode.textContent.length);
  return new Set([...range.getClientRects()].filter(rect => rect.width > 0).map(rect => Math.round(rect.top))).size;
});

test('a finished station keeps its route on one line, its time together and its ways back full size', async ({ academyOrigin, browser, request }) => {
  const stations = Array.from({ length: 6 }, (_, index) => ({ title: text(index === 1 ? 'Jouw werk- en herstelplan' : 'Station ' + (index + 1)), minutes: 4 }));
  const course = await shareCourse(request, academyOrigin, stations);
  const { context, page } = await phone(browser, { width: 375, height: 667 });
  try {
    await startCourse(page, academyOrigin, course);
    // Starting over from the route clears answers, so it has a full-size target.
    await page.getByRole('button', { name: 'Route' }).click();
    const startOver = page.getByRole('dialog').getByRole('button', { name: 'Opnieuw beginnen' });
    await expect(startOver).toBeVisible();
    expect(await height(startOver)).toBeGreaterThanOrEqual(44);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toBeHidden();

    await page.getByRole('button', { name: 'Volgende' }).click();
    await expect(page.getByRole('heading', { name: 'Station afgerond!' })).toBeVisible();
    const tops = await page.locator('.el-ms-dot').evaluateAll(dots => dots.map(dot => Math.round(dot.getBoundingClientRect().top)));
    expect(tops).toHaveLength(6);
    expect(new Set(tops).size).toBe(1);
    // "(~4 min)" stays together at the end of the next station's line.
    const next = page.getByText(/^Volgende: Jouw werk- en herstelplan \(~4\smin\)$/);
    await expect(next).toBeVisible();
    expect(await linesOfEnd(next)).toBe(1);
    const pause = page.getByRole('button', { name: 'Even pauzeren · terug naar route' });
    expect(await height(pause)).toBeGreaterThanOrEqual(44);
    await pause.click();
    await expect(page.getByRole('button', { name: 'Verder met je xPEDitie' })).toBeVisible();
  } finally { await context.close(); }
});

test('a learner can dismiss a restart or start fresh from the German route on a small phone', async ({ academyOrigin, browser, request }) => {
  const reflection = block('reflection', { prompt: text('Wat helpt?', 'Was hilft?') });
  const course = await shareCourse(request, academyOrigin, [{ steps: [[reflection]] }], bilingual);
  const { context, page } = await phone(browser, { width: 360, height: 800, scheme: 'dark', language: 'de', origin: academyOrigin });
  try {
    await startCourse(page, academyOrigin, course, 'xPEDition starten');
    const answer = page.getByRole('textbox', { name: 'Was hilft?' });
    await answer.fill('Lesen');
    await page.locator('#el-player-home-btn').tap();
    const route = page.getByRole('button', { name: 'Route', exact: true });
    const restart = page.getByRole('dialog', { name: /route/i }).getByRole('button', { name: 'Neu starten', exact: true });
    const dialog = page.getByRole('dialog', { name: 'Neu starten?' });
    await route.tap();
    const firstTap = await restart.boundingBox();
    await restart.tap();
    await expect(dialog).toHaveAccessibleDescription(/Antworten.*Fortschritt.*diesem Gerät/);
    await expect(dialog).not.toHaveAccessibleDescription(/teilen/);
    const cancel = dialog.getByRole('button', { name: 'Abbrechen' });
    const confirm = dialog.getByRole('button', { name: 'Neu starten' });
    await expect(cancel).toBeFocused();
    // A second tap in the same place must never confirm the restart.
    const target = await confirm.boundingBox();
    expect(target.y + target.height).toBeLessThanOrEqual(firstTap.y);
    for (const button of [cancel, confirm]) {
      await expect(button).toBeInViewport({ ratio: 1 });
      expect(await height(button)).toBeGreaterThanOrEqual(44);
      expect(await contrast(button)).toBeGreaterThanOrEqual(4.5);
    }
    await page.keyboard.press('Escape');
    await expect(restart).toBeFocused();
    await page.keyboard.press('Escape');
    await page.reload();
    await page.locator('.xped-hero-cta-row button').tap();
    await expect(answer).toHaveValue('Lesen');
    await route.tap();
    await restart.tap();
    // Holding Enter while confirming must not open another prompt during the route's exit.
    await confirm.focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(route).toBeHidden();
    await page.reload();
    await page.getByRole('button', { name: 'xPEDition starten' }).tap();
    await expect(answer).toHaveValue('');
  } finally { await context.close(); }
});

test('a double tap on restart keeps a private draft on a short screen with large text', async ({ academyOrigin, browser, request }) => {
  const reflection = block('reflection', { prompt: text('Kleur', 'Farbe') });
  const course = await shareCourse(request, academyOrigin, [{ steps: [[reflection]] }], bilingual, true);
  const { context, page } = await phone(browser, { width: 320, height: 430, language: 'de', origin: academyOrigin });
  try {
    await startCourse(page, academyOrigin, course, 'xPEDition starten');
    await page.locator('.el-consent-card input[value=private]').check();
    await page.locator('.el-consent-card [type=submit]').tap();
    const answer = page.getByRole('textbox', { name: 'Farbe' });
    await answer.fill('Violet');
    await page.locator('#el-comfort-trigger').tap();
    await page.locator('[data-scale=lg]').tap();
    await page.locator('#el-theme-contrast-btn').tap();
    const route = page.getByRole('button', { name: 'Route', exact: true });
    const restart = page.getByRole('dialog', { name: /route/i }).getByRole('button', { name: 'Neu starten', exact: true });
    const dialog = page.getByRole('dialog', { name: 'Neu starten?' });
    await route.tap();
    // On a short screen the confirmation can appear directly under the finger.
    const box = await restart.boundingBox();
    const tap = () => page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    await tap();
    await tap();
    await expect(dialog.getByRole('button', { name: 'Abbrechen' })).toBeFocused();
    await page.reload();
    await page.locator('.xped-hero-cta-row button').tap();
    await expect(answer).toHaveValue('Violet');
    // A deliberate tap on the new button should still work the first time.
    await route.tap();
    await restart.tap();
    await dialog.getByRole('button', { name: 'Neu starten' }).tap();
    await expect(page.getByRole('button', { name: 'xPEDition starten' })).toBeVisible();
  } finally { await context.close(); }
});

test('a long route of nine stations still fits one line on a small phone', async ({ academyOrigin, browser, request }) => {
  const course = await shareCourse(request, academyOrigin, Array.from({ length: 9 }, () => ({})));
  const { context, page } = await phone(browser, { width: 360, height: 800 });
  try {
    await startCourse(page, academyOrigin, course);
    await page.getByRole('button', { name: 'Volgende' }).click();
    await expect(page.getByRole('heading', { name: 'Station afgerond!' })).toBeVisible();
    const route = await page.locator('.el-milestone-card').evaluate(card => {
      const box = card.getBoundingClientRect();
      const dots = [...card.querySelectorAll('.el-ms-dot')].map(dot => dot.getBoundingClientRect());
      return { rows: new Set(dots.map(dot => Math.round(dot.top))).size, inside: dots.every(dot => dot.left >= box.left && dot.right <= box.right), count: dots.length };
    });
    expect(route).toEqual({ rows: 1, inside: true, count: 9 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  } finally { await context.close(); }
});

test('ranking places and the chosen side of the triad stay readable in light and dark', async ({ academyOrigin, browser, request }) => {
  const ranking = block('ranking', { question: text('Wat doe je eerst?'), items: ['Pauze', 'Wandelen', 'Hulp vragen'].map((label, index) => ({ id: 'itm_' + index, label: text(label) })) });
  const triad = block('bps_triad', { bioBody: text('Lichaam'), psychoBody: text('Hoofd'), socialBody: text('Omgeving') });
  const course = await shareCourse(request, academyOrigin, [{ steps: [[ranking], [triad]] }]);
  for (const scheme of ['light', 'dark']) {
    const { context, page } = await phone(browser, { scheme });
    try {
      await startCourse(page, academyOrigin, course);
      const places = page.locator('.xped-rank-pos');
      await expect(places).toHaveCount(3);
      for (let index = 0; index < 3; index++) expect(await contrast(places.nth(index)), scheme + ' place ' + (index + 1)).toBeGreaterThanOrEqual(4.5);
      await page.getByRole('button', { name: 'Volgende' }).click();
      const tabs = page.getByRole('tab');
      await expect(tabs).toHaveCount(3);
      for (let index = 0; index < 3; index++) {
        await tabs.nth(index).click();
        await expect(tabs.nth(index)).toHaveAttribute('aria-selected', 'true');
        await expect.poll(() => contrast(tabs.nth(index)), { message: scheme + ' side ' + (index + 1) }).toBeGreaterThanOrEqual(4.5);
      }
    } finally { await context.close(); }
  }
});

test('the button that enlarges a drawing is a bold pill like the step\'s other buttons', async ({ academyOrigin, browser, request }) => {
  const drawing = block('custom_visual', { preset: 'custom-svg', title: text('Een tekening'), alt: text('Een rug'),
    svgMarkup: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 400"><rect width="800" height="400" fill="#e3f5ee"/><circle cx="200" cy="200" r="120" fill="#0f765e"/></svg>' });
  const course = await shareCourse(request, academyOrigin, [{ steps: [[drawing]] }, {}]);
  const { context, page } = await phone(browser);
  try {
    await startCourse(page, academyOrigin, course);
    const enlarge = page.getByRole('button', { name: 'Vergroot de tekening' });
    await expect(enlarge).toBeVisible();
    const look = locator => locator.evaluate(node => {
      const style = getComputedStyle(node);
      return { weight: style.fontWeight, radius: parseFloat(style.borderTopLeftRadius), height: node.getBoundingClientRect().height };
    });
    const [own, next] = [await look(enlarge), await look(page.getByRole('button', { name: 'Volgende' }))];
    expect(own.weight).toBe(next.weight);
    expect(own.height).toBeGreaterThanOrEqual(44);
    expect(own.height).toBe(next.height);
    expect(own.radius).toBeGreaterThanOrEqual(own.height / 2);
    await enlarge.click();
    await expect(page.getByRole('dialog')).toBeVisible();
  } finally { await context.close(); }
});

test('a table on a phone keeps long German column names inside their cells and the values of a row on one line', async ({ academyOrigin, browser, request }) => {
  const names = [['Pijngevoeligheid', 'Schmerzempfindlichkeit'], ['Werkdag', 'Arbeitsalltag'], ['Ja', 'Ja'], ['Rug', 'Rücken'], ['Zenuwstelsel', 'Nervensystem']];
  const table = block('data_table', { title: text('Op een scan', 'Auf einem Scan'), bars: true,
    columns: names.map(([nl, de], index) => ({ id: 'col_' + index, label: text(nl, de) })),
    rows: [{ id: 'row_0', label: text('Tussenwervelschijf', 'Bandscheibe'), values: ['37%', '68%', '80%', '88%', '96%'] }] });
  const course = await shareCourse(request, academyOrigin, [{ title: text('Cijfers', 'Zahlen'), steps: [[table]] }], bilingual);
  const { context, page } = await phone(browser, { width: 360, height: 800, language: 'de', origin: academyOrigin });
  try {
    await startCourse(page, academyOrigin, course, 'xPEDition starten');
    const values = page.locator('.xped-table tbody td');
    await expect(values).toHaveCount(5);
    await expect(page.locator('html')).toHaveAttribute('lang', 'de');
    const cells = await values.evaluateAll(cells => cells.map(cell => ({
      column: cell.dataset.column,
      fits: cell.scrollWidth <= cell.clientWidth,
      top: Math.round(cell.getBoundingClientRect().top),
      valueTop: Math.round(cell.querySelector('.xped-table-value').getBoundingClientRect().top),
    })));
    // No column name runs out of its cell, also "Schmerzempfindlichkeit".
    expect(cells.filter(cell => !cell.fits).map(cell => cell.column)).toEqual([]);
    // Cells that share a line start their values on one line, though "Schmerzempfindlichkeit" takes more lines than "Ja".
    const lines = new Map();
    for (const cell of cells) lines.set(cell.top, (lines.get(cell.top) || new Set()).add(cell.valueTop));
    expect([...lines.values()].map(tops => tops.size)).toEqual(Array(lines.size).fill(1));
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  } finally { await context.close(); }
});

test('short words in answer options stay whole on a phone', async ({ academyOrigin, browser, request }) => {
  const labels = ['Er is schade aan je rug, misschien is er iets gebroken', 'Ik vertrouw erop dat het na het weekend vanzelf beter wordt',
    'Iets kan stukgegaan zijn, maar we kunnen samen herstel maken', 'Ik neem de drukte van maandag rustig mee'];
  const choice = block('mcq', { question: text('Wat denk je?'), options: labels.map((label, index) => ({ id: 'opt_' + index, label: text(label), isCorrect: false, feedback: text('') })) }, { showPeerResults: false });
  const course = await shareCourse(request, academyOrigin, [{ steps: [[choice]] }]);
  const { context, page } = await phone(browser, { width: 375, height: 667 });
  try {
    await startCourse(page, academyOrigin, course);
    await expect(page.locator('.xped-option-label')).toHaveCount(4);
    const split = await page.locator('.xped-option-label').evaluateAll(nodes => nodes.flatMap(node => {
      const textNode = [...node.childNodes].find(child => child.nodeType === 3);
      return [...textNode.textContent.matchAll(/\S+/g)].filter(match => {
        const range = document.createRange();
        range.setStart(textNode, match.index);
        range.setEnd(textNode, match.index + match[0].length);
        return new Set([...range.getClientRects()].filter(rect => rect.width > 0).map(rect => Math.round(rect.top))).size > 1;
      }).map(match => match[0]);
    }));
    expect(split).toEqual([]);
  } finally { await context.close(); }
});

test('the page of a link that no longer opens follows dark mode as the player does', async ({ academyOrigin, browser, request }) => {
  const open = await shareCourse(request, academyOrigin, [{}]);
  const removed = await shareCourse(request, academyOrigin, [{}]);
  expect((await request.post(academyOrigin + '/api/academy/courses/' + removed.id + '/trash', { headers: AUTH, data: {} })).ok()).toBe(true);
  const background = page => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  for (const scheme of ['light', 'dark']) {
    const { context, page } = await phone(browser, { scheme });
    try {
      const response = await page.goto(academyOrigin + '/start/' + removed.token);
      expect(response.status()).toBe(404);
      const heading = page.getByRole('heading', { level: 1 });
      await expect(heading).toBeVisible();
      const own = await background(page);
      expect(await contrast(heading), scheme).toBeGreaterThanOrEqual(4.5);
      expect(await contrast(page.getByRole('link', { name: 'Over xPEDitie Pijn' })), scheme).toBeGreaterThanOrEqual(4.5);
      // The wordmark with light letters on a dark page, the dark one on a light page.
      await expect(page.locator(scheme === 'dark' ? '.el-mark-on-dark' : '.el-mark-on-light')).toBeVisible();
      await expect(page.locator(scheme === 'dark' ? '.el-mark-on-light' : '.el-mark-on-dark')).toBeHidden();
      // In dark mode the page has the background the player turns to; in light mode it stays light.
      await page.goto(academyOrigin + '/start/' + open.token);
      await expect(page.locator('body')).toHaveAttribute('data-learner-appearance', scheme);
      if (scheme === 'dark') await expect.poll(() => background(page)).toBe(own);
      else expect(own).toMatch(/^rgb\(2[34]\d, 2[34]\d, 2[234]\d\)$/);
    } finally { await context.close(); }
  }
});

test('long stations keep their names and all progress segments within the step', async ({ academyOrigin, browser, request }) => {
  const { context, page } = await phone(browser);
  try {
    for (const count of [15, 40]) {
      const course = await shareCourse(request, academyOrigin, [{
        title: text('Station 1: Jouw pijn is echt'), steps: Array.from({ length: count }, () => [words('Onderweg')]),
      }]);
      await startCourse(page, academyOrigin, course);
      await expect(page.locator('.el-step-seg')).toHaveCount(count);
      for (const [width, height] of [[360, 800], [375, 667], [390, 844], [430, 932]]) {
        await page.setViewportSize({ width, height });
        const layout = await page.locator('.xped-step-crumb').evaluate(crumb => {
          const title = crumb.getBoundingClientRect();
          const row = crumb.parentElement.getBoundingClientRect();
          const bars = [...crumb.parentElement.querySelectorAll('.el-step-seg')].map(bar => bar.getBoundingClientRect());
          return {
            lines: Math.round(title.height / parseFloat(getComputedStyle(crumb).lineHeight)),
            fits: bars.every(bar => bar.width > 0 && bar.top >= title.bottom && bar.left >= row.left - 1 && bar.right <= row.right + 1),
          };
        });
        expect(layout, count + ' steps at ' + width).toEqual({ lines: 1, fits: true });
      }
    }
  } finally { await context.close(); }
});

test('a long station name fits the author card and leaves the step count readable in preview', async ({ academyPage: page, academyOrigin, request }) => {
  const title = '0123456789'.repeat(14);
  let step;
  const course = await shareCourse(request, academyOrigin, [{
    title: text(title), steps: Array.from({ length: 7 }, () => [words('Onderweg')]),
  }], draft => {
    draft.deliveryMode = 'elearning';
    step = draft.modules[0].steps[0].id;
  });
  await page.setViewportSize({ width: 375, height: 667 });
  await page.goto(academyOrigin + '/expedities/' + course.id + '/bewerken?step=' + step);
  await page.locator('#ac-small-go').click();
  async function layout(host) {
    const station = page.locator(host + ' .xped-step-crumb');
    await expect(station).toBeVisible();
    await expect(station).toHaveText(title);
    return station.evaluate(async node => {
      await document.fonts.ready;
      const row = node.parentElement.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(node.parentElement);
      const fits = [...range.getClientRects()].every(r => r.left >= row.left - 1 && r.right <= row.right + 1);
      const count = node.nextElementSibling;
      if (!count) return { fits };
      range.selectNodeContents(count);
      return { fits, label: count.textContent, lines: range.getClientRects().length };
    });
  }
  expect.soft(await layout('#el-canvas-card')).toEqual({ fits: true });
  await page.getByRole('tab', { name: 'Voorbeeld' }).click();
  expect(await layout('#el-preview-container')).toEqual({ fits: true, label: 'Stap 1 van 7', lines: 1 });
});

test('corner markers stay visible, clickable and centered on the saved coordinates', async ({ academyOrigin, browser, request }) => {
  const positions = [[2, 2], [98, 2], [50, 50], [98, 98], [2, 98]];
  const steps = ['samen-op-pad-met-route.png', 'xped-brein-mascotte-met-gloeilamp.png'].map(file => [block('hotspot', {
    media: { kind: 'xped', staticPath: '/static/images/xped/' + file },
    pins: positions.map(([x, y], i) => ({ id: 'pin_' + i, x, y, label: text('Punt ' + i), detail: text('Uitleg ' + i) })),
  })]);
  const course = await shareCourse(request, academyOrigin, [{ steps }]);
  const { context, page } = await phone(browser, { width: 375, height: 667 });
  try {
    await startCourse(page, academyOrigin, course);
    for (const [index, [picture]] of steps.entries()) {
      if (index) await page.locator('.el-player-nav .xped-btn-primary').click();
      const stage = page.locator('[data-block-id="' + picture.id + '"] .xped-hotspot-stage');
      await stage.locator('img').evaluate(img => img.decode());
      const visible = await stage.evaluate((node, coords) => {
        node.scrollIntoView({ block: 'center' });
        const image = node.querySelector('img').getBoundingClientRect();
        return [...node.querySelectorAll('circle')].map((circle, i) => {
          const rect = circle.getBoundingClientRect();
          const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
          return Math.abs(x - image.left - image.width * coords[i][0] / 100) < 1
            && Math.abs(y - image.top - image.height * coords[i][1] / 100) < 1
            && [[-1, 0], [1, 0], [0, -1], [0, 1]].every(([dx, dy]) =>
              document.elementFromPoint(x + dx * (rect.width / 2 - 2), y + dy * (rect.height / 2 - 2)) === circle);
        });
      }, positions);
      expect(visible).toEqual(positions.map(() => true));
      await stage.locator('circle').last().tap();
      await expect(page.locator('.xped-hotspot-fallback button').last()).toHaveAttribute('aria-pressed', 'true');
      await page.locator('.xped-hotspot-fallback button').first().press('Enter');
      await expect(page.locator('.xped-pin-detail')).toHaveText('Uitleg 0');
    }
  } finally { await context.close(); }
});

test('a word cloud keeps a long entry for correction and reports all forty characters', async ({ academyOrigin, browser, request }) => {
  const cloud = block('wordcloud', { question: text('Wat helpt?', 'Was hilft?') });
  const course = await shareCourse(request, academyOrigin, [{ steps: [[cloud]] }], bilingual, true);
  const exact = 'a'.repeat(39) + '🌱';
  for (const [language, help] of [['nl', 'Gebruik maximaal 40 tekens per woord.'], ['de', 'Verwenden Sie höchstens 40 Zeichen pro Wort.']]) {
    const { context, page } = await phone(browser, { language, scheme: language === 'nl' ? 'light' : 'dark' });
    try {
      await page.goto(academyOrigin + '/start/' + course.token + '?lang=' + language);
      await page.locator('.xped-hero-cta-row button').click();
      await page.locator('.el-consent-card input[value=share]').check();
      await page.locator('.el-consent-card [type=submit]').click();
      const field = page.locator('.xped-block-wordcloud input');
      const chips = page.locator('.xped-word-chip > span');
      await expect(field).toHaveAccessibleDescription(new RegExp(help));
      await field.fill(exact + 'a');
      await field.press('Enter');
      await expect(chips).toHaveCount(0);
      await expect(field).toHaveValue(exact + 'a');
      await expect(field).toHaveAttribute('aria-invalid', 'true');
      await expect(page.locator('.xped-block-wordcloud [aria-live="polite"]')).toHaveText(help);
      await page.locator('.xped-input-actions button').tap();
      await expect(field).toBeFocused();
      await field.press('Backspace');
      await expect(field).not.toHaveAttribute('aria-invalid', 'true');
      const recorded = page.waitForResponse(response => response.url().endsWith('/responses')
        && response.request().postDataJSON()?.answers?.[cloud.id]?.[0] === exact);
      await field.press('Enter');
      await expect(chips).toHaveText([exact]);
      expect((await recorded).ok()).toBe(true);
    } finally { await context.close(); }
  }
  await expect.poll(async () => {
    const data = await (await request.get(academyOrigin + '/api/elearning/expeditions/' + course.id + '/responses', { headers: AUTH })).json();
    return data.blockStats[cloud.id].words;
  }).toEqual([{ word: exact, count: 2 }]);
});

test('resuming a ranking keeps the remaining order and appends the replacement without answering again', async ({ academyOrigin, browser, request }) => {
  const rank = block('ranking', { question: text('Wat is belangrijk?') });
  const course = await shareCourse(request, academyOrigin, [{ steps: [[rank]] }]);
  const api = academyOrigin + '/api/elearning/expeditions/' + course.id;
  const { context, page } = await phone(browser);
  try {
    const key = 'xped_el_progress_' + course.token + ':group:default';
    const savedOrder = () => page.evaluate(([key, id]) => JSON.parse(localStorage.getItem(key)).answers[id], [key, rank.id]);
    await startCourse(page, academyOrigin, course);
    await page.locator('[data-rank-dir="up"]').last().tap();
    await page.locator('[data-rank-dir="down"]').first().tap();
    const [one, two, three] = rank.data.items;
    expect(await savedOrder()).toEqual([three.id, one.id, two.id]);
    const headers = { ...AUTH, 'X-Elearning-Session': 'ranking-changes' };
    const { lease_token } = await (await request.post(api + '/lease', { headers, data: { action: 'acquire' } })).json();
    const { expedition } = await (await request.get(api, { headers })).json();
    expedition.modules[0].steps[0].blocks[0].data.items = [two, three, { id: 'new_item', label: text('Nieuw') }];
    const saved = await request.put(api, { headers, data: { ...expedition, base_revision: expedition.revision, lease_token } });
    expect(saved.ok(), await saved.text()).toBe(true);
    await page.reload();
    await page.locator('.xped-hero-cta-row button').click();
    await expect(page.locator('.xped-rank-pos')).toHaveText(['1', '2', '3']);
    await expect(page.locator('.xped-rank-item')).toContainText(['Item 3', 'Item 2', 'Nieuw']);
    expect(await savedOrder()).toEqual([three.id, one.id, two.id]);
    await page.locator('[data-rank-dir="up"]').last().tap();
    expect(await savedOrder()).toEqual([three.id, 'new_item', two.id]);
  } finally { await context.close(); }
});

test('a translator sees the edge of every field to fill in light and dark', async ({ academyPage: page, academyOrigin, request }) => {
  const draft = Model.createExpeditionPreset('blank', 'Taal', 'nl', { academy: true });
  draft.startPage.subtitle = text('Ondertitel');
  const created = await request.post(academyOrigin + '/api/elearning/expeditions', { headers: AUTH, data: draft });
  const id = (await created.json()).expedition.id;
  const grant = await request.post(academyOrigin + '/api/elearning/expeditions/' + id + '/sharing', { headers: AUTH, data: { action: 'create_grant', targetLanguage: 'de' } });
  const path = (await grant.json()).grant.urlPath;
  for (const scheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto(academyOrigin + path);
    const field = page.locator('[data-field-key="startPage.subtitle"] textarea');
    await expect(field).toBeVisible();
    const edge = await field.evaluate(node => {
      const style = getComputedStyle(node);
      const rgba = value => (value.match(/[\d.]+/g) || []).map(Number);
      const luminance = colour => colour.slice(0, 3).map(c => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; })
        .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
      const [high, low] = [luminance(rgba(style.borderTopColor)), luminance(rgba(style.backgroundColor))].sort((a, b) => b - a);
      return (high + 0.05) / (low + 0.05);
    });
    expect(edge, scheme).toBeGreaterThanOrEqual(3);
  }
});
