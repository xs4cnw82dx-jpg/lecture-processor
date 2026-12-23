// Protect the appearance and wording of the Lecture Processor course player.
const { test, expect } = require('@playwright/test');
const Model = require('../static/js/elearning-model');

const text = value => Model.loc(value, value, value);

test('the Lecture Processor player keeps its own choices, scale, balance and closing buttons', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const quiz = Model.createBlock('mcq');
  quiz.data.question = text('Wat geeft jou rust?');
  const scale = Model.createBlock('scale');
  scale.data.question = text('Hoeveel vertrouwen heb je?');
  const plan = Model.createBlock('mini_plan');
  const balance = Model.createBlock('balance_scale');
  balance.data.scaleStyle = 'classic';
  const course = Model.createExpeditionPreset('blank', 'Een dag onderweg', 'nl');
  course.modules[0].steps[0].blocks = [quiz, scale, plan, balance];
  await page.route(/^https:/, route => route.abort());
  await page.route('**/api/elearning/public/feedback', route => route.fulfill({ json: { expedition: course } }));
  await page.goto('/elearning/p/feedback?lang=nl');
  await expect(page.locator('html')).not.toHaveAttribute('data-academy-player');
  await page.locator('.xped-hero-cta-row button').click();

  // Choices keep their letters and have no ring; the scale keeps its slider.
  const choices = page.locator('.xped-block-mcq .xped-option-btn');
  await expect(choices.first().locator('.xped-option-letter')).toHaveText('A');
  await expect(page.locator('.xped-option-mark')).toHaveCount(0);
  await expect(page.locator('.xped-block-scale input[type=range]')).toBeVisible();
  await expect(page.locator('.xped-number')).toHaveCount(0);
  expect(await page.locator('.xped-block-scale .xped-scale-labels > :last-child').evaluate(node => getComputedStyle(node).textAlign)).not.toBe('end');

  // The own step keeps its hint and its outlined button.
  await expect(page.getByRole('textbox', { name: 'Of voeg je eigen kleine stap toe…' })).toBeVisible();
  await expect(page.locator('.xped-block-mini_plan .xped-input-actions .xped-btn')).toHaveClass(/xped-btn-secondary/);

  // The classic balance keeps its words, its two tabs side by side and the light chosen category.
  const tabs = page.locator('.xb-tabs');
  expect(await tabs.evaluate(node => getComputedStyle(node).display)).toBe('grid');
  const add = page.locator('.xb-panel.is-active .xb-add-summary');
  await expect(add).toHaveText('Iets van jezelf toevoegen');
  await add.click();
  const area = page.locator('.xb-panel.is-active .xb-area').first();
  await area.click();
  await expect(area).toHaveAttribute('aria-pressed', 'true');
  await expect(area).toHaveCSS('background-color', 'rgb(230, 244, 253)');

  // The closing card keeps its copy button and its yellow way back.
  await page.getByRole('button', { name: plan.data.suggestions[0].label.nl }).click();
  await page.getByRole('button', { name: Model.ui('nl', 'finish') }).click();
  const card = page.locator('.xped-completion-card');
  await expect(card.getByRole('button', { name: 'Kopieer tekst', exact: true })).toBeVisible();
  await expect(card.locator('.xped-btn-sun')).toHaveText(Model.ui('nl', 'restart'));
});

test('Lecture Processor keeps its own station header, word field and ranking controls', async ({ page }) => {
  const course = Model.createExpeditionPreset('blank', 'Op weg', 'nl');
  const cloud = Model.createBlock('wordcloud');
  cloud.data.question = text('Wat helpt?');
  const rank = Model.createBlock('ranking');
  course.modules[0].steps[0].blocks = [cloud, rank];
  course.modules[0].steps.push(Model.createStep('Verder'));
  await page.route(/^https:/, route => route.abort());
  await page.route('**/api/elearning/public/words', route => route.fulfill({ json: { expedition: course } }));
  await page.goto('/elearning/p/words?lang=nl');
  await page.locator('.xped-hero-cta-row button').click();
  await expect(page.locator('.xped-step-kicker-row')).toHaveCSS('flex-wrap', 'nowrap');
  await expect(page.locator('.el-step-segments')).toHaveCSS('gap', '5px');
  const field = page.getByRole('textbox', { name: 'Wat helpt?' });
  const entry = 'Ik wil een stukje wandelen en misschien weer gaan fietsen';
  await field.fill(entry);
  await field.press('Enter');
  await expect(page.locator('.xped-word-chip > span')).toHaveText(entry);
  await expect(page.locator('.xped-limit-meta')).toHaveText(Model.ui('nl', 'wordsRemaining', { n: 1, max: 3 }));
  await page.locator('[data-rank-dir="down"]').first().click();
  await expect(page.locator('.xped-rank-item')).toContainText(['Item 2', 'Item 1', 'Item 3']);
});

test('an own balance item without a name gets a red field until something is filled in', async ({ page }) => {
  // Opening an item scrolls it into view; without the animation it is in its place at once.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const course = Model.createExpeditionPreset('blank', 'Op weg', 'nl');
  course.modules[0].steps[0].blocks = [Model.createBlock('balance_scale')];
  await page.route('**/api/elearning/public/feedback', route => route.fulfill({ json: { expedition: course } }));
  await page.goto('/elearning/p/feedback?lang=nl');
  await page.locator('.xped-hero-cta-row button').click();
  await page.getByRole('button', { name: 'Zelf toevoegen' }).first().click();
  const name = page.getByRole('textbox', { name: 'Wat wil je toevoegen?' });
  const score = page.getByRole('radio', { name: '4', exact: true });
  await score.check();
  const border = await name.evaluate(node => getComputedStyle(node).borderTopColor);
  await page.getByRole('button', { name: 'Toevoegen', exact: true }).click();
  await expect(name).toHaveAccessibleDescription('Vul eerst in wat je wilt toevoegen.');
  await score.focus();
  await expect(name).toHaveCSS('border-top-color', 'rgb(185, 28, 28)');
  await name.fill('Lange autoritten');
  await expect(name).not.toHaveAttribute('aria-invalid');
  await score.focus();
  await expect(name).toHaveCSS('border-top-color', border);
});
