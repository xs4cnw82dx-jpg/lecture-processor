const { test, expect, signIn } = require('./helpers/academy-service');

const AUTH = { Authorization: 'Bearer academy-preview-token' };
const text = nl => ({ nl, de: nl, en: '' });

async function present(page, origin, request, select, starter = 'wij-teams-live') {
  const { expedition: course } = await (await request.get(origin + '/api/academy/starters/' + starter, { headers: AUTH })).json();
  const all = course.modules.flatMap(module => module.steps);
  const steps = select(all, course);
  course.modules = [{ ...course.modules[0], steps }];
  const { expedition } = await (await request.post(origin + '/api/elearning/expeditions', { headers: AUTH, data: course })).json();
  const url = origin + '/expedities/' + expedition.id;
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(url + '/presenteren');
  const code = (await page.locator('.xp-lobby .xp-qr-code-big').innerText()).replace(/\s/g, '');
  const openNotes = async () => {
    const notes = await page.context().newPage();
    await signIn(notes, origin);
    await notes.goto(url + '/presentator');
    await expect(notes.locator('#xpn-qr')).toBeVisible();
    return notes;
  };
  return {
    openNotes, phone: origin + '/api/elearning/public/live/' + code,
    live: origin + '/api/elearning/live-sessions/' + code,
  };
}

const reflection = () => ({
  id: 'stp_open', title: text('Vrije vraag'),
  blocks: [{ id: 'blk_open', type: 'reflection', data: { prompt: text('Wat neem je mee?') } }],
});

async function postAnswers(request, phone, count) {
  for (let i = 1; i <= count; i++) {
    const sessionId = 'lrn_answers_' + i;
    // The projector can advance before the phones receive the question.
    await expect.poll(async () => {
      const state = await (await request.get(phone + '?sid=' + sessionId)).json();
      return state.currentSlide?.blocks.map(block => block.id);
    }).toContain('blk_open');
    const sent = await request.post(phone + '/answer', {
      data: { sessionId, blockId: 'blk_open', value: 'Samen bespreken wat haalbaar is ' + i },
    });
    expect(sent.ok()).toBe(true);
  }
}

test('station, slide and scan headings keep their emphasis on the projector and notes screen', async ({ academyPage: page, academyOrigin, request }) => {
  const formatted = (nl, style) => ({ nl, _format: { nl: [{ start: 0, end: nl.indexOf(' '), style }] } });
  const { openNotes } = await present(page, academyOrigin, request, (steps, course) => {
    course.modules[0].title = formatted('Eerste station', 4);
    course.startPage.scanToJoin = formatted('Scan met je telefoon', 2);
    const slide = steps.find(step => step.id === 'stp_9');
    slide.title = formatted('Belangrijke vraag', 1);
    return [slide];
  });
  const notes = await openNotes();
  await expect(notes.locator('#xpn-next-title strong')).toHaveText('Belangrijke');
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#xp-station-pill u')).toHaveText('Eerste');
  await expect(notes.locator('#xpn-slide-title strong')).toHaveText('Belangrijke');
  await page.keyboard.press('q');
  await expect(page.locator('#xp-qr-dialog-title em')).toHaveText('Scan');
});

test('both Next buttons reach all three parts of the final slide', async ({ academyPage: page, academyOrigin, request }) => {
  const { openNotes } = await present(page, academyOrigin, request,
    steps => [steps.find(step => step.blocks.some(block => block.type === 'bps_triad'))], 'bedrijven-fysiek');
  const notes = await openNotes();
  const next = page.locator('#xp-btn-next');
  const remote = notes.locator('#xpn-next');
  for (const [index, button] of [next, remote, next].entries()) {
    await button.click();
    const part = 'Deel ' + (index + 1) + ' van 3';
    await expect(page.locator('.xp-slide-part')).toHaveText(part);
    await expect(notes.locator('#xpn-now .xp-slide-part')).toHaveText(part);
    for (const control of [next, remote]) await expect(control).toBeEnabled();
  }
  await remote.click();
  await expect(notes.locator('#xpn-end-dialog')).toBeVisible();
  await expect(page.locator('#xp-end-dialog')).toBeHidden();
  await notes.keyboard.press('Escape');
  await expect(notes.locator('#xpn-end-dialog')).toBeHidden();
  await notes.locator('#xpn-prev').click();
  await expect(page.locator('.xp-slide-part')).toHaveText('Deel 2 van 3');
  for (const control of [next, remote]) await expect(control).not.toHaveAttribute('aria-haspopup', 'dialog');
});

// Six options give each poll its own part on the projector.
const gradedQuestion = id => ({
  id, type: 'mcq', data: {
    question: text(id === 'first' ? 'Wat helpt vandaag?' : 'Wat helpt morgen?'), graded: true,
    options: Array.from({ length: 6 }, (_, index) => ({
      id: id + index, label: text('Keuze ' + (index + 1)), isCorrect: index === 1,
    })),
  },
});

test('Next keeps later graded questions open until their part has been presented', async ({ academyPage: page, academyOrigin, request }) => {
  const { openNotes, phone } = await present(page, academyOrigin, request, () => [{
    id: 'stp_split', title: text('Twee vragen'),
    blocks: [gradedQuestion('first'), gradedQuestion('second')],
  }]);
  const notes = await openNotes();
  const sessionId = 'lrn_both_parts';
  const state = async () => (await request.get(phone + '?sid=' + sessionId)).json();
  const answer = async blockId => {
    const sent = await request.post(phone + '/answer', { data: { sessionId, blockId, value: blockId + '0' } });
    expect(sent.ok()).toBe(true);
    await expect(page.locator('.xp-vote-pill')).toHaveText('1 antwoord');
  };
  await page.locator('#xp-btn-next').click();
  await expect(page.locator('.xp-slide-part')).toHaveText('Deel 1 van 2');
  await expect.poll(state).toMatchObject({ slideIndex: 1 });
  await answer('first');
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('[data-option="first0"] .xp-bar-val')).toHaveText('1');
  await expect(notes.locator('#xpn-results')).toHaveAttribute('aria-pressed', 'true');
  await notes.locator('#xpn-next').click();
  await expect(page.locator('.xp-slide-part')).toHaveText('Deel 2 van 2');
  const open = await state();
  expect(open).toMatchObject({ resultsVisible: true, votingLocked: false, revealCorrect: false, closedQuestions: [] });
  expect(open.currentSlide.blocks[1].data.options[1]).not.toHaveProperty('isCorrect');
  await answer('second');
  await expect(page.locator('[data-option="second0"] .xp-bar-val')).toHaveText('1');
  await expect(page.locator('.xp-bar-row.is-correct')).toHaveCount(0);
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('.xp-bar-row.is-correct')).toHaveAttribute('data-option', 'second1');
  await expect.poll(state).toMatchObject({ revealCorrect: true, closedQuestions: ['first', 'second'] });
});

test('Next leaves manually hidden words and the other results on their slide private', async ({ academyPage: page, academyOrigin, request }) => {
  const { openNotes, phone } = await present(page, academyOrigin, request, () => [{
    id: 'stp_mixed', title: text('Twee vragen'),
    blocks: [gradedQuestion('first'), { id: 'words', type: 'wordcloud', data: { question: text('Wat helpt?') } }],
  }]);
  const notes = await openNotes();
  const sessionId = 'lrn_hidden_words';
  const state = async () => (await request.get(phone + '?sid=' + sessionId)).json();
  await page.locator('#xp-btn-next').click();
  await expect.poll(state).toMatchObject({ slideIndex: 1 });
  for (const [blockId, value] of [['words', ['wandelen']], ['first', 'first0']]) {
    expect((await request.post(phone + '/answer', { data: { sessionId, blockId, value } })).ok()).toBe(true);
  }
  await expect(page.locator('.xp-vote-pill')).toHaveText('1 antwoord');
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('.xp-slide-part')).toHaveText('Deel 2 van 2');
  await expect(page.locator('.xp-answer-card')).toHaveCount(0);
  await page.locator('#xp-btn-results').click();
  await expect(page.locator('.xp-answer-card')).toContainText('wandelen');
  await page.locator('#xp-btn-results').click();
  await expect(page.locator('.xp-answer-card')).toHaveCount(0);
  await expect(notes.locator('#xpn-results')).toHaveAttribute('aria-pressed', 'false');
  await notes.locator('#xpn-next').click();
  await expect(notes.locator('#xpn-end-dialog')).toBeVisible();
  await expect(page.locator('.xp-answer-card')).toHaveCount(0);
  expect(await state()).toMatchObject({ resultsVisible: false, revealCorrect: false, closedQuestions: [] });
});

test('the last slide only pages through written answers after a manual reveal', async ({ academyPage: page, academyOrigin, request }) => {
  const { openNotes, phone } = await present(page, academyOrigin, request, () => [reflection()]);
  const notes = await openNotes();
  const next = page.locator('#xp-btn-next');
  const remote = notes.locator('#xpn-next');
  await next.click();
  await expect(next).toHaveAttribute('aria-haspopup', 'dialog');
  await postAnswers(request, phone, 30);
  await expect(page.locator('.xp-vote-pill')).toHaveText('30 antwoorden', { timeout: 8000 });
  await next.click();
  await expect(page.locator('#xp-end-dialog')).toBeVisible();
  await expect(page.locator('.xp-answer-card')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.locator('#xp-btn-results').click();
  const label = page.locator('.xp-slide-part');
  await expect(label).toHaveText(/^Antwoorden 1–\d+ van 30$/, { timeout: 8000 });
  for (let i = 0; i < 8; i++) {
    const before = await label.innerText();
    if (/–30 van 30$|^Antwoord 30 van 30$/.test(before)) break;
    await expect(next).toBeEnabled();
    await expect(remote).toBeEnabled();
    await (i % 2 ? next : remote).click();
    await expect(label).not.toHaveText(before);
  }
  await expect(label).toHaveText(/–30 van 30$|^Antwoord 30 van 30$/);
  for (const control of [next, remote]) await expect(control).toHaveAttribute('aria-haspopup', 'dialog');
  await next.click();
  await expect(page.locator('#xp-end-dialog')).toBeVisible();
});

for (const timing of ['before', 'after']) {
  test('both Next buttons follow the projector width when revealing answers ' + timing + ' a poll', async ({ academyPage: page, academyOrigin, request }) => {
    const { openNotes, phone, live } = await present(page, academyOrigin, request, () => [reflection()]);
    const notes = await openNotes();
    await notes.setViewportSize({ width: 375, height: 667 });
    const next = page.locator('#xp-btn-next');
    const remote = notes.locator('#xpn-next');
    const starts = async () => (await (await request.get(live + '/presenter-state', { headers: AUTH })).json()).session.cardPages?.starts;
    // On a slow connection the reply to Show results can be the first time the beamer sees these answers.
    if (timing === 'before') await page.route(live + '/presenter-state', route => route.fulfill({ status: 304 }));
    await Promise.all([page.waitForResponse(live), next.click()]);
    await postAnswers(request, phone, 9);
    if (timing === 'after') await expect(notes.locator('#xpn-counts')).toContainText('9 antwoorden', { timeout: 8000 });
    await page.locator('#xp-btn-results').click();
    await expect(page.locator('.xp-answer-card:visible')).toHaveCount(9);
    await expect.poll(starts).toEqual([0]);
    for (const control of [next, remote]) await expect(control).toHaveAttribute('aria-haspopup', 'dialog');

    await page.locator('#xp-btn-notes').click();
    await expect(page.locator('.xp-slide-part')).toHaveText('Antwoorden 1–6 van 9');
    await expect(next).not.toHaveAttribute('aria-haspopup', 'dialog');
    await expect.poll(starts).toEqual([0, 6]);
    await remote.click();
    for (const label of [page.locator('.xp-slide-part'), notes.locator('#xpn-now .xp-slide-part')]) {
      await expect(label).toHaveText('Antwoorden 7–9 van 9');
    }
    for (const control of [next, remote]) await expect(control).toHaveAttribute('aria-haspopup', 'dialog');
    await page.locator('#xp-btn-notes').click();
    await expect.poll(starts).toEqual([0]);
    await page.setViewportSize({ width: 1280, height: 950 });
    for (const control of [next, remote]) await expect(control).not.toHaveAttribute('aria-haspopup', 'dialog');
  });
}

test('a new question quietly clears the previous answer count without projecting written answers', async ({ academyPage: page, academyOrigin, request }) => {
  const { phone } = await present(page, academyOrigin, request, steps => [reflection(), steps.find(step => step.id === 'stp_9')]);
  const status = page.locator('#xp-live-status');
  await page.locator('#xp-btn-next').click();
  await postAnswers(request, phone, 2);
  await expect(status).toHaveText('2 deelnemers, 2 antwoorden', { timeout: 10000 });
  await page.locator('#xp-btn-next').click();
  await expect(page.locator('#xp-slide-counter')).toHaveText('2 / 2');
  await expect(status).toBeEmpty();
});

for (const language of ['nl', 'de']) {
  test('all balance controls in the notes window stay clickable in ' + language, async ({ academyPage: page, academyOrigin, request }) => {
    await page.context().addCookies([{ name: 'xped-language', value: language, url: academyOrigin }]);
    const { openNotes, phone } = await present(page, academyOrigin, request,
      steps => ['stp_11', 'stp_9'].map(id => steps.find(step => step.id === id)));
    const notes = await openNotes();
    await expect(notes.locator('html')).toHaveAttribute('lang', language);
    for (const sid of ['lrn_first_01', 'lrn_second_02']) await request.get(phone + '?sid=' + sid);
    await page.locator('#xp-btn-next').click();
    await notes.locator('#xpn-spotlight').click();
    await expect(notes.locator('#xpn-another')).toBeEnabled();
    const covered = () => notes.locator('#xpn-dock button:visible').evaluateAll(buttons => {
      const rects = buttons.map(button => button.getBoundingClientRect());
      return buttons.filter((button, i) => {
        const r = rects[i];
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return r.left < 0 || r.right > innerWidth || r.top < 0 || r.bottom > innerHeight || !button.contains(hit)
          || rects.some((s, j) => i !== j && s.left < r.right && s.right > r.left && s.top < r.bottom && s.bottom > r.top);
      }).map(button => button.id);
    });
    for (const [width, height] of [[1512, 982], [1920, 1080], [320, 568], [360, 800], [1280, 720]]) {
      await notes.setViewportSize({ width, height });
      await expect.poll(covered, { message: 'Controls at ' + width }).toEqual([]);
    }
    await notes.locator('#xpn-next').click();
    await expect(page.locator('#xp-slide-counter')).toHaveText('2 / 2');
    await notes.locator('#xpn-results').click();
    await notes.locator('#xpn-reveal').click();
    await expect(notes.locator('#xpn-reveal')).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(covered).toEqual([]);
  });
}

test('a new slide starts at the top of the notes, a count update keeps the reading position', async ({ academyPage: page, academyOrigin, request }) => {
  const { openNotes, phone } = await present(page, academyOrigin, request, steps =>
    ['stp_9', 'stp_3', 'stp_11'].map((id, index) => ({
      ...steps.find(step => step.id === id),
      presenterNotes: text(Array.from({ length: 30 }, (_, i) => (index ? 'Bespreek ' : 'Lees ') + (i + 1)).join('\n')),
    })));
  const notes = await openNotes();
  await notes.setViewportSize({ width: 375, height: 667 });
  await page.locator('#xp-btn-next').click();
  await page.keyboard.press('n');
  const drawer = page.locator('#xp-notes-body');
  await expect(drawer).toContainText('Lees 1');
  await expect(notes.locator('#xpn-notes')).toContainText('Lees 1');
  for (const [index, width] of [375, 1280].entries()) {
    if (index) await notes.setViewportSize({ width, height: 720 });
    const boxes = [drawer, notes.locator(index ? '#xpn-notes' : '#xpn-main')];
    for (const box of boxes) await box.evaluate(node => { node.scrollTop = 220; });
    await request.get(phone + '?sid=lrn_reading_' + index);
    await expect(notes.locator('#xpn-counts')).toHaveText(new RegExp('^' + (index + 1) + ' '), { timeout: 8000 });
    for (const box of boxes) await expect(box).toHaveJSProperty('scrollTop', 220);
    await notes.locator('#xpn-next').click();
    await expect(page.locator('.xp-bar-row.is-correct')).toBeVisible();
    await notes.locator('#xpn-next').click();
    await expect(page.locator('#xp-slide-counter')).toHaveText((index + 2) + ' / 3');
    for (const box of boxes) await expect.soft(box).toHaveJSProperty('scrollTop', 0);
  }
});

for (const pictures of [false, true]) {
  test('only the revealed correct ' + (pictures ? 'picture' : 'choice') + ' has a spoken label', async ({ academyPage: page, academyOrigin, request }) => {
    await present(page, academyOrigin, request, steps => {
      const step = steps.find(item => item.id === 'stp_9');
      if (pictures) {
        step.blocks[0].type = 'image_choice';
        step.blocks[0].data.graded = true;
        step.blocks[0].data.options.forEach(option => { option.media = { kind: 'xped', staticPath: '/static/images/xped/xped-jan.png' }; });
      }
      return [step];
    });
    await page.locator('#xp-btn-next').click();
    await page.locator('#xp-btn-results').click();
    const row = page.locator('[data-option="opt_9_b"]');
    const stage = page.locator('#xp-stage');
    expect(await stage.ariaSnapshot()).not.toContain('Juiste antwoord');
    await page.locator('#xp-btn-reveal').click();
    await expect(row).toHaveClass(/is-correct/);
    expect(await row.ariaSnapshot()).toContain('Juiste antwoord');
    expect((await stage.ariaSnapshot()).match(/Juiste antwoord/g)).toHaveLength(1);
    await page.locator('#xp-btn-results').click();
    expect(await stage.ariaSnapshot()).not.toContain('Juiste antwoord');
  });
}

test('a missing picture has a readable alternative and leaves later pictures ready in the lobby', async ({ academyPage: page, academyOrigin, request }) => {
  const fetched = [];
  await page.route('**/expeditions/*/live-sessions', async route => {
    const response = await route.fetch();
    const data = await response.json();
    data.slides.slice(2).forEach((slide, i) => {
      slide.blocks[0].data.media = { kind: 'asset', assetId: 'ast_picture_' + (i + 3) };
    });
    await route.fulfill({ response, json: data });
  });
  await page.route('**/assets/ast_picture_*', route => {
    const name = route.request().url().split('/').pop();
    fetched.push(name);
    return name === 'ast_picture_3' ? route.fulfill({ status: 404 }) : route.fulfill({ path: 'static/images/xped/xped-beeldmerk-kleur.webp' });
  });
  const alternative = 'Twee mensen overleggen aan een tafel.';
  await present(page, academyOrigin, request, steps => {
    const picture = steps.find(step => step.id === 'stp_2').blocks.find(block => block.type === 'image');
    const later = [3, 4, 5].map(i => ({
      id: 'stp_picture_' + i, title: text('Afbeelding ' + i),
      blocks: [{ ...picture, id: 'blk_picture_' + i, data: { ...picture.data, alt: text(alternative), decorative: false } }],
    }));
    return [steps[0], steps.find(step => step.id === 'stp_3'), ...later];
  });
  await expect.poll(() => fetched.slice(), { timeout: 7000 }).toEqual(['ast_picture_3', 'ast_picture_4', 'ast_picture_5']);
  for (let i = 0; i < 3; i++) await page.locator('#xp-btn-next').click();
  await expect(page.locator('.xp-bar-row.is-correct')).toBeVisible();
  await page.locator('#xp-btn-next').click();
  await expect(page.getByText(alternative, { exact: true })).toBeVisible();
  await expect(page.locator('#xp-stage img')).toHaveCount(0);
  await page.locator('#xp-btn-next').click();
  await expect.poll(() => page.locator('#xp-stage img').evaluate(img => img.naturalWidth)).toBeGreaterThan(0);
});
