const { test, expect } = require('./helpers/academy-service');
const Model = require('../static/js/elearning-model');

const headers = { Authorization: 'Bearer academy-preview-token' };

async function createCourse(request, origin) {
  const course = Model.createExpeditionPreset('showcase', 'Lichte route', 'nl');
  const created = await request.post(origin + '/api/elearning/expeditions', { headers, data: course });
  expect(created.status()).toBe(201);
  return (await created.json()).expedition.id;
}

function illustrationBytes(page) {
  const loaded = [];
  page.on('response', async response => {
    const url = new URL(response.url());
    if (response.request().method() !== 'GET' || !url.pathname.startsWith('/static/images/xped/') || /logo|beeldmerk/.test(url.pathname)) return;
    loaded.push({ path: url.pathname, bytes: (await response.request().sizes()).responseBodySize });
  });
  return loaded;
}

test('the illustration collection downloads small thumbnails only when an author opens it', async ({ academyPage: page, academyOrigin, request }) => {
  const id = await createCourse(request, academyOrigin);
  const loaded = illustrationBytes(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(academyOrigin + '/expedities/' + id + '/bewerken');
  const collection = page.locator('.el-asset-library').first();
  await expect(collection.locator('summary')).toBeVisible();
  await expect(collection.locator('.el-asset-thumb')).toHaveCount(0);
  await page.waitForLoadState('networkidle');
  const beforeOpening = loaded.length;

  await collection.locator('summary').click();
  const thumbnails = collection.locator('.el-asset-thumb img');
  await expect(thumbnails.first()).toBeVisible();
  await expect.poll(() => thumbnails.evaluateAll(images => images.every(image => image.complete && image.naturalWidth > 0))).toBe(true);
  const opened = loaded.slice(beforeOpening);
  expect(opened.length).toBeGreaterThan(5);
  expect(opened.every(file => file.path.endsWith('.webp'))).toBe(true);
  expect(opened.reduce((sum, file) => sum + file.bytes, 0)).toBeLessThan(250_000);

  await collection.locator('.el-asset-thumb', { hasText: 'Jan' }).click();
  await expect(page.locator('.academy-media-file')).toContainText('Jan');
});

test('a learner sees the course art from a size-matched WebP with reserved space', async ({ academyPage: page, academyOrigin, request }) => {
  const id = await createCourse(request, academyOrigin);
  const sharing = await request.post(academyOrigin + '/api/elearning/expeditions/' + id + '/sharing', {
    headers, data: { action: 'update_public', enabled: true },
  });
  const token = (await sharing.json()).share.token;
  const loaded = illustrationBytes(page);
  await page.goto(academyOrigin + '/start/' + token + '?lang=nl');
  const art = page.locator('.xped-hero-art img');
  await expect(art).toHaveAttribute('width', '1024');
  await expect(art).toHaveAttribute('height', '1536');
  await expect.poll(() => art.evaluate(image => image.complete && image.naturalWidth > 0)).toBe(true);
  expect(await art.evaluate(image => new URL(image.currentSrc).pathname)).toMatch(/xped-wandelaar-met-kaart-\d+\.webp$/);
  expect(loaded.reduce((sum, file) => sum + file.bytes, 0)).toBeLessThan(80_000);
});

test('library, home and course covers use small WebP versions of the course art', async ({ academyPage: page, academyOrigin, request }) => {
  const id = await createCourse(request, academyOrigin);
  const loaded = illustrationBytes(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const path of ['/expedities', '/', '/expedities/' + id]) {
    await page.goto(academyOrigin + path);
    await page.waitForLoadState('networkidle');
  }
  const png = loaded.filter(file => file.path.endsWith('.png'));
  expect(png, png.map(file => file.path).join(', ')).toEqual([]);
  expect(loaded.some(file => /xped-wandelaar-met-kaart-\d+\.webp$/.test(file.path))).toBe(true);
});

test('the presentation lobby and a joining phone load the course art as WebP', async ({ academyPage: page, academyOrigin, request, browser }) => {
  const id = await createCourse(request, academyOrigin);
  const presenter = illustrationBytes(page);
  await page.goto(academyOrigin + '/expedities/' + id + '/presenteren');
  const art = page.locator('.xp-lobby-art img');
  await expect.poll(() => art.evaluate(image => image.complete && image.naturalWidth > 0)).toBe(true);
  const code = (await page.locator('.xp-qr-code-big').textContent()).replace(/\s/g, '');
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    const phone = await context.newPage();
    const joined = illustrationBytes(phone);
    await phone.goto(academyOrigin + '/doe-mee/' + code);
    await expect.poll(() => phone.locator('.xl-welcome-art').evaluate(image => image.complete && image.naturalWidth > 0)).toBe(true);
    for (const loaded of [presenter, joined]) {
      await expect.poll(() => loaded.length).toBeGreaterThan(0);
      expect(loaded.every(file => file.path.endsWith('.webp'))).toBe(true);
      expect(loaded.reduce((sum, file) => sum + file.bytes, 0)).toBeLessThan(80_000);
    }
  } finally {
    await context.close();
  }
});
