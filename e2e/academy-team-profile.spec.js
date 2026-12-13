const { test, expect } = require('./helpers/academy-service');

const headers = { Authorization: 'Bearer academy-preview-token' };

async function assign(request, origin, email, title, role) {
  const library = origin + '/api/elearning/expeditions';
  const created = await request.post(library, { headers, data: { title } });
  expect(created.ok()).toBe(true);
  const { expedition } = await created.json();
  const updated = await request.post(library + '/' + expedition.id + '/sharing', {
    headers, data: { action: 'add_member', email, role },
  });
  expect(updated.ok()).toBe(true);
  return expedition.id;
}

async function member(request, origin, email) {
  const team = await request.get(origin + '/api/academy/team', { headers });
  expect(team.ok()).toBe(true);
  return (await team.json()).people.find(person => person.email === email);
}

for (const first of ['edit', 'translate']) {
  test('profile edits keep each assignment when the first course role is ' + first, async ({ academyPage: page, academyOrigin, request }) => {
    const email = first + '@example.test';
    const other = first === 'translate' ? 'edit' : 'translate';
    const a = await assign(request, academyOrigin, email, 'Workshop A', first);
    const b = await assign(request, academyOrigin, email, 'Workshop B', other);
    const getPerson = () => member(request, academyOrigin, email);
    await page.goto(academyOrigin + '/team');
    const row = page.locator('#xc-team-list tr', { hasText: email });
    const dialog = page.locator('#xc-dialog');
    const save = async () => {
      await dialog.locator('button[type=submit]').click();
      await expect(dialog).toBeHidden();
    };
    await row.locator('.xc-identity-btn').click();
    await expect(dialog.locator('.app-select-button')).toHaveText('Per expeditie');
    await expect(dialog.locator('input[name=courses][value="' + b + '"]')).toBeDisabled();
    await dialog.locator('input[name=name]').fill('Team ' + first);
    await save();
    const expected = { [a]: first, [b]: other };
    const assignments = person => Object.fromEntries(person.courses.map(course => [course.id, course.role]));
    const renamed = await getPerson();
    expect(renamed.name).toBe('Team ' + first);
    expect(assignments(renamed)).toEqual(expected);

    await row.locator('.xc-identity-btn').click();
    await dialog.locator('input[name=avatarInitials]').fill('AB');
    await dialog.locator('.xc-tone-swatch[data-avatar-tone=blue]').click();
    await save();
    const updated = await getPerson();
    expect(updated).toMatchObject({ avatarInitials: 'AB', avatarTone: 'blue' });
    expect(assignments(updated)).toEqual(expected);

    await row.locator('.xc-identity-btn').click();
    await dialog.locator('.app-select-button').click();
    await dialog.getByRole('option', { name: 'Vertaler', exact: true }).click();
    await save();
    expect(assignments(await getPerson())).toEqual({ [a]: 'translate', [b]: 'translate' });

    await row.locator('.xc-identity-btn').click();
    await dialog.locator('input[name=courses][value="' + b + '"]').uncheck();
    await save();
    expect(assignments(await getPerson())).toEqual({ [a]: 'translate' });
  });
}

test('saving an unchanged profile leaves assignments made in another tab intact', async ({ academyPage: page, academyOrigin, request }) => {
  const email = 'colleague@example.test';
  const a = await assign(request, academyOrigin, email, 'First course', 'edit');
  await page.goto(academyOrigin + '/team');
  await page.locator('#xc-team-list tr', { hasText: email }).locator('.xc-identity-btn').click();
  const b = await assign(request, academyOrigin, email, 'New course', 'translate');
  const dialog = page.locator('#xc-dialog');
  await dialog.locator('button[type=submit]').click();
  await expect(dialog).toBeHidden();
  const updated = await member(request, academyOrigin, email);
  expect(Object.fromEntries(updated.courses.map(c => [c.id, c.role]))).toEqual({ [a]: 'edit', [b]: 'translate' });
});
