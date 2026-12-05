'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

globalThis.window = globalThis;
// Pages load the Academy namespace (academy-locale.js) in their head, before the slide view.
globalThis.document = { documentElement: { lang: 'nl', dataset: {} }, addEventListener() {} };
require('../static/js/academy-locale.js');
require('../static/js/academy-slide-view.js');
const { headings, outlineOf, wordCards } = globalThis.XpedSlideView;

test('a slide has one heading when its title repeats the question', () => {
  assert.deepEqual(headings('Fabel of feit: meer pijn betekent meer schade?', 'Meer pijn betekent altijd meer schade in je lichaam.'),
    { title: 'Fabel of feit', question: 'Meer pijn betekent altijd meer schade in je lichaam.' });
  assert.deepEqual(headings('Waar denk jij aan bij het woord pijn?', 'Aan welk woord denk je als je pijn hoort?'),
    { title: 'Aan welk woord denk je als je pijn hoort?', question: '' });
  assert.deepEqual(headings('Even checken met elkaar', 'Wat past hier het best bij?'),
    { title: 'Even checken met elkaar', question: 'Wat past hier het best bij?' });
  assert.deepEqual(headings('Jouw pijn is echt', ''), { title: 'Jouw pijn is echt', question: '' });
  assert.deepEqual(headings('', 'Hoe voel je je?'), { title: 'Hoe voel je je?', question: '' });
  // A short question with the title's own words is not shown twice.
  assert.deepEqual(headings('Wat is voor jou het belangrijkst?', 'Wat is voor jou het belangrijkst'),
    { title: 'Wat is voor jou het belangrijkst', question: '' });
});

test('a written card keeps one of the three logo colours, chosen by its id alone', () => {
  const ids = Array.from({ length: 300 }, (_, i) => 'blk_words:word:' + (i * 2654435761 >>> 0).toString(16).padStart(16, '0'));
  const colours = ids.map(outlineOf);
  // The same id always has the same colour, so a card never changes colour between two polls.
  assert.deepEqual(ids.map(outlineOf), colours);
  assert.deepEqual([...new Set(colours)].sort(), ['blue', 'mint', 'yellow']);
  // Each colour is used for roughly a third of the cards.
  for (const colour of ['blue', 'mint', 'yellow']) {
    const share = colours.filter(value => value === colour).length / colours.length;
    assert.ok(share > 0.25 && share < 0.42, colour + ' ' + share);
  }
});

test('word answers become cards, also from a server that sends only words and counts', () => {
  const items = [{ id: 'blk:word:a', text: 'Pijn', count: 3, hidden: true }];
  assert.equal(wordCards({ items, words: [{ word: 'pijn', count: 3 }] }), items);
  assert.deepEqual(wordCards({ words: [{ word: 'rust', count: 2 }, { word: 'pijn', count: 1 }] }), [
    { id: 'word:rust', text: 'rust', count: 2, hidden: false },
    { id: 'word:pijn', text: 'pijn', count: 1, hidden: false },
  ]);
  assert.deepEqual(wordCards(undefined), []);
});
