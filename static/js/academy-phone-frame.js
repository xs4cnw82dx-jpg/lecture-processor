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
  const storage = {
    getItem: key => (kept.has(key) ? kept.get(key) : null),
    setItem: (key, value) => { kept.set(key, String(value)); },
    removeItem: key => { kept.delete(key); },
  };
  Object.defineProperty(window, 'localStorage', { value: storage });
  window.fetch = (url, options) => host.respond(String(url), options);
  window.XpedPhonePreview = { assetUrl: host.assetUrl, setMediaSource: host.setMediaSource, open: host.open };
})();
