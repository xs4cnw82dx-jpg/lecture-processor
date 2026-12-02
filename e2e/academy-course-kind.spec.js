const { test, expect } = require('./helpers/academy-service');

const AUTH = { Authorization: 'Bearer academy-preview-token' };

test('authors tell e-learnings and interactive presentations apart, and archive what is done', async ({ academyPage: page, academyOrigin, request }) => {
  for (const [title, deliveryMode] of [['Zelf volgen', 'elearning'], ['Avond in de wijk', 'presentation']]) {
    const made = await request.post(academyOrigin + '/api/elearning/expeditions', { headers: AUTH, data: { title, deliveryMode } });
    expect(made.ok()).toBe(true);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(academyOrigin + '/expedities');
  const row = title => page.getByRole('row').filter({ hasText: title });
  await expect(row('Avond in de wijk').locator('.ac-kind-badge')).toHaveText('Interactieve presentatie');

  const choose = async (filter, option) => {
    await page.locator(filter + '-button').click();
    await page.locator(filter + '-menu').getByRole('option', { name: option, exact: true }).click();
  };
  await choose('#ac-library-kind', 'Interactieve presentatie');
  await expect(row('Zelf volgen')).toHaveCount(0);
  await expect(row('Avond in de wijk')).toBeVisible();
  await choose('#ac-library-kind', 'Alle soorten');

  // The kind is changed from the menu of the course.
  await row('Zelf volgen').getByRole('button', { name: /Meer acties/ }).click();
  await page.getByRole('menuitem', { name: /Soort wijzigen/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Soort wijzigen' });
  await expect(dialog.getByRole('radio', { name: /E-learning/ })).toBeChecked();
  await dialog.getByRole('radio', { name: /Allebei/ }).check();
  await dialog.getByRole('button', { name: 'Opslaan' }).click();
  await expect(row('Zelf volgen').locator('.ac-kind-badge')).toHaveText('Allebei');

  await row('Zelf volgen').getByRole('button', { name: /Meer acties/ }).click();
  await page.getByRole('menuitem', { name: 'Archiveer' }).click();
  await expect(row('Zelf volgen')).toHaveCount(0);
  await choose('#ac-library-archived', 'Gearchiveerde expedities');
  await row('Zelf volgen').getByRole('button', { name: /Meer acties/ }).click();
  await page.getByRole('menuitem', { name: 'Zet terug in de lijst' }).click();
  await expect(row('Zelf volgen')).toHaveCount(0);
  await choose('#ac-library-archived', 'Actieve expedities');
  await expect(row('Zelf volgen')).toBeVisible();
});

test('an erased meeting is gone from the results', async ({ academyPage: page, academyOrigin, request }) => {
  const { expedition: starter } = await (await request.get(academyOrigin + '/api/academy/starters/wij-teams-live', { headers: AUTH })).json();
  const { expedition } = await (await request.post(academyOrigin + '/api/elearning/expeditions', { headers: AUTH, data: starter })).json();
  const api = academyOrigin + '/api/elearning/expeditions/' + expedition.id;
  await request.post(api + '/sharing', { headers: AUTH, data: { action: 'update_public', enabled: true, collectResponses: true } });
  const { session, slides } = await (await request.post(api + '/live-sessions', { headers: AUTH, data: {} })).json();
  const index = slides.findIndex(slide => slide.blocks.some(block => block.type === 'myth_fact'));
  const live = academyOrigin + '/api/elearning/public/live/' + session.code;
  await request.patch(academyOrigin + '/api/elearning/live-sessions/' + session.code, { headers: AUTH, data: { currentSlideIndex: index + 1 } });
  const { collectionVersion } = await (await request.get(live + '?sid=lrn_rehearsal_1')).json();
  const sent = await request.post(live + '/answer', { data: { sessionId: 'lrn_rehearsal_1', blockId: slides[index].blocks.find(block => block.type === 'myth_fact').id, value: 'myth', consent: true, collectionVersion } });
  expect((await sent.json()).stored).toBe(true);
  await page.goto(academyOrigin + '/expedities/' + expedition.id + '/resultaten');
  await expect(page.locator('#ac-report-meetings tbody tr')).toHaveCount(1);
  await page.locator('#ac-report-meetings').getByRole('button', { name: /[Ww]issen|[Vv]erwijder/ }).click();
  const dialog = page.locator('#ac-erase-meeting');
  await expect(dialog).toContainText('1 deelnemer');
  await dialog.locator('[type=submit]').click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('#ac-report-meetings tbody tr')).toHaveCount(0);
});
