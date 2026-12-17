const { test, expect } = require('./helpers/academy-service');

const headers = { Authorization: 'Bearer academy-preview-token' };
const label = (nl, de) => ({ nl, de });

async function sharedPlans(request, origin) {
  const plan = { id: 'my_plan', type: 'mini_plan', data: {
    title: label('Mijn eerste stap', 'Mein erster Schritt'), planVersion: 2, followUpEnabled: true,
    suggestions: [{ id: 'walk', label: label('Elke dag 10 minuten wandelen', 'Täglich 10 Minuten spazieren gehen') },
      { id: 'sleep', label: label('Op een vaste tijd naar bed', 'Jeden Tag zur gleichen Zeit ins Bett gehen') }],
    followUps: [{ id: 'when', label: label('Wanneer?', 'Wann?') },
      { id: 'route', actionId: 'walk', label: label('Welke route?', 'Welcher Weg?') }],
  } };
  const api = origin + '/api/elearning';
  const created = await request.post(api + '/expeditions', { headers, data: {
    title: 'Miniplan', defaultLanguage: 'nl', enabledLanguages: ['nl', 'de'],
    modules: [{ id: 'module', title: label('Mijn week', 'Meine Woche'), domain: 'bio',
      steps: [{ id: 'step', title: label('Aan de slag', 'Los geht’s'), blocks: [plan] }] }],
  } });
  const { expedition } = await created.json();
  const course = api + '/expeditions/' + expedition.id;
  const { share } = await (await request.post(course + '/sharing', { headers,
    data: { action: 'update_public', enabled: true, collectResponses: true } })).json();
  const self = api + '/public/' + share.token;
  const { collectionVersion } = (await (await request.get(self)).json()).expedition.shareOptions;
  const privatePlan = { ids: ['walk'], custom: ['Privéactiviteit'], details: [
    { actionId: 'walk', questionId: 'when', text: 'Privétijdstip' }], shareDetails: false };
  const saved = await request.post(self + '/responses', { data: {
    sessionId: 'lrn_own_plan', visitedStepIds: ['step'], answers: { my_plan: privatePlan }, consent: true, collectionVersion,
  } });
  expect(saved.ok()).toBe(true);

  const { session } = await (await request.post(course + '/live-sessions', { headers, data: { forceNew: true } })).json();
  const live = api + '/public/live/' + session.code;
  const control = api + '/live-sessions/' + session.code;
  await request.patch(control, { headers, data: { currentSlideIndex: 1 } });
  const phone = await (await request.get(live + '?sid=lrn_phone_plan')).json();
  const value = { ids: ['walk', 'sleep'], custom: ['Tuinieren'], shareDetails: true, details: [
    { actionId: 'sleep', questionId: 'when', text: 'Om tien uur' },
    { actionId: 'walk', questionId: 'when', text: 'Na het eten' },
    { actionId: 'walk', questionId: 'route', text: 'Langs het water' },
    { actionId: 'own:0', questionId: 'when', text: 'Iedere zaterdag' },
  ] };
  const sent = await request.post(live + '/answer', { data: {
    sessionId: 'lrn_phone_plan', blockId: plan.id, value, consent: true, collectionVersion: phone.collectionVersion,
  } });
  expect((await sent.json()).stored).toBe(true);
  await request.patch(control, { headers, data: { status: 'ended' } });
  return origin + '/expedities/' + expedition.id + '/resultaten?tab=questions';
}

test('Miniplan 2.0 counts choices independently of writing and groups shared text under the right action', async ({ academyPage: page, academyOrigin, request }) => {
  const url = await sharedPlans(request, academyOrigin);
  await page.goto(url);
  const card = page.locator('#el-resp-blocks [data-block="my_plan"]');
  await expect(card).toContainText('2 deelnemers');
  await expect(card.locator('.el-chart-value')).toHaveText(['2 van 2 (100%)', '1 van 2 (50%)']);
  await expect(card).not.toContainText('Privé');
  await card.getByText('Tabel bekijken').click();
  await expect(card.getByRole('table').getByRole('cell')).toHaveText([
    'Elke dag 10 minuten wandelen', '2 van 2 (100%)', 'Op een vaste tijd naar bed', '1 van 2 (50%)',
  ]);
  await card.getByText('3 acties met gedeelde tekst').click();
  const walking = card.locator('section').filter({ hasText: 'Elke dag 10 minuten wandelen' });
  await expect(walking.getByText('Na het eten')).toBeVisible();
  await expect(walking.getByText('Langs het water')).toBeVisible();
  await expect(walking).not.toContainText('Om tien uur');
  const custom = card.locator('section').filter({ hasText: 'Tuinieren' });
  await expect(custom.getByText('Iedere zaterdag')).toBeVisible();
  await card.getByRole('button', { name: 'Stap bekijken' }).click();
  const drawer = page.getByRole('dialog');
  await expect(drawer.getByText('Om tien uur')).toBeVisible();
  await expect(drawer).not.toContainText('Privé');
  await page.keyboard.press('Escape');
  await page.goto(url + '&kind=self');
  await expect(card).toContainText('1 deelnemer');
  await expect(card.locator('.el-chart-value')).toHaveText(['1 van 1 (100%)', '0 van 1 (0%)']);
  await expect(card).toContainText('Niemand heeft geschreven antwoorden gedeeld');
  await expect(card).not.toContainText('Na het eten');
});

test('the German report keeps the shared words verbatim on a narrow phone', async ({ academyPage: page, academyOrigin, request }) => {
  const url = await sharedPlans(request, academyOrigin);
  await page.context().addCookies([{ name: 'xped-language', value: 'de', url: academyOrigin }]);
  await page.setViewportSize({ width: 360, height: 800 });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto(url);
  const card = page.locator('#el-resp-blocks [data-block="my_plan"]');
  await expect(card).toContainText('Mein erster Schritt');
  await card.getByRole('button', { name: 'Schritt ansehen' }).click();
  const drawer = page.getByRole('dialog');
  await expect(drawer.getByText('Welcher Weg?')).toBeVisible();
  await expect(drawer.getByText('Langs het water')).toBeVisible();
  expect(await drawer.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
