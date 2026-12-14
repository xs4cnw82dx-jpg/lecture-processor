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
  await expect(row.locator('textarea')).toHaveValue('Welkom allemaal');
  await expect(row).toHaveAttribute('data-status', 'needs_review');
  expect(await read()).toMatchObject({ defaultLanguage: 'de', enabledLanguages: ['de'],
    startPage: { title: { nl: 'Welkom allemaal', de: 'Hallo zusammen', _review: { nl: true } } } });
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

test('a translator link is limited to the assigned target and can flag or accept a translation', async ({ academyPage: page, academyOrigin, request }) => {
  const { api, read } = await openCourse(academyOrigin, request);
  const grant = await request.post(api + '/sharing', { headers, data: { action: 'create_grant', targetLanguage: 'de' } });
  await page.goto(academyOrigin + (await grant.json()).grant.urlPath);
  const row = page.locator(title);
  await expect(row.locator('textarea')).toHaveValue('Hallo');
  await expect(page.getByRole('button', { name: 'Talen omwisselen' })).toHaveCount(0);
  await expect(page.locator(subtitle + ' .el-tr-review')).toBeHidden();
  await row.getByRole('button', { name: 'Laten controleren' }).click();
  await expect(row).toHaveAttribute('data-status', 'needs_review');
  await expect.poll(async () => (await read()).startPage.title._review?.de).toBe(true);
  await page.reload();
  await row.getByRole('button', { name: 'Vertaling goedkeuren' }).click();
  await expect(row).toHaveAttribute('data-status', 'translated');
  await expect.poll(async () => (await read()).startPage.title._review?.de).toBeUndefined();
  expect((await read()).startPage.title).toMatchObject({ nl: 'Welkom', de: 'Hallo' });
});

for (const filter of ['needs_review', 'untranslated']) {
  test('worklist link opens only ' + filter + ' fields', async ({ academyPage: page, academyOrigin, request }) => {
    const { editor } = await openCourse(academyOrigin, request);
    await page.goto(editor + '&taal=de&filter=' + filter);
    await expect(page.locator('.el-tr-row').first()).toHaveAttribute('data-status', filter);
    expect(await page.locator('.el-tr-row').evaluateAll(rows => [...new Set(rows.map(n => n.dataset.status))])).toEqual([filter]);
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

test('a later approval survives a delayed response to a review request for the same text', async ({ academyPage: page, academyOrigin, request }) => {
  const { editor, api, read } = await openCourse(academyOrigin, request);
  await page.goto(editor);
  const review = page.locator(title + ' .el-tr-review');
  let release;
  const held = new Promise(resolve => { release = resolve; });
  await page.route(api + '/translations', async route => {
    const response = await route.fetch();
    await held;
    await route.fulfill({ response });
  }, { times: 1 });
  try {
    await review.click();
    await expect.poll(async () => (await read()).startPage.title._review?.de).toBe(true);
    await review.click();
  } finally { release(); }
  await expect.poll(async () => (await read()).startPage.title._review?.de).toBeUndefined();
  await expect(page.locator(title)).toHaveAttribute('data-status', 'translated');
  await expect(page.locator('#el-tr-autosave')).toBeHidden();
  await expect(page.locator('#el-tr-conflict')).toBeHidden();
});

test('accepting a translation can be undone and redone without touching the source', async ({ academyPage: page, academyOrigin, request }) => {
  const { editor, read } = await openCourse(academyOrigin, request);
  await page.goto(editor + '&filter=needs_review');
  const review = page.locator('.el-tr-row[data-status="needs_review"]').first();
  await review.locator('.el-tr-review').click();
  await expect.poll(async () => (await read()).modules[0].title._review?.de).toBeUndefined();
  await page.locator('#el-tr-next-missing').focus();
  await expect(page.locator('.el-tr-complete')).toBeVisible();
  await page.keyboard.press('Meta+z');
  await expect(review.locator('textarea')).toHaveValue('Unterwegs');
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

test('a changed translation cannot be silently applied to an earlier review request', async ({ academyPage: page, academyOrigin, request }) => {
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
  await row.locator('.el-tr-review').click();
  const panel = page.getByRole('region', { name: 'Vertalingen vergelijken' });
  await expect(panel).toBeVisible();
  await expect(panel).toContainText('Andere Fassung');
  await expect(panel).toContainText('Te controleren');
  await panel.getByRole('button', { name: 'Opgeslagen versie gebruiken' }).click();
  await expect(row.locator('textarea')).toHaveValue('Andere Fassung');
  expect((await read()).startPage.title._review?.de).toBeUndefined();
  await expect(page.locator('#el-undo-btn')).toBeDisabled();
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
