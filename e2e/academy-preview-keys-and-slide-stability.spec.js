const { test, expect } = require('./helpers/academy-service');

const AUTH = { Authorization: 'Bearer academy-preview-token' };

async function createCourse(request, origin, change = () => {}) {
  const { expedition: starter } = await (await request.get(origin + '/api/academy/starters/wij-teams-live', { headers: AUTH })).json();
  change(starter);
  const { expedition } = await (await request.post(origin + '/api/elearning/expeditions', { headers: AUTH, data: starter })).json();
  return { expedition, order: expedition.modules.flatMap(module => module.steps.map(step => step.id)) };
}

// The editor's preview of the course, opened on this step. The starter is a presentation; `kind` makes it another type.
async function openPreview(page, origin, request, stepId, size = { width: 1440, height: 900 }, kind = 'presentation') {
  const course = await createCourse(request, origin, starter => { starter.deliveryMode = kind; });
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

/* Where the parts named in `selectors` stand, measured from the slide, so the slide's own fade-in movement does not
   count. With `next`, first goes to the next slide and measures every frame for `ms`, after each frame is drawn. */
function framesAfter(page, action, selectors, ms = 900) {
  return page.evaluate(({ action, selectors, ms }) => new Promise(resolve => {
    const frames = [];
    const start = performance.now();
    const channel = new MessageChannel();
    let count = 0;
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
      const style = slide && getComputedStyle(slide);
      frames.push({
        t: performance.now() - start,
        slide: slide ? slide.sampled : 0,
        shown: !!style && style.visibility === 'visible',
        opacity: style ? Number(style.opacity) : 0,
        pictures: pictures.every(img => img.complete && img.naturalWidth > 0),
        rects,
      });
      if (action !== 'next') resolve(frames);
    };
    const tick = () => {
      channel.port2.postMessage(0);
      if (action === 'next' && performance.now() - start < ms) requestAnimationFrame(tick);
      else if (action === 'next') setTimeout(() => resolve(frames), 50);
    };
    if (action === 'next') (document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
    requestAnimationFrame(tick);
  }), { action, selectors, ms });
}

// From the first frame of the new slide on, every part stands where it stands in `final`, within a pixel.
function expectFinalFromFirstFrame(frames, names, final = frames[frames.length - 1]) {
  const shown = frames.filter(frame => frame.slide === final.slide);
  expect(shown.length).toBeGreaterThan(5);
  expect(shown[0].shown).toBe(true);
  for (const name of names) {
    expect(final.rects[name], name).not.toBeNull();
    shown.forEach(frame => frame.rects[name].forEach((value, index) => {
      expect(Math.abs(value - final.rects[name][index]), name + ' in frame ' + frames.indexOf(frame)).toBeLessThanOrEqual(1);
    }));
  }
}

/* A page for a check of what the browser keeps in memory. Playwright's own routing turns the browser's caches off,
   so this page has none: it signs in as the other tests do, and the network is watched and slowed through the
   browser's protocol, which leaves the caches on. Pictures are counted and delayed by `delay` ms each. */
async function pageWithCaches(browser, origin, delay) {
  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  const page = await context.newPage();
  await page.addInitScript(({ uid, email, token }) => {
    let app;
    const user = { uid, email, emailVerified: true, getIdToken: async () => token };
    const auth = { currentUser: user, onAuthStateChanged(cb) { queueMicrotask(() => cb(this.currentUser)); return () => {}; } };
    window.firebase = { app() { if (!app) throw Error('Not initialized'); return app; }, initializeApp(options) { app = { options }; return app; }, auth: () => auth };
  }, { uid: 'studio-owner', email: 'studio@example.test', token: 'academy-preview-token' });
  // The paths of the pictures that the page itself has decoded.
  await page.addInitScript(() => {
    window.decodedPictures = new Set();
    const decode = HTMLImageElement.prototype.decode;
    HTMLImageElement.prototype.decode = function () {
      return decode.call(this).then(result => {
        window.decodedPictures.add(new URL(this.src).pathname);
        return result;
      });
    };
  });
  const asked = new Map();
  let slowed = 0;
  const cdp = await context.newCDPSession(page);
  await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
  cdp.on('Fetch.requestPaused', async ({ requestId, request }) => {
    const url = new URL(request.url);
    const picture = url.origin === origin && url.pathname.startsWith('/static/images/xped/') && request.method === 'GET';
    if (picture) {
      asked.set(url.pathname, (asked.get(url.pathname) || 0) + 1);
      slowed++;
    }
    try {
      if (url.origin !== origin) return await cdp.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
      if (picture) await new Promise(resolve => setTimeout(resolve, delay));
      await cdp.send('Fetch.continueRequest', { requestId });
    } catch (_) { /* The page closed meanwhile. */ } finally {
      if (picture) slowed--;
    }
  });
  // Every picture the page asked for has been let through, and a question the page sends now goes after all of
  // the page's earlier ones, so a picture asked for before it has been counted.
  const settled = async () => {
    await expect.poll(() => slowed).toBe(0);
    expect(await page.evaluate(async () => (await fetch('/healthz')).ok)).toBe(true);
  };
  return { page, context, settled, asked: path => asked.get(path) || 0, total: () => [...asked.values()].reduce((sum, n) => sum + n, 0) };
}

// Until the page has received this picture and decoded it, as it does before the slide that shows it.
async function untilDecoded(page, picture) {
  await expect.poll(() => page.evaluate(name => window.decodedPictures.has(name), picture), { timeout: 10000 }).toBe(true);
}

// In the first frame after the step to the next slide: whether all its pictures are there.
function picturesInFirstFrame(page) {
  return page.evaluate(() => new Promise((resolve, reject) => {
    // The presenter checks for a first vote before leaving an empty question.
    // Sample the very first frame with the new counter, without waiting for any image.
    const counter = document.getElementById('xp-slide-counter');
    const previous = counter?.textContent;
    const start = performance.now();
    (document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
    requestAnimationFrame(function sample() {
      if (counter && counter.textContent === previous) {
        if (performance.now() - start > 1000) return reject(new Error('Presenter did not advance from ' + previous));
        return requestAnimationFrame(sample);
      }
      const pictures = [...document.querySelectorAll('.xp-canvas .xp-slide img')];
      resolve({ count: pictures.length, complete: pictures.every(img => img.complete && img.naturalWidth > 0) });
    });
  }));
}

test('the arrow keys turn the preview after a switch is chosen with the mouse', async ({ academyPage: page, academyOrigin, request }) => {
  // A course for both: people follow it on their own and it is presented.
  const course = await openPreview(page, academyOrigin, request, 'stp_2', undefined, 'hybrid');
  const order = course.order;
  await page.getByRole('radio', { name: 'Tijdens de presentatie' }).click();
  await expect(page.getByRole('radio', { name: 'Beamer (16:9)' })).toHaveAttribute('aria-checked', 'true');
  await expect(slideCounter(page)).toHaveText((order.indexOf('stp_2') + 1) + ' / ' + order.length);
  // The preview has the focus now, so the arrow keys do what "Volgende" and "Vorige" do. It says what it shows,
  // and it is no control of its own, so the keys draw no ring around it.
  await expect(preview(page)).toBeFocused();
  await expect(preview(page)).toHaveAttribute('aria-label', 'Deelnemersvoorbeeld op de beamer (16:9)');
  await page.keyboard.press('ArrowRight');
  await expect(slideCounter(page)).toHaveText((order.indexOf('stp_3') + 1) + ' / ' + order.length);
  await expect(preview(page)).toHaveCSS('outline-style', 'none');
  await page.keyboard.press('PageDown');
  await expect(slideCounter(page)).toHaveText((order.indexOf('stp_4') + 1) + ' / ' + order.length);
  await page.keyboard.press('PageUp');
  await page.keyboard.press('ArrowLeft');
  await expect(slideCounter(page)).toHaveText((order.indexOf('stp_2') + 1) + ' / ' + order.length);
  // From the waiting screen the arrow goes to the first slide, and from the closing screen back to the last one.
  await page.getByRole('radio', { name: 'Wachtscherm' }).click();
  await expect(preview(page).locator('.xp-lobby')).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(slideCounter(page)).toHaveText('1 / ' + order.length);
  await page.getByRole('radio', { name: 'Afsluiting' }).click();
  await expect(preview(page).locator('.xp-ended')).toBeVisible();
  await page.keyboard.press('ArrowLeft');
  await expect(slideCounter(page)).toHaveText(order.length + ' / ' + order.length);
  await page.getByRole('radio', { name: 'Huidige stap' }).click();
  await expect(slideCounter(page)).toHaveText((order.indexOf('stp_2') + 1) + ' / ' + order.length);

  await page.getByRole('radio', { name: 'Zelf volgen' }).click();
  await expect(page.getByRole('radio', { name: 'Laptop' })).toHaveAttribute('aria-checked', 'true');
  await expect(preview(page)).toHaveAttribute('aria-label', 'Deelnemersvoorbeeld op een laptop');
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

  // A participant on their own turns their own pages on the phone with the same keys, from the same step.
  await page.getByRole('radio', { name: 'Telefoon' }).click();
  await expect(preview(page)).toHaveAttribute('aria-label', 'Deelnemersvoorbeeld op telefoonbreedte');
  const phone = page.frameLocator('.ac-phone-device iframe');
  await expect(phone.locator('.xped-step-title')).toHaveText(titleOf(course, 'stp_3'));
  await page.keyboard.press('ArrowRight');
  await expect(phone.locator('.xped-step-title')).toHaveText(titleOf(course, 'stp_4'));
  await page.keyboard.press('ArrowRight');
  await expect(phone.locator('.xped-step-title')).toHaveText(titleOf(course, 'stp_4b'));
  await page.keyboard.press('ArrowLeft');
  await expect(phone.locator('.xped-step-title')).toHaveText(titleOf(course, 'stp_4'));
  // The laptop goes on where the phone is.
  await page.getByRole('radio', { name: 'Laptop' }).click();
  await expect(stepTitle(page)).toHaveText(titleOf(course, 'stp_4'));

  // During the presentation the arrows turn the presentation on the phone, also once the participant's page has the focus.
  await page.getByRole('radio', { name: 'Tijdens de presentatie' }).click();
  await page.getByRole('radio', { name: 'Telefoon' }).click();
  await phone.getByRole('button', { name: 'Doe mee' }).click();
  await expect(phone.locator('body')).toContainText(titleOf(course, 'stp_4'));
  await page.keyboard.press('ArrowLeft');
  await expect(phone.locator('body')).toContainText('Meer pijn betekent altijd meer schade');
  await page.keyboard.press('ArrowRight');
  await expect(phone.locator('body')).toContainText(titleOf(course, 'stp_4'));
});

test('the preview opened with the mouse turns its slides with the arrow keys at once; from the keyboard the tab keeps the focus', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await openPreview(page, academyOrigin, request, 'stp_2', undefined, 'elearning');
  await expect(preview(page)).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(stepTitle(page)).toHaveText(titleOf(course, 'stp_3'));
  await expect(preview(page)).toHaveCSS('outline-style', 'none');
  await page.getByRole('tab', { name: 'Maken' }).click();
  const tab = page.getByRole('tab', { name: 'Voorbeeld', exact: true });
  await tab.focus();
  await page.keyboard.press('Enter');
  await expect(tab).toHaveAttribute('aria-selected', 'true');
  await expect(tab).toBeFocused();
  await expect(stepTitle(page)).toHaveText(titleOf(course, 'stp_2'));
});

test('from the keyboard the arrow keys keep moving between the switches above the preview', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await openPreview(page, academyOrigin, request, 'stp_2', undefined, 'hybrid');
  await page.getByRole('radio', { name: 'Huidige stap' }).focus();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('radio', { name: 'Laptop' })).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('radio', { name: 'Telefoon' })).toBeFocused();
  await expect(page.getByRole('radio', { name: 'Telefoon' })).toHaveAttribute('aria-checked', 'true');
  // On their own there is no beamer: the keys go round the two sizes there are.
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('radio', { name: 'Laptop' })).toBeFocused();
  await expect(page.getByRole('radio', { name: 'Laptop' })).toHaveAttribute('aria-checked', 'true');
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
  // The situation is chosen the same way, and keeps the focus.
  await page.getByRole('radio', { name: 'Zelf volgen' }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('radio', { name: 'Tijdens de presentatie' })).toBeFocused();
  await expect(page.getByRole('radio', { name: 'Tijdens de presentatie' })).toHaveAttribute('aria-checked', 'true');
  await expect(slideCounter(page)).toHaveText((course.order.indexOf('stp_2') + 1) + ' / ' + course.order.length);
});

test('the arrow keys stay in a text field and in the numbers of a scale', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await openPreview(page, academyOrigin, request, 'stp_1', undefined, 'elearning');
  await expect(page.getByRole('radio', { name: 'Laptop' })).toHaveAttribute('aria-checked', 'true');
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
  // A question of the beamer still on its way when the test ends is let go.
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

test('a picture still on its way has its final room from the first frame, and a drawing slide stands still', async ({ academyPage: page, academyOrigin, request }) => {
  for (const size of [{ width: 1920, height: 1080 }, { width: 1280, height: 720 }]) {
    // This picture only arrives when the test lets it, long after its slide is shown.
    let arrive;
    const held = new Promise(resolve => { arrive = resolve; });
    await page.route('**/static/images/xped/xped-arts*', async route => {
      await held;
      await route.continue();
    });
    await openPreview(page, academyOrigin, request, 'stp_over', size);
    await page.getByRole('radio', { name: 'Beamer (16:9)' }).click();
    await expect(preview(page).locator('.xp-slide')).toBeVisible();
    const parts = { title: '.xp-slide-title', picture: 'img', text: '.xped-richtext-body' };
    const frames = await framesAfter(page, 'next', parts);
    expect(frames[0].pictures).toBe(false);
    arrive();
    await expect(preview(page).locator('.xp-slide img')).toHaveJSProperty('complete', true);
    await expect.poll(() => preview(page).locator('.xp-slide img').evaluate(img => img.naturalWidth)).toBeGreaterThan(0);
    const [final] = await framesAfter(page, 'measure', parts);
    expectFinalFromFirstFrame(frames, Object.keys(parts), { ...final, slide: frames[frames.length - 1].slide });
    await page.unroute('**/static/images/xped/xped-arts*');
    await page.keyboard.press('ArrowRight');
    await expect(preview(page).locator('.xp-slide-title')).toHaveText('Fabel of feit');
    // A drawing with its title.
    expectFinalFromFirstFrame(await framesAfter(page, 'next', { title: '.xp-slide-title', drawing: '.xped-custom-svg-art' }), ['title', 'drawing']);
  }
});

test('a slide is shown at once, with its usual fade, while a picture of it never arrives', async ({ academyPage: page, academyOrigin, request }) => {
  const { expedition, order } = await createCourse(request, academyOrigin);
  await page.route('**/static/images/xped/xped-arts*', () => new Promise(() => {}));
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(academyOrigin + '/expedities/' + expedition.id + '/presenteren');
  await expect(page.locator('.xp-qr-code-big')).toBeVisible();
  const code = (await (await request.get(academyOrigin + '/api/elearning/expeditions/' + expedition.id + '/live-sessions', { headers: AUTH })).json()).session.code;
  await request.patch(academyOrigin + '/api/elearning/live-sessions/' + code, { headers: AUTH, data: { currentSlideIndex: order.indexOf('stp_over') + 1 } });
  await expect(page.locator('#xp-slide-counter')).toHaveText(new RegExp('^' + (order.indexOf('stp_over') + 1) + ' /'), { timeout: 8000 });
  const frames = await framesAfter(page, 'next', { title: '.xp-slide-title', picture: 'img' }, 500);
  const slide = frames[frames.length - 1].slide;
  const shown = frames.filter(frame => frame.slide === slide);
  expect(shown[0].shown).toBe(true);
  expect(shown.every(frame => frame.shown && !frame.pictures)).toBe(true);
  // The fade ends as it always does, without the picture.
  expect(shown.find(frame => frame.opacity === 1).t).toBeLessThan(1000);
  await expect(page.locator('.xp-slide-title')).toHaveText(titleOf({ expedition }, 'stp_2'));
});

test('a picture that was fetched before its slide is there in the first frame, without asking for it again', async ({ browser, academyOrigin, request }) => {
  const { expedition, order } = await createCourse(request, academyOrigin);
  const picture = '/static/images/xped/xped-arts.webp';
  // The editor's beamer preview fetches the pictures of the next steps while one step is shown.
  const editor = await pageWithCaches(browser, academyOrigin, 800);
  try {
    await editor.page.goto(academyOrigin + '/expedities/' + expedition.id + '/bewerken');
    await editor.page.locator('.el-step-row').nth(order.indexOf('stp_over')).click();
    await editor.page.getByRole('tab', { name: 'Voorbeeld', exact: true }).click();
    await editor.page.getByRole('radio', { name: 'Beamer (16:9)' }).click();
    await expect.poll(() => editor.asked(picture)).toBeGreaterThan(0);
    await untilDecoded(editor.page, picture);
    const before = editor.asked(picture);
    expect(await picturesInFirstFrame(editor.page)).toEqual({ count: 1, complete: true });
    await editor.settled();
    expect(editor.asked(picture)).toBe(before);
  } finally {
    await editor.context.close();
  }
  // So does the presenter, from the start screen on.
  const presenter = await pageWithCaches(browser, academyOrigin, 800);
  try {
    await presenter.page.goto(academyOrigin + '/expedities/' + expedition.id + '/presenteren');
    await expect(presenter.page.locator('.xp-qr-code-big')).toBeVisible();
    const code = (await (await request.get(academyOrigin + '/api/elearning/expeditions/' + expedition.id + '/live-sessions', { headers: AUTH })).json()).session.code;
    await request.patch(academyOrigin + '/api/elearning/live-sessions/' + code, { headers: AUTH, data: { currentSlideIndex: order.indexOf('stp_over') + 1 } });
    await expect(presenter.page.locator('#xp-slide-counter')).toHaveText(new RegExp('^' + (order.indexOf('stp_over') + 1) + ' /'), { timeout: 8000 });
    await expect.poll(() => presenter.asked(picture)).toBeGreaterThan(0);
    await untilDecoded(presenter.page, picture);
    const before = presenter.asked(picture);
    expect(await picturesInFirstFrame(presenter.page)).toEqual({ count: 1, complete: true });
    await presenter.settled();
    expect(presenter.asked(picture)).toBe(before);
    await request.patch(academyOrigin + '/api/elearning/live-sessions/' + code, { headers: AUTH, data: { status: 'ended' } });
  } finally {
    await presenter.context.close();
  }
});

test('the presenter fetches no pictures for later once the session has ended', async ({ browser, academyOrigin, request }) => {
  const { expedition } = await createCourse(request, academyOrigin);
  // Slow pictures, so the rest of the course is still being fetched when the session ends.
  const presenter = await pageWithCaches(browser, academyOrigin, 1000);
  try {
    await presenter.page.clock.install();
    await presenter.page.goto(academyOrigin + '/expedities/' + expedition.id + '/presenteren');
    await expect(presenter.page.locator('.xp-qr-code-big')).toBeVisible();
    await expect.poll(() => presenter.asked('/static/images/xped/xped-arts.webp'), { timeout: 10000 }).toBeGreaterThan(0);
    await presenter.page.locator('#xp-btn-end').click();
    await presenter.page.locator('#xp-end-confirm').click();
    await expect(presenter.page.locator('.xp-ended-title')).toBeVisible();
    const asked = presenter.total();
    // Pictures asked for before the end still arrive. After each, the page has its quiet moments and timers again.
    for (let round = 0; round < 3; round++) {
      await presenter.settled();
      await presenter.page.clock.runFor(10_000);
    }
    await presenter.settled();
    expect(presenter.total()).toBe(asked);
  } finally {
    await presenter.context.close();
  }
});
