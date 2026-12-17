const { test, expect, signIn } = require('./helpers/academy-service');

const ADMIN = { Authorization: 'Bearer academy-preview-token' };
const author = { uid: 'preview-editor', email: 'editor@example.test', token: 'academy-preview-editor' };
const still = '<svg viewBox="0 0 1120 500"><title>Avond</title><circle cx="560" cy="250" r="95" fill="#FFD617"/></svg>';
const animate = track => still.replace('fill="#FFD617"/>', 'fill="#FFD617">' + track + '</circle>');

async function interceptClipboard(page) {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: {
      write: async ([item]) => { window.copied = await (await item.getType('text/plain')).text(); },
      writeText: async value => { window.copied = value; },
    } });
  });
}

async function copyPrompt(editor, page) {
  await editor.getByRole('button', { name: 'Kopieer de opdracht' }).click();
  await expect(editor.locator('.xd-code')).toBeFocused();
  return page.evaluate(() => window.copied);
}

test('the admin can change each global prompt independently for the next copy by a second author', async ({
  academyPage: admin, academyOrigin, request, browser,
}) => {
  const grant = await request.post(academyOrigin + '/api/academy/authors', {
    headers: ADMIN, data: { action: 'grant', email: author.email },
  });
  expect(grant.ok()).toBeTruthy();
  const editor = await browser.newPage();
  const patch = async (type, value) => {
    const section = admin.locator('[data-prompt-kind=' + type + ']');
    await section.locator('summary').click();
    await section.getByRole('textbox').fill(value);
    await section.getByRole('button', { name: 'Opslaan voor alle auteurs' }).click();
    await expect(section.getByRole('status')).toContainText('Opgeslagen');
  };
  try {
    await signIn(editor, academyOrigin, author);
    await interceptClipboard(editor);
    await admin.goto(academyOrigin + '/instellingen');
    const reading = editor.waitForResponse('**/api/academy/drawing-prompts');
    await editor.goto(academyOrigin + '/instellingen');
    expect((await (await reading).json()).editable).toBe(false);
    await expect(editor.locator('#acct-prompts')).toBeHidden();

    // A change made after opening the composer must still reach the next copy.
    await editor.goto(academyOrigin + '/tekeningen');
    await editor.locator('#xd-new').click();
    const modal = editor.getByRole('dialog');
    await modal.getByLabel('Wat moet de tekening laten zien?').fill('Uitzicht op zee');
    await patch('drawing', 'Gebruik een ronde zon en <text>.');
    const drawing = await copyPrompt(modal, editor);
    expect(drawing).toContain('Gebruik een ronde zon en <text>.');
    expect(drawing).toContain('Uitzicht op zee');
    expect(drawing).toContain('in het Nederlands');
    expect(drawing).toContain('1120 500');
    await modal.getByRole('button', { name: 'Terug naar je idee' }).click();
    await modal.getByRole('button', { name: 'Animatie', exact: true }).click();
    const unchanged = await copyPrompt(modal, editor);
    expect(unchanged).toContain('één rustige beweging');
    expect(unchanged).not.toContain('Gebruik een ronde zon');
    await patch('animation', 'Laat de zon langzaam ondergaan.');

    const course = await request.post(academyOrigin + '/api/elearning/expeditions', {
      headers: { Authorization: 'Bearer ' + author.token },
      data: { title: 'Avondwandeling', defaultLanguage: 'nl', enabledLanguages: ['nl'], modules: [{
        id: 'mod_new', title: { nl: 'Avond' }, steps: [{
          id: 'stp_new', title: { nl: 'Avond' }, blocks: [{ id: 'blk_new', type: 'custom_visual', data: { preset: 'placeholder' } }],
        }],
      }] },
    });
    const { expedition } = await course.json();
    await editor.goto(academyOrigin + '/expedities/' + expedition.id + '/bewerken');
    await editor.locator('.el-step-row[data-step-id=stp_new]').click();
    await editor.getByRole('button', { name: 'Tekening of animatie toevoegen' }).click();
    await modal.getByRole('button', { name: 'Animatie', exact: true }).click();
    await modal.getByLabel('Wat wil je laten bewegen?').fill('Zon boven zee');
    const motion = await copyPrompt(modal, editor);
    expect(motion).toContain('Laat de zon langzaam ondergaan.');
    expect(motion).toContain('animateTransform');
    expect(motion).toContain('Zon boven zee');
    expect(motion).not.toContain('Gebruik een ronde zon');
    await modal.getByRole('button', { name: 'Telefoon', exact: true }).click();
    await modal.getByRole('button', { name: 'Terug naar je idee' }).click();
    await modal.getByRole('button', { name: 'Tekening', exact: true }).click();
    const slideStill = await copyPrompt(modal, editor);
    expect(slideStill).toContain('Gebruik een ronde zon');
    expect(slideStill).toContain('720 900');

    await admin.reload();
    const drawingSection = admin.locator('[data-prompt-kind=drawing]');
    await drawingSection.locator('summary').click();
    await expect(drawingSection.getByRole('textbox')).toHaveValue('Gebruik een ronde zon en <text>.');
    await drawingSection.getByRole('button', { name: 'Standaardtekst terugzetten' }).click();
    await drawingSection.getByRole('button', { name: 'Opslaan voor alle auteurs' }).click();
    await expect(drawingSection.getByRole('status')).toContainText('Opgeslagen');
    const final = await request.get(academyOrigin + '/api/academy/drawing-prompts', { headers: ADMIN });
    expect((await final.json()).prompts).toEqual({ drawing: null, animation: 'Laat de zon langzaam ondergaan.' });
  } finally {
    await editor.close();
    await request.patch(academyOrigin + '/api/academy/drawing-prompts', { headers: ADMIN, data: { drawing: null, animation: null } });
    await request.post(academyOrigin + '/api/academy/authors', { headers: ADMIN, data: { action: 'revoke', email: author.email } });
  }
});

test('the animated flow keeps the draft, guides recovery, and can explicitly keep a still', async ({ academyPage: page, academyOrigin }) => {
  await interceptClipboard(page);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(academyOrigin + '/tekeningen');
  await page.locator('#xd-new').click();
  const editor = page.getByRole('dialog');
  await editor.getByRole('button', { name: 'Animatie', exact: true }).click();
  await editor.getByLabel('Wat wil je laten bewegen?').fill('Een gele zon');
  await expect(editor.locator('[aria-current=step]')).toHaveText('1. Beschrijf je idee');
  await copyPrompt(editor, page);
  await expect(editor.locator('[aria-current=step]')).toHaveText('2. Plak en bewerk');
  const code = editor.locator('.xd-code');
  const status = editor.locator('.xd-code-status');
  const invalid = 'Kies een versie.\n' + still + '\nOf deze.\n' + still;
  await code.fill(invalid);
  await expect(status).toContainText('meerdere tekeningen');
  await editor.getByRole('button', { name: 'Terug naar je idee' }).click();
  await expect(editor.getByLabel('Wat wil je laten bewegen?')).toHaveValue('Een gele zon');
  await editor.getByRole('button', { name: 'Ik heb al code' }).click();
  await expect(code).toHaveValue(invalid);
  await code.fill('<svg><image href="https://example.invalid/image.svg"/></svg>');
  await expect(status).toContainText('geen zichtbare onderdelen');
  await expect(editor.locator('.xd-stage image')).toHaveCount(0);
  const save = editor.getByRole('button', { name: 'Opslaan', exact: true });
  for (const track of ['', '<animate attributeName="fill" from="blue" to="red" dur="1s"/>',
    '<animate attributeName="cx" from="0" to="0" dur="2s"/>']) {
    await code.fill(animate(track));
    await expect(status).toContainText('geen ondersteunde animatie');
    await expect(save).toBeDisabled();
    await expect(editor.getByRole('button', { name: 'Opnieuw afspelen' })).toBeHidden();
  }
  await editor.getByRole('button', { name: 'Kopieer herstelopdracht' }).click();
  await expect(editor.getByText('Plak de herstelopdracht', { exact: false })).toBeVisible();
  expect(await page.evaluate(() => window.copied)).toContain('Herstel je vorige antwoord');
  await expect(code).toHaveValue(/attributeName="cx"/);
  await expect.poll(() => editor.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThan(2);
  await editor.getByRole('button', { name: 'Als tekening houden' }).click();
  await expect(save).toBeEnabled();
  await expect(code).not.toHaveValue(/<animate/);
  const unique = 'Avond ' + Date.now();
  await editor.getByLabel('Titel').fill(unique);
  await editor.getByRole('button', { name: 'Alle mappen' }).click();
  const folders = editor.locator('.xd-folder-list button');
  const folder = await folders.nth(4).textContent();
  await folders.nth(4).click();
  await save.click();
  await expect(editor).toBeHidden();
  await page.reload();
  await page.locator('#xd-new').click();
  await editor.getByRole('button', { name: 'Ik heb al code' }).click();
  await expect(folders.first()).toHaveText(folder);
});

async function openExisting(page, origin, request, markup) {
  const title = 'Avondlicht ' + Date.now();
  const url = origin + '/api/academy/drawings';
  const response = await request.post(url, { headers: ADMIN, data: { title, svgMarkup: markup } });
  expect(response.status()).toBe(201);
  const { drawing } = await response.json();
  const latest = async () => (await (await request.get(url + '/' + drawing.id, { headers: ADMIN })).json()).drawing;
  await page.clock.install();
  await page.goto(origin + '/tekeningen');
  await page.locator('#xd-search').fill(title);
  await page.locator('.xd-card-open', { hasText: title }).click();
  const editor = page.getByRole('dialog', { name: 'Tekening bewerken' });
  return { drawing, latest, editor, code: editor.locator('.xd-code') };
}

test('a unitless clock plays in the editor and an accidental still cannot overwrite the last animation', async ({
  academyPage: page, academyOrigin, request,
}) => {
  const markup = animate('<animate attributeName="r" from="18" to="56" dur="4" repeatCount="indefinite"/>');
  const { drawing, latest, editor, code } = await openExisting(page, academyOrigin, request, markup);
  expect(drawing.isAnimated).toBe(true);
  const replay = editor.getByRole('button', { name: 'Opnieuw afspelen' });
  await replay.click();
  const radii = await editor.locator('.xd-stage svg').evaluate(svg => {
    svg.pauseAnimations();
    return [0.2, 2.2].map(seconds => {
      svg.setCurrentTime(seconds);
      return svg.querySelector('circle').r.animVal.value;
    });
  });
  expect(radii[1]).toBeGreaterThan(radii[0]);
  // Even a change to the next prompt cannot authorise discarding the animation.
  await editor.locator('.xd-paste summary').click();
  await code.fill(still);
  await expect(editor.locator('.xd-save-status')).toContainText('Automatisch opslaan gepauzeerd');
  await expect(editor.locator('.xd-code-status')).toContainText('geen ondersteunde animatie');
  await expect(editor.getByRole('button', { name: 'Kopieer herstelopdracht' })).toBeVisible();
  await editor.locator('.xd-compose > summary').click();
  await editor.getByRole('button', { name: 'Tekening', exact: true }).click();
  for (const name of ['Opslaan', 'Kopie maken', 'Duitse versie maken']) {
    await expect(editor.getByRole('button', { name, exact: true })).toBeDisabled();
  }
  await page.clock.fastForward(1400);
  expect((await latest()).svgMarkup).toBe(drawing.svgMarkup);
  await editor.getByRole('button', { name: 'Als tekening houden' }).click();
  await expect(editor.locator('.xd-save-status')).toContainText('Opgeslagen in de bibliotheek');
  expect((await latest()).isAnimated).toBe(false);
});

test('an author asking for animation on an existing still can repair the reply before autosave', async ({
  academyPage: page, academyOrigin, request,
}) => {
  await interceptClipboard(page);
  const { drawing, latest, editor, code } = await openExisting(page, academyOrigin, request, still);
  await editor.locator('.xd-compose > summary').click();
  await editor.getByRole('button', { name: 'Animatie', exact: true }).click();
  await editor.getByRole('button', { name: 'Kopieer de opdracht' }).click();
  await expect(editor.getByText('Opdracht gekopieerd.', { exact: false })).toBeVisible();
  expect(await page.evaluate(() => window.copied)).toContain('animateTransform');
  await code.fill(animate('<animate attributeName="r" from="18" to="56" dur="0"/>'));
  await expect(editor.getByRole('button', { name: 'Als tekening houden' })).toBeVisible();
  await page.clock.fastForward(1400);
  expect((await latest()).svgMarkup).toBe(drawing.svgMarkup);
  await code.fill(animate('<animate attributeName="r" from="18" to="56" dur="0.5"/>'));
  await expect(editor.getByRole('button', { name: 'Als tekening houden' })).toBeHidden();
  await expect(editor.getByRole('button', { name: 'Opnieuw afspelen' })).toBeVisible();
  await expect(editor.locator('.xd-save-status')).toContainText('Opgeslagen in de bibliotheek');
  expect((await latest()).isAnimated).toBe(true);
});

test('a newly placed animation keeps one library entry under the chosen name and folder', async ({ academyPage: page, academyOrigin, request }) => {
  const title = 'Ochtendzon ' + Date.now();
  const response = await request.post(academyOrigin + '/api/elearning/expeditions', {
    headers: ADMIN, data: { title: 'Wandeling ' + title, defaultLanguage: 'nl', enabledLanguages: ['nl'], modules: [{
      id: 'mod_new', title: { nl: 'Ochtend' }, steps: [{
        id: 'stp_new', title: { nl: 'Opstaan' }, blocks: [{ id: 'blk_morning', type: 'custom_visual', data: { preset: 'placeholder' } }],
      }],
    }] },
  });
  const { expedition } = await response.json();
  const made = await request.post(academyOrigin + '/api/academy/drawing-folders', {
    headers: ADMIN, data: { name: title, language: 'nl' },
  });
  const { folder } = await made.json();
  await page.goto(academyOrigin + '/expedities/' + expedition.id + '/bewerken');
  await page.locator('.el-step-row[data-step-id=stp_new]').click();
  await page.getByRole('button', { name: 'Tekening of animatie toevoegen' }).click();
  const editor = page.getByRole('dialog');
  await editor.getByRole('button', { name: 'Animatie', exact: true }).click();
  await editor.getByRole('button', { name: 'Ik heb al code' }).click();
  await editor.locator('.xd-code').fill(animate('<animate attributeName="cy" from="411" to="250" dur="3s"/>'));
  await expect(editor.getByRole('button', { name: 'Uit cursussen', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(editor.getByLabel('Titel')).toHaveValue('');
  await editor.getByLabel('Titel').fill(title);
  await editor.getByRole('button', { name: 'Alle mappen' }).click();
  await editor.getByRole('button', { name: title, exact: true }).click();
  await editor.getByRole('button', { name: 'Op de dia zetten' }).click();
  await expect(editor).toBeHidden();
  const listing = await request.get(academyOrigin + '/api/academy/drawings', { headers: ADMIN });
  const entries = (await listing.json()).drawings.filter(item => item.svgMarkup.includes('from="411"'));
  expect(entries).toHaveLength(1);
  expect(entries[0]).toMatchObject({ title, folder: folder.id, isAnimated: true });
  await page.goto(academyOrigin + '/tekeningen');
  await page.getByRole('button', { name: /^Animaties/ }).click();
  await expect(page.locator('.xd-card-open', { hasText: title })).toHaveCount(1);
});

test('a clipboard refusal selects the whole instruction, and a failed fetch keeps the draft for retry', async ({
  academyPage: page, academyOrigin,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => { throw new Error('Declined'); } } });
  });
  await page.goto(academyOrigin + '/tekeningen');
  await page.locator('#xd-new').click();
  const dialog = page.getByRole('dialog');
  const topic = dialog.getByLabel('Wat moet de tekening laten zien?');
  const copy = dialog.getByRole('button', { name: 'Kopieer de opdracht' });
  await topic.fill('Zon en zee');
  await page.route('**/api/academy/drawing-prompts', route => route.fulfill({ status: 503, json: {} }));
  await copy.click();
  await expect(dialog.getByText('De actuele opdracht kon niet worden opgehaald.', { exact: false })).toBeVisible();
  await expect(topic).toHaveValue('Zon en zee');
  await page.unroute('**/api/academy/drawing-prompts');
  await copy.click();
  await expect(dialog.getByText('Kopieer de geselecteerde opdracht', { exact: false })).toBeVisible();
  await expect(dialog.locator('.xd-prompt')).toBeVisible();
  const selected = await page.evaluate(() => getSelection().toString());
  expect(selected).toContain('Zon en zee');
  expect(selected).toContain('alleen de SVG-code');
  await dialog.getByRole('button', { name: 'Verder naar de code' }).click();
  await expect(dialog.locator('.xd-code')).toBeFocused();
});
