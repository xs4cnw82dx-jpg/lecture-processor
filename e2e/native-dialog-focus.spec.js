/* Closing a native dialog gives the focus back to the control that opened it, so that the keyboard and a screen reader
   continue there. Safari does not focus a button that is pressed with a mouse or finger, and then the browser
   has nothing to go back to. These cases therefore run in WebKit too. */
const { test, expect } = require('@playwright/test');
const { signedIn } = require('./helpers/xped-library');
const { editorFixture } = require('./helpers/xped-editor');
const { presses } = require('./helpers/presses');
const { safariButtonFocus } = require('./helpers/safari-press');
const { withContentRevision } = require('./helpers/study-revision-fixture');
const Model = require('../static/js/elearning-model.js');

const base = '/physio/elearning';
const course = { id: 'one', title: 'Pain course', role: 'owner', enabledLanguages: ['nl', 'de'], moduleCount: 1, stepCount: 1, updatedAt: 1763917200 };
const escape = dialog => dialog.page().keyboard.press('Escape');

/* Opens the dialog with `opener` and closes it in each way of `closes`. The focus must be back on `opener` every time. */
async function returnsTo(opener, { press, dialog, closes }) {
  for (const close of closes) {
    await press(opener);
    await expect(dialog).toBeVisible();
    await close(dialog);
    await expect(dialog).toBeHidden();
    await expect(opener).toBeFocused();
  }
}

async function openLibrary(page, { courses = [course], studioAdmin = false } = {}) {
  await signedIn(page);
  await page.route('**/api/elearning/expeditions', route => route.fulfill({ json: { studioAdmin, expeditions: courses } }));
  await page.route('**/api/elearning/admin/expeditions/*/sharing', route => route.fulfill({
    json: { share: { enabled: false, token: '' }, members: [], grants: [] },
  }));
  await page.route('**/api/elearning/import-preview', route => route.fulfill({
    json: { title: 'Pilot', stationCount: 1, stepCount: 1, enabledLanguages: ['nl'] },
  }));
  await page.goto(base);
  await expect(page.getByRole('button', { name: 'New expedition' })).toBeVisible();
}

async function openEditor(page) {
  const fixture = await editorFixture(page);
  const share = { enabled: true, token: 'local' };
  fixture.exp.share = share;
  await page.route('**/api/elearning/expeditions/visual/sharing', route => route.fulfill({
    json: { share, members: [{ email: 'partner@example.org', role: 'edit' }], grants: [] },
  }));
  await page.goto(base + '/visual/edit');
  await expect(page.locator('#el-share-btn')).toBeVisible();
  return fixture;
}

async function openBookshelf(page) {
  await page.route(/^https:/, route => route.abort());
  await page.route('**/static/js/firebase-bootstrap.js*', route => route.fulfill({
    contentType: 'text/javascript',
    body: 'window.LectureProcessorBootstrap={getAuth:()=>({currentUser:null,onAuthStateChanged:fn=>queueMicrotask(()=>fn(null))})};',
  }));
  await page.goto('/books');
  // Starting up closes whatever is open, so the bookshelf must be there first.
  await expect(page.locator('#book-library-count')).toHaveText('0 books in this view');
}

async function openBook(page) {
  await openBookshelf(page);
  await page.locator('#new-book').click();
  await page.locator('[data-template="blank"]').click();
  await expect(page.locator('#save-state')).toHaveText('Saved on this device');
}

const cancel = name => dialog => dialog.getByRole('button', { name, exact: true }).click();

for (const [way, press] of Object.entries(presses)) test.describe('opened with a ' + way, () => {
  test.use({ hasTouch: way === 'finger' });
  if (way !== 'keyboard') test.beforeEach(safariButtonFocus);

  test('Create expedition returns to the button after Escape, Cancel, the cross and a press beside it', async ({ page }) => {
    await openLibrary(page);
    await returnsTo(page.getByRole('button', { name: 'New expedition' }), {
      press, dialog: page.getByRole('dialog', { name: 'Create New Expedition' }),
      closes: [escape, cancel('Cancel'), cancel('Close'), () => page.mouse.click(4, 4)],
    });
  });

  test('Create expedition returns to the button of an empty library', async ({ page }) => {
    await openLibrary(page, { courses: [] });
    await returnsTo(page.getByRole('button', { name: 'Create expedition', exact: true }), {
      press, dialog: page.getByRole('dialog', { name: 'Create New Expedition' }), closes: [escape, cancel('Cancel')],
    });
  });

  test('the import preview, the admin panel and the question before deleting return to their button', async ({ page }) => {
    await openLibrary(page, { studioAdmin: true });
    page.on('filechooser', chooser => chooser.setFiles({ name: 'pilot.json', mimeType: 'application/json', buffer: Buffer.from('{"modules":[]}') }));
    await returnsTo(page.getByRole('button', { name: 'Import JSON' }), {
      press, dialog: page.getByRole('dialog', { name: 'Import Expedition Preview' }), closes: [escape, cancel('Cancel')],
    });
    await returnsTo(page.getByRole('button', { name: 'Admin', exact: true }), {
      press, dialog: page.getByRole('dialog', { name: 'Studio admin' }), closes: [escape, cancel('Close')],
    });
    const menu = page.getByRole('button', { name: /^More actions/ });
    await returnsTo(menu, {
      press: async trigger => {
        await press(trigger);
        await press(page.getByRole('menuitem', { name: 'Delete' }));
      },
      dialog: page.getByRole('dialog', { name: 'Delete Expedition?' }), closes: [escape, cancel('Cancel')],
    });
  });

  test('the editor returns to the button for a station, a block and the phone translation preview', async ({ page }) => {
    await openEditor(page);
    await returnsTo(page.getByRole('button', { name: 'Add station' }), {
      press, dialog: page.getByRole('dialog', { name: 'Add Station' }), closes: [escape, cancel('Close')],
    });
    await page.locator('.el-step-row').first().click();
    await returnsTo(page.getByRole('button', { name: 'Add block at end' }), {
      press, dialog: page.locator('#el-block-picker-dialog'), closes: [escape, cancel('Close')],
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('tab', { name: 'Translate', exact: true }).click();
    await returnsTo(page.locator('#el-tr-toggle-preview'), {
      press, dialog: page.locator('#el-tr-preview-dialog'), closes: [escape, cancel('Close')],
    });
  });

  test('a question above the sharing dialog returns to its button there, and the sharing dialog to Share', async ({ page }) => {
    await openEditor(page);
    const share = page.locator('#el-share-btn');
    const sharing = page.getByRole('dialog', { name: 'Share expedition' });
    await press(share);
    await press(sharing.getByRole('tab', { name: 'Collaborators' }));
    await returnsTo(sharing.getByRole('button', { name: 'Remove collaborator partner@example.org' }), {
      press, dialog: page.getByRole('dialog', { name: 'Remove collaborator?' }), closes: [escape, cancel('Cancel')],
    });
    await expect(sharing).toBeVisible();
    await escape(sharing);
    await expect(sharing).toBeHidden();
    await expect(share).toBeFocused();
  });

  test('a button that goes while the question above it is open leaves the focus in the dialog that stays', async ({ page }) => {
    await openEditor(page);
    await press(page.locator('#el-share-btn'));
    const sharing = page.getByRole('dialog', { name: 'Share expedition' });
    await press(sharing.getByRole('tab', { name: 'Collaborators' }));
    const row = sharing.locator('.el-member-row');
    await press(row.getByRole('button', { name: 'Remove collaborator partner@example.org' }));
    const question = page.getByRole('dialog', { name: 'Remove collaborator?' });
    await expect(question).toBeVisible();
    await row.evaluate(node => node.remove());
    await escape(question);
    await expect(question).toBeHidden();
    await expect(sharing).toBeVisible();
    await expect(sharing.getByRole('textbox', { name: 'Collaborator email' })).toBeFocused();
  });

  test('Books returns to the button on the bookshelf and in the book', async ({ page }) => {
    await openBookshelf(page);
    const dialog = page.locator('#book-dialog');
    await returnsTo(page.locator('#new-book'), { press, dialog, closes: [escape, cancel('Close dialog')] });
    await page.locator('#new-book').click();
    await page.locator('[data-template="blank"]').click();
    await expect(page.locator('#save-state')).toHaveText('Saved on this device');
    for (const id of ['#more-tools', '#shortcuts']) {
      await returnsTo(page.locator(id), { press, dialog, closes: [escape, cancel('Close dialog')] });
    }
  });

  test('the route of a learner returns to its button, and a chosen station starts at the main part of the page', async ({ page }) => {
    await page.route('**/api/elearning/public/local', route => route.fulfill({ json: { expedition: Model.createExpeditionPreset('showcase', 'Op weg met pijn') } }));
    await page.goto('/elearning/p/local?lang=nl');
    await page.locator('.xped-hero-cta-row button').click();
    const opener = page.getByRole('button', { name: 'Route', exact: true });
    const dialog = page.locator('#el-player-route-dialog');
    await returnsTo(opener, { press, dialog, closes: [escape, () => dialog.locator('form button').click()] });
    await press(opener);
    await dialog.getByRole('button', { name: /Jouw balans/ }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('main')).toBeFocused();
  });

  test('a study picture returns to its thumbnail', async ({ page }) => {
    await openStudyPicture(page);
    await returnsTo(page.getByRole('button', { name: /^Enlarge Picture/ }).first(), {
      press, dialog: page.getByRole('dialog', { name: 'Picture viewer' }), closes: [escape, cancel('Close picture')],
    });
  });

  test('the local Physio workspace returns to its search button and its document button', async ({ page }) => {
    await openPhysio(page);
    await returnsTo(page.getByRole('button', { name: 'Diep zoeken met Codex' }), {
      press, dialog: page.locator('#deep-dialog'), closes: [escape, dialog => dialog.locator('[value="cancel"]').click()],
    });
    await page.locator('#clinical-search-input').fill('scapula');
    await page.locator('#search-results [data-note-id="structure-scapula"]').first().click();
    await returnsTo(page.locator('#note-reader [data-media-id]').first(), {
      press, dialog: page.locator('#media-dialog'), closes: [escape, cancel('Sluiten')],
    });
  });

  test('a dialog that closes because its work is done leaves the focus where the page puts it', async ({ page }) => {
    const { writes } = await openEditor(page);
    await page.locator('.el-step-row').first().click();
    await press(page.getByRole('button', { name: 'Add block at end' }));
    const picker = page.locator('#el-block-picker-dialog');
    await picker.locator('[data-picker-key=richtext]').click();
    await picker.locator('#el-picker-insert').click();
    await expect(picker).toBeHidden();
    // The new block takes the focus, not the button that opened the picker.
    const added = page.locator('#el-canvas-card [data-block-id]').last();
    await expect.poll(() => added.evaluate(block => block.contains(document.activeElement))).toBe(true);
    await expect.poll(() => writes.length).toBeGreaterThan(0);
    await expect.poll(() => added.evaluate(block => block.contains(document.activeElement))).toBe(true);
  });

  test('a button that the page drew again while its dialog was open gets the focus back', async ({ page }) => {
    await openBook(page);
    await page.getByRole('button', { name: 'Page settings', exact: true }).click();
    const themes = page.locator('details').filter({ has: page.locator('summary', { hasText: 'Book palette & themes' }) });
    if (!(await themes.evaluate(details => details.open))) await themes.locator('summary').click();
    const choose = page.getByRole('button', { name: 'Choose a book theme' });
    // Opening Page settings redraws the inspector. Start the press after its layout settles.
    await page.evaluate(() => document.fonts.ready);
    await choose.evaluate(async button => {
      const panel = button.closest('details');
      await Promise.allSettled(panel.getAnimations({ subtree: true }).filter(animation =>
        animation.effect.getComputedTiming().iterations !== Infinity).map(animation => animation.finished));
    });
    const before = await choose.elementHandle();
    await press(choose);
    const dialog = page.locator('#book-dialog');
    await dialog.locator('[data-theme]').first().click();
    await dialog.getByRole('button', { name: /^Apply/ }).click();
    await expect(dialog).toBeHidden();
    expect(await before.evaluate(button => button.isConnected)).toBe(false);
    await expect(choose).toBeFocused();
  });

  for (const [state, courses, name] of [['hidden', [course], 'New expedition'], ['removed', [], 'Create expedition']]) {
    test('a button that is ' + state + ' while its dialog is open leaves the focus at the main part of the page', async ({ page }) => {
      await openLibrary(page, { courses });
      const opener = page.getByRole('button', { name, exact: true });
      await press(opener);
      const dialog = page.getByRole('dialog', { name: 'Create New Expedition' });
      await expect(dialog).toBeVisible();
      // Signing out in another tab closes the dialog and takes the buttons of an author away.
      await page.evaluate(() => window.switchAccount(null));
      await expect(dialog).toBeHidden();
      await expect(opener).toBeHidden();
      await expect(page.getByRole('main')).toBeFocused();
    });
  }
});

async function openStudyPicture(page) {
  const image = 'a'.repeat(64);
  const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aPRsAAAAASUVORK5CYII=', 'base64');
  await page.route(/^https:/, route => route.abort());
  // A card that is still opening moves the picture away under a held mouse button.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => {
    const user = { uid: 'owner', email: 'student@example.com', getIdToken: async () => 'test-token' };
    const auth = {
      currentUser: user, setPersistence: async () => {}, authStateReady: async () => {}, signOut: async () => {},
      onAuthStateChanged(callback) { setTimeout(() => callback(user), 0); return () => {}; },
    };
    window.firebase = { app: () => ({}), initializeApp: () => ({}), auth: Object.assign(() => auth, { Auth: { Persistence: { LOCAL: 'local' } } }) };
  });
  const pack = withContentRevision({
    study_pack_id: 'anatomy', title: 'Anatomy', mode: 'manual', pictures_enabled: true, notes_markdown: '', folder_id: '',
    flashcards: [{ front: 'Origin of the sartorius?', back: 'Anterior superior iliac spine', image_ids: [image] }], flashcards_count: 1,
    test_questions: [], test_questions_count: 0,
  });
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.includes('/images/')) return route.fulfill({ contentType: 'image/png', body: pixel });
    const answers = {
      '/api/study-packs': { study_packs: [pack], has_more: false }, '/api/study-packs/anatomy': pack,
      '/api/study-folders': { folders: [] }, '/api/study-plan/membership': { pack_ids: [] },
      '/api/auth/user': { uid: 'owner', email_verified: true, onboarding_completed: true, allowed: true },
    };
    return route.fulfill({ json: answers[path] || (path.includes('progress') ? { card_states: {}, daily_progress: {} } : {}) });
  });
  await page.goto('/study?pack_id=anatomy');
  await page.locator('#editor-tab-flashcards').click();
  await page.locator('#flashcard-editor-list .editor-card > summary').first().click();
  const thumbnail = page.locator('.study-picture-open').first();
  await thumbnail.scrollIntoViewIfNeeded();
  await expect(thumbnail.locator('img')).toHaveJSProperty('naturalWidth', 1);
}

async function openPhysio(page) {
  const url = new URL(process.env.PHYSIO_COMPANION_URL);
  url.searchParams.set('lp_language', 'nl');
  url.hash = 'owner_token=' + encodeURIComponent(process.env.PHYSIO_COMPANION_OWNER_TOKEN);
  await page.route('**/api/local/physio/notes/structure-scapula', async route => {
    const response = await route.fetch();
    const answer = await response.json();
    (answer.note || answer).embeds = [{ id: 'atlas-of-anatomy', title: 'Anatomie atlas', page: 1 }];
    await route.fulfill({ response, json: answer });
  });
  await page.route('**/api/local/physio/media/atlas-of-anatomy', route => route.fulfill({ contentType: 'text/html', body: '<p>Atlas</p>' }));
  await page.goto(url.href);
  await expect(page.locator('#clinical-connection')).toHaveClass(/is-online/);
}

test('choosing another file while the preview closes keeps the new import open', async ({ page }) => {
  await openLibrary(page);
  await page.route('**/api/elearning/import-preview', route => route.fulfill({
    json: { title: route.request().postDataJSON().title, stationCount: 1, stepCount: 1, enabledLanguages: ['nl'] },
  }));
  const file = title => ({ name: title + '.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ title })) });
  const input = page.locator('#el-import-json-input');
  const dialog = page.locator('#el-import-dialog');
  await input.setInputFiles(file('First workshop'));
  await expect(dialog).toContainText('First workshop');
  // Keep the first preview animating while the next file is chosen, even on a fast machine.
  await dialog.evaluate(element => element.animate([{ opacity: 1 }, { opacity: 0.9 }], 1000));
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await input.setInputFiles(file('Second workshop'));
  await expect(dialog).toContainText('Second workshop');
  await expect(dialog).not.toHaveAttribute('data-closing');
  await expect(dialog).toBeVisible();
  await expect(page.locator('#el-import-confirm')).toBeEnabled();
  // A native close event is queued. A new file selection can arrive before that event runs.
  await page.locator('#el-import-dialog').evaluate(dialog => {
    const input = document.getElementById('el-import-json-input');
    const files = new DataTransfer();
    files.items.add(new File([JSON.stringify({ title: 'Third workshop', defaultLanguage: 'nl',
      modules: [{ id: 'mod_a', title: { nl: 'Station' }, steps: [{ id: 'stp_a', title: { nl: 'Step' }, blocks: [] }] }] })], 'third.json', { type: 'application/json' }));
    const dismissed = new Promise(resolve => dialog.addEventListener('close', () => resolve(), { once: true }));
    dialog.close();
    input.files = files.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return dismissed;
  });
  await expect(page.locator('#el-import-dialog')).toContainText('Third workshop');
  await expect(page.locator('#el-import-confirm')).toBeEnabled();
});

test('once the deleted course disappears focus stays in the library', async ({ page }) => {
  await openLibrary(page);
  let deliver;
  const refresh = new Promise(resolve => { deliver = resolve; });
  await page.route('**/api/elearning/expeditions/one', route => route.fulfill({ json: { ok: true } }));
  await page.route('**/api/elearning/expeditions', async route => {
    await refresh;
    await route.fulfill({ json: { expeditions: [], canCreate: true } });
  });
  const menu = page.getByRole('button', { name: /^More actions/ });
  await menu.click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  await page.locator('#el-delete-confirm').click();
  await expect(page.locator('#el-delete-dialog')).toBeHidden();
  await expect(menu).toBeFocused();
  deliver();
  await expect(menu).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'New expedition' })).toBeFocused();
});

test('once a collaborator disappears focus stays inside the sharing dialog', async ({ page }) => {
  await openEditor(page);
  await page.locator('#el-share-btn').click();
  const sharing = page.locator('#el-share-dialog');
  await sharing.getByRole('tab', { name: 'Collaborators' }).click();
  const remove = sharing.getByRole('button', { name: 'Remove collaborator partner@example.org' });
  await remove.click();
  let deliver;
  const pending = new Promise(resolve => { deliver = resolve; });
  await page.route('**/api/elearning/expeditions/visual/sharing', async route => {
    await pending;
    await route.fulfill({ json: { members: [] } });
  });
  const dialog = page.getByRole('dialog', { name: 'Remove collaborator?' });
  await dialog.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(remove).toBeFocused();
  deliver();
  await expect(remove).toHaveCount(0);
  await expect(sharing.getByRole('textbox', { name: 'Collaborator email' })).toBeFocused();
});

test('inspector labels and feedback details fit at laptop widths', async ({ page }) => {
  await openEditor(page);
  await expect(page.locator('.el-feedback-settings-card')).toBeVisible();
  for (const width of [1180, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    await page.evaluate(() => document.fonts.ready);
    const clipped = await page.locator('.el-insp-tab, .el-feedback-settings-card, .el-feedback-settings-card > *').evaluateAll(nodes =>
      nodes.filter(node => node.getClientRects().length && node.scrollWidth > node.clientWidth + 1)
        .map(node => node.innerText.slice(0, 36)));
    expect(clipped, 'clipped at ' + width).toEqual([]);
  }
});
