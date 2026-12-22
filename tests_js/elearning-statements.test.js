'use strict';

// Statements that turn into their positive counterpart: what a new block holds and where typed text goes.
const assert = require('node:assert/strict');
const test = require('node:test');
const Model = require('../static/js/elearning-model.js');

globalThis.XpedElearningModel = Model;
require('../static/js/elearning-blocks.js');
const Blocks = globalThis.XpedElearningBlocks;

test('a new block holds the four pairs and both headings, in every language', () => {
  const { data } = Model.createBlock('statement_flip');
  assert.equal(data.instruction.nl, 'Klik op een blokje.');
  assert.equal(data.negativeTitle.nl, 'Negatieve uitspraken/gedachten');
  assert.equal(data.positiveTitle.nl, 'Positieve uitspraken/gedachten');
  assert.deepEqual(data.items.map(pair => [pair.label.nl, pair.detail.nl]), [
    ['Ik sta scheef', 'Elk lijf is anders, dit betekent niet dat het verkeerd is.'],
    ['Mijn spieren zijn zwak', 'Je spieren kunnen sterker worden en we bouwen het op.'],
    ['Mijn knie heeft slijtage', 'Je knie heeft verminderd kraakbeen, bewegen houdt het sterk.'],
    ['Mijn bekken of rug is instabiel', 'Je rug is een stevige constructie, geen kaartenhuis.'],
  ]);
  assert.equal(new Set(data.items.map(pair => pair.id)).size, 4);
  for (const text of [data.instruction, data.negativeTitle, data.positiveTitle, ...data.items.flatMap(pair => [pair.label, pair.detail])]) {
    for (const language of ['nl', 'de', 'en']) assert.ok(text[language], language);
  }
});

test('text typed on the slide reaches the right side of the right pair', () => {
  const block = Model.createBlock('statement_flip');
  const [first, second] = block.data.items;
  Blocks.writeInlineText(Blocks.inlineTarget(block, 'statement:' + second.id), 'Ik ben stijf', 'nl');
  Blocks.writeInlineText(Blocks.inlineTarget(block, 'counterpart:' + second.id), 'Ihr Körper wird beweglicher.', 'de');
  Blocks.writeInlineText(Blocks.inlineTarget(block, 'positiveTitle'), 'Zo kan het ook', 'nl');
  assert.equal(second.label.nl, 'Ik ben stijf');
  assert.equal(second.detail.de, 'Ihr Körper wird beweglicher.');
  assert.equal(second.detail.nl, 'Je spieren kunnen sterker worden en we bouwen het op.');
  assert.equal(block.data.positiveTitle.nl, 'Zo kan het ook');
  assert.equal(first.label.nl, 'Ik sta scheef');
  assert.equal(Blocks.inlineLimit('statement_flip', 'counterpart:' + second.id), Model.LIMITS.entry.detail);
});
