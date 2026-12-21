const { test, expect } = require('./helpers/academy-service');

const AUTH = { Authorization: 'Bearer academy-preview-token' };
const wide = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1168 460"><title>Avond aan zee</title>'
  + '<rect width="1168" height="460" fill="#faf8f4"/><circle fill="#ffd617" cx="584" cy="147" r="95"/>'
  + '<text x="60" y="115" font-size="52" fill="#062940">De <tspan fill="#116c59" font-weight="700">zon</tspan> komt op</text>'
  + '<g transform="translate(280 100) scale(0.5)" font-size="30"><text x="50" y="310">Aan zee</text></g>'
  + '<text x="630" y="350" font-size="22">Op <tspan font-size="15">het</tspan> strand</text>'
  + '<text x="1140" y="430" font-size="15">Aa</text></svg>';
const phone = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 716 890">'
  + '<text x="30" y="85" fill="#116c59" font-size="30">Zon<tspan x="30" dy="48" dx="2">en zee</tspan></text>'
  + '<text x="30" y="400" font-size="60">Strand</text></svg>';

async function createDrawing(request, academyOrigin, title, svgMarkup = wide, svgMarkupMobile = phone) {
  const response = await request.post(academyOrigin + '/api/academy/drawings', {
    headers: AUTH, data: { title, svgMarkup, svgMarkupMobile },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).drawing;
}

async function openDrawing(page, academyOrigin, title) {
  await page.goto(academyOrigin + '/tekeningen');
  await page.locator('#xd-search').fill(title);
  await page.locator('.xd-card-open', { hasText: title }).click();
  return page.getByRole('dialog', { name: 'Tekening bewerken' });
}

test('the text before, inside and after a styled word stays separately editable on the drawing', async ({ academyPage: page, academyOrigin, request }) => {
  const drawing = await createDrawing(request, academyOrigin, 'Opmaak ' + Date.now());
  const editor = await openDrawing(page, academyOrigin, drawing.title);
  await editor.locator('.xd-texts summary').click();
  const lines = editor.locator('.xd-texts input');
  await expect(lines).toHaveCount(8);
  await expect(lines.nth(0)).toHaveValue('De');
  await expect(lines.nth(2)).toHaveValue('komt op');
  const label = editor.locator('.xd-stage svg text').first();
  await label.locator('tspan').click();
  const edit = editor.locator('.xd-inline-text');
  await expect(edit).toBeFocused();
  await edit.fill('maan');
  await edit.press('Enter');
  await expect(label).toHaveText('De maan komt op');
  const chosen = editor.locator('.xd-picked');
  const bold = chosen.getByRole('button', { name: 'Vet', exact: true });
  await expect(bold).toHaveAttribute('aria-pressed', 'true');
  await bold.press('Space');
  await expect(label.locator('tspan')).toHaveCSS('font-weight', '400');
  await bold.click();
  await chosen.locator('.app-select-button').click();
  await editor.getByRole('option', { name: 'Georgia', exact: true }).click();
  await chosen.getByLabel('Grootte (px)').fill('40');
  await chosen.getByLabel('Grootte (px)').press('Tab');
  await chosen.getByRole('button', { name: 'Midden', exact: true }).click();
  await chosen.locator('.xd-colour').click();
  await editor.getByRole('button', { name: 'Koraal', exact: true }).click();
  await expect(label).toHaveAttribute('text-anchor', 'middle');
  await expect(label.locator('tspan')).toHaveCSS('font-size', '40px');
  await expect(label.locator('tspan')).toHaveCSS('font-weight', '700');
  await expect(label.locator('tspan')).toHaveAttribute('fill', '#f27874');
  await expect(label.locator('tspan')).toHaveAttribute('font-family', /Georgia/);
  await lines.nth(2).fill('schijnt');
  await lines.nth(2).press('Tab');
  await expect(label).toHaveText('De maan schijnt');
  await expect(label).toHaveCSS('font-weight', '400');
  await expect(label).toHaveCSS('font-size', '52px');
  await editor.getByRole('button', { name: 'Opslaan', exact: true }).click();
  await expect(editor).toBeHidden();
  const got = await request.get(academyOrigin + '/api/academy/drawings/' + drawing.id, { headers: AUTH });
  const { drawing: saved } = await got.json();
  expect(saved.svgMarkupMobile).toEqual(drawing.svgMarkupMobile);
  expect(saved.svgMarkup).toContain('font-weight="700"');
  expect(saved.svgMarkup).toContain('>maan</tspan> schijnt');
  expect(saved.svgMarkup).toContain('font-family="Georgia');
});

test('drawing emphasis stays on the selected words after editing, saving and reopening', async ({ academyPage: page, academyOrigin, request }, info) => {
  const drawing = await createDrawing(request, academyOrigin, 'Nadruk ' + Date.now());
  const editor = await openDrawing(page, academyOrigin, drawing.title);
  const label = editor.locator('.xd-stage svg text').first();
  const sun = label.locator('tspan').filter({ hasText: 'zon' });
  const input = editor.locator('.xd-inline-text');
  const controls = editor.getByRole('group', { name: 'Tekstopmaak' });
  const bold = controls.getByRole('button', { name: 'Vet', exact: true });
  const italic = controls.getByRole('button', { name: 'Cursieve tekst' });
  const underline = controls.getByRole('button', { name: 'Onderstreepte tekst' });
  await sun.click();
  await expect(underline).toHaveAttribute('aria-pressed', 'false');
  await input.press('ControlOrMeta+b');
  await expect(bold).toHaveAttribute('aria-pressed', 'false');
  await input.press('ControlOrMeta+i');
  await input.press('ControlOrMeta+u');
  await expect(input).toBeFocused();
  await expect(italic).toHaveAttribute('aria-pressed', 'true');
  await expect(underline).toHaveAttribute('aria-pressed', 'true');
  await input.press('Enter');
  await bold.click();
  await expect(sun).toHaveCSS('font-weight', '700');
  await expect(sun).toHaveCSS('font-style', 'italic');
  await expect(sun).toHaveCSS('font-synthesis', 'style');
  await expect(sun).toHaveCSS('text-decoration-line', 'underline');
  await expect(label).toHaveCSS('font-style', 'normal');
  await page.mouse.move(0, 0);
  await editor.locator('.xd-picked').screenshot({ path: info.outputPath('drawing-emphasis.png') });
  // The drawing code and other unrelated fields retain their own keyboard behaviour.
  expect(await editor.locator('.xd-code').evaluate(code => code.dispatchEvent(
    new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ctrlKey: true, key: 'u' })))).toBe(true);
  await editor.getByRole('button', { name: 'Opslaan', exact: true }).click();
  await expect(editor).toBeHidden();
  await openDrawing(page, academyOrigin, drawing.title);
  await sun.click();
  for (const button of [bold, italic, underline]) await expect(button).toHaveAttribute('aria-pressed', 'true');
  await italic.click();
  await underline.click();
  await expect(sun).toHaveCSS('font-style', 'normal');
  await expect(sun).toHaveCSS('text-decoration-line', 'none');
  await expect(sun).toHaveCSS('font-weight', '700');
});

test('pasted drawing emphasis stays on words and the list shortcut changes just one word group', async ({ academyPage: page, academyOrigin, request }) => {
  const drawing = await createDrawing(request, academyOrigin, 'Woorden ' + Date.now());
  const editor = await openDrawing(page, academyOrigin, drawing.title);
  await editor.locator('.xd-paste > summary').click();
  await editor.locator('.xd-code').fill('<svg viewBox="0 0 640 160"><rect width="25" height="25" text-decoration="underline"/>'
    + '<text x="50" y="95" font-size="52" font-style="italic" text-decoration="underline">De '
    + '<tspan font-style="oblique" text-decoration="overline">zon</tspan> komt op</text></svg>');
  const work = editor.locator('.xd-stage svg');
  await expect(editor.locator('.xd-notes')).toContainText('font-style');
  await expect(editor.locator('.xd-notes')).toContainText('text-decoration');
  await expect(work.locator('text')).toHaveCSS('font-style', 'italic');
  await expect(work.locator('rect[text-decoration], tspan[font-style], tspan[text-decoration]')).toHaveCount(0);
  await editor.locator('.xd-texts summary').click();
  const line = editor.locator('.xd-texts input').nth(1);
  await line.click();
  await page.keyboard.press('ControlOrMeta+u');
  await page.keyboard.press('ControlOrMeta+i');
  await expect(line).toBeFocused();
  await expect(line).toBeInViewport();
  await expect(work.locator('text')).toHaveText('De zon komt op');
  await expect(editor.locator('.xd-notes')).not.toContainText('overlappen');
  const words = work.locator('tspan');
  await expect(words).toHaveCount(3);
  await expect(words.nth(1)).toHaveCSS('font-style', 'normal');
  await expect(words.nth(1)).toHaveCSS('text-decoration-line', 'none');
  for (const index of [0, 2]) {
    await expect(words.nth(index)).toHaveCSS('font-style', 'italic');
    await expect(words.nth(index)).toHaveCSS('text-decoration-line', 'underline');
  }
});

test('enlargement uses the rendered size of each run, previews layout risks and can be undone per output', async ({ academyPage: page, academyOrigin, request }) => {
  const drawing = await createDrawing(request, academyOrigin, 'Leesbaarheid ' + Date.now(), wide.replace('1140', '1147'));
  const editor = await openDrawing(page, academyOrigin, drawing.title);
  const minimum = editor.locator('.xd-readability input');
  const preview = editor.locator('.xd-enlarge');
  const apply = editor.locator('.xd-resize-apply');
  const undo = editor.locator('.xd-resize-undo');
  const labels = editor.locator('.xd-stage svg text');
  const code = editor.locator('.xd-code');
  const original = await code.inputValue();
  await expect(minimum).toHaveValue('20');
  await expect(editor.locator('.xd-readability')).toContainText('15');
  await preview.click();
  await expect(code).toHaveValue(original);
  await expect(editor.getByRole('button', { name: 'Opslaan', exact: true })).toBeDisabled();
  await expect(labels.nth(0)).toHaveAttribute('font-size', '52');
  await expect(labels.nth(1)).toHaveAttribute('font-size', '40');
  await expect(labels.nth(2)).toHaveAttribute('font-size', '22');
  await expect(labels.nth(2).locator('tspan')).toHaveAttribute('font-size', '20');
  await expect(editor.locator('.xd-notes')).toContainText('buiten');
  await apply.click();
  await expect(code).not.toHaveValue(original);
  await editor.getByRole('button', { name: 'Telefoon', exact: true }).click();
  await expect(minimum).toHaveValue('19');
  await expect(labels.first().locator('tspan')).toHaveAttribute('dy', '48');
  await minimum.fill('26');
  await preview.click();
  await expect(editor.locator('.xd-notes')).toContainText('overlappen');
  await expect(labels.nth(1)).toHaveAttribute('font-size', '60');
  await editor.locator('.xd-resize-cancel').click();
  await expect(labels.nth(0)).toHaveAttribute('font-size', '30');
  await preview.click();
  await apply.click();
  await editor.getByRole('button', { name: 'Dia', exact: true }).click();
  await expect(minimum).toHaveValue('20');
  await undo.click();
  await expect(code).toHaveValue(original);
  await editor.getByRole('button', { name: 'Telefoon', exact: true }).click();
  await expect(minimum).toHaveValue('26');
  await expect(labels.first().locator('tspan').last()).toHaveCSS('font-size', '52px');
  await editor.getByRole('button', { name: 'Opslaan', exact: true }).click();
  await expect(editor).toBeHidden();
  const got = await request.get(academyOrigin + '/api/academy/drawings/' + drawing.id, { headers: AUTH });
  const { drawing: saved } = await got.json();
  expect(saved.svgMarkup).toEqual(drawing.svgMarkup);
  expect(saved.svgMarkupMobile).toContain('dy="48"');
  expect(saved.svgMarkupMobile).toContain('dx="2"');
  expect(saved.svgMarkupMobile).toContain('font-size="52"');
});

test('a new drawing on a slide guides the author through the prompt and validates both SVGs before insertion', async ({ academyPage: page, academyOrigin, request }) => {
  const title = 'Avond ' + Date.now();
  const result = await request.post(academyOrigin + '/api/elearning/expeditions', {
    headers: AUTH, data: { title, defaultLanguage: 'nl', enabledLanguages: ['nl', 'de'], modules: [{
      id: 'mod_new', title: { nl: title }, steps: [{
        id: 'stp_new', title: { nl: title }, blocks: [{ id: 'blk_new', type: 'custom_visual', data: { preset: 'placeholder' } }],
      }],
    }] },
  });
  const { expedition } = await result.json();
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async value => { window.copied = value; } } });
  });
  await page.goto(academyOrigin + '/expedities/' + expedition.id + '/bewerken');
  await page.locator('.el-step-row[data-step-id=stp_new]').click();
  const tools = page.locator('.el-drawing-tools');
  await expect(tools.getByRole('button', { name: 'Kies uit Tekeningen' })).toBeVisible();
  await expect(tools.getByRole('button', { name: /SVG plakken|Met AI maken/ })).toHaveCount(0);
  await tools.getByRole('button', { name: 'Tekening of animatie maken' }).click();
  const editor = page.getByRole('dialog', { name: 'Nieuwe tekening' });
  const field = editor.locator('.xd-code');
  await editor.getByRole('button', { name: 'Ik heb al code' }).click();
  await expect(field).toBeFocused();
  await editor.getByRole('button', { name: 'Annuleren' }).click();
  await expect(tools.getByRole('button', { name: 'Tekening of animatie maken' })).toBeVisible();
  await page.getByRole('button', { name: 'Tekening of animatie toevoegen' }).press('Enter');
  await expect(editor.getByRole('button', { name: 'Kies uit Tekeningen' })).toBeVisible();
  await editor.getByRole('button', { name: 'Animatie', exact: true }).click();
  await editor.getByLabel('Wat wil je animeren?').fill('De zon komt op');
  await editor.getByRole('button', { name: 'Kopieer de opdracht' }).click();
  await expect(field).toBeFocused();
  const prompt = await page.evaluate(() => window.copied);
  expect(prompt).toContain('Wat de animatie laat zien: De zon komt op');
  expect(prompt).toContain('keyTimes');
  expect(prompt).toContain('<tspan>');
  await field.fill('<svg><script>alert(1)</script></svg>');
  await expect(editor.locator('.xd-code-status')).toContainText('geen zichtbare onderdelen');
  await expect(editor.locator('.xd-stage > svg')).toHaveCount(0);
  const animated = wide.replace('r="95"/>', 'r="95"><animate attributeName="cy" from="400" to="147" dur="2s"/></circle>');
  await field.fill('Hier is je antwoord.\n```svg\n' + animated + '\n```');
  await expect(editor.locator('.xd-code-status')).toContainText('Animatie herkend');
  await editor.getByRole('button', { name: 'Opnieuw afspelen' }).click();
  await expect(editor.locator('.xd-stage svg animate')).toHaveCount(1);
  await editor.getByRole('button', { name: 'Telefoon', exact: true }).click();
  await expect(editor.locator('.xd-prompt-box .xd-prompt')).toContainText('720 900');
  await field.fill('<svg><text x="20"');
  await editor.getByRole('button', { name: 'Dia', exact: true }).click();
  const apply = editor.getByRole('button', { name: 'Op de dia zetten' });
  await apply.click();
  await expect(field).toHaveValue('<svg><text x="20"');
  await expect(field).toBeFocused();
  await expect(editor.locator('.xd-code-status')).toContainText('ontbreekt');
  await field.fill(phone);
  await editor.getByRole('button', { name: 'Bekijk de tekening', exact: true }).click();
  await expect(editor.locator('.xd-stage svg text').first()).toHaveText('Zonen zee');
  await apply.click();
  await expect(editor).toBeHidden();
  const stored = async () => {
    const response = await request.get(academyOrigin + '/api/elearning/expeditions/' + expedition.id, { headers: AUTH });
    return (await response.json()).expedition.modules[0].steps[0].blocks[0].data;
  };
  await expect.poll(async () => (await stored()).svgMarkupMobile).toContain('dy="48"');
  const saved = await stored();
  expect(saved.svgMarkup).toContain('<animate ');
  expect(saved.preset).toBe('custom-svg');
  // Editing only the German picture must not replace the original or either of its phone variants.
  await page.locator('#el-edit-lang-host .el-dd-trigger').click();
  await page.getByRole('option', { name: /Deutsch/ }).click();
  await expect(tools.getByRole('button', { name: 'Kleuren en teksten' })).toBeVisible();
  const word = page.locator('#el-canvas-card .xped-custom-svg-art text tspan').first();
  await expect(word).toHaveCSS('font-weight', '700');
  await word.click();
  const adjust = page.getByRole('dialog', { name: 'Kleuren en teksten' });
  await expect(adjust.locator('.xd-inline-text')).toBeFocused();
  await expect(adjust.locator('.xd-inline-text')).toHaveValue('zon');
  await adjust.locator('.xd-inline-text').fill('Sonne');
  await adjust.locator('.xd-inline-text').press('ControlOrMeta+i');
  await adjust.locator('.xd-inline-text').press('ControlOrMeta+u');
  await adjust.getByRole('button', { name: 'Op de dia zetten' }).click();
  await expect.poll(async () => (await stored()).drawingOverrides?.de?.svgMarkup || '').toContain('Sonne');
  const translated = await stored();
  expect(translated.drawingOverrides.de.svgMarkup).toContain('font-style="italic"');
  expect(translated.drawingOverrides.de.svgMarkup).toContain('text-decoration="underline"');
  expect(translated.svgMarkup).toEqual(saved.svgMarkup);
  expect(translated.svgMarkupMobile).toEqual(saved.svgMarkupMobile);
  expect(translated.drawingOverrides.de.svgMarkupMobile).toEqual(saved.svgMarkupMobile);
});

test('the learner sees the same mixed weights and line breaks on both outputs', async ({ academyPage: page, academyOrigin, request }) => {
  const title = 'Op zee ' + Date.now();
  const api = academyOrigin + '/api/elearning/expeditions';
  const emphasize = svg => svg.replace('<tspan ', '<tspan font-style="italic" text-decoration="underline" ');
  const result = await request.post(api, {
    headers: AUTH, data: { title, defaultLanguage: 'nl', enabledLanguages: ['nl'], modules: [{
      id: 'mod_sea', title: { nl: title }, steps: [{
        id: 'stp_sea', title: { nl: title }, blocks: [{ id: 'blk_sea', type: 'custom_visual',
          data: { preset: 'custom-svg', svgMarkup: emphasize(wide), svgMarkupMobile: emphasize(phone), alt: { nl: 'Zon en zee' } } }],
      }],
    }] },
  });
  const { expedition } = await result.json();
  const published = await request.post(api + '/' + expedition.id + '/sharing', {
    headers: AUTH, data: { action: 'update_public', enabled: true },
  });
  const { share } = await published.json();
  await page.goto(academyOrigin + '/start/' + share.token);
  await page.getByRole('button', { name: 'Start de xPEDitie' }).click();
  const label = page.locator('.xped-custom-svg-art:visible text').first();
  await expect(label).toHaveText('De zon komt op');
  await expect(label).toHaveCSS('font-weight', '400');
  await expect(label.locator('tspan')).toHaveCSS('font-weight', '700');
  await expect(label.locator('tspan')).toHaveCSS('font-style', 'italic');
  await expect(label.locator('tspan')).toHaveCSS('font-synthesis', 'style');
  await expect(label.locator('tspan')).toHaveCSS('text-decoration-line', 'underline');
  await page.setViewportSize({ width: 375, height: 750 });
  await expect(label).toHaveText('Zonen zee');
  await expect(label.locator('tspan')).toHaveAttribute('dy', '48');
  await expect(label.locator('tspan')).toHaveAttribute('dx', '2');
  await expect(label.locator('tspan')).toHaveCSS('font-style', 'italic');
  await expect(label.locator('tspan')).toHaveCSS('text-decoration-line', 'underline');
});

test.describe('a narrow touch screen', () => {
  test.use({ viewport: { width: 375, height: 750 }, hasTouch: true });

  test('a German author can copy an existing drawing, edit with touch and recognise outlined text', async ({ academyPage: page, academyOrigin, request }, info) => {
    const title = 'Meer ' + Date.now();
    const response = await request.post(academyOrigin + '/api/academy/drawings', {
      headers: AUTH, data: { title, language: 'de', svgMarkup: wide },
    });
    const { drawing } = await response.json();
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.context().addCookies([{ name: 'xped-language', value: 'de', url: academyOrigin }]);
    await page.goto(academyOrigin + '/tekeningen');
    await page.getByRole('button', { name: 'Neue Zeichnung' }).tap();
    const editor = page.getByRole('dialog', { name: 'Neue Zeichnung' });
    await editor.getByRole('button', { name: 'Mit einer Kopie beginnen' }).tap();
    const picker = page.locator('dialog').last();
    await picker.locator('input[type=search]').fill(title);
    await picker.locator('.xd-card-open').first().tap();
    await expect(editor.getByLabel('Titel')).toHaveValue(title + ' (Kopie)');
    await editor.locator('.xd-stage svg tspan').first().tap();
    await editor.locator('.xd-inline-text').fill('Sonne');
    await editor.locator('.xd-inline-text').press('Enter');
    await editor.getByRole('button', { name: 'Kursiv', exact: true }).tap();
    await editor.getByRole('button', { name: 'Unterstrichen', exact: true }).tap();
    for (const theme of ['light', 'dark']) {
      await page.evaluate(value => document.documentElement.dataset.theme = value, theme);
      await editor.locator('.xd-picked').scrollIntoViewIfNeeded();
      await page.screenshot({ animations: 'disabled', path: info.outputPath('studio-de-' + theme + '.png') });
      expect(await editor.locator('.el-dialog-body').evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
    }
    await editor.getByRole('button', { name: 'Smartphone', exact: true }).tap();
    await editor.getByRole('button', { name: 'Kopie fürs Smartphone erstellen' }).tap();
    await expect(editor.locator('.xd-code')).toBeVisible();
    await editor.locator('.xd-code').fill('<svg viewBox="0 0 300 500"><path d="M10 10h10v15h-10z"><animate attributeName="opacity" from="0" to="1" dur="1s"/></path></svg>');
    await expect(editor).toContainText('Als Formen gezeichnete Buchstaben');
    await expect(editor.locator('.xd-stage animate')).toHaveCount(0);
    await editor.getByRole('button', { name: 'Speichern', exact: true }).tap();
    await expect(editor).toBeHidden();
    const listed = await request.get(academyOrigin + '/api/academy/drawings', { headers: AUTH });
    const all = (await listed.json()).drawings;
    expect(all.find(item => item.id === drawing.id).svgMarkup).toEqual(drawing.svgMarkup);
    const copy = all.find(item => item.title === title + ' (Kopie)');
    expect(copy.svgMarkup).toContain('Sonne');
    expect(copy.svgMarkup).toContain('font-style="italic"');
    expect(copy.svgMarkup).toContain('text-decoration="underline"');
    expect(copy.svgMarkupMobile).toContain('<animate ');
    expect(copy.language).toBe('de');
  });
});
