/* Runs first on the participant's pages when the editor shows them in a frame. The page itself is
   the real one. Only its surroundings differ: nothing is sent, nothing is kept, and the course
   comes from the editor. */
(function () {
  'use strict';

  const host = window.parent !== window && window.parent.XpedPhoneHost;
  if (!host) {
    location.replace('/');
    return;
  }
  // The preview's Safari bar floats over the course. Keep a constant viewport while it moves and
  // leave the last control, a dialog and the live connection notice above even the expanded bar.
  if (host.safariInset) {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(`
      :root { --browser-inset: ${host.safariInset}px; scroll-padding-bottom: var(--browser-inset); }
      body { box-sizing: border-box; padding-bottom: var(--browser-inset); }
      .xl-status.ac-notice { bottom: var(--browser-inset); }
      dialog.el-dialog[open] { bottom: var(--browser-inset); max-height: calc(100dvh - var(--browser-inset) - 40px); }
      .xl-viewer[open] { height: calc(100% - var(--browser-inset)); }
    `);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  }
  const kept = new Map(Object.entries(host.storage()));
  // What the page keeps, such as the participant's consent or the session they joined, the editor hears of.
  const storage = {
    getItem: key => (kept.has(key) ? kept.get(key) : null),
    setItem: (key, value) => {
      kept.set(key, String(value));
      host.stored?.(key, String(value));
    },
    removeItem: key => {
      kept.delete(key);
      host.stored?.(key, null);
    },
  };
  Object.defineProperty(window, 'localStorage', { value: storage });
  window.fetch = (url, options) => host.respond(String(url), options);
  // Light or dark as the editor's switch says, as on a phone set to one of them, not as the author's computer is set.
  if (host.scheme) {
    const ask = window.matchMedia.bind(window);
    window.matchMedia = query => (/prefers-color-scheme/.test(query) ? host.scheme(query) : ask(query));
    // The parts of the page that choose by themselves follow the switch as well: the page's theme, and pictures with
    // a version for each, such as the logo. Their own query would follow the computer.
    const dark = host.scheme('(prefers-color-scheme: dark)');
    const theme = () => (dark.matches ? 'dark' : 'light');
    const follow = () => {
      if (document.documentElement.dataset.theme !== theme()) document.documentElement.dataset.theme = theme();
      document.querySelectorAll('picture source[media*="prefers-color-scheme"], picture source[data-scheme]').forEach(source => {
        if (!source.dataset.scheme) source.dataset.scheme = /dark/.test(source.media) ? 'dark' : 'light';
        source.media = source.dataset.scheme === theme() ? 'all' : 'not all';
      });
    };
    follow();
    document.addEventListener('DOMContentLoaded', follow);
    dark.addEventListener('change', follow);
    new MutationObserver(follow).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  }
  window.XpedPhonePreview = { assetUrl: host.assetUrl, setMediaSource: host.setMediaSource, open: host.open };
  // The editor's arrow keys turn the preview's pages, also while this page has the focus.
  window.addEventListener('keydown', event => host.keydown?.(event));
  // The page moves the focus within itself while the author works in it, but never takes it from the editor,
  // for example from the switch the author is choosing with the keyboard.
  const focus = HTMLElement.prototype.focus;
  HTMLElement.prototype.focus = function (options) {
    if (document.hasFocus()) focus.call(this, options);
  };
})();
