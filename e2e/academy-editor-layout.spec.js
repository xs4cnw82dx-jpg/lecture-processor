const { test, expect, signIn } = require('./helpers/academy-service');
const Model = require('../static/js/elearning-model');

const AUTH = { Authorization: 'Bearer academy-preview-token' };
const text = nl => ({ nl, de: '', en: '' });
const LONG = 'Waar denk jij aan als je pijn in je onderrug voelt tijdens het wandelen?';

async function makeCourse(request, origin, extra = {}) {
  const block = type => Model.createBlock(type);
  const course = {
    title: 'Een expeditie met een lange naam om de kop van het scherm te vullen', defaultLanguage: 'nl', enabledLanguages: ['nl'], deliveryMode: 'hybrid',
    modules: [{ id: 'mod_a', title: text('Station over pijn'), steps: [
      { id: 'stp_a', title: text(LONG), status: 'ready', blocks: [block('image_cards'), block('image_choice')] },
      { id: 'stp_b', title: text('Tweede stap'), blocks: [block('mcq'), block('video'), block('richtext')] },
      { id: 'stp_c', title: text('Lege stap'), blocks: [] },
      { id: 'stp_d', title: text('Woorden'), blocks: [block('wordcloud'), block('mcq')] },
    ] }],
    ...extra,
  };
  const response = await request.post(origin + '/api/elearning/expeditions', { headers: AUTH, data: course });
  expect(response.ok()).toBeTruthy();
  return (await response.json()).expedition;
}

const overlaps = (a, b) => a.x < b.x + b.width - 1 && b.x < a.x + a.width - 1 && a.y < b.y + b.height - 1 && b.y < a.y + a.height - 1;

for (const [name, width, height] of [['a phone', 390, 844], ['a laptop', 1280, 800]]) {
  test('picture blocks keep their cards apart and their upload tiles reachable on ' + name, async ({ academyPage: page, academyOrigin, request }) => {
    const course = await makeCourse(request, academyOrigin);
    await page.setViewportSize({ width, height });
    await page.goto(academyOrigin + '/expedities/' + course.id + '/bewerken?step=stp_a');
    if (width < 500) await page.locator('#ac-small-go').click();
    await expect(page.locator('#el-canvas-card .xped-picture-card')).toHaveCount(6);
    const boxes = await page.locator('#el-canvas-card .el-canvas-block-wrap').evaluateAll(wraps => wraps.map(wrap => ({
      cards: [...wrap.querySelectorAll('.xped-picture-card')].map(card => {
        const box = card.getBoundingClientRect();
        const tile = card.querySelector('.el-dropzone').getBoundingClientRect();
        return { card: { x: box.x, y: box.y, width: box.width, height: box.height }, tile: { x: tile.x, y: tile.y, width: tile.width, height: tile.height } };
      }),
      block: (({ x, y, width, height }) => ({ x, y, width, height }))(wrap.getBoundingClientRect()),
    })));
    const cards = boxes.flatMap(entry => entry.cards);
    for (const [index, one] of cards.entries()) {
      // Each upload tile stays inside its own card, and no card runs into another.
      expect(one.tile.y + one.tile.height).toBeLessThanOrEqual(one.card.y + one.card.height + 1);
      for (const other of cards.slice(index + 1)) expect(overlaps(one.card, other.card)).toBe(false);
    }
    expect(overlaps(boxes[0].block, boxes[1].block)).toBe(false);
    // The tile under the pointer is the tile of that card, so a click reaches it.
    const tile = page.locator('#el-canvas-card .xped-picture-card').nth(1).locator('.el-dropzone');
    await tile.scrollIntoViewIfNeeded();
    expect(await tile.evaluate(node => {
      const box = node.getBoundingClientRect();
      return node.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
    })).toBe(true);
    await expect(tile).toHaveAttribute('title', 'Voeg een beeld toe');
  });
}

test('the outline shows long names on two lines with their full name and status as a tip, and typing a name keeps the outline', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await makeCourse(request, academyOrigin);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(academyOrigin + '/expedities/' + course.id + '/bewerken');
  const row = page.locator('.el-step-row[data-step-id="stp_a"]');
  await expect(row).toHaveAttribute('title', '1. ' + LONG + '\nStatus: Klaar om te testen');
  await expect(row.locator('.el-status-dot')).toHaveAttribute('aria-label', 'Status: Klaar om te testen');
  await expect(page.locator('.el-step-line').first().locator('.el-dot-trigger')).toHaveAttribute('title', /^Kleur van deze stap: Zelfde als station\. /);
  const name = row.locator('.el-step-title');
  const lines = await name.evaluate(node => Math.round(node.getBoundingClientRect().height / parseFloat(getComputedStyle(node).lineHeight)));
  expect(lines).toBe(2);

  await row.click();
  await page.locator('#el-insp-step').click();
  const kept = await row.elementHandle();
  await page.locator('#el-inspector').getByRole('textbox', { name: 'Naam van het station (NL)' }).fill('Een nieuwe naam');
  await expect(page.locator('.el-module-title-btn').first()).toHaveText('Een nieuwe naam');
  await expect(page.locator('.el-module-title-btn').first()).toHaveAttribute('title', 'Een nieuwe naam');
  expect(await kept.evaluate(node => node.isConnected)).toBe(true);
  await expect(page.locator('[data-move-step="stp_a"][data-dir="down"]')).toHaveAttribute('aria-label', 'Stap ' + LONG + ' omlaag verplaatsen');
});

test('the settings say what to do without a block, keep course settings out, and undo speaks Dutch beside the settings', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await makeCourse(request, academyOrigin);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(academyOrigin + '/expedities/' + course.id + '/bewerken?step=stp_c');
  const inspector = page.locator('#el-inspector');
  await expect(inspector.locator('.ac-empty-title')).toHaveText('Deze stap heeft nog geen blokken');
  await inspector.getByRole('button', { name: 'Blok toevoegen' }).click();
  await expect(page.getByRole('dialog', { name: 'Blok toevoegen' })).toBeVisible();
  await page.keyboard.press('Escape');

  await page.locator('.el-step-row[data-step-id="stp_b"]').click();
  await page.locator('#el-canvas-card .el-block-delete').click();
  await expect(inspector.locator('.ac-empty-title')).toHaveText('Kies een blok');
  await page.locator('#el-insp-step').click();
  await expect(inspector.getByText('Antwoorden verzamelen')).toHaveCount(0);
  await expect(inspector.getByText('Deze stap', { exact: true })).toBeVisible();

  // Moving a step, then undoing it, says what was undone in Dutch; the message leaves the settings free.
  await page.locator('[data-move-step="stp_b"][data-dir="up"]').click();
  await page.locator('#el-undo-btn').click();
  const toast = page.locator('.ac-toast', { hasText: 'Ongedaan gemaakt: stap omhoog' });
  await expect(toast).toBeVisible();
  const [toastBox, panelBox] = [await toast.boundingBox(), await inspector.boundingBox()];
  expect(toastBox.x + toastBox.width).toBeLessThanOrEqual(panelBox.x);

  // Step settings: no switch for the whole course, notes in one place, one preview button.
  await page.getByRole('button', { name: 'Instellingen van deze stap' }).click();
  const dialog = page.getByRole('dialog', { name: 'Instellingen van deze stap' });
  await expect(dialog.getByRole('switch')).toHaveCount(0);
  await expect(dialog.getByRole('heading', { name: 'Status', exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Naar de spreeknotities' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('#el-presenter-notes')).toBeFocused();
  await expect(page.locator('#ac-step-preview')).toHaveCount(0);
});

test('the menu holds the results choice and puts cleaning up last; text styles and a wrong video link speak plainly', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await makeCourse(request, academyOrigin);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(academyOrigin + '/expedities/' + course.id + '/bewerken?step=stp_b');
  await page.getByRole('button', { name: 'Meer acties voor deze expeditie' }).click();
  const menu = page.locator('#el-more-menu-host [role="menu"]');
  const results = menu.getByRole('menuitemcheckbox', { name: 'Resultaten bij de stappen tonen' });
  await expect(results).toHaveAttribute('aria-checked', 'false');
  await expect(menu.locator('[role="menuitem"], [role="separator"], [role="menuitemcheckbox"]').last()).toHaveText('Ongebruikte media opruimen');
  await expect(menu.locator('[role="separator"]')).toHaveCount(1);
  await expect(menu.getByRole('menuitem', { name: 'Reservekopie downloaden' })).toBeVisible();
  await results.click();
  await page.getByRole('button', { name: 'Meer acties voor deze expeditie' }).click();
  await expect(results).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('Escape');

  // The text of a question offers Tekst, Kop and Kleine kop.
  await page.locator('#el-canvas-card .xped-question-text').first().click();
  await expect(page.locator('.el-field-style').getByRole('button')).toHaveText(['Tekst', 'Kop', 'Kleine kop', 'B', 'I', 'U']);

  // A link that is not a video is named under its field.
  const link = page.locator('.el-video-inline-row input');
  await link.fill('geen link');
  await link.press('Enter');
  const problem = page.locator('.el-video-inline-row + .ac-notice-inline');
  await expect(problem).toContainText('geen link naar een video op YouTube of Vimeo');
  await expect(link).toHaveAttribute('aria-invalid', 'true');
  await expect(link).toHaveAttribute('aria-describedby', await problem.getAttribute('id'));
  await expect(page.locator('.ac-toast', { hasText: 'Invalid URL' })).toHaveCount(0);
  await link.pressSequentially('x');
  await expect(problem).toHaveCount(0);
  await expect(link).not.toHaveAttribute('aria-invalid', 'true');
});

test('the top bar keeps one height, and saving again is one short button', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await makeCourse(request, academyOrigin);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(academyOrigin + '/expedities/' + course.id + '/bewerken?step=stp_b');
  await expect(page.locator('#el-exp-title')).toBeEnabled();
  // The step is drawn once the course has opened; a name typed before that would be drawn over.
  await expect(page.locator('#el-canvas-card .xped-step-title[contenteditable]')).toBeVisible();
  await page.route('**/api/elearning/expeditions/' + course.id, route => route.request().method() === 'PUT'
    ? route.fulfill({ status: 503, json: { error: 'Unavailable' } }) : route.continue());
  await page.locator('#el-exp-title').fill('Een andere naam');
  const retry = page.locator('#el-save-retry');
  await expect(retry).toBeVisible();
  await expect(retry).toHaveAttribute('aria-label', /^Opnieuw opslaan: \d+ wijziging/);
  const heights = await page.locator('.el-topbar').evaluate(bar => [...bar.querySelectorAll('#el-save-retry, #el-present-btn, #el-share-btn, #el-undo-btn, .el-mode-tabs, #el-edit-lang-host .el-dd-trigger')]
    .filter(node => node.getClientRects().length).map(node => Math.round(node.getBoundingClientRect().height)));
  expect(new Set(heights)).toEqual(new Set([36]));
});

test('a phone shows the name with an ellipsis, joins the laptop tip to the editing notice and shows the tip once', async ({ browser, academyOrigin, request }) => {
  const course = await makeCourse(request, academyOrigin);
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await signIn(context, academyOrigin);
  const laptop = await context.newPage();
  await laptop.setViewportSize({ width: 1280, height: 800 });
  await laptop.goto(academyOrigin + '/expedities/' + course.id + '/bewerken');
  await expect(laptop.locator('#el-exp-title')).toBeEnabled();

  const phone = await context.newPage();
  await phone.goto(academyOrigin + '/expedities/' + course.id + '/bewerken');
  const notice = phone.locator('#el-lease-banner');
  await expect(notice).toBeVisible();
  await expect(notice).toContainText('Laatst bewerkt op een ander apparaat of tabblad');
  await expect(notice).toContainText('Bewerken gaat het makkelijkst op een laptop.');
  await expect(phone.locator('#ac-small-screen')).toBeHidden();
  await expect(phone.locator('#el-title-shown')).toHaveText(course.title);
  expect(await phone.locator('#el-title-shown').evaluate(node => node.scrollWidth > node.clientWidth && getComputedStyle(node).textOverflow)).toBe('ellipsis');

  // The tip shows once per session: after a reload only the notice about the editing turn remains.
  await phone.reload();
  await expect(notice).toBeVisible();
  await expect(phone.locator('#el-lease-small')).toBeHidden();
  await expect(phone.locator('#ac-small-screen')).toBeHidden();
  await context.close();
});

test('a course that cannot be opened says so once, without the phone tip, with the way back', async ({ academyPage: page, academyOrigin }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(academyOrigin + '/expedities/exp_bestaatniet/bewerken');
  const empty = page.locator('.el-editor-unavailable');
  await expect(empty).toBeVisible();
  await expect(empty.getByRole('link', { name: 'Naar expedities' })).toHaveAttribute('href', /\/expedities$/);
  const message = await empty.locator('.ac-empty-title').textContent();
  await expect(page.getByText(message, { exact: true })).toHaveCount(1);
  await expect(page.locator('#ac-small-screen')).toBeHidden();
  await expect(page.locator('#el-save-state')).toBeHidden();
});

test('adding a word to a word cloud leaves the next question where it was', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await makeCourse(request, academyOrigin);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(academyOrigin + '/expedities/' + course.id + '/bewerken?step=stp_d');
  await expect(page.locator('#el-exp-title')).toBeEnabled();
  await page.getByRole('tab', { name: 'Voorbeeld', exact: true }).click();
  const input = page.locator('#el-preview-container .xped-input-actions input');
  await expect(input).toBeVisible();
  // The distance from the word cloud to the next question, measured within the page so scrolling does not count.
  const gap = () => page.locator('#el-preview-container .xped-blocks-stack').evaluate(stack => {
    const [cloud, next] = stack.children;
    return next.getBoundingClientRect().top - cloud.getBoundingClientRect().top;
  });
  const before = await gap();
  await input.fill('lastig');
  await input.press('Enter');
  await expect(page.locator('#el-preview-container .xped-word-chip')).toHaveCount(1);
  expect(Math.abs(await gap() - before)).toBeLessThanOrEqual(1);
});
