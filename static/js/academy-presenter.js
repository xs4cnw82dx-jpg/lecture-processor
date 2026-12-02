(function () {
  'use strict';

  var doc = document;
  var i18n = window.Xped && window.Xped.i18n ? window.Xped.i18n : { language: 'nl', t: function (k) { return k; } };
  var uiText = i18n.t;
  var Model = window.XpedElearningModel;
  var Icons = window.XpedElearningIcons;
  var expeditionId = doc.body.dataset.expeditionId || '';

  var loadingEl = doc.getElementById('xp-presenter-loading');
  var signinEl = doc.getElementById('xp-presenter-signin');
  var shellEl = doc.getElementById('xp-stage-shell');
  var stageEl = doc.getElementById('xp-stage');
  var stationPillEl = doc.getElementById('xp-station-pill');
  var joinPillEl = doc.getElementById('xp-live-join-pill');
  var joinCodeMiniEl = doc.getElementById('xp-join-code-mini');
  var participantPillEl = doc.getElementById('xp-participant-pill');
  var slideCounterEl = doc.getElementById('xp-slide-counter');

  var btnPrev = doc.getElementById('xp-btn-prev');
  var btnNext = doc.getElementById('xp-btn-next');
  var btnResults = doc.getElementById('xp-btn-results');
  var btnReveal = doc.getElementById('xp-btn-reveal');
  var btnSpotlight = doc.getElementById('xp-btn-spotlight');
  var btnGroup = doc.getElementById('xp-btn-group');
  var btnAnother = doc.getElementById('xp-btn-another');
  var balanceSwitch = doc.getElementById('xp-balance-switch');
  var btnLock = doc.getElementById('xp-btn-lock');
  var btnQr = doc.getElementById('xp-btn-qr');
  var btnNotes = doc.getElementById('xp-btn-notes');
  var btnFullscreen = doc.getElementById('xp-btn-fullscreen');
  var btnKeys = doc.getElementById('xp-btn-keys');
  var btnEnd = doc.getElementById('xp-btn-end');

  var notesDrawer = doc.getElementById('xp-notes-drawer');
  var notesBody = doc.getElementById('xp-notes-body');
  var openNotesWindowBtn = doc.getElementById('xp-open-notes-window');
  var closeNotesBtn = doc.getElementById('xp-close-notes');
  var qrDialog = doc.getElementById('xp-qr-dialog');
  var qrDialogBody = doc.getElementById('xp-qr-dialog-body');
  var endDialog = doc.getElementById('xp-end-dialog');
  var keysDialog = doc.getElementById('xp-keys-dialog');

  var state = {
    client: null,
    session: null,
    expedition: null,
    slides: [],
    participantCount: 0,
    participants: [],
    spotlightParticipantNum: null,
    answeredCount: 0,
    aggregates: {},
    spotlightAnswer: null,
    etag: '',
    pollTimer: null,
    polling: false,
    pollInFlight: false,
    pollFailures: 0,
    // Every request is numbered when sent; a reply older than the last one shown is ignored.
    requestSeq: 0,
    appliedSeq: 0,
    stageKey: '',
    slideNode: null,
    part: 0,
    // Changes waiting for the running request, and the last state the server confirmed.
    queued: null,
    busy: false,
    confirmed: null,
    slideDir: 'next',
  };

  var canvas = window.XpedSlideView.mount(stageEl);
  var slides = window.XpedSlideView.create({
    uiText: uiText,
    lang: function () { return i18n.language || courseLang(); },
    courseLang: courseLang,
    assetUrl: assetUrl,
    setMediaSource: setMediaSource,
    onHideReflection: function (id) { patchSession({ toggleHideReflection: id }); },
  });
  function courseLang() { return (state.expedition && state.expedition.defaultLanguage) || 'nl'; }

  var channel = typeof BroadcastChannel === 'function'
    ? new BroadcastChannel('xped-presenter-' + expeditionId)
    : null;

  function el(tag, className, text) {
    var node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function loc(val) { return slides.loc(val); }

  function formatCode(code) {
    var s = String(code || '');
    return s.length === 6 ? s.slice(0, 3) + ' ' + s.slice(3) : s;
  }

  // The gap after the last character is balanced in CSS, so the code sits in the middle of its box.
  function codeBox(className) {
    var code = String(state.session.code || '');
    var node = el('div', 'xped-code ' + className, formatCode(code));
    node.setAttribute('role', 'img');
    node.setAttribute('aria-label', uiText('presenter.codeSpoken', { code: code.split('').join(' ') }));
    return node;
  }

  function anonymousNotice() {
    var notice = el('p', 'xp-anonymous');
    notice.append(Icons.icon('lock', 20), doc.createTextNode(uiText('presenter.anonymousNotice')));
    return notice;
  }

  function setLabel(button, text) {
    button.querySelector('.xp-dock-label').textContent = text;
    if (button.dataset.key) button.title = text + ' (' + button.dataset.key + ')';
  }

  function joinUrl() {
    return location.origin + '/doe-mee/' + encodeURIComponent(state.session.code);
  }

  function currentSlide() {
    var idx = state.session ? Number(state.session.currentSlideIndex) || 0 : 0;
    return idx >= 1 && idx <= state.slides.length ? state.slides[idx - 1] : null;
  }

  function nextSlide() {
    var idx = state.session ? Number(state.session.currentSlideIndex) || 0 : 0;
    return idx < state.slides.length ? state.slides[idx] : null;
  }

  var blobCache = {};
  function assetUrl(assetId) {
    return '/api/elearning/expeditions/' + encodeURIComponent(expeditionId) + '/assets/' + encodeURIComponent(assetId);
  }

  function setMediaSource(node, url) {
    if (!url) return;
    if (!url.startsWith('/api/')) {
      node.src = url;
      return;
    }
    if (!state.client) return;
    if (!blobCache[url]) {
      // One download per picture, even when the stage re-renders while it is loading.
      blobCache[url] = state.client.authFetch(url).then(function (resp) {
        if (!resp.ok) throw new Error('unavailable');
        return resp.blob();
      }).then(function (blob) {
        return URL.createObjectURL(blob);
      }).catch(function () {
        delete blobCache[url];
        return '';
      });
    }
    blobCache[url].then(function (objUrl) { if (objUrl) node.src = objUrl; });
  }

  function broadcastNotes() {
    if (!channel || !state.session) return;
    var slide = currentSlide();
    var upcoming = nextSlide();
    channel.postMessage({
      type: 'state',
      slideIndex: state.session.currentSlideIndex,
      totalSlides: state.slides.length,
      title: slide ? (loc(slide.title) || uiText('presenter.slideFallback', { n: slide.slideIndex })) : (state.expedition.title || uiText('presenter.lobbyTitle')),
      notes: slide ? (slide.presenterNotes || '') : uiText('presenter.lobbyNotes'),
      nextTitle: upcoming ? (loc(upcoming.title) || uiText('presenter.slideFallback', { n: upcoming.slideIndex })) : uiText('presenter.lastSlide'),
      participantCount: state.participantCount,
      answeredCount: state.answeredCount,
      resultsVisible: !!state.session.resultsVisible,
      spotlightActive: !!state.session.spotlightSessionId,
      canToggleResults: !btnResults.hidden,
      hasBalance: !balanceSwitch.hidden,
      canSpotlight: !balanceSwitch.hidden && !btnSpotlight.disabled,
      ended: state.session.status === 'ended',
    });
  }

  if (channel) {
    channel.addEventListener('message', function (event) {
      var msg = event.data || {};
      if (msg.type === 'hello') broadcastNotes();
      if (msg.type === 'cmd') {
        if (msg.action === 'prev') navigateSlide(-1);
        if (msg.action === 'next') navigateSlide(1);
        // The remote follows the same rules as the buttons on this screen.
        if (msg.action === 'toggleResults' && !btnResults.hidden) patchSession({ resultsVisible: !state.session.resultsVisible });
        if (msg.action === 'pickParticipant' && !balanceSwitch.hidden && !btnSpotlight.disabled) pickParticipant();
        if (msg.action === 'showGroup' && !balanceSwitch.hidden) showGroup();
        if (msg.action === 'showQR') openQrModal();
      }
    });
  }

  // What the server will make of a change, so this screen can show it at once.
  function predict(session, patch) {
    var next = Object.assign({}, session);
    if ('status' in patch) next.status = patch.status;
    if ('currentSlideIndex' in patch && patch.currentSlideIndex !== next.currentSlideIndex) {
      next.currentSlideIndex = patch.currentSlideIndex;
      next.resultsVisible = next.votingLocked = next.revealCorrect = false;
      next.spotlightSessionId = '';
      if (!('status' in patch)) next.status = patch.currentSlideIndex ? 'active' : 'lobby';
    }
    ['resultsVisible', 'votingLocked', 'revealCorrect'].forEach(function (flag) {
      if (flag in patch) next[flag] = !!patch[flag];
    });
    if (patch.spotlightSessionId === '') next.spotlightSessionId = '';
    return next;
  }

  async function patchSession(patch) {
    if (!state.session) return;
    if (!state.busy) state.confirmed = { session: state.session, aggregates: state.aggregates };
    var before = state.session;
    state.session = predict(state.session, patch);
    if (state.session.currentSlideIndex !== before.currentSlideIndex) {
      state.aggregates = {};
      state.answeredCount = 0;
      state.spotlightAnswer = null;
    }
    renderAll();
    broadcastNotes();
    if (state.busy) {
      // A hidden card toggles, so that change is never merged with another one.
      if ('toggleHideReflection' in patch) return;
      state.queued = Object.assign(state.queued || {}, patch);
      return;
    }
    state.busy = true;
    var next = patch;
    while (next) {
      state.queued = null;
      await sendPatch(next);
      next = state.queued;
    }
    state.busy = false;
  }

  async function sendPatch(patch) {
    var seq = ++state.requestSeq;
    try {
      var resp = await state.client.authFetch('/api/elearning/live-sessions/' + encodeURIComponent(state.session.code), {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      var data = {};
      try { data = await resp.json(); } catch (_) { data = {}; }
      if (!resp.ok) throw new Error(data.error ? uiText(data.error) : uiText('presenter.updateFailed'));
      state.etag = resp.headers.get('ETag') || state.etag;
      state.confirmed = { session: data.session, aggregates: data.aggregates || {} };
      // A newer click is already on screen; its own answer follows.
      if (!state.queued) applyPresenterState(data, seq);
    } catch (err) {
      state.queued = null;
      state.session = state.confirmed.session;
      state.aggregates = state.confirmed.aggregates;
      renderAll();
      broadcastNotes();
      if (window.Xped && window.Xped.ux) {
        window.Xped.ux.toast(err.message, { type: 'error', action: { label: uiText('presenter.retry'), onClick: function () { patchSession(patch); } } });
      }
    }
  }

  function applyPresenterState(data, seq) {
    if (seq < state.appliedSeq) return;
    state.appliedSeq = seq;
    state.session = data.session;
    state.participantCount = Number(data.participantCount) || 0;
    state.participants = Array.isArray(data.participants) ? data.participants : [];
    state.spotlightParticipantNum = data.spotlightParticipantNum || null;
    state.answeredCount = Number(data.answeredCount) || 0;
    state.aggregates = data.aggregates || {};
    state.spotlightAnswer = data.spotlightAnswer || null;
    if (state.expedition && typeof data.storesAnswers === 'boolean') state.expedition.storesAnswers = data.storesAnswers;
    renderAll();
    broadcastNotes();
  }

  async function pollState() {
    if (!state.session || state.busy || state.pollInFlight) return true;
    var seq = ++state.requestSeq;
    state.pollInFlight = true;
    try {
      var headers = {};
      if (state.etag) headers['If-None-Match'] = state.etag;
      var resp = await state.client.authFetch(
        '/api/elearning/live-sessions/' + encodeURIComponent(state.session.code) + '/presenter-state',
        { headers: headers, cache: 'no-store' },
      );
      if (resp.status === 304) return true;
      if (!resp.ok) return resp.status < 500;
      var nextEtag = resp.headers.get('ETag') || '';
      var data = await resp.json();
      // A click made meanwhile is newer than this answer.
      if (state.busy || seq < state.appliedSeq) return true;
      state.etag = nextEtag;
      applyPresenterState(data, seq);
      return true;
    } catch (_) {
      return false; /* transient network blip on hall Wi-Fi */
    } finally {
      state.pollInFlight = false;
    }
  }

  function stopPolling() {
    state.polling = false;
    clearTimeout(state.pollTimer);
  }

  function scheduleNextPoll() {
    clearTimeout(state.pollTimer);
    if (!state.polling) return;
    if (state.session && state.session.status === 'ended') {
      stopPolling();
      return;
    }
    // Background tabs and failing networks poll less often.
    var delay = doc.hidden ? 10000 : Math.min(15000, 1500 * Math.pow(2, state.pollFailures));
    state.pollTimer = setTimeout(async function () {
      var ok = await pollState();
      state.pollFailures = ok ? 0 : Math.min(state.pollFailures + 1, 4);
      scheduleNextPoll();
    }, delay);
  }

  function startPolling() {
    stopPolling();
    state.polling = true;
    state.pollFailures = 0;
    scheduleNextPoll();
  }

  doc.addEventListener('visibilitychange', function () {
    if (!doc.hidden && state.polling) {
      clearTimeout(state.pollTimer);
      pollState().then(scheduleNextPoll);
    }
  });

  function navigateSlide(delta) {
    if (!state.session) return;
    // A slide that needs two screens shows its second half before the next slide.
    if (state.slideNode && state.slideNode.partCount && state.session.status !== 'ended') {
      var part = state.slideNode.currentPart() + delta;
      if (part >= 0 && part < state.slideNode.partCount()) {
        state.slideNode.showPart(part);
        state.slideNode.updatePolls(pollView());
        return;
      }
    }
    var cur = Number(state.session.currentSlideIndex) || 0;
    var target = Math.max(0, Math.min(state.slides.length, cur + delta));
    if (target === cur) return;
    state.slideDir = delta < 0 ? 'prev' : 'next';
    patchSession({ currentSlideIndex: target });
  }

  function toggleSpotlight() {
    if (!state.session) return;
    if (state.session.spotlightSessionId) {
      patchSession({ spotlightSessionId: '' });
    } else {
      pickParticipant();
    }
  }

  // Choosing what the scale shows also shows it: no second button is needed.
  function pickParticipant() { patchSession({ pickRandomSpotlight: true }); }
  function showGroup() { patchSession({ spotlightSessionId: '', resultsVisible: true }); }

  function renderLobby() {
    var wrap = el('section', 'xp-lobby');
    var left = el('div', 'xp-lobby-copy');
    left.append(el('h1', 'xp-lobby-title', loc(state.expedition.startPage && state.expedition.startPage.title) || state.expedition.title));
    var sub = loc(state.expedition.startPage && state.expedition.startPage.subtitle);
    if (sub) left.append(el('p', 'xp-lobby-sub', sub));

    var hero = state.expedition.startPage && state.expedition.startPage.heroMedia;
    if (hero && ((hero.kind === 'xped' && hero.staticPath) || (hero.kind === 'asset' && hero.assetId))) {
      var fig = el('div', 'xp-lobby-art');
      var img = el('img');
      img.alt = '';
      if (hero.kind === 'asset') setMediaSource(img, assetUrl(hero.assetId));
      else if (!Model.applyXpedImage(img, hero.staticPath, { width: 340 })) img.src = hero.staticPath;
      fig.append(img);
      left.append(fig);
    }

    var right = el('div', 'xp-lobby-qr-card');
    right.append(el('h2', 'xp-qr-heading', uiText('presenter.scanToJoin')), anonymousNotice());
    var qrBox = el('div', 'xp-qr-box');
    qrBox.append(window.XpedElearningQR.createSvgElement(joinUrl()));
    right.append(qrBox);
    right.append(el('p', 'xp-qr-url', location.host + '/doe-mee'));
    right.append(codeBox('xp-qr-code-big'));
    var liveCount = el('div', 'xp-lobby-live-count');
    liveCount.append(el('span', 'xp-live-dot'), el('span', 'xp-lobby-count-text', uiText('presenter.participantsJoined', { count: state.participantCount })));
    right.append(liveCount);

    wrap.append(left, right);
    canvas.show(wrap);
  }

  function renderEnded() {
    var wrap = el('section', 'xp-ended');
    wrap.append(el('span', 'xp-eyebrow', uiText('presenter.sessionEndedEyebrow')));
    wrap.append(el('h1', 'xp-ended-title', uiText('presenter.sessionEndedTitle')));
    wrap.append(el('p', 'xp-ended-sub', uiText('presenter.sessionEndedHelp')));
    var actions = el('div', 'xp-ended-actions');
    var resultsLink = el('a', 'btn primary', uiText('presenter.openResults'));
    resultsLink.href = '/expedities/' + encodeURIComponent(expeditionId) + '/resultaten?cohort=' + encodeURIComponent(state.session.cohort);
    var restartBtn = el('button', 'btn', uiText('presenter.newSession'));
    restartBtn.type = 'button';
    restartBtn.addEventListener('click', function () { initSession(true); });
    // Live answers reach the course results only when the course collects responses.
    if (state.expedition && state.expedition.storesAnswers) actions.append(resultsLink);
    actions.append(restartBtn);
    wrap.append(actions);
    canvas.show(wrap);
  }

  function pollView() {
    return {
      session: state.session,
      aggregates: state.aggregates,
      spotlightAnswer: state.spotlightAnswer,
      spotlightNum: state.spotlightParticipantNum,
    };
  }

  function renderSlide(slide) {
    var node = slides.renderSlide(slide, pollView());
    node.dataset.dir = state.slideDir || 'next';
    canvas.show(node);
    // Going back arrives at the end of a slide that needs two screens.
    if (state.slideDir === 'prev') node.showPart(node.partCount() - 1);
    state.slideNode = node;
    preloadImages(nextSlide());
  }

  // The next slide's pictures are ready before it is shown.
  function preloadImages(slide) {
    (slide && slide.blocks || []).forEach(function (block) {
      var url = block.type === 'image' && Model.resolveMediaUrl(block.data.media, block.data.mediaOverrides, i18n.language || courseLang(), assetUrl);
      if (url) setMediaSource(new Image(), url);
    });
  }

  function renderAll() {
    if (!state.session) return;
    var idx = Number(state.session.currentSlideIndex) || 0;
    var slide = currentSlide();
    var isEnded = state.session.status === 'ended';

    stationPillEl.textContent = slide ? (loc(slide.moduleTitle) || state.expedition.title) : uiText('presenter.brandTitle');
    stationPillEl.dataset.domain = slide ? (slide.domain || 'general') : 'general';
    joinPillEl.hidden = idx === 0 || isEnded;
    joinCodeMiniEl.textContent = formatCode(state.session.code);
    // The start screen already counts the participants below the QR code.
    participantPillEl.hidden = idx === 0 || isEnded;
    participantPillEl.textContent = uiText('presenter.participantsShort', { count: state.participantCount });
    slideCounterEl.textContent = idx === 0 ? uiText('presenter.lobbyLabel') : (idx + ' / ' + state.slides.length);

    btnPrev.disabled = idx <= 0 || isEnded;
    btnNext.disabled = idx >= state.slides.length || isEnded;

    var hasInteractive = !!(slide && slide.hasInteractive && !isEnded);
    var hasGraded = !!(slide && (slide.blocks || []).some(function (b) {
      return b.type === 'myth_fact' || (b.type === 'mcq' && b.data && b.data.graded !== false) || (b.type === 'image_choice' && b.data && b.data.graded);
    }) && !isEnded);
    var hasBalance = !!(slide && (slide.blocks || []).some(function (b) {
      return b.type === 'balance_scale';
    }) && !isEnded);

    btnResults.hidden = !hasInteractive;
    btnResults.setAttribute('aria-pressed', String(!!state.session.resultsVisible));
    setLabel(btnResults, state.session.resultsVisible
      ? uiText('presenter.hideResults')
      : uiText('presenter.showResultsCount', { count: state.answeredCount }));

    btnReveal.hidden = !hasGraded || !state.session.resultsVisible;
    btnReveal.setAttribute('aria-pressed', String(!!state.session.revealCorrect));

    var one = !!state.session.spotlightSessionId;
    balanceSwitch.hidden = !hasBalance;
    btnGroup.setAttribute('aria-pressed', String(!one && !!state.session.resultsVisible));
    btnSpotlight.setAttribute('aria-pressed', String(one));
    btnAnother.hidden = !one;
    btnAnother.disabled = state.participantCount < 2;
    // Nobody can be picked before the first phone has joined.
    btnSpotlight.disabled = !state.session.spotlightSessionId && !state.participantCount;
    if (btnSpotlight.disabled) btnSpotlight.title = uiText('presenter.nobodyYet');
    else setLabel(btnSpotlight, uiText('presenter.spotlightActive'));

    btnLock.hidden = !hasInteractive;
    btnLock.setAttribute('aria-pressed', String(!!state.session.votingLocked));
    setLabel(btnLock, state.session.votingLocked ? uiText('presenter.unlockVoting') : uiText('presenter.lockVoting'));
    btnEnd.hidden = isEnded;
    btnQr.hidden = isEnded;

    notesBody.textContent = slide
      ? (slide.presenterNotes || uiText('presenter.noNotesForSlide'))
      : uiText('presenter.lobbyNotes');

    rememberPresenting(!isEnded);
    renderStage(slide, idx, isEnded);
  }

  // The course page reads this to offer a way back into a presentation that is still running.
  function rememberPresenting(running) {
    try {
      var key = 'xped-presenting:' + expeditionId;
      if (running) localStorage.setItem(key, String(Date.now()));
      else localStorage.removeItem(key);
    } catch (_) { /* private window: the course page simply shows no reminder */ }
  }

  // The stage is drawn again only for another slide. Results, answers and the other
  // switches change the cards that are already there, so nothing jumps and open sources stay open.
  function renderStage(slide, idx, isEnded) {
    var key = [isEnded ? 'ended' : 'open', idx, isEnded && state.expedition && state.expedition.storesAnswers ? 1 : 0].join('|');
    if (key !== state.stageKey) {
      state.stageKey = key;
      state.slideNode = null;
      if (isEnded) renderEnded();
      else if (idx === 0 || !slide) renderLobby();
      else renderSlide(slide);
      return;
    }
    if (state.slideNode) state.slideNode.updatePolls(pollView());
    var lobbyCount = stageEl.querySelector('.xp-lobby-count-text');
    if (lobbyCount) lobbyCount.textContent = uiText('presenter.participantsJoined', { count: state.participantCount });
  }

  function openQrModal() {
    if (!state.session) return;
    qrDialogBody.replaceChildren();
    var box = el('div', 'xp-qr-box');
    box.append(window.XpedElearningQR.createSvgElement(joinUrl()));
    qrDialogBody.append(
      anonymousNotice(),
      box,
      el('p', 'xp-qr-url', location.host + '/doe-mee'),
      codeBox('xp-qr-code-big'),
    );
    if (!qrDialog.open) qrDialog.showModal();
  }

  btnPrev.addEventListener('click', function () { navigateSlide(-1); });
  btnNext.addEventListener('click', function () { navigateSlide(1); });
  btnResults.addEventListener('click', function () {
    patchSession({ resultsVisible: !state.session.resultsVisible });
  });
  btnReveal.addEventListener('click', function () {
    patchSession({ revealCorrect: !state.session.revealCorrect });
  });
  btnSpotlight.addEventListener('click', function () { if (!state.session.spotlightSessionId) pickParticipant(); });
  btnGroup.addEventListener('click', showGroup);
  btnAnother.addEventListener('click', pickParticipant);
  btnLock.addEventListener('click', function () {
    patchSession({ votingLocked: !state.session.votingLocked });
  });
  btnQr.addEventListener('click', openQrModal);
  btnKeys.addEventListener('click', function () { keysDialog.showModal(); });
  doc.querySelectorAll('[data-close-dialog]').forEach(function (button) {
    button.addEventListener('click', function () { Icons.closeDialogAnimated(button.closest('dialog')); });
  });
  doc.querySelectorAll('.xp-dock-btn').forEach(function (button) {
    if (button.dataset.key) setLabel(button, button.querySelector('.xp-dock-label').textContent);
    if (button.dataset.icon) button.prepend(Icons.icon(button.dataset.icon, 18));
    if (button.dataset.iconEnd) button.append(Icons.icon(button.dataset.iconEnd, 18));
  });
  Icons.wireAnimatedDialogs();
  btnNotes.addEventListener('click', function () {
    notesDrawer.hidden = !notesDrawer.hidden;
    btnNotes.setAttribute('aria-pressed', String(!notesDrawer.hidden));
  });
  closeNotesBtn.addEventListener('click', function () {
    notesDrawer.hidden = true;
    btnNotes.setAttribute('aria-pressed', 'false');
  });
  openNotesWindowBtn.addEventListener('click', function () {
    window.open('/expedities/' + encodeURIComponent(expeditionId) + '/presentator', 'xped-presenter-notes', 'width=960,height=720');
    setTimeout(broadcastNotes, 600);
  });
  btnFullscreen.addEventListener('click', function () {
    if (!doc.fullscreenElement) doc.documentElement.requestFullscreen().catch(function () {});
    else doc.exitFullscreen().catch(function () {});
  });
  // Ending stops the session for everyone in the room, so it always asks first.
  btnEnd.addEventListener('click', function () { if (!endDialog.open) endDialog.showModal(); });
  doc.getElementById('xp-end-confirm').addEventListener('click', function () {
    Icons.closeDialogAnimated(endDialog);
    patchSession({ status: 'ended' });
  });

  doc.addEventListener('keydown', function (event) {
    if (!state.session || doc.querySelector('dialog[open]') || event.defaultPrevented) return;
    // Browser shortcuts such as Ctrl+R or Cmd+L must never change the session for the room.
    if (event.metaKey || event.ctrlKey || event.altKey || typeof event.key !== 'string') return;
    if (event.target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(event.target.tagName)) return;
    if (event.key === ' ' && event.target && event.target.closest && event.target.closest('button, a, summary')) return;
    if (event.key === 'ArrowRight' || event.key === ' ') { event.preventDefault(); navigateSlide(1); }
    else if (event.key === 'ArrowLeft') { event.preventDefault(); navigateSlide(-1); }
    else if (event.key === 'r' || event.key === 'R') {
      if (!btnResults.hidden) patchSession({ resultsVisible: !state.session.resultsVisible });
    } else if (event.key === 'a' || event.key === 'A') {
      if (!btnReveal.hidden) patchSession({ revealCorrect: !state.session.revealCorrect });
    } else if (event.key === 's' || event.key === 'S') {
      if (!balanceSwitch.hidden && !btnSpotlight.disabled) toggleSpotlight();
    } else if (event.key === 'g' || event.key === 'G') {
      if (!balanceSwitch.hidden) showGroup();
    } else if (event.key === 'w' || event.key === 'W') {
      if (!balanceSwitch.hidden && !btnAnother.hidden && !btnAnother.disabled) pickParticipant();
    } else if (event.key === 'l' || event.key === 'L') {
      if (!btnLock.hidden) patchSession({ votingLocked: !state.session.votingLocked });
    } else if (event.key === 'b' || event.key === 'B') {
      var sources = stageEl.querySelector('.xped-sources-summary');
      if (sources) sources.click();
    } else if (event.key === '?') {
      keysDialog.showModal();
    } else if (event.key === 'q' || event.key === 'Q') {
      if (!btnQr.hidden) openQrModal();
    } else if (event.key === 'n' || event.key === 'N') {
      notesDrawer.hidden = !notesDrawer.hidden;
      btnNotes.setAttribute('aria-pressed', String(!notesDrawer.hidden));
    } else if (event.key === 'f' || event.key === 'F') {
      btnFullscreen.click();
    }
  });

  async function initSession(forceNew) {
    loadingEl.hidden = false;
    shellEl.hidden = true;
    loadingEl.querySelector('p').textContent = uiText('presenter.starting');
    try {
      var resp = await state.client.authFetch('/api/elearning/expeditions/' + encodeURIComponent(expeditionId) + '/live-sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ forceNew: !!forceNew }),
      });
      var data = await resp.json();
      if (!resp.ok) throw new Error(uiText(data.error || 'Could not start live presentation.'));
      state.session = data.session;
      state.slides = data.slides || [];
      state.expedition = data.expedition || {};
      state.etag = '';
      state.stageKey = '';
      state.slideDir = 'still';
      state.appliedSeq = ++state.requestSeq;
      loadingEl.hidden = true;
      shellEl.hidden = false;
      renderAll();
      broadcastNotes();
      startPolling();
      await pollState();
    } catch (err) {
      loadingEl.querySelector('p').textContent = err.message;
    }
  }

  try {
    var auth = window.Xped.bootstrap.getAuth();
    state.client = window.Xped.auth.createAuthClient(auth);
    window.Xped.bootstrap.onAuthStateReady(auth, function (user) {
      if (!user || !user.emailVerified) {
        loadingEl.hidden = false;
        shellEl.hidden = true;
        signinEl.hidden = false;
        loadingEl.querySelector('p').textContent = uiText('presenter.signInPrompt');
        return;
      }
      signinEl.hidden = true;
      initSession(false);
    });
  } catch (_) {
    loadingEl.querySelector('p').textContent = uiText('presenter.authUnavailable');
  }
})();
