(function () {
  'use strict';

  var Model = window.XpedElearningModel;
  var Icons = window.XpedElearningIcons;
  var Blocks = window.XpedElearningBlocks;
  var RouteMap = window.XpedElearningRouteMap;

  var academyPlayer = document.body.dataset.siteTitle === 'xPED Academy';
  if (academyPlayer) {
    var learnerScheme = window.matchMedia('(prefers-color-scheme: dark)');
    var updateLearnerScheme = function () {
      document.body.dataset.learnerAppearance = learnerScheme.matches ? 'dark' : 'light';
    };
    updateLearnerScheme();
    learnerScheme.addEventListener('change', updateLearnerScheme);
  }

  // Use the dimensions of the phone preview when the editor supplies a frame.
  var phonePreview = window.XpedPhonePreview || {};
  var shareToken = document.body.dataset.shareToken || '';
  var params = new URLSearchParams(window.location.search);
  var cohort = (params.get('cohort') || params.get('groep') || '').trim() || 'default';
  if (!/^[a-zA-Z0-9_.-]{1,48}$/.test(cohort)) cohort = 'default';
  var queryLang = params.get('lang') || '';
  var courseURL = '/api/elearning/public/' + encodeURIComponent(shareToken)
    + (academyPlayer && cohort !== 'default' ? '?cohort=' + encodeURIComponent(cohort) : '');
  var groupStarted = false;
  var checkingGroup = false;

  var mainEl = document.getElementById('el-player-main');
  var langHost = document.getElementById('el-player-lang-host');
  var mapBtn = document.getElementById('el-player-map-btn');
  var homeBtn = document.getElementById('el-player-home-btn');
  var courseLabelEl = document.getElementById('el-player-course-label');
  var progressFillEl = document.getElementById('el-player-progress-fill');
  var routeDialog = document.getElementById('el-player-route-dialog');
  var routeBody = document.getElementById('el-player-route-body');
  var comfortDd = document.getElementById('el-comfort-dd');
  var comfortTrigger = document.getElementById('el-comfort-trigger');

  var MAX_STEP_COMMENTS = 60;
  var storageKey = 'xped_el_progress_' + shareToken;
  var groupKeyPrefix = storageKey + ':group:';
  var groupProgressKey = groupKeyPrefix + cohort;
  var consentKey = groupProgressKey + ':consent';
  var revisionKey = groupProgressKey + ':revision';
  var unsentKey = groupProgressKey + ':unsent';
  var lastProgress = null;
  var consentOnOpen = null;
  var state = {
    exp: null,
    lang: 'nl',
    hasSavedLanguage: false,
    canSaveLocally: true,
    responseQueue: Promise.resolve(),
    resumeResponse: null,
    consent: null,
    consentStored: false,
    sharedAnswers: Object.create(null),
    answerRevision: 0,
    answerEdits: Object.create(null),
    savedRevision: 0,
    sharedVisits: [],
    view: 'start',
    navDir: 'next',
    navHistory: [],
    modIdx: 0,
    stepIdx: 0,
    lastModIdx: 0,
    lastStepIdx: 0,
    lastModuleId: null,
    lastStepId: null,
    themePref: 'default',
    sessionId: 'lrn_' + crypto.randomUUID(),
    answers: Object.create(null),
    peerDisclosureTypes: Object.create(null),
    visitedStepIds: [],
    completedModuleIds: [],
    stepComments: [],
    pilotSent: false,
    syncTimer: null,
    // A change is unsynced until the server confirms it. A save that failed is sent again with backoff; the full
    // state makes a repeat harmless.
    unsynced: false,
    unsyncedCompleted: false,
    changes: 0,
    retryTimer: null,
    retryAttempt: 0,
    unsentSessions: [],
    unsentTimer: null,
    unsentAttempt: 0,
  };

  // Active time per step. It is kept only for sessions whose consent included it.
  var stepTimer = document.body.dataset.siteTitle === 'xPED Academy' && window.XpedStepTimer ? window.XpedStepTimer.createStepTimer() : null;
  function measuringTime() {
    return !!(stepTimer && isSharing() && state.consent.measuresTime === true);
  }

  var languagePicker = academyPlayer ? window.XpedParticipantLanguage.create(changeLanguage) : null;
  var langDD = languagePicker ? null : Icons.createDropdown({
    leadingIcon: 'globe',
    align: 'right',
    ariaLabel: 'Language',
    items: [],
    onChange: changeLanguage,
  });
  if (langDD) langDD.el.hidden = true;
  langHost.appendChild(languagePicker ? languagePicker.trigger : langDD.el);

  // Stay in this step and this participation session. A language change neither restarts the group nor
  // grants consent to share anything, even when local storage is unavailable.
  function changeLanguage(language) {
    if (state.lang === language) return;
    state.lang = language;
    if (academyPlayer && !phonePreview.open) {
      document.cookie = 'xped-course-language=' + language + '; Path=' + location.pathname + '; Max-Age=31536000; SameSite=Lax' +
        (location.protocol === 'https:' ? '; Secure' : '');
      replaceLanguage(language);
    }
    saveLocalProgress();
    var comment = mainEl.querySelector('.ac-step-comment');
    var position = window.scrollY;
    updateLangDropdown();
    render();
    if (comment) {
      comment.changeLanguage(language);
      mainEl.querySelector('.ac-step-comment')?.replaceWith(comment);
    }
    window.scrollTo({ top: position, behavior: 'instant' });
  }

  function replaceLanguage(language) {
    const destination = new URL(location.href);
    destination.searchParams.set('lang', language);
    history.replaceState(history.state, '', destination);
  }

  function updateLangDropdown() {
    var enabled = (state.exp && state.exp.enabledLanguages) || ['nl'];
    if (languagePicker) {
      var lang = state.lang;
      languagePicker.update(enabled, lang);
      document.documentElement.lang = lang;
      var title = Model.getLocalized(state.exp.startPage?.title, lang, state.exp.defaultLanguage);
      document.title = (title || state.exp.title || 'xPEDitie Pijn') + ' · ' + document.body.dataset.siteTitle;
      var link = document.querySelector('.academy-player-footer a');
      var privacy = new URL(link.href);
      privacy.searchParams.set('lang', lang);
      link.href = privacy;
      link.textContent = uiText('Privacy');
      progressFillEl.setAttribute('aria-label', uiText('Voortgang'));
      homeBtn.querySelector('source').srcset = '/static/images/xped/logo_' + lang + '.svg';
      homeBtn.querySelector('img').src = '/static/images/xped/logo_' + lang + '_light.svg';
      document.getElementById('el-restart-title').textContent = uiText('learnerProgress.restartTitle');
      document.getElementById('el-restart-description').firstChild.textContent = uiText('learnerProgress.restartBody') + ' ';
      restartDialog.querySelector('[data-restart-sharing]').textContent = uiText('learnerProgress.restartSharing');
      restartDialog.querySelector('[autofocus]').textContent = uiText('Cancel');
      return;
    }
    langDD.el.hidden = enabled.length <= 1;
    langDD.setItems(enabled.map(function (code) {
      return { value: code, label: Model.LANG_LABELS[code] || code.toUpperCase(), shortLabel: code.toUpperCase() };
    }), state.lang);
  }

  function assetUrl(assetId) {
    if (phonePreview.assetUrl) return phonePreview.assetUrl(assetId);
    return '/api/elearning/public/' + encodeURIComponent(shareToken) + '/assets/' + encodeURIComponent(assetId);
  }

  function loadSharedAnswers(saved) {
    state.sharedAnswers = Object.assign(Object.create(null), saved.sharedAnswers);
    state.answerRevision = Number.isSafeInteger(saved.answerRevision) && saved.answerRevision >= 0 ? saved.answerRevision : 0;
    if (academyPlayer) {
      state.answerEdits = Object.assign(Object.create(null), saved.answerEdits);
      rememberSavedRevision(0);
    }
  }

  // An older player can replace the whole progress record. Keep the last confirmed
  // revision separately, scoped to this grant, without copying any answers.
  function rememberSavedRevision(revision) {
    if (Number.isSafeInteger(revision)) state.savedRevision = Math.max(state.savedRevision, revision);
    try {
      var saved = JSON.parse(localStorage.getItem(revisionKey));
      if (saved?.sessionId === state.sessionId && Number.isSafeInteger(saved.revision) && saved.revision >= state.savedRevision) {
        state.savedRevision = saved.revision;
      } else if (state.savedRevision > 0) {
        localStorage.setItem(revisionKey, JSON.stringify({ sessionId: state.sessionId, revision: state.savedRevision }));
      }
    } catch (_err) { /* The next response also carries the confirmed revision if storage is full. */ }
  }

  function loadLocalProgress() {
    try {
      var raw = localStorage.getItem(groupProgressKey);
      if (academyPlayer) {
        lastProgress = raw;
        consentOnOpen = localStorage.getItem(consentKey);
      }
      var saved = JSON.parse(raw);
      var sameGroup = !!saved;
      if (!saved) {
        // The course index previously contained the entire personal draft. A new
        // group may continue that work, while its shared response starts empty.
        saved = JSON.parse(localStorage.getItem(storageKey));
        if (saved && saved.recentGroup) saved = JSON.parse(localStorage.getItem(groupKeyPrefix + saved.recentGroup));
      }
      if (!saved) return;
      var grant;
      if (sameGroup) {
        try { grant = JSON.parse(localStorage.getItem(consentKey)); } catch (_err) { /* Keep personal progress when consent is unreadable. */ }
      }
      if (grant && grant.cohort === cohort && grant.sessionId === saved.sessionId) {
        state.consent = grant;
        state.sessionId = grant.sessionId;
        state.consentStored = true;
        loadSharedAnswers(saved);
        state.sharedVisits = Array.isArray(saved.sharedVisits) ? saved.sharedVisits : [];
        state.peerDisclosureTypes = Object.assign(Object.create(null), saved.peerDisclosureTypes);
        state.stepComments = Array.isArray(saved.stepComments) ? saved.stepComments : [];
        state.pilotSent = saved.pilotSent === true;
        state.unsynced = saved.unsynced === true;
        state.unsyncedCompleted = saved.unsyncedCompleted === true;
        if (stepTimer && grant.measuresTime === true) stepTimer.load(saved.sharedStepMs);
      }
      if (saved.answers && typeof saved.answers === 'object') state.answers = Object.assign(Object.create(null), saved.answers);
      if (Array.isArray(saved.navHistory)) state.navHistory = saved.navHistory.filter(function (id) { return typeof id === 'string'; });
      if (Array.isArray(saved.visitedStepIds)) state.visitedStepIds = saved.visitedStepIds;
      if (Array.isArray(saved.completedModuleIds)) state.completedModuleIds = saved.completedModuleIds;
      state.lastModuleId = saved.lastModuleId || null;
      state.lastStepId = saved.lastStepId || null;
      if (Number.isInteger(saved.lastModIdx) && saved.lastModIdx >= 0) state.lastModIdx = saved.lastModIdx;
      if (Number.isInteger(saved.lastStepIdx) && saved.lastStepIdx >= 0) state.lastStepIdx = saved.lastStepIdx;
      if (saved.lang) { state.lang = saved.lang; state.hasSavedLanguage = true; }
      if (saved.textScale) setTextScale(saved.textScale);
      if (saved.themePref) state.themePref = saved.themePref;
    } catch (_err) {
      state.canSaveLocally = false;
    }
  }

  // Every edit is saved immediately. A different snapshot here belongs to
  // another tab. Keep this tab's navigation, but use the latest answers.
  function refreshProgress(changingConsent) {
    if (!academyPlayer || !state.canSaveLocally) return true;
    try {
      if (!changingConsent) {
        // A tab opened before collection was enabled must leave a newer tab's sharing session alone.
        var storedConsent = localStorage.getItem(consentKey);
        if (state.consentStored ? storedConsent !== JSON.stringify(state.consent) : storedConsent && storedConsent !== consentOnOpen) return false;
      }
      var raw = localStorage.getItem(groupProgressKey);
      if (raw === lastProgress) return true;
      var saved = JSON.parse(raw);
      if (!saved) {
        if (changingConsent) lastProgress = null;
        return !!changingConsent;
      }
      if (!changingConsent && state.exp?.shareOptions?.collectResponses &&
          (!state.consentStored || saved.sessionId !== state.sessionId)) return false;
      lastProgress = raw;
      state.answers = Object.assign(Object.create(null), saved.answers);
      state.visitedStepIds = Array.from(new Set(state.visitedStepIds.concat(saved.visitedStepIds || [])));
      state.completedModuleIds = Array.from(new Set(state.completedModuleIds.concat(saved.completedModuleIds || [])));
      // A new choice may keep personal answers. Never carry over shared work.
      if (changingConsent || !isSharing()) return true;
      loadSharedAnswers(saved);
      state.peerDisclosureTypes = Object.assign(Object.create(null), saved.peerDisclosureTypes);
      state.sharedVisits = Array.from(new Set(state.sharedVisits.concat(saved.sharedVisits || [])));
      state.stepComments = Array.isArray(saved.stepComments) ? saved.stepComments : [];
      state.pilotSent = saved.pilotSent === true;
      state.unsynced = state.unsynced || saved.unsynced === true;
      state.unsyncedCompleted = state.unsyncedCompleted || saved.unsyncedCompleted === true;
      if (measuringTime()) stepTimer.load(saved.sharedStepMs);
      return true;
    } catch (_err) {
      state.canSaveLocally = false;
      return true;
    }
  }

  function saveLocalProgress() {
    if (!refreshProgress()) return;
    var module = state.exp && state.exp.modules[state.lastModIdx];
    if (module) {
      state.lastModuleId = module.id;
      state.lastStepId = module.steps[state.lastStepIdx]?.id || null;
    }
    try {
      var raw = JSON.stringify({
        sessionId: state.sessionId,
        sharedAnswers: state.sharedAnswers,
        answerRevision: academyPlayer && isSharing() ? state.answerRevision : undefined,
        answerEdits: academyPlayer && isSharing() ? state.answerEdits : undefined,
        sharedVisits: state.sharedVisits,
        answers: state.answers,
        peerDisclosureTypes: state.peerDisclosureTypes,
        pilotSent: state.pilotSent,
        unsynced: state.unsynced || undefined,
        unsyncedCompleted: state.unsyncedCompleted || undefined,
        navHistory: state.navHistory,
        visitedStepIds: state.visitedStepIds,
        completedModuleIds: state.completedModuleIds,
        stepComments: state.stepComments,
        sharedStepMs: measuringTime() ? stepTimer.milliseconds() : undefined,
        lastModuleId: state.lastModuleId,
        lastStepId: state.lastStepId,
        lastModIdx: state.lastModIdx,
        lastStepIdx: state.lastStepIdx,
        lang: state.lang,
        textScale: document.body.getAttribute('data-text-scale') || 'md',
        themePref: state.themePref,
      });
      localStorage.setItem(groupProgressKey, raw);
      if (academyPlayer) lastProgress = raw;
      localStorage.setItem(storageKey, JSON.stringify({ recentGroup: cohort }));
    } catch (_err) {
      state.canSaveLocally = false;
    }
  }

  function isSharing() {
    var options = state.exp && state.exp.shareOptions;
    return !!(options && options.collectResponses && state.consent && state.consent.choice === 'share'
      && state.consent.cohort === cohort && state.consent.version === options.collectionVersion && state.consent.sessionId === state.sessionId);
  }

  function resumeQueuedResponse() {
    if (!state.resumeResponse) return;
    state.resumeResponse();
    state.resumeResponse = null;
  }

  function resetSharing() {
    resumeQueuedResponse();
    clearTimeout(state.syncTimer);
    clearTimeout(state.retryTimer);
    state.unsynced = false;
    state.unsyncedCompleted = false;
    state.retryAttempt = 0;
    state.consent = null;
    state.consentStored = false;
    state.sessionId = 'lrn_' + crypto.randomUUID();
    state.sharedAnswers = Object.create(null);
    state.answerRevision = 0;
    state.answerEdits = Object.create(null);
    state.savedRevision = 0;
    state.sharedVisits = [];
    state.peerDisclosureTypes = Object.create(null);
    state.stepComments = [];
    state.pilotSent = false;
    if (stepTimer) stepTimer.reset();
  }

  function setConsent(choice) {
    refreshProgress(true);
    resetSharing();
    if (choice === 'private') storeUnsentSessions([]);
    // measuresTime marks consent given with the disclosure that includes active time per step.
    if (choice) state.consent = { choice: choice, cohort: cohort, version: state.exp.shareOptions.collectionVersion, sessionId: state.sessionId };
    if (stepTimer && choice === 'share') state.consent.measuresTime = true;
    try {
      if (state.consent) localStorage.setItem(consentKey, JSON.stringify(state.consent));
      else localStorage.removeItem(consentKey);
      state.consentStored = !!state.consent;
      if (academyPlayer) localStorage.removeItem(revisionKey);
    } catch (_err) { state.canSaveLocally = false; }
    saveLocalProgress();
  }

  function grantIsCurrent(grant) {
    if (!isSharing() || grant !== state.consent) return false;
    if (!state.consentStored) return true;
    try { return localStorage.getItem(consentKey) === JSON.stringify(grant); }
    catch (_err) { return false; }
  }

  function responseBody(completed, pilotFeedback, draftComment) {
    var comments = draftComment ? state.stepComments.concat(draftComment) : state.stepComments;
    return JSON.stringify({
      sessionId: state.sessionId,
      consent: true,
      collectionVersion: state.consent.version,
      cohort: cohort,
      language: state.lang,
      answers: state.sharedAnswers,
      answerRevision: academyPlayer ? state.answerRevision : undefined,
      answerEdits: academyPlayer ? state.answerEdits : undefined,
      peerDisclosureTypes: state.peerDisclosureTypes,
      visitedStepIds: state.sharedVisits,
      completed: completed,
      pilotFeedback: pilotFeedback,
      stepComments: comments.length ? comments.slice(0, MAX_STEP_COMMENTS) : undefined,
      activeTimeDisclosure: measuringTime() ? 1 : undefined,
      stepSeconds: measuringTime() ? stepTimer.seconds() : undefined,
    });
  }

  function postResponse(body, keepalive) {
    return fetch('/api/elearning/public/' + encodeURIComponent(shareToken) + '/responses', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: body,
      keepalive: !!keepalive,
    });
  }

  function sendResponse(completed, pilotFeedback, keepalive, draftComment) {
    if (!isSharing()) return Promise.resolve({ ok: false });
    var grant = state.consent;
    var sentChanges = state.changes;
    var finished = completed || state.unsyncedCompleted || state.view === 'summary';
    var body = academyPlayer ? null : responseBody(finished, pilotFeedback);
    async function send() {
      if (!grantIsCurrent(grant) || !refreshProgress()) return { ok: false };
      var sentRevision = state.answerRevision;
      if (academyPlayer) {
        if (draftComment && state.stepComments.length >= MAX_STEP_COMMENTS) throw new Error('stepCommentLimit');
        finished = finished || state.unsyncedCompleted;
        body = responseBody(finished, pilotFeedback, draftComment);
      }
      var response;
      try {
        response = await postResponse(body, keepalive);
      } catch (_err) {
        // No connection: keep the answers and send them again later.
        if (grantIsCurrent(grant)) markUnsynced(academyPlayer ? finished : completed, null);
        return { ok: false, status: 0 };
      }
      if (response.ok) {
        if (grantIsCurrent(grant) && refreshProgress()) {
          if (academyPlayer) {
            rememberSavedRevision(Number(response.headers.get('X-Xped-Answer-Revision')));
            updateAnswerNotice();
          }
          if (draftComment) state.stepComments.push(draftComment);
          // A newer change waits for its own confirmation.
          if (academyPlayer ? state.answerRevision === sentRevision : state.changes === sentChanges) markSynced(finished);
          if (draftComment) saveLocalProgress();
        }
        return response;
      }
      if (response.status === 429 || response.status >= 500) {
        if (grantIsCurrent(grant)) markUnsynced(academyPlayer ? finished : completed, response.headers.get('Retry-After'));
        return response;
      }
      if ((response.status === 403 || response.status === 409) && grantIsCurrent(grant)) {
        // A course owner changed the pilot settings while this learner had the course open.
        setConsent(null);
        state.exp.shareOptions = { collectResponses: false };
        try {
          var current = await fetch(courseURL);
          if (current.ok) state.exp.shareOptions = (await current.json()).expedition.shareOptions;
        } finally { render(); }
      }
      return response;
    }
    // A hidden tab can freeze before a queued save gets the lock. Start its last
    // request now. send() checks consent again and the server orders answer revisions.
    if (academyPlayer && keepalive && state.view !== 'consent') return send();
    var request = state.responseQueue.then(async function () {
      // Keep submitted answers or feedback queued until the learner leaves the
      // sharing form, then recheck the grant in case either tab withdrew it.
      while (grantIsCurrent(grant)) {
        if (state.view === 'consent') {
          await new Promise(function (resolve) { state.resumeResponse = resolve; });
          continue;
        }
        // Serialize normal saves across tabs. On page exit the browser may
        // discard a pending lock before it starts the keepalive request.
        if (!academyPlayer || keepalive || !state.canSaveLocally || !navigator.locks) return send();
        var result = await navigator.locks.request('xped-progress-' + grant.sessionId, function () {
          return state.view === 'consent' ? null : send();
        });
        if (result) return result;
      }
      return { ok: false };
    });
    state.responseQueue = request.catch(function () {});
    return request;
  }

  function scheduleSync(completed) {
    if ((completed || !academyPlayer) && isSharing()) {
      state.unsynced = true;
      state.unsyncedCompleted = state.unsyncedCompleted || completed;
      state.changes += 1;
    }
    saveLocalProgress();
    clearTimeout(state.syncTimer);
    if (isSharing()) state.syncTimer = setTimeout(function () { sendResponse(completed); }, 350);
  }

  // Seconds from a Retry-After header, which holds either seconds or an HTTP date.
  function retryAfterSeconds(header) {
    if (!header) return 0;
    var seconds = Number(header);
    if (Number.isFinite(seconds)) return Math.max(0, seconds);
    var at = Date.parse(header);
    return Number.isFinite(at) ? Math.max(0, (at - Date.now()) / 1000) : 0;
  }

  function markSynced(finished) {
    if (academyPlayer && state.unsyncedCompleted && !finished) return;
    clearTimeout(state.retryTimer);
    state.retryTimer = null;
    state.retryAttempt = 0;
    if (!state.unsynced) return;
    state.unsynced = false;
    state.unsyncedCompleted = false;
    saveLocalProgress();
  }

  function markUnsynced(completed, retryAfter) {
    state.unsynced = true;
    state.unsyncedCompleted = state.unsyncedCompleted || !!completed || state.view === 'summary';
    saveLocalProgress();
    scheduleRetry(retryDelay(state.retryAttempt, retryAfter));
    state.retryAttempt += 1;
  }

  // 2, 4, 8 … seconds up to two minutes, with jitter so a whole class does not retry at once.
  function retryDelay(attempt, retryAfter) {
    var backoff = Math.min(120, 2 * Math.pow(2, attempt)) * (0.75 + Math.random() * 0.5);
    return Math.max(retryAfterSeconds(retryAfter), backoff);
  }

  function scheduleRetry(seconds) {
    clearTimeout(state.retryTimer);
    state.retryTimer = setTimeout(retryUnsynced, Math.round(seconds * 1000));
  }

  function retryUnsynced() {
    clearTimeout(state.retryTimer);
    state.retryTimer = null;
    if (!state.unsynced || !isSharing()) return;
    if (navigator.onLine === false) return;
    sendResponse(state.unsyncedCompleted);
  }

  /* Answers the server had not confirmed when the learner started over. They were shared under their own session, so
     they still go out as that session, next to the new round. Keeping answers private drops them. */
  function unsentSessions() {
    var saved = state.unsentSessions;
    if (state.canSaveLocally) {
      try {
        var entries = JSON.parse(localStorage.getItem(unsentKey));
        saved = Array.isArray(entries) ? entries : [];
      } catch (_err) { /* Fall back to the copy on this page. */ }
    }
    var now = Date.now();
    var pending = saved.filter(function (item) {
      return item && typeof item.body === 'string' && item.expires > now;
    });
    if (pending.length !== saved.length) storeUnsentSessions(pending);
    return pending;
  }

  function storeUnsentSessions(bodies) {
    state.unsentSessions = bodies;
    try {
      if (bodies.length) localStorage.setItem(unsentKey, JSON.stringify(bodies));
      else localStorage.removeItem(unsentKey);
    } catch (_err) { state.canSaveLocally = false; }
  }

  function scheduleUnsentSessions(seconds) {
    clearTimeout(state.unsentTimer);
    state.unsentTimer = setTimeout(sendUnsentSessions, Math.round(seconds * 1000));
  }

  function sendUnsentSessions() {
    clearTimeout(state.unsentTimer);
    if (!unsentSessions().length || navigator.onLine === false) return;
    // After a request that is still on its way, which may hold an older version of the same answers.
    state.responseQueue = state.responseQueue.then(async function () {
      for (const { body } of unsentSessions()) {
        if (!unsentSessions().some(function (entry) { return entry.body === body; })) continue;
        var response = await postResponse(body).catch(function () { return null; });
        if (!response || response.status === 429 || response.status >= 500) {
          scheduleUnsentSessions(retryDelay(state.unsentAttempt, response && response.headers.get('Retry-After')));
          state.unsentAttempt += 1;
          return;
        }
        // A paused link may open again: the next visit tries once more. Any other refusal is final.
        if (response.status === 404 || response.status === 410) return;
        storeUnsentSessions(unsentSessions().filter(function (item) { return item.body !== body; }));
        state.unsentAttempt = 0;
      }
    });
  }

  window.addEventListener('online', function () {
    if (state.unsynced) retryUnsynced();
    sendUnsentSessions();
  });

  async function fetchAggregate(blockId) {
    try {
      var r = await fetch('/api/elearning/public/' + encodeURIComponent(shareToken) + '/aggregates/' + encodeURIComponent(blockId));
      if (!r.ok) return null;
      var d = await r.json();
      return d.aggregate || null;
    } catch (_err) { return null; }
  }

  function setTextScale(scale) {
    document.documentElement.dataset.readingSize = scale;
    document.body.setAttribute('data-text-scale', scale);
    document.querySelectorAll('.el-text-scale-group button').forEach(function (btn) {
      var selected = btn.getAttribute('data-scale') === scale;
      btn.classList.toggle('is-active', selected);
      btn.setAttribute('aria-pressed', String(selected));
    });
  }

  function totalStepsCount() {
    if (!state.exp) return 0;
    return (state.exp.modules || []).reduce(function (acc, m) { return acc + (m.steps || []).length; }, 0);
  }

  function updateProgressBar() {
    var total = Math.max(1, totalStepsCount());
    var pct = state.view === 'summary' ? 100 : (state.view === 'start' ? 0 : Math.min(100, Math.round((state.visitedStepIds.length / total) * 100)));
    progressFillEl.value = pct;
    progressFillEl.setAttribute('aria-label', Model.ui(state.lang, 'progress'));
  }

  function evaluateBranching(mod, step) {
    var rules = step.branching || [];
    for (var i = 0; i < rules.length; i += 1) {
      var rule = rules[i];
      var val = state.answers[rule.blockId];
      if (val === undefined || val === null) continue;
      var matched = false;
      if (rule.operator === 'equals') matched = Array.isArray(val) ? val.indexOf(rule.value) >= 0 : String(val) === String(rule.value);
      else if (rule.operator === 'lte') matched = Number(val) <= Number(rule.value);
      else if (rule.operator === 'gte') matched = Number(val) >= Number(rule.value);
      if (matched) {
        var idx = (mod.steps || []).findIndex(function (s) { return s.id === rule.targetStepId; });
        if (idx >= 0) return idx;
      }
    }
    return -1;
  }

  function showCurrentView() {
    render();
    mainEl.focus({ preventScroll: true });
    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  // The nearest station with steps before (-1) or after (1) a station, or -1 when there is none.
  function playableModule(from, direction) {
    var mods = (state.exp && state.exp.modules) || [];
    for (var i = from + direction; i >= 0 && i < mods.length; i += direction) {
      if ((mods[i].steps || []).length) return i;
    }
    return -1;
  }

  function findStep(id) {
    if (!id) return null;
    for (const [moduleIndex, module] of state.exp.modules.entries()) {
      const stepIndex = module.steps.findIndex(step => step.id === id);
      if (stepIndex >= 0) return {moduleIndex, stepIndex};
    }
    return null;
  }

  function restorePosition() {
    const modules = state.exp.modules;
    let position = findStep(state.lastStepId);
    if (!position && state.lastModuleId) {
      const moduleIndex = modules.findIndex(module => module.id === state.lastModuleId && module.steps.length);
      if (moduleIndex >= 0) position = {moduleIndex, stepIndex: 0};
      else {
        for (const visited of state.visitedStepIds.slice().reverse()) {
          position = findStep(visited);
          if (position) break;
        }
      }
    }
    // Older devices have only indices. Keep that place when possible, then save its identifiers.
    const legacy = !state.lastModuleId && !state.lastStepId ? modules[state.lastModIdx] : null;
    state.lastModIdx = position?.moduleIndex ?? (legacy?.steps.length ? state.lastModIdx : Math.max(0, playableModule(-1, 1)));
    state.lastStepIdx = position?.stepIndex ?? (legacy?.steps.length ? Math.min(state.lastStepIdx, legacy.steps.length - 1) : 0);
  }

  // Keep the ordinary buttons, keyboard controls and phone preview on the same step
  // while a participant fills in a plan. Extra questions are not course visits.
  var planNavigation = [];
  function goBack() {
    var review = planNavigation.slice().reverse().find(plan => plan.reviewing());
    if (state.view === 'step' && review) return review.back();
    var mods = (state.exp && state.exp.modules) || [];
    state.navDir = 'prev';
    while (state.navHistory.length) {
      var position = findStep(state.navHistory.pop());
      if (!position) continue;
      state.modIdx = position.moduleIndex;
      state.stepIdx = position.stepIndex;
      state.view = 'step';
      showCurrentView();
      return;
    }
    if (state.stepIdx > 0) state.stepIdx -= 1;
    else if (state.modIdx > 0) {
      state.modIdx -= 1;
      state.stepIdx = Math.max(0, (mods[state.modIdx].steps || []).length - 1);
    } else state.view = 'start';
    showCurrentView();
  }

  function goNext() {
    var selection = planNavigation.find(plan => plan.canAdvance());
    if (state.view === 'step' && selection) return selection.next();
    refreshProgress();
    var mods = (state.exp && state.exp.modules) || [];
    var mod = mods[state.modIdx];
    if (!mod) return;
    var step = mod.steps[state.stepIdx];
    var isLastMod = playableModule(state.modIdx, 1) < 0;
    var isLastStep = state.stepIdx === mod.steps.length - 1;
    state.navDir = 'next';
    var jumpIdx = evaluateBranching(mod, step);
    if (jumpIdx >= 0 && jumpIdx !== state.stepIdx) {
      state.navHistory.push(step.id);
      state.stepIdx = jumpIdx;
    } else if (!isLastStep) {
      state.navHistory.push(step.id);
      state.stepIdx += 1;
    } else {
      if (state.completedModuleIds.indexOf(mod.id) < 0) state.completedModuleIds.push(mod.id);
      if (!isLastMod) state.view = 'milestone';
      else { state.view = 'summary'; scheduleSync(true); }
    }
    showCurrentView();
  }

  function canShareBlock(id) {
    // Editing an older private answer may retain text or selections from before consent.
    return isSharing() && (!Object.hasOwn(state.answers, id) || Object.hasOwn(state.sharedAnswers, id));
  }

  function sharesAnswer(block) {
    return canShareBlock(block.id) && state.exp.shareOptions.showPeerResults && block.settings && block.settings.showPeerResults
      && (!Object.hasOwn(state.answers, block.id) || state.peerDisclosureTypes[block.id] === block.type);
  }

  function responseDisclosure(blocks, expanded) {
    var notice = document.createElement(expanded ? 'aside' : 'details');
    notice.className = 'el-response-disclosure';
    var heading = document.createElement(expanded ? 'strong' : 'summary');
    heading.textContent = Model.ui(state.lang, 'answerPrivacy');
    var body = document.createElement('p');
    // The Academy names device storage once, on the start page; a step only repeats what applies to its own questions.
    var messages = expanded || !academyPlayer ? [state.canSaveLocally ? 'deviceResume' : 'storageUnavailable'] : [];
    if (isSharing()) messages.unshift(measuringTime() ? 'authorAccessWithTime' : 'authorAccess');
    var shared = blocks.filter(sharesAnswer);
    if (shared.some(function (block) { return block.type !== 'wordcloud'; })) messages.push('sharedResults');
    if (shared.some(function (block) { return block.type === 'wordcloud'; })) messages.push('sharedWords');
    if (!messages.length) return null;
    body.textContent = messages.map(function (key) { return Model.ui(state.lang, key); }).join(' ');
    if (academyPlayer && isSharing() && blocks.some(block => block.type === 'mini_plan' && block.data.planVersion === 2)) {
      body.textContent += ' ' + uiText('takeHome.mini.consent');
    }
    notice.append(heading, body);
    if (expanded && state.exp.shareOptions && state.exp.shareOptions.collectResponses && state.consent) {
      var edit = document.createElement('button');
      edit.type = 'button';
      edit.className = 'xped-btn xped-btn-secondary';
      edit.textContent = Model.ui(state.lang, 'changeConsent');
      edit.addEventListener('click', function () {
        state.view = 'consent';
        state.modIdx = state.lastModIdx;
        state.stepIdx = state.lastStepIdx;
        showCurrentView();
      });
      notice.appendChild(edit);
    }
    return notice;
  }

  function renderConsent() {
    mainEl.classList.add('is-step-view');
    document.body.removeAttribute('data-active-domain');
    var groupList = (state.exp && state.exp.shareOptions && state.exp.shareOptions.groups) || [];
    var matchedGroup = groupList.find(function (g) { return g.slug === cohort; });
    var cohortLabel = matchedGroup ? matchedGroup.name : cohort;
    RouteMap.renderConsent(mainEl, state.lang, state.exp.modules, { ...state.exp.shareOptions, cohort: cohortLabel, changing: isSharing(), activeTimeDisclosure: !!stepTimer }, function (choice) {
      if (!state.consent || state.consent.choice !== choice) setConsent(choice);
      state.view = 'step';
      showCurrentView();
    });
  }

  function startRoute() {
    var mods = state.exp.modules || [];
    if (!mods.length) return;
    state.navDir = 'next';
    if (state.visitedStepIds.length > 0 && mods[state.lastModIdx]) {
      state.modIdx = state.lastModIdx;
      var stLen = (mods[state.modIdx].steps || []).length;
      state.stepIdx = Math.min(state.lastStepIdx, Math.max(0, stLen - 1));
    } else {
      state.modIdx = 0;
      state.stepIdx = 0;
    }
    state.view = 'step';
    showCurrentView();
  }

  function renderStartPage() {
    mainEl.classList.remove('is-step-view');
    document.body.removeAttribute('data-active-domain');
    RouteMap.renderStartPage(mainEl, {
      exp: state.exp,
      disclosure: responseDisclosure(state.exp.modules.flatMap(function (module) {
        return module.steps.flatMap(function (step) { return step.blocks; });
      }), true),
      lang: state.lang,
      editable: false,
      hasProgress: state.visitedStepIds.length > 0,
      completedModuleIds: state.completedModuleIds,
      assetUrl: assetUrl, setMediaSource: phonePreview.setMediaSource || Blocks.setMediaSource,
      onStart: startRoute,
      onSelectModule: function (_m, idx) {
        state.navDir = 'next';
        state.modIdx = idx;
        state.stepIdx = 0;
        state.view = 'step';
        showCurrentView();
      },
    });
  }

  // A question whose title repeats the step title keeps it only for screen readers.
  function hideRepeatedTitles(stack, stepTitle) {
    var normal = function (text) { return String(text || '').replace(/\s+/g, ' ').trim().toLowerCase(); };
    var title = normal(stepTitle);
    if (!title) return;
    stack.querySelectorAll('.xped-question-text').forEach(function (heading) {
      if (normal(heading.textContent) === title) heading.classList.add('sr-only');
    });
  }

  function notice(tone, text) {
    var box = document.createElement('p');
    box.className = 'ac-notice ac-notice-inline';
    box.dataset.tone = tone;
    box.setAttribute('role', tone === 'error' ? 'alert' : 'status');
    box.textContent = text;
    return box;
  }

  function updateAnswerNotice() {
    var stack = mainEl.querySelector('.xped-blocks-stack');
    if (!stack || state.view !== 'step') return;
    var warning = mainEl.querySelector('.el-older-answers');
    if (state.savedRevision > state.answerRevision) {
      if (warning) return;
      warning = notice('error', uiText('learnerProgress.olderAnswers'));
      warning.classList.add('el-older-answers');
      stack.prepend(warning);
    } else if (warning) warning.remove();
  }

  function renderStep() {
    planNavigation = [];
    mainEl.classList.add('is-step-view');
    var exp = state.exp;
    var lang = state.lang;
    var defLang = exp.defaultLanguage || 'nl';
    var mods = exp.modules || [];
    var mod = mods[state.modIdx];
    if (!mod || !(mod.steps || []).length) {
      // A station without steps is passed over in the direction of travel.
      var back = state.navDir === 'prev';
      var target = playableModule(state.modIdx, back ? -1 : 1);
      if (target >= 0) {
        state.modIdx = target;
        state.stepIdx = back ? mods[target].steps.length - 1 : 0;
        renderStep();
        return;
      }
      state.view = back ? 'start' : 'summary';
      render();
      return;
    }
    var step = mod.steps[state.stepIdx] || mod.steps[0];
    var stepDomain = Model.effectiveStepDomain ? Model.effectiveStepDomain(mod, step) : (mod.domain || 'general');
    document.body.setAttribute('data-active-domain', stepDomain);
    state.lastModIdx = state.modIdx;
    state.lastStepIdx = state.stepIdx;
    if (state.visitedStepIds.indexOf(step.id) < 0) {
      state.visitedStepIds.push(step.id);
    }
    if (measuringTime()) stepTimer.enter(step.id);
    if (isSharing() && !state.sharedVisits.includes(step.id)) {
      state.sharedVisits.push(step.id);
      scheduleSync(false);
    } else if (measuringTime()) scheduleSync(false);
    else saveLocalProgress();

    mainEl.textContent = '';
    var card = document.createElement('article');
    card.className = 'xped-card domain-accent-' + stepDomain + (state.navDir === 'prev' ? ' anim-prev' : ' anim-next');

    // Station name and segmented progress (no "Stap 1 van 1"). The Academy shows them under the step title.
    var kicker = document.createElement('div');
    kicker.className = 'xped-step-kicker-row' + (academyPlayer ? ' is-below-title' : '');
    var crumb = document.createElement('span');
    crumb.className = 'xped-step-crumb';
    if (!academyPlayer) {
      var dot = document.createElement('span');
      dot.className = 'xped-domain-dot domain-' + stepDomain;
      crumb.appendChild(dot);
    }
    crumb.appendChild(document.createTextNode(Model.getLocalized(mod.title, lang, defLang) || ('Station ' + (state.modIdx + 1))));
    kicker.appendChild(crumb);

    if (mod.steps.length > 1) {
      var segs = document.createElement('div');
      segs.className = 'el-step-segments';
      segs.setAttribute('aria-label', Model.ui(lang, 'stepOf', { cur: state.stepIdx + 1, total: mod.steps.length }));
      mod.steps.forEach(function (_s, si) {
        var sg = document.createElement('span');
        sg.className = 'el-step-seg' + (si < state.stepIdx ? ' is-done' : (si === state.stepIdx ? ' is-current' : ''));
        segs.appendChild(sg);
      });
      kicker.appendChild(segs);
    }

    var h1 = document.createElement('h1');
    h1.className = 'xped-step-title';
    var stTitle = Model.getLocalized(step.title, lang, defLang);
    h1.textContent = stTitle;
    window.XpedInline?.paint(h1, step.title, lang, defLang);
    window.XpedInline?.paint(crumb, mod.title, lang, defLang);
    if (academyPlayer) card.append(h1, kicker);
    else card.append(kicker, h1);

    var interactiveTypes = { mcq: 1, myth_fact: 1, scale: 1, reflection: 1, wordcloud: 1, ranking: 1, hotspot: 1, balance_scale: 1, mini_plan: 1, image_choice: 1, profile_form: 1 };
    function hasAnyStepAnswer() {
      return (step.blocks || []).some(function (b) {
        return interactiveTypes[b.type] && Model.hasMeaningfulAnswer(state.answers[b.id]);
      });
    }
    var stepHasAnswered = hasAnyStepAnswer();

    var stack = document.createElement('div');
    stack.className = 'xped-blocks-stack';
    (step.blocks || []).forEach(function (blk) {
      var shownAnswer = academyPlayer ? JSON.stringify(state.answers[blk.id]) : null;
      var replacedPlan = academyPlayer && window.XpedMiniPlan.incompatible(blk, state.answers[blk.id]);
      var conflict;
      var blockNode = Blocks.renderBlock(blk, {
        lang: lang,
        defaultLang: defLang,
        stepTitle: stTitle,
        interactive: true,
        stepHasAnswered: stepHasAnswered,
        answers: replacedPlan ? { ...state.answers, [blk.id]: undefined } : state.answers,
        collectResponses: canShareBlock(blk.id),
        sharedAnswer: sharesAnswer(blk),
        registerPlanNavigation: plan => planNavigation.push(plan),
        onAnswer: function (bid, val) {
          if (academyPlayer) {
            if (!refreshProgress() || shownAnswer !== JSON.stringify(state.answers[bid])) {
              if (!conflict) {
                conflict = notice('error', uiText('learnerProgress.answerChanged'));
                blockNode.appendChild(conflict);
              }
              return;
            }
            shownAnswer = JSON.stringify(val);
          }
          if (sharesAnswer(blk)) state.peerDisclosureTypes[bid] = blk.type;
          else delete state.peerDisclosureTypes[bid];
          var plan = academyPlayer && blk.type === 'mini_plan' && blk.data.planVersion === 2;
          var localOnly = plan;
          if (canShareBlock(bid)) {
            var shared = plan ? window.XpedMiniPlan.submission(blk.data, val, true) : val;
            localOnly = plan && JSON.stringify(state.sharedAnswers[bid]) === JSON.stringify(shared);
            state.sharedAnswers[bid] = shared;
            if (academyPlayer && !localOnly) {
              // Only deliberate edits advance the revision. The clock also covers an edit made
              // before the first reply when browser storage missed an earlier save.
              state.answerRevision = Math.max(Date.now(), state.answerRevision + 1, state.savedRevision + 1);
              state.answerEdits[bid] = state.answerRevision;
            }
          }
          state.answers[bid] = val;
          // Progressive Disclosure: unlock only when a meaningful answer exists (UX-077)
          var nowAnswered = hasAnyStepAnswer();
          stack.querySelectorAll('[data-reveal-after="1"]').forEach(function (node) {
            node.classList.toggle('xped-reveal-locked', !nowAnswered);
            node.classList.toggle('xped-reveal-unlocked', nowAnswered);
          });
          if (plan) updateNextLabel();
          if (localOnly) saveLocalProgress();
          else scheduleSync(false);
        },
        fetchAggregate: isSharing() && exp.shareOptions.showPeerResults ? fetchAggregate : null,
        assetUrl: assetUrl, setMediaSource: phonePreview.setMediaSource || Blocks.setMediaSource,
        combineSources: true,
      });
      stack.appendChild(blockNode);
    });
    stack.appendChild(Blocks.renderStepSources(step.blocks, {
      lang: lang, defaultLang: defLang, interactive: true, stepHasAnswered: stepHasAnswered,
    }));
    if (academyPlayer) hideRepeatedTitles(stack, stTitle);
    card.appendChild(stack);
    if ((step.blocks || []).some(function (block) { return interactiveTypes[block.type]; })) {
      var stepDisclosure = responseDisclosure(step.blocks, false);
      if (stepDisclosure) card.appendChild(stepDisclosure);
    }

    var nav = document.createElement('div');
    nav.className = 'el-player-nav';
    var backBtn = document.createElement('button');
    backBtn.type = 'button';
    backBtn.className = 'xped-btn xped-btn-secondary';
    backBtn.appendChild(Icons.icon('arrowLeft', 16));
    backBtn.appendChild(document.createTextNode(Model.ui(lang, 'back')));
    backBtn.addEventListener('click', goBack);

    var isLastMod = playableModule(state.modIdx, 1) < 0;
    var isLastStep = state.stepIdx === mod.steps.length - 1;
    var nextBtn = document.createElement('button');
    nextBtn.type = 'button';
    nextBtn.className = 'xped-btn xped-btn-primary';
    var nextLabel = document.createTextNode('');
    function updateNextLabel() {
      var finish = isLastMod && isLastStep && !planNavigation.some(plan => plan.canAdvance());
      nextLabel.textContent = Model.ui(lang, finish ? 'finish' : 'next');
    }
    updateNextLabel();
    nextBtn.appendChild(nextLabel);
    nextBtn.appendChild(Icons.icon('arrowRight', 16));
    nextBtn.addEventListener('click', goNext);

    nav.appendChild(backBtn);
    nav.appendChild(nextBtn);
    card.appendChild(nav);
    mainEl.appendChild(card);
    if (academyPlayer) updateAnswerNotice();

    if (academyPlayer && isSharing() && exp.shareOptions.allowStepComments) {
      card.insertBefore(window.XpedParticipantFeedback.comment({
        lang: lang,
        submit: phonePreview.open ? null : async function (text) {
          var grant = state.consent;
          var response = await sendResponse(false, undefined, false, {
            stepId: step.id, comment: text, createdAt: Math.floor(Date.now() / 1000),
          });
          if (!grantIsCurrent(grant) || !response.ok) {
            var detail = response.status === 422 ? await response.json().catch(() => ({})) : {};
            throw new Error(detail.error_code === 'step_comment_limit' ? 'stepCommentLimit' : 'feedbackFailed');
          }
        },
      }), nav);
    } else if (isSharing() && exp.shareOptions.allowStepComments) {
      var revWrap = document.createElement('div');
      revWrap.className = 'el-review-wrap el-no-print';
      var revBtn = document.createElement('button');
      revBtn.type = 'button';
      revBtn.className = 'xped-btn xped-btn-ghost';
      revBtn.appendChild(Icons.icon('messageCircle', 16));
      revBtn.appendChild(document.createTextNode(Model.ui(lang, 'stepCommentBtn')));
      revBtn.setAttribute('aria-expanded', 'false');
      var revPanel = document.createElement('div');
      revPanel.className = 'el-review-panel';
      revPanel.hidden = true;
      var revTitle = document.createElement('strong');
      revTitle.textContent = Model.ui(lang, 'stepCommentTitle');
      var revTa = document.createElement('textarea');
      revTa.className = 'xped-textarea';
      revTa.rows = 3;
      revTa.maxLength = 1200;
      revTa.placeholder = Model.ui(lang, 'stepCommentPlaceholder');
      revTa.setAttribute('aria-label', revTitle.textContent);
      var revRow = document.createElement('div');
      revRow.className = 'el-btn-row';
      var revSend = document.createElement('button');
      revSend.type = 'button';
      revSend.className = 'xped-btn xped-btn-primary';
      revSend.textContent = Model.ui(lang, 'stepCommentSend');
      var revStat = document.createElement('span');
      revStat.className = 'xped-caption';
      revStat.setAttribute('role', 'status');
      revRow.appendChild(revSend);
      revRow.appendChild(revStat);
      revPanel.appendChild(revTitle);
      revPanel.appendChild(revTa);
      revPanel.appendChild(revRow);

      revBtn.addEventListener('click', function () {
        revPanel.hidden = !revPanel.hidden;
        revBtn.setAttribute('aria-expanded', String(!revPanel.hidden));
        if (!revPanel.hidden) revTa.focus();
      });
      revSend.addEventListener('click', async function () {
        var txt = revTa.value.trim();
        if (!txt) return;
        refreshProgress();
        if (state.stepComments.length >= MAX_STEP_COMMENTS) {
          revStat.textContent = Model.ui(lang, 'stepCommentLimit');
          revTa.focus();
          return;
        }
        var comment = {
          moduleId: mod.id,
          stepId: step.id,
          moduleTitle: Model.getLocalized(mod.title, lang, defLang),
          stepTitle: stTitle,
          reviewer: cohort,
          comment: txt,
          createdAt: Math.floor(Date.now() / 1000),
        };
        var commentGrant = state.consent;
        state.stepComments.push(comment);
        revSend.disabled = true;
        revTa.readOnly = true;
        try {
          var result = await sendResponse(false);
          if (!grantIsCurrent(commentGrant)) return;
          if (!result.ok) {
            var reason = result.status === 422 ? await result.json().catch(() => ({})) : {};
            throw new Error(reason.error_code === 'step_comment_limit' ? 'stepCommentLimit' : 'feedbackFailed');
          }
          saveLocalProgress();
          revTa.value = '';
          revStat.textContent = Model.ui(lang, 'stepCommentSent');
        } catch (_err) {
          if (!grantIsCurrent(commentGrant)) return;
          state.stepComments = state.stepComments.filter(function (item) { return item !== comment; });
          saveLocalProgress();
          revStat.textContent = Model.ui(lang, _err.message === 'stepCommentLimit' ? 'stepCommentLimit' : 'feedbackFailed');
        } finally {
          revSend.disabled = false;
          revTa.readOnly = false;
        }
      });
      revWrap.appendChild(revBtn);
      revWrap.appendChild(revPanel);
      mainEl.appendChild(revWrap);
    }

    // The Academy names device storage on the start page and warns here only when the browser cannot store progress.
    if (academyPlayer) {
      if (!state.canSaveLocally) mainEl.appendChild(notice('warning', Model.ui(lang, 'storageUnavailable')));
    } else {
      var saveNote = document.createElement('p');
      saveNote.className = 'el-player-save-note';
      saveNote.textContent = Model.ui(lang, state.canSaveLocally ? 'savedAutomatically' : 'storageUnavailable');
      mainEl.appendChild(saveNote);
    }
  }

  function buildMilestoneCheckSvg() {
    var ns = 'http://www.w3.org/2000/svg';
    function sEl(tag, attrs) {
      var n = document.createElementNS(ns, tag);
      Object.keys(attrs || {}).forEach(function (k) { n.setAttribute(k, String(attrs[k])); });
      return n;
    }
    var svg = sEl('svg', { viewBox: '0 0 84 84', class: 'el-milestone-svg', 'aria-hidden': 'true' });
    svg.appendChild(sEl('circle', { cx: 42, cy: 42, r: 30, fill: 'none', stroke: '#1fe4a9', 'stroke-width': 2.5, class: 'el-ms-ripple' }));
    svg.appendChild(sEl('circle', { cx: 42, cy: 42, r: 28, fill: '#1fe4a9', class: 'el-ms-circle' }));
    svg.appendChild(sEl('path', {
      d: 'M30 43.5 L38.5 51.5 L54.5 34.5',
      fill: 'none',
      stroke: '#062940',
      'stroke-width': 4.2,
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      class: 'el-ms-check',
    }));
    var sparks = sEl('g', { class: 'el-ms-sparks' });
    [
      { x1: 42, y1: 4, x2: 42, y2: 9, c: '#ffd617' },
      { x1: 72, y1: 16, x2: 68, y2: 20, c: '#1fe4a9' },
      { x1: 78, y1: 42, x2: 73, y2: 42, c: '#ffd617' },
      { x1: 12, y1: 16, x2: 16, y2: 20, c: '#007acc' },
      { x1: 6, y1: 42, x2: 11, y2: 42, c: '#1fe4a9' },
      { x1: 68, y1: 66, x2: 72, y2: 70, c: '#007acc' },
    ].forEach(function (sp) {
      sparks.appendChild(sEl('line', {
        x1: sp.x1,
        y1: sp.y1,
        x2: sp.x2,
        y2: sp.y2,
        stroke: sp.c,
        'stroke-width': 2.5,
        'stroke-linecap': 'round',
      }));
    });
    svg.appendChild(sparks);
    return svg;
  }

  // From a milestone to the first step of the next station.
  function continueRoute() {
    var mods = state.exp.modules || [];
    var mod = mods[state.modIdx];
    var nextIdx = playableModule(state.modIdx, 1);
    state.navDir = 'next';
    if (mod.steps[state.stepIdx]) state.navHistory.push(mod.steps[state.stepIdx].id);
    state.modIdx = nextIdx < 0 ? state.modIdx + 1 : nextIdx;
    state.stepIdx = 0;
    state.view = 'step';
    showCurrentView();
  }

  function renderMilestone() {
    mainEl.classList.add('is-step-view');
    var exp = state.exp;
    var lang = state.lang;
    var defLang = exp.defaultLanguage || 'nl';
    var mods = exp.modules || [];
    var mod = mods[state.modIdx];
    var nextIdx = playableModule(state.modIdx, 1);
    var nextMod = mods[nextIdx];
    mainEl.textContent = '';

    var card = document.createElement('article');
    card.className = 'el-milestone-card';

    var anim = document.createElement('div');
    anim.className = 'el-milestone-anim';
    anim.appendChild(buildMilestoneCheckSvg());
    card.appendChild(anim);

    var h1 = document.createElement('h1');
    h1.textContent = Model.ui(lang, 'milestoneTitle');
    card.appendChild(h1);

    var p = document.createElement('p');
    p.textContent = Model.getLocalized(mod.milestoneMessage, lang, defLang) || (Model.getLocalized(mod.title, lang, defLang) || '');
    window.XpedInline?.paint(p, mod.milestoneMessage, lang, defLang);
    card.appendChild(p);

    // Compact Journey Progress Trail (✓ 1 — ● 2 — ○ 3)
    if (mods.length > 1) {
      var trail = document.createElement('div');
      trail.className = 'el-milestone-trail';
      mods.forEach(function (m, idx) {
        var done = state.completedModuleIds.indexOf(m.id) >= 0;
        var isNext = idx === nextIdx;
        var d = document.createElement('span');
        d.className = 'el-ms-dot' + (done ? ' is-done' : (isNext ? ' is-next' : ''));
        if (done && Icons) {
          d.appendChild(Icons.icon('check', 13));
        } else {
          d.textContent = String(idx + 1);
        }
        trail.appendChild(d);
        if (idx < mods.length - 1) {
          var dash = document.createElement('span');
          dash.className = 'el-ms-dash' + (done ? ' is-done' : '');
          trail.appendChild(dash);
        }
      });
      card.appendChild(trail);
    }

    if (nextMod) {
      var nextPrev = document.createElement('div');
      nextPrev.className = 'el-milestone-next';
      var nextLine = Model.ui(lang, 'milestoneNextPreview', {
        title: Model.getLocalized(nextMod.title, lang, defLang) || ('Station ' + (nextIdx + 1)),
        min: nextMod.estimatedMinutes || 5,
      });
      // In the Academy the time at the end, "(~4 min)", is never split over two lines.
      if (academyPlayer) {
        nextLine = nextLine.replace(/\([^()]*\)\s*$/, function (time) { return time.replace(/ /g, '\u00a0'); });
      }
      nextPrev.textContent = nextLine;
      card.appendChild(nextPrev);
    }

    var acts = document.createElement('div');
    acts.className = 'el-milestone-actions';
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'xped-btn xped-btn-sun';
    btn.appendChild(document.createTextNode(Model.ui(lang, 'milestoneNext')));
    btn.appendChild(Icons.icon('arrowRight', 18));
    btn.addEventListener('click', continueRoute);
    acts.appendChild(btn);

    var pauseBtn = document.createElement('button');
    pauseBtn.type = 'button';
    pauseBtn.className = 'el-milestone-pause';
    pauseBtn.textContent = Model.ui(lang, 'milestonePause');
    pauseBtn.addEventListener('click', function () {
      state.lastModIdx = nextIdx < 0 ? Math.min(state.modIdx + 1, mods.length - 1) : nextIdx;
      state.lastStepIdx = 0;
      saveLocalProgress();
      state.view = 'start';
      showCurrentView();
    });
    acts.appendChild(pauseBtn);

    card.appendChild(acts);
    mainEl.appendChild(card);
  }

  function renderSummary() {
    mainEl.classList.add('is-step-view');
    document.body.removeAttribute('data-active-domain');
    var exp = state.exp;
    var lang = state.lang;
    var feedbackDraft = mainEl.querySelector('.ac-feedback')?.draft?.();
    mainEl.textContent = '';

    var card = RouteMap.renderSummaryCard(exp, state.answers, lang);

    var actions = document.createElement('div');
    actions.className = 'el-player-nav el-no-print';
    var homeB = document.createElement('button');
    homeB.type = 'button';
    // In the Academy a quiet way back, below the ways to keep the card; Lecture Processor keeps its yellow button.
    homeB.className = document.documentElement.hasAttribute('data-academy-player') ? 'xped-btn xped-btn-secondary' : 'xped-btn xped-btn-sun';
    homeB.textContent = Model.ui(lang, 'restart');
    homeB.addEventListener('click', function () { state.view = 'start'; showCurrentView(); });
    actions.classList.add('el-summary-finish');
    actions.appendChild(homeB);
    card.appendChild(actions);
    mainEl.appendChild(card);

    if (isSharing() && exp.shareOptions.collectPilotFeedback) {
      if (academyPlayer) {
        window.XpedParticipantFeedback.attach(card, actions, {
          draft: feedbackDraft,
          lang: lang, startPage: exp.startPage, sent: state.pilotSent,
          limitText: uiText('learnerProgress.feedbackLimit'),
          loc: function (field) { return Model.getLocalized(field, lang, exp.defaultLanguage); },
          submit: phonePreview.open ? null : async function (feedback) {
            var grant = state.consent;
            clearTimeout(state.syncTimer);
            var response = await sendResponse(true, feedback);
            if (!grantIsCurrent(grant) || !response.ok) throw new Error('feedbackFailed');
            state.pilotSent = true;
            saveLocalProgress();
          },
        });
        return;
      }
      var pilot = document.createElement('section');
      pilot.className = 'el-pilot-card';
      var ph2 = document.createElement('h2');
      ph2.textContent = Model.ui(lang, 'pilotTitle');
      pilot.appendChild(ph2);

      if (state.pilotSent) {
        var thx = document.createElement('p');
        thx.setAttribute('role', 'status');
        thx.textContent = Model.ui(lang, 'pilotThanks');
        pilot.appendChild(thx);
      } else {
        var scores = { clarity: 0, engagement: 0 };
        function ratingGroup(labelText, key) {
          var p = document.createElement('p');
          p.className = 'el-rating-label';
          p.textContent = labelText;
          pilot.appendChild(p);
          var row = document.createElement('div');
          row.className = 'el-rating-row';
          row.setAttribute('role', 'group');
          row.setAttribute('aria-label', labelText);
          [1, 2, 3, 4, 5].forEach(function (n) {
            var rb = document.createElement('button');
            rb.type = 'button';
            rb.className = 'el-rating-btn';
            rb.setAttribute('aria-pressed', 'false');
            rb.textContent = String(n);
            rb.addEventListener('click', function () {
              scores[key] = n;
              Array.prototype.forEach.call(row.children, function (button, index) {
                button.classList.toggle('is-selected', index + 1 === n);
                button.setAttribute('aria-pressed', String(index + 1 === n));
              });
            });
            row.appendChild(rb);
          });
          pilot.appendChild(row);
        }
        ratingGroup(Model.ui(lang, 'pilotClarity'), 'clarity');
        ratingGroup(Model.ui(lang, 'pilotEngagement'), 'engagement');

        var ta = document.createElement('textarea');
        ta.className = 'xped-textarea';
        ta.rows = 3;
        ta.placeholder = Model.ui(lang, 'pilotComment');
        ta.setAttribute('aria-label', ta.placeholder);
        pilot.appendChild(ta);

        var subBtn = document.createElement('button');
        subBtn.type = 'button';
        subBtn.className = 'xped-btn xped-btn-primary';
        subBtn.classList.add('el-pilot-submit');
        subBtn.textContent = Model.ui(lang, 'pilotSubmit');
        var submitError = document.createElement('p');
        submitError.setAttribute('role', 'alert');
        submitError.hidden = true;
        subBtn.addEventListener('click', async function () {
          if (!scores.clarity && !scores.engagement && !ta.value.trim()) {
            submitError.textContent = Model.ui(lang, 'feedbackRequired');
            submitError.hidden = false;
            ta.focus();
            return;
          }
          var feedbackGrant = state.consent;
          subBtn.disabled = true;
          submitError.hidden = true;
          clearTimeout(state.syncTimer);
          try {
            var result = await sendResponse(true, { clarity: scores.clarity || null, engagement: scores.engagement || null, comment: ta.value });
            if (!grantIsCurrent(feedbackGrant)) return;
            if (!result.ok) throw new Error('Feedback unavailable');
            state.pilotSent = true;
            saveLocalProgress();
            if (state.view === 'summary') renderSummary();
          } catch (_err) {
            if (!grantIsCurrent(feedbackGrant)) return;
            subBtn.disabled = false;
            submitError.textContent = Model.ui(lang, 'feedbackFailed');
            submitError.hidden = false;
          }
        });
        pilot.append(subBtn, submitError);
      }
      mainEl.appendChild(pilot);
    }
  }

  function applyThemePref() {
    var baseTheme = (state.exp && state.exp.theme && state.exp.theme.preset) || 'xped-warm-sand';
    var effective = state.themePref === 'high-contrast' ? 'high-contrast' : baseTheme;
    document.body.setAttribute('data-xped-theme', effective);
    document.querySelectorAll('.el-theme-toggle-group button').forEach(function (b) {
      var selected = b.getAttribute('data-theme-pref') === state.themePref;
      b.classList.toggle('is-active', selected);
      b.setAttribute('aria-pressed', String(selected));
    });
  }

  function updateComfortLabels() {
    var szLbl = document.getElementById('el-comfort-size-lbl');
    var thLbl = document.getElementById('el-comfort-theme-lbl');
    var wBtn = document.getElementById('el-theme-warm-btn');
    var cBtn = document.getElementById('el-theme-contrast-btn');
    // Accessible names start with the visible text, so voice control can use what people see.
    if (academyPlayer) {
      homeBtn.removeAttribute('aria-label');
      var homeHint = homeBtn.querySelector('.el-player-home-hint');
      if (!homeHint) {
        homeHint = document.createElement('span');
        homeHint.className = 'sr-only el-player-home-hint';
        homeBtn.appendChild(homeHint);
      }
      homeHint.textContent = Model.ui(state.lang, 'returnHome');
    } else homeBtn.setAttribute('aria-label', Model.ui(state.lang, 'returnHome'));
    comfortTrigger.setAttribute('aria-label', 'Aa, ' + Model.ui(state.lang, 'readingComfort'));
    if (langDD) langDD.trigger.setAttribute('aria-label', Model.ui(state.lang, 'language'));
    routeDialog.querySelector('form button').setAttribute('aria-label', Model.ui(state.lang, 'close'));
    var sizes = { sm: 'smallText', md: 'defaultText', lg: 'largeText' };
    document.querySelectorAll('[data-scale]').forEach(function (button) {
      button.setAttribute('aria-label', Model.ui(state.lang, sizes[button.dataset.scale]));
    });
    if (szLbl) szLbl.textContent = Model.ui(state.lang, 'textSize');
    if (thLbl) thLbl.textContent = Model.ui(state.lang, 'themeMode');
    if (wBtn) wBtn.textContent = Model.ui(state.lang, 'themeWarm');
    if (cBtn) cBtn.textContent = Model.ui(state.lang, 'themeContrast');
  }

  // Start, station links and keyboard navigation all leave the welcome page
  // here. A page left open through a pause must still check before entering.
  async function beginGroup() {
    if (checkingGroup) return;
    checkingGroup = true;
    mainEl.setAttribute('aria-busy', 'true');
    try {
      const request = await fetch('/api/elearning/public/' + encodeURIComponent(shareToken) + '/start', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cohort }),
      });
      if (request.status === 410 || request.status === 404) {
        window.location.reload(); // Same localized explanation as a fresh visit via the QR code.
        return;
      }
      if (!request.ok || !(await request.json()).started) throw new Error();
      groupStarted = true;
    } catch (_error) {
      state.view = 'start';
      renderStartPage();
      const message = document.createElement('p');
      message.setAttribute('role', 'alert');
      message.textContent = uiText('learnerError.groupRetry');
      mainEl.prepend(message);
      return;
    } finally {
      mainEl.removeAttribute('aria-busy');
      checkingGroup = false;
    }
    showCurrentView();
  }

  function render() {
    if (!state.exp) return;
    if (academyPlayer && shareToken && cohort !== 'default' && state.exp.deliveryMode !== 'presentation'
        && !groupStarted && state.view !== 'start') {
      void beginGroup();
      return;
    }
    refreshProgress();
    if (state.view !== 'start' && state.exp.shareOptions && state.exp.shareOptions.collectResponses && !state.consent) state.view = 'consent';
    if (state.view !== 'consent') resumeQueuedResponse();
    if (stepTimer && state.view !== 'step') stepTimer.leave();
    document.documentElement.lang = state.lang;
    courseLabelEl.textContent = Model.getLocalized(state.exp.startPage && state.exp.startPage.title, state.lang, state.exp.defaultLanguage) || state.exp.title;
    mapBtn.textContent = '';
    mapBtn.appendChild(Icons.icon('map', 16));
    mapBtn.appendChild(document.createTextNode(Model.ui(state.lang, 'routeButton')));
    mapBtn.hidden = state.view === 'consent' || !state.exp.modules.length || (state.view === 'start' && !state.visitedStepIds.length);
    updateComfortLabels();
    applyThemePref();
    courseLabelEl.hidden = state.view === 'start';
    if (state.view === 'start') renderStartPage();
    else if (state.view === 'consent') renderConsent();
    else if (state.view === 'step') renderStep();
    else if (state.view === 'milestone') renderMilestone();
    else renderSummary();
    updateProgressBar();
  }

  function restartCourse() {
    if (state.unsynced && grantIsCurrent(state.consent)) {
      // A paused link must not retain an earlier round indefinitely. Expire it on the next visit or retry.
      storeUnsentSessions(unsentSessions().concat({
        body: responseBody(state.unsyncedCompleted),
        expires: Date.now() + 30 * 24 * 60 * 60 * 1000,
      }));
    }
    setConsent(null);
    state.answers = Object.create(null);
    state.peerDisclosureTypes = Object.create(null);
    state.stepComments = [];
    state.pilotSent = false;
    state.navHistory = [];
    state.visitedStepIds = [];
    state.completedModuleIds = [];
    state.modIdx = 0;
    state.stepIdx = 0;
    state.lastModIdx = 0;
    state.lastStepIdx = 0;
    state.view = 'start';
    saveLocalProgress();
    sendUnsentSessions();
  }

  if (academyPlayer) {
    var restartDialog = document.getElementById('el-restart-dialog');
    var restartConfirm = document.getElementById('el-restart-confirm');
    var restartTap = null;
    restartConfirm.addEventListener('click', function (event) {
      if (!restartDialog.open || restartDialog.hasAttribute('data-closing')) return;
      // Large text can put Confirm under the opening finger. WebKit reports both taps as single clicks.
      // Ignore a rapid repeat within half a touch target, never a keyboard or assistive activation.
      if (restartTap && event.detail && event.timeStamp - restartTap.at < 500 &&
          Math.hypot(event.clientX - restartTap.x, event.clientY - restartTap.y) <= 24) {
        restartTap.at = event.timeStamp;
        restartDialog.querySelector('[autofocus]').focus({ preventScroll: true });
        return;
      }
      restartCourse();
      // Close the hidden route first. Otherwise a held Enter can reopen the prompt as the route fades.
      routeDialog.close();
      restartDialog.close();
      showCurrentView();
    });
  }

  homeBtn.addEventListener('click', function () { state.view = 'start'; showCurrentView(); });
  mapBtn.addEventListener('click', function () {
    if (!state.exp) return;
    document.getElementById('el-player-route-title').textContent = RouteMap.routeTitle(state.exp, state.lang);
    RouteMap.renderRouteMap(routeBody, {
      modules: state.exp.modules || [],
      lang: state.lang,
      defaultLang: state.exp.defaultLanguage,
      completedModuleIds: state.completedModuleIds,
      activeModuleId: (state.exp.modules[state.modIdx] && state.exp.modules[state.modIdx].id) || '',
      compact: true,
      onSelect: function (_m, idx) {
        if (state.view === 'step' && (idx !== state.modIdx || state.stepIdx !== 0)) {
          var previous = state.exp.modules[state.modIdx].steps[state.stepIdx];
          if (previous) state.navHistory.push(previous.id);
        }
        state.navDir = 'next';
        state.modIdx = idx;
        state.stepIdx = 0;
        state.view = 'step';
        Icons.closeDialogAnimated(routeDialog).then(showCurrentView);
      },
    });
    if (state.visitedStepIds.length > 0) {
      var foot = document.createElement('div');
      foot.className = 'el-route-dialog-foot';
      var resetB = document.createElement('button');
      resetB.type = 'button';
      resetB.className = 'xped-btn xped-btn-ghost';
      resetB.appendChild(Icons.icon('refresh', 15));
      resetB.appendChild(document.createTextNode(Model.ui(state.lang, 'replayFresh')));
      if (academyPlayer) {
        resetB.setAttribute('aria-haspopup', 'dialog');
        resetB.addEventListener('click', function (event) {
          if (routeDialog.hasAttribute('data-closing')) return;
          restartTap = event.detail ? { x: event.clientX, y: event.clientY, at: event.timeStamp } : null;
          restartDialog.querySelector('[data-restart-sharing]').hidden = !state.exp.shareOptions?.collectResponses;
          restartConfirm.textContent = Model.ui(state.lang, 'replayFresh');
          // Safari does not focus a tapped button. Give Cancel and Escape a consistent place to return.
          resetB.focus({ preventScroll: true });
          restartDialog.showModal();
        });
      } else {
        resetB.addEventListener('click', function () {
          restartCourse();
          Icons.closeDialogAnimated(routeDialog).then(showCurrentView);
        });
      }
      foot.appendChild(resetB);
      routeBody.appendChild(foot);
    }
    // Safari does not focus a pressed button, and closing gives the focus back to what had it.
    mapBtn.focus({ preventScroll: true });
    routeDialog.showModal();
  });
  routeDialog.addEventListener('close', function () { routeDialog.returnValue = ''; });

  if (comfortTrigger && comfortDd) {
    comfortTrigger.addEventListener('click', function (e) {
      e.stopPropagation();
      var opening = !comfortDd.classList.contains('is-open');
      if (langDD) langDD.setOpen(false);
      comfortDd.classList.toggle('is-open', opening);
      comfortTrigger.setAttribute('aria-expanded', opening ? 'true' : 'false');
    });
    document.addEventListener('click', function (e) {
      if (comfortDd.classList.contains('is-open') && !comfortDd.contains(e.target)) {
        comfortDd.classList.remove('is-open');
        comfortTrigger.setAttribute('aria-expanded', 'false');
      }
    });
  }

  document.querySelectorAll('.el-text-scale-group button').forEach(function (btn) {
    btn.addEventListener('click', function () {
      setTextScale(btn.getAttribute('data-scale'));
      saveLocalProgress();
    });
  });

  document.querySelectorAll('.el-theme-toggle-group button').forEach(function (btn) {
    btn.addEventListener('click', function () {
      state.themePref = btn.getAttribute('data-theme-pref') || 'default';
      applyThemePref();
      saveLocalProgress();
    });
  });

  /* In the editor's phone preview the editor's arrow keys turn the pages as the buttons of this page do. Back from a
     milestone or the closing page is the step before it, as in the editor's other previews. */
  if (phonePreview.open) {
    phonePreview.turn = function (delta) {
      if (!state.exp || routeDialog.open) return;
      if (state.view === 'step') {
        if (delta < 0) goBack();
        else goNext();
      } else if (delta > 0 && state.view === 'start') startRoute();
      else if (delta > 0 && state.view === 'milestone') continueRoute();
      else if (delta < 0 && (state.view === 'milestone' || state.view === 'summary')) {
        if (state.view === 'summary') {
          var last = playableModule(state.exp.modules.length, -1);
          if (last < 0) return;
          state.modIdx = last;
          state.stepIdx = state.exp.modules[last].steps.length - 1;
        }
        state.navDir = 'prev';
        state.view = 'step';
        showCurrentView();
      }
    };
  }

  // Keyboard arrow navigation between steps when not typing in an input
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && comfortDd.classList.contains('is-open')) {
      comfortDd.classList.remove('is-open');
      comfortTrigger.setAttribute('aria-expanded', 'false');
      comfortTrigger.focus();
      return;
    }
    // In the editor's phone preview the editor turns the pages (see phonePreview.turn).
    if (phonePreview.turn || state.view !== 'step' || routeDialog.open || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
    if (document.activeElement.closest('input, textarea, select, button, [contenteditable="true"], .el-dd')) return;
    if (e.key === 'ArrowRight') goNext();
    else if (e.key === 'ArrowLeft') goBack();
  });

  Icons.wireAnimatedDialogs();
  Model.enableDialogLightDismissFallback();

  var academyLocale = window.Xped && window.Xped.i18n;
  var uiText = academyLocale && academyLocale.t;
  async function init() {
    // Drop expired rounds even when the link is still paused and the course cannot load.
    unsentSessions();
    setTextScale('md');
    loadLocalProgress();
    var savedContentLanguage = state.hasSavedLanguage ? state.lang : '';
    state.lang = academyLocale ? academyLocale.language : Model.detectBrowserLanguage(Model.SUPPORTED_LANGS, 'nl', queryLang || (state.hasSavedLanguage ? state.lang : ''), navigator.languages);
    document.documentElement.lang = state.lang;
    updateComfortLabels();
    try {
      var prepared = document.getElementById('academy-initial-course');
      var data;
      var resp;
      if (prepared) {
        data = { expedition: JSON.parse(prepared.textContent) };
        prepared.remove();
      } else {
        resp = await fetch(courseURL);
        data = await resp.json().catch(function () { return {}; });
      }
      if (resp && !resp.ok) {
        if (resp.status !== 404 && resp.status !== 410 && resp.status !== 403) throw new Error('Course unavailable');
        mainEl.textContent = '';
        var errCard = document.createElement('div');
        errCard.className = 'xped-card el-player-state';
        var h1 = document.createElement('h1');
        h1.textContent = Model.ui(state.lang, 'unavailable');
        var p = document.createElement('p');
        var message = Model.ui(state.lang, 'notFound');
        if (resp.status === 410 && data.error_code !== 'link_expired') {
          message = data.error_code === 'link_paused' ? Model.ui(state.lang, 'pausedFallback') : (data.error || Model.ui(state.lang, 'pausedFallback'));
        }
        if (academyPlayer && data.error_code === 'group_paused') {
          h1.textContent = uiText('learnerError.groupPaused');
          message = uiText('learnerError.groupHelp');
        }
        p.textContent = message;
        errCard.append(h1, p);
        mainEl.appendChild(errCard);
        return;
      }
      state.exp = data.expedition;
      if (academyLocale) window.XpedBalance.setCategories(state.exp.theme?.categories);
      restorePosition();
      var options = state.exp.shareOptions || {};
      if (!state.consent || !options.collectResponses || state.consent.version !== options.collectionVersion ||
          !['private', 'share'].includes(state.consent.choice)) resetSharing();
      document.body.setAttribute('data-xped-theme', (state.exp.theme && state.exp.theme.preset) || 'xped-warm-sand');
      var enabled = state.exp.enabledLanguages || ['nl'];
      var navLangs = navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language || 'nl'];
      if (academyLocale) {
        const preferred = [queryLang, savedContentLanguage, academyLocale.language, 'nl', 'de'];
        state.lang = preferred.find(code => enabled.includes(code) && (code === 'nl' || code === 'de')) || 'nl';
        if (state.lang !== academyLocale.language && !phonePreview.open) replaceLanguage(state.lang);
      } else if (queryLang) {
        state.lang = Model.detectBrowserLanguage(enabled, state.exp.defaultLanguage, queryLang, navLangs);
      } else if (!state.hasSavedLanguage || enabled.indexOf(state.lang) < 0) {
        state.lang = Model.detectBrowserLanguage(enabled, state.exp.defaultLanguage, '', navLangs);
      }
      updateLangDropdown();
      var courseTitle = academyLocale && Model.getLocalized(state.exp.startPage && state.exp.startPage.title, state.lang, state.exp.defaultLanguage);
      document.title = (courseTitle || state.exp.title || 'xPEDitie Pijn') + ' · ' + (document.body.dataset.siteTitle || window.ElearningHost.siteTitle);
      if (phonePreview.open) phonePreview.open(state);
      render();
      if (state.unsynced && isSharing()) scheduleRetry(1);
      scheduleUnsentSessions(1);
    } catch (_err) {
      mainEl.textContent = '';
      var fail = document.createElement('div');
      fail.className = 'xped-card el-player-state';
      var errorTitle = document.createElement('h1');
      errorTitle.textContent = Model.ui(state.lang, 'unavailable');
      var retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'xped-btn xped-btn-secondary';
      retry.textContent = Model.ui(state.lang, 'retry');
      retry.addEventListener('click', function () { retry.disabled = true; init(); });
      fail.append(errorTitle, retry);
      mainEl.appendChild(fail);
    }
  }

  window.addEventListener('storage', function (event) {
    if (!state.exp || (event.key !== null && event.key !== consentKey)) return;
    var updated;
    try { updated = JSON.parse(localStorage.getItem(consentKey)); } catch (_err) { updated = null; }
    if (JSON.stringify(updated) === JSON.stringify(state.consent)) return;
    resetSharing();
    if (updated && updated.cohort === cohort && updated.choice === 'private' && updated.version === (state.exp.shareOptions || {}).collectionVersion) {
      state.consent = updated;
      state.sessionId = updated.sessionId;
      state.consentStored = true;
    }
    if (state.view !== 'start') showCurrentView();
  });

  // Active time: input, scrolling and media playback count as activity. When the
  // page is hidden the timer pauses and a consenting session sends its totals.
  if (stepTimer) {
    var markActive = function () { stepTimer.activity(); };
    ['pointerdown', 'keydown', 'wheel', 'touchstart', 'input'].forEach(function (type) {
      document.addEventListener(type, markActive, { capture: true, passive: true });
    });
    window.addEventListener('scroll', markActive, { passive: true });
    document.addEventListener('timeupdate', markActive, true);
    stepTimer.setVisible(document.visibilityState !== 'hidden');
    document.addEventListener('visibilitychange', function () {
      var visible = document.visibilityState !== 'hidden';
      stepTimer.setVisible(visible);
      if (!visible && measuringTime()) {
        clearTimeout(state.syncTimer);
        saveLocalProgress();
        sendResponse(state.view === 'summary', undefined, true);
      }
    });
  }

  init();
})();
