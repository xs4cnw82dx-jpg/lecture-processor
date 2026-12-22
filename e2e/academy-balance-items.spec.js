// "Items bewerken": every item of a balance in one table, in the language being edited, saved like any other edit.
const { test, expect } = require('./helpers/academy-service');
const { createRequire } = require('node:module');

const Model = createRequire(__filename)('../static/js/elearning-model.js');
const AUTH = { Authorization: 'Bearer academy-preview-token' };
const POSTS = [
  { shortcode: 'Cslaap001', url: 'https://www.instagram.com/p/Cslaap001/', date: '2024-02-11', title_nl: 'Slaap en pijn', title_de: 'Schlaf und Schmerz', topics: ['slaap'] },
  { shortcode: 'Cbewegen2', url: 'https://www.instagram.com/p/Cbewegen2/', date: '2024-04-03', title_nl: 'Bewegen met pijn', title_de: 'Bewegen mit Schmerz', topics: ['bewegen'] },
  ...['Piekeren', 'Werkdruk', 'Steun', 'Ontspanning', 'Angst', 'Moeheid'].map((title, index) => ({
    shortcode: 'Cpost00' + index, url: 'https://www.instagram.com/p/Cpost00' + index + '/', date: '2024-0' + (index + 5) + '-01',
    title_nl: title, title_de: title + ' DE', topics: [] })),
];

// A course with one balance of four items: two of each side. The items start without a question, end labels and a
// post of their own, so the table shows what participants see instead.
async function createCourse(request, origin, change) {
  const draft = Model.createExpeditionPreset('blank', 'Weegschaal', 'nl');
  const balance = Object.assign(Model.createBlock('balance_scale'), { id: 'blk_balance' });
  balance.data.factors = balance.data.factors.filter(factor => !factor.hidden).slice(0, 2)
    .concat(balance.data.factors.filter(factor => factor.category === 'resource').slice(0, 2))
    .map(({ question, lowLabel, highLabel, post, postTitle, ...factor }) => factor);
  if (change) change(balance.data);
  draft.modules[0].steps[0].blocks = [balance];
  const response = await request.post(origin + '/api/elearning/expeditions', { headers: AUTH, data: draft });
  expect(response.ok(), await response.text()).toBe(true);
  return (await response.json()).expedition;
}

async function savedBalance(request, origin, course) {
  const response = await request.get(origin + '/api/elearning/expeditions/' + course.id, { headers: AUTH });
  return (await response.json()).expedition.modules[0].steps[0].blocks[0].data;
}

async function openItems(page, origin, course, posts = POSTS) {
  await page.route(url => url.pathname.endsWith('/static/data/xped-instagram-posts.json'), route => (
    posts ? route.fulfill({ json: posts }) : route.fulfill({ status: 500, body: 'unavailable' })));
  await page.goto(origin + '/expedities/' + course.id + '/bewerken?module=' + course.modules[0].id + '&step=' + course.modules[0].steps[0].id);
  const toggle = page.locator('.el-canvas-block-wrap').first().locator('.el-block-properties');
  if (await toggle.getAttribute('aria-pressed') === 'false') await toggle.click();
  const open = page.locator('#el-inspector-body').getByRole('button', { name: 'Items bewerken' });
  await open.click();
  const dialog = page.getByRole('dialog', { name: 'Items van de weegschaal' });
  await expect(dialog).toBeVisible();
  return { dialog, open, rows: dialog.locator('tbody tr.el-items-row') };
}

// A choice of a list in a row, by the list's name and the choice.
async function choose(row, list, option) {
  await row.getByRole('button', { name: new RegExp('^' + list) }).click();
  const search = row.getByRole('combobox');
  if (await search.count()) {
    await search.fill(option);
    await search.press('Enter');
  } else {
    await row.getByRole('option', { name: option, exact: true }).click();
  }
}

test('authors edit names, questions and end labels per language, and sides and groups, in one table', async ({ academyPage: page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const course = await createCourse(request, academyOrigin, data => { data.factors[1].domain = 'coral'; });
  const { dialog, open, rows } = await openItems(page, academyOrigin, course);
  await expect(rows).toHaveCount(4);
  await expect(dialog.getByText('Elke rij is een item dat deelnemers op hun telefoon zien.', { exact: false })).toBeVisible();
  await expect(dialog.getByText('Grijze tekst is wat deelnemers zien zolang je zelf niets invult.', { exact: false })).toBeVisible();
  // The settings no longer offer a weight per item.
  await expect(page.locator('#el-inspector-body').getByText('Gewicht van factor')).toHaveCount(0);

  const first = rows.nth(0);
  const name = first.getByRole('textbox', { name: 'Item' });
  await expect(name).toBeFocused();
  await name.fill('Slecht slapen door pijn');
  const question = first.getByRole('textbox', { name: 'Vraag' });
  // Every field of a row says which item it belongs to.
  await expect(question).toHaveAccessibleDescription(/^Slecht slapen door pijn/);
  await expect(first.getByRole('button', { name: /^Kant/ })).toHaveAccessibleDescription('Slecht slapen door pijn');
  // An empty question shows what participants see instead, and says so.
  await expect(question).toHaveAttribute('placeholder', 'Hoeveel speelt dit nu mee?');
  await question.focus();
  await expect(first.getByText('Geen eigen vraag: deelnemers zien de standaardvraag van deze kant.')).toBeVisible();
  await question.fill('Hoe vaak slaap je slecht?');
  await expect(first.getByText('Geen eigen vraag', { exact: false })).toBeHidden();
  await first.getByRole('textbox', { name: 'Wat betekent 1?' }).fill('Bijna nooit');
  const high = first.getByRole('textbox', { name: 'Wat betekent 5?' });
  await high.fill('Elke nacht');
  // Enter in the last text of a row adds nothing and closes nothing.
  await high.press('Enter');
  await expect(high).toHaveValue('Elke nacht');
  await expect(dialog).toBeVisible();

  // An item from before the groups counts as Overige and keeps its colour until another group is picked.
  const second = rows.nth(1);
  await expect(second.getByRole('button', { name: /^Categorie/ })).toContainText('Overige');
  await choose(second, 'Kant', 'Belastbaarheid');
  await choose(rows.nth(2), 'Categorie', 'Overige');
  await expect(rows.nth(2).getByRole('textbox', { name: 'Vraag' })).toHaveAttribute('placeholder', 'Hoeveel helpt dit je nu?');

  // Near the limit the field says how many characters are left.
  await first.getByRole('textbox', { name: 'Wat betekent 1?' }).fill('x'.repeat(75));
  await expect(first.getByText('Nog 5 tekens')).toBeVisible();
  await first.getByRole('textbox', { name: 'Wat betekent 1?' }).fill('Bijna nooit');
  await expect(first.getByText('Nog 5 tekens')).toBeHidden();

  await expect.poll(async () => {
    const saved = await savedBalance(request, academyOrigin, course);
    return [saved.factors[0].label.nl, saved.factors[0].question?.nl, saved.factors[0].lowLabel?.nl, saved.factors[0].highLabel?.nl,
      saved.factors[1].category, saved.factors[1].domain, saved.factors[2].domain];
  }, { timeout: 15_000 }).toEqual(['Slecht slapen door pijn', 'Hoe vaak slaap je slecht?', 'Bijna nooit', 'Elke nacht', 'resource', 'coral', 'other']);

  // The same table in German: the German texts, with the Dutch ones as a hint until they are translated.
  await dialog.getByRole('button', { name: 'DE', exact: true }).click();
  await expect(dialog.getByRole('button', { name: 'DE', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(first.getByRole('textbox', { name: 'Item' })).toHaveValue('Schlecht schlafen');
  await expect(first.getByRole('textbox', { name: 'Vraag' })).toHaveValue('');
  await expect(first.getByRole('textbox', { name: 'Vraag' })).toHaveAttribute('placeholder', 'Hoe vaak slaap je slecht?');
  await expect(rows.nth(3).getByRole('textbox', { name: 'Vraag' })).toHaveAttribute('placeholder', 'Wie sehr hilft Ihnen das gerade?');
  await choose(rows.nth(1), 'Kant', 'Belastung');
  await expect(rows.nth(1).getByRole('textbox', { name: 'Vraag' })).toHaveAttribute('placeholder', 'Wie stark spielt das gerade mit?');
  await expect(rows.nth(1).getByRole('textbox', { name: 'Wat betekent 5?' })).toHaveAttribute('placeholder', 'Sehr stark');
  await first.getByRole('textbox', { name: 'Vraag' }).fill('Wie oft schlafen Sie schlecht?');
  await first.getByRole('textbox', { name: 'Wat betekent 5?' }).fill('Jede Nacht');
  await expect.poll(async () => {
    const saved = await savedBalance(request, academyOrigin, course);
    const texts = value => value && { nl: value.nl, en: value.en, de: value.de };
    return [texts(saved.factors[0].label), texts(saved.factors[0].question), saved.factors[0].highLabel?.de];
  }, { timeout: 15_000 }).toEqual([
    { nl: 'Slecht slapen door pijn', en: 'Sleeping badly', de: 'Schlecht schlafen' },
    { nl: 'Hoe vaak slaap je slecht?', en: '', de: 'Wie oft schlafen Sie schlecht?' },
    'Jede Nacht',
  ]);

  // Escape closes the table; the slide shows the new name and the keyboard is back on the button.
  await first.getByRole('textbox', { name: 'Item' }).press('Escape');
  await expect(dialog).toBeHidden();
  await expect(open).toBeFocused();
  await expect(page.locator('.el-canvas-block-wrap').first().getByText('Schlecht schlafen', { exact: true })).toBeVisible();
});

test('rows are added, hidden and removed; an item that may have answers is hidden instead', async ({ academyPage: page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  const course = await createCourse(request, academyOrigin);
  // The server says per item whether it has scores; for the last item it cannot be asked.
  const asked = [];
  await page.route(url => url.pathname.endsWith('/outline-results') && url.searchParams.has('block'), route => {
    const query = new URL(route.request().url()).searchParams;
    asked.push(query.get('block') + ':' + query.get('factor'));
    if (query.get('factor') === course.modules[0].steps[0].blocks[0].data.factors[3].id) return route.fulfill({ status: 503, json: { error: 'Unavailable' } });
    return route.fulfill({ json: { answers: query.get('factor') === course.modules[0].steps[0].blocks[0].data.factors[2].id ? 0 : 3 } });
  });
  const { dialog, open, rows } = await openItems(page, academyOrigin, course);

  // A new row continues with the side and group of the last one, and the keyboard is on its name.
  await dialog.getByRole('button', { name: '+ Item toevoegen' }).click();
  await expect(rows).toHaveCount(5);
  const added = rows.nth(4);
  await expect(added.getByRole('textbox', { name: 'Item' })).toBeFocused();
  await page.keyboard.type('Wandelen met de hond');
  await expect(added.getByRole('button', { name: /^Kant/ })).toContainText('Belastbaarheid');

  await rows.nth(1).getByRole('switch', { name: 'Verborgen' }).check();
  await expect.poll(async () => {
    const saved = await savedBalance(request, academyOrigin, course);
    return [saved.factors.length, saved.factors[4]?.label.nl, saved.factors[4]?.category, !!saved.factors[1].hidden];
  }, { timeout: 15_000 }).toEqual([5, 'Wandelen met de hond', 'resource', true]);

  // An item added since the last save has no answers: it goes at once, with an undo in the message.
  await added.getByRole('button', { name: 'Wandelen met de hond verwijderen' }).click();
  await expect(rows).toHaveCount(4);
  expect(asked).toEqual([]);
  await expect(page.getByRole('status').filter({ hasText: 'Item verwijderd.' })).toBeVisible();

  // An item that was saved before asks first, and suggests hiding it.
  const first = rows.nth(0);
  const firstName = await first.getByRole('textbox', { name: 'Item' }).inputValue();
  await first.getByRole('button', { name: firstName + ' verwijderen' }).click();
  const notice = dialog.locator('.ac-notice').filter({ hasText: 'Dit item heeft al antwoorden. Verberg het liever: dan blijven die antwoorden in je resultaten.' });
  await expect(notice).toBeVisible();
  await expect(notice.getByRole('button', { name: 'Verbergen' })).toBeFocused();
  await notice.getByRole('button', { name: 'Verbergen' }).click();
  await expect(notice).toHaveCount(0);
  await expect(rows).toHaveCount(4);
  await expect(first.getByRole('switch', { name: 'Verborgen' })).toBeChecked();

  // A hidden item with answers can still be removed on purpose.
  const second = rows.nth(1);
  const secondName = await second.getByRole('textbox', { name: 'Item' }).inputValue();
  await second.getByRole('button', { name: secondName + ' verwijderen' }).click();
  const hiddenNotice = dialog.locator('.ac-notice').filter({ hasText: 'Laat het verborgen staan' });
  await expect(hiddenNotice.getByRole('button', { name: 'Verbergen' })).toHaveCount(0);
  await hiddenNotice.getByRole('button', { name: 'Toch verwijderen' }).click();
  await expect(rows).toHaveCount(3);
  const factors = course.modules[0].steps[0].blocks[0].data.factors;
  expect(asked).toEqual([factors[0].id, factors[1].id].map(id => 'blk_balance:' + id));
  await expect.poll(async () => {
    const saved = await savedBalance(request, academyOrigin, course);
    return [saved.factors.length, !!saved.factors[0].hidden, saved.factors.some(factor => factor.label.nl === secondName)];
  }, { timeout: 15_000 }).toEqual([3, true, false]);

  // When the server cannot say, the author hears that and still chooses.
  await rows.nth(2).getByRole('button', { name: /verwijderen$/ }).click();
  const unknown = dialog.locator('.ac-notice').filter({ hasText: 'Kon niet nagaan of dit item al antwoorden heeft.' });
  await expect(unknown.getByRole('button', { name: 'Verbergen' })).toBeVisible();
  await unknown.getByRole('button', { name: 'Annuleren' }).click();
  await expect(unknown).toHaveCount(0);
  await expect(rows).toHaveCount(3);
  // An item without scores goes at once; with two items left, removing stops.
  await rows.nth(1).getByRole('button', { name: /verwijderen$/ }).click();
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0).getByRole('button', { name: /verwijderen$/ })).toBeDisabled();

  await dialog.getByRole('button', { name: 'Sluiten' }).click();
  await expect(dialog).toBeHidden();
  await expect(open).toBeFocused();
});

test('an item links to an Instagram post that travels with its title, and Overige has its own colour', async ({ academyPage: page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const course = await createCourse(request, academyOrigin);
  const { dialog, rows } = await openItems(page, academyOrigin, course);
  const first = rows.nth(0);
  await expect(dialog.getByText('Deelnemers die dit item een 4 of 5 geven, zien deze post op hun eindkaart.')).toBeVisible();
  await expect(first.getByRole('button', { name: /^Instagram-post/ })).toContainText('Geen post');
  await expect(first.getByRole('link', { name: 'Bekijk post' })).toBeHidden();
  await choose(first, 'Instagram-post', 'Bewegen met pijn');
  const view = first.getByRole('link', { name: 'Bekijk post' });
  await expect(view).toHaveAttribute('href', 'https://www.instagram.com/p/Cbewegen2/');
  await expect(view).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(view).toHaveAttribute('target', '_blank');
  await expect.poll(async () => {
    const saved = await savedBalance(request, academyOrigin, course);
    return [saved.factors[0].post, saved.factors[0].postTitle];
  }, { timeout: 15_000 }).toEqual(['Cbewegen2', { nl: 'Bewegen met pijn', en: 'Bewegen met pijn', de: 'Bewegen mit Schmerz' }]);

  // "Geen post" removes both.
  await choose(first, 'Instagram-post', 'Geen post');
  await expect.poll(async () => {
    const saved = await savedBalance(request, academyOrigin, course);
    return [saved.factors[0].post ?? null, saved.factors[0].postTitle ?? null];
  }, { timeout: 15_000 }).toEqual([null, null]);
  await dialog.getByRole('button', { name: 'Sluiten' }).click();

  // The colour of Overige, from the colours of the stations.
  const settings = page.locator('#el-inspector-body');
  const clash = settings.locator('.ac-notice').filter({ hasText: 'Deze kleur hoort ook bij' });
  await expect(clash).toHaveCount(0);
  await settings.getByRole('button', { name: 'Kleur van Overige Accent (Koraal)' }).click();
  await page.getByRole('menuitemradio', { name: 'Sociaal (Geel)' }).click();
  await expect.poll(async () => (await savedBalance(request, academyOrigin, course)).otherColor, { timeout: 15_000 }).toBe('social');
  // A colour that a group also has is allowed, with a warning that names the group.
  await expect(clash).toHaveText('Deze kleur hoort ook bij Omgeving en werk. Op de beamer zijn Overige-items dan alleen te herkennen aan een witte ring.');
  await settings.getByRole('button', { name: /Sociaal \(Geel\)/ }).click();
  await page.getByRole('menuitemradio', { name: 'Algemeen (donkerblauw)' }).click();
  await expect(clash).toHaveCount(0);
  await expect.poll(async () => (await savedBalance(request, academyOrigin, course)).otherColor, { timeout: 15_000 }).toBe('general');
});

const SLEEP = 'Slaap en pijn: wat je zenuwstelsel ’s nachts doet en wat helpt';

test('a chosen post stays when the list of posts cannot be loaded', async ({ academyPage: page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  const course = await createCourse(request, academyOrigin, data => {
    data.factors[0].post = 'Cslaap001';
    data.factors[0].postTitle = { nl: SLEEP, en: SLEEP, de: 'Schlaf und Schmerz' };
  });
  const { dialog, rows } = await openItems(page, academyOrigin, course, null);
  await expect(dialog.getByRole('status').filter({ hasText: 'De lijst met posts kon niet worden geladen. Een gekozen post blijft bewaard.' })).toBeVisible();
  await expect(rows.nth(0).getByRole('button', { name: /^Instagram-post/ })).toContainText('Slaap en pijn: wat');
  await expect(rows.nth(0).getByRole('link', { name: 'Bekijk post' })).toHaveAttribute('href', 'https://www.instagram.com/p/Cslaap001/');
  // Editing another field keeps the post.
  await rows.nth(0).getByRole('textbox', { name: 'Vraag' }).fill('Hoe vaak slaap je slecht?');
  await expect.poll(async () => {
    const saved = await savedBalance(request, academyOrigin, course);
    return [saved.factors[0].question?.nl, saved.factors[0].post, saved.factors[0].postTitle?.de];
  }, { timeout: 15_000 }).toEqual(['Hoe vaak slaap je slecht?', 'Cslaap001', 'Schlaf und Schmerz']);
  // The settings say it too, once, where the post of each item is chosen.
  await dialog.getByRole('button', { name: 'Sluiten' }).click();
  const settings = page.locator('#el-inspector-body');
  await expect(settings.getByText('De lijst met posts kon niet worden geladen. Een gekozen post blijft bewaard.')).toHaveCount(1);
  await expect(settings.getByRole('button', { name: /^Instagram-post/ }).first()).toContainText('Slaap en pijn: wat');
  // A chosen post shortens its title instead of widening the item's card.
  const fits = await settings.evaluate(node => Array.from(node.querySelectorAll('.el-insp-card'))
    .every(card => card.getBoundingClientRect().right <= node.getBoundingClientRect().right + 0.5 && card.scrollWidth <= card.clientWidth));
  expect(fits).toBe(true);
});

test('on a phone every item is a card with its own labels and large controls', async ({ academyPage: page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const course = await createCourse(request, academyOrigin);
  const { dialog, rows } = await openItems(page, academyOrigin, course);
  await expect(dialog.locator('thead')).toBeHidden();
  const first = rows.nth(0);
  for (const label of ['Item', 'Kant', 'Categorie', 'Vraag', 'Wat betekent 1?', 'Wat betekent 5?', 'Instagram-post']) {
    await expect(first.locator('label').getByText(label, { exact: true })).toBeVisible();
  }
  await expect(first.getByText('Verborgen', { exact: true })).toBeVisible();
  // The note about questions of their own stands once, above the cards.
  await expect(dialog.getByText('Geen eigen vraag: deelnemers zien de standaardvraag van deze kant.').filter({ visible: true })).toHaveCount(1);
  await expect(first.getByText('Geen eigen vraag', { exact: false }).filter({ visible: true })).toHaveCount(0);
  await expect(first.getByRole('button', { name: /verwijderen$/ })).toContainText('Verwijderen');
  const layout = await dialog.evaluate(node => ({
    pageWide: document.documentElement.scrollWidth > window.innerWidth,
    dialogWide: node.scrollWidth > node.clientWidth,
    card: getComputedStyle(node.querySelector('tbody tr')).display,
    small: Array.from(node.querySelectorAll('tbody tr:first-child :is(input:not([type=checkbox]), textarea, button), tbody tr:first-child .el-items-switch'))
      .filter(control => control.getClientRects().length && !control.closest('.app-select-menu'))
      .map(control => control.getBoundingClientRect().height).filter(height => height < 43),
  }));
  expect(layout).toEqual({ pageWide: false, dialogWide: false, card: 'grid', small: [] });

  await dialog.getByRole('button', { name: '+ Item toevoegen' }).click();
  await expect(rows).toHaveCount(5);
  await expect(rows.nth(4).getByRole('textbox', { name: 'Item' })).toBeFocused();
  await expect(rows.nth(4).getByRole('textbox', { name: 'Item' })).toBeInViewport();
});

test('in the classic view the table leaves out the question and end labels and keeps what is stored in them', async ({ academyPage: page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const question = { nl: 'Hoe vaak slaap je slecht?', en: '', de: 'Wie oft schlafen Sie schlecht?' };
  const low = { nl: 'Bijna nooit', en: '', de: '' };
  const course = await createCourse(request, academyOrigin, data => {
    data.scaleStyle = 'classic';
    Object.assign(data.factors[0], { question, lowLabel: low, post: 'Cslaap001' });
  });
  let { dialog, rows } = await openItems(page, academyOrigin, course);
  await expect(dialog.getByText('In de klassieke weergave tikken ze een item aan en tikken ze nog eens om het meer te laten meetellen.', { exact: false })).toBeVisible();
  await expect(dialog.getByText('Ze tikken erop en geven met 1 tot 5 aan', { exact: false })).toBeHidden();
  await expect(dialog.getByText('Grijze tekst is wat deelnemers zien', { exact: false })).toBeHidden();
  for (const name of ['Vraag', 'Wat betekent 1?', 'Wat betekent 5?']) {
    await expect(dialog.getByRole('columnheader', { name })).toBeHidden();
    await expect(rows.nth(0).getByRole('textbox', { name })).toHaveCount(0);
  }
  await expect(dialog.getByText('Geen eigen vraag', { exact: false }).filter({ visible: true })).toHaveCount(0);
  // Posts stay: a chip at 'veel' is a score of 5.
  await expect(dialog.getByRole('columnheader', { name: 'Instagram-post' })).toBeVisible();
  await expect(rows.nth(0).getByRole('button', { name: /^Instagram-post/ })).toContainText('Slaap en pijn');
  await expect(dialog.getByText('Deelnemers die dit item op ‘veel’ zetten, zien deze post op hun eindkaart.', { exact: false })).toBeVisible();
  // The columns that are left fill the table.
  expect(await dialog.evaluate(node => node.querySelector('.el-items-scroll').scrollWidth <= node.querySelector('.el-items-scroll').clientWidth)).toBe(true);
  await rows.nth(0).getByRole('textbox', { name: 'Item' }).fill('Slecht slapen door pijn');
  await expect.poll(async () => (await savedBalance(request, academyOrigin, course)).factors[0].label.nl, { timeout: 15_000 }).toBe('Slecht slapen door pijn');
  const saved = (await savedBalance(request, academyOrigin, course)).factors[0];
  expect([saved.question, saved.lowLabel]).toEqual([question, low]);

  // Narrower, the cards leave the same fields out.
  await page.setViewportSize({ width: 1024, height: 860 });
  await expect(rows.nth(0).locator('label').getByText('Categorie', { exact: true })).toBeVisible();
  for (const name of ['Vraag', 'Wat betekent 1?', 'Wat betekent 5?']) await expect(rows.nth(0).locator('label').getByText(name, { exact: true })).toBeHidden();
  await dialog.getByRole('button', { name: 'Sluiten' }).click();

  // Back in the view with scores, the question and the end labels are there again, as they were.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.locator('#el-inspector-body').getByRole('group', { name: 'Weergave' }).getByRole('button', { name: 'Nieuw: keuze 1 t/m 5 per item' }).click();
  await expect.poll(async () => (await savedBalance(request, academyOrigin, course)).scaleStyle, { timeout: 15_000 }).toBe('scores');
  await page.locator('#el-inspector-body').getByRole('button', { name: 'Items bewerken' }).click();
  dialog = page.getByRole('dialog', { name: 'Items van de weegschaal' });
  rows = dialog.locator('tbody tr.el-items-row');
  await expect(dialog.getByRole('columnheader', { name: 'Vraag' })).toBeVisible();
  await expect(rows.nth(0).getByRole('textbox', { name: 'Vraag' })).toHaveValue('Hoe vaak slaap je slecht?');
  await expect(rows.nth(0).getByRole('textbox', { name: 'Wat betekent 1?' })).toHaveValue('Bijna nooit');
  await expect(dialog.getByText('Ze tikken erop en geven met 1 tot 5 aan', { exact: false })).toBeVisible();
});

test('without posts to pick the post column stays away, and a chosen post still shows', async ({ academyPage: page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const plain = await createCourse(request, academyOrigin);
  let { dialog } = await openItems(page, academyOrigin, plain, []);
  await expect(dialog.getByRole('columnheader', { name: 'Instagram-post' })).toBeHidden();
  await expect(dialog.getByRole('button', { name: /^Instagram-post/ })).toHaveCount(0);
  await expect(dialog.getByText('Deelnemers die dit item een 4 of 5 geven', { exact: false })).toBeHidden();
  await dialog.getByRole('button', { name: 'Sluiten' }).click();
  await expect(page.locator('#el-inspector-body').getByRole('button', { name: /^Instagram-post/ })).toHaveCount(0);

  const linked = await createCourse(request, academyOrigin, data => {
    data.factors[1].post = 'Cslaap001';
    data.factors[1].postTitle = { nl: 'Slaap en pijn', en: 'Slaap en pijn', de: 'Schlaf und Schmerz' };
  });
  ({ dialog } = await openItems(page, academyOrigin, linked, []));
  const rows = dialog.locator('tbody tr.el-items-row');
  await expect(dialog.getByRole('columnheader', { name: 'Instagram-post' })).toBeVisible();
  await expect(rows.nth(1).getByRole('button', { name: /^Instagram-post/ })).toContainText('Slaap en pijn');
  await expect(rows.nth(0).getByRole('button', { name: /^Instagram-post/ })).toHaveCount(0);
});

test('typing goes on after a save that had to be merged with a newer version', async ({ academyPage: page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const course = await createCourse(request, academyOrigin);
  let puts = 0;
  let merging = false;
  let release;
  const held = new Promise(resolve => { release = resolve; });
  // The first save meets a newer version; the editor takes the turn again, reads the course and merges.
  await page.route(url => url.pathname === '/api/elearning/expeditions/' + course.id, async route => {
    const method = route.request().method();
    if (method === 'PUT' && ++puts === 1) return route.fulfill({ status: 409, json: { error: 'This expedition changed elsewhere.' } });
    if (method === 'GET' && merging) await held;
    return route.continue();
  });
  await page.route(url => url.pathname.endsWith('/lease'), async route => {
    const response = await route.fetch();
    const json = await response.json();
    if (puts === 1 && !merging) {
      merging = true;
      json.revision = (json.revision || 1) + 50;
    }
    return route.fulfill({ response, json });
  });
  const { dialog, rows } = await openItems(page, academyOrigin, course);
  const name = rows.nth(0).getByRole('textbox', { name: 'Item' });
  await name.fill('Slecht slapen bij pijn');
  // While the versions are merged the table waits and says why; it stays open.
  await expect(dialog.getByText('Wijzigingen van elders worden samengevoegd.', { exact: false })).toBeVisible();
  await expect(dialog.locator('.el-items-scroll')).toHaveAttribute('inert', '');
  await expect(name).toHaveValue('Slecht slapen bij pijn');
  release();
  // Afterwards the keyboard is back in the same field and typing goes on.
  await expect(dialog.getByText('Wijzigingen van elders worden samengevoegd.', { exact: false })).toBeHidden();
  await expect(name).toBeFocused();
  await page.keyboard.type(' (ook overdag)');
  await expect.poll(async () => (await savedBalance(request, academyOrigin, course)).factors[0].label.nl, { timeout: 15_000 })
    .toBe('Slecht slapen bij pijn (ook overdag)');
  await expect(dialog).toBeVisible();
});

test('the table shows whether its changes are saved, and why not', async ({ academyPage: page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  const course = await createCourse(request, academyOrigin);
  const { dialog, rows } = await openItems(page, academyOrigin, course);
  const saves = url => url.pathname === '/api/elearning/expeditions/' + course.id;
  await page.route(saves, route => (route.request().method() === 'PUT' ? route.abort('internetdisconnected') : route.continue()));
  await rows.nth(0).getByRole('textbox', { name: 'Vraag' }).fill('Hoe vaak slaap je slecht?');
  await expect(dialog.getByText('Opslaan lukt nu niet: er is geen verbinding.', { exact: false })).toBeVisible();
  await expect(dialog.getByRole('status').filter({ hasText: 'Niet opgeslagen' })).toBeVisible();
  // The language waits for the save, and says so.
  await dialog.getByRole('button', { name: 'DE', exact: true }).click();
  await expect(dialog.getByText('Je wijzigingen zijn nog niet opgeslagen. Wissel van taal zodra dat gelukt is.')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'NL', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.unroute(saves);
  await dialog.locator('.el-items-saving').getByRole('button', { name: 'Opnieuw opslaan' }).click();
  await expect(dialog.getByRole('status').filter({ hasText: /^Opgeslagen$/ })).toBeVisible();
  await expect.poll(async () => (await savedBalance(request, academyOrigin, course)).factors[0].question?.nl, { timeout: 15_000 })
    .toBe('Hoe vaak slaap je slecht?');
});

for (const [width, height, table] of [[1024, 768, false], [1280, 800, true], [1440, 900, true]]) {
  test(`every column is in view without scrolling sideways (${width} px)`, async ({ academyPage: page, academyOrigin, request }) => {
    await page.setViewportSize({ width, height });
    const course = await createCourse(request, academyOrigin);
    const { dialog } = await openItems(page, academyOrigin, course);
    await expect(dialog.locator('thead')).toBeVisible({ visible: table });
    const layout = await dialog.evaluate(node => {
      const scroller = node.querySelector('.el-items-scroll');
      return {
        sideways: scroller.scrollWidth > scroller.clientWidth + 1 || node.scrollWidth > node.clientWidth + 1,
        cardsPerLine: getComputedStyle(node.querySelector('tbody')).gridTemplateColumns.split(' ').length,
        lastColumnInView: node.querySelector('tbody tr .el-items-remove').getBoundingClientRect().right <= window.innerWidth,
      };
    });
    expect(layout.sideways).toBe(false);
    expect(layout.lastColumnInView).toBe(true);
    // Narrower than a table, two cards stand side by side.
    if (!table) expect(layout.cardsPerLine).toBe(2);
  });
}

test('when someone else has the editing turn, the table says so and can take it back', async ({ academyPage: page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const course = await createCourse(request, academyOrigin);
  const base = academyOrigin + '/api/elearning/expeditions/' + course.id;
  expect((await request.post(base + '/sharing', {
    headers: AUTH, data: { action: 'add_member', email: 'editor@example.test', role: 'edit' },
  })).ok()).toBe(true);
  const { dialog, rows } = await openItems(page, academyOrigin, course);
  // The actual turn changes just as the first save reaches the server. Both the
  // refused save and the revision check must see the same colleague.
  await page.route(base, async route => {
    expect(route.request().method()).toBe('PUT');
    const taken = await request.post(base + '/lease', {
      headers: { Authorization: 'Bearer academy-preview-editor', 'X-Elearning-Session': 'ses_colleague_tab' },
      data: { action: 'acquire', takeover: true },
    });
    expect((await taken.json()).granted).toBe(true);
    await route.continue();
  }, { times: 1 });
  const name = rows.nth(0).getByRole('textbox', { name: 'Item' });
  await name.fill('Slecht slapen bij pijn');
  const turn = dialog.locator('.ac-notice').filter({ hasText: 'editor bewerkt deze expeditie' });
  await expect(turn).toBeVisible();
  // The table stays open to read and scroll; its fields wait for the editing turn.
  await expect(dialog.locator('.el-items-scroll')).not.toHaveAttribute('inert', '');
  await expect(name).not.toBeEditable();
  await expect(name).toHaveValue('Slecht slapen bij pijn');
  const low = rows.first().getByRole('textbox', { name: 'Wat betekent 1?' });
  await expect(low).toHaveAttribute('placeholder', 'Een beetje');
  expect(await low.evaluate(input => getComputedStyle(input, '::placeholder').color)).not.toBe('rgba(0, 0, 0, 0)');
  await turn.getByRole('button', { name: 'Bewerking overnemen' }).click();
  await expect(turn).toBeHidden();
  await expect(name).toBeFocused();
  await expect.poll(async () => (await savedBalance(request, academyOrigin, course)).factors[0].label.nl, { timeout: 15_000 })
    .toBe('Slecht slapen bij pijn');
});
