(function () {
  'use strict';

  var doc = document;
  var i18n = window.Xped && window.Xped.i18n ? window.Xped.i18n : { language: 'nl', t: function (k) { return k; } };
  var uiText = i18n.t;
  var Model = window.XpedElearningModel;
  var Blocks = window.XpedElearningBlocks;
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
    stageDataKey: '',
    busy: false,
    slideDir: 'next',
    prevBalance: null,
  };

  var channel = typeof BroadcastChannel === 'function'
    ? new BroadcastChannel('xped-presenter-' + expeditionId)
    : null;

  function el(tag, className, text) {
    var node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function loc(val) {
    var courseLang = (state.expedition && state.expedition.defaultLanguage) || 'nl';
    return Model.getLocalized(val, i18n.language || courseLang, courseLang);
  }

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

  function setLabel(button, text) {
    button.querySelector('.xp-dock-label').textContent = text;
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
      canSpotlight: !btnSpotlight.hidden && !btnSpotlight.disabled,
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
        if (msg.action === 'toggleSpotlight' && !btnSpotlight.hidden && !btnSpotlight.disabled) toggleSpotlight();
        if (msg.action === 'showQR') openQrModal();
      }
    });
  }

  async function patchSession(patch) {
    if (!state.session || state.busy) return;
    state.busy = true;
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
      applyPresenterState(data, seq);
    } catch (err) {
      if (window.Xped && window.Xped.ux) window.Xped.ux.toast(err.message, { type: 'error' });
    } finally {
      state.busy = false;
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
      if (seq < state.appliedSeq) return true;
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
    var cur = Number(state.session.currentSlideIndex) || 0;
    var target = Math.max(0, Math.min(state.slides.length, cur + delta));
    if (target === cur) return;
    state.slideDir = delta < 0 ? 'prev' : 'next';
    state.prevBalance = null;
    patchSession({ currentSlideIndex: target });
  }

  function toggleSpotlight() {
    if (!state.session) return;
    if (state.session.spotlightSessionId) {
      patchSession({ spotlightSessionId: '' });
    } else {
      patchSession({ pickRandomSpotlight: true });
    }
  }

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
    right.append(el('h2', 'xp-qr-heading', uiText('presenter.scanToJoin')));
    var qrBox = el('div', 'xp-qr-box');
    qrBox.append(window.XpedElearningQR.createSvgElement(joinUrl()));
    right.append(qrBox);
    right.append(el('p', 'xp-qr-url', location.host + '/doe-mee'));
    right.append(codeBox('xp-qr-code-big'));
    var liveCount = el('div', 'xp-lobby-live-count');
    liveCount.append(el('span', 'xp-live-dot'), el('span', 'xp-lobby-count-text', uiText('presenter.participantsJoined', { count: state.participantCount })));
    right.append(liveCount);

    wrap.append(left, right);
    stageEl.replaceChildren(wrap);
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
    stageEl.replaceChildren(wrap);
  }

  function renderLivePoll(blk, agg) {
    var card = el('div', 'xp-live-chart-card');
    card.dataset.blockId = blk.id;
    var head = el('div', 'xp-live-chart-head');
    var qText = loc(blk.data.question || blk.data.statement || blk.data.prompt || blk.data.title);
    if (qText) head.append(el('h2', 'xp-live-question', qText));
    var countBadge = el('span', 'xp-vote-pill', uiText('presenter.answersReceived', { count: (agg && agg.count) || 0 }));
    head.append(countBadge);
    card.append(head);

    if (!state.session.resultsVisible) {
      var waiting = el('div', 'xp-live-hidden');
      waiting.append(
        el('p', 'xp-live-hidden-title', uiText('presenter.votingOpen')),
        el('p', 'xp-live-hidden-sub', uiText('presenter.pressRToShow')),
      );
      card.append(waiting);
      return card;
    }

    var btype = blk.type;
    if (btype === 'mcq' || btype === 'myth_fact') {
      var counts = (agg && agg.counts) || {};
      var total = Object.keys(counts).reduce(function (sum, k) { return sum + (counts[k] || 0); }, 0) || 1;
      var entries = btype === 'myth_fact'
        ? [
          { id: 'myth', label: uiText('presenter.myth'), isCorrect: (blk.data.correctAnswer || 'myth') === 'myth' },
          { id: 'fact', label: uiText('presenter.fact'), isCorrect: blk.data.correctAnswer === 'fact' },
        ]
        : (blk.data.options || []).map(function (o) {
          return { id: o.id, label: loc(o.label), isCorrect: !!o.isCorrect && blk.data.graded !== false };
        });

      var bars = el('div', 'xp-bars');
      entries.forEach(function (entry, idx) {
        var n = counts[entry.id] || 0;
        var pct = agg && agg.count ? Math.round((n / total) * 100) : 0;
        var row = el('div', 'xp-bar-row' + (state.session.revealCorrect && entry.isCorrect ? ' is-correct' : ''));
        row.dataset.tone = String(idx % 4);
        var meta = el('div', 'xp-bar-meta');
        meta.append(el('span', 'xp-bar-label', entry.label));
        meta.append(el('span', 'xp-bar-val', n + ' (' + pct + '%)'));
        var prog = el('progress', 'xp-bar-progress');
        prog.max = 100;
        prog.value = pct;
        row.append(meta, prog);
        bars.append(row);
      });
      card.append(bars);

      if (state.session.revealCorrect) {
        var expl = loc(blk.data.explanation);
        if (expl) card.append(el('p', 'xp-live-explanation', expl));
      }
    } else if (btype === 'scale') {
      var min = Number(blk.data.min != null ? blk.data.min : 0);
      var max = Number(blk.data.max != null ? blk.data.max : 10);
      var buckets = (agg && agg.buckets) || {};
      var maxCount = Math.max.apply(null, Object.values(buckets).concat([1]));
      if (agg && agg.average != null) {
        card.append(el('div', 'xp-scale-avg', uiText('presenter.groupAverage', { value: String(agg.average).replace('.', ',') })));
      }
      var grid = el('div', 'xp-scale-bars');
      for (var v = min; v <= max; v++) {
        var c = buckets[String(v)] || 0;
        var col = el('div', 'xp-scale-col');
        col.append(el('span', 'xp-scale-count', c ? String(c) : ''));
        var p = el('progress', 'xp-scale-progress');
        p.max = maxCount;
        p.value = c;
        col.append(p, el('span', 'xp-scale-tick', String(v)));
        grid.append(col);
      }
      card.append(grid);
      var ends = el('div', 'xp-scale-ends');
      ends.append(el('span', '', loc(blk.data.minLabel)), el('span', '', loc(blk.data.maxLabel)));
      card.append(ends);
    } else if (btype === 'wordcloud') {
      var words = (agg && agg.words) || [];
      var cloud = el('div', 'xp-wordcloud');
      if (!words.length) {
        cloud.append(el('p', 'xp-live-empty', uiText('presenter.waitingForWords')));
      } else {
        var topCount = Math.max(1, words[0].count || 1);
        words.slice(0, 28).forEach(function (item, idx) {
          var ratio = item.count / topCount;
          var weight = ratio > 0.75 ? '4' : ratio > 0.45 ? '3' : ratio > 0.25 ? '2' : '1';
          var chip = el('span', 'xp-cloud-word', item.word);
          chip.dataset.weight = weight;
          chip.dataset.tone = String(idx % 4);
          cloud.append(chip);
        });
      }
      card.append(cloud);
    } else if (btype === 'balance_scale') {
      card.append(renderLiveBalance(blk, agg));
    } else if (btype === 'ranking') {
      var scores = (agg && agg.scores) || {};
      var items = (blk.data.items || []).slice().sort(function (a, b) {
        return (scores[b.id] || 0) - (scores[a.id] || 0);
      });
      var topScore = Math.max(1, scores[items[0] && items[0].id] || 1);
      var rList = el('ol', 'xp-rank-list');
      items.forEach(function (item, idx) {
        var sc = scores[item.id] || 0;
        var li = el('li', 'xp-rank-row');
        var meta = el('div', 'xp-bar-meta');
        meta.append(el('span', 'xp-bar-label', (idx + 1) + '. ' + loc(item.label)));
        meta.append(el('span', 'xp-bar-val', String(sc)));
        var prog = el('progress', 'xp-bar-progress');
        prog.max = topScore;
        prog.value = sc;
        li.append(meta, prog);
        rList.append(li);
      });
      card.append(rList);
    } else if (btype === 'reflection') {
      var cardsWrap = el('div', 'xp-reflection-grid');
      var list = (agg && agg.items) || [];
      if (!list.length) {
        cardsWrap.append(el('p', 'xp-live-empty', uiText('presenter.waitingForAnswers')));
      } else {
        list.forEach(function (item) {
          var note = el('article', 'xp-reflection-card' + (item.hidden ? ' is-hidden' : ''));
          note.append(el('p', '', item.text));
          var hideBtn = el('button', 'xp-hide-reflection', item.hidden ? uiText('presenter.showCard') : uiText('presenter.hideCard'));
          hideBtn.type = 'button';
          hideBtn.addEventListener('click', function () {
            patchSession({ toggleHideReflection: item.id });
          });
          note.append(hideBtn);
          cardsWrap.append(note);
        });
      }
      card.append(cardsWrap);
    } else if (btype === 'mini_plan') {
      var countsMap = (agg && agg.counts) || {};
      var goals = blk.data.suggestions || blk.data.goals || [];
      var maxG = Math.max.apply(null, Object.values(countsMap).concat([1]));
      var gBars = el('div', 'xp-bars');
      goals.forEach(function (g, idx) {
        var n = countsMap[g.id] || 0;
        var row = el('div', 'xp-bar-row');
        row.dataset.tone = String(idx % 4);
        var meta = el('div', 'xp-bar-meta');
        meta.append(el('span', 'xp-bar-label', loc(g.label)));
        meta.append(el('span', 'xp-bar-val', String(n)));
        var prog = el('progress', 'xp-bar-progress');
        prog.max = maxG;
        prog.value = n;
        row.append(meta, prog);
        gBars.append(row);
      });
      card.append(gBars);
      if (agg && agg.customGoals && agg.customGoals.length) {
        var cWrap = el('div', 'xp-custom-goals');
        agg.customGoals.forEach(function (txt) {
          cWrap.append(el('span', 'xp-cloud-word', txt));
        });
        card.append(cWrap);
      }
    }
    return card;
  }

  function levelLabel(score) {
    if (score >= 3) return uiText('presenter.levelHigh');
    if (score === 2) return uiText('presenter.levelMed');
    return uiText('presenter.levelLow');
  }

  function renderLiveBalance(blk, agg) {
    var box = el('div', 'xp-balance-stage');
    var loadScore = 0;
    var resScore = 0;
    var loadItems = [];
    var resItems = [];
    var currentScores = {};
    var isSpotlight = !!state.session.spotlightSessionId;
    var prev = state.prevBalance && state.prevBalance.blockId === blk.id ? state.prevBalance : null;

    if (isSpotlight) {
      var banner = el('div', 'xp-spotlight-banner');
      var dot = el('span', 'xp-live-dot');
      var who = state.spotlightParticipantNum
        ? uiText('presenter.spotlightActiveNum', { n: state.spotlightParticipantNum })
        : uiText('presenter.spotlightActive');
      banner.append(dot, el('strong', '', who));
      box.append(banner);
    }

    if (isSpotlight && state.spotlightAnswer && state.spotlightAnswer.blockId === blk.id && state.spotlightAnswer.value) {
      var val = state.spotlightAnswer.value;
      var factors = blk.data.factors || [];
      var weights = val._weights || {};
      factors.forEach(function (f) {
        var score = Number(val[f.id]) || 0;
        if (!score) return;
        var w = Number(weights[f.id] || f.weight || 1);
        var pts = score * w;
        var key = 'f:' + f.id;
        currentScores[key] = score;
        var changed = !!(prev && prev.scores[key] !== score);
        var entry = { key: key, label: loc(f.label), domain: f.domain || 'general', score: score, pts: pts, changed: changed };
        if (f.category === 'load') {
          loadScore += pts;
          loadItems.push(entry);
        } else {
          resScore += pts;
          resItems.push(entry);
        }
      });
      (val._custom || []).forEach(function (cf, idx) {
        var score = Number(cf.value) || 0;
        if (!score) return;
        var pts = score * (Number(cf.weight) || 1);
        var key = 'c:' + (cf.id || idx) + ':' + (cf.label || '');
        currentScores[key] = score;
        var changed = !!(prev && prev.scores[key] !== score);
        var entry = { key: key, label: cf.label || '', domain: cf.domain || 'general', score: score, pts: pts, changed: changed };
        if (cf.category === 'resource') {
          resScore += pts;
          resItems.push(entry);
        } else {
          loadScore += pts;
          loadItems.push(entry);
        }
      });
    } else if (agg) {
      loadScore = Number(agg.avgLoad) || 0;
      resScore = Number(agg.avgResource) || 0;
    }

    var diff = Math.max(-18, Math.min(18, (resScore - loadScore) * 1.6));
    var prevDiff = prev ? prev.prevDiff : diff;
    state.prevBalance = { blockId: blk.id, prevDiff: diff, scores: currentScores };

    var loadLabel = loc(blk.data.loadLabel) || uiText('presenter.load');
    var resLabel = loc(blk.data.resourceLabel) || uiText('presenter.resources');

    // Sculpted xPED SVG balance scale (consistent with the e-learning balance scale)
    var visualPanel = el('div', 'xp-balance-visual-panel');
    var statusRow = el('div', 'xp-balance-status-row');
    var loadReadout = el('span', 'xp-balance-readout is-load', loadLabel + ' ' + Math.round(loadScore));
    var stateText = loadScore > resScore
      ? uiText('presenter.balanceMoreLoad')
      : (resScore > loadScore ? uiText('presenter.balanceMoreResources') : uiText('presenter.balanceEven'));
    var midReadout = el('strong', 'xp-balance-state', stateText);
    var resReadout = el('span', 'xp-balance-readout is-resource', resLabel + ' ' + Math.round(resScore));
    statusRow.append(loadReadout, midReadout, resReadout);

    var svgWrap = el('div', 'xp-balance-svg-wrap');
    if (Blocks && typeof Blocks.renderBalanceSvg === 'function') {
      svgWrap.append(Blocks.renderBalanceSvg(
        loadScore,
        resScore,
        loadItems.map(function (it) { return { domain: it.domain, score: it.pts, changed: it.changed }; }),
        resItems.map(function (it) { return { domain: it.domain, score: it.pts, changed: it.changed }; }),
        { prevDiff: prevDiff, showPanLabels: true, loadLabel: loadLabel, resLabel: resLabel },
      ));
    }

    var legend = el('div', 'xp-balance-legend');
    [
      ['bio', uiText('presenter.domainBio')],
      ['psycho', uiText('presenter.domainPsycho')],
      ['social', uiText('presenter.domainSocial')],
    ].forEach(function (pair) {
      var item = el('span', 'xp-balance-legend-item');
      var sw = el('span', 'xp-balance-legend-dot');
      sw.dataset.domain = pair[0];
      item.append(sw, document.createTextNode(pair[1]));
      legend.append(item);
    });
    visualPanel.append(statusRow, svgWrap, legend);
    box.append(visualPanel);

    if (loadItems.length || resItems.length) {
      var cols = el('div', 'xp-balance-cols');
      function buildCol(title, items, kind) {
        var col = el('div', 'xp-balance-col is-' + kind);
        col.append(el('h3', 'xp-balance-col-title', title));
        var list = el('ul', 'xp-balance-list');
        items.forEach(function (c) {
          var li = el('li', 'xp-balance-item' + (c.changed ? ' is-just-changed' : ''));
          li.dataset.domain = c.domain;
          li.append(
            el('span', 'xp-balance-item-name', c.label),
            el('span', 'xp-balance-item-level', levelLabel(c.score)),
          );
          list.append(li);
        });
        col.append(list);
        return col;
      }
      cols.append(buildCol(loadLabel, loadItems, 'load'), buildCol(resLabel, resItems, 'resource'));
      box.append(cols);
    }
    return box;
  }

  function renderSlide(slide) {
    var frame = el('article', 'xp-slide');
    frame.dataset.domain = slide.domain || 'general';
    frame.dataset.layout = slide.slideLayout || 'standard';
    frame.dataset.dir = state.slideDir || 'next';

    var slideTitle = loc(slide.title);
    if (slideTitle) {
      var hdr = el('header', 'xp-slide-header');
      hdr.append(el('h1', 'xp-slide-title', slideTitle));
      frame.append(hdr);
    }

    var contentGrid = el('div', 'xp-slide-content');
    var courseLang = (state.expedition && state.expedition.defaultLanguage) || 'nl';
    var renderLang = i18n.language || courseLang;

    (slide.blocks || []).forEach(function (blk) {
      var isInteractive = ['mcq', 'myth_fact', 'scale', 'wordcloud', 'ranking', 'reflection', 'balance_scale', 'mini_plan'].includes(blk.type);
      if (isInteractive) {
        contentGrid.append(renderLivePoll(blk, state.aggregates[blk.id]));
      } else if (blk.type === 'stat_highlight') {
        contentGrid.append(renderStatBlock(blk));
      } else {
        var rendered = Blocks.renderBlock(blk, {
          lang: renderLang,
          defaultLang: courseLang,
          interactive: false,
          editable: false,
          assetUrl: assetUrl,
          setMediaSource: setMediaSource,
          answers: {},
          onAnswer: function () {},
          combineSources: true,
        });
        // Empty optional blocks and source lists render nothing here.
        if (rendered.classList) {
          rendered.classList.add('xp-stage-block');
          contentGrid.append(rendered);
        }
      }
    });

    frame.append(contentGrid);
    var sources = el('div', 'xp-stage-sources');
    sources.append(Blocks.renderStepSources(slide.blocks, { lang: renderLang, defaultLang: courseLang }));
    if (sources.childElementCount) frame.append(sources);
    var hasCustomSvg = (slide.blocks || []).some(function (b) {
      return b.type === 'custom_visual' && b.data && b.data.preset === 'custom-svg' && b.data.svgMarkup;
    });
    if (!hasCustomSvg) {
      var cornerMark = document.createElement('img');
      cornerMark.className = 'xp-slide-corner-logo';
      cornerMark.src = '/static/images/xped/xped-beeldmerk-kleur-96.webp';
      cornerMark.alt = '';
      cornerMark.setAttribute('aria-hidden', 'true');
      frame.append(cornerMark);
    }
    stageEl.replaceChildren(frame);
  }

  function renderStatBlock(blk) {
    var d = blk.data || {};
    var card = el('div', 'xp-stat-card');
    card.dataset.tone = d.tone || 'bio';
    card.append(el('div', 'xp-stat-value', d.value || ''));
    var prog = el('progress', 'xp-stat-bar');
    prog.max = 100;
    prog.value = Number(d.percent) || 0;
    card.append(prog);
    var headline = loc(d.headline);
    if (headline) card.append(el('h2', 'xp-stat-headline', headline));
    var caption = loc(d.caption);
    if (caption) card.append(el('p', 'xp-stat-caption', caption));
    return card;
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
      return b.type === 'myth_fact' || (b.type === 'mcq' && b.data && b.data.graded !== false);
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

    btnSpotlight.hidden = !hasBalance;
    btnSpotlight.setAttribute('aria-pressed', String(!!state.session.spotlightSessionId));
    // Nobody can be picked before the first phone has joined.
    btnSpotlight.disabled = !state.session.spotlightSessionId && !state.participantCount;
    btnSpotlight.title = btnSpotlight.disabled ? uiText('presenter.nobodyYet') : '';
    setLabel(btnSpotlight, state.session.spotlightSessionId
      ? uiText('presenter.endSpotlight')
      : uiText('presenter.pickOne'));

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

  // The stage is rebuilt (with its slide-in animation) only when what it shows changes;
  // new answers only redraw the result cards.
  function renderStage(slide, idx, isEnded) {
    var s = state.session;
    var key = [isEnded ? 'ended' : 'open', idx, s.resultsVisible ? 1 : 0, s.revealCorrect ? 1 : 0,
      s.spotlightSessionId || '', s.votingLocked ? 1 : 0, (s.hiddenReflections || []).length,
      state.expedition && state.expedition.storesAnswers ? 1 : 0].join('|');
    var dataKey = JSON.stringify([state.aggregates, state.spotlightAnswer, state.spotlightParticipantNum]);
    if (key !== state.stageKey) {
      // Only moving to another slide plays the slide-in animation.
      if (idx === state.stageIdx) state.slideDir = 'still';
      state.stageIdx = idx;
      state.stageKey = key;
      state.stageDataKey = dataKey;
      if (isEnded) renderEnded();
      else if (idx === 0 || !slide) renderLobby();
      else renderSlide(slide);
      return;
    }
    if (idx === 0 || !slide || isEnded) {
      var lobbyCount = stageEl.querySelector('.xp-lobby-count-text');
      if (lobbyCount) lobbyCount.textContent = uiText('presenter.participantsJoined', { count: state.participantCount });
      return;
    }
    if (dataKey === state.stageDataKey) return;
    state.stageDataKey = dataKey;
    (slide.blocks || []).forEach(function (blk) {
      var current = stageEl.querySelector('.xp-live-chart-card[data-block-id="' + CSS.escape(blk.id) + '"]');
      if (current) current.replaceWith(renderLivePoll(blk, state.aggregates[blk.id]));
    });
  }

  function openQrModal() {
    if (!state.session) return;
    qrDialogBody.replaceChildren();
    var box = el('div', 'xp-qr-box');
    box.append(window.XpedElearningQR.createSvgElement(joinUrl()));
    qrDialogBody.append(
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
  btnSpotlight.addEventListener('click', toggleSpotlight);
  btnLock.addEventListener('click', function () {
    patchSession({ votingLocked: !state.session.votingLocked });
  });
  btnQr.addEventListener('click', openQrModal);
  btnKeys.addEventListener('click', function () { keysDialog.showModal(); });
  doc.querySelectorAll('[data-close-dialog]').forEach(function (button) {
    button.addEventListener('click', function () { Icons.closeDialogAnimated(button.closest('dialog')); });
  });
  doc.querySelectorAll('.xp-dock-btn').forEach(function (button) {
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
      if (!btnSpotlight.hidden && !btnSpotlight.disabled) toggleSpotlight();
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
