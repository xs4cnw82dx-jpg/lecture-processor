const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const window = {};
vm.runInNewContext(fs.readFileSync('static/js/marked-lite.js', 'utf8'), { window });
test('markdown tables preserve inline formatting and safe cell contents', () => {
  const html = window.marked.parse('Intro\n\n| Topic | Meaning |\n| --- | --- |\n| **Recall** | <script>alert(1)</script> |\n| A \\| B | `a|b` |\n\nAfter');
  assert.match(html, /<th scope="col">Topic<\/th>/);
  assert.match(html, /<td><strong>Recall<\/strong><\/td>/);
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /<td>A \| B<\/td><td><code>a\|b<\/code><\/td>/);
  assert.match(html, /<p>After<\/p>/);
});
test('paragraph followed immediately by table and mismatched separators terminate', () => {
  assert.match(window.marked.parse('Intro\nName | Value\n--- | ---\nOne | Two'), /<p>Intro<\/p>\n<table>/);
  assert.doesNotMatch(window.marked.parse('A | B\n---\nC | D'), /<table>/);
});

// Parsing runs inside the vm with a time limit, so an endless loop fails instead of blocking the suite.
const sandbox = vm.createContext({ window: {} });
vm.runInContext(fs.readFileSync('static/js/marked-lite.js', 'utf8'), sandbox);
function parseWithin(markdown) {
  sandbox.markdown = markdown;
  return vm.runInContext('window.marked.parse(markdown)', sandbox, { timeout: 2000 });
}
test('a line with only a marker and a trailing space renders as an empty item or heading', () => {
  for (const marker of ['- ', '* ', '+ ', '  - ']) assert.equal(parseWithin(marker), '<ul><li></li></ul>', marker);
  for (const marker of ['1. ', '2) ']) assert.equal(parseWithin(marker), '<ol><li></li></ol>', marker);
  assert.equal(parseWithin('# '), '<h1></h1>');
  assert.equal(parseWithin('### '), '<h3></h3>');
});
test('an empty marker line keeps the content around it', () => {
  assert.equal(parseWithin('- one\n- \n- three'), '<ul><li>one</li><li></li><li>three</li></ul>');
  assert.equal(parseWithin('Intro\n# \nText'), '<p>Intro</p>\n<h1></h1>\n<p>Text</p>');
});
test('unicode line separators inside a list item or heading do not hang the parser', () => {
  assert.equal(parseWithin('- one\u2028two'), '<ul><li>one\u2028two</li></ul>');
  assert.equal(parseWithin('1. one\u2029two'), '<ol><li>one\u2029two</li></ol>');
  assert.equal(parseWithin('# one\u2028two'), '<h1>one\u2028two</h1>');
});
