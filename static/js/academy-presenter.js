(function () {
  'use strict';

  var doc = document;
  var i18n = window.Xped && window.Xped.i18n ? window.Xped.i18n : { language: 'nl', t: function (k) { return k; } };
  var uiText = i18n.t;
  var Icons = window.XpedElearningIcons;
  var expeditionId = doc.body.dataset.expeditionId || '';
  var launchLanguage = new URLSearchParams(location.search).get('lang');

  var loadingEl = doc.getElementById('xp-presenter-loading');
  var loadingText = loadingEl.querySelector('p');
  var signinEl = doc.getElementById('xp-presenter-signin');
  var problemEl = doc.getElementById('xp-presenter-problem');
  var retryEl = doc.getElementById('xp-presenter-retry');
  var announcer = doc.getElementById('xp-announce');
  var liveStatusEl = doc.getElementById('xp-live-status');
  var connectionEl = doc.getElementById('xp-connection');
  var shellEl = doc.getElementById('xp-stage-shell');
  var stageEl = doc.getElementById('xp-stage');
  var stationPillEl = doc.getElementById('xp-station-pill');
  var joinPillEl = doc.getElementById('xp-live-join-pill');
  var joinCodeMiniEl = doc.getElementById('xp-join-code-mini');
  var participantPillEl = doc.getElementById('xp-participant-pill');
  var slideCounterEl = doc.getElementById('xp-slide-counter');

  var btnPrev = doc.getElementById('xp-btn-prev');
  var btnNext = doc.getElementById('xp-btn-next');
  var btnMotion = doc.getElementById('xp-btn-motion');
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
  var groupChoice = doc.getElementById('xp-group-choice');
  var groupSelect = doc.getElementById('xp-group-select');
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
  var cardDialog = doc.getElementById('xp-card-dialog');
  var expandedCard = null;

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
    pollAfter: 1500,
    retryAt: 0,
    // Questions to the server in a row that got no answer, and whether a click failed for want of a connection.
    misses: 0,
    offlineFeedback: false,
    // How far the server's clock is ahead of this one, in seconds, once it has said.
    clockOffset: null,
    // Every request is numbered when sent; a reply older than the last one shown is ignored.
    requestSeq: 0,
    appliedSeq: 0,
    stageKey: '',
    slideNode: null,
    part: 0,
    // Changes waiting for the running request, and the last state the server confirmed.
    queued: [],
    busy: false,
    sending: null,
    confirmed: null,
    generation: 0,
    intent: 0,
    retryVersion: null,
    restartAfterSave: false,
    accountUid: '',
    slideDir: 'next',
    // The division of the current slide, and of its written answers into pages, that was last sent, so each is sent once.
    sharedParts: '',
    sharedPages: '',
    // Which copy of the course the slides come from; another means a colleague edited the course.
    courseVersion: '',
    refetching: false,
    // The language this screen last asked the session to be presented in.
    askedLanguage: '',
    // Whether the last start was "Nieuwe sessie starten", which a retry repeats.
    startsAgain: false,
  };

  var View = window.XpedSlideView;
  var canvas = View.mount(stageEl, { wide: true, onRefit: stageRefitted });
  var setMediaSource = View.mediaSource(function () { return state.client; });
  var slides = View.create({
    slides: function () { return state.slides; },
    uiText: uiText,
    lang: presentedLanguage,
    courseLang: courseLang,
    course: function () { return state.expedition; },
    assetUrl: assetUrl,
    setMediaSource: setMediaSource,
    onHideReflection: function (id) { patchSession({ toggleHideReflection: id }); },
    // A written answer that is cut short on the slide is shown whole, large, over the slide.
    onReadCard: function (card) {
      expandedCard = card;
      doc.getElementById('xp-card-dialog-title').textContent = card.question || uiText('presenter.readCard');
      doc.getElementById('xp-card-dialog-text').textContent = card.text;
      if (!cardDialog.open) cardDialog.showModal();
    },
  });
  function courseLang() { return (state.expedition && state.expedition.defaultLanguage) || 'nl'; }
  // Follow the room, including on a second screen. Fall back only if the course lost a translation.
  function presentable() { return (state.expedition && state.expedition.enabledLanguages) || [courseLang()]; }
  function presentedLanguage() {
    var said = state.session?.language || i18n.language;
    return presentable().includes(said) ? said : courseLang();
  }
  function askLanguage() {
    var wanted = presentedLanguage();
    if (!state.session || state.session.status === 'ended' || wanted === state.askedLanguage) return;
    state.askedLanguage = wanted;
    if (state.session.language !== wanted) patchSession({ language: wanted });
  }

  var channel = typeof BroadcastChannel === 'function'
    ? new BroadcastChannel('xped-presenter-' + expeditionId)
    : null;
  // Only one beamer per meeting carries out a command. An earlier meeting may still be on its closing card.
  var leader = false;
  var releaseLead = null;
  function leadMeeting() {
    var generation = state.generation;
    function takeLead() {
      if (generation !== state.generation) return;
      leader = true;
      broadcastNotes();
      shareParts();
    }
    if (!navigator.locks || !navigator.locks.request) return takeLead();
    navigator.locks.request('xped-beamer-' + expeditionId + '-' + state.session.code, function () {
      if (generation !== state.generation) return;
      takeLead();
      return new Promise(function (resolve) { releaseLead = resolve; });
    }).catch(takeLead);
  }


  function loc(val) { return slides.loc(val); }

  function setLabel(button, text) {
    button.querySelector('.xp-dock-label').textContent = text;
    if (button.dataset.key) button.title = text + ' (' + button.dataset.key + ')';
  }

  function stepAt(idx) {
    var slide = idx >= 1 && idx <= state.slides.length ? state.slides[idx - 1] : null;
    return slide ? slide.stepId : '';
  }

  function currentSlide() {
    var idx = state.session ? Number(state.session.currentSlideIndex) || 0 : 0;
    return idx >= 1 && idx <= state.slides.length ? state.slides[idx - 1] : null;
  }

  function assetUrl(assetId) {
    return '/api/elearning/expeditions/' + encodeURIComponent(expeditionId) + '/assets/' + encodeURIComponent(assetId);
  }

  /* The second screen shows what this one shows, at once and without waiting for the server. */
  function broadcastNotes() {
    if (!channel || !state.session || !leader) return;
    channel.postMessage({
      type: 'state',
      session: state.session,
      motion: state.slideNode?.motionAction(),
      waiting: state.slideNode?.waiting(),
      turned: state.slideNode?.turnedStatements(),
      participantCount: state.participantCount,
      answeredCount: state.answeredCount,
      aggregates: state.aggregates,
      spotlightAnswer: state.spotlightAnswer,
      spotlightParticipantNum: state.spotlightParticipantNum,
      // A notes screen with older slides fetches the new ones before it shows these numbers.
      courseVersion: state.courseVersion,
      // The server's time, so the clock on the notes screen counts as the server does.
      serverNow: state.clockOffset === null ? 0 : Date.now() / 1000 + state.clockOffset,
    });
  }
  /* After every answer of the server, also one that says nothing changed, the notes screen in this browser hears
     that this beamer keeps it up to date, so it does not ask the server as well. */
  function heartbeat() {
    if (channel && state.session && leader) channel.postMessage({ type: 'heartbeat', code: state.session.code });
  }

  if (channel) {
    channel.addEventListener('message', function (event) {
      var msg = event.data || {};
      if (!state.session || !leader) return;
      if (msg.type === 'hello') broadcastNotes();
      if (msg.type !== 'change' || msg.code !== state.session.code) return;
      // The projector knows its page boundaries. Ask for confirmation on the screen that sent Next.
      var stale = msg.position && msg.position !== position();
      // Take responsibility immediately, even when checking for votes takes longer than the fallback timer.
      channel.postMessage({ type: 'ack', id: msg.id, code: state.session.code });
      if (stale) return broadcastNotes();
      if (msg.step) return navigateSlide(msg.step, msg);
      if (msg.showQR) {
        if (qrDialog.open) clearQrModal();
        else openQrModal();
      }
      else if (msg.restart) startAgain();
      else if (msg.motion) playMotion();
      else {
        if ('currentSlideIndex' in msg.patch) state.slideDir = msg.patch.currentSlideIndex < state.session.currentSlideIndex ? 'prev' : 'next';
        patchSession(msg.patch);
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
      next.slidePart = 0;
      next.slideParts = null;
      next.spotlightSessionId = '';
      if (!('status' in patch)) next.status = patch.currentSlideIndex ? 'active' : 'lobby';
    }
    ['resultsVisible', 'votingLocked', 'revealCorrect'].forEach(function (flag) {
      if (flag in patch) next[flag] = !!patch[flag];
    });
    if (patch.spotlightSessionId === '') next.spotlightSessionId = '';
    if ('slidePart' in patch) next.slidePart = patch.slidePart;
    if ('slideParts' in patch) next.slideParts = patch.slideParts;
    // Another slide, another part or results shown or hidden start again at the first page of written answers.
    if (next.currentSlideIndex !== session.currentSlideIndex || (Number(next.slidePart) || 0) !== (Number(session.slidePart) || 0)
      || !!next.resultsVisible !== !!session.resultsVisible) {
      next.cardPage = 0;
      next.cardPages = null;
    }
    if ('cardPages' in patch) next.cardPages = patch.cardPages;
    var of = patch.cardPageOf;
    if ('cardPage' in patch && of && of.slide === next.currentSlideIndex && of.part === (Number(next.slidePart) || 0)) next.cardPage = patch.cardPage;
    if ('cohort' in patch) next.cohort = patch.cohort;
    if ('language' in patch) next.language = patch.language;
    return next;
  }

  /* This screen decides how the slide on it is divided, and how its written answers are divided into pages.
     The presenter screen and the server follow that division, so "Volgende" does the same everywhere. */
  function partsToShare() {
    var node = state.slideNode;
    var idx = state.session ? Number(state.session.currentSlideIndex) || 0 : 0;
    if (!leader || !node || !node.partStarts || !idx || state.session.status === 'ended') return null;
    var share = {};
    var parts = { slide: idx, count: node.partCount(), starts: node.partStarts() };
    var known = state.session.slideParts;
    var key = JSON.stringify(parts);
    // Sent once: a server that does not keep it is not asked again and again.
    if (!(known && JSON.stringify({ slide: known.slide, count: known.count, starts: known.starts }) === key) && state.sharedParts !== key) {
      state.sharedParts = key;
      share.slideParts = parts;
    }
    if (state.session.resultsVisible && node.hasCards && node.hasCards()) {
      var pages = { slide: idx, part: node.currentPart(), starts: node.pageStarts() };
      var knownPages = state.session.cardPages;
      var pageKey = JSON.stringify(pages);
      if (!(knownPages && JSON.stringify({ slide: knownPages.slide, part: knownPages.part, starts: knownPages.starts }) === pageKey) && state.sharedPages !== pageKey) {
        state.sharedPages = pageKey;
        share.cardPages = pages;
      }
    } else state.sharedPages = '';
    return Object.keys(share).length ? share : null;
  }
  function shareParts() {
    if (state.busy || state.waiting) return;
    var share = partsToShare();
    if (share) patchSession(share);
  }

  // Opening the drawer or resizing the window can change how many answers fit on one page.
  function stageRefitted(node) {
    if (!state.session || node !== state.slideNode) return;
    updateSlideControls();
    shareParts();
  }

  function clearSaveFeedback() {
    state.retryVersion = null;
    state.offlineFeedback = false;
    if (window.Xped.ux && window.Xped.ux.clearToasts) window.Xped.ux.clearToasts('presenter-save');
  }

  /* Whether the server answers. After two questions in a row without an answer the bar says the connection is
     poor, as the counts on the screen may then be behind; the first answer takes that away again, and with it a
     message about a click that failed for want of a connection. */
  function noteConnection(answered) {
    state.misses = answered ? 0 : state.misses + 1;
    if (answered && state.offlineFeedback) clearSaveFeedback();
    var poor = state.misses >= 2 && !!state.session && state.session.status !== 'ended';
    if (poor === !connectionEl.hidden) return;
    connectionEl.hidden = !poor;
    sayLive(poor ? uiText('presenter.connectionTrouble') : '');
  }

  function resetSessionWork() {
    state.generation++;
    pendingNext = null;
    leader = false;
    if (releaseLead) releaseLead();
    releaseLead = null;
    clearProjection();
    stopPolling();
    stopPictures();
    clearSaveFeedback();
    if (newGroupDialog.open) newGroupDialog.close();
    newGroupForm.querySelector('[type=submit]').disabled = false;
    state.session = null;
    state.expedition = null;
    state.slides = [];
    state.participantCount = state.answeredCount = 0;
    state.participants = [];
    state.aggregates = {};
    state.spotlightParticipantNum = state.spotlightAnswer = null;
    state.confirmed = null;
    state.sending = null;
    state.queued = [];
    state.busy = state.starting = state.pollInFlight = state.restartAfterSave = state.refetching = false;
    state.courseVersion = '';
    state.waiting = null;
    state.misses = 0;
    connectionEl.hidden = true;
  }

  async function patchSession(patch) {
    if (!state.session) return;
    // A delayed command from the notes must not even briefly show the answer to another question.
    var target = 'currentSlideIndex' in patch ? patch.currentSlideIndex : state.session.currentSlideIndex;
    if (patch.controlsFor && (patch.controlsFor.slide !== target || patch.controlsFor.stepId !== stepAt(target))) return;
    patch = View.targetControls(patch, state.session, currentSlide());
    // A slide is named by its step as well: when a colleague moved slides meanwhile, the server finds the one meant.
    if ('currentSlideIndex' in patch) patch = Object.assign({}, patch, { currentStepId: stepAt(patch.currentSlideIndex) });
    var generation = state.generation;
    // How the slide is divided and the language follow from what is shown; they are not a click of the presenter.
    var layoutOnly = Object.keys(patch).every(function (key) { return key === 'slideParts' || key === 'cardPages' || key === 'language'; });
    var intent = 0;
    if (!layoutOnly) {
      clearSaveFeedback();
      intent = ++state.intent;
    }
    if (!state.busy) state.confirmed = { session: state.session, aggregates: state.aggregates };
    var before = state.session;
    state.session = predict(state.session, patch);
    if (state.session.currentSlideIndex !== before.currentSlideIndex) {
      state.aggregates = {};
      state.answeredCount = 0;
      state.spotlightAnswer = null;
    }
    renderAll();
    var share = partsToShare();
    if (share) {
      patch = Object.assign({}, patch, share);
      Object.assign(state.session, share);
    }
    broadcastNotes();
    var change = { patch: patch, intent: intent };
    if (state.busy) {
      // Start a new request at every slide change. A reveal or lock queued before it belongs to the old slide.
      // Moderation clicks must also reach the server separately and in order.
      var last = state.queued[state.queued.length - 1];
      if (last && !('currentSlideIndex' in patch) && !('toggleHideReflection' in last.patch) && !('toggleHideReflection' in patch)) {
        last.patch = Object.assign({}, last.patch, patch);
        if (intent) last.intent = intent;
      } else {
        state.queued.push(change);
      }
      return;
    }
    state.busy = true;
    var next = change;
    var saved;
    while (next && state.session) {
      state.sending = next.patch;
      saved = await sendPatch(next, generation);
      if (generation !== state.generation) return;
      next = state.queued.shift();
    }
    state.sending = null;
    state.busy = false;
    if (saved) resumeNext();
    else pendingNext = null;
    if (state.restartAfterSave) {
      state.restartAfterSave = false;
      if (state.session && state.session.status === 'ended') startAgain();
    } else if (saved) {
      // The reply to Show results can be the first time we see the answers and can measure their pages.
      shareParts();
    }
  }

  async function sendPatch(change, generation) {
    var patch = change.patch;
    var seq = ++state.requestSeq;
    try {
      var resp = await offlineSaid(state.client.authFetch('/api/elearning/live-sessions/' + encodeURIComponent(state.session.code), {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      }));
      var data = {};
      try { data = await resp.json(); } catch (_) { data = {}; }
      if (generation !== state.generation) return;
      if (resp.status === 401 || resp.status === 403) return signInAgain();
      // A busy or unreachable server says so in English; this screen says it in the presenter's words.
      if (!resp.ok) throw said(data.error && resp.status < 500 && resp.status !== 429 ? uiText(data.error) : uiText('presenter.updateFailed'));
      noteConnection(true);
      state.etag = resp.headers.get('ETag') || state.etag;
      state.confirmed = { session: data.session, aggregates: data.aggregates || {} };
      // A newer click is already on screen; its own answer follows.
      if (!state.queued.length) applyPresenterState(data, seq);
      return true;
    } catch (err) {
      if (generation !== state.generation) return;
      // The next question to the server gets a whole answer, so the screen cannot stay on a state the server never had.
      state.etag = '';
      // The language is asked for again with the next answer of the server.
      if ('language' in patch) state.askedLanguage = '';
      // Roll back dependent settings but still send deliberate moderation clicks.
      state.queued = state.queued.filter(function (item) { return 'toggleHideReflection' in item.patch; })
        .map(function (item) { return { patch: { toggleHideReflection: item.patch.toggleHideReflection }, intent: item.intent }; });
      state.sharedParts = '';
      state.sharedPages = '';
      state.session = state.confirmed.session;
      state.aggregates = state.confirmed.aggregates;
      // The end may have reached the server even when its reply was lost.
      if (patch.status === 'ended' && state.session.status !== 'ended') startPolling();
      renderAll();
      broadcastNotes();
      // Telling the division of a slide is not something the presenter did, so it fails without a message.
      if (change.intent && window.Xped.ux) {
        var options = { type: 'error', scope: 'presenter-save' };
        // A missing acknowledgement can mean a toggle or timer restart already happened.
        if (change.intent === state.intent && !('toggleHideReflection' in patch) && !patch.pickRandomSpotlight && patch.timer !== 'restart') {
          state.retryVersion = state.session.stateVersion;
          options.action = { label: uiText('presenter.retry'), onClick: function () {
            if (generation === state.generation && change.intent === state.intent && state.retryVersion !== null) patchSession(patch);
          } };
        }
        // A browser says a lost connection in its own words ("Failed to fetch", "Load failed"); the presenter reads
        // it in the language of this screen.
        window.Xped.ux.toast(err && err.said ? err.message : uiText('presenter.updateFailed'), options);
        if (err && err.offline) state.offlineFeedback = true;
      }
    }
  }

  // An error whose text the presenter may read as it is.
  function said(text, more) { return Object.assign(new Error(text), { said: true }, more); }
  // A request that gets no answer at all says that there is no connection.
  function offlineSaid(request) {
    return request.catch(function () { throw said(uiText('shared.offline'), { offline: true }); });
  }

  function applyPresenterState(data, seq) {
    if (seq < state.appliedSeq) return;
    var updating = !data.slides && data.courseVersion && state.courseVersion && data.courseVersion !== state.courseVersion;
    if (updating) {
      state.etag = '';
      state.waiting = { data: data, seq: seq };
      refetchSlides();
      data = View.duringRefresh(data, state.session, currentSlide());
    }
    if (data.slides) adoptSlides(data, Number(data.session.currentSlideIndex) || 0);
    if (state.retryVersion !== null && data.session.stateVersion !== state.retryVersion) clearSaveFeedback();
    state.appliedSeq = seq;
    if (data.serverNow) state.clockOffset = data.serverNow - Date.now() / 1000;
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
    if (updating) return;
    // A slide chosen on another device is divided here, and the others hear how.
    shareParts();
    // The course may be presented in another language now, or the last request for it got no answer.
    askLanguage();
  }

  /* Somebody edited the course during the presentation. The server keeps the session on the step it showed, so
     this screen only needs the new slides of this session: the same slide at another number stays as it is, with
     its part and pages; a slide that changed is drawn again, without sliding in. */
  function adoptSlides(data, idx) {
    var shown = currentSlide();
    var before = state.expedition?.theme?.categories;
    state.slides = data.slides || [];
    state.expedition = Object.assign({}, state.expedition, data.expedition || {});
    var categories = state.expedition.theme?.categories;
    window.XpedBalance.setCategories(categories);
    state.courseVersion = data.courseVersion || '';
    var next = idx >= 1 && idx <= state.slides.length ? state.slides[idx - 1] : null;
    var content = function (slide) { return JSON.stringify(slide, function (key, value) { return key === 'presenterNotes' || key === 'slideIndex' ? undefined : value; }); };
    if (shown && next && data.session.status !== 'ended' && content(shown) === content(next) && content(before) === content(categories)) {
      state.stageKey = stageKeyOf(idx, false);
      state.slideNode?.updateLine(true);
    } else {
      // The lobby has no slide. Its title and joining instructions live on the course itself.
      state.stageKey = '';
      state.slideDir = 'still';
    }
    if (qrDialog.open) openQrModal();
  }

  // The number of a step's slide: the one at `near` when it is there, else the copy closest to it, as the server finds it.
  function stepNumber(slides, step, near) {
    if (near >= 1 && near <= slides.length && slides[near - 1].stepId === step) return near;
    var best = 0;
    slides.forEach(function (slide, index) {
      if (slide.stepId === step && (!best || Math.abs(index + 1 - near) < Math.abs(best - near))) best = index + 1;
    });
    return best;
  }

  // Fetches this session's slides with its state; one request at a time, and again at the next answer if it failed.
  async function refetchSlides() {
    if (state.refetching || !state.session) return;
    state.refetching = true;
    var generation = state.generation;
    var seq = ++state.requestSeq;
    var acted = state.intent;
    try {
      var resp = await state.client.authFetch('/api/elearning/live-sessions/' + encodeURIComponent(state.session.code) + '/presenter-state?slides=1', { cache: 'no-store' });
      if (generation !== state.generation) return;
      if (resp.status === 401 || resp.status === 403) return signInAgain();
      if (!resp.ok) return;
      var etag = resp.headers.get('ETag') || '';
      var data = await resp.json();
      if (generation !== state.generation || !data.slides) return;
      var waiting = state.waiting;
      state.waiting = null;
      // Take only the slides from a slow reply. Its older answers must never reappear, even for one render.
      if (waiting && waiting.seq > seq) {
        if (waiting.data.courseVersion !== data.courseVersion) return;
        data = Object.assign({}, data, waiting.data);
        seq = waiting.seq;
        etag = '';
      }
      state.etag = etag;
      if (state.intent !== acted && state.busy && state.session) {
        // The presenter clicked meanwhile: this answer is older than that click. The slide the click chose is kept,
        // found in the new slides by its step, until the answer to the click arrives.
        var chosen = currentSlide();
        var near = Number(state.session.currentSlideIndex) || 0;
        var idx = chosen ? stepNumber(data.slides, chosen.stepId, near) || Math.min(near, data.slides.length) : near;
        adoptSlides(data, idx);
        state.session = Object.assign({}, state.session, { currentSlideIndex: idx });
        // Should the click fail, the screen goes back to what the server showed, in the new numbers.
        state.confirmed = { session: data.session, aggregates: data.aggregates || {} };
        renderAll();
        broadcastNotes();
      } else {
        applyPresenterState(data, seq);
      }
    } catch (_) {
      /* The next answer of the server tells again that the course changed. */
    } finally {
      if (generation === state.generation) state.refetching = false;
    }
  }

  function respectPause(resp) {
    if (resp.status === 429) state.retryAt = Date.now() + (Number(resp.headers.get('Retry-After')) || 3) * 1000;
  }

  async function pollState() {
    if (!state.session || state.busy || state.pollInFlight) return true;
    if (Date.now() < state.retryAt) return false;
    var generation = state.generation;
    var seq = ++state.requestSeq;
    state.pollInFlight = true;
    try {
      var headers = {};
      if (state.etag) headers['If-None-Match'] = state.etag;
      if (!doc.hidden) headers.Prefer = 'wait=2';
      var resp = await state.client.authFetch(
        '/api/elearning/live-sessions/' + encodeURIComponent(state.session.code) + '/presenter-state',
        { headers: headers, cache: 'no-store' },
      );
      if (generation !== state.generation) return true;
      respectPause(resp);
      state.pollAfter = Math.max(100, Number(resp.headers.get('X-Poll-After')) * 1000 || 1500);
      if (resp.status === 304) {
        noteConnection(true);
        heartbeat();
        return true;
      }
      if (resp.status === 401 || resp.status === 403) {
        signInAgain();
        return true;
      }
      if (resp.status === 404) {
        // The session is gone, for example with its course: this screen shows that it is over.
        state.session = Object.assign({}, state.session, { status: 'ended' });
        renderAll();
        broadcastNotes();
        return true;
      }
      if (!resp.ok) {
        noteConnection(false);
        return false;
      }
      var nextEtag = resp.headers.get('ETag') || '';
      var data = await resp.json();
      // A click made meanwhile is newer than this answer.
      if (generation !== state.generation) return true;
      noteConnection(true);
      if (state.busy || seq < state.appliedSeq) return true;
      state.etag = nextEtag;
      applyPresenterState(data, seq);
      heartbeat();
      return true;
    } catch (_) {
      /* transient network blip on hall Wi-Fi */
      if (generation === state.generation) noteConnection(false);
      return false;
    } finally {
      if (generation === state.generation) state.pollInFlight = false;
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
    var delay = doc.hidden ? 10000 : state.pollFailures ? Math.min(15000, 1500 * Math.pow(2, state.pollFailures)) : state.pollAfter;
    delay = Math.max(delay, state.retryAt - Date.now());
    var generation = state.generation;
    state.pollTimer = setTimeout(async function () {
      var ok = await pollState();
      if (generation !== state.generation) return;
      state.pollFailures = ok ? 0 : Math.min(state.pollFailures + 1, 4);
      scheduleNextPoll();
    }, delay);
  }

  function startPolling() {
    stopPolling();
    state.polling = true;
    state.pollFailures = 0;
    state.pollAfter = 100;
    scheduleNextPoll();
  }

  // Back on the screen, or back online after a lost connection: the server is asked at once.
  function pollNow() {
    if (!state.polling) return;
    clearTimeout(state.pollTimer);
    var generation = state.generation;
    pollState().then(function (ok) {
      if (generation !== state.generation) return;
      if (ok) state.pollFailures = 0;
      scheduleNextPoll();
    });
  }
  doc.addEventListener('visibilitychange', function () { if (!doc.hidden) pollNow(); });
  window.addEventListener('online', pollNow);

  function position() {
    return View.stepPosition(state.session, currentSlide(), state.slideNode?.waiting(), state.slideNode?.turnedStatements());
  }

  // A poll or a slide change started before this press can miss a phone's first vote.
  // Check again after queued changes settle, without waiting for that earlier poll.
  var pendingNext = null;
  function stillHere(press) {
    return press === pendingNext && press.intent === state.intent && state.session?.status === 'active'
      && press.position === position() && !state.waiting && !endDialog.open;
  }
  async function refreshForNext(press) {
    if (Date.now() < state.retryAt) throw said(uiText('presenter.updateFailed'));
    var seq = ++state.requestSeq;
    var tag = Object.keys(state.aggregates).length && state.etag;
    var resp = await offlineSaid(state.client.authFetch(
      '/api/elearning/live-sessions/' + encodeURIComponent(state.session.code) + '/presenter-state',
      { cache: 'no-store', headers: tag ? { 'If-None-Match': tag } : {} },
    ));
    if (!stillHere(press)) return;
    respectPause(resp);
    if (resp.status === 401 || resp.status === 403) return signInAgain();
    if (!resp.ok && !(tag && resp.status === 304)) throw said(uiText('presenter.updateFailed'));
    var data = resp.status === 304 ? null : await resp.json();
    if (!stillHere(press) || seq < state.appliedSeq) return;
    if (resp.status !== 304 && (data?.session?.code !== state.session.code || !data.aggregates)) throw said(uiText('presenter.updateFailed'));
    noteConnection(true);
    if (!data) state.appliedSeq = seq;
    else {
      state.etag = resp.headers.get('ETag') || '';
      applyPresenterState(data, seq);
    }
  }
  async function resumeNext() {
    var press = pendingNext;
    if (!press || press.checking || state.busy) return;
    press.checking = true;
    try {
      if (!stillHere(press)) return;
      if (state.slideNode?.needsVoteCheck()) await refreshForNext(press);
      if (stillHere(press)) takeStep(1, press.fromNotes);
    } catch (error) {
      if (!stillHere(press)) return;
      noteConnection(false);
      window.Xped.ux.toast(error.said ? error.message : uiText('presenter.updateFailed'), { type: 'error', scope: 'presenter-save' });
      if (error.offline) state.offlineFeedback = true;
    } finally {
      if (pendingNext === press) pendingNext = null;
    }
  }
  function navigateSlide(delta, fromNotes) {
    if (!state.session || state.session.status === 'ended' || endDialog.open) return;
    if (delta > 0 && pendingNext && stillHere(pendingNext)) {
      if (fromNotes && pendingNext.fromNotes) pendingNext.fromNotes = fromNotes;
      return;
    }
    pendingNext = null;
    var waiting = delta > 0 && state.slideNode?.waiting();
    if (waiting === 'motion') return playMotion();
    if (waiting) return state.slideNode.turnStatement();
    if (delta > 0 && state.slideNode?.needsVoteCheck()) {
      pendingNext = { position: position(), intent: state.intent, fromNotes: fromNotes };
      return resumeNext();
    }
    takeStep(delta, fromNotes);
  }
  function takeStep(delta, fromNotes) {
    var patch = View.step(state.session, state.slides.length, state.slideNode, delta, !leader);
    if (!patch) {
      if (delta < 0 || !currentSlide()) return;
      if (fromNotes) return channel.postMessage({ type: 'confirmEnd', id: fromNotes.id, code: fromNotes.code, position: fromNotes.position });
      return askEnd(true);
    }
    if ('currentSlideIndex' in patch) state.slideDir = delta < 0 ? 'prev' : 'next';
    patchSession(patch);
  }

  /* Home goes to the first slide and End to the last, from their start. The start screen stays one press of the
     arrow before the first slide. */
  function jumpTo(target) {
    if (!state.session || state.session.status === 'ended' || target < 1) return;
    var now = Number(state.session.currentSlideIndex) || 0;
    if (target === now && !(Number(state.session.slidePart) || 0)) return;
    if (target !== now) state.slideDir = target < now ? 'prev' : 'next';
    patchSession({ currentSlideIndex: target, slidePart: 0 });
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
    canvas.show(slides.renderLobby(state.expedition, state.session, state.participantCount));
  }

  /* A reload of the tab that showed the end of its session shows that closing card again, for 15 minutes (the
     server decides). A beamer opened anew, also from the course page, starts the next session at once. */
  var ENDED_HERE = 'xped-beamer-ended-' + expeditionId;
  function rememberEnded(ended) {
    try {
      if (ended) sessionStorage.setItem(ENDED_HERE, '1');
      else sessionStorage.removeItem(ENDED_HERE);
    } catch (_) { /* A private window keeps no memory: the beamer starts the next session. */ }
  }
  function reloadedAfterEnd() {
    var opened = window.performance && performance.getEntriesByType ? performance.getEntriesByType('navigation')[0] : null;
    if (!opened || (opened.type !== 'reload' && opened.type !== 'back_forward')) return false;
    try { return sessionStorage.getItem(ENDED_HERE) === '1'; } catch (_) { return false; }
  }
  var keepEndedOnce = reloadedAfterEnd();

  /* The room is thanked; the presenter starts the next session or opens what this one gave. */
  function renderEnded() {
    rememberEnded(true);
    // Live answers reach the course results only when the course collects responses.
    var wrap = slides.renderEnded({ onRestart: startAgain, resultsUrl: state.expedition && state.expedition.storesAnswers ? resultsUrl() : '' });
    canvas.show(wrap);
    // The end button that was pressed is gone; the next step is where the presenter continues.
    wrap.restartButton.focus({ preventScroll: true });
  }
  function resultsUrl() {
    return '/expedities/' + encodeURIComponent(expeditionId) + '/resultaten?meeting=' + encodeURIComponent(state.session.meeting || '');
  }
  // A session that runs elsewhere already, for example started on the presenter's phone, is taken over.
  function startAgain() {
    // The optimistic closing screen can appear before the old meeting has finished saving.
    if ((state.sending && state.sending.status === 'ended') || state.queued.some(function (item) { return item.patch.status === 'ended'; })) {
      state.restartAfterSave = true;
      var restart = stageEl.querySelector('.xp-ended-actions button');
      if (restart) {
        restart.disabled = true;
        restart.setAttribute('aria-busy', 'true');
      }
      return;
    }
    initSession(false, false, true);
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
    // Statements turned on this slide stay turned when it is drawn again, for example in another language.
    if (state.turned?.step === slide.stepId) node.showTurned(state.turned.ids);
    else state.turned = null;
    node.onTurn = function () {
      state.turned = { step: slide.stepId, ids: node.turnedStatements() };
      updateSlideControls();
      broadcastNotes();
    };
    node.dataset.dir = state.slideDir || 'next';
    canvas.show(node);
    node.showPart(Number(state.session.slidePart) || 0);
    node.enterSlide();
    state.slideNode = node;
  }

  /* The pictures of the slide before, this one and the next two are fetched and decoded in advance and held, so a
     slide never waits for its pictures. Meanwhile, from the start screen on, the pictures of the rest of the course
     are fetched one by one when the page has time: all xPED illustrations, which the browser keeps in its cache, and
     the next uploaded pictures, which this page keeps in memory, as far as BROWSED_UPLOADS. With data saving on,
     only the next slide is prepared. Nothing is fetched any more once the session has ended. */
  var BROWSED_UPLOADS = 40;
  var pictures = View.preloader(setMediaSource);
  var browsedPictures = false;
  function preparePictures(idx) {
    var saving = !!(navigator.connection && navigator.connection.saveData);
    var near = saving ? [idx + 1] : [idx, idx + 1, idx + 2, idx - 1];
    var picturesAt = function (n) { return n >= 1 && n <= state.slides.length ? slides.picturesOf(state.slides[n - 1]) : []; };
    pictures.keep(near.reduce(function (urls, n) { return urls.concat(picturesAt(n)); }, []));
    if (saving || browsedPictures) return;
    browsedPictures = true;
    var later = [];
    for (var n = idx + 3; n <= state.slides.length; n++) later = later.concat(picturesAt(n));
    for (var m = 1; m < idx - 1; m++) later = later.concat(picturesAt(m));
    var uploads = 0;
    pictures.browse(later.filter(function (url) { return url.startsWith('/static/') || ++uploads <= BROWSED_UPLOADS; }));
  }
  function stopPictures() {
    pictures.stop();
    browsedPictures = false;
  }

  function renderAll() {
    if (!state.session) return;
    var idx = Number(state.session.currentSlideIndex) || 0;
    var slide = currentSlide();
    var isEnded = state.session.status === 'ended';

    // After the end the header names the course, not the last slide.
    stationPillEl.textContent = isEnded ? courseTitle() : slide ? (loc(slide.moduleTitle) || state.expedition.title) : slides.roomText('presenter.brandTitle');
    window.XpedInline.paint(stationPillEl, isEnded ? state.expedition?.startPage?.title : slide?.moduleTitle, presentedLanguage(), courseLang());
    stationPillEl.dataset.domain = slide && !isEnded ? (slide.domain || 'general') : 'general';
    // A code that appears is shown for a moment and then steps aside (see tuckCodeLater).
    var codeShown = !(idx === 0 || isEnded);
    if (codeShown && joinPillEl.hidden) {
      joinPillEl.classList.remove('is-tucked');
      tuckCodeLater();
    }
    joinPillEl.hidden = !codeShown;
    joinCodeMiniEl.textContent = View.formatCode(state.session.code);
    // The start screen already counts the participants below the QR code.
    participantPillEl.hidden = idx === 0 || isEnded;
    // The bar above the slide is read by the room as well.
    participantPillEl.textContent = slides.roomText('presenter.participantsShort', { count: state.participantCount });
    slideCounterEl.hidden = isEnded;
    slideCounterEl.textContent = idx === 0 ? slides.roomText('presenter.lobbyLabel') : (idx + ' / ' + state.slides.length);

    btnPrev.disabled = idx <= 0 || isEnded;
    btnPrev.hidden = btnNext.hidden = btnNotes.hidden = isEnded;
    if (isEnded) clearProjection();

    var can = View.controls(slide, state.session, state.participantCount);
    btnResults.hidden = !can.results;
    btnResults.setAttribute('aria-pressed', String(!!state.session.resultsVisible));
    setLabel(btnResults, state.session.resultsVisible
      ? uiText('presenter.hideResults')
      : uiText('presenter.showResultsCount', { count: state.answeredCount }));

    btnReveal.hidden = !can.reveal;
    btnReveal.setAttribute('aria-pressed', String(!!state.session.revealCorrect));
    setLabel(btnReveal, state.session.revealCorrect ? uiText('presenter.hideAnswer') : uiText('presenter.revealAnswer'));

    var one = !!state.session.spotlightSessionId;
    balanceSwitch.hidden = !can.balance;
    btnGroup.setAttribute('aria-pressed', String(!one && !!state.session.resultsVisible));
    btnSpotlight.setAttribute('aria-pressed', String(one));
    btnAnother.hidden = !can.another;
    btnAnother.disabled = state.participantCount < 2;
    btnSpotlight.disabled = !can.pick;
    if (btnSpotlight.disabled) btnSpotlight.title = uiText('presenter.nobodyYet');
    else setLabel(btnSpotlight, uiText('presenter.spotlightActive'));

    btnLock.hidden = !can.lock;
    btnLock.setAttribute('aria-pressed', String(can.closed));
    setLabel(btnLock, can.closed ? uiText('presenter.unlockVoting') : uiText('presenter.lockVoting'));
    // Closed by the right answer rather than by hand: the button says why.
    if (can.closed && !state.session.votingLocked) btnLock.title = uiText('presenter.closedByAnswer') + ' (L)';
    btnEnd.hidden = isEnded;
    btnQr.hidden = isEnded;

    if (!isEnded) renderNotes(slide);

    if (isEnded && !connectionEl.hidden) {
      state.misses = 0;
      connectionEl.hidden = true;
    }

    renderGroupChoice(idx === 0 && !isEnded);
    renderStage(slide, idx, isEnded);
    updateSlideControls();
    fitDock();
    sayCounts();
  }

  function updateSlideControls() {
    // The final slide can have another part or page of answers. Only the rendered slide knows.
    var action = state.slideNode?.motionAction();
    slides.motionControl(btnMotion, action);
    var next = View.step(state.session, state.slides.length, state.slideNode, 1, !leader);
    slides.nextControl(btnNext, next, state.slideNode?.waiting(), endDialog);
    // The answer can be hidden, withdrawn or moved off screen while its dialog is open.
    if (expandedCard && (!state.session.resultsVisible || (state.session.hiddenReflections || []).includes(expandedCard.id)
      || !expandedCard.stillShown())) clearCard();
  }

  function renderNotes(slide) {
    // The notes in the language of the slides, or in the course's language until they are translated.
    var shown = slide ? window.XpedElearningModel.notesIn(slide.presenterNotes, presentedLanguage(), courseLang()) : { text: '' };
    var notes = shown.text || (slide ? uiText('presenter.noNotesForSlide') : uiText('presenter.lobbyNotes'));
    if (shown.text) notesBody.lang = shown.lang;
    else notesBody.removeAttribute('lang');
    View.showNotes(notesBody, notes, state.session, null, slide?.presenterNotes?._format?.[shown.lang]);
  }

  /* The bar is one row. When the buttons need more room than there is, labels make way step by step and
     their icon and tooltip stay: tools, closing answers, leaving, (everything closer together),
     ending the session, choosing for the balance. */
  var dock = doc.getElementById('xp-dock');
  var LAST_FIT = 6;
  var fit = 0;
  var fitSlide = -1;
  // A label that made way stays away on this slide, so no button jumps while people answer.
  function fitDock() {
    var now = state.session ? Number(state.session.currentSlideIndex) || 0 : 0;
    if (now !== fitSlide) { fitSlide = now; fit = 0; }
    for (var level = Math.max(fit, window.innerWidth > 1900 ? 0 : 1); level <= LAST_FIT; level++) {
      dock.dataset.fit = String(level);
      // The right margin belongs to the bar as well, so the last button may not stand in it.
      var edge = dock.getBoundingClientRect().right - parseFloat(getComputedStyle(dock).paddingRight);
      if (dock.lastElementChild.getBoundingClientRect().right <= edge + 1 && dock.scrollWidth <= dock.clientWidth) break;
    }
    fit = Math.min(level, LAST_FIT);
  }
  function fitAgain() { fit = 0; fitDock(); }
  var dockWidth = 0;
  var fitFrame = 0;
  new ResizeObserver(function () {
    if (dock.clientWidth === dockWidth) return;
    dockWidth = dock.clientWidth;
    // Fitting changes the bar it watches; in the next frame, so Safari does not report a loop of resizes.
    cancelAnimationFrame(fitFrame);
    fitFrame = requestAnimationFrame(fitAgain);
  }).observe(dock);
  if (doc.fonts && doc.fonts.ready) doc.fonts.ready.then(fitAgain);

  /* On the slides the join code steps aside two seconds after it appears, so the room looks at the slide. Pointing at
     its place shows it again until two seconds after the pointer leaves. A new slide leaves it away; the start screen
     and "QR-code" always show the code to latecomers. */
  var TUCK_AFTER = 2000;
  var tuckTimer = 0;
  function tuckCodeLater() {
    clearTimeout(tuckTimer);
    tuckTimer = setTimeout(function () { joinPillEl.classList.add('is-tucked'); }, TUCK_AFTER);
  }
  // A long module name ends in "…"; pointing at it shows the whole name, and only then.
  stationPillEl.addEventListener('mouseenter', function () {
    if (stationPillEl.scrollWidth > stationPillEl.clientWidth) stationPillEl.title = stationPillEl.textContent;
    else stationPillEl.removeAttribute('title');
  });
  joinPillEl.addEventListener('mouseenter', function () {
    clearTimeout(tuckTimer);
    joinPillEl.classList.remove('is-tucked');
  });
  joinPillEl.addEventListener('mouseleave', tuckCodeLater);

  // Choosing the group is part of getting ready: the answers of this meeting go to that group.
  function renderGroupChoice(inLobby) {
    // Before the first slide there are no question buttons, so the bar is one row.
    dock.classList.toggle('is-start', inLobby);
    var groups = (state.expedition && state.expedition.groups) || [];
    groupChoice.hidden = !inLobby;
    if (groupChoice.hidden) return;
    var wanted = groups.map(function (group) { return group.slug; }).join('|');
    if (groupSelect.dataset.groups !== wanted) {
      groupSelect.dataset.groups = wanted;
      groupSelect.replaceChildren(new Option(uiText('presenter.noGroup'), 'default'));
      groups.forEach(function (group) { groupSelect.append(new Option(group.name, group.slug)); });
      groupSelect.append(new Option(uiText('presenter.newGroup'), '+'));
    }
    var known = groups.some(function (group) { return group.slug === state.session.cohort; });
    var value = known ? state.session.cohort : 'default';
    if (groupSelect.value === value || groupSelect.value === '+') return;
    groupSelect.value = value;
    window.Xped.ux.refreshEnhancedSelect(groupSelect);
  }

  function courseTitle() {
    var expedition = state.expedition || {};
    return loc(expedition.startPage && expedition.startPage.title) || expedition.title || slides.roomText('presenter.brandTitle');
  }

  // The stage is drawn again only for another slide. Results, answers and the other
  // switches change the cards that are already there, so nothing jumps and open sources stay open.
  function stageKeyOf(idx, isEnded) {
    return [isEnded ? 'ended' : 'open', idx, isEnded && state.expedition && state.expedition.storesAnswers ? 1 : 0, presentedLanguage()].join('|');
  }
  function renderStage(slide, idx, isEnded) {
    var key = stageKeyOf(idx, isEnded);
    if (key !== state.stageKey) {
      var announced = state.stageKey.split('|').slice(0, 2).join('|') !== key.split('|').slice(0, 2).join('|');
      state.stageKey = key;
      state.slideNode = null;
      state.sharedParts = '';
      state.sharedPages = '';
      if (isEnded) renderEnded();
      else if (idx === 0 || !slide) renderLobby();
      else renderSlide(slide);
      if (isEnded) stopPictures();
      else preparePictures(idx);
      if (announced) {
        announce(isEnded ? uiText('presenter.sessionEndedTitle') : idx === 0 || !slide ? uiText('presenter.lobbyLabel')
          : uiText('presenter.slideAnnounce', { n: idx, total: state.slides.length, title: loc(slide.title) || loc(slide.moduleTitle) }));
        sayCounts(true);
      }
      return;
    }
    var node = state.slideNode;
    if (node) {
      var part = Math.min(node.partCount() - 1, Number(state.session.slidePart) || 0);
      if (part !== node.currentPart()) node.showPart(part);
      // The first beamer decides the pages of written answers; another beamer of this course shows the same pages.
      node.useCardPages(leader ? null : storedPages());
      node.updatePolls(pollView());
    }
    var lobby = stageEl.querySelector('.xp-lobby');
    if (lobby) lobby.updateCount(state.participantCount);
  }

  function storedPages() {
    var pages = state.session.cardPages;
    var here = pages && pages.slide === (Number(state.session.currentSlideIndex) || 0) && pages.part === (Number(state.session.slidePart) || 0);
    return here && Array.isArray(pages.starts) ? pages.starts : null;
  }

  // Only a new slide is read out; answers that come in change the stage without a word.
  function announce(text) {
    announcer.textContent = '';
    setTimeout(function () { announcer.textContent = text; }, 60);
  }

  /* The counts change while people join and answer. A screen reader hears them in a quiet moment: at most once
     every few seconds, and only when they changed since it last heard them. A new slide starts counting again
     without a word, as the slide itself is read out. */
  var SAY_COUNTS_EVERY = 5000;
  var countsSaid = '';
  var countsAt = 0;
  var countsTimer = 0;
  function sayCounts(quietly) {
    clearTimeout(countsTimer);
    if (quietly && liveStatusEl.textContent === countsSaid) sayLive('');
    if (!state.session || state.session.status === 'ended') return;
    var slide = currentSlide();
    var people = uiText('presenter.participantsShort', { count: state.participantCount });
    var text = slide && slide.hasInteractive ? people + ', ' + uiText('presenter.answersCount', { count: state.answeredCount }) : people;
    if (quietly) countsSaid = text;
    if (text === countsSaid) return;
    var wait = countsAt + SAY_COUNTS_EVERY - Date.now();
    if (wait > 0) {
      countsTimer = setTimeout(sayCounts, wait);
      return;
    }
    countsSaid = text;
    countsAt = Date.now();
    sayLive(text);
  }
  function sayLive(text) { liveStatusEl.textContent = text; }

  function clearCard() {
    expandedCard = null;
    doc.getElementById('xp-card-dialog-title').textContent = '';
    doc.getElementById('xp-card-dialog-text').textContent = '';
    if (cardDialog.open) cardDialog.close();
  }
  cardDialog.addEventListener('close', function () { if (!cardDialog.open) clearCard(); });

  function clearQrModal() {
    qrDialogBody.replaceChildren();
    doc.getElementById('xp-qr-dialog-title').textContent = '';
    if (qrDialog.open) qrDialog.close();
  }

  function clearProjection() {
    clearCard();
    clearQrModal();
    if (endDialog.open) endDialog.close();
    notesDrawer.hidden = true;
    btnNotes.setAttribute('aria-pressed', 'false');
    notesBody.replaceChildren();
    delete notesBody.dataset.notes;
  }

  function openQrModal() {
    if (!state.session || state.session.status === 'ended') return;
    // The room reads this dialog, so it speaks the language of the slides.
    var title = doc.getElementById('xp-qr-dialog-title');
    title.textContent = slides.scanHeading();
    window.XpedInline.paint(title, state.expedition?.startPage?.scanToJoin, presentedLanguage(), courseLang());
    qrDialogBody.replaceChildren.apply(qrDialogBody, slides.joinParts(state.session.code));
    if (!qrDialog.open) qrDialog.showModal();
  }

  function playMotion() {
    if (!state.slideNode?.motionAction()) return;
    state.slideNode.playMotion();
    updateSlideControls();
    fitDock();
    broadcastNotes();
  }
  btnMotion.addEventListener('click', playMotion);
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
  groupSelect.addEventListener('change', function () {
    if (groupSelect.value === '+') newGroupDialog.showModal();
    else patchSession({ cohort: groupSelect.value });
  });
  var newGroupDialog = doc.getElementById('xp-group-dialog');
  var newGroupForm = doc.getElementById('xp-group-form');
  newGroupDialog.addEventListener('close', function () {
    newGroupForm.reset();
    doc.getElementById('xp-group-error').hidden = true;
    if (groupSelect.value !== '+') return;
    groupSelect.value = 'default';
    if (state.session) renderGroupChoice(!(Number(state.session.currentSlideIndex) || 0));
    window.Xped.ux.refreshEnhancedSelect(groupSelect);
  });
  newGroupForm.addEventListener('submit', async function (event) {
    event.preventDefault();
    var generation = state.generation;
    var button = newGroupForm.querySelector('[type=submit]');
    button.disabled = true;
    try {
      var resp = await state.client.authFetch('/api/elearning/expeditions/' + encodeURIComponent(expeditionId) + '/groups', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ add: doc.getElementById('xp-group-name').value.trim() }) });
      var result = await resp.json().catch(function () { return {}; });
      if (generation !== state.generation) return;
      if (!resp.ok) throw new Error(result.error ? uiText(result.error) : uiText('presenter.updateFailed'));
      state.expedition.groups = result.groups.filter(function (group) { return !group.archived && !group.mergedInto; });
      groupSelect.value = 'default';
      newGroupDialog.close();
      patchSession({ cohort: result.added.slug });
    } catch (err) {
      if (generation !== state.generation) return;
      doc.getElementById('xp-group-error').textContent = err.message;
      doc.getElementById('xp-group-error').hidden = false;
    } finally {
      if (generation === state.generation) button.disabled = false;
    }
  });
  btnAnother.addEventListener('click', pickParticipant);
  btnLock.addEventListener('click', function () {
    patchSession(View.lockChange(currentSlide(), state.session));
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
    window.open('/expedities/' + encodeURIComponent(expeditionId) + '/presentator', 'xped-presenter-notes', 'width=1280,height=800');
  });
  btnFullscreen.addEventListener('click', function () {
    if (!doc.fullscreenElement) doc.documentElement.requestFullscreen().catch(function () {});
    else doc.exitFullscreen().catch(function () {});
  });

  /* In full screen the buttons step away after a few seconds without the mouse, so the room sees only the slide and
     the bar with the code. Moving the mouse or pressing Tab brings them back; the keys of a clicker do not. They
     stay while the pointer is on them, or a dialog or list is open. */
  var IDLE_AFTER = 3000;
  var idleTimer = 0;
  var navigatingWithTab = false;
  function wake() {
    clearTimeout(idleTimer);
    doc.body.classList.remove('is-idle');
    if (doc.fullscreenElement) idleTimer = setTimeout(rest, IDLE_AFTER);
  }
  function rest() {
    if (!doc.fullscreenElement) return;
    // Let keyboard users pause on a control. Leaving the dock starts a fresh idle timer.
    if (navigatingWithTab && dock.contains(doc.activeElement)) return;
    if (dock.matches(':hover') || doc.querySelector('dialog[open], .app-select-menu.visible')) return wake();
    // A pointer click may leave the last button focused as the toolbar hides.
    if (dock.contains(doc.activeElement)) stageEl.focus({ preventScroll: true });
    doc.body.classList.add('is-idle');
  }
  doc.addEventListener('fullscreenchange', wake);
  dock.addEventListener('focusout', function (event) { if (!dock.contains(event.relatedTarget)) wake(); });
  doc.addEventListener('mousemove', wake, { passive: true });
  doc.addEventListener('pointerdown', function () {
    navigatingWithTab = false;
    wake();
  }, { passive: true });
  doc.addEventListener('keydown', function (event) {
    if (event.key === 'Tab') {
      navigatingWithTab = true;
      wake();
    }
  }, true);
  // Ending stops the session for everyone in the room, so it always asks first.
  function askEnd(fromNext) {
    if (!state.session || state.session.status === 'ended' || endDialog.open) return;
    endDialog.toggleAttribute('data-from-next', fromNext);
    endDialog.showModal();
  }
  btnEnd.addEventListener('click', function () { askEnd(false); });
  doc.getElementById('xp-end-confirm').addEventListener('click', function () {
    if (!endDialog.open || endDialog.hasAttribute('data-closing')) return;
    Icons.closeDialogAnimated(endDialog);
    patchSession({ status: 'ended' });
  });

  doc.addEventListener('keydown', function (event) {
    if (!state.session || !View.presenterShortcut(event)) return;
    if (event.key === 'ArrowRight' || event.key === 'PageDown' || event.key === ' ') { event.preventDefault(); navigateSlide(1); }
    else if (event.key === 'ArrowLeft' || event.key === 'PageUp') { event.preventDefault(); navigateSlide(-1); }
    else if (event.key === 'Home') { event.preventDefault(); jumpTo(1); }
    else if (event.key === 'End') { event.preventDefault(); jumpTo(state.slides.length); }
    else if (event.key === 'p' || event.key === 'P') playMotion();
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
      if (!btnLock.hidden) patchSession(View.lockChange(currentSlide(), state.session));
    } else if (event.key === 'b' || event.key === 'B') {
      var sources = stageEl.querySelector('.xped-sources-summary');
      if (sources) sources.click();
    } else if (event.key === '?') {
      keysDialog.showModal();
    } else if (event.key === 'q' || event.key === 'Q') {
      if (!btnQr.hidden) openQrModal();
    } else if (event.key === 'n' || event.key === 'N') {
      if (!btnNotes.hidden) btnNotes.click();
    } else if (event.key === 'f' || event.key === 'F') {
      btnFullscreen.click();
    }
  });

  // A slide is divided by measuring its text, so the letters it is drawn in have to be there first: also the bold
  // letters the start screen does not use yet, or a later slide would change its letters while it is shown.
  var SLIDE_FACES = ['400 24px "General Sans"', '700 24px "General Sans"', '700 24px Nohemi'];
  function fontsReady() {
    if (!doc.fonts || !doc.fonts.ready) return Promise.resolve();
    var faces = SLIDE_FACES.map(function (face) { return doc.fonts.load(face).catch(function () {}); });
    return Promise.race([Promise.all(faces).then(function () { return doc.fonts.ready; }), new Promise(function (resolve) { setTimeout(resolve, 3000); })]);
  }

  function showProblem(text, canRetry) {
    stopPolling();
    loadingEl.hidden = false;
    shellEl.hidden = true;
    loadingText.hidden = true;
    problemEl.hidden = false;
    problemEl.querySelector('.ac-notice-text').textContent = text;
    retryEl.hidden = !canRetry;
    signinEl.hidden = canRetry;
    if (canRetry) retryEl.focus({ preventScroll: true });
  }
  function signInAgain() {
    resetSessionWork();
    showProblem(uiText('presenter.signInAgain'), false);
  }

  /* Opening the beamer resumes the running session or starts the next one. Reloaded after its session ended, it
     shows that closing card again; `again` ("Nieuwe sessie starten") starts the next session. */
  async function initSession(forceNew, accountChanged, again) {
    if (state.starting && !accountChanged) return;
    state.startsAgain = !!again;
    var keepEnded = keepEndedOnce && !again;
    var ended = !accountChanged && state.session && state.session.status === 'ended' ? state.session : null;
    resetSessionWork();
    var generation = state.generation;
    state.starting = true;
    loadingEl.hidden = false;
    shellEl.hidden = true;
    loadingText.hidden = false;
    problemEl.hidden = true;
    loadingText.textContent = uiText('presenter.starting');
    try {
      var resp = await state.client.authFetch('/api/elearning/expeditions/' + encodeURIComponent(expeditionId) + '/live-sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          forceNew: !!forceNew, keepEnded: keepEnded,
          initialLanguage: ['nl', 'de'].includes(launchLanguage) ? launchLanguage : ended?.language || i18n.language,
        }),
      });
      // A server that is restarting answers with a page, not with JSON.
      var data = await resp.json().catch(function () { return {}; });
      if (generation !== state.generation) return;
      if (resp.status === 401) return signInAgain();
      if (!resp.ok) {
        throw Object.assign(new Error(data.error && resp.status < 500 && resp.status !== 429 ? uiText(data.error) : uiText('presenter.startFailed')), { shown: true });
      }
      await fontsReady();
      if (generation !== state.generation) return;
      state.session = data.session;
      if (launchLanguage) {
        // A refresh follows the running meeting, even if another projector has since changed the language.
        launchLanguage = '';
        var current = new URL(location.href);
        current.searchParams.delete('lang');
        history.replaceState(history.state, '', current);
      }
      state.slides = data.slides || [];
      state.expedition = data.expedition || {};
      window.XpedBalance.setCategories(state.expedition.theme?.categories);
      state.courseVersion = data.courseVersion || '';
      state.etag = '';
      state.stageKey = '';
      state.sharedParts = '';
      state.sharedPages = '';
      state.slideDir = 'still';
      state.appliedSeq = ++state.requestSeq;
      state.askedLanguage = state.session.language || '';
      keepEndedOnce = false;
      if (state.session.status !== 'ended') rememberEnded(false);
      loadingEl.hidden = true;
      shellEl.hidden = false;
      // The session is on the screen: its closing card's "Nieuwe sessie starten" works from now on.
      state.starting = false;
      renderAll();
      leadMeeting();
      askLanguage();
      startPolling();
      await pollState();
    } catch (err) {
      if (generation === state.generation) {
        // The presenter notes tab can ask the projector to retry this meeting's restart.
        state.session = ended;
        if (ended) leadMeeting();
        showProblem(err && err.shown ? err.message : uiText('presenter.startFailed'), true);
      }
    } finally {
      if (generation === state.generation) state.starting = false;
    }
  }
  retryEl.addEventListener('click', function () { initSession(false, false, state.startsAgain); });

  try {
    var auth = window.Xped.bootstrap.getAuth();
    state.client = window.Xped.auth.createAuthClient(auth);
    window.Xped.bootstrap.onAuthStateReady(auth, function (user) {
      if (!user || !user.emailVerified) {
        resetSessionWork();
        state.accountUid = '';
        loadingEl.hidden = false;
        shellEl.hidden = true;
        problemEl.hidden = true;
        loadingText.hidden = false;
        signinEl.hidden = false;
        loadingText.textContent = uiText('presenter.signInPrompt');
        return;
      }
      signinEl.hidden = true;
      if (state.accountUid !== user.uid) {
        state.accountUid = user.uid;
        initSession(false, true);
      }
    });
  } catch (_) {
    loadingText.textContent = uiText('presenter.authUnavailable');
  }
})();
