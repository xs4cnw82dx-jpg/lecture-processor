const { test, expect } = require('./helpers/academy-service');

const headers = { Authorization: 'Bearer academy-preview-token' };

async function publish(request, origin) {
  const library = origin + '/api/elearning/expeditions';
  const course = await request.post(library, { headers, data: {
    title: 'Workshop', enabledLanguages: ['nl', 'de'], defaultLanguage: 'nl',
    modules: [{ id: 'm1', title: { nl: 'Start', de: 'Start' }, steps: [
      { id: 's1', title: { nl: 'Plan', de: 'Plan' }, blocks: [] },
    ] }],
  } });
  expect(course.ok()).toBe(true);
  const { expedition } = await course.json();
  const endpoint = library + '/' + expedition.id + '/sharing';
  const response = await request.post(endpoint, {
    headers, data: { action: 'update_public', enabled: true, collectResponses: true, groups: [{ name: 'West' }] },
  });
  const { share } = await response.json();
  return { path: '/start/' + share.token, group: share.groups[0].slug, endpoint };
}

for (const [lang, theme, link, back] of [
  ['de', 'dark', 'Datenschutz', 'Zurück zum Kurs'],
  ['nl', 'light', 'Privacy', 'Terug naar de cursus'],
]) {
  for (const paused of [false, true]) {
    const state = paused ? 'paused' : 'active';
    test(`the ${lang} notice keeps the ${state} course language and group without contacting other sites`, async ({ page, academyOrigin, request }) => {
      const published = await publish(request, academyOrigin);
      if (paused) {
        const pause = await request.post(published.endpoint, { headers, data: { action: 'update_public', enabled: false } });
        expect(pause.ok()).toBe(true);
      }
      const { group } = published;
      const path = published.path + (lang === 'de' ? '%20' : '');
      await page.setViewportSize({ width: 375, height: 667 });
      await page.emulateMedia({ colorScheme: theme });
      const other = lang === 'de' ? 'nl' : 'de';
      await page.context().addCookies([{ name: 'xped-language', value: other, url: academyOrigin }]);
      const external = [];
      await page.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.origin === academyOrigin) return route.continue();
        external.push(url.hostname);
        return route.abort();
      });
      const groupKey = lang === 'de' ? 'groep' : 'cohort';
      const response = await page.goto(academyOrigin + path + '?lang=' + lang + '&' + groupKey + '=' + group);
      expect(response.status()).toBe(paused ? 410 : 200);
      await page.getByRole('link', { name: link, exact: true }).click();
      await page.waitForLoadState('load');
      expect.soft(external).toEqual([]);
      await expect(page).toHaveURL(url => url.pathname === path + '/privacy' && url.searchParams.get('lang') === lang);
      expect.soft(await page.locator('html').getAttribute('lang')).toBe(lang);
      await expect(page.getByRole('heading', { name: link, exact: true })).toBeVisible();
      await page.getByRole('link', { name: back }).click();
      await expect(page).toHaveURL(url => url.pathname === path && url.searchParams.get('cohort') === group
        && url.searchParams.get('lang') === lang);
      await expect(page.locator('html')).toHaveAttribute('lang', lang);
      if (paused) await expect(page.getByRole('heading', { level: 1 })).toContainText(lang === 'de' ? 'pausiert' : 'gepauzeerd');
      expect(external).toEqual([]);
    });
  }
}
