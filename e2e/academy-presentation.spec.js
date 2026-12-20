const { test, expect, signIn } = require('./helpers/academy-service');

test('interactive presentation mode syncs presenter stage, Spotlight balance scale, and mobile participant', async ({
  academyPage: presenterPage,
  academyOrigin,
  browser,
  request,
}) => {
  const auth = { Authorization: 'Bearer academy-preview-token' };

  // 1. Fetch the WIJ-teams starter course and create an expedition from it.
  const starterResp = await request.get(academyOrigin + '/api/academy/starters/wij-teams-live', { headers: auth });
  expect(starterResp.ok()).toBe(true);
  const { expedition: starter } = await starterResp.json();
  const created = await request.post(academyOrigin + '/api/elearning/expeditions', {
    headers: auth,
    data: starter,
  });
  expect(created.ok()).toBe(true);
  const { expedition } = await created.json();
  const steps = starter.modules.flatMap(module => module.steps);
  const balanceIndex = steps.findIndex(step => step.blocks.some(block => block.type === 'balance_scale')) + 1;
  expect(balanceIndex).toBeGreaterThan(1);

  // 2. Open Presenter Stage at desktop 16:9 viewport.
  await presenterPage.setViewportSize({ width: 1440, height: 900 });
  await presenterPage.goto(academyOrigin + '/expedities/' + expedition.id + '/presenteren');
  const bigCode = presenterPage.locator('.xp-qr-code-big');
  await expect(bigCode).toBeVisible();
  await expect(presenterPage.locator('.xp-qr-box svg')).toBeVisible();
  const code = (await bigCode.textContent()).replace(/\s+/g, '').trim();
  expect(code).toMatch(/^[A-Z2-9]{6}$/);

  // 3. Open Mobile Participant context on /doe-mee/<code>.
  const phoneCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const phonePage = await phoneCtx.newPage();
  try {
    await phonePage.goto(academyOrigin + '/doe-mee/' + code);
    // This course does not collect responses, so the phone says its answers are not kept.
    await expect(phonePage.locator('.xl-privacy-line')).toHaveText('Je antwoorden verschijnen zonder naam op het scherm. Na de sessie worden ze niet bewaard.');
    const welcomeText = await phonePage.locator('#xl-main').textContent();
    expect(welcomeText).toContain('Deelname is anoniem');
    await phonePage.getByRole('button', { name: 'Doe mee' }).click();
    await expect(phonePage.getByRole('heading', { name: 'Je bent verbonden!' })).toBeVisible();

    // 4. Presenter sees participant join and advances to Slide 1 (wordcloud).
    await expect(presenterPage.locator('#xp-participant-pill')).toContainText('1 deelnemer', { timeout: 6000 });
    await presenterPage.locator('#xp-btn-next').click();
    await expect(presenterPage.locator('#xp-slide-counter')).toHaveText('1 / ' + steps.length);

    // Participant automatically follows to Slide 1 and submits a word.
    const wordInput = phonePage.locator('.xl-word-form input[type="text"]');
    await expect(wordInput).toBeVisible({ timeout: 6000 });
    await wordInput.fill('Frustratie');
    await phonePage.locator('.xl-word-form button[type="submit"]').click();
    await expect(phonePage.locator('#xl-status-text')).toContainText('Verstuurd');

    // Presenter reveals live wordcloud on stage.
    await expect(presenterPage.locator('#xp-btn-results')).toContainText('1', { timeout: 6000 });
    await presenterPage.locator('#xp-btn-results').click();
    // The word stands on a card, in the spelling the participant used.
    await expect(presenterPage.locator('.xp-answer-card')).toContainText('Frustratie');

    // 5. Jump directly to the balance_scale slide via API so test stays fast, then activate Spotlight.
    const jump = await request.patch(academyOrigin + '/api/elearning/live-sessions/' + code, {
      headers: auth,
      data: { currentSlideIndex: balanceIndex },
    });
    expect(jump.ok()).toBe(true);
    await expect(presenterPage.locator('#xp-btn-spotlight')).toBeVisible({ timeout: 6000 });
    await presenterPage.locator('#xp-btn-spotlight').click();
    await expect(presenterPage.locator('.xp-balance-who')).toContainText('Deelnemer', { timeout: 6000 });
    await expect(phonePage.locator('.xl-spotlight-host-banner')).toBeVisible({ timeout: 6000 });

    // A score on the phone puts a ball on the scale, tips it and writes the name next to it.
    const factor = phonePage.locator('.xb-panel.is-active .xb-tile').first();
    await factor.click();
    await phonePage.locator('.xb-sheet.is-open .xb-score').nth(3).click();
    const scale = presenterPage.locator('.xp-balance-drawing svg');
    await expect(scale.locator('.is-load .xped-balance-ball')).toHaveCount(1, { timeout: 6000 });
    await expect(scale).toHaveAttribute('data-side', 'load');
    await expect(scale).toContainText(await factor.locator('.xb-tile-name').textContent());

    // 6. End session and verify ONLY the 2 equal-weight options on participant phone (no Open hele xPEDitie).
    // Ending asks first, and "Nog niet" leaves everyone in the session.
    await presenterPage.locator('#xp-btn-end').click();
    const confirmEnd = presenterPage.getByRole('dialog', { name: 'Sessie afronden?' });
    await confirmEnd.getByRole('button', { name: 'Nog niet' }).click();
    await expect(confirmEnd).toBeHidden();
    await expect(presenterPage.locator('#xp-slide-counter')).toHaveText(balanceIndex + ' / ' + steps.length);
    await presenterPage.locator('#xp-btn-end').click();
    await confirmEnd.getByRole('button', { name: 'Sessie afronden' }).click();
    await expect(presenterPage.getByRole('heading', { name: 'Bedankt voor het meedoen!' })).toBeVisible();
    await expect(presenterPage.locator('#xp-btn-end')).toBeHidden();
    // The beamer no longer names the last slide; the presenter goes on from the end card.
    for (const id of ['#xp-slide-counter', '#xp-btn-prev', '#xp-btn-next', '#xp-btn-notes']) await expect(presenterPage.locator(id)).toBeHidden();
    await expect(presenterPage.locator('#xp-station-pill')).toHaveText(starter.startPage.title.nl);
    await expect(presenterPage.getByRole('button', { name: 'Nieuwe sessie starten' })).toBeFocused();
    await expect(phonePage.getByRole('button', { name: 'Bewaar de afbeeldingen' })).toBeVisible({ timeout: 6000 });
    await phonePage.getByRole('button', { name: 'Meer opties' }).click();
    await expect(phonePage.getByRole('menuitem', { name: /Kopieer als tekst/ })).toBeVisible();
    await expect(phonePage.getByRole('link', { name: /Open hele xPEDitie/ })).toHaveCount(0);
  } finally {
    await phoneCtx.close();
  }
});

test('builder exposes presenter notes, Beamer 16:9 preview, and default trajectory folders', async ({
  academyPage: page,
  academyOrigin,
  request,
}) => {
  const auth = { Authorization: 'Bearer academy-preview-token' };

  // Default 2 trajectory folders seed once on /expedities.
  await page.goto(academyOrigin + '/expedities');
  await expect(page.locator('#academy-folder-filter option[value="track-wij-teams"]')).toHaveText('WIJ-teams Groningen (Live lezingen)', { timeout: 6000 });
  await expect(page.locator('#academy-folder-filter option[value="track-bedrijven-fysiek"]')).toHaveText('Bedrijven · Fysiek zwaar werk (E-learning)');

  // Create a Bedrijven hybrid course and inspect Builder Beamer preview + Presenter Notes.
  const starterResp = await request.get(academyOrigin + '/api/academy/starters/bedrijven-fysiek', { headers: auth });
  expect(starterResp.ok()).toBe(true);
  const { expedition: starter } = await starterResp.json();
  const created = await request.post(academyOrigin + '/api/elearning/expeditions', {
    headers: auth,
    data: starter,
  });
  expect(created.ok()).toBe(true);
  const { expedition } = await created.json();

  await page.goto(academyOrigin + '/expedities/' + expedition.id + '/bewerken');
  const firstStepBtn = page.locator('.el-step-row').first();
  await expect(firstStepBtn).toBeVisible({ timeout: 6000 });
  await firstStepBtn.click();
  const notesDrawer = page.locator('#el-presenter-notes-drawer');
  await expect(notesDrawer).toBeVisible({ timeout: 6000 });
  await notesDrawer.locator('summary').click();
  await expect(page.locator('#el-presenter-notes')).not.toHaveValue('');

  // The editor measures the step on the beamer and offers the layout choices.
  await expect(page.locator('.el-beamer-fit')).not.toBeEmpty();
  await page.getByRole('tab', { name: 'Station', exact: true }).click();
  const settings = page.locator('.el-beamer-settings');
  await settings.getByRole('button', { name: 'In het midden' }).click();
  await expect(settings.getByRole('button', { name: 'In het midden' })).toHaveAttribute('aria-pressed', 'true');

  // Switch to Preview mode and select Beamer (16:9) viewport, which this course for both has during the presentation.
  await page.getByRole('tab', { name: 'Voorbeeld' }).click();
  await page.getByRole('radio', { name: 'Tijdens de presentatie' }).click();
  const beamerBtn = page.locator('#el-pv-beamer');
  await expect(beamerBtn).toBeVisible();
  await beamerBtn.click();
  await expect(page.locator('#el-preview-container')).toHaveClass(/is-beamer/);
  await expect(page.locator('#el-preview-container .xp-slide')).toHaveAttribute('data-align', 'center');
});

test('an author splits a step that is too full for one beamer screen', async ({ academyPage: page, academyOrigin, request }) => {
  const auth = { Authorization: 'Bearer academy-preview-token' };
  const { expedition: starter } = await (await request.get(academyOrigin + '/api/academy/starters/wij-teams-live', { headers: auth })).json();
  const full = keyFigureSlide(starter);
  const total = starter.modules.flatMap(module => module.steps).length;
  const { expedition } = await (await request.post(academyOrigin + '/api/elearning/expeditions', { headers: auth, data: starter })).json();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(academyOrigin + '/expedities/' + expedition.id + '/bewerken');
  const steps = page.locator('.el-step-row');
  await steps.filter({ hasText: full.title }).click();
  await expect(page.locator('.el-beamer-fit')).toContainText('in 2 delen');
  await page.getByRole('button', { name: 'Stap splitsen' }).click();
  await expect(steps).toHaveCount(total + 1);
  await expect(page.locator('.el-beamer-fit')).toHaveText('Past op de beamer');
  await page.locator('#el-undo-btn').click();
  await expect(steps).toHaveCount(total);
});

test('phones see translated choices and browser shortcuts leave the live session alone', async ({
  academyPage: presenterPage,
  academyOrigin,
  browser,
  request,
}) => {
  const auth = { Authorization: 'Bearer academy-preview-token' };
  const starterResp = await request.get(academyOrigin + '/api/academy/starters/wij-teams-live', { headers: auth });
  const { expedition: starter } = await starterResp.json();
  const created = await request.post(academyOrigin + '/api/elearning/expeditions', { headers: auth, data: starter });
  const { expedition } = await created.json();

  await presenterPage.setViewportSize({ width: 1440, height: 900 });
  await presenterPage.goto(academyOrigin + '/expedities/' + expedition.id + '/presenteren');
  const bigCode = presenterPage.locator('.xp-qr-code-big');
  await expect(bigCode).toBeVisible();
  const code = (await bigCode.textContent()).replace(/\s+/g, '').trim();
  const resumed = await request.post(academyOrigin + '/api/elearning/expeditions/' + expedition.id + '/live-sessions', {
    headers: auth,
    data: {},
  });
  const { slides } = await resumed.json();
  const mythIndex = slides.findIndex(slide => slide.blocks.some(block => block.type === 'myth_fact')) + 1;
  expect(mythIndex).toBeGreaterThan(0);
  await request.patch(academyOrigin + '/api/elearning/live-sessions/' + code, {
    headers: auth,
    data: { currentSlideIndex: mythIndex },
  });
  const lock = presenterPage.locator('#xp-btn-lock');
  await expect(presenterPage.locator('#xp-slide-counter')).toHaveText(mythIndex + ' / ' + slides.length, { timeout: 6000 });
  await expect(lock).toBeVisible();

  // Shortcut letters only act without Ctrl, Cmd or Alt. Keys are handled in order, so after the plain
  // letter has acted, a change from the two shortcuts would have been sent before it.
  const locks = [];
  presenterPage.on('request', sent => {
    if (sent.method() === 'PATCH' && (sent.postData() || '').includes('votingLocked')) locks.push(sent.postData());
  });
  await presenterPage.keyboard.press('Control+l');
  await presenterPage.keyboard.press('Alt+l');
  await expect(lock).toHaveAttribute('aria-pressed', 'false');
  await presenterPage.keyboard.press('l');
  await expect(lock).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => locks.length).toBe(1);
  await presenterPage.keyboard.press('l');
  await expect(lock).toHaveAttribute('aria-pressed', 'false');

  const phoneCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const phonePage = await phoneCtx.newPage();
  try {
    await phonePage.goto(academyOrigin + '/doe-mee/' + code);
    await phonePage.getByRole('button', { name: 'Doe mee' }).click();
    await expect(phonePage.getByRole('radio', { name: 'Fabel', exact: true })).toBeVisible({ timeout: 6000 });
    await expect(phonePage.getByRole('radio', { name: 'Feit', exact: true })).toBeVisible();
    // The phone page does not download the course editor's block renderer.
    expect(await phonePage.evaluate(() => typeof window.XpedElearningBlocks)).toBe('undefined');
  } finally {
    await phoneCtx.close();
  }
});

// A key figure beside a drawing, with the same study in the source list: too full for one beamer screen.
function keyFigureSlide(starter) {
  const step = starter.modules.flatMap(module => module.steps).find(item => item.id === 'stp_6b');
  step.slideLayout = 'hero-split';
  step.blocks.unshift({ id: 'blk_key', type: 'stat_highlight', data: {
    value: '37%', percent: 37, tone: 'bio', headline: { nl: 'van de 20-jarigen zonder rugpijn heeft veranderingen op een scan' },
    sourceLabel: { nl: 'Brinjikji et al. (2015)' }, sourceUrl: 'https://doi.org/10.3174/ajnr.A4173' } });
  step.blocks.push({ id: 'blk_key_src', type: 'sources', data: { title: { nl: 'Bronnen' }, items: [
    { id: 'src_key', citation: { nl: 'Brinjikji W et al. (2015). AJNR, 36(4), 811-816.' }, url: 'https://doi.org/10.3174/ajnr.A4173' }] } });
  return { id: step.id, title: step.title.nl };
}

async function startSession(page, origin, request, starterId = 'wij-teams-live', change = () => {}) {
  const auth = { Authorization: 'Bearer academy-preview-token' };
  const { expedition: starter } = await (await request.get(origin + '/api/academy/starters/' + starterId, { headers: auth })).json();
  change(starter);
  const { expedition } = await (await request.post(origin + '/api/elearning/expeditions', { headers: auth, data: starter })).json();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(origin + '/expedities/' + expedition.id + '/presenteren');
  await expect(page.locator('.xp-qr-code-big')).toBeVisible();
  const code = (await page.locator('.xp-qr-code-big').textContent()).replace(/\s+/g, '').trim();
  const goTo = async index => {
    const moved = await request.patch(origin + '/api/elearning/live-sessions/' + code, { headers: auth, data: { currentSlideIndex: index } });
    expect(moved.ok()).toBe(true);
    await expect(page.locator('#xp-slide-counter')).toHaveText(new RegExp('^' + index + ' /'), { timeout: 8000 });
  };
  const { slides } = await (await request.get(origin + '/api/elearning/expeditions/' + expedition.id + '/live-sessions', { headers: auth })).json();
  const indexOf = test => slides.findIndex(slide => test(slide)) + 1;
  return { expedition, code, goTo, slides, slideOf: id => indexOf(slide => slide.stepId === id),
    slideWith: type => indexOf(slide => slide.blocks.some(block => block.type === type)) };
}

// Two frames later the page has drawn a change, and what its resize observers do with it is done.
function twoFrames(page) {
  return page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

test('the start screen centres the code and counts participants once', async ({ academyPage: page, academyOrigin, request }) => {
  await startSession(page, academyOrigin, request);
  await expect(page.locator('#xp-participant-pill')).toBeHidden();
  await expect(page.locator('.xp-lobby-count-text')).toBeVisible();
  await expect(page.locator('.xp-lobby-qr-card')).toContainText('Deelname is anoniem');
  // The picture takes the height that the texts leave: more than a third of the slide.
  expect(await page.locator('.xp-lobby-art img').evaluate(img => img.getBoundingClientRect().height / img.closest('.xp-canvas').getBoundingClientRect().height)).toBeGreaterThan(0.36);
  // The letters, without the gap that follows the last one, sit in the middle of the navy box.
  const centred = locator => locator.evaluate(node => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const text = range.getBoundingClientRect();
    const box = node.getBoundingClientRect();
    const gap = parseFloat(getComputedStyle(node).letterSpacing) || 0;
    return Math.abs((text.left - box.left) - (box.right - (text.right - gap)));
  });
  expect(await centred(page.locator('.xp-lobby .xp-qr-code-big'))).toBeLessThanOrEqual(1);
  await page.locator('#xp-btn-qr').click();
  const dialog = page.locator('#xp-qr-dialog');
  expect(await centred(dialog.locator('.xp-qr-code-big'))).toBeLessThanOrEqual(1);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(page.locator('#xp-btn-qr')).toBeFocused();
});

test('one click opens or closes the one source list of a slide in a single movement', async ({ academyPage: page, academyOrigin, request }) => {
  const { goTo, slideOf } = await startSession(page, academyOrigin, request, 'wij-teams-live', keyFigureSlide);
  await goTo(slideOf('stp_6b'));
  const box = page.locator('.xp-stage .xped-sources-box');
  // The key figure and the reference list name the same study; it is listed once.
  await expect(box).toHaveCount(1);
  await expect(box.locator('li')).toHaveCount(1);
  await expect(page.locator('.xp-stat-source')).toHaveCount(0);
  const heights = () => box.evaluate(async el => {
    el.querySelector('summary').click();
    const samples = [];
    const start = performance.now();
    while (performance.now() - start < 500) {
      await new Promise(requestAnimationFrame);
      samples.push(el.getBoundingClientRect().height);
    }
    return samples;
  });
  const opening = await heights();
  expect(opening.at(-1)).toBeGreaterThan(opening[0]);
  expect(opening.every((height, i) => i === 0 || height >= opening[i - 1] - 0.5)).toBe(true);
  const closing = await heights();
  expect(closing.at(-1)).toBeLessThan(closing[0]);
  expect(closing.every((height, i) => i === 0 || height <= closing[i - 1] + 0.5)).toBe(true);
  // The keyboard shortcut does the same.
  await page.locator('#xp-stage').focus();
  await page.keyboard.press('b');
  await expect(box).toHaveAttribute('open', '');
});

test('the logo leads back to the course, which offers the way back into the running session', async ({ academyPage: page, academyOrigin, request }) => {
  const { expedition, code, goTo, slideWith } = await startSession(page, academyOrigin, request);
  await goTo(slideWith('balance_scale'));
  await expect(page.locator('#xp-btn-spotlight')).toBeDisabled();
  await page.getByRole('link', { name: 'Terug naar expeditie' }).first().click();
  await expect(page).toHaveURL(new RegExp('/expedities/' + expedition.id + '$'));
  const resume = page.getByRole('link', { name: 'Ga verder met presenteren' });
  await expect(resume).toBeVisible();
  await resume.click();
  await expect(page.locator('#xp-join-code-mini')).toHaveText(code.slice(0, 3) + ' ' + code.slice(3));
});

const SCREENS = [[1024, 768], [1280, 720], [1280, 800], [1366, 768], [1512, 827], [1920, 1080], [2560, 1440]];

test('the next button and the answers stay where they are, also when the results appear', async ({ academyPage: page, academyOrigin, request }) => {
  const { goTo, slides } = await startSession(page, academyOrigin, request);
  await page.setViewportSize({ width: 1512, height: 827 });
  const place = locator => locator.evaluate(node => { const box = node.getBoundingClientRect(); return [Math.round(box.left), Math.round(box.top), Math.round(box.height)]; });
  const start = await place(page.locator('#xp-btn-next'));
  for (const type of ['myth_fact', 'mcq', 'balance_scale', 'scale', 'mini_plan']) {
    await goTo(slides.findIndex(slide => slide.blocks.some(block => block.type === type)) + 1);
    expect(await place(page.locator('#xp-btn-next')), type).toEqual(start);
    const rows = page.locator('.xp-bar-row');
    const before = await Promise.all((await rows.all()).map(place));
    await page.locator('#xp-btn-results').click();
    await expect(page.locator('#xp-btn-results')).toHaveAttribute('aria-pressed', 'true');
    const after = await Promise.all((await rows.all()).map(place));
    // Half a pixel may round differently.
    expect(after.flat().every((value, index) => Math.abs(value - before.flat()[index]) < 2), type + JSON.stringify([before, after])).toBe(true);
    await page.locator('#xp-btn-results').click();
  }
});

test('every slide fits every beamer, with and without results, and never scrolls', async ({ academyPage: page, academyOrigin, request }) => {
  test.setTimeout(240_000);
  const { goTo, code, slides } = await startSession(page, academyOrigin, request);
  const auth = { Authorization: 'Bearer academy-preview-token' };
  const total = slides.length;
  const fit = () => page.evaluate(() => {
    const stage = document.getElementById('xp-stage');
    const canvas = document.querySelector('.xp-canvas').getBoundingClientRect();
    const host = stage.getBoundingClientRect();
    const style = getComputedStyle(stage);
    const room = { width: stage.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight), height: stage.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom) };
    const slide = document.querySelector('.xp-slide');
    // A question card counts too: its answers may never run over the question or the line under them.
    const tooTall = [...document.querySelectorAll('.xp-slide-column, .xp-slide-content, .xp-lobby, .xp-poll-body')]
      .filter(node => node.scrollHeight > node.clientHeight + 2).map(node => node.className);
    return {
      scrolls: stage.scrollHeight > stage.clientHeight,
      outside: canvas.left < host.left - 1 || canvas.right > host.right + 1 || canvas.top < host.top - 1 || canvas.bottom > host.bottom + 1,
      // 16:9, and on a wider screen as wide as the screen, up to 1480 by 720.
      shape: Math.abs(canvas.width / canvas.height - Math.min(1480 / 720, Math.max(1280 / 720, room.width / room.height))) < 0.02,
      tooTall,
      parts: slide ? slide.partCount() : 1,
    };
  });
  for (let index = 1; index <= total; index++) {
    await goTo(index);
    for (const results of [false, true]) {
      await request.patch(academyOrigin + '/api/elearning/live-sessions/' + code, { headers: auth, data: { resultsVisible: results } });
      if (results && await page.locator('#xp-btn-results').isVisible()) await expect(page.locator('#xp-btn-results')).toHaveAttribute('aria-pressed', 'true', { timeout: 6000 });
      for (const [width, height] of SCREENS) {
        await page.setViewportSize({ width, height });
        await expect.poll(fit, { message: 'slide ' + index + ' at ' + width + '×' + height + (results ? ' with results' : '') })
          .toMatchObject({ scrolls: false, outside: false, shape: true, tooTall: [] });
      }
      if (!await page.locator('#xp-btn-results').isVisible()) break;
    }
  }
});

// What is wrong with the bar: more than one row, a button off the screen or two buttons over each other.
const dockProblems = page => page.evaluate(() => {
  const dock = document.getElementById('xp-dock');
  const boxes = [...dock.querySelectorAll('.xp-dock-btn')].map(button => ({ id: button.id, box: button.getBoundingClientRect() })).filter(entry => entry.box.width);
  const problems = dock.offsetHeight > 72 ? ['height ' + dock.offsetHeight] : [];
  boxes.forEach((entry, index) => {
    if (entry.box.left < 0 || entry.box.right > innerWidth) problems.push(entry.id + ' is off the screen');
    if (boxes.slice(index + 1).some(other => other.box.left < entry.box.right - 1 && other.box.right > entry.box.left + 1)) problems.push(entry.id + ' lies over another button');
  });
  return problems;
});

test('the bar of the balance, the fullest one, is one row on every laptop and beamer', async ({ academyPage: page, academyOrigin, request }) => {
  const { goTo, slides, code } = await startSession(page, academyOrigin, request);
  for (const phone of ['a', 'b']) await request.get(academyOrigin + '/api/elearning/public/live/' + code + '?sid=lrn_dock_phone_' + phone);
  await goTo(slides.findIndex(slide => slide.blocks.some(block => block.type === 'balance_scale')) + 1);
  await expect(page.locator('#xp-btn-spotlight')).toBeEnabled({ timeout: 6000 });
  await page.locator('#xp-btn-spotlight').click();
  await expect(page.locator('#xp-btn-another')).toBeVisible();
  for (const width of [1920, 1512, 1366, 1280, 1024]) {
    await page.setViewportSize({ width, height: Math.round(width * 0.57) });
    await expect.poll(() => dockProblems(page), { message: 'at ' + width }).toEqual([]);
    // A button without its label still has its name.
    for (const id of ['#xp-btn-prev', '#xp-btn-exit', '#xp-btn-end', '#xp-btn-lock']) await expect(page.locator(id)).toHaveAccessibleName(/./);
  }
  // The labels have different lengths. Their centres mirror each other in the two side columns.
  const positions = await page.locator('.xped-balance-figure').evaluate(svg => {
    const frame = svg.getBoundingClientRect();
    return ['Belasting', 'Belastbaarheid'].map(value => {
      const label = [...svg.querySelectorAll('text')].find(node => node.textContent === value);
      const rect = label.getBoundingClientRect();
      const middle = (rect.right + rect.left) / 2;
      const badge = label.closest('g').querySelector('rect').getBoundingClientRect();
      return { relative: (middle - frame.left) / frame.width, offset: Math.abs(middle - (badge.left + badge.right) / 2) };
    });
  });
  expect(positions[0].relative).toBeGreaterThan(0.1);
  expect(positions[0].relative).toBeLessThan(0.3);
  expect(positions[0].relative + positions[1].relative).toBeCloseTo(1, 2);
  for (const { offset } of positions) expect(offset).toBeLessThan(2);
});

test('showing results is instant, leaves the title where it was and keeps open sources open', async ({ academyPage: page, academyOrigin, request }) => {
  const { goTo, slideWith, slides, expedition } = await startSession(page, academyOrigin, request);
  const myth = slideWith('myth_fact');
  await goTo(myth);
  // The server answers only when the test says so: what the beamer shows before that, it shows by itself.
  let answer;
  const held = new Promise(resolve => { answer = resolve; });
  await page.route('**/live-sessions/**', async route => {
    await held;
    await route.continue().catch(() => {});
  });
  await page.locator('.xped-sources-summary').click();
  await expect(page.locator('.xped-sources-box')).toHaveAttribute('open', '');
  await page.evaluate(() => {
    window.drawn = [];
    new MutationObserver(list => list.forEach(change => change.addedNodes.forEach(node => {
      if (node.classList?.contains('xp-slide')) window.drawn.push(node.className);
    }))).observe(document.getElementById('xp-stage'), { childList: true, subtree: true });
  });
  const titleTop = () => page.locator('.xp-slide-title').evaluate(node => node.getBoundingClientRect().top);
  const before = await titleTop();
  await page.locator('#xp-btn-results').click();
  await expect(page.locator('.xp-live-chart-card')).toHaveClass(/has-results/);
  expect(await titleTop()).toBe(before);
  await page.locator('#xp-btn-lock').click();
  await expect(page.locator('.xp-poll-status')).toHaveText('De antwoorden zijn gesloten');
  await page.locator('#xp-btn-reveal').click();
  await expect(page.locator('.xp-live-explanation')).toBeVisible();
  expect(await titleTop()).toBe(before);
  // Now the server answers each click, the last one last.
  const lastClick = page.waitForResponse(response => response.request().method() === 'PATCH' && (response.request().postData() || '').includes('votingLocked'));
  answer();
  await lastClick;
  const auth = { Authorization: 'Bearer academy-preview-token' };
  await expect.poll(async () => {
    const { session } = await (await request.get(academyOrigin + '/api/elearning/expeditions/' + expedition.id + '/live-sessions', { headers: auth })).json();
    return [session.resultsVisible, session.revealCorrect, session.votingLocked];
  }).toEqual([true, true, true]);
  // Every click survived the slow connection, and the slide itself was never drawn again.
  for (const id of ['#xp-btn-results', '#xp-btn-reveal', '#xp-btn-lock']) await expect(page.locator(id)).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.xped-sources-box')).toHaveAttribute('open', '');
  expect(await page.evaluate(() => window.drawn)).toEqual([]);
  // At every width the bar is one row, with every button on the screen and none over another.
  for (const width of [1024, 1280, 1512, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(() => dockProblems(page), { message: 'at ' + width }).toEqual([]);
  }
  // Moving on quickly draws each slide once, in order, with one slide-in.
  await page.locator('#xp-btn-next').click();
  await expect(page.locator('.xp-slide-title')).toHaveText(slides[myth].title.nl);
  expect(await page.evaluate(() => window.drawn.length)).toBe(1);
});

test('the beamer, the presenter screen and the phones agree that the right answer closes the answers', async ({ academyPage: page, academyOrigin, request }) => {
  const text = nl => ({ nl, de: '', en: '' });
  const { goTo, slideWith, slideOf, code, expedition } = await startSession(page, academyOrigin, request, 'wij-teams-live', starter => {
    starter.modules[starter.modules.length - 1].steps.push({ id: 'stp_mixed', title: text('Fabel of feit, en waarom'), blocks: [
      { id: 'blk_mixed_mf', type: 'myth_fact', data: { statement: text('Rust is altijd beter dan bewegen.'), correctAnswer: 'myth' } },
      { id: 'blk_mixed_why', type: 'reflection', data: { prompt: text('Waarom denk je dat?') } },
    ] });
  });
  await goTo(slideWith('myth_fact'));
  const notes = await page.context().newPage();
  await signIn(notes, academyOrigin);
  await notes.goto(academyOrigin + '/expedities/' + expedition.id + '/presentator');
  const status = page.locator('.xp-poll-status');
  const lock = page.locator('#xp-btn-lock');
  const notesLock = notes.locator('#xpn-lock');
  const phone = async () => (await (await request.get(academyOrigin + '/api/elearning/public/live/' + code + '?sid=sess_agree_phone1')).json()).votingLocked;
  await expect(status).toHaveText('Deelnemers kunnen nu antwoorden op hun telefoon');
  await page.locator('#xp-btn-results').click();
  await page.locator('#xp-btn-reveal').click();
  await expect(page.locator('.xp-live-explanation')).toBeVisible();
  // With the results hidden again, the room has still seen the answer: every screen says the answers are closed.
  await page.locator('#xp-btn-results').click();
  await expect(status).toHaveText('De antwoorden zijn gesloten');
  for (const button of [lock, notesLock]) {
    await expect(button).toHaveAttribute('aria-pressed', 'true', { timeout: 8000 });
    await expect(button).toContainText('Open antwoorden');
  }
  // Both screens show the presenter's click at once; the phones follow once the server has it.
  await expect.poll(phone).toBe(true);
  // "Open antwoorden" opens them for real, and takes the right answer away.
  await lock.click();
  await expect(status).toHaveText('Deelnemers kunnen nu antwoorden op hun telefoon');
  for (const button of [lock, notesLock]) {
    await expect(button).toHaveAttribute('aria-pressed', 'false', { timeout: 8000 });
    await expect(button).toContainText('Sluit antwoorden');
  }
  await expect.poll(phone).toBe(false);

  // Next to a written answer the right answer closes only its own question: the button still closes the rest.
  await goTo(slideOf('stp_mixed'));
  await page.locator('#xp-btn-results').click();
  await page.locator('#xp-btn-reveal').click();
  await expect(page.locator('[data-block-id="blk_mixed_mf"] .xp-poll-status')).toHaveText('De antwoorden zijn gesloten');
  for (const button of [lock, notesLock]) {
    await expect(button).toHaveAttribute('aria-pressed', 'false', { timeout: 8000 });
    await expect(button).toContainText('Sluit antwoorden');
  }
  await lock.click();
  for (const button of [lock, notesLock]) await expect(button).toHaveAttribute('aria-pressed', 'true', { timeout: 8000 });
  const auth = { Authorization: 'Bearer academy-preview-token' };
  await expect.poll(async () => {
    const { session } = await (await request.get(academyOrigin + '/api/elearning/expeditions/' + expedition.id + '/live-sessions', { headers: auth })).json();
    return [session.revealCorrect, session.votingLocked];
  }).toEqual([true, true]);
  await notes.close();
});

test('a refused change goes back and can be tried again', async ({ academyPage: page, academyOrigin, request }) => {
  const { goTo, slideWith } = await startSession(page, academyOrigin, request);
  await goTo(slideWith('myth_fact'));
  let refuse = true;
  await page.route('**/api/elearning/live-sessions/*', route => {
    if (route.request().method() === 'PATCH' && refuse) return route.fulfill({ status: 502, contentType: 'text/html', body: '<html></html>' });
    return route.continue();
  });
  await page.locator('#xp-btn-results').click();
  await expect(page.locator('#xp-btn-results')).toHaveAttribute('aria-pressed', 'false');
  refuse = false;
  await page.getByRole('button', { name: 'Opnieuw', exact: true }).click();
  await expect(page.locator('#xp-btn-results')).toHaveAttribute('aria-pressed', 'true');
});

async function signInSwitchablePresenter(page, academyOrigin) {
  await page.route('**/*', route => new URL(route.request().url()).origin === academyOrigin ? route.continue() : route.abort());
  await page.addInitScript(() => {
    const owner = { uid: 'studio-owner', email: 'studio@example.test', emailVerified: true, getIdToken: async () => 'academy-preview-token' };
    const editor = { uid: 'preview-editor', email: 'editor@example.test', emailVerified: true, getIdToken: async () => 'academy-preview-editor' };
    const listeners = new Set();
    const auth = {
      currentUser: owner,
      onAuthStateChanged(fn) { listeners.add(fn); queueMicrotask(() => fn(this.currentUser)); return () => listeners.delete(fn); },
    };
    let app;
    window.firebase = {
      app() { if (!app) throw Error('Not initialized'); return app; },
      initializeApp(options) { app = { options }; return app; }, auth: () => auth,
    };
    window.switchMeetingEditor = () => { auth.currentUser = editor; listeners.forEach(fn => fn(editor)); };
  });
}

async function addMeetingEditor(request, api) {
  expect((await request.post(api + '/sharing', { headers: { Authorization: 'Bearer academy-preview-token' }, data: {
    action: 'add_member', email: 'editor@example.test', role: 'edit',
  } })).ok()).toBe(true);
}

for (const [status, savedEarly] of [[200, false], [403, false], [503, false], [503, true]]) {
  test('restart waits for the outgoing end with a ' + status + (savedEarly ? ' lost acknowledgement' : ' response'),
    async ({ academyPage: page, academyOrigin, request }) => {
      const { code, expedition } = await startSession(page, academyOrigin, request);
      const url = academyOrigin + '/api/elearning/live-sessions/' + code;
      const start = academyOrigin + '/api/elearning/expeditions/' + expedition.id + '/live-sessions';
      const auth = { Authorization: 'Bearer academy-preview-token' };
      const previous = async () => (await (await request.get(url + '/presenter-state', { headers: auth })).json()).session;
      let attempts = 0, starts = 0, release, received;
      const held = new Promise(resolve => { release = resolve; });
      const pendingEnd = new Promise(resolve => { received = resolve; });
      page.on('request', req => { if (req.method() === 'POST' && req.url() === start) starts++; });
      await page.route(url, async route => {
        if (route.request().postDataJSON()?.status !== 'ended' || ++attempts > 1) return route.continue();
        if (savedEarly) await route.fetch();
        received();
        await held;
        return status === 200 ? route.continue() : route.fulfill({ status, json: {} });
      });
      const restart = page.getByRole('button', { name: 'Nieuwe sessie starten' });
      const retry = page.getByRole('button', { name: 'Opnieuw', exact: true });
      const lobby = page.locator('.xp-lobby .xp-qr-code-big');
      try {
        await page.locator('#xp-btn-end').click();
        await page.locator('#xp-end-confirm').click();
        await pendingEnd;
        await restart.click();
        await expect(restart).toBeDisabled({ timeout: 1500 });
        expect((await previous()).status).toBe(savedEarly ? 'ended' : 'lobby');
        expect(starts).toBe(0);
      } finally { release(); }
      if (status === 403) {
        await expect(page.locator('#xp-presenter-signin')).toBeVisible();
        expect((await previous()).status).toBe('lobby');
        expect(starts).toBe(0);
        return;
      }
      if (status === 503) {
        if (!savedEarly) {
          await expect(lobby).toBeVisible();
          expect((await previous()).status).toBe('lobby');
          expect(starts).toBe(0);
          const [ended] = await Promise.all([
            page.waitForResponse(response => response.url() === url && response.request().postDataJSON()?.status === 'ended'),
            retry.click(),
          ]);
          expect(ended.ok()).toBe(true);
        }
        // The actual closing is confirmed either by the retry or by a poll after a lost reply.
        await expect(restart).toBeEnabled({ timeout: 6000 });
        await expect(retry).toHaveCount(0);
        await restart.click();
      }
      await expect(lobby).toBeVisible();
      expect((await lobby.innerText()).replace(/\s/g, '')).not.toBe(code);
      expect((await previous()).status).toBe('ended');
      expect(starts).toBe(1);
      expect(attempts).toBe(status === 503 && !savedEarly ? 2 : 1);
    });
}

for (const reply of [200, 403, 503]) {
  test('a previous presenter account receiving ' + reply + ' leaves the new editor in their own meeting', async ({ page, academyOrigin, request }) => {
    await signInSwitchablePresenter(page, academyOrigin);
    const { code, expedition } = await startSession(page, academyOrigin, request);
    await addMeetingEditor(request, academyOrigin + '/api/elearning/expeditions/' + expedition.id);
    const oldUrl = academyOrigin + '/api/elearning/live-sessions/' + code;
    let release, saving;
    const held = new Promise(resolve => { release = resolve; });
    const started = new Promise(resolve => { saving = resolve; });
    await page.route(oldUrl, async route => {
      const previous = reply === 200 ? await route.fetch() : null;
      saving();
      await held;
      return previous ? route.fulfill({ response: previous }) : route.fulfill({ status: reply, json: {} });
    });
    const oldReply = page.waitForResponse(response => response.url() === oldUrl && response.request().method() === 'PATCH');
    let newCode;
    try {
      await page.locator('#xp-btn-next').click();
      await started;
      await page.evaluate(() => window.switchMeetingEditor());
      const lobby = page.locator('.xp-lobby .xp-qr-code-big');
      await expect(lobby).toBeVisible();
      newCode = (await lobby.innerText()).replace(/\s/g, '');
      expect(newCode).not.toBe(code);
      const [currentSave] = await Promise.all([
        page.waitForResponse(response => response.url().endsWith('/' + newCode) && response.request().method() === 'PATCH'),
        page.locator('#xp-btn-next').click(),
      ]);
      expect(currentSave.ok()).toBe(true);
    } finally { release(); }
    await oldReply;
    await expect(page.locator('#xp-slide-counter')).toHaveText(/^1 \/ /);
    await expect(page.getByRole('button', { name: 'Opnieuw', exact: true })).toHaveCount(0);
    const state = await request.get(academyOrigin + '/api/elearning/live-sessions/' + newCode + '/presenter-state', {
      headers: { Authorization: 'Bearer academy-preview-editor' },
    });
    expect((await state.json()).session.currentSlideIndex).toBe(1);
  });
}

for (const reset of ['account switch', 'expired access']) {
  test('an open group dialog closes cleanly on ' + reset, async ({ page, academyOrigin, request }) => {
    await signInSwitchablePresenter(page, academyOrigin);
    const { code, expedition } = await startSession(page, academyOrigin, request);
    const api = academyOrigin + '/api/elearning/expeditions/' + expedition.id;
    await addMeetingEditor(request, api);
    const errors = [];
    page.on('pageerror', err => errors.push(err.message));
    await page.locator('#xp-group-select-button').click();
    await page.getByRole('option', { name: 'Nieuwe groep…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Nieuwe groep' });
    await dialog.getByLabel('Naam van de groep').fill('Nog niet opgeslagen');
    await dialog.evaluate(node => {
      window.groupDialogClosed = new Promise(resolve => node.addEventListener('close', resolve, { once: true }));
    });
    let unblock;
    const delayedStart = new Promise(resolve => { unblock = resolve; });
    try {
      if (reset === 'account switch') {
        await page.route(api + '/live-sessions', async route => { await delayedStart; return route.continue(); });
        await page.evaluate(() => window.switchMeetingEditor());
      } else {
        await page.route(academyOrigin + '/api/elearning/live-sessions/' + code + '/presenter-state', route => route.fulfill({ status: 403, json: {} }));
        await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      }
      await page.evaluate(async () => { await window.groupDialogClosed; });
      await expect(dialog).toBeHidden();
      expect(errors).toEqual([]);
    } finally { unblock(); }
    if (reset === 'expired access') {
      await expect(page.locator('#xp-presenter-signin')).toBeVisible();
      return;
    }
    const lobby = page.locator('.xp-lobby .xp-qr-code-big');
    await expect(lobby).toBeVisible();
    expect((await lobby.innerText()).replace(/\s/g, '')).not.toBe(code);
    await expect(page.locator('#xp-group-select')).toHaveValue('default');
    await page.locator('#xp-group-select-button').click();
    await page.getByRole('option', { name: 'Nieuwe groep…' }).click();
    await expect(dialog.getByLabel('Naam van de groep')).toHaveValue('');
  });
}

test('a late group confirmation cannot assign that group to the next meeting', async ({ academyPage: page, academyOrigin, request }) => {
  const { code, expedition } = await startSession(page, academyOrigin, request);
  const groups = academyOrigin + '/api/elearning/expeditions/' + expedition.id + '/groups';
  let release, stored;
  const delay = new Promise(resolve => { release = resolve; });
  const saved = new Promise(resolve => { stored = resolve; });
  await page.route(groups, async route => {
    const response = await route.fetch();
    stored(response.ok());
    await delay;
    return route.fulfill({ response });
  });
  const groupReply = page.waitForResponse(response => response.url() === groups && response.request().method() === 'POST');
  let nextCode;
  try {
    await page.locator('#xp-group-select-button').click();
    await page.getByRole('option', { name: 'Nieuwe groep…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Nieuwe groep' });
    await dialog.getByLabel('Naam van de groep').fill('Vorige bijeenkomst');
    await dialog.getByRole('button', { name: 'Toevoegen' }).click();
    expect(await saved).toBe(true);
    await page.keyboard.press('Escape');
    await page.locator('#xp-btn-end').click();
    const ended = page.waitForResponse(response => response.url().endsWith('/' + code) && response.request().postDataJSON()?.status === 'ended');
    await page.locator('#xp-end-confirm').click();
    expect((await ended).ok()).toBe(true);
    await page.getByRole('button', { name: 'Nieuwe sessie starten' }).click();
    const lobby = page.locator('.xp-lobby .xp-qr-code-big');
    await expect(lobby).toBeVisible();
    nextCode = (await lobby.innerText()).replace(/\s/g, '');
    expect(nextCode).not.toBe(code);
  } finally { release(); }
  await groupReply;
  // Wait for a later ordinary save before checking the meeting independently.
  const url = academyOrigin + '/api/elearning/live-sessions/' + nextCode;
  const [moved] = await Promise.all([
    page.waitForResponse(response => response.url() === url && response.request().postDataJSON()?.currentSlideIndex === 1),
    page.locator('#xp-btn-next').click(),
  ]);
  expect(moved.ok()).toBe(true);
  const state = await request.get(url + '/presenter-state', { headers: { Authorization: 'Bearer academy-preview-token' } });
  expect((await state.json()).session.cohort).toBe('default');
});

test('a queued meeting end reaches the previous room before its restart', async ({ academyPage: page, academyOrigin, request }) => {
  const { code, goTo, slideWith } = await startSession(page, academyOrigin, request);
  await goTo(slideWith('myth_fact'));
  const url = academyOrigin + '/api/elearning/live-sessions/' + code;
  let release, saving;
  const held = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { saving = resolve; });
  await page.route(url, async route => {
    if ('votingLocked' in route.request().postDataJSON()) {
      saving();
      await held;
    }
    return route.continue();
  });
  try {
    await page.locator('#xp-btn-lock').click();
    await started;
    await page.locator('#xp-btn-end').click();
    await page.locator('#xp-end-confirm').click();
    await page.getByRole('button', { name: 'Nieuwe sessie starten' }).click();
  } finally { release(); }
  const lobby = page.locator('.xp-lobby .xp-qr-code-big');
  await expect(lobby).toBeVisible({ timeout: 5000 });
  expect((await lobby.innerText()).replace(/\s/g, '')).not.toBe(code);
  const previous = await request.get(url + '/presenter-state', { headers: { Authorization: 'Bearer academy-preview-token' } });
  expect((await previous.json()).session.status).toBe('ended');
});

test('a later choice on the same setting cancels a delayed failure retry', async ({ academyPage: page, academyOrigin, request }) => {
  const { code, goTo, slideWith } = await startSession(page, academyOrigin, request);
  await goTo(slideWith('myth_fact'));
  const url = academyOrigin + '/api/elearning/live-sessions/' + code;
  let release, saving;
  const held = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { saving = resolve; });
  await page.route(url, async route => {
    if (!route.request().postDataJSON()?.resultsVisible) return route.continue();
    saving();
    await held;
    return route.fulfill({ status: 503, json: {} });
  });
  const results = page.locator('#xp-btn-results');
  try {
    await results.click();
    await started;
    await results.click();
    await expect(results).toHaveAttribute('aria-pressed', 'false');
  } finally { release(); }
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Opnieuw', exact: true })).toHaveCount(0, { timeout: 1500 });
  await expect(results).toHaveAttribute('aria-pressed', 'false');
});

test('a presenter retry expires when another slide is chosen', async ({ academyPage: page, academyOrigin, request }) => {
  const { code, goTo, slideWith } = await startSession(page, academyOrigin, request);
  await goTo(slideWith('scale'));
  const url = academyOrigin + '/api/elearning/live-sessions/' + code;
  let fail = true;
  await page.route(url, route => {
    if (fail && route.request().postDataJSON()?.resultsVisible) {
      fail = false;
      return route.fulfill({ status: 503, json: {} });
    }
    return route.continue();
  });
  await page.locator('#xp-btn-results').click();
  const retry = page.getByRole('button', { name: 'Opnieuw', exact: true });
  await expect(retry).toBeVisible();
  const moved = page.waitForResponse(response => response.url() === url && 'currentSlideIndex' in response.request().postDataJSON());
  await page.locator('#xp-btn-next').click();
  expect((await moved).ok()).toBe(true);
  await expect(retry).toHaveCount(0, { timeout: 1500 });
});

test('a lost moderation acknowledgement keeps the saved visibility without offering another toggle', async ({ academyPage: page, academyOrigin, request }) => {
  const { code, goTo, slideWith } = await startSession(page, academyOrigin, request);
  await goTo(slideWith('wordcloud'));
  await answerAs(request, academyOrigin, code, 'blk_1_1', [['lrn_lost_ack', ['Rust']]]);
  await page.locator('#xp-btn-results').click();
  const url = academyOrigin + '/api/elearning/live-sessions/' + code;
  const toggles = [];
  await page.route(url, async route => {
    const toggle = route.request().postDataJSON()?.toggleHideReflection;
    if (!toggle) return route.continue();
    toggles.push(toggle);
    const stored = await route.fetch();
    if (!stored.ok()) return route.fulfill({ response: stored });
    return route.fulfill({ status: 503, json: {} });
  });
  await page.getByRole('button', { name: 'Verberg', exact: true }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Opnieuw', exact: true })).toHaveCount(0, { timeout: 1200 });
  await expect(page.getByRole('button', { name: 'Toon weer' })).toBeVisible();
  expect(toggles).toHaveLength(1);
});

test('a slide that needs two screens shows its second half before the next slide', async ({ academyPage: page, academyOrigin, request }) => {
  const { goTo, slideOf, slides } = await startSession(page, academyOrigin, request, 'wij-teams-live', keyFigureSlide);
  const full = slideOf('stp_6b');
  await goTo(full);
  await expect(page.locator('.xp-slide-part')).toHaveText('Deel 1 van 2');
  await expect(page.locator('.xp-stat-card')).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('.xp-slide-part')).toHaveText('Deel 2 van 2');
  await expect(page.locator('#xp-slide-counter')).toHaveText(full + ' / ' + slides.length);
  await expect(page.locator('.xp-stat-card')).toBeHidden();
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#xp-slide-counter')).toHaveText((full + 1) + ' / ' + slides.length);
  // Going back arrives at the second half.
  await page.keyboard.press('ArrowLeft');
  await expect(page.locator('.xp-slide-part')).toHaveText('Deel 2 van 2');
});

test('headings on a slide are larger than its text and stand there once', async ({ academyPage: page, academyOrigin, request }) => {
  const { goTo, slideOf, slideWith } = await startSession(page, academyOrigin, request);
  await goTo(slideOf('stp_2'));
  const size = locator => locator.evaluate(node => { const style = getComputedStyle(node); return [parseFloat(style.fontSize), Number(style.fontWeight)]; });
  const [heading, weight] = await size(page.getByRole('heading', { name: 'Eerst even dit' }));
  const [text] = await size(page.locator('.xped-richtext-body p').first());
  const [title] = await size(page.locator('.xp-slide-title'));
  expect(title).toBeGreaterThan(heading);
  expect(heading).toBeGreaterThan(text);
  expect(weight).toBeGreaterThanOrEqual(600);
  // The caption is centred under the picture it belongs to.
  const middle = locator => locator.evaluate(node => { const box = node.getBoundingClientRect(); return box.left + box.width / 2; });
  expect(Math.abs(await middle(page.locator('.xp-slide figure img')) - await middle(page.locator('.xp-slide figcaption')))).toBeLessThanOrEqual(2);
  await goTo(slideWith('myth_fact'));
  await expect(page.locator('.xp-slide-title')).toHaveText('Fabel of feit');
  await expect(page.locator('.xp-live-question')).toHaveText('Meer pijn betekent altijd meer schade in je lichaam.');
  // The answer count stands at the same edge on a card without a question of its own.
  const right = () => page.locator('.xp-vote-pill').evaluate(node => Math.round(node.getBoundingClientRect().right));
  const withQuestion = await right();
  await goTo(1);
  await expect(page.locator('.xp-live-question')).toHaveCount(0);
  expect(Math.abs(await right() - withQuestion)).toBeLessThanOrEqual(1);
});

// Smaller letters on one screen make the slide fit there at once; the beamer's division counts all the same.
function smallerLetters() {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync('#xpn-now .xp-slide-column > * { zoom: .3 !important; }');
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
}

test('the presenter screen divides an over-full slide as the beamer does, in this browser and on a phone', async ({ academyPage: beamer, academyOrigin, browser, request }) => {
  const { goTo, slideOf, slides, expedition, code } = await startSession(beamer, academyOrigin, request, 'wij-teams-live', keyFigureSlide);
  const full = slideOf('stp_6b');
  const notes = await beamer.context().newPage();
  await signIn(notes, academyOrigin);
  await notes.setViewportSize({ width: 1440, height: 860 });
  await notes.goto(academyOrigin + '/expedities/' + expedition.id + '/presentator');
  await expect(notes.locator('#xpn-now .xp-lobby-title')).toBeVisible({ timeout: 8000 });
  await notes.evaluate(smallerLetters);
  await goTo(full);
  const beamerPart = beamer.locator('.xp-slide-part');
  const notesPart = notes.locator('#xpn-now .xp-slide-part');
  await expect(beamerPart).toHaveText('Deel 1 van 2');
  await expect(notesPart).toHaveText('Deel 1 van 2');
  await expect(notes.locator('#xpn-next-title')).toHaveText('Vervolg van deze dia');
  // The division is part of the session, for a presenter screen on another device.
  const auth = { Authorization: 'Bearer academy-preview-token' };
  const stored = async () => (await (await request.get(academyOrigin + '/api/elearning/live-sessions/' + code + '/presenter-state', { headers: auth })).json()).session.slideParts;
  await expect.poll(async () => (await stored())?.count).toBe(2);

  await notes.getByRole('button', { name: 'Volgende dia' }).click();
  await expect(beamerPart).toHaveText('Deel 2 van 2');
  await expect(notesPart).toHaveText('Deel 2 van 2');
  await expect(beamer.locator('#xp-slide-counter')).toHaveText(full + ' / ' + slides.length);

  const phone = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    await signIn(phone, academyOrigin);
    await phone.addInitScript(smallerLetters);
    const remote = await phone.newPage();
    await remote.goto(academyOrigin + '/expedities/' + expedition.id + '/presentator');
    await expect(remote.locator('#xpn-slide-number')).toHaveText('Dia ' + full + ' van ' + slides.length, { timeout: 8000 });
    await expect(remote.locator('#xpn-now .xp-slide-part')).toHaveText('Deel 2 van 2');
    await notes.getByRole('button', { name: 'Vorige dia' }).click();
    await expect(beamerPart).toHaveText('Deel 1 van 2');
    await expect(remote.locator('#xpn-now .xp-slide-part')).toHaveText('Deel 1 van 2', { timeout: 8000 });
    // Without a beamer in its own browser the phone steps through the server, part by part.
    await remote.getByRole('button', { name: 'Volgende dia' }).click();
    await expect(remote.locator('#xpn-now .xp-slide-part')).toHaveText('Deel 2 van 2');
    await expect(beamerPart).toHaveText('Deel 2 van 2', { timeout: 8000 });
    await remote.getByRole('button', { name: 'Volgende dia' }).click();
    await expect(beamer.locator('#xp-slide-counter')).toHaveText((full + 1) + ' / ' + slides.length, { timeout: 8000 });
  } finally { await phone.close(); }
});

test('a start that fails says so in words and can be tried again', async ({ academyPage: page, academyOrigin, request }) => {
  const auth = { Authorization: 'Bearer academy-preview-token' };
  const { expedition: starter } = await (await request.get(academyOrigin + '/api/academy/starters/wij-teams-live', { headers: auth })).json();
  const { expedition } = await (await request.post(academyOrigin + '/api/elearning/expeditions', { headers: auth, data: starter })).json();
  let broken = true;
  await page.route('**/live-sessions', route => broken && route.request().method() === 'POST'
    ? route.fulfill({ status: 502, contentType: 'text/html', body: '<html><body>Bad gateway</body></html>' }) : route.continue());
  await page.goto(academyOrigin + '/expedities/' + expedition.id + '/presenteren');
  const problem = page.getByRole('alert');
  await expect(problem).toContainText('De presentatie kon niet starten.');
  await expect(problem).not.toContainText('Unexpected token');
  broken = false;
  await problem.getByRole('button', { name: 'Opnieuw proberen' }).click();
  await expect(page.locator('.xp-qr-code-big')).toBeVisible();
});

test('with two beamers open, a click on the presenter screen is carried out once', async ({ academyPage: beamer, academyOrigin, request }) => {
  const { expedition, code } = await startSession(beamer, academyOrigin, request);
  const second = await beamer.context().newPage();
  await signIn(second, academyOrigin);
  await second.setViewportSize({ width: 1440, height: 900 });
  await second.goto(academyOrigin + '/expedities/' + expedition.id + '/presenteren');
  await expect(second.locator('#xp-join-code-mini')).toHaveText(code.slice(0, 3) + ' ' + code.slice(3), { timeout: 8000 });
  const moves = [];
  for (const page of [beamer, second]) {
    page.on('request', sent => { if (sent.method() === 'PATCH' && (sent.postData() || '').includes('currentSlideIndex')) moves.push(sent.postData()); });
  }
  const notes = await beamer.context().newPage();
  await signIn(notes, academyOrigin);
  await notes.goto(academyOrigin + '/expedities/' + expedition.id + '/presentator');
  await expect(notes.locator('#xpn-now .xp-lobby-title')).toBeVisible({ timeout: 8000 });
  await notes.getByRole('button', { name: 'Volgende dia' }).click();
  await expect(beamer.locator('#xp-slide-counter')).toHaveText(/^1 \//);
  await expect(second.locator('#xp-slide-counter')).toHaveText(/^1 \//, { timeout: 8000 });
  expect(moves).toHaveLength(1);
});

test('the presenter is asked to sign in again instead of the beamer going quiet', async ({ academyPage: page, academyOrigin, request }) => {
  await startSession(page, academyOrigin, request);
  await page.route('**/presenter-state', route => route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: 'Please sign in again to continue.' }) }));
  await expect(page.getByRole('alert')).toContainText('Log opnieuw in om verder te presenteren.', { timeout: 8000 });
  await expect(page.getByRole('link', { name: 'Inloggen' })).toBeVisible();
});

test('the beamer reads out a new slide, not every answer, and a hide button keeps its focus', async ({ academyPage: page, academyOrigin, request }) => {
  const { goTo, slides, code } = await startSession(page, academyOrigin, request, 'wij-teams-live', course => {
    course.modules[0].steps.unshift({ id: 'stp_open', title: { nl: 'Wat neem je mee?', de: '', en: '' },
      blocks: [{ id: 'blk_open', type: 'reflection', data: { prompt: { nl: 'Wat neem je mee?', de: '', en: '' } } }] });
  });
  await expect(page.locator('#xp-stage')).not.toHaveAttribute('aria-live');
  await goTo(1);
  await expect(page.locator('#xp-announce')).toHaveText('Dia 1 van ' + slides.length + ': Wat neem je mee?');
  const live = academyOrigin + '/api/elearning/public/live/' + code;
  const say = (sid, value) => request.post(live + '/answer', { data: { sessionId: sid, blockId: 'blk_open', value } });
  for (const sid of ['lrn_focus_01', 'lrn_focus_02']) await request.get(live + '?sid=' + sid);
  await say('lrn_focus_01', 'Rust nemen');
  await page.locator('#xp-btn-results').click();
  const hide = page.locator('.xp-answer-card').filter({ hasText: 'Rust nemen' }).getByRole('button', { name: 'Verberg', exact: true });
  await expect(hide).toBeVisible({ timeout: 8000 });
  await hide.focus();
  await say('lrn_focus_02', 'Bewegen');
  await expect(page.locator('.xp-answer-card')).toHaveCount(2, { timeout: 8000 });
  await expect(hide).toBeFocused();
  await expect(page.locator('#xp-announce')).toHaveText('Dia 1 van ' + slides.length + ': Wat neem je mee?');
});

// Answers of phones that joined through the public live API.
async function answerAs(request, origin, code, blockId, answers) {
  const live = origin + '/api/elearning/public/live/' + code;
  for (const [sid, value] of answers) {
    await request.get(live + '?sid=' + sid);
    const sent = await request.post(live + '/answer', { data: { sessionId: sid, blockId, value } });
    expect(sent.ok()).toBe(true);
  }
}

test('own mini-plan steps are cards beside the chosen steps, a page at a time, and a hidden card stays hidden after a reload', async ({ academyPage: page, academyOrigin, request }) => {
  const { goTo, slideWith, code } = await startSession(page, academyOrigin, request);
  await goTo(slideWith('mini_plan'));
  // The text size without own steps, on each screen: a screen of another shape gives the slide another width.
  const sizes = [[1280, 720], [1920, 1080], [1440, 900]];
  const before = {};
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width, height });
    await twoFrames(page);
    before[width] = await page.locator('.xp-slide-content').getAttribute('data-zoom');
  }
  const steps = ['Elke avond stretchen', 'Vaker de trap nemen'].concat(Array.from({ length: 18 }, (_, i) => 'Mijn eigen stap nummer ' + (i + 1) + ' voor deze week'));
  await answerAs(request, academyOrigin, code, 'blk_15_1', steps.map((text, i) => ['lrn_goal_' + String(i).padStart(2, '0'), { ids: ['sug_wandelen'], custom: [text] }]));
  await page.locator('#xp-btn-results').click();
  const cards = page.locator('.xp-answer-card');
  await expect(cards).toHaveCount(steps.length, { timeout: 8000 });
  await expect(page.getByRole('heading', { name: 'Wat anderen in hun mini-plan hebben geschreven' })).toBeVisible();
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width, height });
    // The own steps stand beside the suggestions, which keep at least the text size they had without own steps.
    await expect.poll(async () => Number(await page.locator('.xp-slide-content').getAttribute('data-zoom')), { message: width + ' px' }).toBeGreaterThanOrEqual(Number(before[width]));
    const layout = await page.evaluate(() => {
      const bars = document.querySelector('.xp-plan-poll .xp-bars').getBoundingClientRect();
      const wall = document.querySelector('.xp-card-wall').getBoundingClientRect();
      const shown = [...document.querySelectorAll('.xp-answer-card')].filter(card => !card.hidden).map(card => card.getBoundingClientRect());
      return { beside: wall.left >= bars.right, cut: shown.filter(card => card.bottom > wall.bottom + 0.5).length, shown: shown.length,
        overflow: [...document.querySelectorAll('.xp-slide-column, .xp-live-chart-card, .xp-poll-body')].some(node => node.scrollHeight > node.clientHeight + 2) };
    });
    expect(layout, width + ' px').toMatchObject({ beside: true, cut: 0, overflow: false });
    expect(layout.shown).toBeGreaterThan(2);
    expect(await page.evaluate(() => document.querySelector('.xp-slide').partCount())).toBe(1);
  }

  const card = cards.filter({ hasText: 'Vaker de trap nemen' });
  await card.getByRole('button', { name: 'Verberg', exact: true }).click();
  // A hidden step is not on the page at all, only a neutral line in its place.
  await expect(cards.nth(1)).toHaveClass(/is-hidden/, { timeout: 8000 });
  await expect(cards.nth(1).locator('p')).toHaveText('Verborgen antwoord');
  await expect(cards.nth(1).getByRole('button', { name: 'Toon weer' })).toBeFocused();
  expect(await page.locator('#xp-stage').textContent()).not.toContain('Vaker de trap nemen');
  await page.reload();
  const again = page.locator('.xp-answer-card');
  await expect(again.nth(1)).toHaveClass(/is-hidden/, { timeout: 8000 });
  expect(await page.locator('#xp-stage').textContent()).not.toContain('Vaker de trap nemen');
  await expect(again.filter({ hasText: 'Elke avond stretchen' })).not.toHaveClass(/is-hidden/);
  await again.nth(1).getByRole('button', { name: 'Toon weer' }).click();
  await expect(again.filter({ hasText: 'Vaker de trap nemen' })).not.toHaveClass(/is-hidden/, { timeout: 8000 });
});

test('written answers stand right under their question, from the left, without empty room around them', async ({ academyPage: page, academyOrigin, request }) => {
  const { goTo, code } = await startSession(page, academyOrigin, request, 'wij-teams-live', course => {
    course.modules[0].steps.unshift({ id: 'stp_open', title: { nl: 'Terugblik', de: '', en: '' },
      blocks: [{ id: 'blk_open', type: 'reflection', data: { prompt: { nl: 'Wat neem je mee?', de: '', en: '' } } }] });
  });
  await goTo(1);
  await page.locator('#xp-btn-results').click();
  for (const count of [1, 4]) {
    await answerAs(request, academyOrigin, code, 'blk_open', Array.from({ length: count }, (_, i) => ['lrn_gap_' + i, 'Wat ik meeneem, nummer ' + (i + 1)]));
    await expect(page.locator('.xp-answer-card')).toHaveCount(count, { timeout: 8000 });
    const layout = await page.evaluate(() => {
      const box = node => node.getBoundingClientRect();
      const scale = box(document.querySelector('.xp-canvas')).height / 720;
      const card = box(document.querySelector('.xp-live-chart-card'));
      const head = box(document.querySelector('.xp-live-chart-head'));
      const wall = box(document.querySelector('.xp-card-wall'));
      const answers = [...document.querySelectorAll('.xp-answer-card')].map(box);
      const content = box(document.querySelector('.xp-slide-content'));
      return {
        // In canvas pixels.
        aboveCard: (card.top - content.top) / scale,
        belowHead: (answers[0].top - head.bottom) / scale,
        belowCards: (card.bottom - Math.max(...answers.map(answer => answer.bottom))) / scale,
        // Every row starts at the left edge, also a row that is not full.
        left: Math.max(...answers.filter((_, index) => index % 3 === 0).map(answer => Math.abs(answer.left - wall.left))) / scale,
        perRow: answers.filter(answer => Math.abs(answer.top - answers[0].top) < 1).length,
      };
    });
    expect(layout.aboveCard, count + ' cards').toBeLessThanOrEqual(1);
    expect(layout.belowHead, count + ' cards').toBeLessThanOrEqual(24);
    expect(layout.belowCards, count + ' cards').toBeLessThanOrEqual(40);
    expect(layout.left, count + ' cards').toBeLessThanOrEqual(1);
    expect(layout.perRow, count + ' cards').toBe(Math.min(count, 3));
  }
});

test('"Vraag groot" gives the question and its answers most of the slide, with the other text small above it', async ({ academyPage: page, academyOrigin, request }) => {
  const text = nl => ({ nl, de: '', en: '' });
  const step = (id, layout) => ({ id, title: text('Even checken'), ...(layout ? { slideLayout: layout } : {}), blocks: [
    { id: id + '_text', type: 'richtext', data: { body: text('Stress maakt het alarm gevoeliger. Daardoor kan dezelfde beweging op een drukke dag meer pijn doen.') } },
    { id: id + '_poll', type: 'mcq', data: { question: text('Herken je dat bij jezelf?'), graded: false,
      options: ['Ja, vaak', 'Soms', 'Nee'].map((label, i) => ({ id: id + '_o' + i, label: text(label), isCorrect: false })) } }] });
  const { goTo, slideOf } = await startSession(page, academyOrigin, request, 'wij-teams-live', course => {
    course.modules[0].steps.unshift(step('stp_stacked'), step('stp_focus', 'poll-focus'));
  });
  const measure = () => page.evaluate(() => {
    const slide = document.querySelector('.xp-slide').getBoundingClientRect();
    const card = document.querySelector('.xp-live-chart-card').getBoundingClientRect();
    const size = selector => parseFloat(getComputedStyle(document.querySelector(selector)).fontSize);
    return {
      share: card.height / slide.height,
      question: size('.xp-live-question'),
      option: size('.xp-bar-label'),
      text: size('.xped-block-richtext p, .xped-block-richtext .xped-richtext-body'),
      textAbove: document.querySelector('.xped-block-richtext').getBoundingClientRect().bottom <= card.top,
      parts: document.querySelector('.xp-slide').partCount(),
    };
  });
  await goTo(slideOf('stp_stacked'));
  const stacked = await measure();
  await goTo(slideOf('stp_focus'));
  await expect(page.locator('.xp-slide')).toHaveAttribute('data-arrange', 'focus');
  const focus = await measure();
  expect(focus.parts).toBe(1);
  expect(focus.share).toBeGreaterThan(0.7);
  expect(focus.share).toBeGreaterThan(stacked.share + 0.05);
  expect(focus.question).toBeGreaterThan(stacked.question * 1.3);
  expect(focus.option).toBeGreaterThan(stacked.option);
  expect(focus.text).toBeLessThan(stacked.text);
  expect(focus.textAbove).toBe(true);
});

test('with "Vraag groot" a long question stands whole above the written cards', async ({ academyPage: page, academyOrigin, request }) => {
  const text = nl => ({ nl, de: '', en: '' });
  const question = 'Welke gedachte over jouw rug of lichaam neem je mee naar je volgende werkdag, ook als het druk wordt?';
  const { goTo, slideOf, code } = await startSession(page, academyOrigin, request, 'wij-teams-live', course => {
    course.modules[0].steps.unshift(
      { id: 'stp_long_open', title: text('Korte reflectie'), slideLayout: 'poll-focus',
        blocks: [{ id: 'blk_long_open', type: 'reflection', data: { prompt: text(question) } }] },
      { id: 'stp_long_plan', title: text('Jouw stap'), slideLayout: 'poll-focus',
        blocks: [{ id: 'blk_long_plan', type: 'mini_plan', data: { title: text(question), maxSelect: 3, allowCustom: true,
          suggestions: ['Elke dag even wandelen', 'Op tijd naar bed', 'Een collega om hulp vragen', 'Korte pauzes nemen'].map((label, i) => ({ id: 'sug_long_' + i, label: text(label) })) } }] });
  });
  const people = Array.from({ length: 12 }, (_, i) => 'lrn_long_' + String(i).padStart(2, '0'));
  const answers = {
    stp_long_open: ['blk_long_open', i => 'Wat ik meeneem naar mijn werk, gedachte nummer ' + (i + 1) + '.'],
    stp_long_plan: ['blk_long_plan', i => ({ ids: ['sug_long_' + (i % 4)], custom: ['Mijn eigen stap nummer ' + (i + 1)] })],
  };
  const covered = () => page.evaluate(() => {
    const heading = document.querySelector('.xp-live-question');
    const wall = document.querySelector('.xp-card-wall');
    const range = document.createRange();
    range.selectNodeContents(heading);
    // Points along every line of the question, low enough to meet the descenders.
    const points = [...range.getClientRects()].flatMap(line => [0.1, 0.5, 0.9].map(x => [line.left + line.width * x, line.top + line.height * 0.85]));
    return {
      lines: points.length / 3,
      gap: Math.round(wall.getBoundingClientRect().top - heading.getBoundingClientRect().bottom),
      hidden: points.map(([x, y]) => document.elementFromPoint(x, y)).filter(node => !heading.contains(node)).map(node => node?.className),
    };
  });
  for (const stepId of ['stp_long_open', 'stp_long_plan']) {
    await goTo(slideOf(stepId));
    const [blockId, value] = answers[stepId];
    await answerAs(request, academyOrigin, code, blockId, people.map((sid, i) => [sid, value(i)]));
    await request.patch(academyOrigin + '/api/elearning/live-sessions/' + code, { headers: { Authorization: 'Bearer academy-preview-token' }, data: { resultsVisible: true } });
    await expect(page.locator('.xp-answer-card')).toHaveCount(12, { timeout: 8000 });
    for (const [width, height] of [[1280, 720], [1920, 1080]]) {
      await page.setViewportSize({ width, height });
      await expect(page.locator('.xp-slide')).toHaveAttribute('data-arrange', 'focus');
      await expect.poll(covered, { message: stepId + ' at ' + width }).toMatchObject({ hidden: [] });
      const result = await covered();
      expect(result.lines, stepId + ' at ' + width).toBeGreaterThanOrEqual(2);
      expect(result.gap, stepId + ' at ' + width).toBeGreaterThanOrEqual(0);
    }
  }
});

test('word answers are cards: the same answer once with a count, the most frequent first, each with its own steady outline', async ({ academyPage: page, academyOrigin, request }) => {
  const { goTo, slideWith, code } = await startSession(page, academyOrigin, request);
  await goTo(slideWith('wordcloud'));
  await answerAs(request, academyOrigin, code, 'blk_1_1', [['lrn_word_01', ['Rust']], ['lrn_word_02', ['rust', 'Pijn']], ['lrn_word_03', ['stress', 'RUST ']]]);
  await page.locator('#xp-btn-results').click();
  const cards = page.locator('.xp-answer-card');
  await expect(cards).toHaveCount(3, { timeout: 8000 });
  // Three people said rest: one card, first, with the spelling of the first person and how many said it.
  await expect(cards.first().locator('p')).toHaveText('Rust');
  await expect(cards.first()).toContainText('3 keer');
  await expect(cards.nth(1)).not.toContainText('keer');
  for (const card of await cards.all()) await expect(card.getByRole('button', { name: 'Verberg', exact: true })).toBeVisible();

  // Each card has a clear outline in a colour of the logo, the same in every poll and after a reload.
  const outlines = () => cards.evaluateAll(nodes => Object.fromEntries(nodes.map(node => {
    const style = getComputedStyle(node);
    return [node.querySelector('p').textContent, [style.borderTopColor, parseFloat(style.borderTopWidth)]];
  })));
  const first = await outlines();
  const logo = ['rgb(0, 122, 204)', 'rgb(240, 191, 0)', 'rgb(31, 228, 169)'];
  for (const [colour, width] of Object.values(first)) {
    expect(logo).toContain(colour);
    expect(width).toBeGreaterThanOrEqual(2);
  }
  await answerAs(request, academyOrigin, code, 'blk_1_1', [['lrn_word_04', ['bewegen', 'pijn']]]);
  await expect(cards).toHaveCount(4, { timeout: 8000 });
  await expect(cards.filter({ hasText: 'Pijn' })).toContainText('2 keer');
  const later = await outlines();
  for (const text of Object.keys(first)) expect(later[text], text).toEqual(first[text]);

  // A hidden answer leaves the beamer: its card keeps its place and button, with a neutral line instead of the text.
  const pain = cards.nth(1);
  await expect(pain.locator('p')).toHaveText('Pijn');
  const colour = await pain.getAttribute('data-outline');
  await pain.getByRole('button', { name: 'Verberg', exact: true }).click();
  await expect(pain).toHaveClass(/is-hidden/, { timeout: 8000 });
  await expect(pain.locator('p')).toHaveText('Verborgen antwoord');
  expect(await page.locator('.xp-card-wall').textContent()).not.toMatch(/pijn|2 keer/i);
  await page.reload();
  await expect(cards).toHaveCount(4, { timeout: 8000 });
  await expect(cards.nth(1)).toHaveClass(/is-hidden/);
  await expect(cards.nth(1).getByRole('button', { name: 'Toon weer' })).toBeVisible();
  expect(await page.locator('.xp-card-wall').textContent()).not.toMatch(/pijn|2 keer/i);
  expect(await cards.nth(1).getAttribute('data-outline')).toBe(colour);
  const reloaded = await outlines();
  for (const text of ['Rust', 'stress']) expect(reloaded[text], text).toEqual(first[text]);
});

for (const [clicks, settingFails] of [[1, false], [2, false], [1, true]]) {
  const scenario = clicks === 2 ? 'two card presses' : 'one card press';
  test(scenario + ' while a presenter setting ' + (settingFails ? 'fails' : 'saves'), async ({ academyPage: page, academyOrigin, request }) => {
    const { goTo, slideWith, code } = await startSession(page, academyOrigin, request);
    await goTo(slideWith('wordcloud'));
    await answerAs(request, academyOrigin, code, 'blk_1_1', [['lrn_card_busy', ['Rust', 'Pijn']]]);
    await page.locator('#xp-btn-results').click();
    const card = page.locator('.xp-answer-card').filter({ has: page.getByText('Pijn', { exact: true }) });
    const hide = card.getByRole('button', { name: 'Verberg' });
    await expect(hide).toBeVisible();
    const url = academyOrigin + '/api/elearning/live-sessions/' + code;
    const state = async () => (await (await request.get(url + '/presenter-state', {
      headers: { Authorization: 'Bearer academy-preview-token' },
    })).json()).aggregates.blk_1_1.items;
    const id = (await state()).find(item => item.text === 'Pijn').id;
    const sent = [], completed = [];
    page.on('response', response => {
      const req = response.request();
      if (req.method() === 'PATCH' && response.url() === url && response.ok()) {
        const toggle = req.postDataJSON().toggleHideReflection;
        if (toggle) completed.push(toggle);
      }
    });
    let release, saving;
    const gate = new Promise(resolve => { release = resolve; });
    const started = new Promise(resolve => { saving = resolve; });
    await page.route(url, async route => {
      if (route.request().method() === 'PATCH') {
        const change = route.request().postDataJSON();
        if (change.toggleHideReflection) sent.push(change.toggleHideReflection);
        if ('votingLocked' in change) {
          saving();
          await gate;
          if (settingFails) return route.fulfill({ status: 503 });
        }
      }
      await route.continue();
    });
    try {
      await page.locator('#xp-btn-lock').click();
      await started;
      for (let i = 0; i < clicks; i++) await hide.click();
      await expect(hide).toBeFocused();
    } finally { release(); }
    await expect.poll(() => sent).toEqual(Array(clicks).fill(id));
    await expect.poll(() => completed).toEqual(Array(clicks).fill(id));
    const hidden = clicks === 1;
    await expect.poll(async () => (await state()).find(item => item.id === id).hidden).toBe(hidden);
    await page.reload();
    const text = hidden ? 'Verborgen antwoord' : 'Pijn';
    const action = hidden ? 'Toon weer' : 'Verberg';
    const restored = page.locator('.xp-answer-card').filter({ has: page.getByText(text, { exact: true }) });
    await expect(restored.getByRole('button', { name: action })).toBeVisible();
  });
}

test('a long question above many choices stands whole, and the line under the choices has its own room', async ({ academyPage: page, academyOrigin, request }) => {
  const text = nl => ({ nl, de: '', en: '' });
  const { goTo, slideWith, code } = await startSession(page, academyOrigin, request, 'wij-teams-live', course => {
    const plan = course.modules.flatMap(module => module.steps).flatMap(step => step.blocks).find(block => block.type === 'mini_plan');
    plan.data.title = text('Wat zou jij deze week kunnen doen om je alarmsysteem iets rustiger te krijgen?');
    plan.data.suggestions = ['Elke dag 10 minuten rustig wandelen in de buurt', 'Op een vaste tijd naar bed gaan voor meer rust', 'Iets plannen waar ik blij van word',
      'Praten met iemand die ik vertrouw', 'Bij het WIJ-team vragen wat mij kan helpen bij zorgen of drukte', 'Mijn eigen tempo aanhouden en op tijd een korte pauze nemen']
      .map((label, i) => ({ id: 'sug_long_' + i, label: text(label) }));
  });
  await goTo(slideWith('mini_plan'));
  // Boxes of the text itself, so a line that is cut or covered shows up.
  const layout = () => page.evaluate(() => {
    const lines = node => { const range = document.createRange(); range.selectNodeContents(node); return range.getBoundingClientRect(); };
    const rows = [...document.querySelectorAll('.xp-bar-row')].map(row => row.getBoundingClientRect());
    const status = document.querySelector('.xp-poll-status');
    const card = document.querySelector('.xp-live-chart-card').getBoundingClientRect();
    return {
      question: lines(document.querySelector('.xp-live-question')).bottom,
      firstRow: rows[0].top,
      lastRow: Math.max(...rows.map(row => row.bottom)),
      status: status.textContent ? lines(status).top : status.getBoundingClientRect().top,
      cardBottom: card.bottom,
      statusBottom: status.getBoundingClientRect().bottom,
    };
  });
  for (const results of [false, true]) {
    if (results) {
      await answerAs(request, academyOrigin, code, 'blk_15_1', [['lrn_long_01', { ids: ['sug_long_4'], custom: [] }]]);
      await page.locator('#xp-btn-results').click();
      await expect(page.locator('.xp-live-chart-card')).toHaveClass(/has-results/);
    }
    for (const [width, height] of [[1280, 720], [1366, 768], [1920, 1080]]) {
      await page.setViewportSize({ width, height });
      if (!results) await expect(page.locator('.xp-poll-status')).toHaveText('Deelnemers kunnen nu antwoorden op hun telefoon');
      await expect.poll(async () => {
        const box = await layout();
        return [box.question <= box.firstRow, box.lastRow <= box.status, box.statusBottom <= box.cardBottom];
      }, { message: width + '×' + height + (results ? ' with results' : '') }).toEqual([true, true, true]);
      expect(await page.evaluate(() => document.querySelector('.xp-slide').partCount())).toBe(1);
    }
  }
});

test('written answers that do not fit are shown a page of whole cards at a time, with the arrows and on the presenter screen', async ({ academyPage: page, academyOrigin, request }) => {
  const text = nl => ({ nl, de: '', en: '' });
  const { goTo, code, expedition, slides } = await startSession(page, academyOrigin, request, 'wij-teams-live', course => {
    course.modules[0].steps.unshift({ id: 'stp_open', title: text('Korte reflectie'),
      blocks: [{ id: 'blk_open', type: 'reflection', data: { prompt: text('Welke gedachte neem je mee naar je volgende werkdag?') } }] });
  });
  const notes = await page.context().newPage();
  await signIn(notes, academyOrigin);
  await notes.setViewportSize({ width: 1512, height: 860 });
  await notes.goto(academyOrigin + '/expedities/' + expedition.id + '/presentator');
  await page.bringToFront();
  await page.setViewportSize({ width: 1280, height: 720 });
  await goTo(1);
  const thought = i => 'Gedachte ' + (i + 1) + (i % 3 ? '' : ', een wat langer antwoord dat op de beamer over twee regels loopt');
  await answerAs(request, academyOrigin, code, 'blk_open', Array.from({ length: 30 }, (_, i) => ['lrn_page_' + String(i).padStart(2, '0'), thought(i)]));
  await page.locator('#xp-btn-results').click();
  const cards = page.locator('.xp-answer-card');
  await expect(cards).toHaveCount(30, { timeout: 8000 });
  const label = page.locator('.xp-slide-part');
  const shown = () => page.evaluate(() => {
    const wall = document.querySelector('.xp-card-wall').getBoundingClientRect();
    const card = document.querySelector('.xp-live-chart-card').getBoundingClientRect();
    const visible = [...document.querySelectorAll('.xp-answer-card')].filter(node => !node.hidden);
    return {
      texts: visible.map(node => node.querySelector('p').textContent),
      // No card is cut at the lower edge, and none is shown faded.
      cut: visible.filter(node => { const box = node.getBoundingClientRect(); return box.bottom > wall.bottom + 0.5 || box.bottom > card.bottom; }).length,
      faded: getComputedStyle(document.querySelector('.xp-card-wall')).maskImage !== 'none',
    };
  });
  const first = await shown();
  const per = first.texts.length;
  expect(per).toBeGreaterThan(2);
  expect(per).toBeLessThan(30);
  expect(first).toMatchObject({ cut: 0, faded: false });
  expect(first.texts[0]).toBe(thought(0));
  await expect(label).toHaveText('Antwoorden 1–' + per + ' van 30');

  // The arrow shows the next cards before the next slide, and the presenter screen shows the same page.
  await page.keyboard.press('ArrowRight');
  await expect(label).toHaveText(new RegExp('^Antwoorden ' + (per + 1) + '–\\d+ van 30$'), { timeout: 6000 });
  await expect(page.locator('#xp-slide-counter')).toHaveText(new RegExp('^1 / ' + slides.length));
  const second = await shown();
  expect(second.cut).toBe(0);
  expect(second.texts[0]).toBe(thought(per));
  await expect(notes.locator('#xpn-now .xp-slide-part')).toHaveText(await label.textContent(), { timeout: 8000 });
  await expect(notes.locator('#xpn-now .xp-answer-card:not([hidden]) p').first()).toHaveText(thought(per));

  // A new answer does not move the room off the page it is reading.
  await answerAs(request, academyOrigin, code, 'blk_open', [['lrn_page_30', thought(30)]]);
  await expect(label).toHaveText(new RegExp('^Antwoorden ' + (per + 1) + '–\\d+ van 31$'), { timeout: 8000 });

  // Back pages back.
  await page.keyboard.press('ArrowLeft');
  await expect(label).toHaveText('Antwoorden 1–' + per + ' van 31', { timeout: 6000 });

  // Forward through every page, each of whole cards, then to the next slide.
  const last = /(–31 van 31|^Antwoord 31 van 31)$/;
  for (let presses = 0; !last.test(await label.textContent()); presses++) {
    expect(presses).toBeLessThan(15);
    const before = await label.textContent();
    await page.keyboard.press('ArrowRight');
    await expect(label).not.toHaveText(before, { timeout: 6000 });
    expect((await shown()).cut).toBe(0);
  }
  await expect(page.locator('#xp-slide-counter')).toHaveText(new RegExp('^1 / ' + slides.length));
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#xp-slide-counter')).toHaveText(new RegExp('^2 / ' + slides.length), { timeout: 6000 });
  await notes.close();
});

test('the editor and the beamer agree on the mini-plan steps of both starters', async ({ academyPage: page, academyOrigin, request }) => {
  const auth = { Authorization: 'Bearer academy-preview-token' };
  await page.setViewportSize({ width: 1440, height: 900 });
  // The first starter is for both, the second a presentation.
  for (const [starterId, stepId, both] of [['bedrijven-fysiek', 'stp_5_2', true], ['wij-teams-live', 'stp_15', false]]) {
    const { expedition: starter } = await (await request.get(academyOrigin + '/api/academy/starters/' + starterId, { headers: auth })).json();
    const { expedition } = await (await request.post(academyOrigin + '/api/elearning/expeditions', { headers: auth, data: starter })).json();
    await page.goto(academyOrigin + '/expedities/' + expedition.id + '/bewerken');
    const row = page.locator('.el-step-row[data-step-id="' + stepId + '"]');
    await expect(row).toHaveCount(1, { timeout: 8000 });
    await row.evaluate(node => node.click());
    // The editor says the step fits, and in its beamer preview the question and the line under the list stand clear of the list.
    await expect(page.locator('.el-beamer-fit')).toHaveText('Past op de beamer', { timeout: 8000 });
    await page.getByRole('tab', { name: 'Voorbeeld' }).click();
    if (both) await page.getByRole('radio', { name: 'Tijdens de presentatie' }).click();
    await page.locator('#el-pv-beamer').click();
    const preview = page.locator('#el-preview-container .xp-slide');
    await expect(preview).toHaveCount(1);
    expect(await preview.evaluate(slide => {
      const lines = node => { const range = document.createRange(); range.selectNodeContents(node); return range.getBoundingClientRect(); };
      const rows = [...slide.querySelectorAll('.xp-bar-row')].map(node => node.getBoundingClientRect());
      const head = slide.querySelector('.xp-live-chart-head');
      const status = slide.querySelector('.xp-poll-status');
      return [lines(head).bottom <= rows[0].top, Math.max(...rows.map(box => box.bottom)) <= lines(status).top];
    }), starterId).toEqual([true, true]);
    await page.getByRole('tab', { name: 'Maken' }).click();
  }
});

test('two written questions on one slide are paged one after the other, and the arrow always reaches the next slide', async ({ academyPage: page, academyOrigin, request }) => {
  const text = nl => ({ nl, de: '', en: '' });
  const { goTo, code, slides } = await startSession(page, academyOrigin, request, 'wij-teams-live', course => {
    course.modules[0].steps.unshift({ id: 'stp_two', title: text('Twee vragen'), blocks: [
      { id: 'blk_two_a', type: 'reflection', data: { prompt: text('Wat neem je mee?') } },
      { id: 'blk_two_b', type: 'reflection', data: { prompt: text('Wat ga je deze week doen?') } }] });
  });
  await page.setViewportSize({ width: 1280, height: 720 });
  await goTo(1);
  expect(await page.evaluate(() => document.querySelector('.xp-slide').partCount())).toBe(1);
  await answerAs(request, academyOrigin, code, 'blk_two_a', [['lrn_two_00', 'Eén gedachte om mee te nemen']]);
  await answerAs(request, academyOrigin, code, 'blk_two_b', Array.from({ length: 30 }, (_, i) => ['lrn_two_' + String(i).padStart(2, '0'), 'Plan ' + (i + 1) + ' voor deze week']));
  await page.locator('#xp-btn-results').click();
  await expect(page.locator('.xp-answer-card')).toHaveCount(31, { timeout: 8000 });
  const shown = () => page.evaluate(() => {
    const visible = [...document.querySelectorAll('.xp-answer-card')].filter(node => !node.hidden);
    return {
      texts: visible.map(node => node.querySelector('p').textContent),
      cut: visible.filter(node => node.getBoundingClientRect().bottom > node.closest('.xp-card-wall').getBoundingClientRect().bottom + 0.5).length,
    };
  });
  const seen = new Set();
  const labels = [];
  for (let presses = 0; ; presses++) {
    expect(presses, 'still on the slide after ' + presses + ' presses').toBeLessThan(20);
    const now = await shown();
    expect(now.cut).toBe(0);
    now.texts.forEach(item => seen.add(item));
    labels.push(await page.locator('.xp-slide-part').textContent());
    const place = async () => [await page.locator('#xp-slide-counter').textContent(), await page.locator('.xp-slide-part').textContent()].join('|');
    const before = await place();
    await page.keyboard.press('ArrowRight');
    // Every press shows other cards or the next slide; it never stays where it was.
    await expect.poll(place, { timeout: 6000 }).not.toBe(before);
    if (!/^1 \//.test(await page.locator('#xp-slide-counter').textContent())) break;
  }
  // Every answer of both questions was on the screen once, on more than one page, before the next slide.
  expect(seen.size).toBe(31);
  expect(labels.length).toBeGreaterThan(1);
  expect(labels.at(-1)).toMatch(/van 30$/);
  await expect(page.locator('#xp-slide-counter')).toHaveText(new RegExp('^2 / ' + slides.length));
});

test('quick presses past the last page with a slow connection never skip the answers of the next slide', async ({ academyPage: page, academyOrigin, request }) => {
  const text = nl => ({ nl, de: '', en: '' });
  const auth = { Authorization: 'Bearer academy-preview-token' };
  const { goTo, code, slides } = await startSession(page, academyOrigin, request, 'wij-teams-live', course => {
    course.modules[0].steps.unshift(
      { id: 'stp_slow_a', title: text('Eerste vraag'), blocks: [{ id: 'blk_slow_a', type: 'reflection', data: { prompt: text('Wat neem je mee?') } }] },
      { id: 'stp_slow_b', title: text('Tweede vraag'), blocks: [{ id: 'blk_slow_b', type: 'reflection', data: { prompt: text('Wat ga je doen?') } }] });
  });
  await page.setViewportSize({ width: 1280, height: 720 });
  await goTo(1);
  const many = (block, prefix) => answerAs(request, academyOrigin, code, block, Array.from({ length: 30 }, (_, i) => ['lrn_' + prefix + '_' + String(i).padStart(2, '0'), prefix + ' antwoord ' + (i + 1)]));
  await many('blk_slow_a', 'eerste');
  await request.patch(academyOrigin + '/api/elearning/live-sessions/' + code, { headers: auth, data: { resultsVisible: true } });
  const label = page.locator('.xp-slide-part');
  await expect(label).toHaveText(/^Antwoorden 1–\d+ van 30$/, { timeout: 8000 });
  const pages = await page.evaluate(() => document.querySelector('.xp-slide').pageCount());
  expect(pages).toBeGreaterThan(2);

  // Every change of the beamer reaches the server late, so the last page turn and the next slide go together.
  const unanswered = new Set();
  page.on('request', req => { if (req.method() === 'PATCH') unanswered.add(req); });
  page.on('requestfinished', req => unanswered.delete(req));
  page.on('requestfailed', req => unanswered.delete(req));
  await page.route('**/api/elearning/live-sessions/*', async route => {
    if (route.request().method() === 'PATCH') await new Promise(resolve => setTimeout(resolve, 1500));
    await route.continue();
  });
  for (let press = 0; press < pages; press++) await page.keyboard.press('ArrowRight');
  await expect(page.locator('#xp-slide-counter')).toHaveText(new RegExp('^2 / ' + slides.length));
  // Wait until the server has answered every change, and the beamer has every answer.
  await expect.poll(async () => (await (await request.get(academyOrigin + '/api/elearning/live-sessions/' + code + '/presenter-state', { headers: auth })).json()).session.currentSlideIndex, { timeout: 10000 }).toBe(2);
  await expect.poll(() => unanswered.size, { timeout: 10000 }).toBe(0);
  await page.unroute('**/api/elearning/live-sessions/*');
  await many('blk_slow_b', 'tweede');

  // The second slide starts at its first page, and the arrow shows its next answers before the third slide.
  await page.locator('#xp-btn-results').click();
  await expect(label).toHaveText(/^Antwoorden 1–\d+ van 30$/, { timeout: 8000 });
  const first = await label.textContent();
  const per = Number(first.match(/–(\d+)/)[1]);
  await page.keyboard.press('ArrowRight');
  await expect(label).toHaveText(new RegExp('^Antwoorden ' + (per + 1) + '–\\d+ van 30$'), { timeout: 6000 });
  await expect(page.locator('#xp-slide-counter')).toHaveText(new RegExp('^2 / ' + slides.length));
});

test('after "Toon juiste antwoord" the right answer has the one coloured bar and a check; results are numbers of people', async ({ academyPage: page, academyOrigin, request }) => {
  const { goTo, slideOf, code } = await startSession(page, academyOrigin, request);
  await goTo(slideOf('stp_9'));
  await answerAs(request, academyOrigin, code, 'blk_9_1', Array.from({ length: 10 }, (_, i) => ['lrn_reveal_' + i, ['opt_9_a', 'opt_9_b', 'opt_9_b', 'opt_9_c', 'opt_9_b'][i % 5]]));
  await page.locator('#xp-btn-results').click();
  const rows = page.locator('.xp-bars > .xp-bar-row');
  // The first bar reaches two after vote six. Wait for all ten before comparing the reveal.
  await expect(rows.locator('.xp-bar-val')).toHaveText(['2', '6', '2'], { timeout: 8000 });
  const looks = () => rows.evaluateAll(list => list.map(row => {
    const label = row.querySelector('.xp-bar-label');
    return { option: row.dataset.option, colour: getComputedStyle(label).color, check: getComputedStyle(label, '::before').content !== 'none' };
  }));
  // Before the right answer: no colour or mark says anything about an answer.
  const before = await looks();
  expect(new Set(before.map(row => row.colour)).size).toBe(1);
  expect(before.some(row => row.check)).toBe(false);
  await page.locator('#xp-btn-reveal').click();
  await expect(page.locator('#xp-btn-reveal')).toHaveText(/Verberg juiste antwoord/);
  await expect(page.locator('.xp-bars')).toHaveClass(/is-revealed/);
  const after = await looks();
  const right = after.filter(row => row.check);
  expect(right.map(row => row.option)).toEqual(['opt_9_b']);
  expect(after.filter(row => !row.check).every(row => row.colour !== right[0].colour)).toBe(true);
  // The room sees how many people chose each answer, without percentages.
  expect(await page.locator('.xp-bar-val').allTextContents()).toEqual(['2', '6', '2']);
});

test('the join code in the bar above the slide grows with the screen, and the bar stays slim on a small projector', async ({ academyPage: page, academyOrigin, request }) => {
  const { goTo } = await startSession(page, academyOrigin, request);
  await goTo(4);
  const bar = async () => page.evaluate(() => ({
    code: parseFloat(getComputedStyle(document.querySelector('#xp-join-code-mini')).fontSize),
    height: document.querySelector('.xp-stage-topbar').getBoundingClientRect().height,
    other: Math.max(...['#xp-participant-pill', '#xp-slide-counter', '#xp-station-pill'].map(id => parseFloat(getComputedStyle(document.querySelector(id)).fontSize))),
  }));
  await page.setViewportSize({ width: 1920, height: 1080 });
  const large = await bar();
  expect(large.code).toBeGreaterThanOrEqual(30);
  expect(large.code).toBeGreaterThan(large.other);
  await page.setViewportSize({ width: 1280, height: 720 });
  const small = await bar();
  expect(small.code).toBeGreaterThanOrEqual(22);
  expect(small.height).toBeLessThanOrEqual(54);
  // The slide gets the rest: more than four fifths of a 720 px projector.
  expect(await page.locator('.xp-canvas-box').evaluate(box => box.getBoundingClientRect().height)).toBeGreaterThan(590);
});

test('in full screen the buttons step away after a few seconds without the mouse and come back with it', async ({ academyPage: page, academyOrigin, request }) => {
  const { goTo } = await startSession(page, academyOrigin, request);
  await page.setViewportSize({ width: 1280, height: 720 });
  await goTo(4);
  await page.locator('#xp-btn-fullscreen').click();
  await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(true);
  await page.mouse.move(640, 300);
  await expect(page.locator('#xp-dock')).toBeHidden({ timeout: 6000 });
  // The slide takes the room the buttons had.
  expect(await page.locator('.xp-canvas-box').evaluate(box => box.getBoundingClientRect().height)).toBeGreaterThan(640);
  // A clicker's key changes the slide without bringing the buttons back.
  await page.keyboard.press('PageDown');
  await expect(page.locator('#xp-slide-counter')).toHaveText(/^5 \//);
  await expect(page.locator('#xp-dock')).toBeHidden();
  await page.mouse.move(600, 650);
  await expect(page.locator('#xp-dock')).toBeVisible();
  await page.evaluate(() => document.exitFullscreen());
});

test('a clicker used after clicking fullscreen leaves Space available for the next slide', async ({ academyPage: page, academyOrigin, request }) => {
  const { goTo } = await startSession(page, academyOrigin, request);
  await page.setViewportSize({ width: 1280, height: 720 });
  await goTo(4);
  await page.clock.install();
  await page.locator('#xp-btn-fullscreen').click();
  await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(true);
  await page.mouse.move(640, 300);
  await page.keyboard.press('PageDown');
  await expect(page.locator('#xp-slide-counter')).toHaveText(/^5 \//);
  await page.clock.fastForward(4000);
  await expect(page.locator('#xp-dock')).toBeHidden({ timeout: 1000 });
  await expect(page.locator('#xp-stage')).toBeFocused();
  await page.keyboard.press('Space');
  await expect(page.locator('.xp-bar-row.is-correct')).toBeVisible();
  await page.keyboard.press('Space');
  await expect(page.locator('#xp-slide-counter')).toHaveText(/^6 \//);
  expect(await page.evaluate(() => !!document.fullscreenElement)).toBe(true);
});

test('a keyboard pause on Notes keeps Space on that control in full screen', async ({ academyPage: page, academyOrigin, request }) => {
  const { goTo } = await startSession(page, academyOrigin, request);
  await page.setViewportSize({ width: 1280, height: 720 });
  await goTo(4);
  await page.clock.install();
  await page.locator('#xp-btn-fullscreen').click();
  await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(true);
  await page.mouse.move(640, 300);
  await page.keyboard.press('Shift+Tab');
  const notes = page.locator('#xp-btn-notes');
  await expect(notes).toBeFocused();
  await page.clock.fastForward(4000);
  await expect(notes).toBeFocused({ timeout: 1000 });
  await expect(page.locator('#xp-dock')).toBeVisible();
  await page.keyboard.press('Space');
  await expect(notes).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#xp-slide-counter')).toHaveText(/^4 \//);
  await page.locator('#xp-stage').focus();
  await page.clock.fastForward(4000);
  await expect(page.locator('#xp-dock')).toBeHidden();
  await page.evaluate(() => document.exitFullscreen());
});

test('a question alone on a slide uses the room, and "Vraag groot" is larger still', async ({ academyPage: page, academyOrigin, request }) => {
  const text = nl => ({ nl, de: '', en: '' });
  const question = { type: 'myth_fact', data: { statement: text('Meer pijn betekent altijd meer schade.'), correctAnswer: 'myth' } };
  const { goTo, slideOf } = await startSession(page, academyOrigin, request, 'wij-teams-live', course => {
    course.modules[0].steps.unshift(
      { id: 'stp_alone', title: text('Even checken'), blocks: [{ id: 'blk_alone', ...question }] },
      { id: 'stp_open_alone', title: text('Korte reflectie'), blocks: [{ id: 'blk_open_alone', type: 'reflection', data: { prompt: text('Wat neem je mee naar je werk?') } }] },
      { id: 'stp_big', title: text('Even checken'), slideLayout: 'poll-focus', blocks: [{ id: 'blk_big', ...question }] });
  });
  const measure = () => page.evaluate(() => {
    const slide = document.querySelector('.xp-slide-content').getBoundingClientRect();
    const card = document.querySelector('.xp-live-chart-card').getBoundingClientRect();
    const zoom = { 125: 1.25, 112: 1.12, 100: 1, 94: .94, 88: .88, 80: .8, 72: .72, 64: .64 }[document.querySelector('.xp-slide-content').dataset.zoom];
    return { share: card.height / slide.height, question: parseFloat(getComputedStyle(document.querySelector('.xp-live-question')).fontSize) * zoom };
  });
  await goTo(slideOf('stp_alone'));
  await expect(page.locator('.xp-slide')).toHaveAttribute('data-arrange', 'solo');
  const alone = await measure();
  expect(alone.question).toBeGreaterThanOrEqual(34);
  expect(alone.share).toBeGreaterThan(0.75);
  // A written question without answers yet fills the slide as well, with the waiting line in its middle.
  await goTo(slideOf('stp_open_alone'));
  const open = await measure();
  expect(open.share).toBeGreaterThan(0.75);
  await goTo(slideOf('stp_big'));
  await expect(page.locator('.xp-slide')).toHaveAttribute('data-arrange', 'focus');
  expect((await measure()).question).toBeGreaterThan(alone.question * 1.15);
});

test('background questions: what is asked first, then the results one page of whole questions at a time', async ({ academyPage: page, academyOrigin, request }) => {
  const { goTo, slideOf, slides, code } = await startSession(page, academyOrigin, request);
  await page.setViewportSize({ width: 1280, height: 720 });
  const index = slideOf('stp_over');
  await goTo(index);
  const profile = slides[index - 1].blocks.find(block => block.type === 'profile_form').data;
  // The phone's introduction stays on the phone; the room sees the promise as the lock and one green line.
  await expect(page.locator('.xp-live-chart-card .xp-anonymous')).toHaveText('Deelname is anoniem');
  await expect(page.locator('.xp-slide')).not.toContainText('Elke vraag mag je overslaan');
  await expect(page.locator('.xp-profile-question h3')).toHaveText(profile.questions.map(question => question.label.nl));
  await answerAs(request, academyOrigin, code, 'blk_over', Array.from({ length: 8 }, (_, i) => ['lrn_profile_' + i,
    Object.fromEntries(profile.questions.map(question => [question.id, [profile.options.filter(option => option.question === question.id)[i % 2].id]]))]));
  await page.locator('#xp-btn-results').click();
  const label = page.locator('.xp-slide-part');
  await expect(label).toHaveText(/^Vraag 1 van 4$|^Vragen 1–\d van 4$/, { timeout: 8000 });
  // As large as the answers of other questions: nothing under 20 px on a 720 px projector.
  const smallest = () => page.evaluate(() => Math.min(...[...document.querySelectorAll('.xp-profile-question:not([hidden]) :is(h3, .xp-bar-label, .xp-bar-val)')]
    .map(node => parseFloat(getComputedStyle(node).fontSize) * node.getBoundingClientRect().height / node.offsetHeight)));
  expect(await smallest()).toBeGreaterThanOrEqual(20);
  // "Volgende" shows the other questions before the next slide.
  const seen = new Set();
  const shown = () => page.evaluate(() => ['#xp-slide-counter', '.xp-slide-part'].map(selector => document.querySelector(selector)?.textContent).join(' | '));
  for (let press = 0; press < 4 && await page.locator('#xp-slide-counter').textContent() === index + ' / ' + slides.length; press++) {
    for (const name of await page.locator('.xp-profile-question:not([hidden]) h3').allTextContents()) seen.add(name);
    const before = await shown();
    await page.keyboard.press('ArrowRight');
    // The next questions, or the next slide.
    await expect.poll(shown).not.toBe(before);
  }
  expect([...seen]).toEqual(profile.questions.map(question => question.label.nl));
});

test('the company starter: no part of a slide stays mostly empty, its drawing can be read and callouts have no icon', async ({ academyPage: page, academyOrigin, request }) => {
  const { goTo, slides } = await startSession(page, academyOrigin, request, 'bedrijven-fysiek');
  await page.setViewportSize({ width: 1280, height: 720 });
  for (let index = 1; index <= slides.length; index++) {
    await goTo(index);
    const parts = await page.evaluate(() => document.querySelector('.xp-slide').partCount());
    for (let part = 0; part < parts; part++) {
      if (part) await page.evaluate(at => document.querySelector('.xp-slide').showPart(at), part);
      const found = await page.evaluate(() => {
        const content = document.querySelector('.xp-slide-content');
        const filled = Math.max(...[...content.children].map(column => {
          const first = column.firstElementChild, last = column.lastElementChild;
          return first ? (last.getBoundingClientRect().bottom - first.getBoundingClientRect().top) / column.getBoundingClientRect().height : 0;
        }));
        const words = [...content.querySelectorAll('svg.xped-custom-svg-art')].map(svg => {
          const view = svg.viewBox.baseVal;
          const scale = Math.min(svg.clientWidth / view.width, svg.clientHeight / view.height);
          return Math.min(...[...svg.querySelectorAll('text')].map(node => parseFloat(getComputedStyle(node).fontSize) * scale));
        });
        return { filled, words, icons: content.querySelectorAll('.xped-callout-icon, .xped-callout svg').length };
      });
      const where = 'slide ' + index + ' part ' + (part + 1);
      expect(found.filled, where).toBeGreaterThan(0.3);
      expect(found.icons, where).toBe(0);
      // Every drawing can be read from the back of the room.
      if (found.words.length) expect(Math.min(...found.words), where).toBeGreaterThanOrEqual(15);
    }
  }
});

test('speaker notes on the beamer stand beside the slide in parts, and a long station name ends in "…"', async ({ academyPage: page, academyOrigin, request }) => {
  const long = 'Station 1: Jouw pijn is echt, ook als niemand het ziet, de scan niets laat zien en je collega’s het niet begrijpen';
  const { goTo, slideOf } = await startSession(page, academyOrigin, request, 'wij-teams-live', course => { course.modules.forEach(module => { module.title = { nl: long, de: '', en: '' }; }); });
  await page.setViewportSize({ width: 1280, height: 720 });
  await goTo(slideOf('stp_9'));
  await expect(page.locator('#xp-station-pill')).toHaveText(long);
  const station = await page.locator('#xp-station-pill').evaluate(node => {
    const box = node.getBoundingClientRect();
    return { cut: node.scrollWidth > node.clientWidth, clear: box.right <= document.querySelector('#xp-live-join-pill').getBoundingClientRect().left };
  });
  expect(station).toEqual({ cut: true, clear: true });
  await page.keyboard.press('n');
  const drawer = page.locator('#xp-notes-drawer');
  await expect(drawer).toBeVisible();
  await expect(drawer.locator('.xp-note-lead').first()).toHaveText('DOEL:');
  expect(await drawer.locator('.xp-note').count()).toBeGreaterThan(2);
  // The slide becomes smaller instead of being covered.
  const overlap = await page.evaluate(() => {
    const slide = document.querySelector('.xp-canvas-box').getBoundingClientRect();
    const notes = document.querySelector('#xp-notes-drawer').getBoundingClientRect();
    return slide.right > notes.left + 1 && slide.left < notes.right && slide.bottom > notes.top && slide.top < notes.bottom;
  });
  expect(overlap).toBe(false);
  expect(parseFloat(await drawer.locator('.xp-note').first().evaluate(node => getComputedStyle(node).fontSize))).toBeGreaterThanOrEqual(17);
});

test('the start screen and the bar above the slides count participants the same way', async ({ academyPage: page, academyOrigin, request }) => {
  const { code, goTo } = await startSession(page, academyOrigin, request);
  await expect(page.locator('.xp-lobby-count-text')).toHaveText('Nog niemand verbonden');
  for (const sid of ['lrn_count_a', 'lrn_count_b']) await request.get(academyOrigin + '/api/elearning/public/live/' + code + '?sid=' + sid);
  await expect(page.locator('.xp-lobby-count-text')).toHaveText('2 deelnemers', { timeout: 8000 });
  await goTo(1);
  await expect(page.locator('#xp-participant-pill')).toHaveText('2 deelnemers');
});

test('with reduced motion the buttons in full screen appear and go without moving', async ({ academyPage: page, academyOrigin, request }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const { goTo } = await startSession(page, academyOrigin, request);
  await page.setViewportSize({ width: 1280, height: 720 });
  await goTo(4);
  await page.locator('#xp-btn-fullscreen').click();
  await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(true);
  await page.mouse.move(640, 300);
  await expect(page.locator('body')).toHaveClass(/is-idle/, { timeout: 6000 });
  expect(await page.locator('#xp-dock').evaluate(node => getComputedStyle(node).transitionDuration.split(',').every(time => parseFloat(time) === 0))).toBe(true);
  await page.evaluate(() => document.exitFullscreen());
});

test('on the slides the join code steps aside after two seconds and comes back while the pointer is on its place', async ({ academyPage: page, academyOrigin, request }) => {
  await page.clock.install();
  const { goTo } = await startSession(page, academyOrigin, request);
  await page.setViewportSize({ width: 1280, height: 720 });
  const pill = page.locator('#xp-live-join-pill');
  const opacity = () => pill.evaluate(node => Number(getComputedStyle(node).opacity));
  await page.mouse.move(400, 400);
  await goTo(1);
  // Shown when the slides start, then out of the way of the slide; the bar does not move.
  await expect.poll(opacity).toBe(1);
  const place = await pill.boundingBox();
  await expect.poll(opacity, { timeout: 5000 }).toBe(0);
  expect(await pill.boundingBox()).toEqual(place);
  await expect(page.locator('#xp-participant-pill')).toBeVisible();
  await expect(page.locator('#xp-slide-counter')).toHaveText(/^1 \//);
  // A new slide leaves it away.
  await goTo(2);
  await twoFrames(page);
  expect(await pill.getAttribute('class')).toMatch(/\bis-tucked\b/);
  expect(await opacity()).toBe(0);
  // Pointing at its place shows it until two seconds after the pointer leaves.
  await page.mouse.move(place.x + place.width / 2, place.y + place.height / 2);
  await expect.poll(opacity).toBe(1);
  await page.clock.runFor(2500);
  // Its fade runs on real time, so the class says whether it is on its way out.
  expect(await pill.getAttribute('class')).not.toMatch(/\bis-tucked\b/);
  expect(await opacity()).toBe(1);
  await page.mouse.move(400, 400);
  await expect.poll(opacity, { timeout: 5000 }).toBe(0);
  // The QR code still shows the code to latecomers.
  await page.locator('#xp-btn-qr').click();
  await expect(page.locator('#xp-qr-dialog .xp-qr-code-big')).toBeVisible();
});

test('while people answer, all eight background questions stand on the beamer', async ({ academyPage: page, academyOrigin, request }) => {
  const text = nl => ({ nl, de: '', en: '' });
  const questions = Array.from({ length: 8 }, (_, i) => ({ id: 'q_' + i, label: text('Achtergrondvraag nummer ' + (i + 1) + ' over jezelf?') }));
  const options = questions.flatMap(question => ['Ja', 'Nee', 'Zeg ik liever niet'].map((label, i) => ({ id: question.id + '_' + i, question: question.id, label: text(label) })));
  const { goTo, slideOf } = await startSession(page, academyOrigin, request, 'wij-teams-live', course => {
    course.modules[0].steps.unshift({ id: 'stp_eight', title: text('Vertel kort iets over jezelf'),
      blocks: [{ id: 'blk_eight', type: 'profile_form', data: { title: text('Vertel kort iets over jezelf'), questions, options } }] });
  });
  for (const [width, height] of [[1280, 720], [1024, 768]]) {
    await page.setViewportSize({ width, height });
    await goTo(slideOf('stp_eight'));
    const seen = await page.evaluate(() => {
      const list = document.querySelector('.xp-profile-questions').getBoundingClientRect();
      const card = document.querySelector('.xp-live-chart-card').getBoundingClientRect();
      return [...document.querySelectorAll('.xp-profile-question h3')].filter(node => {
        const box = node.getBoundingClientRect();
        return !node.closest('[hidden]') && box.height > 0 && box.top >= list.top - 1 && box.bottom <= list.bottom + 1 && box.bottom <= card.bottom;
      }).length;
    });
    expect(seen, width + ' px').toBe(8);
    // The arrow goes to the next slide: there is nothing to page while people answer.
    expect(await page.evaluate(() => document.querySelector('.xp-slide').pageCount())).toBe(1);
  }
});
