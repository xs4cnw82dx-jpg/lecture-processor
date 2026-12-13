// Lecture Processor's start page keeps its built-in route heading, route line and highlights heading, in its editor
// and its player, also for a course that holds the Academy's own words for them; its editor adds no fields for them.
const { test, expect } = require('@playwright/test');
const Model = require('../static/js/elearning-model');
const { editorFixture } = require('./helpers/xped-editor');

const OWN = {
  routeTitle: { en: 'Our own route', nl: 'Onze eigen route', de: '' },
  routeCount: { en: 'Four stops, one hour', nl: 'Vier haltes, een uur', de: '' },
  highlightsTitle: { en: 'What you take home', nl: 'Wat je meeneemt', de: '' },
};

test('the Lecture Processor editor shows the built-in headings and route line, without fields for them', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const fixture = await editorFixture(page);
  Object.assign(fixture.exp.startPage, OWN);
  await page.goto('/physio/elearning/visual/edit');
  const card = page.locator('#el-canvas-card');
  await expect(card.locator('.xped-hero-title')).toBeVisible();
  const route = card.locator('.xped-route-intro h2');
  const count = card.locator('.xped-route-count');
  const highlights = card.locator('.xped-highlights-section h2');
  await expect(route).toHaveText(Model.ui('en', 'routeTitle'));
  await expect(count).toHaveText(/^\d+ stations? · ~\d+ min$/);
  await expect(highlights).toHaveText(Model.ui('en', 'courseHighlights'));
  for (const text of [route, count, highlights]) {
    await expect(text).not.toHaveAttribute('contenteditable', /.*/);
    await expect(text).not.toHaveAttribute('data-placeholder', /.*/);
  }
  await expect(card.locator('[data-built-in], .xped-route-intro [role="textbox"]')).toHaveCount(0);
});

test('the Lecture Processor player shows the built-in headings and route line, also above the route in its dialog', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const course = Model.createExpeditionPreset('showcase', 'Een dag onderweg', 'en');
  Object.assign(course.startPage, OWN);
  await page.route('https://**', route => route.abort());
  await page.route('**/api/elearning/public/feedback', route => route.fulfill({ json: { expedition: course } }));
  await page.goto('/elearning/p/feedback?lang=en');
  await expect(page.locator('html')).not.toHaveAttribute('data-academy-player');
  await expect(page.locator('.xped-route-intro h2')).toHaveText(Model.ui('en', 'routeTitle'));
  await expect(page.locator('.xped-route-count')).toHaveText(/^\d+ stations? · ~\d+ min$/);
  await expect(page.locator('.xped-highlights-section h2')).toHaveText(Model.ui('en', 'courseHighlights'));
  await page.locator('.xped-hero-cta-row button').click();
  await page.getByRole('button', { name: Model.ui('en', 'routeButton') }).click();
  await expect(page.locator('#el-player-route-title')).toHaveText(Model.ui('en', 'routeTitle'));
});
