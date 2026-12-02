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

  var prevBtn = doc.getElementById('xpn-prev');
  var nextBtn = doc.getElementById('xpn-next');
  var resultsBtn = doc.getElementById('xpn-results');
  var spotlightBtn = doc.getElementById('xpn-spotlight');
  var groupBtn = doc.getElementById('xpn-group');
  var anotherBtn = doc.getElementById('xpn-another');
  var qrBtn = doc.getElementById('xpn-qr');
  prevBtn.addEventListener('click', function () { send('prev'); });
  nextBtn.addEventListener('click', function () { send('next'); });
  resultsBtn.addEventListener('click', function () { send('toggleResults'); });
  spotlightBtn.addEventListener('click', function () { if (spotlightBtn.getAttribute('aria-pressed') !== 'true') send('pickParticipant'); });
  anotherBtn.addEventListener('click', function () { send('pickParticipant'); });
  groupBtn.addEventListener('click', function () { send('showGroup'); });
  qrBtn.addEventListener('click', function () { send('showQR'); });

  // The remote shows what the stage shows, and offers only what the current slide allows.
  function showControls(msg) {
    var ended = !!msg.ended;
    var index = Number(msg.slideIndex) || 0;
    var total = Number(msg.totalSlides) || 0;
    prevBtn.disabled = ended || index <= 0;
    nextBtn.disabled = ended || index >= total;
    resultsBtn.disabled = ended || !msg.canToggleResults;
    resultsBtn.setAttribute('aria-pressed', String(!!msg.resultsVisible));
    resultsBtn.textContent = msg.resultsVisible ? uiText('presenter.hideResults') : uiText('presenter.showResults');
    // These belong to the balance and only appear on its slide.
    groupBtn.hidden = spotlightBtn.hidden = ended || !msg.hasBalance;
    anotherBtn.hidden = groupBtn.hidden || !msg.spotlightActive;
    spotlightBtn.disabled = !msg.canSpotlight;
    groupBtn.setAttribute('aria-pressed', String(!!msg.resultsVisible && !msg.spotlightActive));
    spotlightBtn.setAttribute('aria-pressed', String(!!msg.spotlightActive));
    qrBtn.disabled = ended;
  }

  if (channel) {
    channel.addEventListener('message', function (event) {
      var msg = event.data || {};
      if (msg.type !== 'state') return;
      titleEl.textContent = msg.title || '';
      notesEl.textContent = msg.notes || uiText('presenter.noNotesForSlide');
      nextEl.textContent = msg.nextTitle || '';
      countsEl.textContent = uiText('presenter.participantsShort', { count: msg.participantCount || 0 });
      showControls(msg);
    });
    channel.postMessage({ type: 'hello' });
  }
})();
