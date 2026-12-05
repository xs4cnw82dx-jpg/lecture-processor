'use strict';

// What happens to a text typed on a slide: where the editor keeps it, in which language and how long it may be.
const assert = require('node:assert/strict');
const test = require('node:test');
const Model = require('../static/js/elearning-model.js');

globalThis.XpedElearningModel = Model;
require('../static/js/elearning-blocks.js');
const Blocks = globalThis.XpedElearningBlocks;

const bundle = (nl, de = '') => ({ nl, en: '', de });
const type = (block, field, text, lang) => {
  const target = Blocks.inlineTarget(block, field);
  assert.ok(target, 'a place for ' + field);
  Blocks.writeInlineText(target, text, lang);
  return target;
};

test('every text a slide reports says whether it is kept per language', () => {
  for (const [field, entry] of Object.entries(Blocks.INLINE_EDIT)) {
    if (entry.action) continue;
    assert.equal(typeof entry.perLanguage, 'boolean', field);
  }
});

test('the big number of a figure card is kept as plain text, also while editing another language', () => {
  const card = { type: 'stat_highlight', data: { value: '37%', headline: bundle('Kop') } };
  const target = type(card, 'value', '45%', 'nl');
  assert.equal(target.own, false);
  assert.equal(card.data.value, '45%');
  type(card, 'value', '46%', 'de');
  assert.equal(card.data.value, '46%');
  assert.equal(Blocks.inlineLimit('stat_highlight', 'value'), Model.LIMITS.blocks.stat_highlight.value);
});

test('a name and a brief that are the same in every language stay plain text', () => {
  const story = { type: 'story', data: { speakerName: 'Jan' } };
  type(story, 'speakerName', 'Anna', 'de');
  assert.equal(story.data.speakerName, 'Anna');
  const visual = { type: 'custom_visual', data: { agentBrief: '' } };
  type(visual, 'agentBrief', 'Een weegschaal', 'de');
  assert.equal(visual.data.agentBrief, 'Een weegschaal');
});

test('a text of the block itself is kept in the language being edited', () => {
  const card = { type: 'stat_highlight', data: { value: '37%', headline: bundle('Kop') } };
  const target = type(card, 'headline', 'Überschrift', 'de');
  assert.equal(target.own, true);
  assert.deepEqual(card.data.headline, bundle('Kop', 'Überschrift'));
});

test('a text of one entry of a list goes to that entry only, in the language being edited', () => {
  const question = { type: 'mcq', data: { options: [
    { id: 'o1', label: bundle('Ja'), feedback: bundle('') },
    { id: 'o2', label: bundle('Nee'), feedback: bundle('') },
  ] } };
  type(question, 'option:o2', 'Nein', 'de');
  assert.deepEqual(question.data.options[1].label, bundle('Nee', 'Nein'));
  assert.deepEqual(question.data.options[0].label, bundle('Ja'));

  const pictures = { type: 'image_cards', data: { options: [{ id: 'p1', label: bundle('Rug'), detail: bundle('') }] } };
  type(pictures, 'optionDetail:p1', 'Onderrug', 'nl');
  assert.deepEqual(pictures.data.options[0].detail, bundle('Onderrug'));

  const form = { type: 'profile_form', data: { questions: [{ id: 'q1', label: bundle('Leeftijd') }], options: [] } };
  type(form, 'profileQuestion:q1', 'Alter', 'de');
  assert.deepEqual(form.data.questions[0].label, bundle('Leeftijd', 'Alter'));
});

test('sources, factors, points and option texts that the settings also show follow there', () => {
  const sources = { type: 'sources', data: { items: [{ id: 's1', citation: bundle(''), url: '' }] } };
  assert.equal(type(sources, 'citation:s1', 'Moseley 2015', 'nl').sync, true);
  assert.deepEqual(sources.data.items[0].citation, bundle('Moseley 2015'));

  const scale = { type: 'balance_scale', data: { factors: [{ id: 'f1', label: bundle('Slaap') }] } };
  assert.equal(type(scale, 'factorLabel:f1', 'Schlaf', 'de').sync, true);
  assert.deepEqual(scale.data.factors[0].label, bundle('Slaap', 'Schlaf'));

  const points = { type: 'hotspot', data: { pins: [{ id: 'p1', label: bundle(''), detail: bundle('') }] } };
  type(points, 'pinLabel:p1', 'Knie', 'nl');
  type(points, 'pinDetail:p1', 'Het gewricht', 'nl');
  assert.deepEqual(points.data.pins[0].label, bundle('Knie'));
  assert.deepEqual(points.data.pins[0].detail, bundle('Het gewricht'));

  const question = { type: 'mcq', data: { options: [{ id: 'o1', label: bundle('Ja') }] } };
  assert.equal(Blocks.inlineTarget(question, 'option:o1').sync, true);

  const form = { type: 'profile_form', data: { questions: [{ id: 'q1', label: bundle('Leeftijd') }], options: [] } };
  assert.equal(Blocks.inlineTarget(form, 'profileQuestion:q1').sync, true);

  const pictures = { type: 'image_cards', data: { options: [{ id: 'p1', label: bundle('Rug'), detail: bundle('') }] } };
  assert.equal(Blocks.inlineTarget(pictures, 'optionDetail:p1').sync, false);
});

test('an entry that is gone and an action have no place for a text', () => {
  const question = { type: 'mcq', data: { options: [{ id: 'o1', label: bundle('Ja') }] } };
  assert.equal(Blocks.inlineTarget(question, 'option:gone'), null);
  for (const field of ['addOption', 'addPin', 'freeform', 'movePin', 'selectPin', 'style:heading', 'factorDomain:f1', 'factorWeight:f1', 'videoUrl']) {
    assert.equal(Blocks.inlineTarget(question, field), null, field);
  }
  assert.deepEqual(Blocks.inlineField('style:heading'), { field: 'style:heading', name: 'style:', id: 'heading', entry: Blocks.INLINE_EDIT['style:'] });
});

test('each text is cut at the length the server keeps', () => {
  assert.equal(Blocks.inlineLimit('sources', 'citation:s1'), Model.LIMITS.entry.citation);
  assert.equal(Blocks.inlineLimit('hotspot', 'pinDetail:p1'), Model.LIMITS.entry.detail);
  assert.equal(Blocks.inlineLimit('hotspot', 'pinLabel:p1'), Model.LIMITS.entry.label);
  assert.equal(Blocks.inlineLimit('image_cards', 'optionDetail:p1'), Model.LIMITS.picture.detail);
  assert.equal(Blocks.inlineLimit('mcq', 'option:o1'), Model.LIMITS.entry.label);
  assert.equal(Blocks.inlineLimit('video', 'videoUrl'), Model.LIMITS.blocks.video.url);
  assert.equal(Blocks.inlineLimit('mcq', 'question'), Model.LIMITS.blocks.mcq.question);
});
