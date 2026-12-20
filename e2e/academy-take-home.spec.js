const { test, expect } = require('./helpers/academy-service');
const { createRequire } = require('node:module');

const Model = createRequire(__filename)('../static/js/elearning-model.js');
const AUTH = { Authorization: 'Bearer academy-preview-token' };
const text = nl => ({ nl, de: '', en: '' });
const TITLE = 'Begrijp je pijn stap voor stap met een bijzonder lange titel die toch moet passen';

// Every item on both sides gets a score.
async function scoreEverything(page) {
  for (const side of [/^Belasting /, /^Belastbaarheid /]) {
    await page.getByRole('tab', { name: side }).click();
    const tiles = page.locator('.xb-panel.is-active .xb-tile:not(.is-add)');
    for (let index = 0; index < await tiles.count(); index++) {
      await tiles.nth(index).click();
      await page.locator('.xb-sheet.is-open .xb-score').nth(index % 5).click();
    }
  }
}

async function finishedCourse(page, request, origin) {
  const draft = Model.createExpeditionPreset('blank', TITLE, 'nl');
  draft.startPage.title = text('Een andere kop op de startpagina');
  draft.startPage.takeaway = {
    points: ['Pijn is altijd echt, ook zonder schade.', 'Je alarm kan te gevoelig staan. Dat is niet jouw schuld.', 'Met kleine stappen leert je brein bij.'].map((label, i) => ({ id: 'point_' + i, label: text(label) })),
    help: [{ id: 'help_1', label: text('Huisarts of fysiotherapeut'), detail: text('Praat met je huisarts als je pijn langer blijft.'), contact: 'voorbeeld.nl' }],
    note: text('Bij acute nood bel je 112.'),
  };
  draft.modules[0].steps[0].blocks = [Model.createBlock('balance_scale')];
  const created = await (await request.post(origin + '/api/elearning/expeditions', { headers: AUTH, data: draft })).json();
  const { share } = await (await request.post(origin + '/api/elearning/expeditions/' + created.expedition.id + '/sharing', {
    headers: AUTH, data: { action: 'update_public', enabled: true, collectResponses: false } })).json();
  await page.goto(origin + '/start/' + share.token);
  await page.getByRole('button', { name: 'Start de xPEDitie' }).click();
  await scoreEverything(page);
  await page.getByRole('button', { name: 'Afronden', exact: true }).click();
  // The standard items link Instagram posts: the six items scored 4 or 5 with a post add two cards of three tips.
  await expect(page.locator('.xs-card')).toHaveCount(5, { timeout: 15_000 });
  return created.expedition;
}

test('every card has one fixed size and nothing the learner chose is left out', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await finishedCourse(page, request, academyOrigin);
  const pictures = await page.locator('.xs-card img').evaluateAll(images => images.map(image => ({ size: [image.naturalWidth, image.naturalHeight], alt: image.alt })));
  expect(pictures.map(picture => picture.size)).toEqual([[1080, 1350], [1080, 1350], [1080, 1350], [1080, 1350], [1080, 1350]]);
  const chosen = course.modules[0].steps[0].blocks[0].data.factors.filter(factor => !factor.hidden);
  expect(chosen.filter(factor => !pictures[1].alt.includes(factor.label.nl))).toEqual([]);
  expect(pictures[2].alt).toContain('Tips bij wat voor jou veel meetelt');
  expect(pictures[3].alt).toContain('Tips bij wat voor jou veel meetelt');
  expect(pictures[4].alt).toContain('voorbeeld.nl');
  // The page for paper or PDF has the same content as real text, under the name of the expedition.
  await page.evaluate(() => { window.print = () => {}; });
  await page.getByRole('button', { name: 'Bewaar als PDF' }).click();
  await page.emulateMedia({ media: 'print' });
  const paper = page.locator('.xs-print');
  await expect(paper.getByRole('heading', { level: 1 })).toHaveText(TITLE);
  await expect(paper).toContainText('Je alarm kan te gevoelig staan.');
  // The key points and every chosen item, and the six tips each with a code to scan.
  await expect(paper.getByRole('listitem')).toHaveCount(3 + chosen.length);
  await expect(paper).toContainText('Tips bij wat voor jou veel meetelt');
  await expect(paper.locator('.xs-print-tip svg[role="img"]')).toHaveCount(6);
  await expect(paper).toContainText('Bij acute nood bel je 112.');
  await expect(page.locator('.xped-completion-card')).toBeHidden();
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 664 }, hasTouch: true, isMobile: true });

  test('opening end cards from a long outline starts at the heading and later edits keep the author in place', async ({ academyPage: page, academyOrigin, request }) => {
    const { expedition: starter } = await (await request.get(academyOrigin + '/api/academy/starters/wij-teams-live', { headers: AUTH })).json();
    const { expedition } = await (await request.post(academyOrigin + '/api/elearning/expeditions', {
      headers: AUTH, data: { ...starter, deliveryMode: 'presentation' },
    })).json();
    await page.goto(academyOrigin + '/expedities/' + expedition.id + '/bewerken');
    await page.locator('#ac-small-go').tap();
    await page.locator('.el-pane-btn[data-pane="outline"]').tap();
    await page.getByRole('button', { name: 'Eindkaarten', exact: true }).tap();
    const heading = page.locator('.ec-page').getByRole('heading', { name: 'Eindkaarten' });
    await expect(heading).toBeInViewport({ ratio: 1 });
    const help = page.locator('.ec-card').filter({ has: page.locator('.ec-help') });
    await help.getByRole('button', { name: 'Hulp toevoegen' }).tap();
    await expect(help).toBeInViewport();
    await expect(heading).not.toBeInViewport();
  });

  test('the save button keeps working when the share screen never answers', async ({ academyPage: page, academyOrigin, request }) => {
    await page.addInitScript(() => {
      window.shared = [];
      navigator.canShare = () => true;
      navigator.share = data => { window.shared.push(data.files.map(file => file.type)); return new Promise(() => {}); };
    });
    await finishedCourse(page, request, academyOrigin);
    const save = page.getByRole('button', { name: 'Bewaar de afbeeldingen' });
    await save.click();
    await page.getByRole('checkbox', { name: 'Bewaar kaart 2' }).uncheck();
    await save.click();
    expect(await page.evaluate(() => window.shared)).toEqual([Array(5).fill('image/jpeg'), Array(4).fill('image/jpeg')]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
});

test('an author edits the end cards next to a preview of every card', async ({ academyPage: page, academyOrigin, request }) => {
  const { expedition } = await (await request.post(academyOrigin + '/api/elearning/expeditions', { headers: AUTH, data: Model.createExpeditionPreset('blank', 'Meenemen', 'nl') })).json();
  const saved = async () => (await (await request.get(academyOrigin + '/api/elearning/expeditions/' + expedition.id, { headers: AUTH })).json()).expedition.startPage.takeaway;
  await page.goto(academyOrigin + '/expedities/' + expedition.id + '/bewerken');
  await page.getByRole('button', { name: 'Eindkaarten', exact: true }).click();
  const cards = page.locator('.ec-card');
  await expect(cards).toHaveCount(5);
  await expect.poll(() => cards.locator('img').evaluateAll(images => images.map(image => image.naturalWidth)), { timeout: 10_000 }).toEqual([1080, 1080, 1080, 1080, 1080]);
  const before = await cards.first().locator('img').getAttribute('src');
  await page.getByLabel('Kernpunt 1').fill('Pijn is altijd echt.');
  await expect(cards.first().locator('img')).not.toHaveAttribute('src', before);
  // The title of a card is changed where it stands, and the card follows the name of the expedition.
  await cards.first().getByRole('textbox', { name: 'Titel van de kaart' }).fill('Mijn kernpunten');
  await expect(page.getByRole('textbox', { name: 'Naam boven elke kaart' })).toHaveValue('Meenemen');
  await page.locator('#el-exp-title').fill('Pijn begrijpen');
  await expect(page.getByRole('textbox', { name: 'Naam boven elke kaart' })).toHaveValue('Pijn begrijpen');
  await page.getByLabel('Titel bij meer stappen').fill('Dit ga ik doen');
  await page.locator('.ec-help').getByLabel('Naam').fill('WIJ-team');
  await expect.poll(async () => (await saved())?.help[0]?.label.nl, { timeout: 15_000 }).toBe('WIJ-team');
  // The three lines for key points are always there; only the filled one reaches the card.
  expect((await saved()).points.map(point => point.label.nl).filter(Boolean)).toEqual(['Pijn is altijd echt.']);
  expect(await saved()).toMatchObject({ titles: { points: { nl: 'Mijn kernpunten' }, plans: { nl: 'Dit ga ik doen' } } });
});

test('emphasis follows the selected words from the editor into the JPEG, paper and feedback form', async ({ academyPage: page, academyOrigin, request }) => {
  const draft = Model.createExpeditionPreset('blank', 'Meenemen', 'nl', { academy: true });
  draft.deliveryMode = 'elearning';
  draft.modules[0].steps[0].blocks = [Model.createBlock('richtext')];
  const base = academyOrigin + '/api/elearning/expeditions';
  const { expedition } = await (await request.post(base, { headers: AUTH, data: draft })).json();
  const api = base + '/' + expedition.id;
  const saved = async () => (await (await request.get(api, { headers: AUTH })).json()).expedition.startPage;
  const emphasize = async (field, fragment, shortcut) => {
    await field.focus();
    await field.evaluate((node, part) => {
      const start = node.value.indexOf(part);
      node.setSelectionRange(start, start + part.length);
    }, fragment);
    await field.press(shortcut);
  };
  await page.goto(academyOrigin + '/expedities/' + expedition.id + '/bewerken');
  await page.locator('#el-nav-end-cards').click();
  const point = page.getByLabel('Kernpunt 2');
  await point.fill('Neem elke dag voldoende tijd voor een korte wandeling en rust.');
  const preview = page.locator('.ec-preview img').first();
  await expect(preview).toHaveJSProperty('naturalWidth', 1080);
  const before = await preview.getAttribute('src');
  await emphasize(point, 'korte wandeling', 'Control+b');
  await expect(preview).not.toHaveAttribute('src', before);
  const help = page.locator('.ec-help textarea');
  await help.fill('Iedere dinsdag in het park.');
  await emphasize(help, 'dinsdag', 'Meta+i');
  await emphasize(help, 'park', 'Control+u');
  await page.locator('#el-nav-feedback').click();
  const question = page.locator('[data-field-key="startPage.feedback.clarity"]');
  await emphasize(question, 'duidelijk', 'Control+u');
  await page.getByRole('button', { name: 'Formulier bekijken' }).click();
  await expect(page.locator('.ec-feedback-preview u')).toHaveText('duidelijk');
  await expect.poll(async () => (await saved()).feedback.clarity._format?.nl).toHaveLength(1);
  const { share } = await (await request.post(api + '/sharing', {
    headers: AUTH, data: { action: 'update_public', enabled: true, collectResponses: false },
  })).json();
  await page.goto(academyOrigin + '/start/' + share.token);
  await page.locator('.xped-hero-cta-row button').click();
  await page.evaluate(() => {
    window.ink = [];
    for (const method of ['fillText', 'fillRect']) {
      const proto = CanvasRenderingContext2D.prototype;
      const draw = proto[method];
      proto[method] = function (...args) {
        if (this.canvas.width === 1080 && args[method === 'fillRect' ? 1 : 2] > 315) window.ink.push({ method, font: this.font, args });
        return draw.apply(this, args);
      };
    }
  });
  await page.getByRole('button', { name: 'Afronden', exact: true }).click();
  const pictures = page.locator('.xs-card img');
  await expect(pictures).toHaveCount(2);
  await expect(pictures.first()).toHaveAttribute('alt', /een korte wandeling en rust/);
  await expect(pictures.last()).toHaveAttribute('alt', /Iedere dinsdag in het park/);
  const ink = await page.evaluate(() => window.ink);
  expect(ink.find(line => line.args[0] === 'dinsdag')?.font).toContain('italic');
  expect(ink.find(line => String(line.args[0]).includes('wandeling'))?.font).toMatch(/bold|700/);
  const [, x, y] = ink.find(line => line.args[0] === 'park').args;
  expect(ink.some(line => line.method === 'fillRect' && line.args[0] === x && line.args[1] > y && line.args[1] < y + 14)).toBe(true);
  await expect(page.locator('.xs-print-points strong')).toHaveText('korte wandeling');
  await expect(page.locator('.xs-print-help em')).toHaveText('dinsdag');
  await expect(page.locator('.xs-print-help u')).toHaveText('park');
});

test('the editor makes only the card previews it needs and releases pictures when leaving', async ({ academyPage: page, academyOrigin, request }) => {
  const { expedition: starter } = await (await request.get(academyOrigin + '/api/academy/starters/wij-teams-live', { headers: AUTH })).json();
  const { expedition } = await (await request.post(academyOrigin + '/api/elearning/expeditions', {
    headers: AUTH, data: { ...starter, deliveryMode: 'presentation' },
  })).json();
  await page.goto(academyOrigin + '/expedities/' + expedition.id + '/bewerken');
  const open = page.getByRole('button', { name: 'Eindkaarten', exact: true });
  await expect(open).toBeVisible();
  // Count full-size JPEG encodes and live image URLs, independent of machine or network speed.
  await page.evaluate(() => {
    const active = new Set();
    const encode = HTMLCanvasElement.prototype.toBlob;
    const create = URL.createObjectURL;
    const revoke = URL.revokeObjectURL;
    let encoded = 0;
    HTMLCanvasElement.prototype.toBlob = function (...args) {
      if (this.width === 1080 && this.height === 1350 && args[1] === 'image/jpeg') encoded++;
      return encode.apply(this, args);
    };
    URL.createObjectURL = blob => {
      const url = create.call(URL, blob);
      if (blob.type === 'image/jpeg') active.add(url);
      return url;
    };
    URL.revokeObjectURL = url => { active.delete(url); revoke.call(URL, url); };
    window.cardWork = () => ({ encoded, active: active.size });
  });
  const work = () => page.evaluate(() => window.cardWork());
  const images = page.locator('.ec-preview img');
  const ready = () => expect.poll(() => images.evaluateAll(nodes => nodes.filter(
    image => image.complete && image.naturalWidth === 1080 && image.naturalHeight === 1350).length)).toBe(5);
  const sources = () => images.evaluateAll(nodes => nodes.map(image => image.src));
  await open.click();
  await ready();
  expect(await work()).toEqual({ encoded: 5, active: 5 });
  await page.locator('#el-nav-start-page').click();
  await expect.poll(work).toEqual({ encoded: 5, active: 0 });
  await open.click();
  await ready();
  expect(await work()).toEqual({ encoded: 5, active: 5 });
  const original = await sources();
  await page.getByLabel('Kernpunt 1').fill('Mijn eerste punt');
  await expect(images.first()).not.toHaveAttribute('src', original[0]);
  await ready();
  expect((await sources()).slice(1)).toEqual(original.slice(1));
  expect(await work()).toEqual({ encoded: 6, active: 5 });
  // The expedition name is printed on every card.
  const edited = await sources();
  await page.getByRole('textbox', { name: 'Naam boven elke kaart' }).fill('Onze bijeenkomst');
  await expect.poll(async () => (await sources()).filter((src, index) => src !== edited[index]).length).toBe(5);
  await ready();
  expect(await work()).toEqual({ encoded: 11, active: 5 });
});

test('the step card says step or steps and uses the title of the author', async ({ academyPage: page, academyOrigin }) => {
  await page.goto(academyOrigin + '/doe-mee');
  await page.addScriptTag({ url: '/static/js/academy-summary-card.js' });
  const headings = await page.evaluate(async () => {
    const heading = async (items, titles) => (await window.XpedSummaryCard.makeCards({ title: 'Titel', lang: 'nl', plan: { items }, titles }))[0].heading;
    return [await heading(['Wandelen']), await heading(['Wandelen', 'Slapen']), await heading(['Wandelen', 'Slapen'], { plans: 'Dit ga ik doen' })];
  });
  expect(headings).toEqual(['Mijn stap', 'Mijn stappen', 'Dit ga ik doen']);
});

for (const width of [360, 390]) {
  test('a course on a phone of ' + width + ' px keeps its words whole and its buttons on one line', async ({ academyPage: page, academyOrigin, request }) => {
    const { expedition: starter } = await (await request.get(academyOrigin + '/api/academy/starters/bedrijven-fysiek', { headers: AUTH })).json();
    const { expedition } = await (await request.post(academyOrigin + '/api/elearning/expeditions', { headers: AUTH, data: starter })).json();
    const { share } = await (await request.post(academyOrigin + '/api/elearning/expeditions/' + expedition.id + '/sharing', { headers: AUTH, data: { action: 'update_public', enabled: true } })).json();
    await page.setViewportSize({ width, height: 780 });
    await page.goto(academyOrigin + '/start/' + share.token);
    // The picture of the start page is large enough to see.
    await expect.poll(async () => (await page.locator('.xped-hero-art img').boundingBox()).height).toBeGreaterThan(110);
    await page.getByRole('button', { name: /^Start/ }).first().click();
    let seenBalance = false;
    for (let step = 0; step < 30; step++) {
      const wrong = await page.evaluate(() => {
        const visible = node => node.getClientRects().length;
        const found = [];
        if (document.documentElement.scrollWidth > innerWidth) found.push('the page scrolls sideways');
        // No name on the balance is cut in the middle of a word: every word fits its own line.
        document.querySelectorAll('.xb-tile-name').forEach(node => {
          if (!visible(node)) return;
          const range = document.createRange(), text = node.firstChild;
          for (const match of text.data.matchAll(/[^\s/-]+/g)) {
            range.setStart(text, match.index);
            range.setEnd(text, match.index + match[0].length);
            if (range.getClientRects().length > 1) found.push(match[0] + ' is cut');
          }
        });
        // A tab or a footer button that wraps is higher than one line.
        document.querySelectorAll('.xb-tab, .el-player-nav .xped-btn').forEach(node => { if (visible(node) && node.offsetHeight > 56) found.push(node.textContent.trim() + ' wraps'); });
        const footer = [...document.querySelectorAll('.el-player-nav .xped-btn')].filter(visible).map(node => Math.round(node.getBoundingClientRect().top));
        if (new Set(footer).size > 1) found.push('the footer buttons are under each other');
        return found;
      });
      expect(wrong, await page.locator('h1').first().textContent()).toEqual([]);
      if (await page.locator('.xb-tab').count()) {
        seenBalance = true;
        await page.locator('.xb-tile').filter({ visible: true }).first().click();
        await page.locator('.xb-sheet.is-open .xb-score').nth(2).click();
      }
      const next = page.getByRole('button', { name: /^(Volgende|Door naar|Afronden)/ }).filter({ visible: true });
      if (!await next.count()) break;
      await next.last().click();
    }
    expect(seenBalance).toBe(true);
    await expect(page.getByRole('button', { name: 'Bewaar als PDF' })).toBeVisible();
    // The balance on the last page says which side is which, next to a list with the names.
    await expect(page.locator('.el-summary-section .xped-balance-figure').first()).toContainText('Belastbaarheid');
  });
}
