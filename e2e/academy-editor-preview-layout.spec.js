const { test, expect, signIn } = require('./helpers/academy-service');

const headers = { Authorization: 'Bearer academy-preview-token' };
const phones = [[390, 844], [375, 667], [430, 932], [360, 800]];
const laptops = [[1280, 720], [1512, 982]];
const tab = (page, mode) => page.locator('#el-mode-tab-' + mode);

async function open(page, origin, language, deliveryMode, [width, height]) {
  const starter = await page.request.get(origin + '/api/academy/starters/wij-teams-live', { headers });
  const { expedition } = await starter.json();
  expedition.modules[0].title = { nl: 'Een lange stationsnaam '.repeat(5), de: 'Ein langer Stationsname '.repeat(5) };
  expedition.modules[0].steps[0].title.de = 'Was fällt Ihnen zum Thema Schmerzen ein?';
  expedition.modules[0].steps[0].blocks[0].data.question.de = 'An welches Wort denken Sie bei Schmerzen?';
  const created = await page.request.post(origin + '/api/elearning/expeditions', {
    headers, data: { ...expedition, deliveryMode, enabledLanguages: ['nl', 'de'] },
  });
  expect(created.status()).toBe(201);
  const { expedition: course } = await created.json();
  await page.context().addCookies([{ name: 'xped-language', value: language, url: origin }]);
  await page.setViewportSize({ width, height });
  await page.goto(origin + '/expedities/' + course.id + '/bewerken?step=stp_1');
  if (width < 700) await page.locator('#ac-small-go').click();
  await expect(page.locator('#el-exp-title')).toBeEnabled();
  return course;
}

for (const language of ['nl', 'de']) {
  test('the full presentation and join details fit the editor preview in ' + language, async ({ academyPage: page, academyOrigin }) => {
    await open(page, academyOrigin, language, 'presentation', phones[0]);
    await tab(page, 'preview').click();
    if (language === 'de') {
      await page.locator('#el-preview-lang-host button').first().click();
      await page.getByRole('option', { name: 'Deutsch (DE)' }).click();
    }
    const screen = page.locator('#el-preview-container .el-beamer-screen');
    await expect(screen.locator('.xp-slide')).toBeVisible();
    await expect(screen.locator('.xp-station-pill')).toContainText(language === 'nl' ? 'stationsnaam' : 'Stationsname');
    await expect(screen.locator('.xped-code')).toHaveText(/^[A-Z2-9]{3} [A-Z2-9]{3}$/);
    for (const [width, height] of [...phones, ...laptops]) {
      await page.setViewportSize({ width, height });
      await expect.poll(() => screen.evaluate(frame => {
        const bounds = frame.getBoundingClientRect();
        const box = selector => frame.querySelector(selector).getBoundingClientRect();
        const parts = ['.xp-stage-topbar', '.xp-stage-logo', '.xp-station-pill', '.xp-join-url',
          '.xped-code', '.xp-count-pill', '.xp-slide-counter', '.xp-slide'];
        return {
          clipped: parts.filter(selector => {
            const rect = box(selector);
            return !rect.width || rect.left < bounds.left - 1 || rect.right > bounds.right + 1 ||
              rect.top < bounds.top - 1 || rect.bottom > bounds.bottom + 1;
          }),
          fullSlide: box('.xp-slide').width >= bounds.width - 4,
          slimBar: box('.xp-stage-topbar').height < bounds.height * 0.09,
        };
      }), 'Preview at ' + width).toEqual({ clipped: [], fullSlide: true, slimBar: true });
    }
  });

  test('every editor mode has one named main landmark and a working skip link in ' + language, async ({ academyPage: page, academyOrigin }) => {
    await open(page, academyOrigin, language, 'hybrid', phones[0]);
    const main = page.getByRole('main');
    for (const [width, height] of [phones[0], laptops[0]]) {
      await page.setViewportSize({ width, height });
      for (const mode of ['edit', 'translate', 'preview', 'edit']) {
        const selected = tab(page, mode);
        await selected.click();
        await expect(selected).toHaveAttribute('aria-selected', 'true');
        await expect(main).toHaveCount(1);
        await expect(main).toHaveAccessibleName(await selected.innerText());
        const skip = page.locator('.skip-link');
        await skip.focus();
        await page.keyboard.press('Enter');
        await expect(page.locator('#el-mode-' + mode)).toBeFocused();
      }
    }
  });
}

async function fieldStyle(field) {
  return field.evaluate(el => {
    const style = getComputedStyle(el);
    return {
      background: style.backgroundColor, ink: style.color, placeholder: getComputedStyle(el, '::placeholder').color,
      size: style.fontSize, height: el.getBoundingClientRect().height, padding: style.padding,
      corners: style.borderRadius, border: style.border, shadow: style.boxShadow,
    };
  });
}

for (const [studio, look] of [['light', 'dark'], ['dark', 'light']]) {
  test('word input matches the ' + look + ' learner page in a ' + studio + ' editor', async ({ academyPage: page, academyOrigin }) => {
    await page.emulateMedia({ colorScheme: studio });
    const course = await open(page, academyOrigin, 'nl', 'hybrid', laptops[0]);
    const shared = await page.request.post(academyOrigin + '/api/elearning/expeditions/' + course.id + '/sharing', {
      headers, data: { action: 'update_public', enabled: true },
    });
    const { share } = await shared.json();
    await tab(page, 'preview').click();
    await page.locator('[data-academy-preview-appearance="' + look + '"]').click();
    const learner = await page.context().newPage();
    await signIn(learner, academyOrigin);
    await learner.emulateMedia({ colorScheme: look });
    await learner.goto(academyOrigin + '/start/' + share.token + '?lang=nl');
    await learner.locator('.xped-hero-cta-row button').click();
    const field = '.xped-input-actions input';
    const expected = await fieldStyle(learner.locator(field));
    expect(expected).toMatchObject({ height: 52, size: '16px' });
    await expect.poll(() => fieldStyle(page.locator('#el-preview-container ' + field))).toEqual(expected);
    await expect(page.locator('html')).toHaveAttribute('data-theme', studio);
  });
}
