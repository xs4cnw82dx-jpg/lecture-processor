const { test, expect } = require('@playwright/test');
const Model = require('../static/js/elearning-model.js');

const coursePath = '/elearning/p/synthetic-route';
const apiPath = '**/api/elearning/public/synthetic-route';

async function openCourse(page, course = Model.createExpeditionPreset('showcase', 'Op weg met pijn'), query = '?lang=nl') {
  await page.route(apiPath, route => route.fulfill({ json: { expedition: course } }));
  await page.route(apiPath + '/responses', route => route.fulfill({ json: { ok: true } }));
  await page.goto(coursePath + query);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Op weg met pijn');
}

async function chooseSharing(page, choice = 'share', lang = 'nl') {
  await page.getByRole('radio', { name: new RegExp(Model.ui(lang, choice === 'share' ? 'consentShare' : 'consentPrivate')) }).check();
  await page.getByRole('button', { name: Model.ui(lang, 'next'), exact: true }).click();
}

test('phone route fits below the course introduction and reading controls work with a keyboard', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openCourse(page);
  await expect(page.locator('.xped-journey-card').first()).toBeInViewport();
  await page.locator('.xped-hero-cta-row button').click();
  await expect(page.getByRole('main')).toBeFocused();
  const title = page.getByRole('heading', { level: 1 });
  const getSize = () => title.evaluate(el => parseFloat(getComputedStyle(el).fontSize));
  const defaultSize = await getSize();
  const comfort = page.getByRole('button', { name: 'Leescomfort' });
  await comfort.click();
  await page.getByRole('button', { name: 'Grotere tekst' }).click();
  expect(await getSize()).toBeGreaterThan(defaultSize);
  await page.keyboard.press('Escape');
  await expect(comfort).toBeFocused();
  await expect(comfort).toHaveAttribute('aria-expanded', 'false');
  await page.getByRole('button', { name: 'Route', exact: true }).click();
  const heading = await title.innerText();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(title).toHaveText(heading);
  await page.getByRole('dialog').getByRole('button', { name: /Jouw balans/ }).click();
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(title).toHaveText('Belasting en belastbaarheid');
  await expect(page.getByRole('main')).toBeFocused();
  await page.reload();
  await page.getByRole('button', { name: 'Verder met je xPEDitie' }).click();
  await expect(title).toHaveText('Belasting en belastbaarheid');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
});

test('a reader can enter a course when browser storage is unavailable', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(window, 'localStorage', {
    get() { throw new DOMException('Storage is unavailable', 'SecurityError'); },
  }));
  const course = Model.createExpeditionPreset('showcase', 'Op weg met pijn');
  course.enabledLanguages = ['nl'];
  await openCourse(page, course, '');
  await page.getByRole('button', { name: 'Start de xPEDitie' }).click();
  await expect(page.getByRole('button', { name: 'Fabel', exact: true })).toBeVisible();
});

test('custom artwork renders as an image and feedback stays editable after an interrupted submission', async ({ page }) => {
  const course = Model.createExpeditionPreset('blank', 'Op weg met pijn');
  course.shareOptions = { collectResponses: true, collectionVersion: 'one', collectPilotFeedback: true };
  const visual = Model.createBlock('custom_visual');
  visual.data.preset = 'custom-svg';
  visual.data.svgMarkup = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"><circle r="9" cx="10" cy="10"/></svg>';
  visual.data.alt = { nl: 'Een cirkel' };
  course.modules[0].steps[0].blocks = [visual];
  await openCourse(page, course);
  await page.getByRole('button', { name: 'Start de xPEDitie' }).click();
  await chooseSharing(page);
  const image = page.getByRole('img', { name: 'Een cirkel' });
  await expect(image).toBeVisible();
  // Custom SVG is rebuilt inline from the allowlist, so the drawing itself must be present and sized.
  expect(await image.evaluate(svg => svg.querySelector('circle') !== null && svg.getBoundingClientRect().width > 0)).toBe(true);
  await page.getByRole('button', { name: 'Afronden', exact: true }).click();
  const submit = page.getByRole('button', { name: 'Verstuur feedback' });
  const comment = page.getByRole('textbox', { name: 'Wat viel op of kan nog beter?' });
  await comment.fill('Heldere uitleg.');
  await page.route(apiPath + '/responses', route => route.fulfill({ status: 503, json: {} }));
  await submit.click();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(comment).toHaveValue('Heldere uitleg.');
  await page.route(apiPath + '/responses', route => route.fulfill({ json: { ok: true } }));
  await submit.click();
  await expect(page.getByText(Model.ui('nl', 'pilotThanks'))).toBeVisible();
});

test('course sharing preferences control the learner notice and review comments', async ({ page }) => {
  const course = Model.createExpeditionPreset('blank', 'Op weg met pijn');
  const cloud = Model.createBlock('wordcloud');
  cloud.settings.showPeerResults = true;
  const draft = Model.createBlock('custom_visual');
  draft.data.agentBrief = { nl: 'Voor het ontwerpteam' };
  course.modules[0].steps[0].blocks = [cloud, draft];
  course.shareOptions = { allowStepComments: false, showPeerResults: false };
  await openCourse(page, course, '?lang=nl&review=1');
  await expect(page.getByText(Model.ui('nl', 'authorAccess'), { exact: false })).toHaveCount(0);
  await expect(page.getByText(Model.ui('nl', 'sharedWords'), { exact: false })).toHaveCount(0);
  await page.getByRole('button', { name: 'Start de xPEDitie' }).click();
  await expect(page.getByRole('button', { name: 'Opmerking bij deze stap' })).toHaveCount(0);
  await expect(page.getByText('Voor het ontwerpteam')).toHaveCount(0);

  course.shareOptions = { collectResponses: true, collectionVersion: 'two', allowStepComments: true, showPeerResults: true };
  await openCourse(page, course);
  await page.getByRole('button', { name: 'Verder met je xPEDitie' }).click();
  await page.getByText(Model.ui('nl', 'consentDetails')).click();
  await expect(page.getByText(Model.ui('nl', 'sharedWords'), { exact: false })).toBeVisible();
  await chooseSharing(page);
  await page.getByRole('button', { name: 'Opmerking bij deze stap' }).click();
  const note = page.getByRole('textbox', { name: Model.ui('nl', 'stepCommentTitle') });
  await note.fill('De kop is duidelijk.');
  await page.route(apiPath + '/responses', route => route.fulfill({ status: 503, json: {} }));
  const save = page.getByRole('button', { name: Model.ui('nl', 'stepCommentSend') });
  await save.click();
  await expect(page.getByText(Model.ui('nl', 'feedbackFailed'))).toBeVisible();
  await expect(note).toHaveValue('De kop is duidelijk.');
  await page.route(apiPath + '/responses', route => route.fulfill({ json: { ok: true } }));
  await save.click();
  await expect(page.getByText(Model.ui('nl', 'stepCommentSent'))).toBeVisible();
});

test('a hotspot and its keyboard button select the same point', async ({ page }) => {
  const course = Model.createExpeditionPreset('blank', 'Op weg met pijn');
  const block = Model.createBlock('hotspot');
  block.data.pins[0].x = 0;
  block.data.pins.forEach(pin => { pin.detail = { nl: 'Meer informatie over dit punt.' }; });
  course.modules[0].steps[0].blocks = [block];
  await openCourse(page, course);
  await page.getByRole('button', { name: 'Start de xPEDitie' }).click();
  const stage = page.locator('.xped-hotspot-stage');
  const pins = stage.locator('circle');
  await expect(pins).toHaveCount(2);
  const offset = await stage.evaluate(el => {
    const pin = el.querySelector('circle').getBoundingClientRect();
    return pin.x + pin.width / 2 - el.getBoundingClientRect().x;
  });
  expect(Math.abs(offset)).toBeLessThan(2);
  await pins.nth(1).click();
  await expect(page.getByRole('button', { name: '2. Punt 2' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: '1. Punt 1' }).press('Enter');
  await expect(stage.locator('.xped-hotspot-pin').first()).toHaveClass(/is-active/);
});

test('a temporarily unavailable link can recover without losing the chosen language', async ({ page }) => {
  await page.route(apiPath, route => route.fulfill({ status: 503, json: {} }));
  await page.goto(coursePath + '?lang=de');
  const retry = page.getByRole('button', { name: Model.ui('de', 'retry') });
  await expect(retry).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');
  await expect(page.getByText(Model.ui('de', 'notFound'))).toHaveCount(0);
  const course = Model.createExpeditionPreset('blank', 'Op weg met pijn');
  await page.route(apiPath, route => route.fulfill({ json: { expedition: course } }));
  await retry.click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Op weg met pijn');
});

test('resuming a course preserves how each word cloud was disclosed when first answered', async ({ page }) => {
  const course = Model.createExpeditionPreset('blank', 'Op weg met pijn');
  course.shareOptions = { collectResponses: true, collectionVersion: 'one', showPeerResults: false };
  const earlier = Model.createBlock('wordcloud');
  const fresh = Model.createBlock('wordcloud');
  earlier.data.question.nl = 'Eerdere woorden';
  fresh.data.question.nl = 'Nieuwe woorden';
  course.modules[0].steps[0].blocks = [earlier, fresh];
  const submissions = [];
  page.on('request', request => {
    if (request.url().endsWith('/responses') && request.method() === 'POST') submissions.push(request.postDataJSON());
  });
  await openCourse(page, course);
  await page.getByRole('button', { name: 'Start de xPEDitie' }).click();
  await chooseSharing(page);
  const original = page.getByRole('textbox', { name: 'Eerdere woorden' });
  await original.fill('eerder');
  await original.press('Enter');
  await expect.poll(() => submissions.some(body => body.answers[earlier.id]?.includes('eerder'))).toBe(true);
  course.shareOptions.showPeerResults = true;
  course.shareOptions.collectionVersion = 'two';
  await openCourse(page, course);
  await page.getByRole('button', { name: 'Verder met je xPEDitie' }).click();
  await chooseSharing(page);
  await original.fill('later');
  await original.press('Enter');
  const later = page.getByRole('textbox', { name: 'Nieuwe woorden' });
  await later.fill('gedeeld');
  await later.press('Enter');
  await expect.poll(() => submissions.find(body => body.answers[fresh.id]?.includes('gedeeld'))?.peerDisclosureTypes)
    .toEqual({ [fresh.id]: 'wordcloud' });
  await expect(later).toHaveAccessibleDescription(Model.ui('nl', 'sharedWords'));
});

for (const [lang, oldNote, expected] of [
  ['nl', 'Alleen jij kunt dit zien; het verschijnt in je eigen samenvatting.', 'De makers van deze cursus kunnen je reflectie lezen.'],
  ['en', 'Only you see this; it is saved in your personal summary.', 'Course authors can read your reflection.'],
  ['de', 'Nur du kannst dies sehen.', 'Die Kursverantwortlichen können Ihre Reflexion lesen.'],
]) {
  test('an imported reflection identifies who can read it in ' + lang, async ({ page }) => {
    const course = Model.createExpeditionPreset('blank', 'Op weg met pijn');
    course.shareOptions = { collectResponses: true, collectionVersion: 'one' };
    const reflection = Model.createBlock('reflection');
    reflection.data.helperNote = { [lang]: oldNote };
    reflection.data.prompt = { [lang]: 'Reflection' };
    course.modules[0].steps[0].blocks = [reflection];
    await openCourse(page, course, '?lang=' + lang);
    await page.locator('.xped-hero-cta-row button').click();
    await chooseSharing(page, 'share', lang);
    await expect(page.getByText(oldNote)).toHaveCount(0);
    await expect(page.getByText(expected)).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Reflection' })).toHaveAccessibleDescription(expected);
  });
}

test('a learner can decline at a station entrance and finish and resume privately', async ({ page }, testInfo) => {
  // A fake clock runs the debounced and retried progress saves on demand at the end.
  await page.clock.install();
  await page.setViewportSize({ width: 390, height: 844 });
  const course = Model.createExpeditionPreset('blank', 'Op weg met pijn');
  course.shareOptions = { collectResponses: true, collectionVersion: 'pilot-one', collectPilotFeedback: true, allowStepComments: true };
  const reflection = Model.createBlock('reflection');
  reflection.data.prompt = { nl: 'Wat neem je mee?' };
  course.modules[0].steps[0].blocks = [reflection];
  const posts = [];
  page.on('request', req => { if (req.url().endsWith('/responses')) posts.push(req.postDataJSON()); });
  await openCourse(page, course);
  await page.locator('.xped-journey-card').first().click();
  await expect(page.getByRole('heading', { name: 'Maar eerst dit nog even…' })).toBeVisible();
  await expect(page.getByRole('radio', { checked: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: Model.ui('nl', 'next'), exact: true })).toBeDisabled();
  await expect(page.getByRole('textbox', { name: 'Wat neem je mee?' })).toHaveCount(0);
  await testInfo.attach('pilot-choice-phone', { body: await page.screenshot(), contentType: 'image/png' });
  await chooseSharing(page, 'private');
  const field = page.getByRole('textbox', { name: 'Wat neem je mee?' });
  await expect(field).toHaveAccessibleDescription('');
  await field.fill('Privé antwoord');
  await expect(page.getByText(Model.ui('nl', 'reflectionAccess'))).toHaveCount(0);
  await expect(page.getByRole('button', { name: Model.ui('nl', 'stepCommentBtn') })).toHaveCount(0);
  await page.getByRole('button', { name: Model.ui('nl', 'finish') }).click();
  await expect(page.getByText(Model.ui('nl', 'pilotTitle'))).toHaveCount(0);
  await page.reload();
  await page.getByRole('button', { name: 'Verder met je xPEDitie' }).click();
  await expect(field).toHaveValue('Privé antwoord');
  // Count saves inside the page, so a save that the clock starts cannot race the network event.
  await page.evaluate(() => {
    const send = window.fetch;
    window.responseSaves = 0;
    window.fetch = (input, init) => {
      if (String(input).endsWith('/responses')) window.responseSaves += 1;
      return send.call(window, input, init);
    };
  });
  await page.clock.runFor(5000); // Any debounced or retried progress save starts within this time.
  expect(await page.evaluate(() => window.responseSaves)).toBe(0);
  expect(posts).toEqual([]);
});

test('private work stays on the device after switching to sharing', async ({ page }) => {
  const course = Model.createExpeditionPreset('blank', 'Op weg met pijn');
  course.shareOptions = { collectResponses: true, collectionVersion: 'current' };
  const earlier = Model.createBlock('reflection');
  const later = Model.createBlock('reflection');
  earlier.data.prompt = { nl: 'Eerste gedachte' };
  later.data.prompt = { nl: 'Volgende gedachte' };
  course.modules[0].steps[0].blocks = [earlier, later];
  const posts = [];
  page.on('request', req => { if (req.url().endsWith('/responses')) posts.push(req.postDataJSON()); });
  await openCourse(page, course);
  await page.locator('.xped-hero-cta-row button').click();
  await chooseSharing(page, 'private');
  const earlierInput = page.getByRole('textbox', { name: 'Eerste gedachte' });
  await earlierInput.fill('Mijn eerdere privétekst');
  await page.getByRole('button', { name: Model.ui('nl', 'returnHome') }).click();
  await page.getByRole('button', { name: Model.ui('nl', 'changeConsent') }).click();
  await chooseSharing(page);
  await expect(earlierInput).toHaveAccessibleDescription('');
  await earlierInput.fill('Mijn eerdere privétekst aangevuld');
  const laterInput = page.getByRole('textbox', { name: 'Volgende gedachte' });
  await expect(laterInput).toHaveAccessibleDescription(Model.ui('nl', 'reflectionAccess'));
  await laterInput.fill('Dit deel ik graag');
  await expect.poll(() => posts.some(body => body.answers[later.id] === 'Dit deel ik graag')).toBe(true);
  expect(posts.every(body => body.consent === true && body.collectionVersion === 'current' && !(earlier.id in body.answers))).toBe(true);
});

test('declining in another tab cancels a queued submission from the same pilot', async ({ page, context }) => {
  const course = Model.createExpeditionPreset('blank', 'Op weg met pijn');
  course.shareOptions = { collectResponses: true, collectionVersion: 'same' };
  const reflection = Model.createBlock('reflection');
  reflection.data.prompt = { nl: 'Reflectie' };
  course.modules[0].steps[0].blocks = [reflection];
  await openCourse(page, course);
  let release;
  const posts = [];
  await page.route(apiPath + '/responses', async route => {
    posts.push(route.request().postDataJSON());
    if (posts.length === 1) await new Promise(resolve => { release = resolve; });
    await route.fulfill({ json: { saved: true } });
  });
  await page.locator('.xped-hero-cta-row button').click();
  await chooseSharing(page);
  await expect.poll(() => posts.length).toBe(1);
  await page.clock.install();
  await page.getByRole('textbox', { name: 'Reflectie' }).fill('Queued answer');
  await page.clock.runFor(500);

  const other = await context.newPage();
  await openCourse(other, course);
  await other.getByRole('button', { name: Model.ui('nl', 'changeConsent') }).click();
  await chooseSharing(other, 'private');
  await expect(page.getByRole('textbox', { name: 'Reflectie' })).toHaveAccessibleDescription('');
  release();
  await page.clock.runFor(1000);
  expect(posts.map(post => post.answers)).toEqual([{}]);
});

test('a new pilot group asks again and keeps earlier answers and visits out of its response', async ({ page }) => {
  const course = Model.createExpeditionPreset('blank', 'Op weg met pijn');
  course.shareOptions = { collectResponses: true, collectionVersion: 'pilot' };
  const firstStep = course.modules[0].steps[0];
  const secondStep = Model.createStep('Tweede stap', 'Second step');
  course.modules[0].steps.push(secondStep);
  const first = Model.createBlock('reflection');
  const old = Model.createBlock('reflection');
  const fresh = Model.createBlock('reflection');
  first.data.prompt.nl = 'Eerste vraag';
  old.data.prompt.nl = 'Tweede vraag';
  fresh.data.prompt.nl = 'Derde vraag';
  firstStep.blocks = [first];
  secondStep.blocks = [old, fresh];
  const posts = [];
  page.on('request', req => { if (req.url().endsWith('/responses')) posts.push(req.postDataJSON()); });
  await openCourse(page, course, '?lang=nl&cohort=group-a');
  await page.locator('.xped-hero-cta-row button').click();
  await chooseSharing(page);
  await page.getByRole('textbox', { name: 'Eerste vraag' }).fill('Eerste antwoord voor A');
  await page.getByRole('button', { name: Model.ui('nl', 'next'), exact: true }).click();
  const previous = page.getByRole('textbox', { name: 'Tweede vraag' });
  await previous.fill('Tweede antwoord voor A');
  await expect.poll(() => posts.find(post => post.answers[old.id])?.visitedStepIds).toEqual([firstStep.id, secondStep.id]);

  await openCourse(page, course, '?lang=nl&cohort=%20group-b%20');
  await page.getByRole('button', { name: 'Verder met je xPEDitie' }).click();
  await expect(page.getByText(/group-b/)).toBeVisible();
  await expect(page.getByRole('radio', { checked: true })).toHaveCount(0);
  expect(posts.filter(post => post.cohort === 'group-b')).toHaveLength(0);
  await chooseSharing(page);
  await expect(previous).toHaveValue('Tweede antwoord voor A');
  await expect(previous).toHaveAccessibleDescription('');
  await page.getByRole('textbox', { name: 'Derde vraag' }).fill('Alleen voor B');
  await expect.poll(() => posts.find(post => post.cohort === 'group-b' && post.answers[fresh.id])?.answers).toEqual({ [fresh.id]: 'Alleen voor B' });
  const fromA = posts.find(post => post.cohort === 'group-a');
  for (const post of posts.filter(item => item.cohort === 'group-b')) {
    expect(post.sessionId).not.toBe(fromA.sessionId);
    expect(post.visitedStepIds).toEqual([secondStep.id]);
    expect(Object.keys(post.answers)).not.toContain(first.id);
    expect(Object.keys(post.answers)).not.toContain(old.id);
  }
});

test('an answer waits for a sharing decision and is sent when the learner keeps sharing', async ({ page }) => {
  const course = Model.createExpeditionPreset('blank', 'Op weg met pijn');
  course.shareOptions = { collectResponses: true, collectionVersion: 'pilot' };
  const reflection = Model.createBlock('reflection');
  reflection.data.prompt.nl = 'Mijn notitie';
  course.modules[0].steps[0].blocks = [reflection];
  const posts = [];
  await openCourse(page, course);
  page.on('request', req => { if (req.url().endsWith('/responses')) posts.push(req.postDataJSON()); });
  await page.locator('.xped-hero-cta-row button').click();
  await chooseSharing(page);
  await expect.poll(() => posts.length).toBe(1);
  await page.clock.install();
  await page.getByRole('textbox', { name: 'Mijn notitie' }).fill('Verstuur na mijn keuze');
  await page.getByRole('button', { name: Model.ui('nl', 'returnHome') }).click();
  await page.getByRole('button', { name: Model.ui('nl', 'changeConsent') }).click();
  await expect(page.getByText(/De makers houden de antwoorden die je al hebt gedeeld/)).toBeVisible();
  await page.clock.runFor(800);
  expect(posts).toHaveLength(1);
  await chooseSharing(page);
  await page.clock.runFor(800);
  await expect.poll(() => posts.map(body => body.answers[reflection.id])).toContain('Verstuur na mijn keuze');
  expect(new Set(posts.map(body => body.sessionId)).size).toBe(1);
});

test('two open groups resume their own drafts and sharing choices independently', async ({ page, context }) => {
  const course = Model.createExpeditionPreset('blank', 'Op weg met pijn');
  course.shareOptions = { collectResponses: true, collectionVersion: 'pilot' };
  const answer = Model.createBlock('reflection');
  answer.data.prompt.nl = 'Mijn notitie';
  course.modules[0].steps[0].blocks = [answer];
  const postsA = [];
  const postsB = [];
  const other = await context.newPage();
  page.on('request', req => { if (req.url().endsWith('/responses')) postsA.push(req.postDataJSON()); });
  other.on('request', req => { if (req.url().endsWith('/responses')) postsB.push(req.postDataJSON()); });
  await openCourse(page, course, '?lang=nl&cohort=A');
  await page.locator('.xped-hero-cta-row button').click();
  await chooseSharing(page);
  const first = page.getByRole('textbox', { name: 'Mijn notitie' });
  const second = other.getByRole('textbox', { name: 'Mijn notitie' });
  await first.fill('Notitie van A');
  await expect.poll(() => postsA.at(-1)?.answers[answer.id]).toBe('Notitie van A');
  await openCourse(other, course, '?lang=nl&cohort=B');
  await other.locator('.xped-hero-cta-row button').click();
  await chooseSharing(other, 'private');
  await second.fill('Privé in groep B');
  await expect(first).toBeVisible();
  await expect(first).toHaveAccessibleDescription(Model.ui('nl', 'reflectionAccess'));
  await page.reload();
  await page.locator('.xped-hero-cta-row button').click();
  await expect(first).toHaveValue('Notitie van A');
  await first.fill('Nieuwe notitie van A');
  await expect.poll(() => postsA.at(-1)?.answers[answer.id]).toBe('Nieuwe notitie van A');
  await other.reload();
  await other.locator('.xped-hero-cta-row button').click();
  await expect(second).toHaveValue('Privé in groep B');
  await expect(second).toHaveAccessibleDescription('');
  expect(postsB).toEqual([]);
  expect(new Set(postsA.map(post => post.sessionId)).size).toBe(1);
  expect(postsA.every(post => post.cohort === 'A' && post.answers[answer.id] !== 'Privé in groep B')).toBe(true);
});

test('a rejected response version asks again and creates a fresh shared session', async ({ page }) => {
  const course = Model.createExpeditionPreset('blank', 'Op weg met pijn');
  course.shareOptions = { collectResponses: true, collectionVersion: 'first' };
  const old = Model.createBlock('reflection');
  const fresh = Model.createBlock('reflection');
  old.data.prompt.nl = 'Eerste vraag';
  fresh.data.prompt.nl = 'Nieuwe vraag';
  course.modules[0].steps[0].blocks = [old, fresh];
  await openCourse(page, course);
  const posts = [];
  await page.route(apiPath + '/responses', async route => {
    const body = route.request().postDataJSON();
    posts.push(body);
    if (body.collectionVersion === 'first' && body.answers[old.id]) {
      course.shareOptions.collectionVersion = 'second';
      await route.fulfill({ status: 409, json: { error: 'The response collection settings have changed.' } });
    } else await route.fulfill({ json: { ok: true } });
  });
  await page.locator('.xped-hero-cta-row button').click();
  await chooseSharing(page);
  await page.getByRole('textbox', { name: 'Eerste vraag' }).fill('Onder oude voorwaarden');
  await expect(page.getByRole('radio', { checked: true })).toHaveCount(0);
  await chooseSharing(page);
  await expect(page.getByRole('textbox', { name: 'Eerste vraag' })).toHaveValue('Onder oude voorwaarden');
  await page.getByRole('textbox', { name: 'Nieuwe vraag' }).fill('Onder nieuwe voorwaarden');
  await expect.poll(() => posts.find(post => post.collectionVersion === 'second' && post.answers[fresh.id])?.answers)
    .toEqual({ [fresh.id]: 'Onder nieuwe voorwaarden' });
  expect(posts.find(post => post.collectionVersion === 'second').sessionId).not.toBe(posts[0].sessionId);
});

test('a learner resumes their older course-wide draft as private work', async ({ page }) => {
  const course = Model.createExpeditionPreset('blank', 'Op weg met pijn');
  course.shareOptions = { collectResponses: true, collectionVersion: 'new-pilot' };
  const old = Model.createBlock('reflection');
  const fresh = Model.createBlock('reflection');
  old.data.prompt.nl = 'Eerdere reflectie';
  fresh.data.prompt.nl = 'Nieuwe reflectie';
  const step = course.modules[0].steps[0];
  step.blocks = [old, fresh];
  await page.addInitScript(({stepId,blockId}) => {
    const key = 'xped_el_progress_synthetic-route';
    if (localStorage.getItem(key)) return;
    localStorage.setItem(key, JSON.stringify({sessionId: 'old-session', visitedStepIds: [stepId],
      answers: {[blockId]: 'Mijn bewaarde tekst'}, sharedAnswers: {[blockId]: 'Mijn bewaarde tekst'},
      stepComments: [{comment: 'Oude opmerking'}]}));
  }, {stepId:step.id, blockId:old.id});
  const posts = [];
  page.on('request', req => { if (req.url().endsWith('/responses')) posts.push(req.postDataJSON()); });
  await openCourse(page, course, '?cohort=campus&lang=nl');
  await page.getByRole('button', { name: 'Verder met je xPEDitie' }).click();
  await chooseSharing(page);
  const draft = page.getByRole('textbox', { name: 'Eerdere reflectie' });
  await expect(draft).toHaveValue('Mijn bewaarde tekst');
  await expect(draft).toHaveAccessibleDescription('');
  await page.getByRole('textbox', { name: 'Nieuwe reflectie' }).fill('Deze deel ik');
  await expect.poll(() => posts.at(-1)?.answers).toEqual({ [fresh.id]: 'Deze deel ik' });
  expect(posts.every(post => post.sessionId !== 'old-session' && !post.stepComments)).toBe(true);
});

test('a late feedback receipt belongs to the sharing session that submitted it', async ({ page }) => {
  const course = Model.createExpeditionPreset('blank', 'Op weg met pijn');
  course.shareOptions = { collectResponses: true, collectPilotFeedback: true, collectionVersion: 'pilot' };
  await openCourse(page, course);
  let heldFeedback;
  const posts = [];
  await page.route(apiPath + '/responses', async route => {
    const body = route.request().postDataJSON();
    posts.push(body);
    if (body.pilotFeedback) heldFeedback = route;
    else await route.fulfill({ json: { ok: true } });
  });
  await page.locator('.xped-hero-cta-row button').click();
  await chooseSharing(page);
  const finish = page.getByRole('button', { name: Model.ui('nl', 'finish') });
  const submit = page.getByRole('button', { name: Model.ui('nl', 'pilotSubmit') });
  await finish.click();
  await page.getByRole('textbox', { name: Model.ui('nl', 'pilotComment') }).fill('Duidelijke uitleg');
  await submit.click();
  await expect.poll(() => Boolean(heldFeedback)).toBe(true);
  const firstSession = heldFeedback.request().postDataJSON().sessionId;
  for (const choice of ['private', 'share']) {
    await page.getByRole('button', { name: Model.ui('nl', 'returnHome') }).first().click();
    await page.getByRole('button', { name: Model.ui('nl', 'changeConsent') }).click();
    await chooseSharing(page, choice);
  }
  await finish.click();
  await heldFeedback.fulfill({ json: { ok: true } });
  await expect.poll(() => posts.some(post => post.completed && post.sessionId !== firstSession)).toBe(true);
  await expect(submit).toBeVisible();
  await expect(page.getByText(Model.ui('nl', 'pilotThanks'))).toHaveCount(0);
});

// A course that collects answers, and a server that keeps them as the real one does: one record per session, in
// which a question's newer answer replaces its earlier one. `outcome` decides what a request gets.
async function sharedCourse(page, { questions = ['Mijn notitie'], outcome = () => 200 } = {}) {
  const course = Model.createExpeditionPreset('blank', 'Op weg met pijn');
  course.shareOptions = { collectResponses: true, collectionVersion: 'pilot' };
  const blocks = questions.map(question => {
    const block = Model.createBlock('reflection');
    block.data.prompt.nl = question;
    return block;
  });
  course.modules[0].steps[0].blocks = blocks;
  const server = { posts: [], sessions: {}, outcome };
  await openCourse(page, course);
  await page.route(apiPath + '/responses', async route => {
    const body = route.request().postDataJSON();
    server.posts.push(body);
    const status = await server.outcome(body, server.posts.length);
    if (status === 200) {
      const saved = server.sessions[body.sessionId] || { answers: {}, completed: false };
      server.sessions[body.sessionId] = { answers: { ...saved.answers, ...body.answers }, completed: saved.completed || body.completed };
    }
    if (status === 0) await route.abort('connectionfailed').catch(() => {});
    else await route.fulfill({ status, json: status === 200 ? { saved: true } : { error: 'Unavailable' } }).catch(() => {});
  });
  server.stored = () => Object.values(server.sessions);
  await page.locator('.xped-hero-cta-row button').click();
  await chooseSharing(page);
  await expect.poll(() => server.posts.length).toBe(1);
  return { course, blocks, server };
}

async function continueCourse(page) {
  await page.getByRole('button', { name: 'Verder met je xPEDitie' }).click();
}

async function startOver(page) {
  await page.getByRole('button', { name: 'Route', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: Model.ui('nl', 'replayFresh') }).click();
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(page.getByRole('button', { name: 'Start de xPEDitie' })).toBeVisible();
}

for (const [failure, status] of [['a server error', 503], ['a lost connection', 0]]) {
  test('an answer that meets ' + failure + ' is sent again later and kept once', async ({ page }) => {
    const { blocks, server } = await sharedCourse(page);
    await page.clock.install();
    server.outcome = () => status;
    const note = page.getByRole('textbox', { name: 'Mijn notitie' });
    await note.fill('Eerste versie');
    await page.clock.runFor(400);
    await expect.poll(() => server.posts.length).toBe(2);
    await page.clock.runFor(3000);
    await expect.poll(() => server.posts.length).toBe(3);
    expect(server.stored()).toEqual([{ answers: {}, completed: false }]);
    // The learner changes the answer while the server is still away.
    await note.fill('Laatste versie');
    await page.clock.runFor(400);
    await expect.poll(() => server.posts.length).toBe(4);
    server.outcome = () => 200;
    await page.clock.runFor(12_000);
    await expect.poll(server.stored).toEqual([{ answers: { [blocks[0].id]: 'Laatste versie' }, completed: false }]);
    // Once it has arrived nothing is sent again.
    const total = server.posts.length;
    await page.clock.runFor(600_000);
    await page.reload();
    await continueCourse(page);
    await expect(note).toHaveValue('Laatste versie');
    await page.clock.runFor(600_000);
    expect(server.posts).toHaveLength(total);
  });
}

test('an answer given offline goes out as soon as the connection is back', async ({ page, context }) => {
  const { blocks, server } = await sharedCourse(page);
  await page.clock.install();
  server.outcome = () => 0;
  await context.setOffline(true);
  await page.getByRole('textbox', { name: 'Mijn notitie' }).fill('Onderweg geschreven');
  await page.clock.runFor(400);
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('xped_el_progress_synthetic-route:group:default')).unsynced)).toBe(true);
  await page.clock.runFor(600_000);
  server.outcome = () => 200;
  await context.setOffline(false);
  await expect.poll(server.stored).toEqual([{ answers: { [blocks[0].id]: 'Onderweg geschreven' }, completed: false }]);
});

for (const [moment, leave] of [
  ['after the answer failed', async ({ page, server }) => {
    await page.clock.runFor(400);
    await expect.poll(() => server.posts.length).toBe(2);
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('xped_el_progress_synthetic-route:group:default')).unsynced)).toBe(true);
  }],
  ['while the answer is on its way', async ({ page, server }) => {
    server.outcome = () => new Promise(() => {});
    await page.clock.runFor(400);
    await expect.poll(() => server.posts.length).toBe(2);
  }],
  ['before the answer was sent', async () => {}],
]) {
  test('an answer survives a reload ' + moment, async ({ page }) => {
    const { blocks, server } = await sharedCourse(page);
    await page.clock.install();
    server.outcome = () => 503;
    await page.getByRole('textbox', { name: 'Mijn notitie' }).fill('Niet kwijtraken');
    await leave({ page, server });
    server.outcome = () => 200;
    await page.reload();
    await expect(page.getByRole('button', { name: 'Verder met je xPEDitie' })).toBeVisible();
    await page.clock.runFor(1500);
    await expect.poll(server.stored).toEqual([{ answers: { [blocks[0].id]: 'Niet kwijtraken' }, completed: false }]);
    expect(new Set(server.posts.map(post => post.sessionId)).size).toBe(1);
  });
}

test('finishing the course still counts when that message failed and an answer changed afterwards', async ({ page }) => {
  const { blocks, server } = await sharedCourse(page);
  await page.clock.install();
  server.outcome = () => 503;
  await page.getByRole('button', { name: Model.ui('nl', 'finish') }).click();
  await page.clock.runFor(400);
  await expect.poll(() => server.posts.at(-1).completed).toBe(true);
  server.outcome = () => 200;
  await page.getByRole('button', { name: Model.ui('nl', 'returnHome') }).first().click();
  await continueCourse(page);
  await page.getByRole('textbox', { name: 'Mijn notitie' }).fill('Nog iets toegevoegd');
  await page.clock.runFor(400);
  await expect.poll(server.stored).toEqual([{ answers: { [blocks[0].id]: 'Nog iets toegevoegd' }, completed: true }]);
});

test('starting over clears the course on this device and shares the new round as a session of its own', async ({ page }) => {
  const { blocks, server } = await sharedCourse(page);
  const note = page.getByRole('textbox', { name: 'Mijn notitie' });
  await note.fill('Eerste ronde');
  await expect.poll(server.stored).toEqual([{ answers: { [blocks[0].id]: 'Eerste ronde' }, completed: false }]);
  await page.clock.install();
  const sent = server.posts.length;
  await startOver(page);
  await page.clock.runFor(600_000);
  expect(server.posts).toHaveLength(sent);
  await page.getByRole('button', { name: 'Start de xPEDitie' }).click();
  await expect(page.getByRole('radio', { checked: true })).toHaveCount(0);
  await chooseSharing(page);
  await expect(note).toHaveValue('');
  await note.fill('Tweede ronde');
  await page.clock.runFor(400);
  await expect.poll(server.stored).toEqual([
    { answers: { [blocks[0].id]: 'Eerste ronde' }, completed: false },
    { answers: { [blocks[0].id]: 'Tweede ronde' }, completed: false },
  ]);
});

for (const reload of [false, true]) {
  test('answers that had not arrived before starting over still arrive once' + (reload ? ', also after a reload' : ''), async ({ page }) => {
    const { blocks, server } = await sharedCourse(page, { questions: ['Eerste vraag', 'Tweede vraag'] });
    const [first, second] = blocks.map(block => block.id);
    await page.getByRole('textbox', { name: 'Eerste vraag' }).fill('Wel aangekomen');
    await expect.poll(server.stored).toEqual([{ answers: { [first]: 'Wel aangekomen' }, completed: false }]);
    await page.clock.install();
    server.outcome = () => 503;
    await page.getByRole('textbox', { name: 'Tweede vraag' }).fill('Nog onderweg');
    await page.clock.runFor(400);
    await expect.poll(() => server.posts.at(-1).answers[second]).toBe('Nog onderweg');
    await startOver(page);
    if (reload) {
      await page.reload();
      await expect(page.getByRole('button', { name: 'Start de xPEDitie' })).toBeVisible();
    }
    server.outcome = () => 200;
    await page.clock.runFor(10_000);
    const earlier = { answers: { [first]: 'Wel aangekomen', [second]: 'Nog onderweg' }, completed: false };
    await expect.poll(server.stored).toEqual([earlier]);
    await page.getByRole('button', { name: 'Start de xPEDitie' }).click();
    await chooseSharing(page);
    await expect(page.getByRole('textbox', { name: 'Tweede vraag' })).toHaveValue('');
    await page.getByRole('textbox', { name: 'Eerste vraag' }).fill('Tweede ronde');
    await page.clock.runFor(400);
    await expect.poll(server.stored).toEqual([earlier, { answers: { [first]: 'Tweede ronde' }, completed: false }]);
    const total = server.posts.length;
    await page.clock.runFor(600_000);
    expect(server.posts).toHaveLength(total);
  });
}

for (const [reason, status] of [['the learner then keeps their answers private', 503], ['the course no longer accepts them', 409]]) {
  test('answers from before starting over are let go when ' + reason, async ({ page }) => {
    const { server } = await sharedCourse(page);
    await page.clock.install();
    server.outcome = () => 503;
    await page.getByRole('textbox', { name: 'Mijn notitie' }).fill('Uit de eerste ronde');
    await page.clock.runFor(400);
    await expect.poll(() => server.posts.length).toBe(2);
    const before = server.posts[1].sessionId;
    server.outcome = body => (body.sessionId === before ? status : 200);
    await startOver(page);
    await page.getByRole('button', { name: 'Start de xPEDitie' }).click();
    await chooseSharing(page, status === 503 ? 'private' : 'share');
    await expect(page.getByRole('textbox', { name: 'Mijn notitie' })).toHaveValue('');
    await page.clock.runFor(400);
    if (status === 409) await expect.poll(() => server.posts.some(post => post.sessionId !== before)).toBe(true);
    const total = server.posts.length;
    server.outcome = () => 200;
    await page.clock.runFor(600_000);
    await page.reload();
    await continueCourse(page);
    await page.clock.runFor(600_000);
    expect(server.posts).toHaveLength(total);
  });
}

test('a comment that could not be sent is not sent a second time after a reload', async ({ page }) => {
  const course = Model.createExpeditionPreset('blank', 'Op weg met pijn');
  course.shareOptions = { collectResponses: true, collectionVersion: 'pilot', allowStepComments: true };
  await openCourse(page, course);
  const posts = [];
  let status = 200;
  await page.route(apiPath + '/responses', route => {
    posts.push(route.request().postDataJSON());
    return route.fulfill({ status, json: {} });
  });
  await page.locator('.xped-hero-cta-row button').click();
  await chooseSharing(page);
  await expect.poll(() => posts.length).toBe(1);
  const send = async () => {
    await page.getByRole('button', { name: 'Opmerking bij deze stap' }).click();
    await page.getByRole('textbox', { name: Model.ui('nl', 'stepCommentTitle') }).fill('De kop is duidelijk.');
    await page.getByRole('button', { name: Model.ui('nl', 'stepCommentSend') }).click();
  };
  status = 503;
  await send();
  await expect(page.getByText(Model.ui('nl', 'feedbackFailed'))).toBeVisible();
  status = 200;
  await page.reload();
  await continueCourse(page);
  await send();
  await expect(page.getByText(Model.ui('nl', 'stepCommentSent'))).toBeVisible();
  expect(Math.max(...posts.map(post => (post.stepComments || []).length))).toBe(1);
});

test('an own balance item is shared with its score and is still there after a reload, below the figure of the step', async ({ page }) => {
  // Opening an item scrolls it into view; without the animation it is in its place at once.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const course = Model.createExpeditionPreset('blank', 'Op weg met pijn');
  course.shareOptions = { collectResponses: true, collectionVersion: 'pilot' };
  const figure = Model.createBlock('stat_highlight');
  figure.data.value = '37%';
  figure.data.headline.nl = 'heeft minder last na bewegen';
  const balance = Model.createBlock('balance_scale');
  course.modules[0].steps[0].blocks = [figure, balance];
  const posts = [];
  await openCourse(page, course);
  page.on('request', request => { if (request.url().endsWith('/responses')) posts.push(request.postDataJSON()); });
  await page.locator('.xped-hero-cta-row button').click();
  await chooseSharing(page);
  await expect(page.getByText('37%')).toBeVisible();
  await expect(page.getByText('heeft minder last na bewegen')).toBeVisible();
  await page.getByRole('button', { name: 'Zelf toevoegen bij Lichaam' }).click();
  await page.getByRole('textbox', { name: 'Wat wil je toevoegen?' }).fill('Lange autoritten');
  await page.getByRole('radio', { name: '4', exact: true }).check();
  await page.getByRole('button', { name: 'Toevoegen', exact: true }).click();
  const item = page.getByRole('button', { name: /Lange autoritten/ });
  await expect(item).toBeFocused();
  await expect.poll(() => posts.at(-1)?.answers[balance.id]?._custom).toMatchObject([{ label: 'Lange autoritten', category: 'load', domain: 'bio', score: 4 }]);
  await page.reload();
  await page.getByRole('button', { name: 'Verder met je xPEDitie' }).click();
  await expect(item).toBeVisible();
});

test('a learner sees the pictures that an author uploaded', async ({ page }) => {
  const course = Model.createExpeditionPreset('blank', 'Op weg met pijn');
  const picture = Model.createBlock('image');
  Object.assign(picture.data, { media: { kind: 'asset', assetId: 'ast_wandeling', staticPath: '' }, alt: { nl: 'Een wandeling', en: '', de: '' } });
  course.modules[0].steps[0].blocks = [picture];
  await openCourse(page, course);
  await page.route(apiPath + '/assets/ast_wandeling', route => route.fulfill({
    contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"><rect width="40" height="30"/></svg>',
  }));
  await page.locator('.xped-hero-cta-row button').click();
  const image = page.getByRole('img', { name: 'Een wandeling' });
  await expect.poll(() => image.evaluate(node => node.complete && node.naturalWidth)).toBe(40);
});

test('after 30 days a paused link cannot send an earlier round left on a shared device', async ({ page }) => {
  const { server } = await sharedCourse(page);
  await page.clock.install();
  server.outcome = () => 404;
  await page.getByRole('textbox', { name: 'Mijn notitie' }).fill('Eerdere ronde');
  await page.clock.runFor(400);
  await expect.poll(() => server.posts.length).toBe(2);
  await startOver(page);
  const queued = () => page.evaluate(() => localStorage.getItem('xped_el_progress_synthetic-route:group:default:unsent'));
  await expect.poll(queued).toContain('Eerdere ronde');
  const posts = server.posts.length;
  // The fake clock, like a browser timer, cannot jump more than 2^31 milliseconds in one step.
  await page.clock.fastForward(16 * 86400 * 1000);
  await page.clock.fastForward(15 * 86400 * 1000);
  let paused = true;
  await page.route(apiPath, route => paused ? route.fulfill({ status: 404, json: {} }) : route.fallback());
  await page.reload();
  await expect(page.getByRole('heading', { name: Model.ui('nl', 'unavailable') })).toBeVisible();
  await expect.poll(queued).toBeNull();
  paused = false;
  server.outcome = () => 200;
  await page.reload();
  await expect(page.getByRole('button', { name: 'Start de xPEDitie' })).toBeVisible();
  await page.clock.runFor(2000);
  await expect.poll(queued).toBeNull();
  expect(server.posts.length).toBe(posts);
});
