const { test, expect } = require('./helpers/academy-service');

const gateway = route => route.fulfill({status:502, contentType:'text/html', body:'<html><body>Bad gateway</body></html>'});

test('the course page explains a gateway error in Dutch and offers a retry', async ({academyPage: page, academyOrigin}) => {
  await page.route('**/api/academy/courses/onbereikbaar/workspace', gateway);
  await page.goto(academyOrigin + '/expedities/onbereikbaar');
  await expect(page.locator('#xc-state p')).toHaveText('Probeer het opnieuw.');
  await expect(page.locator('#xc-retry')).toBeVisible();
});

test('the editor explains a gateway error in Dutch', async ({academyPage: page, academyOrigin}) => {
  await page.route('**/api/elearning/expeditions/onbereikbaar', route => route.request().method() === 'GET' ? gateway(route) : route.fallback());
  await page.goto(academyOrigin + '/expedities/onbereikbaar/bewerken');
  await expect(page.getByText('Verzoek mislukt (502)').first()).toBeVisible();
  await expect(page.getByText(/Unexpected token/)).toHaveCount(0);
});
