const { test, expect } = require('./helpers/academy-service');
const Model = require('../static/js/elearning-model');

const headers = { Authorization: 'Bearer academy-preview-token' };
const text = nl => ({ nl, de: '', en: '' });
const button = (page, name) => page.getByRole('button', { name, exact: true });
const reflection = () => {
  const block = Model.createBlock('reflection');
  block.data.prompt = text('Wat neem je mee?');
  return block;
};

async function start({ academyPage: page, academyOrigin, request }, steps, takeaway) {
  const course = Model.createExpeditionPreset('blank', 'Mijn route', 'nl', { academy: true });
  course.deliveryMode = 'elearning';
  course.startPage.takeaway = takeaway;
  const first = course.modules[0].steps[0];
  course.modules[0].steps = steps.map((blocks, i) => ({ ...first, id: 'step_' + i, blocks }));
  const created = await request.post(academyOrigin + '/api/elearning/expeditions', { headers, data: course });
  expect(created.status()).toBe(201);
  const { expedition } = await created.json();
  const shared = await request.post(academyOrigin + '/api/elearning/expeditions/' + expedition.id + '/sharing', {
    headers, data: { action: 'update_public', enabled: true, collectResponses: false },
  });
  const { share } = await shared.json();
  await page.goto(academyOrigin + '/start/' + share.token);
  await button(page, 'Start de xPEDitie').click();
}

async function finish(page) {
  await button(page, 'Afronden').click();
  await expect(page.locator('.xped-completion-card')).toBeVisible();
}

async function copy(page) {
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async value => { window.copied = value; } } });
  });
  await button(page, 'Meer opties').click();
  await page.getByRole('menuitem', { name: 'Kopieer als tekst', exact: true }).click();
  return page.evaluate(() => window.copied);
}

test.use({ viewport: { width: 390, height: 844 } });

test('a reading-only course gives everyone the key points and contact information', async ({ academyPage: page, academyOrigin, request }) => {
  await start({ academyPage: page, academyOrigin, request }, [[Model.createBlock('richtext')]], {
    points: [{ id: 'p_one', label: text('Onthoud de eerste stap.') }],
    help: [{ id: 'h_one', label: text('Spreekuur'), detail: text('Elke dinsdag'), contact: 'voorbeeld.nl' }],
    note: text('Neem je vragen mee.'),
  });
  await finish(page);
  await expect(page.locator('.xs-card img')).toHaveCount(2);
  await expect(button(page, 'Bewaar als PDF')).toBeEnabled();
  const copied = await copy(page);
  for (const phrase of ['Onthoud de eerste stap.', 'Elke dinsdag', 'voorbeeld.nl', 'Neem je vragen mee.']) {
    await expect(page.locator('.xs-print')).toContainText(phrase);
    expect(copied).toContain(phrase);
  }
});

for (const withReflection of [false, true]) {
  test('an included picture choice reaches every export ' + (withReflection ? 'with a reflection' : 'on its own'), async ({ academyPage: page, academyOrigin, request }) => {
    const visible = Model.createBlock('image_choice');
    visible.data.question = text('Welke kant?');
    const skipped = Model.createBlock('image_choice');
    skipped.settings.saveToSummary = false;
    skipped.data.options[0].label = text('Niet opnemen');
    await start({ academyPage: page, academyOrigin, request }, [[visible, skipped, reflection()]]);
    await page.getByText('Links', { exact: true }).first().click();
    await page.getByText('Niet opnemen', { exact: true }).click();
    if (withReflection) await page.locator('.xped-block-reflection textarea').fill('Mijn eigen antwoord');
    await finish(page);
    await expect(page.locator('.xs-card img')).toHaveCount(1);
    const content = [await copy(page), await page.locator('.xs-print').textContent(), await page.locator('.xs-card img').getAttribute('alt')];
    for (const words of content) {
      expect(words).toContain('Welke kant?');
      expect(words).toContain('Links');
      expect(words).not.toContain('Niet opnemen');
      if (withReflection) expect(words).toContain('Mijn eigen antwoord');
    }
  });
}

test('a genuinely empty finish has no unused export controls', async ({ academyPage: page, academyOrigin, request }) => {
  await start({ academyPage: page, academyOrigin, request }, [[reflection()]], { note: text('   ') });
  await finish(page);
  await expect(page.locator('.xs-panel, .xped-summary-export')).toHaveCount(0);
});

test('a long answer continues on a second picture above the footer', async ({ academyPage: page, academyOrigin, request }) => {
  await start({ academyPage: page, academyOrigin, request }, [[reflection()]]);
  // Record the ink drawn on the exported canvases. The alternative text alone can hide a clipped last line.
  await page.evaluate(() => {
    const draw = CanvasRenderingContext2D.prototype.fillText;
    window.lines = [];
    CanvasRenderingContext2D.prototype.fillText = function (value, x, y, ...rest) {
      if (this.canvas.width === 1080 && y > 320 && !String(value).startsWith('xped.academy')) {
        window.lines.push({ text: value, bottom: y + this.measureText(value).actualBoundingBoxDescent });
      }
      return draw.call(this, value, x, y, ...rest);
    };
  });
  const answer = 'In het park staan groene bomen en het water schittert in de zon. '.repeat(15) + 'LAATSTE REGEL';
  await page.locator('.xped-block-reflection textarea').fill(answer);
  await finish(page);
  await expect(page.locator('.xs-print')).toContainText(answer);
  const lines = await page.evaluate(() => window.lines);
  expect(lines.map(line => line.text).join(' ')).toContain(answer);
  expect(Math.max(...lines.map(line => line.bottom))).toBeLessThan(1250);
  const images = page.locator('.xs-card img');
  await expect(images).toHaveCount(2);
  await expect(images.last()).toHaveAttribute('alt', /LAATSTE REGEL/);
  await expect(images.first()).not.toHaveAttribute('alt', /LAATSTE REGEL/);
});

test('each balance keeps both of its sides in its own picture and print section', async ({ academyPage: page, academyOrigin, request }) => {
  const steps = ['Oranje', 'Blauw'].map((name, i) => {
    const balance = Model.createBlock('balance_scale');
    balance.data.colors = { loadText: i ? '#123456' : '#654321' };
    for (const side of ['load', 'resource']) {
      balance.data.factors.find(item => item.category === side).label = text(name + (side === 'load' ? ' druk' : ' rust'));
    }
    return [balance];
  });
  await start({ academyPage: page, academyOrigin, request }, steps);
  for (const name of ['Oranje', 'Blauw']) {
    for (const side of [/^Belasting /, /^Belastbaarheid /]) {
      await page.getByRole('tab', { name: side }).click();
      await page.locator('.xb-panel.is-active .xb-tile').filter({ hasText: name }).click();
      await page.locator('.xb-sheet.is-open .xb-score').nth(2).click();
    }
    await button(page, name === 'Oranje' ? 'Volgende' : 'Afronden').click();
  }
  const images = page.locator('.xs-card img');
  await expect(images).toHaveCount(2);
  const balances = page.locator('.xs-print-balance');
  await expect(balances).toHaveCount(2);
  for (const [i, name] of ['Oranje', 'Blauw'].entries()) {
    for (const side of [' druk', ' rust']) {
      expect(await images.nth(i).getAttribute('alt')).toContain(name + side);
      await expect(balances.nth(i)).toContainText(name + side + ', 3 van 5');
    }
  }
  await page.emulateMedia({ media: 'print' });
  const titles = page.locator('.xs-print-side[data-side="load"] h3');
  // The participant's two heading colours are now the backgrounds behind the centred white text.
  const styles = await titles.evaluateAll(nodes => nodes.map(node => {
    const { color, backgroundColor, textAlign } = getComputedStyle(node);
    return { color, backgroundColor, textAlign };
  }));
  expect(styles).toEqual(['rgb(101, 67, 33)', 'rgb(18, 52, 86)'].map(backgroundColor =>
    ({ color: 'rgb(255, 255, 255)', backgroundColor, textAlign: 'center' })));
});

test('a slow illustration cannot hold up an answer card or enable a premature download', async ({ academyPage: page, academyOrigin, request }) => {
  await start({ academyPage: page, academyOrigin, request }, [[reflection()]]);
  await page.locator('.xped-block-reflection textarea').fill('Zo verder');
  let release;
  const waiting = new Promise(resolve => { release = resolve; });
  const requested = [];
  await page.route(/\/(xped-wandelen|gesprek|xped-esther)\.png$/, async route => {
    requested.push(route.request().url().split('/').pop());
    await waiting;
    await route.abort();
  });
  try {
    await finish(page);
    await expect.poll(() => requested).toContain('xped-esther.png');
    await expect(page.locator('.xs-save')).toBeDisabled();
    expect(requested).toEqual(['xped-esther.png']);
    await expect(page.locator('.xs-save')).toBeEnabled({ timeout: 8000 });
    const [download] = await Promise.all([page.waitForEvent('download'), page.locator('.xs-save').click()]);
    expect(await download.failure()).toBeNull();
  } finally { release(); }
});

test('leaving a summary releases its previews and cancels any late preview URLs', async ({ academyPage: page, academyOrigin, request }) => {
  await start({ academyPage: page, academyOrigin, request }, [[reflection()]]);
  await page.evaluate(() => {
    const create = URL.createObjectURL.bind(URL), revoke = URL.revokeObjectURL.bind(URL);
    window.previews = [];
    URL.createObjectURL = blob => {
      const url = create(blob);
      if (blob.type === 'image/jpeg') window.previews.push(url);
      return url;
    };
    URL.revokeObjectURL = url => {
      window.previews = window.previews.filter(item => item !== url);
      revoke(url);
    };
  });
  const home = () => page.locator('#el-player-main').getByRole('button', { name: 'Terug naar startpagina' }).click();
  const previews = () => page.evaluate(() => window.previews.length);
  await page.locator('.xped-block-reflection textarea').fill('Mijn tekst');
  await finish(page);
  await expect(page.locator('.xs-card img')).toHaveJSProperty('naturalWidth', 1080);
  expect(await previews()).toBe(1);
  await home();
  await expect.poll(previews).toBe(0);
  await expect(page.locator('.xs-print')).toHaveCount(0);
  await button(page, 'Verder met je xPEDitie').click();
  // Hold canvas encoding until the panel has been removed.
  await page.evaluate(() => {
    const encode = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (callback, ...args) {
      encode.call(this, blob => { window.deliver = () => callback(blob); }, ...args);
    };
  });
  await finish(page);
  await page.waitForFunction(() => typeof window.deliver === 'function');
  await home();
  await page.evaluate(() => window.deliver());
  expect(await previews()).toBe(0);
});

test('outside the Academy the shared renderer keeps the original completion controls', async ({ academyPage: page, academyOrigin, request }) => {
  await start({ academyPage: page, academyOrigin, request }, [[reflection()]]);
  // Use the shared renderer without either Academy page marker, even with its optional card library present.
  const result = await page.evaluate(() => {
    document.documentElement.removeAttribute('data-academy-player');
    delete window.Xped.i18n;
    const choice = window.XpedElearningModel.createBlock('image_choice');
    const question = window.XpedElearningModel.createBlock('reflection');
    const course = { defaultLanguage: 'nl', startPage: { takeaway: { note: { nl: 'Tekst' } } }, modules: [{ steps: [{ blocks: [choice, question] }] }] };
    const summary = answers => window.XpedElearningRouteMap.renderSummaryCard(course, answers, 'nl');
    const selected = { [choice.id]: [choice.data.options[0].id] };
    const written = summary({ ...selected, [question.id]: 'Mijn tekst' });
    return {
      choiceButtons: summary(selected).querySelectorAll('button').length,
      writtenButtons: Array.from(written.querySelectorAll('button'), node => node.textContent),
    };
  });
  expect(result.choiceButtons).toBe(0);
  expect(result.writtenButtons).toEqual([Model.ui('nl', 'copySummary'), Model.ui('nl', 'printSummary')]);
});

test('picture answers keep the visible detail or the image description when the label is empty', async ({ academyPage: page, academyOrigin, request }) => {
  const block = Model.createBlock('image_choice');
  for (const [i, option] of block.data.options.slice(0, 2).entries()) {
    Object.assign(option, {
      label: text(''), detail: text(i ? '' : 'Langs het bos'), alt: text(i ? 'Door het park' : 'Eerste afbeelding'),
      media: { kind: 'xped', assetId: '', staticPath: '/static/images/xped/xped-jan.png' },
    });
  }
  await start({ academyPage: page, academyOrigin, request }, [[block]]);
  await page.getByText('Langs het bos').click();
  await page.getByAltText('Door het park').click();
  await finish(page);
  for (const answer of [await copy(page), await page.locator('.xs-print-answer').textContent(), await page.locator('.xs-card img').getAttribute('alt')]) {
    expect(answer).toContain('Langs het bos');
    expect(answer).toContain('Door het park');
    expect(answer).not.toContain('Eerste afbeelding');
  }
});

test('a balance item larger than a full column continues until its final line', async ({ academyPage: page, academyOrigin, request }) => {
  const label = 'Ik werk veel ' + 'werkzaamheden ondersteuning werkbelasting verandering '.repeat(7) + 'Einde';
  await start({ academyPage: page, academyOrigin, request }, ['Oranje', label].map(name => {
    const block = Model.createBlock('balance_scale');
    block.data.factors.find(item => item.category === 'load').label = text(name);
    return [block];
  }));
  for (const name of ['Oranje', 'Ik werk veel']) {
    await page.getByRole('tab', { name: /^Belasting / }).click();
    await page.locator('.xb-panel.is-active .xb-tile').filter({ hasText: name }).click();
    await page.locator('.xb-sheet.is-open .xb-score').nth(2).click();
    if (name === 'Oranje') await button(page, 'Volgende').click();
  }
  await page.evaluate(() => {
    const create = document.createElement.bind(document);
    const draw = CanvasRenderingContext2D.prototype.fillText;
    let count = 0;
    window.rows = [];
    // Stop a stalled paginator before it could exhaust the browser's memory.
    document.createElement = function (tag, ...args) {
      if (tag === 'canvas' && ++count > 7) throw new Error('Too many pages');
      return create(tag, ...args);
    };
    CanvasRenderingContext2D.prototype.fillText = function (value, x, y, ...rest) {
      if (this.canvas.width === 1080 && y > 320 && y < 1250 && !['Belasting', 'Belastbaarheid'].includes(value)) window.rows.push(value);
      return draw.call(this, value, x, y, ...rest);
    };
  });
  await finish(page);
  await expect(page.locator('.xs-print-balance').last()).toContainText(label);
  await expect(page.locator('.xs-save')).toBeEnabled();
  expect(await page.evaluate(() => window.rows.join(' '))).toBe('Oranje ' + label);
  await expect(page.locator('.xs-card img').last()).toHaveAttribute('alt', /Einde/);
});

async function manyPictures(page, academyOrigin, request) {
  await start({ academyPage: page, academyOrigin, request }, [[reflection(), reflection(), reflection(), reflection()]]);
  const answer = 'Dit is een zin, gevuld met tekst om te lezen en over na te denken. '.repeat(50);
  for (let i = 0; i < 4; i++) await page.locator('.xped-block-reflection textarea').nth(i).fill(answer + 'Einde ' + i);
  await finish(page);
  await expect(page.locator('.xs-save')).toBeEnabled({ timeout: 15_000 });
  const count = await page.locator('.xs-card img').count();
  expect(count).toBeGreaterThan(15);
  return count;
}

test('one download contains the exact selected pictures and each footer leaves the date clear', async ({ academyPage: page, academyOrigin, request }) => {
  const { readFile } = require('node:fs/promises');
  const { createHash } = require('node:crypto');
  const { unzipSync } = require('fflate');
  const scripts = [];
  page.on('request', request => { if (request.url().includes('academy-card-zip')) scripts.push(request.url()); });
  await page.addInitScript(() => {
    const create = URL.createObjectURL.bind(URL);
    const draw = CanvasRenderingContext2D.prototype.fillText;
    window.previews = [];
    window.footers = [];
    URL.createObjectURL = blob => {
      if (blob.type === 'image/jpeg') window.previews.push(blob);
      return create(blob);
    };
    CanvasRenderingContext2D.prototype.fillText = function (value, x, y, ...rest) {
      if (this.canvas.width === 1080 && y > 1250) {
        const metrics = this.measureText(value);
        window.footers.push({ value, left: x - metrics.actualBoundingBoxLeft, right: x + metrics.actualBoundingBoxRight });
      }
      return draw.call(this, value, x, y, ...rest);
    };
  });
  const count = await manyPictures(page, academyOrigin, request);
  const pictures = page.locator('.xs-keep input');
  await pictures.nth(1).uncheck();
  const save = page.locator('.xs-save');
  await expect(save).toHaveText('Bewaar de afbeeldingen');
  await expect(page.locator('.xs-zip-hint')).toContainText((count - 1) + ' kaarten in één zipbestand');
  expect(scripts).toEqual([]);
  const downloads = [];
  page.on('download', download => downloads.push(download));
  const [file] = await Promise.all([page.waitForEvent('download'), save.click()]);
  expect(file.suggestedFilename()).toBe('xped.zip');
  const archive = unzipSync(await readFile(await file.path()));
  const hashes = await page.evaluate(async () => Promise.all(window.previews.map(async blob => {
    const bytes = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
    return Array.from(new Uint8Array(bytes));
  })));
  expect(Object.keys(archive)).toHaveLength(count - 1);
  hashes.forEach((hash, i) => {
    const name = 'xped-' + (i + 1) + '.jpg';
    if (i === 1) expect(archive[name]).toBeUndefined();
    else expect([...createHash('sha256').update(archive[name]).digest()]).toEqual(hash);
  });
  expect(scripts).toHaveLength(1);
  expect(scripts[0]).toMatch(/\?v=[0-9a-f]+/);
  expect(downloads).toHaveLength(1);
  await expect(page.locator('.xs-status')).toContainText('xped.zip');
  const footers = await page.evaluate(() => window.footers);
  expect(footers).toHaveLength(count * 2);
  for (let i = 0; i < count; i++) {
    const [date, number] = footers.slice(i * 2);
    expect(date.value).toContain('xped.academy');
    expect(number.value).toBe((i + 1) + ' / ' + count);
    expect(number.left).toBeGreaterThan(date.right);
  }
  await pictures.evaluateAll(nodes => nodes.slice(0, -1).filter(node => node.checked).forEach(node => node.click()));
  await expect(save).toHaveText('Bewaar de afbeeldingen');
  await expect(page.locator('.xs-zip-hint')).toBeHidden();
  await save.click();
  await expect.poll(() => downloads.length).toBe(2);
  expect(downloads[1].suggestedFilename()).toBe('xped-' + count + '.jpg');
});

test.describe('large selections on a phone', () => {
  test.use({ hasTouch: true, isMobile: true });
  test('native sharing keeps JPEGs and a failed fallback can be retried', async ({ academyPage: page, academyOrigin, request }) => {
    await page.addInitScript(() => {
      navigator.canShare = () => true;
      navigator.share = async ({ files }) => { window.shared = files.map(file => file.type); };
    });
    const count = await manyPictures(page, academyOrigin, request);
    const save = page.locator('.xs-save');
    await save.click();
    expect(await page.evaluate(() => window.shared)).toEqual(Array(count).fill('image/jpeg'));
    await page.evaluate(() => { navigator.share = () => { throw new Error('Unavailable'); }; });
    await page.route('**/academy-card-zip.min.js*', route => route.abort(), { times: 1 });
    await save.click();
    await expect(page.locator('.xs-status')).toContainText('Probeer het opnieuw');
    await expect(save).toBeEnabled();
    const [file] = await Promise.all([page.waitForEvent('download'), save.click()]);
    expect(file.suggestedFilename()).toBe('xped.zip');
    expect(await file.failure()).toBeNull();
  });
});
