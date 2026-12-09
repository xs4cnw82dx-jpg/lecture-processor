const { test, expect } = require('./helpers/academy-service');

const AUTH = { Authorization: 'Bearer academy-preview-token' };

async function createCourse(request, origin, change = () => {}) {
  const { expedition: starter } = await (await request.get(origin + '/api/academy/starters/wij-teams-live', { headers: AUTH })).json();
  change(starter);
  const { expedition } = await (await request.post(origin + '/api/elearning/expeditions', { headers: AUTH, data: starter })).json();
  return { expedition, order: expedition.modules.flatMap(module => module.steps.map(step => step.id)) };
}

// The editor's preview of the course, opened on this step.
async function openPreview(page, origin, request, stepId, size = { width: 1440, height: 900 }) {
  const course = await createCourse(request, origin);
  await page.setViewportSize(size);
  await page.goto(origin + '/expedities/' + course.expedition.id + '/bewerken');
  await page.locator('.el-step-row').nth(course.order.indexOf(stepId)).click();
  await page.getByRole('tab', { name: 'Voorbeeld', exact: true }).click();
  return course;
}

const preview = page => page.locator('#el-preview-container');
const stepTitle = page => preview(page).locator('.xped-step-title');
const slideCounter = page => preview(page).locator('.xp-slide-counter');
const titleOf = (course, stepId) => course.expedition.modules.flatMap(module => module.steps).find(step => step.id === stepId).title.nl;

/* After the change `action` makes in the page, every frame for `ms`: where the parts named in `selectors` stand,
   measured from the slide, so the slide's own fade-in movement does not count. */
function framesAfter(page, action, selectors, ms = 900) {
  return page.evaluate(({ action, selectors, ms }) => new Promise(resolve => {
    const frames = [];
    const start = performance.now();
    const channel = new MessageChannel();
    let count = 0;
    // Measured after each frame is drawn, with what that frame drew.
    channel.port1.onmessage = () => {
      const slide = document.querySelector('.xp-canvas .xp-slide');
      if (slide && !slide.sampled) slide.sampled = ++count;
      const origin = slide && slide.getBoundingClientRect();
      const rects = {};
      for (const [name, selector] of Object.entries(selectors)) {
        const node = slide && slide.querySelector(selector);
        const box = node && node.getBoundingClientRect();
        rects[name] = box ? [box.left - origin.left, box.top - origin.top, box.width, box.height] : null;
      }
      const pictures = slide ? [...slide.querySelectorAll('img')] : [];
      frames.push({
        slide: slide ? slide.sampled : 0,
        shown: !!slide && getComputedStyle(slide).visibility === 'visible',
        pictures: pictures.every(img => img.complete && img.naturalWidth > 0),
        rects,
      });
    };
    const tick = () => {
      channel.port2.postMessage(0);
      if (performance.now() - start < ms) requestAnimationFrame(tick);
      else setTimeout(() => resolve(frames), 50);
    };
    if (action === 'next') (document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
    requestAnimationFrame(tick);
  }), { action, selectors, ms });
}

// The first frame in which the new slide can be seen already has the place and size every part keeps.
function expectFinalFromFirstFrame(frames, names) {
  const last = frames[frames.length - 1];
  const shown = frames.filter(frame => frame.slide === last.slide && frame.shown);
  expect(shown.length).toBeGreaterThan(5);
  expect(shown[0].pictures).toBe(true);
  for (const name of names) {
    expect(last.rects[name], name).not.toBeNull();
    shown.forEach(frame => frame.rects[name].forEach((value, index) => {
      expect(Math.abs(value - last.rects[name][index]), name + ' in frame ' + frames.indexOf(frame)).toBeLessThanOrEqual(1);
    }));
  }
}

test('the arrow keys turn the preview after a switch is chosen with the mouse', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await openPreview(page, academyOrigin, request, 'stp_2');
  const order = course.order;
  await page.getByRole('radio', { name: 'Beamer (16:9)' }).click();
  await expect(slideCounter(page)).toHaveText((order.indexOf('stp_2') + 1) + ' / ' + order.length);
  // The preview has the focus now, so the arrow keys do what "Volgende" and "Vorige" do.
  await expect(preview(page)).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(slideCounter(page)).toHaveText((order.indexOf('stp_3') + 1) + ' / ' + order.length);
  await page.keyboard.press('PageDown');
  await expect(slideCounter(page)).toHaveText((order.indexOf('stp_4') + 1) + ' / ' + order.length);
  await page.keyboard.press('PageUp');
  await page.keyboard.press('ArrowLeft');
  await expect(slideCounter(page)).toHaveText((order.indexOf('stp_2') + 1) + ' / ' + order.length);
  await expect(page.getByRole('radio', { name: 'Beamer (16:9)' })).toHaveAttribute('aria-checked', 'true');

  await page.getByRole('radio', { name: 'Breed' }).click();
  await page.keyboard.press('ArrowRight');
  await expect(stepTitle(page)).toHaveText(titleOf(course, 'stp_3'));
  await page.getByRole('radio', { name: 'Donker' }).click();
  await page.keyboard.press('ArrowRight');
  await expect(stepTitle(page)).toHaveText(titleOf(course, 'stp_4'));
  await page.getByRole('radio', { name: 'Licht' }).click();
  await page.keyboard.press('ArrowLeft');
  await expect(stepTitle(page)).toHaveText(titleOf(course, 'stp_3'));
  await expect(page.getByRole('radio', { name: 'Licht' })).toHaveAttribute('aria-checked', 'true');

  // From the start page the arrow goes to the first step, and from the closing page back to the last one.
  await page.getByRole('radio', { name: 'Startpagina' }).click();
  await expect(stepTitle(page)).toHaveCount(0);
  await page.keyboard.press('ArrowRight');
  await expect(stepTitle(page)).toHaveText(titleOf(course, order[0]));
  await page.getByRole('radio', { name: 'Afrondingspagina' }).click();
  await expect(preview(page).locator('.xped-completion-card')).toBeVisible();
  await page.keyboard.press('ArrowLeft');
  await expect(preview(page).locator('.xped-completion-card')).toHaveCount(0);
  await expect(stepTitle(page)).toHaveText(titleOf(course, order[order.length - 1]));
  await page.getByRole('radio', { name: 'Huidige stap' }).click();
  await expect(stepTitle(page)).toHaveText(titleOf(course, 'stp_2'));
  await page.keyboard.press('ArrowRight');
  await expect(stepTitle(page)).toHaveText(titleOf(course, 'stp_3'));

  // On the phone the arrows turn the presentation, also once the participant's page has taken the focus.
  await page.getByRole('radio', { name: 'Telefoon' }).click();
  const phone = page.frameLocator('.ac-phone-device iframe');
  await expect(phone.locator('body')).toContainText('Meer pijn betekent altijd meer schade');
  await page.keyboard.press('ArrowRight');
  await expect(phone.locator('body')).toContainText(titleOf(course, 'stp_4'));
  await page.keyboard.press('ArrowLeft');
  await expect(phone.locator('body')).toContainText('Meer pijn betekent altijd meer schade');
  // A participant on their own turns their own pages with the same keys.
  await page.getByRole('button', { name: 'Zelf volgen' }).click();
  await expect(phone.locator('.xped-step-title')).toHaveText(titleOf(course, 'stp_3'));
  await page.keyboard.press('ArrowRight');
  await expect(phone.locator('.xped-step-title')).toHaveText(titleOf(course, 'stp_4'));
  await page.keyboard.press('ArrowRight');
  await expect(phone.locator('.xped-step-title')).toHaveText(titleOf(course, 'stp_4b'));
  await page.keyboard.press('ArrowLeft');
  await expect(phone.locator('.xped-step-title')).toHaveText(titleOf(course, 'stp_4'));
});

test('from the keyboard the arrow keys keep moving between the switches above the preview', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await openPreview(page, academyOrigin, request, 'stp_2');
  await page.getByRole('radio', { name: 'Huidige stap' }).focus();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('radio', { name: 'Breed' })).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('radio', { name: 'Telefoon' })).toBeFocused();
  await expect(page.getByRole('radio', { name: 'Telefoon' })).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('radio', { name: 'Beamer (16:9)' })).toBeFocused();
  await expect(slideCounter(page)).toHaveText((course.order.indexOf('stp_2') + 1) + ' / ' + course.order.length);
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await expect(page.getByRole('radio', { name: 'Breed' })).toHaveAttribute('aria-checked', 'true');
  await expect(stepTitle(page)).toHaveText(titleOf(course, 'stp_2'));
  // Choosing with Enter keeps the focus on the choice as well.
  await page.keyboard.press('Tab');
  await expect(page.getByRole('radio', { name: 'Licht' })).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('radio', { name: 'Donker' })).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(page.getByRole('radio', { name: 'Licht' })).toHaveAttribute('aria-checked', 'true');
  await expect(stepTitle(page)).toHaveText(titleOf(course, 'stp_2'));
});

test('the arrow keys stay in a text field and in the numbers of a scale', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await openPreview(page, academyOrigin, request, 'stp_1');
  await page.getByRole('radio', { name: 'Breed' }).click();
  const field = preview(page).getByRole('textbox').first();
  await field.fill('rust');
  await field.press('ArrowLeft');
  await field.press('ArrowLeft');
  await field.press('ArrowRight');
  await expect(stepTitle(page)).toHaveText(titleOf(course, 'stp_1'));
  expect(await field.evaluate(input => input.selectionStart)).toBe(3);

  await page.getByRole('tab', { name: 'Maken' }).click();
  await page.locator('.el-step-row').nth(course.order.indexOf('stp_13')).click();
  await page.getByRole('tab', { name: 'Voorbeeld', exact: true }).click();
  const numbers = preview(page).locator('.xped-number');
  await numbers.nth(3).click();
  await expect(numbers.nth(3)).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('ArrowRight');
  await expect(numbers.nth(4)).toHaveAttribute('aria-checked', 'true');
  await expect(numbers.nth(4)).toBeFocused();
  await expect(stepTitle(page)).toHaveText(titleOf(course, 'stp_13'));
  // Outside the question the keys turn the page again.
  await preview(page).locator('.xped-step-title').click();
  await page.keyboard.press('ArrowRight');
  await expect(stepTitle(page)).toHaveText(titleOf(course, 'stp_14'));
});

test('on the beamer the arrow keys turn the pages of the answers before the slide, as "Volgende" does', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await openPreview(page, academyOrigin, request, 'stp_over');
  await page.getByRole('radio', { name: 'Beamer (16:9)' }).click();
  await page.getByRole('button', { name: 'Toon voorbeeldresultaten' }).click();
  const label = preview(page).locator('.xp-slide-part');
  await expect(label).toHaveText(/^Vra(ag|gen) 1/);
  const first = await preview(page).locator('.xp-profile-question:not([hidden]) h3').first().textContent();
  await page.keyboard.press('ArrowRight');
  await expect(label).not.toHaveText(/^Vra(ag|gen) 1/);
  await expect(preview(page).locator('.xp-profile-question:not([hidden]) h3').first()).not.toHaveText(first);
  await expect(slideCounter(page)).toHaveText((course.order.indexOf('stp_over') + 1) + ' / ' + course.order.length);
  await page.keyboard.press('ArrowLeft');
  await expect(label).toHaveText(/^Vra(ag|gen) 1/);
  await expect(slideCounter(page)).toHaveText((course.order.indexOf('stp_over') + 1) + ' / ' + course.order.length);
});

test('a balance slide stands in its final size from its first frame, also when the real answer count follows', async ({ academyPage: page, academyOrigin, request }) => {
  const { expedition, order } = await createCourse(request, academyOrigin, starter => {
    const step = starter.modules.flatMap(module => module.steps).find(item => item.id === 'stp_11');
    step.title = { nl: 'Samen oefenen met de weegschaal', en: '', de: '' };
    step.blocks[0].data.title = { nl: 'Oefening met de groep: wat maakt het verschil?', en: '', de: '' };
  });
  const balance = expedition.modules.flatMap(module => module.steps).find(item => item.id === 'stp_11').blocks[0].id;
  // The server answers a moment later, with one answer on the scale, as in a room where someone answered.
  await page.route(url => url.pathname.startsWith('/api/elearning/live-sessions/'), async route => {
    const response = await route.fetch();
    if (response.status() !== 200) return route.fulfill({ response });
    const json = await response.json();
    if (json.session) json.aggregates = { ...json.aggregates, [balance]: { ...(json.aggregates || {})[balance], count: 1 } };
    await new Promise(resolve => setTimeout(resolve, 150));
    await route.fulfill({ response, json });
  });
  for (const size of [{ width: 1512, height: 982 }, { width: 1920, height: 1080 }, { width: 1280, height: 720 }]) {
    await page.setViewportSize(size);
    await page.goto(academyOrigin + '/expedities/' + expedition.id + '/presenteren');
    await expect(page.locator('.xp-qr-code-big, .xp-slide').first()).toBeVisible();
    const code = (await (await request.get(academyOrigin + '/api/elearning/expeditions/' + expedition.id + '/live-sessions', { headers: AUTH })).json()).session.code;
    await request.patch(academyOrigin + '/api/elearning/live-sessions/' + code, { headers: AUTH, data: { currentSlideIndex: order.indexOf('stp_10') + 1 } });
    await expect(page.locator('#xp-slide-counter')).toHaveText(new RegExp('^' + (order.indexOf('stp_10') + 1) + ' /'), { timeout: 8000 });
    const frames = await framesAfter(page, 'next', { stage: '.xp-balance-drawing', dark: '.xp-balance-drawing svg > rect', question: '.xp-live-question', title: '.xp-slide-title' }, 1200);
    await expect(page.locator('.xp-vote-pill')).toHaveText('1 antwoord');
    expectFinalFromFirstFrame(frames, ['stage', 'dark', 'question', 'title']);
    // The dark scale fills its room from side to side.
    const { stage, dark } = frames[frames.length - 1].rects;
    expect(Math.abs(dark[0] - stage[0])).toBeLessThanOrEqual(1);
    expect(Math.abs(dark[2] - stage[2])).toBeLessThanOrEqual(1);
    await request.patch(academyOrigin + '/api/elearning/live-sessions/' + code, { headers: AUTH, data: { status: 'ended' } });
  }
});

test('a picture slide and a drawing slide stand in their final place from their first frame', async ({ academyPage: page, academyOrigin, request }) => {
  // The pictures arrive a moment after the slide asks for them, as over a real connection.
  await page.route('**/static/images/xped/**', async route => {
    await new Promise(resolve => setTimeout(resolve, 250));
    await route.continue();
  });
  for (const size of [{ width: 1920, height: 1080 }, { width: 1280, height: 720 }]) {
    await openPreview(page, academyOrigin, request, 'stp_over', size);
    await page.getByRole('radio', { name: 'Beamer (16:9)' }).click();
    await expect(preview(page).locator('.xp-slide')).toBeVisible();
    // A picture beside text.
    let frames = await framesAfter(page, 'next', { title: '.xp-slide-title', picture: 'img', text: '.xped-richtext-body' });
    expectFinalFromFirstFrame(frames, ['title', 'picture', 'text']);
    await page.keyboard.press('ArrowRight');
    await expect(preview(page).locator('.xp-slide-title')).toHaveText('Fabel of feit');
    // A drawing with its title.
    frames = await framesAfter(page, 'next', { title: '.xp-slide-title', drawing: '.xped-custom-svg-art' });
    expectFinalFromFirstFrame(frames, ['title', 'drawing']);
  }
});
