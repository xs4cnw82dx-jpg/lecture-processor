'use strict';

// The bars and rows both course reports draw: what a bar shows, how a rating reads, and what a row holds.
const assert = require('node:assert/strict');
const test = require('node:test');

// Just enough of an element for the report helpers: text, attributes, children, clicks and focus.
function fakeNode(tag) {
  const attributes = {};
  const listeners = [];
  return {
    tagName: tag.toUpperCase(), className: '', dataset: {}, children: [], attributes, hidden: false, id: '',
    get textContent() { return this.children.map(child => typeof child === 'string' ? child : child.textContent).join(''); },
    set textContent(value) { this.children = value === '' ? [] : [String(value)]; },
    setAttribute(name, value) { attributes[name] = String(value); },
    append(...nodes) { this.children.push(...nodes); },
    appendChild(node) { this.children.push(node); return node; },
    addEventListener(type, listener) { if (type === 'click') listeners.push(listener); },
    click() { listeners.forEach(listener => listener()); },
    focus() { globalThis.document.activeElement = this; },
    querySelector(name) {
      for (const child of this.children) {
        if (typeof child === 'string') continue;
        if (child.tagName === name.toUpperCase()) return child;
        const inner = child.querySelector(name);
        if (inner) return inner;
      }
      return null;
    },
  };
}
globalThis.document = { createElement: fakeNode, activeElement: null };
const elements = (node, tag) => node.children.filter(child => child.tagName === tag);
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

test('a figure shows its label and value; a good share and a label the page wrote itself are marked', () => {
  const plain = Charts.figure('Completed', '75%', { good: true });
  assert.equal(plain.className, 'el-split-figure is-good');
  const [term, amount] = plain.children;
  assert.deepEqual([term.tagName, term.textContent, term.attributes.translate], ['DT', 'Completed', undefined]);
  assert.deepEqual([amount.tagName, amount.className, amount.textContent, amount.attributes['aria-describedby']], ['DD', '', '75%', undefined]);
  assert.equal(plain.children.length, 2);
  const own = Charts.figure('Niet voltooid', '25%', { own: true });
  assert.equal(own.className, 'el-split-figure');
  assert.equal(own.children[0].attributes.translate, 'no');
  assert.equal(Charts.figure('Testers', '12').className, 'el-split-figure');
});

test('a figure with a definition keeps it closed behind an info button that opens and closes it', () => {
  const classes = { valueClass: 'academy-metric-value', definitionClass: 'academy-metric-definition', infoClass: 'academy-metric-info' };
  const first = Charts.figure('Deelnemers', '40', { definition: 'Gedeelde sessies binnen je filters.', about: 'Uitleg bij Deelnemers', ...classes });
  const second = Charts.figure('Voltooid', '55%', { definition: 'Sessies die het einde bereikten.', about: 'Uitleg bij Voltooid', ...classes });
  assert.equal(first.className, 'el-split-figure has-definition');
  const [term, amount, definition] = first.children;
  const info = term.querySelector('button');
  assert.equal(term.children[0], 'Deelnemers');
  assert.deepEqual([info.textContent, info.attributes['aria-label'], info.attributes['aria-expanded']], ['i', 'Uitleg bij Deelnemers', 'false']);
  assert.deepEqual([definition.tagName, definition.textContent, definition.hidden], ['DD', 'Gedeelde sessies binnen je filters.', true]);
  assert.equal(info.attributes['aria-controls'], definition.id);
  assert.equal(amount.attributes['aria-describedby'], definition.id);
  assert.deepEqual([amount.className, definition.className, info.className], ['academy-metric-value', 'academy-metric-definition', 'academy-metric-info']);
  assert.match(definition.id, /^academy-metric-definition-\d+$/);
  assert.notEqual(second.children[2].id, definition.id);
  info.click();
  assert.deepEqual([definition.hidden, info.attributes['aria-expanded']], [false, 'true']);
  info.click();
  assert.deepEqual([definition.hidden, info.attributes['aria-expanded']], [true, 'false']);
  // Without its own name the button is named after the figure; without classes the explanation gets a neutral id.
  const plain = Charts.figure('Clarity', '4', { definition: 'Average score.' });
  assert.equal(plain.children[0].querySelector('button').attributes['aria-label'], 'Clarity');
  assert.deepEqual([plain.children[1].className, plain.children[2].className, plain.children[0].querySelector('button').className], ['', '', '']);
  assert.match(plain.children[2].id, /^el-figure-definition-\d+$/);
});

const excerptWords = {
  summary: (shown, total, partial) => shown + ' of ' + total + (partial ? '. Export for all.' : ''),
  more: count => 'Show ' + count,
  fewer: 'Show fewer',
};

test('written answers show the first eight, then all of them and fewer again, and the button keeps the focus', () => {
  const samples = Array.from({ length: 12 }, (_, index) => 'Answer ' + (index + 1));
  const box = Charts.excerpts(samples, 20, excerptWords);
  const meta = () => elements(box, 'P')[0].textContent;
  const quotes = () => elements(box, 'BLOCKQUOTE');
  assert.equal(meta(), '8 of 20. Export for all.');
  assert.deepEqual(quotes().map(quote => quote.textContent), samples.slice(0, 8));
  assert.ok(quotes().every(quote => quote.attributes.translate === 'no'));
  assert.equal(box.querySelector('button').textContent, 'Show 12');
  box.querySelector('button').click();
  assert.equal(meta(), '12 of 20. Export for all.');
  assert.equal(quotes().length, 12);
  assert.equal(box.querySelector('button').textContent, 'Show fewer');
  assert.equal(globalThis.document.activeElement, box.querySelector('button'));
  box.querySelector('button').click();
  assert.equal(quotes().length, 8);
  assert.equal(globalThis.document.activeElement, box.querySelector('button'));
});

test('a few written answers are all shown, without a button or a note about the rest', () => {
  const box = Charts.excerpts(['One', 'Two'], 2, excerptWords);
  assert.equal(elements(box, 'P')[0].textContent, '2 of 2');
  assert.equal(elements(box, 'BLOCKQUOTE').length, 2);
  assert.equal(box.querySelector('button'), null);
  assert.equal(Charts.excerpts(Array(8).fill('Same'), 8, excerptWords).querySelector('button'), null);
});
