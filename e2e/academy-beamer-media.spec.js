const { test, expect } = require('./helpers/academy-service');

const AUTH = { Authorization: 'Bearer academy-preview-token' };
const text = nl => ({ nl, en: '', de: '' });
const SETTINGS = { required: false, showPeerResults: false, allowMultiple: false, saveToSummary: false, revealAfterAnswer: false };
const ROUTE = '/static/images/xped/samen-op-pad-met-route.png';
const LONG = 'Pijn is een signaal van je brein dat je wil beschermen. Het zegt iets over hoe veilig je brein de situatie inschat, niet altijd over schade. '.repeat(8).slice(0, 960);

/* A presentation with one slide for each kind of media on the beamer. "Waarom situatie alles verandert" has text,
   then the drawing of the street with a title, a caption and a source, as a presenter showed it in a live
   session. The other slides: the same drawing alone, a picture with and without a caption, a video, a picture
   with points, a percentage, the alarm dial alone and beside text, the breathing circle, and a drawing without
   words beside text. Drawings have a viewBox and no width or height, as every drawing from the library and the
   built-in ones. */
async function createCourse(request, origin) {
  const { expedition: starter } = await (await request.get(origin + '/api/academy/starters/wij-teams-live', { headers: AUTH })).json();
  const steps = starter.modules.flatMap(module => module.steps);
  const copy = value => JSON.parse(JSON.stringify(value));
  const blockOf = (stepId, type) => copy(steps.find(step => step.id === stepId).blocks.find(block => block.type === type));
  const drawing = blockOf('stp_4', 'custom_visual');
  const picture = blockOf('stp_2', 'image');
  const words = blockOf('stp_2', 'richtext');
  const step = (id, title, blocks, extra = {}) => ({ ...copy(steps.find(item => item.id === 'stp_4')), id, title: text(title), blocks, ...extra });
  const art = (id, data = {}) => ({ ...copy(drawing), id, data: { ...copy(drawing.data), ...data } });
  const preset = (id, name) => ({ id, type: 'custom_visual', settings: SETTINGS,
    data: { title: text(''), caption: text(''), alt: text(name), preset: name, height: 'medium' } });
  const own = [
    step('stp_situatie', 'Waarom situatie alles verandert: Rico Verhoeven', [
      { ...words, id: 'blk_situatie_text' },
      art('blk_situatie_art', { title: text('Dezelfde klap, een heel andere reactie van je brein') }),
      { ...blockOf('stp_4b', 'sources'), id: 'blk_situatie_src' },
    ]),
    step('stp_drawing', 'Een tekening', [art('blk_drawing', { caption: text('') })]),
    step('stp_picture', 'Een foto met bijschrift', [{ ...copy(picture), id: 'blk_picture' }]),
    step('stp_photo', 'Een foto', [{ ...copy(picture), id: 'blk_photo', data: { ...copy(picture.data), caption: text('') } }]),
    step('stp_video', 'Een video', [{ id: 'blk_video', type: 'video', settings: SETTINGS,
      data: { title: text(''), caption: text('Een video met een bijschrift.'), url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' } }]),
    step('stp_points', 'Een afbeelding met punten', [{ id: 'blk_points', type: 'hotspot', settings: SETTINGS, data: {
      title: text(''), instruction: text('Klik op een punt.'), mode: 'explore', alt: text('Een route'),
      media: { kind: 'xped', assetId: '', staticPath: ROUTE },
      pins: [{ id: 'pin_a', label: text('Start'), detail: text('Hier begint de route.'), x: 30, y: 40, color: '#0072CE' }] } }]),
    step('stp_percentage', 'Een percentage', [{ id: 'blk_percentage', type: 'custom_visual', settings: SETTINGS,
      data: { title: text(''), caption: text('van de mensen'), alt: text('64 procent'), preset: 'percentage', percentage: 64, height: 'medium' } }]),
    // The built-in drawings: the alarm dial alone and beside text, and the breathing circle.
    step('stp_dial', 'Het alarm', [preset('blk_dial', 'alarm-dial')]),
    step('stp_dial_beside', 'Het alarm naast tekst', [{ ...words, id: 'blk_dial_text' }, preset('blk_dial_beside', 'alarm-dial')], { slideLayout: 'hero-split' }),
    step('stp_breath', 'Rustig ademen', [preset('blk_breath', 'breathing-circle')]),
    // Much text beside a picture with points: the slide may show its text a little smaller.
    step('stp_points_beside', 'Een afbeelding met punten naast veel tekst', [
      { ...words, id: 'blk_points_text', data: { ...copy(words.data), body: text(LONG) } },
      { id: 'blk_points_beside', type: 'hotspot', settings: SETTINGS, data: {
        title: text(''), instruction: text('Klik op een punt.'), mode: 'explore', alt: text('Een route'),
        media: { kind: 'xped', assetId: '', staticPath: ROUTE },
        pins: [{ id: 'pin_b', label: text('Start'), detail: text('Hier begint de route.'), x: 30, y: 40, color: '#0072CE' }] } }],
    { slideLayout: 'hero-split' }),
    // A drawing with a version for phones whose own words stay readable beside a short text shares the slide.
    step('stp_phone_version', 'Een tekening met een versie voor de telefoon', [{ ...words, id: 'blk_phone_text' },
      art('blk_phone_art', { caption: text(''), svgMarkup: drawing.data.svgMarkup.replace(/<text[\s\S]*?<\/text>/g, '') })]),
    // Without words the drawing stays readable beside the text, so it shares the slide.
    step('stp_beside', 'Een tekening naast tekst', [{ ...words, id: 'blk_beside_text' },
      art('blk_beside_art', { caption: text(''), svgMarkupMobile: '', svgMarkup: drawing.data.svgMarkup.replace(/<text[\s\S]*?<\/text>/g, '') })],
    { slideLayout: 'hero-split' }),
  ];
  starter.modules = [{ ...starter.modules[0], steps: own }];
  starter.deliveryMode = 'presentation';
  const { expedition } = await (await request.post(origin + '/api/elearning/expeditions', { headers: AUTH, data: starter })).json();
  return { expedition, order: own.map(item => item.id) };
}

/* The media of the slide on the canvas, in pixels of the screen. A drawing is drawn as large as fits in its box,
   in the middle (the default of an SVG), so for a drawing `media` is where its picture is. `room` is the part of
   its block a picture, drawing or video can take: the stage, without padding, above a caption. */
function measure(page) {
  return page.locator('.xp-canvas .xp-stage-block[data-kind="media"]').first().evaluate(block => {
    const box = node => {
      if (!node || !node.getClientRects().length) return null;
      const r = node.getBoundingClientRect();
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
    };
    const canvas = block.closest('.xp-canvas');
    // Screen pixels per pixel of the block: the canvas is scaled as a whole, and text-heavy slides are zoomed.
    const scale = canvas.getBoundingClientRect().height / 720 * (parseFloat(getComputedStyle(block).zoom) || 1);
    const inner = node => {
      const r = box(node);
      const style = getComputedStyle(node);
      const side = name => parseFloat(style['padding' + name]) * scale;
      return { left: r.left + side('Left'), right: r.right - side('Right'), top: r.top + side('Top'), bottom: r.bottom - side('Bottom') };
    };
    const above = (room, caption, gapOf) => caption
      ? { ...room, bottom: caption.top - parseFloat(getComputedStyle(gapOf).rowGap) * scale } : room;
    const sized = r => r && { ...r, width: r.right - r.left, height: r.bottom - r.top };
    const svg = [...block.querySelectorAll('.xped-visual-stage > svg')].find(node => node.getClientRects().length);
    if (svg) {
      const own = box(svg);
      const view = svg.viewBox.baseVal;
      const fit = Math.min(own.width / view.width, own.height / view.height);
      const width = view.width * fit, height = view.height * fit;
      const left = own.left + (own.width - width) / 2, top = own.top + (own.height - height) / 2;
      return { kind: 'drawing', scale, room: sized(inner(svg.parentElement)), media: { left, top, right: left + width, bottom: top + height, width, height }, ratio: view.width / view.height };
    }
    const hotspot = block.querySelector('.xped-hotspot-stage img');
    if (hotspot) {
      return { kind: 'picture with points', scale, loaded: hotspot.complete && hotspot.naturalWidth > 0, room: sized(inner(hotspot.parentElement)), media: box(hotspot), ratio: hotspot.naturalWidth / hotspot.naturalHeight };
    }
    const picture = block.querySelector('.xped-image-figure img');
    if (picture) {
      const figure = picture.parentElement;
      return { kind: 'picture', scale, loaded: picture.complete && picture.naturalWidth > 0, media: box(picture), ratio: picture.naturalWidth / picture.naturalHeight,
        room: sized(above(inner(figure), box(figure.querySelector('figcaption')), figure)), caption: box(figure.querySelector('figcaption')) };
    }
    const video = block.querySelector('.xped-video-frame');
    if (video) {
      return { kind: 'video', scale, media: box(video), ratio: 16 / 9, caption: box(block.querySelector(':scope > .xped-caption')),
        room: sized(above(inner(block), box(block.querySelector(':scope > .xped-caption')), block)) };
    }
    const chart = block.querySelector('.xped-chart');
    return { kind: 'percentage', scale, room: sized(inner(block)), media: box(chart), inside: sized(inner(chart)),
      number: box(chart.querySelector('.xped-chart-number')), bar: box(chart.querySelector('[role="progressbar"]')) };
  });
}

const within = (inner, outer) => inner.left >= outer.left - 1 && inner.right <= outer.right + 1 && inner.top >= outer.top - 1 && inner.bottom <= outer.bottom + 1;

// Takes the room: inside it, as wide or as high as it, and in the middle across; a drawing also from top to bottom.
// Pictures, drawings and videos keep their shape.
function expectFillsRoom(m, where) {
  expect(within(m.media, m.room), `${where}: the ${m.kind} lies inside its room`).toBe(true);
  const wide = Math.abs(m.media.width - m.room.width) <= 1.5;
  const high = Math.abs(m.media.height - m.room.height) <= 1.5;
  expect(wide || high, `${where}: the ${m.kind} is as wide or as high as its room (${Math.round(m.media.width)} × ${Math.round(m.media.height)} in ${Math.round(m.room.width)} × ${Math.round(m.room.height)})`).toBe(true);
  const middle = r => (r.left + r.right) / 2;
  expect(Math.abs(middle(m.media) - middle(m.room)), `${where}: the ${m.kind} stands in the middle`).toBeLessThanOrEqual(1);
  const centre = r => (r.top + r.bottom) / 2;
  if (m.kind === 'drawing') expect(Math.abs(centre(m.media) - centre(m.room)), `${where}: the drawing stands in the middle from top to bottom`).toBeLessThanOrEqual(1);
  if (m.ratio) expect(Math.abs(m.media.width / m.media.height - m.ratio) / m.ratio, `${where}: the ${m.kind} keeps its shape`).toBeLessThan(0.01);
}

// Shows a slide on the presenter's screen and the part of it with the media.
async function presenter(page, origin, request, course) {
  await page.goto(origin + '/expedities/' + course.expedition.id + '/presenteren');
  await expect(page.locator('.xp-qr-code-big')).toBeVisible();
  const code = (await page.locator('.xp-qr-code-big').textContent()).replace(/\s+/g, '').trim();
  return async stepId => {
    const index = course.order.indexOf(stepId) + 1;
    expect((await request.patch(origin + '/api/elearning/live-sessions/' + code, { headers: AUTH, data: { currentSlideIndex: index } })).ok()).toBe(true);
    await expect(page.locator('#xp-slide-counter')).toHaveText(new RegExp('^' + index + ' /'), { timeout: 8000 });
    await showMedia(page);
  };
}
// The text of a slide can come first, on a part of its own.
async function showMedia(page) {
  const media = page.locator('.xp-canvas .xp-stage-block[data-kind="media"]');
  for (let turn = 0; turn < 2 && !(await media.count()); turn++) {
    await expect(page.locator('.xp-canvas .xp-slide-part')).toHaveText(/^Deel \d van \d/);
    await page.keyboard.press('ArrowRight');
  }
  await expect(media.first()).toBeVisible();
}

for (const [width, height] of [[1280, 720], [1920, 1080]]) {
  test(`every kind of media takes its room on the beamer at ${width} × ${height}`, async ({ academyPage: page, academyOrigin, request }) => {
    test.setTimeout(60_000);
    const course = await createCourse(request, academyOrigin);
    await page.setViewportSize({ width, height });
    // The video service is not reached in tests; the frame keeps its place.
    await page.route('https://www.youtube-nocookie.com/**', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Video</title>' }));
    const goTo = await presenter(page, academyOrigin, request, course);

    // The slide of the live session: its title, the second part with the drawing, the caption under it and the source.
    await goTo('stp_situatie');
    const slide = page.locator('.xp-canvas .xp-slide');
    await expect(slide.locator('.xp-slide-title')).toHaveText('Waarom situatie alles verandert: Rico Verhoeven');
    await expect(slide.getByText('Dezelfde klap, een heel andere reactie van je brein')).toBeVisible();
    await expect(slide.getByText('Krijgt iemand onverwacht een klap op straat?', { exact: false })).toBeVisible();
    await expect(slide.locator('.xp-stage-sources summary')).toBeVisible();
    const situation = await measure(page);
    expectFillsRoom(situation, 'the drawing of the live session');
    // Nowhere near the 300 × 150 of a drawing without a size of its own.
    expect(situation.media.width / situation.scale).toBeGreaterThan(600);
    const caption = await slide.getByText('Krijgt iemand onverwacht een klap op straat?', { exact: false }).boundingBox();
    expect(caption.y).toBeGreaterThanOrEqual(situation.room.bottom - 1);

    for (const stepId of ['stp_drawing', 'stp_picture', 'stp_photo', 'stp_video', 'stp_points', 'stp_points_beside', 'stp_dial', 'stp_dial_beside', 'stp_breath', 'stp_beside']) {
      await goTo(stepId);
      if (['stp_picture', 'stp_photo', 'stp_points', 'stp_points_beside'].includes(stepId)) await expect.poll(async () => (await measure(page)).loaded).toBe(true);
      const m = await measure(page);
      expectFillsRoom(m, stepId);
      if (m.caption) expect(m.caption.top, stepId + ': the caption stands under the ' + m.kind).toBeGreaterThanOrEqual(m.media.bottom - 1);
    }

    // The version for phones is hidden on the beamer and does not count: the drawing stands beside the text.
    await goTo('stp_phone_version');
    await expect(slide.locator('.xp-slide-part')).toBeHidden();
    await expect(slide.getByText('Eerst even dit')).toBeVisible();
    expectFillsRoom(await measure(page), 'stp_phone_version');

    // A percentage: a card across the room with its number and a bar across the card.
    await goTo('stp_percentage');
    const percentage = await measure(page);
    expect(within(percentage.media, percentage.room)).toBe(true);
    expect(Math.abs(percentage.media.width - percentage.room.width)).toBeLessThanOrEqual(1.5);
    expect(Math.abs(percentage.bar.width - percentage.inside.width)).toBeLessThanOrEqual(1.5);
    expect(within(percentage.number, percentage.inside)).toBe(true);
    expect(percentage.number.height / percentage.scale).toBeGreaterThan(24);
  });

  test(`a drawing takes its room in the editor's beamer preview at ${width} × ${height}`, async ({ academyPage: page, academyOrigin, request }) => {
    const course = await createCourse(request, academyOrigin);
    await page.setViewportSize({ width, height });
    await page.goto(academyOrigin + '/expedities/' + course.expedition.id + '/bewerken');
    await page.locator('.el-step-row').nth(course.order.indexOf('stp_situatie')).click();
    await page.getByRole('tab', { name: 'Voorbeeld', exact: true }).click();
    await expect(page.getByRole('radio', { name: 'Beamer (16:9)' })).toHaveAttribute('aria-checked', 'true');
    await showMedia(page);
    const m = await measure(page);
    expectFillsRoom(m, 'editor');
    expect(m.media.width / m.scale).toBeGreaterThan(600);
  });
}
