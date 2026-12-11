const { test, expect } = require('./helpers/academy-service');
const Model = require('../static/js/elearning-model');

const AUTH = { Authorization: 'Bearer academy-preview-token' };

async function openPictureCards(page, request, origin, width) {
  const draft = Model.createExpeditionPreset('blank', 'Plaatjes', 'nl');
  draft.modules[0].steps[0].blocks = [Model.createBlock('image_cards')];
  const created = await request.post(origin + '/api/elearning/expeditions', { headers: AUTH, data: draft });
  expect(created.ok()).toBeTruthy();
  const course = (await created.json()).expedition;
  await page.setViewportSize({ width, height: 1000 });
  const mod = course.modules[0];
  await page.goto(origin + '/expedities/' + course.id + '/bewerken?module=' + mod.id + '&step=' + mod.steps[0].id);
  await expect(page.locator('#el-canvas-card .xped-picture-art .el-dropzone').first()).toBeVisible();
  return course;
}

// The empty picture slots of the canvas, measured: the tile, its icon, its words and its hint.
async function slots(page) {
  return page.locator('#el-canvas-card .xped-picture-art .el-dropzone').evaluateAll(tiles => tiles.map(tile => {
    const box = node => {
      if (!node || !node.getClientRects().length) return null;
      const r = node.getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
    };
    return { tile: box(tile), icon: box(tile.querySelector('svg')), label: box(tile.querySelector('strong')), hint: box(tile.querySelector('span')) };
  }));
}

function inside(inner, outer, margin) {
  return inner.left >= outer.left + margin && inner.right <= outer.right - margin && inner.top >= outer.top + margin && inner.bottom <= outer.bottom - margin;
}

test('an empty picture card shows a small upload icon with its words inside the tile, and still takes a dropped file', async ({ academyPage: page, academyOrigin, request }) => {
  const course = await openPictureCards(page, request, academyOrigin, 1728);
  const measured = await slots(page);
  expect(measured).toHaveLength(3);
  for (const slot of measured) {
    expect(slot.icon.width).toBeLessThanOrEqual(40);
    expect(slot.label).not.toBeNull();
    expect(inside(slot.icon, slot.tile, 4)).toBe(true);
    expect(inside(slot.label, slot.tile, 4)).toBe(true);
    if (slot.hint) expect(inside(slot.hint, slot.tile, 4)).toBe(true);
    // The icon sits above its words, both in the middle of the tile.
    expect(slot.icon.bottom).toBeLessThanOrEqual(slot.label.top);
    expect(Math.abs((slot.label.left + slot.label.right) / 2 - (slot.tile.left + slot.tile.right) / 2)).toBeLessThan(2);
  }

  const tile = page.locator('#el-canvas-card .xped-picture-art .el-dropzone').first();
  await expect(tile).toHaveAccessibleName(/Voeg een beeld toe/);
  await tile.focus();
  await expect(tile).toBeFocused();
  // The focus ring is drawn inside the tile, where the picture box does not cut it off.
  const ring = await tile.evaluate(node => { const style = getComputedStyle(node); return { style: style.outlineStyle, width: parseFloat(style.outlineWidth), offset: parseFloat(style.outlineOffset) }; });
  expect(ring.style).not.toBe('none');
  expect(ring.width).toBeGreaterThan(0);
  expect(ring.width + ring.offset).toBeLessThanOrEqual(0);

  // A file dropped on the tile is uploaded for that picture.
  const upload = page.waitForRequest(req => req.method() === 'POST' && req.url().endsWith('/api/elearning/expeditions/' + course.id + '/assets'));
  await page.route('**/api/elearning/expeditions/' + course.id + '/assets', route => route.fulfill({ status: 503, json: { error: 'Opslag is niet beschikbaar.' } }));
  await tile.evaluate(node => {
    const data = new DataTransfer();
    data.items.add(new File([new Uint8Array([137, 80, 78, 71])], 'kaart.png', { type: 'image/png' }));
    node.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: data }));
    node.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }));
  });
  await upload;
});

test('a small picture tile keeps only its icon, and the icon stays small', async ({ academyPage: page, academyOrigin, request }) => {
  await openPictureCards(page, request, academyOrigin, 1280);
  const measured = await slots(page);
  expect(measured).toHaveLength(3);
  for (const slot of measured) {
    expect(slot.icon.width).toBeLessThanOrEqual(40);
    expect(inside(slot.icon, slot.tile, 4)).toBe(true);
    expect(slot.label).toBeNull();
  }
  await expect(page.locator('#el-canvas-card .xped-picture-art .el-dropzone').first()).toHaveAccessibleName(/Voeg een beeld toe/);
});
