const { test, expect } = require('./helpers/academy-service');

const AUTH = { Authorization: 'Bearer academy-preview-token' };

test('authors tell e-learnings and interactive presentations apart, and archive what is done', async ({ academyPage: page, academyOrigin, request }) => {
  for (const [title, deliveryMode] of [['Zelf volgen', 'elearning'], ['Avond in de wijk', 'presentation']]) {
    const made = await request.post(academyOrigin + '/api/elearning/expeditions', { headers: AUTH, data: { title, deliveryMode } });
    expect(made.ok()).toBe(true);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(academyOrigin + '/expedities');
  const row = title => page.getByRole('row').filter({ hasText: title });
  await expect(row('Avond in de wijk').locator('.ac-kind-badge')).toHaveText('Interactieve presentatie');

  const choose = async (filter, option) => {
    await page.locator(filter + '-button').click();
    await page.locator(filter + '-menu').getByRole('option', { name: option, exact: true }).click();
  };
  await choose('#ac-library-kind', 'Interactieve presentatie');
  await expect(row('Zelf volgen')).toHaveCount(0);
  await expect(row('Avond in de wijk')).toBeVisible();
  await choose('#ac-library-kind', 'Alle soorten');

  // The kind is changed from the menu of the course.
  await row('Zelf volgen').getByRole('button', { name: /Meer acties/ }).click();
  await page.getByRole('menuitem', { name: /Soort wijzigen/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Soort wijzigen' });
  await expect(dialog.getByRole('radio', { name: /^E-learning Mensen/ })).toBeChecked();
  await dialog.getByRole('radio', { name: /^E-learning én presentatie/ }).check();
  await dialog.getByRole('button', { name: 'Opslaan' }).click();
  await expect(row('Zelf volgen').locator('.ac-kind-badge')).toHaveText('E-learning én presentatie');

  await row('Zelf volgen').getByRole('button', { name: /Meer acties/ }).click();
  await page.getByRole('menuitem', { name: 'Archiveren' }).click();
  await expect(row('Zelf volgen')).toHaveCount(0);
  await choose('#ac-library-archived', 'Gearchiveerde expedities');
  await row('Zelf volgen').getByRole('button', { name: /Meer acties/ }).click();
  await page.getByRole('menuitem', { name: 'Terugzetten in de lijst' }).click();
  await expect(row('Zelf volgen')).toHaveCount(0);
  await choose('#ac-library-archived', 'Actieve expedities');
  await expect(row('Zelf volgen')).toBeVisible();
});

test('an erased meeting is gone from the results', async ({ academyPage: page, academyOrigin, request }) => {
  const { expedition: starter } = await (await request.get(academyOrigin + '/api/academy/starters/wij-teams-live', { headers: AUTH })).json();
  const { expedition } = await (await request.post(academyOrigin + '/api/elearning/expeditions', { headers: AUTH, data: starter })).json();
  const api = academyOrigin + '/api/elearning/expeditions/' + expedition.id;
  await request.post(api + '/sharing', { headers: AUTH, data: { action: 'update_public', enabled: true, collectResponses: true } });
  const { session, slides } = await (await request.post(api + '/live-sessions', { headers: AUTH, data: {} })).json();
  const index = slides.findIndex(slide => slide.blocks.some(block => block.type === 'myth_fact'));
  const live = academyOrigin + '/api/elearning/public/live/' + session.code;
  await request.patch(academyOrigin + '/api/elearning/live-sessions/' + session.code, { headers: AUTH, data: { currentSlideIndex: index + 1 } });
  const { collectionVersion } = await (await request.get(live + '?sid=lrn_rehearsal_1')).json();
  const sent = await request.post(live + '/answer', { data: { sessionId: 'lrn_rehearsal_1', blockId: slides[index].blocks.find(block => block.type === 'myth_fact').id, value: 'myth', consent: true, collectionVersion } });
  expect((await sent.json()).stored).toBe(true);
  await page.goto(academyOrigin + '/expedities/' + expedition.id + '/resultaten');
  await expect(page.locator('#ac-report-meetings tbody tr')).toHaveCount(1);
  await page.locator('#ac-report-meetings').getByRole('button', { name: /[Ww]issen|[Vv]erwijder/ }).click();
  const dialog = page.locator('#ac-erase-meeting');
  await expect(dialog).toContainText('1 deelnemer');
  // Erasing answers needs the same deliberate tick as erasing a course.
  await expect(dialog.locator('[type=submit]')).toBeDisabled();
  await dialog.getByRole('checkbox').check();
  await dialog.locator('[type=submit]').click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('#ac-report-meetings tbody tr')).toHaveCount(0);
});

test('the course page changes the kind and archives; the account menu leads to the archive and the trash', async ({ academyPage: page, academyOrigin, request }) => {
  const { expedition } = await (await request.post(academyOrigin + '/api/elearning/expeditions', { headers: AUTH, data: { title: 'Naar het archief' } })).json();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(academyOrigin + '/expedities/' + expedition.id);
  await page.locator('#xc-kind-button').click();
  await page.getByRole('option', { name: 'Interactieve presentatie' }).click();
  await expect(page.getByText('Soort opgeslagen.')).toBeVisible();
  await page.getByRole('button', { name: 'Archiveren' }).click();
  await expect(page.getByRole('button', { name: 'Terugzetten in de lijst' })).toBeVisible();
  await page.locator('#ac-settings-toggle').click();
  await page.getByRole('link', { name: 'Archief' }).click();
  const row = page.getByRole('row').filter({ hasText: 'Naar het archief' });
  await expect(row.locator('.ac-kind-badge')).toHaveText('Interactieve presentatie');

  await page.goto(academyOrigin + '/expedities/' + expedition.id);
  await page.getByRole('link', { name: 'Naar prullenbak' }).click();
  await expect(page).toHaveURL(/#instellingen$/);
  await request.post(academyOrigin + '/api/academy/courses/' + expedition.id + '/trash', { headers: AUTH, data: {} });
  await page.locator('#ac-settings-toggle').click();
  await page.getByRole('link', { name: 'Prullenbak' }).click();
  await expect(page.locator('#ac-trash-list')).toContainText('Naar het archief');
  await page.getByRole('button', { name: 'Terugzetten · Naar het archief' }).click();
  await expect(page.locator('#ac-trash-list')).not.toContainText('Naar het archief');
});

test('up to three folders are pinned in the bar and open with one click', async ({ academyPage: page, academyOrigin, request }) => {
  const made = {};
  for (const name of ['Pin Beijum', 'Pin Selwerd', 'Pin Lewenborg', 'Pin Paddepoel']) made[name] = (await (await request.post(academyOrigin + '/api/academy/folders', { headers: AUTH, data: { name } })).json()).id;
  const { expedition } = await (await request.post(academyOrigin + '/api/elearning/expeditions', { headers: AUTH, data: { title: 'In de map' } })).json();
  await request.put(academyOrigin + '/api/academy/expeditions/' + expedition.id + '/folder', { headers: AUTH, data: { folderId: made['Pin Selwerd'] } });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(academyOrigin + '/expedities');
  await page.getByRole('button', { name: 'Mapacties' }).click();
  await page.getByRole('menuitem', { name: 'Mappen vastpinnen…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Mappen vastpinnen' });
  for (const name of ['Pin Beijum', 'Pin Selwerd', 'Pin Lewenborg']) await dialog.getByRole('checkbox', { name }).check();
  await expect(dialog.getByRole('checkbox', { name: 'Pin Paddepoel' })).toBeDisabled();
  await dialog.getByRole('button', { name: 'Opslaan' }).click();
  const pins = page.getByRole('group', { name: 'Vastgepinde mappen' });
  await expect(pins.getByRole('button', { name: /^Pin / })).toHaveText(['Pin Beijum', 'Pin Lewenborg', 'Pin Selwerd']);
  const shortcut = pins.getByRole('button', { name: 'Pin Selwerd', exact: true });
  await shortcut.click();
  await expect(page.getByRole('row').filter({ hasText: 'In de map' })).toBeVisible();
  await expect(page.locator('#el-dash-grid tbody tr')).toHaveCount(1);
  expect((await page.locator('#academy-folder-bar').boundingBox()).height).toBeLessThan(70);
  // Pressing the pinned folder again shows everything, and the pins survive a reload.
  await shortcut.click();
  await expect(shortcut).toHaveAttribute('aria-pressed', 'false');
  await page.reload();
  await expect(pins.getByRole('button', { name: /^Pin / })).toHaveCount(3);
  await expect(pins.getByRole('button', { name: /^Opties voor map/ })).toHaveCount(3);
});

/* How a type label looks where it stands: its picture, the colours of the picture and the name, and whatever would
   make it a chip. */
function looks(label) {
  return label.evaluate(node => {
    const own = getComputedStyle(node);
    const picture = getComputedStyle(node, '::before');
    const box = node.getBoundingClientRect();
    return {
      text: own.color, background: own.backgroundColor, border: parseFloat(own.borderTopWidth) + parseFloat(own.borderBottomWidth),
      paddingBlock: parseFloat(own.paddingTop) + parseFloat(own.paddingBottom),
      picture: picture.maskImage || picture.webkitMaskImage, pictureColour: picture.backgroundImage !== 'none' ? picture.backgroundImage : picture.backgroundColor,
      pictureWidth: parseFloat(picture.width), pictureHeight: parseFloat(picture.height), height: box.height,
    };
  });
}

test('each type of course is a label with its own picture and colour, in the library, the results and above the preview', async ({ academyPage: page, academyOrigin, request }) => {
  const kinds = { elearning: 'Pijn op eigen tempo', presentation: 'Wijkavond over pijn', hybrid: 'Les met terugkijken' };
  const ids = {};
  for (const [deliveryMode, title] of Object.entries(kinds)) {
    const made = await request.post(academyOrigin + '/api/elearning/expeditions', { headers: AUTH, data: { title, deliveryMode } });
    ids[deliveryMode] = (await made.json()).expedition.id;
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  const names = { elearning: 'E-learning', presentation: 'Interactieve presentatie', hybrid: 'E-learning én presentatie' };
  const checkLabels = async (labelOf) => {
    const seen = {};
    for (const kind of Object.keys(kinds)) {
      const label = labelOf(kinds[kind]);
      await expect(label).toHaveText(names[kind]);
      seen[kind] = await looks(label);
      // A label, not a chip: no fill, no border and no padding around the name.
      expect(seen[kind].background).toBe('rgba(0, 0, 0, 0)');
      expect(seen[kind].border).toBe(0);
      expect(seen[kind].paddingBlock).toBe(0);
      expect(seen[kind].picture).toMatch(/^url\(/);
      expect(seen[kind].pictureHeight).toBeGreaterThan(14);
    }
    // Three different pictures; the one for both is twice as wide. The colours of e-learning and a presentation
    // differ, and both return in the picture for both.
    expect(new Set(Object.values(seen).map(look => look.picture)).size).toBe(3);
    expect(seen.hybrid.pictureWidth).toBeGreaterThan(seen.elearning.pictureWidth * 1.7);
    expect(seen.elearning.text).not.toBe(seen.presentation.text);
    expect(seen.hybrid.pictureColour).toContain(seen.elearning.text);
    expect(seen.hybrid.pictureColour).toContain(seen.presentation.text);
  };

  await page.goto(academyOrigin + '/expedities');
  await checkLabels(title => page.getByRole('row').filter({ hasText: title }).locator('.ac-kind-badge'));
  await page.goto(academyOrigin + '/resultaten');
  await checkLabels(title => page.getByRole('row').filter({ hasText: title }).locator('.ac-kind-badge'));
  // The result rows follow the library. Each type is directly below the course title, beside its cover.
  for (const title of Object.values(kinds)) {
    const row = page.getByRole('row').filter({ hasText: title });
    const label = await row.locator('.ac-kind-badge').boundingBox();
    const name = await row.getByRole('link',{ name:title, exact:true }).boundingBox();
    expect(Math.abs(name.x - label.x), title).toBeLessThanOrEqual(1.5);
    expect(label.y, title).toBeGreaterThanOrEqual(name.y + name.height);
    expect(label.y - name.y - name.height, title).toBeLessThanOrEqual(4);
  }

  // Above the preview the type is named for every type, a size larger, before the situations of a course for both.
  const sizes = {};
  for (const kind of Object.keys(kinds)) {
    await page.goto(academyOrigin + '/expedities/' + ids[kind] + '/bewerken?modus=voorbeeld');
    const label = page.locator('#el-pv-kind');
    await expect(label).toHaveText(names[kind]);
    await expect(label).toBeVisible();
    sizes[kind] = (await looks(label)).pictureHeight;
  }
  await expect(page.getByRole('radio', { name: 'Zelf volgen' })).toBeVisible();
  expect(sizes.presentation).toBeGreaterThan(17);
});
