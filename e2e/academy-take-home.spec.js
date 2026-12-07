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

  test('the save button keeps working when the share screen never answers', async ({ academyPage: page, academyOrigin, request }) => {
    await page.addInitScript(() => {
      window.shared = [];
      navigator.canShare = () => true;
      navigator.share = data => { window.shared.push(data.files.map(file => file.type)); return new Promise(() => {}); };
    });
    await finishedCourse(page, request, academyOrigin);
    const save = page.getByRole('button', { name: 'Bewaar in je foto’s' });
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
