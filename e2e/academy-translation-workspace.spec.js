const { test, expect } = require('./helpers/academy-service');
const Model = require('../static/js/elearning-model');

const headers = { Authorization: 'Bearer academy-preview-token' };
const title = '[data-field-key="startPage.title"]';
const subtitle = '[data-field-key="startPage.subtitle"]';

async function openCourse(origin, request, source = 'nl') {
  const draft = Model.createExpeditionPreset('blank', 'Vertaalproef', source, { academy: true });
  draft.enabledLanguages = [source];
  draft.startPage.title = { nl: 'Welkom', de: 'Hallo' };
  draft.startPage.subtitle = { nl: 'Ondertitel', de: '' };
  draft.modules[0].title = { nl: 'Onderweg', de: 'Unterwegs', _review: { de: true } };
  const made = await request.post(origin + '/api/elearning/expeditions', { headers, data: draft });
  expect(made.status()).toBe(201);
  const { id } = (await made.json()).expedition;
  const api = origin + '/api/elearning/expeditions/' + id;
  return {
    api,
    editor: origin + '/expedities/' + id + '/bewerken?modus=vertalen',
    async read() { return (await (await request.get(api, { headers })).json()).expedition; }
  };
}

test('direct translation opens in Vertalen even while the course is loading', async ({ academyPage: page, academyOrigin, request }) => {
  const { editor, api } = await openCourse(academyOrigin, request);
  let release;
  const held = new Promise(resolve => { release = resolve; });
  await page.route(api, async route => { await held; await route.continue(); });
  const loading = page.waitForRequest(api);
  try {
    await page.goto(editor + '&taal=de', { waitUntil: 'domcontentloaded' });
    await loading;
    await expect(page.locator('#el-mode-tab-translate')).toHaveAttribute('aria-selected', 'true', { timeout: 1000 });
    await expect(page.locator('#el-mode-edit')).toBeHidden();
    await expect(page.locator('#el-mode-translate')).toBeVisible();
    await expect(page.getByRole('status').filter({ hasText: /Laden/ }).first()).toBeVisible();
  } finally { release(); }
  await expect(page.locator(title + ' textarea')).toHaveValue('Hallo');
  await expect(page.locator('#el-tr-autosave')).toBeHidden();
  await expect(page.locator('#el-tr-progress')).toContainText(' / ');
  expect(await page.locator('#el-tr-progress').evaluate(n => getComputedStyle(n, '::before').content)).toBe('none');
});

test('one click reverses the pair after saving without changing the course language', async ({ academyPage: page, academyOrigin, request }) => {
  const { editor, read } = await openCourse(academyOrigin, request, 'de');
  await page.goto(editor);
  const row = page.locator(title);
  await expect(row.locator('textarea')).toHaveValue('Welkom');
  const swap = page.getByRole('button', { name: 'Talen omwisselen' });
  await row.locator('textarea').fill('Welkom allemaal');
  await swap.click();
  await expect(row.locator('.el-tr-source')).toHaveText('Welkom allemaal');
  await expect(row.locator('textarea')).toHaveValue('Hallo');
  await expect(row.locator('textarea')).toHaveAttribute('lang', 'de');
  await expect(row.locator('.el-tr-source')).toHaveAttribute('lang', 'nl');
  await expect(row.locator('.el-tr-review')).toBeHidden();
  await row.locator('textarea').fill('Hallo zusammen');
  await swap.click();
  await expect(row.locator('textarea')).toHaveValue('');
  await expect(row).toHaveAttribute('data-status', 'untranslated');
  await expect(row.getByText('Welkom allemaal', { exact: true })).toBeVisible();
  expect(await read()).toMatchObject({ defaultLanguage: 'de', enabledLanguages: ['de'],
    startPage: { title: { nl: 'Welkom allemaal', de: 'Hallo zusammen', _review: { nl: true } } } });
});

test('reversing keeps coverage about the translation and omits blank references until requested', async ({ academyPage: page, academyOrigin, request }) => {
  const { editor } = await openCourse(academyOrigin, request);
  await page.goto(editor);
  const progress = page.locator('#el-tr-progress');
  await expect(progress).toContainText('DE:');
  const before = await progress.innerText();
  await page.locator('#el-tr-swap').click();
  await expect(progress).toHaveText(before);
  await expect(page.locator(title + ' .el-tr-source')).toHaveText('Hallo');
  await expect(page.locator(subtitle)).toBeHidden();
  await page.getByRole('checkbox', { name: 'Alle originelen tonen' }).check();
  await expect(page.locator(subtitle + ' textarea')).toHaveValue('Ondertitel');
  await expect(page.locator(subtitle + ' .el-tr-source')).toContainText('Nog geen vertaling');
  await expect(page.locator(subtitle + ' .el-tr-copy')).toBeHidden();
});

test('the first translation enables the reverse view without leaving the field', async ({ academyPage: page, academyOrigin, request }) => {
  const draft = Model.createExpeditionPreset('blank', 'Nieuw', 'nl', { academy: true });
  draft.startPage.feedback = Object.fromEntries(['title', 'intro', 'clarity', 'engagement', 'comment', 'thanks']
    .map(field => [field, { nl: 'Eigen tekst' }]));
  for (const row of Model.extractTranslationRows(draft, 'nl', 'de')) row.locObj.de = '';
  const made = await request.post(academyOrigin + '/api/elearning/expeditions', { headers, data: draft });
  const { id } = (await made.json()).expedition;
  await page.goto(academyOrigin + '/expedities/' + id + '/bewerken?modus=vertalen&taal=de');
  const field = page.locator(title + ' textarea');
  await expect(field).toBeVisible();
  const swap = page.locator('#el-tr-swap');
  await expect(swap).toBeHidden();
  await field.fill('Willkommen');
  await expect(swap).toBeVisible();
  await expect(field).toBeFocused();
  await swap.click();
  await expect(page.locator(title + ' .el-tr-source')).toHaveText('Willkommen');
  await expect(page.locator('.el-tr-row')).toHaveCount(1);
});

test('the original opens at the same step in Maken and returns to the matching translation', async ({ academyPage: page, academyOrigin, request }) => {
  const { editor, read } = await openCourse(academyOrigin, request);
  const module = (await read()).modules[0], step = module.steps[0];
  const key = 'mod.' + module.id + '.stp.' + step.id + '.title';
  await page.goto(editor + '&veld=' + key);
  const field = page.locator('[data-field-key="' + key + '"] textarea');
  await expect(field).toBeFocused();
  await field.fill('Aufbruch');
  await page.locator('details.el-tr-transfer summary').click();
  await page.getByRole('button', { name: 'Origineel bewerken in Maken' }).click();
  await expect(page.locator('#el-mode-tab-edit')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.el-step-row.is-active')).toHaveAttribute('data-step-id', step.id);
  await expect(page.locator('#el-edit-lang-host')).toContainText('NL');
  await page.locator('#el-mode-tab-translate').click();
  await expect(page.locator('.el-tr-row.is-active')).toHaveAttribute('data-field-key', key);
  await expect(field).toBeInViewport();
  await expect(field).toHaveValue('Aufbruch');
  expect((await read()).modules[0].steps[0].title.de).toBe('Aufbruch');
});

test('a failed save keeps the original direction and the pending field in view', async ({ academyPage: page, academyOrigin, request }) => {
  const { editor, api } = await openCourse(academyOrigin, request);
  await page.goto(editor);
  await page.route(api + '/translations', route => route.fulfill({ status: 503, json: { error: 'Offline' } }));
  const field = page.locator(title + ' textarea');
  await field.fill('Titel');
  await page.getByRole('button', { name: 'Talen omwisselen' }).click();
  await expect(page.locator('#el-tr-autosave')).toBeVisible();
  await expect(page.locator('#el-tr-autosave')).toHaveText('Niet-opgeslagen vertaling');
  await expect(field).toHaveAttribute('lang', 'de');
  await expect(field).toHaveValue('Titel');
});

test('a translator can write over a previous suggestion only in the assigned language', async ({ academyPage: page, academyOrigin, request }) => {
  const { api, read } = await openCourse(academyOrigin, request);
  const grant = await request.post(api + '/sharing', { headers, data: { action: 'create_grant', targetLanguage: 'de' } });
  await page.goto(academyOrigin + (await grant.json()).grant.urlPath);
  const row = page.locator(title);
  await expect(row.locator('textarea')).toHaveValue('Hallo');
  await expect(page.getByRole('button', { name: 'Talen omwisselen' })).toHaveCount(0);
  await expect(page.locator('#el-tr-open-edit, .el-tr-status, .el-tr-review').filter({ visible: true })).toHaveCount(0);
  const feedback = page.locator('.el-tr-row[data-field-key^="startPage.feedback."]');
  await expect(feedback).toHaveCount(6);
  await expect(feedback.first().getByRole('textbox', {name:'Titel (DE)'})).toHaveValue('Wie war diese Expedition für Sie?');
  await expect(feedback.last().getByRole('textbox', {name:'Bedankje (DE)'})).toHaveValue('Vielen Dank für Ihre Rückmeldung!');
  const old = page.locator('.el-tr-row').filter({ hasText: 'Unterwegs' });
  await expect(old.locator('textarea')).toHaveValue('');
  await old.locator('textarea').fill('Auf dem Weg');
  await expect.poll(async () => (await read()).modules[0].title.de).toBe('Auf dem Weg');
  expect((await read()).modules[0].title._review?.de).toBeUndefined();
  expect((await read()).modules[0].title.nl).toBe('Onderweg');
  await page.reload();
  await expect(page.locator('.el-tr-row').filter({ hasText: 'Onderweg' }).locator('textarea')).toHaveValue('Auf dem Weg');
});

for (const filter of ['needs_review', 'controleren', 'untranslated']) {
  test('worklist link includes both missing and superseded fields for ' + filter, async ({ academyPage: page, academyOrigin, request }) => {
    const { editor } = await openCourse(academyOrigin, request);
    await page.goto(editor + '&taal=de&filter=' + filter);
    await expect(page.locator(subtitle + ' textarea')).toBeVisible();
    await expect(page.getByText('Unterwegs', { exact: true })).toBeVisible();
    await expect(page.locator(title)).toHaveCount(0);
    expect(await page.locator('.el-tr-row').evaluateAll(rows => [...new Set(rows.map(n => n.dataset.status))])).toEqual(['untranslated']);
  });
}

test('translation undo and redo survive autosave, unfocused text and copied fields', async ({ academyPage: page, academyOrigin, request }) => {
  const { editor, read } = await openCourse(academyOrigin, request);
  await page.goto(editor);
  const field = page.locator(title + ' textarea');
  await field.fill('Willkommen');
  await expect.poll(async () => (await read()).startPage.title.de).toBe('Willkommen');
  await page.locator(subtitle + ' textarea').focus();
  await page.keyboard.press('Meta+z');
  await expect(field).toHaveValue('Hallo');
  await page.keyboard.press('Meta+Shift+z');
  await expect(field).toHaveValue('Willkommen');
  await page.locator(title + ' .el-btn-row').getByRole('button', { name: /Nederlandse tekst/ }).click();
  await expect(field).toHaveValue('Welkom');
  await page.keyboard.press('Control+z');
  await expect(field).toHaveValue('Willkommen');
  await page.keyboard.press('Control+y');
  await expect(field).toHaveValue('Welkom');
  await page.locator('#el-undo-btn').click();
  await expect(field).toHaveValue('Willkommen');
  await page.locator('#el-redo-btn').click();
  await expect.poll(async () => (await read()).startPage.title.de).toBe('Welkom');
});

test('later input survives a delayed response to reusing a previous translation', async ({ academyPage: page, academyOrigin, request }) => {
  const { editor, api, read } = await openCourse(academyOrigin, request);
  await page.goto(editor);
  const row = page.locator('.el-tr-row').filter({ hasText: 'Onderweg' });
  let release;
  const held = new Promise(resolve => { release = resolve; });
  await page.route(api + '/translations', async route => {
    const response = await route.fetch();
    await held;
    await route.fulfill({ response });
  }, { times: 1 });
  try {
    await row.getByRole('button', { name: 'Vorige vertaling gebruiken' }).click();
    await expect.poll(async () => (await read()).modules[0].title._review?.de).toBeUndefined();
    await row.locator('textarea').fill('Auf dem Weg');
  } finally { release(); }
  await expect.poll(async () => (await read()).modules[0].title.de).toBe('Auf dem Weg');
  await expect(row).toHaveAttribute('data-status', 'translated');
  await expect(page.locator('#el-tr-autosave')).toBeHidden();
  await expect(page.locator('#el-tr-conflict')).toBeHidden();
});

test('reusing a previous translation can be undone and redone without touching the source', async ({ academyPage: page, academyOrigin, request }) => {
  const { editor, read } = await openCourse(academyOrigin, request);
  await page.goto(editor + '&filter=needs_review');
  const old = page.locator('.el-tr-row').filter({ hasText: 'Onderweg' });
  const reuse = old.getByRole('button', { name: 'Vorige vertaling gebruiken' });
  await expect(old.locator('textarea')).toHaveValue('');
  const progress = page.locator('#el-tr-progress');
  const before = await progress.innerText();
  await reuse.click();
  await expect(old.locator('textarea')).toHaveValue('Unterwegs');
  await expect(progress).not.toHaveText(before);
  await expect.poll(async () => (await read()).modules[0].title._review?.de).toBeUndefined();
  await page.locator('#el-tr-next-missing').focus();
  await expect(old).toHaveCount(0);
  await page.keyboard.press('Meta+z');
  await expect(reuse).toBeVisible();
  await expect(old.locator('textarea')).toHaveValue('');
  await expect(progress).toHaveText(before);
  await expect.poll(async () => (await read()).modules[0].title._review?.de).toBe(true);
  await page.keyboard.press('Meta+Shift+z');
  await expect.poll(async () => (await read()).modules[0].title._review?.de).toBeUndefined();
  expect((await read()).modules[0].title).toMatchObject({ nl: 'Onderweg', de: 'Unterwegs' });
});

test('typing inside the active field undoes as a group and leaves a new branch after redo', async ({ academyPage: page, academyOrigin, request }) => {
  const { editor, read } = await openCourse(academyOrigin, request);
  await page.goto(editor);
  const field = page.locator(subtitle + ' textarea');
  await field.pressSequentially('Wald');
  await field.press('Meta+z');
  await expect(field).toHaveValue('');
  await field.press('Meta+Shift+z');
  await expect(field).toHaveValue('Wald');
  await field.press('Meta+z');
  await field.fill('Meer');
  await expect(page.locator('#el-redo-btn')).toBeDisabled();
  await expect.poll(async () => (await read()).startPage.subtitle.de).toBe('Meer');
});

test('a changed translation cannot silently replace a new draft', async ({ academyPage: page, academyOrigin, request }) => {
  const { editor, read, api } = await openCourse(academyOrigin, request);
  await page.goto(editor);
  const row = page.locator(title);
  await expect(row.locator('textarea')).toHaveValue('Hallo');
  const edited = await request.post(api + '/translations', {
    headers,
    data: { targetLanguage: 'de', textUpdates: { 'startPage.title': 'Andere Fassung' },
      originals: { text: { 'startPage.title': { source: 'Welkom', target: 'Hallo' } } } }
  });
  expect(edited.status()).toBe(200);
  await row.locator('textarea').fill('Mein Entwurf');
  const panel = page.getByRole('region', { name: 'Vertalingen vergelijken' });
  await expect(panel).toBeVisible();
  await expect(panel).toContainText('Andere Fassung');
  await expect(panel).toContainText('Mein Entwurf');
  await panel.getByRole('button', { name: 'Opgeslagen versie gebruiken' }).click();
  await expect(row.locator('textarea')).toHaveValue('Andere Fassung');
  expect((await read()).startPage.title._review?.de).toBeUndefined();
  await expect(page.locator('#el-undo-btn')).toBeDisabled();
});

test('a dark phone keeps course artwork readable and explains the language of the original', async ({ academyPage: page, academyOrigin, request }) => {
  const { editor } = await openCourse(academyOrigin, request);
  await page.context().addCookies([{ name: 'xped-language', value: 'de', url: academyOrigin }]);
  await page.setViewportSize({ width: 360, height: 800 });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto(editor + '&filter=untranslated');
  const filter = page.locator('#el-tr-filter-host .el-dd-label');
  await expect(filter).toHaveText('Zu übersetzen');
  expect(await filter.evaluate(label => label.scrollWidth <= label.clientWidth)).toBe(true);
  await page.locator(subtitle + ' .el-tr-field-preview').click();
  const dialog = page.locator('#el-tr-preview-dialog');
  await expect(dialog.locator('.ac-tr-fallback')).toHaveText('Leere Felder zeigen Text auf Niederländisch.');
  const stage = dialog.locator('#el-tr-sheet-stage');
  await expect(stage.getByText('Ondertitel')).toHaveAttribute('lang', 'nl');
  await expect(stage.getByText('Hallo', { exact: true })).toHaveAttribute('lang', 'de');
  // The participant's route is dark text on the course canvas even inside a dark editor.
  await expect(stage.locator('h2').first()).toBeVisible();
  await expect(stage).toHaveCSS('background-color', await page.locator('#el-tr-preview-stage').evaluate(node => getComputedStyle(node).backgroundColor));
  expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
});

test('saving never moves the active field on a small phone', async ({ academyPage: page, academyOrigin, request }) => {
  const { editor, api } = await openCourse(academyOrigin, request);
  await page.context().addCookies([{ name: 'xped-language', value: 'de', url: academyOrigin }]);
  await page.setViewportSize({ width: 375, height: 667 });
  await page.goto(editor);
  const field = page.locator(subtitle + ' textarea');
  await field.focus();
  await page.evaluate(async () => document.fonts.ready);
  // Wait for the workspace entrance animation before measuring document coordinates.
  await page.locator('#el-mode-translate').evaluate(el => Promise.all(el.getAnimations().map(anim => anim.finished)));
  const top = () => field.evaluate(n => n.getBoundingClientRect().top + scrollY);
  const before = await top();
  const response = page.waitForResponse(api + '/translations');
  await field.fill('Untertitel');
  const pending = await top();
  await expect(page.locator('#el-tr-save-btn')).toBeHidden();
  expect((await response).status()).toBe(200);
  await expect(page.locator('#el-tr-autosave')).toBeHidden();
  expect(Math.abs(pending - before)).toBeLessThan(1);
  expect(Math.abs(await top() - before)).toBeLessThan(1);
  await expect(field).toBeFocused();
});

test('undo restores the last text in a field even after clearing and saving it in reverse', async ({academyPage: page, academyOrigin, request}) => {
  const { editor, read } = await openCourse(academyOrigin, request);
  await page.goto(editor);
  await page.getByRole('button', { name: 'Talen omwisselen' }).click();
  await page.getByRole('checkbox', { name: 'Alle originelen tonen' }).check();
  const field = page.locator(subtitle + ' textarea');
  await expect(field).toHaveValue('Ondertitel');
  await field.fill('');
  await expect.poll(async () => (await read()).startPage.subtitle.nl || '').toBe('');
  await page.keyboard.press('Meta+z');
  await expect(field).toHaveValue('Ondertitel');
  await expect.poll(async () => (await read()).startPage.subtitle.nl).toBe('Ondertitel');
  await page.keyboard.press('Control+Shift+z');
  await expect(field).toHaveValue('');
});

test('undo after switching languages restores a cleared row and focuses it', async ({ academyPage: page, academyOrigin, request }) => {
  const { editor, read } = await openCourse(academyOrigin, request);
  await page.goto(editor);
  const swap = page.locator('#el-tr-swap');
  await swap.click();
  await page.getByRole('checkbox', { name: 'Alle originelen tonen' }).check();
  const field = page.locator(subtitle + ' textarea');
  await expect(field).toHaveValue('Ondertitel');
  await field.fill('');
  await expect.poll(async () => (await read()).startPage.subtitle.nl).toBe('');
  await swap.click();
  await swap.click();
  await page.locator('#el-undo-btn').click();
  await expect(field).toHaveValue('Ondertitel');
  await expect(field).toBeFocused();
  await expect.poll(async () => (await read()).startPage.subtitle.nl).toBe('Ondertitel');
});

test('undoing a rename in Maken keeps the last text cleared in Vertalen', async ({ academyPage: page, academyOrigin, request }) => {
  const { editor, read } = await openCourse(academyOrigin, request);
  await page.goto(editor.split('?')[0]);
  await page.locator('#el-exp-title').fill('Hernoemd');
  await page.locator('#el-mode-tab-translate').click();
  await page.locator('#el-tr-swap').click();
  await page.getByRole('checkbox', { name: 'Alle originelen tonen' }).check();
  const field = page.locator(subtitle + ' textarea');
  await expect(field).toHaveValue('Ondertitel');
  await field.fill('');
  await expect.poll(async () => (await read()).startPage.subtitle.nl).toBe('');
  await page.locator('#el-mode-tab-edit').click();
  await page.locator('#el-undo-btn').click();
  await expect(page.locator('#el-exp-title')).toHaveValue('Vertaalproef');
  await page.locator('#el-mode-tab-translate').click();
  await expect.poll(async () => (await read()).title).toBe('Vertaalproef');
  expect((await read()).startPage.subtitle.nl).toBe('');
});

test('a concurrent clear still lets an author compare and keep their draft', async ({ academyPage: page, academyOrigin, request }) => {
  const { editor, api, read } = await openCourse(academyOrigin, request);
  await page.goto(editor);
  await page.locator('#el-tr-swap').click();
  await page.getByRole('checkbox', { name: 'Alle originelen tonen' }).check();
  const field = page.locator(subtitle + ' textarea');
  await expect(field).toHaveValue('Ondertitel');
  const cleared = await request.post(api + '/translations', { headers, data: {
    targetLanguage: 'nl', textUpdates: { 'startPage.subtitle': '' },
    originals: { text: { 'startPage.subtitle': { source: 'Ondertitel', target: 'Ondertitel', reference: '' } } }
  } });
  expect(cleared.status()).toBe(200);
  await field.fill('Mijn ondertitel');
  const panel = page.getByRole('region', { name: 'Vertalingen vergelijken' });
  await expect(panel).toBeVisible();
  const keep = panel.getByRole('button', { name: 'Mijn vertaling opslaan' });
  await expect(keep).toBeVisible();
  await keep.click();
  await expect(field).toHaveValue('Mijn ondertitel');
  await expect.poll(async () => (await read()).startPage.subtitle.nl).toBe('Mijn ondertitel');
});

test('the first visible back link already returns to the translations tab', async ({academyPage: page, academyOrigin, request}) => {
  const { editor } = await openCourse(academyOrigin, request);
  await page.route(/\/static\/js\/elearning-builder(\.min)?\.js(\?.*)?$/, route => route.abort());
  await page.goto(editor + '&tab=vertalingen');
  await page.locator('#el-back-link').click();
  await expect(page).toHaveURL(editor.split('/bewerken')[0] + '#vertalingen');
  await expect(page.locator('#xc-vertalingen')).toBeVisible();
});

async function revisedCourse(origin, request, modules) {
  const draft = {
    title: 'Twee talen', deliveryMode: 'hybrid', defaultLanguage: 'nl', enabledLanguages: ['nl', 'de'],
    startPage: {
      title: { nl: 'Nieuwe titel', de: 'OLD TITLE', _review: { de: true } },
      subtitle: { nl: '', de: 'OLD SUBTITLE', _review: { de: true } }
    },
    modules: modules || [{
      id: 'm1', title: { nl: 'Nieuw station', de: 'OLD STATION', _review: { de: true } },
      steps: [
        { id: 's1', title: { nl: 'Eerste stap', de: 'Erster Schritt' }, blocks: [] },
        { id: 's2', title: { nl: 'Tweede stap', de: 'OLD STEP', _review: { de: true } }, blocks: [] }
      ]
    }]
  };
  if (modules) delete draft.startPage;
  const made = await request.post(origin + '/api/elearning/expeditions', { headers, data: draft });
  expect(made.status()).toBe(201);
  const { id } = (await made.json()).expedition;
  return { editor: origin + '/expedities/' + id + '/bewerken', api: origin + '/api/elearning/expeditions/' + id };
}

test('full and live previews use current text in both languages and keep the selected slide', async ({ academyPage: page, academyOrigin, request }) => {
  const { editor } = await revisedCourse(academyOrigin, request);
  await page.goto(editor + '?modus=voorbeeld');
  const preview = page.locator('#el-preview-container');
  await expect(preview).toContainText('Nieuwe titel');
  await expect(preview).not.toContainText('OLD');
  await page.locator('#el-preview-lang-host [aria-haspopup]').first().click();
  await page.getByRole('option', { name: /DE/ }).first().click();
  await expect(preview).toContainText('Nieuw station');
  await expect(preview).not.toContainText('OLD');
  await page.getByRole('radio', { name: 'Tijdens de presentatie' }).click();
  await page.getByRole('radio', { name: 'Wachtscherm' }).click();
  await expect(preview.locator('.xp-lobby-title')).toHaveText('Nieuwe titel');
  const next = page.locator('.el-beamer-bar').getByRole('button', { name: 'Weiter' });
  await next.click();
  await expect(preview.locator('.xp-slide-counter')).toHaveText('1 / 2');
  await expect(preview).toContainText('Erster Schritt');
  await next.click();
  await expect(preview.locator('.xp-slide-counter')).toHaveText('2 / 2');
  await expect(preview).toContainText('Tweede stap');
  await expect(preview).not.toContainText('OLD');
});

test('resetting a feedback original in reverse restores its translated reference and copy action', async ({ academyPage: page, academyOrigin, request }) => {
  const draft = Model.createExpeditionPreset('blank', 'Terugzetten', 'nl', { academy: true });
  draft.startPage.feedback = {title: {nl: 'Eigen vraag?'}};
  const made = await request.post(academyOrigin + '/api/elearning/expeditions', {headers, data: draft});
  const {id} = (await made.json()).expedition;
  await page.goto(academyOrigin + '/expedities/' + id + '/bewerken?modus=vertalen&filter=alle&taal=nl');
  await page.getByRole('checkbox', {name:'Alle originelen tonen'}).check();
  const row = page.locator('.el-tr-row[data-field-key="startPage.feedback.title"]');
  const field = row.locator('textarea');
  await expect(row.locator('.el-tr-source')).toContainText('Nog geen vertaling');
  await field.clear();
  await field.blur();
  await expect(field).toHaveValue('Hoe was deze expeditie voor jou?');
  await expect(row.locator('.el-tr-source')).toHaveText('Wie war diese Expedition für Sie?');
  await row.locator('.el-tr-copy').click();
  await expect(field).toHaveValue('Wie war diese Expedition für Sie?');
});

test('reverse editing retires an outdated reference and copy action on save without losing the text', async ({ academyPage: page, academyOrigin, request }) => {
  const { editor, api } = await revisedCourse(academyOrigin, request);
  await page.goto(editor + '?modus=vertalen&taal=de');
  await page.locator('#el-tr-swap').click();
  await expect(page.locator('#el-tr-preview-stage')).toContainText('Nieuwe titel');
  await expect(page.locator('#el-tr-preview-stage')).not.toContainText('OLD');
  await expect(page.locator('[data-group-key="mod.m1"] summary')).toContainText('Nieuw station');
  const row = page.locator('[data-field-key="mod.m1.stp.s1.title"]');
  await expect(row.locator('.el-tr-source')).toHaveText('Erster Schritt');
  const saved = page.waitForResponse(api + '/translations');
  await row.locator('textarea').fill('Mijn wijziging');
  await row.locator('textarea').press('Control+s');
  expect((await saved).ok()).toBeTruthy();
  await expect(row.locator('.el-tr-source')).toContainText('Nog geen vertaling');
  await expect(row.locator('.el-tr-copy')).toBeHidden();
  await expect(row.locator('textarea')).toHaveValue('Mijn wijziging');
  await expect(row.locator('textarea')).toBeFocused();
  await page.locator('#el-tr-swap').click();
  await expect(row.locator('.ac-tr-suggestion')).toContainText('Erster Schritt');
  await expect(row.locator('.el-tr-source')).toHaveText('Mijn wijziging');
});

test('the room uses the same current anonymity notice in the lobby and on a profile slide', async ({ academyPage: page, academyOrigin, request }) => {
  const draft = Model.createExpeditionPreset('blank', 'Bijeenkomst', 'nl', { academy: true });
  draft.deliveryMode = 'presentation';
  draft.enabledLanguages = ['nl', 'de'];
  draft.startPage.anonymousNotice = { nl: 'Huidige uitleg', de: 'OLD NOTICE', _review: { de: true } };
  draft.modules[0].steps[0].blocks = [Model.createBlock('profile_form')];
  const response = await request.post(academyOrigin + '/api/elearning/expeditions', { headers, data: draft });
  expect(response.status()).toBe(201);
  const { id } = (await response.json()).expedition;
  await page.goto(academyOrigin + '/expedities/' + id + '/bewerken?modus=voorbeeld');
  await page.locator('#el-preview-lang-host [aria-haspopup]').first().click();
  await page.getByRole('option', { name: /DE/ }).first().click();
  await page.getByRole('radio', { name: 'Wachtscherm' }).click();
  const container = page.locator('#el-preview-container');
  await expect(container.locator('.xp-anonymous-text')).toHaveText('Huidige uitleg');
  await page.locator('.el-beamer-bar').getByRole('button', { name: 'Weiter' }).click();
  await expect(container.locator('.xp-slide .xp-anonymous-text')).toHaveText('Huidige uitleg');
});

for (const primary of ['nl', 'de']) {
  test('clearing an original retires the earlier translation in the open preview after autosave in ' + primary, async ({ academyPage: page, academyOrigin, request }) => {
    const other = primary === 'nl' ? 'de' : 'nl';
    if (primary === 'de') await page.setViewportSize({ width: 375, height: 667 });
    const draft = Model.createExpeditionPreset('blank', 'Origineel', primary, { academy: true });
    draft.enabledLanguages = ['nl', 'de'];
    draft.startPage.subtitle = { [primary]: 'Eigen tekst', [other]: 'Earlier wording' };
    const response = await request.post(academyOrigin + '/api/elearning/expeditions', { headers, data: draft });
    expect(response.status()).toBe(201);
    const { id } = (await response.json()).expedition;
    await page.goto(academyOrigin + '/expedities/' + id + '/bewerken?modus=vertalen&taal=' + other);
    await page.locator('#el-tr-swap').click();
    const input = page.locator(subtitle + ' textarea');
    const preview = page.locator('#el-tr-preview-pane');
    await input.focus();
    if (primary === 'nl') await expect(preview).toContainText('Eigen tekst');
    let release;
    const hold = new Promise(resolve => { release = resolve; });
    const sheet = page.locator('#el-tr-preview-dialog');
    if (primary === 'de') await page.route('**/' + id + '/translations', async route => {
      await hold;
      await route.continue();
    });
    const saved = page.waitForResponse('**/' + id + '/translations');
    await input.fill('');
    if (primary === 'de') {
      try {
        await page.locator(subtitle + ' .el-tr-field-preview').click();
        await expect(sheet.locator('#el-tr-sheet-stage')).toBeVisible();
      } finally { release(); }
    }
    expect((await saved).ok()).toBeTruthy();
    await expect(page.locator(subtitle + ' .el-tr-copy')).toBeHidden();
    if (primary === 'de') {
      await expect(sheet).not.toContainText('Earlier wording');
      await page.keyboard.press('Escape');
    }
    await expect(input).toBeFocused();
    if (primary === 'nl') await expect(preview).not.toContainText('Earlier wording');
    await page.locator('#el-tr-swap').click();
    await expect(page.locator(subtitle + ' .ac-tr-suggestion')).toContainText('Earlier wording');
  });
}

test('translation tools explain preview visibility and save automatically', async ({ academyPage: page, academyOrigin, request }) => {
  const { editor, read } = await openCourse(academyOrigin, request);
  await page.goto(editor);
  const preview = page.locator('#el-tr-preview-pane');
  const input = page.locator('[data-field-key="startPage.title"] textarea');
  await expect(preview).toBeVisible();
  await input.fill('Auf dem Weg');
  await page.getByRole('button', {name:'Voorbeeld verbergen'}).click();
  await expect(preview).toBeHidden();
  await page.getByRole('button', {name:'Voorbeeld tonen'}).click();
  await expect(preview).toBeVisible();
  await expect(input).toHaveValue('Auf dem Weg');
  await page.locator('details.el-tr-transfer summary').click();
  await expect(page.getByRole('button', {name:'Nu opslaan'})).toHaveCount(0);
  await expect.poll(async () => (await read()).startPage.title.de).toBe('Auf dem Weg');
});

test('the editor reserves 100% for fully translated courses', async ({ academyPage: page, academyOrigin, request }) => {
  const modules = Array.from({ length: 5 }, (_, i) => ({
    id: 'm' + i, title: { nl: 'Station', de: 'Modul' },
    steps: Array.from({ length: 40 }, (_, j) => ({
      id: 's' + i + '-' + j, blocks: [], title: i || j ? { nl: 'Stap', de: 'Schritt' }
        : { nl: 'Nieuwe stap', de: 'Schritt', _review: { de: true } }
    }))
  }));
  const { editor } = await revisedCourse(academyOrigin, request, modules);
  await page.goto(editor);
  await page.locator('#el-edit-lang-host [aria-haspopup]').first().click();
  await expect(page.getByRole('option', { name: /Deutsch/ })).toContainText('99%');
  await expect(page.getByRole('option', { name: /Nederlands/ })).toContainText('100%');
});
