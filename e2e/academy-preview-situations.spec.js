const { test, expect } = require('./helpers/academy-service');

const AUTH = { Authorization: 'Bearer academy-preview-token' };

/* A course of this type from the starter of a meeting, optionally collecting answers, opened in the editor on
   this step. */
async function openCourse(page, request, origin, kind, { stepId = 'stp_2', collect = false } = {}) {
  const { expedition: starter } = await (await request.get(origin + '/api/academy/starters/wij-teams-live', { headers: AUTH })).json();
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
const choices = (page, label) => page.getByRole('radiogroup', { name: label }).getByRole('radio').allInnerTexts();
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

  // Both: a switch at the top, and each situation has its own sizes and pages.
  await openCourse(page, request, academyOrigin, 'hybrid');
  await showPreview(page);
  await expect(page.locator('#el-pv-kind')).toBeHidden();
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

  // The QR code's scripts are fetched when the waiting screen first shows the code.
  expect(scripts).toEqual([]);
  await radio(page, 'Wachtscherm').click();
  await expect(screen.locator('.xp-lobby-title')).toHaveText('Begrijp je pijn, stap voor stap');
  expect(scripts).toHaveLength(2);
  await expect(screen.locator('.xp-qr-box svg')).toBeVisible();
  await expect(screen.locator('.xp-qr-code-big')).toHaveText('ABC 234');
  await expect(screen.locator('.xp-slide-counter')).toHaveText('Startscherm');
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
  await expect(device.locator('.ac-phone-url')).toHaveText(new RegExp('^' + host.replace(/\./g, '\\.') + '/start/'));
  await expect(device.locator('.ac-phone-time')).toHaveText('9:41');
  await expect(phone(page).locator('.xped-step-title')).toBeVisible();
  expect(await phone(page).locator('body').evaluate(() => [innerWidth, innerHeight])).toEqual([390, 664]);
  // The whole phone fits in the room below the switches.
  const box = await device.boundingBox();
  expect(box.y + box.height).toBeLessThanOrEqual(900);
  expect(box.width).toBeGreaterThan(250);
  await radio(page, 'Tijdens de presentatie').click();
  await radio(page, 'Telefoon').click();
  await expect(device.locator('.ac-phone-url')).toHaveText(host + '/doe-mee');
  // Dark as on a phone set to dark: only on their own, where the page follows it.
  await radio(page, 'Zelf volgen').click();
  await radio(page, 'Telefoon').click();
  await radio(page, 'Donker').click();
  await expect(device).toHaveAttribute('data-appearance', 'dark');
  await expect(phone(page).locator('body')).toHaveAttribute('data-learner-appearance', 'dark');
});

test('the editor shows the settings that the type of the course uses, and keeps the others', async ({ academyPage: page, academyOrigin, request }) => {
  const stepSettings = page.getByRole('dialog', { name: 'Instellingen van deze stap' });
  const station = page.locator('#el-inspector-body');
  async function check(kind, live, alone) {
    const { expedition } = await openCourse(page, request, academyOrigin, kind);
    // The step: the beamer, speaker notes and the phone in the room belong to a presentation.
    await page.getByRole('button', { name: 'Instellingen van deze stap' }).click();
    await expect(stepSettings.getByRole('heading', { name: 'Op de beamer' })).toHaveCount(live ? 1 : 0);
    await expect(stepSettings.getByRole('heading', { name: 'Tekst op de telefoon' })).toHaveCount(live ? 1 : 0);
    await expect(stepSettings.getByRole('heading', { name: 'Status' })).toBeVisible();
    await stepSettings.getByRole('button', { name: 'Klaar' }).click();
    await expect(page.locator('#el-presenter-notes-drawer')).toBeVisible({ visible: live });
    await expect(page.locator('.el-beamer-fit')).toHaveCount(live ? 1 : 0);
    // The station: minutes, the milestone and jumps belong to people on their own.
    await page.getByRole('tab', { name: 'Station', exact: true }).click();
    await expect(station.getByText('Bericht na het afronden van een station')).toHaveCount(alone ? 1 : 0);
    await expect(station.getByText('Geschatte duur in minuten (1–120)')).toHaveCount(alone ? 1 : 0);
    await expect(station.locator('.el-beamer-settings')).toHaveCount(live ? 1 : 0);
    // The start page: the intro video and the closing page belong to people on their own.
    await page.locator('#el-nav-start-page').click();
    await page.getByRole('tab', { name: 'Instellingen', exact: true }).click();
    await expect(station.getByText('Link naar een introductievideo (YouTube of Vimeo)').or(station.locator('.el-completion-settings'))).toHaveCount(alone ? 2 : 0);
    await expect(station.locator('.el-live-start-note')).toHaveCount(alone ? 0 : 1);
    return expedition;
  }
  await check('elearning', false, true);
  const presentation = await check('presentation', true, false);
  await check('hybrid', true, true);
  // Hiding is not deleting: what was set stays in the course.
  const saved = (await (await request.get(academyOrigin + '/api/elearning/expeditions/' + presentation.id, { headers: AUTH })).json()).expedition;
  expect(saved.modules[0].milestoneMessage.nl).toBeTruthy();
});
