import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Balance = require('../static/js/xped-balance.js');
const nl = value => value.nl;
const factor = (id, category, domain, extra) => ({ id, category, domain, label: { nl: id }, weight: 1, ...extra });
const data = { factors: [
  factor('werk', 'load', 'social'), factor('slaap', 'load', 'bio'), factor('zorgen', 'load', 'psycho', { weight: 2 }),
  factor('wandelen', 'resource', 'bio'), factor('vrienden', 'resource', 'social'),
] };
const tilt = answer => Balance.tilt(Balance.sidesOf(data, answer, nl));

test('the scale hangs level when empty or equal and tips to the heaviest side', () => {
  assert.equal(tilt(null), 0);
  assert.equal(tilt({ werk: 2, wandelen: 2 }), 0);
  assert.ok(tilt({ werk: 3, wandelen: 1 }) < 0);
  assert.ok(tilt({ werk: 1, wandelen: 3 }) > 0);
  assert.ok(Math.abs(tilt({ werk: 1 })) < Math.abs(tilt({ werk: 3, slaap: 3, zorgen: 3 })), 'one light choice moves the beam only a little');
});

test('the sentence follows the scale in every language', () => {
  const say = (answer, lang, group) => Balance.sentence(Balance.sidesOf(data, answer, nl), lang, group);
  assert.equal(say({ werk: 2 }, 'nl'), 'Meer belasting');
  assert.equal(say({ wandelen: 2 }, 'nl'), 'Sterke belastbaarheid');
  assert.equal(say({ werk: 2, vrienden: 2 }, 'de'), 'Im Gleichgewicht');
  assert.equal(say(null, 'nl', true), 'Nog niemand heeft iets gekozen');
});

test('own factors, weights and unreadable values are counted safely', () => {
  const sides = Balance.sidesOf(data, { zorgen: 2, werk: 'kapot', slaap: '25', _custom: [{ label: 'Muziek', category: 'resource', domain: 'psycho', value: 3, weight: 1 }] }, nl);
  assert.deepEqual(sides.load.map(item => [item.label, item.points]), [['zorgen', 4], ['slaap', 3]]);
  assert.deepEqual(sides.resource.map(item => item.label), ['Muziek']);
});

test('names are listed colour by colour, from the largest ball to the smallest', () => {
  const sides = Balance.sidesOf({ factors: [
    factor('geel klein', 'load', 'social'), factor('mint klein', 'load', 'bio'), factor('blauw', 'load', 'psycho'),
    factor('geel groot', 'load', 'social'), factor('mint groot', 'load', 'bio'),
  ] }, { 'geel klein': 1, 'mint klein': 1, blauw: 2, 'geel groot': 3, 'mint groot': 3 }, nl);
  assert.deepEqual(Balance.byColour(sides.load).map(item => item.label), ['mint groot', 'mint klein', 'blauw', 'geel groot', 'geel klein']);
});

test('a group shows how many people chose each factor and hangs by the averages', () => {
  const sides = Balance.groupSides(data, { avgLoad: 6, avgResource: 2, factors: { werk: { people: 9 }, wandelen: { people: 3 } } }, nl);
  assert.deepEqual(sides.load.map(item => [item.label, item.people, item.level]), [['werk', 9, 3]]);
  assert.deepEqual(sides.resource.map(item => [item.label, item.people, item.level]), [['wandelen', 3, 1]]);
  assert.ok(Balance.tilt(sides) < 0);
});

test('the balance words come from the Academy catalogue in the page language, and from the built-in list otherwise', () => {
  const vm = require('node:vm');
  const { readFileSync } = require('node:fs');
  const messages = { 'balance.load': 'Belasting (catalogus)', 'balance.hint': 'Tik om te kiezen. Tik nog eens om het meer te laten meetellen.', 'balance.level1': 'een beetje' };
  const context = { Xped: { i18n: { language: 'nl', t: key => messages[key] ?? key } } };
  context.window = context;
  vm.runInNewContext(readFileSync(new URL('../static/js/xped-balance.js', import.meta.url), 'utf8'), context);
  const words = context.XpedBalance.words;
  assert.equal(words('nl').load, 'Belasting (catalogus)');
  assert.equal(words('nl').levels[1], 'een beetje');
  assert.doesNotMatch(words('nl').hint, /zwaarder/);
  // Another content language, such as a German preview in a Dutch Studio, keeps its own words.
  assert.equal(words('de').load, 'Belastung');
  assert.match(words('de').addLoad, /Sie/);
});
