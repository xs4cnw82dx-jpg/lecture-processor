'use strict';

// What a Studio page sends when one of its scripts fails: only for signed-in authors, once per error, at most ten.
const assert = require('node:assert/strict');
const test = require('node:test');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const path = require('node:path');

const source = readFileSync(path.join(__dirname, '../static/js/academy-error-report.js'), 'utf8');
const authSource = readFileSync(path.join(__dirname, '../static/js/auth-utils.js'), 'utf8');
const OWN = 'https://xped.academy/static/js/';

function studioPage({ signedIn = true, verified = true, lang = 'de', client = true, readyState = 'complete' } = {}) {
  const listeners = {};
  const sent = [];
  const user = signedIn ? { emailVerified: verified, getIdToken: async () => 'token-1' } : null;
  const window = {
    location: { origin: 'https://xped.academy' },
    addEventListener(type, listener) { (listeners[type] = listeners[type] || []).push(listener); },
  };
  const observers = [];
  const auth = {
    currentUser: user,
    onAuthStateChanged(fn) { observers.push(fn); },
    notify(value) { observers.forEach(fn => fn(value)); },
  };
  const bootstrap = {
    getAuth: () => auth,
    authStateReady: async () => user,
    getAuthState: () => ({ resolved: true, user: auth.currentUser }),
  };
  function loadRuntime() {
    window.Xped = { bootstrap };
    vm.runInNewContext(authSource, { window, XPED_ACADEMY_BUILD: true });
  }
  if (client) loadRuntime();
  const attributes = { 'data-route': 'academy.builder', 'data-version': '0123456789ab' };
  const document = { currentScript: { getAttribute: name => attributes[name] }, documentElement: { lang }, readyState };
  const fetch = async (url, options) => { sent.push({ url, options, body: JSON.parse(options.body) }); return { ok: true }; };
  vm.runInNewContext(source, { window, document, fetch });
  return {
    sent, auth,
    fire(type, event) { (listeners[type] || []).slice().forEach(listener => listener(event)); },
    loadClient() { loadRuntime(); document.readyState = 'complete'; this.fire('load', {}); },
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

// The same cases as the Studio's own check (tests/test_academy_error_reports.py).
const CLEANED = JSON.parse(readFileSync(path.join(__dirname, '../tests/fixtures/error_report_messages.json'), 'utf8'));

test('quoted values, names, tokens, paths and the input of JSON.parse are cut; names of properties stay', async () => {
  for (const { case: name, message, cleaned } of CLEANED) {
    const page = studioPage();
    page.fire('error', scriptError(message));
    await page.settle();
    assert.equal(page.sent[0].body.message, cleaned, name);
  }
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

test('a rejection whose stack has lines only in other scripts is not sent', async () => {
  const page = studioPage();
  page.fire('unhandledrejection', { reason: { name: 'FirebaseError', message: 'Quota exceeded.',
    stack: 'FirebaseError: Quota exceeded.\n    at https://www.gstatic.com/firebasejs/12.10.0/firebase-auth-compat.js:1:4021\n    at async Promise.all (index 0)' } });
  page.fire('unhandledrejection', { reason: { name: 'Error', message: 'injected', stack: 'run@https://injected.example/content.js:3:9' } });
  page.fire('unhandledrejection', { reason: { name: 'TypeError', message: 'Failed to fetch', stack: 'TypeError: Failed to fetch' } });
  await page.settle();
  assert.deepEqual(page.sent.map(report => report.body.message), ['Unhandled rejection: TypeError: Failed to fetch']);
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

test('reports follow the current author through sign-out and a different sign-in', async () => {
  const page = studioPage();
  page.fire('error', scriptError('first'));
  await page.settle();
  page.auth.currentUser = null;
  page.fire('error', scriptError('signed out'));
  await page.settle();
  page.auth.currentUser = { emailVerified: true, getIdToken: async () => 'token-2' };
  page.fire('error', scriptError('second'));
  await page.settle();
  assert.deepEqual(page.sent.map(r => [r.body.message, r.options.headers.Authorization]),
    [['first', 'Bearer token-1'], ['second', 'Bearer token-2']]);
});

test('switching author while fetching a token discards the old batch and queued reports', async () => {
  const page = studioPage();
  let resolve;
  page.auth.currentUser.getIdToken = () => new Promise(done => { resolve = done; });
  page.fire('error', scriptError('waiting'));
  await page.settle();
  page.fire('error', scriptError('queued'));
  page.auth.currentUser = { emailVerified: true, getIdToken: async () => 'token-2' };
  page.fire('error', scriptError('new author'));
  resolve('old-token');
  await page.settle();
  assert.deepEqual(page.sent.map(r => [r.body.message, r.options.headers.Authorization]),
    [['new author', 'Bearer token-2']]);
});

test('a rejected token from the previous author leaves the current author’s queue intact', async () => {
  const page = studioPage();
  let reject;
  page.auth.currentUser.getIdToken = () => new Promise((_, fail) => { reject = fail; });
  page.fire('error', scriptError('first'));
  await page.settle();
  page.auth.currentUser = { emailVerified: true, getIdToken: async () => 'token-2' };
  page.fire('error', scriptError('second'));
  reject(new Error('signed out'));
  await page.settle();
  assert.deepEqual(page.sent.map(r => [r.body.message, r.options.headers.Authorization]),
    [['second', 'Bearer token-2']]);
});

test('signing back in with the same account discards in-flight and queued errors from the old session', async () => {
  const page = studioPage();
  const user = page.auth.currentUser;
  let resolve;
  user.getIdToken = () => new Promise(done => { resolve = done; });
  page.fire('error', scriptError('waiting'));
  await page.settle();
  page.fire('error', scriptError('queued'));
  // A queued sign-out callback can arrive after currentUser is already the original object again.
  page.auth.notify(null);
  page.auth.notify(user);
  user.getIdToken = async () => 'new-token';
  page.fire('error', scriptError('current'));
  resolve('old-token');
  await page.settle();
  assert.deepEqual(page.sent.map(r => [r.body.message, r.options.headers.Authorization]),
    [['current', 'Bearer new-token']]);
});
