(function () {
  'use strict';

  var doc = document;
  var expeditionId = doc.body.dataset.expeditionId || '';
  var i18n = window.Xped && window.Xped.i18n ? window.Xped.i18n : { t: function (k) { return k; } };
  var uiText = i18n.t;

  var titleEl = doc.getElementById('xpn-slide-title');
  var notesEl = doc.getElementById('xpn-notes');
  var nextEl = doc.getElementById('xpn-next-title');
  var countsEl = doc.getElementById('xpn-counts');
  var timerEl = doc.getElementById('xpn-timer');
  var timerResetBtn = doc.getElementById('xpn-timer-reset');

  var startedAt = Date.now();
  function updateTimer() {
    var secs = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
    var m = String(Math.floor(secs / 60)).padStart(2, '0');
    var s = String(secs % 60).padStart(2, '0');
    timerEl.textContent = m + ':' + s;
  }
  setInterval(updateTimer, 1000);
  timerResetBtn.addEventListener('click', function () { startedAt = Date.now(); updateTimer(); });

  var channel = typeof BroadcastChannel === 'function'
    ? new BroadcastChannel('xped-presenter-' + expeditionId)
    : null;

  function send(action) {
    if (channel) channel.postMessage({ type: 'cmd', action: action });
  }

  doc.getElementById('xpn-prev').addEventListener('click', function () { send('prev'); });
  doc.getElementById('xpn-next').addEventListener('click', function () { send('next'); });
  doc.getElementById('xpn-results').addEventListener('click', function () { send('toggleResults'); });
  doc.getElementById('xpn-spotlight').addEventListener('click', function () { send('toggleSpotlight'); });
  doc.getElementById('xpn-qr').addEventListener('click', function () { send('showQR'); });

  if (channel) {
    channel.addEventListener('message', function (event) {
      var msg = event.data || {};
      if (msg.type !== 'state') return;
      titleEl.textContent = msg.title || '';
      notesEl.textContent = msg.notes || uiText('presenter.noNotesForSlide');
      nextEl.textContent = msg.nextTitle || '';
      countsEl.textContent = uiText('presenter.participantsShort', { count: msg.participantCount || 0 });
    });
    channel.postMessage({ type: 'hello' });
  }
})();
