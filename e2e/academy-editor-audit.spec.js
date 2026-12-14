const {test, expect} = require('./helpers/academy-service');
const Model = require('../static/js/elearning-model');
const AUTH = {Authorization: 'Bearer academy-preview-token'};

async function editor(page, request, origin, {lang = 'nl', width = 1280, share = false, smallTip = false} = {}) {
  const draft = Model.createExpeditionPreset('blank', 'Samen een lange expeditie voorbereiden', 'nl');
  draft.enabledLanguages = ['nl', 'de'];
  const made = await request.post(origin + '/api/elearning/expeditions', {headers: AUTH, data: draft});
  expect(made.status()).toBe(201);
  const {expedition} = await made.json();
  const api = origin + '/api/elearning/expeditions/' + expedition.id;
  if (share) expect((await request.post(api + '/sharing', {headers: AUTH, data: {
    action: 'update_public', enabled: true, collectResponses: true,
  }})).ok()).toBe(true);
  await page.context().addCookies([{name: 'xped-language', value: lang, url: origin}]);
  if (!smallTip) await page.addInitScript(() => sessionStorage.setItem('xped-small-screen', '1'));
  await page.setViewportSize({width, height: 860});
  const mod = expedition.modules[0];
  await page.goto(origin + '/expedities/' + expedition.id + '/bewerken?module=' + mod.id + '&step=' + mod.steps[0].id);
  await expect(page.locator('#el-exp-title')).toBeEnabled();
  return api;
}

for (const lang of ['nl', 'de']) {
  test('the complete mobile save status and retry action fit in ' + lang, async ({academyPage: page, academyOrigin, request}) => {
    const api = await editor(page, request, academyOrigin, {lang, width: 375});
    const chip = page.locator('#el-save-state');
    const retry = page.locator('#el-save-retry');
    async function fits() {
      await expect.poll(() => chip.evaluate(el => el.clientWidth >= el.scrollWidth && el.getBoundingClientRect().right <= innerWidth)).toBe(true);
    }
    await expect(chip).toContainText(lang === 'nl' ? 'Opgeslagen' : 'Gespeichert');
    await fits();
    let release, started;
    const pending = new Promise(resolve => { release = resolve; });
    const sending = new Promise(resolve => { started = resolve; });
    await page.route(api, async route => {
      if (route.request().method() !== 'PUT') return route.continue();
      started();
      await pending;
      await route.fulfill({status: 503, json: {error:'Temporarily unavailable'}});
    });
    const title = page.locator('#el-canvas-card .xped-step-title');
    await title.fill('Bijgewerkte stap');
    await sending;
    try {
      await expect(chip).toHaveClass(/is-saving/);
      await fits();
    } finally { release(); }
    await expect(retry).toBeVisible();
    await fits();
    await expect(retry).toHaveAccessibleName(/.+/);
    const fields = await Promise.all([chip.boundingBox(), retry.boundingBox()]);
    expect(fields[1].x + fields[1].width).toBeLessThanOrEqual(375);
    await page.emulateMedia({reducedMotion:'reduce'});
    for (const width of [375,1280]) {
      await page.setViewportSize({width, height:860});
      for (const colorScheme of ['light','dark']) {
        await page.emulateMedia({colorScheme});
        await page.locator('.el-topbar').screenshot({animations:'disabled', path:test.info().outputPath('save-' + lang + '-' + width + '-' + colorScheme + '.png')});
      }
    }
    await page.unroute(api);
    await retry.click();
    await expect(chip).toContainText(lang === 'nl' ? 'Opgeslagen' : 'Gespeichert');
  });
}

test('the block picker provides one empty result and can recover the search with the keyboard', async ({academyPage:page, academyOrigin, request}) => {
  await editor(page, request, academyOrigin);
  await page.getByRole('button', {name:'Blok toevoegen', exact:true}).click();
  const dialog = page.getByRole('dialog');
  const search = dialog.locator('#el-picker-search');
  await search.fill('onbestaand-voorbeeld');
  await expect(dialog.locator('#el-picker-insert')).toBeHidden();
  await expect(dialog.locator('.el-picker-preview-pane')).toBeHidden();
  const empty = dialog.getByRole('status');
  await expect(empty).toContainText('Geen passend blok gevonden');
  await dialog.getByRole('button', {name:'Zoekopdracht wissen'}).press('Enter');
  await expect(search).toHaveValue('');
  await expect(search).toBeFocused();
  await expect(dialog.locator('#el-picker-insert')).toBeEnabled();
});

test('the skip link focuses each current editor pane', async ({academyPage:page, academyOrigin, request}) => {
  await editor(page, request, academyOrigin, {lang:'de'});
  for (const mode of ['edit','translate','preview']) {
    await page.locator('[role="tab"][data-mode="' + mode + '"]').click();
    const skip = page.locator('a.skip-link');
    await skip.focus();
    await skip.press('Enter');
    await expect(page.locator('#el-mode-' + mode)).toBeFocused();
  }
});

for (const lang of ['nl', 'de']) test('the workspace and preview use their full ' + lang + ' width labels', async ({academyPage:page, academyOrigin, request}) => {
  const nl = lang === 'nl';
  const canvas = page.locator('#el-canvas-frame'), preview = page.locator('#el-preview-container');
  const canvasWide = nl ? 'Werkblad op beschikbare breedte' : 'Arbeitsfläche in verfügbarer Breite';
  // The preview of a course followed on its own is a laptop or a phone.
  const previewWide = nl ? 'Deelnemersvoorbeeld op een laptop' : 'Lernvorschau auf einem Laptop';
  const canvasPhone = nl ? 'Werkblad op telefoonbreedte' : 'Arbeitsfläche in Smartphonebreite';
  const previewPhone = nl ? 'Deelnemersvoorbeeld op telefoonbreedte' : 'Lernvorschau in Smartphonebreite';
  await editor(page, request, academyOrigin, {lang, width: 375, smallTip: true});
  const advice = page.locator('#ac-small-screen');
  await expect(advice).toContainText(nl ? 'Bewerken gaat het makkelijkst op een laptop.' : 'Bearbeiten geht am einfachsten am Laptop.');
  await advice.locator('#ac-small-go').click();
  await page.setViewportSize({width:1280,height:812});
  await expect(canvas).toHaveAttribute('aria-label', canvasWide);
  await page.locator('#el-vp-mobile').click();
  await expect(canvas).toHaveAttribute('aria-label', canvasPhone);
  await page.locator('[role="tab"][data-mode="preview"]').click();
  await expect(preview).toHaveAttribute('aria-label', previewWide);
  await page.locator('#el-pv-mobile').click();
  await expect(preview).toHaveAttribute('aria-label', previewPhone);
  await page.setViewportSize({width:375,height:812});
  await expect(canvas).toHaveAttribute('aria-label', canvasWide);
  await expect(preview).toHaveAttribute('aria-label', previewPhone);
  await expect(preview.locator('.ac-phone-device')).toHaveCount(0);
  await expect(page.locator('#el-pv-mobile')).toBeHidden();
  await page.setViewportSize({width:1280,height:812});
  await expect(preview).toHaveAttribute('aria-label', previewPhone);
  await page.locator('#el-pv-desktop').click();
  await expect(preview).toHaveAttribute('aria-label', previewWide);
  // On a phone the real page fills the available width, independent of the last desktop selection.
  await page.setViewportSize({width:390,height:844});
  await expect(preview).toHaveAttribute('aria-label', previewPhone);
  await page.setViewportSize({width:1280,height:812});
  await expect(preview).toHaveAttribute('aria-label', previewWide);
});

test('the wide learner preview explains active time with the same wording as the learner page', async ({academyPage:page, academyOrigin, request}) => {
  await editor(page, request, academyOrigin, {share:true});
  await page.locator('[role="tab"][data-mode="preview"]').click();
  await expect(page.locator('#el-preview-container .el-consent-card')).toContainText(Model.ui('nl','authorAccessWithTime'));
});

test('changing preview ignores an old failure and a current phone failure has a working retry', async ({academyPage:page, academyOrigin, request}) => {
  await editor(page, request, academyOrigin);
  await page.locator('[role="tab"][data-mode="preview"]').click();
  const preview = page.locator('#el-preview-container');
  let release, started;
  const pending = new Promise(resolve => { release = resolve; });
  const began = new Promise(resolve => { started = resolve; });
  const path = '**/participant-view';
  await page.route(path, async route => {
    started();
    await pending;
    await route.fulfill({status:503,json:{error:'raw fixture error'}});
  });
  await page.locator('#el-pv-mobile').click();
  await began;
  await page.locator('#el-pv-desktop').click();
  const complete = page.waitForResponse(response => response.url().endsWith('/participant-view'));
  release();
  await (await complete).finished();
  await expect(preview.locator('.xped-step-title')).toBeVisible();
  await page.locator('#el-pv-mobile').click();
  await expect(preview.getByRole('alert')).toBeVisible();
  await expect(preview).not.toContainText('raw fixture error');
  await page.unroute(path);
  await preview.getByRole('button', {name:'Opnieuw proberen'}).click();
  await expect(preview.frameLocator('iframe').locator('body')).toBeVisible();
});
