const { test, expect } = require('./helpers/academy-service');
const Model = require('../static/js/elearning-model');

const AUTH = { Authorization: 'Bearer academy-preview-token' };

function step(nl, de, blocks = []) {
  const made = Model.createStep(nl, nl);
  made.title = Model.loc(nl, '', de);
  made.blocks = blocks;
  made.status = blocks.length ? 'draft' : 'empty';
  return made;
}

function station(index, nl, de, steps) {
  const made = Model.createModule('blank', index);
  made.title = Model.loc(nl, '', de);
  made.steps = steps;
  return made;
}

function block(type, change) {
  const made = Model.createBlock(type);
  if (change) change(made.data, made);
  return made;
}

async function createCourse(request, origin, title, modules) {
  const draft = Model.createExpeditionPreset('blank', title, 'nl');
  draft.modules = modules;
  const created = await request.post(origin + '/api/elearning/expeditions', { headers: AUTH, data: draft });
  expect(created.ok()).toBeTruthy();
  return (await created.json()).expedition;
}

async function stored(request, origin, id) {
  return (await (await request.get(origin + '/api/elearning/expeditions/' + id, { headers: AUTH })).json()).expedition;
}

async function openStep(page, origin, course, modIndex = 0, stepIndex = 0) {
  await page.setViewportSize({ width: 1280, height: 860 });
  const mod = course.modules[modIndex];
  await page.goto(origin + '/expedities/' + course.id + '/bewerken?module=' + mod.id + '&step=' + mod.steps[stepIndex].id);
  await expect(page.locator('#el-exp-title')).toBeEnabled();
}

// Every station, step and block id of a stored course.
function structureIds(course) {
  return course.modules.flatMap(mod => [mod.id, ...mod.steps.flatMap(s => [s.id, ...s.blocks.map(b => b.id)])]);
}

const stepTitles = page => page.locator('#el-outline-modules .el-step-title');
// The undo of the toast that says this.
const undoToast = (page, text) => page.locator('.ac-toast').filter({ has: page.getByText(text, { exact: true }) }).getByRole('button', { name: 'Ongedaan maken' });

test('the bar above the canvas deletes the step, says why the only step stays, and undo brings it back', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await createCourse(request, academyOrigin, 'Stappen weghalen', [
    station(0, 'Begin', 'Anfang', [step('Eerste', 'Erste', [block('richtext')]), step('Tweede', 'Zweite')]),
    station(1, 'Einde', 'Ende', [step('Laatste', 'Letzte')]),
  ]);
  await openStep(page, academyOrigin, course);
  const remove = page.locator('#ac-step-tools').getByRole('button', { name: 'Stap verwijderen' });
  await expect(remove).toBeVisible();
  await expect(remove).not.toHaveAttribute('aria-disabled', 'true');
  // It sits in the same bar as the step settings, once the bar has settled.
  const settings = page.locator('#ac-step-settings');
  await expect.poll(async () => Math.abs((await remove.boundingBox()).y - (await settings.boundingBox()).y)).toBeLessThan(4);

  await remove.click();
  await expect(page.locator('.ac-toast').filter({ hasText: 'Stap verwijderd.' })).toBeVisible();
  await expect(stepTitles(page)).toHaveText(['1. Tweede', '1. Laatste']);
  await expect(page.locator('.el-step-row[aria-current="step"]')).toHaveText(/Tweede/);
  // Now the only step of its station: the button stays in place and says why it does nothing.
  await expect(remove).toHaveAttribute('aria-disabled', 'true');
  await expect(settings).toBeFocused();
  await remove.focus();
  await expect(remove).toHaveAccessibleDescription(/Elk station heeft minstens één stap nodig/);
  await expect(page.getByRole('tooltip')).toHaveText(/Elk station heeft minstens één stap nodig/);
  await remove.click({ force: true });
  await expect(stepTitles(page)).toHaveCount(2);

  await undoToast(page, 'Stap verwijderd.').click();
  await expect(stepTitles(page)).toHaveText(['1. Eerste', '2. Tweede', '1. Laatste']);
  await expect(page.locator('#el-save-state')).toHaveText('Opgeslagen');
  await expect.poll(async () => (await stored(request, academyOrigin, course.id)).modules[0].steps.map(s => s.title.nl)).toEqual(['Eerste', 'Tweede']);
  await expect(remove).not.toHaveAttribute('aria-disabled', 'true');
});

test('the outline menu opens with a right-click, the menu key and Shift+F10, and Escape returns to the item', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await createCourse(request, academyOrigin, 'Menu', [
    station(0, 'Begin', 'Anfang', [step('Eerste', 'Erste', [block('richtext')]), step('Tweede', 'Zweite')]),
    station(1, 'Einde', 'Ende', [step('Laatste', 'Letzte')]),
  ]);
  await openStep(page, academyOrigin, course);
  const menu = page.getByRole('menu');
  const second = page.locator('.el-step-row').nth(1);

  await second.click({ button: 'right' });
  await expect(menu).toHaveAccessibleName('Acties voor Tweede');
  await expect(menu.getByRole('menuitem')).toHaveText(['Stap dupliceren', 'Stap verwijderen']);
  await expect(menu.getByRole('menuitem', { name: 'Stap dupliceren' })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(menu.getByRole('menuitem', { name: 'Stap verwijderen' })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(menu.getByRole('menuitem', { name: 'Stap dupliceren' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(second).toBeFocused();

  // The keyboard reaches the same menu on a station, with Shift+F10 or the menu key.
  const stationTitle = page.locator('.el-module-title-btn').first();
  await stationTitle.focus();
  await page.keyboard.press('Shift+F10');
  await expect(menu).toHaveAccessibleName('Acties voor Begin');
  await expect(menu.getByRole('menuitem')).toHaveText(['Station dupliceren', 'Station verwijderen']);
  await page.keyboard.press('End');
  await expect(menu.getByRole('menuitem', { name: 'Station verwijderen' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(stationTitle).toBeFocused();

  await second.focus();
  await page.keyboard.press('ContextMenu');
  await expect(menu).toHaveAccessibleName('Acties voor Tweede');
  await page.keyboard.press('Tab');
  await expect(menu).toHaveCount(0);
  await expect(second).toBeFocused();

  // The only step of a station cannot go, and its menu says why.
  await page.locator('.el-step-row').nth(2).click({ button: 'right' });
  const sole = menu.getByRole('menuitem', { name: 'Stap verwijderen' });
  await expect(sole).toHaveAttribute('aria-disabled', 'true');
  await expect(sole).toHaveAccessibleDescription(/Elk station heeft minstens één stap nodig/);
  await sole.click({ force: true });
  await expect(menu).toBeVisible();
  // A context menu reported on an item (the menu key) opens no browser menu on top.
  expect(await sole.evaluate(item => !item.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })))).toBe(true);
  // A click elsewhere closes it, and nothing changed.
  await page.locator('#el-canvas-crumb').click();
  await expect(menu).toHaveCount(0);
  await expect(stepTitles(page)).toHaveCount(3);

  // Deleting another step than the chosen one keeps the choice; the keyboard goes to the step in its place.
  await expect(page.locator('.el-step-row[aria-current="step"]')).toHaveText(/Eerste/);
  await second.click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Stap verwijderen' }).click();
  await expect(stepTitles(page)).toHaveText(['1. Eerste', '1. Laatste']);
  await expect(page.locator('.el-step-row[aria-current="step"]')).toHaveText(/Eerste/);
  await expect(page.locator('.el-step-row').first()).toBeFocused();
  await undoToast(page, 'Stap verwijderd.').click();
  await expect(stepTitles(page)).toHaveText(['1. Eerste', '2. Tweede', '1. Laatste']);
  await expect(page.locator('.el-step-row[aria-current="step"]')).toHaveText(/Eerste/);

  // The start page keeps the browser's own menu.
  await page.locator('#el-nav-start-page').click({ button: 'right' });
  await expect(menu).toHaveCount(0);
});

test('duplicating a step and a station saves copies with their own ids, right after the original', async ({ academyPage: page, academyOrigin, request }) => {
  const myth = block('myth_fact', data => {
    data.statement = Model.loc('Rust helpt altijd', '', 'Ruhe hilft immer');
    data.explanation = Model.loc('Bewegen helpt meer', '', 'Bewegung hilft mehr');
  });
  const picture = block('image_choice', data => { data.question = Model.loc('Hoe voel je je?', '', 'Wie fühlen Sie sich?'); });
  const later = block('image_choice', data => { data.checkupOf = picture.id; });
  const first = step('Vraag', 'Frage', [myth, picture]);
  const second = step('Uitleg', 'Erklärung', [later]);
  first.branching = [{ blockId: myth.id, operator: 'equals', value: 'fact', targetStepId: second.id }];
  const course = await createCourse(request, academyOrigin, 'Kopieën', [
    station(0, 'Wat is pijn?', 'Was ist Schmerz?', [first, second]),
    station(1, 'Afsluiting', 'Abschluss', [step('Samenvatting', 'Zusammenfassung', [block('richtext')])]),
  ]);
  await openStep(page, academyOrigin, course);

  await page.locator('.el-step-row').first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Stap dupliceren' }).click();
  await expect(page.locator('.ac-toast').filter({ hasText: 'Stap gedupliceerd.' })).toBeVisible();
  await expect(stepTitles(page)).toHaveText(['1. Vraag', '2. Vraag (kopie)', '3. Uitleg', '1. Samenvatting']);
  await expect(page.locator('.el-step-row[aria-current="step"]')).toHaveText(/Vraag \(kopie\)/);
  await expect(page.locator('.el-step-row[aria-current="step"]')).toBeFocused();
  await expect(page.locator('#el-save-state')).toHaveText('Opgeslagen');

  let saved;
  await expect.poll(async () => (saved = await stored(request, academyOrigin, course.id)).modules[0].steps.length).toBe(3);
  const [original, copy] = saved.modules[0].steps;
  expect(copy.id).not.toBe(original.id);
  expect(copy.title).toMatchObject({ nl: 'Vraag (kopie)', de: 'Frage (Kopie)' });
  expect(copy.blocks.map(b => b.type)).toEqual(['myth_fact', 'image_choice']);
  expect(copy.blocks.map(b => b.id)).not.toContain(myth.id);
  expect(copy.blocks.map(b => b.id)).not.toContain(picture.id);
  // Every text and translation comes along; the jump decides on the copied question.
  expect(copy.blocks[0].data.statement).toMatchObject({ nl: 'Rust helpt altijd', de: 'Ruhe hilft immer' });
  expect(copy.blocks[0].data.explanation).toMatchObject({ nl: 'Bewegen helpt meer', de: 'Bewegung hilft mehr' });
  expect(copy.branching).toEqual([expect.objectContaining({ blockId: copy.blocks[0].id, targetStepId: second.id })]);
  expect(new Set(structureIds(saved)).size).toBe(structureIds(saved).length);

  // A station from the keyboard: Shift+F10, then Enter.
  await page.locator('.el-module-title-btn').first().focus();
  await page.keyboard.press('Shift+F10');
  await page.keyboard.press('Enter');
  await expect(page.locator('.ac-toast').filter({ hasText: 'Station gedupliceerd.' })).toBeVisible();
  await expect(page.locator('.el-module-title-btn')).toHaveText(['Wat is pijn?', 'Wat is pijn? (kopie)', 'Afsluiting']);
  await expect(page.locator('.el-module-title-btn').nth(1)).toBeFocused();
  await expect(page.locator('#el-save-state')).toHaveText('Opgeslagen');
  await expect.poll(async () => (saved = await stored(request, academyOrigin, course.id)).modules.length).toBe(3);
  const [source, twin] = saved.modules;
  expect(twin.title).toMatchObject({ nl: 'Wat is pijn? (kopie)', de: 'Was ist Schmerz? (Kopie)' });
  expect(twin.steps.map(s => s.title.nl)).toEqual(source.steps.map(s => s.title.nl));
  expect(new Set(structureIds(saved)).size).toBe(structureIds(saved).length);
  // Jumps and check-ups inside the copy point to the copy.
  const twinIds = twin.steps.map(s => s.id);
  expect(twin.steps[0].branching[0]).toMatchObject({ blockId: twin.steps[0].blocks[0].id, targetStepId: twinIds[2] });
  expect(twin.steps[2].blocks[0].data.checkupOf).toBe(twin.steps[0].blocks[1].id);

  // Undo takes the copy away again.
  await undoToast(page, 'Station gedupliceerd.').click();
  await expect(page.locator('.el-module-title-btn')).toHaveText(['Wat is pijn?', 'Afsluiting']);
  await expect(page.locator('#el-save-state')).toHaveText('Opgeslagen');
  await expect.poll(async () => (await stored(request, academyOrigin, course.id)).modules.map(m => m.title.nl)).toEqual(['Wat is pijn?', 'Afsluiting']);

  // Once the copy has changed, the undo of the toast keeps it and says how to remove it.
  await page.locator('.el-module-title-btn').first().focus();
  await page.keyboard.press('Shift+F10');
  await page.keyboard.press('Enter');
  const toast = page.locator('.ac-toast').filter({ has: page.getByText('Station gedupliceerd.', { exact: true }) });
  await toast.hover();
  await page.locator('[data-mod-id]').nth(1).locator('[data-move-step][data-dir="down"]').first().click();
  await toast.getByRole('button', { name: 'Ongedaan maken' }).click();
  await expect(page.locator('.ac-toast').filter({ hasText: 'De kopie is intussen gewijzigd. Verwijder hem via het menu.' })).toBeVisible();
  await expect(page.locator('.el-module-title-btn')).toHaveText(['Wat is pijn?', 'Wat is pijn? (kopie)', 'Afsluiting']);
});

test('deleting a station moves its steps to the chosen station or deletes them too, and undo restores both', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await createCourse(request, academyOrigin, 'Stations weghalen', [
    station(0, 'Begin', 'Anfang', [step('A1', 'A1', [block('richtext')]), step('A2', 'A2')]),
    station(1, 'Midden', 'Mitte', [step('B1', 'B1', [block('richtext')]), step('B2', 'B2', [block('callout')])]),
    station(2, 'Einde', 'Ende', [step('C1', 'C1', [block('richtext')])]),
  ]);
  await openStep(page, academyOrigin, course);
  const dialog = page.getByRole('dialog', { name: 'Station verwijderen?' });
  const outline = async () => page.locator('#el-outline-modules [data-mod-id]').evaluateAll(groups => groups.map(group =>
    [group.querySelector('.el-module-title-btn').textContent, ...Array.from(group.querySelectorAll('.el-step-title'), t => t.textContent.replace(/^\d+\. /, ''))]));

  await page.locator('.el-module-head').nth(1).click({ button: 'right', position: { x: 70, y: 10 } });
  await page.getByRole('menuitem', { name: 'Station verwijderen' }).click();
  await expect(dialog).toContainText('Midden');
  await expect(dialog.getByRole('group', { name: 'Wat gebeurt er met de 2 stappen?' })).toBeVisible();
  const move = dialog.getByRole('radio', { name: 'Naar een ander station verplaatsen' });
  await expect(move).toBeChecked();
  await expect(move).toBeFocused();
  // The last remaining station is offered first; another one can be chosen.
  const where = dialog.getByRole('button', { name: /^Naar station/ });
  await expect(where).toHaveAccessibleName('Naar station Einde');
  await where.click();
  await page.getByRole('option', { name: 'Begin' }).click();
  await expect(where).toHaveAccessibleName('Naar station Begin');
  await dialog.getByRole('button', { name: 'Station verwijderen' }).click();

  await expect(page.locator('.ac-toast').filter({ hasText: 'Station verwijderd. De 2 stappen staan nu in Begin.' })).toBeVisible();
  expect(await outline()).toEqual([['Begin', 'A1', 'A2', 'B1', 'B2'], ['Einde', 'C1']]);
  await expect(page.locator('.el-step-row[aria-current="step"]')).toHaveText(/B1/);
  await expect(page.locator('#el-save-state')).toHaveText('Opgeslagen');
  await expect.poll(async () => (await stored(request, academyOrigin, course.id)).modules.map(m => m.steps.map(s => s.title.nl)))
    .toEqual([['A1', 'A2', 'B1', 'B2'], ['C1']]);
  const keptIds = course.modules[1].steps.map(s => s.id);
  expect((await stored(request, academyOrigin, course.id)).modules[0].steps.slice(2).map(s => s.id)).toEqual(keptIds);

  await undoToast(page, 'Station verwijderd. De 2 stappen staan nu in Begin.').click();
  await expect.poll(outline).toEqual([['Begin', 'A1', 'A2'], ['Midden', 'B1', 'B2'], ['Einde', 'C1']]);
  await expect(page.locator('#el-save-state')).toHaveText('Opgeslagen');
  await expect.poll(async () => (await stored(request, academyOrigin, course.id)).modules.map(m => [m.id, m.steps.map(s => s.id)]))
    .toEqual(course.modules.map(m => [m.id, m.steps.map(s => s.id)]));

  // The same station once more, now with its steps.
  await page.locator('.el-module-head').nth(1).click({ button: 'right', position: { x: 70, y: 10 } });
  await page.getByRole('menuitem', { name: 'Station verwijderen' }).click();
  await dialog.getByRole('radio', { name: 'Samen met het station verwijderen' }).check();
  await dialog.getByRole('button', { name: 'Station verwijderen' }).click();
  await expect(page.locator('.ac-toast').filter({ hasText: 'Station verwijderd.' })).toBeVisible();
  expect(await outline()).toEqual([['Begin', 'A1', 'A2'], ['Einde', 'C1']]);
  await expect(page.locator('#el-nav-start-page')).toBeFocused();
  await expect(page.locator('#el-save-state')).toHaveText('Opgeslagen');
  await expect.poll(async () => (await stored(request, academyOrigin, course.id)).modules.map(m => m.title.nl)).toEqual(['Begin', 'Einde']);

  await undoToast(page, 'Station verwijderd.').click();
  await expect.poll(outline).toEqual([['Begin', 'A1', 'A2'], ['Midden', 'B1', 'B2'], ['Einde', 'C1']]);
  await expect(page.locator('#el-save-state')).toHaveText('Opgeslagen');
  await expect.poll(async () => (await stored(request, academyOrigin, course.id)).modules.map(m => m.title.nl)).toEqual(['Begin', 'Midden', 'Einde']);

  // A course keeps one station: with two left, the second delete is the last one possible.
  await page.locator('.el-module-head').nth(2).click({ button: 'right', position: { x: 70, y: 10 } });
  await page.getByRole('menuitem', { name: 'Station verwijderen' }).click();
  await dialog.getByRole('button', { name: 'Station verwijderen' }).click();
  await page.locator('.el-module-head').nth(1).click({ button: 'right', position: { x: 70, y: 10 } });
  await page.getByRole('menuitem', { name: 'Station verwijderen' }).click();
  await dialog.getByRole('button', { name: 'Station verwijderen' }).click();
  await page.locator('.el-module-head').first().click({ button: 'right', position: { x: 70, y: 10 } });
  const last = page.getByRole('menuitem', { name: 'Station verwijderen' });
  await expect(last).toHaveAttribute('aria-disabled', 'true');
  await expect(last).toHaveAccessibleDescription(/Een expeditie houdt minstens één station/);
});

test('answered questions still ask first: a step warns, and a station warns only when its steps go too', async ({ academyPage: page, academyOrigin, request }) => {
  const question = block('myth_fact', data => { data.statement = Model.loc('Rust helpt altijd', '', ''); });
  const course = await createCourse(request, academyOrigin, 'Met antwoorden', [
    station(0, 'Begin', 'Anfang', [step('Vraag', 'Frage', [question]), step('Tweede', 'Zweite')]),
    station(1, 'Einde', 'Ende', [step('Laatste', 'Letzte', [block('richtext')])]),
  ]);
  const { share } = await (await request.post(academyOrigin + '/api/elearning/expeditions/' + course.id + '/sharing', {
    headers: AUTH, data: { action: 'update_public', enabled: true, collectResponses: true },
  })).json();
  const open = academyOrigin + '/api/elearning/public/' + share.token;
  const { collectionVersion } = (await (await request.get(open)).json()).expedition.shareOptions;
  const answer = { sessionId: 'lrn_structure_1', consent: true, collectionVersion, answers: { [question.id]: 'myth' } };
  expect((await request.post(open + '/responses', { data: answer })).ok()).toBe(true);
  await openStep(page, academyOrigin, course);

  await page.locator('#ac-step-tools').getByRole('button', { name: 'Stap verwijderen' }).click();
  const stepWarning = page.getByRole('dialog', { name: 'Stap met antwoorden verwijderen?' });
  await expect(stepWarning).toContainText('1 deelnemer heeft vragen in deze stap beantwoord');
  await stepWarning.getByRole('button', { name: 'Annuleren' }).click();
  await expect(stepTitles(page)).toHaveCount(3);

  await page.locator('.el-module-head').first().click({ button: 'right', position: { x: 70, y: 10 } });
  await page.getByRole('menuitem', { name: 'Station verwijderen' }).click();
  const dialog = page.getByRole('dialog', { name: 'Station verwijderen?' });
  const warning = dialog.locator('.ac-notice[data-tone="warning"]').filter({ hasText: 'deelnemer' });
  // Moving keeps every answer.
  await expect(dialog.getByRole('radio', { name: 'Naar een ander station verplaatsen' })).toBeChecked();
  await expect(warning).toBeHidden();
  await dialog.getByRole('radio', { name: 'Samen met het station verwijderen' }).check();
  await expect(warning).toHaveText('1 deelnemer heeft vragen in dit station beantwoord. Na verwijderen zie je die antwoorden niet meer in de resultaten.');
  await dialog.getByRole('button', { name: 'Annuleren' }).click();
  await expect(dialog).toBeHidden();
  await expect(stepTitles(page)).toHaveCount(3);
});

test('moving a station\'s steps after a check-up warns, and undo links the check-up to its question again', async ({ academyPage: page, academyOrigin, request }) => {
  const question = block('image_choice', data => { data.question = Model.loc('Hoe voel je je nu?', '', 'Wie fühlen Sie sich jetzt?'); });
  const checkup = block('image_choice', data => { data.checkupOf = question.id; });
  const course = await createCourse(request, academyOrigin, 'Check-up', [
    station(0, 'Begin', 'Anfang', [step('A1', 'A1', [block('richtext')])]),
    station(1, 'Meting', 'Messung', [step('M1', 'M1', [question])]),
    station(2, 'Einde', 'Ende', [step('E1', 'E1', [checkup])]),
  ]);
  expect(course.modules[2].steps[0].blocks[0].data.checkupOf).toBe(question.id);
  await openStep(page, academyOrigin, course);
  const dialog = page.getByRole('dialog', { name: 'Station verwijderen?' });
  const cut = dialog.locator('.ac-notice[data-tone="warning"]').filter({ hasText: 'check-up' });

  await page.locator('.el-module-head').nth(1).click({ button: 'right', position: { x: 70, y: 10 } });
  await page.getByRole('menuitem', { name: 'Station verwijderen' }).click();
  // The last station is the default, and there the question would come after its check-up.
  const where = dialog.getByRole('button', { name: /^Naar station/ });
  await expect(where).toHaveAccessibleName('Naar station Einde');
  await expect(cut).toHaveText('Een check-up komt dan vóór zijn vraag en verliest die koppeling. Het gaat om: E1');
  await where.click();
  await page.getByRole('option', { name: 'Begin' }).click();
  await expect(cut).toBeHidden();
  await where.click();
  await page.getByRole('option', { name: 'Einde' }).click();
  await expect(cut).toBeVisible();
  await dialog.getByRole('radio', { name: 'Samen met het station verwijderen' }).check();
  await expect(cut).toBeHidden();
  await dialog.getByRole('radio', { name: 'Naar een ander station verplaatsen' }).check();
  await dialog.getByRole('button', { name: 'Station verwijderen' }).click();

  await expect(page.locator('#el-save-state')).toHaveText('Opgeslagen');
  await expect.poll(async () => (await stored(request, academyOrigin, course.id)).modules[1].steps.map(s => [s.title.nl, s.blocks[0].data.checkupOf || '']))
    .toEqual([['E1', ''], ['M1', '']]);

  await undoToast(page, 'Station verwijderd. De stap staat nu in Einde.').click();
  await expect(page.locator('#el-save-state')).toHaveText('Opgeslagen');
  await expect.poll(async () => (await stored(request, academyOrigin, course.id)).modules.map(m => m.steps.map(s => s.blocks[0].data.checkupOf || '')))
    .toEqual([[''], [''], [question.id]]);
});
