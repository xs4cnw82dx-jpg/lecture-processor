const { test, expect, signIn } = require('./helpers/academy-service');
const Model = require('../static/js/elearning-model');

const AUTH = { Authorization: 'Bearer academy-preview-token' };
const TRANSLATOR = { uid: 'preview-translator', email: 'translator@example.test', token: 'academy-preview-translator' };
const OFFLINE = 'Geen verbinding. Controleer je internet en probeer het opnieuw.';

/* A course in Dutch and German. `prepare` changes the draft before it is stored. */
async function createCourse(request, origin, title, prepare) {
  const draft = Model.createExpeditionPreset('blank', title, 'nl', { academy: true });
  draft.enabledLanguages = ['nl', 'de'];
  draft.deliveryMode = 'hybrid';
  if (prepare) prepare(draft);
  const created = await request.post(origin + '/api/elearning/expeditions', { headers: AUTH, data: draft });
  expect(created.status()).toBe(201);
  return (await created.json()).expedition;
}

async function stored(request, origin, course) {
  return (await (await request.get(origin + '/api/elearning/expeditions/' + course.id, { headers: AUTH })).json()).expedition;
}

function editorUrl(origin, course, step = 0) {
  const station = course.modules[0];
  return origin + '/expedities/' + course.id + '/bewerken?module=' + station.id + '&step=' + station.steps[step].id;
}

async function openStep(page, origin, course, step = 0) {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(editorUrl(origin, course, step));
  await expect(page.locator('#el-canvas-card .xped-step-title[contenteditable]')).toBeVisible();
  await expect(page.locator('#el-save-state')).toHaveText('Opgeslagen');
  // The page holds the editing turn.
  await expect(page.locator('#el-exp-title')).toBeEnabled();
}

test('opening the preview on a phone still allows choosing a device after widening the window', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await createCourse(request, academyOrigin, 'Voorbeeld');
  const resize = width => page.setViewportSize({ width, height: 844 });
  await resize(390);
  await page.goto(editorUrl(academyOrigin, course));
  await page.locator('#ac-small-go').click();
  await page.getByRole('tab', { name: 'Voorbeeld' }).click();
  const devices = page.getByRole('radiogroup', { name: 'Scherm' });
  const laptop = devices.getByRole('radio', { name: 'Laptop' });
  const phone = devices.getByRole('radio', { name: 'Telefoon' });
  const step = page.frameLocator('.ac-phone-device iframe').locator('.xped-step-title');
  await expect(page.locator('#el-preview-container .xped-step-title')).toBeVisible();
  await expect(devices).toBeHidden();
  // Sample the start of the entrance too. An oversized first frame can leave a horizontal scrollbar.
  const sideways = await page.locator('#el-preview-container > .xped-card').evaluate(card => {
    const animations = card.getAnimations();
    for (const animation of animations) animation.currentTime = 0;
    const stage = card.closest('.el-stage');
    const overflow = Math.max(stage.scrollWidth - stage.clientWidth, card.getBoundingClientRect().right - innerWidth);
    for (const animation of animations) animation.finish();
    return overflow;
  });
  expect(sideways).toBeLessThanOrEqual(1);

  await resize(1280);
  await expect(phone).toBeVisible();
  // The header changes layout before the phone switch disappears.
  await resize(721);
  await expect.poll(() => page.evaluate(() => {
    const title = document.querySelector('.el-title-shown').getBoundingClientRect();
    const tabs = document.querySelector('.el-mode-tabs').getBoundingClientRect();
    return document.documentElement.scrollWidth <= innerWidth && (title.bottom <= tabs.top || title.right <= tabs.left);
  })).toBe(true);
  await resize(1280);
  await phone.click();
  await expect(step).toBeVisible();
  await resize(720);
  await expect(devices).toBeHidden();
  await expect(page.locator('.ac-phone-device iframe')).toHaveCount(0);
  await resize(721);
  await expect(laptop).toBeVisible();
  await expect(phone).toBeChecked();
  await expect(step).toBeVisible();

  await laptop.click();
  await expect(page.locator('#el-preview-container .xped-step-title')).toBeVisible();
  await resize(375);
  await expect(devices).toBeHidden();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  await resize(1280);
  await expect(laptop).toBeChecked();
});

test('an emptied course name comes back when the author leaves the field', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await createCourse(request, academyOrigin, 'Titeltest');
  await openStep(page, academyOrigin, course);
  const name = page.locator('#el-exp-title');
  await name.fill('');
  await page.keyboard.press('Tab');
  await expect(name).toHaveValue('Titeltest');
  await expect(page.getByText('Een expeditie heeft een naam nodig. De vorige naam staat er weer.')).toBeVisible();

  // A new name typed after emptying the field is kept as usual.
  await name.fill('');
  await name.pressSequentially('Pijn in teams');
  await page.keyboard.press('Tab');
  await expect(page.locator('#el-save-state')).toHaveText('Opgeslagen');
  expect((await stored(request, academyOrigin, course)).title).toBe('Pijn in teams');
});

/* The step has settled after it opened: the note below it says whether it fits the beamer. Typing starts after that,
   so nothing the page still finishes splits what is typed. */
async function settled(page) {
  await expect(page.locator('#el-readability-bar .el-beamer-fit')).toHaveText('Past op de beamer');
}

// One Cmd/Ctrl+Z takes back all that was typed; letter by letter would take a press per letter.
async function undoOnce(page, field, text) {
  await page.keyboard.press('ControlOrMeta+z');
  await expect(field).toHaveText(text);
}

async function editorOf(request, origin, course) {
  return (await (await request.get(origin + '/api/elearning/expeditions/' + course.id + '/revision', { headers: AUTH })).json()).editor;
}

test('leaving the editor for another page gives the editing turn back', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await createCourse(request, academyOrigin, 'Weg');
  await openStep(page, academyOrigin, course);
  expect(await editorOf(request, academyOrigin, course)).toBeTruthy();
  // The test's own handling of requests would cancel the one the page sends while it goes away: it stops here, and
  // the next page is a picture that loads nothing else.
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await page.goto(academyOrigin + '/static/images/xped/logo_nl.svg');
  await expect.poll(() => editorOf(request, academyOrigin, course)).toBeFalsy();
});

test('closing the editor gives the editing turn back, so the next tab opens the course without a question', async ({ academyPage: page, academyOrigin, request, browserName }) => {
  test.skip(browserName === 'webkit', 'Playwright\'s WebKit sends no request from a page it closes, not even a beacon.');
  const course = await createCourse(request, academyOrigin, 'Beurt');
  await openStep(page, academyOrigin, course);
  expect(await editorOf(request, academyOrigin, course)).toBeTruthy();
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await page.close({ runBeforeUnload: true });
  await expect.poll(() => editorOf(request, academyOrigin, course)).toBeFalsy();

  const next = await page.context().newPage();
  await signIn(next, academyOrigin);
  await openStep(next, academyOrigin, course);
  await expect(next.locator('#el-lease-banner')).toBeHidden();
  await expect(next.locator('#el-mode-edit')).not.toHaveAttribute('data-read-only', /.*/);
});

test('undo and redo after duplicating a step keep the keyboard on the step in the outline', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await createCourse(request, academyOrigin, 'Ongedaan', draft => {
    draft.modules[0].steps.push(Model.createStep('Tweede', 'Second'));
  });
  await openStep(page, academyOrigin, course, 1);
  const second = page.locator('.el-step-row').nth(1);
  const stepId = course.modules[0].steps[1].id;
  await second.focus();
  await page.keyboard.press('Shift+F10');
  await page.getByRole('menuitem', { name: 'Stap dupliceren' }).click();
  await expect(page.locator('.el-step-row')).toHaveCount(3);

  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.locator('.el-step-row')).toHaveCount(2);
  await expect(page.locator('.el-step-row[data-step-id="' + stepId + '"]')).toBeFocused();

  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect(page.locator('.el-step-row')).toHaveCount(3);
  await expect(page.locator(':focus')).toHaveClass(/el-step-row/);
});

test('Cmd/Ctrl+Z in a slide text takes back what was typed, not one letter', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await createCourse(request, academyOrigin, 'Typen');
  await openStep(page, academyOrigin, course);
  const title = page.locator('#el-canvas-card .xped-step-title');
  await settled(page);
  await title.click();
  await page.keyboard.press('End');
  await page.keyboard.type(' hallo wereld');
  await expect(title).toHaveText('Stap 1 hallo wereld');
  // The outline and the save state follow once the typing pauses.
  await expect(page.locator('.el-step-row').first()).toContainText('Stap 1 hallo wereld');
  await expect(page.locator('#el-save-state')).toHaveText('Opgeslagen');
  await undoOnce(page, title, 'Stap 1');
  await expect.poll(async () => (await stored(request, academyOrigin, course)).modules[0].steps[0].title.nl).toBe('Stap 1');
});

test('Cmd/Ctrl+Z in the name of a point on a picture takes back what was typed, and its button follows', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await createCourse(request, academyOrigin, 'Punten', draft => {
    draft.modules[0].steps[0].blocks = [Model.createBlock('hotspot')];
  });
  await openStep(page, academyOrigin, course);
  const name = page.locator('#el-canvas-card .xped-pin-title');
  const button = page.locator('#el-canvas-card .xped-pin-label').first();
  await expect(name).toHaveText('Punt 1');
  await settled(page);
  await name.click();
  await page.keyboard.press('End');
  await page.keyboard.type(' links');
  await expect(button).toHaveText('Punt 1 links');
  await undoOnce(page, name, 'Punt 1');
  await expect(button).toHaveText('Punt 1');
});

test('in the German view of Maken a Dutch text shows as untranslated, and leaving it as it is stores no German', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await createCourse(request, academyOrigin, 'Fallback', draft => {
    const mcq = Model.createBlock('mcq');
    mcq.data.question.nl = 'Welke kies je?';
    const text = Model.createBlock('richtext');
    text.data.body = { nl: 'Dit is **vet** en gewoon.', de: '' };
    draft.modules[0].steps[0].blocks = [mcq, text];
  });
  await openStep(page, academyOrigin, course);
  await page.locator('#el-edit-lang-host .el-dd-trigger').click();
  await page.getByRole('option', { name: /Deutsch/ }).click();
  await expect(page.locator('#el-canvas-crumb')).toContainText('· DE');

  const question = page.locator('#el-canvas-card h3.xped-question-text');
  const option = page.locator('#el-canvas-card .xped-option-label').first();
  const body = page.locator('#el-canvas-card .xped-richtext-editor');
  const tip = page.locator('#academy-control-tip');
  await expect(question).toHaveText('Welke kies je?');
  for (const text of [question, option, body]) await expect(text).toHaveClass(/el-untranslated/);
  const chosen = () => page.evaluate(() => String(getSelection()).trim());
  await option.focus();
  await expect(tip).toHaveText('Nog niet vertaald. Typ hier de vertaling.');
  await expect.poll(chosen).toBe('Optie 1');

  // Typing and taking it back leaves the German empty: it still counts as missing.
  await page.keyboard.press('ArrowRight');
  await page.keyboard.type('x');
  await expect(option).not.toHaveClass(/el-untranslated/);
  await expect(tip).toBeHidden();
  await page.keyboard.press('Backspace');
  await expect(option).toHaveClass(/el-untranslated/);
  await body.click();
  await expect.poll(chosen).toBe('Dit is vet en gewoon.');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.type('x');
  await page.keyboard.press('Backspace');
  await expect(body).toHaveClass(/el-untranslated/);

  // A click chooses the whole Dutch text, so the translation replaces it.
  await question.click();
  await expect.poll(chosen).toBe('Welke kies je?');
  await page.keyboard.type('Welche wählen Sie?');
  await expect(question).toHaveText('Welche wählen Sie?');
  await expect(question).not.toHaveClass(/el-untranslated/);
  await expect(page.locator('#el-save-state')).toHaveText('Opgeslagen');
  const [choice, text] = (await stored(request, academyOrigin, course)).modules[0].steps[0].blocks;
  expect(choice.data.options[0].label.de).toBe('');
  expect(text.data.body.de).toBe('');
  expect(choice.data.question.de).toBe('Welche wählen Sie?');
  expect(choice.data.question.nl).toBe('Welke kies je?');
});

test('Delen opened with the keyboard continues in the sharing panel; a click leaves the focus alone', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await createCourse(request, academyOrigin, 'Delen');
  await openStep(page, academyOrigin, course);
  await page.locator('#el-share-btn').focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/#delen$/);
  await expect(page.locator('#xc-delen h2').first()).toBeFocused();

  await openStep(page, academyOrigin, course);
  await page.locator('#el-share-btn').click();
  await expect(page).toHaveURL(/#delen$/);
  await expect(page.locator('#xc-delen')).toBeVisible();
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
});

test('a translator in the editor is not offered Presenteren', async ({ page, academyOrigin, request }) => {
  const course = await createCourse(request, academyOrigin, 'Vertaler');
  expect((await request.post(academyOrigin + '/api/elearning/expeditions/' + course.id + '/sharing', {
    headers: AUTH, data: { action: 'add_member', email: TRANSLATOR.email, role: 'translate', targetLanguage: 'de' },
  })).ok()).toBe(true);
  await signIn(page, academyOrigin, TRANSLATOR);
  await page.goto(academyOrigin + '/expedities/' + course.id + '/bewerken');
  await expect(page.getByRole('tab', { name: 'Vertalen' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#el-present-btn')).toBeHidden();
});

test('an editor that cannot open the course says why in Dutch and tries again', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await createCourse(request, academyOrigin, 'Laden');
  const api = url => url.pathname === '/api/elearning/expeditions/' + course.id;
  await page.route(api, route => route.abort('internetdisconnected'));
  await page.goto(editorUrl(academyOrigin, course));
  const problem = page.getByRole('alert');
  await expect(problem.locator('.ac-empty-title')).toHaveText(OFFLINE);
  await expect(problem.getByRole('link', { name: 'Naar expedities' })).toBeVisible();
  // The parts are read as words, not run together.
  expect(await problem.textContent()).toMatch(/ Opnieuw proberen Naar expedities$/);

  await page.unroute(api);
  await page.route(api, route => route.fulfill({ status: 500, contentType: 'text/html', body: '<html>Internal Server Error</html>' }));
  // With the keyboard, the next attempt keeps it at the button, or at the open editor.
  await problem.getByRole('button', { name: 'Opnieuw proberen' }).focus();
  await page.keyboard.press('Enter');
  await expect(problem.locator('.ac-empty-title')).toHaveText('De expeditie kon niet worden geopend. Probeer het opnieuw.');
  await expect(problem.getByRole('button', { name: 'Opnieuw proberen' })).toBeFocused();

  await page.unroute(api);
  await page.keyboard.press('Enter');
  await expect(page.locator('#el-canvas-card .xped-step-title[contenteditable]')).toBeVisible();
  await expect(page.locator('#el-save-state')).toHaveText('Opgeslagen');
  await expect(page.getByRole('tab', { name: 'Maken' })).toBeFocused();
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('a translation saved without a connection says so in Dutch', async ({ page, academyOrigin, request }) => {
  const course = await createCourse(request, academyOrigin, 'Offline');
  const grant = await (await request.post(academyOrigin + '/api/elearning/expeditions/' + course.id + '/sharing', {
    headers: AUTH, data: { action: 'create_grant', targetLanguage: 'de' },
  })).json();
  await signIn(page, academyOrigin);
  await page.goto(academyOrigin + grant.grant.urlPath);
  // The bar shows the Academy, with no way into the studio.
  await expect(page.locator('.el-grant-brand')).toBeVisible();
  await expect(page.locator('#el-back-link')).toBeHidden();
  await expect(page.locator('.el-topbar').getByRole('link')).toHaveCount(0);
  await page.route('**/api/elearning/expeditions/' + course.id + '/translations', route => route.abort('internetdisconnected'));
  await page.locator('[data-field-key="startPage.title"] textarea').fill('Ohne Verbindung');
  // Autosave surfaces the offline state without a manual save.
  await expect(page.getByRole('button', { name: 'Nu opslaan' })).toHaveCount(0);
  await expect(page.locator('#el-tr-autosave')).toHaveText('Niet-opgeslagen vertaling');
  await expect(page.getByText(OFFLINE).first()).toBeVisible();
  await expect(page.getByText('Failed to fetch')).toHaveCount(0);
});

test('a translator link that no longer works says what to do next', async ({ page, academyOrigin }) => {
  await signIn(page, academyOrigin);
  await page.goto(academyOrigin + '/vertalen/xped-grant-unknown-link-0000000000');
  const problem = page.getByRole('alert');
  await expect(problem.locator('.ac-empty-title')).toHaveText(/^Deze vertalerslink is ongeldig/);
  await expect(problem).toContainText('Vraag de auteur van de expeditie om een nieuwe vertalerslink.');
  await expect(problem.getByRole('button')).toHaveCount(0);
  // The studio is not the translator's: the bar shows the Academy without a way into it.
  await expect(page.locator('.el-grant-brand')).toBeVisible();
  await expect(page.locator('#el-back-link')).toBeHidden();
});

test('a translator view that cannot load tries again, in German without a status code', async ({ page, academyOrigin, request }) => {
  const course = await createCourse(request, academyOrigin, 'Übersetzen');
  const grant = await (await request.post(academyOrigin + '/api/elearning/expeditions/' + course.id + '/sharing', {
    headers: AUTH, data: { action: 'create_grant', targetLanguage: 'de' },
  })).json();
  await page.context().addCookies([{ name: 'xped-language', value: 'de', url: academyOrigin }]);
  await signIn(page, academyOrigin);
  const session = '**/api/elearning/grant-session';
  await page.route(session, route => route.fulfill({ status: 502, contentType: 'text/html', body: '<html><h1>502 Bad Gateway</h1></html>' }));
  await page.goto(academyOrigin + grant.grant.urlPath);
  const problem = page.getByRole('alert');
  await expect(problem.locator('.ac-empty-title')).toHaveText('Die Expedition konnte nicht geöffnet werden. Bitte versuchen Sie es erneut.');
  await expect(problem).not.toContainText('Request');
  await page.unroute(session);
  await problem.getByRole('button', { name: 'Erneut versuchen' }).click();
  await expect(page.getByRole('tab', { name: 'Übersetzen' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('alert')).toHaveCount(0);
});
