const { test, expect } = require('./helpers/academy-service');

const AUTH = { Authorization: 'Bearer academy-preview-token' };
const LONG_ADDRESS = 'jacqueline.vandermeulen@fysiotherapie-noord.nl';

async function createCourse(request, origin, title) {
  const { expedition: starter } = await (await request.get(origin + '/api/academy/starters/wij-teams-live', { headers: AUTH })).json();
  const made = await request.post(origin + '/api/elearning/expeditions', { headers: AUTH, data: { ...starter, title } });
  expect(made.ok()).toBe(true);
  return (await made.json()).expedition.id;
}

/* A course with two groups, a team member and one shared answer, so every sharing and report control shows. */
async function sharedCourse(request, origin) {
  const id = await createCourse(request, origin, 'Gedeelde cursus ' + Date.now());
  const api = origin + '/api/elearning/expeditions/' + id;
  await request.post(origin + '/api/academy/courses/' + id + '/kind', { headers: AUTH, data: { deliveryMode: 'elearning' } });
  const sharing = await request.post(api + '/sharing', { headers: AUTH, data: {
    action: 'update_public', enabled: true, collectResponses: true, groups: [{ name: 'Beijum' }, { name: 'Selwerd' }] } });
  expect(sharing.ok()).toBe(true);
  const { share } = await sharing.json();
  const invite = await request.post(origin + '/api/academy/team/invitations', { headers: AUTH,
    data: { email: LONG_ADDRESS, role: 'edit', courses: [id] } });
  expect(invite.ok()).toBe(true);
  const { expedition } = await (await request.get(origin + '/api/elearning/public/' + share.token)).json();
  const steps = expedition.modules.flatMap(module => module.steps);
  const answer = await request.post(origin + '/api/elearning/public/' + share.token + '/responses', { data: {
    sessionId: 'lrn_consistency', cohort: 'default', consent: true, collectionVersion: expedition.shareOptions.collectionVersion,
    answers: {}, visitedStepIds: steps.map(item => item.id), completed: true, activeTimeDisclosure: 1,
  } });
  expect(answer.ok()).toBe(true);
  return id;
}

const luminance = colour => {
  const [r, g, b] = colour.match(/[\d.]+/g).slice(0, 3).map(Number).map(value => {
    const channel = value / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

test.describe('a laptop', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('the first drawing of an empty folder takes the focus once it is saved', async ({ academyPage: page, academyOrigin }) => {
    await page.goto(academyOrigin + '/tekeningen');
    await page.getByRole('button', { name: 'Nieuwe map' }).click();
    await page.getByLabel('Naam van de map').fill('Lege map ' + Date.now());
    await page.getByRole('button', { name: 'Opslaan' }).click();
    const first = page.getByRole('button', { name: 'Tekening in deze map maken' });
    await first.focus();
    await page.keyboard.press('Enter');
    const editor = page.getByRole('dialog', { name: 'Nieuwe tekening' });
    await expect(editor).toBeVisible();
    await editor.getByRole('button', { name: 'Ik heb al code' }).click();
    await editor.locator('.xd-code').evaluate(field => {
      field.value = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1120 500"><title>Eerste tekening</title>'
        + '<rect width="1120" height="500" fill="#FAF8F4"/><circle cx="560" cy="250" r="120" fill="#FFD617"/></svg>';
      field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertFromPaste' }));
    });
    await expect(editor.getByLabel('Titel')).toHaveValue('Eerste tekening');
    await editor.getByRole('button', { name: 'Opslaan' }).click();
    await expect(editor).toBeHidden();
    // The button that opened the editor went away with the empty folder; the new drawing's card has the focus.
    await expect(first).toBeHidden();
    await expect(page.locator('#xd-grid .xd-card', { hasText: 'Eerste tekening' }).locator('.xd-card-open')).toBeFocused();
  });

  test('closing a drawing puts keyboard focus back on the card or button that opened it', async ({ academyPage: page, academyOrigin }) => {
    await page.goto(academyOrigin + '/tekeningen');
    const card = page.locator('#xd-grid .xd-card-open').nth(2);
    await card.focus();
    await page.keyboard.press('Enter');
    const editor = page.getByRole('dialog', { name: 'Tekening bewerken' });
    await expect(editor).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(editor).toBeHidden();
    await expect(page.locator('#xd-grid .xd-card-open').nth(2)).toBeFocused();

    await page.locator('#xd-grid .xd-card-open').nth(2).press('Enter');
    await expect(editor).toBeVisible();
    await editor.getByRole('button', { name: 'Annuleren' }).click();
    await expect(editor).toBeHidden();
    await expect(page.locator('#xd-grid .xd-card-open').nth(2)).toBeFocused();

    const newDrawing = page.getByRole('button', { name: 'Nieuwe tekening' });
    await newDrawing.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog', { name: 'Nieuwe tekening' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(newDrawing).toBeFocused();
  });

  test('every appearance choice shows its own icon at full size', async ({ academyPage: page, academyOrigin }) => {
    await page.goto(academyOrigin + '/instellingen');
    for (const choices of [page.locator('main [data-academy-theme]'), page.locator('#ac-settings-popover [data-academy-theme]')]) {
      if (await choices.first().isHidden()) await page.locator('#ac-settings-toggle').click();
      await expect(choices).toHaveCount(3);
      for (const choice of await choices.all()) {
        const icon = await choice.locator('svg').boundingBox();
        expect(Math.round(icon.width)).toBe(16);
        expect(Math.round(icon.height)).toBe(16);
      }
    }
  });

  test('team addresses never break inside a word, in the table or in the cards of a narrower window', async ({ academyPage: page, academyOrigin, request }) => {
    await sharedCourse(request, academyOrigin);
    await request.post(academyOrigin + '/api/academy/team/invitations', { headers: AUTH, data: { email: 'auteur@example.test', role: 'author' } });
    await page.setViewportSize({ width: 1512, height: 982 });
    await page.goto(academyOrigin + '/team');
    const addresses = page.locator('.xc-team-table .xc-person-info > *');
    await expect(page.locator('.xc-team-table .xc-person-info', { hasText: LONG_ADDRESS }).first()).toBeVisible();
    // The address is part of the button's name, so it can be heard even where it ends in an ellipsis.
    await expect(page.getByRole('button', { name: 'Bewerken · ' + LONG_ADDRESS, exact: true }).first()).toHaveAttribute('title', LONG_ADDRESS);
    const shown = () => addresses.evaluateAll(items => items.map(item => ({ text: item.textContent,
      lines: Math.round(item.getBoundingClientRect().height / parseFloat(getComputedStyle(item).lineHeight)),
      whole: item.scrollWidth <= item.clientWidth })));
    const row = page.locator('.xc-team-table tbody tr').first();
    await expect(row).toHaveCSS('display', 'table-row');
    for (const address of await shown()) {
      expect(address.lines, address.text).toBe(1);
      if (address.text.length < 25) expect(address.whole, address.text).toBe(true);
    }
    // Roles, course counts and actions keep one line in the table.
    const tall = await page.locator('.xc-team-table :is(.xc-role-trigger, .xc-courses-chip, .xc-team-actions-inner)')
      .evaluateAll(nodes => nodes.filter(node => node.offsetHeight > 48).length);
    expect(tall).toBe(0);

    // With less room every person becomes a card, and every address fits in it.
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(row).toHaveCSS('display', 'block');
    for (const address of await shown()) expect(address, address.text).toEqual({ ...address, lines: 1, whole: true });
  });

  test('page titles and their main buttons line up the same way on every Studio page', async ({ academyPage: page, academyOrigin, request }) => {
    await createCourse(request, academyOrigin, 'Koppen ' + Date.now());
    const heading = async path => {
      await page.goto(academyOrigin + path);
      const button = page.locator('main .btn.primary').first();
      await expect(button).toBeVisible();
      const title = await page.locator('main h1').first().boundingBox();
      const action = await button.boundingBox();
      return { size: await page.locator('main h1').first().evaluate(node => getComputedStyle(node).fontSize),
        offset: Math.abs((title.y + title.height / 2) - (action.y + action.height / 2)), icon: await button.locator('svg').count() };
    };
    const overview = await heading('/');
    for (const path of ['/tekeningen', '/team']) {
      const other = await heading(path);
      expect(other.size, path).toBe(overview.size);
      expect(other.offset, path).toBeLessThanOrEqual(overview.offset + 1);
      expect(other.icon, path).toBe(overview.icon);
    }
  });

  test('the segmented switches of the Studio have one size and one look for the chosen part', async ({ academyPage: page, academyOrigin, request }) => {
    // Two kinds of course, so the results page offers its kind switch.
    await createCourse(request, academyOrigin, 'Presentatie ' + Date.now());
    await sharedCourse(request, academyOrigin);
    const look = async (path, group) => {
      await page.goto(academyOrigin + path);
      const track = page.locator(group).first();
      await expect(track).toBeVisible();
      return track.evaluate(node => {
        const parts = [...node.querySelectorAll('button')];
        const chosen = parts.find(part => part.matches('[aria-pressed="true"], [aria-selected="true"], .is-active'));
        const style = getComputedStyle(chosen);
        return { track: Math.round(node.getBoundingClientRect().height), part: Math.round(chosen.getBoundingClientRect().height),
          font: style.fontSize + '/' + style.fontWeight, ink: style.color };
      });
    };
    const results = await look('/resultaten', '#ac-index-kinds');
    expect(await look('/instellingen', 'main .ac-choice')).toEqual(results);
    expect(await look('/team', '.xc-team-filters')).toEqual(results);
  });

  test('icons in buttons of the Studio share one line weight', async ({ academyPage: page, academyOrigin, request }) => {
    await createCourse(request, academyOrigin, 'Iconen ' + Date.now());
    await page.goto(academyOrigin + '/expedities');
    const menu = page.locator('.el-exp-card-actions .el-dd-trigger svg').first();
    await expect(menu).toBeVisible();
    const weights = await page.locator('.ac-search-trigger svg, .ac-route svg, .app-select-button svg, .el-exp-card-actions .el-dd-trigger svg')
      .evaluateAll(icons => [...new Set(icons.map(icon => getComputedStyle(icon).strokeWidth))]);
    expect(weights).toEqual(['1.85px']);
  });

  test('the page that does not exist has its title in the display face and its code after the way back', async ({ academyPage: page, academyOrigin }) => {
    const response = await page.goto(academyOrigin + '/bestaat-niet');
    expect(response.status()).toBe(404);
    const title = page.getByRole('heading', { level: 1, name: 'Deze pagina bestaat niet' });
    expect(await title.evaluate(node => getComputedStyle(node).fontFamily)).toMatch(/^"?Nohemi/);
    expect(await page.locator('.academy-error-copy > *').evaluateAll(nodes => nodes.map(node => node.className || node.tagName)))
      .toEqual(['academy-error-brand', 'H1', 'P', 'btn primary', 'academy-error-code']);
    await expect(page.locator('.academy-error-code')).toHaveText('Foutcode 404');
  });
});

test.describe('the dark theme', () => {
  test.use({ viewport: { width: 1280, height: 800 }, colorScheme: 'dark' });

  test('the course page main button is light on the dark hero, and illustrations sit on a dark panel', async ({ academyPage: page, academyOrigin, request, browser }) => {
    const id = await createCourse(request, academyOrigin, 'Donker ' + Date.now());
    await page.goto(academyOrigin + '/expedities/' + id);
    const present = page.locator('#xc-present');
    await expect(present).toBeVisible();
    const button = luminance(await present.evaluate(node => getComputedStyle(node).backgroundColor));
    const hero = luminance(await page.locator('.xc-course-heading').evaluate(node => getComputedStyle(node).backgroundColor));
    expect((button + 0.05) / (hero + 0.05)).toBeGreaterThan(3);

    await page.goto(academyOrigin + '/bestaat-niet');
    expect(luminance(await page.locator('.academy-error-art').evaluate(node => getComputedStyle(node).backgroundColor))).toBeLessThan(0.1);
    // The sign-in page, for someone who is not signed in.
    const visitor = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: 'dark' });
    await visitor.route('**/*', route => new URL(route.request().url()).origin === academyOrigin ? route.continue() : route.abort());
    const signIn = await visitor.newPage();
    await signIn.goto(academyOrigin + '/inloggen');
    expect(luminance(await signIn.locator('.academy-auth-landscape').evaluate(node => getComputedStyle(node).backgroundColor))).toBeLessThan(0.1);
    await visitor.close();
  });
});

test.describe('a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('a long address keeps every team card on the screen', async ({ academyPage: page, academyOrigin, request }) => {
    await sharedCourse(request, academyOrigin);
    await page.goto(academyOrigin + '/team');
    await expect(page.locator('.xc-team-table .xc-person-info', { hasText: LONG_ADDRESS }).first()).toBeVisible();
    const panel = await page.locator('.xc-team').boundingBox();
    const edges = await page.locator('.xc-team-table, .xc-team-table tbody tr, .xc-team-table td > *').evaluateAll(nodes =>
      nodes.filter(node => node.offsetWidth).map(node => node.getBoundingClientRect().right));
    for (const edge of edges) expect(edge).toBeLessThanOrEqual(panel.x + panel.width + 0.5);
  });

  test('sharing, team and report controls are big enough to tap', async ({ academyPage: page, academyOrigin, request }) => {
    const id = await sharedCourse(request, academyOrigin);
    // Every point within 22 px of a control's middle belongs to that control.
    const tappable = locator => locator.evaluateAll(nodes => nodes.filter(node => node.offsetWidth).map(node => {
      node.scrollIntoView({ block: 'center' });
      const box = node.getBoundingClientRect();
      const x = box.left + box.width / 2, y = box.top + box.height / 2;
      return { name: node.textContent.trim() || node.getAttribute('aria-label'), height: Math.round(box.height),
        reach: [[0, -21.5], [0, 21.5]].every(([dx, dy]) => node.contains(document.elementFromPoint(x + dx, y + dy))) };
    }));
    await page.goto(academyOrigin + '/expedities/' + id + '#delen');
    await expect(page.locator('.xc-group-item').first()).toBeVisible();
    for (const control of await tappable(page.locator('.xc-text-action'))) expect(control.height, control.name).toBeGreaterThanOrEqual(44);

    await page.goto(academyOrigin + '/team');
    await expect(page.locator('.xc-filter-pill').first()).toBeVisible();
    for (const control of await tappable(page.locator('.xc-filter-pill, .xc-role-trigger, .xc-identity-btn'))) expect(control.height, control.name).toBeGreaterThanOrEqual(44);
    for (const chip of await tappable(page.locator('.xc-courses-chip'))) expect(chip.reach, chip.name).toBe(true);

    await page.goto(academyOrigin + '/expedities/' + id + '/resultaten');
    await expect(page.locator('#academy-report-reset')).toBeVisible();
    for (const control of await tappable(page.locator('#academy-report-reset'))) expect(control.height).toBeGreaterThanOrEqual(44);
    for (const info of await tappable(page.locator('.academy-metric-info'))) expect(info.reach, info.name).toBe(true);
  });

  test('the course page keeps its header short and its breadcrumb clear of the search button', async ({ academyPage: page, academyOrigin, request }) => {
    const id = await createCourse(request, academyOrigin, 'Een expeditie met een lange titel voor de telefoon');
    await page.goto(academyOrigin + '/expedities/' + id + '/resultaten');
    const crumbs = page.locator('.ac-crumbs > :is(a, span)');
    await expect(page.locator('.ac-crumbs > span[aria-current]')).toBeVisible();
    // One step back and the page itself.
    await expect(page.locator('.ac-crumbs > a[href="/"]')).toBeHidden();
    await expect(page.locator('.ac-crumbs > a[href="/expedities"]')).toBeHidden();
    const last = await crumbs.evaluateAll(nodes => Math.max(...nodes.filter(node => node.offsetWidth).map(node => node.getBoundingClientRect().right)));
    const search = await page.locator('#ac-search-trigger').boundingBox();
    expect(last).toBeLessThanOrEqual(search.x);

    await page.goto(academyOrigin + '/expedities/' + id);
    const hero = page.locator('.xc-course-heading');
    await expect(page.locator('#xc-title')).toHaveText(/lange titel/);
    expect((await hero.boundingBox()).height).toBeLessThan(844 * 0.4);
    const rows = await page.locator('.xc-hero-actions .btn').evaluateAll(nodes => new Set(nodes.map(node => Math.round(node.getBoundingClientRect().top))).size);
    expect(rows).toBe(1);
  });

  test('a translation action stays compact and the group explanation uses the full width', async ({ academyPage: page, academyOrigin, request }) => {
    const id = await createCourse(request, academyOrigin, 'Vertalen op de telefoon ' + Date.now());
    await page.goto(academyOrigin + '/expedities/' + id + '#vertalingen');
    const edit = page.locator('.xc-translation-row').first().getByRole('link');
    await expect(edit).toHaveText('Vertalen');
    const cell = await edit.evaluate(node => node.parentElement.getBoundingClientRect().width);
    expect((await edit.boundingBox()).width).toBeLessThan(cell / 2);
    await expect(page.getByRole('columnheader',{name:'Status'})).toHaveCount(0);

    await page.goto(academyOrigin + '/expedities/' + id + '#delen');
    const intro = page.getByText('Maak voor elke groep een eigen deelnemerslink');
    await expect(intro).toBeVisible();
    const panel = await page.locator('#xc-delen').boundingBox();
    expect((await intro.boundingBox()).width).toBeGreaterThan(panel.width * 0.9);
  });
});
