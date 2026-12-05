'use strict';

// The bars and rows both course reports draw: what a bar shows, how a rating reads, and what a row holds.
const assert = require('node:assert/strict');
const test = require('node:test');

function fakeNode(tag) {
  const attributes = {};
  return {
    tagName: tag.toUpperCase(), className: '', textContent: '', dataset: {}, children: [], attributes,
    setAttribute(name, value) { attributes[name] = String(value); },
    append(...nodes) { this.children.push(...nodes); },
  };
}
globalThis.document = { createElement: fakeNode };
const Charts = require('../static/js/elearning-report-charts.js');

test('a bar stays between empty and full and treats anything unreadable as empty', () => {
  assert.equal(Charts.barValue(42, 100), 42);
  assert.equal(Charts.barValue(140, 100), 100);
  assert.equal(Charts.barValue(-5, 100), 0);
  assert.equal(Charts.barValue('37.5', 100), 37.5);
  assert.equal(Charts.barValue(undefined, 100), 0);
  assert.equal(Charts.barValue(Number.NaN, 8), 0);
  assert.equal(Charts.barValue(12, 8), 8);
});

test('a rating has at most one decimal in the page language, and a dash when there is none', () => {
  assert.equal(Charts.score(4.25, 'nl-NL'), '4,3');
  assert.equal(Charts.score(4, 'de-DE'), '4');
  assert.equal(Charts.score(3.5, 'en-GB'), '3.5');
  assert.equal(Charts.score(0, 'nl-NL'), '0');
  assert.equal(Charts.score(null, 'nl-NL'), '—');
  assert.equal(Charts.score(undefined, 'de-DE'), '—');
});

test('a row shows the label, the count and the share written by the page, above a hidden bar', () => {
  const row = Charts.row('Wandelen', 7, 140, true, value => value + ' procent');
  assert.equal(row.className, 'el-chart-row is-good');
  const [label, value, bar] = row.children;
  assert.deepEqual([label.className, label.textContent, label.attributes.translate], ['el-chart-label', 'Wandelen', 'no']);
  const [amount, space, share] = value.children;
  assert.deepEqual([amount.tagName, amount.textContent, space], ['STRONG', '7', ' ']);
  assert.deepEqual([share.className, share.dataset.percent, share.textContent], ['el-chart-share', '140', '140 procent']);
  assert.deepEqual([bar.tagName, bar.className, bar.max, bar.value, bar.attributes['aria-hidden']], ['PROGRESS', 'el-chart-bar is-good', 100, 100, 'true']);
  assert.equal(Charts.row('Slapen', 0, 0, false, String).className, 'el-chart-row');
  assert.equal(Charts.bar(3, '', 8).className, 'el-chart-bar');
  assert.deepEqual([Charts.note('n = 4').className, Charts.note('n = 4').textContent], ['el-chart-note', 'n = 4']);
});
