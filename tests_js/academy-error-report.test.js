'use strict';

// What a Studio page sends when one of its scripts fails: only for signed-in authors, once per error, at most ten.
const assert = require('node:assert/strict');
const test = require('node:test');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const path = require('node:path');

const source = readFileSync(path.join(__dirname, '../static/js/academy-error-report.js'), 'utf8');
const OWN = 'https://xped.academy/static/js/';

function studioPage({ signedIn = true, verified = true, lang = 'de', client = true, readyState = 'complete' } = {}) {
  const listeners = {};
  const sent = [];
  const user = signedIn ? { emailVerified: verified, getIdToken: async () => 'token-1' } : null;
  const window = {
    location: { origin: 'https://xped.academy' },
    addEventListener(type, listener) { (listeners[type] = listeners[type] || []).push(listener); },
  };
  const bootstrap = { getAuth: () => ({}), authStateReady: async () => user };
  if (client) window.Xped = { bootstrap };
  const attributes = { 'data-route': 'academy.builder', 'data-version': '0123456789ab' };
  const document = { currentScript: { getAttribute: name => attributes[name] }, documentElement: { lang }, readyState };
  const fetch = async (url, options) => { sent.push({ url, options, body: JSON.parse(options.body) }); return { ok: true }; };
  vm.runInNewContext(source, { window, document, fetch });
  return {
    sent,
    fire(type, event) { (listeners[type] || []).slice().forEach(listener => listener(event)); },
    loadClient() { window.Xped = { bootstrap }; document.readyState = 'complete'; this.fire('load', {}); },
    settle: () => new Promise(resolve => setTimeout(resolve, 5)),
  };
}

function scriptError(message, overrides = {}) {
  return {
    message, filename: OWN + 'elearning-builder.min.js?v=abc', lineno: 1, colno: 4821,
    error: { stack: 'TypeError: ' + message + '\n'
      + '    at renderOutline (' + OWN + 'elearning-builder.min.js?v=abc:1:4821)\n'
      + '    at HTMLButtonElement.<anonymous> (' + OWN + 'academy-shell.min.js?v=1:2:30)\n'
      + '    at https://www.gstatic.com/firebasejs/12.10.0/firebase-auth-compat.js:1:99\n'
      + '    at async Promise.all (index 0)' },
    ...overrides,
  };
}

test('an error in a Studio script is sent once, with only the message, place, stack, route, language and version', async () => {
  const page = studioPage();
  page.fire('error', scriptError('Uncaught TypeError: outline is undefined'));
  page.fire('error', scriptError('Uncaught TypeError: outline is undefined'));
  await page.settle();
  assert.equal(page.sent.length, 1);
  const [report] = page.sent;
  assert.equal(report.url, '/api/academy/error-reports');
  assert.equal(report.options.method, 'POST');
  assert.equal(report.options.headers.Authorization, 'Bearer token-1');
  assert.deepEqual(report.body, {
    message: 'Uncaught TypeError: outline is undefined',
    file: 'elearning-builder.min.js', line: 1, column: 4821,
    stack: ['renderOutline elearning-builder.min.js:1:4821', 'HTMLButtonElement academy-shell.min.js:2:30'],
    route: 'academy.builder', language: 'de', version: '0123456789ab',
  });
});

test('links, paths, addresses, typed values and identifiers are taken out of the message', async () => {
  const page = studioPage();
  page.fire('error', scriptError('Failed at https://xped.academy/vertalen/geheim-token-42?lang=de for jan@example.test '
    + 'in /start/abcDEF123456 with "Mijn eigen antwoord" and exp_i7uN8jMz08\nnext line'));
  await page.settle();
  assert.equal(page.sent[0].body.message, 'Failed at [url] for [email] in [path] with "…" and [id] next line');
});

const CLEANED = [
  // A course title in quotes and a capitalised name go, in every kind of quotes.
  ["Cannot open 'Pijn begrijpen' for 'Jan'", "Cannot open '…' for '…'"],
  ['Missing "Waarom voelen mensen pijn?" and `Mijn plan`', 'Missing "…" and `…`'],
  ["No step 'Stap2' or 'pijn begrijpen'", "No step '…' or '…'"],
  // The name of a property or variable says where it broke and stays.
  ["TypeError: Cannot read properties of undefined (reading 'title')", "TypeError: Cannot read properties of undefined (reading 'title')"],
  ["Failed to execute 'querySelector' on '_root$Node'", "Failed to execute 'querySelector' on '_root$Node'"],
  // What JSON.parse was given, in the words of Chromium, older Chromium and Safari.
  [`SyntaxError: Unexpected token 'a', "abc def" is not valid JSON`, `SyntaxError: Unexpected token '…', "…" is not valid JSON`],
  [`SyntaxError: Unexpected token '<', "<!DOCTYPE "... is not valid JSON`, `SyntaxError: Unexpected token '…', "…" is not valid JSON`],
  ['SyntaxError: Unexpected token a in JSON at position 0', "SyntaxError: Unexpected token '…' in JSON at position 0"],
  ['SyntaxError: "jansen" is not valid JSON', 'SyntaxError: "…" is not valid JSON'],
  ['SyntaxError: JSON Parse error: Unexpected identifier "jansen"', "SyntaxError: JSON Parse error: Unexpected identifier '…'"],
];

test('quoted values, capitalised names and the input of JSON.parse are cut; names of properties stay', async () => {
  const page = studioPage();
  CLEANED.forEach(([message], line) => page.fire('error', scriptError(message, { lineno: line + 1 })));
  await page.settle();
  assert.deepEqual(page.sent.map(report => report.body.message), CLEANED.map(([, cleaned]) => cleaned));
});

test('a page sends at most ten reports', async () => {
  const page = studioPage();
  for (let n = 0; n < 14; n++) page.fire('error', scriptError('Uncaught Error: step ' + n, { lineno: n + 1 }));
  await page.settle();
  assert.equal(page.sent.length, 10);
  assert.deepEqual(page.sent.map(report => report.body.line), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
});

test('nothing is sent without a signed-in author with a verified address', async () => {
  for (const options of [{ signedIn: false }, { verified: false }]) {
    const page = studioPage(options);
    page.fire('error', scriptError('Uncaught Error: broken'));
    await page.settle();
    assert.deepEqual(page.sent, [], JSON.stringify(options));
  }
});

test('errors of other sites and of browser extensions are not sent', async () => {
  const page = studioPage();
  page.fire('error', { message: 'Script error.', filename: '', lineno: 0, colno: 0, error: null });
  page.fire('error', { message: 'Uncaught Error: ext', filename: 'chrome-extension://abc/content.js', lineno: 3, colno: 9,
    error: { stack: 'Error: ext\n    at chrome-extension://abc/content.js:3:9' } });
  page.fire('error', { message: 'Uncaught Error: sdk', filename: 'https://www.gstatic.com/firebasejs/12.10.0/firebase-app-compat.js', lineno: 1, colno: 2 });
  page.fire('error', { message: 'Uncaught Error: elsewhere', filename: 'https://elsewhere.example/static/js/a.js', lineno: 1, colno: 2 });
  await page.settle();
  assert.deepEqual(page.sent, []);
});

test('an unhandled rejection is sent with its stack in Safari and Firefox form', async () => {
  const page = studioPage();
  const reason = { name: 'TypeError', message: 'Load failed', stack: 'save@' + OWN + 'academy-library.min.js:1:200\n@' + OWN + 'academy-library.min.js:1:90\nglobal code@https://other.example/x.js:1:1' };
  page.fire('unhandledrejection', { reason });
  page.fire('unhandledrejection', { reason: 'plain words' });
  await page.settle();
  assert.deepEqual(page.sent.map(report => [report.body.message, report.body.file, report.body.stack]), [
    ['Unhandled rejection: TypeError: Load failed', '', ['save academy-library.min.js:1:200', 'academy-library.min.js:1:90']],
    ['Unhandled rejection: plain words', '', []],
  ]);
});

test('an error before the Academy client has loaded is sent once it has', async () => {
  const page = studioPage({ client: false, readyState: 'interactive' });
  page.fire('error', scriptError('Uncaught Error: early'));
  await page.settle();
  assert.deepEqual(page.sent, []);
  page.loadClient();
  await page.settle();
  assert.deepEqual(page.sent.map(report => report.body.message), ['Uncaught Error: early']);
});
