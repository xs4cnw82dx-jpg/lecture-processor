const { test, expect } = require('./helpers/academy-service');
const { createRequire } = require('node:module');

const Model = createRequire(__filename)('../static/js/elearning-model.js');
const AUTH = { Authorization: 'Bearer academy-preview-token' };
const text = nl => ({ nl, de: '', en: '' });
const TITLE = 'Begrijp je pijn stap voor stap met een bijzonder lange titel die toch moet passen';

async function finishedCourse(page, request, origin) {
  const draft = Model.createExpeditionPreset('blank', 'Meenemen', 'nl');
  draft.startPage.title = text(TITLE);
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
  for (const chip of await page.locator('.xb-panel .xb-chip').all()) await chip.dispatchEvent('click');
  await page.getByRole('button', { name: 'Afronden & samenvatting' }).click();
  await expect(page.locator('.xs-card')).toHaveCount(3, { timeout: 15_000 });
  return created.expedition;
}

test('every card has one fixed size and nothing the learner chose is left out', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await finishedCourse(page, request, academyOrigin);
  const pictures = await page.locator('.xs-card img').evaluateAll(images => images.map(image => ({ size: [image.naturalWidth, image.naturalHeight], alt: image.alt })));
  expect(pictures.map(picture => picture.size)).toEqual([[1080, 1350], [1080, 1350], [1080, 1350]]);
  const chosen = course.modules[0].steps[0].blocks[0].data.factors.filter(factor => !factor.hidden);
  expect(chosen.filter(factor => !pictures[1].alt.includes(factor.label.nl))).toEqual([]);
  expect(pictures[2].alt).toContain('voorbeeld.nl');
  // The page for paper or PDF has the same content as real text, under the title of the start page.
  await page.evaluate(() => { window.print = () => {}; });
  await page.getByRole('button', { name: 'Bewaar als PDF' }).click();
  await page.emulateMedia({ media: 'print' });
  const paper = page.locator('.xs-print');
  await expect(paper.getByRole('heading', { level: 1 })).toHaveText(TITLE);
  await expect(paper).toContainText('Je alarm kan te gevoelig staan.');
  await expect(paper.getByRole('listitem')).toHaveCount(3 + chosen.length);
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
    expect(await page.evaluate(() => window.shared)).toEqual([['image/jpeg', 'image/jpeg', 'image/jpeg'], ['image/jpeg', 'image/jpeg']]);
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
  await cards.first().getByRole('button', { name: 'Kernpunt toevoegen' }).click();
  await page.getByLabel('Kernpunt 1').fill('Pijn is altijd echt.');
  await expect(cards.first().locator('img')).not.toHaveAttribute('src', before);
  await page.getByLabel('Titel bij meer stappen').fill('Dit ga ik doen');
  await page.locator('.ec-card').nth(3).getByRole('button', { name: 'Hulp toevoegen' }).click();
  await page.locator('.ec-help').getByLabel('Naam').fill('WIJ-team');
  await expect.poll(async () => (await saved())?.help[0]?.label.nl, { timeout: 15_000 }).toBe('WIJ-team');
  expect(await saved()).toMatchObject({ points: [{ label: { nl: 'Pijn is altijd echt.' } }], titles: { plans: { nl: 'Dit ga ik doen' } } });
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
