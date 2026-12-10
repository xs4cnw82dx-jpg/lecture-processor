const { test, expect } = require('./helpers/academy-service');

const AUTH = { Authorization: 'Bearer academy-preview-token' };
const text = nl => ({ nl, en: '', de: '' });
const INSTRUCTION = 'Klik op een punt in de afbeelding voor uitleg.';

const SQUARE = '/static/images/xped/xped-brein-mascotte-met-gloeilamp.png';
const WIDE = '/static/images/xped/samen-op-pad-met-route.png';

function hotspot(id, picture, pins, title = '', instruction = INSTRUCTION) {
  return { id, type: 'hotspot', settings: {}, data: {
    title: text(title), instruction: text(instruction), mode: 'explore', alt: text('Een afbeelding met punten'),
    media: { kind: 'xped', assetId: '', staticPath: picture }, pins,
  } };
}
const pin = (id, label, detail, x, y, color) => ({ id, label: text(label), detail: text(detail), x, y, color });
const COLOURS = ['#0072CE', '#009C67', '#B84239', '#FFD617', '#062940'];
// Text of about this many characters.
function words(length) {
  const sentence = 'Dit punt laat zien hoe het brein signalen weegt en waarom pijn soms blijft terwijl het weefsel al hersteld is. ';
  return sentence.repeat(Math.ceil(length / sentence.length)).slice(0, length).trim() + '.';
}
// Five points in one row of buttons; the first one explains itself at length.
const fivePoints = (key, length) => [[35, 40], [65, 55], [50, 20], [20, 75], [80, 80]].map(([x, y], index) =>
  pin(key + index, 'Punt ' + (index + 1), index ? 'Korte uitleg.' : words(length), x, y, COLOURS[index]));
// A point in each corner of the picture.
const cornerPoints = key => [[0, 0], [100, 0], [0, 100], [100, 100]].map(([x, y], index) =>
  pin(key + index, 'Hoek ' + (index + 1), 'Uitleg bij hoek ' + (index + 1) + '.', x, y, COLOURS[index]));

/* The starter course with steps that hold a picture with points: a square picture with two points; a wide picture
   with a title, points near its corners and a long explanation; five points with an explanation of 500 and of 1100
   characters; and points in the very corners of a wide and a square picture without a title or instruction. */
async function createCourse(request, origin) {
  const { expedition: starter } = await (await request.get(origin + '/api/academy/starters/wij-teams-live', { headers: AUTH })).json();
  const steps = starter.modules[0].steps;
  const step = (id, title, blocks) => ({ ...JSON.parse(JSON.stringify(steps[3])), id, title: text(title), blocks });
  steps.splice(3, 0,
    step('stp_points', 'Twee punten', [hotspot('blk_points', SQUARE, [
      pin('pin_a', 'Punt 1', 'Hier denkt het brein na.', 35, 40, '#0072CE'),
      pin('pin_b', 'Punt 2', 'Hier gaat het lampje aan.', 65, 55, '#009C67'),
    ])]),
    step('stp_edges', 'Randen', [hotspot('blk_edges', WIDE, [
      pin('pin_c', 'Linksboven', 'Dit punt staat bijna in de hoek. De uitleg is lang genoeg om over meerdere regels te lopen, zodat de afbeelding plaats maakt.', 3, 3, '#B84239'),
      pin('pin_d', 'Midden', 'Het midden.', 50, 50, '#FFD617'),
      pin('pin_e', 'Rechtsonder', 'Bijna in de andere hoek.', 97, 96, '#062940'),
    ], 'Waar zit wat?')]),
    step('stp_long', 'Lange uitleg', [hotspot('blk_long', SQUARE, fivePoints('pin_l', 500), 'Waar zit wat?')]),
    step('stp_longer', 'Zeer lange uitleg', [hotspot('blk_longer', SQUARE, fivePoints('pin_m', 1100), 'Waar zit wat?')]),
    // Without a title or instruction the picture starts at the top of the room.
    step('stp_corners', 'Hoeken', [hotspot('blk_corners', WIDE, cornerPoints('pin_w'), '', '')]),
    step('stp_corners_square', 'Hoeken vierkant', [hotspot('blk_corners_square', SQUARE, cornerPoints('pin_s'), '', '')]));
  const { expedition } = await (await request.post(origin + '/api/elearning/expeditions', { headers: AUTH, data: starter })).json();
  return { expedition, order: expedition.modules.flatMap(module => module.steps.map(item => item.id)) };
}

// Where the parts of the picture with points stand on the slide, in pixels of the screen, once the explanation
// has finished appearing.
async function measure(page) {
  const block = page.locator('.xp-canvas .xped-block-hotspot');
  await block.evaluate(node => Promise.all(node.getAnimations({ subtree: true })
    .filter(animation => animation.timeline === document.timeline).map(animation => animation.finished.catch(() => {}))));
  return block.evaluate(block => {
    const box = node => {
      if (!node || !node.getClientRects().length) return null;
      const r = node.getBoundingClientRect();
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
    };
    const image = block.querySelector('.xped-hotspot-stage img');
    const canvas = block.closest('.xp-canvas');
    return {
      // Canvas pixels per screen pixel: the slide is drawn on a canvas of 1280 wide and scaled as a whole.
      scale: canvas.getBoundingClientRect().height / 720,
      // A slide with much text is shown a little smaller (academy-slide-view.js).
      zoom: parseFloat(getComputedStyle(block).zoom) || 1,
      detail: (text => text && { scrollHeight: text.scrollHeight, clientHeight: text.clientHeight, overflow: getComputedStyle(text).overflowY })(block.querySelector('.xped-pin-detail')),
      loaded: image.complete && image.naturalWidth > 0,
      natural: image.naturalWidth / image.naturalHeight,
      image: box(image),
      stage: box(block.querySelector('.xped-hotspot-stage')),
      column: box(block.closest('.xp-slide-column')),
      instruction: box(block.querySelector(':scope > .xped-caption')),
      list: box(block.querySelector('.xped-hotspot-fallback')),
      explanation: box(block.querySelector('.xped-feedback-box')),
      points: [...block.querySelectorAll('.xped-hotspot-pin')].map(point => ({
        x: parseFloat(point.getAttribute('x')), y: parseFloat(point.getAttribute('y')),
        circle: box(point.querySelector('circle')), stroke: parseFloat(getComputedStyle(point.querySelector('circle')).strokeWidth),
      })),
      buttons: [...block.querySelectorAll('.xped-hotspot-fallback button')].map(button => ({
        box: box(button), labelLines: button.querySelector('.xped-pin-label').getClientRects().length,
      })),
    };
  });
}

const overlaps = (a, b) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
const within = (inner, outer) => inner.left >= outer.left - 0.5 && inner.right <= outer.right + 0.5 && inner.top >= outer.top - 0.5 && inner.bottom <= outer.bottom + 0.5;

// The markers as they are drawn: the circle and the outer half of its line.
const markersOf = m => m.points.map(point => {
  const r = point.circle.width / 2 + point.stroke * m.scale * m.zoom / 2;
  const x = point.circle.left + point.circle.width / 2;
  const y = point.circle.top + point.circle.height / 2;
  return { left: x - r, right: x + r, top: y - r, bottom: y + r };
});

// The whole picture, every point on its place on it, and one row of buttons of one line under it.
function expectWholePicture(m, where) {
  expect(m.loaded, where).toBe(true);
  expect(within(m.image, m.stage), where + ': the picture lies inside its stage').toBe(true);
  expect(within(m.image, m.column), where + ': the picture lies inside the slide').toBe(true);
  expect(Math.abs(m.image.width / m.image.height - m.natural) / m.natural, where + ': the picture keeps its shape').toBeLessThan(0.01);
  for (const point of m.points) {
    const x = point.circle.left + point.circle.width / 2;
    const y = point.circle.top + point.circle.height / 2;
    expect(Math.abs(x - (m.image.left + m.image.width * point.x / 100)), where + ': point at ' + point.x + '% across').toBeLessThanOrEqual(1);
    expect(Math.abs(y - (m.image.top + m.image.height * point.y / 100)), where + ': point at ' + point.y + '% down').toBeLessThanOrEqual(1);
    // A marker 44 canvas pixels across, so the room sees it.
    expect(Math.abs(point.circle.width / (m.scale * m.zoom) - 44), where).toBeLessThanOrEqual(1);
  }
  // Each marker is whole: inside the slide and clear of the text above and the buttons below the picture.
  markersOf(m).forEach((marker, index) => {
    expect(within(marker, m.column), where + ': point ' + (index + 1) + ' lies inside the slide').toBe(true);
    for (const [name, part] of [['instruction', m.instruction], ['list', m.list]]) {
      if (part) expect(overlaps(marker, part), where + ': point ' + (index + 1) + ' and ' + name).toBe(false);
    }
  });
  for (const button of m.buttons) {
    expect(button.labelLines, where + ': the name of a point stays on one line').toBe(1);
    expect(button.box.height / (m.scale * m.zoom), where + ': a button is one line high').toBeLessThanOrEqual(50);
    expect(button.box.width, where).toBeGreaterThan(button.box.height);
  }
}

// The explanation stands centred under the picture and its buttons, and nothing on the slide covers anything else.
function expectExplanationCentred(m, where) {
  expect(m.explanation, where + ': the explanation is shown').not.toBeNull();
  const centre = box => box.left + box.width / 2;
  expect(Math.abs(centre(m.explanation) - centre(m.image)), where + ': centred under the picture').toBeLessThanOrEqual(1);
  expect(m.explanation.width / (m.scale * m.zoom), where + ': a limited width').toBeLessThanOrEqual(761);
  expect(within(m.explanation, m.column), where + ': the explanation is entirely on the slide').toBe(true);
  const parts = Object.fromEntries(Object.entries({ instruction: m.instruction, picture: m.image, list: m.list, explanation: m.explanation }).filter(([, part]) => part));
  const names = Object.keys(parts);
  names.forEach((a, i) => names.slice(i + 1).forEach(b => expect(overlaps(parts[a], parts[b]), `${where}: ${a} and ${b}`).toBe(false)));
  markersOf(m).forEach((marker, i) => ['instruction', 'list', 'explanation'].filter(name => parts[name]).forEach(name => {
    expect(overlaps(marker, parts[name]), `${where}: point ${i + 1} and ${name}`).toBe(false);
  }));
}

for (const [width, height] of [[1440, 744], [1920, 1080], [1280, 720]]) {
  test(`a picture with points shows whole on the beamer, with its points in place, at ${width} × ${height}`, async ({ academyPage: page, academyOrigin, request }) => {
    test.setTimeout(60_000);
    const { expedition, order } = await createCourse(request, academyOrigin);
    const slide = page.locator('.xp-canvas');

    // The editor's beamer preview.
    await page.setViewportSize({ width, height });
    await page.goto(academyOrigin + '/expedities/' + expedition.id + '/bewerken');
    await page.locator('.el-step-row').nth(order.indexOf('stp_edges')).click();
    await page.getByRole('tab', { name: 'Voorbeeld', exact: true }).click();
    await page.getByRole('radio', { name: 'Beamer (16:9)' }).click();
    await expect(slide.locator('.xped-hotspot-stage img')).toBeVisible();
    // The room reads the author's instruction; the prompt to choose a point is for a phone.
    await expect(slide.getByText(INSTRUCTION)).toBeVisible();
    await expect(slide.locator('.xped-hotspot-prompt')).toBeHidden();
    await expect.poll(async () => (await measure(page)).loaded).toBe(true);
    expectWholePicture(await measure(page), 'editor');
    await slide.locator('.xped-hotspot-pin circle').first().click();
    await expect(slide.getByText('Dit punt staat bijna in de hoek.', { exact: false })).toBeVisible();
    const chosen = await measure(page);
    expectWholePicture(chosen, 'editor, point chosen');
    expectExplanationCentred(chosen, 'editor, point chosen');

    // The presenter.
    await page.goto(academyOrigin + '/expedities/' + expedition.id + '/presenteren');
    await expect(page.locator('.xp-qr-code-big')).toBeVisible();
    const code = (await page.locator('.xp-qr-code-big').textContent()).replace(/\s+/g, '').trim();
    for (const stepId of ['stp_points', 'stp_edges']) {
      const index = order.indexOf(stepId) + 1;
      expect((await request.patch(academyOrigin + '/api/elearning/live-sessions/' + code, { headers: AUTH, data: { currentSlideIndex: index } })).ok()).toBe(true);
      await expect(page.locator('#xp-slide-counter')).toHaveText(new RegExp('^' + index + ' /'), { timeout: 8000 });
      await expect.poll(async () => (await measure(page)).loaded).toBe(true);
      const shown = await measure(page);
      expectWholePicture(shown, 'presenter ' + stepId);
      expect(shown.explanation).toBeNull();
      // The presenter chooses the last point on the picture; its explanation appears and the picture makes room.
      await slide.locator('.xped-hotspot-pin circle').last().click();
      await expect(slide.locator('.xped-hotspot-fallback button').last()).toHaveAttribute('aria-pressed', 'true');
      const explained = await measure(page);
      expectWholePicture(explained, 'presenter ' + stepId + ', point chosen');
      expectExplanationCentred(explained, 'presenter ' + stepId + ', point chosen');
      expect(explained.image.height).toBeLessThanOrEqual(shown.image.height);
    }
  });
}

// The presenter of this course; goTo(stepId) shows the slide of that step.
async function presenter(page, origin, request, course) {
  await page.goto(origin + '/expedities/' + course.expedition.id + '/presenteren');
  await expect(page.locator('.xp-qr-code-big')).toBeVisible();
  const code = (await page.locator('.xp-qr-code-big').textContent()).replace(/\s+/g, '').trim();
  return async stepId => {
    const index = course.order.indexOf(stepId) + 1;
    expect((await request.patch(origin + '/api/elearning/live-sessions/' + code, { headers: AUTH, data: { currentSlideIndex: index } })).ok()).toBe(true);
    await expect(page.locator('#xp-slide-counter')).toHaveText(new RegExp('^' + index + ' /'), { timeout: 8000 });
    await expect.poll(async () => (await measure(page)).loaded).toBe(true);
  };
}

for (const [width, height] of [[1920, 1080], [1280, 720]]) {
  test(`a long explanation scrolls in its box and leaves the picture at least 150 px at ${width} × ${height}`, async ({ academyPage: page, academyOrigin, request }) => {
    test.setTimeout(60_000);
    const course = await createCourse(request, academyOrigin);
    await page.setViewportSize({ width, height });
    const goTo = await presenter(page, academyOrigin, request, course);
    const slide = page.locator('.xp-canvas');
    for (const stepId of ['stp_long', 'stp_longer']) {
      await goTo(stepId);
      await slide.locator('.xped-hotspot-fallback button').first().click();
      await expect(slide.locator('.xped-pin-detail')).toBeVisible();
      const m = await measure(page);
      expectWholePicture(m, stepId);
      expectExplanationCentred(m, stepId);
      expect(m.image.height / (m.scale * m.zoom), stepId + ': the picture keeps at least 150 px').toBeGreaterThanOrEqual(150);
      // Text that does not fit scrolls inside the box, to its last line.
      const text = slide.locator('.xped-pin-detail');
      if (stepId === 'stp_longer') expect(m.detail.scrollHeight, 'the longest text needs scrolling').toBeGreaterThan(m.detail.clientHeight + 1);
      if (m.detail.scrollHeight > m.detail.clientHeight + 1) {
        expect(m.detail.overflow).toBe('auto');
        const end = await text.evaluate(node => {
          node.scrollTop = node.scrollHeight;
          const range = document.createRange();
          range.selectNodeContents(node);
          const lines = range.getClientRects();
          return { last: lines[lines.length - 1].bottom, box: node.getBoundingClientRect().bottom, scrolled: node.scrollTop, room: node.scrollHeight - node.clientHeight };
        });
        expect(Math.abs(end.scrolled - end.room)).toBeLessThanOrEqual(1);
        expect(end.last).toBeLessThanOrEqual(end.box + 1);
      }
    }
  });
}

test('points in the corners of a picture stay whole on the beamer', async ({ academyPage: page, academyOrigin, request }) => {
  test.setTimeout(60_000);
  const course = await createCourse(request, academyOrigin);
  await page.setViewportSize({ width: 1440, height: 744 });
  const goTo = await presenter(page, academyOrigin, request, course);
  const slide = page.locator('.xp-canvas');
  for (const stepId of ['stp_corners', 'stp_corners_square']) {
    await goTo(stepId);
    // Without a title or an instruction, the picture is the first thing on the slide.
    await expect(slide.locator('.xped-block-hotspot > .xped-caption')).toHaveCount(0);
    expectWholePicture(await measure(page), stepId);
    await slide.locator('.xped-hotspot-fallback button').last().click();
    await expect(slide.locator('.xped-pin-detail')).toBeVisible();
    const chosen = await measure(page);
    expectWholePicture(chosen, stepId + ', point chosen');
    expectExplanationCentred(chosen, stepId + ', point chosen');
  }
});

test('a titled drawing or video on the beamer leaves the room to the drawing or video, not to its title', async ({ academyPage: page, academyOrigin, request }) => {
  const { expedition: starter } = await (await request.get(academyOrigin + '/api/academy/starters/wij-teams-live', { headers: AUTH })).json();
  const steps = starter.modules[0].steps;
  const art = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 400"><rect width="800" height="400" fill="#e3f5ee"/><circle cx="200" cy="200" r="120" fill="#0f765e"/></svg>';
  steps.splice(3, 0,
    { ...JSON.parse(JSON.stringify(steps[3])), id: 'stp_drawing', title: text('Een tekening'), blocks: [{ id: 'blk_drawing', type: 'custom_visual', settings: {},
      data: { title: text('Titel van de tekening'), preset: 'custom-svg', svgMarkup: art, alt: text('Een tekening'), caption: text('Bijschrift') } }] },
    { ...JSON.parse(JSON.stringify(steps[3])), id: 'stp_video', title: text('Een video'), blocks: [{ id: 'blk_video', type: 'video', settings: {},
      data: { title: text('Titel van de video'), url: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ', caption: text('Bijschrift'), transcript: text('De tekst van de video.') } }] });
  const { expedition } = await (await request.post(academyOrigin + '/api/elearning/expeditions', { headers: AUTH, data: starter })).json();
  const order = expedition.modules.flatMap(module => module.steps.map(item => item.id));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(academyOrigin + '/expedities/' + expedition.id + '/bewerken');
  for (const [stepId, media] of [['stp_drawing', '.xped-visual-stage'], ['stp_video', '.xped-video-frame']]) {
    await page.getByRole('tab', { name: 'Maken' }).click();
    await page.locator('.el-step-row').nth(order.indexOf(stepId)).click();
    await page.getByRole('tab', { name: 'Voorbeeld', exact: true }).click();
    await page.getByRole('radio', { name: 'Beamer (16:9)' }).click();
    const block = page.locator('.xp-canvas .xp-stage-block[data-kind="media"]');
    await expect(block.locator(media)).toBeVisible();
    const parts = await block.evaluate((node, selector) => {
      const title = node.querySelector(':scope > .xped-question-text');
      const lineHeight = parseFloat(getComputedStyle(title).lineHeight);
      return { title: title.getBoundingClientRect().height, lineHeight: lineHeight * node.closest('.xp-canvas').getBoundingClientRect().height / 720,
        media: node.querySelector(selector).getBoundingClientRect().height, block: node.getBoundingClientRect().height };
    }, media);
    // The title is one line high; the drawing or video takes more than half of the block.
    expect(parts.title, stepId).toBeLessThan(parts.lineHeight * 1.5);
    expect(parts.media, stepId).toBeGreaterThan(parts.block / 2);
  }
});
