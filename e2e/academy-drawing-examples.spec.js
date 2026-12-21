const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test, expect } = require('./helpers/academy-service');

for (const [filename, animated] of [
  ['voorbeeld-rookmelder.svg', false],
  ['voorbeeld-steentje-animatie.svg', true],
]) {
  test('the drawing studio recognises and preserves ' + filename, async ({ academyPage: page, academyOrigin }) => {
    const source = readFileSync(path.join(__dirname, '../tests/fixtures/academy_drawings', filename), 'utf8');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.goto(academyOrigin + '/tekeningen');
    await page.locator('#xd-new').click();
    const editor = page.getByRole('dialog');
    await editor.getByRole('button', { name: 'Ik heb al code' }).click();
    await editor.locator('.xd-code').evaluate((field, markup) => {
      field.value = markup;
      field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertFromPaste' }));
    }, source);
    await expect(editor.locator('.xd-code-status')).toHaveText(animated ? 'Animatie herkend.' : 'Tekening herkend.');
    const preview = editor.locator('.xd-stage svg');
    await expect(preview).toBeVisible();
    const replay = editor.getByRole('button', { name: 'Opnieuw afspelen' });
    await expect(replay).toBeVisible({ visible: animated });
    if (animated) await replay.click();
    // The preview scopes paint IDs to each copy, but each animation must retain its original timing and values.
    const tracksMatch = await preview.evaluate((svg, markup) => {
      const tracks = node => Array.from(node.querySelectorAll('animate, animateTransform'));
      const original = tracks(new DOMParser().parseFromString(markup, 'image/svg+xml'));
      const shown = tracks(svg);
      return shown.length === original.length && shown.every((track, i) => track.isEqualNode(original[i]));
    }, source);
    expect(tracksMatch).toBe(true);

    // Compare the entire XML tree that the browser submits, before the server applies its own filter.
    const saving = page.waitForResponse(response =>
      response.url() === academyOrigin + '/api/academy/drawings' && response.request().method() === 'POST');
    await editor.getByRole('button', { name: 'Opslaan', exact: true }).click();
    const response = await saving;
    expect(response.status()).toBe(201);
    const submitted = response.request().postDataJSON().svgMarkup;
    const unchanged = await page.evaluate(([before, after]) => {
      const root = markup => new DOMParser().parseFromString(markup, 'image/svg+xml').documentElement;
      return root(before).isEqualNode(root(after));
    }, [source, submitted]);
    expect(unchanged).toBe(true);
    await expect(editor).toBeHidden();
    const { drawing } = await response.json();
    const card = page.locator('.xd-card', { hasText: drawing.title });
    await expect(card).toBeVisible();
    await expect(card.locator('.xd-motion-label')).toHaveCount(animated ? 1 : 0);
  });
}

const motionCases = require('../tests/fixtures/academy_drawings/motion.json');

test('the preview keeps supported animation settings and recognises playable timing', async ({ academyPage: page, academyOrigin }) => {
  await page.goto(academyOrigin + '/tekeningen');
  const results = await page.evaluate(cases => cases.map(({ track, drop = [], remove }) => {
    const source = '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0H100" stroke="red" stroke-dasharray="100">' + track + '</path></svg>';
    const root = svg => new DOMParser().parseFromString(svg, 'image/svg+xml').documentElement;
    const clean = window.XpedElearningBlocks.cleanDrawing(source);
    const expected = root(source);
    const element = expected.querySelector('path > *');
    for (const attr of drop) element.removeAttribute(attr);
    if (remove) element.remove();
    return { track, matches: root(clean).isEqualNode(expected), plays: window.XpedDrawingColors.hasMotion(clean) };
  }), motionCases);
  expect(results).toEqual(motionCases.map(({ track, plays }) => ({ track, matches: true, plays })));
});

test('an eased line actually draws across the studio preview', async ({ academyPage: page, academyOrigin }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto(academyOrigin + '/tekeningen');
  await page.locator('#xd-new').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Ik heb al code' }).click();
  await dialog.locator('.xd-code').fill('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 110 20"><path d="M5 10H105" stroke="red" stroke-dasharray="100">' + motionCases[0].track + '</path></svg>');
  const offsets = await dialog.locator('.xd-stage svg').evaluate(svg => {
    svg.pauseAnimations();
    return [0, .25, .5, .75].map(fraction => {
      svg.setCurrentTime(svg.querySelector('animate').getSimpleDuration() * fraction);
      return parseFloat(getComputedStyle(svg.querySelector('path')).strokeDashoffset);
    });
  });
  expect(offsets[0]).toBeCloseTo(100, 0);
  expect(offsets[1]).toBeGreaterThan(80);
  expect(offsets[2]).toBeCloseTo(50, 0);
  expect(offsets[3]).toBeLessThan(20);
});
