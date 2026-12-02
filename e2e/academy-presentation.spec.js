const { test, expect } = require('./helpers/academy-service');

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
    expect(welcomeText.toLowerCase()).not.toContain('anoniem');
    await phonePage.getByRole('button', { name: 'Doe mee' }).click();
    await expect(phonePage.getByRole('heading', { name: 'Je bent verbonden!' })).toBeVisible();

    // 4. Presenter sees participant join and advances to Slide 1 (wordcloud).
    await expect(presenterPage.locator('#xp-participant-pill')).toContainText('1 deelnemer', { timeout: 6000 });
    await presenterPage.locator('#xp-btn-next').click();
    await expect(presenterPage.locator('#xp-slide-counter')).toHaveText('1 / 15');

    // Participant automatically follows to Slide 1 and submits a word.
    const wordInput = phonePage.locator('.xl-word-form input[type="text"]');
    await expect(wordInput).toBeVisible({ timeout: 6000 });
    await wordInput.fill('Frustratie');
    await phonePage.locator('.xl-word-form button[type="submit"]').click();
    await expect(phonePage.locator('.xl-sent-note')).toContainText('Antwoord verzonden!');

    // Presenter reveals live wordcloud on stage.
    await expect(presenterPage.locator('#xp-btn-results')).toContainText('1', { timeout: 6000 });
    await presenterPage.locator('#xp-btn-results').click();
    await expect(presenterPage.locator('.xp-cloud-word')).toContainText('frustratie');

    // 5. Jump directly to Slide 11 (balance_scale) via API so test stays fast, then activate Spotlight.
    const jump = await request.patch(academyOrigin + '/api/elearning/live-sessions/' + code, {
      headers: auth,
      data: { currentSlideIndex: 11 },
    });
    expect(jump.ok()).toBe(true);
    await expect(presenterPage.locator('#xp-btn-spotlight')).toBeVisible({ timeout: 6000 });
    await presenterPage.locator('#xp-btn-spotlight').click();
    await expect(presenterPage.locator('.xp-spotlight-banner')).toBeVisible({ timeout: 6000 });
    await expect(phonePage.locator('.xl-spotlight-host-banner')).toBeVisible({ timeout: 6000 });

    // Participant updates a balance factor via domain-colored level buttons; sculpted SVG scale & factor list update live.
    const highBtn = phonePage.locator('.xl-factor-row').first().getByRole('radio', { name: 'Heel veel' });
    await highBtn.click();
    await expect(presenterPage.locator('.xp-balance-svg-wrap .xped-balance-svg')).toBeVisible({ timeout: 6000 });
    await expect(presenterPage.locator('.xp-balance-item').first()).toBeVisible({ timeout: 6000 });

    // 6. End session and verify ONLY the 2 equal-weight options on participant phone (no Open hele xPEDitie).
    await presenterPage.locator('#xp-btn-end').click();
    await expect(presenterPage.getByRole('heading', { name: 'Bedankt voor het meedoen!' })).toBeVisible();
    await expect(phonePage.getByRole('button', { name: /Bewaar als afbeelding/ })).toBeVisible({ timeout: 6000 });
    await expect(phonePage.getByRole('button', { name: /Kopieer als tekst/ })).toBeVisible();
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

  // Switch to Preview mode and select Beamer (16:9) viewport.
  await page.getByRole('tab', { name: 'Voorbeeld' }).click();
  const beamerBtn = page.locator('#el-pv-beamer');
  await expect(beamerBtn).toBeVisible();
  await beamerBtn.click();
  await expect(page.locator('#el-preview-container')).toHaveClass(/is-beamer/);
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

  // Shortcut letters only act without Ctrl, Cmd or Alt.
  await presenterPage.keyboard.press('Control+l');
  await presenterPage.keyboard.press('Alt+l');
  await presenterPage.waitForTimeout(400);
  await expect(lock).toHaveAttribute('aria-pressed', 'false');
  await presenterPage.keyboard.press('l');
  await expect(lock).toHaveAttribute('aria-pressed', 'true');
  await presenterPage.keyboard.press('l');
  await expect(lock).toHaveAttribute('aria-pressed', 'false');

  const phoneCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const phonePage = await phoneCtx.newPage();
  try {
    await phonePage.goto(academyOrigin + '/doe-mee/' + code);
    await phonePage.getByRole('button', { name: 'Doe mee' }).click();
    await expect(phonePage.getByRole('button', { name: 'Fabel', exact: true })).toBeVisible({ timeout: 6000 });
    await expect(phonePage.getByRole('button', { name: 'Feit', exact: true })).toBeVisible();
    // The phone page does not download the course editor's block renderer.
    expect(await phonePage.evaluate(() => typeof window.XpedElearningBlocks)).toBe('undefined');
  } finally {
    await phoneCtx.close();
  }
});
