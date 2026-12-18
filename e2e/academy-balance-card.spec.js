const { test, expect } = require('./helpers/academy-service');

// Measure the text actually drawn on each JPEG. A correct alt does not guarantee that the
// last line fitted, or that a score marker was drawn next to the correct name.
async function exportBalance(page, origin, load, resource, titles = { load: 'Belasting', resource: 'Belastbaarheid' }, legacy = false) {
  await page.goto(origin + '/doe-mee');
  await page.addScriptTag({ url: '/static/js/academy-summary-card.js' });
  await page.waitForFunction(() => window.XpedBalance && window.XpedSummaryCard);
  return page.evaluate(async ({ load, resource, titles, legacy }) => {
    const balance = window.XpedBalance;
    const scores = { _v: 2 };
    const factors = [load, resource].flatMap((items, side) => items.map(([label, score, domain = 'bio'], i) => {
      const id = 'item_' + side + '_' + i;
      scores[id] = score;
      return { id, label, category: side ? 'resource' : 'load', domain };
    }));
    const sides = balance.sidesOf({ factors }, scores, s => s);
    const picture = balance.figure(sides, { variant: 'scale', lang: 'nl' });
    const radii = ['load', 'resource'].flatMap(side =>
      balance.byColour(sides[side]).map(item => picture.places[side][item.key].r));
    if (legacy) {
      for (const side of ['load', 'resource']) {
        sides[side] = sides[side].map(item => ({
          label: item.label, domain: item.group, level: (item.score + 1) / 2, points: item.points,
        }));
      }
    }
    const ink = new Map();
    const proto = CanvasRenderingContext2D.prototype;
    const originals = { fillText: proto.fillText, arc: proto.arc, fillRect: proto.fillRect };
    for (const [method, draw] of Object.entries(originals)) {
      proto[method] = function (...args) {
        if (this.canvas.width === 1080 && this.canvas.height === 1350) {
          if (!ink.has(this.canvas)) ink.set(this.canvas, { lines: [], dots: [], bars: [] });
          const { lines, dots, bars } = ink.get(this.canvas);
          if (method === 'fillText') {
            const [text, x, y] = args;
            const size = parseFloat(this.font.match(/([.\d]+)px/)[1]);
            const metrics = this.measureText(text);
            if (y > 320 && y < 1260) lines.push({ text, x, size, colour: this.fillStyle,
              left: x - metrics.actualBoundingBoxLeft, right: x + metrics.actualBoundingBoxRight,
              top: y - metrics.actualBoundingBoxAscent, bottom: y + metrics.actualBoundingBoxDescent });
          } else if (method === 'arc' && args[1] < 1260) {
            dots.push({ x: args[0], y: args[1], r: args[2], colour: this.fillStyle });
          } else if (method === 'fillRect' && args[1] > 320) {
            bars.push({ x: args[0], y: args[1], width: args[2], height: args[3], colour: this.fillStyle });
          }
        }
        return draw.apply(this, args);
      };
    }
    try {
      const cards = await window.XpedSummaryCard.makeCards({ title: 'Expeditie', lang: 'nl', balance: { sides, titles } });
      return { ink: [...ink.values()], radii, alt: cards.map(c => c.text) };
    } finally { Object.assign(proto, originals); }
  }, { load, resource, titles, legacy });
}

test('the balance card gives short lists breathing room and uses the same proportions as the balls', async ({ academyPage: page, academyOrigin }) => {
  const { ink, radii } = await exportBalance(page, academyOrigin, [
    ['Te veel ineens doen of lang stilzitten', 5], ['Slecht slapen', 4],
    ['Bang om te bewegen', 3, 'psycho'], ['Zorgen over geld', 5, 'social'],
  ], [
    ['Er over praten', 4, 'psycho'], ['Iets doen waar je blij van wordt', 1, 'psycho'],
    ['Steun van mensen om je heen', 3, 'social'], ['Samen een kop koffie drinken of lachen', 2, 'social'],
  ]);
  expect(ink).toHaveLength(1);
  const { lines, dots, bars } = ink[0];
  const heads = lines.filter(l => ['Belasting', 'Belastbaarheid'].includes(l.text));
  const names = lines.filter(l => !heads.includes(l));
  expect(Math.min(...names.map(l => l.size))).toBeGreaterThan(34);
  expect(heads).toHaveLength(2);
  expect(dots).toHaveLength(8);
  for (const [i, head] of heads.entries()) {
    expect(head.size).toBeGreaterThan(names[0].size);
    expect(head.colour).toBe('#062940');
    const rule = bars.find(b => b.colour === ['#b0453c', '#0f7a5c'][i]);
    expect(rule.x).toBe(head.x);
    expect(rule.y).toBeGreaterThan(head.bottom);
    expect(rule.y + rule.height).toBeLessThan(names[0].top);
    expect(head.x).toBeLessThan(dots[i * 4].x);
  }
  expect(bars.some(b => Math.abs(b.x - 540) < 5 && b.height > 300 && b.width < 5)).toBe(true);
  for (const [i, dot] of dots.entries()) {
    expect(dot.r / dots[0].r).toBeCloseTo(radii[i] / radii[0], 3);
    const first = names.find(l => l.x > dot.x && l.x - dot.x < 60 && l.top <= dot.y && l.bottom >= dot.y);
    expect(first?.left).toBeGreaterThan(dot.x + dot.r);
  }
});

test('markers on older phone cards follow the size of each dish even without item IDs', async ({ academyPage: page, academyOrigin }) => {
  const items = Array.from({ length: 12 }, (_, i) => ['Onderwerp ' + i, 5]);
  const { ink, radii } = await exportBalance(page, academyOrigin, items, [['Pauze', 5]], undefined, true);
  const [left, right] = [true, false].map(first => ink[0].dots.find(dot => (dot.x < 540) === first));
  expect(left.r).toBeLessThan(right.r);
  expect(left.r / right.r).toBeCloseTo(radii[0] / radii[items.length], 3);
});

test('both columns adapt to a full list without touching the footer or the other side', async ({ academyPage: page, academyOrigin }) => {
  const items = Array.from({ length: 10 }, (_, i) => ['Onderwerp ' + i, 5]);
  const { ink } = await exportBalance(page, academyOrigin, items, items);
  expect(ink).toHaveLength(1);
  const rows = ink[0].lines.filter(line => line.text.startsWith('Onderwerp'));
  expect(rows).toHaveLength(20);
  expect(rows[0].size).toBeLessThan(38);
  expect(rows[0].size).toBeGreaterThanOrEqual(30);
  for (const line of rows) {
    expect(line.bottom).toBeLessThan(1250);
    expect(line.right).toBeLessThanOrEqual(line.left < 540 ? 520 : 1020);
  }
});

test('long custom headings and many items continue on readable cards without dropping a single label', async ({ academyPage: page, academyOrigin }) => {
  const items = Array.from({ length: 15 }, (_, i) => ['Uitdaging ' + i + ' met veel woorden voor elke dag van de week', i % 5 + 1]);
  const { ink, alt } = await exportBalance(page, academyOrigin, items, [['Pauze', 3]], {
    load: 'Deze dingen vragen extra aandacht en energie tijdens de week',
    resource: 'Dingen die mij kunnen helpen als het druk is',
  });
  expect(ink.length).toBeGreaterThan(1);
  expect(ink.flatMap(card => card.dots)).toHaveLength(items.length + 1);
  for (const [label] of items) expect(alt.filter(text => text.includes(label))).toHaveLength(1);
  for (const card of ink) {
    expect(card.lines.length).toBeGreaterThan(0);
    for (const line of card.lines) {
      expect(line.bottom).toBeLessThan(1250);
      expect(line.right).toBeLessThanOrEqual(line.left < 540 ? 520 : 1020);
    }
    for (const left of [true, false]) {
      const column = card.lines.filter(l => (l.left < 540) === left);
      for (let i = 1; i < column.length; i++) expect(column[i].top).toBeGreaterThan(column[i - 1].bottom);
    }
  }
});

test('long first items start beside their score markers and continue without gaps or repeats', async ({ academyPage: page, academyOrigin }) => {
  const phrase = 'Persoonlijke twijfels over mijn eigen houding '.repeat(8).trim();
  const compound = 'Wandelmogelijkheden'.repeat(19);
  const { ink, alt } = await exportBalance(page, academyOrigin, [[phrase, 3]], [[compound, 4]]);
  expect(ink.length).toBeGreaterThan(1);
  expect(ink[0].dots).toHaveLength(2);
  expect(ink.flatMap(card => card.dots)).toHaveLength(2);
  expect(alt[0]).toContain('Persoonlijke');
  expect(alt[0]).toContain('Wandel');
  const body = ink.flatMap(card => card.lines.filter(l => !['Belasting', 'Belastbaarheid'].includes(l.text)));
  expect(body.filter(l => l.x < 540).map(l => l.text).join(' ')).toBe(phrase);
  expect(body.filter(l => l.x > 540).map(l => l.text).join('').replace(/-/g, '')).toBe(compound);
  for (const line of body) {
    expect(line.bottom).toBeLessThan(1250);
    expect(line.right).toBeLessThanOrEqual(line.left < 540 ? 520 : 1020);
  }
});
