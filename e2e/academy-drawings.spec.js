const { test, expect } = require('./helpers/academy-service');

const AUTH = { Authorization: 'Bearer academy-preview-token' };
const ANSWER = 'Hier is je tekening!\n```svg\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1120 500"><title>Zon boven zee</title>'
  + '<desc>Een gele zon boven een blauwe zee.</desc><rect width="1120" height="500" fill="#FAF8F4"/>'
  + '<rect y="330" width="1120" height="170" fill="#007ACC"/><circle cx="560" cy="200" r="110" fill="#FFD617" class="zon" style="opacity:1"/>'
  + '<text x="560" y="460" text-anchor="middle" font-size="36" fill="#FFFFFF">Zee</text></svg>\n```\nVeel plezier!';

/* What happens when someone pastes into the code field. */
const paste = (page, text) => page.locator('.xd-code').evaluate((field, value) => {
  field.value = value;
  field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertFromPaste' }));
}, text);
const pick = async (page, button, colour) => {
  await button.click();
  await page.locator('.xd-popover').getByRole('button', { name: colour, exact: true }).click();
};

test('an author pastes what an AI model answered, recolours it, keeps it in a folder and puts it back after removing it', async ({ academyPage: page, academyOrigin }) => {
  const folder = 'Zee ' + Date.now();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(academyOrigin + '/tekeningen');
  // The drawings that came with the Academy are there, in their folders.
  await expect(page.locator('.xd-folder', { hasText: 'Plaatjesvraag' })).toContainText('3');
  await page.getByRole('button', { name: 'Nieuwe map' }).click();
  await page.getByLabel('Naam van de map').fill(folder);
  await page.getByRole('button', { name: 'Opslaan' }).click();
  await expect(page.locator('#xd-shelf-title')).toHaveText(folder);

  await page.getByRole('button', { name: 'Nieuwe tekening' }).click();
  const editor = page.getByRole('dialog', { name: 'Nieuwe tekening' });
  await editor.getByLabel('Wat moet de tekening laten zien?').fill('een zon boven de zee');
  await editor.getByText('Bekijk de opdracht').click();
  await expect(editor.locator('.xd-prompt')).toContainText('een zon boven de zee');
  await expect(editor.locator('.xd-prompt')).toContainText('in één codeblok');
  await editor.getByRole('button', { name: 'Ik heb al code' }).click();
  // An answer that stops early, or has a mistake, says so and what to ask the AI model.
  await paste(page, '<svg viewBox="0 0 1120 500"><rect width="1120"');
  await expect(editor.locator('.xd-code-status')).toContainText('</svg> ontbreekt aan het eind');
  await paste(page, '<svg viewBox="0 0 1120 500">\n<rect width="1120">\n<circle r="4"/></svg>');
  await expect(editor.locator('.xd-code-status')).toContainText('fout op regel');
  await paste(page, ANSWER);
  // Only the drawing is kept, without what is not allowed, and its own title fills in the name.
  await expect(editor.locator('.xd-code-status')).toHaveText('Tekening herkend.');
  await expect(editor.getByLabel('Titel')).toHaveValue('Zon boven zee');
  await expect(editor.locator('.xd-notes')).toContainText('Weggehaald omdat het niet mag: class, style.');
  await expect(editor.locator('.xd-code')).toHaveValue(/^<svg[^]*<\/svg>$/);
  // A new drawing goes into the folder that is open.
  await expect(editor.getByRole('button', { name: folder, exact: true })).toHaveAttribute('aria-pressed', 'true');

  // One colour changes everywhere; one part changes on its own.
  await pick(page, editor.locator('.xd-palette-panel .xd-colour[data-value="#ffd617"]'), 'Koraal');
  await expect(editor.locator('.xd-stage svg circle')).toHaveAttribute('fill', '#f27874');
  // Playwright's WebKit coordinates for SVG text can miss the scaling of the viewBox.
  const word = editor.locator('.xd-stage svg text');
  await word.scrollIntoViewIfNeeded();
  const point = await word.evaluate(node => {
    const box = node.getBoundingClientRect();
    return [box.x + box.width / 2, box.y + box.height / 2];
  });
  await page.mouse.click(...point);
  await expect(editor.locator('.xd-picked')).toContainText('Tekst: Zee');
  await pick(page, editor.locator('.xd-picked .xd-colour'), 'Donkerblauw');
  await expect(editor.locator('.xd-stage svg text')).toHaveAttribute('fill', '#062940');
  await expect(editor.locator('.xd-stage svg rect').nth(1)).toHaveAttribute('fill', '#007ACC');

  await editor.getByRole('button', { name: 'Opslaan' }).click();
  await expect(editor).toBeHidden();
  const card = page.locator('.xd-card', { has: page.locator('strong', { hasText: /^Zon boven zee$/ }) });
  await expect(card).toHaveCount(1);
  await expect(page.locator('.xd-folder', { hasText: folder })).toContainText('1');

  await card.locator('.xd-card-open').click();
  await page.getByRole('dialog', { name: 'Tekening bewerken' }).getByRole('button', { name: 'Verwijderen' }).click();
  // The question has a heading of its own, and its text and buttons keep their distance from the edge.
  const question = page.getByRole('dialog', { name: 'Tekening verwijderen' });
  await expect(question).toContainText('houden hun eigen kopie');
  const room = await question.evaluate(box => {
    const outer = box.getBoundingClientRect();
    return [box.querySelector('p'), box.querySelector('.el-dash-actions')].map(part => {
      const inner = part.getBoundingClientRect();
      return Math.min(inner.left - outer.left, outer.right - inner.right, outer.bottom - inner.bottom);
    });
  });
  expect(Math.min(...room)).toBeGreaterThanOrEqual(16);
  await question.getByRole('button', { name: 'Verwijderen' }).click();
  await expect(card).toHaveCount(0);
  await page.locator('.xd-folder', { hasText: 'Verwijderd' }).click();
  await card.getByRole('button', { name: 'Terugzetten' }).click();
  await page.locator('.xd-folder', { hasText: folder }).click();
  await expect(card).toHaveCount(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1440);
});

test('permanent removal checks the same drawing is still in the trash', async ({ academyPage: page, academyOrigin, request }) => {
  const api = academyOrigin + '/api/academy/drawings';
  const title = 'Prullenbak ' + Date.now();
  const svgMarkup = '<svg viewBox="0 0 51 24"><text x="1" y="12">' + title + '</text></svg>';
  const { drawing } = await (await request.post(api, { headers: AUTH, data: { title, svgMarkup } })).json();
  const url = api + '/' + drawing.id;
  await request.delete(url, { headers: AUTH });
  await page.goto(academyOrigin + '/tekeningen');
  await page.locator('.xd-folder', { hasText: 'Verwijderd' }).click();
  const card = page.locator('.xd-card', { hasText: title });
  const purge = card.getByRole('button', { name: 'Definitief verwijderen' });
  const confirm = page.getByRole('dialog').getByRole('button', { name: 'Definitief verwijderen' });
  await purge.click();
  // Another editor restores and removes it while the confirmation is open.
  await request.post(url + '/restore', { headers: AUTH });
  await request.delete(url, { headers: AUTH });
  await confirm.click();
  await expect(page.locator('.ac-toast[data-type="error"]')).toContainText('De lijst is vernieuwd');
  await expect(card).toBeVisible();
  await purge.click();
  await confirm.click();
  await expect(card).toHaveCount(0);
  await expect(page.locator('#xd-empty')).toContainText('Geen verwijderde tekeningen');
  await expect(page.locator('#xd-removed-help')).toBeHidden();
  expect((await request.get(url, { headers: AUTH })).status()).toBe(404);
});

test('a drawing copied with the copy button of ChatGPT is recognised', async ({ academyPage: page, academyOrigin }) => {
  // ChatGPT copies an answer outside a code block as markdown: backslashes everywhere, indents as &#x20;.
  const copied = ANSWER.slice(ANSWER.indexOf('<svg'), ANSWER.indexOf('</svg>') + 6)
    .replace(/[<:.#]/g, sign => '\\' + sign).replace(/>\n?/g, '>\\\n&#x20; ');
  // Wait for library access before allowing a new drawing.
  let release;
  const arrived = new Promise(resolve => { release = resolve; });
  let held = false;
  await page.route(url => url.pathname === '/api/academy/drawings', async route => {
    held = true;
    await arrived;
    await route.continue();
  });
  await page.goto(academyOrigin + '/tekeningen');
  const create = page.getByRole('button', { name: 'Nieuwe tekening' });
  await expect.poll(() => held).toBe(true);
  await expect(create).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Nieuwe map' })).toBeDisabled();
  release();
  await create.click();
  await page.getByRole('button', { name: 'Ik heb al code' }).click();
  await paste(page, copied);
  const editor = page.getByRole('dialog', { name: 'Nieuwe tekening' });
  await expect(editor.locator('.xd-code-status')).toHaveText('Tekening herkend.');
  await expect(editor.getByLabel('Titel')).toHaveValue('Zon boven zee');
  await expect(editor.locator('.xd-stage svg circle')).toHaveAttribute('fill', '#FFD617');
  await expect(editor.locator('.xd-code')).not.toHaveValue(/\\/);
});

test('a drawing from the library goes onto a slide, and a scale gets its own colour for Belasting', async ({ academyPage: page, academyOrigin, request }) => {
  const text = nl => ({ nl, de: '', en: '' });
  const factor = (id, category, domain) => ({ id, label: text(id), category, domain, weight: 2 });
  const { expedition } = await (await request.post(academyOrigin + '/api/elearning/expeditions', { headers: AUTH, data: {
    title: 'Tekening en kleur', defaultLanguage: 'nl', enabledLanguages: ['nl'], deliveryMode: 'presentation',
    modules: [{ id: 'mod_t', title: text('Station'), steps: [
      { id: 'stp_tek', title: text('Een tekening'), blocks: [{ id: 'blk_tek', type: 'custom_visual', data: { preset: 'placeholder' } }] },
      { id: 'stp_bal', title: text('De weegschaal'), blocks: [{ id: 'blk_bal', type: 'balance_scale',
        data: { factors: [factor('Slaap', 'load', 'bio'), factor('Wandelen', 'resource', 'bio')] } }] },
    ] }] } })).json();
  const block = async id => {
    const course = await (await request.get(academyOrigin + '/api/elearning/expeditions/' + expedition.id, { headers: AUTH })).json();
    return (course.expedition || course).modules[0].steps.flatMap(step => step.blocks).find(item => item.id === id).data;
  };
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(academyOrigin + '/expedities/' + expedition.id + '/bewerken');
  await page.locator('.el-step-row', { hasText: 'Een tekening' }).click();

  // The heading of the extra options keeps its size under the pointer.
  const more = page.locator('.el-more-options > summary');
  const size = () => more.evaluate(node => [getComputedStyle(node).fontSize, getComputedStyle(node).paddingLeft, node.offsetHeight].join(' '));
  const before = await size();
  await more.hover();
  expect(await size()).toBe(before);

  await page.getByRole('button', { name: 'Kies uit Tekeningen' }).click();
  const picker = page.getByRole('dialog', { name: 'Kies een tekening' });
  await picker.getByRole('button', { name: 'Het alarmsysteem', exact: true }).click();
  await picker.locator('.xd-card-open', { has: page.locator('strong', { hasText: /^Van prikkel naar pijn$/ }) }).click();
  await expect(picker).toBeHidden();
  await expect.poll(async () => (await block('blk_tek')).libraryId).toBe('tek_prikkel-naar-pijn');
  const placed = await block('blk_tek');
  expect(placed.preset).toBe('custom-svg');
  expect(placed.svgMarkupMobile).toContain('viewBox="0 0 720 900"');

  await page.locator('.el-step-row', { hasText: 'De weegschaal' }).click();
  const colours = page.locator('.el-balance-colours');
  const word = colours.getByRole('button', { name: /^Kleur van Woord Belasting/ });
  // The word is a tag in its colour with white or dark blue letters; a colour that neither reads well on gets a note.
  await word.click();
  await page.locator('.xd-popover').getByLabel('Eigen kleurcode').fill('#3c9a4b');
  await page.locator('.xd-popover').getByRole('button', { name: 'Gebruik', exact: true }).click();
  await expect(colours).toContainText('Het woord is slecht te lezen op deze kleur.');
  await pick(page, word, 'Rood');
  await expect(colours).not.toContainText('slecht te lezen');
  await pick(page, word, 'Geel');
  await expect.poll(async () => (await block('blk_bal')).colors).toEqual({ loadText: '#ffd617' });

  // The beamer shows the word on a tag in the chosen colour, with dark letters on the yellow.
  await page.goto(academyOrigin + '/expedities/' + expedition.id + '/presenteren');
  const code = (await page.locator('.xp-qr-code-big').textContent()).replace(/\s+/g, '');
  await request.patch(academyOrigin + '/api/elearning/live-sessions/' + code, { headers: AUTH, data: { currentSlideIndex: 2 } });
  const tag = page.locator('.xped-balance-figure .xped-balance-tag[data-side="load"]');
  await expect(tag.locator('text')).toHaveText('Belasting');
  await expect(tag.locator('rect')).toHaveAttribute('fill', '#ffd617');
  await expect(tag.locator('text')).toHaveAttribute('fill', '#062940');
});

test('a drawing made on a slide is kept in the drawings by itself, in "Uit cursussen", with its course', async ({ academyPage: page, academyOrigin, request }) => {
  const text = nl => ({ nl, de: '', en: '' });
  const title = 'Zon op de dia ' + Date.now();
  const { expedition } = await (await request.post(academyOrigin + '/api/elearning/expeditions', { headers: AUTH, data: {
    title, defaultLanguage: 'nl', enabledLanguages: ['nl'], modules: [{ id: 'mod_z', title: text('Station'), steps: [
      { id: 'stp_zon', title: text('De zon komt op'), blocks: [{ id: 'blk_zon', type: 'custom_visual', data: { preset: 'custom-svg' } }] },
    ] }] } })).json();
  const markup = async () => {
    const course = await (await request.get(academyOrigin + '/api/elearning/expeditions/' + expedition.id, { headers: AUTH })).json();
    return course.expedition.modules[0].steps[0].blocks[0].data.svgMarkup;
  };
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(academyOrigin + '/expedities/' + expedition.id + '/bewerken');
  await page.locator('.el-step-row', { hasText: 'De zon komt op' }).click();
  await page.getByText('Geavanceerd · SVG en ontwerp', { exact: true }).click();
  await page.getByLabel('Liggende tekening voor de dia (SVG)').fill(ANSWER.slice(ANSWER.indexOf('<svg'), ANSWER.indexOf('</svg>') + 6));
  await expect.poll(markup, { timeout: 15000 }).toContain('#FFD617');

  await page.goto(academyOrigin + '/tekeningen');
  const folder = page.locator('.xd-folder', { hasText: 'Uit cursussen' });
  await folder.click();
  await expect(page.locator('#xd-shelf-title')).toHaveText('Uit cursussen');
  const card = page.locator('.xd-card', { has: page.locator('.xd-card-source', { hasText: title }) });
  await expect(card).toHaveCount(1);
  await expect(card.locator('strong')).toHaveText('De zon komt op');
  await expect(card.locator('.xd-card-source')).toHaveText('Cursus: ' + title);
  // Its picture is the drawing on the slide.
  await expect(card.locator('.xd-card-art svg circle')).toHaveAttribute('fill', '#FFD617');
});

test('a full library says so on the page, and a drawing that does not fit is refused with that reason', async ({ academyPage: page, academyOrigin }) => {
  let state = 'nearly';
  // The isolated library holds a few drawings; the page is told it holds as many as the limit allows.
  await page.route('**/api/academy/drawings?light=1', async route => {
    const answer = await route.fetch();
    const data = await answer.json();
    data.capacity = { count: state === 'full' ? 500 : 485, limit: 500, state };
    await route.fulfill({ response: answer, json: data });
  });
  await page.route('**/api/academy/drawings', route => (route.request().method() === 'POST'
    ? route.fulfill({ status: 409, json: { error: 'The library holds at most 500 drawings.', code: 'library_full' } })
    : route.continue()));
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(academyOrigin + '/tekeningen');
  const notice = page.locator('#xd-capacity');
  await expect(notice).toHaveAttribute('data-tone', 'warning');
  await expect(notice).toHaveText('Tekeningen is bijna vol: 485 van de 500 tekeningen, de verwijderde meegeteld. '
    + 'Verwijder tekeningen die je niet meer nodig hebt definitief.');
  state = 'full';
  await page.reload();
  await expect(notice).toContainText('Tekeningen is vol: er staan 500 tekeningen in');

  await page.getByRole('button', { name: 'Nieuwe tekening' }).click();
  const editor = page.getByRole('dialog', { name: 'Nieuwe tekening' });
  await editor.getByRole('button', { name: 'Ik heb al code' }).click();
  await paste(page, ANSWER);
  await editor.getByRole('button', { name: 'Opslaan' }).click();
  await expect(editor.locator('.xd-error')).toHaveText('Tekeningen is vol. Verwijder eerst tekeningen die je niet meer nodig hebt definitief, ook onder Verwijderd.');
  await expect(editor).toBeVisible();
});

test('an existing drawing opens with its look, its texts change line by line, and a colleague\'s change in the meantime is kept', async ({ academyPage: page, academyOrigin, request }) => {
  const code = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1120 500"><rect width="1120" height="500" fill="#E06B50"/>'
    + '<text x="40" y="80" font-size="30" fill="#062940"><tspan x="40">Eerste regel</tspan><tspan x="40" dy="36">Tweede regel</tspan></text>'
    + '<text x="40" y="300" font-size="30" fill="#062940">Los woord</text></svg>';
  const title = 'Bewerkt ' + Date.now();
  const { drawing } = await (await request.post(academyOrigin + '/api/academy/drawings', { headers: AUTH, data: { title, svgMarkup: code } })).json();
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(academyOrigin + '/tekeningen');
  await page.getByLabel('Zoek een tekening').fill(title);
  await page.locator('.xd-card-open', { hasText: title }).click();
  const editor = page.getByRole('dialog', { name: 'Tekening bewerken' });
  // The code waits behind its step; the name has the keyboard.
  await expect(editor.getByLabel('Titel')).toBeFocused();
  await expect(editor.locator('details.xd-step', { hasText: '2. Plak de code' })).not.toHaveAttribute('open', '');
  await expect(editor.locator('.xd-code')).toBeHidden();
  // A colour outside the xPED colours carries a name, with its code as a tip.
  const chip = editor.locator('.xd-palette-panel .xd-colour[data-value="#e06b50"]');
  await expect(chip.locator('.xd-colour-name')).toHaveText('Koraal');
  await expect(chip).toHaveAttribute('title', '#E06B50');

  // Emptying a line and writing it again changes that line only, and the two lines of a label stay two lines.
  await editor.locator('.xd-texts > summary').click();
  const lines = editor.locator('.xd-texts input');
  await expect(lines).toHaveCount(3);
  await lines.nth(1).fill('');
  await lines.nth(1).press('Tab');
  await expect(lines).toHaveCount(3);
  await lines.nth(1).fill('Nieuwe tweede');
  await lines.nth(1).press('Tab');
  await expect(editor.locator('.xd-stage svg text').first().locator('tspan')).toHaveText(['Eerste regel', 'Nieuwe tweede']);
  await expect(editor.locator('.xd-stage svg text').nth(1)).toHaveText('Los woord');

  // A colleague saves the drawing while it is open here.
  await request.put(academyOrigin + '/api/academy/drawings/' + drawing.id, { headers: AUTH, data: { title: title + ' (collega)', svgMarkup: code } });
  await editor.getByRole('button', { name: 'Opslaan' }).click();
  const notice = editor.locator('.xd-conflict');
  await expect(notice).toBeVisible();
  await expect(notice).toContainText('Iemand anders heeft deze tekening net aangepast');
  await notice.getByRole('button', { name: 'Nieuwste versie openen' }).click();
  await expect(page.getByRole('dialog', { name: 'Tekening bewerken' }).getByLabel('Titel')).toHaveValue(title + ' (collega)');
  const saved = await (await request.get(academyOrigin + '/api/academy/drawings/' + drawing.id, { headers: AUTH })).json();
  expect(saved.drawing.svgMarkup).toContain('Tweede regel');
});

test('an action on the drawings page that fails says so and changes nothing', async ({ academyPage: page, academyOrigin, request }) => {
  const title = 'Weg ' + Date.now();
  await request.post(academyOrigin + '/api/academy/drawings', { headers: AUTH, data: { title, svgMarkup: ANSWER.slice(ANSWER.indexOf('<svg'), ANSWER.indexOf('</svg>') + 6) } });
  await page.goto(academyOrigin + '/tekeningen');
  await page.getByLabel('Zoek een tekening').fill(title);
  let answer;
  const answered = new Promise(resolve => { answer = resolve; });
  await page.route('**/api/academy/drawings/*', async route => {
    if (route.request().method() !== 'DELETE') return route.continue();
    await answered;
    return route.fulfill({ status: 503, json: { error: 'Unavailable' } });
  });
  await page.locator('.xd-card-open', { hasText: title }).click();
  const editor = page.getByRole('dialog', { name: 'Tekening bewerken' });
  await editor.getByRole('button', { name: 'Verwijderen' }).click();
  await page.getByRole('dialog', { name: 'Tekening verwijderen' }).getByRole('button', { name: 'Verwijderen' }).click();
  answer();
  await expect(page.locator('.ac-toast[data-type="error"]')).toContainText('Dat lukte niet');
  await expect(editor).toBeVisible();
  await editor.getByRole('button', { name: 'Annuleren' }).click();
  await expect(page.locator('.xd-card', { hasText: title })).toHaveCount(1);
});
