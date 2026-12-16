const { test, expect } = require('./helpers/academy-service');
const { createRequire } = require('node:module');

const Model = createRequire(__filename)('../static/js/elearning-model.js');
const AUTH = { Authorization: 'Bearer academy-preview-token' };

/* The contrast of the text colour of each element with the background of the nearest box that has one. */
const contrasts = (page, selector) => page.locator(selector).evaluateAll(nodes => nodes.map(node => {
  const rgb = value => value.match(/[\d.]+/g).slice(0, 3).map(Number);
  const light = channels => channels.map(value => { const c = value / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; })
    .reduce((sum, c, index) => sum + c * [0.2126, 0.7152, 0.0722][index], 0);
  let ground = node;
  while (ground && /rgba\(.*, 0\)|transparent/.test(getComputedStyle(ground).backgroundColor)) ground = ground.parentElement;
  const [one, two] = [light(rgb(getComputedStyle(node).color)), light(rgb(getComputedStyle(ground).backgroundColor))];
  return Math.round((Math.max(one, two) + 0.05) / (Math.min(one, two) + 0.05) * 100) / 100;
}));

/* What the page for paper must always be: the name of the expedition readable next to the logo, and blocks that
   never break across two sheets, with every heading inside the block of what follows it. */
async function paperProblems(page) {
  return page.evaluate(async () => {
    const found = [];
    const paper = document.querySelector('.xs-print');
    if (!paper || !paper.getClientRects().length) return ['no page for paper'];
    const visible = [...document.body.children].filter(node => node.getClientRects().length);
    if (visible.length !== 1 || visible[0] !== paper) found.push('more than the page for paper prints');
    // The words of the logo stand right of its mark; the darkest of them must stand out from the sand behind them.
    const logo = paper.querySelector('.xs-print-logo');
    await logo.decode();
    const box = logo.getBoundingClientRect();
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(box.width * 2);
    canvas.height = Math.round(box.height * 2);
    const pen = canvas.getContext('2d');
    const ground = getComputedStyle(paper.querySelector('.xs-print-masthead')).backgroundColor;
    pen.fillStyle = ground;
    pen.fillRect(0, 0, canvas.width, canvas.height);
    pen.drawImage(logo, 0, 0, canvas.width, canvas.height);
    const light = rgb => {
      const linear = rgb.map(value => { const c = value / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
      return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
    };
    const sand = light(ground.match(/\d+/g).slice(0, 3).map(Number));
    const words = pen.getImageData(Math.round(canvas.width * 0.5), 0, Math.round(canvas.width * 0.5), canvas.height).data;
    let contrast = 1;
    for (let at = 0; at < words.length; at += 4) {
      const own = light([words[at], words[at + 1], words[at + 2]]);
      contrast = Math.max(contrast, (Math.max(own, sand) + 0.05) / (Math.min(own, sand) + 0.05));
    }
    if (contrast < 4.5) found.push('the name next to the logo has a contrast of ' + contrast.toFixed(2));
    const blocks = [...paper.querySelectorAll('.xs-print-block')];
    blocks.filter(node => getComputedStyle(node).breakInside !== 'avoid').forEach(node => found.push(node.className + ' may break'));
    if (!paper.querySelector('.xs-print-masthead').matches('.xs-print-block')) found.push('the header may break');
    paper.querySelectorAll('.xs-print-heading').forEach(heading => {
      const block = heading.closest('.xs-print-block');
      if (!block || block.children.length < 2) found.push(heading.textContent + ' can stand alone at the end of a sheet');
    });
    paper.querySelectorAll('.xs-print-card, .xs-print-side, li').forEach(node => {
      if (!node.closest('.xs-print-block')) found.push(node.textContent.slice(0, 30) + ' can break');
    });
    return found;
  });
}

async function liveSession(request, origin) {
  const { expedition: starter } = await (await request.get(origin + '/api/academy/starters/wij-teams-live', { headers: AUTH })).json();
  starter.title = 'WIJ-teams 2.0 (concept)';
  const { expedition } = await (await request.post(origin + '/api/elearning/expeditions', { headers: AUTH, data: starter })).json();
  const started = await (await request.post(origin + '/api/elearning/expeditions/' + expedition.id + '/live-sessions', { headers: AUTH, data: {} })).json();
  const patch = async data => expect((await request.patch(origin + '/api/elearning/live-sessions/' + started.session.code, { headers: AUTH, data })).ok()).toBe(true);
  const index = id => started.slides.findIndex(slide => slide.blocks.some(block => block.id === id)) + 1;
  return { code: started.session.code, patch, index };
}

test('the PDF button on the phone makes a designed page for paper', async ({ academyOrigin, browser, request }) => {
  test.setTimeout(60_000);
  const live = await liveSession(request, academyOrigin);
  const context = await browser.newContext({ viewport: { width: 390, height: 664 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  try {
    await page.goto(academyOrigin + '/doe-mee/' + live.code);
    await page.getByRole('button', { name: 'Doe mee' }).tap();
    await live.patch({ currentSlideIndex: live.index('blk_11_1') });
    await page.locator('.xb-panel.is-active .xb-tile').filter({ hasText: 'Slecht slapen' }).click();
    await page.locator('.xb-sheet.is-open .xb-score').nth(4).click();
    await expect(page.locator('#xl-status-text')).toContainText('Verstuurd');
    await live.patch({ status: 'ended' });
    await expect(page.locator('.xl-ended-card')).toBeVisible({ timeout: 8000 });
    await expect(page.locator('.xl-ended-cards .xs-card')).not.toHaveCount(0, { timeout: 15_000 });
    await page.evaluate(() => { window.print = () => {}; });
    await page.getByRole('button', { name: 'Bewaar als PDF' }).tap();
    await page.emulateMedia({ media: 'print' });
    const paper = page.locator('.xs-print');
    await expect(paper.getByRole('heading', { level: 1 })).toHaveText('WIJ-teams 2.0 (concept)');
    await expect(paper.locator('.xs-print-side[data-side="load"] li')).toHaveText(['Slecht slapen, 5 van 5']);
    // Paper cannot be clicked: the post has a code to scan, and in a PDF its title can still be tapped.
    await expect(paper.locator('.xs-print-tip')).toHaveCount(1);
    await expect(paper.locator('.xs-print-tip').getByRole('img', { name: /opent Instagram/ })).toBeVisible();
    await expect(paper.locator('.xs-print-tip a')).toHaveAttribute('href', /^https:\/\/www\.instagram\.com\/p\/[\w-]+\/$/);
    await expect(page.locator('.xl-ended-card')).toBeHidden();
    expect(await paperProblems(page)).toEqual([]);
  } finally { await context.close(); }
});

/* The owner's own session: three points, one item on the balance, three short answers and three places for help. */
async function standardPage(page, request, origin, options = {}) {
  const { expedition: starter } = await (await request.get(origin + '/api/academy/starters/wij-teams-live', { headers: AUTH })).json();
  const block = starter.modules.flatMap(station => station.steps).flatMap(step => step.blocks).find(item => item.type === 'balance_scale');
  await page.goto(origin + '/doe-mee');
  await page.addScriptTag({ url: '/static/js/academy-summary-card.js' });
  await page.waitForFunction(() => window.XpedBalance && window.XpedSummaryCard);
  await page.evaluate(({ block, takeaway, scores, colors }) => {
    const loc = value => (value && typeof value === 'object' ? value.nl || '' : value || '');
    const Balance = window.XpedBalance;
    const value = { _v: 2, ...scores };
    const balance = { sides: Balance.sidesOf(block.data, value, loc), colors: colors || block.data.colors, otherColor: block.data.otherColor, style: Balance.styleOf(block.data),
      tips: Balance.tips(block, value, loc, 'nl'), titles: { load: 'Belasting', resource: 'Belastbaarheid' } };
    document.querySelector('main').replaceChildren(window.XpedSummaryCard.panel(Object.assign(window.XpedSummaryCard.takeaway({ takeaway }, loc), {
      title: 'WIJ-teams 2.0 (concept)', lang: 'nl', balance, answers: [
        { heading: 'Aan welk woord denk je als je pijn hoort?', items: ['Ik heb een nieuwe telefoon'] },
        { heading: 'Waarom denk je dat mensen pijn voelen?', items: ['Allebei kan'] },
        { heading: 'Meer pijn betekent altijd meer schade in je lichaam.', items: ['Fabel'] },
      ],
    })));
  }, { block, takeaway: starter.startPage.takeaway, scores: options.scores || { fac_slaap: 3 }, colors: options.colors || null });
  // The page for paper is made as soon as the cards are ready, so its pictures have loaded before anybody prints.
  await expect(page.locator('.xs-print')).toHaveCount(1, { timeout: 15_000 });
  // The sheet is laid out in its own fonts, never in the fallback ones.
  await page.emulateMedia({ media: 'print' });
  expect(await page.evaluate(async () => {
    const faces = ['400 10pt "General Sans"', '700 10pt "General Sans"', '700 10pt Nohemi'];
    await Promise.all(faces.map(face => document.fonts.load(face)));
    await document.fonts.ready;
    await Promise.all([...document.querySelectorAll('.xs-print img')].map(image => image.decode().catch(() => {})));
    return faces.filter(face => !document.fonts.check(face));
  })).toEqual([]);
}
const sheets = pdf => (pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;

test('a standard session fits one A4 sheet upright and two sideways', async ({ academyPage: page, academyOrigin, request }) => {
  await standardPage(page, request, academyOrigin);
  expect(sheets(await page.pdf({ format: 'A4' }))).toBe(1);
  expect(sheets(await page.pdf({ format: 'A4', landscape: true }))).toBe(2);
  expect(await paperProblems(page)).toEqual([]);
  // The white side titles sit in the middle of their columns, on the colours of the sides.
  const headings = page.locator('.xs-print-side-title');
  expect(await headings.evaluateAll(titles => titles.map(title => getComputedStyle(title).backgroundColor))).toEqual(['rgb(176, 69, 60)', 'rgb(15, 122, 92)']);
  for (const heading of await headings.all()) {
    await expect(heading).toHaveCSS('color', 'rgb(255, 255, 255)');
    await expect(heading).toHaveCSS('font-weight', '400');
    expect(await heading.evaluate(title => {
      const box = title.getBoundingClientRect();
      const column = title.parentElement.getBoundingClientRect();
      return Math.abs(box.left + box.width / 2 - column.left - column.width / 2);
    })).toBeLessThan(1);
  }
});

test('the browser\'s own print command prints the page of the cards on the screen, and nothing once they are gone', async ({ academyPage: page, academyOrigin, request }) => {
  await standardPage(page, request, academyOrigin);
  // A browser asks for the page before it switches to print.
  await page.emulateMedia({ media: 'screen' });
  await page.evaluate(() => document.querySelector('.xs-print').remove());
  await page.evaluate(() => dispatchEvent(new Event('beforeprint')));
  await expect(page.locator('.xs-print')).toHaveCount(1);
  await page.evaluate(() => document.querySelector('.xs-panel').remove());
  await page.evaluate(() => dispatchEvent(new Event('beforeprint')));
  await expect(page.locator('.xs-print')).toHaveCount(0);
});

test('without the code maker every post shows its address on paper', async ({ academyPage: page, academyOrigin, request }) => {
  await page.route(/qrcode.*\.js|elearning-qr.*\.js/, route => route.abort());
  await standardPage(page, request, academyOrigin, { scores: { fac_slaap: 5, fac_wandelen: 4 } });
  await page.emulateMedia({ media: 'print' });
  const tips = page.locator('.xs-print-tip');
  await expect(tips).toHaveCount(2);
  await expect(tips.locator('.xs-print-qr')).toHaveCount(0);
  await expect(tips.locator('.xs-print-tip-address')).toHaveText([/^Kijk op instagram\.com\/p\/[\w-]+$/, /^Kijk op instagram\.com\/p\/[\w-]+$/]);
  await expect(page.locator('.xs-print-footnote')).toHaveCount(0);
});

test('light colours an author picks for the sides are darkened until the white text reads well', async ({ academyPage: page, academyOrigin, request }) => {
  await standardPage(page, request, academyOrigin, { colors: { loadText: '#f27874', resourceText: '#7fe3c4' } });
  const titles = await contrasts(page, '.xs-print-side-title');
  expect(titles).toHaveLength(2);
  for (const ratio of titles) expect(ratio).toBeGreaterThanOrEqual(4.5);
});

test.describe('a learner who reads in the dark appearance', () => {
  test.use({ colorScheme: 'dark' });

  test('still gets dark ink on light paper', async ({ academyPage: page, academyOrigin, request }) => {
    const draft = Model.createExpeditionPreset('blank', 'Begrijp je pijn', 'nl');
    draft.startPage.takeaway = { points: [], note: { nl: '', de: '', en: '' },
      help: [{ id: 'help_1', label: { nl: 'Huisarts', de: '', en: '' }, detail: { nl: 'Praat met je huisarts als je pijn langer blijft.', de: '', en: '' }, contact: 'voorbeeld.nl' }] };
    draft.modules[0].steps[0].blocks = [Model.createBlock('reflection')];
    const { expedition } = await (await request.post(academyOrigin + '/api/elearning/expeditions', { headers: AUTH, data: draft })).json();
    const { share } = await (await request.post(academyOrigin + '/api/elearning/expeditions/' + expedition.id + '/sharing', {
      headers: AUTH, data: { action: 'update_public', enabled: true, collectResponses: false } })).json();
    await page.goto(academyOrigin + '/start/' + share.token);
    await expect(page.locator('body')).toHaveAttribute('data-learner-appearance', 'dark');
    await page.getByRole('button', { name: 'Start de xPEDitie' }).click();
    await page.locator('.xped-block-reflection textarea').fill('Kleine stappen helpen.');
    await page.getByRole('button', { name: 'Afronden', exact: true }).click();
    await expect(page.locator('.xs-print')).toHaveCount(1, { timeout: 15_000 });
    await page.emulateMedia({ media: 'print' });
    for (const selector of ['.xs-print-title', '.xs-print-heading', '.xs-print-card-title', '.xs-print-card-text', '.xs-print-contact', '.xs-print-date']) {
      for (const ratio of await contrasts(page, selector)) expect(ratio, selector).toBeGreaterThanOrEqual(4.5);
    }
    // The line under a heading stays the xPED blue, not the light blue of the dark appearance.
    expect(await page.locator('.xs-print-heading').first().evaluate(node => getComputedStyle(node, '::after').backgroundColor)).toBe('rgb(0, 122, 204)');
  });
});
