const { test, expect } = require('@playwright/test');
const { installAccountFixture } = require('./helpers/batch-fixture');

test.use({ serviceWorkers: 'block' });

test('each PDF choice on the results page asks the server for the matching version', async ({ page }) => {
  const account = await installAccountFixture(page);
  const exports = [];
  await page.route('**/api/auth/user', route => route.fulfill({ json: {
    uid: 'a',
    preferences: { output_language: 'english', onboarding_completed: true },
    credits: { slides: 10 },
  } }));
  await page.route('**/api/verify-email', route => route.fulfill({ json: { allowed: true } }));
  await page.route('**/api/runtime-jobs/active', route => route.fulfill({ json: { jobs: [{
    job_id: 'finished-run', mode: 'slides-only', status: 'processing', step: 1, total_steps: 1,
    step_description: 'Finishing', study_pack_title: 'Cells', started_at: Math.floor(Date.now() / 1000),
  }] } }));
  await page.route('**/status/finished-run', route => route.fulfill({ json: {
    status: 'complete', mode: 'slides-only', step: 1, total_steps: 1, step_description: 'Complete!',
    result: '# Cells', study_features: 'none', study_pack_id: 'pack-1',
  } }));
  await page.route('**/api/study-packs/pack-1/export-pdf?*', route => {
    exports.push(new URL(route.request().url()).searchParams.get('include_answers'));
    return route.fulfill({ contentType: 'application/pdf', body: '%PDF-1.4 synthetic' });
  });

  await page.goto('/slides-extraction');
  await expect(page.locator('#results-section')).toHaveClass(/\bvisible\b/);

  for (const [name, filename] of [
    [/PDF \(without answers\)/, 'study-pack-pack-1-no-answers.pdf'],
    [/PDF \(with answers\)/, 'study-pack-pack-1.pdf'],
  ]) {
    await page.locator('#download-button').click();
    const download = page.waitForEvent('download');
    await page.getByRole('menuitem', { name }).click();
    expect((await download).suggestedFilename()).toBe(filename);
  }
  // The server includes the answers unless include_answers says otherwise.
  expect(exports).toEqual(['false', 'true']);
  expect(account.browserErrors).toEqual([]);
});
