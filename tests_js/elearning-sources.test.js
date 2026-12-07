'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const Model = require('../static/js/elearning-model.js');

const nl = text => ({ nl: text, de: '', en: '' });

test('a study named by a key figure and a reference list is listed once, with the fullest wording', () => {
  const items = Model.collectStepSources([
    { type: 'stat_highlight', data: { sourceLabel: nl('Brinjikji (2015)'), sourceUrl: 'https://doi.org/10.3174/ajnr.A4173' } },
    { type: 'sources', data: { items: [{ citation: nl('Brinjikji W et al. (2015). Systematic literature review.'), url: '10.3174/ajnr.A4173' }] } },
    { type: 'myth_fact', data: { sourceLabel: nl('Explain Pain'), sourceUrl: '' } },
    { type: 'custom_visual', data: { preset: 'percentage', citation: nl('explain pain'), sourceUrl: '' } },
    { type: 'custom_visual', data: { preset: 'custom-svg', citation: nl('Niet getoond'), sourceUrl: '' } },
    { type: 'sources', data: { items: [{ citation: nl(''), url: '' }] } },
  ], 'nl', 'nl');
  assert.deepEqual(items.map(item => [item.text, item.url]), [
    ['Brinjikji W et al. (2015). Systematic literature review.', 'https://doi.org/10.3174/ajnr.A4173'],
    ['Explain Pain', ''],
  ]);
});

test('the list heading counts, unless the author wrote a heading', () => {
  assert.equal(Model.sourcesTitle([], 1, 'nl', 'nl'), 'Bron');
  assert.equal(Model.sourcesTitle([{ type: 'sources', data: { title: nl('Bronnen') } }], 3, 'nl', 'nl'), 'Bronnen (3)');
  assert.equal(Model.sourcesTitle([{ type: 'sources', data: { title: nl('Verder lezen') } }], 3, 'nl', 'nl'), 'Verder lezen');
  assert.equal(Model.sourcesTitle([], 2, 'de', 'nl'), 'Quellen (2)');
});

test('a scale end shows its number once', () => {
  assert.equal(Model.scaleEndLabel(0, '0 = Nog geen vertrouwen'), '0 = Nog geen vertrouwen');
  assert.equal(Model.scaleEndLabel(1, '10 is heel veel'), '1 · 10 is heel veel');
  assert.equal(Model.scaleEndLabel(0, 'Nog geen vertrouwen'), '0 · Nog geen vertrouwen');
  assert.equal(Model.scaleEndLabel(10, ''), '10');
});
