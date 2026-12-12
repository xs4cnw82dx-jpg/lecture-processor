/* The participants' live pages are light or dark as the phone is set, as the self-paced player is. In the editor's
   phone preview they follow its switch: academy-phone-frame.js runs before this deferred script. */
(function () {
  'use strict';

  var dark = window.matchMedia('(prefers-color-scheme: dark)');
  function follow() { document.body.dataset.learnerAppearance = dark.matches ? 'dark' : 'light'; }
  follow();
  dark.addEventListener('change', follow);
})();
