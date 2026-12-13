/* Script errors on Studio pages go to the Studio, so problems can be found and fixed.
   Only a signed-in author's browser sends them. A report holds a short message, the script with its line and
   column, the first lines of the stack in the Studio's own scripts, the page's route name, the interface
   language and the app version: never course content, names, addresses or links with their tokens.
   One error is sent once per page, and a page sends at most ten reports.
   Loaded first in academy/base.html, so it also sees errors in the scripts after it. */
(function (root) {
  'use strict';

  var MAX_REPORTS = 10;
  var MAX_FRAMES = 8;
  var MAX_MESSAGE = 300;
  var ENDPOINT = '/api/academy/error-reports';
  var script = document.currentScript;
  var route = (script && script.getAttribute('data-route')) || '';
  var version = (script && script.getAttribute('data-version')) || '';
  var seen = Object.create(null);
  var reports = 0;
  var queue = [];
  var sending = false;

  // A quoted name of a property or variable, such as (reading 'title'), says where it broke and stays.
  var CODE_NAME = /^[a-z_$][A-Za-z0-9_$]{0,39}$/;
  function quoted(all, single, double, back) {
    var value = single != null ? single : double != null ? double : back;
    return CODE_NAME.test(value) ? all : all.charAt(0) + '…' + all.charAt(0);
  }

  // The message on one line, cleaned of what someone typed or a course holds as far as possible: quoted values,
  // the input of JSON.parse, the values that known browser messages name without quotes, links, paths, addresses
  // and long identifiers. The Studio cleans the message again with the same rules (academy_error_reports.py).
  function clean(text) {
    return String(text == null ? '' : text)
      .replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028-\u202e\u2066-\u2069]+/g, ' ')
      .replace(/\b(unexpected (?:token|identifier)|unrecognized token)\s+(?:'[^']*'|"[^"]*"|`[^`]*`|[^\s,'"`]+)/gi, "$1 '…'")
      .replace(/(?:'[^']*'|"[^"]*"|`[^`]*`)(?:\.\.\.|…)?(?=\s+is not valid JSON)/gi, '"…"')
      .replace(/'([^']*)'|"([^"]*)"|`([^`]*)`/g, quoted)
      .replace(/(^|[:(]\s*)[^:()'"`]+?(?=\s+is not (?:a valid \w+|defined)\b)/gi, '$1…')
      .replace(/\b(can't find variable:|failed to construct\b[^:]*:|invalid url:)\s*[^.]*/gi, '$1 …')
      .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>)]+/gi, '[url]')
      .replace(/(^|[^\w.])\/\S*/g, '$1[path]')
      .replace(/[^\s@"'<>()]+@[^\s@"'<>()]+\.[a-z]{2,}/gi, '[email]')
      .replace(/\bxped-[A-Za-z0-9]{6,}/g, '[id]')
      .replace(/\b(?=[\w-]*\d)[\w-]{12,}\b/g, '[id]')
      .replace(/\b(?=[\w-]*[a-z])(?=[\w-]*[A-Z])[\w-]{16,}\b/g, '[id]')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, MAX_MESSAGE);
  }

  // The file name of one of the Studio's own scripts, or '' for anything else (an extension, another site).
  function ownFile(url) {
    var match = /^([a-z][a-z0-9+.-]*:\/\/[^/]+)?\/static\/js\/(?:[\w.-]+\/)*([\w.-]+\.js)(?:[?#].*)?$/i.exec(String(url || ''));
    if (!match || (match[1] && match[1] !== root.location.origin)) return '';
    return match[2];
  }

  // "name file.js:line:column" for each frame in the Studio's own scripts, in Chromium, Firefox and Safari formats.
  // `frames.seen` tells whether the stack had any frames at all, also of other scripts.
  function frames(stack) {
    var out = [];
    out.seen = false;
    String(stack || '').split('\n').forEach(function (line) {
      var match = /^\s*at (?:(.*?) \()?(.*?):(\d+):(\d+)\)?\s*$/.exec(line) || /^\s*(.*?)@(.*?):(\d+):(\d+)\s*$/.exec(line);
      if (!match) return;
      out.seen = true;
      if (out.length >= MAX_FRAMES) return;
      var file = ownFile(match[2]);
      if (!file) return;
      var name = String(match[1] || '').replace(/^async\s+|<anonymous>/g, '').replace(/[^\w$.]/g, '').replace(/^\.+|\.+$/g, '').slice(0, 60);
      out.push((name ? name + ' ' : '') + file + ':' + match[3] + ':' + match[4]);
    });
    return out;
  }

  // During startup a report belongs to the first user resolved by the sign-in observer.
  // After that, bind it to the account that was active when the error occurred.
  var client;
  function capture(auth) {
    if (!client) client = root.Xped.auth.createAuthClient(auth);
    return client.captureSession();
  }

  function reportingSession() {
    var bootstrap = root.Xped && root.Xped.bootstrap;
    if (!bootstrap) return undefined;
    var auth = bootstrap.getAuth();
    if (!bootstrap.getAuthState(auth).resolved) return undefined;
    return auth.currentUser && auth.currentUser.emailVerified ? capture(auth) : null;
  }

  function send() {
    if (sending || !queue.length) return;
    var bootstrap = root.Xped && root.Xped.bootstrap;
    if (!bootstrap) {
      // The Academy client loads later on this page; without it nobody is signed in.
      if (document.readyState === 'complete') queue = [];
      else root.addEventListener('load', send, { once: true });
      return;
    }
    var batch = queue.splice(0);
    var auth;
    try { auth = bootstrap.getAuth(); } catch (_) { return; }
    sending = true;
    bootstrap.authStateReady(auth).then(function (firstUser) {
      var user = auth.currentUser;
      if (!user || !user.emailVerified) return undefined;
      var session = capture(auth);
      var own = batch.filter(function (item) {
        return item.session ? item.session.isCurrent() : firstUser === user;
      });
      if (!own.length) return undefined;
      return user.getIdToken().then(function (token) {
        if (!session.isCurrent() || !user.emailVerified) return;
        own.forEach(function (item) {
          fetch(ENDPOINT, {
            method: 'POST', keepalive: true, credentials: 'omit',
            headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
            body: JSON.stringify(item.report),
          }).catch(function () { /* Reporting never gets in an author's way. */ });
        });
      });
    }).catch(function () { /* Drop this batch only. */ }).then(function () {
      sending = false;
      send();
    });
  }

  function report(message, file, line, column, stack) {
    try {
      var own = frames(stack);
      var source = ownFile(file);
      // Errors of other sites and of browser extensions are not ours to fix: a script of theirs, or a stack
      // without one line in ours (the Firebase SDK, a script an extension put in the page).
      if (!own.length && (file ? !source : own.seen)) return;
      if (!file && !own.length && /^script error\.?$/i.test(String(message || '').trim())) return;
      var text = clean(message);
      if (!text || reports >= MAX_REPORTS) return;
      var key = [text, source, line, column].join('|');
      if (seen[key]) return;
      var session = reportingSession();
      if (session === null) return;
      seen[key] = true;
      reports += 1;
      var payload = {
        message: text,
        file: source,
        line: Number(line) > 0 ? Math.floor(Number(line)) : 0,
        column: Number(column) > 0 ? Math.floor(Number(column)) : 0,
        stack: own,
        route: route,
        language: document.documentElement.lang === 'de' ? 'de' : 'nl',
        version: version,
      };
      queue.push({ session: session, report: payload });
      send();
    } catch (_) { /* Reporting never gets in an author's way. */ }
  }

  root.addEventListener('error', function (event) {
    if (!event || typeof event.message !== 'string') return;
    var error = event.error;
    report(event.message, event.filename, event.lineno, event.colno, error && error.stack);
  });
  root.addEventListener('unhandledrejection', function (event) {
    var reason = event && event.reason;
    var text = reason && typeof reason === 'object' && reason.message
      ? (reason.name ? reason.name + ': ' : '') + reason.message
      : String(reason);
    report('Unhandled rejection: ' + text, '', 0, 0, reason && reason.stack);
  });
})(window);
