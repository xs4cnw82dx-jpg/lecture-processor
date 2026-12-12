'use strict';

// The words on the balance and the take-home cards come from the Academy's catalogue, in the page's language and,
// in the editor, in a course's other language too. Lecture Processor keeps its built-in words.
const assert = require('node:assert/strict');
const test = require('node:test');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const path = require('node:path');

const script = name => readFileSync(path.join(__dirname, '../static/js', name), 'utf8');
const catalog = lang => JSON.parse(readFileSync(path.join(__dirname, '../lecture_processor/locales/academy', lang + '.json'), 'utf8')).activity;
const cardWords = lang => Object.fromEntries(Object.entries(catalog(lang)).filter(([key]) => /^(balance|takeHome)\./.test(key)));

// An Academy page as the server sends it: its catalogue, and in the editor the card words of the other language.
function academyPage(lang, other) {
  const window = { XpedMessages: catalog(lang), addEventListener() {} };
  if (other) window.XpedMessagesIn = { [other]: cardWords(other) };
  const document = { documentElement: { lang, dataset: {}, getAttribute: () => 'academy', hasAttribute: () => false }, addEventListener() {}, createElement: () => ({}) };
  const context = { window, document };
  window.window = window;
  vm.runInNewContext(script('academy-locale.js'), context);
  vm.runInNewContext(script('xped-balance.js'), context);
  vm.runInNewContext(script('academy-summary-card.js'), context);
  return window;
}

const BALANCE = { load: 'balance.load', resource: 'balance.resource', empty: 'balance.empty', remove: 'balance.removeItem',
  tileScore: 'balance.tileScore', tipsCount: 'balance.tipsCount', hint: 'balance.classicHint', add: 'balance.classicAdd' };

test('the editor has the card words of both languages from the catalogue', () => {
  for (const [page, other] of [['nl', 'de'], ['de', 'nl']]) {
    const window = academyPage(page, other);
    for (const lang of ['nl', 'de']) {
      const words = window.XpedBalance.words(lang);
      for (const [name, key] of Object.entries(BALANCE)) assert.equal(words[name], catalog(lang)[key], `${page} page, ${lang} ${key}`);
      assert.deepEqual(Array.from(window.XpedBalance.classicWords(lang).levels), [0, 1, 2, 3].map(n => catalog(lang)['balance.classicLevel' + n]));
      const takeHome = window.XpedSummaryCard.words(lang);
      assert.equal(takeHome.save, catalog(lang)['takeHome.save']);
      assert.deepEqual(Array.from(takeHome.steps), [1, 2, 3].map(n => catalog(lang)['takeHome.step' + n]));
    }
  }
});

test('every card word is a real text in both languages, never a key', () => {
  const window = academyPage('nl', 'de');
  for (const lang of ['nl', 'de']) {
    const values = [window.XpedBalance.words(lang), window.XpedSummaryCard.words(lang)]
      .flatMap(words => Object.values(words)).flat();
    assert.ok(values.length > 60);
    for (const value of values) assert.doesNotMatch(value, /^(balance|takeHome)\./, lang);
  }
});

test('a learner page shows the words in its own language, also when asked for another one', () => {
  const window = academyPage('de');
  assert.equal(window.XpedBalance.words('nl').load, catalog('de')['balance.load']);
  assert.equal(window.XpedSummaryCard.words('nl').points, catalog('de')['takeHome.points']);
  assert.equal(window.Xped.i18n.has('balance.load', 'nl'), false);
  assert.equal(window.Xped.i18n.tIn('de', 'balance.tileScore', { item: 'Slaap', n: 4 }), 'Slaap, 4 von 5');
});

test('Lecture Processor keeps its own words in every language', () => {
  const window = {};
  vm.runInNewContext(script('xped-balance.js'), { window });
  assert.equal(window.XpedBalance.words('en').load, 'Load');
  assert.equal(window.XpedBalance.words('de').load, 'Belastung');
  assert.equal(window.XpedBalance.classicWords('nl').add, 'Iets van jezelf toevoegen');
});
