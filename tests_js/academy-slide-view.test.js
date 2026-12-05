'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

globalThis.window = globalThis;
// Pages load the Academy namespace (academy-locale.js) in their head, before the slide view.
globalThis.document = { documentElement: { lang: 'nl', dataset: {} }, addEventListener() {} };
require('../static/js/academy-locale.js');
require('../static/js/academy-slide-view.js');
const { headings } = globalThis.XpedSlideView;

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
