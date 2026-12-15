const { test, expect } = require('./helpers/academy-service');

const AUTH = { Authorization: 'Bearer academy-preview-token' };

// Two live meetings answer the balance: one phone still sends levels from 0 to 3, the others send scores from 1 to 5.
async function balanceMeetings(request, origin) {
  const { expedition: starter } = await (await request.get(origin + '/api/academy/starters/wij-teams-live', { headers: AUTH })).json();
  const { expedition } = await (await request.post(origin + '/api/elearning/expeditions', { headers: AUTH, data: starter })).json();
  const api = origin + '/api/elearning/expeditions/' + expedition.id;
  await request.post(api + '/sharing', { headers: AUTH, data: { action: 'update_public', enabled: true, collectResponses: true, groups: [{ name: 'Beijum' }, { name: 'Selwerd' }] } });
  const phones = {
    beijum: [{ fac_geld: 3, fac_steun: 1 }, { _v: 2, fac_geld: 2, fac_steun: 4 }],
    selwerd: [{ _v: 2, fac_geld: 1 }],
  };
  for (const [group, answers] of Object.entries(phones)) {
    const { session, slides } = await (await request.post(api + '/live-sessions', { headers: AUTH, data: { forceNew: true, cohort: group } })).json();
    const index = slides.findIndex(slide => slide.blocks.some(block => block.type === 'balance_scale'));
    const block = slides[index].blocks.find(item => item.type === 'balance_scale');
    await request.patch(origin + '/api/elearning/live-sessions/' + session.code, { headers: AUTH, data: { currentSlideIndex: index + 1 } });
    const { collectionVersion } = await (await request.get(origin + '/api/elearning/public/live/' + session.code + '?sid=lrn_balance_00')).json();
    for (const [phone, value] of answers.entries()) {
      const sent = await request.post(origin + '/api/elearning/public/live/' + session.code + '/answer', { data: {
        sessionId: 'lrn_balance_' + group + phone, blockId: block.id, value, consent: true, collectionVersion } });
      expect((await sent.json()).stored).toBe(true);
    }
    await request.patch(origin + '/api/elearning/live-sessions/' + session.code, { headers: AUTH, data: { status: 'ended' } });
  }
  return expedition;
}

test('the report shows the average score of every balance item, also for older answers', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await balanceMeetings(request, academyOrigin);
  await page.goto(academyOrigin + '/expedities/' + course.id + '/resultaten?tab=questions');
  const card = page.locator('#el-resp-blocks .el-exp-card').filter({ hasText: 'Zorgen over geld' });
  // Level 3 counts as 5: (5 + 2 + 1) / 3 people for money worries, (1 + 4) / 2 for support.
  await expect(card.locator('.el-chart-row').filter({ hasText: 'Zorgen over geld' }).locator('.el-chart-value')).toHaveText('3 100% · Gemiddelde score: 2,7');
  await expect(card.locator('.el-chart-row').filter({ hasText: 'Steun van mensen om je heen' }).locator('.el-chart-value')).toHaveText('2 67% · Gemiddelde score: 2,5');
  await expect(card).toContainText('Gemiddelde belasting: 2,7');
  await expect(card).toContainText('Gemiddelde belastbaarheid: 1,7');

  await page.getByRole('tab', { name: 'Vergelijken' }).click();
  const lines = page.locator('.ac-compare-card').first().locator('dt:has-text("Zorgen over geld") + dd, dt:has-text("Zorgen over geld") + dd + dd');
  await expect(lines.locator('strong')).toHaveText(['3,5 / 5', '1 / 5']);
  await expect(lines.locator('small')).toHaveText(['2', '1']);
  // A screen reader hears the whole score instead of the short form.
  await expect(lines.first().locator('strong')).toHaveAttribute('aria-hidden', 'true');
  await expect(lines.first().locator('.ac-sr').last()).toHaveText('Gemiddelde score 3,5 van 5');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('a remaining balance factor keeps its scores when another scored item was removed', async ({ academyPage: page, academyOrigin, request }) => {
  const { id } = await balanceMeetings(request, academyOrigin);
  const api = academyOrigin + '/api/elearning/expeditions/' + id;
  const headers = { ...AUTH, 'X-Elearning-Session': 'edit-balance' };
  const turn = await (await request.post(api + '/lease', { headers, data: { action: 'acquire' } })).json();
  const { expedition } = await (await request.get(api, { headers })).json();
  const block = expedition.modules.flatMap(mod => mod.steps).flatMap(step => step.blocks)
    .find(item => item.type === 'balance_scale');
  block.data.factors = block.data.factors.filter(factor => factor.id !== 'fac_geld');
  const saved = await request.put(api, {
    headers, data: { ...expedition, lease_token: turn.lease_token, base_revision: expedition.revision, editedLanguage: 'nl' },
  });
  expect(saved.ok()).toBe(true);

  await page.goto(academyOrigin + '/expedities/' + id + '/resultaten?tab=questions');
  const card = page.locator('#el-resp-blocks [data-block="' + block.id + '"]');
  // All three respondents rated the removed item. Two also rated support, with scores 1 and 4.
  const support = card.locator('.el-chart-row').filter({ hasText: 'Steun van mensen om je heen' });
  await expect(support.locator('.el-chart-value')).toHaveText('2 67% · Gemiddelde score: 2,5');
  await expect(card).not.toContainText('Zorgen over geld');
  await expect(card).not.toContainText('Gemiddelde belasting:');
  await expect(card).not.toContainText('Gemiddelde belastbaarheid:');
});
