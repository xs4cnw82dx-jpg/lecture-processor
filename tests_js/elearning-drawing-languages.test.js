const test = require('node:test');
const assert = require('node:assert/strict');
const Model = require('../static/js/elearning-model.js');

const DUTCH = '<svg xmlns="http://www.w3.org/2000/svg"><title>Zon</title><text x="1" y="2">Alarm <tspan>hoog</tspan></text></svg>';
const GERMAN = DUTCH.replace('hoog', 'hoch');
const NUMBERS = '<svg xmlns="http://www.w3.org/2000/svg"><title>Getallen</title><text>1</text><text>2 %</text></svg>';

test('a step shows its own drawing for a language, then a version found for it, then its drawing', () => {
  const data = { svgMarkup: DUTCH, svgMarkupMobile: '', drawingOverrides: { de: { svgMarkup: GERMAN, svgMarkupMobile: '' } } };
  assert.equal(Model.drawingFor(data, 'de').svgMarkup, GERMAN);
  assert.equal(Model.drawingFor(data, 'nl'), data);
  assert.equal(Model.drawingFor({ svgMarkup: DUTCH }, 'de').svgMarkup, DUTCH);
  // An empty drawing for a language is no drawing.
  assert.equal(Model.drawingFor({ svgMarkup: DUTCH, drawingOverrides: { de: { svgMarkup: '' } } }, 'de').svgMarkup, DUTCH);
  try {
    Model.setDrawingVersions((source, lang) => (source.svgMarkup === DUTCH && lang === 'de' ? { svgMarkup: GERMAN } : null));
    assert.equal(Model.drawingFor({ svgMarkup: DUTCH }, 'de').svgMarkup, GERMAN);
    assert.equal(Model.drawingFor({ svgMarkup: DUTCH }, 'nl').svgMarkup, DUTCH);
    // The step's own drawing for the language comes first.
    assert.equal(Model.drawingFor({ svgMarkup: DUTCH, drawingOverrides: { de: { svgMarkup: NUMBERS } } }, 'de').svgMarkup, NUMBERS);
  } finally {
    Model.setDrawingVersions(null);
  }
});

test('words in a drawing are letters in its texts, not its title or numbers', () => {
  assert.equal(Model.drawingHasWords(DUTCH), true);
  assert.equal(Model.drawingHasWords(NUMBERS), false);
  assert.equal(Model.drawingHasWords(''), false);
  assert.equal(Model.drawingHasWords('<svg><text>Über</text></svg>'), true);
});

test('translating lists the drawing steps with their words and their own drawing for the language', () => {
  const visual = (id, data) => ({ id, type: 'custom_visual', data: Object.assign({ preset: 'custom-svg' }, data) });
  const course = { modules: [{ id: 'm', steps: [
    { id: 's1', blocks: [visual('words', { svgMarkup: DUTCH })] },
    { id: 's2', blocks: [visual('numbers', { svgMarkup: NUMBERS }), visual('own', { svgMarkup: DUTCH, drawingOverrides: { nl: { svgMarkup: DUTCH }, en: { svgMarkup: DUTCH }, de: { svgMarkup: GERMAN } } })] },
    { id: 's3', blocks: [visual('slot', { preset: 'placeholder', svgMarkup: '' }), { id: 'text', type: 'richtext', data: {} }] },
  ] }] };
  const rows = Model.extractDrawingTranslationRows(course, 'de');
  assert.deepEqual(rows.map(row => [row.blockId, row.hasWords, !!row.own, row.stepIndex]),
    [['words', true, false, 0], ['numbers', false, false, 1], ['own', true, true, 1]]);
  // A drawing per language is chosen, not typed: it is no text to translate.
  const texts = Model.extractTranslationRows(course, 'nl', 'de');
  assert.equal(texts.some(row => /drawingOverrides/.test(row.key)), false);
});
