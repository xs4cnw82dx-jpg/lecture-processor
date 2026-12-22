(function () {
  'use strict';

  var doc = document;
  var i18n = window.Xped && window.Xped.i18n ? window.Xped.i18n : { language: 'nl', t: function (k) { return k; } };
  var uiText = i18n.t;
  var el = window.Xped.dom.el;
  var SUPPORTED_LANGS = ['nl', 'de', 'en'];
  var QUESTIONS = ['mcq', 'image_choice', 'myth_fact', 'scale', 'wordcloud', 'ranking', 'reflection', 'balance_scale', 'mini_plan', 'profile_form'];
  // What this phone keeps of a session, so a reload loses nothing.
  var KEEP_TIME = 7 * 86400000;
  // Codes never use 0, 1, I or O, which people read as each other.
  var CODE_LETTERS = /^[ABCDEFGHJKLMNPQRSTUVWXYZ2-9]{6}$/;
  // The server says how long a phone waits between two questions; in a larger room, longer.
  var POLL_AFTER = 2000;

  var mainEl = doc.getElementById('xl-main');
  var codeBadge = doc.getElementById('xl-code-badge');
  var statusBar = doc.getElementById('xl-status');
  var statusText = doc.getElementById('xl-status-text');
  var statusRetry = doc.getElementById('xl-status-retry');
  var announcer = doc.getElementById('xl-announce');
  var viewer = doc.getElementById('xl-viewer');
  var viewerBody = doc.getElementById('xl-viewer-body');
  var viewerHint = doc.getElementById('xl-viewer-hint');
  var initialCode = (doc.body.dataset.liveCode || '').trim().toUpperCase();

  function read(key) {
    try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch (_) { return null; }
  }
  function write(key, value) {
    try {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch (_) { return false; }
  }

  function newPhoneId() {
    return 'lrn_' + Array.from(crypto.getRandomValues(new Uint8Array(16)), function (byte) {
      return byte.toString(16).padStart(2, '0');
    }).join('');
  }

  var state = {
    code: initialCode,
    preferredLanguage: '',
    joined: false,
    sid: '',
    legacySid: '',
    expiresAt: 0,
    persisted: false,
    data: null,
    etag: '',
    pollTimer: null,
    pollAfter: POLL_AFTER,
    retryAt: 0,
    lastRenderedKey: '',
    // Answers this phone sent, so a poll that crossed an answer cannot undo it on screen.
    localAnswers: {},
    // The last question to the server that was on its way when each answer arrived. A reply to a later
    // question without that answer comes from a server that lost it, for example after a restart.
    localAt: {},
    // Answers for the closing card, by question, in slide order.
    kept: {},
    // Text typed but not sent yet, by question.
    drafts: {},
    // The full plan, including private writing. Never use these drafts to replay a vote.
    planDrafts: {},
    // Undelivered choices stay separate from the answers counted in the room and on the closing card.
    unsent: {},
    // Answers on their way or waiting for a connection, by question.
    pending: {},
    polling: false,
    inFlight: null,
    failures: 0,
    requestSeq: 0,
    appliedSeq: 0,
    // The collection version the phone was told about when it joined. Answers are only
    // added to the course results under that version.
    consentVersion: '',
    feedbackToken: '',
    pilotSent: false,
    // The course's title and start page, kept for the closing card when the server no longer sends them.
    course: {},
  };

  function button(className, text, onClick) {
    var node = el('button', className, text);
    node.type = 'button';
    node.addEventListener('click', onClick);
    return node;
  }

  /* The drawing of a step in the language shown: its own drawing for that language, or its drawing. */
  function drawingOf(data) {
    var own = data.drawingOverrides && data.drawingOverrides[displayLanguage()];
    return own && own.svgMarkup ? own : data;
  }
  function loc(val) { return locIn(val, displayLanguage()); }
  function locIn(val, language) {
    var courseLang = state.course.defaultLanguage || 'nl';
    if (typeof val === 'string') return val;
    if (!val || typeof val !== 'object') return '';
    var order = [language, courseLang].concat(SUPPORTED_LANGS);
    for (var i = 0; i < order.length; i += 1) {
      if (String(val[order[i]] || '').trim()) return val[order[i]];
    }
    return '';
  }
  function authored(tag, className, value, shown = loc(value)) {
    var node = el(tag, className, shown);
    if (!value?._format) return node;
    var text = loc(value);
    var lang = displayLanguage(), course = state.course.defaultLanguage;
    if (text === shown) return window.XpedInline.paint(node, value, lang, course);
    return window.XpedInline.excerpt(node, text, window.XpedInline.runs(value, lang, course));
  }
  // Follow the presenter until this participant chooses. Only this meeting remembers that choice.
  function displayLanguage() {
    var course = state.course;
    var enabled = course.enabledLanguages || [];
    if (enabled.includes(state.preferredLanguage)) return state.preferredLanguage;
    var presented = state.data?.language || course.presentedLanguage;
    if (presented && enabled.includes(presented)) return presented;
    return enabled.includes(i18n.language) ? i18n.language : course.defaultLanguage || i18n.language;
  }

  var languagePicker = window.XpedParticipantLanguage.create(function (language) {
    state.preferredLanguage = language;
    remember();
    renderLiveView();
  });
  codeBadge.after(languagePicker.trigger);

  function updateLanguage() {
    var active = displayLanguage();
    languagePicker.update(state.course.enabledLanguages || [], active);
    updatePrivacyLink();
    if (doc.documentElement.lang === active) return;
    doc.documentElement.lang = active;
    doc.title = uiText('live.pageTitle') + ' · ' + uiText('presenter.brandTitle');
    doc.querySelector('.xl-live-brand strong').textContent = uiText('presenter.brandTitle');
    viewer.setAttribute('aria-label', uiText('live.showDrawing'));
    viewerHint.textContent = uiText('live.drawingWide');
    doc.getElementById('xl-viewer-close').textContent = uiText('live.closeDrawing');
    statusRetry.textContent = uiText('live.tryAgain');
    if (privacyLink) privacyLink.textContent = uiText('Privacy');
  }

  /* ---- What this phone remembers ---- */
  function keepKey() { return 'xped-live:' + state.code; }
  function deadline(saved) {
    // Older versions only recorded the last save. Use that known date once when upgrading.
    return Number(saved && (saved.expiresAt || (saved.at && saved.at + KEEP_TIME))) || 0;
  }
  function forgetOld() {
    try {
      var hasOlderMeeting = false;
      Object.keys(localStorage).filter(function (key) { return key.indexOf('xped-live:') === 0; }).forEach(function (key) {
        var saved = read(key);
        if (deadline(saved) <= Date.now()) localStorage.removeItem(key);
        else if (!saved.sid) hasOlderMeeting = true;
      });
      if (!hasOlderMeeting) localStorage.removeItem('xped_live_sid');
    } catch (_) { /* no storage */ }
  }
  function leaveLocalRecord(erased) {
    state.joined = false;
    stopPolling();
    window.location.replace('/doe-mee/' + encodeURIComponent(state.code) + (erased ? '?erased=1' : ''));
  }
  // The same participant can open a second tab. A plan's draft, personal card and
  // undelivered vote must move together. Compare with the last snapshot we read
  // or wrote, not with a draft this tab may still be in the middle of changing.
  const savedPlans = new Map();
  function planSnapshot(record, id) {
    return JSON.stringify([record.planDrafts[id], record.unsent?.[id]]);
  }
  function trackPlans(record) {
    for (const id of Object.keys(record.planDrafts || {})) savedPlans.set(id, planSnapshot(record, id));
  }
  function syncPlans(record) {
    let redraw = false;
    let updateCard = false;
    for (const [id, draft] of Object.entries(record.planDrafts || {})) {
      const snapshot = planSnapshot(record, id);
      if (savedPlans.get(id) === snapshot) continue;
      savedPlans.set(id, snapshot);
      const changed = JSON.stringify(draft) !== JSON.stringify(state.planDrafts[id]);
      if (changed) {
        state.planDrafts[id] = draft;
        if (state.data?.status === 'ended') updateCard = true;
      }
      for (const key of ['unsent', 'kept']) {
        if (record[key]?.[id]) state[key][id] = record[key][id];
        else delete state[key][id];
      }
      const pending = state.pending[id];
      if (pending && (!state.unsent[id] || pending.planRevision !== draft.revision)) {
        clearTimeout(sendTimers[id]);
        delete state.pending[id];
        pending.waiting.splice(0).forEach(resolve => resolve(false));
      }
      // Never replay an earlier opt-in after a poll, even if the server lost its votes.
      delete state.localAnswers[id];
      delete state.localAt[id];
      const block = state.data?.currentSlide?.blocks.find(blk => blk.id === id && isDetailedPlan(blk));
      if (block) {
        if (!state.unsent[id]) (state.data.myAnswers ||= {})[id] = planSubmission(block, draft);
        if (changed) redraw = true;
        else showAnswerStatus();
      }
    }
    if (redraw) {
      state.lastRenderedKey += ':changed';
      renderLiveView();
    } else if (updateCard) refreshClosingCard();
  }
  function checkRecord(checkStorage) {
    if (!state.joined) return false;
    if (checkStorage !== false && state.persisted) {
      var saved = read(keepKey());
      if (!saved || (state.sid && saved.sid && state.sid !== saved.sid)) {
        leaveLocalRecord(false);
        return false;
      }
      syncPlans(saved);
    }
    if (state.expiresAt <= Date.now()) {
      write(keepKey(), null);
      leaveLocalRecord(false);
      return false;
    }
    return true;
  }
  function watchDeadline() {
    setTimeout(checkRecord, Math.max(0, state.expiresAt - Date.now()));
  }
  function remember() {
    if (!checkRecord()) return;
    // While an older phone exchanges its credential, keep its existing record intact.
    if (state.legacySid) return;
    const saved = write(keepKey(), { expiresAt: state.expiresAt, sid: state.sid, consentVersion: state.consentVersion,
      feedbackToken: state.feedbackToken, pilotSent: state.pilotSent, preferredLanguage: state.preferredLanguage,
      planDrafts: state.planDrafts,
      kept: state.kept, drafts: state.drafts, unsent: state.unsent, course: state.course });
    // If a later write fails, we must still read the other tabs' choices.
    if (saved) {
      state.persisted = true;
      trackPlans(state);
    }
  }
  function restore() {
    var saved = read(keepKey());
    if (deadline(saved) <= Date.now()) return false;
    if (!saved.sid && saved.at) {
      try { state.legacySid = localStorage.getItem('xped_live_sid') || ''; } catch (_) { /* no storage */ }
    }
    state.sid = saved.sid || (state.legacySid ? '' : newPhoneId());
    state.expiresAt = deadline(saved);
    state.joined = true;
    state.persisted = true;
    state.consentVersion = String(saved.consentVersion || '');
    state.feedbackToken = String(saved.feedbackToken || '');
    state.pilotSent = saved.pilotSent === true;
    state.preferredLanguage = saved.preferredLanguage || '';
    state.kept = saved.kept || {};
    state.drafts = saved.drafts || {};
    state.planDrafts = saved.planDrafts || {};
    state.unsent = saved.unsent || {};
    trackPlans(saved);
    state.course = saved.course && typeof saved.course === 'object' ? saved.course : {};
    window.XpedBalance.setCategories(state.course.categories);
    watchDeadline();
    return true;
  }
  // Erasure in a second tab or in the browser's settings applies to this open copy too.
  window.addEventListener('storage', function (event) {
    if (event.key === null || event.key === keepKey()) checkRecord();
  });
  window.addEventListener('pageshow', function (event) { if (event.persisted) checkRecord(); });
  // What the closing card needs of the course: its title, its language and its start page.
  function learnCourse(data) {
    if (typeof data.title !== 'string') return;
    var start = data.startPage || {};
    state.course = {
      title: data.title,
      defaultLanguage: data.defaultLanguage || 'nl',
      presentedLanguage: data.language,
      enabledLanguages: data.enabledLanguages || [data.defaultLanguage || 'nl'],
      categories: data.categories,
      startPage: { title: start.title, heroMedia: start.heroMedia, heroMediaOverrides: start.heroMediaOverrides,
        takeaway: start.takeaway, feedback: start.feedback },
    };
  }

  /* ---- One status line at the bottom, always in the same place ---- */
  // A region that is always on the page, so a screen reader hears each change; the status line comes and goes.
  function announce(text) {
    if (!text) return;
    announcer.textContent = '';
    setTimeout(function () { announcer.textContent = text; }, 60);
  }
  /* The line has the look of the shared notices (academy-base.css): sent is a success, no connection or an answer
     that did not arrive a warning, closed answers and other news information. Sending is quiet. */
  var STATUS_TONES = { sent: 'success', offline: 'warning', failed: 'warning', refused: 'warning', busy: 'quiet' };
  statusBar.classList.add('ac-notice');
  statusRetry.className = 'xped-btn xped-btn-secondary';
  function showStatus(kind, text) {
    var changed = statusText.textContent !== (text || '');
    statusBar.hidden = !text;
    statusBar.dataset.kind = kind || '';
    statusBar.dataset.tone = STATUS_TONES[kind] || 'info';
    statusText.textContent = text || '';
    statusRetry.hidden = kind !== 'failed';
    if (changed) announce(text);
  }
  // Closed by the presenter, or while the room sees the right answer of this question.
  function isClosed(id) {
    return !!state.data.votingLocked || (state.data.closedQuestions || []).includes(id);
  }
  function closedText() {
    return state.data.revealCorrect && state.data.resultsVisible ? uiText('live.answerShown') : uiText('live.votingClosed');
  }
  // Nothing chosen or written, for example after unticking every choice: no answer, and the server keeps none.
  function given(value) {
    // The server removes a withdrawn plan, including one with only private writing.
    // Replaying it when the room reports no answer would create an endless retry.
    if (typeof value?.shareDetails === 'boolean') return !!(value.ids?.length || value.custom?.length);
    return value !== undefined && value !== null && !(Array.isArray(value) && !value.length)
      && !(typeof value === 'string' && !value.trim());
  }
  function needsRetry(id) {
    var item = state.pending[id];
    return item ? item.failed && !item.retryAt : state.unsent[id];
  }
  function showRefusal(blockId, message) {
    // A reply from a previous slide must not hide the only way to retry a vote on this one.
    // The refused question itself may still look open until the next poll.
    var retry = (state.questionIds || []).some(function (id) {
      return id !== blockId && !isClosed(id) && needsRetry(id);
    });
    if (retry) return showStatus('failed', uiText('live.retry'));
    showStatus('refused', message || uiText('live.closedUnsent'));
  }
  function showAnswerStatus() {
    // A closed question has its own line in its card; the line at the bottom is about the open ones.
    var ids = (state.questionIds || []).filter(function (id) { return !isClosed(id); });
    if (!ids.length && (state.questionIds || []).some(function (id) { return state.unsent[id]; })) {
      return showStatus('refused', uiText('live.closedUnsent'));
    }
    if (!ids.length) return (state.questionIds || []).length ? showStatus('locked', closedText()) : showStatus('', '');
    if (ids.some(needsRetry)) return showStatus('failed', uiText('live.retry'));
    if (ids.some(function (id) { return state.pending[id]; })) return showStatus('busy', uiText('live.sending'));
    var answers = state.data.myAnswers || {};
    if (state.data.currentSlide.blocks.some(function (block) {
      return block.type === 'reflection' && ids.includes(block.id) && state.drafts[block.id] !== undefined
        && state.drafts[block.id].trim() !== (answers[block.id] || '');
    })) return showStatus('note', uiText('live.draftUnsent'));
    if (ids.length === 1 && given(answers[ids[0]]) && answers[ids[0]]?.shareDetails === false) {
      return showStatus('sent', uiText('takeHome.mini.sent'));
    }
    if (ids.some(function (id) { return given(answers[id]); })) return showStatus('sent', uiText('live.autoSaved'));
    return showStatus('', '');
  }
  /* Nobody changes a closed answer. When other questions on the slide stay open, the closed one says so in its
     card; when all are closed, the line at the bottom says it. */
  function closeQuestions() {
    var ids = state.questionIds || [];
    var some = ids.some(isClosed) && !ids.every(isClosed);
    mainEl.querySelectorAll('.xl-question-card').forEach(function (card) {
      var closed = isClosed(card.dataset.blockId);
      card.querySelector('.xl-fields').disabled = closed;
      var note = card.querySelector('[data-closed-note]');
      if (closed && some) {
        if (!note) {
          note = el('p', 'xl-hint');
          note.dataset.closedNote = '';
          card.querySelector('.xl-fields').after(note);
        }
        note.textContent = state.unsent[card.dataset.blockId] ? uiText('live.closedUnsent') : closedText();
      } else if (note) note.remove();
    });
  }
  statusRetry.addEventListener('click', function () { sendWaiting(true); });

  /* ---- Sending ---- */
  var sendTimers = {};
  // The request that is on its way for a question. A question has one at a time, so the answer
  // the server keeps is always the last one tapped.
  var sending = {};
  function isDetailedPlan(blk) { return blk.type === 'mini_plan' && blk.data.planVersion === 2; }
  function planCollecting() {
    return !!(state.data.storesAnswers && state.consentVersion && state.consentVersion === state.data.collectionVersion);
  }
  function planSubmission(blk, value) {
    // A disconnected phone may have withdrawn its consent or rejoined after collection was switched off.
    return window.XpedMiniPlan.submission(blk.data, value, planCollecting() && state.planDrafts[blk.id]?.shareDetails === true);
  }
  // Remembers the answer at once and sends it, after a short pause when more taps may follow.
  function answer(blk, value, options) {
    if (window.XpedMiniPlan.incompatible(blk, value)) return Promise.resolve(false);
    if (isDetailedPlan(blk)) {
      if (!checkRecord()) return Promise.resolve(false);
      value = planSubmission(blk, value);
    }
    var wait = (options && options.wait) || 0;
    var before = state.pending[blk.id];
    // A tap that replaces one that was not sent yet hears how the newer one went.
    // Attribute a response to the question as seen at the time of the tap, including after a delayed retry.
    var item = { value: value, block: blk, slide: state.data.slideIndex, stepTitle: state.data.currentSlide?.title, language: options?.language || displayLanguage(),
      waiting: before && !before.sent ? before.waiting : [] };
    if (isDetailedPlan(blk)) item.planRevision = state.planDrafts[blk.id]?.revision || 0;
    // Keep an earlier missed choice through a retry until the room accepts or rejects its value.
    if (isDetailedPlan(blk) || state.unsent[blk.id]) saveChoice(blk.id, item);
    state.pending[blk.id] = item;
    showAnswerStatus();
    clearTimeout(sendTimers[blk.id]);
    return new Promise(function (resolve) {
      item.waiting.push(resolve);
      sendTimers[blk.id] = setTimeout(function () { deliver(blk.id); }, wait);
    });
  }

  async function deliver(blockId) {
    while (sending[blockId]) await sending[blockId];
    var item = state.pending[blockId];
    if (!item) return true;
    if (item.retryAt > Date.now() || !canDeliver(blockId)) return false;
    var run = send(blockId, item);
    sending[blockId] = run;
    var sent = await run;
    // A newer choice that waited for this request goes now, through its own call.
    if (sending[blockId] === run) delete sending[blockId];
    return sent;
  }

  async function send(blockId, item) {
    item.sent = true;
    item.failed = false;
    var result = false;
    try { result = await post(blockId, item); } catch (_) { result = false; } finally { item.waiting.splice(0).forEach(function (resolve) { resolve(result); }); }
    return result;
  }

  async function post(blockId, item) {
    if (!checkRecord()) return false;
    const plan = isDetailedPlan(item.block);
    if (plan && state.pending[blockId] !== item) return false;
    showAnswerStatus();
    var data = {};
    try {
      var resp = await fetch('/api/elearning/public/live/' + encodeURIComponent(state.code) + '/answer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Xped-Participant': state.sid || state.legacySid },
        body: JSON.stringify({
          language: item.language,
          blockId: blockId,
          value: plan ? planSubmission(item.block, item.value) : item.value,
          planRevision: item.planRevision,
          planEpoch: plan ? state.data.planEpoch : undefined,
          consent: Boolean(state.consentVersion),
          collectionVersion: state.consentVersion,
        }),
      });
      try { data = await resp.json(); } catch (_) { data = {}; }
      if (plan && (!checkRecord() || state.pending[blockId] !== item)) return false;
      if (resp.status === 404) {
        // The session is gone: what this phone has is its closing card.
        delete state.pending[blockId];
        sessionGone();
        return false;
      }
      if (!resp.ok) {
        var refused = new Error(data.error ? uiText(data.error) : uiText('live.connectionError'));
        // The answer can see the presenter's change before the phone's next poll. Match the API
        // keys before translation, since invalid answers and full rooms also use 400 and 409.
        refused.closed = (resp.status === 400 && data.error === 'This question is not on the current slide.')
          || (resp.status === 409 && [
            'Voting is locked for this slide.',
            'Answers to this question are closed.',
            'There is no active question on this slide.',
            'Voting is not open right now.',
            'Another participant is currently presenting on the screen.',
          ].includes(data.error));
        refused.final = resp.status >= 400 && resp.status < 500 && resp.status !== 429;
        if (plan && data.refreshPlan) {
          // A worker restarted. Ask which meeting state is current before retrying.
          state.etag = '';
          pollNow();
          refused.final = false;
          refused.wait = 1500;
        }
        if (resp.status === 429) refused.wait = waitAsked(resp);
        throw refused;
      }
    } catch (err) {
      if ((plan && !checkRecord()) || state.pending[blockId] !== item) return false;
      if (err.final && !err.closed) {
        delete state.pending[blockId];
        delete state.unsent[blockId];
        remember();
        showRefusal(blockId, err.message);
        pollNow();
        return false;
      }
      var open = canDeliver(blockId);
      if (err.closed || !open) {
        keepUnsent(blockId, item);
        remember();
        closeQuestions();
        showRefusal(blockId);
        if (open) {
          // Request a full update even if the room has already reopened the question.
          state.etag = '';
          pollNow();
        }
        return false;
      }
      item.failed = true;
      item.sent = false;
      item.retryAt = 0;
      saveChoice(blockId, item);
      remember();
      // A server that asks to wait gets its time; the answer then goes by itself, so there is nothing to tap.
      if (err.wait) {
        item.retryAt = Date.now() + err.wait;
        setTimeout(sendWaiting, err.wait + Math.random() * 1000);
        showStatus('busy', uiText('live.sending'));
        return false;
      }
      showStatus('failed', uiText('live.retry'));
      return false;
    }
    if (state.pending[blockId] === item) {
      delete state.pending[blockId];
      delete state.unsent[blockId];
      if (item.block.type === 'reflection' && state.drafts[blockId]?.trim() === item.value) delete state.drafts[blockId];
    }
    if ((state.questionIds || []).includes(blockId)) {
      state.data.myAnswers = state.data.myAnswers || {};
      state.data.myAnswers[blockId] = data.value;
      state.localAnswers[blockId] = data.value;
      state.localAt[blockId] = state.requestSeq;
    }
    // Plan cards follow the private draft, even if an older submission arrives after a newer edit.
    if (!isDetailedPlan(item.block)) {
      var entry = cardEntry(item.block, data.value, item.slide, item.stepTitle, data.balanceGrant);
      if (entry) state.kept[blockId] = entry;
      else delete state.kept[blockId];
    }
    remember();
    if (state.data.status === 'ended') refreshClosingCard();
    else showAnswerStatus();
    return true;
  }
  function canDeliver(id) {
    var room = state.data;
    if (!room.currentSlide || room.status === 'ended' || room.full || (room.spotlightActive && !room.isSpotlightHost)) return false;
    return !isClosed(id) && room.currentSlide.blocks.some(function (block) { return block.id === id && QUESTIONS.includes(block.type); });
  }
  function saveChoice(id, item) {
    // Reflections already have a separate, possibly newer text draft and their own send button.
    if (item.block.type !== 'reflection') state.unsent[id] = { type: item.block.type, value: item.value, language: item.language };
  }
  function keepUnsent(id, item) {
    saveChoice(id, item);
    clearTimeout(sendTimers[id]);
    delete state.pending[id];
    item.waiting.splice(0).forEach(function (resolve) { resolve(false); });
  }
  function sendWaiting(manual) {
    if (!checkRecord()) return;
    Object.keys(state.pending).forEach(function (id) {
      var item = state.pending[id];
      if (item.failed && !(item.retryAt > Date.now())) deliver(id);
    });
    if (!manual || !state.data.currentSlide) return;
    state.data.currentSlide.blocks.forEach(function (block) {
      var saved = state.unsent[block.id];
      if (saved && saved.type === block.type && !state.pending[block.id] && canDeliver(block.id)) answer(block, saved.value, { language: saved.language });
    });
  }
  // Check which questions are still open before retrying an answer on reconnect.
  window.addEventListener('offline', function () {
    // A held read can outlive a network change. Do not let its old
    // connection block a fresh read when the phone comes back.
    if (state.polling) state.inFlight?.abort();
  });
  window.addEventListener('online', function () {
    if (state.polling) {
      pollNow();
    } else if (state.connectTimer) {
      clearTimeout(state.connectTimer);
      state.connectTimer = 0;
      connect(state.connectBack, 0);
    }
  });
  // Milliseconds from a Retry-After header, or a few seconds when it says nothing.
  function waitAsked(resp) {
    var seconds = Number(resp.headers.get('Retry-After'));
    return Math.min(60000, (seconds > 0 ? seconds : 3) * 1000);
  }

  // The phone loses access to previous slides. Keep the labels and eligible scale choices in each language so a
  // later change of language can still translate them. Participant writing stays exactly as entered.
  function cardEntry(blk, value, slide, stepTitle, grant) {
    var current = displayLanguage();
    var entry = cardEntryIn(blk, value, slide, current, stepTitle, grant);
    if (!entry) return null;
    for (var language of state.course.enabledLanguages || []) {
      if (language === current) continue;
      var other = cardEntryIn(blk, value, slide, language, stepTitle, grant);
      if (other) (entry.variants ||= {})[language] = other;
    }
    return entry;
  }
  function cardEntryIn(blk, value, slide, language, stepTitle, grant) {
    function loc(val) { return locIn(val, language); }
    const prompt = blk.data.question || blk.data.statement || blk.data.prompt || blk.data.title;
    var heading = loc(prompt);
    function labels(ids, list) {
      return (list || []).filter(function (item) { return ids.includes(item.id); }).map(function (item) { return loc(item.label); });
    }
    var items = [];
    if (blk.type === 'reflection') items = [String(value || '')];
    else if (blk.type === 'mini_plan') {
      if (blk.settings?.saveToSummary === false) return null;
      items = isDetailedPlan(blk) ? window.XpedMiniPlan.items(blk.data, value, loc, language, state.course.defaultLanguage)
        : labels(value.ids || [], blk.data.suggestions).concat(value.custom || []);
    }
    else if (blk.type === 'mcq' || blk.type === 'image_choice') items = labels([].concat(value), blk.data.options);
    else if (blk.type === 'scale') items = [String(value)];
    else if (blk.type === 'wordcloud') items = value;
    else if (blk.type === 'myth_fact') items = [statementChoices(blk, language).find(item => item.id === value)?.label];
    else if (blk.type === 'balance_scale') {
      if (blk.settings?.saveToSummary === false) return null;
      var Balance = window.XpedBalance;
      var sides = Balance.sidesOf(blk.data, value, loc);
      if (!sides.load.length && !sides.resource.length) return null;
      var titles = Balance.words(language);
      // Posts for what counts a lot travel with the card; the closing screen links to them.
      return { slide: slide, kind: blk.type, heading: heading, items: sides.load.concat(sides.resource).map(function (item) { return item.label; }),
        privateScale: grant && window.XpedPrivateBalance?.snapshot(blk, value, loc(stepTitle), loc, grant),
        balance: { sides: sides, colors: blk.data.colors, otherColor: blk.data.otherColor, style: Balance.styleOf(blk.data), tips: Balance.tips(blk, value, loc, language),
          titles: { load: loc(blk.data.loadLabel) || titles.load, resource: loc(blk.data.resourceLabel) || titles.resource } } };
    }
    else return null;
    items = items.filter(Boolean);
    if (!items.length) return null;
    var entry = { slide: slide, kind: blk.type, heading: heading, items: items };
    if (prompt?._format) entry.headingRuns = window.XpedInline.runs(prompt, language, state.course.defaultLanguage);
    // The copied text names the ends of the scale, so "3" means something on its own.
    if (blk.type === 'scale') {
      entry.ends = { min: Number(blk.data.min != null ? blk.data.min : 0), max: Number(blk.data.max != null ? blk.data.max : 10),
        low: loc(blk.data.minLabel), high: loc(blk.data.maxLabel) };
    }
    return entry;
  }

  /* ---- Screens before the first question ---- */
  function show() {
    var nodes = Array.from(arguments);
    mainEl.replaceChildren.apply(mainEl, nodes);
  }

  // What is wrong with a typed code before it is looked up: too few characters, or ones that codes never have.
  function codeProblem(cleaned) {
    if (cleaned.length !== 6) return uiText('live.invalidCode');
    return CODE_LETTERS.test(cleaned) ? '' : uiText('live.codeLetters');
  }

  function renderCodeEntry(errorText) {
    stopPolling();
    codeBadge.hidden = true;
    showStatus('', '');
    var card = el('section', 'xl-card xl-join-card');
    card.append(
      el('h1', 'xl-title', uiText('live.enterCodeTitle')),
      el('p', 'xl-sub', uiText('live.enterCodeHelp')),
    );
    var form = el('form', 'xl-code-form');
    form.noValidate = true;
    var input = el('input', 'xl-code-input');
    input.type = 'text';
    input.id = 'xl-code';
    input.maxLength = 7;
    input.autocomplete = 'off';
    input.autocapitalize = 'characters';
    input.spellcheck = false;
    // Words, not letters that look like a code that is already filled in.
    input.placeholder = uiText('live.codePlaceholder');
    input.value = state.code;
    input.setAttribute('aria-label', uiText('live.codeLabel'));
    var error = el('p', 'ac-notice ac-notice-inline');
    error.id = 'xl-code-error';
    error.dataset.tone = 'error';
    error.setAttribute('role', 'alert');
    function showProblem(text) {
      error.textContent = text || '';
      error.hidden = !text;
      if (text) {
        input.setAttribute('aria-invalid', 'true');
        input.setAttribute('aria-describedby', error.id);
      } else {
        input.removeAttribute('aria-invalid');
        input.removeAttribute('aria-describedby');
      }
    }
    showProblem(errorText);
    var btn = el('button', 'xped-btn xped-btn-primary xl-cta-btn', uiText('live.openSession'));
    btn.type = 'submit';
    form.append(input, error, btn);
    // A 0, 1, I or O is pointed out while typing; the rest waits until the code is sent.
    input.addEventListener('input', function () {
      showProblem(/[01IO]/i.test(input.value) ? uiText('live.codeLetters') : '');
    });
    form.addEventListener('submit', function (event) {
      event.preventDefault();
      var cleaned = input.value.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
      var problem = codeProblem(cleaned);
      if (problem) {
        showProblem(problem);
        input.focus();
        return;
      }
      window.location.replace('/doe-mee/' + encodeURIComponent(cleaned));
    });
    card.append(form);
    show(card);
    input.focus();
  }

  // The server cannot be reached yet: the phone says so and keeps trying by itself.
  function renderConnecting() {
    codeBadge.hidden = true;
    var card = el('section', 'xl-card xl-wait-card');
    card.append(
      el('h1', 'xl-title', uiText('live.connecting')),
      el('p', 'xl-sub', uiText('live.connectingHelp')),
      // The same button as on the card of a session that is over.
      button('xped-btn xped-btn-secondary xl-other-code', uiText('live.otherCode'), function () {
        clearTimeout(state.connectTimer);
        window.location.replace('/doe-mee');
      }),
    );
    show(card);
  }

  // Somebody who opens the code of a finished session, without having taken part, hears that it is over.
  function renderOverView() {
    var card = el('section', 'xl-card xl-ended-card');
    card.append(
      el('h1', 'xl-title', uiText('live.overTitle')),
      el('p', 'xl-sub', uiText('live.overHelp')),
      button('xped-btn xped-btn-secondary xl-other-code', uiText('live.otherCode'), function () {
        window.location.replace('/doe-mee');
      }),
    );
    show(card);
    focusHeading();
  }

  // The picture for the language this phone shows, when the author chose another one for it, as on the big screen.
  function mediaFor(media, overrides) {
    var own = overrides && overrides[displayLanguage()];
    return own && own.kind && own.kind !== 'none' ? own : media;
  }

  /* A picture the author uploaded. One that storage could not give yet is asked for again a few times, two seconds
     apart, as in the player; a short question without the picture first tells one that is gone (the session is
     over, or the author removed it) apart, and that one leaves no broken image behind. */
  var PICTURE_TRIES = 4;
  function uploadedSource(img, url) {
    var tries = 0;
    function later() {
      setTimeout(function () {
        // Another address, so the browser asks the server again instead of repeating its failed answer.
        if (img.isConnected) img.src = url + '?retry=' + tries;
      }, 2000);
    }
    img.onerror = function () {
      if (tries >= PICTURE_TRIES) {
        img.remove();
        return;
      }
      tries += 1;
      fetch(url, { method: 'HEAD', cache: 'no-store' }).then(function (response) {
        if (response.ok) later();
        else img.remove();
      }, later);
    };
    img.src = url;
  }

  function picture(media, className) {
    var uploaded = !!(media && media.kind === 'asset' && media.assetId);
    if (!uploaded && (!media || media.kind !== 'xped' || !media.staticPath)) return null;
    var img = el('img', className);
    img.decoding = 'async';
    img.alt = '';
    // A picture the author uploaded comes through this session, for as long as it runs; in the editor's phone
    // preview it comes from the editor.
    if (uploaded) {
      var preview = window.XpedPhonePreview;
      if (preview && preview.assetUrl && preview.setMediaSource) preview.setMediaSource(img, preview.assetUrl(media.assetId));
      else uploadedSource(img, '/api/elearning/public/live/' + encodeURIComponent(state.code) + '/assets/' + encodeURIComponent(media.assetId));
      return img;
    }
    // A room full of phones loads the light WebP; the original is only a fallback.
    img.onerror = function () {
      img.onerror = null;
      img.src = media.staticPath;
    };
    img.src = media.staticPath.replace(/\.png$/, '.webp');
    return img;
  }

  // "Deelname is anoniem" has one look, as on the beamer: the lock and one green line.
  function anonymousLine() {
    var line = el('p', 'xl-anonymous');
    if (window.XpedElearningIcons) line.append(window.XpedElearningIcons.icon('lock', 18));
    line.append(doc.createTextNode(uiText('live.anonymous')));
    return line;
  }

  function renderWelcomeCard() {
    var card = el('section', 'xl-card xl-welcome-card');
    var start = state.data.startPage || {};
    var art = picture(mediaFor(start.heroMedia, start.heroMediaOverrides), 'xl-welcome-art');
    if (art) {
      art.width = 150;
      art.height = 150;
      card.append(art);
    }
    var notice = state.data.storesAnswers ? uiText('live.storedNotice') : uiText('live.noNameNotice');
    if (state.data.hasDetailedPlan) notice = state.data.storesAnswers ? uiText('live.storedPlanNotice') : uiText('live.planNotice');
    card.append(
      authored('h1', 'xl-title', start.title, courseTitle()),
      anonymousLine(),
      el('p', 'xl-privacy-line', notice),
      button('xped-btn xped-btn-primary xl-cta-btn', uiText('live.joinNow'), function () {
        // A second tab may have joined since this tab opened the invitation.
        if (!restore()) {
          state.sid = newPhoneId();
          state.expiresAt = Date.now() + KEEP_TIME;
          state.joined = true;
          state.consentVersion = state.data.storesAnswers ? String(state.data.collectionVersion || '') : '';
          watchDeadline();
        }
        state.lastRenderedKey = '';
        remember();
        keepAwake();
        renderLiveView();
        // The anonymous preview may have an identical ETag to the newly joined screen.
        state.etag = '';
        fetchState(true).then(function () { if (state.joined && state.data.status !== 'ended') startPolling(); });
      }),
    );
    if (state.data.storesAnswers && (state.data.allowStepComments || state.data.collectPilotFeedback)) {
      card.querySelector('.xl-privacy-line').append(' ', uiText('takeHome.liveFeedback'));
    }
    show(card);
  }

  // The screen stays on during the session where the phone allows it.
  var wakeLock = null;
  function keepAwake() {
    if (!navigator.wakeLock || doc.hidden || !state.joined || (state.data && state.data.status === 'ended')) return;
    navigator.wakeLock.request('screen').then(function (lock) { wakeLock = lock; }).catch(function () { /* low battery */ });
  }
  function letSleep() {
    if (wakeLock) wakeLock.release().catch(function () {});
    wakeLock = null;
  }

  /* ---- Questions ---- */
  /* The controls have the classes of the self-paced player (xped-theme.css), so a choice, a picture card, a pill,
     a number, a field and a button look the same on a phone in the room and on one's own. The xl- classes are
     this page's handles. A list is made of rows, picture cards ('pictures') or pills ('pills'). */
  function choiceList(choices, selected, multiple, onChange, kind) {
    var list = el('div', 'xl-choice-list' + (kind === 'pictures' ? ' xped-picture-grid' : kind === 'pills' ? ' xped-profile-options' : ''));
    list.setAttribute('role', multiple ? 'group' : 'radiogroup');
    if (kind === 'pictures') list.dataset.count = String(choices.length);
    function mark(className) {
      var node = el('span', 'xl-choice-mark ' + className + (multiple ? ' is-box' : ''));
      node.setAttribute('aria-hidden', 'true');
      return node;
    }
    function add(choice, className) {
      var look = kind === 'pictures' ? 'xped-picture-card' : kind === 'pills' ? 'xped-profile-option' : 'xped-option-btn';
      var label = choice.localizedMap || choice.label;
      var btn = authored('button', 'xl-choice-btn ' + look + (className ? ' ' + className : ''), kind === 'pills' ? label : null);
      btn.type = 'button';
      btn.dataset.option = choice.id;
      btn.setAttribute('role', multiple ? 'checkbox' : 'radio');
      if (!multiple) btn.tabIndex = -1;
      if (kind === 'pictures') {
        var art = el('span', 'xped-picture-art');
        if (choice.art) art.append(choice.art);
        var copy = el('span', 'xped-picture-copy');
        copy.append(authored('strong', 'xped-picture-label', label));
        if (loc(choice.detail)) copy.append(authored('span', 'xped-picture-detail', choice.detail));
        btn.append(mark('xped-picture-mark'), art, copy);
      } else if (kind !== 'pills') {
        var words = authored('span', 'xl-choice-text xped-option-label', label, choice.localizedMap ? choice.label : undefined);
        if (loc(choice.detail)) words.append(authored('small', 'xped-option-detail', choice.detail));
        btn.append(words, mark('xped-option-mark'));
      }
      btn.addEventListener('click', function () { onChange(choice.id); });
      list.append(btn);
      return btn;
    }
    choices.forEach(function (choice) { add(choice); });
    function draw(ids) {
      list.querySelectorAll('.xl-choice-btn').forEach(function (btn) {
        var on = ids.includes(btn.dataset.option);
        btn.classList.toggle('is-selected', on);
        btn.setAttribute('aria-checked', String(on));
      });
      if (!multiple) setRadioTabStop(list);
    }
    draw(selected);
    return { node: list, draw: draw, add: add };
  }

  function setRadioTabStop(group) {
    var chosen = group.querySelector('[aria-checked="true"]') || group.querySelector('[role="radio"]');
    group.querySelectorAll('[role="radio"]').forEach(function (option) { option.tabIndex = option === chosen ? 0 : -1; });
  }
  mainEl.addEventListener('keydown', function (event) {
    var current = event.target.closest('[role="radio"]');
    if (!current || event.altKey || event.ctrlKey || event.metaKey) return;
    var keys = ['ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown', 'Home', 'End'];
    if (!keys.includes(event.key)) return;
    var options = Array.from(current.closest('[role="radiogroup"]').querySelectorAll('[role="radio"]:not(:disabled)'));
    var index = options.indexOf(current);
    if (index < 0) return;
    var next = (index + (keys.indexOf(event.key) < 2 ? -1 : 1) + options.length) % options.length;
    if (event.key === 'Home') next = 0;
    if (event.key === 'End') next = options.length - 1;
    event.preventDefault();
    options[next].focus();
    options[next].click();
  });

  function statementChoices(blk, language) {
    return i18n.statementChoices(blk.data, language || displayLanguage(), state.course.defaultLanguage);
  }

  function choiceControl(blk, existing) {
    var multiple = blk.type !== 'myth_fact' && !!(blk.settings && blk.settings.allowMultiple);
    var choices = blk.type === 'myth_fact'
      ? statementChoices(blk)
      : (blk.data.options || []).map(function (option) {
        return { id: option.id, label: option.label, detail: option.detail, art: blk.type === 'image_choice' ? optionPicture(option) : null };
      });
    var selected = existing === undefined ? [] : [].concat(existing);
    var box = el('div', 'xl-control');
    if (multiple) box.append(el('p', 'xl-hint', uiText('live.multiHint')));
    else if (loc(blk.data.subtitle)) box.append(authored('p', 'xl-hint', blk.data.subtitle));
    var list = choiceList(choices, selected, multiple, async function (id) {
      var before = selected;
      if (!multiple) selected = [id];
      else selected = selected.includes(id) ? selected.filter(function (other) { return other !== id; }) : selected.concat(id);
      list.draw(selected);
      var sent = await answer(blk, multiple ? selected : id, { wait: multiple ? 450 : 0 });
      if (!sent && !state.pending[blk.id] && !state.unsent[blk.id]) {
        selected = before;
        list.draw(selected);
      }
    }, blk.type === 'image_choice' ? 'pictures' : '');
    if (blk.type === 'myth_fact') list.node.classList.add('xped-myth-row');
    list.node.setAttribute('aria-label', loc(blk.data.question || blk.data.statement));
    box.append(list.node);
    return box;
  }

  // A drawing is shown as a picture, so nothing inside it can run.
  function optionPicture(option) {
    var img = picture(option.media, 'xl-choice-picture');
    if (!img && option.svgMarkup) {
      img = el('img', 'xl-choice-picture');
      img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(option.svgMarkup);
    }
    if (img) img.alt = loc(option.alt);
    return img;
  }

  /* An intro written before the anonymous line stood under it ends with the same sentence ("… Deelname is
     anoniem."); the line says it once. */
  function introWithoutAnonymous(text) {
    var said = uiText('live.anonymous').replace(/[\s.]+$/, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // Only a whole sentence: "… en je deelname is anoniem." stays as the author wrote it.
    return String(text || '').replace(new RegExp('(^|[.!?…])\\s*' + said + '\\s*\\.?\\s*$', 'i'), '$1').trim();
  }

  // Background questions: buttons only, and every tap is saved.
  function profileControl(blk, existing) {
    var given = existing && typeof existing === 'object' ? Object.assign({}, existing) : {};
    var box = el('div', 'xl-control');
    var intro = introWithoutAnonymous(loc(blk.data.intro));
    if (intro) box.append(authored('p', 'xl-info-text', blk.data.intro, intro));
    // Right above the questions about someone's background, as on the join screen.
    box.append(anonymousLine());
    var count = el('p', 'xl-hint');
    count.setAttribute('role', 'status');
    function draw() {
      count.textContent = uiText('live.profileCount', { count: Object.keys(given).length, total: (blk.data.questions || []).length });
    }
    (blk.data.questions || []).forEach(function (question) {
      var group = el('div', 'xl-profile-question xped-profile-question');
      group.append(authored('h3', '', question.label));
      if (question.multiple) group.append(el('p', 'xl-hint', uiText('live.multiHint')));
      var choices = (blk.data.options || []).filter(function (option) { return option.question === question.id && !option.retired; });
      var list = choiceList(choices, given[question.id] || [], question.multiple, function (id) {
        var now = given[question.id] || [];
        var next = !question.multiple ? [id] : now.includes(id) ? now.filter(function (other) { return other !== id; }) : now.concat(id);
        if (next.length) given[question.id] = next;
        else delete given[question.id];
        list.draw(next);
        draw();
        answer(blk, Object.assign({}, given), { wait: 450 });
      }, 'pills');
      list.node.setAttribute('aria-label', loc(question.label));
      group.append(list.node);
      box.append(group);
    });
    draw();
    box.append(count);
    return box;
  }

  // Authors often type the number themselves ("0 = nog niet"), so it is added only when it is missing (Model.scaleEndLabel).
  function scaleEnd(value, field) {
    var text = loc(field).trim();
    if (!text) return el('span', '', String(value));
    var label = authored('span', '', field, text);
    if (!new RegExp('^' + value + '(?!\\d)').test(text)) label.prepend(value + ' · ');
    return label;
  }

  function scaleControl(blk, existing) {
    // A single deliberate score goes straight to the room. Keep one trailing
    // value when someone adjusts it in quick succession (including arrow keys).
    var changedAt = -Infinity;
    function choose(number) {
      var now = performance.now();
      answer(blk, number, { wait: now - changedAt < 250 ? 250 : 0 });
      changedAt = now;
    }
    var min = Number(blk.data.min != null ? blk.data.min : 0);
    var max = Number(blk.data.max != null ? blk.data.max : 10);
    var box = el('div', 'xl-control');
    var ends = el('div', 'xl-scale-ends xped-scale-labels');
    ends.append(scaleEnd(min, blk.data.minLabel), scaleEnd(max, blk.data.maxLabel));
    if (max - min <= 10) {
      // Numbers to tap: nobody has to aim with a small slider. More than six stand in two even rows.
      var current = existing;
      var count = max - min + 1;
      var grid = el('div', 'xl-number-grid xped-number-grid');
      grid.dataset.columns = String(count <= 6 ? count : Math.ceil(count / 2));
      grid.setAttribute('role', 'radiogroup');
      grid.setAttribute('aria-label', loc(blk.data.question));
      var draw = function () {
        grid.querySelectorAll('button').forEach(function (btn) {
          var on = Number(btn.dataset.value) === current;
          btn.classList.toggle('is-selected', on);
          btn.setAttribute('aria-checked', String(on));
        });
        setRadioTabStop(grid);
      };
      for (var value = min; value <= max; value++) {
        var btn = el('button', 'xl-number xped-number', String(value));
        btn.type = 'button';
        btn.dataset.value = String(value);
        btn.setAttribute('role', 'radio');
        btn.addEventListener('click', function (event) {
          current = Number(event.currentTarget.dataset.value);
          draw();
          choose(current);
        });
        grid.append(btn);
      }
      draw();
      box.append(grid, ends);
      return box;
    }
    var readout = el('output', 'xl-scale-readout xped-scale-value-pill', existing != null ? String(existing) : '–');
    var slider = el('input', 'xl-scale-slider xped-range');
    slider.type = 'range';
    slider.min = String(min);
    slider.max = String(max);
    slider.value = String(existing != null ? existing : Math.round((min + max) / 2));
    slider.setAttribute('aria-label', loc(blk.data.question));
    slider.addEventListener('input', function () { readout.textContent = slider.value; });
    slider.addEventListener('change', function () { choose(Number(slider.value)); });
    box.append(readout, slider, ends);
    return box;
  }

  function textHint() { return el('p', 'xl-hint', uiText('live.noPersonalData')); }
  function draftOf(blk, field, fallback) {
    field.value = state.drafts[blk.id] !== undefined ? state.drafts[blk.id] : fallback || '';
    field.addEventListener('input', function () {
      state.drafts[blk.id] = field.value;
      remember();
    });
  }
  function dropDraft(blk) {
    delete state.drafts[blk.id];
    remember();
  }

  function wordControl(blk, existing) {
    var words = Array.isArray(existing) ? existing.slice() : [];
    var most = Math.max(1, Number(blk.data.maxWords) || 3);
    var box = el('div', 'xl-control');
    var form = el('form', 'xl-word-form xped-input-actions');
    var input = el('input', 'xl-text-input');
    input.type = 'text';
    input.maxLength = 40;
    input.placeholder = loc(blk.data.placeholder) || uiText('live.wordPlaceholder');
    input.setAttribute('aria-label', loc(blk.data.question) || uiText('live.wordPlaceholder'));
    input.enterKeyHint = 'send';
    draftOf(blk, input);
    var add = el('button', 'xped-btn xped-btn-primary xl-cta-btn', uiText('live.sendAnswer'));
    add.type = 'submit';
    var chips = el('div', 'xl-word-chips xped-word-tags');
    var left = el('p', 'xl-hint xped-limit-meta');
    // As the big screen counts words: one per person, whatever the capitals or spaces.
    function same(word) { return word.replace(/\s+/g, ' ').trim().toUpperCase().toLowerCase(); }
    function count() {
      left.classList.remove('is-warn');
      left.textContent = uiText('live.wordsUsed', { count: words.length, max: most });
    }
    function draw() {
      chips.replaceChildren.apply(chips, words.map(function (word, index) {
        var chip = el('span', 'xl-word-chip xped-word-chip');
        chip.append(el('span', '', word));
        var remove = button('xl-chip-remove xped-word-rm', '×', function () { change(words.filter(function (_, i) { return i !== index; })); });
        remove.setAttribute('aria-label', uiText('live.removeWord', { word: word }));
        chip.append(remove);
        return chip;
      }));
      form.hidden = words.length >= most;
      count();
    }
    async function change(next) {
      var before = words;
      words = next;
      draw();
      if (!await answer(blk, next) && !state.pending[blk.id] && !state.unsent[blk.id]) {
        words = before;
        draw();
        return false;
      }
      return true;
    }
    form.addEventListener('submit', async function (event) {
      event.preventDefault();
      var word = input.value.trim();
      if (!word) return;
      // A word that is there already would only take a place: the field keeps it, and the line under it says so.
      if (words.some(function (given) { return same(given) === same(word); })) {
        left.textContent = uiText('live.wordTwice');
        left.classList.add('is-warn');
        announce(uiText('live.wordTwice'));
        input.select();
        return;
      }
      input.value = '';
      dropDraft(blk);
      if (!await change(words.concat(word)) && !state.pending[blk.id]) input.value = word;
      if (!form.hidden) input.focus({ preventScroll: true });
    });
    input.addEventListener('input', function () { if (left.classList.contains('is-warn')) count(); });
    form.append(input, add);
    draw();
    // As in the player: the field, how many words are left, then the words.
    box.append(form, left, chips, textHint());
    return box;
  }

  function reflectionControl(blk, existing) {
    var box = el('div', 'xl-control');
    var area = el('textarea', 'xl-textarea');
    area.rows = 4;
    area.maxLength = 400;
    area.placeholder = loc(blk.data.placeholder) || uiText('live.reflectionPlaceholder');
    area.setAttribute('aria-label', loc(blk.data.prompt));
    draftOf(blk, area, typeof existing === 'string' ? existing : '');
    area.addEventListener('input', showAnswerStatus);
    var send = button('xped-btn xped-btn-primary xl-cta-btn', uiText('live.sendAnswer'), async function () {
      var text = area.value.trim();
      if (!text) return;
      // One text at a time: a second tap waits for the first.
      send.disabled = true;
      try {
        await answer(blk, text);
      } finally { send.disabled = false; }
    });
    box.append(area, send, textHint());
    return box;
  }

  /* Suggestions and the participant's own steps are rows in one list. An own step that is unticked stays
     on this screen, so it can be ticked again; only ticked steps are sent. */
  function planControl(blk, existing) {
    const keep = value => {
      const entry = cardEntry(blk, value, state.data.slideIndex);
      if (entry) state.kept[blk.id] = entry;
      else delete state.kept[blk.id];
    };
    if (isDetailedPlan(blk)) {
      let shown = state.planDrafts[blk.id];
      const current = shown || existing || {};
      if (!planCollecting()) current.shareDetails = false;
      keep(current);
      let previous = window.XpedMiniPlan.submission(blk.data, current, planCollecting());
      return window.XpedMiniPlan.render({
        data: blk.data, existing: current, collecting: planCollecting(), lang: displayLanguage(), defaultLang: state.course.defaultLanguage, loc,
        intro: loc(blk.data.intro) ? authored('p', 'xl-hint', blk.data.intro) : null,
        onChange(value) {
          // A storage event can arrive just after this input. Check synchronously too.
          if (!checkRecord() || state.planDrafts[blk.id] !== shown) return;
          value.revision = shown?.revision || 0;
          shown = state.planDrafts[blk.id] = value;
          keep(value);
          const shared = planSubmission(blk, value);
          if (JSON.stringify(previous) !== JSON.stringify(shared)) {
            value.revision++;
            previous = shared;
            answer(blk, shared, { wait: 350 });
          }
          remember();
        },
      });
    }
    // A reload can interrupt the successful reply. The room then knows this
    // phone's choice even though the phone still has a retry for it.
    const confirmed = state.data.myAnswers?.[blk.id];
    if (confirmed && !window.XpedMiniPlan.incompatible(blk, confirmed)) {
      keep(confirmed);
      const retry = state.unsent[blk.id]?.value;
      const choices = value => JSON.stringify([value.ids, value.custom]);
      if (retry && !state.pending[blk.id] && choices(confirmed) === choices(retry)) delete state.unsent[blk.id];
      remember();
    }
    var suggestions = blk.data.suggestions || [];
    var most = Number(blk.data.maxSelect) || 3;
    var ids = existing && Array.isArray(existing.ids) ? existing.ids.slice() : [];
    var own = [];
    var box = el('div', 'xl-control');
    // The count turns into the shared warning when the plan is full, as in the player.
    var count = el('p', 'xl-hint xped-limit-meta');
    count.setAttribute('role', 'status');
    function ownTicked() { return own.filter(function (entry) { return entry.on; }); }
    function total() { return ids.length + ownTicked().length; }
    function draw(full) {
      list.draw(ids.concat(ownTicked().map(function (entry) { return entry.id; })));
      count.textContent = full ? uiText('live.planFull', { max: most }) : uiText('live.planCount', { count: total(), max: most });
      count.classList.toggle('is-warn', !!full);
    }
    function save() {
      return answer(blk, { ids: ids.slice(), custom: ownTicked().map(function (entry) { return entry.text; }) }, { wait: 450 });
    }
    function toggle(id) {
      var entry = own.find(function (item) { return item.id === id; });
      var on = entry ? entry.on : ids.includes(id);
      if (!on && total() >= most) return draw(true);
      if (entry) entry.on = !on;
      else ids = on ? ids.filter(function (other) { return other !== id; }) : ids.concat(id);
      draw();
      return save();
    }
    var list = choiceList(suggestions, ids, true, toggle);
    function addOwn(text) {
      var entry = { id: 'own:' + own.length, text: text, on: true };
      own.push(entry);
      list.add({ id: entry.id, label: text }, 'is-own');
      return entry;
    }
    (existing && Array.isArray(existing.custom) ? existing.custom : []).forEach(function (text) { addOwn(String(text)); });
    box.append(count, list.node);
    if (blk.data.allowCustom !== false) {
      var form = el('form', 'xl-word-form xped-input-actions');
      var input = el('input', 'xl-text-input');
      input.type = 'text';
      // As long as the server keeps an own step.
      input.maxLength = 300;
      input.placeholder = uiText('live.customStepPlaceholder');
      input.setAttribute('aria-label', uiText('live.customStepPlaceholder'));
      draftOf(blk, input);
      // "Toevoegen" is a navy pill everywhere: here, in the player and in the balance.
      var add = el('button', 'xped-btn xped-btn-primary', uiText('live.addWord'));
      add.type = 'submit';
      form.append(input, add);
      form.addEventListener('submit', function (event) {
        event.preventDefault();
        var text = input.value.trim().replace(/\s+/g, ' ');
        if (!text) return;
        // The same text again ticks the row that is already there.
        var same = function (label) { return label.toLocaleLowerCase() === text.toLocaleLowerCase(); };
        var known = own.find(function (entry) { return same(entry.text); });
        var suggestion = suggestions.find(function (item) { return same(loc(item.label)); });
        var on = known ? known.on : suggestion ? ids.includes(suggestion.id) : false;
        if (!on && total() >= most) return draw(true);
        input.value = '';
        dropDraft(blk);
        if (on) {
          // Already ticked: the row itself takes the focus, and the count line says so.
          draw();
          count.textContent = uiText('live.planAlready');
          var row = list.node.querySelector('[data-option="' + CSS.escape(known ? known.id : suggestion.id) + '"]');
          if (row) row.focus();
          return undefined;
        }
        if (known) known.on = true;
        else if (suggestion) ids = ids.concat(suggestion.id);
        else addOwn(text);
        draw();
        save();
      });
      box.append(form);
    }
    draw();
    return box;
  }

  function rankingControl(blk, existing) {
    var labels = {};
    (blk.data.items || []).forEach(function (item) { labels[item.id] = item.label; });
    var order = Array.isArray(existing) && existing.length ? existing.slice() : Object.keys(labels);
    var box = el('div', 'xl-control');
    var list = el('div', 'xl-rank-list xped-options-grid');
    var initial = button('xped-btn xped-btn-primary xl-cta-btn', uiText('live.sendAnswer'), function () {
      initial.remove();
      list.querySelector('button:enabled')?.focus({ preventScroll: true });
      answer(blk, order.slice());
    });
    var Icons = window.XpedElearningIcons;
    function arrow(className, name, text, onClick) {
      var node = button('xl-rank-move el-icon-btn ' + className, Icons ? '' : text, onClick);
      if (Icons) node.append(Icons.icon(name, 18));
      return node;
    }
    function move(index, delta) {
      initial.remove();
      var moved = order.splice(index, 1)[0];
      order.splice(index + delta, 0, moved);
      draw();
      answer(blk, order.slice(), { wait: 600 });
      var target = list.children[index + delta].querySelector(delta < 0 ? '.is-up' : '.is-down');
      (target.disabled ? list.children[index + delta].querySelector('button:not(:disabled)') : target).focus();
    }
    function draw() {
      list.replaceChildren.apply(list, order.map(function (id, index) {
        // The row of the player: the yellow place and the words, then the two buttons.
        var row = el('div', 'xl-rank-item xped-rank-item');
        var up = arrow('is-up', 'chevronUp', '↑', function () { move(index, -1); });
        var down = arrow('is-down', 'chevronDown', '↓', function () { move(index, 1); });
        up.disabled = index === 0;
        down.disabled = index === order.length - 1;
        up.setAttribute('aria-label', uiText('live.moveUp', { item: loc(labels[id]) }));
        down.setAttribute('aria-label', uiText('live.moveDown', { item: loc(labels[id]) }));
        var words = el('div', 'el-btn-row');
        words.append(el('span', 'xl-rank-num xped-rank-pos', String(index + 1)), authored('span', 'xl-rank-text', labels[id]));
        var buttons = el('div', 'el-btn-row');
        buttons.append(up, down);
        row.append(words, buttons);
        return row;
      }));
    }
    draw();
    box.append(list);
    if (!given(existing) && order.length) box.append(initial);
    return box;
  }

  var CONTROLS = {
    mcq: choiceControl, image_choice: choiceControl, profile_form: profileControl, myth_fact: choiceControl, scale: scaleControl, wordcloud: wordControl,
    reflection: reflectionControl, mini_plan: planControl, ranking: rankingControl, balance_scale: balanceControl,
  };

  function renderQuestion(blk) {
    var card = el('section', 'xl-card xl-question-card');
    card.dataset.blockId = blk.id;
    var question = blk.data.question || blk.data.statement || blk.data.prompt || blk.data.title;
    if (loc(question)) card.append(authored('h2', 'xl-question-title', question));
    // Closing the answers disables every control at once, without drawing the question again.
    var fields = el('fieldset', 'xl-fields');
    var unsent = state.unsent[blk.id];
    if (unsent && (unsent.type !== blk.type || window.XpedMiniPlan.incompatible(blk, unsent.value))) delete state.unsent[blk.id];
    const existing = state.pending[blk.id]?.value ?? state.unsent[blk.id]?.value ?? state.data.myAnswers?.[blk.id];
    fields.append(CONTROLS[blk.type](blk, window.XpedMiniPlan.incompatible(blk, existing) ? undefined : existing));
    card.append(fields);
    return card;
  }

  // The right answer, once the presenter shows it in the room.
  function showReveal() {
    (state.data.currentSlide && state.data.currentSlide.blocks || []).forEach(function (blk) {
      if (blk.type !== 'myth_fact' && !(blk.type === 'mcq' && blk.data.graded !== false) && !(blk.type === 'image_choice' && blk.data.graded)) return;
      var card = mainEl.querySelector('[data-block-id="' + CSS.escape(blk.id) + '"]');
      if (!card) return;
      var on = !!(state.data.revealCorrect && state.data.resultsVisible);
      var right = blk.type === 'myth_fact' ? [blk.data.correctAnswer || 'myth']
        : (blk.data.options || []).filter(function (option) { return option.isCorrect; }).map(function (option) { return option.id; });
      // As in the player: the right answer in mint with a check, one's own wrong choice in amber with a cross,
      // the other choices faded, and under the explanation what one chose.
      var mine = [].concat((state.data.myAnswers || {})[blk.id] ?? []).filter(Boolean);
      card.querySelectorAll('.xl-choice-btn').forEach(function (btn) {
        var id = btn.dataset.option;
        var good = right.includes(id);
        btn.classList.toggle('is-correct', on && good);
        btn.classList.toggle('is-incorrect', on && !good && mine.includes(id));
        btn.classList.toggle('is-muted', on && !good && !mine.includes(id));
        var key = btn.querySelector('.xped-option-key');
        if (key) key.remove();
        if (on && (good || mine.includes(id))) {
          btn.querySelector('.xped-option-label, .xped-picture-copy').append(el('span', 'xped-option-key' + (good ? '' : ' sr-only'), good ? uiText('live.rightAnswer') : uiText('live.wrongAnswer')));
        }
      });
      var exact = mine.length === right.length && mine.every(function (id) { return right.includes(id); });
      var explanation = loc(blk.data.explanation);
      var shown = on && (explanation || mine.length) ? JSON.stringify([explanation, blk.data.explanation?._format, mine, exact]) : '';
      var old = card.querySelector('.xl-explanation');
      if (old && old.dataset.shown === shown) return;
      if (old) old.remove();
      if (!shown) return;
      var choiceLabels = mine.map(function (id) {
        if (blk.type === 'myth_fact') return statementChoices(blk).find(item => item.id === id);
        var option = (blk.data.options || []).find(function (item) { return item.id === id; });
        return option && { label: loc(option.label), localizedMap: option.label };
      }).filter(Boolean);
      var box = window.Xped.dom.answerFeedback({
        lang: displayLanguage(), courseLang: state.course.defaultLanguage,
        explanation: blk.data.explanation, text: explanation,
        choiceLabels, exact,
      });
      box.classList.add('xl-explanation');
      box.dataset.shown = shown;
      card.append(box);
    });
  }

  /* ---- A slide without a question: its message in short, and its pictures ---- */
  function firstSentences(text, max) {
    var sentences = text.trim().match(/[^.!?]+[.!?]+["”’)]*\s*|[^.!?]+$/g) || [];
    var out = '';
    for (var i = 0; i < sentences.length && i < 3; i++) {
      if (out && (out + sentences[i]).replace(/\s+/g, ' ').length > max) break;
      out += sentences[i];
    }
    return out.trim();
  }

  // Rich text uses the editor's Markdown subset. The phone needs only its words and emphasis,
  // with no links, headings or lists inside the short paragraph.
  function richSummary(source) {
    var text = '', runs = [];
    function append(words, style) {
      if (style && words) runs.push({ start: text.length, end: text.length + words.length, style });
      text += words;
    }
    function read(input, style) {
      var tokens = /\\([\\*[\]#.•()-])|\*\*((?:\\.|[^*\\\n]|\*(?!\*))+?)\*\*|\[([iu])\](.+?)\[\/\3\]|\[((?:\\.|[^\]\\\n])+)\]\((?:\\.|[^\\)\n])*\)/gi;
      var last = 0;
      for (var part of input.matchAll(tokens)) {
        append(input.slice(last, part.index), style);
        if (part[1]) append(part[1], style);
        if (part[2]) read(part[2], style | 1);
        if (part[3]) read(part[4], style | (part[3].toLowerCase() === 'i' ? 2 : 4));
        if (part[5]) read(part[5], style);
        last = part.index + part[0].length;
      }
      append(input.slice(last), style);
    }
    read(source.replace(/^[ \t]*(?:#{2,3}|\*)[ \t]+/gm, ''), 0);
    var shown = firstSentences(text, 260);
    return shown && window.XpedInline.excerpt(el('p', 'xl-info-text', shown), text, runs);
  }

  function phoneSummary(slide) {
    if (loc(slide.phoneText)) return authored('p', 'xl-info-text', slide.phoneText);
    for (var block of slide.blocks || []) {
      var data = block.data;
      if (block.type === 'richtext') {
        var summary = richSummary(loc(data.body));
        if (summary) return summary;
      }
      if (block.type === 'callout') {
        var opening = firstSentences(loc(data.body), 260);
        if (opening) return authored('p', 'xl-info-text', data.body, opening);
      }
      if (block.type === 'stat_highlight') {
        var line = authored('p', 'xl-info-text', data.headline);
        if (data.value) {
          var number = el('span', '', data.value);
          window.XpedInline?.shared(number, data, 'value');
          line.prepend(number, line.textContent ? ' · ' : '');
        }
        if (line.textContent) return line;
      }
    }
  }

  function openDrawing(source, alt) {
    var img = el('img', 'xl-viewer-image');
    img.alt = alt || '';
    img.addEventListener('load', viewerEdges);
    img.src = source;
    viewerBody.replaceChildren(img);
    viewer.showModal();
    viewerBody.scrollLeft = 0;
    fitViewer();
  }
  function fitViewer() {
    if (!viewer.open) return;
    // On a quick turn WebKit can keep the portrait image width even
    // after its orientation query changes. Fit to the actual dialog box.
    viewer.classList.toggle('is-landscape', viewer.clientWidth > viewer.clientHeight);
    viewerEdges();
  }
  /* A drawing wider than the screen says so above it, and fades at each side where more of it is, since a phone
     shows no scroll bar. Turned sideways the phone shows it whole. */
  function viewerEdges() {
    if (!viewer.open) return;
    var hidden = viewerBody.scrollWidth - viewerBody.clientWidth;
    var at = Math.abs(viewerBody.scrollLeft);
    viewerBody.dataset.more = [at > 1 ? 'start' : '', hidden - at > 1 ? 'end' : ''].join(' ').trim();
    viewerHint.hidden = hidden <= 1;
    if (hidden > 1) viewer.setAttribute('aria-describedby', viewerHint.id);
    else viewer.removeAttribute('aria-describedby');
  }
  viewerBody.addEventListener('scroll', viewerEdges, { passive: true });
  if (window.ResizeObserver) new ResizeObserver(fitViewer).observe(viewer);
  else window.addEventListener('resize', fitViewer);
  doc.getElementById('xl-viewer-close').classList.add('xped-btn', 'xped-btn-secondary');
  doc.getElementById('xl-viewer-close').addEventListener('click', function () { viewer.close(); });

  // The privacy page leads back to this session, also when its code was typed on this page.
  var privacyLink = doc.getElementById('xl-privacy-link');
  function updatePrivacyLink() {
    if (!privacyLink) return;
    var href = '/doe-mee/' + (CODE_LETTERS.test(state.code) ? encodeURIComponent(state.code) + '/' : '') + 'privacy'
      + (state.preferredLanguage ? '?lang=' + encodeURIComponent(displayLanguage()) : '');
    if (privacyLink.getAttribute('href') !== href) privacyLink.href = href;
  }
  if (privacyLink) privacyLink.addEventListener('click', updatePrivacyLink);

  /* Statements that turn into their positive counterpart, as on the big screen. Everybody turns them on their own
     phone; what was turned stays turned when the phone draws the slide again. */
  var turnedStatements = new Set();
  function statementCard(blk) {
    var pairs = (blk.data.items || []).filter(function (pair) { return loc(pair.label).trim() && loc(pair.detail).trim(); });
    if (!pairs.length) return [];
    function mark(side) {
      var node = el('span', 'xped-flip-mark' + (side ? ' is-' + side : ''));
      node.setAttribute('aria-hidden', 'true');
      return node;
    }
    var box = el('div', 'xped-flip-card');
    var heads = el('div', 'xped-flip-heads');
    ['negative', 'positive'].forEach(function (side) {
      if (!loc(blk.data[side + 'Title']).trim()) return;
      var heading = el('h2', 'xped-flip-head is-' + side);
      heading.append(mark(side), window.XpedInline.breakAtSlash(authored('span', '', blk.data[side + 'Title'])));
      heads.append(heading);
    });
    var list = el('ul', 'xped-flip-list');
    list.setAttribute('role', 'list');
    var keys = pairs.map(function (pair) { return blk.id + ':' + pair.id; });
    function draw() {
      var count = keys.filter(function (key) { return turnedStatements.has(key); }).length;
      box.classList.toggle('has-positive', count > 0);
      box.classList.toggle('is-positive', count === keys.length);
    }
    pairs.forEach(function (pair, index) {
      var button = el('button', 'xped-flip-btn');
      button.type = 'button';
      button.setAttribute('aria-pressed', String(turnedStatements.has(keys[index])));
      var sides = el('span', 'xped-flip-sides');
      sides.append(authored('span', 'xped-flip-text is-negative', pair.label), authored('span', 'xped-flip-text is-positive', pair.detail));
      button.append(mark(), sides);
      button.addEventListener('click', function () {
        var on = !turnedStatements.has(keys[index]);
        if (on) turnedStatements.add(keys[index]);
        else turnedStatements.delete(keys[index]);
        button.setAttribute('aria-pressed', String(on));
        draw();
        announce(loc(on ? pair.detail : pair.label));
      });
      var row = el('li');
      row.append(button);
      list.append(row);
    });
    draw();
    if (heads.childElementCount) box.append(heads);
    box.append(list);
    return loc(blk.data.instruction).trim() ? [authored('p', 'xl-info-caption', blk.data.instruction), box] : [box];
  }

  function renderInfoSlide(slide) {
    var blocks = slide.blocks || [];
    var card = el('section', 'xl-card xl-info-card');
    card.append(authored('h1', 'xl-title', slide.title, loc(slide.title) || uiText('live.lookAtScreenTitle')));
    // The author's own text for the phone comes before the first sentences of the slide.
    var summary = phoneSummary(slide);
    var text = summary?.textContent;
    if (summary) card.append(summary);
    // The sentence under a picture on the big screen belongs to the picture on the phone as well.
    function caption(blk) {
      var words = loc(blk.data.caption);
      if (words && words !== text) card.append(authored('p', 'xl-info-caption', blk.data.caption));
    }
    blocks.forEach(function (blk) {
      if (blk.type === 'image') {
        var img = picture(mediaFor(blk.data.media, blk.data.mediaOverrides), 'xl-info-image');
        if (!img) return;
        img.alt = loc(blk.data.alt);
        // White parts of a framed picture need the same colour behind them as on the big screen.
        if (blk.data.layout === 'framed') img.classList.add('is-framed');
        card.append(img);
        caption(blk);
      }
      if (blk.type === 'custom_visual' && blk.data.preset === 'custom-svg' && drawingOf(blk.data).svgMarkupMobile) {
        var upright = el('img', 'xl-info-drawing');
        upright.alt = loc(blk.data.alt);
        upright.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(drawingOf(blk.data).svgMarkupMobile);
        card.append(upright);
        caption(blk);
        return;
      }
      if (blk.type === 'image_cards') {
        (blk.data.options || []).forEach(function (option) {
          var row = el('div', 'xl-picture-row');
          var art = optionPicture(option);
          var copy = authored('span', 'xl-choice-text', option.label);
          if (loc(option.detail)) copy.append(authored('small', '', option.detail));
          if (art) row.append(art);
          row.append(copy);
          card.append(row);
        });
      }
      if (blk.type === 'statement_flip') statementCard(blk).forEach(function (part) { card.append(part); });
      if (blk.type === 'data_table') {
        // What the numbers stand for, as the big screen says above its table.
        var heading = loc(blk.data.title);
        if (heading && heading !== loc(slide.title) && heading !== text) card.append(authored('h2', 'xl-table-title', blk.data.title));
        (blk.data.rows || []).forEach(function (line) {
          var row = el('div', 'xl-table-row');
          row.append(authored('strong', '', line.label));
          (blk.data.columns || []).forEach(function (column, index) {
            var cell = authored('span', '', column.label);
            var value = el('b', '', (line.values || [])[index] || '');
            window.XpedInline?.shared(value, line, 'cell-' + column.id);
            cell.append(value);
            row.append(cell);
          });
          card.append(row);
        });
        caption(blk);
      }
      if (blk.type === 'custom_visual' && blk.data.preset === 'custom-svg' && blk.data.svgMarkup) {
        var source = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(drawingOf(blk.data).svgMarkup);
        card.append(button('xped-btn xped-btn-secondary xl-secondary-btn', uiText('live.showDrawing'), function () { openDrawing(source, loc(blk.data.alt)); }));
      }
    });
    card.append(el('p', 'xl-hint', uiText('live.lookAtScreenHelp')));
    return card;
  }

  function canSendFeedback(option) {
    return state.data.storesAnswers && state.data[option] && state.consentVersion &&
      state.consentVersion === state.data.collectionVersion && (window.XpedPhonePreview || state.feedbackToken);
  }

  // A note is private and sent only on request, never queued or added to the room's answers.
  async function sendFeedback(data) {
    if (!checkRecord() || !canSendFeedback(data.stepComment ? 'allowStepComments' : 'collectPilotFeedback')) {
      throw new Error('feedbackFailed');
    }
    var response = await fetch('/api/elearning/public/live/' + encodeURIComponent(state.code) + '/answer', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Xped-Participant': state.sid || state.legacySid },
      body: JSON.stringify({
        ...data, consent: true, collectionVersion: state.consentVersion, language: displayLanguage(),
        feedbackToken: state.feedbackToken,
      }),
    });
    var result = await response.json();
    if (!response.ok || !result.stored) {
      throw new Error(result.error_code === 'step_comment_limit' ? 'stepCommentLimit' : 'feedbackFailed');
    }
  }

  function updateComment(previous) {
    var slide = state.data.currentSlide;
    var shown = mainEl.querySelector('.ac-step-comment');
    if (!slide || !mainEl.querySelector('.xl-question-card, .xl-info-card') || !canSendFeedback('allowStepComments')) {
      if (shown) shown.remove();
      return;
    }
    if (previous) previous.changeLanguage(displayLanguage());
    if (!shown) mainEl.append(previous || window.XpedParticipantFeedback.comment({
      lang: displayLanguage(),
      submit: window.XpedPhonePreview ? null : function (text) {
        return sendFeedback({ stepComment: { stepId: slide.stepId, comment: text } });
      },
    }));
  }

  /* Each item that plays a role gets a score from 1 to 5. An answer kept from before scores shows its levels
     as scores; the first change sends the new kind of answer. */
  function balanceControl(blk, existing) {
    return window.XpedBalance.picker({
      data: blk.data, value: existing, lang: displayLanguage(), defaultLang: state.course.defaultLanguage, loc: loc,
      own: blk.data.allowLearnerPersonalize !== false,
      // Several quick taps send one answer.
      onChange: function (value) { answer(blk, value, { wait: 350 }); },
    });
  }

  function courseTitle() {
    var course = state.course;
    return loc(course.startPage && course.startPage.title) || course.title || 'xPEDitie Pijn';
  }
  // Keep the original expedition name on existing cards. A translation can use the localized welcome
  // title, and the author's dedicated card title takes precedence on the image, PDF and copied text.
  function closingTitle() {
    var course = state.course;
    return loc(course.startPage?.takeaway?.titles?.course) ||
      (displayLanguage() === course.defaultLanguage && course.title) || courseTitle();
  }

  /* The closing card as plain text, for notes or a message to oneself. A heading that ends in a question mark
     or a full stop gets no colon; the balance keeps its two sides with a score per item, as on the card, and a
     scale names its ends. */
  function summaryText(points, kept) {
    var Balance = window.XpedBalance;
    var list = function (items) { return items.map(function (item) { return '- ' + item; }).join('\n'); };
    var label = function (text) {
      var clean = String(text || '').trim();
      return /[?!.:…]$/.test(clean) ? clean : clean + ':';
    };
    var parts = [closingTitle(), list(points || [])].concat(kept.map(function (entry) {
      var body = list(entry.kind === 'mini_plan' ? entry.items.map(window.XpedMiniPlan.itemText) : entry.items);
      if (entry.balance && Balance) {
        body = ['load', 'resource'].filter(function (side) { return (entry.balance.sides[side] || []).length; }).map(function (side) {
          return label(entry.balance.titles[side]) + '\n' + list(Balance.byColour(entry.balance.sides[side]).map(function (item) {
            return Balance.listLine(item, displayLanguage(), entry.balance.style);
          }));
        }).join('\n');
      } else if (entry.ends) {
        var ends = entry.ends;
        var value = entry.items[0];
        body = list([ends.low && ends.high
          ? uiText('live.copyScale', { value: value, min: ends.min, max: ends.max, low: ends.low, high: ends.high })
          : uiText('live.copyScaleRange', { value: value, min: ends.min, max: ends.max })]);
      }
      return entry.heading ? label(entry.heading) + '\n' + body : body;
    }));
    return parts.filter(Boolean).join('\n\n');
  }

  function keptAnswers() {
    var language = displayLanguage();
    return Object.values(state.kept).map(entry => entry.variants?.[language] || entry).sort(function (a, b) { return a.slide - b.slide; });
  }
  function renderEndedView() {
    var draft = mainEl.querySelector('.ac-feedback')?.draft?.();
    var card = el('section', 'xl-card xl-ended-card');
    card.append(
      el('h1', 'xl-title', uiText('live.endedTitle')),
      el('p', 'xl-sub', uiText('live.endedHelp')),
    );

    var actions = el('div', 'xl-ended-actions xl-ended-cards');
    actions.append(el('div', 'xl-ended-panel'));
    card.append(actions);
    var feedbackActions = el('div', 'xl-ended-actions el-no-print');
    if (canSendFeedback('collectPilotFeedback')) card.append(feedbackActions);
    // The editor's phone preview keeps nothing, so it has nothing to wipe.
    if (!window.XpedPhonePreview) card.append(eraseDisclosure());
    show(card);
    if (canSendFeedback('collectPilotFeedback')) {
      window.XpedParticipantFeedback.attach(card, feedbackActions, {
        draft: draft,
        lang: displayLanguage(), startPage: state.course.startPage, loc: loc, hasCards: true, sent: state.pilotSent,
        submit: window.XpedPhonePreview ? null : async function (feedback) {
          await sendFeedback({ pilotFeedback: feedback });
          state.pilotSent = true;
          remember();
        },
      });
    }
    focusHeading();
    window.scrollTo({ top: 0, behavior: 'instant' });
    refreshClosingCard();
  }

  // An answer already counted in the room can arrive back on the phone after the meeting ends.
  // Refresh only the take-home panel. Keep focus on the same action and leave the erase form alone.
  function refreshClosingCard() {
    var actionsBox = mainEl.querySelector('.xl-ended-cards');
    if (!actionsBox) return;
    var panelBox = actionsBox.querySelector('.xl-ended-panel');
    var kept = keptAnswers();
    var last = function (kind) { return kept.filter(function (entry) { return entry.kind === kind; }).pop() || null; };
    var steps = kept.filter(entry => entry.kind === 'mini_plan').flatMap(entry => entry.items);
    var balance = last('balance_scale');
    var startPage = state.course.startPage || {};
    var content = {
      title: closingTitle(), lang: displayLanguage(), balance: balance && balance.balance,
      privateBalances: kept.map(entry => entry.privateScale).filter(Boolean),
      plan: steps.length ? { items: steps } : null,
      answers: kept.filter(function (entry) { return entry.kind !== 'mini_plan' && entry !== balance; }).map(function (entry) {
        if (entry.kind === 'balance_scale') return { kind: entry.kind, heading: entry.heading, items: entry.items, balance: entry.balance };
        if (!entry.ends) return entry;
        var range = entry.ends.min + '–' + entry.ends.max;
        return Object.assign({}, entry, { items: [entry.items[0] + ' (' + range + ')'] });
      }),
    };
    var picked = mediaFor(startPage.heroMedia, startPage.heroMediaOverrides);
    if (picked && picked.kind === 'xped') content.picture = picked.staticPath;

    // Keep the manual copy field mounted and focused. A late answer may add text before the
    // selected words. If everything was selected, include the new answer in the selection.
    function updateSelection(manual) {
      var start = manual.selectionStart;
      var end = manual.selectionEnd;
      var direction = manual.selectionDirection;
      var selected = manual.value.slice(start, end);
      var all = selected === manual.value;
      manual.value = summaryText(content.points, keptAnswers());
      if (all) end = manual.value.length;
      else if (selected && manual.value.slice(start, end) !== selected) {
        var moved = manual.value.indexOf(selected);
        if (moved >= 0) {
          start = moved;
          end = start + selected.length;
        }
      }
      manual.setSelectionRange(start, end, direction);
    }

    // Keep an erase action in place when pictures arrive above it. Leave the reader
    // alone if they already scrolled away or moved focus to a different control.
    function beforePictures() {
      var focused = doc.activeElement;
      var disclosure = actionsBox.parentElement.querySelector('.xl-forget');
      if (!disclosure || (!disclosure.contains(focused) && !(disclosure.open && focused === doc.body))) return;
      var target = disclosure.open ? disclosure.querySelector('.xl-forget-actions') : focused;
      var bounds = target.getBoundingClientRect();
      if (bounds.top < 0 || bounds.bottom > innerHeight) return;
      var scroll = window.scrollY;
      requestAnimationFrame(function () {
        if (!target.isConnected || doc.activeElement !== focused || window.scrollY !== scroll) return;
        var shift = target.getBoundingClientRect().top - bounds.top;
        if (shift <= 0) return;
        window.scrollBy({ top: shift, behavior: 'instant' });
        // While opening, the browser can scroll only part of the picture height.
        // Remember where it actually stopped so the disclosure can finish the move.
        if (disclosure.open && disclosure._openingScroll === scroll) disclosure._openingScroll = window.scrollY;
      });
    }

    // A clipboard request can complete before or after a panel swap. The confirmation
    // only applies to the set of answers that was actually copied.
    function showCopied(source) {
      if (panelBox.querySelector('.xs-panel')?._takeHome !== source) return;
      var notice = panelBox.querySelector('.xs-status');
      if (!notice) return;
      notice._copiedFor = source;
      notice.dataset.tone = 'success';
      notice.textContent = uiText('live.copied');
    }
    function replacePanel(...nodes) {
      var notice = panelBox.querySelector('.xs-status');
      var actions = '.xs-strip, .xs-more-toggle, .xs-buttons button, .xs-how summary';
      var menuOpen = panelBox.querySelector('.xs-more .el-dd-menu')?.contains(doc.activeElement);
      var index = Array.from(panelBox.querySelectorAll(actions)).indexOf(doc.activeElement);
      var previous = Array.from(panelBox.querySelectorAll('.xs-keep input'), function (input) {
        return { title: input.parentElement.textContent, checked: input.checked, focused: input === doc.activeElement };
      });
      var left = panelBox.querySelector('.xs-strip')?.scrollLeft;
      panelBox.replaceChildren(...nodes);
      if (notice?.textContent === uiText('live.copied') && !panelBox.querySelector('.xs-status')?.textContent) {
        showCopied(notice._copiedFor);
      }
      if (menuOpen) panelBox.querySelector('.xs-more-toggle')?.click();
      else if (index >= 0) panelBox.querySelectorAll(actions)[index]?.focus({ preventScroll: true });
      var strip = panelBox.querySelector('.xs-strip');
      if (!strip || !previous.length) return;
      // A new card can precede one already unticked. Repeated titles keep their order.
      strip.querySelectorAll('.xs-keep input').forEach(function (input) {
        var match = previous.findIndex(function (item) { return item.title === input.parentElement.textContent; });
        if (match < 0) return;
        var before = previous.splice(match, 1)[0];
        input.checked = before.checked;
        if (before.focused) input.focus({ preventScroll: true });
      });
      // Recalculate the download count after restoring the participant's selection.
      strip.dispatchEvent(new Event('change'));
      if (previous.some(function (item) { return item.focused; })) strip.focus({ preventScroll: true });
      strip.scrollLeft = left;
    }
    // If the phone blocks a clipboard write, offer the text to select and copy by hand.
    var copy = {
      label: uiText('live.copySummary'),
      run: async function (say) {
        var source = panelBox.querySelector('.xs-panel')?._takeHome;
        try {
          await navigator.clipboard.writeText(summaryText(content.points, keptAnswers()));
          actionsBox.querySelector('.xl-copy-problem')?.remove();
          actionsBox.querySelector('textarea')?.remove();
          showCopied(source);
        } catch (_) {
          say('');
          var manual = actionsBox.querySelector('textarea');
          if (!manual) {
            var copyProblem = el('div', 'ac-notice xl-copy-problem');
            copyProblem.dataset.tone = 'error';
            copyProblem.setAttribute('role', 'alert');
            copyProblem.append(el('p', 'ac-notice-text', uiText('live.copyFailed')));
            manual = el('textarea', 'xl-textarea');
            manual.readOnly = true;
            manual.rows = 8;
            manual.setAttribute('aria-label', uiText('live.copySummary'));
            actionsBox.append(copyProblem, manual);
          }
          manual.value = summaryText(content.points, keptAnswers());
          if (manual.closest('[hidden]')) return;
          manual.focus();
          manual.select();
          // iOS selects a read-only field only with a range.
          manual.setSelectionRange(0, manual.value.length);
          manual.scrollIntoView({ block: 'center', behavior: 'instant' });
        }
      },
    };
    loadSummaryCard().then(function (maker) {
      if (!panelBox.isConnected) return;
      Object.assign(content, maker.takeaway(startPage, loc, content.lang, state.course.defaultLanguage));
      if (!content.points.length) content.points = [uiText('live.defaultTakeaway')];
      var panel = maker.panel(content, [copy], actionsBox, { card: actionsBox.parentElement, beforePictures: beforePictures });
      actionsBox.querySelector(':scope > .xs-panel[hidden]')?.remove();
      var current = panelBox.querySelector('.xs-panel');
      if (!current) return replacePanel(panel);
      // Copy and print already include the latest answer, even during a press.
      current._takeHome = panel._takeHome;
      var manual = actionsBox.querySelector('textarea');
      if (manual) updateSelection(manual);
      // The maker renders only mounted panels. Keep the old pictures visible while the next
      // set renders, and discard this set if another reply supersedes it.
      panel.hidden = true;
      actionsBox.append(panel);
      // The making notice clears when they are ready, or changes to a warning on failure.
      var ready = new MutationObserver(function () {
        ready.disconnect();
        if (!panel.isConnected) return;
        panel.hidden = false;
        replacePanel(panel);
      });
      ready.observe(panel.querySelector('.xs-status'), { childList: true });
    }, function () {
      // Without the pictures the text can still be copied.
      var note = el('p', 'ac-notice xs-status', uiText('live.saveImageFailed'));
      note.dataset.tone = 'warning';
      note.setAttribute('role', 'status');
      var only = el('div', 'xs-buttons');
      only.append(button('xped-btn xped-btn-secondary', copy.label, function () {
        // The note about the pictures comes back when there is nothing new to say.
        copy.run(function (words, tone) {
          note.textContent = words || uiText('live.saveImageFailed');
          note.dataset.tone = words ? tone || 'info' : 'warning';
        });
      }));
      replacePanel(only, note);
    });
  }

  /* Wiping this meeting from the phone. It is offered only on the closing card, under the take-home
     actions, so it never sits under the questions while the session runs. */
  function eraseDisclosure() {
    var panel = el('details', 'xl-forget');
    panel.id = 'xl-forget';
    var summary = el('summary', '', uiText('live.eraseMeeting'));
    var confirm = el('div', 'xl-forget-confirm');
    var buttons = el('div', 'xl-forget-actions');
    function close() {
      panel.open = false;
      summary.focus();
    }
    var cancel = button('xped-btn xped-btn-secondary', uiText('live.eraseCancel'), close);
    cancel.id = 'xl-forget-cancel';
    var wipe = button('xped-btn xped-btn-primary', uiText('live.eraseConfirm'), function () {
      write(keepKey(), null);
      forgetOld();
      leaveLocalRecord(true);
    });
    wipe.id = 'xl-forget-confirm';
    buttons.append(cancel, wipe);
    confirm.append(el('p', 'xl-forget-help', uiText('live.eraseHelp')), buttons);
    panel.append(summary, confirm);
    // The buttons stay clear of the status line at the foot of the screen.
    function showActions() {
      if (!panel.open) return;
      confirm.scrollIntoView({ block: 'nearest' });
      panel._openingScroll = window.scrollY;
    }
    panel.addEventListener('toggle', showActions);
    // When the disclosure animates, the page can only scroll its full height after it opens.
    // A delayed transition must respect a reader who has since scrolled away.
    panel.addEventListener('transitionend', function (event) {
      if ((event.target === panel || event.target === summary) && window.scrollY === panel._openingScroll) showActions();
    });
    // Escape closes it again, like "Annuleren".
    panel.addEventListener('keydown', function (event) {
      if (event.key !== 'Escape' || !panel.open) return;
      event.preventDefault();
      close();
    });
    return panel;
  }

  var summaryCardPromise = null;
  function loadSummaryCard() {
    // The image maker is only needed at the end of a session.
    if (window.XpedSummaryCard) return Promise.resolve(window.XpedSummaryCard);
    if (!summaryCardPromise) {
      summaryCardPromise = new Promise(function (resolve, reject) {
        var script = doc.createElement('script');
        script.src = doc.body.dataset.summaryCardSrc || '';
        script.onload = function () { if (window.XpedSummaryCard) resolve(window.XpedSummaryCard); else reject(new Error('missing')); };
        script.onerror = function () { summaryCardPromise = null; reject(new Error('unavailable')); };
        doc.head.append(script);
      });
    }
    return summaryCardPromise;
  }

  // A new screen gets the focus on its heading, so a screen reader starts there.
  function focusHeading() {
    var heading = mainEl.querySelector('h1, h2');
    if (!heading) return;
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  }

  /* What the slide holds, without what showing the right answer adds. A colleague who edits the course while it is
     presented changes this, and the phone then draws the slide again, also when its number stayed the same. */
  var ANSWER_KEYS = ['correctAnswer', 'explanation', 'isCorrect'];
  function slideContent(slide) {
    return slide ? JSON.stringify(slide, function (key, value) { return ANSWER_KEYS.includes(key) || key === 'slideIndex' ? undefined : value; }) : '';
  }
  // Which slide a reply is about: its step, which keeps its name when a colleague moves slides; else its number.
  function slideId(data) {
    return data.currentSlide && data.currentSlide.stepId ? 'step:' + data.currentSlide.stepId : 'slide:' + data.slideIndex;
  }

  /* Where somebody is typing or choosing, so the same question drawn again with new content keeps them there. A field is
     found again by what it is, never by its place: when a colleague removes a choice above it, Enter still picks the same one. */
  var FIELDS = 'input, textarea, select, button';
  var TEXT_FIELDS = 'textarea, input:not([type=button]):not([type=checkbox]):not([type=radio]):not([type=range])';
  function fieldKey(node, card) {
    if (node.dataset.option) return 'option:' + node.dataset.option;
    if (node.dataset.value) return 'value:' + node.dataset.value;
    if (node.name) return 'name:' + node.name;
    if (node.type === 'range') return 'range';
    if (node.matches(TEXT_FIELDS)) return 'text:' + Array.from(card.querySelectorAll(TEXT_FIELDS)).indexOf(node);
    return '';
  }
  function focusPlace() {
    var active = doc.activeElement;
    var card = active && active.closest ? active.closest('.xl-question-card') : null;
    var key = card && active.matches(FIELDS) ? fieldKey(active, card) : '';
    return key ? { block: card.dataset.blockId, key: key, start: active.selectionStart, end: active.selectionEnd } : null;
  }
  function restoreFocus(place) {
    var card = place && Array.from(mainEl.querySelectorAll('.xl-question-card')).find(function (node) { return node.dataset.blockId === place.block; });
    var field = card && Array.from(card.querySelectorAll(FIELDS)).find(function (node) { return fieldKey(node, card) === place.key; });
    if (!field) return;
    field.focus({ preventScroll: true });
    if (typeof place.start === 'number' && field.setSelectionRange) {
      try { field.setSelectionRange(place.start, place.end); } catch (_) { /* a field without a caret */ }
    }
  }

  function renderLiveView() {
    if (!state.data) return;
    updateLanguage();
    codeBadge.hidden = false;
    codeBadge.textContent = state.code.slice(0, 3) + ' ' + state.code.slice(3);

    if (!state.joined) {
      if (state.data.status === 'ended') {
        stopPolling();
        renderOverView();
      } else renderWelcomeCard();
      return;
    }

    var head = [
      state.data.status,
      slideId(state.data),
      state.data.spotlightActive ? '1' : '0',
      state.data.isSpotlightHost ? '1' : '0',
      state.data.full || '',
    ].join('|');
    // The presenter may switch the language: the same slide is drawn again in it, and whoever was typing stays in place.
    var key = head + '\n' + displayLanguage() + '\n' + slideContent(state.data.currentSlide) + '\n' + JSON.stringify(state.course.categories || []);
    if (state.data.currentSlide?.blocks?.some(isDetailedPlan)) key += '\n' + planCollecting();
    if (key === state.lastRenderedKey) {
      // Only switches changed: the question stays as it is, with its focus and its text.
      closeQuestions();
      showReveal();
      showAnswerStatus();
      updateComment();
      return;
    }
    var unsent = (state.questionIds || []).some(function (id) { return String(state.drafts[id] || '').trim(); });
    // The same slide with new content, after a colleague's edit: whoever was typing stays in place, and the page does not move.
    var sameSlide = !!state.lastRenderedKey && head === state.lastRenderedHead;
    if (!sameSlide && viewer.open) viewer.close();
    var place = sameSlide ? focusPlace() : null;
    // Keep an unsent note in the page across edits to this step, never in the saved meeting.
    var comment = sameSlide && mainEl.querySelector('.ac-step-comment');
    var activeCommentField = comment && comment.contains(doc.activeElement) && doc.activeElement;
    var scrolled = window.scrollY;
    state.lastRenderedKey = key;
    state.lastRenderedHead = head;
    var chosen = !!state.data.isSpotlightHost && !state.wasSpotlightHost;
    state.wasSpotlightHost = !!state.data.isSpotlightHost;
    state.questionIds = [];
    if (!sameSlide) showStatus('', '');

    if (state.data.status === 'ended') {
      stopPolling();
      letSleep();
      renderEndedView();
      return;
    }

    /* The session has no place for this phone: the room is full, or its network brought as many phones as one
       network may. The phone keeps asking and joins as soon as a place frees up. */
    if (state.data.full) {
      var fullCard = el('section', 'xl-card xl-wait-card');
      fullCard.append(
        el('h1', 'xl-title', uiText('live.fullTitle')),
        el('p', 'xl-sub', state.data.full === 'room' ? uiText('live.fullRoomHelp') : uiText('live.fullHelp')),
      );
      show(fullCard);
      focusHeading();
      announce(uiText('live.fullTitle'));
      return;
    }

    var slide = state.data.currentSlide;
    if (!slide || state.data.slideIndex === 0) {
      var waitCard = el('section', 'xl-card xl-wait-card');
      waitCard.append(
        el('h1', 'xl-title', uiText('live.connectedTitle')),
        el('p', 'xl-sub', uiText('live.waitingForStart')),
      );
      show(waitCard);
      focusHeading();
      return;
    }

    if (state.data.spotlightActive && !state.data.isSpotlightHost) {
      var pauseCard = el('section', 'xl-card xl-wait-card');
      pauseCard.append(
        el('h1', 'xl-title', uiText('live.spotlightWatchTitle')),
        el('p', 'xl-sub', uiText('live.spotlightWatchHelp')),
      );
      show(pauseCard);
      focusHeading();
      announce(uiText('live.spotlightWatchTitle'));
      return;
    }

    var questions = (slide.blocks || []).filter(function (b) { return QUESTIONS.includes(b.type); });
    if (questions.length) {
      state.questionIds = questions.map(function (b) { return b.id; });
      var container = el('div', 'xl-slide-wrap');
      if (state.data.isSpotlightHost) container.append(el('div', 'xl-spotlight-host-banner', uiText('live.youAreOnScreen')));
      container.append.apply(container, questions.map(renderQuestion));
      show(container);
      closeQuestions();
      showReveal();
      showAnswerStatus();
      var first = questions[0];
      // Chosen for the big screen: that is the news, also on a question this phone already shows.
      if (chosen) announce(uiText('live.youAreOnScreen'));
      else if (!sameSlide) announce(uiText('live.newQuestion', { question: loc(first.data.question || first.data.statement || first.data.prompt || first.data.title) || loc(slide.title) }));
    } else {
      show(renderInfoSlide(slide));
      if (!sameSlide) announce(loc(slide.title) || uiText('live.lookAtScreenTitle'));
    }
    updateComment(comment);
    if (sameSlide) {
      restoreFocus(place);
      if (activeCommentField && activeCommentField.isConnected) activeCommentField.focus({ preventScroll: true });
      window.scrollTo({ top: scrolled });
      return;
    }
    focusHeading();
    window.scrollTo({ top: 0 });
    if (unsent && !questions.some(function (b) { return state.drafts[b.id]; })) {
      showStatus('note', uiText('live.draftKept'));
      setTimeout(function () { if (statusBar.dataset.kind === 'note') showAnswerStatus(); }, 4000);
    }
  }

  /* What one question to the server found: 'ok'; 'gone' when the session does not exist (any more);
     'invalid' for a code that cannot exist; 'refused' when the server will not answer this phone;
     'busy' when it asks to wait; and 'offline' for a hiccup that is worth another try. */
  async function fetchState(initial) {
    if (!state.code) {
      renderCodeEntry();
      return 'refused';
    }
    // A question is on its way already; whoever sent it decides about the next one.
    if (state.inFlight && !state.inFlight.signal.aborted && !initial) return 'skipped';
    var seq = ++state.requestSeq;
    var controller = new AbortController();
    state.inFlight = controller;
    try {
      var headers = {};
      if (!initial && state.etag) headers['If-None-Match'] = state.etag;
      if (state.joined) {
        if (!checkRecord(false)) return 'refused';
        headers['X-Xped-Participant'] = state.sid || state.legacySid;
        if (state.legacySid) headers['X-Xped-Renew-Participant'] = '1';
        else if (!doc.hidden) headers.Prefer = 'wait=2';
      }
      var resp = await fetch('/api/elearning/public/live/' + encodeURIComponent(state.code), {
        headers: headers,
        cache: 'no-store',
        signal: controller.signal,
      });
      if (state.inFlight !== controller) return 'skipped';
      var after = Number(resp.headers.get('X-Poll-After'));
      if (after > 0) state.pollAfter = Math.min(10000, Math.max(80, after * 1000));
      if (resp.status === 304) return 'ok';
      if (resp.status === 404) return 'gone';
      if (resp.status === 400) return 'invalid';
      if (resp.status === 429) {
        state.retryAt = Date.now() + waitAsked(resp);
        return 'busy';
      }
      if (resp.status >= 500) return 'offline';
      if (!resp.ok) return 'refused';
      var data = await resp.json();
      // A slower, older reply must not replace a newer one.
      if (seq < state.appliedSeq) return 'ok';
      state.appliedSeq = seq;
      var moved = state.data && slideId(data) !== slideId(state.data);
      if (moved) {
        state.localAnswers = {};
        state.localAt = {};
      }
      // Asked after the server took these answers, and still without them: the server lost them, for example in a restart.
      var lost = Object.keys(state.localAnswers).filter(function (id) {
        return given(state.localAnswers[id]) && seq > (state.localAt[id] || 0) && !(data.myAnswers && id in data.myAnswers);
      });
      data.myAnswers = Object.assign({}, data.myAnswers || {}, state.localAnswers);
      state.etag = resp.headers.get('ETag') || '';
      state.data = data;
      // The room moved on while offline or while waiting to send. Keep that choice on this phone
      // and wait for an explicit retry. An in-flight answer can still come back successfully.
      var missed = moved && (state.questionIds || []).some(function (id) { return state.unsent[id] && !state.pending[id]; });
      Object.keys(state.pending).forEach(function (id) {
        var item = state.pending[id];
        if (item.sent || canDeliver(id)) return;
        keepUnsent(id, item);
        missed = true;
      });
      if (state.legacySid && data.participantToken) {
        state.sid = data.participantToken;
        state.legacySid = '';
      }
      if (data.feedbackToken && data.collectionVersion === state.consentVersion) state.feedbackToken = data.feedbackToken;
      learnCourse(data);
      window.XpedBalance.setCategories(state.course.categories);
      remember();
      if (data.participantToken) forgetOld();
      renderLiveView();
      if (missed) showRefusal();
      sendAgain(lost);
      return 'ok';
    } catch (_) {
      // No connection, or a page instead of an answer while the server restarts.
      return state.inFlight === controller ? 'offline' : 'skipped';
    } finally {
      if (state.inFlight === controller) state.inFlight = null;
    }
  }

  // The answers go again to a server that no longer has them, while their questions are open on this phone.
  function sendAgain(ids) {
    var blocks = (state.data.currentSlide && state.data.currentSlide.blocks) || [];
    ids.forEach(function (id) {
      var blk = blocks.find(function (block) { return block.id === id; });
      if (blk && canDeliver(id) && given(state.localAnswers[id]) && !state.pending[id] && !state.unsent[id]) answer(blk, state.localAnswers[id]);
    });
  }

  // The session no longer exists, for example with its course: a phone that took part keeps its closing card.
  function sessionGone() {
    stopPolling();
    letSleep();
    state.data = Object.assign({ slideIndex: 0 }, state.data || {}, { status: 'ended', currentSlide: null, storesAnswers: false });
    state.lastRenderedKey = '';
    renderLiveView();
  }

  function stopPolling() {
    state.polling = false;
    clearTimeout(state.pollTimer);
    state.pollTimer = null;
  }

  /* How long until the next question to the server. A hidden phone checks in rarely but often enough
     to stay counted. After a hiccup the wait doubles and is drawn at random up to that, so a room
     that lost the server comes back spread out instead of all at once. */
  function pollDelay(failures) {
    // A fast healthy connection must still back off at the normal pace on failure.
    var most = Math.min(30000, Math.max(POLL_AFTER, state.pollAfter) * Math.pow(2, failures));
    var wait = doc.hidden ? 15000 : !failures ? state.pollAfter * (0.85 + Math.random() * 0.3) : 1000 + Math.random() * (most - 1000);
    // A server that asked to wait gets its time, also when the phone was back in view or online meanwhile.
    return Math.max(state.retryAt - Date.now(), wait);
  }

  // One question to the server; its answer decides when the next one goes.
  async function pollOnce() {
    var result = await fetchState(false);
    if (!state.polling || result === 'skipped') return;
    if (result === 'gone') return sessionGone();
    if (result === 'invalid' || result === 'refused') {
      stopPolling();
      showStatus('refused', uiText('live.connectionError'));
      return;
    }
    var ok = result === 'ok';
    var back = ok && state.failures > 1;
    state.failures = ok ? 0 : Math.min(state.failures + 1, 5);
    if (state.failures === 2) showStatus('offline', uiText('live.offline'));
    if (back && statusBar.dataset.kind === 'offline') showAnswerStatus();
    if (ok) sendWaiting();
    scheduleNextPoll();
  }

  function scheduleNextPoll() {
    clearTimeout(state.pollTimer);
    if (!state.polling) return;
    state.pollTimer = setTimeout(pollOnce, pollDelay(state.failures));
  }

  // Asks at once instead of at the next turn, for example when the phone is back online or in view again.
  function pollNow() {
    if (!state.polling) return;
    clearTimeout(state.pollTimer);
    // A server that asked to wait gets its time first.
    if (state.retryAt > Date.now()) scheduleNextPoll();
    else pollOnce();
  }

  function startPolling() {
    stopPolling();
    state.polling = true;
    state.failures = 0;
    scheduleNextPoll();
  }

  doc.addEventListener('visibilitychange', function () {
    if (doc.hidden) return;
    if (state.joined && !checkRecord()) return;
    pollNow();
    keepAwake();
  });

  /* A phone that already joined goes straight back to its question or its closing card. A server
     that cannot be reached yet, for example while it restarts, is asked again and again. */
  function start() {
    var back = restore();
    clearTimeout(state.connectTimer);
    connect(back, 0);
  }
  async function connect(back, attempt) {
    state.connectTimer = 0;
    state.connectBack = back;
    var result = await fetchState(true);
    if (result === 'ok') {
      if (!back || !state.data || state.data.status === 'ended') return;
      keepAwake();
      startPolling();
      return;
    }
    if (result === 'gone' && back) return sessionGone();
    if (result === 'gone') return renderCodeEntry(uiText('live.sessionNotFound'));
    if (result === 'invalid') return renderCodeEntry(codeProblem(state.code) || uiText('live.codeLetters'));
    if (result === 'refused') return renderCodeEntry(uiText('live.connectionError'));
    renderConnecting();
    state.connectTimer = setTimeout(function () { connect(back, attempt + 1); }, pollDelay(Math.min(attempt + 1, 5)));
  }

  forgetOld();
  if (new URLSearchParams(location.search).get('erased') === '1') {
    history.replaceState(null, '', location.pathname);
    showStatus('note', uiText('live.erased'));
  }
  if (state.code) start();
  else renderCodeEntry();
})();
