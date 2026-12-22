// "Instagram-posts": every item of a balance with the post people see on their end card after a high score.
const { test, expect } = require('./helpers/academy-service');
const { createRequire } = require('node:module');

const Model = createRequire(__filename)('../static/js/elearning-model.js');
const AUTH = { Authorization: 'Bearer academy-preview-token' };
const post = (code, date, nl, de, words) => ({
  shortcode: code, url: 'https://www.instagram.com/xpeditie.pijn/p/' + code + '/', date, title_nl: nl, title_de: de, topics: [], words: words.split(' '),
});
const POSTS = [
  post('Cwandel01', '2026-11-09', 'Wandelen in het bos', 'Waldspaziergang', 'wandel natuur spazier'),
  post('Cbegrip01', '2026-10-30', 'Open zijn over pijn', 'Offen über Schmerz sprechen', 'begrip verstandnis'),
  post('Cslaap001', '2026-06-01', 'Als pijn je wakker houdt', 'Wenn Schmerz Sie wach hält', 'slaap slape schlaf nacht'),
];
const text = (nl, de = '') => ({ nl, en: nl, de });

async function createCourse(request, origin, change) {
  const draft = Model.createExpeditionPreset('blank', 'Weegschaal', 'nl');
  const balance = Object.assign(Model.createBlock('balance_scale'), { id: 'blk_balance' });
  balance.data.factors = [['sleep', 'Slecht slapen', 'load', 'bio'], ['busy', 'Drukke dagen', 'load', 'social'],
    ['others', 'Weinig begrip van anderen', 'load', 'social'], ['walk', 'Wandelen', 'resource', 'bio']]
    .map(([id, name, category, domain]) => ({ id, label: text(name), category, domain }));
  draft.modules[0].steps[0].blocks = [balance];
  if (change) change(balance.data, draft);
  const response = await request.post(origin + '/api/elearning/expeditions', { headers: AUTH, data: draft });
  expect(response.ok(), await response.text()).toBe(true);
  return (await response.json()).expedition;
}

async function openEditor(page, origin, course, posts = POSTS) {
  await page.route(url => url.pathname.endsWith('/static/data/xped-instagram-posts.json'), route => (
    posts ? route.fulfill({ json: posts }) : route.fulfill({ status: 500, body: 'unavailable' })));
  await page.goto(origin + '/expedities/' + course.id + '/bewerken?module=' + course.modules[0].id + '&step=' + course.modules[0].steps[0].id);
  const toggle = page.locator('.el-canvas-block-wrap').first().locator('.el-block-properties');
  if (await toggle.getAttribute('aria-pressed') === 'false') await toggle.click();
  const settings = page.locator('#el-inspector-body');
  return { settings, open: settings.getByRole('button', { name: 'Instagram-posts' }) };
}
async function openPosts(page, origin, course, posts) {
  const { settings, open } = await openEditor(page, origin, course, posts);
  await open.click();
  const dialog = page.getByRole('dialog', { name: 'Items van de weegschaal' });
  await expect(dialog.getByRole('tab', { name: 'Instagram-posts' })).toHaveAttribute('aria-selected', 'true');
  return { settings, open, dialog, item: name => dialog.getByRole('listitem').filter({ has: page.getByText(name, { exact: true }) }) };
}
// The posts of the saved course: item, code and title.
async function savedPosts(request, origin, course) {
  const response = await request.get(origin + '/api/elearning/expeditions/' + course.id, { headers: AUTH });
  const { factors } = (await response.json()).expedition.modules[0].steps[0].blocks[0].data;
  return factors.filter(factor => factor.post).map(factor => [factor.id, factor.post, factor.postTitle]);
}
const saved = (request, origin, course) => expect.poll(() => savedPosts(request, origin, course), { timeout: 15_000 });

test('an author picks a post per item, with the posts that fit first', async ({ academyPage: page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const course = await createCourse(request, academyOrigin);
  const { settings, open } = await openEditor(page, academyOrigin, course);
  // The settings have one button and the count, not a field per item.
  await expect(settings.getByText('Posts gekozen: 0 van 4 items')).toBeVisible();
  await expect(settings.getByRole('button', { name: /^Instagram-post/ })).toHaveCount(1);
  await expect(open).toHaveAccessibleDescription('Posts gekozen: 0 van 4 items');
  await open.click();
  const dialog = page.getByRole('dialog', { name: 'Items van de weegschaal' });
  await expect(dialog.getByText('Deelnemers die een item een 4 of 5 geven, zien de post op hun eindkaart.', { exact: false })).toBeVisible();
  await expect(dialog.getByRole('listitem')).toHaveCount(4);

  // Posts that fit the name of the item stand first; the others stay below.
  const pick = dialog.getByRole('button', { name: 'Kies een post: Slecht slapen' });
  await expect(pick).toBeFocused();
  await pick.press('Enter');
  await expect(dialog.getByRole('searchbox', { name: 'Zoek een post' })).toBeFocused();
  await expect(dialog.getByRole('heading', { name: 'Past bij dit item' })).toBeVisible();
  const choices = dialog.locator('.el-posts-choice');
  await expect(choices).toHaveText([/^Als pijn je wakker houdt/, /^Wandelen in het bos/, /^Open zijn over pijn/]);
  await choices.first().click();
  const sleep = dialog.getByRole('listitem').filter({ hasText: 'Slecht slapen' });
  await expect(sleep).toContainText('Als pijn je wakker houdt');
  const view = sleep.getByRole('link', { name: 'Bekijk post' });
  await expect(view).toHaveAttribute('href', 'https://www.instagram.com/xpeditie.pijn/p/Cslaap001/');
  await expect(view).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(view).toHaveAttribute('target', '_blank');
  // The choice closes and the keyboard is back at the item.
  await expect(dialog.getByRole('button', { name: 'Andere post: Slecht slapen' })).toBeFocused();
  await expect(dialog.getByRole('searchbox')).toHaveCount(0);

  // An item without a post that fits has them all; searching narrows them in both languages.
  await dialog.getByRole('button', { name: 'Kies een post: Drukke dagen' }).click();
  await expect(dialog.getByRole('heading', { name: 'Past bij dit item' })).toHaveCount(0);
  await expect(choices).toHaveCount(3);
  await dialog.getByRole('searchbox').fill('waldspa');
  await expect(choices).toHaveText([/^Wandelen in het bos/]);
  await dialog.getByRole('searchbox').fill('fietsen');
  await expect(dialog.getByText('Geen post gevonden.', { exact: false })).toBeVisible();
  await dialog.getByRole('searchbox').fill('open');
  await choices.first().click();
  await saved(request, academyOrigin, course).toEqual([
    ['sleep', 'Cslaap001', { nl: 'Als pijn je wakker houdt', en: 'Als pijn je wakker houdt', de: 'Wenn Schmerz Sie wach hält' }],
    ['busy', 'Cbegrip01', { nl: 'Open zijn over pijn', en: 'Open zijn over pijn', de: 'Offen über Schmerz sprechen' }],
  ]);

  // "Geen post" takes the post away again.
  await dialog.getByRole('button', { name: 'Andere post: Drukke dagen' }).click();
  await dialog.getByRole('button', { name: 'Geen post', exact: true }).click();
  await saved(request, academyOrigin, course).toEqual([['sleep', 'Cslaap001', expect.anything()]]);
  await dialog.getByRole('button', { name: 'Sluiten' }).click();
  await expect(open).toBeFocused();
  await expect(settings.getByText('Posts gekozen: 1 van 4 items')).toBeVisible();
});

test('a click anywhere on a line opens and closes the choice of a post', async ({ academyPage: page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 1440, height: 700 });
  const course = await createCourse(request, academyOrigin, data => {
    Object.assign(data.factors[0], { post: 'Cslaap001', postTitle: text('Als pijn je wakker houdt') });
  });
  const { dialog, item } = await openPosts(page, academyOrigin, course);
  const search = dialog.getByRole('searchbox', { name: 'Zoek een post' });
  const name = label => item(label).getByText(label, { exact: true });
  await name('Slecht slapen').click();
  await expect(search).toBeFocused();
  await expect(item('Slecht slapen').getByRole('button', { name: /^Andere post/ })).toHaveAttribute('aria-expanded', 'true');
  // In the choice itself a click closes nothing.
  await dialog.getByRole('heading', { name: 'Past bij dit item' }).click();
  await expect(search).toBeVisible();
  await name('Slecht slapen').click();
  await expect(search).toHaveCount(0);
  await expect(item('Slecht slapen').getByRole('button', { name: /^Andere post/ })).toBeFocused();

  // Another line opens in place of the first and stays under the pointer.
  await name('Slecht slapen').click();
  await name('Wandelen').scrollIntoViewIfNeeded();
  const before = (await name('Wandelen').boundingBox()).y;
  await item('Wandelen').getByText('Geen post').click();
  await expect(search).toHaveCount(1);
  await expect(item('Wandelen').getByRole('searchbox')).toBeVisible();
  const box = await name('Wandelen').boundingBox();
  expect(box.y).toBeGreaterThan(0);
  expect(box.y).toBeLessThanOrEqual(before + 1);
  await name('Wandelen').click();
  await expect(search).toHaveCount(0);

  // The dot and the link to the post keep their own work.
  await item('Slecht slapen').getByRole('button', { name: /^Categorie van Slecht slapen wijzigen/ }).click();
  await expect(page.getByRole('menuitemradio', { name: 'Lichaam' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(search).toHaveCount(0);
});

test('a post of the author’s own reaches the end card of a participant', async ({ academyPage: page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const course = await createCourse(request, academyOrigin);
  const { dialog, item } = await openPosts(page, academyOrigin, course);
  await dialog.getByRole('button', { name: 'Kies een post: Drukke dagen' }).click();
  await dialog.getByText('Eigen post toevoegen').click();
  const link = dialog.getByRole('textbox', { name: 'Link naar de post' });
  const use = dialog.getByRole('button', { name: 'Deze post gebruiken' });
  for (const [wrong, problem] of [
    ['', 'Plak de link naar één post'], ['https://www.instagram.com/xpeditie.pijn/', 'Plak de link naar één post'],
    ['https://example.com/p/DrukDagen1/', 'Plak de link naar één post'], ['https://www.instagram.com/share/p/BAabcDEF12', 'Plak de link naar één post'],
    ['https://www.instagram.com/iemandanders/p/DrukDagen1/', 'Deze post is van een ander account.'],
  ]) {
    await link.fill(wrong);
    await use.click();
    await expect(link).toHaveAccessibleDescription(new RegExp(problem));
    await expect(link).toBeFocused();
  }
  await link.fill('https://www.instagram.com/xpeditie.pijn/reel/DrukDagen1/?igsh=abc');
  await use.click();
  // The head of the dialog stays in view while the author works further down.
  await expect(dialog.getByRole('button', { name: 'Sluiten' })).toBeInViewport({ ratio: 1 });
  const title = dialog.getByRole('textbox', { name: 'Titel op de eindkaart (NL)' });
  await expect(title).toHaveAccessibleDescription(/Typ een titel/);
  await title.fill('Rust in een drukke week');
  await dialog.getByRole('textbox', { name: 'Titel op de eindkaart (DE)' }).fill('Ruhe in einer vollen Woche');
  await use.click();
  await expect(item('Drukke dagen')).toContainText('Rust in een drukke week');
  await saved(request, academyOrigin, course).toEqual([['busy', 'DrukDagen1', { nl: 'Rust in een drukke week', en: '', de: 'Ruhe in einer vollen Woche' }]]);

  // The next item can use the same post; a new title counts for both.
  await dialog.getByRole('button', { name: 'Kies een post: Weinig begrip van anderen' }).click();
  await dialog.getByRole('button', { name: /^Rust in een drukke week/ }).click();
  await dialog.getByRole('button', { name: 'Andere post: Weinig begrip van anderen' }).click();
  await expect(link).toHaveValue('https://www.instagram.com/p/DrukDagen1/');
  await title.fill('Rust op drukke dagen');
  await use.click();
  await saved(request, academyOrigin, course).toEqual(['busy', 'others'].map(id => [id, 'DrukDagen1', expect.objectContaining({ nl: 'Rust op drukke dagen' })]));

  // The link of a post in the list takes the titles of the list.
  await dialog.getByRole('button', { name: 'Kies een post: Wandelen' }).click();
  await dialog.getByText('Eigen post toevoegen').click();
  await link.fill('instagram.com/p/Cwandel01');
  await use.click();
  await expect(item('Wandelen')).toContainText('Wandelen in het bos');

  // A participant who gives the item a 5 gets the link with the author's title.
  const { share } = await (await request.post(academyOrigin + '/api/elearning/expeditions/' + course.id + '/sharing', {
    headers: AUTH, data: { action: 'update_public', enabled: true, collectResponses: false } })).json();
  await page.goto(academyOrigin + '/start/' + share.token);
  await page.getByRole('button', { name: 'Start de xPEDitie' }).click();
  await page.getByRole('button', { name: 'Drukke dagen, nog geen score' }).click();
  await page.locator('.xb-sheet.is-open').getByRole('radio', { name: '5' }).check();
  await page.getByRole('button', { name: 'Afronden', exact: true }).click();
  await expect(page.getByRole('link', { name: 'Rust op drukke dagen, opent Instagram' })).toHaveAttribute('href', 'https://www.instagram.com/p/DrukDagen1/', { timeout: 15_000 });
});

test('the overview keeps chosen posts when the list cannot be loaded, and opens from the end cards', async ({ academyPage: page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  const course = await createCourse(request, academyOrigin, data => {
    data.scaleStyle = 'classic';
    Object.assign(data.factors[0], { post: 'Cslaap001', postTitle: { nl: 'Als pijn je wakker houdt', en: '', de: 'Wenn Schmerz Sie wach hält' } });
    data.factors[3].hidden = true;
  });
  const { dialog, item, settings } = await openPosts(page, academyOrigin, course, null);
  await expect(dialog.getByRole('status').filter({ hasText: 'De lijst met posts kon niet worden geladen. Een gekozen post blijft bewaard.' })).toBeVisible();
  await expect(dialog.getByText('Deelnemers die een item op ‘veel’ zetten', { exact: false })).toBeVisible();
  await expect(item('Slecht slapen')).toContainText('Als pijn je wakker houdt');
  await expect(item('Slecht slapen').getByRole('link', { name: 'Bekijk post' })).toHaveAttribute('href', 'https://www.instagram.com/p/Cslaap001/');
  await expect(item('Wandelen')).toContainText('Verborgen');
  // Escape closes the choice first, then the dialog.
  await dialog.getByRole('button', { name: 'Kies een post: Drukke dagen' }).click();
  await expect(dialog.getByText('Eigen post toevoegen')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog.getByRole('button', { name: 'Kies een post: Drukke dagen' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  // A hidden item no longer counts.
  await expect(settings.getByText('Posts gekozen: 1 van 3 items')).toBeVisible();

  await page.getByRole('button', { name: 'Eindkaarten', exact: true }).click();
  const choose = settings.getByRole('button', { name: 'Posts kiezen' });
  await choose.click();
  await expect(dialog.getByRole('tab', { name: 'Instagram-posts' })).toHaveAttribute('aria-selected', 'true');
  // The other tabs have the fixed words and the items; the arrow keys switch too.
  await dialog.getByRole('tab', { name: 'Instagram-posts' }).focus();
  await page.keyboard.press('ArrowLeft');
  await expect(dialog.getByRole('tab', { name: 'Teksten' })).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(dialog.getByRole('tab', { name: 'Items' })).toBeFocused();
  await dialog.locator('tbody tr.el-items-row').first().getByRole('textbox', { name: 'Item' }).fill('Slecht slapen door pijn');
  await dialog.getByRole('tab', { name: 'Instagram-posts' }).click();
  await expect(item('Slecht slapen door pijn')).toContainText('Als pijn je wakker houdt');
  await dialog.getByRole('button', { name: 'Sluiten' }).click();
  await expect(choose).toBeFocused();
});

test('on a phone the posts fit, and someone else editing leaves them to read', async ({ academyPage: page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const course = await createCourse(request, academyOrigin, data => {
    Object.assign(data.factors[0], { post: 'Cslaap001', postTitle: text('Als pijn je wakker houdt') });
  });
  const base = academyOrigin + '/api/elearning/expeditions/' + course.id;
  expect((await request.post(base + '/sharing', { headers: AUTH, data: { action: 'add_member', email: 'editor@example.test', role: 'edit' } })).ok()).toBe(true);
  const { dialog, item } = await openPosts(page, academyOrigin, course);
  await dialog.getByRole('button', { name: 'Kies een post: Weinig begrip van anderen' }).click();
  await dialog.getByText('Eigen post toevoegen').click();
  const layout = await dialog.evaluate(node => ({
    wide: node.scrollWidth > node.clientWidth || document.documentElement.scrollWidth > window.innerWidth,
    small: Array.from(node.querySelectorAll('.el-posts :is(button, a, input, summary)')).filter(control => control.getClientRects().length)
      .map(control => [control.textContent || control.type, Math.round(control.getBoundingClientRect().height)]).filter(([, height]) => height < 44),
  }));
  expect(layout).toEqual({ wide: false, small: [] });

  // A colleague takes over just as the save arrives.
  await page.route(base, async route => {
    const taken = await request.post(base + '/lease', {
      headers: { Authorization: 'Bearer academy-preview-editor', 'X-Elearning-Session': 'ses_colleague_tab' }, data: { action: 'acquire', takeover: true },
    });
    expect((await taken.json()).granted).toBe(true);
    await route.continue();
  }, { times: 1 });
  await dialog.getByRole('button', { name: /^Open zijn over pijn/ }).click();
  await expect(dialog.locator('.ac-notice').filter({ hasText: 'editor bewerkt deze expeditie' })).toBeVisible();
  await expect(dialog.getByRole('button', { name: /^(Kies een|Andere) post/ })).toHaveCount(0);
  await expect(item('Slecht slapen')).toContainText('Als pijn je wakker houdt');
  await expect(item('Slecht slapen').getByRole('link', { name: 'Bekijk post' })).toBeVisible();
  await dialog.getByRole('tab', { name: 'Items' }).click();
  await expect(dialog.locator('tbody tr.el-items-row')).toHaveCount(4);
});
