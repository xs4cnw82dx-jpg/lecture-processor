const { test, expect } = require('./helpers/academy-service');

// Observe what is actually printed to the JPEG. A correct image description alone
// cannot detect a cut-off last line, a misplaced tick box or a stranded question.
async function showPlan(page, origin, pairs, extra = false) {
  await page.goto(origin + '/doe-mee');
  await page.addScriptTag({ url: '/static/js/academy-summary-card.js' });
  await page.evaluate(({ pairs, extra }) => {
    const ink = new Map();
    const proto = CanvasRenderingContext2D.prototype;
    for (const method of ['fillText', 'strokeRect', 'arc', 'drawImage']) {
      const draw = proto[method];
      proto[method] = function (...args) {
        if (this.canvas.width === 1080 && this.canvas.height === 1350) {
          if (!ink.has(this.canvas)) ink.set(this.canvas, { lines: [], boxes: [], bullets: [], art: 0 });
          const sheet = ink.get(this.canvas);
          const [label, x, y] = args;
          if (method === 'fillText' && y > 320 && y < 1290) {
            const m = this.measureText(label);
            sheet.lines.push({ label, x, y, font: this.font,
              top: y - m.actualBoundingBoxAscent, bottom: y + m.actualBoundingBoxDescent,
              right: x + m.actualBoundingBoxRight });
          } else if (method === 'strokeRect') sheet.boxes.push({ x: args[0], y: args[1] });
          else if (method === 'arc' && args[1] < 1260) sheet.bullets.push({ x: args[0], y: args[1] });
          else if (method === 'drawImage' && args[2] > 300) sheet.art++;
        }
        return draw.apply(this, args);
      };
    }
    window.planInk = () => [...ink.values()];
    const data = {
      planVersion: 2, suggestions: [{ id: 'walk', label: 'Wandelen' }],
      followUps: pairs.map(([label], i) => ({ id: 'q' + i, label })),
    };
    const value = {
      ids: ['walk'], custom: extra ? ['Beter slapen'] : [],
      details: pairs.map(([, text], i) => ({ actionId: 'walk', questionId: 'q' + i, text })),
    };
    const items = window.XpedMiniPlan.items(data, value, text => text.nl || text, 'nl');
    const panel = window.XpedSummaryCard.panel({
      lang: 'nl', title: 'Stap voor stap', plan: { items },
      points: extra ? ['Elke dag een stap'] : [],
    }, [{ label: 'Kopieer als tekst', run() {} }]);
    document.querySelector('main').replaceChildren(panel);
  }, { pairs, extra });
  await expect(page.locator('.xs-save')).toBeEnabled({ timeout: 10000 });
  await expect(page.locator('.xs-print')).toHaveCount(1);
  return page.evaluate(() => window.planInk());
}

test('an action owns its checkbox, italic prompts and indented answers on the image and paper', async ({ academyPage: page, academyOrigin }) => {
  const pairs = [['Wanneer?', 'Morgen na het ontbijt'], ['Wat helpt', 'Een vriend vragen? Ja!'], ['Nog iets?', '   ']];
  const sheets = await showPlan(page, academyOrigin, pairs);
  expect(sheets).toHaveLength(1);
  const [{ lines, boxes, bullets, art }] = sheets;
  expect(lines.map(l => l.label)).toEqual(['Wandelen', ...pairs.slice(0, 2).flat()]);
  expect(art).toBe(0);
  expect(boxes).toHaveLength(1);
  expect(boxes[0].y).toBeLessThan(lines[0].y);
  expect(bullets).toHaveLength(2);
  for (const [i, bullet] of bullets.entries()) {
    const [, prompt, answer] = lines.slice(2 * i);
    expect(prompt.font).toContain('italic');
    expect(answer.font).not.toContain('italic');
    expect(prompt.bottom).toBeLessThan(answer.top);
    expect(prompt.x).toBeLessThan(bullet.x);
    expect(bullet.x).toBeLessThan(answer.x);
    expect(bullet.y).toBeGreaterThan(answer.top);
    expect(bullet.y).toBeLessThan(answer.bottom);
  }
  await page.emulateMedia({ media: 'print' });
  const steps = page.locator('.xs-print-steps');
  const prompt = steps.getByText('Wanneer?', { exact: true });
  const answer = steps.getByText('Morgen na het ontbijt', { exact: true });
  await expect(prompt).toHaveCSS('font-style', 'italic');
  await expect(prompt).toHaveCSS('font-synthesis-style', 'auto');
  await expect(steps.locator('dl').first()).toHaveCSS('break-inside', 'avoid');
  await expect(answer).toHaveCSS('list-style-type', 'disc');
  expect((await answer.boundingBox()).x).toBeGreaterThan((await prompt.boundingBox()).x);
  expect((await answer.boundingBox()).y).toBeGreaterThan((await prompt.boundingBox()).y);
  await expect(steps).not.toContainText('Nog iets?');
});

test('emphasis on a prompt never formats matching text in the private reply', async ({ academyPage: page, academyOrigin }) => {
  const prompt = { nl: 'Buiten lopen?', _format: { nl: [{ start: 0, end: 6, style: 5 }] } };
  const [sheet] = await showPlan(page, academyOrigin, [[prompt, 'Buiten']]);
  const [question, answer] = sheet.lines.filter(line => line.label === 'Buiten');
  expect(question.font).toContain('italic');
  expect(question.font).toMatch(/bold|700/);
  expect(answer.font).not.toMatch(/italic|bold|700/);
  await expect(page.locator('.xs-print-steps dt strong u')).toHaveText('Buiten');
  await expect(page.locator('.xs-print-steps dd *')).toHaveCount(0);
  await expect(page.locator('.xs-card img')).toHaveAttribute('alt', /Buiten lopen\?\n  • Buiten/);
});

test('long steps continue with every answer and no orphan prompts or lines under the footer', async ({ academyPage: page, academyOrigin }) => {
  const pairs = Array.from({ length: 10 }, (_, i) => ['Vraag ' + i + '?', 'Antwoord ' + i + ' ' + 'Samen een klein rondje lopen. '.repeat(5).trim()]);
  pairs.push(['Laatste vraag?', 'W'.repeat(300)]);
  const sheets = await showPlan(page, academyOrigin, pairs);
  expect(sheets.length).toBeGreaterThan(1);
  expect(sheets.flatMap(s => s.boxes)).toHaveLength(1);
  expect(sheets.flatMap(s => s.bullets)).toHaveLength(pairs.length);
  for (const { lines } of sheets) {
    expect(lines.length).toBeGreaterThan(1);
    for (const [i, line] of lines.entries()) {
      if (i) expect(line.top).toBeGreaterThan(lines[i - 1].bottom);
      expect(line.bottom).toBeLessThan(1250);
      expect(line.right).toBeLessThan(1016);
      if (line.font.includes('italic')) {
        expect(lines[i + 1]?.x).toBeGreaterThan(line.x);
      }
    }
  }
  const lines = sheets.flatMap(s => s.lines.map(l => l.label)).filter(label => label !== 'Wandelen');
  const written = lines.join(' ').replace(/- /g, '');
  expect(written).toBe(pairs.flat().join(' '));
});

test('a single multiline answer can span cards without losing or repeating any line', async ({ academyPage: page, academyOrigin }) => {
  const prompt = 'Wanneer wil ik beginnen?';
  const lines = Array.from({ length: 32 }, (_, i) => 'Dag ' + (i + 1));
  const sheets = await showPlan(page, academyOrigin, [[prompt, lines.join('\n')]]);
  expect(sheets.length).toBeGreaterThan(1);
  expect(sheets.flatMap(s => s.bullets)).toHaveLength(1);
  expect(sheets.flatMap(s => s.boxes)).toHaveLength(1);
  expect(sheets.flatMap(s => s.lines.map(l => l.label))).toEqual(['Wandelen', prompt, ...lines]);
  for (const sheet of sheets) expect(sheet.lines.at(-1).bottom).toBeLessThan(1250);
});

test('the swipe hint stays centred on the card panel with room for the menu button', async ({ academyPage: page, academyOrigin }) => {
  await showPlan(page, academyOrigin, [['Wanneer?', 'Dinsdag'], ['Wat helpt?', 'Een afspraak met een vriend']], true);
  for (const width of [375, 1280]) {
    for (const colorScheme of ['light', 'dark']) {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme });
      const panel = page.locator('.xs-panel');
      await panel.locator('.xs-card').last().scrollIntoViewIfNeeded();
      const [area, hint, menu] = await Promise.all([panel, panel.locator('.xs-swipe'), panel.locator('.xs-more-toggle')].map(node => node.boundingBox()));
      expect(Math.abs(hint.x + hint.width / 2 - area.x - area.width / 2)).toBeLessThan(1);
      expect(hint.x + hint.width).toBeLessThanOrEqual(menu.x);
      await panel.screenshot({ path: test.info().outputPath('steps-' + width + '-' + colorScheme + '.png'), animations: 'disabled' });
    }
  }
});
