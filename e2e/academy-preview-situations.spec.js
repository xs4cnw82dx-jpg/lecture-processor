const { test, expect } = require('./helpers/academy-service');

const AUTH = { Authorization: 'Bearer academy-preview-token' };

/* A course of this type from the starter of a meeting, optionally collecting answers and changed by `change`,
   opened in the editor on this step. */
async function openCourse(page, request, origin, kind, { stepId = 'stp_2', collect = false, change = () => {} } = {}) {
  const { expedition: starter } = await (await request.get(origin + '/api/academy/starters/wij-teams-live', { headers: AUTH })).json();
  change(starter);
  const { expedition } = await (await request.post(origin + '/api/elearning/expeditions', { headers: AUTH, data: { ...starter, deliveryMode: kind } })).json();
  if (collect) {
    await request.post(origin + '/api/elearning/expeditions/' + expedition.id + '/sharing', {
      headers: AUTH, data: { action: 'update_public', enabled: true, collectResponses: true },
    });
  }
  const order = starter.modules.flatMap(module => module.steps.map(step => step.id));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(origin + '/expedities/' + expedition.id + '/bewerken');
  await page.locator('.el-step-row').nth(order.indexOf(stepId)).click();
  const titleOf = id => starter.modules.flatMap(module => module.steps).find(step => step.id === id).title.nl;
  return { expedition, order, titleOf };
}

const preview = page => page.locator('#el-preview-container');
const phone = page => page.frameLocator('.ac-phone-device iframe');
const radio = (page, name) => page.getByRole('radio', { name, exact: true });
// The names of the visible choices of a group of switches above the preview.
const choices = async (page, label) => {
  const labels = await page.getByRole('radiogroup', { name: label }).getByRole('radio').allInnerTexts();
  return labels.map(text => text.trim());
};
const situations = page => page.locator('#el-pv-situation');

async function showPreview(page) {
  await page.getByRole('tab', { name: 'Voorbeeld', exact: true }).click();
  await expect(preview(page)).toBeVisible();
}

test('the course type decides the situations, sizes and pages of the preview', async ({ academyPage: page, academyOrigin, request }) => {
  // E-learning: people follow it on their own, on a laptop or a phone, from the start page to the closing page.
  await openCourse(page, request, academyOrigin, 'elearning');
  await showPreview(page);
  await expect(situations(page)).toBeHidden();
  await expect(page.locator('#el-pv-kind')).toHaveText('E-learning');
  expect(await choices(page, 'Scherm')).toEqual(['Laptop', 'Telefoon']);
  expect(await choices(page, 'Startpunt van voorbeeld')).toEqual(['Startpagina', 'Huidige stap', 'Afrondingspagina']);
  await expect(radio(page, 'Laptop')).toHaveAttribute('aria-checked', 'true');
  await expect(radio(page, 'Donker')).toBeVisible();
  // The example results change the group results under questions, which this starter shows.
  await expect(page.getByRole('switch', { name: 'Voorbeeldresultaten' }).or(page.getByRole('checkbox', { name: 'Voorbeeldresultaten' }))).toBeVisible();
  await radio(page, 'Telefoon').click();
  await expect(page.locator('#el-pv-sample-peers')).toBeHidden();

  // A presentation: the beamer and the phones in the room, from the waiting screen to the closing screen.
  await openCourse(page, request, academyOrigin, 'presentation');
  await showPreview(page);
  await expect(situations(page)).toBeHidden();
  await expect(page.locator('#el-pv-kind')).toHaveText('Interactieve presentatie');
  expect(await choices(page, 'Scherm')).toEqual(['Beamer (16:9)', 'Telefoon']);
  expect(await choices(page, 'Startpunt van voorbeeld')).toEqual(['Wachtscherm', 'Huidige stap', 'Afsluiting']);
  await expect(radio(page, 'Beamer (16:9)')).toHaveAttribute('aria-checked', 'true');
  await expect(preview(page).locator('.el-beamer-screen .xp-slide')).toBeVisible();
  // The beamer and the phone in the room have one look, and the beamer shows its own example results.
  await expect(radio(page, 'Donker')).toBeHidden();
  await expect(page.locator('#el-pv-sample-peers')).toBeHidden();

  // Both: the type, a switch at the top, and each situation has its own sizes and pages.
  await openCourse(page, request, academyOrigin, 'hybrid');
  await showPreview(page);
  await expect(page.locator('#el-pv-kind')).toHaveText('E-learning én presentatie');
  expect(await choices(page, 'Wanneer kijkt de deelnemer?')).toEqual(['Zelf volgen', 'Tijdens de presentatie']);
  await expect(radio(page, 'Zelf volgen')).toHaveAttribute('aria-checked', 'true');
  expect(await choices(page, 'Scherm')).toEqual(['Laptop', 'Telefoon']);
  await radio(page, 'Tijdens de presentatie').click();
  expect(await choices(page, 'Scherm')).toEqual(['Beamer (16:9)', 'Telefoon']);
  expect(await choices(page, 'Startpunt van voorbeeld')).toEqual(['Wachtscherm', 'Huidige stap', 'Afsluiting']);
  await expect(preview(page).locator('.el-beamer-screen')).toBeVisible();
  // The phone inside the preview no longer has a switch of its own.
  await radio(page, 'Telefoon').click();
  await expect(page.locator('.ac-phone-panel')).toBeVisible();
  await expect(page.locator('.ac-phone-panel').getByRole('button', { name: 'Zelf volgen' })).toHaveCount(0);
  // Each situation keeps the size chosen last.
  await radio(page, 'Zelf volgen').click();
  await expect(radio(page, 'Laptop')).toHaveAttribute('aria-checked', 'true');
  await radio(page, 'Tijdens de presentatie').click();
  await expect(radio(page, 'Telefoon')).toHaveAttribute('aria-checked', 'true');
});

test('a new type changes the preview at once, from the course page and from the editor', async ({ academyPage: page, academyOrigin, request }) => {
  const { expedition: starter } = await (await request.get(academyOrigin + '/api/academy/starters/wij-teams-live', { headers: AUTH })).json();
  const { expedition } = await (await request.post(academyOrigin + '/api/elearning/expeditions', { headers: AUTH, data: { ...starter, deliveryMode: 'elearning' } })).json();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(academyOrigin + '/expedities/' + expedition.id);
  await page.locator('#xc-kind-button').click();
  await page.getByRole('option', { name: 'E-learning én presentatie' }).click();
  await expect(page.getByText('Soort opgeslagen.')).toBeVisible();
  await page.goto(academyOrigin + '/expedities/' + expedition.id + '/bewerken?modus=voorbeeld');
  await expect(radio(page, 'Zelf volgen')).toBeVisible();
  await expect(radio(page, 'Tijdens de presentatie')).toBeVisible();

  await page.getByRole('tab', { name: 'Maken', exact: true }).click();
  await page.locator('#el-nav-start-page').click();
  const kind = page.locator('#el-inspector-body .el-field').filter({ hasText: 'Soort' });
  await kind.getByRole('button').click();
  await page.getByRole('option', { name: 'Interactieve presentatie' }).click();
  await showPreview(page);
  await expect(page.locator('#el-pv-kind')).toHaveText('Interactieve presentatie');
  await expect(situations(page)).toBeHidden();
  await expect(radio(page, 'Laptop')).toBeHidden();
  await expect(radio(page, 'Beamer (16:9)')).toHaveAttribute('aria-checked', 'true');
  await expect(preview(page).locator('.el-beamer-screen')).toBeVisible();
});

test('on their own, the consent question comes once before the first step, on the laptop and the phone alike', async ({ academyPage: page, academyOrigin, request }) => {
  const { titleOf } = await openCourse(page, request, academyOrigin, 'elearning', { collect: true });
  await showPreview(page);
  const consent = preview(page).locator('.el-consent-card');
  await expect(consent).toBeVisible();
  // The phone asks the same question, as the participant's own page does.
  await radio(page, 'Telefoon').click();
  const phoneConsent = phone(page).locator('.el-consent-card');
  await expect(phoneConsent).toBeVisible();
  await phone(page).getByRole('radio', { name: /Ja, ik deel/ }).click();
  await phoneConsent.getByRole('button', { name: 'Volgende' }).click();
  await expect(phone(page).locator('.xped-step-title')).toHaveText(titleOf('stp_2'));
  // The answer holds for the laptop, also from the start page on.
  await radio(page, 'Laptop').click();
  await expect(preview(page).locator('.xped-step-title')).toHaveText(titleOf('stp_2'));
  await radio(page, 'Startpagina').click();
  await page.keyboard.press('ArrowRight');
  await expect(preview(page).locator('.xped-step-title')).toBeVisible();
  await expect(consent).toHaveCount(0);
  // "Voorbeeld resetten" starts as a participant who has not answered anything, in both sizes.
  await page.getByRole('button', { name: 'Voorbeeld resetten' }).click();
  await radio(page, 'Huidige stap').click();
  await expect(consent).toBeVisible();
  await radio(page, 'Telefoon').click();
  await expect(phoneConsent).toBeVisible();
});

test('during the presentation the beamer and the phone show the waiting screen, the slides and the closing screen', async ({ academyPage: page, academyOrigin, request }) => {
  const scripts = [];
  page.on('request', item => { if (/qrcode|elearning-qr/.test(item.url())) scripts.push(item.url()); });
  const { order, titleOf } = await openCourse(page, request, academyOrigin, 'presentation', { collect: true });
  await showPreview(page);
  const screen = preview(page).locator('.el-beamer-screen');
  // The beamer never asks for consent.
  await expect(screen.locator('.xp-slide')).toBeVisible();
  await expect(preview(page).locator('.el-consent-card')).toHaveCount(0);

  await radio(page, 'Wachtscherm').click();
  await expect(screen.locator('.xp-lobby-title')).toHaveText('Begrijp je pijn, stap voor stap');
  // The QR code's scripts are fetched once, for the first waiting screen: the presentation's start page in the editor.
  expect(scripts).toHaveLength(2);
  await expect(screen.locator('.xp-qr-box svg')).toBeVisible();
  await expect(screen.locator('.xp-qr-code-big')).toHaveText('ABC 234');
  await expect(screen.locator('.xp-slide-counter')).toHaveText('Wachtscherm');
  await page.locator('.el-beamer-bar').getByRole('button', { name: /Volgende/ }).click();
  await expect(screen.locator('.xp-slide-counter')).toHaveText('1 / ' + order.length);

  await radio(page, 'Afsluiting').click();
  await expect(screen.locator('.xp-ended-title')).toHaveText('Bedankt voor het meedoen!');
  // The presenter's buttons are shown, but belong to the presenter.
  await expect(screen.locator('.xp-ended-actions')).toHaveJSProperty('inert', true);
  await expect(page.locator('.el-beamer-bar').getByRole('button', { name: /Volgende/ })).toBeDisabled();

  // The phone in the room: joining first, on the screen that says taking part is anonymous.
  await radio(page, 'Wachtscherm').click();
  await radio(page, 'Telefoon').click();
  await expect(phone(page).locator('.xl-anonymous')).toBeVisible();
  await phone(page).getByRole('button', { name: 'Doe mee' }).click();
  await expect(phone(page).locator('.xl-wait-card')).toBeVisible();
  // Joined once, the participant follows the presentation without joining again.
  await radio(page, 'Huidige stap').click();
  await expect(phone(page).locator('body')).toContainText(titleOf('stp_2'));
  await radio(page, 'Afsluiting').click();
  await expect(phone(page).locator('.xl-ended-card')).toBeVisible();
  // "Voorbeeld resetten" makes the participant join again.
  await page.getByRole('button', { name: 'Voorbeeld resetten' }).click();
  await radio(page, 'Huidige stap').click();
  await expect(phone(page).getByRole('button', { name: 'Doe mee' })).toBeVisible();
});

test('the phone is drawn with its browser, at the real size of its page, with the address the participant sees', async ({ academyPage: page, academyOrigin, request }) => {
  await openCourse(page, request, academyOrigin, 'hybrid');
  await showPreview(page);
  await radio(page, 'Telefoon').click();
  const device = page.locator('.ac-phone-device');
  const host = new URL(academyOrigin).host;
  await expect(device.locator('.ac-phone-url')).toHaveText(new URL(academyOrigin).hostname);
  await expect(device.locator('.ac-phone-url')).toHaveAttribute('title', new RegExp('^' + host.replace(/\./g, '\\.') + '/start/'));
  await expect(device.locator('.ac-phone-time')).toHaveText('9:41');
  await expect(phone(page).locator('.xped-step-title')).toBeVisible();
  expect(await phone(page).locator('body').evaluate(() => [innerWidth, innerHeight])).toEqual([390, 797]);
  // The whole phone fits in the room below the switches.
  const box = await device.boundingBox();
  expect(box.y + box.height).toBeLessThanOrEqual(900);
  expect(box.width).toBeGreaterThan(250);
  // Growing the editor should recover all available space even after a short laptop screen.
  await page.setViewportSize({ width: 1280, height: 720 });
  await expect.poll(async () => (await device.boundingBox()).width).toBeLessThan(box.width);
  await page.setViewportSize({ width: 1512, height: 982 });
  await expect.poll(async () => (await device.boundingBox()).width).toBeGreaterThan(box.width);
  await radio(page, 'Tijdens de presentatie').click();
  await radio(page, 'Telefoon').click();
  await expect(device.locator('.ac-phone-url')).toHaveAttribute('title', host + '/doe-mee');
  // Dark as on a phone set to dark: only on their own, where the page follows it.
  await radio(page, 'Zelf volgen').click();
  await radio(page, 'Telefoon').click();
  await radio(page, 'Donker').click();
  await expect(device).toHaveAttribute('data-appearance', 'dark');
  await expect(phone(page).locator('body')).toHaveAttribute('data-learner-appearance', 'dark');
});

test('the iPhone browser shrinks on scroll and returns without moving the page or hiding the footer', async ({ academyPage: page, academyOrigin, request }) => {
  await openCourse(page, request, academyOrigin, 'elearning', { change(course) {
    const step = course.modules.flatMap(module => module.steps).find(step => step.id === 'stp_2');
    step.blocks[0].data.body.nl = step.blocks[0].data.body.nl.repeat(8);
  } });
  await showPreview(page);
  await radio(page, 'Telefoon').click();
  const body = phone(page).locator('body');
  await expect(phone(page).locator('.xped-step-title')).toBeVisible();
  const device = page.locator('.ac-phone-device');
  const bar = device.locator('.ac-phone-address');
  const size = () => bar.evaluate(element => [element.offsetWidth, element.offsetHeight]);
  const dimensions = () => body.evaluate(() => [innerWidth, innerHeight, document.documentElement.scrollHeight]);
  const expanded = await size();
  expect(expanded).toEqual([210, 48]);
  const initial = await dimensions();
  const scroll = y => body.evaluate((_, offset) => scrollTo(0, offset), y);
  // Only movement inside the phone counts. Reverse direction well away from the top.
  await scroll(280);
  await expect.poll(async () => (await size())[1]).toBe(32);
  expect((await size())[0]).toBeLessThan(expanded[0]);
  expect(await dimensions()).toEqual(initial);
  expect(await body.evaluate(() => scrollY)).toBe(280);
  await scroll(277);
  expect((await size())[1]).toBe(32);
  await scroll(195);
  await expect.poll(size).toEqual(expanded);
  expect(await dimensions()).toEqual(initial);
  expect(await body.evaluate(() => scrollY)).toBe(195);
  await scroll(100000);
  await expect.poll(async () => (await size())[1]).toBe(32);
  const footer = await phone(page).locator('.academy-player-footer').boundingBox();
  expect(footer.y + footer.height).toBeLessThan((await bar.boundingBox()).y);
  await scroll(0);
  await expect.poll(size).toEqual(expanded);
  // A full route must still be usable between the status bar and the glass.
  await phone(page).getByRole('button', { name: 'Route', exact: true }).click();
  const route = phone(page).getByRole('dialog');
  await expect(route).toBeVisible();
  const bounds = await route.boundingBox();
  expect(bounds.y).toBeGreaterThan((await device.locator('iframe').boundingBox()).y);
  expect(bounds.y + bounds.height).toBeLessThan((await bar.boundingBox()).y);
});

test('phone models keep their own screen and browser across switches and reduced motion', async ({ academyPage: page, academyOrigin, request }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openCourse(page, request, academyOrigin, 'presentation', { stepId: 'stp_1', change(course) {
    course.modules[0].steps[0].blocks[0].data.question.nl = 'Een vraag met veel toelichting. '.repeat(18);
  } });
  await showPreview(page);
  await radio(page, 'Telefoon').click();
  const device = page.locator('.ac-phone-device');
  const screen = device.locator('.ac-phone-screen');
  const body = phone(page).locator('body');
  const bar = device.locator('.ac-phone-address');
  for (const [model, width, height] of [['iPhone SE', 375, 667], ['Android 360 px', 360, 820], ['iPhone Pro Max', 430, 932]]) {
    await page.locator('.ac-phone-panel .el-field').getByRole('button').click();
    await page.getByRole('option', { name: model, exact: true }).click();
    await expect(phone(page).locator('.xl-anonymous')).toBeVisible();
    expect(await screen.evaluate(element => [element.offsetWidth, element.offsetHeight])).toEqual([width, height]);
    expect(await body.evaluate(() => innerWidth)).toBe(width);
    if (model === 'Android 360 px') {
      expect(await body.evaluate(() => innerHeight)).toBe(640);
      await expect(bar).toHaveText(/doe-mee/);
      expect(await bar.evaluate(element => element.offsetHeight)).toBe(46);
    } else {
      expect(await bar.evaluate(element => element.offsetHeight)).toBe(48);
      expect(await bar.evaluate(element => getComputedStyle(element).transitionDuration)).toBe('0s');
    }
  }
  await phone(page).getByRole('button', { name: 'Doe mee' }).click();
  const answer = phone(page).locator('.xl-word-form input[type="text"]');
  await answer.fill('voorbeeld');
  await body.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
  await expect.poll(() => bar.evaluate(element => element.offsetHeight)).toBe(32);
  await body.evaluate(() => scrollTo(0, 0));
  await expect.poll(() => bar.evaluate(element => element.offsetHeight)).toBe(48);
  await expect(answer).toHaveValue('voorbeeld');
});

test('the editor shows the settings that the type of the course uses, and keeps the others', async ({ academyPage: page, academyOrigin, request }) => {
  const stepSettings = page.getByRole('dialog', { name: 'Instellingen van deze stap' });
  const panel = page.locator('#el-inspector-body');
  async function check(kind, live, alone) {
    await openCourse(page, request, academyOrigin, kind);
    // The step: the beamer, speaker notes and the phone in the room belong to a presentation.
    await page.getByRole('button', { name: 'Instellingen van deze stap' }).click();
    await expect(stepSettings.getByRole('heading', { name: 'Op de beamer' })).toHaveCount(live ? 1 : 0);
    await expect(stepSettings.getByRole('heading', { name: 'Tekst op de telefoon' })).toHaveCount(live ? 1 : 0);
    await expect(stepSettings.getByRole('heading', { name: 'Status' })).toBeVisible();
    await stepSettings.getByRole('button', { name: 'Klaar' }).click();
    await expect(page.locator('#el-presenter-notes-drawer')).toBeVisible({ visible: live });
    await expect(page.locator('.el-beamer-fit')).toHaveCount(live ? 1 : 0);
    // Reading time is for people who read on their own; the presenter sets the pace.
    if (alone) await expect(page.locator('#el-readability-bar')).toContainText('leestijd');
    else await expect(page.locator('#el-readability-bar')).not.toContainText('leestijd');
    // Presenteren is there for a course that is presented.
    await expect(page.locator('#el-present-btn')).toBeVisible({ visible: live });
    // The station: minutes, the milestone and jumps belong to people on their own.
    await page.getByRole('tab', { name: 'Station', exact: true }).click();
    await expect(panel.getByText('Bericht na het afronden van een station')).toHaveCount(alone ? 1 : 0);
    await expect(panel.getByText('Geschatte duur in minuten (1–120)')).toHaveCount(alone ? 1 : 0);
    await expect(panel.locator('.el-beamer-settings')).toHaveCount(live ? 1 : 0);
    // The start page: the intro video and the closing page belong to people on their own; for a presentation the
    // panel says what its waiting screen uses.
    await page.locator('#el-nav-start-page').click();
    await page.getByRole('tab', { name: 'Instellingen', exact: true }).click();
    await expect(panel.getByText('Link naar een introductievideo (YouTube of Vimeo)').or(panel.locator('.el-completion-settings'))).toHaveCount(alone ? 2 : 0);
    // A course for both says what its waiting screen uses; a presentation's start page is the waiting screen itself.
    const note = panel.locator('.el-live-start-note');
    if (live && alone) await expect(note).toHaveText('Bij een presentatie toont de beamer de titel, de ondertitel en de afbeelding als wachtscherm.'
      + ' De rest van deze pagina zien alleen mensen die de expeditie zelf volgen.');
    else await expect(note).toHaveCount(0);
    if (live && !alone) await expect(panel).toContainText('Schrijf de teksten op het wachtscherm zelf.');
  }
  await check('elearning', false, true);
  await check('presentation', true, false);
  await check('hybrid', true, true);
});

test('a type that hides a setting keeps its value, in the course and back in the editor', async ({ academyPage: page, academyOrigin, request }) => {
  const { expedition } = await openCourse(page, request, academyOrigin, 'hybrid', { stepId: 'stp_1' });
  const saved = async () => (await (await request.get(academyOrigin + '/api/elearning/expeditions/' + expedition.id, { headers: AUTH })).json()).expedition;
  const panel = page.locator('#el-inspector-body');
  const note = panel.getByLabel('Bericht na het afronden van een station');
  async function chooseKind(name) {
    await page.locator('#el-nav-start-page').click();
    await page.getByRole('tab', { name: 'Instellingen', exact: true }).click();
    await panel.locator('.el-field').filter({ hasText: 'Soort' }).getByRole('button').click();
    await page.getByRole('option', { name }).click();
    await page.locator('.el-step-row').first().click();
    await page.getByRole('tab', { name: 'Station', exact: true }).click();
  }
  await page.getByRole('tab', { name: 'Station', exact: true }).click();
  await note.fill('Goed gedaan, op naar het volgende station.');
  await expect.poll(async () => (await saved()).modules[0].milestoneMessage.nl).toBe('Goed gedaan, op naar het volgende station.');

  await chooseKind('Interactieve presentatie');
  await expect(note).toHaveCount(0);
  await expect.poll(async () => (await saved()).deliveryMode).toBe('presentation');
  expect((await saved()).modules[0].milestoneMessage.nl).toBe('Goed gedaan, op naar het volgende station.');

  await chooseKind('E-learning én presentatie');
  await expect(note).toHaveValue('Goed gedaan, op naar het volgende station.');
  await expect.poll(async () => (await saved()).deliveryMode).toBe('hybrid');
});

test('the dark look of a course followed on its own never reaches the beamer', async ({ academyPage: page, academyOrigin, request }) => {
  await openCourse(page, request, academyOrigin, 'hybrid');
  await showPreview(page);
  await radio(page, 'Donker').click();
  await expect(preview(page)).toHaveAttribute('data-learner-appearance', 'dark');
  // During the presentation the beamer keeps its one look, without a dark frame around it.
  await radio(page, 'Tijdens de presentatie').click();
  await expect(preview(page).locator('.el-beamer-screen')).toBeVisible();
  await expect(preview(page)).toHaveAttribute('data-learner-appearance', 'light');
  await expect(preview(page)).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(preview(page)).toHaveCSS('box-shadow', 'none');
  // Back on their own, the chosen look returns.
  await radio(page, 'Zelf volgen').click();
  await expect(preview(page)).toHaveAttribute('data-learner-appearance', 'dark');
  // A presentation opened next in this tab shows its beamer light as well.
  await openCourse(page, request, academyOrigin, 'presentation');
  await showPreview(page);
  await expect(preview(page).locator('.el-beamer-screen')).toBeVisible();
  await expect(preview(page)).toHaveAttribute('data-learner-appearance', 'light');
  await expect(preview(page)).toHaveCSS('box-shadow', 'none');
});

for (const [computer, look, shown] of [['dark', 'Licht', 'light'], ['light', 'Donker', 'dark']]) {
  test(`the phone's page and logo follow ${look} in the preview, not a computer set to ${computer}`, async ({ academyPage: page, academyOrigin, request }) => {
    await page.emulateMedia({ colorScheme: computer });
    await openCourse(page, request, academyOrigin, 'elearning');
    await showPreview(page);
    await radio(page, look).click();
    await radio(page, 'Telefoon').click();
    const frame = phone(page);
    const logo = frame.locator('.el-player-brand picture img');
    // The light page has the logo with dark letters, the dark page the one with light letters.
    const version = { light: /\/logo_nl_light\.svg(\?|$)/, dark: /\/logo_nl\.svg(\?|$)/ };
    await expect(frame.locator('body')).toHaveAttribute('data-learner-appearance', shown);
    await expect(frame.locator('html')).toHaveAttribute('data-theme', shown);
    await expect.poll(() => logo.evaluate(img => img.currentSrc)).toMatch(version[shown]);
    // The switch changes the page that is open, logo included.
    const other = shown === 'dark' ? 'light' : 'dark';
    await radio(page, other === 'dark' ? 'Donker' : 'Licht').click();
    await expect(frame.locator('body')).toHaveAttribute('data-learner-appearance', other);
    await expect(frame.locator('html')).toHaveAttribute('data-theme', other);
    await expect.poll(() => logo.evaluate(img => img.currentSrc)).toMatch(version[other]);
  });
}

test('a presentation has no jumps, so its outline warns about none', async ({ academyPage: page, academyOrigin, request }) => {
  // A jump after the first question leads to a step that is gone.
  const broken = starter => {
    const step = starter.modules[0].steps[0];
    step.branching = [{ blockId: step.blocks.find(block => block.type === 'wordcloud').id, operator: 'equals', value: 'x', targetStepId: 'stp_gone' }];
  };
  const warning = page.locator('.el-step-row').first().getByRole('img', { name: 'Bestemming van de sprong ontbreekt' });
  await openCourse(page, request, academyOrigin, 'hybrid', { change: broken });
  await expect(warning).toBeVisible();
  await openCourse(page, request, academyOrigin, 'presentation', { change: broken });
  await expect(page.locator('.el-step-row').first()).toBeVisible();
  await expect(warning).toHaveCount(0);
});

test('Donker chosen while the phone\'s page is still on its way is the look it arrives in', async ({ academyPage: page, academyOrigin, request }) => {
  await openCourse(page, request, academyOrigin, 'elearning');
  await showPreview(page);
  let release;
  const held = new Promise(resolve => { release = resolve; });
  await page.route('**/participant-view', async route => {
    await held;
    await route.continue();
  });
  await radio(page, 'Telefoon').click();
  await radio(page, 'Donker').click();
  release();
  await expect(page.locator('.ac-phone-device')).toHaveAttribute('data-appearance', 'dark');
  await expect(phone(page).locator('body')).toHaveAttribute('data-learner-appearance', 'dark');
});

async function createPreviewCourse(request, origin, deliveryMode, hideAll = false) {
  const step = (id, nl) => ({ id, title: { nl }, blocks: [] });
  const data = {
    title: 'Preview ' + deliveryMode, deliveryMode, defaultLanguage: 'nl', enabledLanguages: ['nl'],
    startPage: { title: { nl: 'Welkom bij de start' } },
    modules: [
      { id: 'hidden', title: { nl: 'Verborgen' }, visibleToLearners: false, steps: [step('secret', 'Verborgen stap')] },
      { id: 'station', title: { nl: 'Zichtbaar' }, visibleToLearners: !hideAll,
        steps: [step('first', 'Eerste stap'), step('second', 'Tweede stap')] }
    ]
  };
  const made = await request.post(origin + '/api/elearning/expeditions', { headers: AUTH, data });
  expect(made.status()).toBe(201);
  const { expedition } = await made.json();
  return origin + '/expedities/' + expedition.id + '/bewerken?modus=voorbeeld';
}

test('the overview preview starts on the start page and an explicit step skips hidden stations', async ({ academyPage: page, academyOrigin, request }) => {
  await createPreviewCourse(request, academyOrigin, 'elearning');
  await page.goto(academyOrigin);
  await page.getByRole('link', { name: 'Voorbeeld · Preview elearning' }).click();
  await expect(preview(page).locator('.xped-hero-title')).toHaveText('Welkom bij de start');
  await expect(radio(page, 'Startpagina')).toHaveAttribute('aria-checked', 'true');
  await radio(page, 'Huidige stap').click();
  await expect(preview(page).locator('.xped-step-title')).toHaveText('Eerste stap');
  await page.getByRole('button', { name: 'Voorbeeld resetten' }).click();
  await expect(radio(page, 'Huidige stap')).toHaveAttribute('aria-checked', 'true');
  await expect(preview(page).locator('.xped-step-title')).toHaveText('Eerste stap');
});

test('the presentation preview opens on the waiting screen and can start with the first slide', async ({ academyPage: page, academyOrigin, request }) => {
  await page.goto(await createPreviewCourse(request, academyOrigin, 'presentation'));
  await expect(preview(page).locator('.xp-lobby-title')).toHaveText('Welkom bij de start');
  await expect(radio(page, 'Wachtscherm')).toHaveAttribute('aria-checked', 'true');
  await radio(page, 'Wachtscherm').press('ArrowRight');
  await expect(radio(page, 'Huidige stap')).toBeFocused();
  await expect(preview(page).locator('.xp-slide-counter')).toHaveText('1 / 2');
  await expect(preview(page)).toContainText('Eerste stap');
});

test('preview follows the selected step until the author chooses a different starting point', async ({ academyPage: page, academyOrigin, request }) => {
  await page.goto(await createPreviewCourse(request, academyOrigin, 'hybrid'));
  await expect(preview(page).locator('.xped-hero-title')).toBeVisible();
  const edit = page.getByRole('tab', { name: 'Maken', exact: true });
  await edit.click();
  await page.locator('.el-step-row[data-step-id="second"]').click();
  await showPreview(page);
  await expect(radio(page, 'Huidige stap')).toHaveAttribute('aria-checked', 'true');
  await expect(preview(page).locator('.xped-step-title')).toHaveText('Tweede stap');
  await radio(page, 'Startpagina').click();
  await edit.click();
  await showPreview(page);
  await expect(radio(page, 'Startpagina')).toHaveAttribute('aria-checked', 'true');
  await expect(preview(page).locator('.xped-hero-title')).toBeVisible();
  await radio(page, 'Huidige stap').click();
  await expect(preview(page).locator('.xped-step-title')).toHaveText('Tweede stap');
});

test('a phone preview cannot start on a hidden step', async ({ academyPage: page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 375, height: 667 });
  const url = await createPreviewCourse(request, academyOrigin, 'elearning', true);
  await page.goto(url + '&step=secret');
  await expect(preview(page).locator('.xped-hero-title')).toBeVisible();
  await expect(radio(page, 'Startpagina')).toHaveAttribute('aria-checked', 'true');
  await expect(radio(page, 'Huidige stap')).toBeDisabled();
  await expect(radio(page, 'Afrondingspagina')).toBeDisabled();
  await expect(radio(page, 'Huidige stap')).toHaveCSS('cursor', 'not-allowed');
});
