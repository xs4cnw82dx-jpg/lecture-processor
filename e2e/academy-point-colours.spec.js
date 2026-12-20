const { test, expect } = require('./helpers/academy-service');
const headers = { Authorization: 'Bearer academy-preview-token' };

async function openCards(page, request, origin, mobile = false) {
  const title = { nl: 'Kleine stappen', de: 'Kleine Schritte' };
  const draft = {
    title: title.nl, defaultLanguage: 'nl', enabledLanguages: ['nl', 'de'], deliveryMode: 'elearning',
    startPage: { title, takeaway: { points: [
      { id: 'walk', label: { nl: 'Wandel elke dag.', de: 'Gehen Sie jeden Tag spazieren.' } },
      { id: 'empty', label: { nl: '', de: '' } },
      { id: 'rest', label: { nl: 'Neem rust.', de: 'Machen Sie eine Pause.' } },
    ] } },
    modules: [{ id: 'station', title, steps: [{ id: 'first', title, blocks: [{ id: 'intro', type: 'richtext', data: { body: title } }] }] }],
  };
  const created = await request.post(origin + '/api/elearning/expeditions', { headers, data: draft });
  const { expedition } = await created.json();
  const editor = origin + '/expedities/' + expedition.id + '/bewerken';
  await page.goto(editor);
  if (mobile) {
    await page.locator('#ac-small-go').tap();
    await page.locator('.el-pane-btn[data-pane="outline"]').tap();
  }
  await page.getByRole('button', { name: 'Eindkaarten', exact: true }).click();
  return { editor, api: origin + '/api/elearning/expeditions/' + expedition.id };
}

// Sample the flat part of the circles in the actual JPEG, allowing for lossy compression.
async function expectPicture(image, colors) {
  await expect.poll(() => image.evaluate(node => {
    if (!node.naturalWidth) return [];
    const canvas = document.createElement('canvas');
    canvas.width = node.naturalWidth;
    canvas.height = node.naturalHeight;
    const context = canvas.getContext('2d');
    context.drawImage(node, 0, 0);
    return [398, 530].map(y => Array.from(context.getImageData(94, y, 1, 1).data).slice(0, 3));
  }), { timeout: 10000 }).toEqual(colors.map(hex => hex.match(/../g).map(pair => expect.closeTo(parseInt(pair, 16), -1))));
}

test('point colours follow their labels through gaps, reordering, translation, JPEG and print', async ({ academyPage: page, academyOrigin, request }) => {
  await page.setViewportSize({ width: 1490, height: 900 });
  const { editor, api } = await openCards(page, request, academyOrigin);
  const preview = page.locator('.ec-preview img').first();
  await expectPicture(preview, ['1fe4a9', '1fe4a9']);
  await page.getByRole('button', { name: /^Kleur van nummer 3/ }).click();
  await page.getByRole('button', { name: 'Donkerblauw', exact: true }).click();
  await expectPicture(preview, ['1fe4a9', '062940']);
  await page.getByRole('button', { name: /^Kleur van nummer 1/ }).click();
  await page.getByLabel('Eigen kleurcode').fill('#efe2ac');
  await page.getByRole('button', { name: 'Gebruik', exact: true }).click();
  await page.getByRole('button', { name: 'Nummer 3 omhoog' }).click();
  await page.getByRole('button', { name: 'Nummer 2 omhoog' }).click();
  await expect(page.getByLabel('Kernpunt 1')).toHaveValue('Neem rust.');
  await expectPicture(preview, ['062940', 'efe2ac']);
  await expect.poll(async () => {
    const { expedition } = await (await request.get(api, { headers })).json();
    return expedition.startPage.takeaway.points.map(point => [point.id, point.color || '']);
  }).toEqual([['rest', '#062940'], ['walk', '#EFE2AC'], ['empty', '']]);

  await page.goto(editor + '?modus=vertalen&taal=de&filter=alle');
  const field = page.locator('[data-field-key="startPage.takeaway.rest.label"] textarea');
  await field.focus();
  await expect(field).toHaveValue('Machen Sie eine Pause.');
  await expectPicture(page.locator('#el-tr-preview-stage img').first(), ['062940', 'efe2ac']);

  const { share } = await (await request.post(api + '/sharing', {
    headers, data: { action: 'update_public', enabled: true, collectResponses: false },
  })).json();
  await page.goto(academyOrigin + '/start/' + share.token);
  await page.getByRole('button', { name: 'Start de xPEDitie' }).click();
  await page.getByRole('button', { name: 'Afronden', exact: true }).click();
  await expectPicture(page.locator('.xs-card img').first(), ['062940', 'efe2ac']);
  await page.emulateMedia({ media: 'print' });
  const points = page.locator('.xs-print-points li');
  await expect(points).toHaveCount(2);
  await expect(points.first()).toContainText('Neem rust.');
  await expect(points.locator('svg text')).toHaveText(['1', '2']);
  await expect(points.first().locator('circle')).toHaveAttribute('fill', '#062940');
  await expect(points.first().locator('text')).toHaveAttribute('fill', '#ffffff');
  await expect(points.last().locator('circle')).toHaveAttribute('fill', '#efe2ac');
  await expect(points.last().locator('text')).toHaveAttribute('fill', '#062940');
});

test.describe('a narrow editor', () => {
  test.use({ viewport: { width: 375, height: 720 }, hasTouch: true, isMobile: true });

  test('the complete palette stays on the screen and closes without changing a point', async ({ academyPage: page, academyOrigin, request }) => {
    await openCards(page, request, academyOrigin, true);
    const trigger = page.getByRole('button', { name: /^Kleur van nummer 1/ });
    await trigger.tap();
    const dialog = page.getByRole('dialog', { name: /^Kleur van nummer 1/ });
    await expect(dialog).toBeInViewport({ ratio: 1 });
    await dialog.getByLabel('Eigen kleurcode').fill('bad input');
    await dialog.getByRole('button', { name: 'Gebruik', exact: true }).tap();
    await expect(dialog.getByRole('alert')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();
    await expect(trigger.locator('circle')).toHaveAttribute('fill', '#1fe4a9');
  });
});

test('a participant can reopen a live end card with the same numbered colours', async ({ academyPage: page, academyOrigin, request }) => {
  const library = academyOrigin + '/api/elearning/expeditions';
  const { expedition: draft } = await (await request.get(academyOrigin + '/api/academy/starters/wij-teams-live', { headers })).json();
  draft.startPage.takeaway = { points: [
    { id: 'walk', label: { nl: 'Wandel elke dag.' }, color: '#777777' },
    { id: 'rest', label: { nl: 'Neem rust.' }, color: '#ffd617' },
  ] };
  const { expedition } = await (await request.post(library, { headers, data: draft })).json();
  const { session } = await (await request.post(library + '/' + expedition.id + '/live-sessions', { headers, data: {} })).json();
  await page.goto(academyOrigin + '/doe-mee/' + session.code);
  await page.getByRole('button', { name: 'Doe mee' }).click();
  await expect(page.locator('.xl-wait-card')).toBeVisible();
  const ended = await request.patch(academyOrigin + '/api/elearning/live-sessions/' + session.code, { headers, data: { status: 'ended' } });
  expect(ended.ok()).toBe(true);
  const picture = page.locator('.xl-ended-cards .xs-card img').first();
  await expectPicture(picture, ['777777', 'ffd617']);
  await page.reload();
  await expectPicture(picture, ['777777', 'ffd617']);
  await expect(page.locator('.xs-print-points li text').first()).toHaveAttribute('fill', '#000000');
});
