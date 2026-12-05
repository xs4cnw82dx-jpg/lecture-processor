'use strict';

// The small helpers every Academy page gets from academy-locale.js: making elements and folding search text.
const assert = require('node:assert/strict');
const test = require('node:test');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const path = require('node:path');

function academyPage(lang = 'nl') {
  const document = {
    documentElement: { lang, dataset: {} },
    addEventListener() {},
    createElement: tag => ({ tagName: tag.toUpperCase(), className: '', textContent: '' }),
  };
  const context = { document };
  context.window = context;
  vm.runInNewContext(readFileSync(path.join(__dirname, '../static/js/academy-locale.js'), 'utf8'), context);
  return context.Xped;
}

test('an element gets its class and text only when they are given', () => {
  const { el } = academyPage().dom;
  assert.deepEqual(el('section'), { tagName: 'SECTION', className: '', textContent: '' });
  assert.deepEqual(el('p', 'el-chart-note', 'Nog geen antwoorden'), { tagName: 'P', className: 'el-chart-note', textContent: 'Nog geen antwoorden' });
  assert.deepEqual(el('h2', '', 'Groepen'), { tagName: 'H2', className: '', textContent: 'Groepen' });
  assert.equal(el('span', null, undefined).textContent, '');
  assert.equal(el('span', undefined, null).textContent, '');
});

test('numbers and other values become text, including zero', () => {
  const { el } = academyPage().dom;
  assert.equal(el('strong', '', 0).textContent, '0');
  assert.equal(el('strong', '', 12).textContent, '12');
  assert.equal(el('span', '', false).textContent, 'false');
  assert.equal(el('span', '', '').textContent, '');
});

test('search ignores case, accents and surrounding spaces in both languages', () => {
  const nl = academyPage('nl').i18n;
  assert.equal(nl.searchKey('  Résumé  '), 'resume');
  assert.equal(nl.searchKey('Overzicht'), 'overzicht');
  assert.ok(nl.searchKey('Ideeën en vragen').includes(nl.searchKey('ideeen')));
  assert.equal(nl.searchKey(null), '');
  assert.equal(nl.searchKey(undefined), '');
  const de = academyPage('de').i18n;
  assert.equal(de.searchKey('Übersicht'), 'ubersicht');
  assert.ok(de.searchKey('Ergebnisse für Gruppen').includes(de.searchKey('FUR')));
});
