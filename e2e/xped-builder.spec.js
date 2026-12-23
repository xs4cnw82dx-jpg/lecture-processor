const { test, expect } = require('@playwright/test');
const model = require('../static/js/elearning-model.js');

const { editorFixture } = require('./helpers/xped-editor');

test('phone editor switches between outline, editable canvas and inspector without scrolling past the entire expedition', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const fixture = await editorFixture(page);
  await page.goto('/physio/elearning/visual/edit');
  await expect(page.locator('#el-canvas-card .xped-hero-title')).toBeVisible();
  await expect(page.locator('#el-outline')).toBeHidden();
  await page.locator('.el-pane-btn[data-pane=outline]').click();
  await page.locator('.el-step-row').first().click();
  await expect(page.locator('#el-stage .xped-step-title')).toBeVisible();
  await expect(page.locator('#el-outline')).toBeHidden();
  await page.locator('.el-pane-btn[data-pane=inspector]').click();
  await page.locator('[data-insp=step]').click();
  const name = page.getByLabel('Station Name (EN)');
  await name.fill('');
  await name.pressSequentially('Opening question');
  await expect(name).toBeFocused();
  await expect.poll(() => fixture.writes.at(-1)?.body.modules[0].title.en).toBe('Opening question');
  await page.getByRole('button', { name: 'Editor tools' }).click();
  await expect(page.getByRole('button', { name: 'More expedition actions' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Editor tools' })).toBeFocused();
  await page.locator('[data-mode=preview]').click();
  await expect(page.locator('#el-preview-container .xped-step-title')).toBeVisible();
  await page.locator('#el-pv-from-start').click();
  await expect(page.locator('#el-preview-container .xped-hero-title')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
});

test('translation grant omits author controls and preserves newer typing across an earlier save response', async ({ page }) => {
  let finishFirst;
  const firstSave = new Promise(resolve => { finishFirst = resolve; });
  const fixture = await editorFixture(page, { role: 'translate', waitForTranslation: n => n === 1 && firstSave });
  await page.goto('/elearning/translate/local-grant');
  const field = page.locator('#el-translate-rows textarea').first();
  await expect(field).toBeVisible();
  await expect(page.locator('#el-share-btn')).toBeHidden();
  await expect(page.locator('[data-mode=edit]')).toBeHidden();
  await field.fill('Erster Entwurf');
  await expect.poll(() => fixture.translations.length).toBe(1);
  await field.fill('Zweiter Entwurf');
  finishFirst();
  await expect.poll(() => fixture.translations.length).toBe(2);
  expect(Object.values(fixture.translations[1].textUpdates)).toContain('Zweiter Entwurf');
  await expect(field).toHaveValue('Zweiter Entwurf');
  await expect(page.locator('#el-tr-autosave')).toHaveText('Saved');
});

test('a signed-in account change clears an unsaved expedition before the pending edit can use the other account', async ({ page }) => {
  const fixture = await editorFixture(page);
  await page.goto('/physio/elearning/visual/edit');
  await expect(page.locator('#el-canvas-card .xped-hero-title')).toBeVisible();
  await page.locator('#el-exp-title').fill('Private draft');
  await page.evaluate(() => window.switchEditorAccount('second'));
  await expect(page.locator('.el-editor-unavailable')).toHaveText('Access unavailable');
  await expect(page.locator('#el-mode-edit')).toBeHidden();
  await expect(page.locator('#el-canvas-card')).toBeEmpty();
  expect(fixture.writes).toEqual([]);
});

for (const translator of [false, true]) {
  test('private hero media loads once using the ' + (translator ? 'translator grant' : 'author session'), async ({ page }) => {
    const fixture = await editorFixture(page, { role: translator ? 'translate' : 'owner' });
    fixture.exp.startPage.heroMedia = { kind: 'asset', assetId: 'demo-image' };
    const requests = [];
    await page.route('**/api/elearning/expeditions/visual/assets/demo-image', route => {
      requests.push(route.request().headers());
      return route.fulfill({
        contentType: 'image/png',
        body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aM1sAAAAASUVORK5CYII=', 'base64'),
      });
    });
    await page.goto(translator ? '/elearning/translate/local-grant' : '/physio/elearning/visual/edit');
    const image = page.locator(translator ? '#el-tr-preview-stage .xped-hero-art img' : '#el-canvas-card .xped-hero-art img');
    await expect.poll(() => image.evaluate(el => el.complete && el.naturalWidth === 1)).toBe(true);
    await page.locator('[data-mode=preview]').click();
    await expect(page.locator('#el-preview-container .xped-hero-art img')).toHaveAttribute('src', /^blob:/);
    expect(requests).toHaveLength(1);
    expect(requests[0][translator ? 'x-elearning-access' : 'authorization']).toBe(translator ? 'local-grant' : 'Bearer author');
  });
}

test('undo after a successful structural save keeps the acknowledged revision', async ({ page }) => {
  const fixture = await editorFixture(page);
  await page.goto('/physio/elearning/visual/edit');
  await expect(page.locator('#el-canvas-card .xped-hero-title')).toBeVisible();
  await page.locator('#el-add-module-btn').click();
  await page.locator('[data-recipe=blank]').click();
  await expect.poll(() => fixture.writes.length).toBe(1);
  await expect(page.locator('#el-save-state')).toHaveText('Saved');
  await page.locator('#el-undo-btn').click();
  await expect.poll(() => fixture.writes.length).toBe(2);
  expect(fixture.writes[1].body.base_revision).toBe(2);
  expect(fixture.writes[1].body.modules).toHaveLength(fixture.exp.modules.length);
});

async function exitWouldPrompt(page) {
  return page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })));
}

test('a focused multiline canvas draft stays editable across validation, correction and in-flight saves', async ({ page }) => {
  let finishFirst;
  const pending = new Promise(resolve => { finishFirst = resolve; });
  const accepted = [];
  const fixture = await editorFixture(page, { async saveStructure(route, body) {
    const value = body.startPage.subtitle.en;
    if (value.startsWith('Refused')) return route.fulfill({ status: 400, json: { error: 'This draft is refused.' } });
    accepted.push(value);
    if (accepted.length === 1) await pending;
    return route.fulfill({ json: { expedition: { ...body, revision: body.base_revision + 1 } } });
  } });
  await page.goto('/physio/elearning/visual/edit');
  const subtitle = page.locator('#el-canvas-card .xped-hero-subtitle');
  await subtitle.fill('Refused draft');
  expect(await exitWouldPrompt(page)).toBe(true);
  await expect(page.locator('#el-save-state')).toHaveText('Save paused');
  await expect(subtitle).toHaveText('Refused draft');
  await expect(subtitle).toBeFocused();
  await subtitle.fill('First');
  await subtitle.press('End');
  await subtitle.press('Enter');
  await page.keyboard.type('Second');
  await expect.poll(() => accepted[0]).toBe('First\nSecond');
  await subtitle.press('ArrowLeft');
  await page.keyboard.type('!');
  finishFirst();
  await expect.poll(() => accepted[1]).toBe('First\nSecon!d');
  await expect(page.locator('#el-save-state')).toHaveText('Saved');
  await expect(subtitle).toBeFocused();
  expect(await exitWouldPrompt(page)).toBe(false);
  expect(fixture.writes.at(-1).body.base_revision).toBe(2);
  // Text on the slide stops at the length the server keeps, so saving never stops over it.
  await subtitle.fill('x'.repeat(1001));
  await expect(subtitle).toHaveText('x'.repeat(1000));
  await expect(page.locator('#el-toast')).toContainText('This text can have at most 1000 characters.');
  await expect.poll(() => accepted.at(-1)).toBe('x'.repeat(1000));
  await expect(page.locator('#el-save-state')).toHaveText('Saved');
});

test('step titles, block headings and rich text save while focused; visiting an untouched fallback keeps it untouched', async ({ page }) => {
  const fixture = await editorFixture(page);
  fixture.exp.modules[0].steps[0].blocks = [model.createBlock('richtext')];
  await page.goto('/physio/elearning/visual/edit');
  await page.locator('.el-step-row').first().click();
  const title = page.locator('#el-canvas-card .xped-step-title');
  await title.fill('First steps');
  await expect.poll(() => fixture.writes.at(-1)?.body.modules[0].steps[0].title.en).toBe('First steps');
  const body = page.locator('.xped-richtext-editor');
  await body.fill('Line A\nLine B');
  await expect.poll(() => fixture.writes.at(-1)?.body.modules[0].steps[0].blocks[0].data.body.en).toBe('Line A\nLine B');
  const heading = page.locator('#el-canvas-card .xped-question-text').first();
  await heading.fill('Key idea');
  await expect.poll(() => fixture.writes.at(-1)?.body.modules[0].steps[0].blocks[0].data.heading.en).toBe('Key idea');
  await expect(page.locator('#el-save-state')).toHaveText('Saved');
  const count = fixture.writes.length;
  await title.focus();
  await heading.focus();
  expect(await exitWouldPrompt(page)).toBe(false);
  expect(fixture.writes.length).toBe(count);
});

test('translation review follows the accepted source edit and clears after reviewing the destination', async ({ page }) => {
  const fixture = await editorFixture(page, { saveStructure(route, body, exp) {
    Object.assign(exp, body);
    exp.startPage.title._review = { de: true };
    return route.fulfill({ json: { expedition: { ...exp, revision: ++exp.revision } } });
  } });
  fixture.exp.startPage.title.de = 'Vorhandene Übersetzung';
  await page.route('**/api/elearning/expeditions/visual/translations', async route => {
    const changes = route.request().postDataJSON();
    fixture.exp.startPage.title.de = changes.textUpdates['startPage.title'];
    delete fixture.exp.startPage.title._review;
    await route.fulfill({ json: { expedition: { ...fixture.exp, revision: ++fixture.exp.revision } } });
  });
  await page.goto('/physio/elearning/visual/edit');
  await page.locator('#el-canvas-card h1').fill('New source');
  await page.locator('[data-mode=translate]').click();
  const row = page.locator('.el-tr-row').filter({ has: page.getByRole('textbox', { name: 'Start Page · Title (DE)', exact: true }) });
  await expect(row).toHaveAttribute('data-status', 'needs_review');
  const target = row.getByRole('textbox');
  await target.fill('Neue Übersetzung');
  await expect(page.locator('#el-tr-autosave')).toHaveText('Saved');
  await expect(target).toBeFocused();
  await expect(row).toHaveAttribute('data-status', 'translated');
  await expect(row.locator('.el-status-inline')).toHaveText('Done');
  await page.locator('[data-mode=preview]').click();
  await page.locator('[data-mode=translate]').click();
  await expect(row).toHaveAttribute('data-status', 'translated');
});

test('removing unused uploads confirms the selection and prunes only affected undo history', async ({ page }) => {
  const fixture = await editorFixture(page);
  fixture.exp.startPage.heroMedia = { kind: 'asset', assetId: 'old-hero' };
  const removed = [];
  const unused = [
    { id: 'old-hero', kind: 'image', filename: 'Map.webp', size: 125_000 },
    { id: 'keep-audio', kind: 'audio', filename: 'Narration.ogg', size: 200_000 },
  ];
  await page.route('**/api/elearning/expeditions/visual/assets', route => route.fulfill({
    json: { unused, revision: fixture.exp.revision },
  }));
  await page.route('**/api/elearning/expeditions/visual/assets/*', route => {
    if (route.request().method() === 'DELETE') {
      removed.push({ id: route.request().url().split('/').pop(), ...route.request().postDataJSON() });
      return route.fulfill({ json: { deleted: true } });
    }
    return route.fulfill({
      contentType: 'image/png',
      body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aM1sAAAAASUVORK5CYII=', 'base64'),
    });
  });
  await page.goto('/physio/elearning/visual/edit');
  await page.getByText('Official xPED Illustrations', { exact: true }).click();
  await page.getByRole('button', { name: 'None', exact: true }).click();
  await expect.poll(() => fixture.writes.length).toBe(1);
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled();
  const open = async () => {
    await page.getByRole('button', { name: 'More expedition actions' }).click();
    await page.getByRole('menuitem', { name: 'Free unused media' }).click();
  };
  await open();
  const dialog = page.getByRole('dialog', { name: 'Free unused media' });
  await expect(dialog.getByLabel(/Map.webp/)).toBeChecked();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  expect(removed).toEqual([]);
  await open();
  await dialog.getByLabel(/Narration.ogg/).uncheck();
  await dialog.getByRole('button', { name: 'Remove selected files' }).click();
  await expect(dialog).toBeHidden();
  expect(removed).toEqual([{ id: 'old-hero', lease_token: 'local-lease', base_revision: 2 }]);
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
});

// The texts people read or hear in the editor now that look like the internal name of a text, such as builder.notSaved.
function internalNames(page) {
  return page.evaluate(() => {
    const name = /(?:^|[^\w./-])((?:builder|model|motion|diagram|library|validation|drawing|balanceItems|planEditor|feedbackEditor|shared|takeHome)\.[a-zA-Z.]+)/;
    const found = new Set();
    for (const node of document.querySelectorAll('body *')) {
      if (node.closest('script, style')) continue;
      const own = [...node.childNodes].filter(child => child.nodeType === Node.TEXT_NODE).map(child => child.data);
      for (const text of own.concat(['aria-label', 'title', 'placeholder', 'data-placeholder'].map(key => node.getAttribute(key) || ''))) {
        if (name.test(text)) found.add(text.trim());
      }
    }
    return [...found];
  });
}

test('the editor calls every setting of its own blocks by words', async ({ page }) => {
  const { exp } = await editorFixture(page);
  await page.route(/^https:/, route => route.abort());
  const kinds = model.BLOCK_CATALOG.filter(entry => !entry.academyOnly).map(entry => entry.type);
  const blocks = [...new Set(kinds)].map(type => model.createBlock(type));
  exp.modules = [{ ...exp.modules[0], steps: blocks.map(block => ({ ...model.createStep(block.type, block.type), blocks: [block] })) }];
  await page.goto('/physio/elearning/visual/edit');
  await expect(page.locator('#el-canvas-card .xped-hero-title')).toBeVisible();
  const found = { 'start page': await internalNames(page) };
  for (const [index, block] of blocks.entries()) {
    await page.locator('.el-step-row').nth(index).click();
    await page.locator(`#el-canvas-card [data-wrap-block-id="${block.id}"]`).click({ position: { x: 3, y: 3 } });
    if (block.type === 'hotspot') await page.locator('#el-canvas-card [data-pin-id]').first().click();
    found[block.type] = await internalNames(page);
  }
  await page.getByRole('button', { name: 'Add Block' }).first().click();
  found.picker = await internalNames(page);
  for (const share of ['__pilot_feedback', '__step_comments']) {
    await page.locator(`#el-picker-body [data-picker-key="${share}"]`).click();
    found.picker.push(...await internalNames(page));
  }
  expect(Object.fromEntries(Object.entries(found).filter(([, names]) => names.length))).toEqual({});
});

const lastSaved = fixture => fixture.writes.at(-1)?.body;
const savedBlock = (fixture, id) => lastSaved(fixture)?.modules.flatMap(mod => mod.steps).flatMap(step => step.blocks).find(block => block.id === id);

// The editor on a course with these blocks in the first step, with that step open. A save changes the stored course.
async function openBlocks(page, blocks, options = {}) {
  const fixture = await editorFixture(page, { saveStructure: (route, body, exp) => {
    Object.assign(exp, body);
    return route.fulfill({ json: { expedition: { ...exp, revision: ++exp.revision } } });
  }, ...options });
  await page.route(/^https:/, route => route.abort());
  fixture.exp.modules = [{ ...model.createModule('blank', 0), steps: [{ ...model.createStep('Eerste stap', 'First step'), blocks }] }, model.createModule('blank', 1)];
  await page.goto('/physio/elearning/visual/edit');
  await expect(page.locator('#el-save-state')).toHaveText('Saved');
  await page.locator('.el-step-row').first().click();
  return fixture;
}
const selectBlock = (page, block) => page.locator(`#el-canvas-card [data-wrap-block-id="${block.id}"]`).click({ position: { x: 3, y: 3 } });

test('the steps of a mini plan can be moved, removed, added and brought back', async ({ page }) => {
  const plan = model.createBlock('mini_plan');
  const [first, second, ...others] = plan.data.suggestions.map(item => item.id);
  const fixture = await openBlocks(page, [plan]);
  await selectBlock(page, plan);
  const order = () => savedBlock(fixture, plan.id)?.data.suggestions.map(item => item.id);
  const undo = page.locator('#el-undo-btn');
  await page.getByRole('button', { name: 'Move Step Suggestion 1 down' }).click();
  await expect.poll(order).toEqual([second, first, ...others]);
  await expect(undo).toHaveAttribute('title', 'Undo: move option');
  await page.getByRole('button', { name: 'Remove Step Suggestion 1', exact: true }).click();
  await expect.poll(order).toEqual([first, ...others]);
  await expect(undo).toHaveAttribute('title', 'Undo: remove option');
  await undo.click();
  await expect.poll(order).toEqual([second, first, ...others]);
  await page.getByRole('button', { name: '+ Add Suggestion' }).click();
  const count = others.length + 3;
  await page.getByRole('textbox', { name: 'Step Suggestion ' + count }).fill('Call a friend');
  await expect.poll(() => savedBlock(fixture, plan.id)?.data.suggestions.at(-1).label.en).toBe('Call a friend');
  expect(order()).toHaveLength(count);
});

test('standard items that were removed from a balance can be put back', async ({ page }) => {
  const balance = model.createBlock('balance_scale');
  const all = balance.data.factors.map(factor => factor.id).sort();
  balance.data.factors = balance.data.factors.slice(2);
  const fixture = await openBlocks(page, [balance]);
  await selectBlock(page, balance);
  await page.getByRole('button', { name: /^Restore standard items \(\d+\)$/ }).click();
  await expect.poll(() => savedBlock(fixture, balance.id)?.data.factors.map(factor => factor.id).filter(id => all.includes(id)).sort()).toEqual(all);
});

test('a save that meets a colleague’s newer version keeps both changes and says so', async ({ page }) => {
  const fixture = await editorFixture(page);
  await page.route(/^https:/, route => route.abort());
  const server = structuredClone(fixture.exp);
  const saves = [];
  await page.route('**/visual/lease', route => route.fulfill({ json: { granted: true, lease_token: 'lease', revision: server.revision } }));
  await page.route('**/api/elearning/expeditions/visual', route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { expedition: server } });
    const body = route.request().postDataJSON();
    if (body.base_revision !== server.revision) return route.fulfill({ status: 409, json: { error: 'A newer version is available.' } });
    saves.push(body);
    return route.fulfill({ json: { expedition: { ...body, revision: ++server.revision } } });
  });
  await page.goto('/physio/elearning/visual/edit');
  await expect(page.locator('#el-exp-title')).toBeEnabled();
  server.modules[0].title.en = 'Opening by a colleague';
  server.revision++;
  await page.locator('#el-exp-title').fill('My new title');
  await expect(page.getByText('Someone else had just saved. Your changes were added to their version and saved.')).toBeVisible();
  expect(saves).toHaveLength(1);
  expect([saves[0].title, saves[0].modules[0].title.en]).toEqual(['My new title', 'Opening by a colleague']);
});

const words = text => ({ nl: text, en: text, de: '' });
const richtext = text => ({ ...model.createBlock('richtext'), data: { heading: words(text), body: words(text) } });

test('a block moves, and a deleted block returns to its place without undoing later work', async ({ page }) => {
  const [first, second, third] = ['One', 'Two', 'Three'].map(richtext);
  const fixture = await openBlocks(page, [first, second, third]);
  const order = () => lastSaved(fixture)?.modules[0].steps[0].blocks.map(block => block.id);
  await selectBlock(page, first);
  await page.getByRole('button', { name: 'Move block down' }).click();
  await expect.poll(order).toEqual([second.id, first.id, third.id]);
  await page.getByRole('button', { name: 'Move block up' }).click();
  await expect.poll(order).toEqual([first.id, second.id, third.id]);
  await selectBlock(page, second);
  await page.getByRole('button', { name: 'Delete block' }).click();
  await expect.poll(order).toEqual([first.id, third.id]);
  await page.locator('#el-exp-title').fill('Renamed meanwhile');
  await page.locator('#el-toast', { hasText: 'Block deleted.' }).getByRole('button', { name: 'Undo' }).click();
  await expect.poll(order).toEqual([first.id, second.id, third.id]);
  expect(savedBlock(fixture, second.id)).toEqual(second);
  expect(lastSaved(fixture).title).toBe('Renamed meanwhile');
});

test('a deleted station returns with its steps', async ({ page }) => {
  const block = richtext('Kept');
  const fixture = await openBlocks(page, [block]);
  const [station, other] = structuredClone(fixture.exp.modules);
  await page.locator('[data-insp=step]').click();
  await page.getByRole('button', { name: 'Delete Station' }).click();
  await expect.poll(() => lastSaved(fixture)?.modules.map(mod => mod.id)).toEqual([other.id]);
  await page.locator('#el-toast', { hasText: 'Station deleted.' }).getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => lastSaved(fixture)?.modules.map(mod => mod.id)).toEqual([station.id, other.id]);
  expect(savedBlock(fixture, block.id)).toEqual(block);
});

test('a course that a colleague is editing stays closed until the author takes over', async ({ page }) => {
  const fixture = await editorFixture(page);
  await page.route(/^https:/, route => route.abort());
  await page.route('**/visual/lease', route => route.fulfill({ json: route.request().postDataJSON().takeover
    ? { granted: true, lease_token: 'mine' } : { granted: false, same_account: false, editor: { name: 'Anna' } } }));
  await page.goto('/physio/elearning/visual/edit');
  await expect(page.locator('#el-lease-banner')).toContainText('Anna is currently editing this expedition');
  await expect(page.locator('#el-exp-title')).toBeDisabled();
  await page.locator('#el-takeover-btn').click();
  await expect(page.locator('#el-lease-banner')).toBeHidden();
  await page.locator('#el-exp-title').fill('Now mine');
  await expect.poll(() => lastSaved(fixture)?.title).toBe('Now mine');
  expect(lastSaved(fixture).lease_token).toBe('mine');
});

test('switching the language to write in saves what was typed and edits the other text from then on', async ({ page }) => {
  const block = richtext('Shared words');
  const fixture = await openBlocks(page, [block]);
  const title = page.locator('#el-canvas-card .xped-step-title');
  await title.fill('First step, edited');
  await page.getByRole('button', { name: /^Active editing language/ }).click();
  await page.getByRole('menuitem', { name: /Nederlands|Dutch|NL/ }).first().click();
  await expect(title).toHaveText('Eerste stap');
  await title.fill('Eerste stap, bewerkt');
  await page.locator('#el-canvas-card').click({ position: { x: 2, y: 2 } });
  await expect.poll(() => lastSaved(fixture)?.modules[0].steps[0].title).toMatchObject({ en: 'First step, edited', nl: 'Eerste stap, bewerkt' });
});

test('start page highlights move and go, and a station card opens its first step', async ({ page }) => {
  const fixture = await openBlocks(page, [richtext('Inside')]);
  await page.locator('#el-nav-start-page').click();
  const [first, second] = fixture.exp.startPage.highlights.map(entry => entry.id);
  const order = () => lastSaved(fixture)?.startPage.highlights.map(entry => entry.id);
  const slide = page.locator('#el-canvas-card');
  await slide.getByRole('button', { name: 'Move down' }).click();
  await expect.poll(order).toEqual([second, first]);
  await slide.getByRole('button', { name: 'Remove highlight' }).first().click();
  await expect.poll(order).toEqual([first]);
  await slide.locator('.xped-journey-card').first().click();
  await expect(slide.locator('.xped-step-title')).toHaveText('First step');
});

test('a colour from the menu becomes the colour of the step', async ({ page }) => {
  const fixture = await openBlocks(page, [richtext('Inside')]);
  await page.locator('[data-insp=step]').click();
  const colour = page.locator('#el-inspector').getByRole('button', { name: /Same as station/ });
  await colour.click();
  const menu = page.getByRole('menu', { name: 'Choose color theme' });
  await menu.getByRole('menuitemradio', { name: 'Accent (Coral)' }).click();
  await expect(menu).toHaveCount(0);
  await expect.poll(() => lastSaved(fixture)?.modules[0].steps[0].domain).toBe('coral');
});

test('a freely placed image keeps the place and width it is dragged to', async ({ page }) => {
  const image = model.createBlock('image');
  Object.assign(image.data, { layout: 'freeform', posX: 40, posY: 40, widthPct: 30, media: { kind: 'xped', assetId: '', staticPath: 'images/xped/xped-wandelaar-met-kaart-192.webp' }, decorative: true });
  const fixture = await openBlocks(page, [image]);
  const figure = page.locator('#el-canvas-card .is-freeform-draggable');
  const saved = () => { const data = savedBlock(fixture, image.id)?.data; return data && [data.posX, data.posY, data.widthPct]; };
  const drag = async (target, dx, dy) => {
    const box = await target.boundingBox();
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 4 });
    await page.mouse.up();
  };
  await drag(figure, 60, 30);
  await expect.poll(() => saved()?.slice(0, 2).every(value => value > 40)).toBe(true);
  const [x, y] = saved();
  expect(saved()[2]).toBe(30);
  await drag(page.getByRole('button', { name: 'Drag to resize image' }), 40, 0);
  await expect.poll(() => saved()[2]).toBeGreaterThan(30);
  expect(saved().slice(0, 2)).toEqual([x, y]);
});

test('sharing switches on the start page save at once, undo themselves after a refusal and open the feedback preview', async ({ page }) => {
  const { exp } = await editorFixture(page);
  await page.route(/^https:/, route => route.abort());
  exp.share = { enabled: true, collectResponses: false };
  const sent = [];
  let refuse = false;
  await page.route('**/api/elearning/expeditions/visual/sharing', route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { share: exp.share, members: [], grants: [] } });
    const { action, ...flags } = route.request().postDataJSON();
    sent.push({ action, ...flags });
    if (refuse) return route.fulfill({ status: 503, json: { error: 'Sharing is unavailable right now.' } });
    exp.share = { ...exp.share, ...flags };
    return route.fulfill({ json: { share: exp.share } });
  });
  await page.goto('/physio/elearning/visual/edit');
  const settings = page.locator('#el-inspector');
  // Group results need collected answers, so both are switched on together.
  await settings.getByText('Show group results').click();
  await expect(settings.getByLabel('Collect responses')).toBeChecked();
  await expect(settings.getByLabel('Show group results')).toBeChecked();
  expect(sent).toEqual([{ action: 'update_public', collectResponses: true, showPeerResults: true }]);
  refuse = true;
  await settings.getByText('Comments on each step').click();
  await expect(page.locator('#el-toast')).toContainText('Sharing is unavailable right now.');
  await expect(settings.getByLabel('Comments on each step')).not.toBeChecked();
  refuse = false;
  await settings.getByRole('button', { name: 'Preview feedback card' }).click();
  const preview = page.locator('#el-preview-container');
  await preview.getByRole('group', { name: model.ui('en', 'pilotClarity') }).getByRole('button', { name: '4' }).click();
  await expect(preview.getByRole('group', { name: model.ui('en', 'pilotClarity') }).getByRole('button', { name: '4' })).toHaveAttribute('aria-pressed', 'true');
  expect(sent.at(-1)).toEqual({ action: 'update_public', collectResponses: true, collectPilotFeedback: true });
});

test('leaving through the menu saves the last edit first, and closing the page sends it as well', async ({ page }) => {
  const fixture = await openBlocks(page, [richtext('Inside')]);
  await page.route('**/physio/elearning/visual/responses', route => route.fulfill({ contentType: 'text/html', body: '<h1>Report</h1>' }));
  const writes = [];
  page.on('request', request => { if (request.method() === 'PUT') writes.push(request.postDataJSON().title); });
  await page.locator('#el-exp-title').fill('Typed just before leaving');
  await page.getByRole('button', { name: 'More expedition actions' }).click();
  await page.getByRole('menuitem', { name: 'Responses & Analytics' }).click();
  await expect(page.getByRole('heading', { name: 'Report' })).toBeVisible();
  expect(writes).toEqual(['Typed just before leaving']);
  expect(fixture.exp.title).toBe('Typed just before leaving');

  await page.goto('/physio/elearning/visual/edit');
  await expect(page.locator('#el-save-state')).toHaveText('Saved');
  await page.locator('#el-exp-title').fill('Typed just before closing');
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide')));
  await expect.poll(() => fixture.exp.title).toBe('Typed just before closing');
  expect(writes.filter(title => title === 'Typed just before closing')).toHaveLength(1);
});

test('a translation typed during a save survives the newer version that a colleague saved meanwhile', async ({ page }) => {
  const fixture = await editorFixture(page);
  await page.route(/^https:/, route => route.abort());
  const sent = [];
  let answer;
  await page.route('**/api/elearning/expeditions/visual/translations', async route => {
    const { textUpdates } = route.request().postDataJSON();
    sent.push(textUpdates);
    if (sent.length === 1) await new Promise(resolve => { answer = resolve; });
    for (const row of model.extractTranslationRows(fixture.exp, 'nl', 'de')) {
      if (Object.hasOwn(textUpdates, row.key)) row.locObj.de = textUpdates[row.key];
    }
    return route.fulfill({ json: { expedition: { ...fixture.exp, revision: ++fixture.exp.revision } } });
  });
  await page.goto('/physio/elearning/visual/edit');
  await page.locator('[data-mode=translate]').click();
  const field = key => page.locator(`[data-field-key="${key}"] textarea`);
  await field('startPage.title').fill('Erster Text');
  await expect.poll(() => sent.length).toBe(1);
  await field('startPage.subtitle').fill('Zweiter Text');
  // A colleague changes the Dutch button and saves before the first answer comes back.
  fixture.exp.startPage.ctaLabel.nl = 'Begin van een collega';
  fixture.exp.revision++;
  answer();
  await expect.poll(() => sent.length).toBe(2);
  expect(sent[1]).toEqual({ 'startPage.subtitle': 'Zweiter Text' });
  await expect(page.locator('#el-tr-autosave')).toHaveText('Saved');
  await expect(field('startPage.subtitle')).toHaveValue('Zweiter Text');
  await page.locator('[data-mode=preview]').click();
  await page.locator('[data-mode=translate]').click();
  await expect(page.locator('[data-field-key="startPage.ctaLabel"]')).toContainText('Begin van een collega');
  await expect(field('startPage.title')).toHaveValue('Erster Text');
  await expect(field('startPage.subtitle')).toHaveValue('Zweiter Text');
});

test('the preview opens a station and keeps its phone width', async ({ page }) => {
  await openBlocks(page, [richtext('Inside')]);
  await page.locator('[data-mode=preview]').click();
  const preview = page.locator('#el-preview-container');
  await page.locator('#el-pv-from-start').click();
  await preview.locator('.xped-journey-card').nth(1).click();
  await expect(preview.locator('.xped-step-title')).toHaveText('Step 1');
  await page.locator('#el-pv-from-start').click();
  await preview.locator('.xped-hero-cta-row button').click();
  const title = preview.locator('.xped-step-title');
  await expect(title).toHaveText('First step');
  await page.locator('#el-pv-mobile').click();
  await expect.poll(async () => (await preview.boundingBox()).width).toBeLessThan(480);
  await page.locator('[data-mode=edit]').click();
  await page.locator('[data-mode=preview]').click();
  await expect(page.locator('#el-pv-mobile')).toHaveAttribute('aria-pressed', 'true');
  await page.locator('#el-pv-desktop').click();
  await expect.poll(async () => (await preview.boundingBox()).width).toBeGreaterThan(480);
});

test('a choice, a picture point, a video and the group of a balance item can be set on the slide itself', async ({ page }) => {
  const [question, spots, video, balance] = ['mcq', 'hotspot', 'video', 'balance_scale'].map(type => model.createBlock(type));
  spots.data.media = { kind: 'xped', assetId: '', staticPath: 'images/xped/xped-wandelaar-met-kaart-192.webp' };
  Object.assign(video.data, { url: '', provider: '', videoId: '', embedUrl: '' });
  const [choices, points] = [question.data.options.length, spots.data.pins.length];
  const fixture = await openBlocks(page, [question, spots, video, balance]);
  const slide = page.locator('#el-canvas-card');
  await slide.getByRole('button', { name: '+ Add option' }).click();
  await expect.poll(() => savedBlock(fixture, question.id)?.data.options.length).toBe(choices + 1);

  const picture = await slide.locator('.xped-hotspot-stage').boundingBox();
  await slide.locator('.xped-hotspot-stage').click({ position: { x: picture.width * 0.1, y: picture.height * 0.9 } });
  await expect.poll(() => savedBlock(fixture, spots.id)?.data.pins.length).toBe(points + 1);
  const point = savedBlock(fixture, spots.id).data.pins.at(-1);
  expect(Math.abs(point.x - 10)).toBeLessThan(3);
  expect(Math.abs(point.y - 90)).toBeLessThan(3);

  const link = slide.getByRole('textbox', { name: 'Video URL' });
  await link.fill('https://example.org/film');
  await slide.getByRole('button', { name: 'Embed Video' }).click();
  await expect(page.locator('#el-toast')).toBeVisible();
  await link.fill('https://youtu.be/dQw4w9WgXcQ?t=30');
  await link.press('Enter');
  await expect.poll(() => savedBlock(fixture, video.id)?.data).toMatchObject({ provider: 'youtube', videoId: 'dQw4w9WgXcQ', startSeconds: 30 });

  const factor = balance.data.factors[0];
  await slide.locator(`[data-block-id="${balance.id}"] .xb-tile .xb-dot`).first().click();
  await expect.poll(() => savedBlock(fixture, balance.id)?.data.factors[0].domain).not.toBe(factor.domain);
});
