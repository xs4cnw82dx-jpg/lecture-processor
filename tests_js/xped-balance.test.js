import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
const Balance = require('../static/js/xped-balance.js');
const cases = JSON.parse(readFileSync(new URL('../tests/fixtures/balance_v2_cases.json', import.meta.url), 'utf8'));
const nl = value => (value && value.nl) || '';
const factor = (id, category, domain, extra) => ({ id, category, domain, label: { nl: id }, ...extra });
const data = { factors: [
  factor('werk', 'load', 'social'), factor('slaap', 'load', 'bio'), factor('zorgen', 'load', 'psycho', { weight: 2 }),
  factor('wandelen', 'resource', 'bio'), factor('vrienden', 'resource', 'social'),
] };
const v2 = scores => ({ _v: 2, ...scores });
const tilt = answer => Balance.tilt(Balance.sidesOf(data, answer, nl));

test('scores and points match the server for every shared case', () => {
  for (const entry of cases.answers) {
    assert.deepEqual(Balance.scoresOf(entry.answer), entry.scores, entry.name);
    assert.deepEqual(Balance.pointsOf(cases.block.data, entry.answer), entry.points, entry.name);
    // The scale adds up the same points.
    const sides = Balance.sidesOf(cases.block.data, entry.answer, nl);
    assert.deepEqual({ load: sides.loadPoints, resource: sides.resourcePoints }, entry.points, entry.name);
  }
});

test('every colour and side has the group and side the server gives it', () => {
  for (const [domain, group] of Object.entries(cases.groups)) assert.equal(Balance.groupOf(domain), group, domain);
  assert.equal(Balance.groupOf(undefined), 'other');
  for (const [category, side] of Object.entries(cases.sides)) assert.equal(Balance.sideOf(category), side, category);
  for (const [id, expected] of Object.entries(cases.normalized.factors)) {
    const raw = cases.block.data.factors.find(item => item.id === id);
    // The server keeps the colour as it was given; both put it in the same group.
    assert.equal(Balance.sideOf(raw.category), expected.category, id);
    assert.equal(Balance.groupOf(raw.domain), Balance.groupOf(expected.domain), id);
  }
});

test('a group shows the number of people, sizes its balls by the points given and hangs by the averages', () => {
  for (const entry of cases.aggregates) {
    const sides = Balance.groupSides(cases.block.data, entry.expected, nl);
    assert.equal(sides.loadPoints, entry.expected.avgLoad || 0, entry.name);
    const items = sides.load.concat(sides.resource);
    assert.deepEqual(Object.fromEntries(items.map(item => [item.id, item.people])),
      Object.fromEntries(Object.entries(entry.expected.factors).map(([id, counted]) => [id, counted.people])), entry.name);
  }
  const sides = Balance.groupSides(data, { avgLoad: 6, avgResource: 2, factors: { werk: { people: 9, total: 40 }, slaap: { people: 2, total: 3 }, wandelen: { people: 4, total: 12 } } }, nl);
  // round(5 × total ÷ largest), at least 1, the most points first.
  assert.deepEqual(sides.load.map(item => [item.label, item.people, item.score]), [['werk', 9, 5], ['slaap', 2, 1]]);
  assert.deepEqual(sides.resource.map(item => [item.label, item.score]), [['wandelen', 2]]);
  assert.ok(Balance.tilt(sides) < 0);
});

test('the scale hangs level when empty or equal, tips to the heavier side and hardly moves for one low score', () => {
  assert.equal(tilt(null), 0);
  assert.equal(tilt(v2({ werk: 3, wandelen: 3 })), 0);
  assert.ok(tilt(v2({ werk: 5, wandelen: 1 })) < 0);
  assert.ok(tilt(v2({ werk: 1, wandelen: 5 })) > 0);
  // Below ten points the beam moves as if there were ten: one score of 1 tips it 1.3 degrees.
  assert.equal(tilt(v2({ werk: 1 })), -1.3);
  assert.equal(tilt(v2({ werk: 5 })), -6.5);
  assert.equal(tilt(v2({ werk: 5, slaap: 5, zorgen: 5 })), -13);
  assert.ok(Math.abs(tilt(v2({ werk: 4, wandelen: 3 }))) < Math.abs(tilt(v2({ werk: 5 }))));
});

test('an old answer with levels shows a level 3 as a score of 5', () => {
  const sides = Balance.sidesOf(data, { werk: 3, slaap: 1, wandelen: 2, _weights: { werk: 5 } }, nl);
  assert.deepEqual(sides.load.map(item => [item.label, item.score, item.points]), [['werk', 5, 5], ['slaap', 1, 1]]);
  assert.deepEqual(sides.resource.map(item => item.score), [3]);
});

test('the sentence follows the scale in every language', () => {
  const say = (answer, lang, group) => Balance.sentence(Balance.sidesOf(data, answer, nl), lang, group);
  assert.equal(say(v2({ werk: 2 }), 'nl'), 'Meer belasting');
  assert.equal(say(v2({ wandelen: 2 }), 'nl'), 'Sterke belastbaarheid');
  assert.equal(say(v2({ werk: 4, vrienden: 4 }), 'de'), 'Im Gleichgewicht');
  assert.equal(say(null, 'nl', true), 'Nog niemand heeft iets gekozen');
});

test('names are listed group by group, from the largest ball to the smallest', () => {
  const sides = Balance.sidesOf({ factors: [
    factor('geel klein', 'load', 'social'), factor('mint klein', 'load', 'bio'), factor('blauw', 'load', 'psycho'),
    factor('geel groot', 'load', 'social'), factor('mint groot', 'load', 'bio'), factor('koraal', 'load', 'coral'),
  ] }, v2({ 'geel klein': 1, 'mint klein': 2, blauw: 3, 'geel groot': 5, 'mint groot': 4, koraal: 5 }), nl);
  assert.deepEqual(Balance.byColour(sides.load).map(item => item.label), ['mint groot', 'mint klein', 'blauw', 'geel groot', 'geel klein', 'koraal']);
  // A card kept on a phone before scores still has levels and colours.
  assert.deepEqual(Balance.byColour([{ label: 'a', domain: 'general', level: 3, points: 3 }, { label: 'b', domain: 'bio', level: 1, points: 1 }]).map(item => item.label), ['b', 'a']);
});

test('tips: visible items with a score of 4 or 5 that have a post, the highest first, each post once and all of them', () => {
  const block = { data: { factors: [
    factor('a', 'load', 'bio', { post: 'Post_AAA1' }),
    factor('b', 'load', 'bio', { post: 'Post_BBB2', postTitle: { nl: 'Beter slapen met pijn' } }),
    factor('c', 'load', 'psycho', { post: 'Post_AAA1' }),
    factor('d', 'resource', 'bio', { post: 'Post_DDD4' }),
    factor('e', 'resource', 'social', { post: 'Post_EEE5', hidden: true }),
    factor('f', 'load', 'social'),
    factor('g', 'load', 'social', { post: 'Post_GGG7' }),
    factor('h', 'load', 'social', { post: 'no' }),
    factor('i', 'resource', 'psycho', { post: 'Post_III9' }),
  ] } };
  const tips = Balance.tips(block, v2({ a: 4, b: 5, c: 5, d: 4, e: 5, f: 5, g: 3, h: 5, i: 4 }), nl, 'nl');
  // Four posts qualify and all four come back; the picture cards show them three to a card.
  assert.deepEqual(tips.map(tip => [tip.post, tip.title]), [['Post_BBB2', 'Beter slapen met pijn'], ['Post_AAA1', 'Meer over c'], ['Post_DDD4', 'Meer over d'], ['Post_III9', 'Meer over i']]);
  assert.equal(tips[0].url, 'https://www.instagram.com/p/Post_BBB2/');
  assert.equal(Balance.tips(block, v2({ g: 3, f: 5 }), nl, 'nl').length, 0);
  // An old level 3 is a score of 5.
  assert.deepEqual(Balance.tips(block, { d: 3 }, nl, 'de').map(tip => tip.title), ['Mehr zu d']);
});

test('the classic view shows a score as the nearest of three levels and keeps a level as the score 2 × level − 1', () => {
  assert.deepEqual([1, 2, 3, 4, 5].map(Balance.levelOf), [1, 2, 2, 3, 3]);
  assert.deepEqual([0, 1, 2, 3].map(Balance.levelScore), [0, 1, 3, 5]);
  // A level kept as a score shows as that level again.
  for (const level of [1, 2, 3]) assert.equal(Balance.levelOf(Balance.levelScore(level)), level);
  // No score, or something that is no whole number from 1, is 'not chosen'; above 5 stays a lot.
  for (const nothing of [undefined, null, 0, -1, 2.5, '3', true]) assert.equal(Balance.levelOf(nothing), 0, String(nothing));
  assert.equal(Balance.levelOf(9), 3);
  // An old answer with levels reads as scores, and so as the same levels.
  const found = Balance.scoresOf({ werk: 1, slaap: 2, zorgen: 3 }).factors;
  assert.deepEqual(Object.values(found).map(Balance.levelOf), [1, 2, 3]);
});

test('a list names a score in the view with scores and the level people chose in the classic view', () => {
  const lines = (style, lang) => [1, 2, 3, 4, 5].map(score => Balance.listLine({ label: 'Werkdruk', score }, lang, style));
  assert.deepEqual(lines('scores', 'nl'), ['Werkdruk, 1 van 5', 'Werkdruk, 2 van 5', 'Werkdruk, 3 van 5', 'Werkdruk, 4 van 5', 'Werkdruk, 5 van 5']);
  assert.deepEqual(lines('classic', 'nl'), ['Werkdruk (een beetje)', 'Werkdruk (gemiddeld)', 'Werkdruk (gemiddeld)', 'Werkdruk (veel)', 'Werkdruk (veel)']);
  assert.deepEqual(lines('classic', 'de'), ['Werkdruk (ein wenig)', 'Werkdruk (mittel)', 'Werkdruk (mittel)', 'Werkdruk (viel)', 'Werkdruk (viel)']);
  // Without a view it is the view with scores; an item kept on a phone before scores has a level.
  assert.equal(Balance.listLine({ label: 'Werkdruk', score: 4 }, 'nl'), 'Werkdruk, 4 van 5');
  assert.equal(Balance.listLine({ label: 'Werkdruk', level: 2 }, 'nl', 'classic'), 'Werkdruk (gemiddeld)');
  assert.equal(Balance.listLine({ label: 'Werkdruk', level: 2 }, 'nl', 'scores'), 'Werkdruk, 3 van 5');
});

test('a balance is in the classic view only when its author chose that view', () => {
  assert.equal(Balance.styleOf({ scaleStyle: 'classic' }), 'classic');
  for (const other of [{ scaleStyle: 'scores' }, { scaleStyle: 'Classic' }, {}, null, undefined]) assert.equal(Balance.styleOf(other), 'scores');
});

test('the group Overige takes the colour the author chose, coral when there is none', () => {
  assert.equal(Balance.colour('coral'), Balance.colour('other', 'coral'));
  assert.equal(Balance.colour('general', 'bio'), Balance.colour('bio'));
  assert.equal(Balance.colour('other', 'navy'), Balance.colour('other'));
  assert.equal(Balance.toneOf('general'), 'general');
  assert.equal(Balance.toneOf('other'), 'coral');
});

test('the balance words come from the Academy catalogue in every language it has, and from the built-in list otherwise', () => {
  const vm = require('node:vm');
  const messages = {
    nl: { 'balance.load': 'Belasting (catalogus)', 'balance.tileScore': '{item}, {n} van 5' },
    de: { 'balance.load': 'Belastung (Katalog)', 'balance.other': 'Sonstiges (Katalog)' },
  };
  const tIn = (lang, key) => messages[lang]?.[key] ?? key;
  const i18n = { language: 'nl', t: key => tIn('nl', key), tIn, has: (key, lang = 'nl') => key in (messages[lang] || {}) };
  const context = { Xped: { i18n } };
  context.window = context;
  vm.runInNewContext(readFileSync(new URL('../static/js/xped-balance.js', import.meta.url), 'utf8'), context);
  const words = context.XpedBalance.words;
  assert.equal(words('nl').load, 'Belasting (catalogus)');
  assert.equal(context.XpedBalance.fill(words('nl').tileScore, { item: 'Werkdruk', n: 4 }), 'Werkdruk, 4 van 5');
  // Another content language, such as a German preview in a Dutch editor, comes from the catalogue too.
  assert.equal(words('de').load, 'Belastung (Katalog)');
  assert.equal(words('de').other, 'Sonstiges (Katalog)');
  // A language the page has no words for shows the page's own.
  assert.equal(words('en').load, 'Belasting (catalogus)');
  // Without the Academy catalogue (Lecture Processor) the built-in words stay.
  const plain = {};
  plain.window = plain;
  vm.runInNewContext(readFileSync(new URL('../static/js/xped-balance.js', import.meta.url), 'utf8'), plain);
  assert.equal(plain.XpedBalance.words('de').load, 'Belastung');
  assert.match(plain.XpedBalance.words('de').addName, /Sie/);
  assert.equal(plain.XpedBalance.words('de').other, 'Sonstiges');
  assert.equal(plain.XpedBalance.words('en').load, 'Load');
  assert.equal(plain.XpedBalance.classicWords('nl').add, 'Iets van jezelf toevoegen');
});

test('the names and dishes of a scale have the colours of the take-home card, also where an older default was stored', () => {
  const sides = { loadText: '#b0453c', loadPan: '#b0453c', resourceText: '#0f7a5c', resourcePan: '#0f7a5c' };
  assert.deepEqual(Balance.sideColours(undefined), sides);
  // The defaults before these colours, in any case, are read as today's colours.
  assert.deepEqual(Balance.sideColours({ loadText: '#FFB3AB', loadPan: '#d97a74', resourceText: '#76f6cf', resourcePan: '#1fe4a9' }), sides);
  // A colour the author chose stays, also a former default of another part; anything that is not a colour does not.
  assert.deepEqual(Balance.sideColours({ loadText: '#ffd617', resourceText: '#1fe4a9', loadPan: 'red', resourcePan: '#12ab' }),
    { ...sides, loadText: '#ffd617', resourceText: '#1fe4a9' });
});

test('the editor stores no colour for a side colour, and a former default one step away so it stays the author\'s choice', () => {
  assert.equal(Balance.storedColour('loadPan', '#B0453C'), null);
  assert.equal(Balance.storedColour('resourceText', '#0f7a5c'), null);
  assert.equal(Balance.storedColour('loadText', '#ffd617'), '#ffd617');
  assert.equal(Balance.storedColour('resourcePan', '#1fe4a9'), '#1fe4aa');
  assert.equal(Balance.storedColour('loadText', '#FFB3AB'), '#ffb3ac');
  // What the editor stores is shown as the author chose it.
  assert.equal(Balance.sideColours({ resourcePan: Balance.storedColour('resourcePan', '#1fe4a9') }).resourcePan, '#1fe4aa');
  assert.equal(Balance.storedColour('loadPan', 'rood'), null);
});

test('a tag in a light colour has dark blue letters and a tag in a dark colour white ones', () => {
  assert.equal(Balance.inkOn('#b0453c'), '#ffffff');
  assert.equal(Balance.inkOn('#0f7a5c'), '#ffffff');
  assert.equal(Balance.inkOn('#ffd617'), '#062940');
  assert.equal(Balance.inkOn('#76f6cf'), '#062940');
});

test('an author can word a balance; an empty text is the built-in one, and classic asks for a name with one text', () => {
  const own = { textDone: { nl: 'Sluiten' }, textEmpty: { nl: '  ' }, textAddName: { nl: 'Wat mist er?' } };
  const built = Balance.words('nl');
  const words = Balance.wordsOf(own, 'nl', nl);
  assert.equal(words.done, 'Sluiten');
  assert.equal(words.empty, built.empty);
  assert.equal(built.done, 'Klaar', 'the built-in words stay as they are');
  assert.equal(Balance.wordsOf({ ...own, scaleStyle: 'classic' }, 'nl', nl).addLoad, 'Wat mist er?');
  // Every field takes the place of a word that exists in one of the two views (chooseScore is in the Academy's catalogue).
  const known = { ...Balance.classicWords('nl'), ...built, chooseScore: '' };
  for (const [field, word] of Object.entries(Balance.TEXTS)) assert.ok(word in known, field);
});

test('the heading an author gave the tips travels with them', () => {
  const block = heading => ({ data: { ...heading, factors: [factor('slaap', 'load', 'bio', { post: 'Cslaap001' })] } });
  assert.equal(Balance.tips(block({ textTipsTitle: { nl: 'Verder lezen' } }), v2({ slaap: 5 }), nl, 'nl')[0].heading, 'Verder lezen');
  assert.ok(!('heading' in Balance.tips(block(), v2({ slaap: 5 }), nl, 'nl')[0]));
});
