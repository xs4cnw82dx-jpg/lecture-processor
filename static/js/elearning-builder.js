(function () {
  'use strict';
  // Most texts are written out where they are used. These have only a name there.
  var NAMED_TEXTS = {
    'builder.collectResponses': 'Collect responses',
    'builder.showPeerResults': 'Show group results',
    'builder.collectPilotFeedback': 'End-of-course feedback',
    'builder.allowStepComments': 'Comments on each step',
    'builder.enablePrefix': 'Turn on: ',
    'builder.ownFactors': 'Learners can add their own items',
    'builder.factorHidden': 'Hide from learners',
    'builder.restoreFactors': 'Restore standard items ({count})',
    'builder.moveEntryUp': 'Move {name} up',
    'builder.moveEntryDown': 'Move {name} down',
    'builder.removeEntry': 'Remove {name}',
    'builder.moveOption': 'move option',
    'builder.removeOption': 'remove option',
    'builder.sourceShownBelow': 'Learners find this source under Sources at the end of the step.',
    'builder.saveMerged': 'Someone else had just saved. Your changes were added to their version and saved.',
  };
  var uiText = typeof window !== 'undefined' && window.Xped && window.Xped.i18n ? window.Xped.i18n.t : function (message, values) {
    var text = NAMED_TEXTS[message] || message;
    return values ? text.replace(/\{(\w+)\}/g, function (field, name) { return values[name] ?? field; }) : text;
  };
  var platformUx = window.ElearningHost.ux;
  var platformBootstrap = window.ElearningHost.bootstrap;
  var platformAuth = window.ElearningHost.auth;

  var Model = window.XpedElearningModel;
  var Icons = window.XpedElearningIcons;
  var Blocks = window.XpedElearningBlocks;
  var RouteMap = window.XpedElearningRouteMap;

  var bodyData = document.body.dataset;
  var expeditionId = bodyData.expeditionId || '';
  var grantToken = bodyData.grantToken || '';
  var initialMode = bodyData.initialMode || 'edit';
  var ux = platformUx;
  var bootstrap = platformBootstrap;
  var auth = null;
  if (!grantToken) {
    try { auth = bootstrap.getAuth(); } catch (error) {
      if (!document.querySelector('meta[name="academy-signin"]')) throw error;
    }
  }
  var authClient = grantToken ? null : platformAuth.createAuthClient(auth);
  var accountSession = null;
  var activeUser = null;
  var loadedAccount = false;
  var leavingAccount = false;
  var privateMedia = new Map();
  var mediaInfo = new Map();
  var saveVersion = 0;
  var savedVersion = 0;
  var acceptedCourse = null;
  var resolveConflict = false;
  var renewBeforeSave = false;
  // A turn granted just before a failed read stays inactive until the saved
  // course is current again. Never expose a stale version for editing.
  var interruptedGrant = '';
  // One automatic retry after a save conflict; a second conflict in a row waits for the author.
  var conflictRetry = false;
  var mergedOnRetry = false;
  // The field a refused save named, so the editor jumps to it once and not on every later save.
  var namedProblem = '';
  var allowLeave = false;
  var leaseRenewedAt = 0;
  // What went out in a request that can outlive the page: the edit version of the course and the pending
  // translations. A page that goes away sends only what did not go out yet.
  var sentOnHide = -1;
  var translationsSentOnHide = '';
  var translationSaving = false;
  var writing = Promise.resolve();

  var urlParams = new URLSearchParams(window.location.search);
  var deepModuleId = urlParams.get('module') || '';
  var deepStepId = urlParams.get('step') || '';
  var openedFromResponses = urlParams.get('from') === 'responses';
  var savedAltPref = false;
  try { savedAltPref = localStorage.getItem('xped_tr_show_alt') === '1'; } catch (_e) {}

  var academyUi = window.Xped && window.Xped.i18n;
  var state = {
    exp: null,
    role: '',
    mode: initialMode,
    pendingMode: '',
    editLang: 'nl',
    trSource: 'nl',
    trTarget: 'de',
    trFilter: 'all',
    trShowPreview: !window.matchMedia('(max-width: 720px)').matches,
    trShowAltLang: savedAltPref,
    trCollapsedGroups: {},
    trLastActiveKey: '',
    trHasPrevious: false,
    trPreviewTimer: null,
    trActiveContext: { type: 'startPage', moduleId: '', stepId: '', blockId: '' },
    trPendingTexts: {},
    trPendingReviews: {},
    trPendingMedia: {},
    trOriginals: { text: {}, media: {} },
    trConflict: null,
    trSaveTimer: null,
    selectedTarget: { type: 'startPage' },
    selectedBlockId: '',
    selectedPinId: '',
    insertBlockAt: -1,
    inspectorTab: 'block',
    openInspectorDetails: {},
    blockUploads: {},
    viewport: 'desktop',
    previewViewport: 'desktop',
    // Academy: what the preview shows, as the course type allows: 'zelf' (on their own) or 'live' (presentation),
    // the size last chosen for each, and what the participant did in any of its sizes.
    previewSituation: '',
    previewViewports: { zelf: 'desktop', live: 'beamer' },
    previewConsent: '',
    previewJoined: false,
    previewAppearance: 'light',
    // Until the author chooses a starting point, follow the selected step or open the start page.
    previewFrom: academyUi ? '' : 'step',
    previewSamplePeers: false,
    collapsedModules: {},
    sessionId: 'ses_' + Math.random().toString(36).slice(2, 12),
    leaseToken: '',
    grantAccessToken: '',
    grantTargetLang: '',
    undoStack: [],
    redoStack: [],
    saveTimer: null,
    leaseTimer: null,
    shareQueue: Promise.resolve(),
    previewLang: 'nl',
    previewPos: { view: 'start', modIdx: 0, stepIdx: 0, navDir: 'next', navHistory: [], answers: {}, completedIds: [] },
    dragPayload: null,
    focusStepTitleAfterRender: false,
    focusBlockAfterRender: '',
  };

  var titleInput = document.getElementById('el-exp-title');
  var saveStateEl = document.getElementById('el-save-state');
  var saveRetryBtn = document.getElementById('el-save-retry');
  var outlineLiveEl = document.getElementById('el-outline-live');
  var outlineModulesEl = document.getElementById('el-outline-modules');
  var canvasCardEl = document.getElementById('el-canvas-card');
  var canvasFrameEl = document.getElementById('el-canvas-frame');
  var canvasCrumbEl = document.getElementById('el-canvas-crumb');
  var stageFooterEl = document.getElementById('el-stage-footer');
  var readabilityBarEl = document.getElementById('el-readability-bar');
  var authorNotesEl = document.getElementById('el-author-notes');
  var presenterNotesEl = document.getElementById('el-presenter-notes');
  var inspectorBodyEl = document.getElementById('el-inspector-body');
  var translateRowsEl = document.getElementById('el-translate-rows');
  var translateProgressEl = document.getElementById('el-tr-progress');
  var translatePreviewStage = document.getElementById('el-tr-preview-stage');
  var translatePreviewPane = document.getElementById('el-tr-preview-pane');
  var translateSplit = document.getElementById('el-translate-split');
  var translateAutosaveEl = document.getElementById('el-tr-autosave');
  var translateSaveBtn = document.getElementById('el-tr-save-btn');
  var previewContainerEl = document.getElementById('el-preview-container');
  var leaseBanner = document.getElementById('el-lease-banner');
  var leaseMsg = document.getElementById('el-lease-message');
  var toastEl = document.getElementById('el-toast');

  var blockPickerDialog = document.getElementById('el-block-picker-dialog');
  var moduleRecipeDialog = document.getElementById('el-module-recipe-dialog');

  // Hydrate crisp SVG chrome icons
  var backLink = document.getElementById('el-back-link');
  backLink.prepend(Icons.icon('arrowLeft', 16));
  // Academy: a translator's link opens this translation only. The bar shows the Academy's logo, without a way into the
  // studio, which is not the translator's.
  if (grantToken && window.Xped && window.Xped.i18n) {
    document.querySelector('.ac-editor-crumbs').hidden = true;
    document.querySelector('.el-mobile-expeditions').hidden = true;
    var grantBrand = document.createElement('span');
    grantBrand.className = 'el-grant-brand';
    var logoName = window.Xped.i18n.language === 'de' ? 'logo_de' : 'logo_nl';
    [['_light', 'ac-brand-on-light'], ['', 'ac-brand-on-dark']].forEach(function (look) {
      var logo = document.createElement('img');
      logo.className = 'ac-brand-full ' + look[1];
      logo.src = '/static/images/xped/' + logoName + look[0] + '.svg';
      logo.width = 353;
      logo.height = 46;
      logo.alt = '';
      grantBrand.appendChild(logo);
    });
    document.querySelector('.el-topbar-left').prepend(grantBrand);
  }
  document.getElementById('el-undo-btn').appendChild(Icons.icon('undo', 17));
  document.getElementById('el-redo-btn').appendChild(Icons.icon('redo', 17));
  document.getElementById('el-nav-start-icon').appendChild(Icons.icon('compass', 16));
  document.getElementById('el-notes-icon').appendChild(Icons.icon('note', 15));
  var vpDesk = document.getElementById('el-vp-desktop');
  var vpMob = document.getElementById('el-vp-mobile');
  vpDesk.textContent = '';
  vpDesk.appendChild(Icons.icon('monitor', 14));
  vpDesk.appendChild(document.createTextNode(uiText(' Available width')));
  vpMob.textContent = '';
  vpMob.appendChild(Icons.icon('phone', 14));
  vpMob.appendChild(document.createTextNode(uiText(' Phone')));
  var shareBtn = document.getElementById('el-share-btn');
  shareBtn.textContent = '';
  shareBtn.appendChild(Icons.icon('share', 15));
  shareBtn.appendChild(document.createTextNode(uiText(' Share')));
  var trArrowHost = document.getElementById('el-tr-arrow-host');
  if (trArrowHost) trArrowHost.appendChild(Icons.icon('arrowRight', 15));
  var nextMissInit = document.getElementById('el-tr-next-missing');
  if (nextMissInit) {
    nextMissInit.textContent = '';
    nextMissInit.appendChild(document.createTextNode(uiText('Next missing ')));
    nextMissInit.appendChild(Icons.icon('arrowRight', 14));
  }

  var stationWords = academyUi && JSON.parse(moduleRecipeDialog.dataset.stationWords);
  /* The Academy's top bar gives the name of the expedition room as the window narrows, one label at a time
     (elearning-builder-authoring.css): below 1600px the content language drops "Inhoudstaal:", below 1440px its
     percentage too. Presenteren keeps its name from 1024px and on touch screens; narrower, with a mouse, its icon
     with the name as the tip. */
  var ROOMY_LANG = '(min-width: 1600px)';
  var COMPACT_LANG = '(min-width: 721px) and (max-width: 1439.98px)';
  var PRESENT_ICON = '(min-width: 721px) and (max-width: 1023.98px) and (hover: hover)';
  var presentLink = academyUi && document.getElementById('el-present-btn');
  if (presentLink) {
    var presentName = document.createElement('span');
    presentName.className = 'el-present-name';
    presentName.textContent = presentLink.textContent.trim();
    presentLink.replaceChildren(Icons.icon('play', 15), presentName);
    var tipPresent = function () {
      if (window.matchMedia(PRESENT_ICON).matches) presentLink.dataset.academyTip = presentName.textContent;
      else delete presentLink.dataset.academyTip;
    };
    tipPresent();
    window.matchMedia(PRESENT_ICON).addEventListener('change', tipPresent);
  }
  // How wide a drawing is shown on the beamer and on a phone, and the letter size each needs.
  var drawingShapes = (window.XpedDrawingColors && window.XpedDrawingColors.SHAPES) || { wide: { width: 1168, needed: 20 }, upright: { width: 358, needed: 19 } };
  var courseLanguages = academyUi ? ['nl', 'de'] : Model.SUPPORTED_LANGS;
  var LANG_OPTIONS = [
    { value: 'nl', label: 'Nederlands (NL)', shortLabel: 'NL' },
    { value: 'en', label: 'English (EN)', shortLabel: 'EN' },
    { value: 'de', label: 'Deutsch (DE)', shortLabel: 'DE' },
  ].filter(function (option) { return courseLanguages.includes(option.value); });

  var editLangDD = Icons.createDropdown({
    select: !!academyUi,
    leadingIcon: 'globe',
    ariaLabel: uiText('Active editing language'),
    items: LANG_OPTIONS,
    value: state.editLang,
    onChange: changeEditLanguage,
  });
  document.getElementById('el-edit-lang-host').appendChild(editLangDD.el);

  // The language the author edits. What waits to be saved goes first; when it cannot be saved, the language stays.
  async function changeEditLanguage(val) {
    if (saveVersion !== savedVersion) {
      refreshEditLanguages();
      clearTimeout(state.saveTimer);
      await queueStructureSave();
      if (saveVersion !== savedVersion) return false;
    }
    state.editLang = val;
    refreshEditLanguages();
    renderAll();
    return true;
  }

  function refreshEditLanguages() {
    if (!academyUi || !state.exp) {
      editLangDD.setItems(LANG_OPTIONS, state.editLang);
      return;
    }
    if (editLangDD.trigger.getAttribute('aria-expanded') === 'true') return;
    // The name of the expedition and the save state need the room on a tablet: there the button names only the language.
    var contentLabel = uiText('builder.contentLanguage');
    var roomy = window.matchMedia(ROOMY_LANG).matches;
    var compact = window.matchMedia(COMPACT_LANG).matches;
    var items = LANG_OPTIONS.map(function (item) {
      var other = item.value === 'nl' ? 'de' : 'nl';
      var stats = Model.getTranslationStats(Model.extractTranslationRows(state.exp, other, item.value));
      var percent = stats.total ? academyUi.number(academyUi.translationPercent(stats.translated, stats.total) / 100, {style:'percent'}) : '—';
      var name = item.value.toUpperCase() + ' · ' + percent;
      return {value: item.value, label: item.label + ' · ' + percent, shortLabel: compact ? item.value.toUpperCase() : roomy ? contentLabel + ': ' + name : name, fullLabel: contentLabel + ': ' + name};
    });
    editLangDD.setItems(items, state.editLang);
    var fullLabel = items.find(item => item.value === state.editLang).fullLabel;
    editLangDD.trigger.setAttribute('aria-label', fullLabel);
    if (compact) editLangDD.trigger.dataset.academyTip = fullLabel;
    else delete editLangDD.trigger.dataset.academyTip;
  }
  if (academyUi) {
    window.matchMedia(ROOMY_LANG).addEventListener('change', refreshEditLanguages);
    window.matchMedia(COMPACT_LANG).addEventListener('change', refreshEditLanguages);
    editLangDD.trigger.addEventListener('click', refreshEditLanguages, true);
    editLangDD.trigger.addEventListener('keydown', function (event) {
      if (['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) refreshEditLanguages();
    }, true);
  }


  var moreMenuDD = Icons.createDropdown({
    leadingIcon: 'more',
    fixedLabel: '',
    showChevron: false,
    align: 'right',
    triggerClass: 'el-icon-btn',
    ariaLabel: uiText('More expedition actions'),
    items: [],
  });
  document.getElementById('el-more-menu-host').appendChild(moreMenuDD.el);

  // The two Academy languages form one pair. Other editors still choose independently.
  var trSourceDD, trTargetDD;
  var translationEdits = academyUi && window.XpedTranslation.create(state, {
    notify: showToast,
    restore: function (key) {
      // The restored field may be empty, no longer in the filter, or have a suggestion again.
      renderTranslateMode(key);
      jumpToTranslationField(key);
      scheduleTranslateAutosave();
    },
  });
  if (academyUi) {
    // In WebKit a mouse press can blur the text before the click reaches a
    // glossary or previous translation suggestion. Keep the filtered row in place.
    translateRowsEl.addEventListener('mousedown', function (event) {
      if (event.button !== 0 || state.trFilter === 'all') return;
      var row = event.target.closest('.el-tr-row');
      if (row && row.contains(document.activeElement) && event.target.closest('button')) event.preventDefault();
    });
    var allOriginals = document.getElementById('ac-tr-all-originals');
    allOriginals.addEventListener('change', function () { renderTranslateMode(); });
    var swapLanguages = document.getElementById('el-tr-swap');
    swapLanguages.addEventListener('click', async function () {
      if (!canEditStructure() || !state.exp || state.grantTargetLang || state.mode !== 'translate' || swapLanguages.disabled) return;
      swapLanguages.disabled = true;
      try {
        clearTimeout(state.trSaveTimer);
        if (hasPendingTranslations() && !(await saveTranslationsNow())) return;
        if (hasPendingTranslations() || state.mode !== 'translate') return;
        setTranslationDirection(state.trSource, 'all');
        renderTranslateMode();
      } finally {
        swapLanguages.disabled = false;
        if (document.activeElement === document.body) swapLanguages.focus({ preventScroll: true });
      }
    });
  } else {
    trSourceDD = Icons.createDropdown({
      ariaLabel: uiText('Source language'),
      items: LANG_OPTIONS,
      value: state.trSource,
      onChange: function (val) {
        if (val === state.trTarget) return;
        state.trSource = val;
        trSourceDD.setItems(LANG_OPTIONS.filter(function (item) { return item.value !== state.trTarget; }), val);
        renderTranslateMode();
      },
    });
    document.getElementById('el-tr-source-host').appendChild(trSourceDD.el);
    trTargetDD = Icons.createDropdown({
      ariaLabel: uiText('Target language'),
      items: LANG_OPTIONS,
      value: state.trTarget,
      onChange: async function (val) {
        if (state.grantTargetLang || val === state.trTarget) return;
        trTargetDD.setItems(LANG_OPTIONS, state.trTarget);
        if (hasPendingTranslations() && !(await saveTranslationsNow())) return;
        if (hasPendingTranslations()) return;
        state.trTarget = val;
        if (state.trSource === val) state.trSource = courseLanguages.find(function (lang) { return lang !== val; });
        trSourceDD.setItems(LANG_OPTIONS.filter(function (item) { return item.value !== val; }), state.trSource);
        trTargetDD.setItems(LANG_OPTIONS, val);
        renderTranslateMode();
      },
    });
    document.getElementById('el-tr-target-host').appendChild(trTargetDD.el);
  }

  var FILTER_OPTIONS = [
    { value: 'all', label: uiText('All fields') },
    { value: 'untranslated', label: uiText('Untranslated') },
    { value: 'needs_review', label: uiText('Needs review') },
    { value: 'translated', label: uiText('Translated') },
  ];
  function translationFilters() {
    return academyUi ? FILTER_OPTIONS.slice(0, 2) : FILTER_OPTIONS;
  }

  function setTranslationDirection(target, filter) {
    var primary = state.exp.defaultLanguage;
    var other = courseLanguages.find(code => code !== primary);
    state.trTarget = state.grantTargetLang || (canEditStructure() && courseLanguages.includes(target) ? target : other);
    state.trSource = courseLanguages.find(code => code !== state.trTarget);
    state.trDefault = primary;
    var options = translationFilters();
    allOriginals.checked = false;
    if (state.trTarget === primary) filter = 'all';
    if (filter === 'controleren' || filter === 'needs_review') filter = 'untranslated';
    state.trFilter = options.some(option => option.value === filter) ? filter : 'all';
    trFilterDD.setItems(options, state.trFilter);
  }

  function translationLanguageName(code) {
    return code === 'nl' ? uiText('builder.trLanguage.nl') : uiText('builder.trLanguage.de');
  }

  function showTranslationDirection() {
    if (state.trDefault !== state.exp.defaultLanguage && !hasPendingTranslations()) setTranslationDirection(null, 'all');
    var reverse = state.trTarget === state.exp.defaultLanguage;
    document.getElementById('el-tr-filter-host').hidden = reverse;
    document.getElementById('el-tr-next-missing').hidden = reverse;
    var sourceLabel = document.getElementById('ac-tr-source-role');
    var targetLabel = document.getElementById('ac-tr-target-role');
    var openOriginal = document.getElementById('el-tr-open-edit');
    openOriginal.hidden = !canEditStructure() || !!state.grantTargetLang;
    var originalLabel = uiText('builder.originalText');
    var translatedLabel = uiText('builder.translatedText');
    sourceLabel.textContent = reverse ? translatedLabel : originalLabel;
    targetLabel.textContent = reverse ? originalLabel : translatedLabel;
    document.querySelector('.el-tr-pairing').classList.toggle('is-reversed', reverse);
    document.getElementById('el-tr-source-host').textContent = translationLanguageName(state.trSource);
    document.getElementById('el-tr-target-host').textContent = translationLanguageName(state.trTarget);
    document.getElementById('el-tr-source-edit').hidden = state.trTarget !== state.exp.defaultLanguage;
    updateUndoButtons();
    document.querySelector('#el-mode-translate [role="main"]').removeAttribute('aria-busy');
  }

  var trFilterDD = Icons.createDropdown({
    select: !!academyUi,
    ariaLabel: uiText('Filter translation rows'),
    items: translationFilters(),
    value: state.trFilter,
    onChange: function (val) {
      state.trFilter = val;
      trFilterDD.setItems(translationFilters(), val);
      renderTranslateMode();
    },
  });
  document.getElementById('el-tr-filter-host').appendChild(trFilterDD.el);

  var previewLangDD = Icons.createDropdown({
    select: !!academyUi,
    leadingIcon: 'globe',
    ariaLabel: uiText('Preview language'),
    items: LANG_OPTIONS,
    value: state.previewLang,
    onChange: function (val) {
      state.previewLang = val;
      previewLangDD.setItems(LANG_OPTIONS, val);
      renderPreviewMode();
    },
  });
  document.getElementById('el-preview-lang-host').appendChild(previewLangDD.el);

  function showToast(msg, undoCb) {
    if (academyUi) {
      var modeAtChange = state.mode;
      return ux.toast(msg, {
        type: undoCb === 'error' ? 'error' : 'info', scope: 'editor',
        action: typeof undoCb === 'function' ? { label: 'Undo', onClick: function () {
          if (state.mode === modeAtChange) undoCb();
        } } : null,
      });
    }
    ux.toast(msg, {
      element: toastEl,
      type: undoCb === 'error' ? 'error' : 'info',
      show: function () { toastEl.hidden = false; },
      hide: function () { toastEl.hidden = true; },
    });
    if (typeof undoCb !== 'function') return;
    var undoMode = state.mode;
    var ubtn = document.createElement('button');
    ubtn.type = 'button';
    ubtn.className = 'el-btn el-btn-sm';
    ubtn.textContent = uiText('Undo');
    ubtn.addEventListener('click', function () {
      toastEl.hidden = true;
      if (undoMode === state.mode) undoCb();
    });
    toastEl.appendChild(ubtn);
  }

  function clone(obj) { return JSON.parse(JSON.stringify(obj)); }
  function canEditStructure() { return state.role === 'owner' || state.role === 'edit'; }
  // In the Academy an author without the editing turn (someone else, or another tab, has it) reads the course:
  // every part opens and scrolls, nothing changes. Lecture Processor closes its workspace instead (syncEditState).
  // Until the first answer about the turn arrives, the workspace waits (syncEditState) instead of showing itself read-only.
  var turnKnown = false;
  function readOnlyView() { return !!academyUi && canEditStructure() && turnKnown && !state.leaseToken; }
  // Only an unsaved draft can resume through saveNow. With nothing to save,
  // the Retry button must still ask directly for the latest turn and course.
  function canResumeSave() { return !readOnlyView() || (!!interruptedGrant && savedVersion !== saveVersion); }
  // Whether the editor offers ways to change the course now: typing on the slide, adding, moving and deleting.
  function canChange() { return canEditStructure() && !readOnlyView(); }

  function request(url, options) {
    var opts = Object.assign({}, options);
    opts.headers = Object.assign({ 'X-Elearning-Session': state.sessionId }, opts.headers);
    if (typeof opts.body === 'string') opts.headers['Content-Type'] = 'application/json';
    var sent;
    if (grantToken) {
      if (state.grantAccessToken) opts.headers['X-Elearning-Access'] = state.grantAccessToken;
      sent = fetch(url, opts);
    } else {
      if (!accountSession || leavingAccount) throw new Error(uiText('Sign in required'));
      accountSession.assertCurrent();
      sent = authClient.authFetch(url, opts);
    }
    // The Academy says in its own language that the connection is gone, not in the browser's ("Failed to fetch").
    return !academyUi ? sent : sent.catch(function (error) {
      if (!(error instanceof TypeError)) throw error;
      var offline = new Error(uiText('shared.offline'));
      offline.offline = true;
      throw offline;
    });
  }

  // A proxy or gateway can answer with an HTML page. Read the body as JSON only when it is
  // JSON, so the author sees a translated message instead of a parser error.
  function readJson(resp) {
    return platformAuth.readJson(resp);
  }

  function serverError(data, fallback) {
    return platformAuth.serverError(data, fallback, uiText);
  }

  async function api(url, opts) {
    var resp = await request(url, opts);
    var data = await readJson(resp);
    if (!resp.ok || !data) {
      // The Academy names no status code: a gateway page or an empty answer says only that it did not work.
      var err = new Error(serverError(data, academyUi ? uiText('The request could not be completed. Please try again.')
        : uiText('Request failed (') + resp.status + ')'));
      err.status = resp.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  function assetUrl(assetId) {
    return '/api/elearning/expeditions/' + encodeURIComponent(expeditionId) + '/assets/' + encodeURIComponent(assetId);
  }

  // In the Academy, storage that is slow for a moment answers 503 with Retry-After: the file is asked for again.
  var MEDIA_RETRIES = 4;
  function mediaResponse(url, pending, triesLeft) {
    return Promise.resolve(pending).then(function (response) {
      if (response.status !== 503 || triesLeft < 1) return response;
      var wait = Math.min(10, Number(response.headers.get('Retry-After')) || 2) * 1000;
      return new Promise(function (resolve) { setTimeout(resolve, wait); }).then(function () {
        return mediaResponse(url, request(url), triesLeft - 1);
      });
    });
  }

  // A quiet source is a picture fetched ahead for another step: it says nothing when it fails, the step that shows
  // it later does.
  function setMediaSource(element, url, quiet) {
    if (!url.startsWith('/api/elearning/')) {
      element.src = url;
      return;
    }
    if (!privateMedia.has(url)) {
      var resource = mediaResponse(url, request(url), academyUi ? MEDIA_RETRIES : 0).then(function (response) {
        if (!response.ok) throw new Error(uiText('Could not load media.'));
        return response.blob();
      }).then(function (blob) {
        if (leavingAccount) throw new Error(uiText('Sign in required'));
        return URL.createObjectURL(blob);
      });
      privateMedia.set(url, resource);
    }
    privateMedia.get(url).then(function (objectUrl) {
      if (!leavingAccount) element.src = objectUrl;
    }).catch(function (error) {
      if (!quiet && privateMedia.delete(url) && !leavingAccount) showToast(error.message, 'error');
    });
  }

  function resetMedia() {
    privateMedia.forEach(function (resource) {
      resource.then(function (url) { URL.revokeObjectURL(url); }).catch(function () {});
    });
    privateMedia.clear();
    mediaInfo.clear();
  }

  function currentModuleAndStep() {
    if (!state.exp || state.selectedTarget.type !== 'step') return { mod: null, step: null };
    var mod = (state.exp.modules || []).find(function (m) { return m.id === state.selectedTarget.moduleId; }) || null;
    if (!mod) return { mod: null, step: null };
    var step = (mod.steps || []).find(function (s) { return s.id === state.selectedTarget.stepId; }) || null;
    return { mod: mod, step: step };
  }

  function currentBlock() {
    var pair = currentModuleAndStep();
    if (!pair.step || !state.selectedBlockId) return null;
    return (pair.step.blocks || []).find(function (b) { return b.id === state.selectedBlockId; }) || null;
  }

  var lastEditingField = null;
  document.addEventListener('focusout', function (event) {
    if (event.target === lastEditingField) lastEditingField = null;
  });

  function historyEntry(label) {
    return { label: label || uiText('change'), snapshot: clone(state.exp), target: clone(state.selectedTarget), blockId: state.selectedBlockId };
  }

  /* Chrome keeps the letters typed on a slide together for Cmd/Ctrl+Z only while nothing else on the page changes;
     every change around the text starts a new step, so undo took one letter at a time. In the Academy the editor
     stores each keystroke at once, but updates the rest of the page (outline, save state, reading time, the undo
     buttons) when the typing pauses or the text is left. */
  var typingJobs = [];
  var typingTimer = 0;
  function typingOnSlide() {
    var active = document.activeElement;
    return !!academyUi && !!active && active.isContentEditable && canvasCardEl.contains(active);
  }
  function afterTyping(job) {
    if (!typingOnSlide()) {
      job();
      return;
    }
    if (!typingJobs.includes(job)) typingJobs.push(job);
    clearTimeout(typingTimer);
    typingTimer = setTimeout(flushTyping, 500);
  }
  function flushTyping() {
    clearTimeout(typingTimer);
    typingTimer = 0;
    typingJobs.splice(0).forEach(function (job) { job(); });
  }
  canvasCardEl.addEventListener('focusout', flushTyping);
  // The save state says "Saving…" before the first letter of a run is typed, so it is true while typing and the
  // letters still make one step.
  canvasCardEl.addEventListener('beforeinput', function (event) {
    if (!academyUi || !event.target.isContentEditable || !canChange() || saveStateEl.textContent !== uiText('Saved')) return;
    setSaveStatus(uiText('Saving…'), false, false);
    // A key that changed nothing after all leaves nothing to save.
    afterTyping(settleSaving);
  });
  function settleSaving() {
    if (savedVersion === saveVersion && saveStateEl.textContent === uiText('Saving…')) setSaveStatus(uiText('Saved'), true, false);
  }

  function pushUndo(label) {
    if (!state.exp || readOnlyView()) return;
    state.undoStack.push(historyEntry(label));
    if (state.undoStack.length > 40) state.undoStack.shift();
    state.redoStack = [];
    afterTyping(updateUndoButtons);
  }

  function restoreSnapshot(entry) {
    var snapshot = entry && entry.snapshot ? entry.snapshot : entry;
    if (!snapshot || readOnlyView()) return;
    snapshot.revision = state.exp.revision;
    snapshot.share = state.exp.share;
    state.exp = snapshot;
    if (entry.target) {
      state.selectedTarget = clone(entry.target);
      state.selectedBlockId = entry.blockId || '';
    }
    updateUndoButtons();
    renderAll();
    scheduleSave();
  }

  function applyDrawingVersion(data, lang, version) {
    if (version) (data.drawingOverrides ||= {})[lang] = version;
    else if (data.drawingOverrides) {
      delete data.drawingOverrides[lang];
      if (!Object.keys(data.drawingOverrides).length) delete data.drawingOverrides;
    }
  }

  function rebaseDrawingHistory(lang, media) {
    if (!state.undoStack.length && !state.redoStack.length) return;
    var changed = new Map(Model.extractDrawingTranslationRows(state.exp, lang)
      .filter(row => Object.hasOwn(media, row.blockId)).map(row => [row.blockId, row.block.data]));
    if (!changed.size) return;
    // Saving can reorder SVG attributes. Compare the drawings only when the strings differ,
    // parsing each version once across both stacks. Keep the server's choice of source language.
    var parsed = new Map();
    function drawing(markup) {
      if (!parsed.has(markup)) parsed.set(markup, Blocks.renderSafeInlineSvg(markup, '', { keepIds: true, motion: true, bare: true }));
      return parsed.get(markup);
    }
    function sameMarkup(a, b) {
      if ((a || '') === (b || '')) return true;
      return a && b && drawing(a)?.isEqualNode(drawing(b));
    }
    [state.undoStack, state.redoStack].forEach(function (stack) {
      for (var i = stack.length - 1; i >= 0; i--) {
        for (var row of Model.extractDrawingTranslationRows(stack[i].snapshot, lang)) {
          var source = changed.get(row.blockId);
          if (!source) continue;
          var before = row.block.data;
          if ((before.libraryId || '') !== (source.libraryId || '') || !sameMarkup(before.svgMarkup, source.svgMarkup)
            || !sameMarkup(before.svgMarkupMobile, source.svgMarkupMobile)) {
            // Keep the newer undo steps, but never attach a translation to a different source drawing.
            stack.splice(0, i + 1);
            return;
          }
          var version = media[row.blockId];
          applyDrawingVersion(before, lang, version && clone(version));
        }
      }
    });
  }

  function rebaseUndoStacksWithTranslations(latestExp, langCode, textKeys, media) {
    // A field can disappear from the worklist after its last text is cleared.
    // Keep an unrelated undo in Maken from bringing the old text back.
    var includeEmpty = academyUi ? textKeys : null;
    var latestRows = Model.extractTranslationRows(latestExp, state.trSource, langCode, includeEmpty);
    var latestRowsByKey = new Map(latestRows.map(function (r) { return [r.key, r]; }));
    var byBlock = new Map(Model.extractMediaTranslationRows(latestExp, langCode).map(function (r) { return [r.blockId, r.block.data.mediaOverrides?.[langCode]]; }));
    function patchStack(stack) {
      stack.forEach(function (entry) {
        var snap = entry && entry.snapshot;
        if (!snap) return;
        Model.extractTranslationRows(snap, state.trSource, langCode, includeEmpty).forEach(function (row) {
          if ((!textKeys || textKeys.has(row.key)) && latestRowsByKey.has(row.key)) {
            Model.replaceTranslationText(row.locObj, langCode, latestRowsByKey.get(row.key).locObj[langCode]);
            var live = latestRowsByKey.get(row.key).locObj._review || {};
            if (live[langCode]) (row.locObj._review ||= {})[langCode] = true;
            else if (row.locObj._review) delete row.locObj._review[langCode];
          }
        });
        Model.extractMediaTranslationRows(snap, langCode).forEach(function (r) {
          if ((media && !Object.hasOwn(media, r.blockId)) || !byBlock.has(r.blockId)) return;
          var localized = byBlock.get(r.blockId);
          if (localized) (r.block.data.mediaOverrides ||= {})[langCode] = clone(localized);
          else if (r.block.data.mediaOverrides) delete r.block.data.mediaOverrides[langCode];
        });
      });
    }
    patchStack(state.undoStack);
    patchStack(state.redoStack);
  }

  function updateUndoButtons() {
    var undoBtn = document.getElementById('el-undo-btn');
    var redoBtn = document.getElementById('el-redo-btn');
    if (academyUi && state.mode === 'translate') {
      translationEdits.syncButtons();
      return;
    }
    // Reading only, there is nothing to undo here: the changes wait for the editing turn.
    undoBtn.disabled = !state.undoStack.length || readOnlyView();
    redoBtn.disabled = !state.redoStack.length || readOnlyView();
    var uLast = state.undoStack.length ? state.undoStack[state.undoStack.length - 1] : null;
    var rLast = state.redoStack.length ? state.redoStack[state.redoStack.length - 1] : null;
    undoBtn.title = uLast ? uiText('Undo: {change}', { change: uLast.label }) : uiText('Undo');
    redoBtn.title = rLast ? uiText('Redo: {change}', { change: rLast.label }) : uiText('Redo');
  }

  function setSaveStatus(text, isLive, showRetry) {
    var failed = academyUi && showRetry && savedVersion !== saveVersion;
    var label = failed ? uiText('builder.notSaved') : text;
    if (saveStateEl.textContent !== label) {
      saveStateEl.textContent = '';
      if (isLive && !academyUi) saveStateEl.appendChild(Icons.icon('cloudCheck', 13));
      saveStateEl.appendChild(document.createTextNode(label));
    }
    saveStateEl.className = 'el-save-chip' + (isLive ? ' is-live' : (showRetry ? ' is-warn' : ''));
    if (academyUi) {
      saveStateEl.classList.toggle('is-saving', text === uiText('Saving…'));
      saveStateEl.classList.toggle('is-unsaved', !!failed);
      var savedAt = isLive && Number(acceptedCourse?.updated_at);
      if (savedAt > 0) {
        var time = academyUi.date(savedAt * 1000, {hour: '2-digit', minute: '2-digit', hour12: false});
        saveStateEl.dataset.academyTip = uiText('builder.savedAt', { time: time });
        saveStateEl.tabIndex = 0;
      } else {
        delete saveStateEl.dataset.academyTip;
        saveStateEl.removeAttribute('tabindex');
      }
    }
    if (saveRetryBtn) {
      var pendingCount = Math.max(0, saveVersion - savedVersion);
      saveRetryBtn.hidden = !showRetry;
      if (academyUi) {
        // A short button in the bar; its name says how many changes wait.
        var retryName = pendingCount ? uiText('builder.retryWaiting', { count: pendingCount }) : uiText('Retry save');
        saveRetryBtn.setAttribute('aria-label', retryName);
        saveRetryBtn.title = retryName;
      } else {
        saveRetryBtn.textContent = showRetry && pendingCount ? uiText('Retry save ({count})', { count: pendingCount }) : uiText('Retry save');
      }
    }
  }

  // Says that changes wait to be saved, unless they were saved meanwhile (afterTyping).
  function showSaving() {
    if (savedVersion !== saveVersion && !readOnlyView()) setSaveStatus(uiText('Saving…'), false, false);
  }
  function scheduleSave() {
    saveVersion++;
    afterTyping(showSaving);
    clearTimeout(state.saveTimer);
    state.saveTimer = setTimeout(queueStructureSave, 700);
  }

  function queueStructureSave() {
    writing = writing.then(function () { return saveNow(); });
    return writing;
  }

  function syncReviewFlags(expedition) {
    // The server owns review decisions. Keep anything typed since this write was submitted.
    var serverRows = Model.extractTranslationRows(expedition, state.trSource, state.trTarget);
    var flags = new Map(serverRows.map(function (row) { return [row.key, row.locObj._review]; }));
    Model.extractTranslationRows(state.exp, state.trSource, state.trTarget).forEach(function (row) {
      var review = flags.get(row.key);
      if (review) row.locObj._review = Object.assign({}, review);
      else delete row.locObj._review;
      // Restoring an original can also restore its missing template translation.
      if (academyUi && row.key.startsWith('startPage.feedback.')) {
        var key = row.key.split('.')[2];
        var target = state.exp.defaultLanguage === 'nl' ? 'de' : 'nl';
        var preset = window.XpedEndCards.feedbackValue(state.exp, key, target, row.locObj[target]);
        if (!row.locObj[target] && preset && expedition.startPage.feedback?.[key]?.[target] === preset) {
          row.locObj[target] = preset;
        }
      }
    });
  }

  // A request sent while the page goes away may carry at most 64 KB; a larger course is sent as usual.
  function keepaliveFits(body) {
    return typeof TextEncoder !== 'undefined' && new TextEncoder().encode(body).length < 60000;
  }

  async function saveNow(options) {
    if (leavingAccount || resolveConflict || !canResumeSave() || savedVersion === saveVersion || !canEditStructure() || !state.exp) return;
    if (!state.leaseToken || renewBeforeSave) {
      await acquireLease(false);
      if (!state.leaseToken) {
        if (!resolveConflict) setSaveStatus(uiText('Save paused'), false, true);
        // The banner about who is editing says what happens now.
        setNotice('save', '');
        return;
      }
    }
    var version = saveVersion;
    var sentCourse = JSON.stringify(state.exp);
    try {
      var body = JSON.stringify(Object.assign({}, state.exp, {
        lease_token: state.leaseToken,
        base_revision: state.exp.revision || 1,
        editedLanguage: state.editLang,
        compactReply: true,
      }));
      var keepalive = !!(options && options.keepalive) && keepaliveFits(body);
      if (keepalive) sentOnHide = version;
      var res = await api('/api/elearning/expeditions/' + encodeURIComponent(expeditionId), {
        method: 'PUT', body: body, keepalive: keepalive,
      });
      // When the server stored exactly what was sent it answers with the new revision only.
      var saved = res.unchanged
        ? Object.assign({}, acceptedCourse, JSON.parse(sentCourse), { revision: res.revision, updated_at: res.updatedAt })
        : res.expedition;
      acceptedCourse = clone(saved);
      state.exp.revision = saved.revision;
      // The time of the save as well, so a later merge does not count the stale time as an edit of this tab.
      if (academyUi) state.exp.updated_at = saved.updated_at;
      syncReviewFlags(saved);
      savedVersion = version;
      if (version === saveVersion) {
        setSaveStatus(uiText('Saved'), true, false);
        updateEditorHeading();
        if (academyUi) refreshEditLanguages();
      }
      if (mergedOnRetry) showToast(uiText('builder.saveMerged'));
      conflictRetry = mergedOnRetry = false;
      namedProblem = '';
      setNotice('save', '');
      document.getElementById('el-field-problem')?.remove();
      document.querySelectorAll('[data-save-problem]').forEach(function (node) {
        node.removeAttribute('aria-invalid');
        node.removeAttribute('aria-describedby');
        node.removeAttribute('data-save-problem');
      });
      showCourseSize(res);
      if (academyUi) drawingReceipt(res.drawingRetention);
      return res.drawingRetention;
    } catch (err) {
      // What did not save may still go out when the page goes away.
      sentOnHide = -1;
      if (err.status === 409) {
        // Someone else saved, or the editing turn ran out: take the turn again, merge and save once more.
        renewBeforeSave = true;
        clearInterval(state.leaseTimer);
        if (!conflictRetry) {
          conflictRetry = true;
          setSaveStatus(uiText('Saving…'), false, false);
          setNotice('save', 'info', uiText('builder.saveRecovering'));
          // In the same turn of the save queue, so whoever waits for this save also waits for the retry.
          return saveNow(options);
        }
      }
      setSaveStatus(uiText('Save paused'), false, true);
      if (!showSaveProblem(err, sentCourse)) showToast(err.message, 'error');
    }
  }

  /* ---- Notices above the workspace: course saves, drawings and document size ---- */
  // An empty tone removes the notice. Returns false where the page has no place for it.
  function setNotice(kind, tone, text, action) {
    var host = document.getElementById('el-save-notices');
    if (!host) return false;
    var notice = host.querySelector('[data-notice="' + kind + '"]');
    if (!tone) {
      if (notice) notice.remove();
      return true;
    }
    if (!notice) {
      notice = document.createElement('div');
      notice.className = 'ac-notice';
      notice.dataset.notice = kind;
      notice.id = 'el-notice-' + kind;
      host.appendChild(notice);
    }
    notice.dataset.tone = tone;
    notice.setAttribute('role', tone === 'error' ? 'alert' : 'status');
    var line = document.createElement('p');
    line.className = 'ac-notice-text';
    line.textContent = text;
    var parts = [line];
    if (action) {
      var actions = document.createElement('div');
      actions.className = 'ac-notice-actions';
      var button = document.createElement('button');
      button.type = 'button';
      button.className = 'btn small';
      button.textContent = action[0];
      button.addEventListener('click', action[1]);
      actions.appendChild(button);
      parts.push(actions);
    }
    notice.replaceChildren.apply(notice, parts);
    return true;
  }

  // Course saving and library storage can succeed independently. Offer the actual card only after
  // the server reports its committed id. A retry or warning must never replace the course save status.
  var drawingHintShown = false;
  var checkingDrawings = false;
  function drawingReceipt(result, retry) {
    if (!result || !canEditStructure() || leavingAccount) return;
    var failed = result.state === 'failed' || result.state === 'full';
    if (failed) {
      var message = result.state === 'full' ? uiText('drawing.retentionFull') : uiText('drawing.retentionFailed');
      setNotice('drawings', 'warning', message, [uiText('drawing.retry'), function () { checkDrawings(); }]);
    } else {
      var warning = document.querySelector('#el-notice-drawings[data-tone="warning"]');
      if (retry && warning) setNotice('drawings', '');
      if (result.state !== 'saved' || !result.id || (!retry && warning)) return;
      var marker = 'xped.drawings.kept.' + activeUser?.uid;
      try { drawingHintShown ||= localStorage.getItem(marker) === '1'; } catch (_) { /* This page only. */ }
      if (drawingHintShown && !retry) return;
      if (!setNotice('drawings', 'success', uiText('drawing.retained'), [uiText('drawing.close'), function () {
        setNotice('drawings', '');
      }])) return;
      drawingHintShown = true;
      try { localStorage.setItem(marker, '1'); } catch (_) { /* This page only. */ }
    }
    var actions = document.querySelector('#el-notice-drawings .ac-notice-actions');
    if (!actions) return;
    var link = window.Xped.dom.el('a', 'ac-inline-link', uiText('drawing.openLibrary'));
    link.href = '/tekeningen' + (failed ? '' : '#' + encodeURIComponent(result.id));
    link.target = '_blank';
    link.rel = 'noopener';
    actions.prepend(link);
  }

  // Before discarding a picture, block, step or station, flush any pending insertion (even one still
  // behind a slow save). Check that revision on the server, never sending a second copy of the SVG.
  async function checkDrawings(blocks, destination) {
    if (!academyUi) return true;
    var ids = blocks?.filter(function (block) {
      var d = block.data || {};
      return (block.type === 'custom_visual' && d.preset === 'custom-svg' && d.svgMarkup)
        || (Array.isArray(d.options) && d.options.some(function (option) { return option.svgMarkup; }));
    }).map(function (block) { return block.id; });
    if (ids && !ids.length) return true;
    if (checkingDrawings || !canChange() || leavingAccount) return false;
    checkingDrawings = true;
    var version = saveVersion;
    var course = state.exp;
    try {
      clearTimeout(state.saveTimer);
      await queueStructureSave();
      if (version !== saveVersion || savedVersion !== version || course !== state.exp || !state.leaseToken) return false;
      var revision = course.revision;
      // A previous warning can cover more than this block. Only clear it after rechecking the whole course.
      var retry = !ids || !!document.querySelector('#el-notice-drawings[data-tone="warning"]');
      function verify(blockIds, details) {
        return api('/api/academy/expeditions/' + encodeURIComponent(expeditionId) + '/drawings/keep', {
          method: 'POST', body: JSON.stringify({ blocks: blockIds, destination: details, lease_token: state.leaseToken, base_revision: revision }),
        });
      }
      var res = await verify(retry && !destination ? undefined : ids, destination);
      if (retry && destination && ['saved', 'unchanged'].includes(res.drawingRetention?.state)) {
        // A named entry concerns only this slide. Also verify the other drawings
        // covered by the warning before clearing it.
        res = await verify();
      }
      if (course !== state.exp || revision !== course.revision || version !== saveVersion || !canChange() || leavingAccount) return false;
      var result = res.drawingRetention;
      if (!result || !['saved', 'unchanged', 'failed', 'full'].includes(result.state)) throw new Error();
      drawingReceipt(result, retry);
      return result.state === 'saved' || result.state === 'unchanged';
    } catch (_) {
      drawingReceipt({ state: 'failed' });
      return false;
    } finally { checkingDrawings = false; }
  }

  // A course document holds at most about 1 MB. From 80% the author hears it while there is still room.
  function showCourseSize(res) {
    var share = res && res.documentLimit ? res.documentBytes / res.documentLimit : 0;
    if (share < 0.8) { setNotice('size', ''); return; }
    setNotice('size', 'warning', uiText('builder.courseNearlyFull', { percent: academyUi ? academyUi.number(Math.min(share, 1), { style: 'percent' }) : Math.round(share * 100) + '%' }));
  }

  // What a refused save says to the author, in the editor's own words. Returns false when there is no place for it.
  function showSaveProblem(err, sentCourse) {
    if (!academyUi || !document.getElementById('el-save-notices')) return false;
    var data = err.data || {};
    if (err.status === 409) return setNotice('save', 'warning', uiText('builder.saveConflictStuck'), [uiText('Retry save'), retryStructureSave]);
    if (err.status === 413) return setNotice('save', 'error', uiText('builder.courseTooLarge'));
    if (data.error_code !== 'size_limit') {
      return setNotice('save', 'error', err.status ? err.message : uiText('builder.saveOffline'), [uiText('Retry save'), retryStructureSave]);
    }
    var place = null;
    try { place = locateField(JSON.parse(sentCourse), data.field || []); } catch (_) { /* the notice still says what to do */ }
    var count = academyUi.number(data.length || 0);
    var max = academyUi.number(data.limit || 0);
    var text = data.kind === 'drawing' ? uiText('builder.drawingTooLongToSave', { count: count, max: max })
      : data.kind === 'items' ? uiText('builder.tooManyToSave', { count: count, max: max })
        : uiText('builder.textTooLongToSave', { count: count, max: max });
    setNotice('save', 'error', text, place ? [uiText('builder.showField'), function () { focusField(place, text); }] : null);
    var key = JSON.stringify(data.field || []);
    if (place && namedProblem !== key) {
      namedProblem = key;
      focusField(place, text);
    }
    return true;
  }

  function retryStructureSave() {
    conflictRetry = false;
    clearTimeout(state.saveTimer);
    setSaveStatus(uiText('Saving…'), false, false);
    if (!canResumeSave()) writing = writing.then(function () { return acquireLease(false); });
    queueStructureSave();
  }

  /* The place of a value in the course that was sent: its station, step and block, and the value itself. */
  function locateField(course, path) {
    var place = { area: path[0] === 'startPage' ? (['takeaway', 'feedback'].includes(path[1]) ? path[1] : 'startPage') : 'course', value: null, lang: '' };
    var node = course;
    path.forEach(function (key, index) {
      if (node === null || node === undefined) return;
      node = node[key];
      var parent = path[index - 1];
      if (parent === 'modules' && node) place.moduleId = node.id;
      if (parent === 'steps' && node) place.stepId = node.id;
      if (parent === 'blocks' && node) place.blockId = node.id;
    });
    place.value = typeof node === 'string' ? node : null;
    var last = path[path.length - 1];
    if (courseLanguages.includes(last)) place.lang = last;
    if (place.area === 'course' && !place.moduleId && path[0] !== 'title') return null;
    return place;
  }

  function selectFieldPlace(place) {
    if (place.lang && place.lang !== state.editLang) {
      state.editLang = place.lang;
      refreshEditLanguages();
    }
    if (place.area === 'feedback') { state.selectedTarget = { type: 'feedback' }; state.inspectorTab = 'block'; }
    else if (place.area === 'takeaway') state.selectedTarget = { type: 'endCards' };
    else if (place.area === 'startPage') state.selectedTarget = { type: 'startPage' };
    else if (place.moduleId) {
      var mod = state.exp.modules.find(function (m) { return m.id === place.moduleId; });
      var step = mod && ((mod.steps || []).find(function (s) { return s.id === place.stepId; }) || mod.steps[0]);
      if (step) {
        state.selectedTarget = { type: 'step', moduleId: mod.id, stepId: step.id };
        state.selectedBlockId = place.blockId && step.blocks.some(function (b) { return b.id === place.blockId; }) ? place.blockId : '';
        state.inspectorTab = state.selectedBlockId ? 'block' : 'step';
        if (state.selectedBlockId) state.openInspectorDetails.more = true;
      }
    }
  }

  /* Opens the place of a field the server refused, says there what is wrong and puts the keyboard in it. */
  function focusField(place, text) {
    selectFieldPlace(place);
    if (state.mode !== 'edit') setMode('edit');
    else renderAll();
    var fields = Array.from(document.querySelectorAll('#el-mode-edit input, #el-mode-edit textarea, #el-mode-edit [contenteditable], #el-exp-title'));
    var same = function (shown) { return String(shown || '').replace(/\r\n?/g, '\n') === String(place.value || '').replace(/\r\n?/g, '\n'); };
    // The text that was too long is still in its field; an empty one cannot be told apart.
    var target = place.value && fields.find(function (node) { return same(node.isContentEditable ? node.innerText : node.value); });
    if (!target && place.blockId) target = canvasCardEl.querySelector('[data-wrap-block-id="' + CSS.escape(place.blockId) + '"]');
    if (!target) return;
    if (target.closest('details')) target.closest('details').open = true;
    document.getElementById('el-field-problem')?.remove();
    if (target.matches('input, textarea, [contenteditable]')) {
      var problem = document.createElement('p');
      problem.className = 'ac-notice ac-notice-inline';
      problem.dataset.tone = 'error';
      problem.id = 'el-field-problem';
      problem.textContent = text;
      target.after(problem);
      target.setAttribute('aria-invalid', 'true');
      target.setAttribute('aria-describedby', problem.id);
      target.dataset.saveProblem = '';
    } else target.tabIndex = -1;
    selectPane(target.closest('#el-inspector') ? 'inspector' : 'canvas');
    target.scrollIntoView({ block: 'center', behavior: ux.prefersReducedMotion() ? 'auto' : 'smooth' });
    target.focus({ preventScroll: true });
  }

  /* Says in the banner who has the editing turn and when they were last active. Returns their name. */
  var editsElsewhere = false;
  // Who the banner names: [name, same account], or 'free' when nobody has the turn. The banner is a live region,
  // so following the course rewrites it only when this changes.
  var whoShown = '';
  // Nobody has the editing turn: the banner's button takes it without taking it from anyone.
  var turnFree = false;
  function showWhoEdits(res) {
    editsElsewhere = !!res.same_account;
    turnFree = false;
    var edName = (res.editor && res.editor.name) || uiText('A collaborator');
    whoShown = JSON.stringify([edName, editsElsewhere]);
    if (academyUi) {
      leaseBanner.dataset.tone = 'warning';
      if (!resolveConflict) document.getElementById('el-takeover-btn').textContent = uiText('Take Over Editing');
    }
    var agoSec = (res.editor && res.editor.updated_at) ? Math.max(1, Math.round(Date.now() / 1000 - res.editor.updated_at)) : 0;
    var agoTxt = '';
    if (agoSec) {
      var relativeTime = window.Xped && window.Xped.i18n ? window.Xped.i18n.relative(res.editor.updated_at) :
        ((agoSec < 60 ? agoSec + 's' : Math.round(agoSec / 60) + 'm') + ' ago');
      agoTxt = uiText(' (active {time})', {time: relativeTime});
    }
    if (res.same_account && academyUi) {
      // The same account also has it open on another device, or in a tab it left there.
      leaseMsg.textContent = agoSec ? uiText('builder.leaseElsewhere', { time: relativeTime }) : uiText('builder.leaseElsewhereNow');
    } else if (res.same_account) {
      leaseMsg.textContent = uiText('You already have this expedition open in another browser tab or window{activity}. Taking over stops saves from that tab. Save pending edits there first.', {activity: agoTxt});
    } else if (academyUi) {
      // The course stays open to read here; changing it waits for the editing turn.
      leaseMsg.textContent = uiText('builder.leaseOther', {name: edName, activity: agoTxt});
    } else {
      leaseMsg.textContent = uiText('{name} is currently editing this expedition{activity}. Preview is available. Taking over stops their unsaved changes from being saved.', {name: edName, activity: agoTxt});
    }
    return edName;
  }

  // Only one change request at a time. A new turn, a different mode or a hidden page
  // retires the request as well as its timer, even when the response is already on its way.
  var turnWatch = null;
  var grantExpires = 0;
  function courseUrl() { return '/api/elearning/expeditions/' + encodeURIComponent(expeditionId); }
  function followMode() {
    if (!academyUi || !state.exp || leavingAccount || mergingSaved || resolveConflict) return '';
    if (state.leaseToken) return 'hold';
    return readOnlyView() && state.mode === 'edit' ? 'read' : '';
  }
  function canFollowContent() {
    // Keep tracking the turn when a local draft exists, but never replace that draft.
    return savedVersion === saveVersion && !hasPendingTranslations();
  }
  function stopWatching() {
    if (!turnWatch) return;
    clearTimeout(turnWatch.timer);
    turnWatch.controller?.abort();
    turnWatch = null;
  }
  function watchTurn() {
    var mode = followMode();
    if (turnWatch && turnWatch.mode === mode) return;
    stopWatching();
    if (!mode || document.visibilityState !== 'visible') return;
    var watch = { mode: mode, controller: null, cursor: '', retry: 1000 };
    turnWatch = watch;
    var current = function () {
      return watch === turnWatch && document.visibilityState === 'visible' && mode === followMode();
    };
    async function check() {
      var delay = 1000;
      var timeout;
      try {
        if (!current()) return;
        var token = state.leaseToken;
        var headers = { 'X-Xped-Follow': mode };
        if (mode === 'read' && canFollowContent()) headers['X-Xped-Revision'] = String(state.exp.revision);
        if (watch.cursor) headers['X-Xped-Cursor'] = watch.cursor;
        watch.controller = new AbortController();
        timeout = setTimeout(function () { watch.controller.abort(); }, 12000);
        var now = await api(courseUrl() + '/revision', { headers: headers, signal: watch.controller.signal });
        if (!current() || token !== state.leaseToken) return;
        watch.retry = 1000;
        if (!now.unchanged) setNotice('access', '');
        // An older server still returns just the revision and the current editor.
        delay = now.cursor ? Math.max(100, Number(now.checkAfterMs) || 500) : mode === 'read' ? 20000 : 10000;
        if (!now.unchanged && mode === 'read') {
          if (!leaseBanner.hidden) followWho(now.editor, now.same_account, now.held_here);
          // A single failed read need not wait for a tab switch. Retry once
          // after the server confirms our turn. retryStructureSave clears conflictRetry.
          if (interruptedGrant && now.held_here && conflictRetry) retryStructureSave();
          if (now.revision > state.exp.revision && canFollowContent()) {
            var latest = now.expedition || (await api(courseUrl(), { signal: watch.controller.signal })).expedition;
            if (current() && canFollowContent() && latest.revision > state.exp.revision) followCourse(latest);
          }
          // With no local draft, the follow response already contains everything
          // needed to resume this exact turn. Never request another turn here.
          if (current() && interruptedGrant && now.held_here && now.editor.expires_at === grantExpires &&
              canFollowContent() && now.revision === state.exp.revision) {
            startEditing(interruptedGrant);
            if (syncEditState() && drawn) renderAll();
            tellTurnTaken();
          }
        } else if (!now.unchanged && (!now.editor || now.held_here === false || now.editor.expires_at !== grantExpires)) {
          // A confirmed hand-off needs no second lease request. Finish any save in flight first.
          writing = writing.then(function () {
            if (!current() || token !== state.leaseToken) return;
            if (!now.editor || now.held_here !== false) return acquireLease(false);
            lostTurn(now);
            if (syncEditState() && drawn && state.mode === 'edit') renderAll();
          });
          await writing;
        }
        watch.cursor = now.cursor || '';
      } catch (error) {
        if (current() && (error.status === 403 || error.status === 404)) {
          interruptedGrant = '';
          if (!document.getElementById('el-notice-access')) {
            setNotice('access', 'warning', error.status === 403 ? uiText('builder.followDenied') : uiText('This expedition is no longer available.'));
          }
        }
        watch.cursor = '';
        delay = error.status === 429 ? 60000 : watch.retry;
        watch.retry = Math.min(20000, watch.retry * 2);
      } finally {
        clearTimeout(timeout);
        if (watch === turnWatch) watch.timer = setTimeout(check, delay);
      }
    }
    // Give the author time to read a failed takeover before refreshing the banner.
    watch.timer = setTimeout(check, whoShown === 'error' ? 4000 : 0);
  }
  function followCourse(latest) {
    acceptedCourse = clone(latest);
    state.exp = latest;
    if (state.selectedTarget.type === 'step' && !currentModuleAndStep().step) {
      state.selectedTarget = { type: 'startPage' };
      state.selectedBlockId = '';
    } else if (state.selectedBlockId && !currentBlock()) state.selectedBlockId = '';
    state.undoStack = [];
    state.redoStack = [];
    // A reader who moves through the outline with the keyboard keeps their place in it.
    var active = document.activeElement;
    var row = active && outlineModulesEl.contains(active) && active.closest('[data-step-id], [data-toggle-mod], .el-module-title-btn');
    var place = !row ? '' : row.dataset.stepId ? '.el-step-row[data-step-id="' + CSS.escape(row.dataset.stepId) + '"]'
      : row.dataset.toggleMod ? '[data-toggle-mod="' + CSS.escape(row.dataset.toggleMod) + '"]'
        : '[data-mod-id="' + CSS.escape(row.closest('[data-mod-id]').dataset.modId) + '"] .el-module-title-btn';
    updateEditorHeading();
    refreshEditLanguages();
    renderAll();
    if (place && !outlineModulesEl.contains(document.activeElement)) restoreOutlineFocus(place);
  }

  /* Follows who has the editing turn. The banner changes only when someone else takes it or nobody has it any more;
     the time since they were last active is not followed, so the live region stays quiet between changes. */
  // After an error in the banner, the next answer says again who edits; the turn this tab was just given (and could not
  // finish taking) is not named as someone else's.
  function followWho(editor, sameAccount, heldHere) {
    if (whoShown === 'error' && editor && (heldHere ?? editor.expires_at === grantExpires)) return;
    interruptedGrant = '';
    if (!editor) {
      if (whoShown === 'free') return;
      whoShown = 'free';
      // Nobody edits now. The turn is not taken by itself: two readers would take it at once.
      turnFree = true;
      leaseBanner.dataset.tone = 'info';
      leaseMsg.textContent = uiText('builder.leaseFree');
      document.getElementById('el-takeover-btn').textContent = uiText('builder.takeTurn');
      setSaveStatus(uiText('builder.leaseFreeShort'), false, false);
      syncEditorNotices();
      return;
    }
    var name = editor.name || uiText('A collaborator');
    var same = sameAccount ?? (whoShown.charAt(0) === '[' && JSON.parse(whoShown)[0] === name && editsElsewhere);
    if (JSON.stringify([name, same]) === whoShown) return;
    showWhoEdits({ same_account: same, editor: editor });
    setSaveStatus(same ? uiText('builder.openElsewhere') : uiText('{name} editing', { name: name }), false, false);
    saveStateEl.className = 'el-save-chip is-warn';
    syncEditorNotices();
  }

  /* After the turn came back while reading: the reader hears that the course can be changed again, and a keyboard that
     was on the banner's button, which is gone now, continues at the workspace. */
  function tellTurnTaken() {
    announceOutline(uiText('builder.canEditNow'));
    var active = document.activeElement;
    var lost = !active || active === document.body || !active.isConnected || !active.getClientRects().length || leaseBanner.contains(active);
    if (!lost || document.querySelector('dialog[open]')) return;
    var place = state.mode === 'edit' ? workspace : document.querySelector('.el-mode-tab.is-active');
    if (place) place.focus({ preventScroll: true });
  }

  // What the server writes in a course: when a saved version is merged in, these always come from it (Academy).
  var SERVER_FIELDS = ['revision', 'updated_at', 'created_at', 'editor', 'role', 'share', 'members', 'owner_uid', 'owner_email',
    'folder_id', 'grantTargetLanguage', 'deleted', 'trashedAt', 'copying'];

  function renewTurn() {
    var token = state.leaseToken;
    writing = writing.then(function () {
      // A renewal queued before a hand-off must not claim a turn the colleague has since released.
      if (token && token === state.leaseToken && !leavingAccount) return acquireLease(false);
    });
  }

  function lostTurn(res) {
    interruptedGrant = '';
    clearInterval(state.leaseTimer);
    clearTimeout(state.saveTimer);
    state.leaseToken = '';
    var edName = showWhoEdits(res);
    leaseBanner.hidden = false;
    syncEditorNotices();
    // Edits that were not saved yet can still be kept as a file.
    document.getElementById('el-conflict-download').hidden = savedVersion === saveVersion;
    setSaveStatus(res.same_account ? (academyUi ? uiText('builder.openElsewhere') : uiText('Open in another tab')) : uiText('{name} editing', {name: edName}), false, false);
    saveStateEl.className = 'el-save-chip is-warn';
  }

  function startEditing(token) {
    interruptedGrant = '';
    state.leaseToken = token;
    renewBeforeSave = false;
    turnFree = false;
    whoShown = '';
    leaseBanner.hidden = true;
    syncEditorNotices();
    document.getElementById('el-conflict-download').hidden = true;
    if (savedVersion === saveVersion) setSaveStatus(uiText('Saved'), true, false);
    clearInterval(state.leaseTimer);
    leaseRenewedAt = Date.now();
    state.leaseTimer = setInterval(renewTurn, 40000);
  }

  async function acquireLease(takeover, openSaved) {
    if (!canEditStructure() || !expeditionId) return;
    var wasReading = readOnlyShown;
    if (wasReading) stopWatching();
    try {
      var res = await api('/api/elearning/expeditions/' + encodeURIComponent(expeditionId) + '/lease', {
        method: 'POST',
        body: JSON.stringify({ action: 'acquire', takeover: !!takeover }),
      });
      if (res.granted) {
        interruptedGrant = '';
        grantExpires = res.expires_at;
        if (openSaved || (res.revision && res.revision !== state.exp.revision && !hasPendingTranslations())) {
          state.leaseToken = '';
          // The workspace waits while the saved version is merged in; acquireLease opens it again however this ends.
          mergingSaved = true;
          syncEditState();
          // The table of balance items waits while the saved version is merged in.
          if (itemsDialog) itemsDialog.refresh();
          var refreshed = await api('/api/elearning/expeditions/' + encodeURIComponent(expeditionId));
          var latest = refreshed.expedition;
          var merged = openSaved || savedVersion === saveVersion ? { expedition: latest, conflicts: [] }
            : Model.mergeCourseEdits(acceptedCourse, state.exp, latest, academyUi ? { serverFields: SERVER_FIELDS } : undefined);
          if (merged.conflicts.length) {
            state.leaseToken = '';
            clearInterval(state.leaseTimer);
            leaseBanner.hidden = false;
            syncEditorNotices();
            // The other side may be another tab or a colleague.
            leaseMsg.textContent = academyUi ? uiText('builder.conflictWithOther')
              : uiText('Both tabs changed the same part of this expedition. Download your draft before opening the saved version.');
            resolveConflict = true;
            conflictRetry = mergedOnRetry = false;
            document.getElementById('el-conflict-download').hidden = false;
            document.getElementById('el-takeover-btn').textContent = uiText('Open saved version');
            setSaveStatus(uiText('Conflicting edits'), false, false);
            return;
          }
          if (openSaved) {
            savedVersion = saveVersion;
            resolveConflict = false;
            conflictRetry = mergedOnRetry = false;
            document.getElementById('el-conflict-download').hidden = true;
            document.getElementById('el-takeover-btn').textContent = uiText('Take Over Editing');
          }
          acceptedCourse = clone(latest);
          if (conflictRetry && savedVersion !== saveVersion) mergedOnRetry = true;
          state.exp = merged.expedition;
          state.leaseToken = res.lease_token;
          mergingSaved = false;
          if (state.selectedTarget.type === 'step' && !currentModuleAndStep().step) {
            state.selectedTarget = {type: 'startPage'};
            state.selectedBlockId = '';
          }
          state.undoStack = [];
          state.redoStack = [];
          updateUndoButtons();
          renderAll();
        }
        startEditing(res.lease_token);
      } else {
        lostTurn(res);
      }
    } catch (err) {
      if (!state.leaseToken) {
        // The banner says what went wrong; the next check of who edits writes it again.
        if (mergingSaved && !resolveConflict) interruptedGrant = res.lease_token;
        document.getElementById('el-conflict-download').hidden = savedVersion === saveVersion;
        whoShown = 'error';
        leaseMsg.textContent = err.message;
        leaseBanner.hidden = false;
        syncEditorNotices();
        setSaveStatus(uiText('Save paused'), false, true);
      }
    } finally {
      // Never left waiting: without the turn the Academy shows the course to read, with it the means to change it.
      mergingSaved = false;
      turnKnown = true;
      if (syncEditState() && drawn && state.mode === 'edit') renderAll();
      if (wasReading && !readOnlyShown && state.leaseToken) tellTurnTaken();
    }
  }

  /* ---- Lists of choices in the settings: one row per choice, with its own move and remove ---- */
  function listRow(index, total, onMove, onRemove, name) {
    var row = document.createElement('span');
    row.className = 'el-list-tools';
    [['chevronUp', uiText('builder.moveEntryUp', { name: name }), index === 0, function () { onMove(-1); }],
      ['chevronDown', uiText('builder.moveEntryDown', { name: name }), index === total - 1, function () { onMove(1); }],
      ['trash', uiText('builder.removeEntry', { name: name }), !onRemove, onRemove]].forEach(function (tool) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'el-list-tool' + (tool[0] === 'trash' ? ' is-danger' : '');
      btn.title = tool[1];
      btn.setAttribute('aria-label', tool[1]);
      btn.disabled = !!tool[2];
      btn.appendChild(Icons.icon(tool[0], 15));
      btn.addEventListener('click', tool[3] || function () {});
      row.appendChild(btn);
    });
    return row;
  }
  function moveEntry(list, entry, delta) {
    var at = list.indexOf(entry);
    list.splice(at, 1);
    list.splice(at + delta, 0, entry);
  }
  // Two entries of a list change places.
  function swapEntries(list, a, b) {
    var kept = list[a];
    list[a] = list[b];
    list[b] = kept;
  }
  /* Removes an entry of a block's list (data[key]). The undo in the toast puts it back at its place,
     in the block as it is by then, unless it is already there. */
  function removeWithUndo(blockId, data, key, entry, index, labels) {
    var removed = clone(entry);
    mutate(function () { data[key].splice(index, 1); }, { label: labels.remove });
    showToast(labels.removed, function () {
      var entries = findLiveBlock(blockId)?.data[key];
      if (entries && !entries.some(function (other) { return other.id === removed.id; })) {
        mutate(function () { entries.splice(Math.min(index, entries.length), 0, removed); }, { label: labels.restore });
      }
    });
  }
  // A switch for the group's answers after answering. Turning it on also lets the course collect and show them.
  function peerToggle(blk, label, undoLabel) {
    // During a presentation the beamer shows the group's answers; this is for people on their own.
    if (!courseHas('zelf')) return document.createDocumentFragment();
    return fieldCheck(label, blk.settings.showPeerResults, function (v) {
      mutate(function () { blk.settings.showPeerResults = v; }, { label: undoLabel });
      if (v && state.role === 'owner' && !(state.exp.share && state.exp.share.collectResponses && state.exp.share.showPeerResults)) {
        updateBuilderShareFlags({ collectResponses: true, showPeerResults: true }, uiText('Group results enabled for this expedition.'));
      }
    });
  }
  function addButton(label, disabled, onClick) {
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'el-btn el-btn-sm';
    btn.textContent = label;
    btn.disabled = !!disabled;
    btn.addEventListener('click', onClick);
    inspectorBodyEl.appendChild(btn);
    return btn;
  }
  /* The settings tab without a chosen block: what to do instead of an empty panel. */
  function chooseBlockState(step) {
    var empty = document.createElement('div');
    empty.className = 'ac-empty el-choose-block';
    var none = !(step.blocks || []).length;
    var title = document.createElement('p');
    title.className = 'ac-empty-title';
    title.textContent = none ? uiText('builder.noBlocksTitle') : uiText('builder.chooseBlockTitle');
    empty.appendChild(title);
    // Reading only, a block is chosen to see its settings; an empty step has nothing more to say.
    if (!none || canChange()) {
      var text = document.createElement('p');
      text.className = 'ac-empty-text';
      text.textContent = none ? uiText('builder.noBlocksText') : canChange() ? uiText('builder.chooseBlockText') : uiText('builder.chooseBlockToRead');
      empty.appendChild(text);
    }
    if (none && canChange()) {
      var actions = document.createElement('div');
      actions.className = 'ac-empty-actions';
      var add = document.createElement('button');
      add.type = 'button';
      add.className = 'btn small';
      add.textContent = uiText('Add block');
      add.addEventListener('click', function () {
        state.insertBlockAt = -1;
        openBlockPicker();
      });
      actions.appendChild(add);
      empty.appendChild(actions);
    }
    return empty;
  }

  function inspectorCard(title, tools) {
    var card = document.createElement('div');
    card.className = 'el-insp-card';
    var head = document.createElement('div');
    head.className = 'el-insp-card-head';
    var name = document.createElement('span');
    name.textContent = title;
    head.append(name);
    if (tools) head.append(tools);
    card.appendChild(head);
    inspectorBodyEl.appendChild(card);
    return card;
  }
  /* Texts of entries in a list (choices, background questions, balance factors, points on a picture, sources)
     are typed on the slide. The settings show them only so the author sees which entry the settings below
     belong to; they follow the field the slide reports while the author types. */
  function optionContext(label, lang, className, field) {
    var node = document.createElement('p');
    node.className = 'el-option-context' + (className ? ' ' + className : '');
    if (field) node.dataset.sync = field;
    showOptionText(node, label, lang);
    return node;
  }
  function showOptionText(node, label, lang) {
    var own = String((label && label[lang]) || '');
    var text = own;
    if (!own.trim()) {
      // A choice without text in this language: the text it shows until it is translated, or that it is empty.
      var defLang = state.exp.defaultLanguage || 'nl';
      var source = String(Model.getLocalized(label, defLang, defLang) || '').trim();
      // Reading only, an empty entry is only said to be empty: typing on the slide waits for the editing turn.
      text = source ? uiText('builder.optionNotTranslated', { text: source }) : canChange() ? uiText('builder.optionOnSlide') : uiText('builder.optionEmpty');
    }
    node.classList.toggle('xped-caption', !own.trim());
    // The same text node stays: replacing it would cut the browser's undo of what is being typed into single letters.
    if (node.firstChild) node.firstChild.data = text;
    else node.append(document.createTextNode(text));
  }
  /* An entry added in the settings gets its text on the slide: the keyboard goes there, on a phone to the slide pane. */
  function focusOnSlide(blockId, selector) {
    var block = canvasCardEl.querySelector('[data-block-id="' + CSS.escape(blockId) + '"]');
    var entry = block && block.querySelector(selector);
    var field = entry && (entry.isContentEditable ? entry : entry.querySelector('[contenteditable]'));
    if (!field) return;
    selectPane('canvas');
    field.focus({ preventScroll: true });
    field.scrollIntoView({ block: 'nearest' });
  }
  function focusChoiceOnSlide(blockId, optionId) {
    focusOnSlide(blockId, '[data-option="' + CSS.escape(optionId) + '"]');
  }
  // A text the slide reports as `field` (see Blocks.INLINE_EDIT), for example `citation:<id>`.
  function focusTextOnSlide(blockId, field) {
    focusOnSlide(blockId, '[data-slide-text="' + CSS.escape(field) + '"]');
  }
  // An entry of a registry by its name, never one that every object inherits (a type named "constructor").
  function registryEntry(registry, name) {
    return Object.prototype.hasOwnProperty.call(registry, name) ? registry[name] : null;
  }
  function localizedField(label, entry, key, lang, multi, limit) {
    return fieldText(label, (entry[key] && entry[key][lang]) || '', function (v) {
      mutate(function () { entry[key] = Model.setLocalized(entry[key], lang, v); }, { recordUndo: false });
    }, multi, '', limit || Model.textLimit('entry', key), key === 'alt' ? null : entry[key]);
  }

  // Below a pasted drawing: what the server leaves out, and whether its letters can be read.
  function rememberDrawingSource(data, item) {
    if (!item.id) return;
    data.libraryId = item.id;
    // This is the revision used on the slide, not whichever revision is in the library later.
    if (Number.isFinite(item.updatedAt)) data.libraryUpdatedAt = item.updatedAt;
    else delete data.libraryUpdatedAt;
  }

  /* The shared library of drawings: choose one for this block, change its colours and texts, or keep it.
     In another language than the course's own, the block gets a drawing for that language, for example one with German
     words; without one it shows the course's drawing, or the version that comes with the Academy. */
  function drawingTools(d, lang, defLang, blockId, canvas) {
    var Studio = window.XpedDrawingStudio;
    if (!academyUi || !Studio) return;
    var forLanguage = lang !== defLang && !!d.svgMarkup;
    var row = document.createElement('div');
    row.className = 'el-drawing-tools';
    function tool(text, primary, onClick) {
      var node = document.createElement('button');
      node.type = 'button';
      node.className = 'el-btn el-btn-sm' + (primary ? ' el-btn-primary' : '');
      node.textContent = text;
      node.addEventListener('click', onClick);
      row.appendChild(node);
      return node;
    }
    // A colleague's save can replace the course while a dialog is open: change the block as it is now.
    function liveData() {
      var block = findLiveBlock(blockId);
      if (!block) showToast(uiText('drawing.blockGone'), 'error');
      return block && block.data;
    }
    function version(drawing) {
      var made = { svgMarkup: drawing.svgMarkup || '', svgMarkupMobile: drawing.svgMarkupMobile || '' };
      rememberDrawingSource(made, drawing);
      return made;
    }
    // `replace`: another drawing, whose versions in other languages replace those of the one before.
    function place(drawing, replace) {
      var d = liveData();
      return !!d && mutate(function () {
        d.preset = 'custom-svg';
        if (forLanguage) {
          d.drawingOverrides = Object.assign({}, d.drawingOverrides);
          d.drawingOverrides[lang] = version(drawing);
        } else {
          d.svgMarkup = drawing.svgMarkup || '';
          d.svgMarkupMobile = drawing.svgMarkupMobile || '';
          if (drawing.motion) d.motion = clone(drawing.motion);
          else if (replace) delete d.motion;
          rememberDrawingSource(d, drawing);
          var own = Object.assign({}, d.drawingOverrides);
          delete own[lang];
          if (replace) {
            own = {};
            // The linked versions in the course's other languages come along. One that comes with the Academy needs no
            // copy: the step shows it by itself.
            Object.keys(drawing.versions || {}).forEach(function (other) {
              var linked = drawing.versions[other];
              if ((state.exp.enabledLanguages || []).indexOf(other) === -1 || other === lang) return;
              if (!(drawing.builtInCode && linked.builtInCode)) own[other] = version(linked);
              if (linked.alt && !String((d.alt || {})[other] || '').trim()) d.alt = Model.setLocalized(d.alt || Model.loc('', '', ''), other, linked.alt);
            });
          }
          if (Object.keys(own).length) d.drawingOverrides = own;
          else delete d.drawingOverrides;
        }
        var described = forLanguage ? String((d.alt || {})[lang] || '').trim() : Model.getLocalized(d.alt, lang, defLang);
        if (drawing.alt && !described || drawing.altEdited) d.alt = Model.setLocalized(d.alt || Model.loc('', '', ''), lang, drawing.alt);
      }, { label: uiText('drawing.pick'), saveDrawing: true });
    }
    var shown = Model.drawingFor(d, lang);
    var own = forLanguage && d.drawingOverrides && d.drawingOverrides[lang];
    function chooseDrawing() {
      return Studio.pick({ language: lang, linkedTo: forLanguage ? d.libraryId : '', withVersions: !forLanguage })
        .then(async function (drawing) {
          if (!drawing || !await checkDrawings([findLiveBlock(blockId)].filter(Boolean))) return false;
          return place(drawing, true);
        });
    }
    var hasArt = d.preset === 'custom-svg' && !!d.svgMarkup;
    function openStudio(start) {
      var alt = Model.getLocalized(d.alt, lang, defLang);
      var kept = hasArt && (own || !forLanguage) ? (own || d).libraryId : '';
      var lastPlacement;
      Studio.openEditor({ mode: 'block', heading: uiText(hasArt ? 'drawing.adjust' : 'drawing.newArtwork'), language: lang, start: start,
        textIndex: canvas && canvas.textIndex, subject: d.agentBrief, onPick: !hasArt && chooseDrawing,
        autosave: hasArt, originalId: kept, originalUpdatedAt: kept ? (own || d).libraryUpdatedAt : undefined,
        drawing: { svgMarkup: shown.svgMarkup, svgMarkupMobile: shown.svgMarkupMobile, motion: d.motion, alt: alt },
        onOriginalUpdated: async function (stamp) {
          var data = liveData();
          var current = forLanguage ? data?.drawingOverrides?.[lang] : data;
          if (!canChange() || current?.libraryId !== kept) return false;
          // Publishing is not a new artwork edit. Keep the next revision check
          // with this slide, without pushing an extra, invisible undo entry.
          current.libraryUpdatedAt = stamp;
          scheduleSave();
          clearTimeout(state.saveTimer);
          await queueStructureSave();
          return savedVersion === saveVersion;
        },
        onSave: async function (fields, originalUpdatedAt) {
          var destination = !hasArt && (fields.title || fields.folder)
            ? { title: fields.title, folder: fields.folder, language: defLang } : undefined;
          var snapshot = JSON.stringify([fields.svgMarkup, fields.svgMarkupMobile, fields.alt, fields.motion]);
          var slideError = { code: 'drawing_slide_failed' };
          var libraryError = { code: 'drawing_copy_failed' };
          // A retry only writes the failed destination. In particular it must not make
          // a second undo entry or advance the course revision to retry its library copy.
          if (lastPlacement && lastPlacement.snapshot === snapshot && lastPlacement.version === saveVersion) {
            if (savedVersion !== saveVersion) await queueStructureSave();
            if (savedVersion !== saveVersion || !findLiveBlock(blockId)) throw slideError;
            if (!await checkDrawings([findLiveBlock(blockId)], destination || (kept ? { language: lang } : undefined))) throw libraryError;
            return true;
          }
          if (!place({ id: kept, updatedAt: originalUpdatedAt, svgMarkup: fields.svgMarkup, svgMarkupMobile: fields.svgMarkupMobile,
            motion: fields.motion, alt: fields.alt, altEdited: hasArt || fields.alt !== alt })) throw slideError;
          lastPlacement = { snapshot: snapshot, version: saveVersion };
          var receipt = await writing;
          if (savedVersion !== lastPlacement.version || !findLiveBlock(blockId)) throw slideError;
          if (receipt?.state === 'full') throw { code: 'drawing_copy_full' };
          if (receipt?.state === 'failed' || ((!receipt || destination) && !await checkDrawings([findLiveBlock(blockId)], destination))) throw libraryError;
          return true;
        } });
    }
    if (canvas) return openStudio(hasArt ? 'edit' : 'ai');
    tool(uiText('drawing.pick'), true, chooseDrawing);
    if (hasArt) tool(uiText('drawing.adjust'), false, function () { openStudio('edit'); });
    else tool(uiText('drawing.flow.create'), false, function () { openStudio('ai'); });
    if (hasArt) tool(uiText('drawing.keep'), false, function () {
      Studio.keep({ svgMarkup: shown.svgMarkup, svgMarkupMobile: shown.svgMarkupMobile, motion: d.motion, alt: Model.getLocalized(d.alt, lang, defLang) },
        expeditionId ? Object.assign({ course: expeditionId, block: blockId }, own ? { language: lang } : {}) : null,
        own ? lang : defLang).then(function (saved) {
        if (!saved) return;
        var live = liveData();
        if (live && mutate(function () {
          if (own && live.drawingOverrides && live.drawingOverrides[lang]) rememberDrawingSource(live.drawingOverrides[lang], saved);
          else if (!forLanguage) rememberDrawingSource(live, saved);
        }, { label: uiText('drawing.keep') })) showToast(uiText('drawing.kept'));
      }).catch(function () { showToast(uiText('drawing.keepFailed'), 'error'); });
    });
    if (forLanguage && !own && shown === d) {
      tool(makeDrawingVersion(lang), false, function () {
        makeLanguageVersion(d, shown, lang, function (made) {
          place({ id: made.libraryId, updatedAt: made.libraryUpdatedAt, svgMarkup: made.svgMarkup, svgMarkupMobile: made.svgMarkupMobile, alt: made.alt });
        });
      });
    }
    if (own) {
      tool(uiText('drawing.useSource'), false, async function () {
        if (!await checkDrawings([findLiveBlock(blockId)].filter(Boolean))) return;
        var live = liveData();
        if (live) mutate(function () {
          if (live.drawingOverrides) delete live.drawingOverrides[lang];
          if (live.drawingOverrides && !Object.keys(live.drawingOverrides).length) delete live.drawingOverrides;
        }, { label: uiText('drawing.useSource') });
      });
    }
    inspectorBodyEl.appendChild(row);
    if (forLanguage) {
      // Which drawing learners in this language see.
      var note = document.createElement('p');
      note.className = 'xped-caption el-drawing-language';
      note.textContent = own ? uiText('drawing.ownForLanguage') : shown !== d ? uiText('drawing.builtInForLanguage')
        : Model.drawingHasWords(d.svgMarkup) ? needsDrawingVersion(lang) : uiText('drawing.sameForLanguage');
      inspectorBodyEl.appendChild(note);
    }
  }

  /* The colours of the words and dishes of a scale, on the beamer, the phone and the cards alike. */
  function balanceColours(d, lang, defLang) {
    var Studio = window.XpedDrawingStudio;
    var Colors = window.XpedDrawingColors;
    if (!academyUi || !Studio || !Colors || !window.XpedBalance) return;
    var box = document.createElement('div');
    box.className = 'el-balance-colours';
    var head = document.createElement('div');
    head.className = 'el-insp-section-title';
    head.textContent = uiText('drawing.balanceColours');
    box.appendChild(head);
    var load = Model.getLocalized(d.loadLabel, lang, defLang) || uiText('drawing.loadDefault');
    var resource = Model.getLocalized(d.resourceLabel, lang, defLang) || uiText('drawing.resourceDefault');
    // The colours shown are the ones the scale uses: the colour of the side unless the author chose another.
    var Balance = window.XpedBalance;
    var shown = Balance.sideColours(d.colors);
    var parts = [
      ['loadText', uiText('drawing.wordOf', { label: load }), true],
      ['loadPan', uiText('drawing.dishOf', { label: load }), false],
      ['resourceText', uiText('drawing.wordOf', { label: resource }), true],
      ['resourcePan', uiText('drawing.dishOf', { label: resource }), false],
    ];
    parts.forEach(function (part) {
      var current = shown[part[0]];
      box.appendChild(Studio.swatchButton(part[1], current, function (picked) {
        mutate(function () {
          d.colors = Object.assign({}, d.colors);
          var stored = Balance.storedColour(part[0], picked);
          if (stored) d.colors[part[0]] = stored;
          else delete d.colors[part[0]];
          if (!Object.keys(d.colors).length) delete d.colors;
        }, { label: uiText('drawing.balanceColours') });
      }));
      // A word is a tag in its colour, with white or dark blue letters, whichever reads better.
      if (part[2] && Colors.contrast(current, Balance.inkOn(current)) < 4.5) {
        var warn = document.createElement('p');
        warn.className = 'xped-caption el-colour-warning';
        warn.textContent = uiText('drawing.lowContrastTag');
        box.appendChild(warn);
      }
    });
    // A colour that is the side's own needs no reset, also when an older version of the editor stored it.
    if (Object.keys(shown).some(function (part) { return shown[part] !== Balance.SIDE_COLOURS[part]; })) {
      var reset = document.createElement('button');
      reset.type = 'button';
      reset.className = 'el-btn el-btn-sm';
      reset.textContent = uiText('drawing.reset');
      reset.addEventListener('click', function () { mutate(function () { delete d.colors; }, { label: uiText('drawing.reset') }); });
      box.appendChild(reset);
    }
    inspectorBodyEl.appendChild(box);
  }

  function drawingNotes(host) {
    var list = document.createElement('ul');
    list.className = 'el-drawing-notes';
    list.setAttribute('role', 'status');
    host.appendChild(list);
    return list;
  }
  // A drawing longer than the server keeps is not put in the course, so saving goes on; the note says so.
  function drawingFits(markup) {
    return !academyUi || Blocks.drawingLength(markup) <= Model.LIMITS.drawing;
  }
  // shape: 'wide' or 'upright', with the width it is shown at and the letter size it needs (XpedDrawingColors.SHAPES).
  function showNotes(list, markup, shape) {
    var shownWidth = shape.width;
    var needed = shape.needed;
    list.textContent = '';
    if (!markup) return;
    var found = Blocks.inspectDrawing(markup, shownWidth);
    var notes = [];
    var length = Blocks.drawingLength(markup);
    if (!found.valid) notes.push(uiText('builder.svgInvalid'));
    if (length > Model.LIMITS.drawing) notes.push(uiText('builder.svgTooLong', { count: academyUi.number(length), max: academyUi.number(Model.LIMITS.drawing) }));
    if (found.valid && found.removed.length) notes.push(uiText('builder.svgRemoved', { parts: found.removed.join(', ') }));
    if (found.valid && found.letters !== null && found.letters < needed) {
      notes.push(shownWidth > 1000 ? uiText('builder.svgSmallBeamer', { size: found.letters, needed: needed }) : uiText('builder.svgSmallPhone', { size: found.letters, needed: needed }));
    }
    notes.forEach(function (note) {
      var line = document.createElement('li');
      line.textContent = note;
      list.appendChild(line);
    });
  }

  // Buttons in a row, of which one is on.
  function choiceRow(label, current, entries, onPick) {
    var field = document.createElement('div');
    field.className = 'el-field';
    var caption = document.createElement('span');
    caption.className = 'el-choice-label';
    caption.id = Model.uid('choice');
    caption.textContent = label;
    var row = document.createElement('div');
    row.className = 'el-choice-row';
    row.setAttribute('role', 'group');
    row.setAttribute('aria-labelledby', caption.id);
    entries.forEach(function (entry) {
      var button = document.createElement('button');
      button.type = 'button';
      button.className = 'el-choice';
      button.setAttribute('aria-pressed', String(current === entry[0]));
      if (entry[2]) button.appendChild(entry[2]);
      button.append(entry[1]);
      button.addEventListener('click', function () { onPick(entry[0]); });
      row.appendChild(button);
    });
    field.append(caption, row);
    return field;
  }

  // A picture is shown whole unless the author crops it, by moving it inside the frame.
  function buildCropSettings(d, lang) {
    var label = { label: uiText('change image crop') };
    inspectorBodyEl.appendChild(choiceRow(uiText('builder.imageShows'), d.crop ? 'crop' : 'whole', [
      ['whole', uiText('builder.imageWhole')], ['crop', uiText('builder.imageCrop')],
    ], function (value) {
      mutate(function () {
        d.crop = value === 'crop';
        if (d.crop && !d.cropRatio) d.cropRatio = '16:9';
      }, label);
    }));
    var source = d.crop && Model.resolveMediaUrl(d.media, d.mediaOverrides, lang, assetUrl);
    if (!source) return;
    inspectorBodyEl.appendChild(choiceRow(uiText('builder.cropShape'), d.cropRatio || '16:9', ['21:9', '16:9', '4:3', '1:1', '3:4'].map(function (ratio) {
      var sketch = document.createElement('span');
      sketch.className = 'el-ratio-sketch';
      sketch.dataset.ratio = ratio.replace(':', '-');
      return [ratio, ratio, sketch];
    }), function (ratio) { mutate(function () { d.cropRatio = ratio; }, label); }));

    var editor = document.createElement('div');
    editor.className = 'el-crop-editor';
    // Reading only, the frame shows the part of the picture that is shown, without moving it.
    var movable = canChange();
    editor.tabIndex = movable ? 0 : -1;
    editor.setAttribute('role', 'group');
    editor.setAttribute('aria-label', uiText('builder.cropHelp'));
    var image = document.createElement('img');
    image.alt = '';
    image.draggable = false;
    setMediaSource(image, source);
    var frame = Blocks.cropFrame(image, Object.assign({ cropRatio: '16:9' }, d));
    editor.appendChild(frame);
    var help = document.createElement('p');
    // How to move the picture is help for editing.
    help.className = 'xped-caption el-edit-help';
    help.textContent = uiText('builder.cropHelp');
    var zoomField = document.createElement('div');
    zoomField.className = 'el-field';
    var zoomLabel = document.createElement('label');
    var zoom = document.createElement('input');
    zoomLabel.htmlFor = zoom.id = Model.uid('zoom');
    zoom.type = 'range';
    zoom.min = '100';
    zoom.max = '300';
    zoom.step = '5';
    zoomField.append(zoomLabel, zoom);
    var fillZoom = Blocks.fillRange(zoom);
    function show() {
      zoom.value = String(d.cropZoom || 100);
      fillZoom();
      zoomLabel.textContent = uiText('builder.cropZoom', { percent: zoom.value });
      frame.update(Object.assign({ cropRatio: '16:9' }, d));
    }
    function change(values, undo) {
      mutate(function () {
        if (!d.cropRatio) d.cropRatio = '16:9';
        Object.assign(d, values);
      }, undo ? { label: label.label, rerender: false } : { recordUndo: false, rerender: false });
      show();
      refreshCanvasImage();
    }
    function refreshCanvasImage() {
      var block = currentBlock();
      var shown = block && canvasCardEl.querySelector('[data-block-id="' + CSS.escape(block.id) + '"] .xped-crop');
      if (shown) shown.update(d);
      else renderCanvas();
    }
    function clamp(value) { return Math.round(Math.min(100, Math.max(0, value))); }
    // How many percent one pixel is depends on how much of the picture lies outside the frame.
    function moveBy(x, y) {
      var scale = Math.max(frame.clientWidth / image.naturalWidth, frame.clientHeight / image.naturalHeight) * (d.cropZoom || 100) / 100;
      var spareX = image.naturalWidth * scale - frame.clientWidth;
      var spareY = image.naturalHeight * scale - frame.clientHeight;
      return { focalX: spareX > 1 ? clamp(start.x - x / spareX * 100) : start.x, focalY: spareY > 1 ? clamp(start.y - y / spareY * 100) : start.y };
    }
    var start;
    function begin(event) { start = { x: Number(d.focalX ?? 50), y: Number(d.focalY ?? 50), left: event.clientX, top: event.clientY }; }
    editor.addEventListener('pointerdown', function (event) {
      if (event.button || !image.naturalWidth || !movable) return;
      event.preventDefault();
      editor.focus();
      begin(event);
      pushUndo(label.label);
      editor.setPointerCapture(event.pointerId);
      editor.classList.add('is-moving');
    });
    editor.addEventListener('pointermove', function (event) {
      if (editor.classList.contains('is-moving')) change(moveBy(event.clientX - start.left, event.clientY - start.top));
    });
    ['pointerup', 'pointercancel'].forEach(function (name) {
      editor.addEventListener(name, function () { editor.classList.remove('is-moving'); });
    });
    editor.addEventListener('keydown', function (event) {
      var move = { ArrowLeft: [-2, 0], ArrowRight: [2, 0], ArrowUp: [0, -2], ArrowDown: [0, 2] }[event.key];
      if (!move || !movable) return;
      event.preventDefault();
      change({ focalX: clamp(Number(d.focalX ?? 50) + move[0]), focalY: clamp(Number(d.focalY ?? 50) + move[1]) }, !event.repeat);
    });
    editor.addEventListener('dblclick', function () { if (movable) change({ focalX: 50, focalY: 50, cropZoom: 100 }, true); });
    zoom.addEventListener('input', function () { change({ cropZoom: Number(zoom.value) }); });
    inspectorBodyEl.append(editor, help, zoomField);
    show();
  }

  function buildPictureInspector(blk, d, lang, locField) {
    var question = blk.type === 'image_choice';
    if (question) {
      var earlier = [];
      (state.exp.modules || []).forEach(function (mod) {
        (mod.steps || []).forEach(function (step) {
          (step.blocks || []).forEach(function (other) { if (other.type === 'image_choice' && !other.data.checkupOf) earlier.push(other); });
        });
      });
      var here = earlier.indexOf(blk);
      earlier = here < 0 ? earlier : earlier.slice(0, here);
      if (earlier.length || d.checkupOf) {
        inspectorBodyEl.appendChild(fieldSelect(uiText('builder.checkup'), d.checkupOf || '', [['', uiText('builder.checkupNone')]].concat(earlier.map(function (other) {
          return [other.id, Model.getLocalized(other.data.question, lang, state.exp.defaultLanguage) || uiText('model.imageChoice')];
        })), function (v) { mutate(function () { d.checkupOf = v; d.graded = !!v || d.graded; }, { label: uiText('builder.checkup') }); }));
        var help = document.createElement('p');
        help.className = 'xped-caption el-source-hint';
        help.textContent = uiText('builder.checkupHelp');
        inspectorBodyEl.appendChild(help);
      }
      if (!d.checkupOf) {
        inspectorBodyEl.appendChild(fieldCheck(uiText('Allow multiple selections'), blk.settings.allowMultiple, function (v) {
          mutate(function () { blk.settings.allowMultiple = v; }, { label: uiText('Allow multiple selections') });
        }));
      }
      inspectorBodyEl.appendChild(fieldCheck(uiText('builder.hasRightAnswer'), d.graded, function (v) {
        mutate(function () { d.graded = v; }, { label: uiText('builder.hasRightAnswer') });
      }));
      if (d.graded) locField(uiText('General Explanation (after answer)'), 'explanation', true);
    }
    if (d.checkupOf) return;
    d.options.forEach(function (option, index) {
      var title = uiText('builder.pictureNumber', { n: index + 1 });
      var card = inspectorCard(title, listRow(index, d.options.length, function (delta) {
        mutate(function () { moveEntry(d.options, option, delta); }, { label: uiText('builder.movePicture') });
      }, d.options.length > 2 ? async function () {
        if (academyUi && option.svgMarkup && !await checkDrawings([blk])) return;
        if (academyUi && (findLiveBlock(blk.id) !== blk || d.options[index] !== option || d.options.length <= 2)) return;
        mutate(function () { d.options.splice(index, 1); }, { label: uiText('builder.removePicture') });
      } : null, title));
      card.appendChild(optionContext(option.label, lang, '', 'option:' + option.id));
      card.appendChild(buildVisualPicker(option.media, { id: blk.id, optionId: option.id }, async function (ref, asset) {
        if (academyUi && option.svgMarkup && !await checkDrawings([blk])) return;
        if (academyUi && (findLiveBlock(blk.id) !== blk || !d.options.includes(option))) return;
        mutate(function () {
          option.media = ref;
          option.svgMarkup = '';
          if (asset && asset.alt) option.alt = Object.assign({}, option.alt, asset.alt);
        }, { label: uiText('update image') });
      }, false));
      if (!option.media || option.media.kind === 'none') {
        var svg = fieldText(uiText('builder.pasteSvg'), option.svgMarkup || '', function (v) {
          if (drawingFits(v)) mutate(function () { option.svgMarkup = v; }, { recordUndo: false });
          else tellLimit(0, uiText('builder.svgTooLong', { count: academyUi.number(Blocks.drawingLength(v)), max: academyUi.number(Model.LIMITS.drawing) }));
        }, true);
        svg.querySelector('textarea').rows = 3;
        card.appendChild(svg);
      }
      card.appendChild(localizedField(uiText('builder.pictureAlt'), option, 'alt', lang, false, Model.LIMITS.picture.alt));
      if (question && d.graded) {
        card.appendChild(fieldCheck(uiText('Mark as correct answer'), !!option.isCorrect, function (v) {
          mutate(function () { option.isCorrect = v; }, { label: uiText('toggle correct option') });
        }));
      }
    });
    addButton(uiText('builder.addPictureCard'), d.options.length >= 4, function () {
      var id = Model.uid('opt');
      if (mutate(function () {
        d.options.push({ id: id, label: Model.loc('', '', ''), detail: Model.loc('', '', ''), alt: Model.loc('', '', ''), isCorrect: false,
          media: { kind: 'none', assetId: '', staticPath: '' }, svgMarkup: '' });
      }, { label: uiText('builder.addPictureCard') })) focusChoiceOnSlide(blk.id, id);
    });
  }

  function buildProfileInspector(blk, d, lang) {
    inspectorBodyEl.appendChild(buildVisualPicker(d.media, blk, function (ref, asset) {
      mutate(function () {
        d.media = ref;
        if (asset && asset.alt) d.alt = Object.assign({}, d.alt, asset.alt);
      }, { label: uiText('update image') });
    }, false));
    var note = document.createElement('p');
    note.className = 'xped-caption';
    note.textContent = uiText('builder.profileButtonsOnly');
    inspectorBodyEl.appendChild(note);
    d.questions.forEach(function (question, index) {
      var name = uiText('builder.profileQuestion', { n: index + 1 });
      var card = inspectorCard(name, listRow(index, d.questions.length, function (delta) {
        mutate(function () { moveEntry(d.questions, question, delta); }, { label: uiText('builder.moveQuestion') });
      }, d.questions.length > 1 ? function () {
        mutate(function () {
          d.questions.splice(index, 1);
          d.options = d.options.filter(function (option) { return option.question !== question.id; });
        }, { label: uiText('builder.removeQuestion') });
      } : null, name));
      card.append(academyUi ? optionContext(question.label, lang, 'is-title', 'profileQuestion:' + question.id) : localizedField(uiText('builder.questionText'), question, 'label', lang), fieldCheck(uiText('Allow multiple selections'), question.multiple, function (v) {
        mutate(function () { question.multiple = v; }, { label: uiText('Allow multiple selections') });
      }));
      var shown = Model.profileOptions(d, question.id);
      shown.forEach(function (option, at) {
        var row = document.createElement('div');
        row.className = 'el-option-row';
        var optionName = uiText('builder.optionNumber', { n: at + 1 });
        row.append(optionContext(option.label, lang, '', 'option:' + option.id), listRow(at, shown.length, function (delta) {
          mutate(function () {
            // Swap within this question; the other questions' options stay where they are.
            swapEntries(d.options, d.options.indexOf(option), d.options.indexOf(shown[at + delta]));
          }, { label: uiText('builder.moveOption') });
        }, shown.length > 2 ? function () {
          // Its name stays in the results of people who already chose it.
          mutate(function () { option.retired = true; }, { label: uiText('builder.removeOption') });
        } : null, optionName));
        card.appendChild(row);
      });
      var add = document.createElement('button');
      add.type = 'button';
      add.className = 'el-btn el-btn-sm';
      add.textContent = uiText('builder.addOption');
      add.disabled = shown.length >= 12;
      add.addEventListener('click', function () { addOption(question, shown[shown.length - 1]); });
      card.appendChild(add);
    });
    function addOption(question, after) {
      if (Model.profileOptions(d, question.id).length >= 12) return;
      var id = Model.uid('opt');
      if (mutate(function () {
        var at = d.options.indexOf(after);
        d.options.splice(at < 0 ? d.options.length : at + 1, 0, { id: id, question: question.id, label: Model.loc('', '', '') });
      }, { label: uiText('builder.addOption') })) focusChoiceOnSlide(blk.id, id);
    }
    addButton(uiText('builder.addQuestion'), d.questions.length >= 8, function () {
      var id = Model.uid('q');
      if (mutate(function () {
        d.questions.push({ id: id, label: Model.loc('', '', ''), multiple: false });
        [['Ja', 'Yes', 'Ja'], ['Nee', 'No', 'Nein'], ['Zeg ik liever niet', 'I would rather not say', 'Möchte ich nicht sagen']].forEach(function (label) {
          d.options.push({ id: Model.uid('opt'), question: id, label: Model.loc(label[0], label[1], label[2]) });
        });
      }, { label: uiText('builder.addQuestion') }) && academyUi) focusTextOnSlide(blk.id, 'profileQuestion:' + id);
    });
  }

  function buildTableInspector(d, lang, locField, sourceHint) {
    var paste = fieldText(uiText('builder.pasteTable'), '', function (v) {
      // The first line and the first column are labels, the rest are cells; each keeps what the server stores.
      var cut = 0;
      var lines = v.split(/\r?\n/).filter(function (line) { return line.trim(); }).map(function (line, row) {
        return line.split('\t').map(function (cell, at) {
          var limit = row && at ? Model.LIMITS.tableCell : Model.LIMITS.entry.label;
          var kept = clipText(cell.trim(), limit);
          if (kept !== cell.trim()) cut = cut ? Math.min(cut, limit) : limit;
          return kept;
        });
      });
      if (lines.length < 2 || lines[0].length < 2) return;
      if (cut) tellLimit(cut);
      mutate(function () {
        var make = function (prefix, text) { return { id: Model.uid(prefix), label: Model.setLocalized(Model.loc('', '', ''), lang, text) }; };
        d.columns = lines[0].slice(1, 6).map(function (text) { return make('col', text); });
        d.rows = lines.slice(1, 11).map(function (cells) { return Object.assign(make('row', cells[0]), { values: d.columns.map(function (_, i) { return cells[i + 1] || ''; }) }); });
      }, { label: uiText('builder.pasteTable') });
    }, true);
    // Pasting replaces the table; reading only, there is nothing to paste into.
    if (canChange()) inspectorBodyEl.appendChild(paste);
    inspectorBodyEl.appendChild(fieldCheck(uiText('builder.tableBars'), d.bars !== false, function (v) {
      mutate(function () { d.bars = v; }, { label: uiText('builder.tableBars') });
    }));
    d.columns.forEach(function (column, index) {
      var name = uiText('builder.tableColumn', { n: index + 1 });
      var card = inspectorCard(name, listRow(index, d.columns.length, function (delta) {
        mutate(function () {
          moveEntry(d.columns, column, delta);
          d.rows.forEach(function (row) { var value = row.values.splice(index, 1)[0]; row.values.splice(index + delta, 0, value); });
        }, { label: name });
      }, d.columns.length > 1 ? function () {
        mutate(function () { d.columns.splice(index, 1); d.rows.forEach(function (row) { row.values.splice(index, 1); }); }, { label: name });
      } : null, name));
      card.appendChild(localizedField(uiText('Label'), column, 'label', lang));
    });
    addButton(uiText('builder.addColumn'), d.columns.length >= 5, function () {
      mutate(function () { d.columns.push({ id: Model.uid('col'), label: Model.loc('', '', '') }); d.rows.forEach(function (row) { row.values.push(''); }); }, { label: uiText('builder.addColumn') });
    });
    d.rows.forEach(function (row, index) {
      var name = uiText('builder.tableRow', { n: index + 1 });
      var card = inspectorCard(name, listRow(index, d.rows.length, function (delta) {
        mutate(function () { moveEntry(d.rows, row, delta); }, { label: name });
      }, d.rows.length > 1 ? function () { mutate(function () { d.rows.splice(index, 1); }, { label: name }); } : null, name));
      card.appendChild(localizedField(uiText('Label'), row, 'label', lang));
      d.columns.forEach(function (column, at) {
        var key = 'cell-' + column.id;
        var cell = fieldText(Model.getLocalized(column.label, lang, state.exp.defaultLanguage) || uiText('builder.tableColumn', { n: at + 1 }), row.values[at] || '', function (v) {
          mutate(function () {
            window.XpedInlineEditor?.writeShared(row, key, v);
            row.values[at] = v;
          }, { recordUndo: false });
        }, false, '', Model.LIMITS.tableCell);
        window.XpedInlineEditor?.bindShared(cell.querySelector('input'), row, key);
        card.appendChild(cell);
      });
    });
    addButton(uiText('builder.addRow'), d.rows.length >= 10, function () {
      mutate(function () { d.rows.push({ id: Model.uid('row'), label: Model.loc('', '', ''), values: d.columns.map(function () { return ''; }) }); }, { label: uiText('builder.addRow') });
    });
    locField(uiText('Source label'), 'sourceLabel', false);
    inspectorBodyEl.appendChild(fieldText(uiText('Source link (optional)'), d.sourceUrl || '', function (v) {
      mutate(function () { d.sourceUrl = v.trim(); }, { recordUndo: false });
    }, false, '', Model.LIMITS.url));
    sourceHint();
  }

  // Returns whether the change was made: it is not while another tab or person has the editing turn.
  function mutate(fn, opts) {
    if (!canEditStructure() || !state.leaseToken || !state.exp || leavingAccount) {
      // A change that still reached this point is not made, so nothing is saved or sent; the page shows the course
      // as it is stored again, in place of what was typed.
      if (readOnlyView() && !mergingSaved && state.exp && !leavingAccount) showStoredCourse();
      return false;
    }
    if (!opts || opts.recordUndo !== false) {
      lastEditingField = null;
      pushUndo(opts && opts.label);
    } else {
      var field = document.activeElement;
      if (field && field.matches('input, textarea, [contenteditable]') && field !== lastEditingField) {
        var fieldLabel = field.getAttribute('aria-label') || (field.labels && field.labels[0] && field.labels[0].textContent) || field.getAttribute('data-placeholder') || 'text';
        pushUndo(uiText('edit {field}', { field: fieldLabel }));
        lastEditingField = field;
      }
    }
    fn();
    if (academyUi) Model.syncCheckups(state.exp);
    if (opts && opts.recordUndo === false && inspectorBodyEl.contains(document.activeElement)) {
      var block = currentBlock();
      var node = block && canvasCardEl.querySelector('[data-block-id="' + CSS.escape(block.id) + '"]');
      if (node && state.inspectorTab === 'block') {
        var open = Array.from(node.querySelectorAll('details'), function (detail) { return detail.open; });
        var next = renderAuthorBlock(block, currentModuleAndStep());
        next.querySelectorAll('details').forEach(function (detail, i) { detail.open = !!open[i]; });
        node.replaceWith(next);
        updateReadabilityCue();
      } else {
        renderCanvas();
      }
      // Typing in most inspector fields leaves the outline as it is; rebuilding it on every
      // keystroke is the slowest part of editing a long course.
      refreshOutline();
    } else if (!opts || opts.rerender !== false) renderAll();
    else afterTyping(updateReadabilityCue);
    scheduleSave();
    if (academyUi && opts?.saveDrawing) {
      clearTimeout(state.saveTimer);
      queueStructureSave();
    }
    return true;
  }

  var storedFrame = 0;
  function showStoredCourse() {
    if (storedFrame) return;
    storedFrame = requestAnimationFrame(function () {
      storedFrame = 0;
      if (state.exp && readOnlyView()) renderAll();
    });
  }

  function findLiveBlock(id) {
    return (state.exp?.modules || []).flatMap(function (m) {
      return (m.steps || []).flatMap(function (step) { return step.blocks || []; });
    }).find(function (block) { return block.id === id; });
  }

  // A block has one upload at a time; the pictures of a picture question each have their own.
  function uploadKey(target) {
    if (target === 'startPage') return 'startPage';
    return target && target.id ? target.id + (target.optionId ? '~' + target.optionId : '') : 'media';
  }

  var uploadsInProgress = 0;
  async function uploadFileForBlock(blk, file) {
    // Without the editing turn nothing is uploaded: the file could not be placed in the course.
    if (!canChange()) return;
    var upKey = uploadKey(blk);
    uploadsInProgress++;
    var operation = { status: 'uploading', fileName: file.name || uiText('media file'), error: '', file: file };
    state.blockUploads[upKey] = operation;
    renderInspector();
    var fd = new FormData();
    fd.append('file', file);
    try {
      var res = await api('/api/elearning/expeditions/' + encodeURIComponent(expeditionId) + '/assets', { method: 'POST', body: fd });
      if (state.blockUploads[upKey] !== operation || leavingAccount || !state.exp) return;
      delete state.blockUploads[upKey];
      var target = blk === 'startPage' ? state.exp.startPage : findLiveBlock(blk.id);
      var picture = target && blk.optionId && (target.data.options || []).find(function (option) { return option.id === blk.optionId; });
      if (blk.optionId && !picture) return;
      if (!target) return;
      if (academyUi && picture?.svgMarkup && !await checkDrawings([target])) {
        renderInspector();
        return;
      }
      var placed = mutate(function () {
        if (blk === 'startPage') {
          state.exp.startPage.heroMedia = { kind: 'asset', assetId: res.asset.id, staticPath: '' };
        } else {
          (picture || target.data).media = { kind: 'asset', assetId: res.asset.id, staticPath: '' };
          if (picture) picture.svgMarkup = '';
        }
      }, { label: uiText('upload media') });
      if (placed) showToast(uiText('Uploaded ') + (file.name || uiText('media')));
    } catch (err) {
      if (state.blockUploads[upKey] !== operation || leavingAccount || !state.exp) return;
      state.blockUploads[upKey] = { status: 'error', fileName: file.name || uiText('media file'), error: err.message || uiText('Upload failed'), file: file };
      renderInspector();
      showToast(err.message, 'error');
    } finally {
      uploadsInProgress--;
    }
  }

  function updateEditorHeading() {
    if (!academyUi || !state.exp) return;
    var course = state.exp.title;
    var mode = state.mode === 'translate' ? uiText('builder.translate') : (state.mode === 'preview' ? uiText('Preview') : uiText('shell.edit'));
    document.title = [mode, course, 'xPED Academy'].filter(Boolean).join(' · ');
    if (grantToken) return;
    document.querySelector('.ac-editor-view').textContent = mode;
    var translations = state.mode === 'translate';
    var rail = document.getElementById('ac-rail');
    var section = rail?.querySelector(translations ? 'a[href="/vertalingen"]' : 'a[href="/expedities"]');
    if (section && !section.hasAttribute('aria-current')) {
      rail.querySelector('[aria-current]')?.removeAttribute('aria-current');
      section.setAttribute('aria-current', 'location');
    }
    var destination = backLink.pathname === '/vertalingen' ? uiText('shell.translations')
      : openedFromResponses ? uiText('shell.results') : '';
    backLink.querySelector('span').textContent = destination || uiText('shell.course');
    var description = uiText('builder.returnTo', { course: destination || course || uiText('shell.course') });
    backLink.setAttribute('aria-label', description);
    backLink.dataset.academyTip = description;
    backLink.removeAttribute('title');
  }

  function setMode(nextMode) {
    if (!canEditStructure() && nextMode === 'edit') nextMode = 'translate';
    if (state.mode !== nextMode) {
      if (academyUi) {
        ux.clearToasts('editor');
        document.querySelectorAll('[data-xp-motion]').forEach(function (node) { node.playback?.stop(); });
      } else toastEl.hidden = true;
    }
    if (state.mode === 'preview' && nextMode !== 'preview' && phoneView) phoneView.hide();
    state.mode = nextMode;
    updateEditorHeading();
    // Academy: the content language keeps its label in every mode, so its room stays the same (showMakingTool).
    if (academyUi) refreshEditLanguages();
    document.querySelectorAll('.el-mode-tab').forEach(function (tab) {
      var active = tab.getAttribute('data-mode') === nextMode;
      tab.classList.toggle('is-active', active);
      tab.setAttribute('aria-selected', active ? 'true' : 'false');
      if (academyUi) tab.tabIndex = active ? 0 : -1;
    });
    var editSec = document.getElementById('el-mode-edit');
    var trSec = document.getElementById('el-mode-translate');
    var pvSec = document.getElementById('el-mode-preview');
    editSec.hidden = nextMode !== 'edit';
    trSec.hidden = nextMode !== 'translate';
    pvSec.hidden = nextMode !== 'preview';
    var activeSec = nextMode === 'edit' ? editSec : (nextMode === 'translate' ? trSec : pvSec);
    var skip = academyUi && document.querySelector('.skip-link');
    if (skip) skip.hash = activeSec.id;
    activeSec.classList.remove('el-mode-entering');
    void activeSec.offsetWidth;
    activeSec.classList.add('el-mode-entering');

    showMakingTool(document.getElementById('el-edit-lang-host'), nextMode === 'edit');
    showMakingTool(document.querySelector('.el-topbar-sep'), nextMode === 'edit');
    // UX-090: Hide topbar save chip in Translate mode so only one live save status is shown
    saveStateEl.hidden = nextMode === 'translate';
    if (saveRetryBtn && nextMode === 'translate') saveRetryBtn.hidden = true;
    // UX-069: Sync preview start position when entering Preview mode
    if (nextMode === 'preview') {
      syncPreviewStartPosition();
    }
    renderAll();
  }

  /* The tools of Maken in the top bar: the content language, undo and redo. In the Academy they keep their room
     outside Maken, unseen and out of reach of the keyboard and screen readers, so the mode tabs stay in place when
     switching. Someone who cannot make (a translator) has no Maken; there they take no room. */
  function showMakingTool(node, shown) {
    if (!node) return;
    var keepRoom = !shown && !!academyUi && canEditStructure();
    node.hidden = !shown && !keepRoom;
    node.inert = keepRoom;
    node.classList.toggle('is-out-of-mode', keepRoom);
  }

  function syncPreviewStartPosition() {
    if (!state.exp) return;
    // The page chosen here wins over where the participant went in the phone (adoptPhonePosition).
    state.previewPosFresh = true;
    var visibleMods = (state.exp.modules || []).filter(m => m.visibleToLearners !== false);
    var first = visibleMods.findIndex(m => m.steps?.length);
    var view = state.previewFrom || 'step';
    var modIdx = 0;
    var stepIdx = 0;
    if (academyUi && first < 0) view = 'start';
    if (view === 'step') {
      var target = state.selectedTarget;
      var station = target.type === 'step' ? visibleMods.findIndex(m => m.id === target.moduleId) : -1;
      var index = station < 0 ? -1 : (visibleMods[station].steps || []).findIndex(step => step.id === target.stepId);
      if (index >= 0) {
        modIdx = station;
        stepIdx = index;
      } else if (academyUi && state.previewFrom === 'step') {
        // Explicit step request without a visible selection. Never open a hidden station.
        modIdx = first;
      } else view = 'start';
    }
    state.previewPos = { view, modIdx, stepIdx, navDir: 'next', navHistory: [], answers: {}, completedIds: [] };
    updatePreviewStartButtons(academyUi ? view : state.previewFrom, first >= 0);
  }

  // Past answers remain in the reports even after the author turns collection off.
  async function answeredCount(blocks) {
    // Include every type in reporting.ANSWERED_TYPES. A hotspot choice appears only in the export.
    var asked = blocks.filter(function (block) {
      return ['mcq', 'image_choice', 'myth_fact', 'scale', 'wordcloud', 'ranking', 'reflection', 'balance_scale', 'mini_plan', 'profile_form', 'hotspot'].includes(block.type);
    });
    if (!academyUi || !expeditionId || !asked.length) return 0;
    try {
      var query = asked.map(function (block) { return 'block=' + encodeURIComponent(block.id); }).join('&');
      var result = await api('/api/elearning/expeditions/' + encodeURIComponent(expeditionId) + '/outline-results?' + query);
      if (Number.isSafeInteger(result.answers) && result.answers >= 0) return result.answers;
    } catch (_) { /* A missing count cannot establish that the question is unanswered. */ }
    showToast(uiText('builder.answerCheckFailed'), 'error');
    return null;
  }

  // Questions people already answered are not deleted by one click. kind: 'block' or 'step'.
  // In the Academy a station asks its own question first (askStationRemoval).
  async function answersMayGo(blocks, kind) {
    var count = await answeredCount(blocks);
    if (count === null) return false;
    if (count) {
      var confirmed = kind === 'step'
        ? await showConfirmDialog(uiText('builder.deleteStepAnsweredTitle'), uiText('builder.deleteStepAnswered', { count: count }), uiText('Delete Step'), null, true)
        : await showConfirmDialog(uiText('builder.deleteAnsweredTitle'), uiText('builder.deleteAnswered', { count: count }), uiText('Delete block'), null, true);
      if (!confirmed) return false;
    }
    return checkDrawings(blocks);
  }

  // After a step is deleted the keyboard continues at the step that is now chosen in the outline.
  function focusOutlineSelection() {
    var row = outlineModulesEl.querySelector('.el-step-row[data-step-id="' + CSS.escape(state.selectedTarget.stepId || '') + '"]');
    if (row) row.focus();
  }

  // Where a block stands in the course as it is now.
  function blockPlace(id) {
    var found = null;
    (state.exp?.modules || []).some(function (mod) {
      return (mod.steps || []).some(function (step) {
        var index = (step.blocks || []).findIndex(function (block) { return block.id === id; });
        if (index >= 0) found = { mod: mod, step: step, index: index };
        return index >= 0;
      });
    });
    return found;
  }

  // Two answer counts can arrive together. Only one action may own the buttons until the native close event.
  var academyConfirmationPending = false;
  // `choices`: an optional part with choices between the message and the buttons; the keyboard starts at
  // its checked choice. It stays while the dialog fades out and goes when the dialog asks something else.
  // editing: the question comes before a change of the course, so it closes when the editing turn goes elsewhere.
  function showConfirmDialog(title, message, okLabel, choices, editing) {
    return new Promise(function (resolve) {
      var dlg = document.getElementById('el-confirm-dialog');
      if (!dlg || academyConfirmationPending) { resolve(false); return; }
      if (academyUi) {
        academyConfirmationPending = true;
        dlg.addEventListener('close', function () { academyConfirmationPending = false; }, { once: true });
      }
      dlg.toggleAttribute('data-editing', !!editing);
      document.getElementById('el-confirm-title').textContent = title;
      var messageEl = document.getElementById('el-confirm-message');
      messageEl.textContent = message;
      var okBtn = document.getElementById('el-confirm-ok');
      var cancelBtn = document.getElementById('el-confirm-cancel');
      okBtn.textContent = okLabel || uiText('Confirm');
      dlg.querySelectorAll('.el-confirm-choices').forEach(function (old) { old.remove(); });
      dlg.classList.toggle('has-choices', !!choices);
      if (choices) {
        choices.classList.add('el-confirm-choices');
        messageEl.after(choices);
      }
      var settled = false;
      function done(result) {
        if (settled) return;
        settled = true;
        okBtn.removeEventListener('click', onOk);
        cancelBtn.removeEventListener('click', onCancel);
        dlg.removeEventListener('close', onClose);
        if (dlg.open) dlg.close();
        resolve(result);
      }
      function onOk() { done(true); }
      function onCancel() { done(false); }
      function onClose() { done(false); }
      okBtn.addEventListener('click', onOk);
      cancelBtn.addEventListener('click', onCancel);
      dlg.addEventListener('close', onClose);
      ux.showNativeDialog(dlg);
      if (choices) choices.querySelector('input:checked')?.focus();
    });
  }

  function announceOutline(msg) {
    if (!outlineLiveEl) return;
    outlineLiveEl.textContent = '';
    requestAnimationFrame(function () { outlineLiveEl.textContent = msg; });
  }

  function restoreOutlineFocus(selector) {
    if (!selector) return;
    var node = outlineModulesEl.querySelector(selector);
    if (node && !node.disabled) {
      node.focus();
      return;
    }
    var fallback = selector.indexOf('[data-dir="up"]') >= 0
      ? outlineModulesEl.querySelector(selector.replace('[data-dir="up"]', '[data-dir="down"]'))
      : outlineModulesEl.querySelector(selector.replace('[data-dir="down"]', '[data-dir="up"]'));
    if (fallback && !fallback.disabled) fallback.focus();
  }

  function clearDragClasses(rootEl) {
    if (!rootEl) return;
    rootEl.querySelectorAll('.is-dragover, .is-dragover-before, .is-dragover-after, .is-dragging').forEach(function (elNode) {
      elNode.classList.remove('is-dragover', 'is-dragover-before', 'is-dragover-after', 'is-dragging');
    });
    rootEl.querySelectorAll('.el-drop-indicator').forEach(function (ind) { ind.remove(); });
  }

  function animateReorder(container, itemSelector, idAttr, runMutate) {
    var before = new Map();
    if (container && !ux.prefersReducedMotion()) {
      container.querySelectorAll(itemSelector).forEach(function (node) {
        var id = node.getAttribute(idAttr);
        if (id) before.set(id, node.getBoundingClientRect().top);
      });
    }
    runMutate();
    if (!before.size || !container) return;
    requestAnimationFrame(function () {
      container.querySelectorAll(itemSelector).forEach(function (node) {
        var id = node.getAttribute(idAttr);
        if (!id || !before.has(id) || typeof node.animate !== 'function') return;
        var dy = before.get(id) - node.getBoundingClientRect().top;
        if (Math.abs(dy) < 2) return;
        node.animate(
          [{ transform: 'translateY(' + dy + 'px)' }, { transform: 'translateY(0)' }],
          { duration: 220, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
        );
      });
    });
  }

  function ensureDropIndicator(container, extraClass) {
    var ind = container.querySelector(':scope > .el-drop-indicator');
    if (!ind) {
      ind = document.createElement('div');
      ind.className = 'el-drop-indicator' + (extraClass ? ' ' + extraClass : '');
      ind.setAttribute('aria-hidden', 'true');
    }
    return ind;
  }

  var activeColorPopover = null;
  var activeColorAnchor = null;
  function closeColorPopover() {
    var pop = activeColorPopover;
    var anchor = activeColorAnchor;
    activeColorPopover = null;
    activeColorAnchor = null;
    if (anchor) {
      anchor.classList.remove('el-color-anchor-active');
      anchor.setAttribute('aria-expanded', 'false');
    }
    if (pop) {
      try { if (typeof pop.hidePopover === 'function' && pop.matches(':popover-open')) pop.hidePopover(); } catch (_e) {}
      pop.remove();
    }
  }

  var DOMAIN_COLOR_CHOICES = [
    ['bio', 'Biologisch (Mint)'],
    ['psycho', 'Psychologisch (Blue)'],
    ['social', 'Sociaal (Yellow)'],
    ['coral', 'Accent (Coral)'],
    ['general', 'General (Neutral Navy)'],
  ];

  // The domain colours as choices, in their usual order; `ids` picks some of them.
  function domainChoices(ids) {
    var names = {
      bio: uiText('Biologisch (Mint)'), psycho: uiText('Psychologisch (Blue)'), social: uiText('Sociaal (Yellow)'),
      coral: uiText('Accent (Coral)'), general: uiText('General (Neutral Navy)'),
    };
    return DOMAIN_COLOR_CHOICES.filter(function (choice) { return !ids || ids.includes(choice[0]); }).map(function (choice) {
      return [choice[0], names[choice[0]]];
    });
  }

  function domainName(domain) {
    if (domain === 'inherit') return uiText('Same as station');
    var custom = academyUi && state.exp.theme?.categories?.find(function (entry) { return entry.id === domain; });
    if (custom) return custom.name;
    var entry = DOMAIN_COLOR_CHOICES.find(function (choice) { return choice[0] === domain; }) || DOMAIN_COLOR_CHOICES[4];
    return uiText(entry[1]);
  }

  // The expedition stores only changed presets and new categories. A renamed category keeps its ID, so a change
  // is reflected in every use of it, including an inherited station colour, without touching any answers.
  var CATEGORY_LIMIT = 12;
  function editCategories(anchor, create) {
    if (!canChange()) return;
    var defaults = [
      ['bio', uiText('categories.bio'), '#1fe4a9'], ['psycho', uiText('categories.psycho'), '#007acc'],
      ['social', uiText('categories.social'), '#ffd617'], ['coral', uiText('categories.coral'), '#d9534f'],
      ['general', uiText('categories.general'), '#275984'],
    ];
    var categories = state.exp.theme?.categories || [];
    var used = new Set();
    state.exp.modules.forEach(function (mod) {
      used.add(mod.domain);
      mod.steps.forEach(function (step) {
        used.add(step.domain);
        step.blocks.forEach(function (block) {
          if (block.type !== 'balance_scale') return;
          used.add(block.data.otherColor);
          (block.data.factors || []).forEach(function (factor) { used.add(factor.domain); });
        });
      });
    });
    var dialog = itemsNode('dialog', 'el-dialog el-categories');
    var title = itemsNode('h2', '', uiText('categories.title'));
    title.id = Model.uid('categories');
    dialog.setAttribute('aria-labelledby', title.id);
    var head = itemsNode('header', 'el-dialog-header');
    var close = itemsNode('button', 'el-icon-btn');
    close.type = 'button';
    close.setAttribute('aria-label', uiText('Close'));
    head.append(title, close);
    var form = itemsNode('form', 'el-dialog-body');
    var rows = itemsNode('div', 'el-category-rows');
    var labels = itemsNode('div', 'el-category-row el-category-labels');
    labels.append(itemsNode('span', '', uiText('categories.color')), itemsNode('span', '', uiText('categories.name')), itemsNode('span', '', uiText('categories.code')));
    var add = itemsNode('button', 'el-btn el-btn-sm');
    add.type = 'button';
    add.append(Icons.icon('plus', 15), uiText('categories.add'));
    var error = itemsNode('p', 'field-error');
    error.setAttribute('role', 'alert');
    error.hidden = true;
    var actions = itemsNode('div', 'el-dash-actions');
    var cancel = itemsNode('button', 'el-btn', uiText('Cancel'));
    cancel.type = 'button';
    var save = itemsNode('button', 'el-btn el-btn-primary', uiText('categories.save'));
    save.type = 'submit';
    actions.append(cancel, save);
    form.append(itemsNode('p', 'el-category-help', uiText('categories.help')), labels, rows, add, error, actions);
    dialog.append(head, form);
    var fields = [];
    function updateLimit() {
      add.disabled = fields.length >= defaults.length + CATEGORY_LIMIT;
    }
    function parseColor(code) {
      var value = code.trim().replace(/^#?/, '#');
      return /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(value) ? window.XpedDrawingColors.normalise(value) : '';
    }
    function rowFor(id, name, color, preset) {
      var row = itemsNode('div', 'el-category-row');
      var swatch = itemsNode('input', 'el-category-swatch');
      swatch.type = 'color';
      swatch.value = color;
      var nameField = itemsNode('input', 'xped-input');
      nameField.type = 'text';
      nameField.maxLength = 48;
      nameField.value = name;
      nameField.placeholder = uiText('categories.name');
      var hex = itemsNode('input', 'xped-input el-category-hex');
      hex.type = 'text';
      hex.value = color;
      hex.spellcheck = false;
      hex.autocomplete = 'off';
      swatch.addEventListener('input', function () { hex.value = swatch.value; });
      hex.addEventListener('input', function () {
        var parsed = parseColor(hex.value);
        if (parsed) swatch.value = parsed;
      });
      var action = itemsNode('button', 'el-icon-btn');
      action.type = 'button';
      action.append(Icons.icon(preset ? 'undo' : 'trash', 16));
      var locked = !preset && used.has(id);
      if (locked) action.setAttribute('aria-disabled', 'true');
      function describe() {
        var label = nameField.value.trim() || uiText('categories.new');
        nameField.setAttribute('aria-label', uiText('categories.name') + ' · ' + (name || uiText('categories.new')));
        swatch.setAttribute('aria-label', uiText('categories.color') + ' · ' + label);
        hex.setAttribute('aria-label', uiText('categories.code') + ' · ' + label);
        action.title = locked ? uiText('categories.used') : (preset ? uiText('categories.reset') : uiText('categories.remove')) + ' · ' + label;
        action.setAttribute('aria-label', action.title);
      }
      nameField.addEventListener('input', describe);
      describe();
      action.addEventListener('click', function () {
        if (locked) {
          error.textContent = uiText('categories.used');
          error.hidden = false;
        } else if (preset) {
          nameField.value = preset[1];
          swatch.value = hex.value = preset[2];
          describe();
          nameField.focus();
        } else {
          fields = fields.filter(function (field) { return field.id !== id; });
          row.remove();
          updateLimit();
          add.focus();
        }
      });
      fields.push({ id: id, preset: preset, name: nameField, hex: hex });
      row.append(swatch, nameField, hex, action);
      rows.append(row);
      updateLimit();
      return nameField;
    }
    defaults.forEach(function (preset) {
      var item = categories.find(function (entry) { return entry.id === preset[0]; });
      rowFor(preset[0], item ? item.name : preset[1], item ? item.color : preset[2], preset);
    });
    categories.forEach(function (item) {
      if (item.id.startsWith('cat_')) rowFor(item.id, item.name, item.color);
    });
    add.addEventListener('click', function () {
      var field = rowFor(Model.uid('cat'), '', '#7b4fa0');
      field.focus();
      field.scrollIntoView({ block: 'nearest' });
    });
    form.addEventListener('input', function (event) { error.hidden = true; event.target.removeAttribute('aria-invalid'); });
    function problem(field, message) {
      error.hidden = false;
      error.textContent = message;
      field.setAttribute('aria-invalid', 'true');
      field.focus();
    }
    form.addEventListener('submit', function (event) {
      event.preventDefault();
      var next = [], names = new Set();
      for (var field of fields) {
        var name = field.name.value.trim();
        var color = parseColor(field.hex.value);
        if (!name) return problem(field.name, uiText('categories.empty'));
        if (names.has(name.toLocaleLowerCase())) return problem(field.name, uiText('categories.duplicate'));
        names.add(name.toLocaleLowerCase());
        if (!color) return problem(field.hex, uiText('drawing.badColour'));
        if (!field.preset || field.preset[1] !== name || field.preset[2] !== color) next.push({ id: field.id, name: name, color: color });
      }
      if (!sameContent(categories, next) && !mutate(function () {
        if (next.length) state.exp.theme.categories = next;
        else delete state.exp.theme.categories;
      }, { label: uiText('categories.manage') })) return;
      dialog.close('saved');
    });
    close.addEventListener('click', function () { dialog.close(); });
    cancel.addEventListener('click', function () { dialog.close(); });
    dialog.addEventListener('close', function () {
      dialog.remove();
      if (dialog.returnValue === 'saved' && itemsDialog) itemsDialog.redraw();
      var target = focusColorAnchor(anchor);
      if (target && canChange() && dialog.returnValue === 'saved') target.click();
    });
    document.body.append(dialog);
    dialog.showModal();
    if (create) add.click();
    else fields[0].name.focus();
  }
  function statusName(status) {
    return {
      empty: uiText('Empty (awaiting partner content)'), draft: uiText('Draft (in progress)'),
      review: uiText('Needs partner review'), ready: uiText('Ready for testing'),
    }[status] || uiText('Draft (in progress)');
  }

  function openDomainColorMenu(anchorEl, currentVal, allowInherit, onSelect, balance) {
    if (activeColorAnchor === anchorEl && activeColorPopover) {
      closeColorPopover();
      return;
    }
    closeColorPopover();
    var pop = document.createElement('div');
    pop.className = 'el-color-popover';
    pop.setAttribute('role', 'menu');
    pop.setAttribute('aria-label', uiText('Choose color theme'));
    var custom = academyUi ? (state.exp.theme?.categories || []).filter(function (item) { return item.id.startsWith('cat_'); }) : [];
    var options = balance ? balanceGroupChoices(balance.data) : DOMAIN_COLOR_CHOICES.concat(custom.map(function (item) { return [item.id, item.name]; }));
    if (allowInherit) options = [['inherit', uiText('Same as station')]].concat(options);
    options.forEach(function (entry) {
      var val = entry[0];
      var lbl = balance ? entry[1] : domainName(val);
      var item = document.createElement('button');
      item.type = 'button';
      item.className = 'el-color-popover-item' + (val === currentVal ? ' is-active' : '');
      item.setAttribute('role', 'menuitemradio');
      item.setAttribute('aria-checked', String(val === currentVal));
      var sw = document.createElement('span');
      sw.className = val === 'inherit' ? 'xped-domain-dot is-inherit' : ('xped-domain-dot domain-' + val);
      if (balance) sw = balanceDot(balance.data, { domain: val });
      var txt = document.createElement('span');
      txt.textContent = lbl;
      item.append(sw, txt);
      if (val === currentVal) {
        var chk = Icons.icon('check', 13);
        chk.classList.add('el-color-check');
        item.appendChild(chk);
      }
      if (academyUi) item.tabIndex = -1;
      item.addEventListener('click', function (ev) {
        ev.stopPropagation();
        var fromMenu = academyUi && pop.contains(document.activeElement);
        closeColorPopover();
        onSelect(val);
        if (fromMenu) focusColorAnchor(anchorEl);
      });
      pop.appendChild(item);
    });
    // Academy: the menu takes the keyboard. The arrow keys move between the colours; Escape and Tab close it
    // and return to the button that opened it, as the outline's own menu does.
    if (academyUi) {
      function action(label, icon, run) {
        var button = itemsNode('button', 'el-color-popover-item el-category-action');
        button.type = 'button';
        button.setAttribute('role', 'menuitem');
        button.tabIndex = -1;
        button.append(Icons.icon(icon, 14), label);
        button.addEventListener('click', function (event) {
          event.stopPropagation();
          closeColorPopover();
          run();
        });
        pop.append(button);
      }
      if (balance) action(balance.label, 'arrowRight', balance.switchSide);
      if (custom.length < CATEGORY_LIMIT) action(uiText('categories.new'), 'plus', function () { editCategories(anchorEl, true); });
      action(uiText('categories.manage'), 'sliders', function () { editCategories(anchorEl, false); });
      pop.addEventListener('keydown', function (event) {
        var items = Array.from(pop.querySelectorAll('button'));
        var at = items.indexOf(document.activeElement);
        var next = null;
        if (event.key === 'ArrowDown') next = items[(at + 1) % items.length];
        else if (event.key === 'ArrowUp') next = items[(at - 1 + items.length) % items.length];
        else if (event.key === 'Home') next = items[0];
        else if (event.key === 'End') next = items[options.length - 1];
        else if (event.key === 'Escape' || event.key === 'Tab') {
          event.preventDefault();
          event.stopPropagation();
          closeColorPopover();
          focusColorAnchor(anchorEl);
          return;
        }
        if (!next) return;
        event.preventDefault();
        next.focus();
      });
    }
    anchorEl.classList.add('el-color-anchor-active');
    anchorEl.setAttribute('aria-expanded', 'true');
    activeColorPopover = pop;
    activeColorAnchor = anchorEl;
    if ('showPopover' in HTMLElement.prototype) {
      pop.popover = 'auto';
      // Outside an open dialog the menu could not be used.
      (anchorEl.closest('dialog[open]') || document.body).appendChild(pop);
      pop.addEventListener('beforetoggle', function (ev) {
        if (ev.newState === 'closed' && activeColorPopover === pop) {
          closeColorPopover();
        }
      });
      pop.showPopover();
    } else {
      anchorEl.parentElement.appendChild(pop);
    }
    if (academyUi) {
      var bounds = pop.getBoundingClientRect();
      if (bounds.top < 8 || bounds.bottom > innerHeight - 8 || bounds.left < 8 || bounds.right > innerWidth - 8) pop.classList.add('is-centered');
      var selected = pop.querySelector('[aria-checked="true"]') || pop.querySelector('[role="menuitemradio"]');
      selected.focus({ preventScroll: true });
      pop.scrollTop = Math.max(0, selected.offsetTop - pop.clientHeight / 2);
    }
  }
  // After a choice the outline or the settings are drawn again; the keyboard returns to the same colour button.
  function focusColorAnchor(anchorEl) {
    var key = anchorEl.dataset.colorFor;
    var target = anchorEl.isConnected ? anchorEl : key && document.querySelector('[data-color-for="' + CSS.escape(key) + '"]');
    if (target) target.focus({ preventScroll: true });
    return target;
  }

  function updateBuilderShareFlags(patch, successMessage) {
    // These settings were made from the workspace, which waits for the editing turn while someone else edits.
    if (state.role !== 'owner' || !state.exp || readOnlyView()) return Promise.resolve();
    var currentShare = Object.assign({}, state.exp.share || {});
    var payload = Object.assign({ action: 'update_public' }, patch);
    if ((patch.showPeerResults || patch.collectPilotFeedback || patch.allowStepComments) && !currentShare.collectResponses && patch.collectResponses !== false) {
      payload.collectResponses = true;
    }
    state.shareQueue = state.shareQueue.then(async function () {
      try {
        var res = await api('/api/elearning/expeditions/' + encodeURIComponent(expeditionId) + '/sharing', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        state.exp.share = res.share;
        if (lpSharing) lpSharing.confirmShare(res.share);
        updateShareLabel();
        renderInspector();
        if (state.mode === 'edit') renderCanvas();
        if (state.mode === 'preview') renderPreviewMode();
        if (successMessage) showToast(successMessage);
      } catch (err) {
        showToast(err.message || uiText('Could not save sharing settings.'), 'error');
        renderInspector();
      }
    });
    return state.shareQueue;
  }

  function jumpToPreviewView(viewName) {
    state.previewFrom = viewName;
    if (viewName === 'summary') {
      state.previewPos = Object.assign({}, state.previewPos, { view: 'summary', consent: state.previewPos.consent || 'share' });
    } else if (viewName === 'step') {
      syncPreviewStartPosition();
      state.previewPos.consent = state.previewPos.consent || 'share';
    }
    setMode('preview');
  }

  function updatePreviewStartButtons(view, hasSteps) {
    var btns = [
      ['el-pv-from-step', 'step'],
      ['el-pv-from-start', 'start'],
      ['el-pv-from-summary', 'summary'],
    ];
    btns.forEach(function (pair) {
      var b = document.getElementById(pair[0]);
      if (!b) return;
      if (academyUi) b.disabled = !hasSteps && pair[1] !== 'start';
      var on = view === pair[1];
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', String(on));
    });
  }

  function buildBuilderFeedbackCard() {
    var share = state.exp.share || {};
    var isOwner = state.role === 'owner';
    var card = document.createElement('div');
    card.className = 'el-insp-card el-feedback-settings-card';
    var head = document.createElement('div');
    head.className = 'el-insp-card-head';
    head.textContent = uiText('Participants & feedback');
    card.appendChild(head);

    var note = document.createElement('p');
    note.className = 'xped-caption';
    note.textContent = isOwner
      ? uiText('Enable group results, end-of-course feedback, or per-step comments directly from the editor.')
      : uiText('Active participant and feedback options for this expedition.');
    card.appendChild(note);

    var toggles = [
      ['collectResponses', uiText('builder.collectResponses')],
      ['showPeerResults', uiText('builder.showPeerResults')],
      ['collectPilotFeedback', uiText('builder.collectPilotFeedback')],
      ['allowStepComments', uiText('builder.allowStepComments')],
    ];
    toggles.forEach(function (entry) {
      var key = entry[0];
      var lbl = entry[1];
      var on = key === 'collectResponses' ? !!share.collectResponses : !!(share.collectResponses && share[key]);
      card.appendChild(fieldCheck(lbl, on, function (checked) {
        if (!isOwner) return;
        var patch = {};
        patch[key] = checked;
        if (checked && key !== 'collectResponses' && !share.collectResponses) {
          patch.collectResponses = true;
        }
        updateBuilderShareFlags(patch, uiText('Sharing settings saved.'));
      }, !isOwner));
    });

    var previewActions = document.createElement('div');
    previewActions.className = 'el-btn-row el-feedback-preview-row';
    var pvSummaryBtn = document.createElement('button');
    pvSummaryBtn.type = 'button';
    pvSummaryBtn.className = 'el-btn el-btn-sm';
    pvSummaryBtn.textContent = uiText('Preview feedback card');
    pvSummaryBtn.addEventListener('click', function () {
      if (isOwner && !(state.exp.share && state.exp.share.collectPilotFeedback && state.exp.share.collectResponses)) {
        updateBuilderShareFlags({ collectResponses: true, collectPilotFeedback: true }, uiText('End-of-course feedback enabled.'));
      }
      jumpToPreviewView('summary');
    });
    previewActions.appendChild(pvSummaryBtn);
    card.appendChild(previewActions);
    return card;
  }

  /* Results next to the steps of the outline: a personal choice in the menu with the other course actions. */
  var outlineResults;
  var outlineMetricsAllowed = false;
  var outlineMetricsWanted = false;
  function outlineMetricsOn() { return outlineMetricsAllowed && outlineMetricsWanted; }
  function outlinePreference() { return 'xped-outline-results:' + activeUser.uid; }
  function wireOutlineResults() {
    outlineMetricsAllowed = !!academyUi && !grantToken && !!activeUser && ['owner', 'edit'].includes(state.role);
    if (!outlineMetricsAllowed) return;
    try { outlineMetricsWanted = localStorage.getItem(outlinePreference()) === '1'; } catch (_) { /* The choice lasts for this page. */ }
    if (outlineMetricsWanted) loadOutlineResults(false);
  }
  // announce: say so when there is nothing to show, right after the author asked for it.
  async function loadOutlineResults(announce) {
    if (!outlineResults) {
      try { outlineResults = await api('/api/elearning/expeditions/' + encodeURIComponent(expeditionId) + '/outline-results'); }
      catch (_) { showToast(uiText('builder.outlineLoadFailed'), 'error'); }
    }
    if (announce && outlineMetricsOn() && outlineResults && !outlineResults.totalSessions) showToast(uiText('builder.noSessions'));
    if (!leavingAccount && state.exp) renderOutline();
  }
  function toggleOutlineResults() {
    outlineMetricsWanted = !outlineMetricsWanted;
    try { localStorage.setItem(outlinePreference(), outlineMetricsWanted ? '1' : '0'); } catch (_) { /* The choice lasts for this page. */ }
    refreshMoreMenu();
    if (outlineMetricsWanted) loadOutlineResults(true);
    else renderOutline();
  }

  /* ---- Left Rail with Real Drag-and-Drop ---- */
  // Everything the outline shows apart from names. It changes when a colour, note, status, jump,
  // selection or the structure changes, and stays the same while a block or a name is edited.
  var renderedOutline = '';
  function outlineSignature() {
    var exp = state.exp;
    var lang = state.editLang;
    var metrics = outlineMetricsOn();
    return JSON.stringify([
      state.selectedTarget.type, state.selectedTarget.stepId || '', lang, exp.defaultLanguage, canChange(), exp.theme?.categories,
      metrics, metrics && outlineResults ? outlineResults.totalSessions : null,
      (exp.modules || []).map(function (mod) {
        return [mod.id, mod.domain || '', mod.visibleToLearners === false,
          !!state.collapsedModules[mod.id], (mod.steps || []).map(function (step) {
            return [step.id, step.domain || '',
              !!(step.authorNotes && step.authorNotes.trim()), Model.deriveStepContentState(step),
              (step.branching || []).map(function (rule) {
                return academyUi ? [rule.targetStepId, missingJumpOption(step, rule)] : rule.targetStepId;
              })];
          })];
      }),
    ]);
  }
  function outlineModuleTitle(mod, index) {
    return Model.getLocalized(mod.title, state.editLang, state.exp.defaultLanguage) || (uiText('Station ') + (index + 1));
  }
  function outlineStepTitle(step) {
    var raw = Model.getLocalized(step.title, state.editLang, state.exp.defaultLanguage) || uiText('Untitled step');
    // Only the legacy example shipped with numbers embedded in these titles.
    return raw.replace(/^[123]\. (?=Prikkelende vraag$|Opening question$|Uitleg & video$|Explanation & video$|Korte reflectie$|Short reflection$)/, '');
  }
  // Writes each name where the outline shows it. Typing a name changes only its own label and the buttons named after it.
  var outlineNames = {};
  function refreshOutline() {
    if (outlineSignature() !== renderedOutline) {
      renderOutline();
      return;
    }
    (state.exp.modules || []).forEach(function (mod, mIdx) {
      if (outlineNames[mod.id]) outlineNames[mod.id](outlineModuleTitle(mod, mIdx));
      (mod.steps || []).forEach(function (step) {
        if (outlineNames[step.id]) outlineNames[step.id](outlineStepTitle(step));
      });
    });
  }

  // The text belongs to the course, whose original language may differ from that of the Studio.
  function stationText(key, number) {
    var lang = state.exp.defaultLanguage === 'de' ? 'de' : 'nl';
    var text = stationWords[lang][key];
    return Model.setLocalized(null, lang, number ? text.replace('{number}', number) : text);
  }

  // A new step at the end of the station, chosen, with its title ready to type.
  function addStepTo(mod) {
    state.focusStepTitleAfterRender = true;
    mutate(function () {
      var number = (mod.steps || []).length + 1;
      var ns = Model.createStep('Stap ' + number, 'Step ' + number);
      if (academyUi) ns.title = stationText('workspace.history.stepHeading', number);
      mod.steps.push(ns);
      state.selectedTarget = { type: 'step', moduleId: mod.id, stepId: ns.id };
      state.selectedBlockId = '';
    }, { label: uiText('add step') });
  }

  function renderOutline(focusSelector) {
    // Academy: a keyboard in the outline stays at the same place when the outline is drawn again, such as after
    // choosing a step or a colour with Enter.
    var keep = academyUi && !focusSelector ? outlinePlace(document.activeElement) : '';
    renderedOutline = outlineSignature();
    outlineNames = {};
    var startBtn = document.getElementById('el-nav-start-page');
    startBtn.classList.toggle('is-active', state.selectedTarget.type === 'startPage');
    if (feedbackBtn) feedbackBtn.classList.toggle('is-active', state.selectedTarget.type === 'feedback');
    if (endCardsBtn) endCardsBtn.classList.toggle('is-active', state.selectedTarget.type === 'endCards');
    outlineModulesEl.textContent = '';

    (state.exp.modules || []).forEach(function (mod, mIdx) {
      var isCollapsed = !!state.collapsedModules[mod.id];
      var group = document.createElement('div');
      group.className = 'el-module-group' + (mod.visibleToLearners === false ? ' is-hidden-learner' : '') + (isCollapsed ? ' is-collapsed' : '');
      group.setAttribute('data-mod-id', mod.id);
      var head = renderStationHead(mod, mIdx, isCollapsed);
      if (canChange()) wireOutlineDnD(group, mod, mIdx, head.title);
      group.appendChild(head.node);

      var stepList = document.createElement('div');
      stepList.className = 'el-step-list';
      stepList.id = 'steps-' + mod.id;
      (mod.steps || []).forEach(function (step, sIdx) {
        stepList.appendChild(renderStepLine(mod, step, sIdx));
      });

      if (canChange()) {
        var addStepBtn = document.createElement('button');
        addStepBtn.type = 'button';
        addStepBtn.className = 'el-quiet-add-step';
        addStepBtn.appendChild(Icons.icon('plus', 13));
        addStepBtn.appendChild(document.createTextNode(uiText('Add step')));
        addStepBtn.addEventListener('click', function () { addStepTo(mod); });
        stepList.appendChild(addStepBtn);
      }

      group.appendChild(stepList);
      outlineModulesEl.appendChild(group);
    });
    if (focusSelector) restoreOutlineFocus(focusSelector);
    else if (keep && !outlineModulesEl.contains(document.activeElement)) restoreOutlineFocus(keep);
  }
  // The selector of a control in the outline, to find it again after the outline is drawn again.
  function outlinePlace(node) {
    if (!node || !outlineModulesEl.contains(node) || !node.dataset) return '';
    var data = node.dataset;
    if (data.stepId) return '.el-step-row[data-step-id="' + CSS.escape(data.stepId) + '"]';
    if (data.toggleMod) return '[data-toggle-mod="' + CSS.escape(data.toggleMod) + '"]';
    if (data.colorFor) return '[data-color-for="' + CSS.escape(data.colorFor) + '"]';
    if (data.moveStep) return '[data-move-step="' + CSS.escape(data.moveStep) + '"][data-dir="' + data.dir + '"]';
    if (data.moveMod) return '[data-move-mod="' + CSS.escape(data.moveMod) + '"][data-dir="' + data.dir + '"]';
    var group = node.closest('[data-mod-id]');
    if (group && node.classList.contains('el-module-title-btn')) return '[data-mod-id="' + CSS.escape(group.dataset.modId) + '"] .el-module-title-btn';
    return '';
  }
  /* Academy: the colour and move buttons of a step, and of the station it is in, are Tab stops only for the chosen
     step. The keyboard goes from step to step in one press; Enter chooses a step and brings its buttons in reach. */
  function outlineTabStops(isCurrent, buttons) {
    if (!academyUi || isCurrent) return;
    buttons.forEach(function (button) { if (button) button.tabIndex = -1; });
  }

  /* The head of a station in the outline: fold, colour, name, step count and move buttons.
     It registers how its names follow a new title, and tells the current title. */
  function renderStationHead(mod, mIdx, isCollapsed) {
    var modTitle = outlineModuleTitle(mod, mIdx);
    var stepTotal = (mod.steps || []).length;
    var head = document.createElement('div');
    head.className = 'el-module-head';
    if (canChange()) {
      var grip = document.createElement('span');
      grip.className = 'el-drag-grip';
      grip.setAttribute('aria-hidden', 'true');
      grip.appendChild(Icons.icon('grip', 14));
      head.appendChild(grip);
    }

    var toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'el-module-toggle';
    toggleBtn.setAttribute('data-toggle-mod', mod.id);
    toggleBtn.setAttribute('aria-controls', 'steps-' + mod.id);
    toggleBtn.title = isCollapsed ? uiText('Expand station') : uiText('Collapse station');
    var stepCount = stepTotal + (stepTotal === 1 ? uiText(' step') : uiText(' steps'));
    toggleBtn.setAttribute('aria-label', isCollapsed ? uiText('Expand {title} ({steps})', { title: modTitle, steps: stepCount })
      : uiText('Collapse {title} ({steps})', { title: modTitle, steps: stepCount }));
    toggleBtn.setAttribute('aria-expanded', isCollapsed ? 'false' : 'true');
    toggleBtn.appendChild(Icons.icon('chevronDown', 14));
    toggleBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      state.collapsedModules[mod.id] = !state.collapsedModules[mod.id];
      renderOutline('[data-toggle-mod="' + CSS.escape(mod.id) + '"]');
    });
    head.appendChild(toggleBtn);

    if (canChange()) {
      var dotBtn = document.createElement('button');
      dotBtn.type = 'button';
      dotBtn.className = 'el-dot-trigger';
      dotBtn.dataset.colorFor = 'station:' + mod.id;
      dotBtn.title = academyUi ? uiText('builder.stationColorTip', { color: domainName(mod.domain || 'general') }) : uiText('Change station color');
      dotBtn.setAttribute('aria-label', uiText('Change station color') + ' · ' + modTitle);
      dotBtn.setAttribute('aria-haspopup', 'menu');
      dotBtn.setAttribute('aria-expanded', 'false');
      var dotInner = document.createElement('span');
      dotInner.className = 'xped-domain-dot domain-' + (mod.domain || 'general');
      dotBtn.appendChild(dotInner);
      dotBtn.addEventListener('click', function (ev) {
        ev.stopPropagation();
        openDomainColorMenu(dotBtn, mod.domain || 'general', false, function (val) {
          mutate(function () { mod.domain = val; }, { label: uiText('change station theme') });
        });
      });
      head.appendChild(dotBtn);
    }

    var headBtn = document.createElement('button');
    headBtn.type = 'button';
    headBtn.className = 'el-module-title-btn';
    if (!canChange()) {
      var dot = document.createElement('span');
      dot.className = 'xped-domain-dot domain-' + (mod.domain || 'general');
      if (mod.domain && mod.domain !== 'general') {
        dot.title = { bio: uiText('Biological'), psycho: uiText('Psychological'), social: uiText('Social'), coral: uiText('Accent (Coral)') }[mod.domain] || mod.domain;
        dot.setAttribute('aria-label', dot.title);
        dot.setAttribute('role', 'img');
      }
      headBtn.appendChild(dot);
    }
    var label = document.createElement('span');
    label.setAttribute('translate', 'no');
    label.className = 'el-outline-item-text';
    label.dataset.outlineTitle = mod.id;
    label.textContent = modTitle;
    headBtn.title = modTitle;
    headBtn.appendChild(label);
    headBtn.addEventListener('click', function () {
      state.collapsedModules[mod.id] = false;
      if (mod.steps && mod.steps[0]) {
        state.selectedTarget = { type: 'step', moduleId: mod.id, stepId: mod.steps[0].id };
        state.selectedBlockId = '';
        state.inspectorTab = 'step';
        renderAll();
      }
    });
    head.appendChild(headBtn);
    if (isCollapsed && stepTotal) {
      var cntBadge = document.createElement('span');
      cntBadge.className = 'el-module-count';
      cntBadge.setAttribute('aria-hidden', 'true');
      cntBadge.textContent = stepTotal + (stepTotal === 1 ? uiText(' step') : uiText(' steps'));
      head.appendChild(cntBadge);
    }
    if (canChange() && (state.exp.modules || []).length > 1) {
      var modMove = document.createElement('div');
      modMove.className = 'el-rail-move';
      var mUp = document.createElement('button');
      mUp.type = 'button';
      mUp.className = 'el-rail-move-btn';
      mUp.setAttribute('data-move-mod', mod.id);
      mUp.setAttribute('data-dir', 'up');
      mUp.title = uiText('Move "{title}" up', { title: modTitle });
      mUp.setAttribute('aria-label', uiText('Move station {title} up', { title: modTitle }));
      mUp.disabled = mIdx === 0;
      mUp.appendChild(Icons.icon('chevronUp', 12));
      mUp.addEventListener('click', function (e) {
        e.stopPropagation();
        mutate(function () { swapEntries(state.exp.modules, mIdx - 1, mIdx); }, { label: uiText('move station up') });
        restoreOutlineFocus('[data-move-mod="' + CSS.escape(mod.id) + '"][data-dir="up"]');
        announceOutline(uiText('Moved {title} to station {position} of {total}', {title: modTitle, position: mIdx, total: state.exp.modules.length}));
      });
      var mDn = document.createElement('button');
      mDn.type = 'button';
      mDn.className = 'el-rail-move-btn';
      mDn.setAttribute('data-move-mod', mod.id);
      mDn.setAttribute('data-dir', 'down');
      mDn.title = uiText('Move "{title}" down', { title: modTitle });
      mDn.setAttribute('aria-label', uiText('Move station {title} down', { title: modTitle }));
      mDn.disabled = mIdx === state.exp.modules.length - 1;
      mDn.appendChild(Icons.icon('chevronDown', 12));
      mDn.addEventListener('click', function (e) {
        e.stopPropagation();
        mutate(function () { swapEntries(state.exp.modules, mIdx + 1, mIdx); }, { label: uiText('move station down') });
        restoreOutlineFocus('[data-move-mod="' + CSS.escape(mod.id) + '"][data-dir="down"]');
        announceOutline(uiText('Moved {title} to station {position} of {total}', {title: modTitle, position: mIdx + 2, total: state.exp.modules.length}));
      });
      modMove.appendChild(mUp);
      modMove.appendChild(mDn);
      head.appendChild(modMove);
    }
    outlineTabStops(state.selectedTarget.type === 'step' && (mod.steps || []).some(function (step) { return step.id === state.selectedTarget.stepId; }),
      [dotBtn, mUp, mDn]);
    outlineNames[mod.id] = function (title) {
      if (title === modTitle) return;
      modTitle = title;
      label.textContent = headBtn.title = title;
      toggleBtn.setAttribute('aria-label', isCollapsed ? uiText('Expand {title} ({steps})', { title: title, steps: stepCount })
        : uiText('Collapse {title} ({steps})', { title: title, steps: stepCount }));
      if (dotBtn) dotBtn.setAttribute('aria-label', uiText('Change station color') + ' · ' + title);
      if (mUp) {
        mUp.title = uiText('Move "{title}" up', { title: title });
        mUp.setAttribute('aria-label', uiText('Move station {title} up', { title: title }));
        mDn.title = uiText('Move "{title}" down', { title: title });
        mDn.setAttribute('aria-label', uiText('Move station {title} down', { title: title }));
      }
    };
    return { node: head, title: function () { return modTitle; } };
  }

  /* Dragging a station to another place, and a step to another place or station. */
  function wireOutlineDnD(group, mod, mIdx, titleOf) {
    group.draggable = true;
    group.addEventListener('dragstart', function (e) {
      if (e.target.closest('.el-step-line')) return;
      state.dragPayload = { kind: 'module', index: mIdx, modId: mod.id };
      e.dataTransfer.effectAllowed = 'move';
      try { e.dataTransfer.setData('text/plain', mod.id); } catch (_e) {}
      requestAnimationFrame(function () { group.classList.add('is-dragging'); });
    });
    group.addEventListener('dragend', function () {
      state.dragPayload = null;
      clearDragClasses(outlineModulesEl);
    });
    group.addEventListener('dragover', function (e) {
      if (!state.dragPayload) return;
      if (state.dragPayload.kind === 'module') {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        var rect = group.getBoundingClientRect();
        var after = (e.clientY - rect.top) > rect.height / 2;
        clearDragClasses(outlineModulesEl);
        group.classList.toggle('is-dragover-before', !after);
        group.classList.toggle('is-dragover-after', after);
        state.dragPayload.insertAfter = after;
        state.dragPayload.targetModIdx = mIdx;
      } else if (state.dragPayload.kind === 'step') {
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = 'move';
        var listEl = group.querySelector('.el-step-list');
        if (!listEl) return;
        outlineModulesEl.querySelectorAll('.el-drop-indicator').forEach(function (n) {
          if (n.parentElement !== listEl) n.remove();
        });
        var lines = Array.from(listEl.querySelectorAll(':scope > .el-step-line'));
        var insertIdx = lines.length;
        for (var li = 0; li < lines.length; li += 1) {
          var lRect = lines[li].getBoundingClientRect();
          if (e.clientY < lRect.top + lRect.height / 2) {
            insertIdx = li;
            break;
          }
        }
        var ind = ensureDropIndicator(listEl, 'is-step');
        if (insertIdx < lines.length) listEl.insertBefore(ind, lines[insertIdx]);
        else {
          var addBtnNode = listEl.querySelector(':scope > .el-quiet-add-step');
          if (addBtnNode) listEl.insertBefore(ind, addBtnNode);
          else listEl.appendChild(ind);
        }
        state.dragPayload.targetModId = mod.id;
        state.dragPayload.targetIdx = insertIdx;
      }
    });
    group.addEventListener('drop', function (e) {
      if (!state.dragPayload) return;
      e.preventDefault();
      e.stopPropagation();
      var dp = state.dragPayload;
      state.dragPayload = null;
      clearDragClasses(outlineModulesEl);
      if (dp.kind === 'module') {
        var from = dp.index;
        var targetIdx = dp.insertAfter ? mIdx + 1 : mIdx;
        if (from < targetIdx) targetIdx -= 1;
        if (from === targetIdx) return;
        animateReorder(outlineModulesEl, '[data-mod-id]', 'data-mod-id', function () {
          mutate(function () {
            var moved = state.exp.modules.splice(from, 1)[0];
            state.exp.modules.splice(targetIdx, 0, moved);
          }, { label: uiText('reorder station') });
        });
        announceOutline(uiText('Moved {title} to station {position} of {total}', { title: titleOf(), position: targetIdx + 1, total: state.exp.modules.length }));
      } else if (dp.kind === 'step') {
        var srcMod = state.exp.modules.find(function (m) { return m.id === dp.fromModId; });
        var destMod = state.exp.modules.find(function (m) { return m.id === (dp.targetModId || mod.id); });
        if (!srcMod || !destMod) return;
        if (srcMod.id !== destMod.id && srcMod.steps.length <= 1) {
          var srcTitle = Model.getLocalized(srcMod.title, state.editLang, state.exp.defaultLanguage) || uiText('Untitled station');
          showToast(uiText('Each station must keep at least one step. Add another step to "{station}" first.', { station: srcTitle }));
          return;
        }
        var destIdx = typeof dp.targetIdx === 'number' ? dp.targetIdx : destMod.steps.length;
        if (srcMod.id === destMod.id && dp.fromIdx < destIdx) destIdx -= 1;
        if (srcMod.id === destMod.id && dp.fromIdx === destIdx) return;
        var destTitle = Model.getLocalized(destMod.title, state.editLang, state.exp.defaultLanguage) || titleOf();
        animateReorder(outlineModulesEl, '[data-line-step-id]', 'data-line-step-id', function () {
          mutate(function () {
            var moved = srcMod.steps.splice(dp.fromIdx, 1)[0];
            destMod.steps.splice(destIdx, 0, moved);
            state.selectedTarget = { type: 'step', moduleId: destMod.id, stepId: moved.id };
          }, { label: uiText('move step') });
        });
        announceOutline(uiText('Moved step to position {position} in {station}', { position: destIdx + 1, station: destTitle }));
      }
    });
  }

  /* One step in the outline: its colour, title, status, results and move buttons. */
  function renderStepLine(mod, step, sIdx) {
    var active = state.selectedTarget.type === 'step' && state.selectedTarget.stepId === step.id;
    var cleanStepTitle = outlineStepTitle(step);
    var stepLine = document.createElement('div');
    stepLine.className = 'el-step-line' + (active ? ' is-active' : '');
    stepLine.dataset.lineStepId = step.id;
    var sbtn = document.createElement('button');
    stepLine.appendChild(sbtn);
    sbtn.dataset.stepId = step.id;
    if (active) sbtn.setAttribute('aria-current', 'step');
    sbtn.type = 'button';
    sbtn.className = 'el-step-row' + (active ? ' is-active' : '');
    if (canChange()) {
      stepLine.draggable = true;
      stepLine.addEventListener('dragstart', function (e) {
        e.stopPropagation();
        state.dragPayload = { kind: 'step', fromModId: mod.id, fromIdx: sIdx, stepId: step.id };
        e.dataTransfer.effectAllowed = 'move';
        try { e.dataTransfer.setData('text/plain', step.id); } catch (_e) {}
        requestAnimationFrame(function () { stepLine.classList.add('is-dragging'); });
      });
      stepLine.addEventListener('dragend', function () {
        state.dragPayload = null;
        clearDragClasses(outlineModulesEl);
      });
    }

    if (canChange()) {
      var sGrip = document.createElement('span');
      sGrip.className = 'el-step-grip';
      sGrip.setAttribute('aria-hidden', 'true');
      sGrip.title = uiText('Drag to reorder step');
      sGrip.appendChild(Icons.icon('grip', 12));
      sbtn.appendChild(sGrip);

      var stepDotBtn = document.createElement('button');
      stepDotBtn.type = 'button';
      stepDotBtn.className = 'el-dot-trigger is-step-dot' + (step.domain ? ' is-custom' : '');
      stepDotBtn.dataset.colorFor = 'step:' + step.id;
      stepDotBtn.title = academyUi ? uiText('builder.stepColorTip', { color: domainName(step.domain || 'inherit') }) : uiText('Change step color');
      stepDotBtn.setAttribute('aria-label', uiText('Change step color') + ' · ' + cleanStepTitle);
      stepDotBtn.setAttribute('aria-haspopup', 'menu');
      stepDotBtn.setAttribute('aria-expanded', 'false');
      var stepDotInner = document.createElement('span');
      stepDotInner.className = 'xped-domain-dot domain-' + Model.effectiveStepDomain(mod, step);
      stepDotBtn.appendChild(stepDotInner);
      stepDotBtn.addEventListener('click', function (ev) {
        ev.stopPropagation();
        openDomainColorMenu(stepDotBtn, step.domain || 'inherit', true, function (val) {
          mutate(function () {
            if (val === 'inherit') delete step.domain;
            else step.domain = val;
          }, { label: uiText('change step theme') });
        });
      });
      stepLine.insertBefore(stepDotBtn, sbtn);
    } else if (readOnlyView()) {
      // Reading only, the step keeps its colour in the outline, without the menu to change it.
      var shownDot = document.createElement('span');
      shownDot.className = 'el-dot-trigger is-step-dot is-shown' + (step.domain ? ' is-custom' : '');
      shownDot.setAttribute('aria-hidden', 'true');
      var shownInner = document.createElement('span');
      shownInner.className = 'xped-domain-dot domain-' + Model.effectiveStepDomain(mod, step);
      shownDot.appendChild(shownInner);
      stepLine.insertBefore(shownDot, sbtn);
    }

    var titleSpan = document.createElement('span');
    titleSpan.className = 'el-outline-item-text';
    titleSpan.setAttribute('translate', 'no');
    var titleText = document.createElement('span');
    titleText.className = 'el-step-title';
    titleText.dataset.outlineTitle = step.id;
    titleText.textContent = (sIdx + 1) + '. ' + cleanStepTitle;
    titleSpan.appendChild(titleText);
    var derivedStatus = Model.deriveStepContentState(step);
    sbtn.title = (sIdx + 1) + '. ' + cleanStepTitle + '\n' + uiText('Status: {status}', { status: statusName(derivedStatus) });
    if (outlineMetricsOn() && outlineResults?.totalSessions) {
      var metric = outlineResults.steps[step.id];
      if (metric) {
        var caption = document.createElement('small');
        caption.className = 'academy-builder-metric';
        var amount = metric.time ? academyUi.duration(metric.time.median, 'compact') + ' · ' : '';
        var percent = academyUi.percent(100 * metric.reached / outlineResults.totalSessions);
        caption.textContent = amount + uiText('builder.reached', { percent: percent });
        titleSpan.appendChild(caption);
      }
    }
    sbtn.appendChild(titleSpan);

    if (canChange() && (mod.steps || []).length > 1) {
      var stepMove = document.createElement('span');
      stepMove.className = 'el-rail-move';
      var sUp = document.createElement('button');
      sUp.type = 'button';
      sUp.className = 'el-rail-move-btn';
      sUp.setAttribute('data-move-step', step.id);
      sUp.setAttribute('data-dir', 'up');
      sUp.title = uiText('Move "{title}" up', { title: cleanStepTitle });
      sUp.setAttribute('aria-label', uiText('Move step {title} up', { title: cleanStepTitle }));
      sUp.disabled = sIdx === 0;
      sUp.appendChild(Icons.icon('chevronUp', 12));
      sUp.addEventListener('click', function (e) {
        e.stopPropagation();
        mutate(function () { swapEntries(mod.steps, sIdx - 1, sIdx); }, { label: uiText('move step up') });
        restoreOutlineFocus('[data-move-step="' + CSS.escape(step.id) + '"][data-dir="up"]');
        announceOutline(uiText('Moved {title} to step {position} of {total}', {title: cleanStepTitle, position: sIdx, total: mod.steps.length}));
      });
      var sDn = document.createElement('button');
      sDn.type = 'button';
      sDn.className = 'el-rail-move-btn';
      sDn.setAttribute('data-move-step', step.id);
      sDn.setAttribute('data-dir', 'down');
      sDn.title = uiText('Move "{title}" down', { title: cleanStepTitle });
      sDn.setAttribute('aria-label', uiText('Move step {title} down', { title: cleanStepTitle }));
      sDn.disabled = sIdx === mod.steps.length - 1;
      sDn.appendChild(Icons.icon('chevronDown', 12));
      sDn.addEventListener('click', function (e) {
        e.stopPropagation();
        mutate(function () { swapEntries(mod.steps, sIdx + 1, sIdx); }, { label: uiText('move step down') });
        restoreOutlineFocus('[data-move-step="' + CSS.escape(step.id) + '"][data-dir="down"]');
        announceOutline(uiText('Moved {title} to step {position} of {total}', {title: cleanStepTitle, position: sIdx + 2, total: mod.steps.length}));
      });
      stepMove.appendChild(sUp);
      stepMove.appendChild(sDn);
      stepLine.appendChild(stepMove);
    }

    if (step.authorNotes && step.authorNotes.trim()) {
      var noteIco = Icons.icon('note', academyUi ? 17 : 13);
      noteIco.classList.add('el-note-icon');
      if (academyUi) {
        noteIco.removeAttribute('aria-hidden');
        noteIco.setAttribute('role', 'img');
        noteIco.dataset.academyTip = document.getElementById('el-notes-icon').nextElementSibling.textContent;
        noteIco.setAttribute('aria-label', noteIco.dataset.academyTip);
      }
      sbtn.appendChild(noteIco);
    }
    if (!academyUi || derivedStatus !== 'draft') {
      var stDot = document.createElement('span');
      stDot.className = 'el-status-dot status-' + derivedStatus;
      stDot.title = uiText('Status: {status}', { status: statusName(derivedStatus) });
      stDot.setAttribute('role', 'img');
      stDot.setAttribute('aria-label', stDot.title);
      sbtn.appendChild(stDot);
    }
    // Jumps exist for people on their own; a presentation has none to repair, so it shows no warning for them.
    var missingOption = academyUi && (step.branching || []).some(function (rule) { return missingJumpOption(step, rule); });
    if (courseHas('zelf') && (missingOption || (step.branching || []).some(function (rule) { return !mod.steps.some(function (candidate) { return candidate.id === rule.targetStepId; }); }))) {
      var broken = Icons.icon('alertCircle', 14);
      broken.setAttribute('aria-hidden', 'false');
      broken.setAttribute('role', 'img');
      broken.setAttribute('aria-label', missingOption ? uiText('builder.jumpOptionMissing') : uiText('Jump destination missing'));
      sbtn.appendChild(broken);
    }

    outlineTabStops(active, [stepDotBtn, sUp, sDn]);
    outlineNames[step.id] = function (title) {
      if (title === cleanStepTitle) return;
      cleanStepTitle = title;
      titleText.textContent = (sIdx + 1) + '. ' + title;
      sbtn.title = titleText.textContent + '\n' + uiText('Status: {status}', { status: statusName(derivedStatus) });
      if (stepDotBtn) stepDotBtn.setAttribute('aria-label', uiText('Change step color') + ' · ' + title);
      if (sUp) {
        sUp.title = uiText('Move "{title}" up', { title: title });
        sUp.setAttribute('aria-label', uiText('Move step {title} up', { title: title }));
        sDn.title = uiText('Move "{title}" down', { title: title });
        sDn.setAttribute('aria-label', uiText('Move step {title} down', { title: title }));
      }
    };
    sbtn.addEventListener('click', function () {
      state.selectedTarget = { type: 'step', moduleId: mod.id, stepId: step.id };
      state.selectedBlockId = (step.blocks && step.blocks[0]) ? step.blocks[0].id : '';
      renderAll();
    });
    return stepLine;
  }

  /* ---- Live reading estimate ---- */
  function updateReadabilityCue() {
    var pair = currentModuleAndStep();
    if (!pair.step) return;
    readabilityBarEl.textContent = '';
    // Reading time belongs to people who read on their own; in a presentation the presenter sets the pace.
    if (courseHas('zelf')) {
      var report = Model.analyzeStepReadability(pair.step, state.editLang, state.exp.defaultLanguage);
      var left = document.createElement('span');
      var readEst = report.seconds >= 60 ? (Math.round(report.seconds / 60) + uiText(' min read')) : (report.seconds + uiText(' sec read'));
      var optTxt = report.optionalWords ? (' (+' + report.optionalWords + uiText(' optional in sources/transcripts)')) : '';
      left.textContent = report.words + uiText(' words · ~') + readEst + optTxt;
      readabilityBarEl.appendChild(left);
    }
    scheduleBeamerCheck(pair);
  }

  /* ---- Beamer: the same slides as the presenter, measured while the author works ---- */
  var SlideView = window.XpedSlideView;
  var beamerLang = '';
  var beamerSlides = SlideView && SlideView.create({
    uiText: uiText,
    lang: function () { return beamerLang || state.editLang; },
    courseLang: function () { return state.exp.defaultLanguage || 'nl'; },
    // Profile slides read the course notice separately from the step and lobby.
    course: function () {
      return academyUi && state.mode === 'preview' && state.exp ? window.XpedTranslation.preview(state.exp) : state.exp;
    },
    assetUrl: assetUrl,
    setMediaSource: setMediaSource,
  });
  var beamerCheckTimer;
  var beamerCheckHost;
  var beamerPictures = SlideView && SlideView.preloader(function (img, url) { setMediaSource(img, url, true); });

  function beamerSlide(mod, step) {
    return Object.assign({}, step, {
      moduleId: mod.id, stepIndex: mod.steps.indexOf(step), stationSize: mod.steps.length,
      domain: Model.effectiveStepDomain(mod, step),
      // A visual that is still a brief does not exist for an audience.
      blocks: (step.blocks || []).filter(function (block) {
        return block.type !== 'custom_visual' || (block.data.preset || 'placeholder') !== 'placeholder';
      }),
    });
  }
  function beamerView(resultsVisible) {
    return { session: { resultsVisible: !!resultsVisible }, aggregates: {}, spotlightAnswer: null };
  }

  function scheduleBeamerCheck(pair) {
    if (!beamerSlides || !courseHas('live')) return;
    clearTimeout(beamerCheckTimer);
    var note = document.createElement('span');
    note.className = 'el-beamer-fit';
    note.setAttribute('role', 'status');
    readabilityBarEl.appendChild(note);
    beamerCheckTimer = setTimeout(function () {
      if (!note.isConnected || state.mode !== 'edit') return;
      var parts = measureBeamer(pair);
      note.textContent = parts.length > 1 ? uiText('builder.beamerParts', { count: parts.length }) : uiText('builder.beamerFits');
      note.classList.toggle('is-split', parts.length > 1);
      if (parts.length < 2 || !canChange()) return;
      var split = document.createElement('button');
      split.type = 'button';
      split.className = 'el-btn el-btn-sm';
      split.textContent = uiText('builder.splitSlide');
      split.addEventListener('click', function () { splitStep(pair, parts); });
      note.after(split);
    }, 500);
  }

  // The block ids shown on each screen this step needs.
  // A hidden beamer of 1280 × 720, the narrowest a beamer gets, for measuring what fits.
  function measureHost() {
    if (!beamerCheckHost) {
      beamerCheckHost = document.createElement('div');
      beamerCheckHost.className = 'el-beamer-measure';
      beamerCheckHost.setAttribute('data-canvas-width', '');
      beamerCheckHost.setAttribute('aria-hidden', 'true');
      beamerCheckHost.inert = true;
      document.body.appendChild(beamerCheckHost);
    }
    return beamerCheckHost;
  }
  function measureBeamer(pair) {
    beamerLang = '';
    var mounted = SlideView.mount(measureHost());
    var node = beamerSlides.renderSlide(beamerSlide(pair.mod, pair.step), beamerView(false));
    mounted.show(node);
    var parts = node.partIds();
    mounted.destroy();
    beamerCheckHost.replaceChildren();
    return parts;
  }

  // Makes every screen a step of its own. Questions keep their id, so their answers stay.
  function splitStep(pair, parts) {
    mutate(function () {
      var steps = pair.mod.steps;
      var at = steps.indexOf(pair.step);
      var blocks = pair.step.blocks;
      var moved = parts.slice(1).map(function (ids, index) {
        var extra = Model.createStep();
        ['domain', 'slideLayout', 'slideRatio', 'titleAlign', 'status'].forEach(function (key) {
          if (pair.step[key]) extra[key] = pair.step[key];
        });
        extra.title = numbered(pair.step.title, index + 2, parts.length);
        extra.blocks = blocks.filter(function (block) { return ids.includes(block.id); });
        return extra;
      });
      var gone = new Set(moved.flatMap(function (step) { return step.blocks; }));
      pair.step.title = numbered(pair.step.title, 1, parts.length);
      pair.step.blocks = blocks.filter(function (block) { return !gone.has(block); });
      steps.splice.apply(steps, [at + 1, 0].concat(moved));
    }, { label: uiText('builder.splitSlide') });
    showToast(uiText('builder.slideSplit', { count: parts.length }));
    function numbered(title, n, total) {
      return Object.fromEntries(Object.entries(title || {}).map(function (entry) {
        return [entry[0], typeof entry[1] === 'string' && entry[1] ? entry[1] + ' (' + n + '/' + total + ')' : entry[1]];
      }));
    }
  }

  function stepStatusField(step) {
    return fieldSelect(uiText('Content Status'), Model.deriveStepContentState(step), ['empty', 'draft', 'review', 'ready'].map(function (status) {
      return [status, statusName(status)];
    }), function (v) { mutate(function () { step.status = v; }, { label: uiText('change step status') }); });
  }

  /* ---- Everything about one step in one dialog, opened above the canvas ---- */
  var stepDialog = document.getElementById('ac-step-dialog');
  var stepDialogBody = document.getElementById('ac-step-dialog-body');
  /* The line above Klaar shows once the settings are read to the end. Until then the settings fade out under the space
     above Klaar, so a section's own line never stands right above it as a second line. */
  var stepDialogScroller = stepDialog && stepDialog.querySelector('.el-dialog-body');
  function markStepDialogEnd() {
    var scroller = stepDialogScroller;
    scroller.classList.toggle('is-at-end', scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2);
  }
  if (stepDialogScroller) {
    stepDialogScroller.addEventListener('scroll', markStepDialogEnd, { passive: true });
    if (window.ResizeObserver) {
      var stepDialogSize = new ResizeObserver(markStepDialogEnd);
      stepDialogSize.observe(stepDialogScroller);
      stepDialogSize.observe(stepDialogBody);
    }
  }
  function renderStepTools() {
    if (!stepDialog) return;
    var pair = currentModuleAndStep();
    var tools = document.getElementById('ac-step-tools');
    tools.hidden = !pair.step || state.selectedTarget.type !== 'step' || !canEditStructure();
    // Reading only, the step's settings can still be opened and read; deleting it waits for the editing turn.
    stepDeleteBtn.hidden = !canChange();
    // The only step of a station stays; the button says why on hover and focus.
    var sole = !!pair.mod && (pair.mod.steps || []).length <= 1;
    if (sole) stepDeleteBtn.setAttribute('aria-disabled', 'true');
    else stepDeleteBtn.removeAttribute('aria-disabled');
    stepDeleteBtn.dataset.academyTip = sole ? soleStepText() : uiText('Delete Step');
    if (stepDialog.open) renderStepDialog();
  }
  function renderStepDialog() {
    var pair = currentModuleAndStep();
    if (!pair.step) { stepDialog.close(); return; }
    // Drawing the dialog again keeps the place of the keyboard.
    var focusable = 'button, input, textarea, select, summary';
    var at = Array.from(stepDialogBody.querySelectorAll(focusable)).indexOf(document.activeElement);
    stepDialogBody.replaceChildren();
    document.getElementById('ac-step-dialog-name').textContent = Model.getLocalized(pair.step.title, state.editLang, state.exp.defaultLanguage) || uiText('Step');
    function section(title) {
      var box = document.createElement('section');
      var heading = document.createElement('h3');
      heading.textContent = title;
      box.appendChild(heading);
      stepDialogBody.appendChild(box);
      return box;
    }
    // A course that is only followed on its own has no beamer, speaker notes or phone in the room: only its status.
    if (courseHas('live')) buildLiveStepSettings(pair, section);
    // Settings for the whole course, such as comments on steps, are on the course page.
    section(uiText('builder.stepStatus')).appendChild(stepStatusField(pair.step));
    if (readOnlyView()) lockForReading(stepDialogBody, true);
    if (at >= 0) Array.from(stepDialogBody.querySelectorAll(focusable))[at]?.focus();
  }
  // The beamer layout, the way to the speaker notes and the text on the participants' phones.
  function buildLiveStepSettings(pair, section) {
    if (beamerSlides) section(uiText('builder.beamerSettings')).appendChild(buildBeamerSettings(pair.step));
    // Speaker notes have one place: below the slide. The dialog leads there.
    var notesDrawer = document.getElementById('el-presenter-notes-drawer');
    var notes = section(notesDrawer.querySelector('summary > span').textContent.trim());
    var notesHelp = document.createElement('p');
    notesHelp.className = 'xped-caption';
    notesHelp.textContent = uiText('builder.notesBelowSlide');
    var toNotes = document.createElement('button');
    toNotes.type = 'button';
    toNotes.className = 'el-btn el-btn-sm';
    // The notes can be read without the editing turn as well.
    toNotes.dataset.reading = '';
    toNotes.textContent = uiText('builder.openNotes');
    toNotes.addEventListener('click', function () {
      // The dialog gives the keyboard back to its button when it closes; the notes take it after that.
      function focusNotes() {
        presenterNotesEl.scrollIntoView({ block: 'center', behavior: ux.prefersReducedMotion() ? 'auto' : 'smooth' });
        presenterNotesEl.focus({ preventScroll: true });
      }
      stepDialog.addEventListener('close', function () {
        selectPane('canvas');
        notesDrawer.open = true;
        // While the dialog fades out the page behind it cannot take the keyboard yet.
        var fading = typeof stepDialog.getAnimations === 'function' ? stepDialog.getAnimations() : [];
        Promise.allSettled(fading.map(function (animation) { return animation.finished; })).then(function () {
          requestAnimationFrame(focusNotes);
        });
      }, { once: true });
      stepDialog.close();
    });
    notes.append(notesHelp, toNotes);
    var phone = section(uiText('builder.phoneText'));
    var phoneField = fieldText(uiText('builder.phoneTextHelp'), (pair.step.phoneText || {})[state.editLang] || '', function (value) {
      mutate(function () { pair.step.phoneText = Model.setLocalized(pair.step.phoneText, state.editLang, value); }, { recordUndo: false, rerender: false });
    }, true, '', Model.LIMITS.step.phoneText, pair.step.phoneText);
    phoneField.querySelector('label').className = 'xped-caption';
    phoneField.querySelector('textarea').setAttribute('aria-label', uiText('builder.phoneText'));
    phone.appendChild(phoneField);
  }
  // Deleting this step, next to its settings.
  var stepDeleteBtn = document.createElement('button');
  if (stepDialog) {
    document.getElementById('ac-step-settings').prepend(Icons.icon('sliders', 16));
    document.getElementById('ac-step-settings').addEventListener('click', function () { renderStepDialog(); stepDialog.showModal(); });
    document.getElementById('ac-step-done').addEventListener('click', function () { stepDialog.close(); });
    stepDeleteBtn.type = 'button';
    stepDeleteBtn.id = 'ac-step-delete';
    stepDeleteBtn.className = 'el-btn el-btn-sm el-btn-danger ac-step-delete';
    stepDeleteBtn.setAttribute('aria-label', uiText('Delete Step'));
    stepDeleteBtn.appendChild(Icons.icon('trash', 16));
    stepDeleteBtn.addEventListener('click', function (event) {
      // The second click of a double click would delete the next step as well.
      if (event.detail > 1 || stepDeleteBtn.getAttribute('aria-disabled') === 'true') return;
      var pair = currentModuleAndStep();
      if (!pair.step) return;
      deleteStep(pair.mod.id, pair.step.id, function () {
        (stepDeleteBtn.getAttribute('aria-disabled') === 'true' ? document.getElementById('ac-step-settings') : stepDeleteBtn).focus();
      });
    });
    document.getElementById('ac-step-tools').appendChild(stepDeleteBtn);
  }

  function buildBeamerSettings(step) {
    var group = document.createElement('div');
    group.className = 'el-beamer-settings';
    // The slide in the editor keeps its own layout, so the author learns where these settings show.
    var onlyBeamer = document.createElement('p');
    onlyBeamer.className = 'ac-notice';
    onlyBeamer.dataset.tone = 'warning';
    onlyBeamer.textContent = uiText('builder.beamerOnly');
    group.appendChild(onlyBeamer);
    function choices(label, key, fallback, entries) {
      group.appendChild(choiceRow(label, step[key] || fallback, entries.map(function (entry) {
        if (key !== 'slideLayout') return entry;
        var sketch = document.createElement('span');
        sketch.className = 'el-slide-sketch is-' + entry[0];
        sketch.setAttribute('aria-hidden', 'true');
        sketch.append(document.createElement('i'), document.createElement('i'), document.createElement('i'));
        return [entry[0], entry[1], sketch];
      }), function (value) {
        mutate(function () {
          if (value === fallback) delete step[key];
          else step[key] = value;
        }, { label: uiText('builder.beamerSettings') });
      }));
    }
    choices(uiText('builder.slideLayout'), 'slideLayout', 'standard', [
      ['standard', uiText('builder.layoutStacked')], ['hero-split', uiText('builder.layoutSplit')], ['poll-focus', uiText('builder.layoutQuestion')],
    ]);
    if (step.slideLayout === 'hero-split') {
      choices(uiText('builder.slideRatio'), 'slideRatio', 'even', [
        ['text', uiText('builder.ratioText')], ['even', uiText('builder.ratioEven')], ['media', uiText('builder.ratioMedia')],
      ]);
    }
    choices(uiText('builder.titleAlign'), 'titleAlign', 'left', [
      ['left', uiText('builder.alignLeft')], ['center', uiText('builder.alignCenter')],
    ]);
    return group;
  }

  /* ---- Center Live Stage (Direct-On-Canvas Editing!) ---- */
  function makeInsertSlot(insertIdx, labelText) {
    var slot = document.createElement('div');
    slot.className = 'el-insert-slot';
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.setAttribute('aria-label', labelText || uiText('Add block here'));
    btn.appendChild(Icons.icon('plus', 12));
    btn.appendChild(document.createTextNode(uiText('Add block')));
    btn.addEventListener('click', function (e) {
      e.stopPropagation();
      state.insertBlockAt = insertIdx;
      openBlockPicker();
    });
    slot.appendChild(btn);
    return slot;
  }

  /* Typing on the slide shows at once in the settings, without drawing the panel again on every key. Returns
     whether the panel shows this text. A field of the settings waits until the typing pauses or the author leaves
     the slide: a new value in a field cuts the browser's undo of what is being typed into single letters. */
  var fieldsBehind = new Map();
  function syncInspectorField(name, value, localized) {
    var key = CSS.escape(name);
    var shown = inspectorBodyEl.querySelectorAll('[data-sync="' + key + '"], [data-field-key="' + key + '"]');
    shown.forEach(function (node) {
      if (node.matches('.el-option-context')) showOptionText(node, localized, state.editLang);
      else fieldsBehind.set(node, { value: value, localized: localized });
    });
    return shown.length > 0;
  }
  function fillFieldsBehind() {
    fieldsBehind.forEach(function (text, node) {
      if (node === document.activeElement) return;
      if (node.value !== text.value) node.value = text.value;
      // The bold and coloured words of the text belong to what was typed last.
      if (node.followText) node.followText(text.localized);
    });
    fieldsBehind.clear();
  }
  canvasCardEl.addEventListener('focusout', fillFieldsBehind);
  /* The same names elsewhere in the panel, such as on its buttons, follow once typing pauses. Somebody working in
     the panel keeps their place: then it follows when they leave it. */
  var inspectorFollowTimer = 0;
  var inspectorBehind = false;
  function followInInspector() {
    clearTimeout(inspectorFollowTimer);
    inspectorFollowTimer = setTimeout(function () {
      fillFieldsBehind();
      if (!state.exp || state.mode !== 'edit') return;
      if (inspectorBodyEl.contains(document.activeElement)) inspectorBehind = true;
      else renderInspector();
    }, 800);
  }
  inspectorBodyEl.addEventListener('focusout', function () {
    if (!inspectorBehind) return;
    inspectorBehind = false;
    followInInspector();
  });
  function syncKey(node, name) {
    var input = node.querySelector('input, textarea');
    if (input) input.dataset.sync = name;
    return node;
  }

  /* What the editor does for the actions a slide reports, and for a video link, which it checks before keeping
     it. Blocks.INLINE_EDIT names every field a slide reports and how each text is kept. */
  var INLINE_HANDLERS = {
    percentage: function (blk, value) {
      mutate(function () { blk.data.percentage = value; }, { recordUndo: false, rerender: false });
      syncInspectorField('percentage', String(value));
      followInInspector();
    },
    addOption: function (blk) {
      mutate(function () {
        blk.data.options.push({ id: Model.uid('opt'), label: Model.loc('Nieuwe optie', 'New option', 'Neue Option'), isCorrect: false, feedback: Model.loc('', '', '') });
      }, { label: uiText('add option') });
    },
    addPin: function (blk, val) {
      var palette = Model.HOTSPOT_PIN_COLORS || [{ hex: '#0072CE' }];
      var nextColor = palette[(blk.data.pins || []).length % palette.length].hex;
      var newPinId = Model.uid('opt');
      mutate(function () {
        blk.data.pins.push({
          id: newPinId,
          label: Model.loc('Punt ' + (blk.data.pins.length + 1), 'Point ' + (blk.data.pins.length + 1), 'Punkt ' + (blk.data.pins.length + 1)),
          detail: Model.loc('', '', ''),
          x: val.x,
          y: val.y,
          color: nextColor,
        });
        state.selectedPinId = newPinId;
      }, { label: uiText('add hotspot pin') });
      showToast(uiText('Hotspot pin placed — edit its title, color, and explanation in Settings.'));
    },
    freeform: function (blk, val) {
      if (!val) return;
      mutate(function () {
        blk.data.posX = Math.max(4, Math.min(96, Number(val.posX) || 50));
        blk.data.posY = Math.max(6, Math.min(94, Number(val.posY) || 50));
        blk.data.widthPct = Math.max(15, Math.min(95, Number(val.widthPct) || 38));
      }, { label: uiText('move image'), skipCanvas: true });
    },
    movePin: function (blk, val) {
      if (!val || !val.id) return;
      var targetPin = (blk.data.pins || []).find(function (p) { return p.id === val.id; });
      if (targetPin) {
        mutate(function () {
          targetPin.x = val.x;
          targetPin.y = val.y;
          state.selectedPinId = targetPin.id;
        }, { label: uiText('move hotspot pin') });
        if (val.keyboard) canvasCardEl.querySelector('[data-pin-id="' + CSS.escape(val.id) + '"]')?.focus({preventScroll:true});
      }
    },
    selectPin: function (blk, val) {
      state.selectedPinId = val || '';
      if (state.selectedBlockId === blk.id && state.inspectorTab === 'block') {
        renderInspector();
      }
    },
    'style:': function (blk, val, styleKey) {
      mutate(function () {
        blk.settings.textStyles = Object.assign({}, blk.settings.textStyles, { [styleKey]: val });
      }, { label: uiText('change text style') });
      canvasCardEl.querySelector('[data-block-id="' + CSS.escape(blk.id) + '"] [data-format-field="' + CSS.escape(styleKey) + '"]')?.focus();
    },
    'factorDomain:': function (blk, val, id) {
      var factor = (blk.data.factors || []).find(function (entry) { return entry.id === id; });
      if (factor) mutate(function () { factor.domain = val; }, { label: academyUi ? uiText('balanceItems.changeGroup') : 'change factor color' });
    },
    'factorWeight:': function (blk, val, id) {
      var factor = (blk.data.factors || []).find(function (entry) { return entry.id === id; });
      if (factor) mutate(function () { factor.weight = Math.max(1, Math.min(5, parseInt(val, 10) || 1)); }, { label: uiText('change factor weight') });
    },
    videoUrl: function (blk, val) {
      var parsedV = Model.parseVideoUrl(val);
      if (!parsedV.embedUrl) {
        var videoInput = academyUi && canvasCardEl.querySelector('[data-block-id="' + CSS.escape(blk.id) + '"] .el-video-inline-row input');
        if (videoInput) fieldProblem(videoInput, uiText('builder.videoLinkInvalid'));
        else showToast(parsedV.error || uiText('Paste a valid YouTube or Vimeo link.'), 'error');
        return;
      }
      mutate(function () {
        blk.data.url = val;
        blk.data.provider = parsedV.provider || '';
        blk.data.videoId = parsedV.videoId || '';
        blk.data.embedUrl = parsedV.embedUrl || '';
        if (parsedV.startSeconds !== null && !blk.data.startSeconds) blk.data.startSeconds = parsedV.startSeconds;
      }, { label: uiText('embed video') });
    },
  };

  /* A change made on the slide. Texts are kept where Blocks.inlineTarget says, cut at the length the server
     keeps; typing a text of the block itself turns an empty step into a draft. */
  function handleBlockInlineEdit(blk, field, val) {
    var place = Blocks.inlineField(field);
    if (place.entry.action) {
      registryEntry(INLINE_HANDLERS, place.name)(blk, val, place.id);
      return;
    }
    if (typeof val === 'string') val = keepWithin(val, Blocks.inlineLimit(blk.type, field));
    if (place.entry.checked) {
      registryEntry(INLINE_HANDLERS, place.name)(blk, val);
      return;
    }
    var target = Blocks.inlineTarget(blk, field);
    if (!target) return;
    mutate(function () {
      Blocks.writeInlineText(target, val, state.editLang);
      if (academyUi && blk.type === 'stat_highlight' && field === 'value') {
        syncFigure(blk, val);
      }
      var pair = target.own && currentModuleAndStep();
      if (pair && pair.step && pair.step.status === 'empty' && String(val || '').trim()) {
        pair.step.status = 'draft';
      }
    }, { recordUndo: false, rerender: false });
    // The block's own texts have a field only in its own settings: another tab may use the same name.
    var inSettings = target.sync || (target.own && state.inspectorTab === 'block' && state.selectedBlockId === blk.id);
    if (inSettings && syncInspectorField(field, val, target.owner[target.key])) followInInspector();
  }

  // The block stays in this editor tab. Pasting gives the copy its own identity and answer history.
  var copiedBlock = null;
  var MAX_BLOCKS_PER_STEP = 25;
  function hasRoomForBlock(step) {
    if (!academyUi || step.blocks.length < MAX_BLOCKS_PER_STEP) return true;
    showToast(uiText('builder.blockLimit', { max: MAX_BLOCKS_PER_STEP }), 'error');
    return false;
  }
  function copySelectedBlock() {
    var block = currentBlock();
    if (!block || !canChange()) return;
    copiedBlock = clone(block);
    addPasteActions();
    var notice = showToast(uiText('builder.blockCopied'));
    var paste = canvasCardEl.querySelector('.el-add-block-row .el-paste-block');
    if (notice && paste) {
      var box = paste.getBoundingClientRect();
      var message = notice.getBoundingClientRect();
      if (box.bottom > message.top && box.top < message.bottom) notice.classList.add('el-above-paste');
    }
  }
  function addPasteActions() {
    var stack = canvasCardEl.querySelector('.xped-blocks-stack');
    if (!copiedBlock || !canChange() || !stack || stack.querySelector('.el-paste-block')) return;
    var row = stack.querySelector(':scope > .el-add-block-row');
    if (!row) {
      row = document.createElement('div');
      row.className = 'el-add-block-row';
      stack.appendChild(row);
    }
    // The permanent action at the bottom also works on empty steps and on touchscreens.
    var places = Array.from(stack.querySelectorAll(':scope > .el-insert-slot'));
    places.concat(row).forEach(function (place, index) {
      var paste = document.createElement('button');
      paste.type = 'button';
      paste.className = place === row ? 'el-paste-block el-btn' : 'el-paste-block';
      paste.append(Icons.icon('paste', 15), document.createTextNode(place === row ? uiText('builder.pasteBlock') : uiText('builder.pasteHere')));
      paste.addEventListener('click', function () { insertBlockCopy(copiedBlock, index, true); });
      place.appendChild(paste);
    });
  }
  function insertBlockCopy(block, index, paste) {
    var step = currentModuleAndStep().step;
    if (!step || !block || !canChange() || !hasRoomForBlock(step)) return;
    var copy = clone(block);
    copy.id = Model.uid('blk');
    if (!mutate(function () {
      step.blocks.splice(index, 0, copy);
      state.selectedBlockId = copy.id;
      if (academyUi) {
        state.inspectorTab = 'block';
        if (step.status === 'empty') step.status = 'draft';
      } else state.focusBlockAfterRender = copy.id;
    }, { label: paste ? uiText('builder.pasteBlockChange') : uiText('duplicate block') }) || !academyUi) return;
    // Leave the keyboard on the new block, so Cmd/Ctrl+Z undoes the insertion before typing begins.
    selectPane('canvas');
    var wrap = canvasCardEl.querySelector('[data-wrap-block-id="' + CSS.escape(copy.id) + '"]');
    if (wrap) {
      wrap.tabIndex = -1;
      wrap.focus({ preventScroll: true });
      wrap.scrollIntoView({ block: 'center', behavior: ux.prefersReducedMotion() ? 'auto' : 'smooth' });
    }
    var change = state.undoStack[state.undoStack.length - 1];
    showToast(paste ? uiText('builder.blockPasted') : uiText('builder.blockDuplicated'), function () {
      if (!canChange()) return;
      if (state.undoStack[state.undoStack.length - 1] === change) performUndo();
      else showToast(uiText('builder.moreEdits'));
    });
  }

  // Closing the inspector gives this block more room. A different selection opens its own settings.
  var collapsedBlockId = '';
  var narrowEditor = academyUi && window.matchMedia('(max-width: 920px)');
  function syncBlockProperties() {
    if (!academyUi) return;
    var toggle = canvasCardEl.querySelector('.el-block-properties');
    if (!toggle || collapsedBlockId !== state.selectedBlockId || state.inspectorTab !== 'block' || narrowEditor.matches) collapsedBlockId = '';
    workspace.classList.toggle('is-inspector-collapsed', !!collapsedBlockId);
    if (!toggle) return;
    var open = state.inspectorTab === 'block' && !collapsedBlockId && (!narrowEditor.matches || workspace.dataset.pane === 'inspector');
    toggle.setAttribute('aria-pressed', String(open));
    toggle.dataset.academyTip = open ? uiText('builder.closeBlockSettings') : uiText('builder.openBlockSettings');
  }
  if (narrowEditor) narrowEditor.addEventListener('change', syncBlockProperties);

  function buildBlockToolbar(pair, blk, bIdx) {
    var bar = document.createElement('div');
    bar.className = 'el-block-toolbar';
    var handle = document.createElement('span');
    handle.className = 'el-block-drag-handle';
    handle.title = uiText('Drag to reorder block');
    handle.setAttribute('aria-hidden', 'true');
    handle.appendChild(Icons.icon('grip', 13));
    bar.appendChild(handle);
    var properties = document.createElement('button');
    properties.type = 'button';
    properties.className = 'el-block-properties';
    if (academyUi) properties.setAttribute('aria-controls', 'el-inspector');
    else properties.title = uiText('Block properties');
    properties.setAttribute('aria-label', uiText('Block properties'));
    properties.setAttribute('aria-pressed', String(state.inspectorTab === 'block'));
    properties.appendChild(Icons.icon('sliders', 14));
    properties.addEventListener('click', function () {
      if (academyUi && properties.getAttribute('aria-pressed') === 'true' && !narrowEditor.matches) {
        collapsedBlockId = blk.id;
        selectPane('canvas');
        properties.focus({ preventScroll: true });
        return;
      }
      state.inspectorTab = 'block';
      properties.setAttribute('aria-pressed', 'true');
      renderInspector();
      selectPane('inspector');
      var heading = inspectorBodyEl.querySelector('.el-insp-section-title');
      if (heading) { heading.tabIndex = -1; heading.focus(); }
    });
    bar.appendChild(properties);
    [
      {
        ic: 'chevronUp',
        title: uiText('Move block up'),
        dis: bIdx === 0,
        fn: function () {
          var liveIdx = (pair.step.blocks || []).findIndex(function (b) { return b.id === state.selectedBlockId; });
          if (liveIdx <= 0) return;
          mutate(function () { swapEntries(pair.step.blocks, liveIdx - 1, liveIdx); }, { label: uiText('move block up') });
        },
      },
      {
        ic: 'chevronDown',
        title: uiText('Move block down'),
        dis: bIdx === pair.step.blocks.length - 1,
        fn: function () {
          var liveIdx = (pair.step.blocks || []).findIndex(function (b) { return b.id === state.selectedBlockId; });
          if (liveIdx < 0 || liveIdx >= pair.step.blocks.length - 1) return;
          mutate(function () { swapEntries(pair.step.blocks, liveIdx + 1, liveIdx); }, { label: uiText('move block down') });
        },
      },
      academyUi && {
        ic: 'copy', title: uiText('builder.copyBlock'), fn: copySelectedBlock,
      },
      {
        ic: academyUi ? 'duplicate' : 'copy',
        title: uiText('Duplicate block'),
        fn: function () {
          var liveIdx = (pair.step.blocks || []).findIndex(function (b) { return b.id === state.selectedBlockId; });
          if (liveIdx < 0) return;
          insertBlockCopy(pair.step.blocks[liveIdx], liveIdx + 1, false);
        },
      },
      {
        ic: 'trash',
        title: uiText('Delete block'),
        fn: async function () {
          var chosen = currentBlock();
          if (!chosen || !await answersMayGo([chosen], 'block')) return;
          // A save from elsewhere may have replaced the course while the question was open.
          var place = blockPlace(chosen.id);
          if (!place) return;
          var liveIdx = place.index;
          var removed = clone(place.step.blocks[liveIdx]);
          var targetModId = place.mod.id;
          var targetStepId = place.step.id;
          var nextBlock = place.step.blocks[liveIdx + 1] || place.step.blocks[liveIdx - 1];
          if (!mutate(function () {
            place.step.blocks.splice(liveIdx, 1);
            state.selectedBlockId = '';
          }, { label: uiText('delete block') })) return;
          // The keyboard continues at the next block, or at adding one.
          var nextWrap = nextBlock && canvasCardEl.querySelector('[data-wrap-block-id="' + CSS.escape(nextBlock.id) + '"]');
          if (nextWrap) nextWrap.tabIndex = -1;
          (nextWrap || canvasCardEl.querySelector('.el-add-block-row button'))?.focus();
          // UX-020: Scoped undo re-inserts only the deleted block without clobbering later edits
          showToast(uiText('Block deleted.'), function () {
            var m = (state.exp.modules || []).find(function (x) { return x.id === targetModId; });
            var s = m && (m.steps || []).find(function (x) { return x.id === targetStepId; });
            if (!s || blockPlace(removed.id)) return;
            mutate(function () {
              var ins = Math.min(liveIdx, s.blocks.length);
              s.blocks.splice(ins, 0, removed);
              state.selectedTarget = { type: 'step', moduleId: targetModId, stepId: targetStepId };
              state.selectedBlockId = removed.id;
            }, { label: uiText('restore block') });
          });
        },
      },
    ].filter(Boolean).forEach(function (a) {
      var b = document.createElement('button');
      b.type = 'button';
      b.title = a.title;
      b.setAttribute('aria-label', a.title);
      if (a.ic === 'trash') b.className = 'el-block-delete';
      b.disabled = !!a.dis;
      b.appendChild(Icons.icon(a.ic, 14));
      b.addEventListener('click', function (ev) { ev.stopPropagation(); a.fn(); });
      bar.appendChild(b);
    });
    return bar;
  }

  function syncBlockSelectionInDom(pair, nextBlockId) {
    if (state.selectedBlockId === nextBlockId && state.inspectorTab === 'block') return;
    state.selectedBlockId = nextBlockId;
    rememberEditingPosition();
    state.inspectorTab = 'block';
    canvasCardEl.querySelectorAll('.el-canvas-block-wrap').forEach(function (node) {
      var isSel = node.dataset.wrapBlockId === nextBlockId;
      node.classList.toggle('is-selected', isSel);
      var oldBar = node.querySelector('.el-block-toolbar');
      if (oldBar) oldBar.remove();
      if (isSel && canChange()) {
        var idx = (pair.step.blocks || []).findIndex(function (b) { return b.id === nextBlockId; });
        if (idx >= 0) {
          node.insertBefore(buildBlockToolbar(pair, pair.step.blocks[idx], idx), node.firstChild);
        }
      }
    });
    renderInspector();
  }

  /* Academy: a slide text with no text of its own in the language being edited shows the text the course falls
     back to, as participants see it, marked as not translated yet. Leaving it as it is keeps the translation empty
     (Model.markUntranslated). */
  function markFallback(node, localized, shown, sides) {
    var lang = state.editLang;
    var defLang = state.exp.defaultLanguage || 'nl';
    if (academyUi && canChange() && typeof localized !== 'string' && !node.matches('img,video,iframe,input,textarea')) {
      window.XpedInlineEditor.bind(node, localized, lang, defLang, sides);
    }
    if (!academyUi || !canChange() || lang === defLang || !localized || typeof localized !== 'object') return;
    if (String(localized[lang] || '').trim()) return;
    // `shown` is what the node shows in its place, when that is not the text of the course's language: a part of it,
    // or nothing for a text that has built-in words (Model.ownLocalized).
    Model.markUntranslated(node, shown !== undefined ? shown : Model.getLocalized(localized, lang, defLang), uiText('builder.untranslatedText'));
  }

  function answerPreview() {
    return academyUi && { live: courseHas('live'), label: uiText('builder.answerPreview') };
  }

  function renderAuthorBlock(blk, pair) {
    var node = Blocks.renderBlock(blk, {
      lang: state.editLang,
      defaultLang: state.exp.defaultLanguage,
      stepTitle: Model.getLocalized(pair.step.title, state.editLang, state.exp.defaultLanguage),
      interactive: false,
      editable: canChange(),
      answerPreview: answerPreview(),
      selectedPinId: state.selectedPinId,
      onFocusBlock: function (bid) { syncBlockSelectionInDom(pair, bid); },
      editDrawing: academyUi && window.XpedDrawingStudio ? function (stage, svg) {
        window.XpedDrawingStudio.editOnCanvas(stage, svg, function (selection) {
          syncBlockSelectionInDom(pair, blk.id);
          drawingTools(blk.data, state.editLang, state.exp.defaultLanguage, blk.id, selection);
        });
      } : null,
      onEdit: handleBlockInlineEdit,
      balanceEditor: academyUi && editBalanceTiles,
      planEditor: academyUi && editPlanItems,
      onLocalizedField: markFallback,
      afterTyping: afterTyping,
      onUploadFile: uploadFileForBlock,
      assetUrl: assetUrl,
      setMediaSource: setMediaSource,
    });
    if (academyUi) {
      var playback = Blocks.visualMotion(node, blk);
      if (playback) {
        var tools = document.createElement('div');
        tools.className = 'el-motion-tools';
        var info = document.createElement('span');
        var settings = playback.settings;
        var details = [settings.trigger === 'click' ? uiText('motion.click') : uiText('motion.entry'),
          academyUi.number(settings.duration) + ' s'];
        if (settings.delay) details.push(uiText('motion.after', { time: academyUi.number(settings.delay) }));
        if (settings.loop) details.push(uiText('motion.loop'));
        info.textContent = details.join(' · ');
        tools.append(Blocks.motionButton(playback), info);
        var value = node.querySelector('.xped-stat-value, .xped-chart-number');
        if (value) {
          var heading = document.createElement('div');
          heading.className = 'el-motion-figure';
          value.before(heading);
          heading.append(value, tools);
        } else node.append(tools);
      }
    }
    return node;
  }

  /* A presentation's start page is its waiting screen, as the beamer shows it (renderWaitingScreen). A course for both
     shows either, by the switch above the canvas; it keeps its choice while the editor is open. */
  var startViewSwitch = document.getElementById('el-start-view');
  var startViewButtons = startViewSwitch ? { page: document.getElementById('el-start-view-page'), lobby: document.getElementById('el-start-view-lobby') } : null;
  var startView = 'page';
  function showsWaitingScreen() {
    return !!(academyUi && beamerSlides && state.exp && state.selectedTarget.type === 'startPage'
      && (!courseHas('zelf') || (courseHas('live') && startView === 'lobby')));
  }
  function updateStartViewSwitch() {
    if (!startViewSwitch) return;
    startViewSwitch.hidden = !(academyUi && beamerSlides && state.exp && state.selectedTarget.type === 'startPage' && courseHas('zelf') && courseHas('live'));
    Object.keys(startViewButtons).forEach(function (view) {
      var chosen = view === startView;
      startViewButtons[view].classList.toggle('is-active', chosen);
      startViewButtons[view].setAttribute('aria-pressed', String(chosen));
    });
  }
  if (startViewSwitch) {
    // The icons of the outline's start page and waiting screen, beside their names as on the width switch.
    startViewButtons.page.prepend(Icons.icon('compass', 14));
    startViewButtons.lobby.prepend(Icons.icon('qr', 14));
    Object.keys(startViewButtons).forEach(function (view) {
      startViewButtons[view].addEventListener('click', function () {
        if (startView === view) return;
        startView = view;
        renderCanvas();
        renderInspector();
      });
    });
  }
  function updateCanvasWidth() {
    updateStartViewSwitch();
    // The waiting screen is a beamer, so it has no phone width; the switch for it goes while it shows.
    var beamer = showsWaitingScreen();
    vpDesk.parentNode.classList.toggle('is-unused', beamer);
    var simulatePhone = !beamer && state.viewport === 'mobile' && !window.matchMedia('(max-width: 720px)').matches;
    canvasFrameEl.classList.toggle('is-mobile', simulatePhone);
    canvasFrameEl.setAttribute('aria-label', simulatePhone ? uiText('Editing canvas at phone width') : uiText('Editing canvas at available width'));
  }

  function renderCanvas() {
    rememberEditingPosition();
    renderStepTools();
    var lang = state.editLang;
    var defLang = state.exp.defaultLanguage || 'nl';
    canvasCardEl.lang = lang;
    canvasFrameEl.setAttribute('data-xped-theme', (state.exp.theme && state.exp.theme.preset) || 'xped-warm-sand');
    updateCanvasWidth();
    if (canvasLobbyMount) {
      canvasLobbyMount.destroy();
      canvasLobbyMount = null;
    }
    canvasFrameEl.classList.toggle('is-waiting-screen', showsWaitingScreen());

    if (showsWaitingScreen()) {
      renderWaitingScreen(lang);
      return;
    }
    if (state.selectedTarget.type === 'startPage') {
      canvasCrumbEl.textContent = uiText('Start Page · ') + lang.toUpperCase();
      stageFooterEl.hidden = true;
      RouteMap.renderStartPage(canvasCardEl, {
        exp: state.exp,
        lang: lang,
        editable: canChange(),
        // The line about the route is a field of its own, not a heading, so it is named for screen readers.
        labels: academyUi ? { routeCount: uiText('builder.routeLength') } : null,
        onLocalizedField: markFallback,
        assetUrl: assetUrl, setMediaSource: setMediaSource,
        onEditField: function (key, val) {
          var sp = state.exp.startPage;
          val = keepWithin(val, key.indexOf('highlight:') === 0 ? Model.LIMITS.startPage.highlight : Model.textLimit('startPage', key));
          if (key.indexOf('highlight:') === 0) {
            var hid = key.slice(10);
            var hl = (sp.highlights || []).find(function (h) { return h.id === hid; });
            if (hl) mutate(function () { hl.text = Model.setLocalized(hl.text, lang, val); }, { recordUndo: false, rerender: false });
          } else {
            mutate(function () { sp[key] = Model.setLocalized(sp[key], lang, val); }, { recordUndo: false, rerender: false });
          }
        },
        onDeleteHighlight: function (hid) {
          mutate(function () {
            state.exp.startPage.highlights = (state.exp.startPage.highlights || []).filter(function (h) { return h.id !== hid; });
          }, { label: uiText('remove highlight') });
        },
        onMoveHighlight: function (idx, dir) {
          mutate(function () {
            var arr = state.exp.startPage.highlights || [];
            var target = idx + dir;
            if (target < 0 || target >= arr.length) return;
            var moved = arr.splice(idx, 1)[0];
            arr.splice(target, 0, moved);
          }, { label: uiText('reorder highlight') });
        },
        onSelectModule: function (mod) {
          if (mod.steps && mod.steps[0]) {
            state.selectedTarget = { type: 'step', moduleId: mod.id, stepId: mod.steps[0].id };
            state.selectedBlockId = '';
            renderAll();
          }
        },
      });
      return;
    }

    if (academyUi && state.selectedTarget.type === 'feedback') {
      canvasCrumbEl.textContent = uiText('feedbackEditor.title') + ' · ' + lang.toUpperCase();
      stageFooterEl.hidden = true;
      window.XpedEndCards.renderFeedback(canvasCardEl, {
        exp: state.exp, lang: lang, uiText: uiText, textField: fieldText, editable: canChange(),
        change: function (edit) { mutate(edit, { recordUndo: false, rerender: false }); },
      });
      return;
    }
    if (state.selectedTarget.type === 'endCards') {
      canvasCrumbEl.textContent = uiText('endCards.title') + ' · ' + lang.toUpperCase();
      stageFooterEl.hidden = true;
      window.XpedEndCards.render(canvasCardEl, {
        exp: state.exp, lang: lang, uiText: uiText, textField: fieldText, listRow: listRow, editable: canChange(),
        change: function (edit, label) { mutate(edit, label ? { label: label } : { recordUndo: false, rerender: false }); },
      });
      return;
    }

    var pair = currentModuleAndStep();
    if (!pair.mod || !pair.step) {
      state.selectedTarget = { type: 'startPage' };
      renderCanvas();
      return;
    }

    var modIndex = (state.exp.modules || []).indexOf(pair.mod);
    var stepIndex = (pair.mod.steps || []).indexOf(pair.step);
    // UX-029: Crisp non-redundant outer breadcrumb ("Station N · Step M of K · LANG")
    canvasCrumbEl.textContent = uiText('Station ') + (modIndex + 1) + uiText(' · Step ') + (stepIndex + 1) + uiText(' of ') + (pair.mod.steps || []).length + ' · ' + lang.toUpperCase();
    stageFooterEl.hidden = false;
    document.getElementById('el-notes-drawer').hidden = false;
    authorNotesEl.value = pair.step.authorNotes || '';
    if (presenterNotesEl) {
      showPresenterNotes(pair.step);
      // Speaker notes are for presenting; a course followed only on its own keeps them, out of sight.
      document.getElementById('el-presenter-notes-drawer').hidden = !courseHas('live');
      fitNotes();
    }

    canvasCardEl.textContent = '';
    var effDomain = Model.effectiveStepDomain(pair.mod, pair.step);
    var card = document.createElement('div');
    card.className = 'xped-card domain-accent-' + effDomain;

    // The presenter and the author share the station label. The author can also change the name and colour.
    var kicker = document.createElement('div');
    kicker.className = 'xped-step-kicker-row';
    var crumb = document.createElement('span');
    crumb.className = 'xped-step-crumb';
    if (academyUi) {
      crumb.classList.add('xp-station-pill');
      crumb.dataset.domain = effDomain;
    }
    if (canChange()) {
      var cDotBtn = document.createElement('button');
      cDotBtn.type = 'button';
      cDotBtn.className = 'el-dot-trigger';
      cDotBtn.dataset.colorFor = 'canvas';
      cDotBtn.title = uiText('Change step color');
      cDotBtn.setAttribute('aria-label', uiText('Change step color'));
      cDotBtn.setAttribute('aria-haspopup', 'menu');
      cDotBtn.setAttribute('aria-expanded', 'false');
      if (academyUi) cDotBtn.appendChild(Icons.icon('chevronDown', 14));
      else {
        var ddot = document.createElement('span');
        ddot.className = 'xped-domain-dot domain-' + effDomain;
        cDotBtn.appendChild(ddot);
      }
      cDotBtn.addEventListener('click', function (ev) {
        ev.stopPropagation();
        openDomainColorMenu(cDotBtn, pair.step.domain || 'inherit', true, function (val) {
          mutate(function () {
            if (val === 'inherit') delete pair.step.domain;
            else pair.step.domain = val;
          }, { label: uiText('change step theme') });
        });
      });
      if (!academyUi) crumb.appendChild(cDotBtn);
    } else if (!academyUi) {
      var ddotRo = document.createElement('span');
      ddotRo.className = 'xped-domain-dot domain-' + effDomain;
      crumb.appendChild(ddotRo);
    }
    var stationName = document.createElement('span');
    stationName.textContent = Model.getLocalized(pair.mod.title, lang, defLang);
    stationName.setAttribute('aria-label', uiText('Station name'));
    markFallback(stationName, pair.mod.title);
    Model.bindEditableText(stationName, uiText('Station ') + (modIndex + 1), canChange(), function (value) {
      value = keepWithin(value, Model.LIMITS.module.title);
      mutate(function () { pair.mod.title = Model.setLocalized(pair.mod.title, lang, value); }, { recordUndo: false, rerender: false });
      var inspectorName = inspectorBodyEl.querySelector('[data-field-key=stationName]');
      if (inspectorName) inspectorName.value = value;
      afterTyping(refreshOutline);
    });
    if (canChange()) stationName.setAttribute('role', 'textbox');
    crumb.appendChild(stationName);
    if (academyUi && cDotBtn) crumb.appendChild(cDotBtn);
    kicker.appendChild(crumb);
    card.appendChild(kicker);

    // Direct-editable Step Title
    var stepTitle = document.createElement('h1');
    stepTitle.className = 'xped-step-title';
    var curStepTitle = Model.getLocalized(pair.step.title, lang, defLang);
    stepTitle.textContent = curStepTitle;
    markFallback(stepTitle, pair.step.title);
    Model.bindEditableText(stepTitle, uiText('Click to write step title…'), canChange(), function (value) {
      value = keepWithin(value, Model.LIMITS.step.title);
      mutate(function () { pair.step.title = Model.setLocalized(pair.step.title, lang, value); }, { recordUndo: false, rerender: false });
      afterTyping(refreshOutline);
    });
    card.appendChild(stepTitle);

    var stack = document.createElement('div');
    stack.className = 'xped-blocks-stack';
    if (canChange()) {
      stack.addEventListener('dragover', function (e) {
        if (!state.dragPayload || state.dragPayload.kind !== 'block') return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        var wraps = Array.from(stack.querySelectorAll(':scope > .el-canvas-block-wrap'));
        var insertIdx = wraps.length;
        for (var wi = 0; wi < wraps.length; wi += 1) {
          var wRect = wraps[wi].getBoundingClientRect();
          if (e.clientY < wRect.top + wRect.height / 2) {
            insertIdx = wi;
            break;
          }
        }
        var ind = ensureDropIndicator(stack, 'is-block');
        if (insertIdx < wraps.length) stack.insertBefore(ind, wraps[insertIdx]);
        else {
          var addRowNode = stack.querySelector(':scope > .el-add-block-row');
          if (addRowNode) stack.insertBefore(ind, addRowNode);
          else stack.appendChild(ind);
        }
        state.dragPayload.targetIdx = insertIdx;
      });
      stack.addEventListener('drop', function (e) {
        if (!state.dragPayload || state.dragPayload.kind !== 'block') return;
        e.preventDefault();
        e.stopPropagation();
        var dp = state.dragPayload;
        state.dragPayload = null;
        clearDragClasses(stack);
        var from = dp.fromIdx;
        var targetIdx = typeof dp.targetIdx === 'number' ? dp.targetIdx : pair.step.blocks.length;
        if (from < targetIdx) targetIdx -= 1;
        if (from === targetIdx) return;
        animateReorder(canvasCardEl, '[data-wrap-block-id]', 'data-wrap-block-id', function () {
          mutate(function () {
            var moved = pair.step.blocks.splice(from, 1)[0];
            pair.step.blocks.splice(targetIdx, 0, moved);
          }, { label: uiText('reorder block') });
        });
      });
    }

    (pair.step.blocks || []).forEach(function (blk, bIdx) {
      var bMeta = Model.getBlockMeta(blk.type);
      if (canChange()) {
        stack.appendChild(makeInsertSlot(bIdx, uiText('Add block before ') + bMeta.label + ' #' + (bIdx + 1)));
      }

      var wrap = document.createElement('div');
      wrap.className = 'el-canvas-block-wrap' + (blk.id === state.selectedBlockId ? ' is-selected' : '');
      wrap.dataset.wrapBlockId = blk.id;
      if (canChange()) {
        // UX-030: Only enable dragging when pointer starts on the dedicated drag handle
        wrap.draggable = false;
        wrap.addEventListener('pointerdown', function (e) {
          wrap.draggable = !!e.target.closest('.el-block-drag-handle');
        });
        wrap.addEventListener('dragend', function () {
          wrap.draggable = false;
          state.dragPayload = null;
          clearDragClasses(stack);
        });
        wrap.addEventListener('dragstart', function (e) {
          if (!wrap.draggable) { e.preventDefault(); return; }
          state.dragPayload = { kind: 'block', fromIdx: bIdx, blockId: blk.id };
          e.dataTransfer.effectAllowed = 'move';
          try { e.dataTransfer.setData('text/plain', blk.id); } catch (_e) {}
          requestAnimationFrame(function () { wrap.classList.add('is-dragging'); });
        });
      }

      wrap.addEventListener('click', function (e) {
        if (e.target.closest('.el-block-toolbar')) return;
        syncBlockSelectionInDom(pair, blk.id);
      });

      if (blk.id === state.selectedBlockId && canChange()) {
        wrap.appendChild(buildBlockToolbar(pair, blk, bIdx));
      }

      wrap.appendChild(renderAuthorBlock(blk, pair));
      stack.appendChild(wrap);
    });

    if (!(pair.step.blocks || []).length && readOnlyView()) {
      // Reading only, an empty step says so without offering to add a block.
      var none = document.createElement('div');
      none.className = 'ac-empty el-read-empty';
      var noneTitle = document.createElement('p');
      noneTitle.className = 'ac-empty-title';
      noneTitle.textContent = uiText('builder.noBlocksTitle');
      none.appendChild(noneTitle);
      stack.appendChild(none);
    } else if (!(pair.step.blocks || []).length) {
      // UX-023: Real keyboard-accessible <button> for empty step insertion
      var empty = document.createElement('button');
      empty.type = 'button';
      empty.className = 'el-dropzone';
      empty.appendChild(Icons.icon('plus', 22));
      var es = document.createElement('strong');
      es.textContent = uiText('Start building this step');
      var ep = document.createElement('span');
      ep.textContent = uiText('Add text, a YouTube clip, an illustration, a Myth/Fact card, or an interactive pain-education exercise.');
      empty.appendChild(es);
      empty.appendChild(ep);
      empty.addEventListener('click', function () { state.insertBlockAt = 0; openBlockPicker(); });
      stack.appendChild(empty);
    } else if (canChange()) {
      var addRow = document.createElement('div');
      addRow.className = 'el-add-block-row';
      var addBtn = document.createElement('button');
      addBtn.type = 'button';
      addBtn.className = academyUi ? 'el-btn el-add-block-btn' : 'el-btn';
      addBtn.appendChild(Icons.icon('plus', 15));
      addBtn.appendChild(document.createTextNode(uiText('Add Block')));
      addBtn.setAttribute('aria-label', uiText('Add block at end'));
      addBtn.addEventListener('click', function () { state.insertBlockAt = pair.step.blocks.length; openBlockPicker(); });
      addRow.appendChild(addBtn);
      stack.appendChild(addRow);
    }

    card.appendChild(stack);
    canvasCardEl.appendChild(card);
    if (academyUi) {
      addPasteActions();
      syncBlockProperties();
    }
    updateReadabilityCue();

    // UX-013: Focus newly added step title immediately for inline naming
    if (state.focusStepTitleAfterRender) {
      state.focusStepTitleAfterRender = false;
      selectPane('canvas');
      var initialTitle = curStepTitle;
      function cancelInitialTitle(event) {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        stepTitle.textContent = initialTitle;
        stepTitle.dispatchEvent(new Event('input', { bubbles: true }));
        stepTitle.blur();
      }
      stepTitle.addEventListener('keydown', cancelInitialTitle);
      stepTitle.addEventListener('blur', function () { stepTitle.removeEventListener('keydown', cancelInitialTitle); }, { once: true });
      requestAnimationFrame(function () {
        stepTitle.focus();
        try {
          var range = document.createRange();
          range.selectNodeContents(stepTitle);
          var sel = window.getSelection();
          sel.removeAllRanges();
          sel.addRange(range);
        } catch (_e) {}
      });
    }
    // UX-025: Scroll & focus newly inserted block
    if (state.focusBlockAfterRender) {
      selectPane('canvas');
      var fbId = state.focusBlockAfterRender;
      state.focusBlockAfterRender = '';
      requestAnimationFrame(function () {
        var bNode = canvasCardEl.querySelector('[data-block-id="' + CSS.escape(fbId) + '"]');
        if (bNode) {
          bNode.scrollIntoView({ behavior: ux.prefersReducedMotion() ? 'auto' : 'smooth', block: 'center' });
          var ed = bNode.querySelector('[contenteditable="plaintext-only"], textarea, input:not([type=hidden]), button');
          if (!ed) { bNode.tabIndex = -1; ed = bNode; }
          ed.focus({ preventScroll: true });
        }
      });
    }
  }

  /* ---- Calm Contextual Right Inspector (Settings & Style Only) ---- */
  // Typing and pasting stop at the length the server keeps; the author hears why, now and then.
  var limitToldAt = 0;
  function tellLimit(limit, message) {
    if (Date.now() - limitToldAt < 4000) return;
    limitToldAt = Date.now();
    // Lecture Processor's own editor speaks English.
    showToast(message || (academyUi ? uiText('builder.textLimit', { max: academyUi.number(limit) })
      : 'This text can have at most {max} characters.'.replace('{max}', limit)));
  }

  // At most `limit` characters as the server counts them. A character outside the basic plane is one
  // character there and two code units here, so the text is cut by character and never in half of one.
  function clipText(text, limit) {
    var characters = Array.from(String(text));
    return characters.length <= limit ? String(text) : characters.slice(0, limit).join('');
  }

  // A text written on the slide keeps at most `limit` characters; the rest of a paste is left out.
  function keepWithin(text, limit) {
    if (typeof text !== 'string' || !limit) return text;
    var kept = clipText(text, limit);
    if (kept === text) return text;
    var node = document.activeElement;
    if (node && node.isContentEditable) {
      node.textContent = kept;
      caretToEnd(node);
    }
    tellLimit(limit);
    return kept;
  }
  function caretToEnd(node) {
    var range = document.createRange();
    range.selectNodeContents(node);
    range.collapse(false);
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
  }
  /* Trim the edited side of the join line first and then the other side to stay within the server limit. */
  function joinLineWithin(node, read, limit) {
    var line = read(node);
    if (Array.from(line).length <= limit) return line;
    [node].concat(read.sides.filter(function (side) { return side !== node; })).forEach(function (side) {
      var over = Array.from(read(node)).length - limit;
      if (over <= 0) return;
      var letters = Array.from(side.textContent);
      side.textContent = letters.slice(0, Math.max(0, letters.length - over)).join('');
    });
    if (document.activeElement === node) caretToEnd(node);
    tellLimit(limit);
    return read(node);
  }

  /* A problem with what was typed, said under the field in the shared inline notice. It goes once the author types again. */
  function fieldProblem(input, text) {
    if (!input.id) input.id = Model.uid('field');
    var note = document.getElementById(input.id + '-problem');
    if (!note) {
      note = document.createElement('p');
      note.className = 'ac-notice ac-notice-inline';
      note.dataset.tone = 'error';
      note.id = input.id + '-problem';
      (input.closest('.el-video-inline-row') || input).after(note);
    }
    note.textContent = text;
    var described = input.getAttribute('aria-describedby');
    input.setAttribute('aria-invalid', 'true');
    input.setAttribute('aria-describedby', note.id);
    input.addEventListener('input', function () {
      note.remove();
      input.removeAttribute('aria-invalid');
      if (described) input.setAttribute('aria-describedby', described);
      else input.removeAttribute('aria-describedby');
    }, { once: true });
    input.focus();
  }

  // limit: the most characters the server keeps here (Model.LIMITS).
  function fieldText(label, value, onChange, multiline, fieldKey, limit, localized) {
    var wrap = document.createElement('div');
    wrap.className = 'el-field';
    var lab = document.createElement('label');
    lab.textContent = label;
    var inp = document.createElement(multiline ? 'textarea' : 'input');
    if (!multiline) inp.type = 'text';
    else inp.rows = Math.max(3, Math.min(8, String(value || '').split('\n').length + 1));
    inp.value = value || '';
    if (fieldKey) inp.setAttribute('data-field-key', fieldKey);
    if (limit) inp.maxLength = limit;
    lab.htmlFor = inp.id = Model.uid('field');
    if (arguments.length >= 7 && localized !== null && academyUi) {
      inp.followText = function (text) { window.XpedInlineEditor.bind(inp, text, state.editLang); };
      inp.followText(localized);
    }
    inp.addEventListener('input', function () {
      if (multiline) inp.rows = Math.max(3, Math.min(8, inp.value.split('\n').length + 1));
      if (limit && inp.value.length >= limit) tellLimit(limit);
      onChange(inp.value);
    });
    wrap.appendChild(lab);
    wrap.appendChild(inp);
    return wrap;
  }

  function fieldSelect(label, value, options, onChange, { anchored = false } = {}) {
    var wrap = document.createElement('div');
    wrap.className = 'el-field';
    var lab = document.createElement('label');
    lab.textContent = label;
    // The shared picker opens within the viewport and adds a search field to longer lists.
    if (academyUi && (anchored || options.length >= 8)) {
      var select = document.createElement('select');
      select.dataset.appSelect = '';
      select.setAttribute('aria-label', label);
      options.forEach(function (choice) {
        var option = new Option(choice[1], choice[0]);
        if (typeof choice[2] === 'string') option.dataset.description = choice[2];
        select.add(option);
      });
      select.value = value;
      select.addEventListener('change', function () { onChange(select.value); });
      lab.appendChild(select);
      wrap.appendChild(lab);
      return wrap;
    }
    var items = (options || []).map(function (opt) { return { value: opt[0], label: opt[1], description: typeof opt[2] === 'string' ? opt[2] : undefined }; });
    var dd = Icons.createDropdown({
      select: !!academyUi,
      anchored: !!academyUi,
      className: 'is-full',
      triggerClass: 'el-dd-trigger is-full',
      ariaLabel: label,
      items: items,
      value: value,
      onChange: function (nextVal) {
        dd.setItems(items, nextVal);
        onChange(nextVal);
      },
    });
    wrap.appendChild(lab);
    wrap.appendChild(dd.el);
    return wrap;
  }

  function fieldCheck(label, checked, onChange, disabled) {
    var lab = document.createElement('label');
    lab.className = 'el-field-check';
    var cb = document.createElement('input');
    cb.type = 'checkbox';
    // In the Academy these on/off settings look like switches, and say so.
    if (academyUi) cb.setAttribute('role', 'switch');
    cb.checked = !!checked;
    if (disabled) cb.disabled = true;
    cb.addEventListener('change', function () { onChange(cb.checked); });
    var span = document.createElement('span');
    span.textContent = label;
    lab.appendChild(cb);
    lab.appendChild(span);
    return lab;
  }

  function currentMediaPreview(ref, asset, audioOnly) {
    var preview = document.createElement('div');
    preview.className = 'academy-media-file';
    var info = document.createElement('span');
    var title = document.createElement('strong');
    title.textContent = asset ? (asset.labels?.[academyUi.language] || asset.label)
      : audioOnly ? uiText('builder.audioFile') : uiText('Image');
    var detail = document.createElement('small');
    var size = '';
    var dimensions = '';
    function update() { detail.textContent = [dimensions, size].filter(Boolean).join(' · '); }
    // Illustrations are shown, measured and sized as the WebP learners download.
    var url = ref.kind === 'asset' ? assetUrl(ref.assetId) : Model.optimizedXpedPath(ref.staticPath || '');
    if (!audioOnly && url) {
      var image = document.createElement('img');
      image.alt = '';
      image.addEventListener('load', function () {
        dimensions = image.naturalWidth + ' × ' + image.naturalHeight + ' px';
        update();
        // Half a beamer wide needs this much to stay sharp.
        if (academyUi && ref.kind === 'asset' && image.naturalWidth < 900) {
          var small = document.createElement('small');
          small.className = 'academy-media-small';
          small.textContent = uiText('builder.imageSmall');
          info.appendChild(small);
        }
      });
      setMediaSource(image, url);
      preview.appendChild(image);
    } else if (audioOnly) preview.appendChild(Icons.icon('play', 28));
    info.append(title, detail);
    preview.appendChild(info);
    if (url && !mediaInfo.has(url)) {
      var lookup = (ref.kind === 'asset' ? request(url, { method: 'HEAD' }) : fetch(url, { method: 'HEAD' }))
        .then(function (response) {
          if (!response.ok) throw new Error();
          var disposition = response.headers.get('Content-Disposition') || '';
          var name = disposition.match(/filename\*=UTF-8''([^;]+)/i);
          return { name: name ? decodeURIComponent(name[1]) : '', bytes: Number(response.headers.get('Content-Length')) };
        }).catch(function () { mediaInfo.delete(url); return null; });
      mediaInfo.set(url, lookup);
    }
    if (url) mediaInfo.get(url).then(function (item) {
      if (!item || leavingAccount) return;
      if (item.name) title.textContent = item.name;
      if (item.bytes > 0) size = mediaSize(item.bytes);
      update();
    });
    return preview;
  }

  function buildVisualPicker(currentRef, targetForUpload, onPick, audioOnly) {
    var box = document.createElement('div');
    box.className = 'el-field';
    var upKey = uploadKey(targetForUpload);
    var hasMedia = !!(currentRef && currentRef.kind !== 'none');
    function chooseMedia(ref, asset) {
      delete state.blockUploads[upKey];
      onPick(ref, asset);
    }

    var academy = document.documentElement.dataset.product === 'academy';
    var selectedAsset = Model.XPED_ASSETS.find(function (asset) { return currentRef?.staticPath === asset.path; });
    if (academy && hasMedia) {
      box.classList.add('academy-media-occupied');
      box.appendChild(currentMediaPreview(currentRef, selectedAsset, audioOnly));
    }
    box.appendChild(Blocks.createDropzone(
      academy && hasMedia ? uiText('builder.replaceFile') : audioOnly ? (hasMedia ? uiText('Replace audio clip') : uiText('Upload audio clip')) : (hasMedia ? uiText('Replace custom photo') : uiText('Upload custom photo')),
      audioOnly ? uiText('MP3, M4A or OGG') : uiText('Drop or click · PNG, JPG, WebP'),
      audioOnly ? 'audio/*' : 'image/png,image/jpeg,image/webp',
      function (file) { uploadFileForBlock(targetForUpload, file); }
    ));

    // UX-034: Local upload progress & retry status right inside this block's picker
    var upState = state.blockUploads[upKey];
    if (upState) {
      var upBar = document.createElement('div');
      upBar.setAttribute('role', 'status');
      upBar.className = 'el-upload-status' + (upState.status === 'error' ? ' is-error' : '');
      var upText = document.createElement('span');
      upText.textContent = upState.status === 'uploading'
        ? (uiText('Uploading ') + upState.fileName + '…')
        : (upState.fileName + ': ' + upState.error);
      upBar.appendChild(upText);
      if (academy && upState.status === 'uploading') {
        var progress = document.createElement('progress');
        progress.setAttribute('aria-label', upText.textContent);
        upBar.appendChild(progress);
      }
      if (upState.status === 'error' && upState.file) {
        var retryUp = document.createElement('button');
        retryUp.type = 'button';
        retryUp.className = 'el-btn el-btn-sm';
        retryUp.textContent = uiText('Retry');
        retryUp.addEventListener('click', function () { uploadFileForBlock(targetForUpload, upState.file); });
        upBar.appendChild(retryUp);
      }
      box.appendChild(upBar);
    }

    // UX-035: Direct Remove action beside current image/audio
    if (hasMedia) {
      var rmRow = document.createElement('div');
      rmRow.className = 'el-btn-row';
      var rmBtn = document.createElement('button');
      rmBtn.type = 'button';
      rmBtn.className = 'el-btn el-btn-danger el-btn-sm';
      rmBtn.textContent = academy ? uiText('Remove') : audioOnly ? uiText('Remove audio') : uiText('Remove image');
      rmBtn.addEventListener('click', function () {
        chooseMedia({ kind: 'none', assetId: '', staticPath: '' });
      });
      rmRow.appendChild(rmBtn);
      box.appendChild(rmRow);
    }

    if (!audioOnly) {
      var detKey = 'assets:' + upKey;
      var library = document.createElement('details');
      library.className = 'el-asset-library';
      library.open = !!state.openInspectorDetails[detKey];
      var summary = document.createElement('summary');
      var current = selectedAsset;
      if (current) {
        var thumbnail = document.createElement('img');
        thumbnail.alt = '';
        if (!Model.applyXpedImage(thumbnail, current.path, { width: 28, height: 32 })) thumbnail.src = current.path;
        summary.appendChild(thumbnail);
      }
      summary.append(uiText('Official xPED Illustrations'));
      library.appendChild(summary);
      box.appendChild(library);

      // The illustrations are fetched only once an author opens the collection.
      var buildAssetGrid = function () {
        var grid = document.createElement('div');
        grid.className = 'el-asset-grid';
        var noneBtn = document.createElement('button');
        noneBtn.type = 'button';
        noneBtn.className = 'el-asset-thumb' + (!currentRef || currentRef.kind === 'none' ? ' is-selected' : '');
        noneBtn.textContent = uiText('None');
        noneBtn.setAttribute('aria-pressed', String(!currentRef || currentRef.kind === 'none'));
        noneBtn.addEventListener('click', function () { chooseMedia({ kind: 'none', assetId: '', staticPath: '' }); });
        grid.appendChild(noneBtn);

        Model.XPED_ASSETS.forEach(function (asset) {
          if (!academy && asset.academyOnly) return;
          var label = asset.labels?.[academyUi?.language || document.documentElement.lang] || asset.label;
          var btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'el-asset-thumb' + (currentRef && currentRef.staticPath === asset.path ? ' is-selected' : '');
          var img = document.createElement('img');
          img.alt = '';
          img.loading = 'lazy';
          // Thumbnails are at most ~140 × 86 CSS pixels.
          if (!Model.applyXpedImage(img, asset.path, { width: 140, height: 86 })) img.src = asset.path;
          btn.setAttribute('aria-pressed', String(currentRef?.staticPath === asset.path));
          var sp = document.createElement('span');
          sp.textContent = label;
          var desc = document.createElement('small');
          desc.id = Model.uid('scene');
          desc.textContent = Model.getLocalized(asset.alt, state.editLang, state.exp.defaultLanguage);
          btn.setAttribute('aria-label', label);
          btn.setAttribute('aria-describedby', desc.id);
          btn.append(img, sp, desc);
          btn.addEventListener('click', function () {
            chooseMedia({ kind: 'xped', assetId: '', staticPath: asset.path }, asset);
          });
          grid.appendChild(btn);
        });
        library.appendChild(grid);
        buildAssetGrid = null;
      };
      if (library.open) buildAssetGrid();
      library.addEventListener('toggle', function () {
        state.openInspectorDetails[detKey] = library.open;
        if (library.open && buildAssetGrid) buildAssetGrid();
      });
    }
    return box;
  }

  function formatSecondsHuman(secs) {
    if (secs === null || secs === undefined || !Number.isFinite(secs)) return '';
    var m = Math.floor(secs / 60);
    var s = secs % 60;
    return m + ':' + (s < 10 ? '0' : '') + s;
  }

  var lastInspectorKey = '';
  // Keep the keyboard on the same control when drawing the panel again.
  function renderInspector() {
    syncBlockProperties();
    var active = document.activeElement;
    var kept = null;
    if (active && active !== inspectorBodyEl && inspectorBodyEl.contains(active)) {
      // The search and its options belong to the same named select, even as the options change.
      var select = academyUi && active.closest('.app-select-upgraded')?.previousElementSibling;
      if (select && select.matches('select[data-app-select]')) active = select;
      var before = inspectorControls();
      var name = controlName(active);
      kept = { index: before.indexOf(active), name: name, nth: before.filter(function (node) { return controlName(node) === name; }).indexOf(active) };
    }
    buildInspector();
    if (readOnlyView()) lockForReading(inspectorBodyEl, true);
    if (!kept || inspectorBodyEl.contains(document.activeElement)) return;
    var after = inspectorControls();
    var same = after.filter(function (node) { return controlName(node) === kept.name; });
    var target = same[Math.max(0, kept.nth)];
    if (academyUi) {
      // The shared observer enhances the select later. Restore its button now, or return to the
      // active tab when the field disappeared. The old position might now hold a delete button.
      if (target?.matches('select[data-app-select]')) target = ux.enhanceNativeSelect(target).button;
      if (!target) target = document.getElementById(inspectorBodyEl.getAttribute('aria-labelledby'));
    } else if (!target) target = after[Math.min(Math.max(0, kept.index), after.length - 1)];
    if (!target) return;
    target.focus({ preventScroll: true });
    if (academyUi && target.matches('[role="tab"], [aria-haspopup]')) {
      // The sticky toolbar can cover the tab after a takeover. A new warning can also push
      // the picker off screen. Keep the existing scroll position when it still fits.
      var bounds = target.getBoundingClientRect();
      var center = target.matches('[role="tab"]') || bounds.top < 0 || bounds.bottom > window.innerHeight;
      target.scrollIntoView({ block: center ? 'center' : 'nearest', inline: 'nearest', behavior: 'instant' });
    }
  }
  function inspectorControls() {
    return Array.from(inspectorBodyEl.querySelectorAll('button, input, select, textarea, summary, [tabindex="0"]')).filter(function (node) {
      var field = academyUi && node.matches('select[data-app-select]') ? node.parentElement : node;
      return !node.disabled && field.getClientRects().length;
    });
  }
  function controlName(node) {
    var label = node.getAttribute('data-field-key') || node.getAttribute('aria-label') || (node.labels && node.labels[0] && node.labels[0].textContent) || node.textContent;
    return node.tagName + ':' + (node.type || '') + ':' + String(label || '').trim();
  }

  function buildInspector() {
    document.querySelectorAll('.el-insp-tab').forEach(function (t) {
      var on = t.getAttribute('data-insp') === state.inspectorTab;
      t.classList.toggle('is-active', on);
      t.setAttribute('aria-selected', on ? 'true' : 'false');
      t.tabIndex = on ? 0 : -1;
      if (on) inspectorBodyEl.setAttribute('aria-labelledby', t.id);
    });
    var nextKey = state.inspectorTab + ':' + state.selectedTarget.type + ':' + (state.selectedTarget.stepId || '') + ':' + state.selectedBlockId;
    if (nextKey !== lastInspectorKey) {
      inspectorBodyEl.scrollTop = 0;
      lastInspectorKey = nextKey;
    }
    inspectorBodyEl.textContent = '';
    fieldsBehind.clear();
    inspectorBehind = false;
    if (!state.exp) return;

    var lang = state.editLang;
    var defLang = state.exp.defaultLanguage || 'nl';

    if (state.inspectorTab === 'theme') return buildThemePanel();
    if (state.inspectorTab === 'languages') return buildLanguagesPanel(defLang);
    if (academyUi && state.selectedTarget.type === 'feedback') {
      var share = state.exp.share || {};
      var toggle = fieldCheck(uiText('builder.collectPilotFeedback'), share.collectResponses && share.collectPilotFeedback, async function (enabled) {
        toggle.querySelector('input').disabled = true;
        await updateBuilderShareFlags({ collectPilotFeedback: enabled });
      }, !canChange() || state.role !== 'owner' || !share.collectResponses);
      var help = document.createElement('p');
      help.className = 'xped-caption';
      help.textContent = !share.collectResponses ? uiText('feedbackEditor.collection') : uiText('feedbackEditor.privacy');
      inspectorBodyEl.append(toggle, help);
      return;
    }
    if (state.selectedTarget.type === 'endCards') return buildEndCardsPanel();
    if (state.selectedTarget.type === 'startPage') return buildStartPagePanel(lang);

    var pair = currentModuleAndStep();
    if (!pair.mod || !pair.step) return;

    if (academyUi && state.inspectorTab === 'block' && !currentBlock()) {
      inspectorBodyEl.appendChild(chooseBlockState(pair.step));
      return;
    }
    if (state.inspectorTab === 'step' || !currentBlock()) return buildStationPanel(pair.mod, pair.step, lang, defLang);
    buildBlockPanel(pair, lang, defLang);
  }

  /* The settings of the chosen block: what every block shares, then the settings of its type (INSPECTORS). */
  function buildBlockPanel(pair, lang, defLang) {
    /* ---- Calm Contextual Block Settings (S-01, S-06, S-13) ---- */
    var blk = currentBlock();
    var d = blk.data;
    var metaInfo = Model.getBlockMeta(blk.type);

    // UX-093: Selected-block mini preview strip inside mobile inspector
    var mobPrev = document.createElement('div');
    mobPrev.className = 'el-insp-mobile-preview';
    var mobStrong = document.createElement('strong');
    mobStrong.textContent = Model.getLocalized(pair.step.title, lang, defLang) || metaInfo.label;
    var mobBack = document.createElement('button');
    mobBack.type = 'button';
    mobBack.className = 'el-btn el-btn-sm';
    mobBack.dataset.reading = '';
    mobBack.textContent = uiText('View on canvas');
    mobBack.addEventListener('click', function () {
      selectPane('canvas');
      var wrap = canvasCardEl.querySelector('[data-wrap-block-id="' + CSS.escape(blk.id) + '"]');
      if (wrap) {
        wrap.tabIndex = -1;
        wrap.focus();
      }
    });
    mobPrev.append(mobStrong, mobBack);
    inspectorBodyEl.appendChild(mobPrev);

    var bh = document.createElement('div');
    bh.className = 'el-insp-section-title';
    bh.textContent = academyUi ? metaInfo.label : metaInfo.label + uiText(' Properties');
    if (academyUi && blk.type === 'mini_plan' && d.planVersion === 2) bh.textContent += ' 2.0';
    inspectorBodyEl.appendChild(bh);

    // S-01: Tailored per-block help (never misleading generic copy on fields only editable in Inspector)
    var helpByType = {
      sources: uiText('Manage citations and DOIs below. Learners see a clean collapsible Bron box.'),
      video: uiText('Paste a YouTube or Vimeo link below, optionally set start/end times, and add a summary transcript.'),
      hotspot: uiText('Click the image on the canvas to place pins, drag pins to reposition, and edit titles, colors & explanations below.'),
      balance_scale: academyUi ? uiText('balanceItems.help') : uiText('Edit heading on the canvas; configure Load vs. Resources factors and guidance tips below.'),
      bps_triad: uiText('Edit the Bio, Psycho, and Social tab explanations below.'),
      statement_flip: uiText('builder.statementHelp'),
      stat_highlight: academyUi ? uiText('motion.figureHelp') : '',
      custom_visual: academyUi && d.preset !== 'percentage' ? uiText('drawing.studio.editorHelp')
        : uiText('Pick a built-in pain animation or keep a Coding Agent Blueprint slot with a brief.'),
    };
    var editTip = document.createElement('p');
    editTip.className = 'xped-caption el-edit-tip';
    editTip.textContent = registryEntry(helpByType, blk.type) || uiText('Edit visible headings and wording directly on the slide canvas; adjust behavior and extras here.');
    if (academyUi && blk.type === 'balance_scale' && d.scaleStyle !== 'classic') editTip.textContent += ' ' + uiText('balanceItems.greyHint');
    inspectorBodyEl.appendChild(editTip);

    // Options that few blocks need wait in a closed section at the end.
    var moreOptions = document.createElement('details');
    moreOptions.className = 'el-completion-settings el-more-options';
    moreOptions.open = !!state.openInspectorDetails.more;
    moreOptions.addEventListener('toggle', function () { state.openInspectorDetails.more = moreOptions.open; });
    var moreSummary = document.createElement('summary');
    moreSummary.textContent = uiText('builder.moreOptions');
    moreOptions.appendChild(moreSummary);
    var moreHost = academyUi ? moreOptions : inspectorBodyEl;

    buildRevealSetting(blk, pair, moreOptions, moreHost, lang, defLang);

    function locField(lbl, key, multi) {
      inspectorBodyEl.appendChild(fieldText(lbl, (d[key] && d[key][lang]) || '', function (v) {
        mutate(function () { d[key] = Model.setLocalized(d[key], lang, v); }, { recordUndo: false });
      }, multi, key, Model.textLimit(blk.type, key), ['alt', 'placeholder'].includes(key) ? null : d[key]));
    }

    // Learners and the audience find these in the one source list at the end of the step.
    function sourceHint() {
      var hint = document.createElement('p');
      hint.className = 'xped-caption el-source-hint';
      hint.textContent = uiText('builder.sourceShownBelow');
      inspectorBodyEl.appendChild(hint);
    }

    function setFigureMedia(ref, asset) {
      mutate(function () {
        var previous = Model.XPED_ASSETS.find(function (a) { return a.path === d.media?.staticPath; });
        var alt = Object.assign({}, d.alt);
        Model.SUPPORTED_LANGS.forEach(function (code) {
          if (!alt[code] || (alt[code] === previous?.alt?.[code] || alt[code] === previous?.previousAlt?.[code])) alt[code] = asset?.alt?.[code] || '';
        });
        d.media = ref;
        d.alt = alt;
      }, {label: uiText('update image')});
    }

    var inspector = registryEntry(INSPECTORS, blk.type);
    if (inspector) inspector({ blk: blk, d: d, lang: lang, defLang: defLang, pair: pair, locField: locField, sourceHint: sourceHint, setFigureMedia: setFigureMedia });
    buildMoveBlock(pair, blk, lang, defLang, moreHost);
    if (academyUi && moreOptions.childElementCount > 1) inspectorBodyEl.appendChild(moreOptions);
  }

  // Text, pictures and drawings can wait until the learner answered a question on the step.
  function buildRevealSetting(blk, pair, moreOptions, moreHost, lang, defLang) {
    // The beamer shows a whole slide at once and the phones in the room only the questions.
    if (!courseHas('zelf')) return;
    // UX-076: Warn / guard revealAfterAnswer if step has no interactive question block
    if (blk.type === 'callout' || blk.type === 'richtext' || blk.type === 'image' || blk.type === 'story' || blk.type === 'sources') {
      var interactiveSet = { mcq: 1, myth_fact: 1, scale: 1, reflection: 1, wordcloud: 1, ranking: 1, hotspot: 1, balance_scale: 1, mini_plan: 1, image_choice: 1, profile_form: 1 };
      var eligible = (pair.step.blocks || []).filter(function (b) { return b.id !== blk.id && !!interactiveSet[b.type] && !(b.settings && b.settings.revealAfterAnswer); });
      var stepHasInteractive = eligible.length > 0;
      var revOn = !!(blk.settings && blk.settings.revealAfterAnswer);
      moreHost.appendChild(fieldCheck(
        uiText('Reveal only after learner answers a question on this step'),
        revOn,
        function (v) {
          mutate(function () {
            blk.settings = blk.settings || {};
            blk.settings.revealAfterAnswer = v;
          }, { label: uiText('toggle progressive reveal') });
        },
        !stepHasInteractive && !revOn
      ));
      if (stepHasInteractive && revOn) {
        var questionHint = document.createElement('p');
        questionHint.className = 'xped-caption';
        questionHint.textContent = uiText('Unlocks after an answer to ') + eligible.map(function (b) {
          return Model.getLocalized(b.data.question || b.data.statement || b.data.prompt || b.data.title, lang, defLang) || Model.getBlockMeta(b.type).label;
        }).join(', ') + '.';
        moreHost.appendChild(questionHint);
      }
      if (!stepHasInteractive && revOn) moreOptions.open = true;
      if (!stepHasInteractive) {
        var revWarn = document.createElement('div');
        revWarn.className = 'el-insp-warn';
        revWarn.textContent = revOn
          ? uiText('Warning: this step has no question block, so learners would never be able to unlock this block! Turn off reveal-after-answer or add a question block.')
          : uiText('Add a question block (e.g. Myth vs. Fact or Poll) on this step to enable progressive reveal.');
        moreHost.appendChild(revWarn);
      }
    }
  }

  // Moving the block to another step, at a chosen place.
  function buildMoveBlock(pair, blk, lang, defLang, moreHost) {
    // S-06: Move block to another step / station
    var allDestinations = [];
    (state.exp.modules || []).forEach(function (m, mi) {
      (m.steps || []).forEach(function (s, si) {
        if (s.id === pair.step.id) return;
        allDestinations.push([m.id + '::' + s.id, uiText('Station ') + (mi + 1) + uiText(' · Step ') + (si + 1) + ' — ' + (Model.getLocalized(s.title, lang, defLang) || uiText('Step'))]);
      });
    });
    // Moving is all this part does; reading only, it is left out.
    if (allDestinations.length && canChange()) {
      var mvHead = document.createElement('div');
      mvHead.className = 'el-insp-section-title';
      mvHead.textContent = uiText('Organize Block');
      moreHost.appendChild(mvHead);
      moreHost.appendChild(fieldSelect(uiText('Move block to another step…'), '', [['', uiText('Choose destination step…')]].concat(allDestinations), function (destKey) {
        if (!destKey) { mvControls.hidden = true; return; }
        var parts = destKey.split('::');
        var targetMod = (state.exp.modules || []).find(function (m) { return m.id === parts[0]; });
        var targetStep = targetMod && (targetMod.steps || []).find(function (s) { return s.id === parts[1]; });
        if (!targetStep) return;
        mvPosition.textContent = '';
        targetStep.blocks.forEach(function (targetBlock, index) {
          mvPosition.add(new Option(uiText('Before ') + (index + 1) + '. ' + Model.getBlockMeta(targetBlock.type).label, String(index)));
        });
        mvPosition.add(new Option(uiText('At the end'), String(targetStep.blocks.length), true, true));
        mvControls.hidden = false;
        moveButton.onclick = function () {
          mutate(function () {
            var curIdx = pair.step.blocks.findIndex(function (block) { return block.id === blk.id; });
            if (curIdx < 0) return;
            targetStep.blocks.splice(Number(mvPosition.value), 0, pair.step.blocks.splice(curIdx, 1)[0]);
            if (targetStep.status === 'empty') targetStep.status = 'draft';
            state.selectedTarget = { type: 'step', moduleId: targetMod.id, stepId: targetStep.id };
            state.selectedBlockId = blk.id;
          }, { label: uiText('move block to another step') });
          showToast(uiText('Block moved to ') + (Model.getLocalized(targetStep.title, lang, defLang) || uiText('step')));
        };
      }, { anchored: true }));
      var mvControls = document.createElement('div');
      mvControls.className = 'el-field';
      mvControls.hidden = true;
      var mvPosition = document.createElement('select');
      mvPosition.id = 'el-move-position';
      var posLabel = document.createElement('label');
      posLabel.htmlFor = mvPosition.id;
      posLabel.textContent = uiText('Insert position');
      var moveButton = document.createElement('button');
      moveButton.type = 'button';
      moveButton.className = 'el-btn el-btn-sm';
      moveButton.textContent = uiText('Move block here');
      mvControls.append(posLabel, mvPosition, moveButton);
      moreHost.appendChild(mvControls);
    }
  }

  /* The settings of each kind of block. A builder gets the block (blk), its data (d), the languages, the station
     and step (pair), and the panel's helpers locField, sourceHint and setFigureMedia. */
  var INSPECTORS = {
    // Questions
    mcq: buildMcqInspector,
    myth_fact: buildMythFactInspector,
    scale: buildScaleInspector,
    wordcloud: buildWordcloudInspector,
    ranking: buildRankingInspector,
    hotspot: buildHotspotInspector,
    balance_scale: buildBalanceInspector,
    mini_plan: buildMiniPlanInspector,
    image_choice: function (ctx) { buildPictureInspector(ctx.blk, ctx.d, ctx.lang, ctx.locField); },
    image_cards: function (ctx) { buildPictureInspector(ctx.blk, ctx.d, ctx.lang, ctx.locField); },
    profile_form: function (ctx) { buildProfileInspector(ctx.blk, ctx.d, ctx.lang); },
    // Text and figures
    callout: buildCalloutInspector,
    stat_highlight: buildStatInspector,
    sources: buildSourcesInspector,
    bps_triad: buildTriadInspector,
    data_table: function (ctx) { buildTableInspector(ctx.d, ctx.lang, ctx.locField, ctx.sourceHint); },
    statement_flip: buildStatementsInspector,
    // Media
    video: buildVideoInspector,
    image: buildImageInspector,
    audio: buildAudioInspector,
    story: buildStoryInspector,
    custom_visual: buildCustomVisualInspector,
  };

  /* A question with options: poll or knowledge check, several answers, group results, and per option
     whether it is right and its feedback. */
  function buildMcqInspector(ctx) {
    var blk = ctx.blk, d = ctx.d, lang = ctx.lang, locField = ctx.locField;
    // UX-047: Explicit Poll vs Knowledge Check + per-option answer key & feedback
    var isGraded = d.graded !== undefined ? !!d.graded : (d.options || []).some(function (o) { return !!o.isCorrect; });
    // Academy: a short name that fits the field, with what it means under it in the list.
    inspectorBodyEl.appendChild(fieldSelect(uiText('Question Mode'), isGraded ? 'graded' : 'poll', academyUi ? [
      ['poll', uiText('builder.questionPoll'), uiText('builder.questionPollHint')],
      ['graded', uiText('builder.questionGraded'), uiText('builder.questionGradedHint')],
    ] : [
      ['poll', uiText('Poll / Opinion (no right or wrong)')],
      ['graded', uiText('Knowledge Check (graded answer key)')],
    ], function (v) {
      mutate(function () {
        d.graded = v === 'graded';
        if (d.graded && blk.settings.allowMultiple) d.checkMode = 'submit';
      }, { label: uiText('change question mode') });
    }));
    inspectorBodyEl.appendChild(fieldCheck(uiText('Allow multiple selections'), blk.settings.allowMultiple, function (v) {
      mutate(function () {
        blk.settings.allowMultiple = v;
        if (v && d.graded) d.checkMode = 'submit';
      }, { label: uiText('toggle multi-select') });
    }));
    if (blk.settings.allowMultiple && isGraded) {
      inspectorBodyEl.appendChild(fieldSelect(uiText('Feedback Timing'), d.checkMode || 'submit', [
        ['submit', uiText('Wait for "Check answers" button (recommended)')],
        ['immediate', uiText('Check immediately on each click')],
      ], function (v) { mutate(function () { d.checkMode = v; }, { label: uiText('change check timing') }); }));
    }
    inspectorBodyEl.appendChild(peerToggle(blk, uiText('Show anonymous peer stats after answering'), uiText('toggle peer results')));

    var jumps = academyUi && courseHas('zelf') ? (ctx.pair.step.branching || []).filter(function (rule) {
      return rule.blockId === blk.id;
    }) : [];
    if (jumps.some(rule => missingJumpOption(ctx.pair.step, rule))) {
      var notice = document.createElement('p');
      notice.className = 'el-insp-warn el-jump-warning';
      notice.id = 'el-jump-option-removed';
      notice.tabIndex = -1;
      notice.textContent = uiText('builder.jumpOptionRemoved');
      inspectorBodyEl.appendChild(notice);
    }

    (d.options || []).forEach(function (opt, idx) {
      var oCard = document.createElement('div');
      oCard.className = 'el-insp-card';
      var oHead = document.createElement('div');
      oHead.className = 'el-insp-card-head';
      oHead.appendChild(document.createTextNode(uiText('Option ') + String.fromCharCode(65 + idx)));
      if ((d.options || []).length > 2) {
        var rmO = document.createElement('button');
        rmO.type = 'button';
        rmO.className = 'el-btn el-btn-danger el-btn-sm';
        rmO.textContent = uiText('Remove');
        var used = jumps.some(rule => rule.value === opt.id);
        if (used) {
          var note = document.createElement('p');
          note.className = 'ac-notice ac-notice-inline';
          note.dataset.tone = 'warning';
          note.id = 'el-jump-option-' + idx;
          note.textContent = uiText('builder.jumpOptionUsed');
          rmO.setAttribute('aria-describedby', note.id);
        }
        rmO.addEventListener('click', function () {
          var removed = mutate(function () { d.options.splice(idx, 1); }, { label: uiText('remove option') });
          if (used && removed) document.getElementById('el-jump-option-removed')?.focus();
        });
        oHead.appendChild(rmO);
      }
      oCard.appendChild(oHead);
      if (note) oCard.appendChild(note);
      if (academyUi) oCard.appendChild(optionContext(opt.label, lang, '', 'option:' + opt.id));
      else {
        oCard.appendChild(fieldText(uiText('Label'), (opt.label && opt.label[lang]) || '', function (v) {
          mutate(function () { opt.label = Model.setLocalized(opt.label, lang, v); }, { recordUndo: false });
        }, false, '', Model.LIMITS.entry.label));
      }
      if (isGraded) {
        oCard.appendChild(fieldCheck(uiText('Mark as correct answer'), !!opt.isCorrect, function (v) {
          mutate(function () { opt.isCorrect = v; }, { label: uiText('toggle correct option') });
        }));
      }
      oCard.appendChild(fieldText(uiText('Option-specific feedback (optional)'), (opt.feedback && opt.feedback[lang]) || '', function (v) {
        mutate(function () { opt.feedback = Model.setLocalized(opt.feedback, lang, v); }, { recordUndo: false });
      }, false, '', Model.LIMITS.entry.feedback, opt.feedback));
      inspectorBodyEl.appendChild(oCard);
    });
    locField(uiText('General Explanation (after answer)'), 'explanation', true);
  }

  function statementOptions(data, lang, defLang) {
    if (!academyUi) return [['myth', uiText('Fabel / Myth')], ['fact', uiText('Feit / Fact')]];
    return academyUi.statementChoices(data, lang, defLang).map(function (item) { return [item.id, item.label]; });
  }

  /* Myth or fact: the right answer, its explanation and source. */
  function buildMythFactInspector(ctx) {
    var d = ctx.d, locField = ctx.locField, sourceHint = ctx.sourceHint, lang = ctx.lang, defLang = ctx.defLang;
    var correct = fieldSelect(uiText('Correct Answer'), d.correctAnswer || 'myth', statementOptions(d, lang, defLang),
      function (v) { mutate(function () { d.correctAnswer = v; }, { label: uiText('change correct answer') }); }, { anchored: true });
    if (academyUi) {
      var pairs = ['default', 'truth'].map(function (pair) {
        return [pair, statementOptions({ answerPair: pair }, lang, defLang).map(option => option[1]).join(' / ')];
      });
      pairs.push(['custom', uiText('statement.custom')]);
      inspectorBodyEl.appendChild(fieldSelect(uiText('statement.pair'), d.answerPair || 'default', pairs, function (pair) {
        mutate(function () {
          if (pair === 'default') delete d.answerPair;
          else d.answerPair = pair;
          if (pair === 'custom') {
            d.mythLabel = Model.loc('', '', '');
            d.factLabel = Model.loc('', '', '');
          } else {
            delete d.mythLabel;
            delete d.factLabel;
          }
        }, { label: uiText('statement.pair') });
      }, { anchored: true }));
      if (d.answerPair === 'custom') {
        ['mythLabel', 'factLabel'].forEach(function (key, index) {
          var input = fieldText(Model.FIELD_LABELS[key], d[key]?.[lang], function (value) {
            if (!mutate(function () { d[key] = Model.setLocalized(d[key], lang, value); }, { recordUndo: false })) return;
            var select = correct.querySelector('select');
            select.options[index].text = statementOptions(d, lang, defLang)[index][1];
            ux.refreshEnhancedSelect(select);
          }, false, key, Model.textLimit('myth_fact', key), d[key]);
          input.querySelector('input').placeholder = statementOptions(d, lang, defLang)[index][1];
          inspectorBodyEl.appendChild(input);
        });
      }
    }
    inspectorBodyEl.appendChild(correct);
    locField(uiText('Explanation Reveal (shown after click)'), 'explanation', true);
    inspectorBodyEl.appendChild(fieldText(uiText('Optional Source Link or DOI'), d.sourceUrl || '', function (v) {
      mutate(function () { d.sourceUrl = v; }, { recordUndo: false });
    }, false, '', Model.LIMITS.url));
    sourceHint();
  }

  // Keep the whole range visible. An imported scale may have other limits; leave those in place until
  // the author deliberately picks a different range.
  function scaleRangeField(data, change) {
    var el = window.Xped.dom.el;
    var group = el('fieldset', 'el-scale-range');
    group.append(el('legend', '', uiText('scale.range')));
    var name = Model.uid('scale');
    [3, 5, 10].forEach(function (max) {
      var label = el('label');
      var radio = el('input');
      radio.type = 'radio';
      radio.name = name;
      radio.value = String(max);
      radio.checked = data.min === 0 && data.max === max;
      radio.addEventListener('change', function () { if (radio.checked) change(max); });
      label.append(radio, el('span', '', '0–' + max));
      group.append(label);
    });
    if (!group.querySelector(':checked')) group.querySelector('legend').append(' · ' + Model.scaleRange(data));
    return group;
  }

  function scaleButton(label, action, className) {
    var button = window.Xped.dom.el('button', className || 'el-btn el-btn-sm', label);
    button.type = 'button';
    button.addEventListener('click', action);
    return button;
  }

  // A preset belongs to the signed-in author. The block gets a copy, so renaming, editing or deleting
  // a saved scale never rewrites an earlier question or any participant's answer.
  function personalScales(block, startNew, apply) {
    var el = window.Xped.dom.el;
    var endpoint = '/api/academy/courses/' + encodeURIComponent(expeditionId) + '/scale-presets';
    var dialog = el('dialog', 'el-dialog el-dialog-sm el-scales-dialog');
    var title = el('h2');
    title.id = Model.uid('scales');
    dialog.setAttribute('aria-labelledby', title.id);
    var header = el('div', 'el-dialog-header');
    var close = scaleButton(uiText('Close'), function () { dialog.close(); }, 'el-icon-btn');
    var body = el('div', 'el-dialog-body');
    var notice = el('p', 'ac-notice ac-notice-inline');
    notice.setAttribute('role', 'alert');
    notice.dataset.tone = 'error';
    notice.hidden = true;
    header.append(title, close);
    dialog.append(header, body);
    document.body.append(dialog);
    dialog.addEventListener('close', function () { dialog.remove(); }, { once: true });
    dialog.showModal();
    var busy = false;
    dialog.addEventListener('cancel', function (event) { if (close.disabled) event.preventDefault(); });

    async function send(method, item, data) {
      if (busy || !dialog.open) return;
      busy = true;
      close.disabled = method !== 'GET';
      body.inert = true;
      notice.hidden = true;
      try {
        var result = await api(endpoint + (item ? '/' + encodeURIComponent(item.id) : ''), {
          method: method, cache: 'no-store', body: JSON.stringify(data),
        });
        if (dialog.open) return result.presets;
      } catch (error) {
        notice.textContent = academyUi.has(error.data?.error) ? error.message : uiText('scale.failed');
        notice.hidden = false;
        notice.scrollIntoView({ block: 'nearest' });
      } finally {
        busy = false;
        close.disabled = false;
        body.inert = false;
      }
    }

    function list(presets) {
      if (!dialog.open) return;
      title.textContent = uiText('scale.mine');
      body.replaceChildren(el('p', 'xped-caption', presets.length ? uiText('scale.private') : uiText('scale.empty')), notice);
      presets.forEach(function (preset) {
        var item = el('section', 'el-scale-item');
        var name = el('h3', '', preset.name + ' · ' + Model.scaleRange(preset));
        name.id = Model.uid('preset');
        item.setAttribute('aria-labelledby', name.id);
        var labels = [preset.minLabel, preset.maxLabel].map(function (label) {
          return Model.getLocalized(label, state.editLang, state.exp.defaultLanguage);
        }).filter(Boolean).join(' – ');
        var actions = el('div', 'el-scale-actions');
        actions.append(
          scaleButton(uiText('scale.use'), function () {
            dialog.close();
            if (currentBlock()?.id === block.id) apply(preset);
          }, 'el-btn el-btn-sm el-btn-primary'),
          scaleButton(uiText('scale.edit'), function () { edit(preset); }),
          scaleButton(uiText('scale.delete'), async function () {
            if (!await showConfirmDialog(uiText('scale.deleteTitle', { name: preset.name }), uiText('scale.unchanged'), uiText('scale.delete'), null, true)) return;
            var items = await send('DELETE', preset, { revision: preset.revision });
            if (items) list(items);
          }, 'el-btn el-btn-sm el-btn-danger')
        );
        item.append(name, el('p', 'xped-caption', labels), actions);
        body.append(item);
      });
      var footer = el('div', 'el-dash-actions');
      footer.append(scaleButton(uiText('scale.saveAs'), function () { edit(); }, 'btn primary'));
      body.append(footer);
      body.scrollTop = 0;
      body.querySelector('button').focus({ preventScroll: true });
    }

    function edit(item) {
      var from = item || block.data;
      var draft = { name: item?.name || '', min: 0, max: from.min === 0 && [3, 5, 10].includes(from.max) ? from.max : 10,
        minLabel: {}, maxLabel: {}, revision: item?.revision };
      title.textContent = item ? uiText('scale.editTitle') : uiText('scale.saveTitle');
      var form = el('form');
      var name = fieldText(uiText('scale.name'), draft.name, function (value) { draft.name = value; }, false, '', 80);
      var input = name.querySelector('input');
      input.required = true;
      input.pattern = '.*\\S.*';
      var highLabels = [];
      var range = scaleRangeField(draft, function (max) {
        draft.max = max;
        highLabels.forEach(function (refresh) { refresh(); });
      });
      form.append(el('p', 'xped-caption', item ? uiText('scale.unchanged') : uiText('scale.private')), name, range);
      [state.editLang, state.editLang === 'nl' ? 'de' : 'nl'].forEach(function (lang) {
        var row = el('div', 'el-scale-pair');
        ['minLabel', 'maxLabel'].forEach(function (key) {
          draft[key][lang] = from[key]?.[lang] || '';
          var field = fieldText('', draft[key][lang], function (value) { draft[key][lang] = value; }, false, '', Model.textLimit('scale', key));
          function refresh() {
            field.querySelector('label').textContent = uiText('scale.at', {
              n: key === 'minLabel' ? 0 : draft.max, language: lang.toUpperCase(),
            });
          }
          refresh();
          if (key === 'maxLabel') highLabels.push(refresh);
          field.querySelector('input').lang = lang;
          row.append(field);
        });
        form.append(row);
      });
      var footer = el('div', 'el-dash-actions');
      var save = el('button', 'btn primary', uiText('scale.save'));
      save.type = 'submit';
      footer.append(scaleButton(uiText('Cancel'), function () { dialog.close(); }, 'btn secondary'), save);
      form.append(notice, footer);
      form.addEventListener('submit', async function (event) {
        event.preventDefault();
        var items = await send(item ? 'PUT' : 'POST', item, draft);
        if (items) {
          dialog.close();
          showToast(uiText('scale.saved'));
        } else input.focus();
      });
      notice.hidden = true;
      body.replaceChildren(form);
      input.focus();
    }
    if (startNew) edit();
    else {
      title.textContent = uiText('scale.mine');
      body.append(el('p', 'xped-caption', uiText('scale.loading')), notice);
      send('GET').then(function (items) {
        if (items) list(items);
        else body.firstChild.remove();
      });
    }
  }

  /* A scale: anchor presets, end labels, a helper note and the group average. */
  function buildScaleInspector(ctx) {
    var blk = ctx.blk, d = ctx.d, locField = ctx.locField;
    function apply(preset) {
      var target = academyUi ? findLiveBlock(blk.id)?.data : d;
      if (!preset || !target) return;
      mutate(function () {
        target.min = preset.min;
        target.max = preset.max;
        target.minLabel = Object.assign(Model.loc('', '', ''), preset.minLabel);
        target.maxLabel = Object.assign(Model.loc('', '', ''), preset.maxLabel);
      }, { label: uiText('apply scale preset') });
    }
    var presetOpts = [['', uiText('Apply anchor preset…')]].concat(
      (Model.SCALE_ANCHOR_PRESETS || []).map(function (pr) { return [pr.id, pr.label]; })
    );
    inspectorBodyEl.appendChild(fieldSelect(uiText('Quick Anchor Preset'), '', presetOpts, function (pid) {
      apply((Model.SCALE_ANCHOR_PRESETS || []).find(function (p) { return p.id === pid; }));
    }));
    if (academyUi) inspectorBodyEl.appendChild(scaleRangeField(d, function (max) {
      mutate(function () { d.min = 0; d.max = max; }, { label: uiText('scale.range') });
    }));
    locField(uiText('Left Endpoint Label'), 'minLabel', false);
    locField(uiText('Right Endpoint Label'), 'maxLabel', false);
    if (academyUi) {
      var actions = window.Xped.dom.el('div', 'el-scale-actions');
      actions.append(
        scaleButton(uiText('scale.mine'), function () { personalScales(blk, false, apply); }),
        scaleButton(uiText('scale.saveAs'), function () { personalScales(blk, true, apply); })
      );
      inspectorBodyEl.append(actions);
    }
    locField(uiText('Helper Note'), 'feedback', true);
    inspectorBodyEl.appendChild(peerToggle(blk, uiText('Show anonymous peer average'), uiText('toggle peer average')));
  }

  /* A word cloud: whether the group's words are shown. */
  function buildWordcloudInspector(ctx) {
    var blk = ctx.blk;
    inspectorBodyEl.appendChild(peerToggle(blk, uiText('Show anonymous peer word cloud'), uiText('toggle peer word cloud')));
  }

  /* A ranking: its items. */
  function buildRankingInspector(ctx) {
    var d = ctx.d, lang = ctx.lang;
    (d.items || []).forEach(function (it, idx) {
      inspectorBodyEl.appendChild(fieldText(uiText('Item ') + (idx + 1), it.label[lang], function (v) {
        mutate(function () { it.label = Model.setLocalized(it.label, lang, v); }, { recordUndo: false });
      }, false, '', Model.LIMITS.entry.label, it.label));
    });
    var addRank = document.createElement('button');
    addRank.type = 'button';
    addRank.className = 'el-btn el-btn-sm';
    addRank.textContent = uiText('+ Add Item');
    addRank.addEventListener('click', function () {
      mutate(function () { d.items.push({ id: Model.uid('opt'), label: Model.loc('', '', '') }); }, { label: uiText('add ranking item') });
    });
    inspectorBodyEl.appendChild(addRank);
  }

  /* A picture with points: the chosen point, then each point's texts, colour and place. */
  function buildHotspotInspector(ctx) {
    var blk = ctx.blk, d = ctx.d, lang = ctx.lang, defLang = ctx.defLang, pair = ctx.pair, locField = ctx.locField, setFigureMedia = ctx.setFigureMedia;
    var selectedPin = (d.pins || []).find(function (p) { return p.id === state.selectedPinId; }) || (d.pins || [])[0];
    if (selectedPin) {
      var preview = document.createElement('figure');
      preview.className = 'xped-inspector-pin';
      var imgUrl = Model.resolveMediaUrl(d.media, null, lang, assetUrl);
      if (imgUrl) {
        var thumb = document.createElement('div');
        thumb.className = 'xped-inspector-pin-image';
        var previewImage = document.createElement('img');
        previewImage.alt = '';
        setMediaSource(previewImage, imgUrl);
        var markers = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        markers.classList.add('xped-hotspot-overlay');
        markers.setAttribute('aria-hidden', 'true');
        markers.appendChild(Blocks.pinMarker(selectedPin, d.pins.indexOf(selectedPin) + 1));
        thumb.append(previewImage, markers);
        preview.appendChild(thumb);
      }
      var previewCaption = document.createElement('figcaption');
      previewCaption.textContent = Model.getLocalized(pair.step.title, lang, defLang) + ' · ' + (Model.getLocalized(selectedPin.label, lang, defLang) || uiText('Pin ') + (d.pins.indexOf(selectedPin) + 1));
      preview.appendChild(previewCaption);
      inspectorBodyEl.appendChild(preview);
      if (d.pins.length > 1) {
        var selector = fieldSelect(uiText('Selected point'), selectedPin.id, d.pins.map(function (pin, index) {
          return [pin.id, (index + 1) + '. ' + (Model.getLocalized(pin.label, lang, defLang) || uiText('Untitled point'))];
        }), function (id) {
          state.selectedPinId = id;
          renderInspector();
          renderCanvas();
          if (!academyUi) {
            inspectorBodyEl.querySelector('.is-selected-pin input')?.focus({preventScroll:true});
            return;
          }
          // The point's texts are on the slide now; the keyboard stays on this list.
          var list = inspectorBodyEl.querySelector('.xped-phone-pin-selector select');
          (list ? list._appSelectInstance?.button || list : inspectorBodyEl.querySelector('.xped-phone-pin-selector .el-dd-trigger'))?.focus({preventScroll:true});
        });
        selector.classList.add('xped-phone-pin-selector');
        inspectorBodyEl.appendChild(selector);
      }
    }
    (d.pins || []).forEach(function (pin, idx) {
      var pCard = document.createElement('div');
      pCard.className = 'el-insp-card';
      pCard.dataset.pinId = pin.id;
      pCard.classList.toggle('is-selected-pin', pin === selectedPin);
      var pHead = document.createElement('div');
      pHead.className = 'el-insp-card-head';
      var pinHeading = document.createElement('button');
      pinHeading.type = 'button';
      pinHeading.className = 'el-btn el-btn-sm';
      pinHeading.textContent = uiText('Pin ') + (idx + 1);
      pinHeading.setAttribute('aria-pressed', String(pin === selectedPin));
      pinHeading.onclick = function () {
        state.selectedPinId = pin.id;
        renderInspector();
        renderCanvas();
        // Choosing a point shows its texts on the slide; in the Academy the keyboard stays on this button.
        var card = '[data-pin-id="' + CSS.escape(pin.id) + '"]';
        inspectorBodyEl.querySelector(academyUi ? card + ' > .el-insp-card-head > button' : card + ' input')?.focus({ preventScroll:true });
      };
      pHead.appendChild(pinHeading);
      // Academy: moving and removing a point are the icon buttons of every list in the settings, beside its name.
      if (academyUi) {
        pHead.appendChild(listRow(idx, d.pins.length, function (delta) {
          mutate(function () { swapEntries(d.pins, idx + delta, idx); }, { label: uiText('reorder pin') });
        }, function () {
          removeWithUndo(blk.id, d, 'pins', pin, idx, { remove: uiText('delete hotspot pin'), removed: uiText('Pin removed.'), restore: uiText('restore pin') });
        }, pinHeading.textContent));
      } else {
        var pActs = document.createElement('div');
        pActs.className = 'el-btn-row';
        if ((d.pins || []).length > 1) {
          var pUp = document.createElement('button');
          pUp.type = 'button';
          pUp.className = 'el-btn el-btn-sm';
          pUp.textContent = '↑';
          pUp.title = uiText('Move pin earlier');
          pUp.disabled = idx === 0;
          pUp.addEventListener('click', function () {
            mutate(function () { swapEntries(d.pins, idx - 1, idx); }, { label: uiText('reorder pin') });
          });
          var pDn = document.createElement('button');
          pDn.type = 'button';
          pDn.className = 'el-btn el-btn-sm';
          pDn.textContent = '↓';
          pDn.title = uiText('Move pin later');
          pDn.disabled = idx === d.pins.length - 1;
          pDn.addEventListener('click', function () {
            mutate(function () { swapEntries(d.pins, idx + 1, idx); }, { label: uiText('reorder pin') });
          });
          pActs.append(pUp, pDn);
        }
        var pDel = document.createElement('button');
        pDel.type = 'button';
        pDel.className = 'el-btn el-btn-danger el-btn-sm';
        pDel.textContent = uiText('Remove');
        pDel.addEventListener('click', function () {
          removeWithUndo(blk.id, d, 'pins', pin, idx, { remove: uiText('delete hotspot pin'), removed: uiText('Pin removed.'), restore: uiText('restore pin') });
        });
        pActs.appendChild(pDel);
        pHead.appendChild(pActs);
      }
      pCard.appendChild(pHead);

      if (academyUi) {
        // The slide shows the texts of the chosen point under the picture; they are typed there.
        pCard.append(optionContext(pin.label, lang, 'is-title', 'pinLabel:' + pin.id), optionContext(pin.detail, lang, '', 'pinDetail:' + pin.id));
      } else {
        pCard.appendChild(syncKey(fieldText(uiText('Pin Title'), (pin.label && pin.label[lang]) || '', function (v) {
          mutate(function () { pin.label = Model.setLocalized(pin.label, lang, v); }, { recordUndo: false });
        }, false, '', Model.LIMITS.entry.label), 'pinLabel:' + pin.id));
        pCard.appendChild(syncKey(fieldText(uiText('Pin Explanation'), (pin.detail && pin.detail[lang]) || '', function (v) {
          mutate(function () { pin.detail = Model.setLocalized(pin.detail, lang, v); }, { recordUndo: false });
        }, true, '', Model.LIMITS.entry.detail), 'pinDetail:' + pin.id));
      }

      // Pin colors
      var swRow = document.createElement('div');
      swRow.className = 'el-swatch-row';
      (Model.HOTSPOT_PIN_COLORS || []).forEach(function (col) {
        var swBtn = document.createElement('button');
        swBtn.type = 'button';
        swBtn.className = 'el-swatch-btn' + ((pin.color || '#0072CE').toUpperCase() === col.hex ? ' is-active' : '');
        swBtn.appendChild(Blocks.colorSwatch(col.hex));
        swBtn.title = col.label;
        swBtn.setAttribute('aria-pressed', String((pin.color || '#0072CE').toUpperCase() === col.hex));
        swBtn.setAttribute('aria-label', uiText('Pin ') + (idx + 1) + uiText(' color: ') + col.label);
        swBtn.addEventListener('click', function () {
          mutate(function () { pin.color = col.hex; }, { label: uiText('change pin color') });
        });
        swRow.appendChild(swBtn);
      });
      pCard.appendChild(swRow);

      // X/Y coordinate inputs
      var coordRow = document.createElement('div');
      coordRow.className = 'el-coord-row';
      ['x', 'y'].forEach(function (axis) {
        var cw = document.createElement('div');
        cw.className = 'el-field';
        var cl = document.createElement('label');
        cl.textContent = axis.toUpperCase() + ' %';
        var ci = document.createElement('input');
        cl.htmlFor = ci.id = Model.uid('pin-coordinate');
        ci.type = 'number';
        ci.min = '0';
        ci.max = '100';
        ci.value = String(Math.round(pin[axis] ?? 50));
        ci.addEventListener('change', function () {
          if (!ci.value || !ci.checkValidity()) { ci.reportValidity(); return; }
          var nv = Number(ci.value);
          mutate(function () { pin[axis] = nv; }, { recordUndo: false });
        });
        cw.append(cl, ci);
        coordRow.appendChild(cw);
      });
      pCard.appendChild(coordRow);
      inspectorBodyEl.appendChild(pCard);
    });
    inspectorBodyEl.appendChild(buildVisualPicker(d.media, blk, setFigureMedia, false));
    locField(uiText('Image Alt Description'), 'alt', false);
  }

  /* A balance scale: its labels, colours, items and tips. The Academy edits every item in one table too. */
  function buildBalanceInspector(ctx) {
    var blk = ctx.blk, d = ctx.d, lang = ctx.lang, defLang = ctx.defLang, locField = ctx.locField;
    if (academyUi) {
      [['items', readOnlyView() ? uiText('balanceItems.view') : uiText('balanceItems.open')], ['texts', uiText('balanceTexts.open')], ['posts', uiText('balanceItems.posts')]].forEach(function ([view, text]) {
        inspectorBodyEl.appendChild(balanceItemsButton(blk.id, view, text));
      });
      // Which items have a post, without opening the overview.
      var visible = (d.factors || []).filter(function (factor) { return !factor.hidden; });
      var posts = itemsNode('p', 'el-inspector-hint', uiText('balanceItems.postsCount', {
        count: visible.filter(function (factor) { return !!factor.post; }).length, total: visible.length,
      }));
      posts.id = Model.uid('hint');
      inspectorBodyEl.lastElementChild.setAttribute('aria-describedby', posts.id);
      inspectorBodyEl.appendChild(posts);
    }
    // How people fill it in. Both views keep scores, so the author can switch at any time without losing answers.
    var viewLabel = academyUi ? uiText('builder.balanceView') : 'View';
    var view = choiceRow(viewLabel, d.scaleStyle === 'classic' ? 'classic' : 'scores', [
      ['scores', academyUi ? uiText('builder.balanceViewScores') : 'New: 1 to 5 per item'],
      ['classic', academyUi ? uiText('builder.balanceViewClassic') : 'Classic: tap, 3 levels'],
    ], function (value) {
      if (value !== (d.scaleStyle === 'classic' ? 'classic' : 'scores')) mutate(function () { d.scaleStyle = value; }, { label: viewLabel });
    });
    var viewHelp = document.createElement('p');
    viewHelp.className = 'el-inspector-hint';
    viewHelp.id = Model.uid('hint');
    viewHelp.textContent = academyUi ? uiText('builder.balanceViewHelp') : 'You can switch at any time; answers are kept.';
    view.querySelector('.el-choice-row').setAttribute('aria-describedby', viewHelp.id);
    view.appendChild(viewHelp);
    inspectorBodyEl.appendChild(view);
    locField(uiText('Left Label (Load)'), 'loadLabel', false);
    locField(uiText('Right Label (Resources)'), 'resourceLabel', false);
    // Every item below names its side with these words.
    inspectorBodyEl.querySelectorAll('[data-field-key="loadLabel"], [data-field-key="resourceLabel"]').forEach(function (input) {
      input.addEventListener('input', followInInspector);
    });
    inspectorBodyEl.appendChild(fieldCheck(uiText('builder.ownFactors'), d.allowLearnerPersonalize !== false, function (v) {
      mutate(function () { d.allowLearnerPersonalize = v; }, { label: uiText('toggle learner personalization') });
    }));
    balanceColours(d, lang, defLang);
    // Overige has one colour per balance, chosen from the colours of the stations.
    var otherColor = d.otherColor || 'coral';
    // Lecture Processor's own editor speaks English.
    inspectorBodyEl.appendChild(buildColorRow(academyUi ? uiText('balanceItems.otherColor') : 'Colour of Other', otherColor, otherColor, false, function (v) {
      mutate(function () { d.otherColor = v; }, { label: academyUi ? uiText('balanceItems.otherColor') : 'Colour of Other' });
    }));
    // A colour that a group also has leaves Overige recognisable on the beamer only by its ring.
    if (academyUi && balanceGroup(otherColor) !== 'other') {
      var clash = itemsNode('div', 'ac-notice el-other-clash');
      clash.dataset.tone = 'warning';
      clash.setAttribute('role', 'status');
      var groupName = balanceGroupChoices(d).find(function (entry) { return entry[0] === otherColor; })[1];
      clash.appendChild(itemsNode('p', 'ac-notice-text', uiText('balanceItems.otherColorClash', { group: groupName })));
      inspectorBodyEl.appendChild(clash);
    }
    // In the order of the slide; an item moves among the items of its own group.
    var ordered = academyUi ? balanceInOrder(d) : d.factors || [];
    ordered.forEach(function (f, idx) {
      var near = academyUi ? ordered.filter(function (other) {
        return other.category === f.category && (d.scaleStyle === 'classic' || balanceGroup(other.domain) === balanceGroup(f.domain));
      }) : ordered;
      var at = near.indexOf(f);
      var factorName = Model.getLocalized(f.label, lang, state.exp.defaultLanguage) || uiText('Factor ') + (idx + 1);
      var tools = listRow(at, near.length, function (delta) {
        mutate(function () { swapEntries(d.factors, d.factors.indexOf(f), d.factors.indexOf(near[at + delta])); }, { label: uiText('builder.moveOption') });
      }, d.factors.length > 2 ? function () {
        mutate(function () { d.factors.splice(d.factors.indexOf(f), 1); }, { label: academyUi ? uiText('balanceItems.removeUndo') : 'remove balance factor' });
      } : null, factorName);
      var fCard = inspectorCard(uiText('Factor ') + (idx + 1), tools);
      fCard.appendChild(academyUi ? optionContext(f.label, lang, '', 'factorLabel:' + f.id) : syncKey(fieldText(uiText('Label'), (f.label && f.label[lang]) || '', function (v) {
        mutate(function () { f.label = Model.setLocalized(f.label, lang, v); }, { recordUndo: false });
      }, false, '', Model.LIMITS.entry.label), 'factorLabel:' + f.id));
      if (academyUi && d.scaleStyle !== 'classic') fCard.appendChild(balanceScoreFields(f, factorName, lang, defLang, d));
      fCard.appendChild(fieldCheck(uiText('builder.factorHidden'), !!f.hidden, function (v) {
        mutate(function () { if (v) f.hidden = true; else delete f.hidden; }, { label: uiText('builder.factorHidden') });
      }));
      fCard.appendChild(fieldSelect(academyUi ? uiText('balanceItems.side') : 'Side', f.category === 'resource' ? 'resource' : 'load', balanceSides(d, lang, defLang), function (v) {
        mutate(function () { f.category = v; }, { label: academyUi ? uiText('balanceItems.changeSide') : 'change factor side' });
      }));
      fCard.appendChild(fieldSelect(academyUi ? uiText('balanceItems.group') : 'Group', balanceGroup(f.domain), balanceGroupChoices(d), function (v) {
        // A colour from before the groups stays until the author picks another group.
        if (v !== balanceGroup(f.domain)) mutate(function () { f.domain = v; }, { label: academyUi ? uiText('balanceItems.changeGroup') : 'change factor color' });
      }));
    });
    var full = d.factors.length >= Model.MAX_FACTORS;
    addButton(uiText('+ Add Factor'), full, function () {
      var id = Model.uid('opt');
      if (mutate(function () {
        d.factors.push({ id: id, label: Model.loc('', '', ''), category: 'resource', domain: 'psycho' });
      }, { label: academyUi ? uiText('balanceItems.addUndo') : 'add balance factor' }) && academyUi) focusTextOnSlide(blk.id, 'factorLabel:' + id);
    });
    var missing = Model.balanceFactors().filter(function (factor) {
      return !d.factors.some(function (other) { return other.id === factor.id; });
    }).slice(0, Model.MAX_FACTORS - d.factors.length);
    if (missing.length && d.factors.some(function (factor) { return /^std_/.test(factor.id); })) {
      addButton(uiText('builder.restoreFactors', { count: missing.length }), false, function () {
        mutate(function () { d.factors = d.factors.concat(missing); }, { label: uiText('builder.restoreFactors', { count: missing.length }) });
      });
    }
    if (full) {
      var limit = document.createElement('p');
      limit.className = 'xped-caption';
      limit.textContent = itemLimitText();
      inspectorBodyEl.appendChild(limit);
    }
    locField(uiText('Tip: High Load'), 'overloadTip', true);
    locField(uiText('Tip: Balanced'), 'balancedTip', true);
  }
  // Opens the items of a balance, its other words, or the posts that go with the items.
  function balanceItemsButton(blockId, view, text) {
    var open = itemsNode('button', 'el-btn el-balance-items-open' + (view === 'items' ? ' el-btn-primary' : ''), text);
    open.type = 'button';
    open.dataset.balanceItems = blockId;
    open.dataset.itemsView = view;
    // Reading only, the overview opens to read.
    if (readOnlyView()) open.dataset.reading = '';
    open.addEventListener('click', function () { openBalanceItems(blockId, open, { view: view }); });
    return open;
  }
  function itemLimitText() {
    return academyUi ? uiText('balanceItems.limit', { max: Model.MAX_FACTORS }) : 'A balance has at most ' + Model.MAX_FACTORS + ' items.';
  }

  /* ---- The items of a balance ---- */
  // Coral and general in earlier courses count as Overige. Keep their stored colours until they change groups.
  function balanceGroup(domain) { return window.XpedBalance.groupOf(domain); }
  function balanceGroupChoices(d) {
    var names = academyUi ? { bio: uiText('balance.bio'), psycho: uiText('balance.psycho'), social: uiText('balance.social'), other: uiText('balanceItems.groupOther') }
      : { bio: 'Body', psycho: 'Thoughts and feelings', social: 'Environment and work', other: 'Other' };
    // Overige can have a name of its own in this balance.
    if (academyUi && d) names.other = Model.getLocalized(d.textOther, state.editLang, state.exp.defaultLanguage).trim() || names.other;
    return window.XpedBalance.allGroups().map(function (group) {
      return [group, window.XpedBalance.groupName(group, names)];
    });
  }

  // The same menu opens from the dots, a context click or the keyboard. Use the current label even
  // when the author just typed it on the canvas.
  function itemMenu(row, label, fallback, actions) {
    var button = itemsNode('button', 'el-item-menu');
    button.type = 'button';
    button.append(Icons.icon('more', 18));
    button.setAttribute('aria-haspopup', 'menu');
    button.setAttribute('aria-expanded', 'false');
    function title() { return label.textContent.trim() || fallback; }
    function name() {
      button.title = uiText('builder.outlineActions', { title: title() });
      button.setAttribute('aria-label', button.title);
    }
    function open(event) {
      event.preventDefault();
      event.stopPropagation();
      if (!canChange()) return;
      if (event.type === 'click' && outlineMenu?.origin === button) return closeOutlineMenu(true);
      var point = event.type === 'contextmenu' && (event.clientX || event.clientY)
        ? { x: event.clientX, y: event.clientY } : null;
      openActionMenu({ kind: 'item' }, button, point, { title: title(), items: actions(button) });
    }
    name();
    label.addEventListener('input', name);
    button.addEventListener('click', open);
    row.addEventListener('contextmenu', open);
    row.addEventListener('keydown', function (event) {
      if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) open(event);
    });
    row.append(button);
  }

  // Only items present at the last save could already have responses.
  function savedBalanceIds(blockId) {
    for (var mod of acceptedCourse?.modules || []) {
      for (var step of mod.steps || []) {
        var saved = (step.blocks || []).find(function (block) { return block.id === blockId; });
        if (saved) return new Set((saved.data.factors || []).map(function (factor) { return factor.id; }));
      }
    }
    return new Set();
  }

  function checkBalanceAnswers(blockId, id) {
    return api('/api/elearning/expeditions/' + encodeURIComponent(expeditionId) + '/outline-results?block=' + encodeURIComponent(blockId) + '&factor=' + encodeURIComponent(id))
      .then(function (res) { return (res.answers || 0) > 0 ? 'yes' : 'no'; });
  }

  async function removeBalanceTile(block, factor, button) {
    if (button.hasAttribute('aria-busy') || block.data.factors.length <= 2) return;
    button.setAttribute('aria-busy', 'true');
    var found = savedBalanceIds(block.id).has(factor.id)
      ? await checkBalanceAnswers(block.id, factor.id).catch(function () { return 'unknown'; }) : 'no';
    button.removeAttribute('aria-busy');
    var factors = block.data.factors;
    var index = factors.indexOf(factor);
    if (!button.isConnected || !canChange() || index < 0 || factors.length <= 2) return;
    // Keep the table's warning and "hide instead" choice for existing answers, including a failed check.
    if (found !== 'no') return openBalanceItems(block.id, button, { warning: { id: factor.id, found: found } });
    if (!mutate(function () { factors.splice(index, 1); }, { label: uiText('balanceItems.removeUndo') })) return;
    var next = factors[Math.min(index, factors.length - 1)];
    // Keep focus on the menu, outside the editable label, so Cmd/Ctrl+Z restores the removed item.
    canvasCardEl.querySelector('[data-block-id="' + CSS.escape(block.id) + '"] [data-factor-id="' + CSS.escape(next.id) + '"] .el-item-menu')?.focus({ preventScroll: true });
    var change = state.undoStack.at(-1);
    showToast(uiText('balanceItems.removed'), function () {
      if (state.undoStack.at(-1) === change) performUndo();
    });
  }

  // The grip drags only an item of this balance. A button on the same tile gives touch and keyboard users
  // the same choices, including the other side. Neither path changes the ID or the answers for the item.
  function editBalanceTiles(box, block) {
    var data = block.data;
    var sideNames = new Map(balanceSides(data, state.editLang, state.exp.defaultLanguage));
    var groupNames = new Map(balanceGroupChoices(data));
    var dragging = null;
    var target = null;
    box.querySelector('.xb-intro').textContent = uiText('categories.hint');
    function move(factor, side, group, anchor) {
      var previous = balanceGroup(factor.domain);
      if (side === factor.category && group === previous) return;
      var name = Model.getLocalized(factor.label, state.editLang, state.exp.defaultLanguage) || uiText('balanceItems.item');
      if (!mutate(function () {
        factor.category = side;
        if (group !== previous) factor.domain = group;
      }, { label: uiText('categories.move') })) return;
      var trigger = focusColorAnchor(anchor);
      if (trigger) trigger.scrollIntoView({ block: 'center' });
      var change = state.undoStack.at(-1);
      showToast(uiText('categories.moved', { item: name, group: groupNames.get(group), side: sideNames.get(side) }), function () {
        // A later edit must never be undone by this message.
        if (state.undoStack.at(-1) === change) performUndo();
      });
    }
    box.querySelectorAll('.xb-panel').forEach(function (panel) {
      var side = panel.querySelector('.xb-panel-title').dataset.side;
      panel.dataset.side = side;
      // Include empty groups as destinations during a drag, without adding empty headings to the canvas.
      groupNames.forEach(function (name, group) {
        var section = panel.querySelector('.xb-group[data-group="' + CSS.escape(group) + '"]');
        if (section && !section.hidden) return;
        var drop = itemsNode('div', 'el-factor-drop');
        drop.dataset.group = group;
        drop.append(balanceDot(data, { domain: group }), name, itemsNode('span', '', uiText('categories.drop')));
        panel.append(drop);
      });
    });
    function clearTarget() {
      if (target) target.classList.remove('is-factor-target');
      target = null;
    }
    function finish() {
      clearTarget();
      box.classList.remove('is-moving-item');
      if (dragging) dragging.tile.classList.remove('is-factor-moving');
      dragging = null;
    }
    box.querySelectorAll('[data-factor-id]').forEach(function (tile) {
      var factor = data.factors.find(function (item) { return item.id === tile.dataset.factorId; });
      var label = tile.querySelector('.xb-tile-name,.xb-chip-name');
      var dot = tile.querySelector('.xb-dot');
      var button = itemsNode('button', 'el-factor-category');
      button.type = 'button';
      button.dataset.colorFor = 'factor:' + block.id + ':' + factor.id;
      button.setAttribute('aria-haspopup', 'menu');
      button.setAttribute('aria-expanded', 'false');
      var grip = itemsNode('span', 'el-factor-grip');
      grip.append(Icons.icon('grip', 18));
      grip.draggable = true;
      grip.setAttribute('aria-hidden', 'true');
      dot.replaceWith(grip, button);
      button.append(dot);
      itemMenu(tile, label, uiText('balanceItems.item'), function (trigger) {
        return [
          { label: uiText('balanceItems.group'), icon: 'sliders', run: function () { button.click(); } },
          { label: uiText('balanceItems.remove'), icon: 'trash', danger: true,
            why: data.factors.length <= 2 ? uiText('balanceItems.minimum') : '',
            run: function () { removeBalanceTile(block, factor, trigger); } },
        ];
      });
      function describe() {
        var item = label.textContent.trim() || uiText('balanceItems.item');
        button.title = uiText('categories.pick', { item: item }) + ' · ' + groupNames.get(balanceGroup(factor.domain));
        button.setAttribute('aria-label', button.title);
        grip.title = uiText('categories.drag', { item: item });
      }
      describe();
      label.addEventListener('input', describe);
      button.addEventListener('click', function (event) {
        event.stopPropagation();
        var other = factor.category === 'load' ? 'resource' : 'load';
        var current = balanceGroup(factor.domain);
        openDomainColorMenu(button, current, false, function (group) {
          move(factor, factor.category, group, button);
        }, { data: data, label: uiText('categories.switchSide', { side: sideNames.get(other) }),
          switchSide: function () { move(factor, other, current, button); } });
      });
      grip.addEventListener('click', function (event) { event.stopPropagation(); button.click(); });
      grip.addEventListener('dragstart', function (event) {
        event.stopPropagation();
        closeColorPopover();
        dragging = { factor: factor, tile: tile, button: button };
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('application/x-xped-balance-item', factor.id);
        event.dataTransfer.setDragImage(tile, 16, 16);
        box.classList.add('is-moving-item');
        tile.classList.add('is-factor-moving');
      });
      grip.addEventListener('dragend', function (event) { event.stopPropagation(); finish(); });
    });
    box.addEventListener('dragover', function (event) {
      if (!dragging) return;
      event.preventDefault();
      event.stopPropagation();
      var dest = event.target.closest('.xb-group,.el-factor-drop,.xb-chip,.xb-panel-title');
      if (dest !== target) {
        clearTarget();
        target = dest;
        if (target) target.classList.add('is-factor-target');
      }
      event.dataTransfer.dropEffect = target ? 'move' : 'none';
    });
    box.addEventListener('dragleave', function (event) {
      if (!box.contains(event.relatedTarget)) clearTarget();
    });
    box.addEventListener('drop', function (event) {
      if (!dragging) return;
      event.preventDefault();
      event.stopPropagation();
      var dest = event.target.closest('.xb-group,.el-factor-drop,.xb-chip,.xb-panel-title');
      var source = dragging;
      finish();
      if (dest) move(source.factor, dest.closest('.xb-panel').dataset.side,
        dest.dataset.group || balanceGroup(source.factor.domain), source.button);
    });
  }
  // The sides by the names the balance itself gives them, in the language being edited.
  function balanceSides(d, lang, defLang) {
    return [['load', Model.getLocalized(d.loadLabel, lang, defLang) || uiText('Load (Draaglast)')],
      ['resource', Model.getLocalized(d.resourceLabel, lang, defLang) || uiText('Resource (Draagkracht)')]];
  }
  // The items as the slide shows them: per side, and in the view with scores per group.
  function balanceInOrder(d) {
    var groups = window.XpedBalance.allGroups();
    function place(factor) {
      return (factor.category === 'resource' ? groups.length : 0) + (d.scaleStyle === 'classic' ? 0 : groups.indexOf(balanceGroup(factor.domain)));
    }
    return (d.factors || []).slice().sort(function (a, b) { return place(a) - place(b); });
  }
  // The dot of an item, as on the slide: its group's colour, and for Overige the colour the author chose.
  function balanceDot(d, factor) {
    var dot = itemsNode('span', 'xb-dot');
    dot.dataset.group = balanceGroup(factor.domain);
    if (dot.dataset.group === 'other') dot.dataset.tone = d.otherColor || 'coral';
    dot.setAttribute('aria-hidden', 'true');
    return dot;
  }
  function nameBalanceDot(button, factor, name, d) {
    var group = balanceGroupChoices(d).find(function (entry) { return entry[0] === balanceGroup(factor.domain); });
    button.title = uiText('categories.pick', { item: name }) + ' · ' + group[1];
    button.setAttribute('aria-label', button.title);
  }
  /* The dot in the table and in the overview of posts opens the same menu as the dot on the slide: another group,
     the other side or the categories themselves. */
  function balanceDotButton(d, factor, key, name, move) {
    var button = itemsNode('button', 'el-items-dot');
    button.type = 'button';
    button.dataset.colorFor = key + ':' + factor.id;
    button.setAttribute('aria-haspopup', 'menu');
    button.setAttribute('aria-expanded', 'false');
    var group = balanceGroup(factor.domain);
    nameBalanceDot(button, factor, name, d);
    button.append(balanceDot(d, factor));
    button.addEventListener('click', function () {
      var other = factor.category === 'resource' ? 'load' : 'resource';
      var side = new Map(balanceSides(d, state.editLang, state.exp.defaultLanguage || 'nl')).get(other);
      openDomainColorMenu(button, group, false, function (picked) {
        if (picked !== group) move({ domain: picked }, button);
      }, { data: d, label: uiText('categories.switchSide', { side: side }), switchSide: function () { move({ category: other }, button); } });
    });
    return button;
  }
  // The grey text of an empty field: what participants see in this language until the author writes it. The question
  // and end labels of a side come from the same words the participants' pages use (XpedBalance.words).
  var ASK_WORDS = { question: 'Question', lowLabel: 'Low', highLabel: 'High' };
  function balancePlaceholder(factor, key, lang, defLang, d) {
    var other = Model.getLocalized(factor[key], lang, defLang);
    if (String(other || '').trim()) return other;
    if (key === 'label') return uiText('balanceItems.namePlaceholder');
    var words = window.XpedBalance ? window.XpedBalance.wordsOf(d, lang, function (text) { return Model.getLocalized(text, lang, defLang); }) : {};
    return words[(factor.category === 'resource' ? 'resource' : 'load') + ASK_WORDS[key]] || '';
  }

  // The compact settings and the full table use the same participant defaults, limits and language.
  function balanceTextInput(factor, key, lang, defLang, wrap, d) {
    var input = itemsNode(wrap ? 'textarea' : 'input', 'el-items-input');
    input.id = Model.uid('item');
    if (wrap) input.rows = 1;
    else input.type = 'text';
    var limit = Model.textLimit('entry', key);
    input.maxLength = limit;
    input.value = factor[key]?.[lang] || '';
    input.placeholder = balancePlaceholder(factor, key, lang, defLang, d);
    window.XpedInlineEditor?.bind(input, factor[key], lang);
    input.addEventListener('keydown', function (event) {
      if (event.key === 'Enter' && !event.isComposing) event.preventDefault();
    });
    input.addEventListener('input', function () {
      var text = clipText(input.value.replace(/\n/g, ' '), limit);
      if (text !== input.value) input.value = text;
      if (Array.from(text).length >= limit) tellLimit(limit);
    });
    return input;
  }

  function balanceScoreFields(factor, name, lang, defLang, d) {
    var table = itemsNode('table', 'el-score-words');
    table.setAttribute('aria-label', name);
    var rows = table.createTBody();
    [['question', uiText('balanceItems.question')], ['lowLabel', uiText('balanceItems.low'), '1'],
      ['highLabel', uiText('balanceItems.high'), '5']].forEach(function ([key, title, score]) {
      var row = rows.insertRow();
      var head = itemsNode('th');
      head.scope = 'row';
      var input = balanceTextInput(factor, key, lang, defLang, true, d);
      var label = itemsNode('label', '', score || title);
      label.htmlFor = input.id;
      if (score) input.setAttribute('aria-label', title);
      head.append(label);
      row.append(head);
      var cell = row.insertCell();
      var field = itemsNode('div', 'el-field el-score-cell');
      field.dataset.hint = input.placeholder;
      field.append(input);
      cell.append(field);
      input.addEventListener('input', function () {
        mutate(function () { factor[key] = Model.setLocalized(factor[key], lang, input.value); }, { recordUndo: false });
        if (!input.value) {
          input.placeholder = balancePlaceholder(factor, key, lang, defLang, d);
          field.dataset.hint = input.placeholder;
        }
      });
    });
    return table;
  }

  /* The Instagram posts an author can link to an item, from the list the page names. Learner pages never load
     the list: an item keeps the post's code and its title in every language. A failed load is tried again later. */
  var POST_CODE = /^[A-Za-z0-9_-]{5,64}$/;
  var instagramPosts = null;
  var postsFailedAt = 0;
  // The list as last loaded, so the overview shows it at once the next time.
  var postList = null;
  function loadInstagramPosts() {
    if (instagramPosts && !(postsFailedAt && Date.now() - postsFailedAt > 60000)) return instagramPosts;
    postsFailedAt = 0;
    var url = bodyData.instagramPosts;
    instagramPosts = (url ? fetch(url, { credentials: 'same-origin' }) : Promise.reject(new Error('no list'))).then(function (response) {
      if (!response.ok) throw new Error(String(response.status));
      return response.json();
    }).then(function (list) {
      if (!Array.isArray(list)) throw new Error('no list');
      return { failed: false, posts: list.filter(function (post) {
        return post && typeof post.shortcode === 'string' && POST_CODE.test(post.shortcode) && typeof post.title_nl === 'string';
      }) };
    }).catch(function () {
      // Tried again a minute later; a chosen post stays meanwhile.
      postsFailedAt = Date.now();
      return { failed: true, posts: [] };
    }).then(function (result) {
      postList = result;
      return result;
    });
    return instagramPosts;
  }
  // Said once where posts are chosen when the list did not load.
  function postsNotice() {
    var notice = itemsNode('div', 'ac-notice el-posts-failed');
    notice.dataset.tone = 'warning';
    notice.setAttribute('role', 'status');
    notice.appendChild(itemsNode('p', 'ac-notice-text', uiText('balanceItems.postsFailed')));
    notice.hidden = true;
    return notice;
  }
  function postTitle(post) {
    if (post.titles) return Model.getLocalized(post.titles, academyUi.language, state.exp.defaultLanguage || 'nl').trim() || post.shortcode;
    var own = academyUi && typeof post['title_' + academyUi.language] === 'string' ? post['title_' + academyUi.language] : '';
    return (own || post.title_nl).trim();
  }
  function postDate(post) {
    var day = /^\d{4}-\d{2}-\d{2}$/.test(post.date || '') ? new Date(post.date + 'T12:00:00') : null;
    return day && !isNaN(day) && academyUi ? academyUi.date(day, { day: 'numeric', month: 'short', year: 'numeric' }) : '';
  }
  function postUrl(post, code) {
    var given = post && typeof post.url === 'string' ? post.url : '';
    return /^https:\/\/(www\.)?instagram\.com\//.test(given) ? given : 'https://www.instagram.com/p/' + encodeURIComponent(code) + '/';
  }
  // Picking keeps the code and the title in every language; "Geen post" removes both. The title of a post of the
  // author's own is the one they typed.
  function setFactorPost(factor, post) {
    if (!post) {
      delete factor.post;
      delete factor.postTitle;
      return;
    }
    var title = function (text) { return clipText(String(text || '').trim(), Model.LIMITS.entry.postTitle); };
    factor.post = post.shortcode;
    if (post.titles) factor.postTitle = clone(post.titles);
    else factor.postTitle = { nl: title(post.title_nl), en: title(post.title_nl), de: title(post.title_de || post.title_nl) };
  }

  /* The posts of this course that are not in the list: the author added them with a link. The next item can use
     them too, for as long as an item has them. */
  function ownPosts(listed) {
    var codes = new Set(listed.map(function (post) { return post.shortcode; }));
    var found = [];
    balanceBlocks().forEach(function (block) {
      (block.data.factors || []).forEach(function (factor) {
        if (!factor.post || codes.has(factor.post)) return;
        codes.add(factor.post);
        found.push({ shortcode: factor.post, titles: factor.postTitle || {} });
      });
    });
    return found;
  }
  function balanceBlocks() {
    return state.exp.modules.flatMap(function (mod) {
      return (mod.steps || []).flatMap(function (step) {
        return (step.blocks || []).filter(function (block) { return block.type === 'balance_scale'; });
      });
    });
  }
  /* The post in a pasted link: its code, and whether the link names another account. Null for any other link. */
  var POST_ACCOUNT = 'xpeditie.pijn';
  function postFromLink(link) {
    var match = /^(?:https?:\/\/)?(?:www\.|m\.)?instagram\.com\/(?:([a-z0-9._]+)\/)?(?:p|reels?|tv)\/([a-z0-9_-]{5,64})(?:[/?#]|$)/i.exec(String(link || '').trim());
    // A "share" link has a code of its own that leads nowhere on the end card.
    if (!match || (match[1] || '').toLowerCase() === 'share') return null;
    return { code: match[2], elsewhere: !!match[1] && match[1].toLowerCase() !== POST_ACCOUNT };
  }
  // How many of the subjects of a post are in the name of an item. A short subject must be the whole word.
  function plainWords(text) {
    return String(text || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(/[^a-z0-9]+/).filter(Boolean);
  }
  function postFit(post, words) {
    return plainWords((post.words || []).join(' ')).filter(function (subject) {
      return words.some(function (word) { return subject.length > 3 ? word.startsWith(subject) : word === subject; });
    }).length;
  }

  /* The overview of the posts, next to the table of items: every item with the post it has. Choosing opens under the
     item: posts that fit it first, all others below, and a post of the author's own by its link.
     items: { data, factor, change, move, reading } of the dialog around it. */
  function createPostsView(items) {
    var root = itemsNode('div', 'el-posts');
    var intro = itemsNode('p', 'el-posts-intro');
    intro.id = 'el-posts-intro';
    var failed = postsNotice();
    var list = itemsNode('div', 'el-posts-list');
    root.append(intro, failed, list);
    // The item being given a post, with what the author typed there, so a drawing in between loses nothing.
    var open = null;

    function languages() { return { lang: state.editLang, defLang: state.exp.defaultLanguage || 'nl' }; }
    function nameOf(factor) {
      var now = languages();
      return String(Model.getLocalized(factor.label, now.lang, now.defLang) || '').trim() || uiText('balanceItems.namePlaceholder');
    }
    function listed() { return postList ? postList.posts : []; }
    // While the list is missing, a chosen post may well be one of the list.
    function isOwn(post) { return !!(post && post.titles && listed().length); }
    function anyPosts() { return !!(listed().length || ownPosts(listed()).length); }
    function chosenPost(factor) {
      return factor.post ? listed().concat(ownPosts(listed())).find(function (post) { return post.shortcode === factor.post; }) : null;
    }
    // Every control has a key, so a new drawing puts the keyboard back where it was.
    function keyed(node, key) { node.dataset.postsKey = key; return node; }
    function place() {
      var active = document.activeElement;
      var row = root.contains(active) && active.closest('[data-factor-id]');
      return row && active.dataset.postsKey ? { id: row.dataset.factorId, key: active.dataset.postsKey, start: active.selectionStart, end: active.selectionEnd } : null;
    }
    function focusAt(at) {
      var target = at && list.querySelector('[data-factor-id="' + CSS.escape(at.id) + '"] [data-posts-key="' + CSS.escape(at.key) + '"]');
      if (!target) return false;
      target.focus();
      if (typeof at.start === 'number' && typeof target.setSelectionRange === 'function') target.setSelectionRange(at.start, at.end);
      return true;
    }
    function close() {
      var id = open && open.id;
      open = null;
      render();
      if (id) focusAt({ id: id, key: 'pick' });
    }
    // Another line may close above the one that was clicked: that one stays where it is on the screen.
    function steady(id, draw) {
      function line() { return list.querySelector('[data-factor-id="' + CSS.escape(id) + '"]'); }
      var before = line().getBoundingClientRect().top;
      draw();
      var scroller = root.closest('.el-items-body');
      if (scroller.scrollHeight <= scroller.clientHeight) scroller = root.parentElement;
      scroller.scrollTop += line().getBoundingClientRect().top - before;
    }
    function toggle(factor) {
      if (open && open.id === factor.id) { close(); return; }
      var post = chosenPost(factor);
      // With nothing to pick from, a post of the author's own is the only choice.
      open = { id: factor.id, search: '', own: isOwn(post) || !anyPosts(), link: isOwn(post) ? postUrl(null, post.shortcode) : '',
        titles: isOwn(post) ? clone(post.titles) : {} };
      steady(factor.id, render);
      if (!focusAt({ id: factor.id, key: 'search' })) focusAt({ id: factor.id, key: 'link' });
      list.querySelector('.el-posts-item.is-open')?.scrollIntoView({ block: 'nearest' });
    }
    function pick(id, edit) {
      var live = items.factor(id);
      if (live && items.change(function () { edit(live); }, uiText('balanceItems.post'))) close();
    }

    function viewLink(post, code) {
      var link = itemsNode('a', 'el-post-view');
      link.href = postUrl(post, code);
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.referrerPolicy = 'no-referrer';
      link.title = uiText('balanceItems.postView');
      link.append(Icons.icon('external', 16), itemsNode('span', 'el-post-view-text', uiText('balanceItems.postView')));
      return link;
    }
    function option(factor, post) {
      var row = itemsNode('div', 'el-posts-option');
      var button = keyed(itemsNode('button', 'el-posts-choice'), 'post:' + (post ? post.shortcode : ''));
      button.type = 'button';
      button.setAttribute('aria-pressed', String((factor.post || '') === (post ? post.shortcode : '')));
      button.append(itemsNode('span', 'el-posts-title', post ? postTitle(post) : uiText('balanceItems.postNone')));
      var day = !post ? '' : isOwn(post) ? uiText('balanceItems.postOwn') : postDate(post);
      if (day) button.append(itemsNode('span', 'el-posts-date', day));
      button.addEventListener('click', function () { pick(factor.id, function (live) { setFactorPost(live, post); }); });
      row.append(button);
      if (post) row.append(viewLink(post, post.shortcode));
      return row;
    }
    function results(factor, host) {
      var all = ownPosts(listed()).concat(listed());
      var search = plainWords(open.search);
      var parts = [];
      function section(title, posts) {
        if (!posts.length) return;
        if (title) parts.push(itemsNode('h4', 'el-posts-heading', title));
        posts.forEach(function (post) { parts.push(option(factor, post)); });
      }
      if (search.length) {
        section('', all.filter(function (post) {
          var words = plainWords([post.title_nl, post.title_de].concat(Object.values(post.titles || {}).filter(function (text) { return typeof text === 'string'; }), post.topics || [], post.words || []).join(' '));
          return search.every(function (part) { return words.some(function (word) { return word.startsWith(part); }); });
        }));
        if (!parts.length) parts.push(itemsNode('p', 'el-posts-none', uiText('balanceItems.postsNone')));
      } else {
        var label = factor.label || {};
        var words = plainWords([label.nl, label.de].join(' '));
        var fits = all.map(function (post) { return { post: post, fit: postFit(post, words) }; }).filter(function (entry) { return entry.fit; })
          .sort(function (a, b) { return b.fit - a.fit; }).slice(0, 3).map(function (entry) { return entry.post; });
        if (factor.post) parts.push(option(factor, null));
        section(uiText('balanceItems.postsFit'), fits);
        section(fits.length ? uiText('balanceItems.postsOther') : '', all.filter(function (post) { return !fits.includes(post); }));
      }
      host.replaceChildren.apply(host, parts);
    }
    function textField(labelText, key, value, limit, onInput) {
      var field = itemsNode('div', 'el-field');
      var label = itemsNode('label', '', labelText);
      var input = keyed(itemsNode('input', 'el-items-input'), key);
      input.type = key === 'search' ? 'search' : 'text';
      input.value = value;
      input.maxLength = limit;
      input.autocomplete = 'off';
      label.htmlFor = input.id = Model.uid('post');
      input.addEventListener('input', function () { onInput(input.value); });
      field.append(label, input);
      return field;
    }
    /* A post that is not in the list: the link and the title people see on the end card. */
    function ownForm(factor) {
      var current = chosenPost(factor);
      var box = itemsNode('details', 'el-posts-own');
      box.open = open.own;
      box.addEventListener('toggle', function () { if (open && box.isConnected) open.own = box.open; });
      var form = itemsNode('form', 'el-posts-form');
      form.noValidate = true;
      var link = textField(uiText('balanceItems.postLink'), 'link', open.link, 300, function (text) { open.link = text; });
      var enabled = state.exp.enabledLanguages || [];
      var defLang = languages().defLang;
      var titles = LANG_OPTIONS.filter(function (choice) { return choice.value === defLang || enabled.includes(choice.value); });
      var fields = titles.map(function (choice) {
        var text = titles.length > 1 ? uiText('balanceItems.postTitleIn', { language: choice.shortLabel }) : uiText('balanceItems.postTitle');
        return textField(text, 'title:' + choice.value, open.titles[choice.value] || '', Model.LIMITS.entry.postTitle, function (value) { open.titles[choice.value] = value; });
      });
      var save = keyed(itemsNode('button', 'btn', uiText('balanceItems.postUse')), 'use');
      save.type = 'submit';
      form.append.apply(form, [itemsNode('p', 'el-posts-help', uiText('balanceItems.postOwnHelp')), link].concat(fields, save));
      form.addEventListener('submit', function (event) {
        event.preventDefault();
        var found = postFromLink(open.link);
        if (!found || found.elsewhere) {
          fieldProblem(link.querySelector('input'), found ? uiText('balanceItems.postElsewhere') : uiText('balanceItems.postLinkInvalid'));
          return;
        }
        // The link of a post in the list: that one has its titles already.
        var known = listed().find(function (post) { return post.shortcode === found.code; });
        if (known) { pick(factor.id, function (live) { setFactorPost(live, known); }); return; }
        var names = Model.loc('', '', '');
        titles.forEach(function (choice) { names[choice.value] = clipText(String(open.titles[choice.value] || '').trim(), Model.LIMITS.entry.postTitle); });
        if (!names[defLang]) {
          fieldProblem(form.querySelector('[data-posts-key="title:' + defLang + '"]'), uiText('balanceItems.postTitleMissing'));
          return;
        }
        var post = { shortcode: found.code, titles: names };
        pick(factor.id, function (live) {
          setFactorPost(live, post);
          // The same post has one title, also at the other items.
          balanceBlocks().forEach(function (block) {
            (block.data.factors || []).forEach(function (other) { if (other.post === post.shortcode) setFactorPost(other, post); });
          });
        });
      });
      box.append(keyed(itemsNode('summary', '', isOwn(current) ? uiText('balanceItems.postOwnEdit') : uiText('balanceItems.postOwnAdd')), 'own'), form);
      return box;
    }
    function chooser(factor) {
      var panel = itemsNode('div', 'el-posts-panel');
      if (!anyPosts()) {
        panel.append(ownForm(factor));
        return panel;
      }
      var host = itemsNode('div', 'el-posts-results');
      panel.append(textField(uiText('balanceItems.postSearch'), 'search', open.search, 80, function (text) {
        open.search = text;
        results(factor, host);
        host.scrollTop = 0;
      }), host, ownForm(factor));
      results(factor, host);
      return panel;
    }
    function row(factor) {
      var name = nameOf(factor);
      var item = itemsNode('li', 'el-posts-item' + (factor.hidden ? ' is-hidden' : ''));
      item.dataset.factorId = factor.id;
      var line = itemsNode('div', 'el-posts-row');
      var words = itemsNode('div', 'el-posts-words');
      var post = chosenPost(factor);
      words.append(itemsNode('span', 'el-posts-name', name));
      if (factor.hidden) words.append(itemsNode('span', 'el-posts-date', uiText('balanceItems.hidden')));
      words.append(itemsNode('span', 'el-posts-chosen' + (factor.post ? '' : ' is-empty'), post ? postTitle(post) : uiText('balanceItems.postNone')));
      line.append(items.reading() ? balanceDot(items.data(), factor) : balanceDotButton(items.data(), factor, 'posts', name, items.move), words);
      if (factor.post) line.append(viewLink(post, factor.post));
      if (!items.reading()) {
        var button = keyed(itemsNode('button', 'btn el-posts-pick', factor.post ? uiText('balanceItems.postChange') : uiText('balanceItems.postPick')), 'pick');
        button.type = 'button';
        button.setAttribute('aria-label', button.textContent + ': ' + name);
        button.append(Icons.icon('chevronDown', 16));
        button.setAttribute('aria-expanded', String(!!open && open.id === factor.id));
        line.append(button);
        // The whole line opens and closes the choice, except the dot and the link to the post.
        line.classList.add('is-clickable');
        line.addEventListener('click', function (event) {
          if (event.target.closest('.el-items-dot, a')) return;
          toggle(factor);
        });
      }
      item.append(line);
      if (open && open.id === factor.id) {
        item.classList.add('is-open');
        item.append(chooser(factor));
      }
      return item;
    }
    function render() {
      var d = items.data();
      if (!d) return;
      var keep = place();
      if (open && (items.reading() || !items.factor(open.id))) open = null;
      var now = languages();
      intro.textContent = (items.reading() ? '' : uiText('balanceItems.postsIntro') + ' ')
        + (d.scaleStyle === 'classic' ? uiText('balanceItems.postsWhenClassic') : uiText('balanceItems.postsWhen'));
      failed.hidden = !(postList && postList.failed);
      list.replaceChildren.apply(list, balanceSides(d, now.lang, now.defLang).map(function ([side, title]) {
        var rows = itemsNode('ul', 'el-posts-items');
        balanceInOrder(d).forEach(function (factor) {
          if ((factor.category === 'resource' ? 'resource' : 'load') === side) rows.appendChild(row(factor));
        });
        var section = itemsNode('section', 'el-posts-side');
        section.append(itemsNode('h3', '', title), rows);
        return section;
      }).filter(function (section) { return section.querySelector('li'); }));
      if (keep) focusAt(keep);
    }
    return {
      node: root,
      render: render,
      place: place,
      focusAt: focusAt,
      focusFirst: function () {
        var first = list.querySelector('.el-posts-pick, .el-post-view');
        if (first) first.focus();
        return !!first;
      },
      // Escape closes the choice first, then the dialog.
      closeChoice: function () {
        if (!open) return false;
        close();
        return true;
      },
      reset: function () { open = null; list.replaceChildren(); },
    };
  }

  /* The fixed words of a balance: the lines and buttons participants see. Grey is the built-in word; what an author
     types takes its place, and an emptied field brings it back. Only the words of the chosen view are listed. */
  function createTextsView(items) {
    var root = itemsNode('div', 'el-balance-texts');
    var intro = itemsNode('p', 'el-posts-intro');
    intro.id = 'el-texts-intro';
    var list = itemsNode('div', 'el-balance-texts-list');
    root.append(intro, list);
    function groups(d) {
      var classic = d.scaleStyle === 'classic';
      var own = d.allowLearnerPersonalize !== false;
      return [
        [uiText('balanceTexts.groupScale'), [classic ? 'textHint' : 'textChooseScore', 'textEmpty', 'textHeavier', 'textEven', 'textLighter']],
        [uiText('balanceTexts.groupQuestions'), classic ? [] : ['textLoadQuestion', 'textLoadLow', 'textLoadHigh', 'textResourceQuestion', 'textResourceLow', 'textResourceHigh']],
        [uiText('balanceTexts.groupOwn'), !own ? [] : classic ? ['textAdd', 'textAddName', 'textArea', 'textAddButton', 'textNeedName', 'textOwnFull']
          : ['textAddTile', 'textAddName', 'textAddPlaceholder', 'textAddButton', 'textNeedName', 'textNeedScore', 'textOwnFull']],
        [uiText('balanceTexts.groupButtons'), classic ? [] : ['textDone', 'textRemove']],
        [uiText('balanceTexts.groupMore'), ['textOther', 'textTipsTitle']],
      ].filter(function (group) { return group[1].length; });
    }
    function builtIn(d, key, lang) {
      var words = window.XpedBalance[d.scaleStyle === 'classic' ? 'classicWords' : 'words'](lang);
      var side = Model.getLocalized(d.loadLabel, lang, state.exp.defaultLanguage || 'nl') || words.load;
      // The classic view asks for the name per side; one text takes the place of both.
      return d.scaleStyle === 'classic' && key === 'textAddName' ? window.XpedBalance.fill(words.addLoad, { side: side }) : words[window.XpedBalance.TEXTS[key]];
    }
    function textField(d, key, lang) {
      var defLang = state.exp.defaultLanguage || 'nl';
      var field = itemsNode('div', 'el-field');
      var input = itemsNode('textarea', 'el-items-input');
      input.rows = 1;
      input.id = 'el-balance-' + key;
      input.dataset.balanceText = key;
      var limit = input.maxLength = Model.textLimit('balance_scale', key);
      function show() {
        var live = items.data() || d;
        input.value = (live[key] && live[key][lang]) || '';
        input.placeholder = Model.getLocalized(live[key], lang, defLang).trim() || builtIn(live, key, lang);
      }
      show();
      var label = itemsNode('label', '', Model.BALANCE_TEXTS[key]);
      label.htmlFor = input.id;
      input.addEventListener('keydown', function (event) {
        if (event.key === 'Enter' && !event.isComposing) event.preventDefault();
      });
      input.addEventListener('input', function () {
        var text = clipText(input.value.replace(/\n/g, ' '), limit);
        if (text !== input.value) input.value = text;
        if (Array.from(text).length >= limit) tellLimit(limit);
        var live = items.data();
        if (!live) return;
        if (!items.change(function () { live[key] = Model.setLocalized(live[key], lang, text); }) || !text) show();
      });
      field.append(label, input);
      return field;
    }
    function place() {
      var active = document.activeElement;
      return root.contains(active) && active.dataset.balanceText ? { text: active.dataset.balanceText, start: active.selectionStart, end: active.selectionEnd } : null;
    }
    function focusAt(at) {
      var input = at && list.querySelector('[data-balance-text="' + CSS.escape(at.text) + '"]');
      if (!input) return false;
      input.focus();
      if (typeof at.start === 'number') input.setSelectionRange(at.start, at.end);
      return true;
    }
    function render() {
      var d = items.data();
      if (!d) return;
      var keep = place();
      intro.textContent = items.reading() ? uiText('balanceTexts.introRead') : uiText('balanceTexts.intro');
      list.replaceChildren.apply(list, groups(d).map(function ([title, keys]) {
        var section = itemsNode('section', 'el-balance-texts-group');
        var fields = itemsNode('div', 'el-balance-texts-fields');
        keys.forEach(function (key) { fields.append(textField(d, key, state.editLang)); });
        section.append(itemsNode('h3', '', title), fields);
        return section;
      }));
      if (items.reading()) lockForReading(list, true);
      if (keep) focusAt(keep);
    }
    return { node: root, render: render, place: place, focusAt: focusAt, reset: function () { list.replaceChildren(); },
      focusFirst: function () { list.querySelector('textarea')?.focus(); } };
  }

  /* ---- "Items bewerken": every item of a balance in one table ----
     A full-screen dialog over the editor. Every change goes through mutate() like other edits, in the language being
     edited, and typing is saved as in the settings. The slide and the settings follow when the dialog closes.
     The save state and save problems show inside the dialog. While the editor has no editing turn (a save being
     merged, or someone else editing) the table waits, says why, and keeps the place of the keyboard.
     From 1280 px it is a table; narrower, each row is a card with its own labels. The other tabs have the fixed
     words of the balance and the posts. */
  var itemsDialog = null;
  function openBalanceItems(blockId, opener, options) {
    if (!itemsDialog) itemsDialog = createItemsDialog();
    itemsDialog.open(blockId, opener, options || {});
  }
  function itemsNode(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function createItemsDialog() {
    var COLUMNS = [['label', uiText('balanceItems.item')], ['category', uiText('balanceItems.side')], ['domain', uiText('balanceItems.group')],
      ['question', uiText('balanceItems.question')], ['lowLabel', uiText('balanceItems.low')], ['highLabel', uiText('balanceItems.high')],
      ['hidden', uiText('balanceItems.hidden')], ['remove', uiText('balanceItems.remove')]];
    var blockId = '';
    var opener = null;
    var savedIds = new Set();
    var answers = {};
    // What the table shows now, so a refresh rebuilds it only when the course, the language or the columns changed.
    var shown = { exp: null, lang: '', classic: null, mode: '' };
    var view = 'items';
    var waitingFocus = null;
    var noticeHome = null;

    var dialog = itemsNode('dialog', 'el-dialog el-items-dialog');
    dialog.setAttribute('aria-labelledby', 'el-items-title');
    dialog.setAttribute('aria-describedby', 'el-items-intro');
    var head = itemsNode('div', 'el-items-head');
    var heading = itemsNode('div', 'el-items-heading');
    var title = itemsNode('h2', '', uiText('balanceItems.title'));
    title.id = 'el-items-title';
    var where = itemsNode('p', 'el-items-where');
    heading.append(title, where);
    // Whether the last change is saved, as in the editor's bar, with its retry.
    var saving = itemsNode('div', 'el-items-saving');
    var saveChip = itemsNode('span', 'el-save-chip el-items-save');
    saveChip.setAttribute('role', 'status');
    var retry = itemsNode('button', 'btn small el-items-retry', uiText('Retry save'));
    retry.type = 'button';
    retry.hidden = true;
    retry.addEventListener('click', retryStructureSave);
    saving.append(saveChip, retry);
    // The language of the texts in the table, the same choice as "Inhoudstaal" in the editor's bar.
    var languages = itemsNode('div', 'el-items-lang');
    languages.setAttribute('role', 'group');
    var languageName = itemsNode('span', 'el-items-lang-name', uiText('builder.contentLanguage'));
    languageName.id = 'el-items-lang-name';
    languages.setAttribute('aria-labelledby', languageName.id);
    languages.appendChild(languageName);
    var languageButtons = LANG_OPTIONS.map(function (option) {
      var button = itemsNode('button', 'el-items-lang-btn', option.shortLabel);
      button.type = 'button';
      button.title = option.label;
      button.dataset.lang = option.value;
      button.addEventListener('click', function () {
        if (option.value === state.editLang) return;
        // The language changes once what was typed is saved; until then the author hears why it does not.
        changeEditLanguage(option.value).then(function (changed) {
          if (changed === false && dialog.open) showToast(uiText('balanceItems.languageWaits'), 'error');
        });
      });
      languages.appendChild(button);
      return button;
    });
    var closeButton = itemsNode('button', 'btn el-items-close', uiText('Close'));
    closeButton.type = 'button';
    closeButton.addEventListener('click', function () { dialog.close(); });
    head.append(heading, saving, languages, closeButton);

    var body = itemsNode('div', 'el-items-body');
    var intro = itemsNode('div', 'el-items-intro');
    // What the table is for; render() fills it in for the view of the balance.
    var explain = itemsNode('p', '');
    explain.id = 'el-items-intro';
    // In the cards the note about questions of their own stands here once, not under every card.
    var questionNote = itemsNode('p', 'el-items-question-note', uiText('balanceItems.noQuestion'));
    intro.append(explain, questionNote);
    // Why the table waits: a save being merged, or someone else editing (with the editor's own way out).
    var waiting = itemsNode('div', 'ac-notice el-items-waiting');
    waiting.hidden = true;
    var scroller = itemsNode('div', 'el-items-scroll');
    var table = itemsNode('table', 'el-items-table');
    var headRow = itemsNode('tr');
    COLUMNS.forEach(function (column) {
      var cell = itemsNode('th', 'el-items-th is-' + column[0]);
      cell.scope = 'col';
      // The bin needs no visible heading; screen readers still hear it.
      cell.appendChild(column[0] === 'remove' ? itemsNode('span', 'sr-only', column[1]) : document.createTextNode(column[1]));
      headRow.appendChild(cell);
    });
    var thead = itemsNode('thead');
    thead.appendChild(headRow);
    var tbody = itemsNode('tbody');
    table.append(thead, tbody);
    scroller.appendChild(table);
    var foot = itemsNode('div', 'el-items-foot');
    var addRow = itemsNode('button', 'btn el-items-add', uiText('balanceItems.add'));
    addRow.type = 'button';
    var full = itemsNode('p', 'xped-caption el-items-full');
    foot.append(addRow, full);
    var posts = createPostsView({ data: liveData, factor: liveFactor, change: change, move: moveItem, reading: function () { return shown.mode === 'lease'; } });
    var texts = createTextsView({ data: liveData, change: change, reading: function () { return shown.mode === 'lease'; } });
    // The items, the other words and the posts, each on a tab.
    var tabs = itemsNode('div', 'el-items-tabs');
    tabs.setAttribute('role', 'tablist');
    tabs.setAttribute('aria-labelledby', title.id);
    var panels = { items: itemsNode('div', 'el-items-panel'), texts: itemsNode('div', 'el-items-panel is-posts'), posts: itemsNode('div', 'el-items-panel is-posts') };
    panels.items.append(intro, scroller, foot);
    panels.texts.append(texts.node);
    panels.posts.append(posts.node);
    var VIEWS = ['items', 'texts', 'posts'];
    var tabButtons = [['items', uiText('balanceItems.itemsTab')], ['texts', uiText('balanceTexts.open')], ['posts', uiText('balanceItems.posts')]].map(function ([name, text]) {
      var tab = itemsNode('button', 'el-items-tab', text);
      tab.type = 'button';
      tab.id = 'el-items-tab-' + name;
      tab.dataset.view = name;
      tab.setAttribute('role', 'tab');
      panels[name].id = 'el-items-panel-' + name;
      panels[name].setAttribute('role', 'tabpanel');
      panels[name].setAttribute('aria-labelledby', tab.id);
      tab.setAttribute('aria-controls', panels[name].id);
      tab.addEventListener('click', function () { showView(name); });
      tab.addEventListener('keydown', function (event) {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        var step = event.key === 'ArrowLeft' ? VIEWS.length - 1 : 1;
        showView(event.key === 'Home' ? 'items' : event.key === 'End' ? 'posts' : VIEWS[(VIEWS.indexOf(name) + step) % VIEWS.length]);
        tabButtons.find(function (button) { return button.dataset.view === view; }).focus();
      });
      tabs.appendChild(tab);
      return tab;
    });
    body.append(waiting, panels.items, panels.texts, panels.posts);
    dialog.append(head, tabs, body);
    document.body.appendChild(dialog);

    // A change on one tab shows on the other: both are drawn from the course.
    function showView(next) {
      if (next !== view && dialog.open) render(null);
      view = next;
      tabButtons.forEach(function (tab) {
        var on = tab.dataset.view === view;
        tab.setAttribute('aria-selected', String(on));
        tab.tabIndex = on ? 0 : -1;
        panels[tab.dataset.view].hidden = !on;
      });
      dialog.setAttribute('aria-describedby', view === 'posts' ? 'el-posts-intro' : view === 'texts' ? 'el-texts-intro' : explain.id);
      body.scrollTo(0, 0);
    }
    dialog.addEventListener('cancel', function (event) {
      if (event.target === dialog && view === 'posts' && posts.closeChoice()) event.preventDefault();
    });

    var saveWatch = new MutationObserver(syncSave);
    function syncSave() {
      saveChip.textContent = saveStateEl.textContent;
      saveChip.className = saveStateEl.className + ' el-items-save';
      saveChip.hidden = !saveChip.textContent.trim();
      retry.hidden = !saveRetryBtn || saveRetryBtn.hidden;
    }

    function liveData() {
      var block = blockId && findLiveBlock(blockId);
      return block && block.type === 'balance_scale' ? block.data : null;
    }
    function liveFactor(id) {
      var d = liveData();
      return d && (d.factors || []).find(function (factor) { return factor.id === id; });
    }
    // 'edit' with the editing turn; 'wait' while a save is merged; 'lease' while someone else edits or a conflict waits.
    function mode() {
      if (state.leaseToken && !leavingAccount) return 'edit';
      return leaseBanner.hidden ? 'wait' : 'lease';
    }
    function rowOf(id) { return tbody.querySelector('tr[data-factor-id="' + CSS.escape(id) + '"]'); }
    // The classic view asks no question and has no end labels, so those columns stay away; what is stored in them
    // stays as it is and shows again in the view with scores.
    function isClassic() { return (liveData() || {}).scaleStyle === 'classic'; }
    // A change that cannot be made now (the editing turn is being renewed or someone else has it) leaves the table
    // waiting until the turn is back.
    function change(fn, label) {
      var made = mutate(fn, label ? { label: label, rerender: false } : { recordUndo: false, rerender: false });
      if (!made) sync();
      return made;
    }

    // Where the keyboard is, so a new table puts it back on the same item and field.
    function focusPlace() {
      var active = document.activeElement;
      var row = active && dialog.contains(active) && active.closest('tr[data-factor-id]');
      var cell = row && active.closest('[data-items-field]');
      if (!cell) return null;
      return { id: row.dataset.factorId, field: cell.dataset.itemsField, start: active.selectionStart, end: active.selectionEnd };
    }
    function focusAt(place) {
      if (place && place.text) return texts.focusAt(place);
      if (place && place.key) return posts.focusAt(place);
      var row = place && rowOf(place.id);
      var cell = row && row.querySelector('[data-items-field="' + place.field + '"]');
      var target = cell && Array.from(cell.querySelectorAll('input, textarea, button:not(.el-items-dot), a[href]')).find(function (node) {
        return !node.hidden && !node.disabled && node.getClientRects().length;
      });
      if (!target) return false;
      target.focus();
      if (typeof place.start === 'number' && typeof target.setSelectionRange === 'function') target.setSelectionRange(place.start, place.end);
      return true;
    }

    function cellFor(key) {
      var cell = itemsNode('td', 'el-items-cell is-' + key);
      cell.dataset.itemsField = key;
      return cell;
    }
    // Every field of a row is described by the row's item, so a screen reader names the item it belongs to.
    function itemName(factor, lang, defLang) {
      return String(Model.getLocalized(factor.label, lang, defLang) || '').trim() || uiText('balanceItems.namePlaceholder');
    }
    // A text of the item in the language being edited, cut at the length the server keeps.
    function textCell(factor, key, labelText, lang, defLang, nameId) {
      var cell = cellFor(key);
      var field = itemsNode('div', 'el-field el-items-field');
      var label = itemsNode('label', 'el-items-label', labelText);
      // Names and questions wrap in the table; Enter still adds no line.
      var input = balanceTextInput(factor, key, lang, defLang, key === 'question' || key === 'label', liveData());
      label.htmlFor = input.id;
      var limit = input.maxLength;
      var hint = itemsNode('p', 'el-items-hint');
      hint.id = input.id + '-left';
      var note = itemsNode('p', 'el-items-note', key === 'question' ? uiText('balanceItems.noQuestion') : '');
      note.id = input.id + '-note';
      function describe() {
        var left = limit - Array.from(input.value).length;
        // Near the end the field says how many characters are left.
        hint.hidden = left > Math.max(10, Math.round(limit * 0.15));
        hint.textContent = hint.hidden ? '' : uiText('balanceItems.charsLeft', { count: academyUi.number(Math.max(0, left)) });
        var live = liveFactor(factor.id) || factor;
        note.hidden = key !== 'question' || !!String(Model.getLocalized(live.question, lang, defLang) || '').trim();
        var ids = (key === 'label' ? [] : [nameId]).concat([hint, note].filter(function (node) { return !node.hidden; }).map(function (node) { return node.id; }));
        if (ids.length) input.setAttribute('aria-describedby', ids.join(' '));
        else input.removeAttribute('aria-describedby');
      }
      input.addEventListener('input', function () {
        var live = liveFactor(factor.id);
        if (!live) return;
        if (!change(function () { live[key] = Model.setLocalized(live[key], lang, input.value); })) {
          // Not kept: the field shows what the course has.
          input.value = (live[key] && live[key][lang]) || '';
          return;
        }
        if (!input.value) input.placeholder = balancePlaceholder(live, key, lang, defLang, liveData());
        describe();
        if (key === 'label') nameRow(cell.closest('tr'), live, lang, defLang);
        if (key === 'question') syncQuestionNote();
      });
      field.append(label, input, hint, note);
      cell.appendChild(field);
      describe();
      return cell;
    }
    function selectCell(key, labelText, choices, value, onPick) {
      var cell = cellFor(key);
      var field = itemsNode('div', 'el-field el-items-field');
      var label = itemsNode('label', 'el-items-label', labelText);
      var select = itemsNode('select');
      select.dataset.appSelect = '';
      label.htmlFor = select.id = Model.uid('item');
      choices.forEach(function (choice) { select.add(new Option(choice[1], choice[0], false, choice[0] === value)); });
      select.value = value;
      select.addEventListener('change', function () { onPick(select.value); });
      field.append(label, select);
      cell.appendChild(field);
      return cell;
    }
    // The name a row's fields are described by, and the name of its bin.
    function nameRow(row, factor, lang, defLang) {
      if (!row) return;
      var name = itemName(factor, lang, defLang);
      var holder = row.querySelector('.el-items-name');
      if (holder) holder.textContent = name;
      var own = String(Model.getLocalized(factor.label, lang, defLang) || '').trim();
      var dot = row.querySelector('.el-items-dot');
      if (dot) nameBalanceDot(dot, factor, name, liveData());
      row.querySelector('.el-items-remove').setAttribute('aria-label', own ? uiText('builder.removeEntry', { name: own }) : uiText('balanceItems.remove'));
    }
    // The shared selects make their buttons once the row is on the page; the buttons get the same description.
    function describeControls(row) {
      var nameId = row.dataset.nameId;
      row.querySelectorAll('select').forEach(function (select) {
        var button = select._appSelectInstance && select._appSelectInstance.button;
        if (button) button.setAttribute('aria-describedby', [nameId].concat(select.dataset.describedBy ? [select.dataset.describedBy] : []).join(' '));
      });
    }

    function buildRow(factor, d, lang, defLang) {
      var row = itemsNode('tr', 'el-items-row' + (factor.hidden ? ' is-hidden' : ''));
      row.dataset.factorId = factor.id;
      var nameId = Model.uid('item-name');
      row.dataset.nameId = nameId;
      var name = textCell(factor, 'label', uiText('balanceItems.item'), lang, defLang, nameId);
      var holder = itemsNode('span', 'el-items-name', itemName(factor, lang, defLang));
      holder.id = nameId;
      holder.hidden = true;
      name.querySelector('.el-items-field').prepend(shown.mode === 'lease' ? balanceDot(d, factor)
        : balanceDotButton(d, factor, 'items', itemName(factor, lang, defLang), moveItem));
      name.appendChild(holder);
      row.appendChild(name);
      row.appendChild(selectCell('category', uiText('balanceItems.side'), balanceSides(d, lang, defLang),
        factor.category === 'resource' ? 'resource' : 'load', function (side) {
          var live = liveFactor(factor.id);
          if (live) change(function () { live.category = side; }, uiText('balanceItems.changeSide'));
          redrawRow(factor.id);
        }));
      row.appendChild(selectCell('domain', uiText('balanceItems.group'), balanceGroupChoices(d), balanceGroup(factor.domain), function (group) {
        var live = liveFactor(factor.id);
        // A colour from before the groups stays until the author picks another group.
        if (!live || group === balanceGroup(live.domain)) return;
        change(function () { live.domain = group; }, uiText('balanceItems.changeGroup'));
        redrawRow(factor.id);
      }));
      row.appendChild(textCell(factor, 'question', uiText('balanceItems.question'), lang, defLang, nameId));
      row.appendChild(textCell(factor, 'lowLabel', uiText('balanceItems.low'), lang, defLang, nameId));
      row.appendChild(textCell(factor, 'highLabel', uiText('balanceItems.high'), lang, defLang, nameId));
      var hidden = cellFor('hidden');
      var toggle = itemsNode('label', 'el-items-switch');
      var box = itemsNode('input');
      box.type = 'checkbox';
      box.setAttribute('role', 'switch');
      box.setAttribute('aria-describedby', nameId);
      box.checked = !!factor.hidden;
      toggle.append(box, itemsNode('span', 'el-items-switch-text', uiText('balanceItems.hidden')));
      box.addEventListener('change', function () {
        var live = liveFactor(factor.id);
        if (!live || !change(function () { if (box.checked) live.hidden = true; else delete live.hidden; }, uiText('builder.factorHidden'))) {
          box.checked = !!(live && live.hidden);
          return;
        }
        row.classList.toggle('is-hidden', box.checked);
      });
      hidden.appendChild(toggle);
      row.appendChild(hidden);
      var remove = cellFor('remove');
      var button = itemsNode('button', 'btn el-items-remove');
      button.type = 'button';
      button.appendChild(Icons.icon('trash', 16));
      button.appendChild(itemsNode('span', 'el-items-remove-text', uiText('balanceItems.remove')));
      button.disabled = (d.factors || []).length <= 2;
      button.addEventListener('click', function () { askToRemove(factor.id, button); });
      remove.appendChild(button);
      row.appendChild(remove);
      nameRow(row, factor, lang, defLang);
      return row;
    }
    function syncQuestionNote() {
      var d = liveData();
      var lang = state.editLang;
      var defLang = state.exp.defaultLanguage || 'nl';
      questionNote.hidden = isClassic() || !((d && d.factors) || []).some(function (factor) {
        return !String(Model.getLocalized(factor.question, lang, defLang) || '').trim();
      });
    }

    function render(place) {
      var d = liveData();
      if (!d) return;
      var keep = place === undefined ? focusPlace() : place;
      var lang = state.editLang;
      var defLang = state.exp.defaultLanguage || 'nl';
      languageButtons.forEach(function (button) { button.setAttribute('aria-pressed', String(button.dataset.lang === lang)); });
      var spot = blockPlace(blockId);
      where.textContent = spot ? Model.getLocalized(spot.step.title, lang, defLang) : '';
      where.hidden = !where.textContent.trim();
      var classic = isClassic();
      table.classList.toggle('is-classic', classic);
      // The grey texts are the questions and end labels people see; the classic view has none.
      // While someone else edits the table is read, so it does not speak of saving or filling in.
      var reading = shown.mode === 'lease';
      if (reading) explain.textContent = classic ? uiText('balanceItems.introClassicRead') : uiText('balanceItems.introRead') + ' ' + uiText('balanceItems.greyHintRead');
      else explain.textContent = classic ? uiText('balanceItems.introClassic') : uiText('balanceItems.intro') + ' ' + uiText('balanceItems.greyHint');
      var rows = document.createDocumentFragment();
      var notice = tbody.querySelector('.el-items-notice-row');
      balanceInOrder(d).forEach(function (factor) { rows.appendChild(buildRow(factor, d, lang, defLang)); });
      tbody.replaceChildren(rows);
      ux.enhanceMarkedSelects(tbody);
      tbody.querySelectorAll('tr[data-factor-id]').forEach(describeControls);
      if (shown.mode === 'lease') lockForReading(tbody, true);
      var atLimit = (d.factors || []).length >= Model.MAX_FACTORS;
      addRow.disabled = atLimit;
      full.hidden = !atLimit;
      full.textContent = atLimit ? itemLimitText() : '';
      syncQuestionNote();
      shown.exp = state.exp;
      shown.lang = lang;
      shown.classic = classic;
      if (notice && shown.mode === 'edit') showAnswered(notice.dataset.item, notice.dataset.found);
      texts.render();
      posts.render();
      if (keep) focusAt(keep);
    }
    // From the menu of a dot, in the table or among the posts.
    function moveItem(to, button) {
      var id = button.dataset.colorFor.split(':')[1];
      var live = liveFactor(id);
      if (!live || !change(function () { Object.assign(live, to); }, uiText('categories.move'))) return;
      render();
      var dot = focusColorAnchor(button);
      if (dot) dot.closest('[data-factor-id]').scrollIntoView({ block: 'nearest' });
    }
    function redrawRow(id) {
      var d = liveData();
      var factor = liveFactor(id);
      var old = rowOf(id);
      if (!d || !factor || !old) { render(); return; }
      var keep = focusPlace();
      // An item in another group or on the other side goes to its new place, as on the slide.
      var moved = balanceInOrder(d).some(function (item, index) { return tbody.querySelectorAll('tr[data-factor-id]')[index]?.dataset.factorId !== item.id; });
      if (moved) {
        render(keep);
        rowOf(id)?.scrollIntoView({ block: 'nearest' });
        return;
      }
      var next = buildRow(factor, d, state.editLang, state.exp.defaultLanguage || 'nl');
      old.replaceWith(next);
      ux.enhanceMarkedSelects(next);
      describeControls(next);
      if (shown.mode === 'lease') lockForReading(next, true);
      syncQuestionNote();
      if (keep) focusAt(keep);
    }

    /* Whether the table can be edited now. Without the editing turn it waits under a notice; the keyboard's place
       is kept and comes back once the turn is back. */
    function sync() {
      if (!dialog.open) return;
      if (!liveData() || !canEditStructure()) {
        if (state.exp && !liveData()) showToast(uiText('balanceItems.gone'), 'error');
        dialog.close();
        return;
      }
      var now = mode();
      if (now !== shown.mode) {
        if (shown.mode === 'edit') waitingFocus = focusPlace() || texts.place() || posts.place() || waitingFocus;
        shown.mode = now;
        var editing = now === 'edit';
        // While someone else edits the table stays open to read and scroll, as the editor does; it waits only
        // while a save is merged in. The rows are drawn again, locked or editable.
        scroller.inert = panels.texts.inert = panels.posts.inert = now === 'wait';
        foot.inert = !editing;
        foot.hidden = now === 'lease';
        dialog.toggleAttribute('data-read-only', now === 'lease');
        shown.exp = null;
        languageButtons.forEach(function (button) { button.disabled = now === 'wait'; });
        waiting.hidden = editing;
        delete waiting.dataset.said;
        if (!editing) showWaiting(now);
      } else if (now === 'lease') showWaiting(now);
      if (state.exp !== shown.exp || state.editLang !== shown.lang || isClassic() !== shown.classic) {
        render(now === 'edit' && waitingFocus ? waitingFocus : undefined);
        if (now === 'edit') waitingFocus = null;
      } else if (now === 'edit' && waitingFocus) {
        focusAt(waitingFocus);
        waitingFocus = null;
      }
    }
    function showWaiting(now) {
      // The notice is a live region: it is written again only when what it says changes.
      var said = now + '|' + leaseMsg.textContent + '|' + ['el-conflict-download', 'el-takeover-btn'].map(function (id) {
        var original = document.getElementById(id);
        return original && !original.hidden ? original.textContent.trim() : '';
      }).join('|');
      if (waiting.dataset.said === said) return;
      waiting.dataset.said = said;
      var parts = [];
      waiting.dataset.tone = now === 'wait' ? 'info' : 'warning';
      waiting.setAttribute('role', 'status');
      parts.push(itemsNode('p', 'ac-notice-text', now === 'wait' ? uiText('balanceItems.syncing') : leaseMsg.textContent));
      if (now === 'lease') {
        // The ways out of the editor's banner, here as well.
        var actions = itemsNode('div', 'ac-notice-actions');
        ['el-conflict-download', 'el-takeover-btn'].forEach(function (id) {
          var original = document.getElementById(id);
          if (!original || original.hidden) return;
          var copy = itemsNode('button', 'btn small' + (id === 'el-takeover-btn' ? ' primary' : ''), original.textContent.trim());
          copy.type = 'button';
          copy.addEventListener('click', function () { original.click(); });
          actions.appendChild(copy);
        });
        if (actions.childElementCount) parts.push(actions);
      }
      waiting.replaceChildren.apply(waiting, parts);
    }

    addRow.addEventListener('click', function () {
      var d = liveData();
      if (!d || (d.factors || []).length >= Model.MAX_FACTORS) return;
      // A new row continues where the last one is: the same side and group.
      var last = balanceInOrder(d).at(-1);
      var entry = { id: Model.uid('opt'), label: Model.loc('', '', ''), category: last && last.category === 'resource' ? 'resource' : 'load',
        domain: last ? balanceGroup(last.domain) : 'bio' };
      if (!change(function () { d.factors.push(entry); }, uiText('balanceItems.addUndo'))) return;
      render({ id: entry.id, field: 'label' });
      rowOf(entry.id)?.scrollIntoView({ block: 'nearest' });
    });

    /* Removing an item that has answers suggests hiding it, so its answers stay in the results. The server is asked
       once per item and opening; an item added since the course was last saved has none. 'unknown' when it could not
       be asked: the author still chooses. */
    function hasAnswers(id) {
      if (!answers[id]) {
        answers[id] = checkBalanceAnswers(blockId, id)
          .catch(function () { delete answers[id]; return 'unknown'; });
      }
      return answers[id];
    }
    function closeNotice() {
      tbody.querySelectorAll('.el-items-notice-row').forEach(function (node) { node.remove(); });
    }
    async function askToRemove(id, button) {
      closeNotice();
      if (!liveFactor(id)) return;
      var found = 'no';
      if (savedIds.has(id)) {
        button.setAttribute('aria-busy', 'true');
        found = await hasAnswers(id);
        button.removeAttribute('aria-busy');
      }
      if (!dialog.open || !liveFactor(id)) return;
      if (found === 'no') removeNow(id);
      else showAnswered(id, found);
    }
    function showAnswered(id, found) {
      var factor = liveFactor(id);
      var row = rowOf(id);
      if (!factor || !row) return;
      var notice = itemsNode('div', 'ac-notice');
      notice.dataset.tone = 'warning';
      notice.setAttribute('role', 'status');
      var text = found === 'unknown' ? uiText('balanceItems.answersUnknown')
        : factor.hidden ? uiText('balanceItems.answeredHidden') : uiText('balanceItems.answered');
      notice.appendChild(itemsNode('p', 'ac-notice-text', text));
      var actions = itemsNode('div', 'ac-notice-actions');
      function action(label, className, run) {
        var button = itemsNode('button', 'btn small' + (className ? ' ' + className : ''), label);
        button.type = 'button';
        button.addEventListener('click', run);
        actions.appendChild(button);
        return button;
      }
      if (!factor.hidden) {
        action(uiText('balanceItems.hide'), 'primary', function () {
          var live = liveFactor(id);
          closeNotice();
          if (live && change(function () { live.hidden = true; }, uiText('builder.factorHidden'))) redrawRow(id);
          focusAt({ id: id, field: 'hidden' });
        });
      }
      action(uiText('balanceItems.removeAnyway'), 'danger', function () { closeNotice(); removeNow(id); });
      action(uiText('Cancel'), '', function () {
        closeNotice();
        focusAt({ id: id, field: 'remove' });
      });
      notice.appendChild(actions);
      var noticeRow = itemsNode('tr', 'el-items-notice-row');
      noticeRow.dataset.item = id;
      noticeRow.dataset.found = found;
      var cell = itemsNode('td');
      cell.colSpan = COLUMNS.length;
      cell.appendChild(notice);
      noticeRow.appendChild(cell);
      row.after(noticeRow);
      actions.querySelector('button').focus();
    }
    function removeNow(id) {
      var d = liveData();
      var index = d ? d.factors.findIndex(function (factor) { return factor.id === id; }) : -1;
      if (index < 0 || d.factors.length <= 2) return;
      var removed = clone(d.factors[index]);
      var ids = balanceInOrder(d).map(function (factor) { return factor.id; });
      var at = ids.indexOf(id);
      if (!change(function () { d.factors.splice(index, 1); }, uiText('balanceItems.removeUndo'))) return;
      render(null);
      if (!focusAt({ id: ids[at + 1] || ids[at - 1], field: 'remove' })) addRow.focus();
      // The toast's undo puts the item back at its place, unless it is already there.
      showToast(uiText('balanceItems.removed'), function () {
        var live = liveData();
        if (!live || live.factors.some(function (factor) { return factor.id === removed.id; })) return;
        if (mutate(function () { live.factors.splice(Math.min(index, live.factors.length), 0, removed); }, { label: uiText('balanceItems.addUndo'), rerender: !dialog.open })) {
          if (dialog.open) render({ id: removed.id, field: 'label' });
        }
      });
    }

    dialog.addEventListener('close', function () {
      closeNotice();
      saveWatch.disconnect();
      // Save problems go back above the workspace.
      var notices = document.getElementById('el-save-notices');
      if (notices && noticeHome) noticeHome.parent.insertBefore(notices, noticeHome.next);
      noticeHome = null;
      var id = blockId;
      blockId = '';
      shown = { exp: null, lang: '', mode: '' };
      waitingFocus = null;
      tbody.replaceChildren();
      texts.reset();
      posts.reset();
      // The slide and the settings show what changed in the table.
      if (state.exp) renderAll();
      var again = inspectorBodyEl.querySelector('[data-balance-items="' + CSS.escape(id) + '"][data-items-view="' + view + '"]');
      var back = again || (opener && opener.isConnected ? opener : null);
      if (back) back.focus();
      opener = null;
    });

    return {
      open: function (id, from, { view: first = 'items', warning = null }) {
        if (!canEditStructure() || (!state.leaseToken && !readOnlyView())) return;
        blockId = id;
        if (!liveData()) { blockId = ''; return; }
        opener = from;
        answers = {};
        savedIds = savedBalanceIds(id);
        // Why a save stopped shows in the dialog while it is open.
        var notices = document.getElementById('el-save-notices');
        if (notices) {
          noticeHome = { parent: notices.parentNode, next: notices.nextSibling };
          body.insertBefore(notices, waiting);
        }
        syncSave();
        saveWatch.observe(saveStateEl, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ['class'] });
        if (saveRetryBtn) saveWatch.observe(saveRetryBtn, { attributes: true, attributeFilter: ['hidden'] });
        showView(first);
        dialog.showModal();
        sync();
        scroller.scrollTo(0, 0);
        if (first === 'posts') posts.focusFirst();
        else if (first === 'texts') texts.focusFirst();
        else if (warning) showAnswered(warning.id, warning.found);
        else focusAt({ id: (liveData().factors[0] || {}).id || '', field: 'label' }) || addRow.focus();
        loadInstagramPosts().then(function () { if (dialog.open) posts.render(); });
      },
      // After a change elsewhere (undo, a merged save, another language, the editing turn) the table follows.
      refresh: sync,
      // The names and colours of the categories changed.
      redraw: function () { if (dialog.open) render(); },
      isOpen: function () { return dialog.open; },
    };
  }

  // The server keeps up to 15 actions and 64 questions across the whole plan. The selection
  // limit for participants is independent of these two limits for authors.
  var PLAN_ACTIONS = 15, PLAN_QUESTIONS = 64;

  function removePlanSuggestion(d, suggestion) {
    var index = d.suggestions.indexOf(suggestion);
    if (index < 0 || d.suggestions.length <= 1) return;
    mutate(function () {
      d.suggestions.splice(index, 1);
      if (d.followUps) d.followUps = d.followUps.filter(function (q) { return q.actionId !== suggestion.id; });
    }, { label: uiText('builder.removeOption') });
  }

  function addPlanSuggestion(block) {
    if (academyUi && block.data.suggestions.length >= PLAN_ACTIONS) return;
    var id = Model.uid('opt');
    if (mutate(function () {
      block.data.suggestions.push({ id: id, label: Model.loc('', '', '') });
    }, { label: uiText('add suggestion') }) && academyUi) focusTextOnSlide(block.id, 'suggestionLabel:' + id);
  }

  function planFollowUpSwitch(d) {
    return fieldCheck(uiText('planEditor.followUp'), d.followUpEnabled !== false, function (enabled) {
      mutate(function () { d.followUpEnabled = enabled; }, { label: uiText('planEditor.followUp') });
    });
  }

  function editPlanItems(wrap, block, editLabel) {
    var d = block.data, actions = d.suggestions || [], questions = d.followUps || [];
    var following = d.planVersion === 2 && d.followUpEnabled !== false;
    var box = itemsNode('div', 'el-plan-author');
    var list = itemsNode('div', 'el-plan-actions');
    box.append(itemsNode('strong', 'el-plan-heading', uiText('planEditor.actions')),
      itemsNode('p', 'el-plan-note', uiText('planEditor.hint')), list);
    wrap.append(box);

    function addButton(text, disabled, run) {
      var button = itemsNode('button', 'el-plan-add');
      button.type = 'button';
      button.append(Icons.icon('plus', 15), text);
      button.disabled = disabled;
      button.addEventListener('click', function (event) { event.stopPropagation(); run(); });
      return button;
    }

    function addQuestion(actionId) {
      if (questions.length >= PLAN_QUESTIONS) return;
      var id = Model.uid('q');
      if (mutate(function () {
        d.followUps = questions.concat({ id: id, actionId: actionId, label: Model.loc('', '', '') });
      }, { label: uiText('planEditor.addQuestion') })) focusTextOnSlide(block.id, 'followUpLabel:' + id);
    }

    function commands(index, count, move, remove) {
      var menu = [];
      if (index > 0) menu.push({ label: uiText('Move up'), icon: 'chevronUp', run: function () { move(-1); } });
      if (index < count - 1) menu.push({ label: uiText('Move down'), icon: 'chevronDown', run: function () { move(1); } });
      menu.push({ label: uiText('balanceItems.remove'), icon: 'trash', danger: true, run: remove,
        why: remove ? '' : uiText('planEditor.minimum') });
      return menu;
    }

    function showQuestions(host, actionId) {
      var set = questions.filter(function (q) { return q.actionId === actionId; });
      set.forEach(function (q, index) {
        var key = 'followUpLabel:' + q.id;
        var name = uiText('planEditor.question', { number: index + 1 });
        var row = itemsNode('div', 'el-plan-row el-plan-question');
        var label = editLabel(q, key, uiText('planEditor.writeQuestion'), name);
        var counter = itemsNode('span', 'el-plan-number', index + 1);
        counter.setAttribute('aria-hidden', 'true');
        row.append(counter, label);
        itemMenu(row, label, name, function () {
          return commands(index, set.length, function (delta) {
            if (mutate(function () {
              swapEntries(questions, questions.indexOf(q), questions.indexOf(set[index + delta]));
            }, { label: uiText('builder.moveOption') })) focusTextOnSlide(block.id, key);
          }, function () {
            mutate(function () { questions.splice(questions.indexOf(q), 1); }, { label: uiText('planEditor.removeQuestion') });
          });
        });
        host.append(row);
      });
    }

    var dragging = null;
    function clearDrop() {
      list.querySelectorAll('[data-insert]').forEach(function (item) { delete item.dataset.insert; });
    }
    function finishDrag() {
      clearDrop();
      list.querySelector('.is-moving')?.classList.remove('is-moving');
      dragging = null;
    }
    function move(sug, delta) {
      if (!delta) return;
      if (mutate(function () { moveEntry(actions, sug, delta); },
        { label: uiText('builder.moveOption') })) focusTextOnSlide(block.id, 'suggestionLabel:' + sug.id);
    }
    actions.forEach(function (sug, index) {
      var group = itemsNode('div', 'el-plan-action');
      var name = uiText('Step Suggestion ') + (index + 1);
      var row = itemsNode('div', 'el-plan-row');
      var label = editLabel(sug, 'suggestionLabel:' + sug.id, uiText('planEditor.writeAction'), name);
      var grip = itemsNode('span', 'el-factor-grip');
      grip.title = uiText('planEditor.drag');
      grip.draggable = true;
      grip.setAttribute('aria-hidden', 'true');
      grip.append(Icons.icon('grip', 18));
      row.append(grip, label);
      if (following) {
        var extra = addButton(uiText('planEditor.extra'), questions.length >= PLAN_QUESTIONS, function () { addQuestion(sug.id); });
        function describe() {
          extra.setAttribute('aria-label', uiText('planEditor.forAction', { action: label.textContent.trim() || name }));
        }
        describe();
        label.addEventListener('input', describe);
        row.append(extra);
      }
      itemMenu(row, label, name, function () {
        return commands(index, actions.length, function (delta) { move(sug, delta); },
          actions.length <= 1 ? null : function () { removePlanSuggestion(d, sug); });
      });
      group.append(row);
      if (following) showQuestions(group, sug.id);
      list.append(group);
      grip.addEventListener('dragstart', function (event) {
        event.stopPropagation();
        dragging = sug;
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('application/x-xped-plan-action', sug.id);
        event.dataTransfer.setDragImage(row, 12, 12);
        group.classList.add('is-moving');
      });
      grip.addEventListener('dragend', function (event) { event.stopPropagation(); finishDrag(); });
      group.addEventListener('dragover', function (event) {
        if (!dragging) return;
        event.preventDefault();
        event.stopPropagation();
        clearDrop();
        if (dragging !== sug) group.dataset.insert = index > actions.indexOf(dragging) ? 'after' : 'before';
        event.dataTransfer.dropEffect = 'move';
      });
      group.addEventListener('dragleave', function (event) {
        if (!group.contains(event.relatedTarget)) delete group.dataset.insert;
      });
      group.addEventListener('drop', function (event) {
        if (!dragging) return;
        event.preventDefault();
        event.stopPropagation();
        var from = dragging;
        finishDrag();
        move(from, index - actions.indexOf(from));
      });
    });
    box.append(addButton(uiText('planEditor.addAction'), actions.length >= PLAN_ACTIONS, function () { addPlanSuggestion(block); }));
    if (actions.length >= PLAN_ACTIONS) box.append(itemsNode('p', 'el-plan-note', uiText('planEditor.actionLimit', { max: PLAN_ACTIONS })));
    if (d.planVersion !== 2) return;
    var shared = itemsNode('div', 'el-plan-shared');
    shared.append(planFollowUpSwitch(d));
    box.append(shared);
    if (!following) return;
    shared.append(itemsNode('p', 'el-plan-note', uiText('planEditor.sharedHint')));
    showQuestions(shared, '');
    shared.append(addButton(uiText('planEditor.addQuestion'), questions.length >= PLAN_QUESTIONS, function () { addQuestion(''); }));
    if (questions.length >= PLAN_QUESTIONS) shared.append(itemsNode('p', 'el-plan-note', uiText('planEditor.questionLimit', { max: PLAN_QUESTIONS })));
  }

  /* A mini plan: the suggested steps and whether learners add their own. */
  function buildMiniPlanInspector(ctx) {
    var d = ctx.d, lang = ctx.lang;
    (d.suggestions || []).forEach(function (sug, idx) {
      var sugName = uiText('Step Suggestion ') + (idx + 1);
      var sugRow = document.createElement('div');
      sugRow.className = 'el-option-row';
      sugRow.append(syncKey(fieldText(sugName, sug.label[lang], function (v) {
        mutate(function () { sug.label = Model.setLocalized(sug.label, lang, v); }, { recordUndo: false });
      }, false, '', Model.LIMITS.entry.label, sug.label), 'suggestionLabel:' + sug.id), listRow(idx, d.suggestions.length, function (delta) {
        mutate(function () { moveEntry(d.suggestions, sug, delta); }, { label: uiText('builder.moveOption') });
      }, d.suggestions.length > 1 ? function () {
        removePlanSuggestion(d, sug);
      } : null, sugName));
      inspectorBodyEl.appendChild(sugRow);
    });
    var addSug = document.createElement('button');
    addSug.type = 'button';
    addSug.className = 'el-btn el-btn-sm';
    addSug.textContent = uiText('+ Add Suggestion');
    addSug.disabled = !!academyUi && d.suggestions.length >= PLAN_ACTIONS;
    addSug.addEventListener('click', function () { addPlanSuggestion(ctx.blk); });
    inspectorBodyEl.appendChild(addSug);
    inspectorBodyEl.appendChild(fieldCheck(uiText('Allow learner custom step'), d.allowCustom !== false, function (v) {
      mutate(function () { d.allowCustom = v; }, { label: uiText('toggle custom goal') });
    }));
    if (academyUi && d.planVersion === 2) inspectorBodyEl.append(planFollowUpSwitch(d));
  }

  /* A callout: its accent colour. */
  function buildCalloutInspector(ctx) {
    var d = ctx.d;
    inspectorBodyEl.appendChild(fieldSelect(uiText('Accent Color'), d.tone || 'tip', [['tip', uiText('Navy')]].concat(domainChoices(['bio', 'psycho', 'social'])), function (v) { mutate(function () { d.tone = v; }, { label: uiText('change callout color') }); }));
  }

  // The number and the width are two ways to edit the same percentage. A label such as "1 op 3"
  // still leaves the author free to set the bar separately.
  function syncFigure(block, text) {
    var value = Blocks.percentageOf(text);
    if (value !== null) block.data.percent = value;
    var card = canvasCardEl.querySelector('[data-block-id="' + CSS.escape(block.id) + '"]');
    card?.querySelector('.xped-stat-bar rect')?.setAttribute('width', (block.data.percent || 0) + '%');
    var input = inspectorBodyEl.querySelector('[data-field-key="value"]');
    var width = inspectorBodyEl.querySelector('[data-field-key="percent"]');
    if (input && input !== document.activeElement) input.value = text;
    if (width && width !== document.activeElement) width.value = block.data.percent;
  }

  function motionInspector(blk) {
    if (!academyUi) return;
    var drawn = canvasCardEl.querySelector('[data-block-id="' + CSS.escape(blk.id) + '"]');
    if (!drawn) return;
    var settings = drawn.motionOptions;
    if (!settings) return;
    var panel = document.createElement('section');
    panel.className = 'el-motion-panel';
    var header = document.createElement('div');
    header.className = 'el-motion-heading';
    var title = document.createElement('strong');
    title.textContent = uiText('motion.title');
    header.append(title);
    panel.append(header);
    function change(key, value, typing) {
      mutate(function () {
        blk.data.motion = Object.assign({}, blk.data.motion, { [key]: value });
      }, typing ? { recordUndo: false } : { label: uiText('motion.title') });
    }
    var enabled = settings.trigger !== 'off';
    var reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (enabled && !reduced) {
      var play = document.createElement('button');
      play.type = 'button';
      play.className = 'el-btn el-motion-button';
      play.dataset.reading = '';
      play.append(Icons.icon('play', 16), uiText('motion.test'));
      play.addEventListener('click', function () {
        var node = canvasCardEl.querySelector('[data-block-id="' + CSS.escape(blk.id) + '"]');
        if (!node?.playback) return;
        selectPane('canvas');
        if (!play.getClientRects().length) node.querySelector('.xped-motion-play')?.focus();
        node.scrollIntoView({ block: 'nearest' });
        node.playback.play();
      });
      header.append(play);
    }
    var trigger = choiceRow(uiText('motion.trigger'), settings.trigger, [
      ['entry', uiText('motion.entry')], ['click', uiText('motion.click')], ['off', uiText('motion.off')],
    ], function (value) { change('trigger', value); });
    trigger.classList.add('el-motion-start');
    panel.append(trigger);
    if (enabled) {
      var times = document.createElement('div');
      times.className = 'el-motion-fields';
      var speeds = [.5, 1, 2];
      function secondsAt(rate) { return Math.min(60, Math.max(.2, Math.round(100 * settings.original / rate) / 100)); }
      var speed = choiceRow(uiText('motion.speed'), settings.duration, speeds.map(function (rate) {
        return [secondsAt(rate), academyUi.number(rate) + '×'];
      }), function (value) { change('duration', value); });
      function timing(key, label, min) {
        var field = fieldText(label, String(settings[key]), function () {
          if (!input.value || !input.validity.valid) return;
          settings[key] = input.valueAsNumber;
          change(key, settings[key], true);
          if (key === 'duration') speed.querySelectorAll('button').forEach(function (button, index) {
            button.setAttribute('aria-pressed', String(secondsAt(speeds[index]) === settings.duration));
          });
        });
        var input = field.querySelector('input');
        input.type = 'number';
        input.min = String(min);
        input.max = '60';
        input.step = '0.01';
        input.required = true;
        input.addEventListener('blur', function () { input.value = settings[key]; });
        times.append(field);
      }
      timing('delay', uiText('motion.delay'), 0);
      timing('duration', uiText('motion.duration'), .2);
      panel.append(times, speed, fieldCheck(uiText('motion.loop'), settings.loop, function (value) { change('loop', value); }));
      if (reduced || settings.trigger === 'click') {
        var hint = document.createElement('p');
        hint.textContent = reduced ? uiText('motion.reduced') : uiText('motion.clickHelp');
        panel.append(hint);
      }
    }
    inspectorBodyEl.append(panel);
  }

  /* A figure card: the number, the bar, the colour, the texts and the source. */
  function buildStatInspector(ctx) {
    var d = ctx.d, lang = ctx.lang, defLang = ctx.defLang, locField = ctx.locField, sourceHint = ctx.sourceHint;
    var fields = inspectorBodyEl;
    if (academyUi) {
      fields = document.createElement('div');
      fields.className = 'el-motion-fields';
      inspectorBodyEl.appendChild(fields);
    }
    var figure = fieldText(uiText('Stat value'), typeof d.value === 'string' ? d.value : Model.getLocalized(d.value, lang, defLang), function (v) {
      mutate(function () {
        window.XpedInlineEditor?.writeShared(d, 'value', v);
        d.value = v;
        if (academyUi) syncFigure(ctx.blk, v);
      }, { recordUndo: false });
    }, false, 'value', Model.LIMITS.blocks.stat_highlight.value);
    window.XpedInlineEditor?.bindShared(figure.querySelector('input'), d, 'value');
    fields.appendChild(figure);
    var percent = academyUi ? Blocks.percentageOf(d.value) ?? d.percent : d.percent;
    fields.appendChild(fieldText(uiText('Bar percentage (0-100)'), percent == null ? '' : String(percent), function (v) {
      var trimmed = v.trim();
      var n = trimmed === '' ? null : Math.max(0, Math.min(100, Number(academyUi ? trimmed.replace(',', '.') : trimmed)));
      mutate(function () {
        d.percent = Number.isFinite(n) ? n : null;
        if (academyUi && d.percent !== null && Blocks.percentageOf(d.value) !== null) {
          d.value = d.value.replace(/\d+(?:[.,]\d+)?/, academyUi.number(d.percent));
          syncFigure(ctx.blk, d.value);
        }
      }, { recordUndo: false });
    }, false, academyUi ? 'percent' : ''));
    inspectorBodyEl.appendChild(fieldSelect(uiText('Accent Color'), d.tone || 'bio', domainChoices(['bio', 'psycho', 'social', 'coral']), function (v) { mutate(function () { d.tone = v; }, { label: uiText('edit stat card') }); }));
    motionInspector(ctx.blk);
    locField(uiText('Headline'), 'headline', false);
    locField(uiText('Explanation'), 'caption', true);
    locField(uiText('Source label'), 'sourceLabel', false);
    inspectorBodyEl.appendChild(fieldText(uiText('Source link (optional)'), d.sourceUrl || '', function (v) {
      mutate(function () { d.sourceUrl = v.trim(); }, { recordUndo: false });
    }, false, '', Model.LIMITS.url));
    sourceHint();
  }

  /* A list of sources: each reference with its link, removable with an undo. */
  function buildSourcesInspector(ctx) {
    var blk = ctx.blk, d = ctx.d, lang = ctx.lang, locField = ctx.locField;
    // UX-041 & UX-042: Multiline auto-growing citation + DOI normalization preview + undoable Remove
    locField(uiText('Drawer Heading (e.g. Bron)'), 'title', false);
    (d.items || []).forEach(function (item, idx) {
      var sCard = document.createElement('div');
      sCard.className = 'el-insp-card';
      var sHead = document.createElement('div');
      sHead.className = 'el-insp-card-head';
      sHead.appendChild(document.createTextNode(uiText('Reference ') + (idx + 1)));
      var rmSrc = document.createElement('button');
      rmSrc.type = 'button';
      rmSrc.className = 'el-btn el-btn-danger el-btn-sm';
      rmSrc.textContent = uiText('Remove');
      rmSrc.setAttribute('aria-label', uiText('Remove reference ') + (idx + 1));
      rmSrc.addEventListener('click', function () {
        removeWithUndo(blk.id, d, 'items', item, idx, { remove: uiText('remove reference'), removed: uiText('Reference removed.'), restore: uiText('restore reference') });
      });
      sHead.appendChild(rmSrc);
      sCard.appendChild(sHead);
      sCard.appendChild(academyUi ? optionContext(item.citation, lang, '', 'citation:' + item.id) : syncKey(fieldText(uiText('Citation (') + lang.toUpperCase() + ')', item.citation[lang], function (v) {
        mutate(function () { item.citation = Model.setLocalized(item.citation, lang, v); }, { recordUndo: false });
      }, true, 'citation', Model.LIMITS.entry.citation), 'citation:' + item.id));
      sCard.appendChild(fieldText(uiText('DOI or URL (e.g. 10.3174/ajnr.A4173)'), item.url || '', function (v) {
        mutate(function () { item.url = v; }, { recordUndo: false });
      }, false, '', Model.LIMITS.url));
      var normLink = Model.normalizeCitationLink(item.url);
      if (normLink.url) {
        var lPrev = document.createElement('span');
        lPrev.className = 'xped-caption';
        lPrev.textContent = uiText('Resolves to: ') + normLink.url;
        sCard.appendChild(lPrev);
      }
      inspectorBodyEl.appendChild(sCard);
    });
    var addSrc = document.createElement('button');
    addSrc.type = 'button';
    addSrc.className = 'el-btn el-btn-sm';
    addSrc.textContent = uiText('+ Add Reference');
    addSrc.addEventListener('click', function () {
      var id = Model.uid('src');
      if (mutate(function () { d.items.push({ id: id, citation: Model.loc('', '', ''), url: '' }); }, { label: uiText('add reference') }) && academyUi) {
        focusTextOnSlide(blk.id, 'citation:' + id);
      }
    });
    inspectorBodyEl.appendChild(addSrc);
  }

  /* Statements that turn around: the order of the pairs. Their texts are typed on the slide. */
  function buildStatementsInspector(ctx) {
    var blk = ctx.blk, d = ctx.d, lang = ctx.lang;
    d.items.forEach(function (pair, index) {
      var name = uiText('builder.statementNumber', { n: index + 1 });
      var card = inspectorCard(name, listRow(index, d.items.length, function (delta) {
        mutate(function () { moveEntry(d.items, pair, delta); }, { label: uiText('builder.statementMove') });
      }, d.items.length > 1 ? function () {
        removeWithUndo(blk.id, d, 'items', pair, index, { remove: uiText('builder.statementRemove'), removed: uiText('builder.statementRemoved'), restore: uiText('builder.statementRestore') });
      } : null, name));
      card.append(optionContext(pair.label, lang, 'is-title', 'statement:' + pair.id), optionContext(pair.detail, lang, '', 'counterpart:' + pair.id));
    });
    addButton(uiText('builder.statementAdd'), d.items.length >= Model.LIMITS.statements, function () {
      var id = Model.uid('opt');
      if (mutate(function () {
        d.items.push({ id: id, label: Model.loc('', '', ''), detail: Model.loc('', '', '') });
      }, { label: uiText('builder.statementAdd') })) focusTextOnSlide(blk.id, 'statement:' + id);
    });
  }

  /* The biopsychosocial tabs: one explanation per domain. */
  function buildTriadInspector(ctx) {
    var locField = ctx.locField;
    locField(uiText('Bio Explanation'), 'bioBody', true);
    locField(uiText('Psycho Explanation'), 'psychoBody', true);
    locField(uiText('Social Explanation'), 'socialBody', true);
  }

  /* A video link with its start and end, and a transcript. */
  function buildVideoInspector(ctx) {
    var d = ctx.d, locField = ctx.locField;
    // UX-038 & UX-039: Explicit trim preservation/reset on URL replacement + joint Start/End validation
    var urlWrap = document.createElement('div');
    urlWrap.className = 'el-field';
    var urlLab = document.createElement('label');
    urlLab.textContent = uiText('YouTube or Vimeo URL');
    var urlInp = document.createElement('input');
    urlInp.type = 'url';
    urlInp.value = d.url || '';
    urlLab.htmlFor = urlInp.id = Model.uid('vidurl');
    var trimPrompt = document.createElement('div');
    trimPrompt.className = 'el-insp-warn';
    trimPrompt.hidden = true;
    urlInp.addEventListener('change', function () {
      var v = urlInp.value.trim();
      var oldId = d.videoId || '';
      var p = Model.parseVideoUrl(v);
      var hadManualTrim = d.startSeconds != null || d.endSeconds != null;
      if (v && !p.embedUrl) {
        if (academyUi) {
          trimPrompt.hidden = true;
          fieldProblem(urlInp, uiText('builder.videoLinkInvalid'));
          return;
        }
        trimPrompt.textContent = p.error || uiText('Use a YouTube or Vimeo link.');
        trimPrompt.hidden = false;
        return;
      }
      function applyVideo(keepTrim) {
        mutate(function () {
          d.url = v;
          d.provider = p.provider || '';
          d.videoId = p.videoId || '';
          d.embedUrl = p.embedUrl || '';
          if (!keepTrim) { d.startSeconds = p.startSeconds; d.endSeconds = null; }
        }, { label: uiText('update video link') });
      }
      if (!v || !oldId || !hadManualTrim || (oldId === p.videoId && p.startSeconds == null)) {
        applyVideo(!!v && oldId === p.videoId && hadManualTrim);
        return;
      }
      trimPrompt.replaceChildren();
      var promptCopy = document.createElement('p');
      var previousTrim = formatSecondsHuman(d.startSeconds || 0) + ' – ' + (d.endSeconds == null ? uiText('end') : formatSecondsHuman(d.endSeconds));
      promptCopy.textContent = uiText('This video has a different start point. Choose which trim to use.');
      var fromLink = document.createElement('button');
      fromLink.type = 'button';
      fromLink.className = 'el-btn el-btn-primary el-btn-sm';
      fromLink.textContent = uiText('Use link time (') + formatSecondsHuman(p.startSeconds || 0) + ')';
      fromLink.onclick = function () { applyVideo(false); };
      var keep = document.createElement('button');
      keep.type = 'button';
      keep.className = 'el-btn el-btn-sm';
      keep.textContent = uiText('Keep ') + previousTrim;
      keep.onclick = function () { applyVideo(true); };
      trimPrompt.append(promptCopy, fromLink, keep);
      trimPrompt.hidden = false;

    });
    urlWrap.append(urlLab, urlInp);
    inspectorBodyEl.append(urlWrap, trimPrompt);

    var timeErr = document.createElement('p');
    timeErr.className = 'el-insp-error';
    timeErr.hidden = true;
    var segPreview = document.createElement('p');
    segPreview.className = 'xped-caption';

    function refreshVideoTimingMeta(rawStart, rawEnd) {
      var sSec = Model.parseTimestampSeconds(rawStart);
      var eSec = Model.parseTimestampSeconds(rawEnd);
      if (rawStart.trim() && sSec === null) {
        timeErr.textContent = uiText('Start time not recognized (use e.g. 1:15 or 75).');
        timeErr.hidden = false;
        return false;
      }
      if (rawEnd.trim() && eSec === null) {
        timeErr.textContent = uiText('End time not recognized (use e.g. 2:45 or 165).');
        timeErr.hidden = false;
        return false;
      }
      if (sSec !== null && eSec !== null && eSec <= sSec) {
        timeErr.textContent = uiText('End time (') + formatSecondsHuman(eSec) + uiText(') must be after Start time (') + formatSecondsHuman(sSec) + ').';
        timeErr.hidden = false;
        return false;
      }
      timeErr.hidden = true;
      if (sSec !== null || eSec !== null) {
        segPreview.textContent = uiText('Effective clip: ') + (sSec !== null ? formatSecondsHuman(sSec) : '0:00') + ' – ' + (eSec !== null ? formatSecondsHuman(eSec) : uiText('end'));
      } else {
        segPreview.textContent = uiText('Plays full video from start to finish.');
      }
      return true;
    }

    var startField = fieldText(uiText('Start Time (e.g. 1:15)'), d.startSeconds !== null && d.startSeconds !== undefined ? formatSecondsHuman(d.startSeconds) : '', function (v) {
      var endVal = endField.querySelector('input').value;
      if (refreshVideoTimingMeta(v, endVal)) {
        mutate(function () { d.startSeconds = Model.parseTimestampSeconds(v); }, { recordUndo: false });
      }
    });
    var endField = fieldText(uiText('End Time (e.g. 2:45)'), d.endSeconds !== null && d.endSeconds !== undefined ? formatSecondsHuman(d.endSeconds) : '', function (v) {
      var startVal = startField.querySelector('input').value;
      if (refreshVideoTimingMeta(startVal, v)) {
        mutate(function () { d.endSeconds = Model.parseTimestampSeconds(v); }, { recordUndo: false });
      }
    });
    refreshVideoTimingMeta(startField.querySelector('input').value, endField.querySelector('input').value);
    inspectorBodyEl.append(startField, endField, timeErr, segPreview);
    locField(uiText('Collapsible Transcript / Summary'), 'transcript', true);
  }

  /* A picture: its layout, place, crop, file and text for screen readers. */
  function buildImageInspector(ctx) {
    var blk = ctx.blk, d = ctx.d, lang = ctx.lang, locField = ctx.locField, setFigureMedia = ctx.setFigureMedia;
    // UX-037: Warn when switching split -> full/framed if side text exists
    var hasSideText = Model.SUPPORTED_LANGS.some(function (code) {
      return !!((d.sideHeading || {})[code]?.trim() || (d.sideBody || {})[code]?.trim());
    });
    var wasSplit = d.layout === 'split-left' || d.layout === 'split-right';
    inspectorBodyEl.appendChild(fieldSelect(uiText('Layout'), d.layout || 'full', [
      ['full', uiText('Full Width')],
      ['framed', uiText('Framed Visual')],
      ['split-left', uiText('Split: Image Left')],
      ['split-right', uiText('Split: Image Right')],
      ['freeform', uiText('Freeform (drag anywhere on slide)')],
    ], function (v) {
      mutate(function () {
        if (wasSplit && hasSideText && (v === 'full' || v === 'framed' || v === 'freeform')) d.sideTextBelow = true;
        d.layout = v;
        if (v === 'freeform') {
          if (!Number.isFinite(Number(d.posX))) d.posX = 50;
          if (!Number.isFinite(Number(d.posY))) d.posY = 50;
          if (!Number.isFinite(Number(d.widthPct))) d.widthPct = 38;
        }
      }, { label: uiText('change image layout') });
    }));
    if (d.layout === 'freeform') {
      var freeHint = document.createElement('p');
      freeHint.className = 'el-inspector-hint el-edit-help';
      freeHint.textContent = uiText('Drag the image directly on the slide or adjust position and width below.');
      inspectorBodyEl.appendChild(freeHint);
      [
        ['posX', uiText('Horizontal (%)'), 4, 96, 50, uiText('move image')],
        ['posY', uiText('Vertical (%)'), 6, 94, 50, uiText('move image')],
        ['widthPct', uiText('Width (%)'), 15, 95, 38, uiText('resize image')],
      ].forEach(function (spec) {
        var row = document.createElement('label');
        row.className = 'el-field';
        var cap = document.createElement('span');
        cap.className = 'el-field-label';
        var curVal = Math.round(Number(d[spec[0]] ?? spec[4]));
        cap.textContent = spec[1] + ': ' + curVal + '%';
        var rng = document.createElement('input');
        rng.type = 'range';
        rng.min = String(spec[2]);
        rng.max = String(spec[3]);
        rng.value = String(curVal);
        Blocks.fillRange(rng);
        // One undo step per drag or key press. The panel stays as it is, so the slider keeps the pointer and the keyboard.
        var starting = false;
        rng.addEventListener('pointerdown', function () { rng.focus(); starting = true; });
        rng.addEventListener('keydown', function (event) { if (!event.repeat) starting = true; });
        rng.addEventListener('input', function () {
          var next = Number(rng.value);
          cap.textContent = spec[1] + ': ' + next + '%';
          if (starting) {
            starting = false;
            pushUndo(spec[5]);
            lastEditingField = rng;
          }
          mutate(function () { d[spec[0]] = next; }, { recordUndo: false, rerender: false });
        });
        row.append(cap, rng);
        inspectorBodyEl.appendChild(row);
      });
    }
    if (!wasSplit && hasSideText) {
      inspectorBodyEl.appendChild(fieldCheck(uiText('Show the saved side text below this image'), !!d.sideTextBelow, function (checked) {
        mutate(function () { d.sideTextBelow = checked; }, {label:uiText('show or hide image text')});
      }));
    }

    // S-06: Image Alignment & Focal Point Controls
    if (!wasSplit) {
      inspectorBodyEl.appendChild(fieldSelect(uiText('Alignment'), d.align || 'center', [
        ['left', uiText('Left aligned')],
        ['center', uiText('Centered')],
        ['right', uiText('Right aligned')],
      ], function (v) { mutate(function () { d.align = v; }, { label: uiText('change image alignment') }); }));
    }
    if (academyUi) buildCropSettings(d, lang);
    else {
      inspectorBodyEl.appendChild(fieldCheck(uiText('Crop to a landscape frame'), !!d.crop, function (checked) {
        mutate(function () { d.crop = checked; }, {label: uiText('change image crop')});
      }));
    }
    var focalCard = document.createElement('div');
    focalCard.hidden = !d.crop || !!academyUi;
    focalCard.className = 'el-insp-card';
    var fcHead = document.createElement('div');
    fcHead.className = 'el-insp-card-head';
    fcHead.textContent = uiText('Focal Point (crop anchor)');
    focalCard.appendChild(fcHead);
    var fRow = document.createElement('div');
    fRow.className = 'el-coord-row';
    ['focalX', 'focalY'].forEach(function (axis) {
      var fw = document.createElement('div');
      fw.className = 'el-field';
      var fl = document.createElement('label');
      fl.textContent = axis === 'focalX' ? uiText('Horizontal %') : uiText('Vertical %');
      var fi = document.createElement('input');
      fl.htmlFor = fi.id = Model.uid('focal');
      fi.type = 'number';
      fi.min = '0';
      fi.max = '100';
      fi.value = String(d[axis] ?? 50);
      fi.addEventListener('change', function () {
        if (!fi.value || !fi.checkValidity()) { fi.reportValidity(); return; }
        var nv = Number(fi.value);
        mutate(function () { d[axis] = nv; }, { recordUndo: false });
      });
      fw.append(fl, fi);
      fRow.appendChild(fw);
    });
    focalCard.appendChild(fRow);
    inspectorBodyEl.appendChild(focalCard);

    inspectorBodyEl.appendChild(buildVisualPicker(d.media, blk, setFigureMedia, false));
    if (!d.decorative) locField(uiText('Alt Text (Accessibility)'), 'alt', false);
    if (academyUi) {
      inspectorBodyEl.appendChild(fieldCheck(uiText('builder.decorative'), !!d.decorative, function (checked) {
        mutate(function () { if (checked) d.decorative = true; else delete d.decorative; }, { label: uiText('builder.decorative') });
      }));
    }
  }

  /* A sound file and its transcript. */
  function buildAudioInspector(ctx) {
    var blk = ctx.blk, d = ctx.d, locField = ctx.locField;
    inspectorBodyEl.appendChild(buildVisualPicker(d.media, blk, function (ref) { mutate(function () { d.media = ref; }, { label: uiText('update audio') }); }, true));
    locField(uiText('Collapsible Transcript'), 'transcript', true);
  }

  /* A story: the portrait and how it is framed. */
  function buildStoryInspector(ctx) {
    var blk = ctx.blk, d = ctx.d;
    inspectorBodyEl.appendChild(buildVisualPicker(d.media, blk, function (ref) { mutate(function () { d.media = ref; }, { label: uiText('update portrait') }); }, false));
    if (d.media && d.media.kind !== 'none') {
      var frame = document.createElement('fieldset');
      frame.className = 'el-portrait-controls';
      var portraitLegend = document.createElement('legend');
      portraitLegend.textContent = uiText('Portrait framing');
      frame.appendChild(portraitLegend);
      [['portraitZoom', uiText('Zoom'), 50, 250, 100], ['portraitX', uiText('Horizontal position'), -75, 75, 0],
        ['portraitY', uiText('Vertical position'), -75, 75, 0]].forEach(function (setting) {
        var [key, name, min, max, fallback] = setting;
        var label = document.createElement('label');
        var range = document.createElement('input');
        var value = document.createElement('output');
        range.type = 'range';
        range.id = Model.uid('portrait');
        label.htmlFor = range.id;
        label.textContent = name;
        range.min = min;
        range.max = max;
        range.value = d[key] ?? fallback;
        Blocks.fillRange(range);
        value.value = range.value + '%';
        range.addEventListener('input', function () {
          value.value = range.value + '%';
          mutate(function () { d[key] = Number(range.value); }, { rerender: false, recordUndo: false });
        });
        frame.append(label, value, range);
      });
      var reset = document.createElement('button');
      reset.type = 'button';
      reset.className = 'el-btn el-btn-sm';
      reset.textContent = uiText('Reset framing');
      reset.onclick = function () {
        mutate(function () { d.portraitZoom = 100; d.portraitX = 0; d.portraitY = 0; }, {label: uiText('reset portrait framing')});
      };
      frame.appendChild(reset);
      inspectorBodyEl.appendChild(frame);
    }
  }

  /* A drawing, a percentage chart or a slot for a coding agent. */
  function buildCustomVisualInspector(ctx) {
    var blk = ctx.blk, d = ctx.d, lang = ctx.lang, defLang = ctx.defLang, locField = ctx.locField, sourceHint = ctx.sourceHint;
    var visualModes = [
      ['percentage', uiText('Percentage chart')],
      ['placeholder', uiText('Coding Agent Blueprint Slot')],
      ['alarm-dial', uiText('Built-in: Pain Alarm Volume Dial')],
    ];
    if (!academyUi || d.preset === 'breathing-circle') {
      visualModes.push(['breathing-circle', uiText('Built-in: Calm Guided Breathing')]);
    }
    visualModes.push(['custom-svg', uiText('Pasted Custom SVG Artwork')]);
    inspectorBodyEl.appendChild(fieldSelect(uiText('Visual Mode'), d.preset || 'placeholder', visualModes,
      function (v) { mutate(function () { d.preset = v; }, { label: uiText('change visual preset') }); }));
    motionInspector(blk);
    if (d.preset !== 'percentage') drawingTools(d, lang, defLang, blk.id);
    if (d.preset === 'percentage') {
      var percent = fieldText(uiText('Percentage (0–100)'), String(d.percentage ?? 50), function () {
        if (number.value && number.validity.valid) {
          mutate(function () { d.percentage = number.valueAsNumber; }, { recordUndo: false });
        }
      });
      var number = percent.querySelector('input');
      number.type = 'number';
      number.min = '0';
      number.max = '100';
      number.step = '0.01';
      number.addEventListener('change', function () {
        if (!number.value || !number.validity.valid) number.value = String(d.percentage ?? 50);
      });
      inspectorBodyEl.appendChild(syncKey(percent, 'percentage'));
      locField(uiText('Chart label'), 'title');
      locField(uiText('Caption'), 'caption', true);
      locField(uiText('Source citation'), 'citation');
      syncKey(inspectorBodyEl.lastElementChild, 'citation');
      inspectorBodyEl.appendChild(syncKey(fieldText(uiText('Source URL or DOI'), d.sourceUrl, function (v) {
        mutate(function () { d.sourceUrl = v; }, { recordUndo: false });
      }, false, '', Model.LIMITS.url), 'sourceUrl'));
      sourceHint();
    } else {
      inspectorBodyEl.appendChild(fieldSelect(uiText('Stage Height'), d.height || 'medium', [
        ['compact', uiText('Compact (180px)')],
        ['medium', uiText('Medium (260px)')],
        ['tall', uiText('Tall (360px)')],
      ], function (v) { mutate(function () { d.height = v; }, { label: uiText('change visual height') }); }));
      var advanced = inspectorBodyEl;
      if (academyUi) {
        advanced = document.createElement('details');
        advanced.className = 'el-completion-settings el-drawing-advanced';
        var heading = document.createElement('summary');
        heading.textContent = uiText('drawing.studio.advanced');
        advanced.appendChild(heading);
        inspectorBodyEl.appendChild(advanced);
      }
      advanced.appendChild(fieldText(uiText('Slot ID (reference for coding agent)'), d.slotId || '', function (v) {
        mutate(function () { d.slotId = v; }, { recordUndo: false });
      }));
      advanced.appendChild(fieldText(uiText('Coding Agent Design Brief'), d.agentBrief || '', function (v) {
        mutate(function () { d.agentBrief = v; }, { recordUndo: false });
      }, true, '', Model.LIMITS.blocks.custom_visual.agentBrief));
      // In another language the drawing tools above change that language's drawing; the code here is the course's own.
      if (d.preset === 'custom-svg' && !(academyUi && lang !== defLang && d.svgMarkup)) {
        var phone = document.createElement('details');
        phone.className = 'el-svg-phone-preview';
        var toggle = document.createElement('summary');
        toggle.textContent = uiText('Phone preview');
        var artWrap = document.createElement('div');
        artWrap.className = 'el-svg-phone-art';
        function refreshArt(value) {
          artWrap.hidden = !value;
          artWrap.textContent = '';
          if (!value) return;
          var altVal = Model.getLocalized(d.alt, lang, defLang);
          var safeSvg = Blocks && Blocks.renderSafeInlineSvg ? Blocks.renderSafeInlineSvg(value, altVal) : null;
          if (safeSvg) {
            artWrap.appendChild(safeSvg);
          } else {
            var fallbackImg = document.createElement('img');
            fallbackImg.alt = altVal;
            fallbackImg.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(value);
            artWrap.appendChild(fallbackImg);
          }
        }
        refreshArt(d.svgMarkup);
        var zoom = document.createElement('button');
        zoom.type = 'button';
        zoom.className = 'el-btn el-btn-sm';
        zoom.textContent = uiText('Enlarge phone preview');
        zoom.addEventListener('click', function () {
          var dialog = document.createElement('dialog');
          dialog.className = 'el-dialog el-svg-enlarged';
          dialog.setAttribute('aria-label', toggle.textContent);
          var done = document.createElement('button');
          done.type = 'button';
          done.className = 'el-btn';
          done.textContent = uiText('Close');
          done.addEventListener('click', function () { dialog.close(); });
          dialog.append(artWrap.cloneNode(true), done);
          document.body.appendChild(dialog);
          dialog.addEventListener('close', function () { dialog.remove(); zoom.focus(); }, { once: true });
          dialog.showModal();
        });
        phone.append(toggle, artWrap, zoom);
        // The Academy studio edits each text run independently, including mixed formatting.
        if (!academyUi && d.svgMarkup && typeof DOMParser !== 'undefined' && typeof XMLSerializer !== 'undefined') {
          try {
            var parsedSvg = new DOMParser().parseFromString(d.svgMarkup, 'image/svg+xml');
            var textNodes = parsedSvg && !parsedSvg.getElementsByTagName('parsererror').length
              ? Array.from(parsedSvg.querySelectorAll('text')).filter(function (tn) { return (tn.textContent || '').trim().length > 0; })
              : [];
            if (textNodes.length) {
              var svgTextsBox = document.createElement('details');
              svgTextsBox.className = 'el-svg-text-editor';
              var svgTextsSum = document.createElement('summary');
              svgTextsSum.textContent = uiText('Edit text inside diagram') + ' (' + textNodes.length + ')';
              svgTextsBox.appendChild(svgTextsSum);
              textNodes.forEach(function (tn, idx) {
                var initial = (tn.textContent || '').trim();
                var label = uiText('Diagram text') + ' ' + (idx + 1);
                svgTextsBox.appendChild(fieldText(label, initial, function (nextVal) {
                  var doc = new DOMParser().parseFromString(d.svgMarkup || '', 'image/svg+xml');
                  var list = Array.from(doc.querySelectorAll('text')).filter(function (n) { return (n.textContent || '').trim().length > 0; });
                  if (!list[idx]) return;
                  list[idx].textContent = nextVal;
                  var serialized = new XMLSerializer().serializeToString(doc.documentElement);
                  refreshArt(serialized);
                  mutate(function () { d.svgMarkup = serialized; }, { recordUndo: false });
                }, false));
              });
              inspectorBodyEl.appendChild(svgTextsBox);
            }
          } catch (_svgErr) { /* ignore malformed draft SVG */ }
        }
        advanced.appendChild(fieldText(academyUi ? uiText('builder.svgWide') : 'Sanitized SVG Markup (<svg>…</svg>)', d.svgMarkup || '', function (v) {
          refreshArt(v);
          if (drawingFits(v)) mutate(function () { d.svgMarkup = v; }, { recordUndo: false });
          if (academyUi) showNotes(wideNotes, v, drawingShapes.wide);
        }, true));
        if (academyUi) {
          var wideNotes = drawingNotes(advanced);
          showNotes(wideNotes, d.svgMarkup, drawingShapes.wide);
          advanced.appendChild(fieldText(uiText('builder.svgMobile'), d.svgMarkupMobile || '', function (v) {
            if (drawingFits(v)) mutate(function () { d.svgMarkupMobile = v; }, { recordUndo: false });
            showNotes(uprightNotes, v, drawingShapes.upright);
          }, true));
          var uprightNotes = drawingNotes(advanced);
          showNotes(uprightNotes, d.svgMarkupMobile, drawingShapes.upright);
        }
        advanced.appendChild(phone);
      }
    }
    locField(uiText('Accessible Alt Description'), 'alt', false);
  }

  /* The theme tab: the palette of the whole course and its route map. */
  function buildThemePanel() {
    var h = document.createElement('div');
    h.className = 'el-insp-section-title';
    h.textContent = uiText('Expedition Visual Style');
    inspectorBodyEl.appendChild(h);

    // UX-113: Visual Palette Cards with Swatches & Live Mini Specimen
    var currentPreset = (state.exp.theme && state.exp.theme.preset) || 'xped-warm-sand';
    var palettes = [
      { id: 'xped-warm-sand', name: uiText('xPED Warm Sand (Recommended)') },
      { id: 'xped-clean', name: uiText('xPED Cool Light') },
      { id: 'high-contrast', name: uiText('High Contrast (Accessibility)') },
    ];
    var palGrid = document.createElement('div');
    palGrid.className = 'el-palette-cards';
    palettes.forEach(function (pal) {
      var cardBtn = document.createElement('button');
      cardBtn.type = 'button';
      cardBtn.className = 'el-palette-card' + (currentPreset === pal.id ? ' is-selected' : '');
      cardBtn.setAttribute('aria-pressed', String(currentPreset === pal.id));
      var dots = document.createElement('div');
      dots.className = 'el-palette-dots';
      dots.dataset.xpedTheme = pal.id;
      ['canvas', 'surface', 'action', 'accent'].forEach(function (tone) {
        var dEl = document.createElement('span');
        dEl.className = 'el-palette-dot tone-' + tone;
        dots.appendChild(dEl);
      });
      var nm = document.createElement('strong');
      nm.textContent = pal.name;
      cardBtn.dataset.palette = pal.id;
      cardBtn.append(dots, nm);
      cardBtn.addEventListener('click', function () {
        spec.dataset.xpedTheme = pal.id;
        palGrid.querySelectorAll('[data-palette]').forEach(function (button) {
          var selected = button.dataset.palette === pal.id;
          button.classList.toggle('is-selected', selected);
          button.setAttribute('aria-pressed', String(selected));
        });
        applyPalette.disabled = pal.id === currentPreset;
      });
      palGrid.appendChild(cardBtn);
    });
    inspectorBodyEl.appendChild(palGrid);

    var spec = document.createElement('div');
    spec.className = 'el-palette-specimen xped-surface-scope';
    spec.setAttribute('data-xped-theme', currentPreset);
    var specCard = document.createElement('div');
    specCard.className = 'el-palette-specimen-card';
    var specT = document.createElement('strong');
    specT.textContent = uiText('Your next step');
    var specP = document.createElement('span');
    specP.textContent = uiText('A moment to reflect on what you learned.');
    var sampleAction = document.createElement('span');
    sampleAction.className = 'el-specimen-action';
    sampleAction.textContent = uiText('Continue →');
    var sampleFeedback = document.createElement('span');
    sampleFeedback.className = 'el-specimen-feedback';
    sampleFeedback.textContent = uiText('✓ Answer saved');
    specCard.append(specT, specP, sampleAction, sampleFeedback);
    spec.appendChild(specCard);
    inspectorBodyEl.appendChild(spec);
    var applyPalette = document.createElement('button');
    applyPalette.className = 'el-btn el-btn-sm';
    applyPalette.type = 'button';
    applyPalette.disabled = true;
    applyPalette.textContent = uiText('Apply palette to expedition');
    applyPalette.addEventListener('click', function () {
      mutate(function () { state.exp.theme.preset = spec.dataset.xpedTheme; }, { label: uiText('change palette') });
    });
    inspectorBodyEl.appendChild(applyPalette);

    // The route map is part of the start page of a course followed on its own.
    if (courseHas('zelf')) {
      inspectorBodyEl.appendChild(fieldCheck(uiText('Show animated Expedition Route Map on Start Page'), !state.exp.theme || state.exp.theme.showRouteMap !== false, function (v) {
        mutate(function () { state.exp.theme.showRouteMap = v; }, { label: uiText('toggle route map') });
      }));
    }
  }

  /* The languages tab: the default language and the languages the course offers. */
  function buildLanguagesPanel(defLang) {
    var lh = document.createElement('div');
    lh.id = 'el-course-languages';
    lh.tabIndex = -1;
    lh.className = 'el-insp-section-title';
    lh.textContent = uiText('Course Languages');
    inspectorBodyEl.appendChild(lh);

    inspectorBodyEl.appendChild(fieldSelect(uiText('Default Fallback Language'), defLang, [
      ['nl', 'Nederlands (NL)'],
      ['en', 'English (EN)'],
      ['de', 'Deutsch (DE)'],
    ].filter(function (option) { return courseLanguages.includes(option[0]); }), function (v) {
      mutate(function () {
        state.exp.defaultLanguage = v;
        if ((state.exp.enabledLanguages || []).indexOf(v) < 0) state.exp.enabledLanguages.unshift(v);
      }, { label: uiText('change default language') });
    }));

    var enabledSet = state.exp.enabledLanguages || ['nl', 'en', 'de'];
    courseLanguages.forEach(function (code) {
      var isDefault = code === defLang;
      inspectorBodyEl.appendChild(fieldCheck(
        uiText('Enable ') + Model.LANG_LABELS[code] + (isDefault ? uiText(' (default)') : ''),
        enabledSet.indexOf(code) >= 0,
        function (on) {
          mutate(function () {
            var next = (state.exp.enabledLanguages || ['nl']).filter(function (c) { return c !== code; });
            if (on) next.push(code);
            if (!next.length) next = [defLang];
            state.exp.enabledLanguages = next;
          }, { label: uiText('toggle language') });
        },
        isDefault
      ));
    });
  }

  /* The end cards are edited on the slide; the panel says so. */
  function buildEndCardsPanel() {
    var about = document.createElement('div');
    about.className = 'el-insp-section-title';
    about.textContent = uiText('endCards.title');
    var explain = document.createElement('p');
    explain.className = 'xped-caption';
    explain.textContent = uiText('endCards.inspector');
    inspectorBodyEl.append(about, explain);
    // The posts people see on these cards are chosen per item of a balance.
    var balances = balanceBlocks();
    if (!academyUi || !balances.length) return;
    var posts = itemsNode('div', 'el-insp-section-title', uiText('balanceItems.posts'));
    inspectorBodyEl.append(posts, itemsNode('p', 'xped-caption', uiText('endCards.posts')));
    balances.forEach(function (block) {
      var spot = blockPlace(block.id);
      var step = balances.length > 1 ? Model.getLocalized(spot.step.title, state.editLang, state.exp.defaultLanguage || 'nl') : '';
      inspectorBodyEl.appendChild(balanceItemsButton(block.id, 'posts', [uiText('endCards.postsOpen'), step].filter(Boolean).join(': ')));
    });
  }

  /* The start page: its kind, illustration, intro video, highlights and completion page. */
  function buildStartPagePanel(lang) {
    var sp = state.exp.startPage;
    // A presentation's start page is its waiting screen.
    var lobby = showsWaitingScreen();
    var spHead = document.createElement('div');
    spHead.className = 'el-insp-section-title';
    spHead.textContent = lobby ? uiText('preview.lobby') : uiText('Start Page Properties');
    inspectorBodyEl.appendChild(spHead);

    var hint = document.createElement('p');
    hint.className = 'xped-caption el-edit-help';
    hint.textContent = lobby ? uiText('preview.lobbyHint') : uiText('Edit headlines, intro, highlights, and CTA directly on the Start Page canvas.');
    inspectorBodyEl.appendChild(hint);

    if (academyUi) {
      inspectorBodyEl.appendChild(fieldSelect(uiText('kind.label'), state.exp.deliveryMode || 'elearning', [
        ['elearning', uiText('kind.elearning')], ['presentation', uiText('kind.presentation')], ['hybrid', uiText('kind.hybrid')],
      ], function (v) { mutate(function () { state.exp.deliveryMode = v; }, { label: uiText('kind.label') }); }));
    }
    // A presentation shows this page's title, subtitle and picture on the beamer's waiting screen; the rest of it,
    // and the closing page, belong to people who follow the course on their own.
    var alone = courseHas('zelf');
    // A course for both whose waiting screen is on the canvas has the panel of a presentation's.
    if (academyUi && courseHas('live') && alone && !lobby) {
      var liveNote = document.createElement('p');
      liveNote.className = 'xped-caption el-live-start-note';
      liveNote.textContent = uiText('preview.liveStartPage') + ' ' + uiText('preview.ownStartPage');
      inspectorBodyEl.appendChild(liveNote);
      // The waiting screen itself is one click away, in the preview during the presentation.
      var showLobby = addButton(uiText('preview.showLobby'), false, function () {
        state.previewSituation = 'live';
        state.previewViewports.live = 'beamer';
        state.previewFrom = 'start';
        rememberPreviewChoice();
        setMode('preview');
      });
      showLobby.classList.add('el-live-start-link');
      // It only shows something, so it stays while reading.
      showLobby.dataset.reading = '';
    }
    inspectorBodyEl.appendChild(buildVisualPicker(sp.heroMedia, 'startPage', function (ref) {
      mutate(function () { sp.heroMedia = ref; }, { label: uiText('update start page illustration') });
    }, false));
    if (alone && !lobby) buildOwnStartSettings(sp, lang);
    // The end cards have their own place in the outline; the waiting screen's panel keeps to the waiting screen.
    if (!academyUi) inspectorBodyEl.appendChild(buildBuilderFeedbackCard());
    else if (!lobby) addButton(uiText('endCards.open'), false, openEndCards);
  }

  /* What only the start and closing pages of a course followed on its own show: the intro video, highlights and
     the texts of the closing page. */
  function buildOwnStartSettings(sp, lang) {
    inspectorBodyEl.appendChild(fieldText(uiText('Optional Intro YouTube/Vimeo URL'), sp.heroVideoUrl, function (v) {
      mutate(function () {
        sp.heroVideoUrl = v;
        var parsed = Model.parseVideoUrl(v);
        sp.heroVideoEmbedUrl = parsed.embedUrl || '';
      }, { recordUndo: false });
    }, false, '', Model.LIMITS.startPage.heroVideoUrl));

    var addHl = document.createElement('button');
    addHl.type = 'button';
    addHl.className = 'el-btn el-btn-sm';
    addHl.appendChild(Icons.icon('plus', 14));
    addHl.appendChild(document.createTextNode(uiText('Add Start Page Highlight')));
    addHl.addEventListener('click', function () {
      mutate(function () { sp.highlights.push({ id: Model.uid('hl'), text: Model.loc('Nieuw voordeel', 'New highlight', '') }); }, { label: uiText('add highlight') });
    });
    inspectorBodyEl.appendChild(addHl);
    var completion = document.createElement('details');
    completion.className = 'el-completion-settings';
    var legend = document.createElement('summary');
    legend.textContent = uiText('Completion page');
    completion.appendChild(legend);
    [['summaryTitle', uiText('Summary title')], ['summaryIntro', uiText('Introduction')], ['summaryPlanHeading', uiText('Mini-plan heading')],
      ['summaryClosing', uiText('Closing text')]].forEach(function (item) {
      completion.appendChild(fieldText(item[1] + ' (' + lang.toUpperCase() + ')', sp[item[0]]?.[lang], function (v) {
        mutate(function () { sp[item[0]] = Model.setLocalized(sp[item[0]], lang, v); }, { recordUndo: false });
      }, false, '', Model.textLimit('startPage', item[0]), sp[item[0]]));
    });
    inspectorBodyEl.appendChild(completion);
  }

  /* The station and step tab: the settings of the station, then those of this step. */
  function buildStationPanel(mod, step, lang, defLang) {
    buildStationSettings(mod, lang);
    buildStepSettings(mod, step);
    // The presenter shows every slide in order; jumps after an answer exist for people on their own.
    if (courseHas('zelf')) buildJumpRules(mod, step, lang, defLang);
    // Moving and deleting wait for the editing turn; reading only, they are left out.
    if (!canChange()) return;
    buildMoveStep(mod, step, lang, defLang);
    buildStepDangerRow(mod, step);
  }

  /* A colour choice that opens the menu of domain colours. */
  function buildColorRow(labelText, currentDomain, effectiveDomain, allowInherit, onPick) {
    var row = document.createElement('div');
    row.className = 'el-insp-color-row';
    var lbl = document.createElement('span');
    lbl.className = 'el-insp-color-label';
    lbl.textContent = labelText;
    lbl.id = Model.uid('colour-label');
    var trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'el-color-pill-trigger';
    trigger.dataset.colorFor = 'setting:' + labelText;
    trigger.setAttribute('aria-haspopup', 'menu');
    trigger.setAttribute('aria-expanded', 'false');
    var dot = document.createElement('span');
    dot.className = 'xped-domain-dot domain-' + effectiveDomain;
    var txt = document.createElement('span');
    txt.textContent = domainName(currentDomain);
    txt.id = Model.uid('colour-value');
    trigger.setAttribute('aria-labelledby', lbl.id + ' ' + txt.id);
    trigger.append(dot, txt, Icons.icon('chevronDown', 13));
    trigger.addEventListener('click', function (ev) {
      ev.stopPropagation();
      openDomainColorMenu(trigger, currentDomain, allowInherit, onPick);
    });
    row.append(lbl, trigger);
    return row;
  }

  /* The station: its name, colour, minutes, visibility and milestone note. */
  function buildStationSettings(mod, lang) {
    var mh = document.createElement('div');
    mh.className = 'el-insp-section-title';
    mh.textContent = uiText('Station Settings');
    inspectorBodyEl.appendChild(mh);

    var title = academyUi ? uiText('builder.stationNameField', { language: lang.toUpperCase() }) : uiText('Station Name (') + lang.toUpperCase() + ')';
    inspectorBodyEl.appendChild(fieldText(title, mod.title[lang], function (v) {
      mutate(function () { mod.title = Model.setLocalized(mod.title, lang, v); }, { recordUndo: false });
    }, false, 'stationName', Model.LIMITS.module.title, mod.title));

    inspectorBodyEl.appendChild(buildColorRow(
      uiText('Biopsychosocial Color Theme'),
      mod.domain || 'general',
      mod.domain || 'general',
      false,
      function (v) { mutate(function () { mod.domain = v; }, { label: uiText('change station theme') }); }
    ));

    // Minutes and the milestone note belong to people who follow the course on their own.
    var alone = courseHas('zelf');
    // UX-108: Validated numeric duration input labeled as author estimate
    var minWrap = document.createElement('div');
    minWrap.className = 'el-field';
    var minLab = document.createElement('label');
    minLab.textContent = uiText('Estimated Minutes (author estimate, 1–120)');
    var minInp = document.createElement('input');
    minInp.type = 'text';
    minInp.inputMode = 'numeric';
    minInp.pattern = '[0-9]+';
    minInp.value = String(mod.estimatedMinutes || 5);
    minLab.htmlFor = minInp.id = Model.uid('mins');
    var minErr = document.createElement('p');
    minErr.className = 'el-insp-error';
    minErr.hidden = true;
    minErr.id = minInp.id + '-error';
    minInp.setAttribute('aria-describedby', minErr.id);
    minInp.addEventListener('input', function () {
      var n = Number(minInp.value);
      if (!/^\d+$/.test(minInp.value) || !Number.isInteger(n) || n < 1 || n > 120) {
        minInp.setAttribute('aria-invalid', 'true');
        minErr.textContent = uiText('Enter a whole number between 1 and 120 minutes.');
        minErr.hidden = false;
      } else {
        minErr.hidden = true;
        minInp.removeAttribute('aria-invalid');
        mutate(function () { mod.estimatedMinutes = n; }, { recordUndo: false });
      }
    });
    minWrap.append(minLab, minInp);
    if (alone) inspectorBodyEl.append(minWrap, minErr);

    inspectorBodyEl.appendChild(fieldCheck(uiText('Visible in Public Test Link'), mod.visibleToLearners !== false, function (v) {
      mutate(function () { mod.visibleToLearners = v; }, { label: uiText('toggle station visibility') });
    }));
    if (!alone) return;
    inspectorBodyEl.appendChild(fieldText(uiText('Milestone Celebration Note'), mod.milestoneMessage[lang], function (v) {
      mutate(function () { mod.milestoneMessage = Model.setLocalized(mod.milestoneMessage, lang, v); }, { recordUndo: false });
    }, true, '', Model.LIMITS.module.milestoneMessage, mod.milestoneMessage));
  }

  /* This step: its colour, status and, for presentations, its beamer settings. */
  function buildStepSettings(mod, step) {
    var sh = document.createElement('div');
    sh.className = 'el-insp-section-title';
    sh.textContent = academyUi ? uiText('builder.thisStep') : uiText('Step Readiness & Flow');
    inspectorBodyEl.appendChild(sh);

    inspectorBodyEl.appendChild(buildColorRow(
      uiText('Step Color Theme'),
      step.domain || 'inherit',
      Model.effectiveStepDomain(mod, step),
      true,
      function (v) {
        mutate(function () {
          if (v === 'inherit') delete step.domain;
          else step.domain = v;
        }, { label: uiText('change step theme') });
      }
    ));

    inspectorBodyEl.appendChild(stepStatusField(step));

    if (beamerSlides && courseHas('live')) {
      var beamerTitle = document.createElement('div');
      beamerTitle.className = 'el-insp-section-title';
      beamerTitle.textContent = uiText('builder.beamerSettings');
      inspectorBodyEl.append(beamerTitle, buildBeamerSettings(step));
    }
  }

  /* Jumps to another step of the station after an answer on this step. */
  function missingJumpOption(step, rule) {
    var question = (step.blocks || []).find(block => block.id === rule.blockId);
    return question?.type === 'mcq' && !(question.data.options || []).some(option => option.id === rule.value);
  }

  function buildJumpRules(mod, step, lang, defLang) {
    function threshold(block) {
      return academyUi ? String(Math.round(((block.data.min ?? 0) + (block.data.max ?? 10)) / 2)) : '5';
    }
    // UX-073, UX-074, UX-075: Complete Visual Branching Rule Builder
    var qBlocks = (step.blocks || []).filter(function (b) { return b.type === 'mcq' || b.type === 'myth_fact' || b.type === 'scale'; });
    var rules = step.branching || [];
    (rules.length ? rules : [null]).forEach(function (curRule, ruleIndex) {
      var missingOption = academyUi && curRule && missingJumpOption(step, curRule);
      if (curRule && (missingOption || !mod.steps.some(function (s) { return s.id === curRule.targetStepId; }) || !qBlocks.some(function (b) { return b.id === curRule.blockId; }))) {
        var brokenWarn = document.createElement('div');
        brokenWarn.className = 'el-insp-warn';
        if (missingOption) {
          brokenWarn.classList.add('el-jump-warning');
          var message = document.createElement('span');
          message.id = 'el-jump-warning-' + ruleIndex;
          message.textContent = uiText('builder.jumpOptionRemoved');
          brokenWarn.appendChild(message);
        } else {
          brokenWarn.textContent = uiText('This jump has a missing question or destination. Choose a replacement or clear the rule.');
        }
        var clrBtn = document.createElement('button');
        clrBtn.type = 'button';
        clrBtn.className = 'el-btn el-btn-sm';
        clrBtn.textContent = uiText('Clear broken rule');
        clrBtn.addEventListener('click', function () {
          mutate(function () { step.branching.splice(ruleIndex, 1); }, { label: uiText('clear broken jump rule') });
        });
        brokenWarn.appendChild(document.createElement('br'));
        brokenWarn.appendChild(clrBtn);
        inspectorBodyEl.appendChild(brokenWarn);
      }

      if (qBlocks.length && mod.steps.length > 1) {
        var brCard = document.createElement('div');
        brCard.className = 'el-insp-card';
        var brHead = document.createElement('div');
        brHead.className = 'el-insp-card-head';
        brHead.textContent = rules.length > 1 ? uiText('Conditional jump ') + (ruleIndex + 1) : uiText('Conditional jump');
        brCard.appendChild(brHead);

        var targetOpts = [['', uiText('Continue to next step (no jump)')]].concat(
          mod.steps.filter(function (s) { return s.id !== step.id; }).map(function (s, i) {
            return [s.id, uiText('Jump to: ') + (Model.getLocalized(s.title, lang, defLang) || (uiText('Step ') + (i + 1)))];
          })
        );
        brCard.appendChild(fieldSelect(uiText('When answered…'), curRule ? curRule.targetStepId : '', targetOpts, function (tid) {
          mutate(function () {
            if (!tid) { if (curRule) step.branching.splice(ruleIndex, 1); return; }
            if (curRule) { curRule.targetStepId = tid; return; }
            var firstQ = qBlocks[0];
            var defVal = firstQ.type === 'myth_fact' ? 'myth' : (firstQ.type === 'mcq' ? ((firstQ.data.options && firstQ.data.options[0] && firstQ.data.options[0].id) || '') : threshold(firstQ));
            step.branching = [{ blockId: firstQ.id, operator: firstQ.type === 'scale' ? 'lte' : 'equals', value: defVal, targetStepId: tid }];
          }, { label: uiText('update jump rule') });
        }));

        if (curRule) {
          var srcBlock = qBlocks.find(function (b) { return b.id === curRule.blockId; }) || qBlocks[0];
          if (qBlocks.length > 1 || !qBlocks.some(function (b) { return b.id === curRule.blockId; })) {
            var qOpts = qBlocks.map(function (qb, qi) {
              var qTxt = Model.getLocalized(qb.data.question || qb.data.statement, lang, defLang) || (Model.getBlockMeta(qb.type).label + ' #' + (qi + 1));
              return [qb.id, qTxt];
            });
            brCard.appendChild(fieldSelect(uiText('Source question'), curRule.blockId, qOpts, function (bid) {
              var pickedB = qBlocks.find(function (b) { return b.id === bid; }) || qBlocks[0];
              mutate(function () {
                curRule.blockId = pickedB.id;
                curRule.operator = pickedB.type === 'scale' ? 'lte' : 'equals';
                curRule.value = pickedB.type === 'myth_fact' ? 'myth' : (pickedB.type === 'mcq' ? ((pickedB.data.options && pickedB.data.options[0] && pickedB.data.options[0].id) || '') : threshold(pickedB));
              }, { label: uiText('change jump source') });
            }));
          }

          if (srcBlock.type === 'myth_fact') {
            brCard.appendChild(fieldSelect(uiText('If learner chooses'), curRule.value || 'myth', statementOptions(srcBlock.data, lang, defLang), function (val) {
              mutate(function () { curRule.operator = 'equals'; curRule.value = val; }, { label: uiText('update jump answer') });
            }, { anchored: true }));
          } else if (srcBlock.type === 'mcq') {
            var optChoices = (srcBlock.data.options || []).map(function (o, oi) {
              return [o.id, Model.getLocalized(o.label, lang, defLang) || (uiText('Option ') + (oi + 1))];
            });
            if (missingOption) optChoices.unshift(['', uiText('builder.jumpOptionChoose')]);
            var selected = missingOption ? '' : curRule.value || (optChoices[0] && optChoices[0][0]) || '';
            var condition = fieldSelect(uiText('If learner chooses option'), selected, optChoices, function (val) {
              if (missingOption && !val) return;
              mutate(function () { curRule.operator = 'equals'; curRule.value = val; }, { label: uiText('update jump option') });
            });
            if (missingOption) {
              var control = condition.querySelector('button, select');
              control.setAttribute('aria-invalid', 'true');
              control.setAttribute('aria-describedby', message.id);
            }
            brCard.appendChild(condition);
          } else if (srcBlock.type === 'scale') {
            brCard.appendChild(fieldSelect(uiText('Condition'), curRule.operator || 'lte', [
              ['lte', uiText('Score is at most (≤)')],
              ['gte', uiText('Score is at least (≥)')],
              ['equals', uiText('Score equals (=)')],
            ], function (op) {
              mutate(function () { curRule.operator = op; }, { label: uiText('update jump operator') });
            }));
            brCard.appendChild(fieldText(uiText('Threshold (') + Model.scaleRange(srcBlock.data) + ')', curRule.value || threshold(srcBlock), function (v) {
              mutate(function () { curRule.value = v; }, { recordUndo: false });
            }, false, '', Model.LIMITS.step.branchValue));
          }
        }
        inspectorBodyEl.appendChild(brCard);
      }

    });
  }

  /* Moving this step to another station. */
  function buildMoveStep(mod, step, lang, defLang) {
    var otherStations = state.exp.modules.filter(function (other) { return other.id !== mod.id; });
    if (otherStations.length) {
      var moveLabel = document.createElement('div');
      moveLabel.className = 'el-insp-section-title';
      moveLabel.textContent = uiText('Move step');
      inspectorBodyEl.appendChild(moveLabel);
      if (mod.steps.length > 1) {
        var destinations = otherStations.map(function (other) {
          return [other.id, Model.getLocalized(other.title, lang, defLang) || uiText('Untitled station')];
        });
        inspectorBodyEl.appendChild(fieldSelect(uiText('Move to station'), '', [['', uiText('Choose a station…')]].concat(destinations), function (id) {
          var destination = otherStations.find(function (other) { return other.id === id; });
          if (!destination) return;
          mutate(function () {
            mod.steps.splice(mod.steps.indexOf(step), 1);
            destination.steps.push(step);
            state.selectedTarget = { type: 'step', moduleId: destination.id, stepId: step.id };
          }, { label: uiText('move step to station') });
          announceOutline(uiText('Moved step to ') + Model.getLocalized(destination.title, lang, defLang));
        }));
      } else {
        var reason = document.createElement('p');
        reason.className = 'xped-caption';
        reason.textContent = uiText('Add another step to this station before moving its only step elsewhere.');
        inspectorBodyEl.appendChild(reason);
      }
    }
  }

  /* Deleting this step or its station, each with an undo, and why a button is off. */
  function buildStepDangerRow(mod, step) {
    // UX-019: Explain & disable Delete Step when station has only 1 step + offer quick Add step
    var dangerRow = document.createElement('div');
    dangerRow.className = 'el-btn-row el-danger-row';
    var delStep = document.createElement('button');
    delStep.type = 'button';
    delStep.className = 'el-btn el-btn-danger el-btn-sm';
    delStep.textContent = uiText('Delete Step');
    var soleStep = (mod.steps || []).length <= 1;
    delStep.disabled = soleStep;
    delStep.addEventListener('click', function () { deleteStep(mod.id, step.id); });

    var delMod = document.createElement('button');
    delMod.type = 'button';
    delMod.className = 'el-btn el-btn-danger el-btn-sm';
    delMod.textContent = uiText('Delete Station');
    // A course keeps at least one station.
    var soleStation = academyUi && state.exp.modules.length <= 1;
    delMod.disabled = soleStation;
    delMod.addEventListener('click', function () { deleteStation(mod.id); });
    dangerRow.appendChild(delStep);
    dangerRow.appendChild(delMod);
    inspectorBodyEl.appendChild(dangerRow);
    if (!academyUi) inspectorBodyEl.appendChild(buildBuilderFeedbackCard());

    if (soleStation) {
      var stationNote = document.createElement('div');
      stationNote.className = 'ac-notice';
      stationNote.dataset.tone = 'info';
      stationNote.id = Model.uid('sole-station');
      var stationText = document.createElement('p');
      stationText.className = 'ac-notice-text';
      stationText.textContent = uiText('builder.soleStation');
      stationNote.appendChild(stationText);
      delMod.setAttribute('aria-describedby', stationNote.id);
      inspectorBodyEl.appendChild(stationNote);
    }
    if (soleStep) {
      var soleNote = document.createElement('div');
      soleNote.className = 'el-insp-warn';
      soleNote.textContent = uiText('Every station keeps at least one step. Add another step before deleting this one, or delete the whole station. ');
      var quickAdd = document.createElement('button');
      quickAdd.type = 'button';
      quickAdd.className = 'el-btn el-btn-sm';
      quickAdd.textContent = uiText('+ Add step');
      quickAdd.addEventListener('click', function () { addStepTo(mod); });
      soleNote.appendChild(quickAdd);
      inspectorBodyEl.appendChild(soleNote);
    }
  }

  /* ---- Deleting and duplicating steps and stations ----
     The inspector, the bar above the canvas and the menu of the outline use the same actions. */
  // The server keeps at most this many (MAX_MODULES and MAX_STEPS_PER_MODULE in model.py).
  var MAX_STATIONS = 30;
  var MAX_STEPS_PER_STATION = 40;

  function moduleById(id) {
    return (state.exp?.modules || []).find(function (mod) { return mod.id === id; }) || null;
  }

  // Where a step stands in the course as it is now.
  function stepPlace(id) {
    var found = null;
    (state.exp?.modules || []).some(function (mod) {
      var index = (mod.steps || []).findIndex(function (step) { return step.id === id; });
      if (index >= 0) found = { mod: mod, index: index };
      return index >= 0;
    });
    return found;
  }

  function soleStepText() {
    return uiText('Every station keeps at least one step. Add another step before deleting this one, or delete the whole station. ').trim();
  }

  /* Check-ups: a picture question that repeats an earlier one (data.checkupOf). The editor drops the link of a
     check-up whose question no longer comes before it (Model.syncCheckups), so an undo puts the links back. */
  function checkupLinks() {
    var links = {};
    (state.exp.modules || []).forEach(function (mod) {
      (mod.steps || []).forEach(function (step) {
        (step.blocks || []).forEach(function (block) {
          if (block.type === 'image_choice' && block.data && block.data.checkupOf) links[block.id] = block.data.checkupOf;
        });
      });
    });
    return links;
  }
  // Inside a change: links whose check-up and question both exist come back; syncCheckups then checks their order.
  function restoreCheckupLinks(links) {
    if (!academyUi) return;
    Object.keys(links).forEach(function (id) {
      var block = findLiveBlock(id);
      if (block && block.data && !block.data.checkupOf && findLiveBlock(links[id])) block.data.checkupOf = links[id];
    });
  }
  // The check-ups that would lose their question with the steps in this order, as Model.syncCheckups decides.
  function lostCheckups(steps) {
    var earlier = {};
    var lost = [];
    steps.forEach(function (step) {
      (step.blocks || []).forEach(function (block) {
        if (block.type !== 'image_choice' || !block.data) return;
        if (block.data.checkupOf && earlier[block.data.checkupOf]) return;
        if (block.data.checkupOf) lost.push(step);
        earlier[block.id] = true;
      });
    });
    return lost;
  }

  // Whether a copy is still exactly as it was made, whatever the order of its keys.
  function sameContent(a, b) {
    function stable(value) {
      if (Array.isArray(value)) return value.map(stable);
      if (!value || typeof value !== 'object') return value;
      return Object.keys(value).sort().reduce(function (out, key) { out[key] = stable(value[key]); return out; }, {});
    }
    return JSON.stringify(stable(a)) === JSON.stringify(stable(b));
  }

  // `focusAfter` gives the keyboard a place once the step is gone; by default the step now chosen in the outline.
  async function deleteStep(modId, stepId, focusAfter) {
    var mod = moduleById(modId);
    var step = mod && (mod.steps || []).find(function (s) { return s.id === stepId; });
    if (!step || mod.steps.length <= 1 || !await answersMayGo(step.blocks || [], 'step')) return;
    // The course as it is now: a colleague's save may have arrived during the question.
    var liveMod = moduleById(modId);
    var liveStep = liveMod && liveMod.steps.find(function (s) { return s.id === stepId; });
    if (!liveStep || liveMod.steps.length <= 1) return;
    var lang = state.editLang;
    var defLang = state.exp.defaultLanguage || 'nl';
    var removedIdx = liveMod.steps.indexOf(liveStep);
    var removedStep = clone(liveStep);
    var targetModId = liveMod.id;
    var links = checkupLinks();
    // Deleting another step than the chosen one keeps the choice.
    var wasChosen = state.selectedTarget.type === 'step' && state.selectedTarget.stepId === liveStep.id;
    if (!mutate(function () {
      liveMod.steps = liveMod.steps.filter(function (s) { return s.id !== liveStep.id; });
      // Keep incoming rules repairable. A scoped undo immediately restores their destination.
      if (wasChosen) state.selectedTarget = { type: 'step', moduleId: liveMod.id, stepId: liveMod.steps[Math.min(removedIdx, liveMod.steps.length - 1)].id };
    }, { label: uiText('delete step') })) return;
    if (focusAfter) focusAfter();
    else if (wasChosen) focusOutlineSelection();
    else {
      // The keyboard continues at the step that took its place in the outline.
      var neighbour = liveMod.steps[Math.min(removedIdx, liveMod.steps.length - 1)];
      outlineModulesEl.querySelector('.el-step-row[data-step-id="' + CSS.escape(neighbour.id) + '"]')?.focus();
    }
    var affected = liveMod.steps.filter(function (other) {
      return (other.branching || []).some(function (rule) { return rule.targetStepId === liveStep.id; });
    }).map(function (other) { return Model.getLocalized(other.title, lang, defLang) || uiText('Untitled step'); });
    showToast(affected.length ? uiText('Step deleted. Review the jump from {steps}.', { steps: affected.join(', ') }) : uiText('Step deleted.'), function () {
      var m = (state.exp.modules || []).find(function (x) { return x.id === targetModId; });
      if (!m || m.steps.some(function (s) { return s.id === removedStep.id; })) return;
      mutate(function () {
        m.steps.splice(Math.min(removedIdx, m.steps.length), 0, removedStep);
        restoreCheckupLinks(links);
        if (wasChosen) state.selectedTarget = { type: 'step', moduleId: targetModId, stepId: removedStep.id };
      }, { label: uiText('restore step') });
    });
  }

  // In the Academy the author first chooses: move the steps to another station, or delete them too.
  async function deleteStation(modId) {
    var mod = moduleById(modId);
    if (!mod || (academyUi && state.exp.modules.length <= 1)) return;
    var choice = academyUi ? await askStationRemoval(mod) : { mode: 'delete' };
    if (!choice) return;
    var liveMod = moduleById(modId);
    if (!liveMod || (academyUi && state.exp.modules.length <= 1)) return;
    if (choice.mode === 'move') {
      moveStepsAndDeleteStation(liveMod, choice.targetId);
      return;
    }
    if (academyUi && !await checkDrawings(liveMod.steps.flatMap(function (step) { return step.blocks || []; }))) return;
    var removedModIdx = state.exp.modules.indexOf(liveMod);
    var removedMod = clone(liveMod);
    var links = checkupLinks();
    if (!mutate(function () {
      state.exp.modules = state.exp.modules.filter(function (m) { return m.id !== liveMod.id; });
      state.selectedTarget = { type: 'startPage' };
    }, { label: uiText('delete station') })) return;
    document.getElementById('el-nav-start-page').focus();
    showToast(uiText('Station deleted.'), function () {
      if (state.exp.modules.some(function (m) { return m.id === removedMod.id; })) return;
      mutate(function () {
        state.exp.modules.splice(Math.min(removedModIdx, state.exp.modules.length), 0, removedMod);
        restoreCheckupLinks(links);
        state.selectedTarget = { type: 'step', moduleId: removedMod.id, stepId: removedMod.steps[0].id };
      }, { label: uiText('restore station') });
    });
  }

  /* What happens to the steps of a station that goes: they move to the end of another station (the last one,
     unless the author picks another), or they go too. Steps without blocks go by default.
     Resolves { mode: 'move', targetId } or { mode: 'delete' }, or null when the author cancels. */
  async function askStationRemoval(mod) {
    var steps = mod.steps || [];
    var count = steps.length;
    var answers = await answeredCount(steps.flatMap(function (step) { return step.blocks || []; }));
    if (answers === null) return null;
    var targets = state.exp.modules.map(function (other, index) { return { id: other.id, title: outlineModuleTitle(other, index), room: (other.steps || []).length + count <= MAX_STEPS_PER_STATION, self: other === mod }; })
      .filter(function (other) { return !other.self && other.room; });
    var box = document.createElement('div');
    box.className = 'ac-station-removal';
    var group = document.createElement('fieldset');
    group.className = 'ac-removal-choices';
    var legend = document.createElement('legend');
    legend.textContent = uiText('builder.deleteStationSteps', { count: count });
    group.appendChild(legend);
    function option(value, label, help) {
      var card = document.createElement('div');
      card.className = 'ac-removal-option';
      var lab = document.createElement('label');
      var input = document.createElement('input');
      input.type = 'radio';
      input.name = 'ac-station-steps';
      input.value = value;
      var text = document.createElement('span');
      // The choice is named by its title and described by its note.
      var heading = document.createElement('strong');
      heading.id = 'ac-removal-' + value;
      heading.textContent = label;
      var note = document.createElement('small');
      note.id = 'ac-removal-' + value + '-note';
      note.textContent = help;
      input.setAttribute('aria-labelledby', heading.id);
      input.setAttribute('aria-describedby', note.id);
      text.append(heading, note);
      lab.append(input, text);
      card.appendChild(lab);
      group.appendChild(card);
      return { card: card, input: input };
    }
    var move = option('move', uiText('builder.moveSteps'), targets.length ? uiText('builder.moveStepsHelp', { count: count }) : uiText('builder.moveStepsNoRoom'));
    var select = null;
    if (targets.length) {
      var where = fieldSelect(uiText('builder.moveStepsTo'), targets[targets.length - 1].id, targets.map(function (other) { return [other.id, other.title]; }), function () {
        move.input.checked = true;
        sync();
      }, { anchored: true });
      where.classList.add('ac-removal-target');
      select = where.querySelector('select');
      move.card.appendChild(where);
    } else move.input.disabled = true;
    var remove = option('delete', uiText('builder.deleteSteps'), uiText('builder.deleteStation'));
    var hasContent = steps.some(function (step) { return (step.blocks || []).length; });
    (select && hasContent ? move : remove).input.checked = true;
    box.appendChild(group);
    // Moving keeps every answer; deleting the steps takes them out of the results.
    var warning = null;
    if (answers) {
      warning = document.createElement('div');
      warning.className = 'ac-notice';
      warning.dataset.tone = 'warning';
      warning.setAttribute('role', 'status');
      var warningText = document.createElement('p');
      warningText.className = 'ac-notice-text';
      warningText.textContent = uiText('builder.deleteStationAnswered', { count: answers });
      warning.appendChild(warningText);
      box.appendChild(warning);
    }
    // Moving the steps to the end of a station can put a check-up before its question, which ends the link.
    var cut = document.createElement('div');
    cut.className = 'ac-notice ac-removal-checkups';
    cut.dataset.tone = 'warning';
    cut.setAttribute('role', 'status');
    var cutText = document.createElement('p');
    cutText.className = 'ac-notice-text';
    cut.appendChild(cutText);
    box.appendChild(cut);
    function cutCheckups(targetId) {
      var order = [];
      state.exp.modules.forEach(function (other) {
        if (other === mod) return;
        order = order.concat(other.steps || []);
        if (other.id === targetId) order = order.concat(steps);
      });
      var lost = lostCheckups(order);
      var names = [];
      lost.forEach(function (step) {
        var title = outlineStepTitle(step);
        if (!names.includes(title)) names.push(title);
      });
      return { count: lost.length, names: names };
    }
    function sync() {
      if (warning) warning.hidden = !remove.input.checked;
      var lost = move.input.checked && select ? cutCheckups(select.value) : { count: 0 };
      cut.hidden = !lost.count;
      if (lost.count) cutText.textContent = uiText('builder.moveCutsCheckups', { count: lost.count, steps: lost.names.join(', ') });
    }
    group.addEventListener('change', sync);
    sync();
    var name = outlineModuleTitle(mod, state.exp.modules.indexOf(mod));
    if (!await showConfirmDialog(uiText('builder.deleteStationTitle'), name, uiText('Delete Station'), box, true)) return null;
    return move.input.checked && select ? { mode: 'move', targetId: select.value } : { mode: 'delete' };
  }

  function moveStepsAndDeleteStation(station, targetId) {
    var target = moduleById(targetId);
    var moving = (station.steps || []).slice();
    if (!moving.length || target === station) return;
    // A colleague's save may have removed or filled the station while the question was open.
    if (!target) {
      showToast(uiText('builder.moveTargetGone'), 'error');
      return;
    }
    if (target.steps.length + moving.length > MAX_STEPS_PER_STATION) {
      showToast(uiText('builder.moveTargetFull', { station: outlineModuleTitle(target, state.exp.modules.indexOf(target)), max: MAX_STEPS_PER_STATION }), 'error');
      return;
    }
    var removedModIdx = state.exp.modules.indexOf(station);
    var removedMod = clone(station);
    var links = checkupLinks();
    if (!mutate(function () {
      target.steps = target.steps.concat(moving);
      state.exp.modules = state.exp.modules.filter(function (m) { return m !== station; });
      state.collapsedModules[target.id] = false;
      state.selectedTarget = { type: 'step', moduleId: target.id, stepId: moving[0].id };
      state.selectedBlockId = '';
    }, { label: uiText('delete station') })) return;
    focusOutlineSelection();
    var targetTitle = outlineModuleTitle(target, state.exp.modules.indexOf(target));
    showToast(uiText('builder.stationDeletedMoved', { count: moving.length, station: targetTitle }), function () {
      if (moduleById(removedMod.id)) return;
      // A step that is now the only one of another station stays there.
      var movable = removedMod.steps.some(function (saved) {
        var place = stepPlace(saved.id);
        return !place || place.mod.steps.length > 1;
      });
      if (!movable) return;
      mutate(function () {
        var restored = clone(removedMod);
        // Each step returns to its old place: as it is now, or as it was when it has been deleted since.
        restored.steps = removedMod.steps.map(function (saved) {
          var place = stepPlace(saved.id);
          if (!place) return clone(saved);
          if (place.mod.steps.length <= 1) return null;
          return place.mod.steps.splice(place.index, 1)[0];
        }).filter(Boolean);
        state.exp.modules.splice(Math.min(removedModIdx, state.exp.modules.length), 0, restored);
        restoreCheckupLinks(links);
        state.collapsedModules[restored.id] = false;
        state.selectedTarget = { type: 'step', moduleId: restored.id, stepId: restored.steps[0].id };
        state.selectedBlockId = '';
      }, { label: uiText('restore station') });
    });
  }

  // A copy is named after its original, in each language that has a name.
  var COPY_MARK = { nl: ' (kopie)', de: ' (Kopie)', en: ' (copy)' };
  function copyTitle(title, limit) {
    var named = typeof title === 'string' ? { nl: title } : Object.assign({}, title);
    var formats = {};
    Object.keys(COPY_MARK).forEach(function (lang) {
      var text = typeof named[lang] === 'string' ? named[lang].trim() : '';
      if (!text) return;
      var mark = COPY_MARK[lang];
      var skip = named[lang].length - named[lang].trimStart().length;
      var kept = Array.from(text).slice(0, Math.max(0, limit - mark.length)).join('').trimEnd();
      var spans = named._format?.[lang]?.map(function (span) {
        return { start: Math.max(0, span.start - skip), end: Math.min(kept.length, span.end - skip), style: span.style };
      }).filter(function (span) { return span.start < span.end; });
      if (spans?.length) formats[lang] = spans;
      named[lang] = kept + mark;
    });
    if (Object.keys(formats).length) named._format = formats;
    else delete named._format;
    return named;
  }

  /* Copies of steps with their own ids for every step and block, as the server requires. Jumps and check-ups
     that point inside the copies follow them; answers stay with the original blocks. */
  function copySteps(steps) {
    var stepIds = {};
    var blockIds = {};
    var copies = clone(steps);
    copies.forEach(function (step) {
      stepIds[step.id] = Model.uid('stp');
      step.id = stepIds[step.id];
      (step.blocks || []).forEach(function (block) {
        blockIds[block.id] = Model.uid('blk');
        block.id = blockIds[block.id];
      });
    });
    copies.forEach(function (step) {
      (step.branching || []).forEach(function (rule) {
        if (blockIds[rule.blockId]) rule.blockId = blockIds[rule.blockId];
        if (stepIds[rule.targetStepId]) rule.targetStepId = stepIds[rule.targetStepId];
      });
      (step.blocks || []).forEach(function (block) {
        if (block.data && blockIds[block.data.checkupOf]) block.data.checkupOf = blockIds[block.data.checkupOf];
      });
    });
    return copies;
  }

  // The copy comes right after its original and is chosen.
  function duplicateStep(modId, stepId) {
    var mod = moduleById(modId);
    var index = mod ? mod.steps.findIndex(function (step) { return step.id === stepId; }) : -1;
    if (index < 0 || mod.steps.length >= MAX_STEPS_PER_STATION) return;
    var copy = copySteps([mod.steps[index]])[0];
    copy.title = copyTitle(copy.title, Model.LIMITS.step.title);
    if (!mutate(function () {
      mod.steps.splice(index + 1, 0, copy);
      state.selectedTarget = { type: 'step', moduleId: mod.id, stepId: copy.id };
      state.selectedBlockId = '';
    }, { label: uiText('builder.duplicateStepChange') })) return;
    var made = clone(copy);
    focusOutlineSelection();
    showToast(uiText('builder.stepDuplicated'), function () {
      var place = stepPlace(copy.id);
      if (!place || place.mod.steps.length <= 1) return;
      // Later work in the copy is not thrown away by this undo.
      if (!sameContent(place.mod.steps[place.index], made)) {
        showToast(uiText('builder.copyChanged'));
        return;
      }
      mutate(function () {
        place.mod.steps.splice(place.index, 1);
        var original = stepPlace(stepId);
        state.selectedTarget = original ? { type: 'step', moduleId: original.mod.id, stepId: stepId }
          : { type: 'step', moduleId: place.mod.id, stepId: place.mod.steps[0].id };
        state.selectedBlockId = '';
      }, { label: uiText('builder.removeCopyChange') });
    });
  }

  function duplicateStation(modId) {
    var index = state.exp.modules.findIndex(function (mod) { return mod.id === modId; });
    if (index < 0 || state.exp.modules.length >= MAX_STATIONS) return;
    var copy = clone(state.exp.modules[index]);
    copy.id = Model.uid('mod');
    copy.title = copyTitle(copy.title, Model.LIMITS.module.title);
    copy.steps = copySteps(copy.steps || []);
    if (!copy.steps.length) return;
    if (!mutate(function () {
      state.exp.modules.splice(index + 1, 0, copy);
      state.collapsedModules[copy.id] = false;
      state.selectedTarget = { type: 'step', moduleId: copy.id, stepId: copy.steps[0].id };
      state.selectedBlockId = '';
    }, { label: uiText('builder.duplicateStationChange') })) return;
    var made = clone(copy);
    outlineModulesEl.querySelector('[data-mod-id="' + CSS.escape(copy.id) + '"] .el-module-title-btn')?.focus();
    showToast(uiText('builder.stationDuplicated'), function () {
      if (!moduleById(copy.id) || state.exp.modules.length <= 1) return;
      // Later work in the copy, such as a step moved into it, is not thrown away by this undo.
      if (!sameContent(moduleById(copy.id), made)) {
        showToast(uiText('builder.copyChanged'));
        return;
      }
      mutate(function () {
        state.exp.modules = state.exp.modules.filter(function (mod) { return mod.id !== copy.id; });
        var original = moduleById(modId);
        state.selectedTarget = original && original.steps.length ? { type: 'step', moduleId: modId, stepId: original.steps[0].id } : { type: 'startPage' };
        state.selectedBlockId = '';
      }, { label: uiText('builder.removeCopyChange') });
    });
  }

  /* ---- The outline's own menu: right-click, the menu key or Shift+F10 on a step or a station ----
     It is another way to the same actions; the buttons stay. A long press opens it where the browser
     reports one as a context menu (Android). On iOS a long press starts dragging, so it is left to that. */
  var outlineMenu = null;
  function closeOutlineMenu(restoreFocus) {
    var open = outlineMenu;
    if (!open) return;
    outlineMenu = null;
    document.removeEventListener('pointerdown', open.outside, true);
    document.removeEventListener('scroll', open.dismiss, true);
    window.removeEventListener('resize', open.dismiss);
    window.removeEventListener('blur', open.dismiss);
    try { if (open.panel.matches(':popover-open')) open.panel.hidePopover(); } catch (_e) { /* Already closed. */ }
    ux.setLayoutStyles(open.panel, { left: '', top: '' });
    open.panel.remove();
    if (open.row) open.row.classList.remove('has-menu');
    if (open.origin.matches('.el-item-menu')) open.origin.setAttribute('aria-expanded', 'false');
    if (!restoreFocus) return;
    var origin = open.origin.isConnected ? open.origin : open.originSelector && outlineModulesEl.querySelector(open.originSelector);
    if (origin) origin.focus();
  }

  // The step or station an element of the outline belongs to.
  function outlineTarget(node) {
    var line = node.closest && node.closest('.el-step-line');
    var group = node.closest && node.closest('[data-mod-id]');
    if (!group || !outlineModulesEl.contains(group)) return null;
    if (line) {
      var stepId = line.dataset.lineStepId;
      return { kind: 'step', modId: group.dataset.modId, stepId: stepId, main: line.querySelector('.el-step-row'),
        selector: '.el-step-row[data-step-id="' + CSS.escape(stepId) + '"]' };
    }
    if (!node.closest('.el-module-head')) return null;
    return { kind: 'station', modId: group.dataset.modId, main: group.querySelector('.el-module-title-btn'),
      selector: '[data-mod-id="' + CSS.escape(group.dataset.modId) + '"] .el-module-title-btn' };
  }

  function outlineMenuItems(target) {
    var mod = moduleById(target.modId);
    if (!mod) return null;
    if (target.kind === 'step') {
      var step = mod.steps.find(function (s) { return s.id === target.stepId; });
      if (!step) return null;
      return { title: outlineStepTitle(step), items: [
        { label: uiText('builder.duplicateStep'), icon: 'copy', why: mod.steps.length >= MAX_STEPS_PER_STATION ? uiText('builder.stepLimit', { max: MAX_STEPS_PER_STATION }) : '',
          run: function () { duplicateStep(mod.id, step.id); } },
        { label: uiText('Delete Step'), icon: 'trash', danger: true, why: mod.steps.length <= 1 ? soleStepText() : '',
          run: function () { deleteStep(mod.id, step.id); } },
      ] };
    }
    return { title: outlineModuleTitle(mod, state.exp.modules.indexOf(mod)), items: [
      { label: uiText('builder.duplicateStation'), icon: 'copy', why: state.exp.modules.length >= MAX_STATIONS ? uiText('builder.stationLimit', { max: MAX_STATIONS }) : '',
        run: function () { duplicateStation(mod.id); } },
      { label: uiText('Delete Station'), icon: 'trash', danger: true, why: state.exp.modules.length <= 1 ? uiText('builder.soleStation') : '',
        run: function () { deleteStation(mod.id); } },
    ] };
  }

  // point: where the pointer was; without it the menu opens below the item.
  function openOutlineMenu(target, origin, point) {
    var content = outlineMenuItems(target);
    if (!content) return;
    openActionMenu(target, origin, point, content);
  }

  function openActionMenu(target, origin, point, content) {
    closeOutlineMenu(false);
    if (target.kind === 'item') origin.setAttribute('aria-expanded', 'true');
    var panel = document.createElement('div');
    panel.className = 'el-dd-menu ac-outline-menu';
    panel.id = 'ac-outline-menu';
    panel.setAttribute('role', 'menu');
    panel.setAttribute('aria-label', uiText('builder.outlineActions', { title: content.title }));
    content.items.forEach(function (item, index) {
      if (index && item.danger) {
        var line = document.createElement('div');
        line.className = 'el-dd-sep';
        line.setAttribute('role', 'separator');
        panel.appendChild(line);
      }
      var button = document.createElement('button');
      button.type = 'button';
      button.className = 'el-dd-item' + (item.danger ? ' is-danger' : '');
      button.setAttribute('role', 'menuitem');
      button.tabIndex = -1;
      button.appendChild(Icons.icon(item.icon, 15));
      var label = document.createElement('span');
      label.textContent = item.label;
      button.appendChild(label);
      if (item.why) {
        // A choice that cannot be made now stays in the menu and says why.
        button.setAttribute('aria-disabled', 'true');
        var why = document.createElement('span');
        why.className = 'el-dd-item-desc';
        why.id = 'ac-outline-menu-why-' + index;
        why.textContent = item.why;
        button.appendChild(why);
        button.setAttribute('aria-describedby', why.id);
      }
      button.addEventListener('click', function () {
        if (item.why) return;
        closeOutlineMenu(true);
        item.run();
      });
      panel.appendChild(button);
    });
    // A context menu reported from inside the menu (the menu key on an item) opens nothing else.
    panel.addEventListener('contextmenu', function (event) { event.preventDefault(); });
    panel.addEventListener('keydown', function (event) {
      var items = Array.from(panel.querySelectorAll('[role="menuitem"]'));
      var at = items.indexOf(document.activeElement);
      var next = null;
      if (event.key === 'ArrowDown') next = items[(at + 1) % items.length];
      else if (event.key === 'ArrowUp') next = items[(at - 1 + items.length) % items.length];
      else if (event.key === 'Home') next = items[0];
      else if (event.key === 'End') next = items[items.length - 1];
      else if (event.key === 'Escape' || event.key === 'Tab' || (event.key === 'F10' && event.shiftKey) || event.key === 'ContextMenu') {
        event.preventDefault();
        event.stopPropagation();
        closeOutlineMenu(true);
        return;
      }
      if (!next) return;
      event.preventDefault();
      next.focus();
    });
    var open = {
      panel: panel, origin: origin, originSelector: target.selector, key: target.kind + ':' + (target.stepId || target.modId), openedAt: Date.now(),
      outside: function (event) {
        if (target.kind === 'item' && origin.contains(event.target)) return;
        if (!panel.contains(event.target)) closeOutlineMenu(false);
      },
      // Scrolling closes the menu once it moves the step or station away from it.
      dismiss: function (event) {
        if (event && event.type === 'scroll' && open.row && Math.abs(open.row.getBoundingClientRect().top - open.rowTop) < 12) return;
        closeOutlineMenu(false);
      },
    };
    outlineMenu = open;
    document.body.appendChild(panel);
    if (typeof panel.showPopover === 'function') {
      panel.popover = 'manual';
      panel.showPopover();
    }
    // Within the window: beside the pointer, or below the item; above it when there is no room below.
    var row = (target.kind === 'step' ? origin.closest('.el-step-line') : origin.closest('.el-module-head')) || origin;
    // The step or station stays marked while its menu is open.
    row.classList.add('has-menu');
    open.row = row;
    var box = row.getBoundingClientRect();
    open.rowTop = box.top;
    var width = panel.offsetWidth;
    var height = panel.offsetHeight;
    var x = point ? point.x : box.left + 12;
    var y = point ? point.y : box.bottom + 4;
    if (y + height > window.innerHeight - 8) y = (point ? point.y : box.top - 4) - height;
    x = Math.max(8, Math.min(x, window.innerWidth - width - 8));
    y = Math.max(8, Math.min(y, window.innerHeight - height - 8));
    ux.setLayoutStyles(panel, { left: Math.round(x) + 'px', top: Math.round(y) + 'px' });
    document.addEventListener('pointerdown', open.outside, true);
    document.addEventListener('scroll', open.dismiss, true);
    window.addEventListener('resize', open.dismiss);
    window.addEventListener('blur', open.dismiss);
    panel.querySelector('[role="menuitem"]').focus();
  }

  if (academyUi) {
    outlineModulesEl.addEventListener('contextmenu', function (event) {
      var target = canChange() && !state.dragPayload ? outlineTarget(event.target) : null;
      if (!target || !target.main) return;
      event.preventDefault();
      // The keyboard opened this menu a moment ago; some systems report the same key as a context menu too.
      if (outlineMenu && Date.now() - outlineMenu.openedAt < 500 && outlineMenu.key === target.kind + ':' + (target.stepId || target.modId)) return;
      var fromPointer = event.clientX || event.clientY;
      var origin = fromPointer ? target.main : (outlineModulesEl.contains(document.activeElement) ? document.activeElement : target.main);
      openOutlineMenu(target, origin, fromPointer ? { x: event.clientX, y: event.clientY } : null);
    });
    outlineModulesEl.addEventListener('keydown', function (event) {
      if (event.key !== 'ContextMenu' && !(event.key === 'F10' && event.shiftKey)) return;
      var target = canChange() ? outlineTarget(event.target) : null;
      if (!target || !target.main) return;
      event.preventDefault();
      openOutlineMenu(target, event.target);
    });
  }

  /* ---- Split-Screen German Translation Studio with Live Slide Preview & Autosave ---- */
  function translationLocation(location) {
    var i18n = window.ElearningHost.i18n;
    if (!i18n) return location;
    var known = academyUi ? {
      Eyebrow: uiText('Eyebrow'), Button: uiText('Button'), Highlight: uiText('Highlight'),
      // The texts of the start page and the waiting screen that a course words itself (Model START_PAGE_TEXT_LOCATIONS).
      'Route heading': uiText('builder.routeHeading'), 'Route length': uiText('builder.routeLength'),
      'Highlights heading': uiText('builder.highlightsHeading'), 'Waiting Screen': uiText('preview.lobby'),
      'QR code heading': uiText('builder.qrHeading'), 'Anonymous notice': uiText('builder.anonymousNotice'),
      'Join line': uiText('builder.joinLine'), 'Video URL': uiText('builder.trVideoLink'),
    } : {};
    return location.split(' · ').map(function (part) {
      var number = part.match(/^(.*?) (#[0-9]+|[0-9]+)$/);
      if (number) return (known[number[1]] || i18n.t(number[1])) + ' ' + number[2];
      if (academyUi && part.startsWith('Feedback ')) return i18n.t('feedbackEditor.field.' + part.slice(9));
      return known[part] || i18n.t(part);
    }).join(' · ');
  }

  function renderTranslatePreviewInto(stageEl) {
    if (!state.exp || !stageEl) return;
    var scrollPos = translatePreviewPane ? translatePreviewPane.scrollTop : 0;
    var openDetailsIdx = [];
    stageEl.querySelectorAll('details').forEach(function (dEl, i) { if (dEl.open) openDetailsIdx.push(i); });

    var langTag = document.getElementById('el-tr-preview-lang-tag');
    if (langTag) langTag.textContent = state.trTarget.toUpperCase();
    stageEl.lang = state.trTarget;
    stageEl.setAttribute('data-xped-theme', (state.exp.theme && state.exp.theme.preset) || 'xped-warm-sand');

    var ctx = state.trActiveContext;
    var previewCourse = academyUi && state.trHasPrevious ? window.XpedTranslation.preview(state.exp) : state.exp;
    var fallback = academyUi && stageEl.parentElement.querySelector('.ac-tr-fallback');
    if (fallback) fallback.hidden = true;
    // Only the Lecture Processor's interactive badges need to find fields by data object.
    var byField = !academyUi && new Map(Model.extractTranslationRows(previewCourse, state.trSource, state.trTarget)
      .map(function (row) { return [row.locObj, row]; }));
    var badges = new WeakMap();
    // Text that is not translated yet shows in the language it has, and says so with lang for a screen reader.
    // The Academy shows it without a badge; the Lecture Processor adds a badge that leads to the field.
    function annotateField(node, localized) {
      var row = byField && byField.get(localized);
      var oldBadge = badges.get(node);
      if (oldBadge) { oldBadge.remove(); badges.delete(node); }
      node.removeAttribute('lang');
      if ((!academyUi && !row) || !localized || typeof localized !== 'object') return;
      if (String(localized[state.trTarget] || '').trim()) {
        if (academyUi) node.lang = state.trTarget;
        return;
      }
      var actualLang = [previewCourse.defaultLanguage || 'nl'].concat(Model.SUPPORTED_LANGS).find(function (lang) {
        return String(localized[lang] || '').trim();
      });
      if (!actualLang) return;
      node.lang = actualLang;
      if (academyUi) {
        if (fallback) {
          fallback.textContent = uiText('builder.previewFallback', {
            language: actualLang === 'en' ? uiText('builder.english') : translationLanguageName(actualLang),
          });
          fallback.hidden = false;
        }
        return;
      }
      var pill = document.createElement('button');
      pill.type = 'button';
      pill.className = 'el-tr-fallback-pill';
      pill.textContent = uiText('Translation incomplete');
      pill.title = actualLang.toUpperCase() + uiText(' fallback');
      // The name keeps the language actually shown; a title alone is not reliably announced.
      pill.setAttribute('aria-label', uiText('Translate ') + translationLocation(row.location) + ' (' + pill.title + ') · ' + uiText('Translation incomplete'));
      pill.addEventListener('click', function () {
        var sheet = document.getElementById('el-tr-preview-dialog');
        if (sheet.open) { state.trLastActiveKey = row.key; sheet.close(); }
        jumpToTranslationField(row.key);
      });
      badges.set(node, pill);
      queueMicrotask(function () {
        if (!stageEl.contains(node) || badges.get(node) !== pill) return;
        var anchor = node.closest('button, a, label, summary') || node;
        if (anchor.tagName === 'SUMMARY') anchor.parentElement.before(pill);
        else anchor.after(pill);
      });
    }

    if (academyUi && ctx.type === 'startPage' && (window.XpedTranslation.isCardField(state.trLastActiveKey)
      || state.trLastActiveKey.startsWith('startPage.feedback.'))) {
      window.XpedEndCards.translate(stageEl, previewCourse, state.trTarget, state.trLastActiveKey, uiText);
      if (translatePreviewPane && stageEl === translatePreviewStage) translatePreviewPane.scrollTop = 0;
      return;
    }
    if (ctx.type === 'startPage') {
      RouteMap.renderStartPage(stageEl, {
        exp: previewCourse,
        lang: state.trTarget,
        editable: false,
        onLocalizedField: annotateField, assetUrl: assetUrl, setMediaSource: setMediaSource,
      });
      if (translatePreviewPane) translatePreviewPane.scrollTop = scrollPos;
      return;
    }
    var mod = (previewCourse.modules || []).find(function (m) { return m.id === ctx.moduleId; });
    var step = mod && (mod.steps || []).find(function (s) { return s.id === ctx.stepId; });
    if (!mod || !step) {
      RouteMap.renderStartPage(stageEl, { exp: previewCourse, lang: state.trTarget, editable: false, onLocalizedField: annotateField, assetUrl: assetUrl, setMediaSource: setMediaSource });
      return;
    }
    stageEl.textContent = '';
    var card = document.createElement('div');
    card.className = 'xped-card domain-accent-' + (mod.domain || 'general');
    var h1 = document.createElement('h1');
    h1.className = 'xped-step-title';
    var stTitle = Model.getLocalized(step.title, state.trTarget, previewCourse.defaultLanguage);
    h1.textContent = stTitle;
    annotateField(h1, step.title);
    card.appendChild(h1);
    var stack = document.createElement('div');
    stack.className = 'xped-blocks-stack';
    (step.blocks || []).forEach(function (blk) {
      const activeQuestion = academyUi && ctx.blockId === blk.id && state.trLastActiveKey.split('.followUps.')[1];
      const activeStatement = blk.type === 'statement_flip' && ctx.blockId === blk.id && /\.items\.([^.]+)\.detail$/.exec(state.trLastActiveKey);
      stack.appendChild(Blocks.renderBlock(blk, {
        lang: state.trTarget,
        defaultLang: previewCourse.defaultLanguage,
        stepTitle: stTitle,
        interactive: false,
        answerPreview: answerPreview(),
        previewQuestion: activeQuestion && activeQuestion.split('.')[0],
        previewStatement: activeStatement && activeStatement[1],
        highlightBlockId: ctx.blockId || '',
        onLocalizedField: annotateField, assetUrl: assetUrl, setMediaSource: setMediaSource,
      }));
    });
    card.appendChild(stack);
    stageEl.appendChild(card);
    stageEl.querySelectorAll('details').forEach(function (dEl, i) {
      if (openDetailsIdx.indexOf(i) >= 0) dEl.open = true;
    });
    if (translatePreviewPane && stageEl === translatePreviewStage) {
      translatePreviewPane.scrollTop = scrollPos;
    }
  }

  function renderTranslatePreview() {
    if (!state.exp || !state.trShowPreview) return;
    renderTranslatePreviewInto(translatePreviewStage);
  }

  function scheduleTranslatePreview() {
    clearTimeout(state.trPreviewTimer);
    state.trPreviewTimer = setTimeout(function () {
      renderTranslatePreview();
    }, 180);
  }

  function jumpToTranslationField(fieldKey) {
    var rowEl = translateRowsEl.querySelector('.el-tr-row[data-field-key="' + CSS.escape(fieldKey) + '"]');
    if (academyUi && !rowEl && state.trTarget === state.exp.defaultLanguage && !allOriginals.checked) {
      allOriginals.checked = true;
      renderTranslateMode(fieldKey);
      rowEl = translateRowsEl.querySelector('.el-tr-row[data-field-key="' + CSS.escape(fieldKey) + '"]');
    }
    if (!rowEl && state.trFilter !== 'all') {
      state.trFilter = 'all';
      trFilterDD.setItems(translationFilters(), 'all');
      renderTranslateMode();
      rowEl = translateRowsEl.querySelector('.el-tr-row[data-field-key="' + CSS.escape(fieldKey) + '"]');
    }
    if (!rowEl) return;
    var parentDet = rowEl.closest('details');
    if (parentDet && !parentDet.open) {
      parentDet.open = true;
      if (parentDet.dataset.groupKey) state.trCollapsedGroups[parentDet.dataset.groupKey] = false;
    }
    var ta = rowEl.querySelector('textarea');
    if (ta) {
      ta.focus();
      ta.scrollIntoView({ behavior: ux.prefersReducedMotion() ? 'auto' : 'smooth', block: 'center' });
    }
  }

  // Autosave needs an action only when the author can retry or resolve a conflict.
  function showTranslationWarning(warning) {
    if (!academyUi) return;
    if (!warning && document.activeElement === translateSaveBtn) trTransfer.querySelector('summary').focus({ preventScroll: true });
    translateSaveBtn.hidden = !warning;
    if (warning) translateSaveBtn.removeAttribute('aria-disabled');
  }

  function scheduleTranslateAutosave() {
    if (state.trConflict) { renderTranslationConflict(); return; }
    if (academyUi && !hasPendingTranslations()) return;
    showTranslationWarning(false);
    if (academyUi) translateSaveBtn.removeAttribute('aria-disabled');
    translateAutosaveEl.hidden = false;
    translateAutosaveEl.textContent = uiText('Saving…');
    translateAutosaveEl.className = 'el-status-inline';
    clearTimeout(state.trSaveTimer);
    state.trSaveTimer = setTimeout(saveTranslationsNow, 900);
  }

  function hasPendingTranslations() {
    return Object.keys(state.trPendingTexts).length || Object.keys(state.trPendingMedia).length;
  }

  function saveTranslationsNow() {
    writing = writing.then(function () { return persistTranslations(); });
    return writing;
  }

  function translationPayload(target, texts, media) {
    var payload = { targetLanguage: target, textUpdates: texts, mediaUpdates: media };
    if (academyUi) {
      payload.originals = state.trOriginals;
      payload.reviewUpdates = state.trPendingReviews;
    }
    return payload;
  }

  // Videos remember URLs. A drawing needs both versions of the SVG and its optional library reference.
  function drawingOriginals(row) {
    var data = row.block.data;
    var source = { svgMarkup: data.svgMarkup, svgMarkupMobile: data.svgMarkupMobile || '' };
    rememberDrawingSource(source, { id: data.libraryId, updatedAt: data.libraryUpdatedAt });
    return { source: source, target: row.own };
  }

  function isDrawingTranslation(key) {
    return !!state.trOriginals.media[key]?.source?.svgMarkup;
  }

  function applyPendingTranslations(course, target) {
    var pending = academyUi ? new Set(Object.keys(state.trPendingTexts)) : null;
    Model.extractTranslationRows(course, state.trSource, target, pending).forEach(function (row) {
      if (!Object.hasOwn(state.trPendingTexts, row.key)) return;
      if (academyUi) window.XpedTranslation.apply(row, target, state.trPendingTexts[row.key], state.trPendingReviews[row.key]);
      else Model.replaceTranslationText(row.locObj, target, state.trPendingTexts[row.key]);
    });
    Model.extractMediaTranslationRows(course, target).forEach(function (row) {
      if (!Object.hasOwn(state.trPendingMedia, row.blockId) || isDrawingTranslation(row.blockId)) return;
      var url = state.trPendingMedia[row.blockId];
      if (url) (row.block.data.mediaOverrides ||= {})[target] = Object.assign({ url: url }, Model.parseVideoUrl(url));
      else if (row.block.data.mediaOverrides) delete row.block.data.mediaOverrides[target];
    });
    if (academyUi) Model.extractDrawingTranslationRows(course, target).forEach(function (row) {
      if (isDrawingTranslation(row.blockId)) applyDrawingVersion(row.block.data, target, state.trPendingMedia[row.blockId]);
    });
  }

  function refreshTranslationContent() {
    var active = document.activeElement;
    var row = active.closest('.el-tr-row');
    var selector = row && active.tagName === 'TEXTAREA'
      ? '[data-field-key="' + CSS.escape(row.dataset.fieldKey) + '"] textarea'
      : (active.id.startsWith('el-media-translation-') ? '#' + CSS.escape(active.id) : '');
    var start = selector && active.selectionStart, end = selector && active.selectionEnd;
    renderTranslateMode(row?.dataset.fieldKey);
    var replacement = selector && document.querySelector(selector);
    if (replacement) {
      replacement.focus({ preventScroll: true });
      replacement.setSelectionRange(start, end);
    }
  }

  function renderTranslationConflict(show) {
    var problem = state.trConflict;
    var panel = document.getElementById('el-tr-conflict');
    if (!panel) return;
    panel.hidden = !problem;
    if (!problem) return;
    var host = document.getElementById('el-tr-conflict-fields');
    host.replaceChildren();
    var latest = problem.expedition;
    var target = state.trTarget;
    function choose(group, key, original) {
      if (original) state.trOriginals[group][key] = original;
      else {
        delete (group === 'text' ? state.trPendingTexts : state.trPendingMedia)[key];
        delete state.trOriginals[group][key];
        if (group === 'text') delete state.trPendingReviews[key];
      }
      problem.conflicts[group] = problem.conflicts[group].filter(other => other !== key);
      if (problem.conflicts.text.length || problem.conflicts.media.length) {
        renderTranslationConflict(true);
        if (!panel.hidden) host.querySelector('button').focus();
        return;
      }
      acceptedCourse = clone(latest);
      state.exp = latest;
      applyPendingTranslations(state.exp, target);
      state.undoStack = [];
      state.redoStack = [];
      state.trConflict = null;
      translationEdits.clear();
      updateUndoButtons();
      renderTranslationConflict();
      renderTranslateMode();
      showTranslationWarning(false);
      trTransfer.querySelector('summary').focus();
      if (hasPendingTranslations()) {
        translateAutosaveEl.textContent = uiText('Saving…');
        translateAutosaveEl.className = 'el-status-inline';
        saveTranslationsNow();
      } else {
        translateAutosaveEl.textContent = uiText('Saved');
        translateAutosaveEl.className = 'el-status-inline is-live';
        translateAutosaveEl.hidden = true;
        translateSaveBtn.setAttribute('aria-disabled', 'true');
      }
    }

    var drawingKey = problem.conflicts.media.find(isDrawingTranslation);
    if (drawingKey) {
      panel.hidden = true;
      if (!show) return;
      // A slow save can finish while the translator is editing the next drawing.
      var open = document.querySelector('dialog[open]');
      if (open) {
        open.addEventListener('close', function () {
          if (state.trConflict === problem) renderTranslationConflict(true);
        }, { once: true });
        return;
      }
      var drawing = Model.extractDrawingTranslationRows(latest, target).find(row => row.blockId === drawingKey);
      var data = drawing?.block.data;
      var source = Object.assign({}, data || state.trOriginals.media[drawingKey].source, { drawingOverrides: null });
      var fallback = Model.drawingFor(source, target);
      window.XpedDrawingStudio.compareTranslations({
        saved: drawing && (drawing.own || fallback),
        mine: state.trPendingMedia[drawingKey] || fallback,
        source: source, sourceLanguage: latest.defaultLanguage, language: target,
      }).then(function (answer) {
        // Closing the comparison leaves the draft and the Compare button intact.
        if (answer === 'mine') choose('media', drawingKey, drawingOriginals(drawing));
        else if (answer === 'saved') choose('media', drawingKey, null);
        else document.getElementById('el-tr-save-btn').focus();
      });
      return;
    }
    var compareKeys = academyUi ? new Set(problem.conflicts.text) : null;
    var textRows = new Map(Model.extractTranslationRows(latest, state.trSource, target, compareKeys).map(row => [row.key, row]));
    var mediaRows = new Map(Model.extractMediaTranslationRows(latest, target).map(row => [row.blockId, row]));
    function field(group, key) {
      var isText = group === 'text';
      var row = isText ? textRows.get(key) : mediaRows.get(key);
      var pending = isText ? state.trPendingTexts : state.trPendingMedia;
      var section = document.createElement('article');
      var heading = document.createElement('h3');
      heading.textContent = row ? translationLocation(row.location) : uiText('builder.removedTranslationField');
      section.appendChild(heading);
      var values = document.createElement('dl');
      function value(label, content, lang) {
        var cell = document.createElement('div'), term = document.createElement('dt'), description = document.createElement('dd');
        term.textContent = label;
        if (content) description.lang = lang;
        description.textContent = content || uiText('builder.emptyTranslation');
        cell.append(term, description);
        values.appendChild(cell);
      }
      if (row) {
        value(isText ? uiText('builder.translationSourceNow') : uiText('builder.translationSourceMedia'), isText ? row.source : row.sourceUrl, isText ? state.trSource : latest.defaultLanguage);
        value(isText && row.status === 'needs_review' ? uiText('builder.previousSaved') : uiText('builder.translationSavedNow'),
          isText ? row.target : row.targetUrl, target);
      }
      value(uiText('builder.translationYourDraft'), pending[key], target);
      section.appendChild(values);
      var buttons = document.createElement('div');
      buttons.className = 'el-btn-row';
      function choice(label, keep) {
        var button = document.createElement('button');
        button.type = 'button';
        button.className = 'el-btn el-btn-sm' + (keep ? ' el-btn-primary' : '');
        button.textContent = label;
        button.addEventListener('click', function () {
          var original = !keep ? null : isText ? window.XpedTranslation.original(row, latest.defaultLanguage, target)
            : { source: row.sourceUrl, target: row.targetUrl || null };
          choose(group, key, original);
        });
        buttons.appendChild(button);
      }
      choice(uiText('builder.useSavedTranslation'), false);
      if (row) choice(uiText('builder.keepDraftTranslation'), true);
      section.appendChild(buttons);
      host.appendChild(section);
    }
    problem.conflicts.text.forEach(key => field('text', key));
    problem.conflicts.media.forEach(key => field('media', key));
  }

  async function persistTranslations(options) {
    if (leavingAccount || !hasPendingTranslations()) return true;
    if (state.trConflict) return false;
    var target = state.trTarget;
    var previousRevision = state.exp.revision;
    var texts = Object.assign({}, state.trPendingTexts);
    var reviews = Object.assign({}, state.trPendingReviews);
    var media = Object.assign({}, state.trPendingMedia);
    try {
      var body = JSON.stringify(translationPayload(target, texts, media));
      var keepalive = !!(options && options.keepalive) && keepaliveFits(body);
      if (keepalive) translationsSentOnHide = translationsMark(target, texts, media);
      translationSaving = true;
      var res = await api('/api/elearning/expeditions/' + encodeURIComponent(expeditionId) + '/translations', {
        method: 'POST', body: body, keepalive: keepalive,
      }).finally(function () { translationSaving = false; });
      acceptedCourse = clone(res.expedition);
      if (academyUi) drawingReceipt(res.drawingRetention);
      var receivedOtherEdits = res.expedition.revision !== previousRevision + (res.unchanged ? 0 : 1);
      if (receivedOtherEdits) {
        // Whole-course undo snapshots cannot be replayed over another contributor's structural changes.
        state.undoStack = [];
        state.redoStack = [];
        applyPendingTranslations(res.expedition, target);
        state.exp = res.expedition;
      } else {
        state.exp.revision = res.expedition.revision;
      }
      syncReviewFlags(res.expedition);
      // A second keystroke or undo can arrive before the first save returns.
      if (academyUi && Object.keys(state.trPendingReviews).length) {
        Model.extractTranslationRows(state.exp, state.trSource, target).forEach(function (row) {
          if (Object.hasOwn(state.trPendingReviews, row.key)) {
            window.XpedTranslation.apply(row, target, state.trPendingTexts[row.key], state.trPendingReviews[row.key]);
          }
        });
      }
      if (academyUi && receivedOtherEdits) refreshTranslationContent();
      else refreshTranslationStatuses();
      // Saving an original may retire the fallback already on screen. Leave the focused field in place.
      if (academyUi && state.mode === 'translate' && target === state.exp.defaultLanguage) {
        if (!receivedOtherEdits) renderTranslatePreview();
        if (trSheetDialog?.open) renderTranslatePreviewInto(trSheetStage);
      }
      // UX-066: Preserve structural undo history by rebasing localized strings instead of wiping undoStack
      if (academyUi && Object.keys(media).length) rebaseDrawingHistory(target, media);
      rebaseUndoStacksWithTranslations(state.exp, target, new Set(Object.keys(texts)), media);
      updateUndoButtons();
      Object.keys(texts).forEach(function (key) {
        if (state.trPendingTexts[key] === texts[key] && state.trPendingReviews[key] === reviews[key]) {
          delete state.trPendingReviews[key];
          delete state.trPendingTexts[key];
          delete state.trOriginals.text[key];
        } else if (state.trOriginals.text[key]) {
          state.trOriginals.text[key].target = texts[key];
          state.trOriginals.text[key].needsReview = !!reviews[key];
          if (target === state.exp.defaultLanguage) state.trOriginals.text[key].source = texts[key];
        }
      });
      // A second edit may already be open. Its original must become the first save as stored by the server.
      if (academyUi && Object.keys(media).some(isDrawingTranslation)) {
        Model.extractDrawingTranslationRows(acceptedCourse, target).forEach(function (row) {
          if (Object.hasOwn(media, row.blockId) && isDrawingTranslation(row.blockId)) {
            Object.assign(state.trOriginals.media[row.blockId], drawingOriginals(row));
          }
        });
      }
      Object.keys(media).forEach(function (key) {
        if (state.trPendingMedia[key] === media[key]) {
          delete state.trPendingMedia[key];
          delete state.trOriginals.media[key];
        } else if (state.trOriginals.media[key] && !isDrawingTranslation(key)) state.trOriginals.media[key].target = media[key] || null;
      });
      if (!hasPendingTranslations()) {
        showTranslationWarning(false);
        translateAutosaveEl.textContent = uiText('Saved');
        translateSaveBtn.textContent = uiText('Save now');
        translateAutosaveEl.className = 'el-status-inline is-live';
        if (academyUi) {
          translateAutosaveEl.hidden = true;
          translateSaveBtn.setAttribute('aria-disabled', 'true');
        }
        if (saveVersion === savedVersion) setSaveStatus(uiText('Saved'), true, false);
      }
      return true;
    } catch (err) {
      translationsSentOnHide = '';
      showTranslationWarning(true);
      translateAutosaveEl.hidden = false;
      if (academyUi && err.status === 409 && err.data?.conflicts) {
        clearTimeout(state.trSaveTimer);
        state.trConflict = err.data;
        updateUndoButtons();
        translateAutosaveEl.textContent = uiText('builder.translationDecisionNeeded');
        translateAutosaveEl.className = 'el-status-inline is-warn';
        translateSaveBtn.textContent = uiText('builder.compareTranslations');
        renderTranslationConflict(true);
        return false;
      }
      translateAutosaveEl.textContent = uiText('Unsaved translation');
      translateAutosaveEl.className = 'el-status-inline is-warn';
      translateSaveBtn.textContent = uiText('Retry save');
      showToast(err.message, 'error');
      return false;
    }
  }

  // Keep the dialog's changes out of the draft until the revision-checked save succeeds.
  // A translator can have submitted work between opening the dialog and saving the terms.
  async function checkGlossaryAfterHandoff(before) {
    // The handoff can arrive before Save is pressed. Check the agreement without
    // reclaiming the turn, and leave the open dialog's draft in place.
    var latest = (await api(courseUrl())).expedition;
    if (leavingAccount) return uiText('glossary.noTurn');
    var changed = JSON.stringify(before) !== JSON.stringify(latest.glossary || []);
    if (canFollowContent() && !resolveConflict && !state.trConflict && latest.revision > state.exp.revision) {
      followCourse(latest);
    } else if (changed) {
      renderTranslateGlossary(latest.glossary || []);
    }
    return uiText(changed ? 'glossary.changed' : 'glossary.noTurn');
  }

  function saveGlossary(before, next) {
    writing = writing.then(async function () {
      if (leavingAccount || !canEditStructure()) return uiText('glossary.noTurn');
      if (!state.leaseToken) return checkGlossaryAfterHandoff(before);
      if (resolveConflict || state.trConflict || savedVersion !== saveVersion) return uiText('glossary.resolve');
      if (hasPendingTranslations()) {
        clearTimeout(state.trSaveTimer);
        if (!await persistTranslations() || hasPendingTranslations()) return uiText('glossary.resolve');
      }
      for (var attempt = 0; attempt < 2; attempt++) {
        if (leavingAccount) return uiText('glossary.noTurn');
        if (!state.leaseToken) return checkGlossaryAfterHandoff(before);
        if (JSON.stringify(before) !== JSON.stringify(state.exp.glossary || [])) return uiText('glossary.changed');
        var body = JSON.stringify(Object.assign({}, acceptedCourse, {
          glossary: next, lease_token: state.leaseToken, base_revision: acceptedCourse.revision,
        }));
        try {
          var res = await api(courseUrl(), { method: 'PUT', body: body });
          acceptedCourse = res.expedition;
          var saved = acceptedCourse.glossary;
          state.exp.glossary = clone(saved);
          state.exp.revision = acceptedCourse.revision;
          state.exp.updated_at = acceptedCourse.updated_at;
          // Undoing a slide change in Maken must not undo the glossary agreement.
          state.undoStack.concat(state.redoStack).forEach(function (entry) {
            entry.snapshot.glossary = clone(saved);
          });
          showCourseSize(res);
          renderTranslateGlossary();
          return '';
        } catch (err) {
          if (err.status !== 409 || attempt) return uiText('glossary.failed');
          // Re-read the course only when our revision went stale. Never take another editor's turn.
          await acquireLease(false);
        }
      }
    }).catch(function () { return uiText('glossary.failed'); });
    return writing;
  }

  function renderTranslateGlossary(entries) {
    if (academyUi && window.XpedCourseGlossary) {
      window.XpedCourseGlossary.render({
        entries: entries || state.exp.glossary || [], source: state.trSource, target: state.trTarget,
        editable: canEditStructure() && !!state.leaseToken, save: saveGlossary, notify: showToast,
      });
      return;
    }
    var body = document.getElementById('el-tr-glossary-body');
    var sum = document.getElementById('el-tr-glossary-summary');
    if (!body) return;
    var items = (state.exp && state.exp.glossary && state.exp.glossary.length)
      ? state.exp.glossary
      : (Model.DEFAULT_GLOSSARY || []);
    if (sum) sum.textContent = items.length + uiText(' shared pain-science terms');
    body.textContent = '';
    items.forEach(function (term) {
      var chip = document.createElement('span');
      chip.className = 'el-glossary-chip';
      var srcT = term[state.trSource] || term.nl || '';
      var tgtT = term[state.trTarget] || term.de || term.en || '';
      chip.appendChild(document.createTextNode(srcT + ' → '));
      var st = document.createElement('strong');
      st.textContent = tgtT;
      chip.appendChild(st);
      body.appendChild(chip);
    });
  }

  function renderTranslateMediaOverrides() {
    var host = document.getElementById('el-tr-media-section');
    if (!host || !state.exp) return;
    host.textContent = '';
    var mediaRows = Model.extractMediaTranslationRows(state.exp, state.trTarget);
    if (!mediaRows.length) { renderTranslateDrawings(host); return; }
    var card = document.createElement('div');
    card.className = 'el-tr-media-card';
    var h = document.createElement('strong');
    var language = state.trTarget.toUpperCase();
    h.textContent = academyUi ? uiText('builder.trMedia', { language: language })
      : uiText('Localized Videos & Media (') + language + ')';
    card.appendChild(h);
    var hint = document.createElement('p');
    hint.className = 'xped-caption';
    hint.textContent = academyUi ? uiText('builder.trMediaHint', {
      languageName: translationLanguageName(state.trTarget),
    }) : uiText('Optional: keep the original video or paste a ') + language + uiText('-subtitled YouTube/Vimeo link.');
    card.appendChild(hint);

    mediaRows.forEach(function (mr) {
      var row = document.createElement('div');
      row.className = 'el-field';
      var lbl = document.createElement('label');
      lbl.textContent = (academyUi ? translationLocation(mr.location) : mr.location) + uiText(' (Default: ') + mr.sourceUrl + ')';
      var inp = document.createElement('input');
      inp.type = 'text';
      inp.placeholder = academyUi ? uiText('YouTube or Vimeo URL')
        : uiText('Paste ') + language + uiText(' YouTube/Vimeo URL (leave blank to reuse default)');
      inp.value = mr.targetUrl || '';
      inp.id = 'el-media-translation-' + mr.blockId;
      lbl.htmlFor = inp.id;
      inp.addEventListener('input', function () {
        var val = inp.value.trim();
        if (academyUi && !Object.hasOwn(state.trOriginals.media, mr.blockId)) {
          state.trOriginals.media[mr.blockId] = { source: mr.sourceUrl, target: mr.block.data.mediaOverrides?.[state.trTarget]?.url || null };
        }
        state.trPendingMedia[mr.blockId] = val;
        var overrides = mr.block.data.mediaOverrides || (mr.block.data.mediaOverrides = {});
        if (val) overrides[state.trTarget] = Object.assign({ url: val }, Model.parseVideoUrl(val));
        else delete overrides[state.trTarget];
        scheduleTranslateAutosave();
      });
      row.appendChild(lbl);
      row.appendChild(inp);
      card.appendChild(row);
    });
    host.appendChild(card);
    renderTranslateDrawings(host);
  }

  /* Drawings with words, in the language they are translated into. A drawing that comes with the Academy shows its
     version in that language by itself; another needs a drawing of its own for that language, chosen or made here. */
  function needsDrawingVersion(lang) {
    return lang === 'nl' ? uiText('drawing.needsVersion.nl') : uiText('drawing.needsVersion.de');
  }
  function makeDrawingVersion(lang) {
    return lang === 'nl' ? uiText('drawing.makeVersion.nl') : uiText('drawing.makeVersion.de');
  }
  function translationDrawings(target = state.trTarget) {
    if (!academyUi || !state.exp || target === (state.exp.defaultLanguage || 'nl')) return [];
    return Model.extractDrawingTranslationRows(state.exp, target).filter(function (row) { return row.hasWords || row.own; });
  }
  function drawingState(row, target = state.trTarget) {
    if (row.own) return 'own';
    if (Model.drawingFor(row.block.data, target) !== row.block.data) return 'builtIn';
    var Studio = window.XpedDrawingStudio;
    return Studio && Studio.versionPending(row.block.data, target) ? 'checking' : 'missing';
  }
  /* "Duitse versie maken": for a drawing from the library, a linked version there, which other courses can use too;
     otherwise a copy of the drawing on this step. `done` gets the drawing for the language. */
  function makeLanguageVersion(source, shown, lang, done) {
    var Studio = window.XpedDrawingStudio;
    var heading = makeDrawingVersion(lang);
    function copyHere() {
      Studio.openEditor({ mode: 'block', heading: heading, language: lang, openTexts: true, drawing: {
        svgMarkup: shown.svgMarkup, svgMarkupMobile: shown.svgMarkupMobile || '', alt: '',
      }, onSave: function (fields) {
        done({ svgMarkup: fields.svgMarkup, svgMarkupMobile: fields.svgMarkupMobile || '' });
        return Promise.resolve(true);
      } });
    }
    // The library is for the Academy's authors; someone with a translator link makes the copy on the step.
    if (!source.libraryId || grantToken) { copyHere(); return; }
    Studio.makeLinkedVersion(source.libraryId, lang, heading).then(function (drawing) {
      if (drawing) done({ svgMarkup: drawing.svgMarkup, svgMarkupMobile: drawing.svgMarkupMobile || '',
        libraryId: drawing.id, libraryUpdatedAt: drawing.updatedAt, alt: drawing.alt });
    }, function (failure) {
      // The library drawing is gone or of another language: the copy is made on the step.
      if (failure && (failure.status === 404 || failure.status === 400)) copyHere();
      else showToast(uiText('drawing.actionFailed'), 'error');
    });
  }
  function setTranslatedDrawing(blockId, version, original) {
    var row = Model.extractDrawingTranslationRows(state.exp, state.trTarget).find(function (entry) { return entry.blockId === blockId; });
    if (row) applyDrawingVersion(row.block.data, state.trTarget, version);
    state.trOriginals.media[blockId] ||= original;
    state.trPendingMedia[blockId] = version || null;
    scheduleTranslateAutosave();
    if (academyUi && version && canEditStructure()) {
      clearTimeout(state.trSaveTimer);
      saveTranslationsNow();
    }
    renderTranslateMode();
    var again = document.querySelector('.el-tr-drawing[data-block-id="' + CSS.escape(blockId) + '"] button');
    if (again) again.focus();
  }
  function renderTranslateDrawings(host) {
    var Studio = window.XpedDrawingStudio;
    var rows = translationDrawings();
    if (!Studio || !rows.length) return;
    var target = state.trTarget;
    var source = state.exp.defaultLanguage || 'nl';
    var card = document.createElement('section');
    card.className = 'el-tr-media-card el-tr-drawings';
    card.setAttribute('aria-labelledby', 'el-tr-drawings-title');
    var title = document.createElement('h3');
    title.id = 'el-tr-drawings-title';
    title.textContent = uiText('builder.trDrawings');
    var hint = document.createElement('p');
    hint.className = 'xped-caption';
    hint.textContent = uiText('builder.trDrawingsHint');
    var list = document.createElement('ul');
    list.className = 'el-tr-drawing-list';
    card.append(title, hint, list);
    var stored = new Map(Model.extractDrawingTranslationRows(acceptedCourse, target).map(row => [row.blockId, row]));
    rows.forEach(function (row) {
      var data = row.block.data;
      var shown = Model.drawingFor(data, target);
      // Remember what was displayed, even if a different save refreshes the course while the editor is open.
      var original = state.trOriginals.media[row.blockId] || drawingOriginals(stored.get(row.blockId) || row);
      var kind = drawingState(row);
      var item = document.createElement('li');
      item.className = 'el-tr-drawing';
      item.dataset.blockId = row.blockId;
      item.dataset.state = kind;
      var art = document.createElement('span');
      art.className = 'el-tr-drawing-art';
      var svg = Blocks.renderSafeInlineSvg(shown.svgMarkup, '');
      if (svg) {
        svg.setAttribute('aria-hidden', 'true');
        art.appendChild(svg);
      }
      var body = document.createElement('div');
      body.className = 'el-tr-drawing-body';
      var head = document.createElement('div');
      head.className = 'el-tr-drawing-head';
      var name = document.createElement('strong');
      name.textContent = Model.getLocalized(row.step.title, source, source) || translationLocation('Station ' + (row.moduleIndex + 1) + ' · Step ' + (row.stepIndex + 1));
      head.append(name);
      if (kind === 'checking') {
        var badge = document.createElement('span');
        badge.className = 'el-tr-status is-checking';
        badge.textContent = uiText('drawing.checking');
        head.append(badge);
      }
      item.dataset.state = kind;
      var where = document.createElement('span');
      where.className = 'xped-caption';
      where.textContent = translationLocation('Station ' + (row.moduleIndex + 1) + ' · Step ' + (row.stepIndex + 1));
      var message = document.createElement('p');
      message.className = 'el-tr-drawing-note' + (kind === 'missing' ? ' is-warning' : '');
      message.textContent = kind === 'own' ? uiText('drawing.ownForLanguage') : kind === 'builtIn' ? uiText('drawing.builtInForLanguage')
        : kind === 'checking' ? '' : needsDrawingVersion(target);
      message.hidden = !message.textContent;
      var actions = document.createElement('div');
      actions.className = 'el-btn-row';
      function action(text, primary, onClick) {
        var button = document.createElement('button');
        button.type = 'button';
        button.className = 'el-btn el-btn-sm' + (primary ? ' el-btn-primary' : '');
        button.textContent = text;
        button.addEventListener('click', onClick);
        actions.appendChild(button);
      }
      // The library is for the Academy's authors; someone with a translator link makes the version here.
      if (!grantToken) {
        action(uiText('drawing.pick'), kind === 'missing', function () {
          Studio.pick({ language: target, linkedTo: data.libraryId || '' }).then(function (drawing) {
            if (!drawing) return;
            var made = { svgMarkup: drawing.svgMarkup || '', svgMarkupMobile: drawing.svgMarkupMobile || '' };
            rememberDrawingSource(made, drawing);
            setTranslatedDrawing(row.blockId, made, original);
          });
        });
      }
      if (kind === 'missing') {
        action(makeDrawingVersion(target), false, function () {
          makeLanguageVersion(data, shown, target, function (made) {
            setTranslatedDrawing(row.blockId, { svgMarkup: made.svgMarkup, svgMarkupMobile: made.svgMarkupMobile,
              libraryId: made.libraryId, libraryUpdatedAt: made.libraryUpdatedAt }, original);
          });
        });
      } else if (kind !== 'checking') {
        action(uiText('drawing.adjust'), false, function () {
          Studio.openEditor({ mode: 'block', heading: uiText('drawing.adjust'), language: target, openTexts: true, drawing: {
            svgMarkup: shown.svgMarkup, svgMarkupMobile: shown.svgMarkupMobile || '', alt: Model.getLocalized(data.alt, target, source),
          }, onSave: function (fields) {
            var made = { svgMarkup: fields.svgMarkup, svgMarkupMobile: fields.svgMarkupMobile || '' };
            if (row.own) rememberDrawingSource(made, { id: row.own.libraryId, updatedAt: row.own.libraryUpdatedAt });
            setTranslatedDrawing(row.blockId, made, original);
            return Promise.resolve(true);
          } });
        });
      }
      if (kind === 'own') action(uiText('drawing.useSource'), false, function () { setTranslatedDrawing(row.blockId, null, original); });
      body.append(head, where, message, actions);
      item.append(art, body);
      list.appendChild(item);
    });
    host.appendChild(card);
  }

  function focusNextMissingTranslation() {
    var tas = Array.from(translateRowsEl.querySelectorAll('textarea.xped-textarea'));
    if (!tas.length && !academyUi) {
      showToast(uiText('All fields in this view are translated!'));
      return;
    }
    // UX-061: Track last active key independently of focus so toolbar button clicks still advance from current row
    var activeIdx = tas.indexOf(document.activeElement);
    if (activeIdx < 0 && state.trLastActiveKey) {
      activeIdx = tas.findIndex(function (t) {
        var r = t.closest('.el-tr-row');
        return r && r.dataset.fieldKey === state.trLastActiveKey;
      });
    }
    for (var i = 1; i <= tas.length; i += 1) {
      var candidate = tas[(activeIdx + i) % tas.length];
      var rowNode = candidate.closest('.el-tr-row');
      if (!candidate.value.trim() || (rowNode && rowNode.dataset.status === 'needs_review')) {
        // UX-062: Open any collapsed ancestor group before focusing
        var parentDet = candidate.closest('details');
        if (parentDet && !parentDet.open) {
          parentDet.open = true;
          if (parentDet.dataset.groupKey) state.trCollapsedGroups[parentDet.dataset.groupKey] = false;
        }
        candidate.focus();
        candidate.scrollIntoView({ behavior: ux.prefersReducedMotion() ? 'auto' : 'smooth', block: 'center' });
        return;
      }
    }
    var drawing = document.querySelector('.el-tr-drawing[data-state="missing"] button');
    if (drawing) {
      drawing.focus();
      drawing.scrollIntoView({ behavior: ux.prefersReducedMotion() ? 'auto' : 'smooth', block: 'center' });
      return;
    }
    if (academyUi && document.querySelector('.el-tr-drawing[data-state="checking"]')) {
      showToast(uiText('drawing.checking'));
      return;
    }
    showToast(tas.length ? uiText('All visible fields are translated!') : uiText('All fields in this view are translated!'));
  }

  function updateTranslationProgress(rows) {
    // Original text is not a completed translation. Keep the same course total in both directions.
    var reverse = academyUi && state.trTarget === state.exp.defaultLanguage;
    if (academyUi) state.trHasPrevious = rows.some(row => row.locObj._review);
    var language = reverse ? state.trSource : state.trTarget;
    if (reverse) rows = Model.extractTranslationRows(state.exp, state.trTarget, language);
    // A drawing with words counts once: done when it has a drawing for this language.
    // One still being checked counts once the answer is in.
    var drawings = translationDrawings(language).map(row => drawingState(row, language)).filter(function (kind) { return kind !== 'checking'; })
      .map(function (kind) { return { status: kind === 'missing' ? 'untranslated' : 'translated' }; });
    var stats = Model.getTranslationStats(rows);
    if (academyUi) {
      // Changing direction only helps if there is text to use as a reference.
      swapLanguages.hidden = !canEditStructure() || !!state.grantTargetLang
        || (!reverse && !stats.translated && !stats.notes.translated && !translationEdits.hasHistory(state.exp.defaultLanguage));
      trArrowHost.hidden = !swapLanguages.hidden;
      var meter = document.getElementById('ac-tr-meter');
      meter.hidden = !stats.total;
      meter.max = stats.total || 1;
      meter.value = stats.translated;
    }
    translateProgressEl.textContent = language.toUpperCase() + ': ' + stats.translated + ' / ' + stats.total + uiText(' translated') + (!academyUi && stats.review ? (' · ' + stats.review + uiText(' to review')) : '')
      + (drawings.length ? ' · ' + uiText('builder.translationDrawings', {
        ready: drawings.filter(row => row.status === 'translated').length, total: drawings.length,
      }) : '')
      // Speaker notes have a count of their own: participants never see them.
      + (stats.notes.total ? ' · ' + uiText('Speaker notes') + ': ' + stats.notes.translated + ' / ' + stats.notes.total : '');
  }

  function updateTranslationBadge(rowElement, badge, status) {
    rowElement.dataset.status = status;
    if (academyUi) return;
    badge.className = 'el-status-inline ' + (status === 'translated' ? 'is-live' : (status === 'needs_review' ? 'is-warn' : ''));
    badge.textContent = status === 'needs_review' ? uiText('Review') : (status === 'translated' ? uiText('Done') : uiText('Missing'));
  }

  function translationGroupTitle(modId) {
    var mod = state.exp.modules.find(m => m.id === modId);
    var title = mod?.title;
    if (academyUi && title?._review) {
      title = window.XpedTranslation.preview({ defaultLanguage: state.exp.defaultLanguage, title }).title;
    }
    return Model.getLocalized(title, state.trSource, state.exp.defaultLanguage) || uiText('Station');
  }

  function emptyTranslationSource(source, copy) {
    source.textContent = state.trSource === state.exp.defaultLanguage ? uiText('builder.noOriginal') : uiText('builder.noTranslation');
    source.className = 'ac-tr-empty';
    source.lang = academyUi.language;
    copy.hidden = copy.disabled = true;
  }

  function refreshTranslationStatuses() {
    var rows = academyUi ? window.XpedTranslation.fields(state, state.trLastActiveKey) : Model.extractTranslationRows(state.exp, state.trSource, state.trTarget);
    var reverse = academyUi && state.trTarget === state.exp.defaultLanguage;
    var byKey = new Map(rows.map(row => [row.key, row]));
    translateRowsEl.querySelectorAll('.el-tr-row').forEach(function (node) {
      var row = byKey.get(node.dataset.fieldKey);
      var status = row?.status || 'untranslated';
      // Saving the original can retire or restore the reference. Keep the focused textarea intact.
      if (reverse) {
        var source = node.querySelector('.el-tr-source > div');
        var copy = node.querySelector('.el-tr-copy');
        if (!row?.source.trim()) {
          emptyTranslationSource(source, copy);
          node.querySelector('.ac-term-suggestions')?.remove();
        } else if (source.classList.contains('ac-tr-empty')) {
          source.classList.remove('ac-tr-empty');
          source.removeAttribute('lang');
          source.textContent = row.source;
          copy.hidden = copy.disabled = false;
        }
      }
      updateTranslationBadge(node, node.querySelector('.el-tr-status, .el-status-inline'), status);
      if (state.trFilter !== 'all' && status !== state.trFilter && !node.contains(document.activeElement)) node.remove();
    });
    translateRowsEl.querySelectorAll('.el-tr-group').forEach(function (group) {
      if (reverse && group.dataset.groupKey.startsWith('mod.')) {
        group.querySelector('summary > span').textContent = translationGroupTitle(group.dataset.groupKey.split('.')[1]);
      }
      var count = group.querySelectorAll('.el-tr-row').length;
      if (!count && group.querySelector('.ec-tr-defaults')) return;
      if (!count) group.remove();
      else group.querySelector('summary .xped-caption').textContent = count + (count === 1 ? uiText(' field') : uiText(' fields'));
    });
    if (!translateRowsEl.childElementCount) renderTranslateMode();
    else updateTranslationProgress(rows);
  }

  translateRowsEl.addEventListener('keydown', function (event) {
    if (event.ctrlKey || event.metaKey || event.altKey || event.target.matches('textarea,input,[contenteditable]')) return;
    if (event.key !== 'j' && event.key !== 'k') return;
    const rows = Array.from(translateRowsEl.querySelectorAll('.el-tr-row'));
    const index = rows.indexOf(event.target.closest('.el-tr-row'));
    const next = rows[index + (event.key === 'j' ? 1 : -1)];
    if (next) {
      event.preventDefault();
      const button = next.querySelector('button:not([disabled])');
      if (button) button.focus();
    }
  });

  function renderTranslateMode(keepFieldKey) {
    if (!state.exp) return;
    if (academyUi) showTranslationDirection();
    else {
      if (state.trSource === state.trTarget) state.trSource = courseLanguages.find(function (lang) { return lang !== state.trTarget; });
      trSourceDD.setItems(LANG_OPTIONS.filter(function (item) { return item.value !== state.trTarget; }), state.trSource);
      document.querySelector('#el-tr-welcome p').hidden = (state.role !== 'translate' && !grantToken);
    }
    var manageLangsBtn = document.getElementById('el-tr-manage-langs');
    if (manageLangsBtn) manageLangsBtn.hidden = !canEditStructure();
    var altBtn = document.getElementById('el-tr-alt-toggle');
    if (altBtn && academyUi) altBtn.hidden = true;
    if (altBtn && !academyUi) {
      var altLanguage = Model.SUPPORTED_LANGS.find(function (l) { return l !== state.trSource && l !== state.trTarget; });
      altBtn.textContent = altLanguage.toUpperCase() + uiText(' reference');
      altBtn.setAttribute('aria-pressed', String(!!state.trShowAltLang));
    }
    syncTranslationPreview();
    var rows = academyUi ? window.XpedTranslation.fields(state, keepFieldKey) : Model.extractTranslationRows(state.exp, state.trSource, state.trTarget);
    updateTranslationProgress(rows);
    if (academyUi) {
      var notice = document.getElementById('academy-legacy-language');
      notice.hidden = !state.exp.enabledLanguages.includes('en') || !rows.some(function (r) {
        return typeof r.locObj.en === 'string' && r.locObj.en.trim();
      });
    }

    translateRowsEl.querySelectorAll('details[data-group-key]').forEach(function (group) {
      if (!group.classList.contains('app-details-animating')) state.trCollapsedGroups[group.dataset.groupKey] = !group.open;
    });
    translateRowsEl.textContent = '';
    var filtered = rows.filter(function (r) { return r.key === keepFieldKey || state.trFilter === 'all' || r.status === state.trFilter; });
    if (academyUi) {
      var reverse = state.trTarget === state.exp.defaultLanguage;
      var references = reverse && rows.filter(row => row.source.trim());
      allOriginals.closest('label').hidden = !reverse || !references.length || references.length === rows.length;
      if (reverse && !allOriginals.checked && references.length) {
        if (keepFieldKey && !references.some(row => row.key === keepFieldKey)) allOriginals.checked = true;
        else filtered = references;
      }
    }
    var waitingForDrawing = academyUi && !filtered.length && state.trFilter === 'untranslated'
      && translationDrawings().some(row => ['missing', 'checking'].includes(drawingState(row)));
    if (!filtered.length && !waitingForDrawing) {
      // Only show completion once all the outstanding fields are accounted for.
      var box = document.createElement('div');
      box.className = 'el-tr-complete';
      var stg = document.createElement('strong');
      stg.textContent = !rows.length ? uiText('No course text to translate yet.') : state.trFilter === 'untranslated'
        ? (uiText('All ') + state.trTarget.toUpperCase() + uiText(' fields are translated!'))
        : (state.trFilter === 'needs_review' ? uiText('No fields waiting for review.') : uiText('No fields match this filter.'));
      var desc = document.createElement('p');
      desc.className = 'xped-caption';
      desc.textContent = !rows.length ? uiText('Fields appear here when the author adds course content.') : state.trFilter === 'untranslated'
        ? uiText('Great work — switch back to All fields anytime to review or refine wording.')
        : uiText('Everything in this filter is clear.');
      var showAllBtn = document.createElement('button');
      showAllBtn.type = 'button';
      showAllBtn.className = 'el-btn el-btn-sm';
      showAllBtn.textContent = uiText('Show all fields');
      showAllBtn.addEventListener('click', function () {
        state.trFilter = 'all';
        trFilterDD.setItems(translationFilters(), 'all');
        renderTranslateMode();
      });
      box.append(stg, desc);
      if (state.trFilter !== 'all') box.appendChild(showAllBtn);
      translateRowsEl.appendChild(box);
      renderTranslateGlossary();
      renderTranslateMediaOverrides();
      renderTranslatePreview();
      return;
    }

    var groups = [];
    var groupMap = {};
    var byKey = new Map(rows.map(row => [row.key, row]));
    filtered.forEach(function (row) {
      var gKey = row.key.indexOf('startPage') === 0 ? 'startPage' : row.key.split('.').slice(0, 2).join('.');
      if (academyUi && window.XpedTranslation.isCardField(row.key)) gKey = 'endCards';
      if (academyUi && row.key.startsWith('startPage.feedback.')) gKey = 'feedback';
      if (!groupMap[gKey]) {
        var title = uiText('Start Page');
        var modId = '';
        if (gKey === 'endCards') title = uiText('endCards.title');
        else if (gKey === 'feedback') title = uiText('feedbackEditor.title');
        else if (gKey !== 'startPage') {
          modId = gKey.split('.')[1];
          title = translationGroupTitle(modId);
        }
        groupMap[gKey] = { key: gKey, title: title, modId: modId, rows: [] };
        groups.push(groupMap[gKey]);
      }
      groupMap[gKey].rows.push(row);
    });
    if (academyUi) {
      if (!groupMap.endCards && state.trFilter === 'all' && !rows.some(row => window.XpedTranslation.isCardField(row.key))) {
        groups.push({ key: 'endCards', title: uiText('endCards.title'), rows: [] });
      }
      var order = { endCards: 1, feedback: 2 };
      groups.sort((a, b) => (order[a.key] || 0) - (order[b.key] || 0));
    }

    groups.forEach(function (grp) {
      var det = document.createElement('details');
      det.className = 'el-tr-group';
      det.dataset.groupKey = grp.key;
      // UX-060: Persist collapsed group state across re-renders
      det.open = !state.trCollapsedGroups[grp.key];
      det.addEventListener('app:disclosurechange', function (event) {
        state.trCollapsedGroups[grp.key] = !event.detail.open;
      });
      det.addEventListener('toggle', function () {
        if (det.isConnected && !det.classList.contains('app-details-animating')) state.trCollapsedGroups[grp.key] = !det.open;
      });
      var sum = document.createElement('summary');
      var left = document.createElement('span');
      if (grp.key !== 'startPage') left.setAttribute('translate', 'no');
      left.textContent = grp.title;
      var cnt = document.createElement('span');
      cnt.className = 'xped-caption';
      cnt.textContent = grp.rows.length + (grp.rows.length === 1 ? uiText(' field') : uiText(' fields'));
      sum.appendChild(left);
      if (grp.rows.length) sum.appendChild(cnt);
      det.appendChild(sum);
      if (!grp.rows.length) {
        var defaults = document.createElement('p');
        defaults.className = 'ec-tr-defaults xped-caption';
        defaults.textContent = uiText('endCards.defaults');
        det.append(defaults);
      }

      grp.rows.forEach(function (row) {
        var rEl = document.createElement('div');
        rEl.className = 'el-tr-row';
        rEl.dataset.fieldKey = row.key;

        var rHead = document.createElement('div');
        rHead.className = 'el-tr-row-head';
        var locSpan = document.createElement('strong');
        var location = (academyUi && window.XpedTranslation.translationCaption(row, byKey)) || translationLocation(row.location);
        locSpan.textContent = location;
        var rightMeta = document.createElement('div');
        rightMeta.className = 'el-btn-row';
        var st = academyUi ? null : document.createElement('span');
        // UX-057: Explicit "Use <SRC> text" button with undo when overwriting non-empty target
        var copySrc = document.createElement('button');
        copySrc.type = 'button';
        copySrc.className = 'el-btn el-btn-sm';
        copySrc.disabled = !row.source.trim() || state.trSource === state.trTarget;
        copySrc.title = uiText('Use ') + state.trSource.toUpperCase() + uiText(' text in the ') + state.trTarget.toUpperCase() + uiText(' translation');
        copySrc.appendChild(Icons.icon('copy', 13));
        var sourceNames = { nl: uiText('Use Dutch text'), de: uiText('Use German text'), en: uiText('Use English text') };
        if (academyUi) {
          copySrc.classList.add('el-tr-copy');
          copySrc.setAttribute('aria-label', sourceNames[state.trSource]);
          copySrc.dataset.academyTip = sourceNames[state.trSource];
          copySrc.removeAttribute('title');
        } else copySrc.appendChild(document.createTextNode(sourceNames[state.trSource]));
        if (st) rightMeta.appendChild(st);
        rightMeta.appendChild(copySrc);
        rHead.appendChild(locSpan);
        rHead.appendChild(rightMeta);

        var pair = document.createElement('div');
        pair.className = 'el-tr-pair';
        var srcBox = document.createElement('div');
        srcBox.setAttribute('translate', 'no');
        srcBox.lang = state.trSource;
        srcBox.className = 'el-tr-source';
        var srcPrimary = document.createElement('div');
        if (academyUi && !row.source.trim()) {
          emptyTranslationSource(srcPrimary, copySrc);
        } else srcPrimary.textContent = row.source || uiText('(empty)');
        srcBox.appendChild(srcPrimary);
        // UX-064: Show 3rd-language reference only when enabled
        if (!academyUi && state.trShowAltLang && row.altSource) {
          var altRef = document.createElement('div');
          altRef.className = 'el-tr-alt-ref';
          var altTag = document.createElement('strong');
          altTag.textContent = row.altLang.toUpperCase() + ':';
          altRef.appendChild(altTag);
          altRef.appendChild(document.createTextNode(row.altSource));
          srcBox.appendChild(altRef);
        }

        var ta = document.createElement('textarea');
        ta.className = 'xped-textarea';
        ta.lang = state.trTarget;
        ta.setAttribute('aria-label', location + ' (' + state.trTarget.toUpperCase() + ')');
        ta.rows = row.source.length > 90 ? 3 : 2;
        if (academyUi) {
          ta.placeholder = state.trTarget === state.exp.defaultLanguage ? uiText('builder.writeOriginal')
            : state.trTarget === 'de' ? uiText('builder.writeGerman') : uiText('builder.writeDutch');
        } else ta.placeholder = uiText('Write ') + state.trTarget.toUpperCase() + uiText(' translation…');
        ta.value = !academyUi && state.trPendingTexts[row.key] !== undefined ? state.trPendingTexts[row.key] : row.target;

        var rowExp = state.exp;
        var targetLang = state.trTarget;
        var feedbackKey = academyUi && row.key.startsWith('startPage.feedback.') && row.key.split('.')[2];
        var resetFeedback = false;
        if (feedbackKey) ta.addEventListener('blur', function () {
          if (resetFeedback && !ta.value.trim()) ta.value = window.XpedEndCards.feedbackValue(state.exp, feedbackKey, targetLang, '');
          resetFeedback = false;
        });
        function updateLocalizedText(value, event) {
          var activeRow = rowExp === state.exp ? row : Model.extractTranslationRows(
            state.exp, state.trSource, state.trTarget, academyUi ? new Set([row.key]) : null
          ).find(function (item) { return item.key === row.key; });
          if (academyUi) {
            if (!activeRow || targetLang !== state.trTarget) return;
            if (feedbackKey) {
              resetFeedback = !value.trim();
              if (resetFeedback) value = window.XpedEndCards.feedbackValue(state.exp, feedbackKey, targetLang, '');
            }
            translationEdits.edit(activeRow, value, event);
            if (suggestion) suggestion.hidden = true;
            var status = value.trim() ? 'translated' : 'untranslated';
            if (status !== rEl.dataset.status) {
              rEl.dataset.status = status;
              updateTranslationProgress(window.XpedTranslation.fields(state, row.key));
            }
            return;
          }
          if (activeRow) Model.replaceTranslationText(activeRow.locObj, targetLang, value);
          state.trPendingTexts[row.key] = value;
        }
        function focusContext() {
          state.trLastActiveKey = row.key;
          document.querySelectorAll('.el-tr-row.is-active').forEach(function (n) { n.classList.remove('is-active'); });
          rEl.classList.add('is-active');
          if (row.key.indexOf('startPage') === 0) {
            state.trActiveContext = { type: 'startPage', moduleId: '', stepId: '', blockId: '' };
          } else {
            var parts = row.key.split('.');
            var station = state.exp.modules.find(function (item) { return item.id === parts[1]; });
            state.trActiveContext = { type: 'step', moduleId: parts[1] || '', stepId: parts[3] || (academyUi && station?.steps?.[0]?.id) || '', blockId: row.blockId || '' };
          }
          renderTranslatePreview();
        }
        ta.addEventListener('focus', focusContext);
        var previewField = document.createElement('button');
        previewField.type = 'button';
        previewField.className = 'el-btn el-btn-sm el-tr-field-preview';
        if (academyUi) previewField.appendChild(Icons.icon('eye', 17));
        else previewField.textContent = uiText('Preview');
        previewField.setAttribute('aria-label', uiText('Preview ') + location);
        previewField.addEventListener('click', function () {
          focusContext();
          renderTranslatePreviewInto(trSheetStage);
          ux.showNativeDialog(trSheetDialog);
        });
        rightMeta.appendChild(previewField);
        var suggestion = academyUi && row.previous && window.XpedTranslation.previousText(row, targetLang, function () {
          ta.focus({ preventScroll: true });
          ta.value = row.previous;
          ta.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertReplacementText' }));
        });
        ta.addEventListener('keydown', function (ev) {
          if ((ev.metaKey || ev.ctrlKey) && ev.key === 'Enter') {
            ev.preventDefault();
            focusNextMissingTranslation();
          }
        });
        ta.addEventListener('input', function (event) {
          state.trLastActiveKey = row.key;
          updateLocalizedText(ta.value, event);
          if (!academyUi) updateTranslationBadge(rEl, st, ta.value.trim() ? 'translated' : 'untranslated');
          scheduleTranslatePreview();
          scheduleTranslateAutosave();
        });
        // UX-068: Reconcile filter membership gently on blur if row no longer matches active filter
        rEl.addEventListener('focusout', function () {
          if (state.trFilter !== 'all') setTimeout(function () {
            if (rEl.isConnected) refreshTranslationStatuses();
          }, 0);
        });
        copySrc.addEventListener('click', function () {
          var prevVal = ta.value;
          ta.value = academyUi ? srcPrimary.textContent : row.source;
          updateLocalizedText(ta.value);
          focusContext();
          scheduleTranslateAutosave();
          if (!academyUi && prevVal.trim() && prevVal !== row.source) {
            showToast(uiText('Replaced with ') + state.trSource.toUpperCase() + uiText(' text.'), function () {
              if (state.trTarget !== targetLang || state.mode !== 'translate') return;
              updateLocalizedText(prevVal);
              renderTranslateMode();
              jumpToTranslationField(row.key);
              scheduleTranslatePreview();
              scheduleTranslateAutosave();
            });
          }
        });

        pair.appendChild(srcBox);
        pair.appendChild(ta);
        rEl.appendChild(rHead);
        rEl.appendChild(pair);
        if (suggestion) rEl.appendChild(suggestion);
        updateTranslationBadge(rEl, st, row.status);
        det.appendChild(rEl);
      });
      translateRowsEl.appendChild(det);
    });

    renderTranslateGlossary();
    renderTranslateMediaOverrides();
    renderTranslatePreview();
  }

  /* ---- Full Interactive Preview Sandbox (UX-069..072, UX-077..079) ---- */
  function evalPreviewBranching(mod, step) {
    var rules = step.branching || [];
    for (var i = 0; i < rules.length; i += 1) {
      var rule = rules[i];
      var val = state.previewPos.answers[rule.blockId];
      if (!Model.hasMeaningfulAnswer(val)) continue;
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

  // Invented scores of 24 people for a balance: per item how many gave it a score from 1 to 5 and the sum of
  // those scores, and per side the points one person gives on average.
  function sampleBalance(block) {
    var count = 24;
    var factors = {};
    var sides = { load: 0, resource: 0 };
    (block.data.factors || []).forEach(function (factor, index) {
      if (factor.hidden || index % 3 === 2) return;
      var people = 18 - index % 12;
      var total = people * [4, 3, 5, 2, 3][index % 5];
      factors[factor.id] = { people: people, total: total };
      sides[factor.category === 'resource' ? 'resource' : 'load'] += total;
    });
    return { type: 'balance_scale', count: count, avgLoad: Math.round(sides.load / count * 10) / 10,
      avgResource: Math.round(sides.resource / count * 10) / 10, factors: factors, ownFactors: 0 };
  }

  function mockPreviewAggregate(blk) {
    if (!state.previewSamplePeers) return Promise.resolve(null);
    if (blk.type === 'balance_scale') return Promise.resolve(sampleBalance(blk));
    if (blk.type === 'mcq') {
      var counts = {};
      var options = blk.data.options || [];
      var total = options.length ? 24 : 0;
      options.forEach(function (o, i) {
        counts[o.id] = Math.floor(total / options.length) + (i < total % options.length ? 1 : 0);
      });
      return Promise.resolve({ type: 'mcq', count: total, counts: counts });
    }
    if (blk.type === 'scale') {
      var mid = Math.round(((blk.data.min ?? 0) + (blk.data.max ?? 10)) / 2 * 10) / 10;
      return Promise.resolve({ type: 'scale', count: 18, average: mid + 0.6 });
    }
    if (blk.type === 'wordcloud') {
      return Promise.resolve({
        type: 'wordcloud',
        count: 16,
        words: [
          { word: 'begrip', count: 9 },
          { word: 'rust', count: 7 },
          { word: 'bewegen', count: 6 },
          { word: 'vertrouwen', count: 4 },
        ],
      });
    }
    return Promise.resolve(null);
  }

  // The phone preview is the participant's own page, with the draft that was just saved.
  var phoneView = academyUi && window.XpedPhoneView && expeditionId && window.XpedPhoneView.create({
    container: previewContainerEl,
    uiText: uiText,
    assetUrl: assetUrl,
    setMediaSource: setMediaSource,
    language: function () { return state.previewLang || state.editLang; },
    load: async function () {
      clearTimeout(state.saveTimer);
      await queueStructureSave();
      return api('/api/elearning/expeditions/' + encodeURIComponent(expeditionId) + '/participant-view');
    },
    // What the participant does on the phone holds for the other size of the preview as well.
    consent: function () { return state.previewConsent; },
    appearance: function () { return state.previewAppearance; },
    onConsent: function (choice) { state.previewConsent = choice; },
    joined: function () { return state.previewJoined; },
    onJoin: function () { state.previewJoined = true; },
    onPosition: function (where) {
      state.previewPos = Object.assign({}, state.previewPos, { view: where.view, modIdx: where.moduleIndex, stepIdx: where.stepIndex });
    },
    onKey: function (event) { previewKey(event); },
  });

  // What "Vorige" and "Volgende" do on the page the preview shows now; the arrow keys do the same.
  var previewTurn = { prev: null, next: null };

  /* ---- Academy: the course type decides what the preview offers ----
     A course people follow on their own is previewed on a laptop and a phone, from its start page to its closing
     page. A presentation is previewed on the beamer and on the phones in the room, from the waiting screen to the
     closing screen, in the presenter's order. A course for both offers both, with a switch. The sizes of one
     situation share what the participant did: the consent, joining the session and the page they are on. */
  var SITUATIONS = { elearning: ['zelf'], presentation: ['live'], hybrid: ['zelf', 'live'] };
  var SITUATION_SIZES = { zelf: ['desktop', 'mobile'], live: ['beamer', 'mobile'] };
  // The situation and the size last chosen for each are remembered for this course in this tab, for example
  // after a visit to the course page.
  var PREVIEW_CHOICE = 'xped-preview:' + expeditionId;
  try {
    var savedChoice = JSON.parse(sessionStorage.getItem(PREVIEW_CHOICE) || 'null') || {};
    if (SITUATION_SIZES[savedChoice.situation]) state.previewSituation = savedChoice.situation;
    Object.keys(SITUATION_SIZES).forEach(function (situation) {
      if (SITUATION_SIZES[situation].indexOf((savedChoice.sizes || {})[situation]) >= 0) state.previewViewports[situation] = savedChoice.sizes[situation];
    });
  } catch (_) { /* Session storage is optional. */ }
  function rememberPreviewChoice() {
    try { sessionStorage.setItem(PREVIEW_CHOICE, JSON.stringify({ situation: state.previewSituation, sizes: state.previewViewports })); } catch (_) { /* optional */ }
  }
  function previewSituations() {
    return SITUATIONS[state.exp && state.exp.deliveryMode] || SITUATIONS.elearning;
  }
  // Whether people meet this course on their own ('zelf') or in a presentation ('live'). Lecture Processor has both.
  function courseHas(situation) {
    return !academyUi || !state.exp || previewSituations().indexOf(situation) >= 0;
  }
  function previewSituation() {
    if (!academyUi) return 'zelf';
    var offered = previewSituations();
    if (offered.indexOf(state.previewSituation) < 0) state.previewSituation = offered[0];
    return state.previewSituation;
  }
  // The size shown is the one last chosen for this situation, or its first.
  function syncPreviewSituation() {
    var sizes = SITUATION_SIZES[previewSituation()];
    var wanted = state.previewViewports[previewSituation()];
    state.previewViewport = sizes.indexOf(wanted) >= 0 ? wanted : sizes[0];
  }
  function hasGroupResults() {
    return (state.exp.modules || []).some(function (mod) {
      return mod.visibleToLearners !== false && (mod.steps || []).some(function (step) {
        return (step.blocks || []).some(function (block) { return block.settings && block.settings.showPeerResults; });
      });
    });
  }
  // Only the choices that apply: the situations of this type, their sizes, and the switches that change something.
  function updatePreviewControls() {
    var situation = previewSituation();
    var offered = previewSituations();
    var section = document.getElementById('el-mode-preview');
    section.dataset.situation = situation;
    // The type says which situations follow, also before the switch between them.
    var kind = document.getElementById('el-pv-kind');
    var type = SITUATIONS[state.exp.deliveryMode] ? state.exp.deliveryMode : 'elearning';
    kind.hidden = false;
    kind.dataset.kind = type;
    kind.textContent = { elearning: uiText('kind.elearning'), presentation: uiText('kind.presentation'), hybrid: uiText('kind.hybrid') }[type];
    document.getElementById('el-pv-situation').hidden = offered.length < 2;
    document.querySelectorAll('#el-pv-situation [data-situation]').forEach(function (button) {
      var on = button.dataset.situation === situation;
      button.classList.toggle('is-active', on);
      button.setAttribute('aria-pressed', String(on));
    });
    [['el-pv-desktop', 'desktop'], ['el-pv-mobile', 'mobile'], ['el-pv-beamer', 'beamer']].forEach(function (pair) {
      var button = document.getElementById(pair[0]);
      var shown = SITUATION_SIZES[situation].indexOf(pair[1]) >= 0;
      button.hidden = button.disabled = !shown;
      button.classList.toggle('is-active', state.previewViewport === pair[1]);
      button.setAttribute('aria-pressed', String(state.previewViewport === pair[1]));
    });
    // Light and dark are the participant's page; the beamer and the phone in the room have one look, whatever was
    // chosen for a course followed on its own.
    document.getElementById('el-pv-look').hidden = situation !== 'zelf';
    previewContainerEl.dataset.learnerAppearance = situation === 'zelf' ? state.previewAppearance : 'light';
    document.querySelector('.el-pv-peer-toggle').hidden = situation !== 'zelf' || state.previewViewport !== 'desktop' || !hasGroupResults();
    previewContainerEl.classList.toggle('is-beamer', state.previewViewport === 'beamer');
  }
  // Where the participant went in the phone, unless a page was chosen above the preview since.
  function adoptPhonePosition() {
    var fresh = state.previewPosFresh;
    state.previewPosFresh = false;
    var where = phoneView && phoneView.position();
    if (fresh || !where) return;
    state.previewPos = Object.assign({}, state.previewPos, { view: where.view, modIdx: where.moduleIndex, stepIdx: where.stepIndex, navHistory: [] });
  }
  // The address the participant's browser shows: the join page in the room, the course's own link on their own.
  function participantAddress(situation) {
    if (situation === 'live') return location.host + '/doe-mee';
    var token = state.exp.share && state.exp.share.token;
    return location.host + (token ? (window.Xped && window.Xped.learnerPath ? window.Xped.learnerPath(token) : '/start/' + encodeURIComponent(token)) : '/start');
  }

  // The participant's answer to the consent question. In the Academy the laptop and the phone share it.
  function previewConsentChoice() {
    return academyUi ? state.previewConsent : state.previewPos.consent;
  }

  function updatePreviewWidth() {
    var narrow = window.matchMedia('(max-width: 720px)').matches;
    var simulatePhone = state.previewViewport === 'mobile' && !narrow;
    var phoneWidth = simulatePhone || (academyUi && narrow);
    if (academyUi && pvMob) pvMob.parentNode.hidden = narrow;
    previewContainerEl.classList.toggle('is-mobile', simulatePhone && !phoneView);
    previewContainerEl.classList.toggle('is-phone', simulatePhone && !!phoneView);
    previewContainerEl.setAttribute('aria-label', state.previewViewport === 'beamer' ? uiText('Learner preview on the beamer')
      : phoneWidth ? uiText('Learner preview at phone width') : academyUi ? uiText('preview.laptopLabel') : uiText('Learner preview at available width'));
    return simulatePhone;
  }

  function renderPreviewMode() {
    if (!state.exp) return;
    previewStageBar?.querySelector('.el-motion-button')?.remove();
    var course = academyUi ? window.XpedTranslation.preview(state.exp) : state.exp;
    var pLang = state.previewLang || state.editLang;
    var defLang = course.defaultLanguage || 'nl';
    if (academyUi) {
      adoptPhonePosition();
      syncPreviewSituation();
      updatePreviewControls();
    }
    var live = academyUi && previewSituation() === 'live';
    previewContainerEl.lang = pLang;
    previewContainerEl.setAttribute('data-xped-theme', (course.theme && course.theme.preset) || 'xped-warm-sand');
    var simulatePhone = updatePreviewWidth();
    previewContainerEl.textContent = '';
    var visibleMods = (course.modules || []).filter(function (m) { return m.visibleToLearners !== false; });
    previewTurn = { prev: null, next: null };
    if (phoneView) phoneView.hide();
    if (simulatePhone && phoneView) {
      previewTurn = { prev: function () { phoneView.turn(-1); }, next: function () { phoneView.turn(1); } };
      var shown = visibleMods[state.previewPos.modIdx] && visibleMods[state.previewPos.modIdx].steps[state.previewPos.stepIdx];
      phoneView.show({
        situation: previewSituation(),
        view: ['start', 'summary'].includes(state.previewPos.view) ? state.previewPos.view : 'step',
        stepId: shown && shown.id,
        address: participantAddress(previewSituation()),
        appearance: state.previewAppearance,
      })
        .catch(function () {
          var notice = document.createElement('div');
          notice.className = 'ac-notice';
          notice.dataset.tone = 'error';
          notice.setAttribute('role', 'alert');
          var message = document.createElement('p');
          message.className = 'ac-notice-text';
          message.textContent = uiText('phonePreview.failed');
          var actions = document.createElement('div');
          actions.className = 'ac-notice-actions';
          var retry = document.createElement('button');
          retry.type = 'button';
          retry.className = 'el-btn el-btn-sm';
          retry.textContent = uiText('Retry');
          retry.addEventListener('click', renderPreviewMode);
          actions.appendChild(retry);
          notice.append(message, actions);
          previewContainerEl.replaceChildren(notice);
        });
      return;
    }
    if (live) {
      renderLivePreview(course, visibleMods, pLang);
      return;
    }

    if (state.previewPos.view === 'start' || !visibleMods.length) {
      var startRoute = function () {
        state.previewPos.view = 'step';
        state.previewPos.modIdx = 0;
        state.previewPos.stepIdx = 0;
        state.previewPos.navDir = 'next';
        state.previewPos.navHistory = [];
        renderPreviewMode();
      };
      if (visibleMods.length) previewTurn.next = startRoute;
      RouteMap.renderStartPage(previewContainerEl, {
        exp: course,
        lang: pLang,
        editable: false,
        completedModuleIds: state.previewPos.completedIds || [],
        assetUrl: assetUrl, setMediaSource: setMediaSource,
        onStart: startRoute,
        onSelectModule: function (_m, idx) {
          state.previewPos.view = 'step';
          state.previewPos.modIdx = idx;
          state.previewPos.stepIdx = 0;
          state.previewPos.navDir = 'next';
          state.previewPos.navHistory = [];
          renderPreviewMode();
        },
      });
      return;
    }

    var share = course.share || {};
    // Before the first step, as in the participant's own page; in the Academy once for the laptop and the phone.
    if (state.previewPos.view === 'step' && share.collectResponses && !previewConsentChoice()) {
      RouteMap.renderConsent(previewContainerEl, pLang, visibleMods, { ...share, activeTimeDisclosure: !!academyUi }, function (choice) {
        if (academyUi) state.previewConsent = choice;
        else state.previewPos.consent = choice;
        renderPreviewMode();
      });
      return;
    }

    // UX-070: Real completion summary view at the end of Preview
    if (state.previewPos.view === 'summary') {
      // Back from the closing page is the last step of the route.
      var lastModIdx = visibleMods.map(function (m) { return (m.steps || []).length > 0; }).lastIndexOf(true);
      if (lastModIdx >= 0) {
        previewTurn.prev = function () {
          state.previewPos.view = 'step';
          state.previewPos.modIdx = lastModIdx;
          state.previewPos.stepIdx = visibleMods[lastModIdx].steps.length - 1;
          state.previewPos.navDir = 'prev';
          renderPreviewMode();
        };
      }
      var sumCard = RouteMap.renderSummaryCard(course, state.previewPos.answers, pLang);
      sumCard.classList.add('anim-next');
      var sNav = document.createElement('div');
      sNav.className = 'el-player-nav';
      var sStart = document.createElement('button');
      sStart.type = 'button';
      sStart.className = 'xped-btn xped-btn-sun';
      sStart.textContent = Model.ui(pLang, 'restart');
      sStart.addEventListener('click', function () {
        state.previewPos.view = 'start';
        renderPreviewMode();
      });
      var sReplay = document.createElement('button');
      sReplay.type = 'button';
      sReplay.className = 'xped-btn xped-btn-secondary';
      sReplay.textContent = Model.ui(pLang, 'replayFresh');
      sReplay.addEventListener('click', function () {
        state.previewPos = { view: 'start', modIdx: 0, stepIdx: 0, navDir: 'next', navHistory: [], answers: {}, completedIds: [] };
        renderPreviewMode();
      });
      sNav.append(sReplay, sStart);
      sumCard.appendChild(sNav);
      previewContainerEl.appendChild(sumCard);

      if (share.collectResponses && share.collectPilotFeedback && previewConsentChoice() !== 'private') {
        if (academyUi) {
          window.XpedParticipantFeedback.attach(sumCard, sNav, {
            lang: pLang, startPage: course.startPage, sent: state.previewPos.pilotSent,
            loc: function (field) { return Model.getLocalized(field, pLang, defLang); },
            onSent: function () { state.previewPos.pilotSent = true; },
          });
          return;
        }
        var pilot = document.createElement('section');
        pilot.className = 'el-pilot-card';
        var ph2 = document.createElement('h2');
        ph2.textContent = Model.ui(pLang, 'pilotTitle');
        pilot.appendChild(ph2);
        if (state.previewPos.pilotSent) {
          var thx = document.createElement('p');
          thx.setAttribute('role', 'status');
          thx.textContent = Model.ui(pLang, 'pilotThanks');
          pilot.appendChild(thx);
        } else {
          var pvScores = { clarity: 0, engagement: 0 };
          function addPreviewRating(labelText, key) {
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
                pvScores[key] = n;
                Array.prototype.forEach.call(row.children, function (button, index) {
                  button.classList.toggle('is-selected', index + 1 === n);
                  button.setAttribute('aria-pressed', String(index + 1 === n));
                });
              });
              row.appendChild(rb);
            });
            pilot.appendChild(row);
          }
          addPreviewRating(Model.ui(pLang, 'pilotClarity'), 'clarity');
          addPreviewRating(Model.ui(pLang, 'pilotEngagement'), 'engagement');
          var pvTa = document.createElement('textarea');
          pvTa.className = 'xped-textarea';
          pvTa.rows = 3;
          pvTa.placeholder = Model.ui(pLang, 'pilotComment');
          pvTa.setAttribute('aria-label', pvTa.placeholder);
          pilot.appendChild(pvTa);
          var pvSubmit = document.createElement('button');
          pvSubmit.type = 'button';
          pvSubmit.className = 'xped-btn xped-btn-primary el-pilot-submit';
          pvSubmit.textContent = Model.ui(pLang, 'pilotSubmit');
          pvSubmit.addEventListener('click', function () {
            state.previewPos.pilotSent = true;
            renderPreviewMode();
          });
          pilot.appendChild(pvSubmit);
        }
        previewContainerEl.appendChild(pilot);
      }
      return;
    }

    var mod = visibleMods[state.previewPos.modIdx] || visibleMods[0];
    if (state.previewPos.view === 'milestone') {
      var mCard = document.createElement('div');
      mCard.className = 'xped-card domain-accent-' + (mod.domain || 'general') + ' anim-next el-milestone-preview';
      var mh = document.createElement('h1');
      mh.className = 'xped-step-title';
      mh.textContent = Model.ui(pLang, 'milestoneTitle');
      var mp = document.createElement('p');
      mp.textContent = Model.getLocalized(mod.milestoneMessage, pLang, defLang) || Model.getLocalized(mod.title, pLang, defLang);
      var mBtn = document.createElement('button');
      mBtn.type = 'button';
      mBtn.className = 'xped-btn xped-btn-sun';
      mBtn.textContent = Model.ui(pLang, 'milestoneNext');
      mBtn.addEventListener('click', function () {
        state.previewPos.navHistory.push({ modIdx: state.previewPos.modIdx, stepIdx: state.previewPos.stepIdx });
        state.previewPos.modIdx += 1;
        state.previewPos.stepIdx = 0;
        state.previewPos.navDir = 'next';
        state.previewPos.view = 'step';
        renderPreviewMode();
      });
      mCard.append(mh, mp, mBtn);
      previewContainerEl.appendChild(mCard);
      previewTurn = {
        prev: function () {
          state.previewPos.view = 'step';
          state.previewPos.navDir = 'prev';
          renderPreviewMode();
        },
        next: function () { mBtn.click(); },
      };
      return;
    }

    var step = (mod.steps || [])[state.previewPos.stepIdx] || (mod.steps || [])[0];
    if (!step) { state.previewPos.view = 'start'; renderPreviewMode(); return; }

    var pvDomain = Model.effectiveStepDomain(mod, step);
    // UX-072: Directional animation anim-next vs anim-prev
    var card = document.createElement('div');
    card.className = 'xped-card domain-accent-' + pvDomain + (state.previewPos.navDir === 'prev' ? ' anim-prev' : ' anim-next');

    // UX-078: Station & step breadcrumb inside Preview matching live Player
    var pvKicker = document.createElement('div');
    pvKicker.className = 'xped-step-kicker-row';
    var pvCrumb = document.createElement('span');
    pvCrumb.className = 'xped-step-crumb';
    var pvDot = document.createElement('span');
    pvDot.className = 'xped-domain-dot domain-' + pvDomain;
    pvCrumb.append(pvDot, document.createTextNode(Model.getLocalized(mod.title, pLang, defLang) || (uiText('Station ') + (state.previewPos.modIdx + 1))));
    pvKicker.appendChild(pvCrumb);
    {
      var pvSegs = document.createElement('span');
      pvSegs.textContent = Model.ui(pLang, 'stepOf', { cur: state.previewPos.stepIdx + 1, total: mod.steps.length });
      pvKicker.appendChild(pvSegs);
    }
    card.appendChild(pvKicker);

    var h1 = document.createElement('h1');
    h1.className = 'xped-step-title';
    var stTitle = Model.getLocalized(step.title, pLang, defLang);
    h1.textContent = stTitle;
    card.appendChild(h1);

    var interactiveTypes = { mcq: 1, myth_fact: 1, scale: 1, reflection: 1, wordcloud: 1, ranking: 1, hotspot: 1, balance_scale: 1, mini_plan: 1, image_choice: 1, profile_form: 1 };
    function hasAnyPreviewAnswer() {
      return (step.blocks || []).some(function (b) {
        return interactiveTypes[b.type] && Model.hasMeaningfulAnswer(state.previewPos.answers[b.id]);
      });
    }
    var stepHasAnswered = hasAnyPreviewAnswer();
    var planNavigation = [];

    var stack = document.createElement('div');
    stack.className = 'xped-blocks-stack';
    (step.blocks || []).forEach(function (blk) {
      stack.appendChild(Blocks.renderBlock(blk, {
        lang: pLang,
        defaultLang: defLang,
        stepTitle: stTitle,
        interactive: true,
        stepHasAnswered: stepHasAnswered,
        answers: state.previewPos.answers,
        registerPlanNavigation: plan => planNavigation.push(plan),
        collectResponses: previewConsentChoice() === 'share',
        sharedAnswer: previewConsentChoice() !== 'private' && share.collectResponses && share.showPeerResults && blk.settings && blk.settings.showPeerResults,
        fetchAggregate: (state.previewSamplePeers || (share.collectResponses && share.showPeerResults)) ? function () { return mockPreviewAggregate(blk); } : null,
        onAnswer: function (bid, val) {
          state.previewPos.answers[bid] = val;
          if (planNavigation.length) updateNextLabel();
          var nowAns = hasAnyPreviewAnswer();
          stack.querySelectorAll('[data-reveal-after="1"]').forEach(function (node) {
            node.classList.toggle('xped-reveal-locked', !nowAns);
            node.classList.toggle('xped-reveal-unlocked', nowAns);
          });
        },
        assetUrl: assetUrl, setMediaSource: setMediaSource,
        combineSources: true,
      }));
    });
    stack.appendChild(Blocks.renderStepSources(step.blocks, {
      lang: pLang, defaultLang: defLang, interactive: true, stepHasAnswered: stepHasAnswered,
    }));
    card.appendChild(stack);

    var nav = document.createElement('div');
    nav.className = 'el-player-nav';
    var prevBtn = document.createElement('button');
    prevBtn.type = 'button';
    prevBtn.className = 'xped-btn xped-btn-secondary';
    prevBtn.appendChild(Icons.icon('arrowLeft', 16));
    prevBtn.appendChild(document.createTextNode(Model.ui(pLang, 'back')));
    prevBtn.addEventListener('click', function () {
      var review = planNavigation.slice().reverse().find(plan => plan.reviewing());
      if (review) return review.back();
      state.previewPos.navDir = 'prev';
      // UX-071: Branching-aware back history stack
      if (state.previewPos.navHistory && state.previewPos.navHistory.length) {
        var backTo = state.previewPos.navHistory.pop();
        state.previewPos.modIdx = backTo.modIdx;
        state.previewPos.stepIdx = backTo.stepIdx;
        state.previewPos.view = 'step';
      } else if (state.previewPos.stepIdx > 0) {
        state.previewPos.stepIdx -= 1;
      } else if (state.previewPos.modIdx > 0) {
        state.previewPos.modIdx -= 1;
        state.previewPos.stepIdx = Math.max(0, (visibleMods[state.previewPos.modIdx].steps || []).length - 1);
      } else {
        state.previewPos.view = 'start';
      }
      renderPreviewMode();
    });

    var isLastStep = state.previewPos.stepIdx >= (mod.steps || []).length - 1;
    var isLastMod = state.previewPos.modIdx >= visibleMods.length - 1;
    var nextBtn = document.createElement('button');
    nextBtn.type = 'button';
    nextBtn.className = 'xped-btn xped-btn-primary';
    var nextLabel = document.createTextNode('');
    function updateNextLabel() {
      var finish = isLastMod && isLastStep && !planNavigation.some(plan => plan.canAdvance());
      nextLabel.textContent = Model.ui(pLang, finish ? 'finish' : 'next');
    }
    updateNextLabel();
    nextBtn.appendChild(nextLabel);
    nextBtn.appendChild(Icons.icon('arrowRight', 16));
    nextBtn.addEventListener('click', function () {
      var selection = planNavigation.find(plan => plan.canAdvance());
      if (selection) return selection.next();
      state.previewPos.navDir = 'next';
      state.previewPos.navHistory = state.previewPos.navHistory || [];
      var jump = evalPreviewBranching(mod, step);
      if (jump >= 0 && jump !== state.previewPos.stepIdx) {
        state.previewPos.navHistory.push({ modIdx: state.previewPos.modIdx, stepIdx: state.previewPos.stepIdx });
        state.previewPos.stepIdx = jump;
      } else if (!isLastStep) {
        state.previewPos.navHistory.push({ modIdx: state.previewPos.modIdx, stepIdx: state.previewPos.stepIdx });
        state.previewPos.stepIdx += 1;
      } else {
        if ((state.previewPos.completedIds || []).indexOf(mod.id) < 0) {
          state.previewPos.completedIds.push(mod.id);
        }
        if (!isLastMod) {
          state.previewPos.view = 'milestone';
        } else {
          state.previewPos.view = 'summary';
        }
      }
      renderPreviewMode();
    });
    // The arrow keys use these buttons.
    previewTurn = { prev: function () { prevBtn.click(); }, next: function () { nextBtn.click(); } };
    nav.appendChild(prevBtn);
    nav.appendChild(nextBtn);
    card.appendChild(nav);
    previewContainerEl.appendChild(card);

    if (share.collectResponses && share.allowStepComments && previewConsentChoice() !== 'private') {
      if (academyUi) {
        card.insertBefore(window.XpedParticipantFeedback.comment({ lang: pLang }), nav);
        return;
      }
      var revWrap = document.createElement('div');
      revWrap.className = 'el-review-wrap el-no-print';
      var revBtn = document.createElement('button');
      revBtn.type = 'button';
      revBtn.className = 'xped-btn xped-btn-ghost';
      revBtn.appendChild(Icons.icon('messageCircle', 16));
      revBtn.appendChild(document.createTextNode(Model.ui(pLang, 'stepCommentBtn')));
      revBtn.setAttribute('aria-expanded', 'false');
      var revPanel = document.createElement('div');
      revPanel.className = 'el-review-panel';
      revPanel.hidden = true;
      var revTitle = document.createElement('strong');
      revTitle.textContent = Model.ui(pLang, 'stepCommentTitle');
      var revTa = document.createElement('textarea');
      revTa.className = 'xped-textarea';
      revTa.rows = 3;
      revTa.maxLength = 1200;
      revTa.placeholder = Model.ui(pLang, 'stepCommentPlaceholder');
      revTa.setAttribute('aria-label', revTitle.textContent);
      var revRow = document.createElement('div');
      revRow.className = 'el-btn-row';
      var revSend = document.createElement('button');
      revSend.type = 'button';
      revSend.className = 'xped-btn xped-btn-primary';
      revSend.textContent = Model.ui(pLang, 'stepCommentSend');
      var revStat = document.createElement('span');
      revStat.className = 'xped-caption';
      revStat.setAttribute('role', 'status');
      revRow.append(revSend, revStat);
      revPanel.append(revTitle, revTa, revRow);
      revBtn.addEventListener('click', function () {
        revPanel.hidden = !revPanel.hidden;
        revBtn.setAttribute('aria-expanded', String(!revPanel.hidden));
        if (!revPanel.hidden) revTa.focus();
      });
      revSend.addEventListener('click', function () {
        if (!revTa.value.trim()) return;
        revTa.value = '';
        revStat.textContent = Model.ui(pLang, 'stepCommentSent');
      });
      revWrap.append(revBtn, revPanel);
      previewContainerEl.appendChild(revWrap);
    }
  }

  /* ---- Visual Block Picker Dialog with Live Preview & Localized Search Aliases (UX-101..104) ---- */
  var BLOCK_ICONS = {
    richtext: 'type',
    video: 'video',
    image: 'image',
    audio: 'sliders',
    callout: 'spark',
    story: 'messageCircle',
    sources: 'book',
    mcq: 'checkCircle',
    myth_fact: 'xCircle',
    scale: 'sliders',
    reflection: 'note',
    wordcloud: 'spark',
    ranking: 'list',
    hotspot: 'map',
    balance_scale: 'scale',
    bps_triad: 'compass',
    mini_plan: 'check',
    custom_visual: 'wand',
    stat_highlight: 'spark',
    image_choice: 'image',
    image_cards: 'image',
    profile_form: 'list',
    data_table: 'chart',
    statement_flip: 'refresh',
  };

  var pickerItem = null;
  var pickerCategory = 'all';

  var percentageChart = { type: 'custom_visual', preset: 'percentage', category: 'explain',
    label: uiText('Percentage chart'), desc: uiText('Show a percentage with a bar, a caption and its source.'),
    aliases: ['percentage', 'procent', 'prozent', 'balk', 'grafiek', 'chart', 'grafik'] };

  // The established percentage chart stays the first match when a search also finds the stat highlight.
  var baseCatalog = Model.BLOCK_CATALOG.filter(function (b) { return academyUi || !b.academyOnly; });
  if (academyUi) {
    var planIndex = baseCatalog.findIndex(function (item) { return item.type === 'mini_plan'; });
    baseCatalog.splice(planIndex + 1, 0, {
      type: 'mini_plan', category: 'pain_tools', pickerKey: 'mini_plan_v2', planVersion: 2,
      label: uiText('Personal Mini-Plan') + ' 2.0', desc: uiText('planEditor.description'),
      aliases: baseCatalog[planIndex].aliases.concat(['vervolgvragen', 'zusatzfragen']),
    });
  }
  var statIndex = baseCatalog.findIndex(function (b) { return b.type === 'stat_highlight'; });
  baseCatalog.splice(statIndex < 0 ? baseCatalog.length : statIndex, 0, percentageChart);
  // Owners can also switch on the learner feedback features from the picker. They change
  // sharing settings instead of adding a block, so they get their own category.
  var participationCategory = { key: 'act', label: uiText('Participants & feedback') };
  var pickerCatalog = baseCatalog.concat([
    {
      type: 'story',
      preset: '__pilot_feedback',
      category: 'act',
      ownerOnly: true,
      shareFlag: 'collectPilotFeedback',
      label: uiText('builder.collectPilotFeedback'),
      desc: uiText('Add a 1–5 clarity & engagement feedback card to the completion page and auto-enable response collection.'),
      aliases: ['feedback', 'pilot', 'evaluatie', 'beoordeling', 'duidelijkheid', 'betrokkenheid', 'bewertung'],
    },
    {
      type: 'story',
      preset: '__step_comments',
      category: 'act',
      ownerOnly: true,
      shareFlag: 'allowStepComments',
      label: uiText('builder.allowStepComments'),
      desc: uiText('Let learners leave a comment on every step and auto-enable response collection.'),
      aliases: ['opmerking', 'opmerkingen', 'comment', 'comments', 'notitie', 'kommentar', 'review'],
    },
  ]);
  if (!academyUi) {
    pickerCatalog.push({ type: 'custom_visual', preset: 'breathing-circle', category: 'pain_tools',
      label: uiText('Guided breathing'), desc: uiText('A gently expanding circle for a paced breathing exercise.'),
      aliases: [uiText('breathing visual'), 'ademcirkel', 'ademhaling', 'atemübung', 'atemkreis'] });
  }

  function pickerItemAvailable(item) {
    if (item.ownerOnly && state.role !== 'owner') return false;
    if (!item.shareFlag) return true;
    var share = (state.exp && state.exp.share) || {};
    return !(share.collectResponses && share[item.shareFlag]);
  }

  function pickerCategories() {
    var categories = (Model.BLOCK_CATEGORIES || []).slice();
    if (pickerCatalog.some(function (b) { return b.category === participationCategory.key && pickerItemAvailable(b); })) {
      categories.push(participationCategory);
    }
    return categories;
  }

  function createPickerBlock(item) {
    var block = Model.createBlock(item.type, item);
    if (academyUi && item.type === 'scale') {
      block.data.minLabel = stationText('builder.station.disagree');
      block.data.maxLabel = stationText('builder.station.agree');
    }
    if (academyUi && item.type === 'callout') block.data.title = stationText('builder.station.insight');
    if (academyUi && item.type === 'mcq') {
      var lang = state.exp.defaultLanguage === 'de' ? 'de' : 'nl';
      block.data.options.forEach(function (option, index) {
        option.label = Model.setLocalized(null, lang, stationWords[lang]['Option '] + (index + 1));
      });
    }
    if (item.preset) block.data.preset = item.preset;
    if (item.preset === 'percentage') {
      block.data.percentage = 50;
      block.data.title = Model.loc('Onderzoeksresultaat', 'Study result', 'Studienergebnis');
      block.data.citation = Model.loc('', '', '');
      block.data.alt = Model.loc('', '', '');
      block.data.agentBrief = '';
      block.data.slotId = '';
    }
    return block;
  }

  function renderPickerPreview(item) {
    pickerItem = Object.assign({}, item);
    var blockType = item.type;
    var add = document.getElementById('el-picker-insert');
    add.disabled = false;
    add.textContent = (item.shareFlag ? uiText('builder.enablePrefix') : uiText('Add ')) + item.label;
    document.getElementById('el-picker-preview-heading').textContent = item.label;
    document.querySelectorAll('#el-picker-body [data-picker-key]').forEach(function (button) {
      button.setAttribute('aria-pressed', String(button.dataset.pickerKey === (item.pickerKey || item.preset || item.type)));
    });
    var previewEl = document.getElementById('el-picker-preview');
    if (!previewEl) return;
    previewEl.textContent = '';
    if (item.preset === '__pilot_feedback') {
      document.getElementById('el-picker-custom-option').hidden = true;
      var pLangMock = state.editLang || 'nl';
      var mockPilot = document.createElement('section');
      mockPilot.className = 'el-pilot-card';
      var mh = document.createElement('h2');
      mh.textContent = Model.ui(pLangMock, 'pilotTitle');
      var mLab = document.createElement('p');
      mLab.className = 'el-rating-label';
      mLab.textContent = Model.ui(pLangMock, 'pilotClarity');
      var mRow = document.createElement('div');
      mRow.className = 'el-rating-row';
      [1, 2, 3, 4, 5].forEach(function (n) {
        var b = document.createElement('span');
        b.className = 'el-rating-btn' + (n === 4 ? ' is-selected' : '');
        b.textContent = String(n);
        mRow.appendChild(b);
      });
      var mNote = document.createElement('p');
      mNote.className = 'xped-caption';
      mNote.textContent = Model.ui(pLangMock, 'pilotComment');
      mockPilot.append(mh, mLab, mRow, mNote);
      mockPilot.inert = true;
      previewEl.appendChild(mockPilot);
      return;
    }
    if (item.preset === '__step_comments') {
      document.getElementById('el-picker-custom-option').hidden = true;
      var cLangMock = state.editLang || 'nl';
      var mockPanel = document.createElement('div');
      mockPanel.className = 'el-review-panel';
      var ct = document.createElement('strong');
      ct.textContent = Model.ui(cLangMock, 'stepCommentTitle');
      var cp = document.createElement('p');
      cp.className = 'xped-caption';
      cp.textContent = Model.ui(cLangMock, 'stepCommentPlaceholder');
      mockPanel.append(ct, cp);
      mockPanel.inert = true;
      previewEl.appendChild(mockPanel);
      return;
    }
    var sample = createPickerBlock(item);
    var customOption = document.getElementById('el-picker-custom-option');
    customOption.hidden = blockType !== 'mini_plan';
    if (blockType === 'mini_plan') {
      var option = customOption.querySelector('input');
      option.checked = sample.data.allowCustom;
      option.onchange = function () {
        pickerItem.allowCustom = option.checked;
        var inputRow = previewEl.querySelector('.xped-input-actions');
        if (inputRow) inputRow.hidden = !option.checked;
      };
    }
    if (blockType === 'richtext') {
      sample.data.heading = Model.loc('Wat gebeurt er in het zenuwstelsel?', 'What happens in the nervous system?', "Was passiert im Nervensystem?");
      sample.data.body = Model.loc('Pijn is een **beschermingssignaal** dat je lichaam waarschuwt.', 'Pain is a **protective signal** from your nervous system.', "Schmerz ist ein **Schutzsignal**, mit dem Ihr Körper Sie warnt.");
    } else if (blockType === 'video' || blockType === 'audio') {
      var vBox = document.createElement('div');
      vBox.className = 'xped-picker-media-mock';
      var isAudio = blockType === 'audio';
      vBox.appendChild(Icons.icon(isAudio ? 'audio' : 'video', 22));
      var vTitle = document.createElement('strong');
      vTitle.textContent = isAudio ? uiText('Guided listening exercise') : uiText('Short explainer clip');
      var vCap = document.createElement('span');
      vCap.className = 'xped-caption';
      vCap.textContent = isAudio ? uiText('0:00 / 2:00  ·  Audio recording') : uiText('0:15 – 2:30  ·  YouTube or Vimeo');
      vBox.append(vTitle, vCap);
      previewEl.appendChild(vBox);
      return;
    } else if (blockType === 'image') {
      sample.data.media = { kind: 'xped', assetId: '', staticPath: '/static/images/xped/xped-wandelaar-met-kaart.png' };
      sample.data.caption = Model.loc('Stap voor stap op ontdekkingstocht', 'Step by step on your journey', "Schritt für Schritt auf Entdeckungstour");
    } else if (blockType === 'callout') {
      sample.data.title = Model.loc('Goed om te onthouden', 'Key takeaway', "Gut zu wissen");
      sample.data.body = Model.loc('Pijn is altijd echt — ook als weefsel al hersteld is.', 'Pain is always real — even after tissue has healed.', "Schmerz ist immer real, auch wenn das Gewebe bereits verheilt ist.");
    } else if (blockType === 'story') {
      sample.data.speakerName = 'Inge';
      sample.data.quote = Model.loc('Toen ik begreep hoe het alarmsysteem werkt, durfde ik weer rustig te wandelen.', 'Once I understood the alarm system, I felt safe walking gently again.', "Als ich das Alarmsystem verstanden hatte, traute ich mich wieder, in Ruhe spazieren zu gehen.");
    } else if (blockType === 'myth_fact') {
      sample.data.statement = Model.loc('Aanhoudende pijn betekent altijd nieuwe weefselschade.', 'Persistent pain always means new tissue damage.', "Anhaltender Schmerz bedeutet immer, dass Gewebe erneut geschädigt wurde.");
    } else if (blockType === 'mcq') {
      sample.data.question = Model.loc('Wat helpt jou op een moeilijke dag?', 'What helps you most on a tough day?', "Was hilft Ihnen an einem schwierigen Tag?");
    } else if (blockType === 'scale') {
      sample.data.question = Model.loc('Hoeveel vertrouwen heb je om rustig te bewegen?', 'How confident do you feel moving gently?', "Wie zuversichtlich sind Sie, sich behutsam zu bewegen?");
    } else if (blockType === 'reflection') {
      sample.data.prompt = Model.loc('Welke gedachte neem je mee uit dit station?', 'What thought will you take away from this station?', "Welchen Gedanken nehmen Sie aus dieser Station mit?");
    } else if (blockType === 'wordcloud') {
      sample.data.question = Model.loc('Welke woorden passen bij pijn voor jou?', 'Which words come to mind about pain?', "Welche Wörter verbinden Sie mit Schmerz?");
    } else if (blockType === 'ranking') {
      sample.data.question = Model.loc('Zet op volgorde wat jou het meest helpt', 'Order what helps you most', "Ordnen Sie danach, was Ihnen am meisten hilft.");
    } else if (blockType === 'hotspot') {
      sample.data.question = Model.loc('Tik op een punt op de afbeelding', 'Tap a point on the diagram', "Tippen Sie auf einen Punkt im Bild.");
      sample.data.media = { kind: 'xped', assetId: '', staticPath: '/static/images/xped/xped-brein-mascotte-met-gloeilamp.png' };
    } else if (blockType === 'sources') {
      sample.data.items = [{ id: 'src_prev', citation: Model.loc('Moseley GL & Butler DS. Explain Pain Supercharged (2017).', 'Moseley GL & Butler DS. Explain Pain Supercharged (2017).', "Moseley GL & Butler DS. Explain Pain Supercharged (2017)."), url: '10.1016/j.jpain.2015.05.005' }];
    } else if (blockType === 'stat_highlight') {
      sample.data.value = '37%';
      sample.data.percent = 37;
      sample.data.tone = 'bio';
      sample.data.headline = Model.loc('van de 20-jarigen zonder rugpijn heeft slijtage op een MRI', 'of 20-year-olds without back pain show disc degeneration on MRI', 'der 20-Jährigen ohne Rückenschmerzen zeigen Verschleiß im MRT');
      sample.data.caption = Model.loc('Een foto vertelt niet of iemand pijn heeft.', 'A scan does not tell whether someone feels pain.', 'Ein Bild sagt nicht aus, ob jemand Schmerzen hat.');
      sample.data.sourceLabel = Model.loc('Brinjikji et al., AJNR 2015', 'Brinjikji et al., AJNR 2015', 'Brinjikji et al., AJNR 2015');
    }
    var rendered = Blocks.renderBlock(sample, {
      lang: state.editLang,
      defaultLang: (state.exp && state.exp.defaultLanguage) || 'nl',
      interactive: false,
      editable: false,
      assetUrl: assetUrl,
      setMediaSource: setMediaSource,
    });
    if (rendered) {
      rendered.inert = true;
      if (academyUi && (blockType === 'image_cards' || blockType === 'image_choice')) {
        rendered.querySelectorAll('.xped-picture-art:empty').forEach(function (slot) {
          slot.appendChild(Icons.icon('image', 22));
        });
      }
      previewEl.appendChild(rendered);
    }
  }

  function renderBlockPickerCats() {
    var host = document.getElementById('el-picker-cats');
    if (!host) return;
    host.textContent = '';
    var tabs = [{ key: 'all', label: uiText('All') }].concat(pickerCategories());
    tabs.forEach(function (cat) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'el-picker-cat-btn' + (pickerCategory === cat.key ? ' is-active' : '');
      btn.setAttribute('aria-pressed', String(pickerCategory === cat.key));
      btn.textContent = cat.label;
      btn.addEventListener('click', function () {
        pickerCategory = cat.key;
        if (academyUi) btn.focus({ preventScroll: true });
        host.querySelectorAll('button').forEach(function (button) {
          button.classList.toggle('is-active', button === btn);
          button.setAttribute('aria-pressed', String(button === btn));
        });
        var searchInp = document.getElementById('el-picker-search');
        renderBlockPickerList(searchInp ? searchInp.value : '');
      });
      host.appendChild(btn);
    });
  }

  function renderBlockPickerList(query) {
    var body = document.getElementById('el-picker-body');
    var q = String(query || '').trim().toLowerCase();
    body.textContent = '';
    var firstItem = null;
    var chosen = false;
    pickerCategories().forEach(function (cat) {
      if (pickerCategory !== 'all' && cat.key !== pickerCategory) return;
      var items = pickerCatalog.filter(function (b) {
        if (!pickerItemAvailable(b)) return false;
        if (b.category !== cat.key) return false;
        if (!q) return true;
        var hay = (b.label + ' ' + b.desc + ' ' + b.type + ' ' + ((b.aliases || []).join(' '))).toLowerCase();
        return hay.indexOf(q) >= 0;
      });
      if (!items.length) return;
      var sec = document.createElement('div');
      sec.className = 'el-picker-cat';
      var h3 = document.createElement('h3');
      h3.textContent = cat.label;
      sec.appendChild(h3);
      var grid = document.createElement('div');
      grid.className = 'el-picker-grid';
      items.forEach(function (item) {
        if (!firstItem) firstItem = item;
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'el-picker-card';
        btn.dataset.pickerKey = item.pickerKey || item.preset || item.type;
        var icoBox = document.createElement('span');
        icoBox.className = 'el-picker-ico';
        icoBox.appendChild(Icons.icon(BLOCK_ICONS[item.type] || 'spark', 17));
        var bodyCol = document.createElement('div');
        bodyCol.className = 'el-picker-card-body';
        var st = document.createElement('strong');
        st.textContent = item.label;
        var sp = document.createElement('span');
        sp.textContent = item.desc;
        bodyCol.appendChild(st);
        bodyCol.appendChild(sp);
        btn.appendChild(icoBox);
        btn.appendChild(bodyCol);
        // After a deliberate choice, tabbing past another card must not replace the action.
        btn.addEventListener('focus', function () { if (!chosen) renderPickerPreview(item); });
        btn.addEventListener('click', function (event) {
          chosen = !!academyUi;
          if (!academyUi || btn.getAttribute('aria-pressed') !== 'true') renderPickerPreview(item);
          var narrow = window.matchMedia('(max-width: 780px)').matches;
          if (narrow) blockPickerDialog.classList.add('is-reviewing-block');
          if (narrow || (academyUi && event.detail === 0)) {
            document.getElementById('el-picker-insert').focus();
          }
        });
        // Turning on collection always needs a separate confirmation, even on a double click.
        if (academyUi && !item.shareFlag) {
          btn.addEventListener('dblclick', function () { insertPickerItem(pickerItem); });
          btn.addEventListener('keydown', function (event) {
            if (event.key !== 'Enter' || event.isComposing) return;
            event.preventDefault();
            if (!event.repeat) insertPickerItem(btn.getAttribute('aria-pressed') === 'true' ? pickerItem : item);
          });
        }
        grid.appendChild(btn);
      });
      sec.appendChild(grid);
      body.appendChild(sec);
    });
    var pane = blockPickerDialog.querySelector('.el-picker-preview-pane');
    pane.hidden = !firstItem;
    if (firstItem) {
      renderPickerPreview(firstItem);
      return;
    }
    pickerItem = null;
    blockPickerDialog.classList.remove('is-reviewing-block');
    document.getElementById('el-picker-insert').disabled = true;
    var empty = document.createElement('div');
    empty.className = 'el-picker-empty';
    var message = document.createElement('p');
    message.setAttribute('role', 'status');
    message.textContent = uiText('No matching block');
    var clear = document.createElement('button');
    clear.className = 'el-btn el-btn-sm';
    clear.type = 'button';
    clear.textContent = uiText('Clear search');
    clear.addEventListener('click', function () {
      var input = document.getElementById('el-picker-search');
      input.value = '';
      if (!q) {
        pickerCategory = 'all';
        renderBlockPickerCats();
      }
      renderBlockPickerList('');
      input.focus();
    });
    empty.append(message, clear);
    body.appendChild(empty);
  }

  document.getElementById('el-picker-change').addEventListener('click', function () {
    blockPickerDialog.classList.remove('is-reviewing-block');
    var selected = blockPickerDialog.querySelector('[data-picker-key][aria-pressed="true"]');
    if (selected) selected.focus();
  });
  var insertingPickerItem = false;
  document.getElementById('el-picker-insert').addEventListener('click', function () { insertPickerItem(pickerItem); });
  async function insertPickerItem(item) {
    var pair = currentModuleAndStep();
    if (!item || !pair.step) return;
    if (academyUi) {
      if (!blockPickerDialog.open || insertingPickerItem || !canChange()) return;
      insertingPickerItem = true;
    }
    if (item.preset === '__pilot_feedback') {
      await Icons.closeDialogAnimated(blockPickerDialog);
      await updateBuilderShareFlags({ collectResponses: true, collectPilotFeedback: true }, uiText('End-of-course feedback enabled.'));
      return;
    }
    if (item.preset === '__step_comments') {
      await Icons.closeDialogAnimated(blockPickerDialog);
      await updateBuilderShareFlags({ collectResponses: true, allowStepComments: true }, uiText('Step comments enabled.'));
      return;
    }
    var nb = createPickerBlock(item);
    if (item.type === 'mini_plan') nb.data.allowCustom = item.allowCustom !== false;
    await Icons.closeDialogAnimated(blockPickerDialog);
    if (academyUi && (!canChange() || currentModuleAndStep().step !== pair.step || !hasRoomForBlock(pair.step))) return;
    state.focusBlockAfterRender = nb.id;
    mutate(function () {
      var idx = state.insertBlockAt >= 0 ? state.insertBlockAt : pair.step.blocks.length;
      pair.step.blocks.splice(idx, 0, nb);
      if (pair.step.status === 'empty') pair.step.status = 'draft';
      state.selectedBlockId = nb.id;
      state.inspectorTab = 'block';
    }, { label: uiText('add {block}', { block: item.label }) });
  }

  document.getElementById('el-picker-search').addEventListener('keydown', function (event) {
    if (event.key !== 'Escape' || event.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    Icons.closeDialogAnimated(blockPickerDialog);
  });

  function openBlockPicker() {
    insertingPickerItem = false;
    blockPickerDialog.classList.remove('is-reviewing-block');
    pickerCategory = 'all';
    renderBlockPickerCats();
    var searchInp = document.getElementById('el-picker-search');
    if (searchInp) searchInp.value = '';
    renderBlockPickerList('');
    ux.showNativeDialog(blockPickerDialog);
  }

  // Close the translation tools on outside click, Escape or an action.
  var trTransfer = academyUi && document.querySelector('details.el-tr-transfer');
  if (trTransfer) {
    [['el-tr-manage-langs', 'globe'], ['el-tr-export-csv', 'external'], ['el-tr-import-csv-btn', 'upload'], ['el-tr-open-edit', 'pencil']].forEach(function (item) {
      document.getElementById(item[0]).prepend(Icons.icon(item[1], 16));
    });
    document.addEventListener('click', function (event) {
      if (trTransfer.open && !trTransfer.contains(event.target)) trTransfer.open = false;
    });
    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && trTransfer.open) {
        trTransfer.open = false;
        var summary = trTransfer.querySelector('summary');
        if (summary) summary.focus();
      }
    });
    trTransfer.querySelectorAll('button').forEach(function (btn) {
      btn.addEventListener('click', function () { trTransfer.open = false; });
    });
  }

  /* ---- Sharing ----
     The label in the top bar shows whether the learner link is active. Only Lecture Processor has the
     sharing dialog, from elearning-share-dialog.js; "Delen" in the Academy opens the course page. */
  function updateShareLabel() {
    var share = state.exp && state.exp.share;
    var badge = document.getElementById('el-share-visibility');
    badge.hidden = !share || !canEditStructure();
    if (share) badge.textContent = share.enabled ? uiText('Link active') : uiText('Private');
  }

  var lpSharing = !academyUi && window.XpedElearningShare ? window.XpedElearningShare.init({
    expeditionId: expeditionId,
    api: api,
    uiText: uiText,
    showToast: showToast,
    confirmDialog: showConfirmDialog,
    isOwner: function () { return state.role === 'owner'; },
    shareWritesDone: function () { return state.shareQueue; },
    queueShareWrite: function (task) {
      state.shareQueue = state.shareQueue.then(task);
      return state.shareQueue;
    },
    onShareSaved: function (share) {
      state.exp.share = share;
      updateShareLabel();
    },
  }) : null;

  function openShareDialog(event) {
    if (academyUi) {
      // Opened with the keyboard (a click without a pointer), the keyboard continues in the sharing panel.
      leaveTo(Model.coursePaths(expeditionId).overview + '#delen', event && event.detail === 0 ? 'delen' : '');
      return;
    }
    if (!expeditionId || !lpSharing) return;
    lpSharing.open();
  }

  var unusedDialog = document.getElementById('el-unused-media');
  var unusedFiles = document.getElementById('el-unused-files');
  var unusedStatus = document.getElementById('el-unused-status');
  var unusedRemove = document.getElementById('el-unused-remove');
  var unusedRevision = 0;
  var unusedLoad = 0;
  var removingMedia = false;

  function usesMedia(value, assetId) {
    if (!value || typeof value !== 'object') return false;
    if (value.kind === 'asset' && value.assetId === assetId) return true;
    return Object.values(value).some(function (child) { return usesMedia(child, assetId); });
  }

  function forgetRemovedMedia(assetId) {
    if (usesMedia(copiedBlock, assetId)) {
      copiedBlock = null;
      canvasCardEl.querySelectorAll('.el-paste-block').forEach(function (button) { button.remove(); });
    }
    [state.undoStack, state.redoStack].forEach(function (stack) {
      for (var i = stack.length - 1; i >= 0; i--) {
        if (usesMedia(stack[i], assetId)) stack.splice(i, 1);
      }
    });
    updateUndoButtons();
    // Deletion toasts can retain a separate one-click undo snapshot.
    if (academyUi) ux.clearToasts('editor');
    else toastEl.querySelector('button')?.remove();
    var url = assetUrl(assetId);
    var cached = privateMedia.get(url);
    if (cached) {
      privateMedia.delete(url);
      cached.then(function (objectUrl) { URL.revokeObjectURL(objectUrl); }).catch(function () {});
    }
  }

  function syncUnusedButton() {
    unusedRemove.disabled = removingMedia || !unusedFiles.querySelector('input:checked');
  }

  function mediaSize(bytes) {
    var small = bytes < 1024 * 1024;
    var options = { style: 'unit', unit: small ? 'kilobyte' : 'megabyte', maximumFractionDigits: 1 };
    var amount = bytes / (small ? 1024 : 1024 * 1024);
    return academyUi ? academyUi.number(amount, options) : new Intl.NumberFormat(document.documentElement.lang || 'en', options).format(amount);
  }

  async function openUnusedMedia() {
    var attempt = ++unusedLoad;
    unusedFiles.replaceChildren();
    unusedRemove.disabled = true;
    unusedStatus.textContent = uiText('Checking saved media…');
    ux.showNativeDialog(unusedDialog);
    try {
      if (uploadsInProgress) throw new Error(uiText('Wait for the upload to finish before removing media.'));
      await queueStructureSave();
      if (saveVersion !== savedVersion || !state.leaseToken) throw new Error(uiText('Save your changes before removing media.'));
      var result = await api('/api/elearning/expeditions/' + encodeURIComponent(expeditionId) + '/assets');
      if (attempt !== unusedLoad || !unusedDialog.open) return;
      if (result.revision !== state.exp.revision) throw new Error(uiText('The expedition changed. Reload before removing media.'));
      unusedRevision = result.revision;
      result.unused.forEach(function (asset) {
        if (usesMedia(state.exp, asset.id)) return;
        var row = document.createElement('label');
        row.className = 'el-field-check';
        var input = document.createElement('input');
        input.type = 'checkbox';
        input.value = asset.id;
        input.checked = true;
        var label = document.createElement('span');
        label.textContent = asset.filename || (asset.kind === 'audio' ? uiText('Audio') : uiText('Image'));
        if (asset.filename) label.setAttribute('translate', 'no');
        var size = document.createElement('small');
        size.textContent = mediaSize(asset.size);
        row.append(input, label, size);
        unusedFiles.append(row);
      });
      unusedStatus.textContent = unusedFiles.children.length ? '' : uiText('There are no unused files to remove.');
      syncUnusedButton();
    } catch (error) {
      if (attempt === unusedLoad) unusedStatus.textContent = error.message;
    }
  }

  unusedFiles.addEventListener('change', syncUnusedButton);
  document.getElementById('el-unused-cancel').addEventListener('click', function () { unusedDialog.close(); });
  unusedDialog.addEventListener('close', function () { unusedLoad++; });
  unusedDialog.addEventListener('cancel', function (event) { if (removingMedia) { event.preventDefault(); event.stopImmediatePropagation(); } });
  unusedRemove.addEventListener('click', async function () {
    var selected = Array.from(unusedFiles.querySelectorAll('input:checked'));
    if (removingMedia || !selected.length || uploadsInProgress) return;
    removingMedia = true;
    unusedRemove.disabled = true;
    unusedDialog.querySelector('form button').disabled = true;
    document.getElementById('el-unused-cancel').disabled = true;
    unusedFiles.inert = true;
    unusedStatus.textContent = uiText('Removing files…');
    try {
      for (var input of selected) {
        if (usesMedia(state.exp, input.value) || saveVersion !== savedVersion || state.exp.revision !== unusedRevision) {
          throw new Error(uiText('The expedition changed. Reload before removing media.'));
        }
        var response = await request(assetUrl(input.value), {
          method: 'DELETE', body: JSON.stringify({ lease_token: state.leaseToken, base_revision: unusedRevision }),
        });
        var result = await readJson(response) || {};
        if (response.ok || result.removalPending || response.status === 404) forgetRemovedMedia(input.value);
        if (!response.ok && response.status !== 404) throw new Error(serverError(result, uiText('Could not remove this file.')));
        input.closest('label').remove();
      }
      unusedDialog.close();
      showToast(uiText('Unused media removed.'));
    } catch (error) {
      unusedStatus.textContent = error.message;
    } finally {
      removingMedia = false;
      unusedDialog.querySelector('form button').disabled = false;
      document.getElementById('el-unused-cancel').disabled = false;
      unusedFiles.inert = false;
      syncUnusedButton();
    }
  });

  function downloadCourseJson(course, suffix) {
    var blob = new Blob([JSON.stringify(course, null, 2)], { type: 'application/json' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = (state.exp.title || 'xped-expedition').toLowerCase().replace(/[^a-z0-9]+/g, '-') + suffix + '.json';
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
  }

  function downloadCurrentDraft() {
    if (state.exp) downloadCourseJson(state.exp, '');
  }

  async function downloadCourseContent() {
    try {
      if (hasPendingTranslations() && !(await saveTranslationsNow())) return;
      await queueStructureSave();
      if (saveVersion !== savedVersion || hasPendingTranslations()) {
        showToast(uiText('Save your latest edits before exporting course content.'), 'error');
        return;
      }
      var result = await api('/api/elearning/expeditions/' + encodeURIComponent(expeditionId) + '/content-export');
      var notices = [];
      if (result.excludedUploads) {
        notices.push(uiText('The file includes course text and library illustrations. Reattach your uploaded images and audio after importing.'));
      }
      if (result.exceedsImportLimits) {
        notices.push(uiText('The download includes older material that exceeds the current size limits. Shorten the course before importing it again.'));
      }
      if (notices.length) {
        var title = result.excludedUploads ? uiText('Export without uploaded files?') : uiText('Export course content');
        var message = notices.map(function (note) { return window.ElearningHost.i18n?.t(note) || note; }).join(' ');
        if (!(await showConfirmDialog(title, message, uiText('Export course content')))) return;
      }
      downloadCourseJson(result.course, '-content');
    } catch (err) { showToast(err.message, 'error'); }
  }

  // Course actions; cleaning up media removes files, so it comes last, apart from the rest.
  function refreshMoreMenu() {
    var items = [{
      label: uiText('Responses & Analytics'),
      icon: 'chart',
      onClick: function () { leaveTo(Model.coursePaths(expeditionId).report); },
    }];
    if (outlineMetricsAllowed) items.push({ label: uiText('builder.outlineResults'), icon: 'chart', checked: outlineMetricsWanted, onClick: toggleOutlineResults });
    items.push(
      { label: uiText('Export course content'), icon: 'upload', onClick: downloadCourseContent },
      { label: uiText('Export JSON Backup'), icon: 'upload', onClick: downloadCurrentDraft }
    );
    if (state.mode === 'edit' && state.leaseToken) items.push({ divider: true }, { label: uiText('Free unused media'), icon: 'trash', onClick: openUnusedMedia });
    moreMenuDD.setItems(items);
  }

  /* ---- With or without the editing turn ---- */
  // Whether the workspace was drawn once, and whether it was last drawn to read only.
  var drawn = false;
  var readOnlyShown = false;
  // True for the moment a saved version is merged in (acquireLease); the workspace waits that long.
  var mergingSaved = false;
  /* Sets what follows the editing turn outside the drawn parts. Returns whether the Academy workspace changed between
     reading and editing, so the caller draws it again. Lecture Processor closes the whole workspace without the turn. */
  function syncEditState() {
    titleInput.disabled = !canEditStructure() || !state.leaseToken;
    if (!academyUi) {
      workspace.inert = !state.leaseToken;
      return false;
    }
    workspace.inert = mergingSaved || !turnKnown;
    if (mergingSaved || !turnKnown) return false;
    var reading = readOnlyView();
    if (reading) copiedBlock = null;
    workspace.toggleAttribute('data-read-only', reading);
    // Notes are read as they are; an empty one says so instead of inviting to write.
    [authorNotesEl, presenterNotesEl].forEach(function (notes) {
      if (!notes) return;
      notes.dataset.writePlaceholder ??= notes.placeholder;
      notes.readOnly = reading;
      notes.placeholder = reading ? uiText('builder.noNotes') : notes.dataset.writePlaceholder;
    });
    document.getElementById('el-add-module-btn').hidden = reading;
    updateUndoButtons();
    readingWatch.disconnect();
    if (reading) {
      readingWatch.observe(workspace, { childList: true, subtree: true });
      if (stepDialogBody) readingWatch.observe(stepDialogBody, { childList: true, subtree: true });
    }
    var changed = reading !== readOnlyShown;
    readOnlyShown = reading;
    watchTurn();
    if (changed && reading) closeEditingDialogs();
    if (changed && drawn && state.mode === 'translate') renderTranslateGlossary();
    return changed;
  }
  /* When the editing turn goes elsewhere, what was open to change the course closes: adding a block or a station,
     cleaning up media, a question before deleting, the drawing studio and the colour and outline menus. The step
     settings and the table of balance items stay open to read. */
  function closeEditingDialogs() {
    [blockPickerDialog, moduleRecipeDialog, unusedDialog].forEach(function (dialog) { if (dialog && dialog.open) dialog.close(); });
    var question = document.getElementById('el-confirm-dialog');
    if (question && question.open && question.hasAttribute('data-editing')) question.close();
    document.querySelectorAll('dialog.xd-dialog[open], dialog.el-categories[open], dialog.el-scales-dialog[open]').forEach(function (dialog) { dialog.close(); });
    closeColorPopover();
    closeOutlineMenu(false);
  }
  /* Reading only: fields show their value without taking typing, and the controls that change something stay still.
     Buttons only change something in the settings and the step dialog; elsewhere the parts are drawn without them
     (canChange). A control inside [data-reading], such as the way to the speaker notes, keeps working. */
  var TYPED_FIELD = 'textarea, input:is(:not([type]), [type="text"], [type="search"], [type="url"], [type="email"], [type="number"], [type="tel"])';
  // A switch, a choice or a list shows what is set: it stays in reach of the keyboard, is announced as unavailable
  // (aria-disabled) and is kept still by the guard below.
  var SHOWS_VALUE = 'input:is([type="checkbox"], [type="radio"]), select, button:is([aria-pressed], [aria-haspopup], [role="switch"], [role="radio"])';
  function lockForReading(root, buttonsToo) {
    if (!root || !root.querySelectorAll) return;
    var nodes = Array.from(root.querySelectorAll('[contenteditable], [draggable="true"], input, textarea, select' + (buttonsToo ? ', button' : '')));
    if (root.matches && root.matches('[contenteditable], input, textarea, select, button')) nodes.unshift(root);
    nodes.forEach(function (node) {
      if (node.closest('[data-reading]')) return;
      if (node.isContentEditable) node.contentEditable = 'false';
      if (node.draggable && !node.matches('img, a')) node.draggable = false;
      if (!node.matches('input, textarea, select, button')) return;
      if (node.matches(TYPED_FIELD)) {
        node.readOnly = true;
        return;
      }
      // Marked for the stylesheet: a choice or switch shows what is set, a button that only changes something goes.
      node.dataset.readOnly = '';
      if (node.matches(SHOWS_VALUE) && !node.disabled && !node.closest('[role="listbox"], [role="menu"]')) {
        node.setAttribute('aria-disabled', 'true');
        if (node.matches('select')) node.dataset.readValue = node.value;
      } else node.disabled = true;
    });
  }
  // Clicks, changes and the keys that would change a control kept still while reading do nothing. Other keys, such as
  // Tab, Escape and those that scroll the page, still work.
  var CHANGING_KEYS = [' ', 'Spacebar', 'Enter', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'];
  function keptStill(target) {
    var node = target && target.closest && target.closest('[data-read-only][aria-disabled="true"]');
    return node && readOnlyView() ? node : null;
  }
  ['click', 'mousedown', 'pointerdown', 'input', 'change'].forEach(function (type) {
    document.addEventListener(type, function (event) {
      var node = keptStill(event.target);
      if (!node) return;
      if (event.cancelable) event.preventDefault();
      event.stopImmediatePropagation();
      // A list changed directly, for instance by assistive software, shows its stored choice again.
      if (node.matches('select') && 'readValue' in node.dataset) node.value = node.dataset.readValue;
    }, true);
  });
  document.addEventListener('keydown', function (event) {
    if (!keptStill(event.target) || !CHANGING_KEYS.includes(event.key)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
  // Parts drawn later while reading, such as a list that arrives or a section that opens, are locked as they come.
  var readingWatch = new MutationObserver(function (records) {
    if (!readOnlyView()) return;
    records.forEach(function (record) {
      record.addedNodes.forEach(function (node) {
        if (node.nodeType !== 1) return;
        lockForReading(node, inspectorBodyEl.contains(node) || (!!stepDialogBody && stepDialogBody.contains(node)));
      });
    });
  });

  var titleShown = document.getElementById('el-title-shown');
  function showTitle() {
    if (!titleShown) return;
    titleShown.textContent = titleInput.value;
    tipTitle();
  }
  /* The name in the bar ends in "…" when it is longer than its room; then pointing at it shows the whole name.
     While it is being written there is no tip. The pointer reaches the field, or the name over it when the field
     only reads (someone else edits), so both carry the tip. */
  function tipTitle() {
    if (!academyUi || !titleShown) return;
    var cut = document.activeElement !== titleInput && titleShown.scrollWidth > titleShown.clientWidth + 1;
    [titleInput, titleShown].forEach(function (node) {
      if (cut) node.dataset.academyTip = titleInput.value;
      else delete node.dataset.academyTip;
    });
  }
  if (academyUi && titleShown && window.ResizeObserver) new ResizeObserver(tipTitle).observe(titleShown);
  function renderAll() {
    if (!state.exp) return;
    if (academyUi) window.XpedBalance.setCategories(state.exp.theme?.categories);
    drawn = true;
    // Drawings that come with the Academy show their version in the language on screen, once the editor knows it.
    // Asked before drawing, so Vertalen shows that it is still checking instead of a missing drawing.
    if (academyUi && window.XpedDrawingStudio) window.XpedDrawingStudio.watchVersions(state.exp, drawingVersionsArrived);
    titleInput.value = state.exp.title || '';
    showTitle();
    syncEditState();
    document.getElementById('el-share-btn').hidden = !canEditStructure();
    // A course that people only follow on their own is not presented; a running session stays on the course page.
    // A translator does not present.
    var presentButton = document.getElementById('el-present-btn');
    if (presentButton) presentButton.hidden = !courseHas('live') || !canEditStructure();
    // The outline names the start page after what a presentation's is: its waiting screen.
    if (academyUi) {
      var lobby = !courseHas('zelf');
      var startItem = document.getElementById('el-nav-start-page');
      if (startItem.dataset.lobby !== String(lobby)) {
        startItem.dataset.lobby = String(lobby);
        startItem.querySelector('.el-outline-item-text').textContent = lobby ? uiText('preview.lobby') : uiText('Start Page');
        document.getElementById('el-nav-start-icon').replaceChildren(Icons.icon(lobby ? 'qr' : 'compass', 16));
      }
    }
    updateShareLabel();
    moreMenuDD.el.hidden = !canEditStructure();
    var editTab = document.querySelector('.el-mode-tab[data-mode="edit"]');
    if (editTab) editTab.hidden = !canEditStructure();
    var translating = academyUi && state.mode === 'translate';
    utilitiesButton.hidden = !canEditStructure() && !translating;
    showMakingTool(document.getElementById('el-undo-btn'), translating || (canEditStructure() && state.mode === 'edit'));
    showMakingTool(document.getElementById('el-redo-btn'), translating || (canEditStructure() && state.mode === 'edit'));
    if (translating) updateUndoButtons();
    refreshMoreMenu();

    if (state.mode === 'edit') {
      renderOutline();
      renderCanvas();
      renderInspector();
    } else if (state.mode === 'translate') {
      renderTranslateMode();
    } else if (state.mode === 'preview') {
      renderPreviewMode();
    }
    if (itemsDialog) itemsDialog.refresh();
  }
  /* Draws again only what shows a drawing of a language that was looked up, so the slide and the settings stay as they
     are while someone works in another language. */
  function drawingVersionsArrived(change) {
    if (state.mode === 'edit' && change.found.indexOf(state.editLang) !== -1) {
      renderCanvas();
      if (!inspectorBodyEl.contains(document.activeElement)) renderInspector();
    } else if (state.mode === 'translate' && change.asked.indexOf(state.trTarget) !== -1) refreshTranslationContent();
    else if (state.mode === 'preview' && change.found.indexOf(state.previewLang || state.editLang) !== -1) renderPreviewMode();
  }

  /* On smaller screens the same outline, canvas and inspector share the stage. */
  var workspace = document.getElementById('el-mode-edit');
  function selectPane(pane) {
    workspace.dataset.pane = pane;
    if (pane === 'inspector') collapsedBlockId = '';
    syncBlockProperties();
    workspace.querySelectorAll('.el-pane-btn').forEach(function (button) {
      button.setAttribute('aria-pressed', String(button.dataset.pane === pane));
    });
  }
  // Reading only, nothing is dragged within the course or dropped into it, such as a file onto a picture.
  ['dragstart', 'drop'].forEach(function (type) {
    workspace.addEventListener(type, function (event) {
      if (!readOnlyView()) return;
      event.preventDefault();
      event.stopPropagation();
    }, true);
  });
  workspace.querySelector('.el-pane-nav').addEventListener('click', function (event) {
    var button = event.target.closest('.el-pane-btn');
    if (button) selectPane(button.dataset.pane);
  });
  workspace.querySelector('.el-outline-rail').addEventListener('click', function (event) {
    if (event.target.closest('.el-step-row, .el-module-title-btn, #el-nav-start-page, #el-nav-end-cards, #el-nav-feedback, .el-quiet-add-step')) selectPane('canvas');
  });
  var utilitiesButton = document.getElementById('el-utilities-toggle');
  utilitiesButton.appendChild(Icons.icon('sliders', 17));
  var utilities = document.getElementById('el-editor-utilities');
  utilitiesButton.addEventListener('click', function () {
    utilitiesButton.setAttribute('aria-expanded', String(utilitiesButton.getAttribute('aria-expanded') !== 'true'));
  });
  document.addEventListener('click', function (event) {
    if (!utilities.contains(event.target) && !utilitiesButton.contains(event.target)) utilitiesButton.setAttribute('aria-expanded', 'false');
  });
  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && utilitiesButton.getAttribute('aria-expanded') === 'true') {
      utilitiesButton.setAttribute('aria-expanded', 'false');
      utilitiesButton.focus();
    }
  });

  /* ---- Wire Controls ---- */
  var titleWrap = titleInput.closest('.el-title-wrap');
  var titleDone = document.getElementById('el-title-done');
  function fitTitle() {
    titleInput.rows = 1;
    if (titleWrap.classList.contains('is-writing-title')) {
      var textStyle = getComputedStyle(titleInput);
      var padding = parseFloat(textStyle.paddingTop) + parseFloat(textStyle.paddingBottom);
      titleInput.rows = Math.max(1, Math.ceil((titleInput.scrollHeight - padding) / parseFloat(textStyle.lineHeight)));
    }
  }
  titleInput.addEventListener('focus', tipTitle);
  titleInput.addEventListener('blur', tipTitle);
  titleInput.addEventListener('focus', function () {
    if (!window.matchMedia('(max-width: 720px)').matches) return;
    titleWrap.classList.add('is-writing-title');
    fitTitle();
  });
  titleWrap.addEventListener('focusout', function (event) {
    if (titleWrap.contains(event.relatedTarget)) return;
    titleWrap.classList.remove('is-writing-title');
    fitTitle();
  });
  titleDone.addEventListener('click', function () { document.querySelector('.el-mode-tab.is-active').focus(); });
  titleInput.addEventListener('keydown', function (event) {
    if (event.key === 'Enter' && !event.isComposing) {
      event.preventDefault();
      document.querySelector('.el-mode-tab.is-active').focus();
    }
  });
  titleInput.addEventListener('input', function () {
    if (titleInput.value.includes('\n')) titleInput.value = titleInput.value.replace(/\n+/g, ' ');
    fitTitle();
    showTitle();
    // While the field is empty the expedition keeps its last name, also when the page goes away now.
    if (academyUi && !titleInput.value.trim()) return;
    mutate(function () { state.exp.title = titleInput.value; }, { recordUndo: false, rerender: false });
    // The end cards carry the name of the expedition.
    if (state.selectedTarget.type === 'endCards') renderCanvas();
  });
  // The name of the expedition when the author started to change it. An empty name is not kept: leaving the field
  // empty puts this name back (Academy).
  var titleBefore = '';
  var writingTitle = false;
  titleInput.addEventListener('focus', function () {
    // Coming back from another window, the name being written stays the one to put back.
    if (writingTitle || !state.exp) return;
    titleBefore = state.exp.title || '';
    writingTitle = true;
  });
  titleInput.addEventListener('blur', function () {
    // Another window took the focus; the field still has it here.
    if (!document.hasFocus()) return;
    writingTitle = false;
    if (!academyUi || !state.exp || titleInput.value.trim()) return;
    var previous = titleBefore.trim() ? titleBefore : state.exp.title || '';
    titleInput.value = previous;
    showTitle();
    fitTitle();
    if (previous !== state.exp.title) mutate(function () { state.exp.title = previous; }, { recordUndo: false, rerender: false });
    if (previous.trim()) showToast(uiText('builder.titleRequired'));
  });
  /* Speaker notes are kept per language; older courses keep one plain text in the course's language. */
  function notesByLanguage(notes) {
    if (typeof notes !== 'string') return notes || Model.loc('', '', '');
    return Model.setLocalized(null, state.exp.defaultLanguage || 'nl', notes);
  }
  /* The field holds the notes of the language being edited, and typing writes only that language. In a language
     other than the course's own, notes not written yet show above the field as the presenter sees them until then. */
  function showPresenterNotes(step) {
    var notes = notesByLanguage(step.presenterNotes);
    var source = state.exp.defaultLanguage || 'nl';
    var own = String(notes[state.editLang] || '');
    presenterNotesEl.value = own;
    presenterNotesEl.lang = state.editLang;
    window.XpedInlineEditor?.bind(presenterNotesEl, step.presenterNotes, state.editLang);
    // Notes to be checked come with the notes they were translated from, as they are now.
    var review = !!(own.trim() && notes._review && notes._review[state.editLang]);
    var shown = state.editLang === source ? null : !own.trim() ? Model.notesIn(notes, state.editLang, source)
      : review ? { text: String(notes[source] || ''), lang: source } : null;
    var box = document.getElementById('el-presenter-notes-source');
    box.hidden = !(shown && shown.text);
    box.lang = shown ? shown.lang : state.editLang;
    box.querySelector('.el-notes-source-label').textContent = own.trim()
      ? uiText('builder.notesSource', { language: box.lang.toUpperCase() }) : uiText('builder.notesNotTranslated');
    var reference = document.getElementById('el-presenter-notes-source-text');
    reference.textContent = shown ? shown.text : '';
    if (shown) window.XpedInline?.paint(reference, notes, shown.lang);
  }
  authorNotesEl.maxLength = Model.LIMITS.step.authorNotes;
  if (presenterNotesEl) presenterNotesEl.maxLength = Model.LIMITS.step.presenterNotes;
  // Browsers without field-sizing need the wrapped text measured once the drawer has a width.
  function fitNotes() {
    if (!academyUi || CSS.supports('field-sizing: content')) return;
    [authorNotesEl, presenterNotesEl].forEach(function (field) {
      if (!field.closest('details').open || !field.clientWidth) return;
      field.rows = 3;
      var extra = field.scrollHeight - field.clientHeight;
      if (extra > 0) field.rows += Math.ceil(extra / parseFloat(getComputedStyle(field).lineHeight));
    });
  }
  if (academyUi && presenterNotesEl && !CSS.supports('field-sizing: content')) {
    [authorNotesEl, presenterNotesEl].forEach(function (field) {
      field.addEventListener('input', fitNotes);
      field.closest('details').addEventListener('toggle', fitNotes);
    });
    var notesWidth = 0;
    new ResizeObserver(function () {
      if (notesWidth === stageFooterEl.clientWidth) return;
      notesWidth = stageFooterEl.clientWidth;
      fitNotes();
    }).observe(stageFooterEl);
    document.fonts.ready.then(fitNotes);
  }
  authorNotesEl.addEventListener('input', function () {
    var pair = currentModuleAndStep();
    if (!pair.step) return;
    var hadNote = !!pair.step.authorNotes?.trim();
    mutate(function () { pair.step.authorNotes = authorNotesEl.value; }, { recordUndo: false, rerender: false });
    if (academyUi && hadNote !== !!pair.step.authorNotes?.trim()) refreshOutline();
  });
  if (presenterNotesEl) {
    presenterNotesEl.addEventListener('input', function () {
      var pair = currentModuleAndStep();
      if (!pair.step) return;
      mutate(function () {
        var stored = pair.step.presenterNotes;
        pair.step.presenterNotes = Model.setLocalized(typeof stored === 'string' ? notesByLanguage(stored) : stored, state.editLang, presenterNotesEl.value);
      }, { recordUndo: false, rerender: false });
      // The notes above the field stay while typing, now as the text being translated.
      var box = document.getElementById('el-presenter-notes-source');
      box.querySelector('.el-notes-source-label').textContent = presenterNotesEl.value.trim()
        ? uiText('builder.notesSource', { language: box.lang.toUpperCase() }) : uiText('builder.notesNotTranslated');
    });
  }
  var feedbackBtn = document.getElementById('el-nav-feedback');
  var endCardsBtn = document.getElementById('el-nav-end-cards');
  /* The tip about a laptop shows once per session on a phone, after the expedition opened. When the notice about
     the editing turn shows too, the tip becomes part of it: one notice instead of two. */
  var smallScreen = document.getElementById('ac-small-screen');
  var smallTip = 'waiting';
  function showSmallTip() {
    if (!smallScreen || smallTip !== 'waiting') return;
    var seen = false;
    try { seen = sessionStorage.getItem('xped-small-screen') === '1'; } catch (_) { /* private window */ }
    smallTip = !seen && window.matchMedia('(max-width: 640px)').matches && state.mode === 'edit' ? 'shown' : 'done';
    if (smallTip === 'shown') try { sessionStorage.setItem('xped-small-screen', '1'); } catch (_) { /* private window */ }
    syncEditorNotices();
  }
  function closeSmallTip() {
    smallTip = 'done';
    syncEditorNotices();
  }
  function syncEditorNotices() {
    // The table of balance items says whether it can be edited, as the banner does.
    if (itemsDialog) itemsDialog.refresh();
    if (!smallScreen) return;
    var joined = smallTip === 'shown' && !leaseBanner.hidden;
    smallScreen.hidden = smallTip !== 'shown' || joined;
    var line = document.getElementById('el-lease-small');
    var preview = document.getElementById('el-lease-preview');
    if (line) line.hidden = !joined;
    if (preview) preview.hidden = !joined;
  }
  if (smallScreen) {
    document.getElementById('ac-small-preview').addEventListener('click', function () { closeSmallTip(); setMode('preview'); });
    document.getElementById('ac-small-go').addEventListener('click', closeSmallTip);
    document.getElementById('el-lease-preview')?.addEventListener('click', function () { closeSmallTip(); setMode('preview'); });
  }
  function openFeedback() {
    state.selectedTarget = { type: 'feedback' };
    state.selectedBlockId = '';
    state.inspectorTab = 'block';
    renderAll();
    selectPane('canvas');
    if (feedbackBtn.closest('[data-pane="outline"]')) window.scrollTo({ top: 0, behavior: 'instant' });
  }
  if (feedbackBtn) feedbackBtn.addEventListener('click', openFeedback);

  function openEndCards() {
    state.selectedTarget = { type: 'endCards' };
    state.selectedBlockId = '';
    renderAll();
  }
  if (endCardsBtn) endCardsBtn.addEventListener('click', openEndCards);
  document.getElementById('el-nav-start-page').addEventListener('click', function () {
    state.selectedTarget = { type: 'startPage' };
    state.selectedBlockId = '';
    state.inspectorTab = 'block';
    renderAll();
  });
  document.getElementById('el-add-module-btn').addEventListener('click', function () {
    // UX-014: Prefill editable Station Name input inside Add Station dialog
    var stNameInp = document.getElementById('el-new-station-name');
    if (stNameInp) {
      stNameInp.value = 'Station ' + (((state.exp && state.exp.modules) || []).length + 1);
    }
    ux.showNativeDialog(moduleRecipeDialog);
    if (stNameInp) { stNameInp.focus(); stNameInp.select(); }
  });
  moduleRecipeDialog.querySelectorAll('[data-recipe]').forEach(function (btn) {
    var icoSlot = btn.querySelector('.el-picker-ico');
    var icoName = btn.getAttribute('data-recipe-icon') || 'plus';
    if (icoSlot) icoSlot.appendChild(Icons.icon(icoName, 17));
    btn.addEventListener('click', function () {
      var recipe = btn.getAttribute('data-recipe');
      var stNameInp = document.getElementById('el-new-station-name');
      var customName = stNameInp ? stNameInp.value.trim() : '';
      mutate(function () {
        var mod = Model.createModule(recipe, (state.exp.modules || []).length, academyUi && stationText);
        if (customName) {
          mod.title = Model.setLocalized(mod.title, state.editLang, customName);
        }
        state.exp.modules.push(mod);
        state.selectedTarget = { type: 'step', moduleId: mod.id, stepId: mod.steps[0].id };
        state.selectedBlockId = (mod.steps[0].blocks && mod.steps[0].blocks[0]) ? mod.steps[0].blocks[0].id : '';
        selectPane('canvas');
      }, { label: uiText('add station') });
      Icons.closeDialogAnimated(moduleRecipeDialog);
    });
  });

  function markRequestedMode(mode) {
    state.pendingMode = mode;
    document.querySelectorAll('.el-mode-tab').forEach(function (button) {
      button.classList.toggle('is-pending', !!mode && button.dataset.mode === mode);
    });
    document.querySelector('.el-mode-tabs').setAttribute('aria-busy', String(!!mode));
  }

  // The tabs follow the course section, without focusing a text box or opening a phone keyboard.
  function followTranslation() {
    var ctx = state.trActiveContext;
    selectFieldPlace({
      area: state.trLastActiveKey.startsWith('startPage.feedback.') ? 'feedback'
        : state.trLastActiveKey.startsWith('startPage.takeaway.') ? 'takeaway' : ctx.type,
      moduleId: ctx.moduleId, stepId: ctx.stepId, blockId: ctx.blockId,
    });
  }

  function followEditor() {
    var target = state.selectedTarget;
    var prefix = target.type === 'step' ? 'mod.' + target.moduleId + '.stp.' + target.stepId + '.'
      : target.type === 'feedback' ? 'startPage.feedback.'
        : target.type === 'endCards' ? 'startPage.takeaway.' : 'startPage.';
    var previous = state.trLastActiveKey;
    var shown = Array.from(translateRowsEl.querySelectorAll('.el-tr-row')).filter(function (row) {
      if (academyUi && target.type === 'endCards') return window.XpedTranslation.isCardField(row.dataset.fieldKey);
      return row.dataset.fieldKey.startsWith(prefix);
    });
    var row = shown.find(function (item) { return item.dataset.fieldKey === previous; }) || shown[0];
    if (!row) return;
    if (prefix === 'startPage.' && !previous) return;
    var group = row.closest('details');
    group.open = true;
    row.classList.add('is-active');
    state.trLastActiveKey = row.dataset.fieldKey;
    state.trActiveContext = target.type === 'step'
      ? { type: 'step', moduleId: target.moduleId, stepId: target.stepId, blockId: state.selectedBlockId }
      : { type: 'startPage' };
    renderTranslatePreview();
    if (target.type !== 'startPage') row.scrollIntoView({ block: 'center' });
  }

  // A slower save may resolve after the user has chosen a different workspace.
  document.querySelectorAll('.el-mode-tab, #el-tr-open-edit').forEach(function (button) {
    button.addEventListener('click', async function (event) {
      if (!state.exp) return;
      var original = button.id === 'el-tr-open-edit';
      var tab = original ? document.getElementById('el-mode-tab-edit') : button;
      var requested = tab.getAttribute('data-mode');
      // Opened with the mouse, the preview takes the focus, so the arrow keys turn its slides at once. From the
      // keyboard the focus stays on the tab.
      var toPreview = academyUi && requested === 'preview' && event.detail > 0;
      markRequestedMode(requested);
      if (state.mode === 'edit' && savedVersion !== saveVersion) {
        clearTimeout(state.saveTimer);
        await queueStructureSave();
        if (savedVersion !== saveVersion) { if (state.pendingMode === requested) markRequestedMode(''); return; }
      }
      if (state.mode === 'translate' && hasPendingTranslations()) {
        clearTimeout(state.trSaveTimer);
        if (!(await saveTranslationsNow()) || hasPendingTranslations()) { if (state.pendingMode === requested) markRequestedMode(''); return; }
      }
      if (state.pendingMode !== requested) return;
      markRequestedMode('');
      var fromEditor = academyUi && state.mode === 'edit' && requested === 'translate';
      if (academyUi && state.mode === 'translate' && requested === 'edit' && canEditStructure()) {
        if (original) state.editLang = state.exp.defaultLanguage;
        if (original || state.trLastActiveKey) followTranslation();
      }
      setMode(requested);
      if (fromEditor) followEditor();
      if (original) selectPane('canvas');
      (toPreview ? previewContainerEl : tab).focus({ preventScroll: true });
    });
  });
  /* Academy: the modes are tabs. Tab reaches the chosen one; the arrow keys, Home and End move between them, and
     Enter or Space opens one, as switching saves first. Each tab names the part of the page it shows. */
  if (academyUi) {
    var modeTabList = document.querySelector('.el-mode-tabs');
    modeTabList.querySelectorAll('.el-mode-tab').forEach(function (tab) {
      var panel = document.getElementById(tab.getAttribute('aria-controls'));
      if (!panel) return;
      panel.setAttribute('aria-labelledby', tab.id);
      // The workspace for making stays the page's main landmark; the other two are the panels of their tabs.
      if (panel.tagName !== 'MAIN') panel.setAttribute('role', 'tabpanel');
    });
    modeTabList.addEventListener('keydown', function (event) {
      var tabs = Array.from(modeTabList.querySelectorAll('.el-mode-tab:not([hidden])'));
      var at = tabs.indexOf(event.target);
      var next = -1;
      if (at < 0) return;
      if (event.key === 'ArrowRight') next = (at + 1) % tabs.length;
      else if (event.key === 'ArrowLeft') next = (at - 1 + tabs.length) % tabs.length;
      else if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = tabs.length - 1;
      if (next < 0) return;
      event.preventDefault();
      tabs[next].focus();
    });
  }
  var inspectorTabs = Array.from(document.querySelectorAll('.el-insp-tab'));
  inspectorTabs.forEach(function (tab, index) {
    tab.addEventListener('click', function () {
      state.inspectorTab = tab.dataset.insp;
      renderInspector();
    });
    tab.addEventListener('keydown', function (event) {
      var next;
      if (event.key === 'ArrowRight') next = (index + 1) % inspectorTabs.length;
      else if (event.key === 'ArrowLeft') next = (index + inspectorTabs.length - 1) % inspectorTabs.length;
      else if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = inspectorTabs.length - 1;
      else return;
      event.preventDefault();
      inspectorTabs[next].focus();
      inspectorTabs[next].click();
      if (academyUi) inspectorTabs[next].scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    });
  });

  vpDesk.addEventListener('click', function () {
    state.viewport = 'desktop';
    vpDesk.classList.add('is-active');
    vpMob.classList.remove('is-active');
    vpDesk.setAttribute('aria-pressed', 'true');
    vpMob.setAttribute('aria-pressed', 'false');
    renderCanvas();
  });
  vpMob.addEventListener('click', function () {
    state.viewport = 'mobile';
    vpMob.classList.add('is-active');
    vpDesk.classList.remove('is-active');
    vpMob.setAttribute('aria-pressed', 'true');
    vpDesk.setAttribute('aria-pressed', 'false');
    renderCanvas();
  });

  /* Where the keyboard was before an undo or redo drew the course again (Academy): a row of the outline, a block on
     the slide, or the undo and redo buttons. */
  function focusPlace() {
    var active = document.activeElement;
    if (!active || active === document.body) return null;
    var row = outlineModulesEl.contains(active) && active.closest('[data-step-id], [data-toggle-mod], .el-module-title-btn');
    if (row) {
      return row.dataset.stepId ? '.el-step-row[data-step-id="' + CSS.escape(row.dataset.stepId) + '"]'
        : row.dataset.toggleMod ? '[data-toggle-mod="' + CSS.escape(row.dataset.toggleMod) + '"]'
          : '[data-mod-id="' + CSS.escape(row.closest('[data-mod-id]').dataset.modId) + '"] .el-module-title-btn';
    }
    if (active.closest('.el-outline-rail')) return 'outline';
    if (canvasCardEl.contains(active)) {
      var wrap = active.closest('[data-wrap-block-id]');
      return wrap ? '[data-wrap-block-id="' + CSS.escape(wrap.dataset.wrapBlockId) + '"]' : 'canvas';
    }
    return active.id === 'el-undo-btn' || active.id === 'el-redo-btn' ? '#' + active.id : null;
  }
  /* After an undo or redo the keyboard continues where it was. When that is gone (an undone copy, a removed block)
     it continues at what the course shows as chosen now: the step in the outline, or the block or title on the slide. */
  function keepFocusAfterHistory(place) {
    if (!academyUi || !place) return;
    var active = document.activeElement;
    if (active && active !== document.body && active.isConnected && !active.disabled && active.getClientRects().length) return;
    var target = null;
    if (place === '#el-undo-btn' || place === '#el-redo-btn') {
      target = [document.getElementById(place.slice(1)), document.getElementById(place === '#el-undo-btn' ? 'el-redo-btn' : 'el-undo-btn')]
        .find(function (button) { return button && !button.disabled && !button.hidden; }) || null;
    } else if (place.charAt(0) === '.' || place.charAt(0) === '[') {
      target = (place.indexOf('data-wrap-block-id') >= 0 ? canvasCardEl : outlineModulesEl).querySelector(place);
    }
    if (!target) {
      var onSlide = place === 'canvas' || place.indexOf('data-wrap-block-id') >= 0;
      if (onSlide) {
        target = state.selectedBlockId && canvasCardEl.querySelector('[data-wrap-block-id="' + CSS.escape(state.selectedBlockId) + '"]')
          || canvasCardEl.querySelector('.xped-step-title, .xped-hero-title');
      } else {
        target = state.selectedTarget.type === 'step'
          ? outlineModulesEl.querySelector('.el-step-row[data-step-id="' + CSS.escape(state.selectedTarget.stepId || '') + '"]')
          : document.getElementById(state.selectedTarget.type === 'feedback' ? 'el-nav-feedback' : state.selectedTarget.type === 'endCards' ? 'el-nav-end-cards' : 'el-nav-start-page');
      }
    }
    if (!target) return;
    if (target.matches('[data-wrap-block-id]')) target.tabIndex = -1;
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: 'nearest' });
  }
  function performUndo() {
    if (state.mode !== 'edit' || !canEditStructure() || !state.leaseToken || !state.undoStack.length) return;
    var place = focusPlace();
    var entry = state.undoStack.pop();
    state.redoStack.push(historyEntry(entry.label));
    restoreSnapshot(entry);
    keepFocusAfterHistory(place);
    showToast(uiText('Undid {change}', { change: entry.label || uiText('change') }));
  }
  function performRedo() {
    if (state.mode !== 'edit' || !canEditStructure() || !state.leaseToken || !state.redoStack.length) return;
    var place = focusPlace();
    var entry = state.redoStack.pop();
    state.undoStack.push(historyEntry(entry.label));
    restoreSnapshot(entry);
    keepFocusAfterHistory(place);
    showToast(uiText('Redid {change}', { change: entry.label || uiText('change') }));
  }
  document.getElementById('el-undo-btn').addEventListener('click', function () {
    if (academyUi && state.mode === 'translate') translationEdits.move(false);
    else performUndo();
  });
  document.getElementById('el-redo-btn').addEventListener('click', function () {
    if (academyUi && state.mode === 'translate') translationEdits.move(true);
    else performRedo();
  });
  // S-09: Global Cmd/Ctrl+Z and Cmd/Ctrl+Shift+Z respecting native text input undo
  document.addEventListener('keydown', function (event) {
    if (state.mode !== 'edit' || !canEditStructure() || !state.leaseToken) return;
    if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
    var active = document.activeElement;
    if (event.isComposing || document.querySelector('dialog[open]')) return;
    if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable)) return;
    var key = String(event.key || '').toLowerCase();
    if (academyUi && !event.shiftKey && (key === 'c' || key === 'v')) {
      if (event.defaultPrevented || event.repeat || !window.getSelection()?.isCollapsed || !canChange() ||
          (active !== document.body && !workspace.contains(active)) || active?.closest('select, [role="option"], [role="menu"]')) return;
      var step = currentModuleAndStep().step;
      var selected = currentBlock();
      if (!step || (key === 'c' ? !selected : !copiedBlock)) return;
      event.preventDefault();
      if (key === 'c') copySelectedBlock();
      else insertBlockCopy(copiedBlock, selected ? step.blocks.indexOf(selected) + 1 : step.blocks.length, true);
      return;
    }
    if (key === 'z' && !event.shiftKey) {
      event.preventDefault();
      performUndo();
    } else if ((key === 'z' && event.shiftKey) || key === 'y') {
      event.preventDefault();
      performRedo();
    }
  });

  if (saveRetryBtn) {
    if (academyUi) saveRetryBtn.prepend(Icons.icon('refresh', 14));
    saveRetryBtn.addEventListener('click', retryStructureSave);
  }

  document.getElementById('el-conflict-download').addEventListener('click', downloadCurrentDraft);
  document.getElementById('el-takeover-btn').addEventListener('click', async function () {
    if (resolveConflict) {
      var proceed = await showConfirmDialog(uiText('Open the saved version?'), uiText('Unsaved edits in this tab will be discarded. You can cancel and download a copy first.'), uiText('Open saved version'));
      if (!proceed) return;
    }
    var openSaved = resolveConflict;
    // A turn nobody has is taken as such; when someone took it meanwhile the banner names them instead.
    var fromSomeone = openSaved || !turnFree;
    writing = writing.then(function () { return acquireLease(fromSomeone, openSaved); });
    await writing;
    // Edits made before the turn was taken over are saved now.
    if (state.leaseToken && !resolveConflict && savedVersion !== saveVersion) retryStructureSave();
  });
  shareBtn.addEventListener('click', openShareDialog);

  var pickerSearchEl = document.getElementById('el-picker-search');
  if (pickerSearchEl) pickerSearchEl.addEventListener('input', function () { renderBlockPickerList(pickerSearchEl.value); });

  var nextMissBtn = document.getElementById('el-tr-next-missing');
  if (nextMissBtn) nextMissBtn.addEventListener('click', focusNextMissingTranslation);

  // UX-064: Remembered 3rd-language reference toggle
  var altToggleBtn = document.getElementById('el-tr-alt-toggle');
  if (altToggleBtn) {
    altToggleBtn.addEventListener('click', function () {
      state.trShowAltLang = !state.trShowAltLang;
      try { localStorage.setItem('xped_tr_show_alt', state.trShowAltLang ? '1' : '0'); } catch (_e) {}
      renderTranslateMode();
    });
  }
  // Course languages is available directly from the translation workspace.
  var manageLangsBtn = document.getElementById('el-tr-manage-langs');
  if (manageLangsBtn) {
    manageLangsBtn.addEventListener('click', async function () {
      if (hasPendingTranslations()) {
        clearTimeout(state.trSaveTimer);
        if (!(await saveTranslationsNow()) || (academyUi && hasPendingTranslations())) return;
      }
      state.inspectorTab = 'languages';
      setMode('edit');
      if (window.matchMedia('(max-width: 920px)').matches) selectPane('inspector');
      var sec = document.getElementById('el-course-languages');
      if (sec) sec.focus();
    });
  }

  // UX-069 & UX-079: Preview starting point & sample peer votes toggle
  var pvFromStep = document.getElementById('el-pv-from-step');
  var pvFromStart = document.getElementById('el-pv-from-start');
  var pvFromSummary = document.getElementById('el-pv-from-summary');
  if (pvFromStep && pvFromStart) {
    pvFromStep.addEventListener('click', function () {
      state.previewFrom = 'step';
      syncPreviewStartPosition();
      renderPreviewMode();
    });
    pvFromStart.addEventListener('click', function () {
      state.previewFrom = 'start';
      syncPreviewStartPosition();
      renderPreviewMode();
    });
    if (pvFromSummary) {
      pvFromSummary.addEventListener('click', function () {
        state.previewFrom = 'summary';
        syncPreviewStartPosition();
        // The closing page belongs to a participant who went through the course. In the Academy the consent
        // question stays open until the participant answers it in a step.
        if (!academyUi) state.previewPos.consent = state.previewPos.consent || 'share';
        renderPreviewMode();
      });
    }
  }
  window.matchMedia('(max-width: 720px)').addEventListener('change', function () {
    if (!state.exp) return;
    updateCanvasWidth();
    if (phoneView && state.mode === 'preview' && state.previewViewport === 'mobile') renderPreviewMode();
    else updatePreviewWidth();
  });
  if (academyUi) {
    // The title, sidebar and device picker change at different widths. In WebKit, waiting
    // for the switch observers alone can leave the toolbar laid out at the previous width.
    window.addEventListener('resize', function () {
      if (state.mode === 'preview') window.XpedAcademyControls?.repositionSegments?.();
    });
  }
  var pvSamplePeers = document.getElementById('el-pv-sample-peers');
  if (pvSamplePeers) {
    pvSamplePeers.addEventListener('change', function () {
      state.previewSamplePeers = pvSamplePeers.checked;
      renderPreviewMode();
    });
  }

  var previewAppearanceButtons = document.querySelectorAll('[data-academy-preview-appearance]');
  if (previewAppearanceButtons.length) {
    var preferenceKey = 'xped-preview-appearance';
    var previewAppearance = 'light';
    try { previewAppearance = sessionStorage.getItem(preferenceKey) || 'light'; } catch (_) { /* Session storage is optional. */ }
    function setPreviewAppearance(value) {
      var appearance = value === 'dark' ? 'dark' : 'light';
      document.querySelectorAll('.xped-surface-scope[data-xped-theme]').forEach(function (canvas) {
        canvas.dataset.learnerAppearance = appearance;
      });
      // The phone shows the participant's page as a phone set to light or dark does.
      state.previewAppearance = appearance;
      if (phoneView) phoneView.setAppearance(appearance);
      previewAppearanceButtons.forEach(function (button) {
        var selected = button.dataset.academyPreviewAppearance === appearance;
        button.classList.toggle('is-active', selected);
        button.setAttribute('aria-pressed', String(selected));
      });
    }
    previewAppearanceButtons.forEach(function (button) {
      button.addEventListener('click', function () {
        var appearance = button.dataset.academyPreviewAppearance;
        setPreviewAppearance(appearance);
        try { sessionStorage.setItem(preferenceKey, appearance); } catch (_) { /* Session storage is optional. */ }
      });
    });
    setPreviewAppearance(previewAppearance);
  }

  // Invented answers of 24 people that add up, so an author sees how each kind of question looks with results.
  function sampleResults(block) {
    return block.type === 'balance_scale' ? sampleBalance(block) : SlideView.sampleResults(block, uiText);
  }

  /* The bar the room sees above the slide on the beamer, as it stands there: the station, an example code,
     the participants of the example results and the number of the slide. On the waiting screen it names the
     programme and says so; on the closing screen it names the course. */
  function beamerRoomBar(mod, step, language, view, course, position) {
    var bar = document.createElement('header');
    bar.className = 'xp-stage-topbar';
    bar.setAttribute('aria-hidden', 'true');
    var brand = document.createElement('div');
    brand.className = 'xp-stage-brand';
    var home = document.createElement('span');
    home.className = 'xp-stage-home';
    var logo = document.createElement('img');
    logo.className = 'xp-stage-logo';
    logo.alt = '';
    logo.width = 92;
    logo.height = 46;
    logo.src = '/static/images/xped/xped-beeldmerk-kleur.webp';
    home.append(logo);
    var station = document.createElement('span');
    station.className = 'xp-station-pill';
    station.dataset.domain = step ? Model.effectiveStepDomain(mod, step) || 'general' : 'general';
    var courseTitle = Model.getLocalized(course.startPage && course.startPage.title, language, course.defaultLanguage) || course.title;
    station.textContent = view === 'start' ? uiText('presenter.brandTitle')
      : view === 'summary' ? courseTitle || uiText('presenter.brandTitle')
        : Model.getLocalized(mod.title, language, course.defaultLanguage) || course.title || '';
    brand.append(home, station);
    var meta = document.createElement('div');
    meta.className = 'xp-stage-meta';
    if (view === 'start') {
      var lobby = document.createElement('span');
      lobby.className = 'xp-slide-counter';
      lobby.textContent = uiText('presenter.lobbyLabel');
      meta.append(lobby);
    } else if (view !== 'summary') {
      var join = document.createElement('span');
      join.className = 'xp-join-pill';
      var address = document.createElement('span');
      address.className = 'xp-join-url';
      address.textContent = location.host + '/doe-mee';
      var code = document.createElement('strong');
      code.className = 'xped-code';
      code.textContent = SlideView.formatCode(LIVE_CODE);
      join.append(address, code);
      var people = document.createElement('span');
      people.className = 'xp-count-pill';
      people.textContent = uiText('presenter.participantsShort', { count: LIVE_PEOPLE });
      var counter = document.createElement('span');
      counter.className = 'xp-slide-counter';
      counter.textContent = position;
      meta.append(join, people, counter);
    }
    bar.append(brand, meta);
    return bar;
  }

  // The example code of the preview's session. Real codes never have a B, so it never leads to someone's session.
  var LIVE_CODE = 'ABC234';
  var LIVE_PEOPLE = 24;
  /* During the presentation the beamer goes from the waiting screen through every slide to the closing screen, as
     the presenter does: no jumps after answers and no milestones in between. Use this same route for the slide
     counter and adjacent pictures, including when a language fallback changes a slide. */
  function renderLivePreview(course, visibleMods, language) {
    var route = visibleMods.flatMap(mod => (mod.steps || []).map(step => ({ mod, step })));
    var pos = state.previewPos;
    var view = !route.length ? 'start' : pos.view === 'summary' || pos.view === 'start' ? pos.view : 'step';
    var mod = visibleMods[pos.modIdx];
    var at = view === 'step' ? Math.max(0, route.findIndex(function (entry) { return !!mod && entry.mod === mod && entry.step === (mod.steps || [])[pos.stepIdx]; })) : -1;
    function go(nextView, index, direction) {
      var entry = route[index] || route[0];
      state.previewPos = Object.assign({}, state.previewPos, {
        view: nextView, navDir: direction, navHistory: [],
        modIdx: entry ? visibleMods.indexOf(entry.mod) : 0, stepIdx: entry ? entry.mod.steps.indexOf(entry.step) : 0,
      });
      renderPreviewMode();
    }
    var prevBtn = document.createElement('button');
    prevBtn.type = 'button';
    prevBtn.className = 'xped-btn xped-btn-secondary';
    prevBtn.append(Icons.icon('arrowLeft', 16), document.createTextNode(Model.ui(language, 'back')));
    prevBtn.disabled = view === 'start';
    prevBtn.addEventListener('click', function () {
      if (view === 'summary') go('step', route.length - 1, 'prev');
      else if (at > 0) go('step', at - 1, 'prev');
      else go('start', 0, 'prev');
    });
    var nextBtn = document.createElement('button');
    nextBtn.type = 'button';
    nextBtn.className = 'xped-btn xped-btn-primary';
    nextBtn.append(document.createTextNode(Model.ui(language, 'next')), Icons.icon('arrowRight', 16));
    nextBtn.disabled = view === 'summary' || !route.length;
    nextBtn.addEventListener('click', function () {
      if (view === 'start') go('step', 0, 'next');
      else if (at < route.length - 1) go('step', at + 1, 'next');
      else go('summary', at, 'next');
    });
    // The arrow keys use these buttons, so on the beamer they turn the pages and parts of a slide first.
    previewTurn = {
      prev: function () { if (!prevBtn.disabled) prevBtn.click(); },
      next: function () { if (!nextBtn.disabled) nextBtn.click(); },
    };
    if (view === 'step') renderBeamerPreview(course, route, at, language, prevBtn, nextBtn);
    else renderBeamerScreen(course, view, language, prevBtn, nextBtn);
  }

  /* A presentation has no start page of its own: what the room sees before the first slide is the waiting screen.
     The editor shows it as the beamer does, with the presenter's own renderer, and its texts are written on it: the
     title, the subtitle, the words around the address, and the heading and the promise above the QR code. The
     picture is chosen in the panel. */
  var canvasLobbyMount = null;
  function renderWaitingScreen(lang) {
    canvasCrumbEl.textContent = uiText('preview.lobby') + ' · ' + lang.toUpperCase();
    // Below the screen, where a step says whether it fits the beamer, without the notes that belong to steps.
    stageFooterEl.hidden = false;
    document.getElementById('el-notes-drawer').hidden = true;
    document.getElementById('el-presenter-notes-drawer').hidden = true;
    beamerLang = '';
    var screen = document.createElement('div');
    screen.className = 'xp-room el-beamer-screen';
    var host = document.createElement('div');
    host.className = 'el-beamer-host';
    screen.append(beamerRoomBar(null, null, lang, 'start', state.exp), host);
    // Whether the texts fit beside the QR code, as the bar below a slide says whether a step fits the beamer.
    var fitNote = document.createElement('span');
    fitNote.className = 'el-beamer-fit';
    fitNote.setAttribute('role', 'status');
    readabilityBarEl.replaceChildren(fitNote);
    canvasCardEl.replaceChildren(screen);
    canvasLobbyMount = SlideView.mount(host, { wide: true });
    if (!window.XpedElearningQR) {
      loadQR().then(function () { if (screen.isConnected) renderCanvas(); }, function () { /* The texts wait for the next try. */ });
      return;
    }
    var sp = state.exp.startPage;
    // An empty title shows what the beamer shows instead: the name of the course.
    var hints = { title: state.exp.title || uiText('preview.lobbyTitleHint'), subtitle: uiText('preview.lobbySubtitleHint') };
    var lobby;
    var fitTimer = 0;
    /* The canvas here is as wide as the editor's room allows; the note says what happens on the narrowest beamer,
       1280 wide, as the note below a step does. */
    function showFit() {
      if (!lobby || !lobby.isConnected) return;
      lobby.refit();
      beamerLang = '';
      var mounted = SlideView.mount(measureHost());
      var measured = beamerSlides.renderLobby(state.exp, { code: LIVE_CODE }, LIVE_PEOPLE);
      mounted.show(measured);
      // The note names the texts to shorten: the title and subtitle beside the QR code, or the texts above it.
      var copy = measured.dataset.copyFits === 'true';
      var card = measured.dataset.cardFits === 'true';
      var copyFull = measured.dataset.fit === '100';
      var cardFull = measured.dataset.card === '100';
      mounted.destroy();
      beamerCheckHost.replaceChildren();
      var notes = [];
      if (!copy) notes.push(uiText('preview.lobbyTooLong'));
      if (!card) notes.push(uiText('preview.cardTooLong'));
      if (!notes.length && !copyFull) notes.push(uiText('preview.lobbyShrunk'));
      if (!notes.length && !cardFull) notes.push(uiText('preview.cardShrunk'));
      fitNote.textContent = notes.join(' ') || uiText('builder.beamerFits');
      fitNote.classList.toggle('is-split', notes.length > 0);
    }
    function showFitSoon() {
      clearTimeout(fitTimer);
      fitTimer = setTimeout(showFit, 150);
    }
    var writable = canChange() ? {
      /* An empty field shows the default presenter text. The join line has two editable sides.
         Read the full line to enforce the limit, but show each side's own fallback in a new language. */
      edit: function (field, node, placeholder, read) {
        markFallback(node, sp[field], node.textContent, read?.sides);
        Model.bindEditableText(node, placeholder || hints[field], true, function (value) {
          var limit = Model.textLimit('startPage', field);
          value = read ? joinLineWithin(node, read, limit) : keepWithin(value, limit);
          mutate(function () { sp[field] = Model.setLocalized(sp[field], lang, value); }, { recordUndo: false, rerender: false });
          lobby.refit();
          afterTyping(showFitSoon);
        });
        // A title, a heading and a line are one line each: Enter finishes them, as on the start page.
        if (field !== 'subtitle') {
          node.addEventListener('keydown', function (event) {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              node.blur();
            }
          });
        }
      },
    } : null;
    if (writable) {
      writable.labels = { anonymousNotice: uiText('builder.anonymousNotice'), joinBefore: uiText('builder.joinBefore'),
        joinAfter: uiText('builder.joinAfter'), joinAddress: uiText('builder.joinAddress') };
    }
    lobby = beamerSlides.renderLobby(state.exp, { code: LIVE_CODE }, LIVE_PEOPLE, writable);
    canvasLobbyMount.show(lobby);
    showFit();
    // Text measured before its font arrived is measured again.
    if (document.fonts) document.fonts.ready.then(showFit);
  }

  // The QR code's scripts, fetched the first time the waiting screen is shown, as on the course page.
  var qrLoading = null;
  function loadQR() {
    var sources = document.querySelector('.ac-pv-bar').dataset;
    function load(src) {
      return new Promise(function (resolve, reject) {
        var script = document.createElement('script');
        script.onload = resolve;
        script.onerror = reject;
        script.src = src;
        document.head.append(script);
      });
    }
    qrLoading = qrLoading || load(sources.qrSrc).then(function () { return load(sources.qrHelperSrc); })
      .catch(function (error) { qrLoading = null; throw error; });
    return qrLoading;
  }

  // The waiting screen with the code and the QR code, or the closing screen, as the presenter shows them.
  function renderBeamerScreen(course, view, language, prevBtn, nextBtn) {
    beamerLang = language;
    var screen = document.createElement('div');
    screen.className = 'xp-room el-beamer-screen';
    var host = document.createElement('div');
    host.className = 'el-beamer-host';
    screen.append(beamerRoomBar(null, null, language, view, course), host);
    var bar = document.createElement('div');
    bar.className = 'el-beamer-bar';
    bar.append(prevBtn, nextBtn);
    previewContainerEl.replaceChildren(screen, bar);
    if (state.beamerMount) state.beamerMount.destroy();
    state.beamerMount = SlideView.mount(host, { wide: true });
    // Without its scripts the waiting screen waits for them; it is drawn as soon as they are there.
    if (view === 'start' && !window.XpedElearningQR) {
      loadQR().then(function () { if (screen.isConnected) renderPreviewMode(); }, function () { /* The bar below still works. */ });
      return;
    }
    var share = course.share || {};
    var node = view === 'start' ? beamerSlides.renderLobby(course, { code: LIVE_CODE }, LIVE_PEOPLE)
      : beamerSlides.renderEnded({ resultsUrl: share.collectResponses ? Model.coursePaths(expeditionId).report : '' });
    // The presenter's buttons on the closing screen belong to the presenter, not to the preview.
    var actions = node.querySelector('.xp-ended-actions');
    if (actions) actions.inert = true;
    state.beamerMount.show(node);
  }

  // The slide exactly as the beamer shows it. A slide that needs two screens shows them one after the other.
  function renderBeamerPreview(course, route, at, language, prevBtn, nextBtn) {
    var { mod, step } = route[at];
    beamerLang = language;
    // What the room sees on a 16:9 beamer: the bar above the slide, and the slide as wide as that screen makes it.
    var screen = document.createElement('div');
    screen.className = 'xp-room el-beamer-screen';
    var host = document.createElement('div');
    host.className = 'el-beamer-host';
    screen.append(beamerRoomBar(mod, step, language, 'step', course, (at + 1) + ' / ' + route.length), host);
    var bar = document.createElement('div');
    bar.className = 'el-beamer-bar';
    var results = document.createElement('button');
    results.type = 'button';
    results.className = 'el-btn';
    results.setAttribute('aria-pressed', 'false');
    results.textContent = uiText('builder.beamerResults');
    previewContainerEl.replaceChildren(screen, bar);
    if (state.beamerMount) state.beamerMount.destroy();
    state.beamerMount = SlideView.mount(host, { wide: true });
    var aggregates = Object.fromEntries((step.blocks || []).map(function (block) { return [block.id, sampleResults(block)]; }));
    var node = beamerSlides.renderSlide(beamerSlide(mod, step), beamerView(false));
    state.beamerMount.show(node);
    node.enterSlide();
    var play = document.createElement('button');
    play.type = 'button';
    play.className = 'el-btn el-motion-button';
    function syncBar() {
      beamerSlides.motionControl(play, node.motionAction());
      results.hidden = !node.querySelector('.xp-live-chart-card');
    }
    play.addEventListener('click', function () { node.playMotion(); syncBar(); });
    // With the example results shown, written answers and background questions can take pages, as on the beamer.
    var shown = false;
    var cardPage = 0;
    function show() {
      var view = Object.assign(beamerView(shown), { aggregates: shown ? aggregates : {} });
      view.session.cardPage = cardPage;
      node.updatePolls(view);
    }
    results.addEventListener('click', function () {
      shown = results.getAttribute('aria-pressed') !== 'true';
      results.setAttribute('aria-pressed', String(shown));
      cardPage = 0;
      show();
    });
    // "Vorige" and "Volgende" first turn the pages of this part, then go through the parts, then to another step.
    function throughParts(button, delta) {
      button.addEventListener('click', function (event) {
        if (delta > 0 && node.motionAction() === 'play') {
          event.stopImmediatePropagation();
          play.click();
          return;
        }
        if (delta > 0 && node.waiting() === 'statement') {
          event.stopImmediatePropagation();
          node.turnStatement();
          return;
        }
        var page = node.currentPage() + delta;
        if (page >= 0 && page < node.pageCount()) {
          event.stopImmediatePropagation();
          cardPage = page;
          show();
          return;
        }
        var target = node.currentPart() + delta;
        if (target < 0 || target >= node.partCount()) return;
        event.stopImmediatePropagation();
        cardPage = 0;
        node.showPart(target);
        show();
        syncBar();
      }, true);
    }
    throughParts(prevBtn, -1);
    throughParts(nextBtn, 1);
    bar.append(prevBtn, results, nextBtn);
    previewStageBar.querySelector('.el-preview-controls').append(play);
    syncBar();
    // The pictures of the step before and the two after are fetched and decoded before the author goes there.
    beamerPictures.keep([at - 1, at, at + 1, at + 2].reduce(function (urls, i) {
      return i >= 0 && i < route.length ? urls.concat(beamerSlides.picturesOf(beamerSlide(route[i].mod, route[i].step))) : urls;
    }, []));
  }

  var pvDesk = document.getElementById('el-pv-desktop');
  var pvMob = document.getElementById('el-pv-mobile');
  var pvBeamer = document.getElementById('el-pv-beamer');
  if (pvDesk && pvMob) {
    var setPvViewport = function (mode) {
      if (academyUi) {
        // The page the participant is on stays; the size is remembered for this situation.
        state.previewViewports[previewSituation()] = mode;
        rememberPreviewChoice();
      }
      state.previewViewport = mode;
      [
        [pvDesk, 'desktop'],
        [pvMob, 'mobile'],
        [pvBeamer, 'beamer'],
      ].forEach(function (entry) {
        if (!entry[0]) return;
        var active = mode === entry[1];
        entry[0].classList.toggle('is-active', active);
        entry[0].setAttribute('aria-pressed', String(active));
      });
      if (previewContainerEl) previewContainerEl.classList.toggle('is-beamer', mode === 'beamer');
      renderPreviewMode();
    };
    pvDesk.addEventListener('click', function () { setPvViewport('desktop'); });
    pvMob.addEventListener('click', function () { setPvViewport('mobile'); });
    if (pvBeamer) pvBeamer.addEventListener('click', function () { setPvViewport('beamer'); });
  }
  // A course for both: on their own or during the presentation, each with its own sizes and pages, at the same step.
  document.querySelectorAll('#el-pv-situation [data-situation]').forEach(function (button) {
    button.addEventListener('click', function () {
      if (button.dataset.situation === previewSituation()) return;
      state.previewSituation = button.dataset.situation;
      rememberPreviewChoice();
      renderPreviewMode();
    });
  });

  /* In the preview the arrow keys and Page Up / Page Down go to the previous or next page, as "Vorige" and
     "Volgende" do, in every width and on the start and closing pages. Whatever uses the arrows itself keeps them:
     fields, lists, sliders, tabs, the choices of a question, and the switches above the preview while the keyboard
     is in them. */
  var PREVIEW_KEYS = { ArrowLeft: 'prev', PageUp: 'prev', ArrowRight: 'next', PageDown: 'next' };
  var OWN_ARROWS = ['input:not([type="checkbox"], [type="button"], [type="submit"], [type="reset"])', 'textarea', 'select',
    '[contenteditable]:not([contenteditable="false"])', 'audio', 'video', '.app-select-upgraded']
    .concat(['slider', 'spinbutton', 'radio', 'radiogroup', 'tab', 'tablist', 'listbox', 'option', 'combobox', 'menu',
      'menubar', 'menuitem', 'menuitemradio', 'menuitemcheckbox', 'grid', 'tree', 'treegrid'].map(function (role) {
      return '[role="' + role + '"]';
    })).join(', ');
  var previewStageBar = document.querySelector('#el-mode-preview .el-stage-bar');
  if (academyUi && previewContainerEl && previewStageBar) {
    // The preview itself takes the focus after a switch is chosen with the mouse; only a script puts it there.
    previewContainerEl.tabIndex = -1;
    previewContainerEl.setAttribute('role', 'group');
    previewStageBar.addEventListener('click', function (event) {
      // A click from the keyboard has no count; the arrow keys then keep moving between the choices.
      if (event.detail > 0 && event.target.closest('.el-vp-switch button')) previewContainerEl.focus({ preventScroll: true });
    });
    document.addEventListener('keydown', function (event) {
      var target = event.target;
      if (target === document.body || (target.closest && target.closest('#el-mode-preview'))) previewKey(event);
    });
  }
  // Also for the keys pressed in the participant's page of the phone preview, which hands them on.
  function previewKey(event) {
    var way = PREVIEW_KEYS[event.key];
    if (!way || state.mode !== 'preview' || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing) return;
    var target = event.target;
    if (!previewTurn[way] || !target.closest || target.closest(OWN_ARROWS)) return;
    var open = 'dialog[open], .app-select-menu.visible';
    if (document.querySelector(open) || target.ownerDocument.querySelector(open)) return;
    event.preventDefault();
    previewTurn[way]();
  }
  // UX-098: On narrow screens, Live Preview opens a field-scoped dialog sheet and returns focus to the active field
  var trSheetDialog = document.getElementById('el-tr-preview-dialog');
  var trSheetStage = document.getElementById('el-tr-sheet-stage');
  function syncTranslationPreview() {
    var toggle = document.getElementById('el-tr-toggle-preview');
    var visible = state.trShowPreview;
    if (academyUi) {
      toggle.setAttribute('aria-expanded', String(visible));
      toggle.querySelector('span').textContent = visible ? uiText('builder.hidePreview') : uiText('builder.showPreview');
    } else {
      toggle.setAttribute('aria-pressed', String(visible));
    }
    translatePreviewPane.hidden = !visible;
    translateSplit.classList.toggle('no-preview', !visible);
  }
  document.getElementById('el-tr-toggle-preview').addEventListener('click', function () {
    if (window.matchMedia('(max-width: 720px)').matches && trSheetDialog && trSheetStage) {
      renderTranslatePreviewInto(trSheetStage);
      ux.showNativeDialog(trSheetDialog);
      return;
    }
    state.trShowPreview = !state.trShowPreview;
    if (academyUi) {
      syncTranslationPreview();
      if (state.trShowPreview) renderTranslatePreviewInto(translatePreviewStage);
    } else {
      renderTranslateMode();
    }
  });
  if (trSheetDialog) {
    trSheetDialog.addEventListener('close', function () {
      trSheetDialog.returnValue = '';
      if (state.trLastActiveKey) {
        var activeRow = translateRowsEl.querySelector('.el-tr-row[data-field-key="' + CSS.escape(state.trLastActiveKey) + '"] textarea');
        if (activeRow) activeRow.focus();
      }
    });
  }

  translateSaveBtn.addEventListener('click', function () {
    if (academyUi && !hasPendingTranslations()) return;
    if (academyUi) clearTimeout(state.trSaveTimer);
    if (state.trConflict?.conflicts.media.some(isDrawingTranslation)) renderTranslationConflict(true);
    else if (state.trConflict) document.getElementById('el-tr-conflict-heading').focus();
    else saveTranslationsNow();
  });
  document.getElementById('el-tr-export-csv').addEventListener('click', async function () {
    try {
      var source = state.trSource, target = state.trTarget;
      if (academyUi) {
        // An export must not retry a failing save that is already in flight.
        if (translationSaving && (await writing) === false) return;
        clearTimeout(state.trSaveTimer);
        if (!(await saveTranslationsNow()) || state.trConflict || hasPendingTranslations()) return;
      }
      var url = '/api/elearning/expeditions/' + encodeURIComponent(expeditionId) + '/translations/export.csv?source=' + encodeURIComponent(source) + '&target=' + encodeURIComponent(target);
      var resp = await request(url);
      if (!resp.ok) throw new Error(academyUi ? uiText('builder.csvExportFailed') : serverError(await readJson(resp), 'The translation file could not be downloaded. Please try again.'));
      var blob = await resp.blob();
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'xped-translations-' + (academyUi ? target : state.trTarget) + '.csv';
      a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
    } catch (err) { showToast(err.message, 'error'); }
  });
  var csvInp = document.getElementById('el-tr-import-csv-input');
  var csvEncodingDialog = document.getElementById('el-tr-encoding-dialog');
  if (csvEncodingDialog) {
    csvEncodingDialog.addEventListener('change', function () {
      csvEncodingDialog.querySelector('[value="import"]').disabled = !csvEncodingDialog.querySelector('input:checked');
    });
  }
  function csvEncodingPreview(text, offset) {
    var before = text.slice(Math.max(0, offset - 36), offset).split(/[,;\t\r\n]/).pop();
    var after = text.slice(offset, offset + 40).split(/[,;\t\r\n]/)[0];
    var excerpt = (before.length === 36 && offset > 36 ? '…' : '') + before + after
      + (after.length === 40 && offset + 40 < text.length ? '…' : '');
    return excerpt.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, '\uFFFD');
  }
  async function academyCsvEncoding(file) {
    if (file.size > 2 * 1024 * 1024) throw new Error(uiText('builder.csvFileTooLarge'));
    var bytes = new Uint8Array(await file.arrayBuffer());
    // The server strictly validates files that explicitly declare UTF-8, including damaged ones.
    if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return '';
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      return '';
    } catch (error) {
      if (!(error instanceof TypeError)) throw error;
    }
    var mac = new TextDecoder('macintosh').decode(bytes);
    var windows = new TextDecoder('windows-1252').decode(bytes);
    if (mac === windows) return 'windows-1252';
    var offset = 0;
    while (mac[offset] === windows[offset]) offset++;
    var dialog = csvEncodingDialog;
    var form = dialog.querySelector('form');
    form.reset();
    dialog.returnValue = '';
    var unavailable = /[\u0080-\u009f\ufffd]/.test(windows);
    var windowsOption = form.querySelector('input[value="windows-1252"]');
    windowsOption.disabled = unavailable;
    var windowsPreview = document.getElementById('el-tr-preview-windows-1252');
    var note = document.getElementById('el-tr-encoding-unavailable');
    note.hidden = !unavailable;
    windowsOption.setAttribute('aria-describedby', windowsPreview.id + (unavailable ? ' ' + note.id : ''));
    windowsPreview.textContent = csvEncodingPreview(windows, offset);
    document.getElementById('el-tr-preview-macintosh').textContent = csvEncodingPreview(mac, offset);
    form.querySelector('[value="import"]').disabled = true;
    return new Promise(function (resolve) {
      dialog.addEventListener('close', function () {
        resolve(dialog.returnValue === 'import' ? form.elements.encoding.value : null);
      }, { once: true });
      dialog.showModal();
    });
  }
  function focusCsvMenu() {
    if (trTransfer) trTransfer.querySelector('summary').focus();
  }
  csvInp.addEventListener('cancel', focusCsvMenu);
  document.getElementById('el-tr-import-csv-btn').addEventListener('click', function () { csvInp.click(); });
  csvInp.addEventListener('change', async function () {
    var file = csvInp.files && csvInp.files[0];
    if (!file) return;
    var toolbar = document.querySelector('.el-topbar');
    var form = document.getElementById('el-mode-translate');
    toolbar.inert = true;
    form.inert = true;
    var canceled = false;
    try {
      var encoding = csvEncodingDialog ? await academyCsvEncoding(file) : '';
      if (encoding === null) {
        canceled = true;
        return;
      }
      var fd = new FormData();
      fd.append('file', file);
      fd.append('targetLanguage', state.trTarget);
      if (encoding) fd.append('encoding', encoding);
      clearTimeout(state.trSaveTimer);
      if (!(await saveTranslationsNow())) return;
      var res = await api('/api/elearning/expeditions/' + encodeURIComponent(expeditionId) + '/translations/import?target=' + encodeURIComponent(state.trTarget), {
        method: 'POST',
        body: fd,
      });
      var unchanged = academyUi && res.appliedCount === 0;
      var changedElsewhere = res.expedition.revision !== state.exp.revision + (unchanged ? 0 : 1);
      state.exp = res.expedition;
      acceptedCourse = clone(res.expedition);
      if (changedElsewhere) {
        state.undoStack = [];
        state.redoStack = [];
      } else if (!unchanged) {
        var fields = academyUi && res.appliedKeys ? new Set(res.appliedKeys) : null;
        rebaseUndoStacksWithTranslations(state.exp, state.trTarget, fields);
      }
      updateUndoButtons();
      showToast(uiText('Imported ') + (res.appliedCount || 0) + uiText(' translated fields!'));
      renderTranslateMode();
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      csvInp.value = '';
      toolbar.inert = false;
      form.inert = false;
      if (academyUi) updateUndoButtons();
      if (canceled) focusCsvMenu();
    }
  });

  document.getElementById('el-preview-reset').addEventListener('click', function () {
    // As a participant who opens the course or joins the session for the first time, in every size.
    if (academyUi) {
      state.previewConsent = '';
      state.previewJoined = false;
      if (phoneView) phoneView.reset();
    }
    syncPreviewStartPosition();
    renderPreviewMode();
  });

  [blockPickerDialog, moduleRecipeDialog].filter(Boolean).forEach(function (dlg) {
    dlg.addEventListener('close', function () { dlg.returnValue = ''; });
  });
  Icons.wireAnimatedDialogs();
  Model.enableDialogLightDismissFallback();
  Model.setupCopyButtons();

  // What the page hid to show why the expedition did not open; trying again shows it again (Academy).
  var hiddenForError = [];
  /* options (Academy): `help`, a sentence below the message; `retry`, a button that tries to open the expedition
     again. */
  function showUnavailable(message, options) {
    options = options || {};
    var hide = [document.getElementById('el-mode-edit'), document.getElementById('el-mode-translate'), document.getElementById('el-mode-preview'),
      document.querySelector('.el-topbar-center'), document.querySelector('.el-topbar-right'), titleInput];
    var signIn = auth && !grantToken && !activeUser;
    if (academyUi) {
      // The message stands once, in the page, with the way on; the bar above stays quiet.
      hide.push(saveStateEl, leaseBanner);
      hide.filter(Boolean).forEach(function (node) {
        if (!node.hidden && !hiddenForError.includes(node)) hiddenForError.push(node);
        node.hidden = true;
      });
      smallTip = 'done';
      syncEditorNotices();
      document.querySelector('.el-editor-unavailable')?.remove();
      var empty = document.createElement('div');
      empty.className = 'ac-empty el-editor-unavailable';
      empty.setAttribute('role', 'alert');
      var title = document.createElement('p');
      title.className = 'ac-empty-title';
      title.textContent = message;
      var parts = [title];
      if (options.help) {
        var help = document.createElement('p');
        help.className = 'ac-empty-text';
        help.textContent = options.help;
        parts.push(help);
      }
      var actions = document.createElement('div');
      actions.className = 'ac-empty-actions';
      if (options.retry) {
        var again = document.createElement('button');
        again.type = 'button';
        again.className = 'btn primary';
        again.textContent = uiText('Try again');
        again.addEventListener('click', function () { openAgain(again); });
        actions.appendChild(again);
      }
      var way = document.createElement('a');
      way.className = options.retry ? 'btn' : 'btn primary';
      if (signIn) {
        way.href = platformAuth.buildSignInUrl(window.location.pathname + window.location.search + window.location.hash);
        way.textContent = uiText('Sign in');
      } else if (backLink.pathname === '/vertalingen') {
        way.href = '/vertalingen';
        way.textContent = uiText('builder.returnTo', { course: uiText('shell.translations') });
      } else {
        way.href = (document.querySelector('.el-mobile-expeditions') || {}).href || '/expedities';
        way.textContent = uiText('builder.toExpeditions');
      }
      // A translator's link has no library to go back to.
      if (!grantToken) {
        if (actions.childElementCount) actions.append(' ');
        actions.append(way);
      }
      if (actions.childElementCount) parts.push(actions);
      // Spaces between the parts, so the alert is read as words and not as one run ("…misluktNaar expedities").
      parts.forEach(function (part, index) {
        if (index) empty.append(' ');
        empty.append(part);
      });
      document.querySelector('.el-topbar').after(empty);
      return;
    }
    hide.forEach(function (node) { node.hidden = true; });
    setSaveStatus(message, false, false);
    var panel = document.createElement('p');
    panel.className = 'el-editor-unavailable';
    panel.textContent = message;
    if (signIn) {
      var link = document.createElement('a');
      link.href = platformAuth.buildSignInUrl(window.location.pathname + window.location.search + window.location.hash);
      link.textContent = uiText('Sign in');
      panel.append(' ', link);
    }
    document.querySelector('.el-topbar').after(panel);
  }

  function rememberEditingPosition() {
    if (!activeUser || !state.exp || !canEditStructure()) return;
    var entry = { account: activeUser.uid, expedition: expeditionId, session: state.sessionId,
      target: state.selectedTarget, block: state.selectedBlockId };
    var previous = history.state?.xpedEditor;
    if (previous?.session === entry.session && previous.block === entry.block
        && previous.target?.type === entry.target.type && previous.target.stepId === entry.target.stepId
        && previous.target.moduleId === entry.target.moduleId) return;
    try { history.replaceState(Object.assign({}, history.state, { xpedEditor: entry }), ''); } catch (_err) { /* optional on restricted browsers */ }
  }

  // Leaving the editor and coming back in the same tab continues the same editing turn. The turn is
  // only kept while this tab shows another page, so a copied tab never takes part in it.
  var turnKey = 'xped-editing-turn:' + expeditionId;
  function resumeEditingTurn() {
    try {
      var turn = JSON.parse(sessionStorage.getItem(turnKey));
      sessionStorage.removeItem(turnKey);
      if (turn && activeUser && turn.account === activeUser.uid) state.sessionId = turn.session;
    } catch (_err) { /* session storage is optional */ }
  }
  window.addEventListener('pagehide', function (event) {
    if (!state.leaseToken || !activeUser || leavingAccount) return;
    try { sessionStorage.setItem(turnKey, JSON.stringify({ account: activeUser.uid, session: state.sessionId })); } catch (_err) { /* optional */ }
    // Academy: a page that closes for good gives its editing turn back, so the next tab, here or on another device,
    // opens the course without a question about this one. It takes no one's turn. A change still on its way keeps
    // the turn until it is saved (sendPendingNow), and a page the browser keeps to come back to keeps it too.
    if (!academyUi || event.persisted || unsavedWork()) return;
    var body = JSON.stringify({ action: 'release', lease_token: state.leaseToken });
    // Sent at once with the sign-in the page already holds: Safari does not wait for a request prepared later.
    var signedIn = authClient.getToken();
    if (!signedIn) {
      sendDirectly(courseUrl() + '/lease', 'POST', JSON.parse(body));
      return;
    }
    try {
      fetch(courseUrl() + '/lease', { method: 'POST', keepalive: true, body: body, headers: {
        Authorization: 'Bearer ' + signedIn, 'X-Elearning-Session': state.sessionId, 'Content-Type': 'application/json',
      } }).catch(function () { /* the page is going */ });
    } catch (_) { /* the turn runs out by itself */ }
  });
  window.addEventListener('pageshow', function (event) {
    if (event.persisted) try { sessionStorage.removeItem(turnKey); } catch (_err) { /* optional */ }
  });

  function restoreEditingPosition() {
    var entry = history.state?.xpedEditor;
    var navigation = performance.getEntriesByType('navigation')[0];
    if (!entry || !activeUser || !navigation || navigation.type !== 'reload'
        || entry.account !== activeUser.uid || entry.expedition !== expeditionId) return;
    state.sessionId = entry.session;
    if (!entry.target || deepStepId) return;
    state.selectedTarget = entry.target;
    var step = currentModuleAndStep().step;
    if (!step) { state.selectedTarget = {type: 'startPage'}; return; }
    state.selectedBlockId = step.blocks.some(function (b) { return b.id === entry.block; }) ? entry.block : '';
  }

  async function loadExpedition() {
    try {
      if (grantToken && !state.grantAccessToken) {
        var ex = await api('/api/elearning/grant-session', {
          method: 'POST',
          body: JSON.stringify({ token: grantToken }),
        });
        state.grantAccessToken = ex.accessToken;
        expeditionId = ex.expeditionId;
        state.grantTargetLang = ex.targetLanguage || 'de';
        state.trTarget = state.grantTargetLang;
        if (!academyUi) trTargetDD.setItems(LANG_OPTIONS.filter(function (item) { return item.value === state.trTarget; }), state.trTarget);
      }
      var res = await api('/api/elearning/expeditions/' + encodeURIComponent(expeditionId));
      state.exp = res.expedition;
      acceptedCourse = clone(state.exp);
      state.role = res.expedition.role || '';
      state.editLang = courseLanguages.includes(state.exp.defaultLanguage) ? state.exp.defaultLanguage : 'nl';
      if (academyUi) {
        var directTranslation = !grantToken && urlParams.get('modus') === 'vertalen';
        if (directTranslation) state.mode = 'translate';
        setTranslationDirection(directTranslation && urlParams.get('taal'), directTranslation && urlParams.get('filter'));
      }
      state.previewLang = state.editLang;
      if (!academyUi) refreshEditLanguages();
      previewLangDD.setItems(LANG_OPTIONS, state.previewLang);
      if (state.role === 'translate') state.mode = 'translate';

      // UX-118: Support deep linking from Responses reviewer comments with archived-step fallback
      if (openedFromResponses) {
        var retBar = document.getElementById('el-return-responses');
        var retLink = document.getElementById('el-return-responses-link');
        if (retBar && retLink) {
          var reportURL = new URL(Model.coursePaths(expeditionId).report, window.location.origin);
          if (academyUi && !grantToken) {
            reportURL.search = urlParams.get('filters') || '';
            backLink.href = reportURL.href;
          }
          retLink.href = reportURL.pathname + reportURL.search;
          retBar.hidden = false;
        }
      }
      wireOutlineResults();
      resumeEditingTurn();
      restoreEditingPosition();
      if (deepStepId) {
        var matchedMod = (state.exp.modules || []).find(function (m) {
          return (!deepModuleId || m.id === deepModuleId) && (m.steps || []).some(function (s) { return s.id === deepStepId; });
        }) || (state.exp.modules || []).find(function (m) {
          return (m.steps || []).some(function (s) { return s.id === deepStepId; });
        });
        if (matchedMod) {
          var matchedStep = matchedMod.steps.find(function (s) { return s.id === deepStepId; });
          state.selectedTarget = { type: 'step', moduleId: matchedMod.id, stepId: matchedStep.id };
          state.selectedBlockId = (matchedStep.blocks && matchedStep.blocks[0]) ? matchedStep.blocks[0].id : '';
        } else {
          showToast(uiText('That commented step was removed or archived — showing Start Page instead.'));
        }
      }

      setSaveStatus(uiText('Saved'), true, false);
      if (canEditStructure()) await acquireLease(false);
      setMode(state.mode);
      showSmallTip();
      if (academyUi && state.mode === 'translate' && urlParams.has('veld')) {
        var fieldKey = urlParams.get('veld');
        if (Model.extractTranslationRows(state.exp, state.trSource, state.trTarget).some(row => row.key === fieldKey)) {
          jumpToTranslationField(fieldKey);
        }
      }
      if (academyUi && state.mode === 'translate' && location.hash === '#el-tr-drawings-title') {
        const title = document.getElementById('el-tr-drawings-title');
        if (title) {
          title.tabIndex = -1;
          title.focus();
          title.scrollIntoView({ block: 'center' });
        }
      }
      if (canEditStructure() && urlParams.get('panel') === 'sharing') openShareDialog();
    } catch (err) {
      if (!academyUi) {
        showUnavailable(err.message);
        return;
      }
      // No connection, a server that did not answer or a gateway page can pass: the page offers to try again.
      // A link or an expedition that is gone, or a role without access, says so with the way on.
      var passing = err.offline || !err.status || err.status >= 500 || err.status === 429 || !err.data;
      showUnavailable(err.offline || !passing ? err.message : uiText('builder.loadFailed'), {
        retry: passing,
        help: grantToken && !passing ? uiText('builder.askNewTranslatorLink') : '',
      });
    }
  }

  // Tries again to open the expedition after it did not open (Academy). An expedition that did open, and failed
  // later on the way, opens again with the page.
  function openAgain(button) {
    if (state.exp) {
      window.location.reload();
      return;
    }
    var hadFocus = document.activeElement === button;
    document.querySelector('.el-editor-unavailable')?.remove();
    hiddenForError.splice(0).forEach(function (node) { node.hidden = false; });
    loadExpedition().then(function () {
      if (!hadFocus) return;
      // The keyboard stays where the page continues: at the button that tries again, or at the open workspace.
      var next = document.querySelector('.el-editor-unavailable .btn') || document.querySelector('.el-mode-tab.is-active');
      if (next) next.focus();
    });
  }

  if (academyUi && !grantToken) {
  }
  // Escape closes what is open, or lets go of the chosen block. It never leaves the editor.
  var menuWasOpen = false;
  if (academyUi) {
    window.addEventListener('keydown', function (event) {
      if (event.key !== 'Escape') return;
      // Menus close themselves on Escape before this listener hears it again below.
      menuWasOpen = !!document.querySelector('dialog[open], .el-dd.is-open, [aria-haspopup][aria-expanded="true"], #ac-nav-toggle[aria-expanded="true"], #el-utilities-toggle[aria-expanded="true"], .academy-control-tip:not([hidden]), details.el-tr-transfer[open]');
    }, true);
    window.addEventListener('keydown', function (event) {
      if (event.key !== 'Escape' || event.defaultPrevented || event.repeat || event.isComposing || !state.exp || menuWasOpen) return;
      var details = (event.target.closest && event.target.closest('details[open]')) || null;
      if (details) {
        event.preventDefault();
        details.open = false;
        details.querySelector('summary')?.focus();
        return;
      }
      if (event.target.closest?.('input, textarea, select, #el-inspector [contenteditable]') || state.mode !== 'edit' || !state.selectedBlockId) return;
      var wrap = canvasCardEl.querySelector('[data-wrap-block-id="' + CSS.escape(state.selectedBlockId) + '"]');
      var pair = currentModuleAndStep();
      if (!pair.step) return;
      event.preventDefault();
      if (event.target.isContentEditable) event.target.blur();
      syncBlockSelectionInDom(pair, '');
      if (wrap) {
        wrap.tabIndex = -1;
        wrap.focus({ preventScroll: true });
      }
    });
  }

  /* ---- Leaving the editor: save first, then go ---- */
  function unsavedWork() {
    return savedVersion !== saveVersion || hasPendingTranslations() || uploadsInProgress > 0;
  }
  // Every way out of the editor saves what is pending first and asks in the Academy's own dialog when that fails.
  var leaving = false;
  // `arrival` (Academy): the part of the next page where the keyboard starts, such as the sharing panel for Delen.
  async function leaveTo(url, arrival) {
    if (leaving) return;
    leaving = true;
    try {
      if (canEditStructure() && savedVersion !== saveVersion && !resolveConflict) {
        clearTimeout(state.saveTimer);
        await queueStructureSave();
      }
      if (hasPendingTranslations()) {
        clearTimeout(state.trSaveTimer);
        await saveTranslationsNow();
      }
      if (unsavedWork() && !academyUi) {
        // Lecture Processor keeps the browser's own question before it leaves.
        window.location.assign(url);
        return;
      }
      if (unsavedWork()) {
        var go = await showConfirmDialog(uiText('builder.leaveTitle'),
          uploadsInProgress && savedVersion === saveVersion && !hasPendingTranslations() ? uiText('builder.leaveUploading') : uiText('builder.leaveUnsaved'),
          uiText('builder.leaveAnyway'));
        if (!go) return;
      }
      allowLeave = true;
      if (arrival) try { sessionStorage.setItem('xped-arrive-at', arrival); } catch (_) { /* the page opens as usual */ }
      window.location.assign(url);
      // Should the page stay after all, it asks again before it goes.
      setTimeout(function () { allowLeave = false; }, 2000);
    } finally {
      leaving = false;
    }
  }
  // Links out of the editor (back, Presenteren, the menu) wait for the save; a new tab needs no waiting.
  document.addEventListener('click', function (event) {
    var link = academyUi && event.target.closest && event.target.closest('a[href]');
    if (!link || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if ((link.target && link.target !== '_self') || link.hasAttribute('download')) return;
    var url = new URL(link.href, window.location.href);
    if (url.origin !== window.location.origin || (url.pathname === window.location.pathname && url.hash)) return;
    if (!unsavedWork()) return;
    event.preventDefault();
    leaveTo(url.href);
  });
  window.addEventListener('beforeunload', function (event) {
    if (!leavingAccount && !allowLeave && unsavedWork()) {
      event.preventDefault();
      event.returnValue = '';
    }
  });
  // A phone shows no question when the page goes away: send what is pending at once. A hidden tab may still
  // run, so it saves through the queue, after any save under way, and reads the answer. A page that goes away
  // sends what did not go out yet in a request of its own that can outlive it (up to about 60 KB), with the
  // current editing turn and revision. Translation changes carry the original field values in Academy;
  // sending the same edit alongside an in-flight save would still create a redundant request.
  // Coming back, the editing turn is renewed, since timers sleep in a hidden tab.
  function translationsMark(target, texts, media) { return JSON.stringify([target, texts, media, state.trPendingReviews]); }
  function sendPendingNow(goingAway) {
    if (leavingAccount || !state.exp) return;
    var base = '/api/elearning/expeditions/' + encodeURIComponent(expeditionId);
    if (canEditStructure() && canResumeSave() && savedVersion !== saveVersion && !resolveConflict && sentOnHide !== saveVersion) {
      clearTimeout(state.saveTimer);
      if (!goingAway) writing = writing.then(function () { return saveNow({ keepalive: true }); });
      else if (state.leaseToken) {
        sentOnHide = saveVersion;
        sendDirectly(base, 'PUT', Object.assign({}, state.exp, {
          lease_token: state.leaseToken, base_revision: state.exp.revision || 1, editedLanguage: state.editLang, compactReply: true,
        }));
      }
    }
    var mark = translationsMark(state.trTarget, state.trPendingTexts, state.trPendingMedia);
    if (hasPendingTranslations() && !state.trConflict && translationsSentOnHide !== mark && !(goingAway && translationSaving)) {
      clearTimeout(state.trSaveTimer);
      if (!goingAway) writing = writing.then(function () { return persistTranslations({ keepalive: true }); });
      else {
        translationsSentOnHide = mark;
        sendDirectly(base + '/translations', 'POST', translationPayload(state.trTarget, state.trPendingTexts, state.trPendingMedia));
      }
    }
  }
  function sendDirectly(url, method, payload) {
    var body = JSON.stringify(payload);
    try {
      request(url, { method: method, body: body, keepalive: keepaliveFits(body) }).catch(function () { /* the page is going */ });
    } catch (_) { /* signed out */ }
  }
  window.addEventListener('pagehide', function () { stopWatching(); sendPendingNow(true); });
  // Back online, what waited is saved without a click (Academy).
  if (academyUi) {
    window.addEventListener('online', function () {
      stopWatching();
      watchTurn();
      if (!state.exp || leavingAccount || !canEditStructure() || !canResumeSave() || resolveConflict || savedVersion === saveVersion) return;
      retryStructureSave();
    });
  }
  // A page that comes back from the browser's cache saves what is still open; the revision check above
  // makes a save that arrived meanwhile take the turn again and merge.
  window.addEventListener('pageshow', function (event) {
    if (!event.persisted || !state.exp) return;
    watchTurn();
    sentOnHide = -1;
    translationsSentOnHide = '';
    if (canEditStructure() && savedVersion !== saveVersion && !resolveConflict) queueStructureSave();
    if (hasPendingTranslations()) saveTranslationsNow();
  });
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') { stopWatching(); sendPendingNow(false); return; }
    watchTurn();
    sentOnHide = -1;
    translationsSentOnHide = '';
    // Anything still open is saved now: timers wait while a tab is hidden.
    if (state.exp && canEditStructure() && savedVersion !== saveVersion && !resolveConflict && !leavingAccount) queueStructureSave();
    if (!state.exp || leavingAccount || resolveConflict || !canEditStructure() || !state.leaseToken || Date.now() - leaseRenewedAt < 15000) return;
    renewTurn();
  });
  if (grantToken) {
    loadExpedition();
  } else if (!auth) {
    showUnavailable(uiText('Sign-in is temporarily unavailable. Reload this page to try again.'));
  } else {
    bootstrap.onAuthStateReady(auth, function (user) {
      if (loadedAccount && (activeUser?.uid || '') !== (user?.uid || '')) {
        leavingAccount = true;
        stopWatching();
        clearTimeout(state.saveTimer);
        clearTimeout(state.trSaveTimer);
        clearInterval(state.leaseTimer);
        resetMedia();
        document.body.hidden = true;
        window.location.reload();
        return;
      }
      activeUser = user;
      accountSession = authClient.captureSession();
      loadedAccount = true;
      if (user) loadExpedition();
      else showUnavailable(uiText('Sign in required'));
    });
  }
})();
