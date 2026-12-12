(function () {
  'use strict';
  var platformDownload = window.Xped.download;
  var platformUx = window.Xped.ux;
  var platformBootstrap = window.Xped.bootstrap;
  var platformAuth = window.Xped.auth;

  var i18n = window.Xped.i18n;
  var uiText = i18n.t;
  var Model = window.XpedElearningModel;
  var charts = window.XpedReportCharts;
  var chartBar = charts.bar;
  var chartNote = charts.note;
  var expeditionId = document.body.dataset.expeditionId || '';
  var kpisEl = document.getElementById('el-resp-kpis');
  var groupsEl = document.getElementById('el-resp-groups');
  var funnelEl = document.getElementById('el-resp-funnel');
  var blocksEl = document.getElementById('el-resp-blocks');
  var feedbackEl = document.getElementById('el-resp-feedback');

  var groupField = document.getElementById('academy-report-groups');
  var activeGroups = new Set();
  var cohortMeta = {};
  var dates = document.getElementById('academy-date-filter');
  var fromDate = dates.elements.from;
  var toDate = dates.elements.to;
  var chips = document.getElementById('academy-filter-chips');
  var langSelect = document.getElementById('el-resp-lang');
  var kindSelect = document.getElementById('academy-report-kind');
  var meetingFilter = '';
  var pageTitle = document.title;
  var periodSelect = document.getElementById('el-resp-period');
  var timeEl = document.getElementById('el-resp-time');
  var trendEl = document.getElementById('el-resp-trend');
  var orderEl = document.getElementById('el-resp-order');
  var status = document.getElementById('el-resp-status');
  var report = document.getElementById('el-response-report');
  var actions = document.getElementById('el-response-actions');
  var label = document.getElementById('el-resp-expedition');
  var retry = document.getElementById('el-resp-retry');
  var exportFilteredBtn = document.getElementById('el-resp-export-csv');
  var resetZone = document.getElementById('academy-reset-zone');
  var resetZoneTitle = document.getElementById('academy-reset-zone-title');
  var resetZoneNote = document.getElementById('academy-reset-zone-note');
  var resetButton = document.getElementById('academy-report-reset');
  var resetDialog = document.getElementById('academy-reset-dialog');
  var resetClose = document.getElementById('academy-reset-close');
  var resetConfirm = document.getElementById('academy-reset-confirm');
  var resetCancel = document.getElementById('academy-reset-cancel');
  var resetError = document.getElementById('academy-reset-error');
  var resetAgree = document.getElementById('academy-reset-agree');
  var noticeBox = document.getElementById('el-resp-notice');
  var noticeText = document.getElementById('el-resp-notice-text');
  var signinLink = document.getElementById('el-signin');
  var coursesLink = document.getElementById('el-resp-courses');
  var partTabs = document.getElementById('ac-report-tabs');
  var subheading = document.querySelector('.xc-report-subheading');
  /* Until the first answer, the hero's buttons and picture, the course tabs and the filters keep their place
     without showing (data-reserve in the template), so nothing moves when they appear. Hiding one of them in that
     time keeps its place; showing it ends the reservation; settle() hides whatever was not shown. */
  var reserved = new Set(document.querySelectorAll('.xc-report-shell [data-reserve]'));
  function show(element, visible) {
    if (visible) {
      reserved.delete(element);
      element.removeAttribute('data-reserve');
      element.hidden = false;
    } else if (!reserved.has(element)) element.hidden = true;
  }
  function settle() {
    reserved.forEach(function (element) { element.removeAttribute('data-reserve'); element.hidden = true; });
    reserved.clear();
  }
  var loadController = null;
  var groupTimer = 0;
  var resetOffer;
  var resetAction;
  var hasLoadedOnce = false;
  var requestId = 0;
  var auth;
  try { auth = platformBootstrap.getAuth(); } catch (_) { /* SDK unavailable */ }
  if (!auth && document.querySelector('meta[name="academy-signin"]')) {
    settle();
    noticeBox.dataset.tone = 'warning';
    noticeBox.setAttribute('role', 'status');
    document.getElementById('el-resp-notice-text').textContent = uiText('Sign-in is temporarily unavailable. Reload this page to try again.');
    noticeBox.hidden = false;
    return;
  }
  var authClient = platformAuth.createAuthClient(auth);
  // A request that never reached the server says so in the page's language, not in the browser's English.
  // The groups dialog and the station estimates use the same client.
  var client = Object.assign({}, authClient, {
    authFetch: function () {
      return authClient.authFetch.apply(authClient, arguments).catch(function (error) {
        if (!(error instanceof TypeError) && !(error && error.code === 'auth/network-request-failed')) throw error;
        var offline = new Error(uiText('shared.offline'));
        offline.offline = true;
        throw offline;
      });
    },
  });
  groupField.addEventListener('change', function (event) {
    var box = event.target;
    if (box.checked) activeGroups.add(box.value); else activeGroups.delete(box.value);
    // Several quick ticks become one request.
    clearTimeout(groupTimer);
    groupTimer = setTimeout(loadResponses, 300);
  });
  dates.addEventListener('submit', function (event) {
    event.preventDefault();
    if (fromDate.value && toDate.value && toDate.value < fromDate.value) {
      toDate.setCustomValidity(uiText('report.invalidDates'));
      toDate.reportValidity();
      return;
    }
    setSelect(periodSelect, fromDate.value || toDate.value ? 'custom' : '');
    dates.parentElement.open = false;
    loadResponses();
  });
  dates.addEventListener('input',function () { toDate.setCustomValidity(''); });
  // A filter panel that opens near the bottom of the screen brings itself into view, its last button included.
  document.querySelectorAll('.ac-filter .academy-filter-menu').forEach(function (menu) {
    menu.addEventListener('toggle', function () {
      var panel = menu.open && menu.querySelector(':scope > :not(summary)');
      if (panel && panel.getBoundingClientRect().bottom > window.innerHeight) panel.scrollIntoView({ block: 'nearest' });
    });
  });
  // The hero matches the other course tabs: status, size of the route, one main button and the picture.
  var heroCoverKey = '';
  var heroCoverURL = '';
  function showHeroRoute(modules) {
    var steps = modules.reduce(function (count, mod) { return count + (mod.steps || []).length; }, 0);
    document.getElementById('academy-report-count').textContent = uiText('count.stations', { count: modules.length }) + ' · ' + uiText('count.steps', { count: steps });
    var strip = document.getElementById('academy-report-strip');
    strip.replaceChildren();
    if (window.XpedAcademyControls && modules.length) strip.append(window.XpedAcademyControls.routeStrip(modules, { size: 'regular' }));
  }
  async function showHeroCover(cover, key) {
    var box = document.getElementById('academy-report-cover');
    var image = document.getElementById('academy-report-cover-image');
    if (!cover || cover.kind === 'none') return;
    // The box takes the picture's size at once, so the picture fills it later without moving the page.
    box.classList.remove('is-empty');
    var source;
    if (cover.kind === 'xped' && /^\/static\/images\/xped\/[a-zA-Z0-9_.-]+$/.test(cover.staticPath || '')) {
      var sources = Model && Model.xpedImageSources ? Model.xpedImageSources(cover.staticPath, { height: 126 }) : null;
      source = sources ? sources.src : cover.staticPath;
      if (sources && sources.srcset) { image.sizes = sources.sizes; image.srcset = sources.srcset; }
    } else if (cover.kind === 'asset' && cover.assetId) {
      var response = await client.authFetch('/api/elearning/expeditions/' + encodeURIComponent(expeditionId) + '/assets/' + encodeURIComponent(cover.assetId));
      if (!response.ok) return;
      var blob = await response.blob();
      if (key !== heroCoverKey || !blob.type.startsWith('image/')) return;
      source = heroCoverURL = URL.createObjectURL(blob);
    } else return;
    image.onload = function () { if (key === heroCoverKey) show(box, true); };
    image.onerror = function () { if (key === heroCoverKey) box.classList.add('is-empty'); };
    image.src = source;
  }
  /* Whether your own presentation of this course runs now. An e-learning course offers Presenteren only to continue
     that presentation. The page asks when it first shows the course, again when it comes back into view (at most
     once in five seconds, as the course page does), and right before the button is followed, so a presentation
     that ended elsewhere is never started anew from here. */
  var ASK_AGAIN = 5000;
  var heroCourse = null;
  var ownRunning = false;
  var ownAskedAt = 0;
  var ownAsking = null;
  var ownTimer = 0;
  function resumes(course) {
    return !!course && ['owner', 'edit'].includes(course.role) && !['presentation', 'hybrid'].includes(course.deliveryMode);
  }
  function askOwnPresentation() {
    if (ownAsking) return ownAsking;
    clearTimeout(ownTimer);
    ownAskedAt = Date.now();
    ownAsking = client.authFetch('/api/elearning/expeditions/' + encodeURIComponent(expeditionId) + '/live-status', { cache: 'no-store' })
      .then(function (response) { return response.ok ? response.json() : null; })
      .then(function (status) { return !!(status && status.session); }, function () { return false; })
      .then(function (running) {
        ownAsking = null;
        ownRunning = running;
        showPresent();
        return running;
      });
    return ownAsking;
  }
  function askOwnPresentationSoon() {
    if (!resumes(heroCourse) || ownAsking || document.hidden) return;
    clearTimeout(ownTimer);
    ownTimer = setTimeout(askOwnPresentation, Math.max(0, ownAskedAt + ASK_AGAIN - Date.now()));
  }
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) clearTimeout(ownTimer);
    else askOwnPresentationSoon();
  });
  window.addEventListener('pageshow', function (event) { if (event.persisted) askOwnPresentationSoon(); });
  function showPresent() {
    var course = heroCourse;
    if (!course) return;
    var edit = document.getElementById('academy-report-editor');
    var present = document.getElementById('academy-report-present');
    var presenting = course.deliveryMode === 'presentation';
    var editable = ['owner', 'edit'].includes(course.role);
    var resume = resumes(course) && ownRunning;
    var focused = document.activeElement === present;
    present.hidden = !editable || !(presenting || course.deliveryMode === 'hybrid' || resume);
    present.textContent = resume ? uiText('workspace.presentResume') : uiText('workspace.present');
    present.classList.toggle('is-secondary', !presenting && !resume);
    edit.classList.toggle('is-secondary', editable && (presenting || resume));
    // Only a button that is not in its place moves, so a button with the focus keeps it.
    if (presenting && editable) {
      if (present.nextElementSibling !== edit) edit.before(present);
    } else if (edit.nextElementSibling !== present) present.before(edit);
    // A button that goes while it has the focus hands it to the editor's button beside it.
    if (focused && present.hidden) edit.focus();
  }
  /* Continuing checks first that the presentation still runs; one that ended is not started again. Because of that
     check, a middle click or Cmd-click on a running presentation's button opens it in this tab, not in a new one. */
  function continuePresenting(event) {
    if (!resumes(heroCourse) || (event.type === 'auxclick' && event.button !== 1)) return;
    event.preventDefault();
    var target = event.currentTarget.href;
    askOwnPresentation().then(function (running) { if (running) window.location.assign(target); });
  }
  var presentLink = document.getElementById('academy-report-present');
  presentLink.addEventListener('click', continuePresenting);
  presentLink.addEventListener('auxclick', continuePresenting);
  function renderHero(course) {
    var mark = document.getElementById('academy-report-status');
    mark.textContent = i18n.courseStatus(course)[1];
    mark.classList.toggle('is-live', !!course.shareEnabled);
    mark.hidden = false;
    var editable = ['owner', 'edit'].includes(course.role);
    heroCourse = course;
    showPresent();
    if (resumes(course) && !ownAskedAt) askOwnPresentation();
    show(document.getElementById('academy-report-cover-edit'), editable);
    // Owners and co-authors may change the picture; the version history is theirs too, as on the course page.
    document.getElementById('academy-report-versions').hidden = !editable;
    var key = JSON.stringify(course.coverMedia || null);
    if (key === heroCoverKey) return;
    clearCover();
    heroCoverKey = key;
    show(document.getElementById('academy-report-cover'), editable);
    // Without its picture the box is the empty frame again; the header stays usable.
    showHeroCover(course.coverMedia, key).then(function () {
      if (key === heroCoverKey && !document.getElementById('academy-report-cover-image').getAttribute('src')) document.getElementById('academy-report-cover').classList.add('is-empty');
    }, function () { if (key === heroCoverKey) document.getElementById('academy-report-cover').classList.add('is-empty'); });
  }
  function clearCover() {
    heroCoverKey = '';
    if (heroCoverURL) { URL.revokeObjectURL(heroCoverURL); heroCoverURL = ''; }
    var box = document.getElementById('academy-report-cover');
    var image = document.getElementById('academy-report-cover-image');
    show(box, false);
    box.classList.add('is-empty');
    image.onload = image.onerror = null;
    image.removeAttribute('src');
    image.removeAttribute('srcset');
  }
  function clearHero() {
    clearCover();
    show(document.getElementById('academy-report-cover-edit'), false);
    document.getElementById('academy-report-status').hidden = true;
    document.getElementById('academy-report-present').hidden = true;
    document.getElementById('academy-report-count').textContent = '';
    document.getElementById('academy-report-strip').replaceChildren();
  }

  // Errors and sign-in prompts are one styled notice with their next step inside it.
  function showNotice(text, options) {
    var opts = options || {};
    noticeBox.dataset.tone = opts.tone || 'error';
    noticeBox.setAttribute('role', noticeBox.dataset.tone === 'error' ? 'alert' : 'status');
    noticeText.textContent = text;
    retry.hidden = !opts.retry;
    signinLink.hidden = !opts.signin;
    coursesLink.hidden = !opts.courses;
    noticeBox.hidden = false;
  }
  function hideNotice() {
    noticeBox.hidden = true;
    retry.hidden = true;
    signinLink.hidden = true;
    coursesLink.hidden = true;
  }
  // A course that is gone, or that this account may not open, is not a passing failure: the page keeps only the
  // notice and the way back, as the course page does.
  var shell = document.querySelector('.xc-report-shell');
  function showUnavailable(text, tone) {
    show(actions, false);
    partTabs.hidden = subheading.hidden = true;
    shell.classList.add('is-unavailable');
    showNotice(text, { tone: tone, courses: true });
  }
  // A value set from code also updates the Academy select that shows it.
  function setSelect(select, value) {
    select.value = value;
    if (platformUx && platformUx.refreshEnhancedSelect) platformUx.refreshEnhancedSelect(select);
  }
  langSelect.addEventListener('change', loadResponses);
  kindSelect.addEventListener('change', function () { meetingFilter = ''; loadResponses(); });
  // One choice for the period: an own period opens its two dates.
  periodSelect.addEventListener('change', function () {
    if (periodSelect.value === 'custom') {
      setTimeout(function () { dates.parentElement.open = true; fromDate.focus(); }, 0);
      return;
    }
    fromDate.value = toDate.value = '';
    loadResponses();
  });
  retry.addEventListener('click', loadResponses);
  window.Xped.reportGroups.init({
    id: expeditionId, client: client, groupName: groupName, query: filterQuery, reload: loadResponses,
    showMeeting: function (id) { meetingFilter = id; activeGroups.clear(); setSelect(kindSelect, ''); loadResponses(); },
  });

  // Floating filter/export <details> popovers close on outside click, Escape, or opening another popover.
  var filterPopovers = Array.from(document.querySelectorAll('details.academy-filter-menu, details.academy-report-exports'));
  filterPopovers.forEach(function (menu) {
    menu.addEventListener('toggle', function () {
      if (!menu.open) return;
      filterPopovers.forEach(function (other) {
        if (other !== menu && other.open) other.open = false;
      });
    });
  });
  document.addEventListener('click', function (event) {
    filterPopovers.forEach(function (menu) {
      if (menu.open && !menu.contains(event.target)) menu.open = false;
    });
  });
  document.addEventListener('keydown', function (event) {
    if (event.key !== 'Escape') return;
    filterPopovers.forEach(function (menu) {
      if (menu.open) {
        menu.open = false;
        var summary = menu.querySelector('summary');
        if (summary) summary.focus();
      }
    });
  });

  function activityName(type) {
    var names = {
      mcq: uiText('report.activity.mcq'),
      myth_fact: uiText('report.activity.myth_fact'),
      scale: uiText('report.activity.scale'),
      wordcloud: uiText('report.activity.wordcloud'),
      ranking: uiText('report.activity.ranking'),
      reflection: uiText('report.activity.reflection'),
      balance_scale: uiText('report.activity.balance_scale'),
      mini_plan: uiText('report.activity.mini_plan'),
    };
    return names[type] || Model.getBlockMeta(type).label;
  }

  function formatDuration(seconds) {
    return i18n.duration(seconds, 'compact');
  }
  function formatDurationRange(low, high) {
    if (!Number.isFinite(low) || !Number.isFinite(high)) return '—';
    return formatDuration(low) + ' – ' + formatDuration(high);
  }
  function formatPercent(value) {
    return i18n.percent(value);
  }
  function formatScore(value) {
    return charts.score(value, i18n.locale);
  }
  function chartRow(name, count, percent, good) {
    return charts.row(name, count, percent, good, formatPercent);
  }

  // Filters live in the address, so a report view can be shared or reloaded.
  function filterQuery() {
    var qs = new URLSearchParams();
    activeGroups.forEach(function (name) { qs.append('cohort', name); });
    if (fromDate.value) qs.set('from', fromDate.value);
    if (toDate.value) qs.set('to', toDate.value);
    if (kindSelect.value) qs.set('kind', kindSelect.value);
    if (meetingFilter) qs.set('meeting', meetingFilter);
    if (langSelect.value) qs.set('language', langSelect.value);
    if (periodSelect.value && periodSelect.value !== 'custom') qs.set('days', periodSelect.value);
    return qs;
  }
  function syncAddress() {
    var qs = filterQuery();
    var address = new URLSearchParams(qs);
    // The view (tab, question order, comparison, table sort) stays in the address next to the filters.
    var current = new URLSearchParams(window.location.search);
    ['tab', 'order', 'compare', 'pick', 'sort', 'desc'].forEach(function (key) {
      current.getAll(key).forEach(function (value) { address.append(key, value); });
    });
    window.history.replaceState(window.history.state, '', window.location.pathname + (address.size ? '?' + address : '') + window.location.hash);
    var editorLink = document.getElementById('academy-report-editor');
    var editorQuery = new URLSearchParams({ from: 'responses' });
    if (qs.size) editorQuery.set('filters', qs.toString());
    var editPath = Model.coursePaths(expeditionId).edit;
    editorLink.href = editPath + '?' + editorQuery;
    editorQuery.set('modus', 'voorbeeld');
    document.getElementById('academy-report-preview').href = editPath + '?' + editorQuery;
  }
  function periodName(days) {
    if (days === '1') return uiText('report.today');
    if (days === 'quarter') return uiText('report.thisQuarter');
    return days ? uiText('Last {n} days', { n: days }) : uiText('All time');
  }
  // Options are rebuilt rather than relabelled, so the enhanced select picks up the new text.
  function labelPeriods() {
    var value = periodSelect.value;
    periodSelect.setAttribute('aria-label', uiText('Period'));
    periodSelect.replaceChildren.apply(periodSelect, ['', '1', '7', '30', '90', 'quarter'].map(function (days) {
      return new Option(periodName(days), days);
    }).concat([new Option(uiText('report.customPeriod'), 'custom')]));
    periodSelect.value = fromDate.value || toDate.value ? 'custom' : value === 'custom' ? '' : value;
  }
  (function restoreFilters() {
    var params = new URLSearchParams(window.location.search);
    labelPeriods();
    if (/^(1|7|30|90|quarter)$/.test(params.get('days') || '')) periodSelect.value = params.get('days');
    var lang = params.get('language') || '';
    if (Array.from(langSelect.options).some(function (option) { return option.value === lang; })) langSelect.value = lang;
    if (['live', 'self'].includes(params.get('kind'))) kindSelect.value = params.get('kind');
    // Earlier links named a meeting as if it were a group.
    var isMeeting = function (name) { return /^live-\d{8}-[a-z0-9]{6}$/.test(name); };
    meetingFilter = params.getAll('meeting').concat(params.getAll('cohort')).find(isMeeting) || '';
    activeGroups = new Set(params.getAll('cohort').filter(function (name) { return /^[a-zA-Z0-9_.-]{1,48}$/.test(name) && !isMeeting(name); }));
    fromDate.value = params.get('from') || '';
    toDate.value = params.get('to') || '';
    if (fromDate.value || toDate.value) periodSelect.value = 'custom';
    [periodSelect, langSelect, kindSelect].forEach(function (select) { setSelect(select, select.value); });
  })();

  // A gateway can answer with an HTML page; only JSON bodies are read.
  async function readJson(response) {
    try { return await response.json(); } catch (_) { return null; }
  }
  function serverError(data, fallback) {
    return data && typeof data.error === 'string' && data.error ? uiText(data.error) : fallback;
  }

  function groupName(value) {
    if (cohortMeta[value] && cohortMeta[value].name) return cohortMeta[value].name;
    if (/^live-\d{8}-[a-z0-9]{6}$/.test(value)) return window.Xped.reportGroups.meetingName(value);
    return value === 'default' ? uiText('report.ungrouped') : value;
  }

  function renderFilterControls(cohorts, meta) {
    cohortMeta = meta || {};
    var legend = groupField.querySelector('legend');
    groupField.replaceChildren(legend);
    new Set([...cohorts, ...activeGroups]).forEach(function (name) {
      var label = document.createElement('label'), box = document.createElement('input');
      box.type = 'checkbox';
      box.value = name;
      box.checked = activeGroups.has(name);
      label.append(box);
      var info = cohortMeta[name];
      if (info && info.configured) {
        var dot = document.createElement('span');
        dot.className = 'ac-group-dot';
        dot.dataset.groupTone = String(Number(info.tone) % 4);
        dot.setAttribute('aria-hidden', 'true');
        label.append(dot);
      }
      var text = document.createElement('span');
      text.setAttribute('translate', 'no');
      text.textContent = groupName(name);
      label.append(text);
      groupField.append(label);
    });
    if (!cohorts.length && !activeGroups.size) {
      var empty = document.createElement('p');
      empty.textContent = uiText('report.noGroups');
      groupField.append(empty);
    }

    document.getElementById('academy-groups-summary').textContent = activeGroups.size
      ? Array.from(activeGroups).map(groupName).join(', ') : uiText('report.allGroups');

    // Rebuilding the chips keeps keyboard focus on the same filter, when it is still applied.
    var focusedFilter = chips.contains(document.activeElement) ? document.activeElement.dataset.filter : '';
    chips.replaceChildren();
    for (const [key, value] of filterQuery()) {
      var chip = document.createElement('button');
      chip.type = 'button';
      chip.dataset.filter = key + '=' + value;
      var labels = {cohort:groupName(value),from:uiText('report.fromPrefix', { date: filterDate(value) }),
        to:uiText('report.untilPrefix', { date: filterDate(value) }),language:value.toUpperCase(),
        kind:value === 'live' ? uiText('report.kindLive') : uiText('report.kindSelf'),meeting:groupName(value),days:periodName(value)};
      chip.textContent = labels[key] + ' ×';
      chip.setAttribute('aria-label',uiText('report.removeFilter', { name: labels[key] }));
      chip.onclick = function () {
        if (key === 'cohort') activeGroups.delete(value);
        if (key === 'language') setSelect(langSelect, '');
        if (key === 'kind') setSelect(kindSelect, '');
        if (key === 'meeting') meetingFilter='';
        if (key === 'days') setSelect(periodSelect, '');
        if (key === 'from') fromDate.value='';
        if (key === 'to') toDate.value='';
        // The removed chip is gone at once; focus moves to the next filter, or to the filter menu.
        var next = this.nextElementSibling || this.previousElementSibling;
        this.remove();
        chips.hidden = !chips.childElementCount;
        (next || filterMenuSummary())?.focus();
        loadResponses();
      };
      chips.appendChild(chip);
    }
    chips.hidden = !chips.childElementCount;
    if (focusedFilter) {
      var again = Array.from(chips.children).find(function (chip) { return chip.dataset.filter === focusedFilter; });
      (again || chips.firstElementChild || filterMenuSummary())?.focus();
    }
  }
  function filterDate(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
    var day = new Date(value + 'T00:00:00Z');
    return isNaN(day) ? value : i18n.date(day, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  }
  function filterMenuSummary() {
    return document.querySelector('#el-response-actions details.academy-filter-menu > summary');
  }

  function renderGroupComparison(groups) {
    if (!groupsEl) return;
    var list = Array.isArray(groups) ? groups : [];
    var shouldShow = list.length > 0 && (list.some(function (g) { return g.configured; }) || list.length >= 2);
    groupsEl.hidden = !shouldShow;
    if (!shouldShow) {
      groupsEl.replaceChildren();
      return;
    }
    var head = document.createElement('div');
    head.className = 'ac-groups-head';
    var title = document.createElement('h2');
    title.id = 'el-resp-groups-title';
    title.textContent = uiText('report.groupComparison');
    head.append(title);

    var wrap = document.createElement('div');
    wrap.className = 'ac-groups-table-wrap';
    var table = document.createElement('table');
    table.className = 'ac-groups-table';
    var thead = table.createTHead().insertRow();
    [
      uiText('report.groupColumn'),
      uiText('report.sessionsColumn'),
      uiText('Completed'),
      uiText('Median active time'),
      uiText('Clarity'),
      uiText('Engagement'),
      uiText('report.filterColumn'),
    ].forEach(function (headingText) {
      var th = document.createElement('th');
      th.scope = 'col';
      th.textContent = headingText;
      thead.append(th);
    });
    var tbody = table.createTBody();
    list.forEach(function (group) {
      var tr = tbody.insertRow();
      var isFiltered = activeGroups.has(group.slug);
      if (isFiltered) tr.className = 'is-filtered';

      var nameCell = document.createElement('th');
      nameCell.scope = 'row';
      var nameWrap = document.createElement('span');
      nameWrap.className = 'ac-group-cell-name';
      if (group.configured) {
        var dot = document.createElement('span');
        dot.className = 'ac-group-dot';
        dot.dataset.groupTone = String(Number(group.tone) % 4);
        dot.setAttribute('aria-hidden', 'true');
        nameWrap.append(dot);
      }
      var nameText = document.createElement('span');
      nameText.setAttribute('translate', 'no');
      nameText.textContent = group.name || groupName(group.slug);
      nameWrap.append(nameText);
      nameCell.append(nameWrap);
      tr.append(nameCell);

      var sessionCount = Number(group.sessions) || 0;
      var sessionsCell = tr.insertCell();
      sessionsCell.textContent = String(sessionCount);

      var compCell = tr.insertCell();
      if (sessionCount > 0 && group.completionRate !== null) {
        var compWrap = document.createElement('div');
        compWrap.className = 'ac-group-completion';
        var pctText = document.createElement('span');
        pctText.textContent = formatPercent(group.completionRate || 0);
        compWrap.append(pctText, chartBar(group.completionRate || 0, 'ac-group-bar'));
        compCell.append(compWrap);
      } else {
        compCell.textContent = '—';
      }

      var timeCell = tr.insertCell();
      timeCell.textContent = group.medianActiveSeconds != null ? formatDuration(group.medianActiveSeconds) : '—';

      var clarityCell = tr.insertCell();
      clarityCell.textContent = group.avgClarity != null ? uiText('{value} / 5', { value: formatScore(group.avgClarity) }) : '—';

      var engageCell = tr.insertCell();
      engageCell.textContent = group.avgEngagement != null ? uiText('{value} / 5', { value: formatScore(group.avgEngagement) }) : '—';

      var filterCell = tr.insertCell();
      var filterBtn = document.createElement('button');
      filterBtn.type = 'button';
      filterBtn.className = 'btn small ac-group-filter-btn' + (isFiltered ? ' is-active' : '');
      filterBtn.setAttribute('aria-pressed', String(isFiltered));
      filterBtn.textContent = isFiltered ? uiText('report.filtered') : uiText('report.filterGroup');
      filterBtn.addEventListener('click', function () {
        if (activeGroups.has(group.slug)) activeGroups.delete(group.slug);
        else activeGroups.add(group.slug);
        loadResponses();
      });
      filterCell.append(filterBtn);
    });
    // A column that says nothing for any group only takes room.
    for (var column = 5; column >= 2; column--) {
      var cells = Array.from(tbody.rows).map(function (row) { return row.cells[column]; });
      if (cells.every(function (cell) { return cell.textContent === '—'; })) {
        cells.concat(thead.cells[column]).forEach(function (cell) { cell.remove(); });
      }
    }
    // On a phone each row becomes a card; every value keeps its column name beside it.
    Array.from(tbody.rows).forEach(function (row) {
      Array.from(row.cells).forEach(function (cell, index) {
        if (cell.tagName === 'TD' && thead.cells[index]) cell.dataset.column = thead.cells[index].textContent;
      });
    });
    wrap.append(table);
    groupsEl.replaceChildren(head, wrap, chartNote(uiText('report.groupComparisonNote')));
  }

  // A labelled bar for any measure: the label left, the value and detail right.
  function barRow(name, amountText, detailText, value, max, className) {
    var row = document.createElement('div');
    row.className = 'el-chart-row' + (className ? ' ' + className : '');
    var label = document.createElement('span');
    label.className = 'el-chart-label';
    label.setAttribute('translate', 'no');
    label.textContent = name;
    var amount = document.createElement('span');
    amount.className = 'el-chart-value';
    amount.setAttribute('translate', 'no');
    var strong = document.createElement('strong');
    strong.textContent = amountText;
    amount.appendChild(strong);
    if (detailText) {
      var detail = document.createElement('span');
      detail.textContent = detailText;
      amount.append(' ', detail);
    }
    row.append(label, amount, chartBar(value, '', max || 100));
    return row;
  }

  // A figure with an optional definition: an info button shows it, and the value is described by it.
  var definitionCount = 0;
  function splitFigure(label, value, good, own, definition) {
    var item = document.createElement('div');
    item.className = 'el-split-figure' + (good ? ' is-good' : '') + (definition ? ' has-definition' : '');
    var term = document.createElement('dt');
    term.textContent = label;
    if (own) term.setAttribute('translate', 'no');
    var amount = document.createElement('dd');
    amount.className = 'academy-metric-value';
    amount.textContent = value;
    item.append(term, amount);
    if (definition) {
      var text = document.createElement('dd');
      text.className = 'academy-metric-definition';
      text.id = 'academy-metric-definition-' + (++definitionCount);
      text.setAttribute('translate', 'no');
      text.hidden = true;
      text.textContent = definition;
      var info = document.createElement('button');
      info.type = 'button';
      info.className = 'academy-metric-info';
      info.textContent = 'i';
      info.setAttribute('translate', 'no');
      info.setAttribute('aria-label', uiText('About {name}', { name: label }));
      info.setAttribute('aria-expanded', 'false');
      info.setAttribute('aria-controls', text.id);
      info.addEventListener('click', function () {
        text.hidden = !text.hidden;
        info.setAttribute('aria-expanded', String(!text.hidden));
      });
      term.append(' ', info);
      amount.setAttribute('aria-describedby', text.id);
      item.appendChild(text);
    }
    return item;
  }

  // A station's time is compared with its estimate only from this many timed sessions.
  var MIN_ESTIMATE_SAMPLE = 5;

  // Time spent: course figures, then one bar per station that opens into its steps.
  function renderTime(data, reportLang, courseLang) {
    var summary = data.summary || {};
    var active = summary.activeSeconds;
    var title = document.createElement('h2');
    title.id = 'el-resp-time-title';
    title.setAttribute('translate', 'no');
    title.textContent = uiText('Time spent');
    timeEl.hidden = !(data.funnel || []).length;
    if (!active) {
      timeEl.replaceChildren(title, emptyCard(uiText('report.noTimeTitle'), uiText('No measured time yet. Time is only measured for learners who chose to share.')));
      return;
    }
    var figures = document.createElement('dl');
    figures.className = 'el-split-stats el-time-figures';
    figures.append(
      splitFigure(uiText('Median active time'), formatDuration(active.median), false, true, uiText('The middle active time per session, only for sessions with measured time. Active time counts while the page is open and the learner is using it, up to 15 minutes per visit.')),
      splitFigure(uiText('Middle half'), formatDurationRange(active.p25, active.p75), false, true, uiText('Half of the sessions with measured time fall between these two values (25th to 75th percentile).')),
      splitFigure(uiText('Sessions with measured time'), String(summary.timedSessions || active.count), false, true, uiText('Shared sessions whose active time was measured. This only happens after consent to time measurement.'))
    );
    var stations = (data.stations || []).filter(function (station) { return station.time; });
    var slowestStation = Math.max.apply(null, stations.map(function (station) { return station.time.median; }).concat(1));
    var list = document.createElement('div');
    list.className = 'el-time-stations';
    stations.forEach(function (station) {
      var estimate = Number(station.estimatedMinutes) || 0;
      var difference = estimate > 0 ? station.time.median - estimate * 60 : 0;
      var notable = estimate > 0 && station.time.count >= MIN_ESTIMATE_SAMPLE && Math.abs(difference) > estimate * 60 * 0.5;
      var detail = 'P75 ' + formatDuration(station.time.p75) + (estimate ? ' · ' + uiText('estimated {n} min', { n: estimate }) : '');
      var row = barRow(Model.getLocalized(station.moduleTitle, reportLang, courseLang), formatDuration(station.time.median),
        detail, station.time.median, slowestStation, notable ? (difference > 0 ? 'is-over' : 'is-under') : '');
      if (notable) {
        var flag = document.createElement('span');
        flag.className = 'el-chart-flag' + (difference < 0 ? ' is-under' : '');
        flag.textContent = difference > 0 ? uiText('+{amount} longer than estimated', { amount: formatDuration(difference) }) : uiText('−{amount} shorter than estimated', { amount: formatDuration(-difference) });
        flag.title = uiText('Shown when the median differs from the estimate by more than half and at least {n} sessions have measured time.', { n: MIN_ESTIMATE_SAMPLE });
        row.querySelector('.el-chart-value').append(' ', flag);
      }
      var item = document.createElement('details');
      item.className = 'el-time-station';
      // Opt out of the shared disclosure enhancer, which would restyle this chart row as a panel.
      item._appDisclosure = true;
      var head = document.createElement('summary');
      head.appendChild(row);
      var steps = document.createElement('div');
      steps.className = 'el-chart-rows el-time-steps';
      var stationSteps = (data.funnel || []).filter(function (step) { return step.moduleId === station.moduleId && step.time; });
      var slowestStep = Math.max.apply(null, stationSteps.map(function (step) { return step.time.median; }).concat(1));
      stationSteps.forEach(function (step) {
        steps.appendChild(barRow(Model.getLocalized(step.stepTitle, reportLang, courseLang), formatDuration(step.time.median),
          'P75 ' + formatDuration(step.time.p75) + ' · ' + uiText('n {n}', { n: step.time.count }), step.time.median, slowestStep));
      });
      item.append(head, steps);
      list.appendChild(item);
    });
    var distribution = document.createElement('figure');
    distribution.className = 'academy-time-distribution';
    var totals = stations.map(function (station) { return station.activeSecondsTotal || 0; });
    var total = totals.reduce(function (sum, value) { return sum+value; },0);
    var hasDistribution = totals.filter(function (seconds) { return seconds > 0; }).length > 1;
    if (hasDistribution) {
      var svg = svgNode('svg',{viewBox:'0 0 100 8',preserveAspectRatio:'none','aria-hidden':'true'});
      var shares = document.createElement('table');
      var shareCaption = shares.createCaption();
      shareCaption.textContent = uiText('report.stationTimeShare');
      var columns = shares.createTHead().insertRow();
      [uiText('report.stationColumn'), uiText('report.timeShareColumn')].forEach(function (name) {
        var heading = document.createElement('th');
        heading.scope = 'col';
        heading.textContent = name;
        columns.append(heading);
      });
      var values = shares.createTBody();
      var left = 0;
      stations.forEach(function (station,i) {
        var percent = 100*totals[i]/total;
        var row = values.insertRow();
        var stationName = document.createElement('th');
        stationName.scope = 'row';
        stationName.textContent = Model.getLocalized(station.moduleTitle, reportLang, courseLang);
        row.append(stationName);
        row.insertCell().textContent = formatPercent(percent);
        svg.appendChild(svgNode('rect',{x:left,y:0,width:percent,height:8,class:'academy-time-segment tone-'+i%4}));
        left += percent;
      });
      distribution.append(svg, shares);
    }
    distribution.hidden = !hasDistribution;
    timeEl.replaceChildren(title, figures, distribution, list, chartNote(uiText('n = {n} sessions with measured time. Active time counts only while the page is open and the learner is using it, up to 15 minutes per visit. Open a station for the time per step.', { n: summary.timedSessions || active.count })));
  }

  var SVG_NS = 'http://www.w3.org/2000/svg';
  function svgNode(name, attributes) {
    var node = document.createElementNS(SVG_NS, name);
    Object.keys(attributes || {}).forEach(function (key) { node.setAttribute(key, attributes[key]); });
    return node;
  }
  function weekLabel(isoDate) {
    return i18n.date(new Date(isoDate + 'T00:00:00Z'), { day: 'numeric', month: 'short', timeZone: 'UTC' });
  }

  // Weekly starts (neutral) with completions (mint) drawn over them, plus a table for screen readers.
  function renderTrend(weekly) {
    var weeks = Array.isArray(weekly) ? weekly : [];
    trendEl.hidden = !weeks.length;
    if (trendEl.hidden) {
      trendEl.replaceChildren();
      return;
    }
    var title = document.createElement('h2');
    title.id = 'el-resp-trend-title';
    title.setAttribute('translate', 'no');
    title.textContent = uiText('Weekly activity');
    if (weeks.length === 1) {
      // One week is a small chart of its own: starts and completions as two bars.
      var only = weeks[0];
      var week = document.createElement('p');
      week.className = 'ac-trend-week';
      week.textContent = uiText('report.trendWeek', { week: weekLabel(only.week) });
      var bars = document.createElement('div');
      bars.className = 'el-chart-rows ac-trend-single';
      var share = only.started ? Math.round(only.completed / only.started * 100) : 0;
      var done = barRow(uiText('Completed'), i18n.number(only.completed), only.started ? formatPercent(share) : '', only.completed, Math.max(1, only.started));
      done.querySelector('.el-chart-bar').classList.add('is-good');
      bars.append(barRow(uiText('Started'), i18n.number(only.started), '', only.started, Math.max(1, only.started)), done);
      trendEl.replaceChildren(title, week, bars, chartNote(uiText('report.trendOneWeek')));
      return;
    }
    var legend = document.createElement('div');
    legend.className = 'el-trend-legend';
    legend.setAttribute('aria-hidden', 'true');
    [['is-started', uiText('Started')], ['is-completed', uiText('Completed')]].forEach(function (entry) {
      var key = document.createElement('span');
      key.className = 'el-trend-key ' + entry[0];
      key.textContent = entry[1];
      legend.appendChild(key);
    });
    var started = weeks.reduce(function (sum, week) { return sum + week.started; }, 0);
    var completed = weeks.reduce(function (sum, week) { return sum + week.completed; }, 0);
    // Drawn at the card's real width so labels keep their size; redrawn on resize.
    var width = Math.max(260, Math.round(trendEl.clientWidth - 40));
    trendWidth = width;
    var plot = 132;
    var slot = width / weeks.length;
    var barWidth = Math.max(4, Math.min(28, slot * 0.58));
    var most = Math.max.apply(null, weeks.map(function (week) { return week.started; }).concat(1));
    var chart = svgNode('svg', { viewBox: '0 0 ' + width + ' 160', width: width, height: 160, class: 'el-trend-chart', role: 'img',
      'aria-label': uiText('{weeks} weeks: {started} sessions started, {completed} completed.', { weeks: weeks.length, started: started, completed: completed }) });
    chart.appendChild(svgNode('line', { x1: 0, x2: width, y1: plot + 0.5, y2: plot + 0.5, class: 'el-trend-axis' }));
    var every = Math.ceil(weeks.length / Math.max(2, Math.floor(width / 84)));
    weeks.forEach(function (week, index) {
      var x = index * slot + (slot - barWidth) / 2;
      var group = svgNode('g');
      var hint = svgNode('title');
      hint.textContent = uiText('Week of') + ' ' + weekLabel(week.week) + ': ' + week.started + ' · ' + week.completed;
      group.appendChild(hint);
      var startHeight = plot * week.started / most;
      var doneHeight = plot * week.completed / most;
      group.appendChild(svgNode('rect', { x: x, y: plot - startHeight, width: barWidth, height: startHeight, rx: 3, class: 'el-trend-started' }));
      group.appendChild(svgNode('rect', { x: x, y: plot - doneHeight, width: barWidth, height: doneHeight, rx: 3, class: 'el-trend-completed' }));
      if (week.revision) {
        var marker = svgNode('line', {x1: x+barWidth/2, x2: x+barWidth/2, y1: 4, y2: plot, class:'academy-report-revision'});
        var caption = svgNode('title');
        caption.textContent = 'v' + week.revision.revision + ' · ' + i18n.date(week.revision.at * 1000, { dateStyle: 'medium', timeZone: 'UTC' });
        marker.appendChild(caption);
        group.appendChild(marker);
      }
      chart.appendChild(group);
      if (index % every === 0 || index === weeks.length - 1) {
        var tick = svgNode('text', { x: x + barWidth / 2, y: 154, 'text-anchor': 'middle', class: 'el-trend-label' });
        tick.textContent = weekLabel(week.week);
        chart.appendChild(tick);
      }
    });
    var table = document.createElement('table');
    table.className = 'academy-week-table';
    var caption = document.createElement('caption');
    caption.textContent = uiText('Weekly activity');
    var headRow = table.createTHead().insertRow();
    [uiText('Week of'), uiText('Started'), uiText('Completed'), uiText('report.publicVersion')].forEach(function (text) {
      var cell = document.createElement('th');
      cell.scope = 'col';
      cell.textContent = text;
      headRow.appendChild(cell);
    });
    var body = table.createTBody();
    weeks.forEach(function (week) {
      var row = body.insertRow();
      [weekLabel(week.week), week.started, week.completed, week.revision ? 'v' + week.revision.revision : '—'].forEach(function (value) { row.insertCell().textContent = String(value); });
    });
    table.prepend(caption);
    var details = document.createElement('details');
    details.className = 'academy-chart-table';
    var hint = document.createElement('summary');
    hint.textContent = uiText('report.viewTable');
    details.append(hint,table);
    var figure = document.createElement('figure');
    var captionNode = document.createElement('figcaption');
    captionNode.textContent = uiText('{weeks} weeks: {started} sessions started, {completed} completed.', {weeks: weeks.length, started: started, completed: completed});
    figure.append(chart,captionNode);
    trendEl.replaceChildren(title, legend, figure, details, chartNote(uiText('Sessions by the week they started (Monday to Sunday).')));
  }

  var trendWidth = 0;
  if (window.ResizeObserver) {
    new window.ResizeObserver(function () {
      if (!lastAnalytics || trendEl.hidden) return;
      if (Math.abs(Math.round(trendEl.clientWidth - 40) - trendWidth) > 8) renderTrend(lastAnalytics.data.weekly);
    }).observe(trendEl);
  }

  // One bar split across all answers: correct in mint, other answers in alternating neutrals.
  function answerMix(keys, counts, rightKeys, text) {
    var total = keys.reduce(function (sum, key) { return sum + (counts[key] || 0); }, 0);
    var mix = document.createElement('div');
    mix.className = 'academy-answer-mix';
    var bar = svgNode('svg', { viewBox: '0 0 100 8', preserveAspectRatio: 'none', class: 'academy-answer-bar', 'aria-hidden': 'true', focusable: 'false' });
    var x = 0;
    var others = 0;
    keys.forEach(function (key) {
      var width = total ? 100 * (counts[key] || 0) / total : 0;
      if (!width) return;
      bar.appendChild(svgNode('rect', { x: x, y: 0, width: width, height: 8,
        class: rightKeys[key] ? 'is-correct' : 'is-other tone-' + (others++ % 2) }));
      x += width;
    });
    var summary = document.createElement('p');
    summary.className = 'academy-answer-mix-text';
    summary.setAttribute('translate', 'no');
    summary.textContent = text;
    mix.append(bar, summary);
    return mix;
  }

  // Graded questions can be listed with the least often correctly answered first.
  // The chosen order is kept in the address, so a reload or a shared link shows the same view.
  var questionOrder = new URLSearchParams(window.location.search).get('order') === 'course' ? 'course' : 'hardest';
  function rememberView(key, value, fallback) {
    var url = new URL(window.location.href);
    if (value === fallback) url.searchParams.delete(key); else url.searchParams.set(key, value);
    window.history.replaceState(window.history.state, '', url);
  }
  function applyQuestionOrder() {
    var cards = Array.from(blocksEl.children);
    cards.sort(function (a, b) {
      if (questionOrder === 'hardest') {
        var left = a.dataset.correct;
        var right = b.dataset.correct;
        if (left !== undefined && right !== undefined && Number(left) !== Number(right)) return Number(left) - Number(right);
        if (left !== undefined && right === undefined) return -1;
        if (left === undefined && right !== undefined) return 1;
      }
      return Number(a.dataset.order) - Number(b.dataset.order);
    });
    blocksEl.append.apply(blocksEl, cards);
  }
  function renderOrderControl() {
    orderEl.replaceChildren();
    orderEl.hidden = blocksEl.querySelectorAll('[data-correct]').length < 2;
    if (orderEl.hidden) return;
    var name = document.createElement('span');
    name.id = 'el-resp-order-label';
    name.className = 'el-resp-order-label';
    name.textContent = uiText('Question order');
    var group = document.createElement('div');
    group.className = 'el-seg';
    group.setAttribute('role', 'group');
    group.setAttribute('aria-labelledby', name.id);
    [['course', uiText('Course order')], ['hardest', uiText('Least often correct first')]].forEach(function (choice) {
      var button = document.createElement('button');
      button.type = 'button';
      button.textContent = choice[1];
      button.setAttribute('aria-pressed', String(questionOrder === choice[0]));
      button.addEventListener('click', function () {
        questionOrder = choice[0];
        rememberView('order', questionOrder, 'hardest');
        renderOrderControl();
        applyQuestionOrder();
        orderEl.querySelector('[aria-pressed="true"]').focus();
      });
      group.appendChild(button);
    });
    orderEl.setAttribute('translate', 'no');
    orderEl.append(name, group);
  }

  // Completion as two shares of one bar, with the supporting figures beneath.
  var lastAnalytics = null;
  function renderSummary(summary) {
    // Completion is about people who follow the course on their own; a live meeting has answers instead.
    var live = Number(summary.liveSessions) || 0;
    var everyone = Number(summary.totalSessions) || 0;
    var total = everyone - live;
    var rate = summary.completionRate !== undefined && summary.completionRate !== null
      ? Number(summary.completionRate) : (total ? 100 * (Number(summary.completedSessions) || 0) / total : 0);
    var completed = summary.completedSessions !== undefined ? Number(summary.completedSessions) || 0 : Math.round(total * rate / 100);
    var title = document.createElement('h2');
    title.id = 'el-resp-kpis-title';
    title.textContent = uiText('report.participation');
    var tiles = document.createElement('dl');
    tiles.className = 'ac-tiles';
    var active = summary.activeSeconds;
    tiles.append(splitFigure(uiText('Testers'), String(everyone), false, false, uiText('Shared sessions within your filters. Private sessions are never counted.')));
    if (live) {
      tiles.append(splitFigure(uiText('report.inMeetings'), String(live), false, false, uiText('report.inMeetingsHelp')),
        splitFigure(uiText('report.answered'), formatPercent(100 * (Number(summary.answeredSessions) || 0) / everyone), false, false, uiText('report.answeredHelp')));
    }
    if (total || !live) {
      var done = splitFigure(uiText('Completed'), total ? formatPercent(rate) : '—', false, false, uiText('Shared sessions that reached the end of the expedition, divided by all shared sessions within your filters.'));
      var of = document.createElement('dd');
      of.className = 'ac-tile-of';
      of.append(chartBar(total ? rate : 0, 'el-split-bar'), uiText('report.completedOf', { done: completed, total: total }));
      if (total) done.append(of);
      tiles.append(done, splitFigure(uiText('Median active time'), active ? formatDuration(active.median) : '—', false, true, uiText('The middle active time per session, only for sessions with measured time. Active time counts while the page is open and the learner is using it, up to 15 minutes per visit.')));
    }
    // Each pilot rating is its own 1–5 figure; definitions sit with the figure they explain.
    [['avgClarity', uiText('Clarity'), uiText('Average clarity score from pilot feedback, on a scale from 1 (unclear) to 5 (very clear).')], ['avgEngagement', uiText('Engagement'), uiText('Average engagement score from pilot feedback, on a scale from 1 (low) to 5 (very engaged).')]].forEach(function (rating) {
      var value = summary[rating[0]];
      if (value === null || value === undefined) return;
      tiles.append(splitFigure(rating[1], uiText('{value} / 5', { value: formatScore(value) }), false, true, rating[2]));
    });
    kpisEl.replaceChildren(title, tiles);
    if (!everyone) kpisEl.append(emptyReport());
  }

  // An empty part of the report is a short card, not a grey line.
  function emptyCard(title, text) {
    var box = document.createElement('div');
    box.className = 'ac-empty';
    var heading = document.createElement('p');
    heading.className = 'ac-empty-title';
    heading.textContent = title;
    var body = document.createElement('p');
    body.className = 'ac-empty-text';
    body.textContent = text;
    box.append(heading, body);
    return box;
  }
  // Without participants the report says what to do next instead of showing only zeros.
  function emptyReport() {
    var box = document.createElement('div');
    box.className = 'ac-empty';
    var heading = document.createElement('p');
    heading.className = 'ac-empty-title';
    var text = document.createElement('p');
    text.className = 'ac-empty-text';
    var row = document.createElement('div');
    row.className = 'ac-empty-actions';
    if (filterQuery().size) {
      heading.textContent = uiText('report.noMatchesTitle');
      text.textContent = uiText('report.noMatchesText');
      var clear = document.createElement('button');
      clear.type = 'button';
      clear.className = 'btn small';
      clear.textContent = uiText('report.clearFilters');
      clear.addEventListener('click', clearFilters);
      row.append(clear);
    } else {
      heading.textContent = uiText('report.noParticipantsTitle');
      text.textContent = uiText('report.noParticipantsText');
      var share = document.createElement('a');
      share.className = 'btn small primary';
      share.href = Model.coursePaths(expeditionId).overview + '#delen';
      share.textContent = uiText('report.shareLink');
      row.append(share);
    }
    box.append(heading, text, row);
    return box;
  }
  function clearFilters() {
    activeGroups.clear();
    meetingFilter = '';
    fromDate.value = toDate.value = '';
    [langSelect, kindSelect, periodSelect].forEach(function (select) { setSelect(select, ''); });
    loadResponses();
  }

  async function loadResponses() {
    var sequence = ++requestId;
    clearTimeout(groupTimer);
    // A newer filter choice cancels the request that is still running.
    if (loadController) loadController.abort();
    var controller = loadController = window.AbortController ? new AbortController() : null;
    hideNotice();
    // UX-119: Keep existing report visible with subtle Updating state while switching filters
    if (hasLoadedOnce && !report.hidden) {
      status.classList.remove('is-quiet');
      status.textContent = uiText('report.updating');
      report.setAttribute('aria-busy', 'true');
      report.classList.add('el-resp-updating');
    } else {
      report.setAttribute('aria-busy', 'true');
      status.classList.remove('is-quiet');
      status.textContent = uiText('Loading responses…');
      report.hidden = true;
    }
    try {
      var qs = filterQuery();
      syncAddress();
      var base = '/api/elearning/expeditions/' + encodeURIComponent(expeditionId) + '/responses';
      var resp = await client.authFetch(base + (qs.size ? '?' + qs : ''), controller ? {cache: 'no-store', signal: controller.signal} : {cache: 'no-store'});
      var data = await readJson(resp);
      if (sequence !== requestId) return;
      if (!resp.ok || !data) {
        if ([401, 403, 404].includes(resp.status)) {
          clearReport();
          updateReset(null);
        }
        if (resp.status === 403 || resp.status === 404) {
          var gone = new Error(resp.status === 404 ? noticeBox.dataset.gone : noticeBox.dataset.forbidden);
          gone.unavailable = resp.status;
          throw gone;
        }
        throw new Error(serverError(data, uiText('Could not load responses.')));
      }
      show(document.getElementById('academy-report-actions'), true);
      show(document.getElementById('academy-report-tabs'), true);
      partTabs.hidden = subheading.hidden = false;
      shell.classList.remove('is-unavailable');
      showHeroRoute(data.expedition.modules || []);
      renderHero(data.expedition);
      document.getElementById('academy-report-settings').hidden = !data.statisticsReset;
      updateReset(data.statisticsReset, data.expedition.title);
      var courseLang = data.expedition.defaultLanguage || 'nl';
      var reportLang = langSelect.value || i18n.language;
      var courseTitle = data.expedition.title || '';
      label.textContent = courseTitle || uiText('report.title');
      document.title = courseTitle ? uiText('report.title') + ' · ' + courseTitle + ' · xPED Academy' : pageTitle;
      document.dispatchEvent(new CustomEvent('academy:course-title',{detail:courseTitle}));
      renderFilterControls(data.cohorts || [], data.cohortMeta || {});
      labelPeriods();
      status.textContent = uiText('report.filteredResults');
      // Said to screen readers; the figures below already show it.
      status.classList.add('is-quiet');
      report.classList.remove('el-resp-updating');
      report.setAttribute('aria-busy', 'false');
      report.hidden = false;
      hasLoadedOnce = true;
      settle();

      var s = data.summary || {};
      renderSummary(s);
      renderGroupComparison(data.cohortSummary || []);
      window.Xped.reportGroups.render(data);
      lastAnalytics = { data: data, reportLang: reportLang, courseLang: courseLang };
      renderTime(data, reportLang, courseLang);
      renderTrend(data.weekly);

      // Reach per step, grouped by station
      funnelEl.textContent = '';
      var maxReached = Math.max(1, s.totalSessions || 1);
      var stationGroup = null;
      var stationId = null;
      var drops = (data.funnel || []).map(function (row) { return row.lostFromPrevious || 0; });
      var largestDrop = Math.max.apply(null, drops.concat(0));
      const measuredStations = (data.stations || []).filter(station => Number.isFinite(station.reached));
      if (measuredStations.length > 1 && s.totalSessions > 0) {
        const route = measuredStations.map(station => ({
          title:Model.getLocalized(station.moduleTitle,reportLang,courseLang),
          reached:station.reached / s.totalSessions,
        }));
        const label = uiText('report.stationReach') + ' · ' +
          route.map(station => station.title + ' ' + formatPercent(100 * station.reached)).join(', ');
        funnelEl.appendChild(window.XpedAcademyControls.routeStrip(route,{size:'regular',label}));
      }
      (data.funnel || []).forEach(function (row, index) {
        if (!stationGroup || row.moduleId !== stationId) {
          stationId = row.moduleId;
          stationGroup = document.createElement('div');
          stationGroup.className = 'el-chart-group';
          var stationTitle = document.createElement('h3');
          stationTitle.className = 'el-chart-group-title';
          stationTitle.setAttribute('translate', 'no');
          stationTitle.textContent = Model.getLocalized(row.moduleTitle, reportLang, courseLang);
          stationGroup.appendChild(stationTitle);
          funnelEl.appendChild(stationGroup);
        }
        var pct = (row.reached / maxReached) * 100;
        var reachRow = chartRow(Model.getLocalized(row.stepTitle, reportLang, courseLang), row.reached, pct);
        if (drops[index]) {
          var previous = row.previousReached;
          var drop = document.createElement('span');
          drop.className = 'el-chart-drop' + (drops[index] === largestDrop ? ' is-largest' : '');
          drop.title = uiText('Drop-off from the previous step');
          drop.textContent = '−' + drops[index] + ' (−' + formatPercent(100 * drops[index] / previous) + ')';
          reachRow.querySelector('.el-chart-value').append(' ', drop);
        }
        var stepLink = document.createElement('button');
        stepLink.className = 'academy-report-step';
        stepLink.textContent = Model.getLocalized(row.stepTitle, reportLang, courseLang);
        stepLink.addEventListener('click', function () { window.Xped.reportDetails.openStep(row.stepId); });
        var stepSummary = document.createElement('span');
        stepSummary.className = 'academy-step-summary';
        stepSummary.id = 'academy-step-summary-' + index;
        stepSummary.setAttribute('role', 'tooltip');
        stepSummary.setAttribute('translate', 'no');
        stepSummary.textContent = uiText('Reached {reached} · continued {continued} · median active time {time}', {
          reached: row.reached,
          continued: row.continued === undefined || row.continued === null ? '—' : row.continued,
          time: row.time ? formatDuration(row.time.median) : uiText('not measured'),
        });
        stepLink.setAttribute('aria-describedby', stepSummary.id);
        stepLink.addEventListener('keydown', function (event) {
          if (event.key === 'Escape') stepSummary.classList.add('is-dismissed');
        });
        ['blur', 'mouseleave'].forEach(function (type) {
          stepLink.addEventListener(type, function () { stepSummary.classList.remove('is-dismissed'); });
        });
        reachRow.querySelector('.el-chart-label').replaceChildren(stepLink, stepSummary);
        stationGroup.appendChild(reachRow);
      });
      if (funnelEl.childElementCount) {
        let caption = uiText('report.countPeople', { count: s.totalSessions || 0 });
        if (drops.length > 1) caption += ' · ' + uiText('report.stepDropMeaning');
        if (largestDrop) {
          const steps = data.funnel.filter((row, i) => drops[i] === largestDrop)
            .map(row => Model.getLocalized(row.stepTitle,reportLang,courseLang));
          caption += ' · ' + uiText('report.worstDrop') + steps.join(', ') + ' (−' + largestDrop + ')';
        }
        funnelEl.appendChild(chartNote(caption));
      }

      document.getElementById('el-resp-funnel-card').hidden = !funnelEl.childElementCount;

      // Question charts (UX-116, UX-117, UX-120)
      blocksEl.textContent = '';
      var statsMap = data.blockStats || {};
      var cardOrder = 0;
      (data.expedition.modules || []).forEach(function (mod, mIdx) {
        (mod.steps || []).forEach(function (step, sIdx) {
          (step.blocks || []).forEach(function (blk) {
            var agg = statsMap[blk.id];
            if (!agg) return;
            var name = activityName(blk.type);
            var position = uiText('report.position', { station: mIdx + 1, step: sIdx + 1 });
            var card = document.createElement('article');
            card.className = 'el-exp-card';
            card.dataset.order = String(cardOrder++);
            card.dataset.step = step.id;
            card.dataset.block = blk.id;
            var h = document.createElement('h2');
            h.setAttribute('translate', 'no');
            var authoredTitle = Model.getLocalized(blk.data.question || blk.data.statement || blk.data.prompt || blk.data.title, reportLang, courseLang);
            h.textContent = authoredTitle || name + ' · ' + position;
            // The statement is clamped to two lines; the full text stays readable on hover and to assistive technology.
            if (authoredTitle) h.title = authoredTitle;
            card.appendChild(h);
            var sub = chartNote(uiText('report.countPeople', { count: agg.count }) + (authoredTitle ? ' · ' + name + ' · ' + position : ''));
            sub.setAttribute('translate', 'no');
            if (agg.average !== undefined && agg.average !== null) {
              var avg = document.createElement('strong');
              avg.textContent = uiText('report.averageScore', { score: i18n.number(agg.average, { maximumFractionDigits: 1 }) });
              card.appendChild(avg);
            }
            if (blk.type === 'balance_scale' && (agg.avgLoad !== null || agg.avgResource !== null)) {
              var balRow = document.createElement('div');
              balRow.className = 'el-summary-balance-grid';
              var lc = document.createElement('div');
              lc.className = 'el-summary-balance-col';
              var lt = document.createElement('strong');
              lt.textContent = uiText('report.averageLoad', { value: agg.avgLoad !== null ? i18n.number(agg.avgLoad, { maximumFractionDigits: 1 }) : '—' });
              lc.appendChild(lt);
              var rc = document.createElement('div');
              rc.className = 'el-summary-balance-col';
              var rt = document.createElement('strong');
              rt.textContent = uiText('report.averageResource', { value: agg.avgResource !== null ? i18n.number(agg.avgResource, { maximumFractionDigits: 1 }) : '—' });
              rc.appendChild(rt);
              balRow.appendChild(lc);
              balRow.appendChild(rc);
              card.appendChild(balRow);
              ['load', 'resource'].forEach(function (side) {
                // How many people gave each factor a score, and their average score from 1 to 5.
                var chosen = (blk.data.factors || []).filter(function (factor) {
                  return (factor.category === 'resource') === (side === 'resource') && agg.factors && agg.factors[factor.id];
                }).sort(function (a, b) {
                  return agg.factors[b.id].people - agg.factors[a.id].people || (agg.factors[b.id].total || 0) - (agg.factors[a.id].total || 0);
                });
                if (!chosen.length) return;
                var sideName = document.createElement('h3');
                sideName.setAttribute('translate', 'no');
                sideName.textContent = Model.getLocalized(blk.data[side + 'Label'], reportLang, courseLang) || Model.ui(reportLang, side);
                var factorRows = document.createElement('div');
                factorRows.className = 'el-chart-rows';
                chosen.forEach(function (factor) {
                  var entry = agg.factors[factor.id];
                  var row = chartRow(Model.getLocalized(factor.label, reportLang, courseLang), entry.people, Math.round(entry.people / Math.max(1, agg.count) * 100));
                  if (typeof entry.total === 'number') {
                    var score = document.createElement('span');
                    score.className = 'el-chart-score';
                    score.textContent = uiText('report.averageScore', { score: i18n.number(entry.total / entry.people, { maximumFractionDigits: 1 }) });
                    row.querySelector('.el-chart-value').append(' · ', score);
                  }
                  factorRows.appendChild(row);
                });
                card.append(sideName, factorRows);
              });
              if (agg.ownFactors) card.appendChild(chartNote(uiText('report.ownFactors', { count: agg.ownFactors })));
            }
            if (agg.counts) {
              var isMulti = (blk.type === 'mcq' || blk.type === 'image_choice') && !!(blk.settings && blk.settings.allowMultiple);
              var denom = isMulti
                ? Math.max(1, agg.count || 1)
                : (Object.keys(agg.counts).reduce(function (acc, k) { return acc + (agg.counts[k] || 0); }, 0) || 1);
              if (isMulti) {
                var mNote = document.createElement('p');
                mNote.className = 'el-exp-meta';
                mNote.textContent = uiText('report.multipleShare', { count: Number(agg.count) || 0 });
                card.appendChild(mNote);
              }
              var choices = (blk.data.options || []).map(function (option) { return option.id; });
              var keys = Array.from(new Set(choices.concat(Object.keys(agg.counts))));
              var rows = document.createElement('div');
              rows.className = 'el-chart-rows';
              var rightKeys = {};
              keys.forEach(function (k) {
                var cnt = agg.counts[k] || 0;
                var pct = Math.min(100, Math.round((cnt / denom) * 100));
                var opt = (blk.data.options || []).find(function (o) { return o.id === k; });
                var isRight = (blk.type === 'myth_fact' && k === (blk.data.correctAnswer || 'myth')) || !!(opt && opt.isCorrect && blk.data.graded !== false);
                var name = opt ? Model.getLocalized(opt.label, reportLang, courseLang) : (k === 'myth' || k === 'fact' ? Model.ui(reportLang, k) : k);
                rightKeys[k] = isRight;
                var row = chartRow(name, cnt, pct, isRight);
                if (isRight && window.XpedElearningIcons) {
                  var chkIco = window.XpedElearningIcons.icon('check', 14);
                  chkIco.classList.add('el-resp-check-ico');
                  chkIco.setAttribute('aria-hidden', 'true');
                  row.querySelector('.el-chart-label').appendChild(chkIco);
                }
                rows.appendChild(row);
              });
              card.appendChild(rows);
              if (agg.gradedAnswers) {
                card.dataset.correct = String(agg.correctAnswers / agg.gradedAnswers);
                var correctText = uiText('{pct} answered correctly', {pct: formatPercent(100 * agg.correctAnswers / agg.gradedAnswers)}) + ' · ' + agg.correctAnswers + '/' + agg.gradedAnswers;
                if (isMulti) card.appendChild(chartNote(correctText));
                else card.insertBefore(answerMix(keys, agg.counts, rightKeys, correctText), h.nextSibling);
              }
            }
            (agg.questions ? blk.data.questions : []).forEach(function (question) {
              var counts = agg.questions[question.id] || {};
              // A choice that was taken out stays visible for whoever picked it before.
              var offered = blk.data.options.filter(function (option) {
                return option.question === question.id && (!option.retired || counts[option.id]);
              });
              var rows = document.createElement('div');
              rows.className = 'el-chart-rows';
              offered.forEach(function (option) {
                var chosen = counts[option.id] || 0;
                rows.appendChild(chartRow(Model.getLocalized(option.label, reportLang, courseLang), chosen,
                  Math.round(chosen / Math.max(1, agg.count) * 100)));
              });
              var heading = document.createElement('h3');
              heading.setAttribute('translate', 'no');
              heading.textContent = Model.getLocalized(question.label, reportLang, courseLang);
              card.append(heading, rows);
            });
            if (Array.isArray(agg.words) && agg.words.length) {
              var tags = document.createElement('div');
              tags.className = 'xped-word-tags';
              agg.words.slice(0, 15).forEach(function (w) {
                var ch = document.createElement('span');
                ch.className = 'xped-word-chip';
                ch.setAttribute('translate', 'no');
                ch.textContent = w.word + ' (' + w.count + ')';
                tags.appendChild(ch);
              });
              card.appendChild(tags);
            }
            if (Array.isArray(agg.samples) && agg.samples.length) {
              // UX-117: Explicit count + Show all toggle instead of silent slice(0, 8)
              var samplesWrap = document.createElement('div');
              var showLimit = 8;
              var showingAll = false;
              function drawSamples() {
                samplesWrap.textContent = '';
                var shown = showingAll ? agg.samples : agg.samples.slice(0, showLimit);
                var cntMeta = document.createElement('p');
                cntMeta.className = 'el-exp-meta';
                var total = agg.sampleTotal === undefined ? agg.samples.length : agg.sampleTotal;
                cntMeta.textContent = uiText('report.excerptsShown', { shown: shown.length, count: total });
                if (total > agg.samples.length) cntMeta.textContent += ' ' + uiText('Export the CSV for all responses.');
                samplesWrap.appendChild(cntMeta);
                shown.forEach(function (txt) {
                  var q = document.createElement('blockquote');
                  q.className = 'el-translate-source';
                  q.setAttribute('translate', 'no');
                  q.textContent = txt;
                  samplesWrap.appendChild(q);
                });
                if (agg.samples.length > showLimit) {
                  var moreBtn = document.createElement('button');
                  moreBtn.type = 'button';
                  moreBtn.className = 'btn small';
                  moreBtn.textContent = showingAll ? uiText('Show fewer') : uiText('report.showExcerpts', { count: agg.samples.length });
                  moreBtn.addEventListener('click', function () {
                    showingAll = !showingAll;
                    drawSamples();
                    samplesWrap.querySelector('button').focus();
                  });
                  samplesWrap.appendChild(moreBtn);
                }
              }
              drawSamples();
              card.appendChild(samplesWrap);
            }
            card.appendChild(sub);
            blocksEl.appendChild(card);
          });
        });
      });
      renderOrderControl();
      applyQuestionOrder();
      window.Xped.reportDetails.render(data, {
        onUpdateEstimate: async function (moduleId, minutes) {
          var url = '/api/academy/courses/' + encodeURIComponent(expeditionId)
            + '/stations/' + encodeURIComponent(moduleId) + '/estimate';
          var res = await client.authFetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ estimatedMinutes: minutes }),
          });
          var body = await readJson(res);
          if (!res.ok || !body) throw new Error(serverError(body, uiText('report.estimateFailed')));
          (data.stations || []).forEach(function (st) {
            if (st.moduleId === moduleId) st.estimatedMinutes = body.estimatedMinutes;
          });
          (data.expedition.modules || []).forEach(function (mod) {
            if (mod.id === moduleId) mod.estimatedMinutes = body.estimatedMinutes;
          });
          renderTime(data, reportLang, courseLang);
          platformUx.toast(uiText('report.estimateSaved'), { type: 'success' });
          return body.estimatedMinutes;
        },
      });

      window.Xped.reportGroups.questions();

      // Slide-by-Slide Reviewer Comments with deep links to Builder (UX-118)
      var commentsCard = document.getElementById('el-resp-comments-card');
      var commentsEl = document.getElementById('el-resp-comments');
      var scList = data.stepComments || [];
      if (commentsCard && commentsEl) {
        commentsEl.textContent = '';
        commentsCard.hidden = !scList.length;
        scList.forEach(function (item) {
          var c = document.createElement('div');
          c.className = 'el-resp-comment-card';
          var m = document.createElement('div');
          m.className = 'el-resp-comment-meta';
          m.setAttribute('translate', 'no');
          m.textContent = (item.moduleTitle || uiText('Station')) + ' · ' + (item.stepTitle || uiText('Step')) + ' (' + groupName(item.cohort || 'default') + ' · ' + String(item.language || 'nl').toUpperCase() + ')';
          var bodyP = document.createElement('div');
          bodyP.setAttribute('translate', 'no');
          bodyP.textContent = item.comment;
          c.append(m, bodyP);
          var station = (data.expedition.modules || []).find(function (module) {
            return (module.steps || []).some(function (step) { return step.id === item.stepId; });
          });
          if (station) {
            var jump = document.createElement('a');
            jump.className = 'el-action-link';
            var qJump = new URLSearchParams({ step: item.stepId, from: 'responses' });
            qJump.set('module', station.id);
            if (qs.size) qJump.set('filters', qs.toString());
            jump.href = Model.coursePaths(expeditionId).edit + '?' + qJump.toString();
            jump.textContent = uiText('Open in builder →');
            c.appendChild(jump);
          } else {
            var unavailable = document.createElement('span');
            unavailable.className = 'el-exp-meta';
            unavailable.textContent = uiText('Step no longer available');
            c.appendChild(unavailable);
          }
          commentsEl.appendChild(c);
        });
      }

      // Pilot Feedback
      feedbackEl.textContent = '';
      var fb = data.pilotFeedback || [];
      if (!fb.length) {
        var empty;
        if (qs.size) {
          empty = emptyCard(uiText('report.feedbackFiltered'), uiText('report.feedbackFilteredHelp'));
          var clear = document.createElement('button');
          clear.type = 'button';
          clear.className = 'btn small';
          clear.textContent = uiText('report.clearFilters');
          clear.addEventListener('click', clearFilters);
          empty.append(clear);
        } else if (data.expedition.collectPilotFeedback) {
          empty = emptyCard(uiText('report.feedbackWaiting'), uiText('report.feedbackWaitingHelp'));
        } else {
          empty = emptyCard(uiText('report.feedbackDisabled'), uiText('report.feedbackDisabledHelp'));
        }
        feedbackEl.replaceChildren(empty);
      } else {
        fb.forEach(function (item) {
          var row = document.createElement('div');
          row.className = 'el-member-row';
          var left = document.createElement('div');
          left.textContent = '[' + groupName(item.cohort || 'default') + ' · ' + String(item.language || 'nl').toUpperCase() + '] ' +
            uiText('Clarity') + ': ' + (item.clarity || '—') + '/5 · ' + uiText('Engagement') + ': ' + (item.engagement || '—') + '/5 — ' +
            (item.comment || uiText('(no comment)'));
          row.appendChild(left);
          feedbackEl.appendChild(row);
        });
      }
    } catch (err) {
      if (sequence !== requestId || err.code === 'auth/session-changed' || err.name === 'AbortError') return;
      report.classList.remove('el-resp-updating');
      report.setAttribute('aria-busy', 'false');
      report.hidden = !hasLoadedOnce;
      status.textContent = '';
      settle();
      if (err.unavailable) showUnavailable(err.message, err.unavailable === 404 ? 'warning' : 'error');
      else showNotice(hasLoadedOnce ? uiText('report.loadFailedKept', { reason: err.message }) : err.message, { retry: true });
    }
  }

  function updateReset(offer, title) {
    resetOffer = offer && (offer.pending || offer.totalSessions > 0) ? { ...offer, title } : null;
    if (resetZone) {
      resetZone.hidden = !resetOffer;
      resetZone.classList.toggle('is-pending', !!resetOffer?.pending);
    }
    if (resetZoneTitle) resetZoneTitle.textContent = resetOffer?.pending ? uiText('report.resetResume') : uiText('report.resetAction');
    if (resetZoneNote) resetZoneNote.textContent = resetOffer?.pending ? uiText('report.resetResumeDescription') : uiText('report.resetZoneNote');
    resetButton.hidden = !resetOffer;
    resetButton.textContent = resetOffer?.pending ? uiText('report.resetResume') : uiText('report.resetAction');
  }

  resetButton.addEventListener('click', function () {
    if (!resetOffer) return;
    resetAction = { body: JSON.stringify({version: resetOffer.version, confirmTitle: resetOffer.title}), attempted: false };
    document.getElementById('academy-reset-title').textContent = resetOffer.pending ? uiText('report.resetResumeTitle') : uiText('report.resetTitle');
    document.getElementById('academy-reset-course').textContent = resetOffer.title;
    const count = document.getElementById('academy-reset-count');
    count.hidden = resetOffer.pending;
    count.textContent = uiText('report.resetCount', {count: resetOffer.totalSessions});
    document.getElementById('academy-reset-description').textContent = resetOffer.pending ? uiText('report.resetResumeDescription') : uiText('report.resetDescription');
    resetConfirm.textContent = resetOffer.pending ? uiText('report.resetResume') : uiText('report.resetConfirm');
    resetError.hidden = true;
    // Wiping every result asks for the same tick as erasing a course; resuming an earlier wipe does not.
    resetAgree.checked = false;
    document.getElementById('academy-reset-check').hidden = !!resetOffer.pending;
    resetConfirm.disabled = !resetOffer.pending;
    resetDialog.showModal();
  });

  function resetAgreed() { return !!(resetOffer && resetOffer.pending) || resetAgree.checked; }
  resetAgree.addEventListener('change', function () { if (!resetConfirm.hasAttribute('aria-busy')) resetConfirm.disabled = !resetAgreed(); });
  function setResetBusy(busy) {
    resetCancel.disabled = busy;
    resetAgree.disabled = busy;
    if (resetClose) resetClose.disabled = busy;
    window.XpedAcademyControls.busy(resetConfirm, busy);
    if (!busy) resetConfirm.disabled = !resetAgreed();
  }

  function closeReset() {
    resetAction = null;
    if (resetDialog.open) resetDialog.close();
    setResetBusy(false);
  }

  function cancelReset() {
    if (resetConfirm.hasAttribute('aria-busy')) return;
    const refresh = resetAction?.attempted;
    closeReset();
    if (!resetButton.hidden) resetButton.focus();
    if (refresh) loadResponses();
  }
  resetCancel.addEventListener('click', cancelReset);
  if (resetClose) resetClose.addEventListener('click', cancelReset);
  resetDialog.addEventListener('click', function (event) {
    if (event.target !== resetDialog || resetConfirm.hasAttribute('aria-busy')) return;
    const rect = resetDialog.getBoundingClientRect();
    const inside = event.clientX >= rect.left && event.clientX <= rect.right
      && event.clientY >= rect.top && event.clientY <= rect.bottom;
    if (!inside) cancelReset();
  });
  resetDialog.addEventListener('cancel', function (event) { event.preventDefault(); cancelReset(); });
  resetDialog.querySelector('form').addEventListener('submit', async function (event) {
    event.preventDefault();
    const action = resetAction;
    if (!action || resetConfirm.disabled || !resetAgreed()) return;
    const session = client.captureSession();
    setResetBusy(true);
    resetError.hidden = true;
    action.attempted = true;
    ++requestId;
    clearReport();
    status.classList.remove('is-quiet');
    status.textContent = uiText('report.resetWorking');
    try {
      let pending;
      do {
        const response = await client.authFetch('/api/elearning/expeditions/' + encodeURIComponent(expeditionId) + '/responses/reset', {
          method: 'POST', headers: {'Content-Type': 'application/json'}, body: action.body,
        });
        if (action !== resetAction) return;
        if ([401, 403, 404, 409].includes(response.status)) {
          closeReset();
          updateReset(null);
          await loadResponses();
          if (session.isCurrent() && response.status === 409) platformUx.toast(uiText('report.resetChanged'), {type: 'warning'});
          return;
        }
        if (!response.ok) throw new Error();
        const result = await response.json();
        if (action !== resetAction) return;
        if (result.reset !== true || typeof result.pending !== 'boolean') throw new Error();
        pending = result.pending;
      } while (pending);
      closeReset();
      updateReset(null);
      // Cohort names come from the deleted responses themselves.
      activeGroups.clear();
      document.getElementById('el-resp-title').focus();
      platformUx.toast(uiText('report.resetDone'), {type: 'success'});
      await loadResponses();
    } catch (error) {
      if (action !== resetAction || !session.isCurrent()) return;
      resetError.textContent = uiText('report.resetFailed');
      resetError.hidden = false;
      resetConfirm.textContent = uiText('Try again');
      setResetBusy(false);
      resetConfirm.focus();
    }
  });

  async function downloadCsv(filtered, extension = 'csv') {
    try {
      var qs = filtered ? filterQuery() : new URLSearchParams();
      var url = '/api/elearning/expeditions/' + encodeURIComponent(expeditionId) + '/responses/export.' + extension + (qs.size ? '?' + qs : '');
      var resp = await client.authFetch(url);
      if (!resp.ok) {
        var problem = await readJson(resp);
        if (problem && problem.error_code === 'workbook_too_large') {
          var menu = exportFilteredBtn.closest('details');
          menu.open = true;
          exportFilteredBtn.focus();
        }
        throw new Error(serverError(problem, uiText('Could not export responses.')));
      }
      var suffix = filtered && qs.size ? ('-' + Array.from(qs.values()).join('-')) : '';
      await platformDownload.downloadResponseBlob(resp, 'xped-responses-' + expeditionId + suffix + '.' + extension);
    } catch (err) {
      if (err.code !== 'auth/session-changed') platformUx.toast(err.message, { type: 'error' });
    }
  }

  if (exportFilteredBtn) exportFilteredBtn.addEventListener('click', function () {
    var menu = exportFilteredBtn.closest('details');
    if (menu) menu.open = false;
    downloadCsv(true);
  });
  var exportXlsxBtn = document.getElementById('el-resp-export-xlsx');
  exportXlsxBtn.addEventListener('click', function () {
    var menu = exportXlsxBtn.closest('details');
    if (menu) menu.open = false;
    downloadCsv(true, 'xlsx');
  });

  function clearReport() {
    clearHero();
    hasLoadedOnce = false;
    show(document.getElementById('academy-report-actions'), false);
    show(document.getElementById('academy-report-tabs'), false);
    document.getElementById('academy-report-settings').hidden = true;
    document.getElementById('academy-report-versions').hidden = true;
    report.setAttribute('aria-busy', 'false');
    report.hidden = true;
    report.classList.remove('el-resp-updating');
    lastAnalytics = null;
    cohortMeta = {};
    window.Xped.reportDetails.reset();
    window.Xped.reportGroups.reset();
    [kpisEl, groupsEl, funnelEl, blocksEl, feedbackEl, timeEl, trendEl, orderEl, document.getElementById('el-resp-comments')].forEach(function (el) { if (el) el.replaceChildren(); });
    if (groupsEl) groupsEl.hidden = true;
    timeEl.hidden = trendEl.hidden = orderEl.hidden = true;
    groupField.querySelectorAll('label,p,a').forEach(function (item) { item.remove(); });
    chips.hidden = true;
  }

  function accountChanged(user) {
    ++requestId;
    clearReport();
    closeReset();
    updateReset(null);
    show(actions, !!user);
    hideNotice();
    label.textContent = uiText('report.title');
    document.title = pageTitle;
    document.dispatchEvent(new CustomEvent('academy:course-title',{detail:''}));
    if (user) loadResponses();
    else {
      settle();
      status.textContent = '';
      showNotice(uiText('Sign in to view responses.'), { tone: 'info', signin: true });
    }
  }
  if (auth) auth.onAuthStateChanged(accountChanged);
  else accountChanged(null);
})();
