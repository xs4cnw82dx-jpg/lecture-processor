const { test, expect } = require('./helpers/academy-service');

/* Behaviour that Safari once handled differently; the same checks run in every browser. */

const Model = require('../static/js/elearning-model');
const AUTH = { Authorization: 'Bearer academy-preview-token' };

async function course(request, origin, deliveryMode) {
  const { expedition: starter } = await (await request.get(origin + '/api/academy/starters/wij-teams-live', { headers: AUTH })).json();
  const { expedition } = await (await request.post(origin + '/api/elearning/expeditions', { headers: AUTH, data: { ...starter, deliveryMode } })).json();
  return expedition;
}

test('after choosing a block category the keyboard continues at that category', async ({ academyPage: page, academyOrigin, request }) => {
  const draft = Model.createExpeditionPreset('blank', 'Blok kiezen', 'nl');
  const response = await request.post(academyOrigin + '/api/elearning/expeditions', { headers: AUTH, data: draft });
  const { expedition } = await response.json();
  const station = expedition.modules[0];
  await page.goto(academyOrigin + '/expedities/' + expedition.id + '/bewerken?module=' + station.id + '&step=' + station.steps[0].id);
  await page.getByRole('button', { name: /^Deze stap opbouwen/ }).click();
  const categories = page.getByRole('group', { name: 'Blokcategorieën' }).getByRole('button');
  await categories.nth(1).click();
  await expect(categories.nth(1)).toHaveAttribute('aria-pressed', 'true');
  await expect(categories.nth(1)).toBeFocused();
  await page.keyboard.press('Space');
  await expect(categories.nth(1)).toBeFocused();
});

test('the calendar accepts a month and day click before returning focus to the date field', async ({ academyPage: page, academyOrigin, request }) => {
  const expedition = await course(request, academyOrigin, 'elearning');
  await page.setViewportSize({ width: 375, height: 667 });
  await page.goto(academyOrigin + '/expedities/' + expedition.id + '/resultaten');
  await page.locator('#el-resp-period-button').press('ArrowUp');
  await page.keyboard.press('Enter');
  const dates = page.locator('#academy-date-filter');
  const trigger = dates.locator('.app-date-trigger').first();
  await trigger.click();
  const next = dates.getByRole('button', { name: 'Volgende maand' });
  await expect(next).toBeVisible();
  expect((await next.boundingBox()).width).toBeGreaterThanOrEqual(32);
  await next.click();
  await expect(next).toBeFocused();
  const day = dates.locator('[data-date]').first();
  const value = await day.getAttribute('data-date');
  await day.click();
  await expect(dates.locator('[name=from]')).toHaveValue(value);
  await expect(trigger).toBeFocused();
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await trigger.click();
  await dates.getByRole('button', { name: 'Wissen', exact: true }).click();
  await expect(dates.locator('[name=from]')).toHaveValue('');
  await expect(trigger).toBeFocused();
  await trigger.click();
  await dates.getByRole('button', { name: 'Vandaag', exact: true }).click();
  await expect(dates.locator('[name=from]')).toHaveValue(/^\d{4}-\d{2}-\d{2}$/);
  await expect(trigger).toBeFocused();
});

test('a choice in a menu of the editor sticks, and focus that the page moves elsewhere closes the menu', async ({ academyPage: page, academyOrigin, request }) => {
  const expedition = await course(request, academyOrigin, 'presentation');
  const saved = async () => (await (await request.get(academyOrigin + '/api/elearning/expeditions/' + expedition.id, { headers: AUTH })).json()).expedition;
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(academyOrigin + '/expedities/' + expedition.id + '/bewerken');
  await page.locator('#el-nav-start-page').click();
  await page.getByRole('tab', { name: 'Instellingen', exact: true }).click();
  const kind = page.locator('#el-inspector-body .el-field').filter({ hasText: 'Soort' }).getByRole('button');

  // In Safari a pressed button does not take the focus; the workspace around the menu does. The choice still counts.
  await kind.click();
  await expect(kind).toHaveAttribute('aria-expanded', 'true');
  await page.getByRole('option', { name: 'E-learning én presentatie', exact: true }).click();
  await expect(kind).toHaveText('E-learning én presentatie');
  await expect.poll(async () => (await saved()).deliveryMode).toBe('hybrid');

  // The page itself moving the focus to the workspace, as after a problem with saving, closes an open menu.
  await kind.click();
  await expect(kind).toHaveAttribute('aria-expanded', 'true');
  await page.locator('#el-mode-edit').evaluate(workspace => workspace.focus());
  await expect(kind).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByRole('option', { name: 'Interactieve presentatie', exact: true })).toBeHidden();
});

test('background questions take the room of the line under them while the results are shown', async ({ academyPage: page, academyOrigin, request }) => {
  const expedition = await course(request, academyOrigin, 'presentation');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(academyOrigin + '/expedities/' + expedition.id + '/presenteren');
  await expect(page.locator('.xp-qr-code-big')).toBeVisible();
  const code = (await page.locator('.xp-qr-code-big').textContent()).replace(/\s+/g, '').trim();
  const { slides } = await (await request.get(academyOrigin + '/api/elearning/expeditions/' + expedition.id + '/live-sessions', { headers: AUTH })).json();
  const index = slides.findIndex(slide => slide.stepId === 'stp_over') + 1;
  expect((await request.patch(academyOrigin + '/api/elearning/live-sessions/' + code, { headers: AUTH, data: { currentSlideIndex: index } })).ok()).toBe(true);
  await expect(page.locator('#xp-slide-counter')).toHaveText(new RegExp('^' + index + ' /'), { timeout: 8000 });
  const card = page.locator('.xp-canvas .xp-live-chart-card[data-poll="profile_form"]');
  const status = card.locator(':scope > .xp-poll-status');
  // Room below the questions, in canvas pixels: from their lower edge to the inner edge of the card.
  const roomBelow = () => card.evaluate(node => {
    const scale = node.closest('.xp-canvas').getBoundingClientRect().height / 720;
    const questions = node.querySelector('.xp-profile-poll').getBoundingClientRect();
    const style = getComputedStyle(node);
    const inner = node.getBoundingClientRect().bottom - (parseFloat(style.paddingBottom) + parseFloat(style.borderBottomWidth)) * scale;
    return (inner - questions.bottom) / scale;
  });

  await expect(status).toBeVisible();
  const asking = await roomBelow();
  await page.locator('#xp-btn-results').click();
  await expect(status).toBeHidden();
  // Without its line the card has nothing below the questions.
  expect(Math.abs(await roomBelow())).toBeLessThanOrEqual(1);
  await page.locator('#xp-btn-results').click();
  await expect(status).toBeVisible();
  expect(Math.abs(await roomBelow() - asking)).toBeLessThanOrEqual(1);
  await page.locator('#xp-btn-results').click();
  await expect(status).toBeHidden();
  expect(Math.abs(await roomBelow())).toBeLessThanOrEqual(1);
});

async function startWithCards(page, academyOrigin, request, blocks) {
  const draft = Model.createExpeditionPreset('blank', 'Wandelen', 'nl', { academy: true });
  draft.deliveryMode = 'elearning';
  draft.startPage.takeaway = { points: [{ id: 'p_one', label: { nl: 'Wandel samen.' } }], note: { nl: 'Neem water mee.' } };
  draft.modules[0].steps[0].blocks = blocks;
  const { expedition } = await (await request.post(academyOrigin + '/api/elearning/expeditions', { headers: AUTH, data: draft })).json();
  const { share } = await (await request.post(academyOrigin + '/api/elearning/expeditions/' + expedition.id + '/sharing', {
    headers: AUTH, data: { action: 'update_public', enabled: true, collectResponses: false },
  })).json();
  await page.goto(academyOrigin + '/start/' + share.token);
  await page.getByRole('button', { name: 'Start de xPEDitie' }).click();
}

for (const touch of [false, true]) {
  test.describe(touch ? 'on a phone' : 'on a desktop', () => {
    test.use({ hasTouch: touch, isMobile: touch, viewport: { width: touch ? 375 : 1280, height: 800 } });

    test('every selected picture arrives when native sharing is unavailable', async ({ academyPage: page, academyOrigin, request, browserName }) => {
      await page.addInitScript(() => Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => false }));
      await startWithCards(page, academyOrigin, request, [Model.createBlock('richtext')]);
      await page.getByRole('button', { name: 'Afronden', exact: true }).click();
      const pictures = page.locator('.xs-keep input');
      await expect(pictures).toHaveCount(2);
      const save = page.locator('.xs-save');
      await expect(save).toHaveText('Bewaar de afbeeldingen');
      const hint = page.locator('.xs-zip-hint');
      const press = () => touch ? save.tap() : save.click();
      const downloads = [];
      page.on('download', file => downloads.push(file));
      const [file] = await Promise.all([page.waitForEvent('download'), press()]);
      const names = ['xped-1.jpg', 'xped-2.jpg'];
      if (browserName === 'webkit') {
        // Two separate downloads triggered by one gesture leave only the last file in WebKit.
        expect(file.suggestedFilename()).toBe('xped.zip');
        const zip = require('fflate').unzipSync(await require('node:fs/promises').readFile(await file.path()));
        expect(Object.keys(zip).sort()).toEqual(names);
        await expect(hint).toContainText('2 kaarten in één zipbestand');
      } else {
        await expect.poll(() => downloads.map(item => item.suggestedFilename()).sort()).toEqual(names);
      }
      const received = downloads.length;
      await pictures.first().uncheck();
      await expect(hint).toBeHidden();
      const [single] = await Promise.all([page.waitForEvent('download'), press()]);
      expect(single.suggestedFilename()).toBe('xped-2.jpg');
      expect(await single.failure()).toBeNull();

      if (touch) {
        await page.evaluate(() => {
          Object.defineProperty(navigator, 'canShare', { value: () => true });
          Object.defineProperty(navigator, 'share', { value: async ({ files }) => {
            window.offered = files.map(item => item.name);
            throw new DOMException('Cancelled', 'AbortError');
          } });
        });
        await pictures.first().check();
        await expect(save).toHaveText('Bewaar de afbeeldingen');
        await press();
        expect(await page.evaluate(() => window.offered)).toEqual(names);
        await expect(page.locator('.xs-status')).toBeEmpty();
        expect(downloads).toHaveLength(received + 1);
        if (browserName === 'webkit') {
          await save.blur();
          await page.evaluate(() => Object.defineProperty(navigator, 'canShare', { value: () => false }));
          await save.focus();
          await expect(hint).toContainText('2 kaarten in één zipbestand');
        }
      }
    });
  });
}

test.describe('copying a self-paced summary by hand on a phone', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 375, height: 667 } });

  test.beforeEach(async ({ academyPage: page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', { value: undefined });
      window.picturesReady = 0;
      const ready = new Promise(resolve => { window.releasePictures = resolve; });
      const encode = HTMLCanvasElement.prototype.toBlob;
      HTMLCanvasElement.prototype.toBlob = function (callback, ...args) {
        encode.call(this, blob => {
          window.picturesReady++;
          ready.then(() => callback(blob));
        }, ...args);
      };
    });
  });

  test('pictures ready during a tap leave the copy button under the finger', async ({ academyPage: page, academyOrigin, request }) => {
    await startWithCards(page, academyOrigin, request, [Model.createBlock('richtext')]);
    await page.getByRole('button', { name: 'Afronden', exact: true }).click();
    await page.getByRole('button', { name: 'Meer opties' }).tap();
    const copy = page.getByRole('menuitem', { name: 'Kopieer als tekst' });
    await page.waitForFunction(() => window.picturesReady === 2);
    await copy.evaluate(button => {
      document.addEventListener('pointerdown', () => {
        window.downY = button.getBoundingClientRect().top;
        window.releasePictures();
      }, { capture: true, once: true });
      document.addEventListener('click', () => {
        window.clickY = button.getBoundingClientRect().top;
      }, { capture: true, once: true });
    });
    await copy.tap();
    await expect(page.locator('.xs-card img')).toHaveCount(2);
    const [down, click] = await page.evaluate(() => [window.downY, window.clickY]);
    expect(click).toBeCloseTo(down, 0);
    const manual = page.getByRole('textbox', { name: 'Kopieer als tekst' });
    await expect(manual).toBeFocused();
    await expect(manual).toBeInViewport({ ratio: 0.99 });
    await expect(manual).toHaveValue(/Wandel samen/);
  });

  for (const end of ['pointercancel', 'pointerup', 'blur']) {
    test('pictures appear after an interrupted press ends with ' + end, async ({ academyPage: page, academyOrigin, request }) => {
      await startWithCards(page, academyOrigin, request, [Model.createBlock('richtext')]);
      await page.getByRole('button', { name: 'Afronden', exact: true }).click();
      await page.getByRole('button', { name: 'Meer opties' }).tap();
      const copy = page.getByRole('menuitem', { name: 'Kopieer als tekst' });
      await page.waitForFunction(() => window.picturesReady === 2);
      await copy.dispatchEvent('pointerdown', { isPrimary: true, pointerId: 7, button: 0 });
      await page.evaluate(() => {
        window.releasePictures();
        return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      });
      await expect(page.locator('.xs-card img')).toHaveCount(0);
      if (end === 'blur') await page.evaluate(() => window.dispatchEvent(new Event('blur')));
      else await copy.dispatchEvent(end, { isPrimary: true, pointerId: 7 });
      await expect(page.locator('.xs-card img')).toHaveCount(2);
      await expect(page.getByRole('textbox', { name: 'Kopieer als tekst' })).toBeHidden();
    });
  }

  for (const leave of [false, true]) {
    test(leave ? 'late pictures leave the reader where they moved' : 'late pictures keep the selected text in view', async ({ academyPage: page, academyOrigin, request }) => {
      await startWithCards(page, academyOrigin, request, [Model.createBlock('reflection')]);
      await page.locator('.xped-block-reflection textarea').fill('Laatste antwoord');
      await page.getByRole('button', { name: 'Afronden', exact: true }).click();
      await page.getByRole('button', { name: 'Meer opties' }).click();
      await page.getByRole('menuitem', { name: 'Kopieer als tekst' }).click();
      const manual = page.getByRole('textbox', { name: 'Kopieer als tekst' });
      await expect(manual).toBeFocused();
      await expect(manual).toBeInViewport({ ratio: 0.99 });
      await expect(page.locator('.xs-card img')).toHaveCount(0);
      if (leave) {
        await manual.blur();
        await page.evaluate(() => window.scrollTo(0, 0));
      } else {
        await manual.evaluate(field => {
          const start = field.value.indexOf('Laatste antwoord');
          field.setSelectionRange(start, start + 'Laatste antwoord'.length);
        });
      }
      await page.evaluate(() => window.releasePictures());
      await expect(page.locator('.xs-card img')).toHaveCount(3);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      if (leave) {
        await expect(manual).not.toBeFocused();
        expect(await page.evaluate(() => window.scrollY)).toBe(0);
      } else {
        await expect(manual).toBeFocused();
        await expect(manual).toBeInViewport({ ratio: 0.99 });
        expect(await manual.evaluate(field => field.value.slice(field.selectionStart, field.selectionEnd))).toBe('Laatste antwoord');
      }
    });
  }
});
