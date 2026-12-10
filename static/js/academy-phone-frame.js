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
  // Light or dark as the editor's switch says, as on a phone set to one of them.
  if (host.scheme) {
    const ask = window.matchMedia.bind(window);
    window.matchMedia = query => (/prefers-color-scheme/.test(query) ? host.scheme(query) : ask(query));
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
