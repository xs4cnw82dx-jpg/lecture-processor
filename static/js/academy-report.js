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
  var dateMenu = dates.parentElement;
  var fromDate = dates.elements.from;
  var toDate = dates.elements.to;
  // The calendar is a draft until Apply, even if another filter refreshes the report.
  var period = { days: '', from: '', to: '' };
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
  var exportXlsxBtn = document.getElementById('el-resp-export-xlsx');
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
  // Only a report opened in the course has its authoring controls and live status.
  var openCourse = document.getElementById('ac-open-course');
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
  var displayedQuery = null;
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
    groupTimer = setTimeout(loadResponses, 100);
  });
  function syncPeriod() {
    periodSelect.value = period.from || period.to ? 'custom' : period.days;
    fromDate.value = period.from;
    toDate.value = period.to;
    toDate.setCustomValidity('');
  }
  function focusPeriod() {
    // Announce the applied value immediately, before the queued details toggle.
    syncPeriod();
    (periodSelect._appSelectInstance?.button || periodSelect).focus();
  }
  dateMenu.addEventListener('toggle', function () {
    if (dateMenu.open) (fromDate._appDateInstance?.trigger || fromDate).focus();
    else syncPeriod();
  });
  dates.addEventListener('submit', function (event) {
    event.preventDefault();
    if (fromDate.value && toDate.value && toDate.value < fromDate.value) {
      toDate.setCustomValidity(uiText('report.invalidDates'));
      toDate.reportValidity();
      return;
    }
    period = { days: '', from: fromDate.value, to: toDate.value };
    dateMenu.open = false;
    focusPeriod();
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
  presentLink?.addEventListener('click', continuePresenting);
  presentLink?.addEventListener('auxclick', continuePresenting);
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
    partTabs.hidden = true;
    if (subheading) subheading.hidden = true;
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
      dateMenu.open = true;
      return;
    }
    period = { days: periodSelect.value, from: '', to: '' };
    syncPeriod();
    loadResponses();
  });
  retry.addEventListener('click', loadResponses);
  window.Xped.reportGroups.init({
    id: expeditionId, client: client, groupName: groupName, query: filterQuery, reload: loadResponses, showPart: renderPart,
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
    // Choosing the current option again does not fire a select change.
    if (event.target.closest('#el-resp-period-menu [data-value="custom"]')) {
      dateMenu.open = true;
      return;
    }
    // The calendar replaces its arrows on each month change before the click reaches us.
    var path = event.composedPath();
    // Otherwise the enclosing label activates the hidden date input and steals focus.
    if (path.includes(dates) && path.some(node => node.classList?.contains('app-date-heading'))) event.preventDefault();
    filterPopovers.forEach(function (menu) {
      if (menu.open && !path.includes(menu)) menu.open = false;
    });
  });
  document.addEventListener('keydown', function (event) {
    if (event.key !== 'Escape') return;
    filterPopovers.forEach(function (menu) {
      if (menu.open) {
        menu.open = false;
        if (menu === dateMenu) focusPeriod();
        else menu.querySelector('summary').focus();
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
    return (high < 3600 ? i18n.duration(low, 'clock') : formatDuration(low)) + ' – ' + formatDuration(high);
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
    if (period.from) qs.set('from', period.from);
    if (period.to) qs.set('to', period.to);
    if (kindSelect.value) qs.set('kind', kindSelect.value);
    if (meetingFilter) qs.set('meeting', meetingFilter);
    if (langSelect.value) qs.set('language', langSelect.value);
    if (period.days) qs.set('days', period.days);
    return qs;
  }
  function syncAddress() {
    var qs = filterQuery();
    var address = new URLSearchParams(qs);
    if (openCourse) address.set('van', 'resultaten');
    // The view (tab, question order, comparison, table sort) stays in the address next to the filters.
    var current = new URLSearchParams(window.location.search);
    ['tab', 'order', 'compare', 'pick', 'sort', 'desc'].forEach(function (key) {
      current.getAll(key).forEach(function (value) { address.append(key, value); });
    });
    window.history.replaceState(window.history.state, '', window.location.pathname + (address.size ? '?' + address : '') + window.location.hash);
    if (openCourse) return;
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
  (function restoreFilters() {
    var params = new URLSearchParams(window.location.search);
    periodSelect.setAttribute('aria-label', uiText('Period'));
    periodSelect.replaceChildren.apply(periodSelect, ['', '1', '7', '30', '90', 'quarter'].map(function (days) {
      return new Option(periodName(days), days);
    }).concat([new Option(uiText('report.customPeriod'), 'custom')]));
    var lang = params.get('language') || '';
    if (Array.from(langSelect.options).some(function (option) { return option.value === lang; })) langSelect.value = lang;
    if (['live', 'self'].includes(params.get('kind'))) kindSelect.value = params.get('kind');
    // Earlier links named a meeting as if it were a group.
    var isMeeting = function (name) { return /^live-\d{8}-[a-z0-9]{6}$/.test(name); };
    meetingFilter = params.getAll('meeting').concat(params.getAll('cohort')).find(isMeeting) || '';
    activeGroups = new Set(params.getAll('cohort').filter(function (name) { return /^[a-zA-Z0-9_.-]{1,48}$/.test(name) && !isMeeting(name); }));
    fromDate.value = params.get('from') || '';
    toDate.value = params.get('to') || '';
    period.from = fromDate.value;
    period.to = toDate.value;
    if (!period.from && !period.to && /^(1|7|30|90|quarter)$/.test(params.get('days') || '')) period.days = params.get('days');
    syncPeriod();
    [periodSelect, langSelect, kindSelect].forEach(function (select) { setSelect(select, select.value); });
  })();

  // A gateway can answer with an HTML page; only JSON bodies are read.
  function readJson(response) {
    return platformAuth.readJson(response);
  }
  function serverError(data, fallback) {
    return platformAuth.serverError(data, fallback, uiText);
  }

  function groupName(value) {
    if (cohortMeta[value] && cohortMeta[value].name) return cohortMeta[value].name;
    if (/^live-\d{8}-[a-z0-9]{6}$/.test(value)) return window.Xped.reportGroups.meetingName(value);
    return value === 'default' ? uiText('report.ungrouped') : value;
  }

  function renderFilterControls(cohorts) {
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
        if (key === 'days' || key === 'from' || key === 'to') {
          period[key] = '';
          syncPeriod();
        }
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

  // Keep the description in the accessibility tree. The bubble uses the same top layer
  // as the other Academy tips so opening it never moves the figures below the button.
  const element = window.Xped.dom.el;
  let metricCount = 0;
  let metricTip = null;
  function closeMetricTip() {
    if (!metricTip) return;
    const { info, tip } = metricTip;
    clearTimeout(metricTip.timer);
    if (info.hasAttribute('aria-expanded')) info.setAttribute('aria-expanded', 'false');
    info.removeAttribute('data-explaining');
    if (tip.hidePopover && tip.matches(':popover-open')) tip.hidePopover();
    tip.hidden = true;
    metricTip = null;
  }
  document.addEventListener('keydown', event => { if (event.key === 'Escape') closeMetricTip(); });
  document.addEventListener('pointerdown', event => {
    if (metricTip && !metricTip.info.contains(event.target) && !metricTip.tip.contains(event.target)) closeMetricTip();
  });
  document.addEventListener('focusin', event => {
    if (metricTip && metricTip.info !== event.target) closeMetricTip();
  });
  function splitFigure(label, value, good, own, definition) {
    const item = charts.figure(label, value, { good, own, valueClass: 'academy-metric-value' });
    if (!definition) return item;
    const { info, tip } = metricHelp(label, definition, 'dd');
    item.querySelector('dd').setAttribute('aria-describedby', tip.id);
    item.querySelector('dt').append(' ', info);
    item.append(tip);
    return item;
  }
  function metricHelp(label, definition, tag, trigger) {
    const info = trigger || element('button', 'academy-metric-info', 'i');
    const heading = info.closest('th');
    if (!trigger) {
      info.type = 'button';
      info.setAttribute('aria-label', uiText('About {name}', { name: label }));
    }
    const tip = element(tag, 'academy-metric-definition academy-control-tip', definition);
    tip.hidden = true;
    tip.id = 'academy-report-help-' + (++metricCount);
    tip.setAttribute('role', 'tooltip');
    if ('showPopover' in tip) tip.popover = 'manual';
    if (!heading) {
      info.setAttribute('aria-expanded', 'false');
      info.setAttribute('aria-controls', tip.id);
    }
    info.setAttribute('aria-describedby', tip.id);
    function showTip() {
      if (metricTip?.info === info) return clearTimeout(metricTip.timer);
      closeMetricTip();
      metricTip = { info, tip, pinned: false };
      if (!heading) info.setAttribute('aria-expanded', 'true');
      info.setAttribute('data-explaining', '');
      tip.hidden = false;
      tip.showPopover?.();
    }
    function hideTip() {
      if (metricTip?.info === info && !metricTip.pinned && !info.matches(':focus-visible')) metricTip.timer = setTimeout(closeMetricTip, 120);
    }
    info.addEventListener('pointerenter', event => { if (event.pointerType !== 'touch') showTip(); });
    info.addEventListener('pointerleave', hideTip);
    tip.addEventListener('pointerenter', showTip);
    tip.addEventListener('pointerleave', hideTip);
    info.addEventListener('focus', () => { if (info.matches(':focus-visible')) showTip(); });
    if (!heading) info.addEventListener('click', () => {
      if (metricTip?.info === info && metricTip.pinned) return closeMetricTip();
      showTip();
      metricTip.pinned = true;
    });
    return { info, tip };
  }

  // A station's time is compared with its estimate only from this many timed sessions.
  var MIN_ESTIMATE_SAMPLE = 5;

  // All bars at a given level share one scale, including the target markers.
  function timeScale(rows, mode) {
    return rows.reduce((max, row) => Math.max(max,
      mode.self ? row.time?.median || 0 : 0,
      mode.targets ? (row.estimatedMinutes || 0) * 60 : 0,
      mode.live ? row.presentationSeconds || 0 : 0,
    ), 1);
  }
  function timeTrack(value, max, target) {
    const track = svgNode('svg', { viewBox: '0 0 100 16', preserveAspectRatio: 'none', 'aria-hidden': 'true' });
    track.append(svgNode('rect', { x: 0, y: 4, width: 100, height: 8, class: 'ac-time-track' }));
    if (Number.isFinite(value)) track.append(svgNode('rect', { x: 0, y: 4, width: 100 * value / max, height: 8 }));
    if (target) {
      const x = 100 * target / max;
      track.append(svgNode('line', { x1: x, x2: x, y1: 0, y2: 16, class: 'ac-time-marker' }));
    }
    return track;
  }
  function timeRow(row, title, scale, mode) {
    const item = element('span', 'ac-duration-row');
    item.append(element('span', 'ac-duration-title', title));
    const series = element('span', 'ac-duration-series');
    if (mode.self && row.time) {
      const time = row.time;
      const estimate = mode.targets ? Number(row.estimatedMinutes) || 0 : 0;
      const line = element('span', 'ac-duration-line is-active');
      const sample = time.count === 1 ? uiText('report.session') : uiText('report.sessions');
      const detail = i18n.number(time.count) + ' ' + sample + (time.count > 1 ? ' · P75 ' + formatDuration(time.p75) : '');
      line.append(element('span', 'ac-series-label', uiText('report.activeTime')),
        timeTrack(time.median, scale, estimate * 60),
        element('strong', '', formatDuration(time.median)),
        element('span', 'ac-series-sample', detail));
      if (estimate) {
        line.append(element('span', 'ac-series-target', uiText('report.estimate') + ' ' + i18n.duration(estimate * 60)));
        const difference = time.median - estimate * 60;
        if (time.count >= MIN_ESTIMATE_SAMPLE && Math.abs(difference) > estimate * 30) {
          const text = difference > 0 ? uiText('+{amount} longer than estimated', { amount: formatDuration(difference) })
            : uiText('−{amount} shorter than estimated', { amount: formatDuration(-difference) });
          const flag = element('span', 'el-chart-flag' + (difference < 0 ? ' is-under' : ''), text);
          flag.title = uiText('Shown when the median differs from the estimate by more than half and at least {n} sessions have measured time.', { n: MIN_ESTIMATE_SAMPLE });
          line.append(flag);
        }
      }
      series.append(line);
    }
    if (mode.live && Number.isFinite(row.presentationSeconds)) {
      const line = element('span', 'ac-duration-line is-room');
      line.append(element('span', 'ac-series-label', uiText('report.roomTime')),
        timeTrack(row.presentationSeconds, scale),
        element('strong', '', formatDuration(row.presentationSeconds)),
        element('span', 'ac-series-sample', uiText('report.countMeetings', { count: row.timedMeetings })));
      series.append(line);
    }
    item.append(series);
    return item;
  }

  function renderTime({ data, reportLang, courseLang, mode }) {
    const summary = data.summary || {};
    const active = mode.self && summary.activeSeconds;
    const room = mode.live && Number.isFinite(summary.presentationSeconds);
    const title = element('h2', '', uiText('Time spent'));
    title.id = 'el-resp-time-title';
    timeEl.hidden = !(data.funnel || []).length || (!room && !active && !summary.totalSessions);
    if (timeEl.hidden) return;
    if (!active && !room) {
      const empty = mode.self ? uiText('No measured time yet. Time is only measured for learners who chose to share.') : uiText('report.roomEmpty');
      timeEl.replaceChildren(title, emptyCard(uiText('report.noTimeTitle'), empty));
      return;
    }
    const figures = element('dl', 'el-split-stats el-time-figures');
    if (active) figures.append(
      splitFigure(uiText('Median active time'), formatDuration(active.median), false, true, uiText('The middle active time per session, only for sessions with measured time. Active time counts while the page is open and the learner is using it, up to 15 minutes per visit.')),
      splitFigure(uiText('Middle half'), formatDurationRange(active.p25, active.p75), false, true, uiText('Half of the sessions with measured time fall between these two values (25th to 75th percentile).')),
      splitFigure(uiText('Sessions with measured time'), String(summary.timedSessions || active.count), false, true, uiText('Shared sessions whose active time was measured. This only happens after consent to time measurement.'))
    );
    if (room) {
      const sample = summary.meetingCount ? uiText('report.recordedMeetings', { count: summary.timedMeetings, total: summary.meetingCount }) : String(summary.timedMeetings);
      figures.append(splitFigure(uiText('report.roomTime'), formatDuration(summary.presentationSeconds), false, true, uiText('report.roomHelp')),
        splitFigure(uiText('report.timedMeetings'), sample, false, true, uiText('report.roomHelp')));
    }
    const legend = element('div', 'ac-time-legend');
    if (active) legend.append(element('span', 'is-active', uiText('report.personalLabel')));
    if (room) legend.append(element('span', 'is-room', uiText('report.roomLabel')));
    if (active && active.count > 1) {
      const help = metricHelp('P75', uiText('report.upperQuartile'), 'span');
      const key = element('span', 'ac-time-explain', 'P75');
      key.append(help.info, help.tip);
      legend.append(key);
    }
    const measured = row => (active && row.time) || (room && Number.isFinite(row.presentationSeconds));
    const stations = (data.stations || []).filter(measured);
    const stationScale = timeScale(stations, mode);
    const list = element('div', 'el-time-stations');
    const opened = new Set(Array.from(timeEl.querySelectorAll('details[open]'), item => item.dataset.station));
    const localize = value => Model.getLocalized(value, reportLang, courseLang);
    stations.forEach(station => {
      const row = timeRow(station, localize(station.moduleTitle), stationScale, mode);
      const stationSteps = (data.funnel || []).filter(step => step.moduleId === station.moduleId && measured(step));
      if (!stationSteps.length) {
        const stationOnly = element('div', 'el-time-station');
        stationOnly.append(row);
        list.append(stationOnly);
        return;
      }
      const item = element('details', 'el-time-station');
      item.dataset.station = station.moduleId;
      item.open = opened.has(station.moduleId);
      item._appDisclosure = true;
      const head = element('summary');
      head.append(row);
      const steps = element('div', 'el-time-steps');
      const stepScale = timeScale(stationSteps, mode);
      stationSteps.forEach(step => steps.append(timeRow(step, localize(step.stepTitle), stepScale, mode)));
      item.append(head, steps);
      list.append(item);
    });
    timeEl.replaceChildren(title, figures, legend, list);
    if (room) timeEl.append(chartNote(uiText('report.roomHelp')));
    if (active) appendTimeShares(stations, localize);
    if (active) timeEl.append(chartNote(uiText('n = {n} sessions with measured time. Active time counts only while the page is open and the learner is using it, up to 15 minutes per visit. Open a station for the time per step.', { n: summary.timedSessions || active.count })));
  }

  function appendTimeShares(stations, localize) {
    const timed = stations.filter(station => station.activeSecondsTotal > 0);
    if (timed.length < 2) return;
    const total = timed.reduce((sum, station) => sum + station.activeSecondsTotal, 0);
    const distribution = element('figure', 'academy-time-distribution');
    const caption = element('figcaption', '', uiText('report.stationTimeShare'));
    caption.id = 'ac-station-shares';
    const shares = element('table');
    shares.setAttribute('aria-labelledby', caption.id);
    const columns = shares.createTHead().insertRow();
    [uiText('report.stationColumn'), uiText('report.timeShareColumn')].forEach(name => {
      const heading = element('th', '', name);
      heading.scope = 'col';
      columns.append(heading);
    });
    const values = shares.createTBody();
    // Above four stations, compare lengths per row instead of repeating swatch colors.
    const strip = timed.length <= 4 && svgNode('svg', { viewBox: '0 0 100 8', preserveAspectRatio: 'none', 'aria-hidden': 'true' });
    let left = 0;
    timed.forEach((station, index) => {
      const percent = 100 * station.activeSecondsTotal / total;
      const row = values.insertRow();
      const name = element('th');
      name.scope = 'row';
      row.append(name);
      const value = row.insertCell();
      if (strip) {
        const tone = 'academy-time-segment tone-' + index;
        strip.append(svgNode('rect', { x: left, y: 0, width: percent, height: 8, class: tone }));
        name.append(element('span', tone));
        left += percent;
      } else {
        value.append(chartBar(percent, 'ac-share-track'));
      }
      name.append(localize(station.moduleTitle));
      value.append(formatPercent(percent));
    });
    distribution.append(caption);
    if (strip) distribution.append(strip);
    distribution.append(shares);
    timeEl.append(distribution);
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

  // Draw starts and completions side by side so neither can obscure the other.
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
      // Everyone starts, but only independent learners count towards completion.
      var only = weeks[0];
      var week = document.createElement('p');
      week.className = 'ac-trend-week';
      week.textContent = uiText('report.trendWeek', { week: weekLabel(only.week) });
      var bars = document.createElement('div');
      bars.className = 'el-chart-rows ac-trend-single';
      bars.append(barRow(uiText('Started'), i18n.number(only.started), '', only.started, Math.max(1, only.started)));
      var ownPace = only.ownPaceSessions ?? only.started;
      if (ownPace) {
        var amount = uiText('report.completedOf', { done: i18n.number(only.completed), total: i18n.number(ownPace) });
        var share = only.completionRate ?? (Math.round(1000 * only.completed / ownPace) / 10);
        var done = barRow(uiText('Completed'), amount, formatPercent(share), only.completed, ownPace);
        done.querySelector('.el-chart-bar').classList.add('is-good');
        bars.append(done);
      }
      trendEl.replaceChildren(title, week, bars, chartNote(uiText('report.trendOneWeek')));
      return;
    }
    const self = weeks.some(row => (row.ownPaceSessions ?? row.started) > 0) && lastAnalytics.mode.self;
    const series = [['is-started', uiText('Started')]];
    if (self) series.push(['is-completed', uiText('Completed')]);
    const legend = element('div', 'el-trend-legend');
    legend.setAttribute('aria-hidden', 'true');
    series.forEach(([tone, name]) => legend.append(element('span', 'el-trend-key ' + tone, name)));
    const started = weeks.reduce((sum, week) => sum + week.started, 0);
    const completed = weeks.reduce((sum, week) => sum + week.completed, 0);
    const description = self
      ? uiText('{weeks} weeks: {started} sessions started, {completed} completed.', { weeks: weeks.length, started, completed })
      : uiText('report.liveWeeks', { weeks: weeks.length, started });
    const width = Math.max(260, Math.round(trendEl.clientWidth - 40));
    trendWidth = width;
    const plot = 160;
    const left = 38;
    const slot = (width - left - 12) / weeks.length;
    const barWidth = Math.min(24, slot * (self ? 0.32 : 0.62));
    const max = Math.max(1, ...weeks.map(week => week.started));
    const interval = Math.ceil(max / 4);
    const most = Math.ceil(max / interval) * interval;
    const chart = svgNode('svg', { viewBox: '0 0 ' + width + ' 192', width, height: 192, class: 'el-trend-chart', role: 'img', 'aria-label': description });
    const height = count => (plot - 14) * count / most;
    for (let count = 0; count <= most; count += interval) {
      const y = plot - height(count);
      const tick = svgNode('text', { x: left - 8, y: y + 4, 'text-anchor': 'end', class: 'el-trend-label' });
      tick.textContent = i18n.number(count);
      chart.append(tick, svgNode('line', { x1: left, x2: width, y1: y, y2: y, class: 'el-trend-axis' }));
    }
    const labelCount = Math.max(2, Math.floor((width - left) / 85));
    const labelled = new Set(Array.from({ length: labelCount }, (_, index) => Math.round(index * (weeks.length - 1) / (labelCount - 1))));
    weeks.forEach((week, index) => {
      const x = left + (index + 0.5) * slot;
      const group = svgNode('g');
      const hint = svgNode('title');
      hint.textContent = uiText('Week of') + ' ' + weekLabel(week.week) + ' · ' + uiText('Started') + ' ' + week.started;
      if (self) hint.textContent += ' · ' + uiText('Completed') + ' ' + week.completed;
      const gap = Math.min(2, .06 * slot);
      group.append(hint, svgNode('rect', {
        x: self ? x - barWidth - gap : x - barWidth / 2, y: plot - height(week.started), width: barWidth,
        height: height(week.started), rx: 2, class: 'el-trend-started',
      }));
      if (self) group.append(svgNode('rect', {
        x: x + gap, y: plot - height(week.completed), width: barWidth, height: height(week.completed), rx: 2, class: 'el-trend-completed',
      }));
      if (week.revision) {
        const marker = svgNode('line', { x1: x, x2: x, y1: 4, y2: plot, class: 'academy-report-revision' });
        const caption = svgNode('title');
        caption.textContent = 'v' + week.revision.revision + ' · ' + i18n.date(week.revision.at * 1000, { dateStyle: 'medium', timeZone: 'UTC' });
        marker.append(caption);
        group.append(marker);
      }
      chart.append(group);
      if (labelled.has(index)) {
        const tick = svgNode('text', { x: Math.min(width - 22, x), y: 182, 'text-anchor': 'middle', class: 'el-trend-label' });
        tick.textContent = weekLabel(week.week);
        chart.append(tick);
      }
    });
    var table = document.createElement('table');
    table.className = 'academy-week-table';
    var caption = document.createElement('caption');
    caption.textContent = uiText('Weekly activity');
    var headRow = table.createTHead().insertRow();
    [uiText('Week of'), ...series.map(entry => entry[1]), uiText('report.publicVersion')].forEach(function (text) {
      var cell = document.createElement('th');
      cell.scope = 'col';
      cell.textContent = text;
      headRow.appendChild(cell);
    });
    var body = table.createTBody();
    weeks.forEach(function (week) {
      var row = body.insertRow();
      [weekLabel(week.week), week.started, ...(self ? [week.completed] : []), week.revision ? 'v' + week.revision.revision : '—'].forEach(function (value) { row.insertCell().textContent = String(value); });
    });
    table.prepend(caption);
    var details = document.createElement('details');
    details.className = 'academy-chart-table';
    var hint = document.createElement('summary');
    hint.textContent = uiText('report.viewTable');
    details.append(hint,table);
    var figure = document.createElement('figure');
    var captionNode = document.createElement('figcaption');
    captionNode.textContent = description;
    figure.append(chart,captionNode);
    details.open = !!trendEl.querySelector('details[open]');
    trendEl.replaceChildren(title, legend, figure, details, chartNote(uiText('Sessions by the week they started (Monday to Sunday).')));
  }

  var trendWidth = 0;
  if (window.ResizeObserver) {
    let redraw;
    new window.ResizeObserver(function () {
      // A height change from the newly scaled chart must not retrigger this resize in the same frame.
      cancelAnimationFrame(redraw);
      redraw = requestAnimationFrame(() => {
        if (!lastAnalytics || trendEl.hidden || !trendEl.clientWidth || lastAnalytics.data.weekly?.length < 2) return;
        if (Math.abs(Math.round(trendEl.clientWidth - 40) - trendWidth) > 8) renderTrend(lastAnalytics.data.weekly);
      });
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
    group.className = 'ac-segments';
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
        group.querySelectorAll('button').forEach(function (item) { item.setAttribute('aria-pressed', String(item === button)); });
        applyQuestionOrder();
        button.focus();
      });
      group.appendChild(button);
    });
    orderEl.setAttribute('translate', 'no');
    orderEl.append(name, group);
  }

  // Completion as two shares of one bar, with the supporting figures beneath.
  var lastAnalytics = null;
  function renderSummary(summary, mode) {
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
    // The course tab keeps its zero count so an author can verify a reset.
    if (!everyone && openCourse) {
      kpisEl.replaceChildren(title, emptyReport());
      return;
    }
    var tiles = document.createElement('dl');
    tiles.className = 'ac-tiles';
    var active = summary.activeSeconds;
    tiles.append(splitFigure(uiText('report.sessionsColumn'), String(everyone), false, false, uiText('Shared sessions within your filters. Private sessions are never counted.')));
    if (live) {
      tiles.append(splitFigure(uiText('report.inMeetings'), String(live), false, false, uiText('report.inMeetingsHelp')),
        splitFigure(uiText('report.answered'), formatPercent(100 * (Number(summary.answeredSessions) || 0) / everyone), false, false, uiText('report.answeredHelp')));
    }
    if (mode.live && Number.isFinite(summary.presentationSeconds)) {
      tiles.append(splitFigure(uiText('report.roomTime'), formatDuration(summary.presentationSeconds), false, true, uiText('report.roomHelp')));
    }
    if (mode.self) {
      var done = splitFigure(uiText('Completed'), total ? formatPercent(rate) : '—', false, false, uiText('overview.metric.completionHelp'));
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
      const progress = document.querySelector('[role=tab][data-tab=progress]');
      if (progress && lastAnalytics?.data.stations?.length) {
        const plan = element('button', 'btn small', uiText('report.planTime'));
        plan.type = 'button';
        plan.onclick = () => { progress.click(); progress.focus(); };
        row.append(plan);
      }
    }
    box.append(heading, text, row);
    return box;
  }
  function clearFilters() {
    activeGroups.clear();
    meetingFilter = '';
    period = { days: '', from: '', to: '' };
    syncPeriod();
    [langSelect, kindSelect].forEach(function (select) { setSelect(select, ''); });
    loadResponses();
  }

  function timeMode(data, query) {
    const summary = data.summary || {};
    const delivery = data.expedition.deliveryMode;
    const kind = query.get('kind');
    const meeting = query.has('meeting') || kind === 'live';
    // An expedition can change mode after earlier sessions were recorded.
    const hasSelf = summary.totalSessions > (summary.liveSessions || 0) || !!summary.activeSeconds;
    const hasLive = summary.liveSessions > 0 || summary.timedMeetings > 0;
    const self = !meeting && (kind === 'self' || hasSelf || (!hasLive && delivery !== 'presentation'));
    const live = meeting || (kind !== 'self' && (hasLive || delivery === 'presentation' && !hasSelf));
    return { self, live, targets: self && delivery !== 'presentation' };
  }

  async function updateEstimate(row, minutes) {
    const view = lastAnalytics;
    const path = '/api/academy/courses/' + encodeURIComponent(expeditionId) + '/stations/' + encodeURIComponent(row.moduleId);
    const step = row.stepId ? '/steps/' + encodeURIComponent(row.stepId) : '';
    const planning = view.data.expedition.deliveryMode === 'presentation';
    const response = await client.authFetch(path + step + '/estimate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ estimatedMinutes: minutes, previousMinutes: row.estimatedMinutes ?? null, planning: planning || undefined }),
    });
    const body = await readJson(response);
    if (!response.ok || !body || body.estimatedMinutes !== minutes) {
      throw new Error(serverError(body, planning ? uiText('report.planFailed') : uiText('report.estimateFailed')));
    }
    if (lastAnalytics !== view) return;
    row.estimatedMinutes = minutes;
    const station = view.data.expedition.modules.find(mod => mod.id === row.moduleId);
    const source = row.stepId ? station?.steps.find(item => item.id === row.stepId) : station;
    if (source) source.estimatedMinutes = minutes;
    renderTime(view);
    platformUx.toast(planning ? uiText('report.planSaved') : uiText('report.estimateSaved'), { type: 'success' });
  }

  // Question cards and per-step charts are the bulk of a large report. Only materialize
  // them for the selected tab or drawer, once per response. No extra reads on tab changes.
  function renderPart(tab) {
    closeMetricTip();
    const view = lastAnalytics;
    if (!view || view.ready.has(tab)) return;
    if (tab === 'progress') {
      renderTime(view);
      renderReach(view);
      window.Xped.reportDetails.renderProgress();
    } else if (tab === 'questions') {
      renderQuestions(view);
      window.Xped.reportDetails.decorateQuestions();
      window.Xped.reportGroups.questions();
    }
    view.ready.add(tab);
  }

  function renderReach({ data, reportLang, courseLang, mode }) {
    const s = data.summary || {};
    // Reach per step, grouped by station
    funnelEl.textContent = '';
    if (!s.totalSessions) {
      document.getElementById('el-resp-funnel-card').hidden = true;
      return;
    }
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
      stepSummary.textContent = !mode.self ? uiText('report.roomStep', {
        reached: row.reached, time: formatDuration(row.presentationSeconds),
      }) : uiText('Reached {reached} · continued {continued} · median active time {time}', {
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
  }

  function renderQuestions({ data, reportLang, courseLang }) {
    // Question charts (UX-116, UX-117, UX-120)
    blocksEl.textContent = '';
    var statsMap = data.blockStats || {};
    var cardOrder = 0;
    (data.expedition.modules || []).forEach(function (mod, mIdx) {
      (mod.steps || []).forEach(function (step, sIdx) {
        (step.blocks || []).forEach(function (blk) {
          var agg = statsMap[blk.id];
          if (!agg) return;
          var statement = blk.type === 'myth_fact' && i18n.statementChoices(blk.data, reportLang, courseLang);
          var name = statement && blk.data.answerPair ? statement.map(option => option.label).join(' / ') : activityName(blk.type);
          if (blk.type === 'scale') name += ' (' + Model.scaleRange(blk.data) + ')';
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
          }
          // Removing an item can make the side totals unknown. Other scores still stand.
          if (blk.type === 'balance_scale') {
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
            var offeredOptions = statement || blk.data.options || [];
            var choices = offeredOptions.map(function (option) { return option.id; });
            var keys = Array.from(new Set(choices.concat(Object.keys(agg.counts))));
            var rows = document.createElement('div');
            rows.className = 'el-chart-rows';
            var rightKeys = {};
            keys.forEach(function (k) {
              var cnt = agg.counts[k] || 0;
              var pct = Math.min(100, Math.round((cnt / denom) * 100));
              var opt = offeredOptions.find(function (o) { return o.id === k; });
              var isRight = !!(opt && opt.isCorrect && blk.data.graded !== false);
              var name = opt ? Model.getLocalized(opt.label, reportLang, courseLang) : k;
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
              var label = document.createElement('span');
              label.textContent = uiText('report.wordMentions', w);
              ch.appendChild(label);
              tags.appendChild(ch);
            });
            card.appendChild(tags);
          }
          if (Array.isArray(agg.samples) && agg.samples.length) {
            // UX-117: Explicit count + Show all toggle instead of silent slice(0, 8)
            card.appendChild(charts.excerpts(agg.samples, agg.sampleTotal === undefined ? agg.samples.length : agg.sampleTotal, {
              summary: function (shown, count, partial) {
                return partial ? uiText('report.excerptsShownPartial', { shown: shown, count: count }) : uiText('report.excerptsShown', { shown: shown, count: count });
              },
              more: function (count) { return uiText('report.showExcerpts', { count: count }); },
              fewer: uiText('Show fewer'),
            }));
          }
          card.appendChild(sub);
          blocksEl.appendChild(card);
        });
      });
    });
    renderOrderControl();
    applyQuestionOrder();
  }

  async function loadResponses() {
    var sequence = ++requestId;
    clearTimeout(groupTimer);
    // A newer filter choice cancels the request that is still running.
    if (loadController) loadController.abort();
    var controller = loadController = window.AbortController ? new AbortController() : null;
    hideNotice();
    // UX-119: Keep existing report visible with subtle Updating state while switching filters
    if (displayedQuery && !report.hidden) {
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
      partTabs.hidden = false;
      if (subheading) subheading.hidden = false;
      shell.classList.remove('is-unavailable');
      if (openCourse) {
        show(openCourse, true);
      } else {
        show(document.getElementById('academy-report-actions'), true);
        show(document.getElementById('academy-report-tabs'), true);
        showHeroRoute(data.expedition.modules || []);
        renderHero(data.expedition);
        document.getElementById('academy-report-settings').hidden = !data.statisticsReset;
      }
      updateReset(data.statisticsReset, data.expedition.title);
      var courseLang = data.expedition.defaultLanguage || 'nl';
      var reportLang = langSelect.value || i18n.language;
      var courseTitle = data.expedition.title || '';
      label.textContent = courseTitle || uiText('report.title');
      document.title = courseTitle ? uiText('report.title') + ' · ' + courseTitle + ' · xPED Academy' : pageTitle;
      document.dispatchEvent(new CustomEvent('academy:course-title',{detail:courseTitle}));
      cohortMeta = data.cohortMeta || {};
      status.textContent = uiText('report.filteredResults');
      // Said to screen readers; the figures below already show it.
      status.classList.add('is-quiet');
      report.classList.remove('el-resp-updating');
      report.setAttribute('aria-busy', 'false');
      report.hidden = false;
      settle();

      closeMetricTip();
      const mode = timeMode(data, qs);
      lastAnalytics = { data, reportLang, courseLang, mode, ready: new Set() };
      window.Xped.reportDetails.setData(data, {
        mode,
        metricHelp,
        closeMetricTip,
        onUpdateEstimate: updateEstimate,
        ensureQuestions: () => renderPart('questions'),
      });
      [timeEl, funnelEl, orderEl, blocksEl].forEach(panel => panel.replaceChildren());
      renderSummary(data.summary || {}, mode);
      renderGroupComparison(data.cohortSummary || []);
      window.Xped.reportGroups.render(data);
      renderFilterControls(data.cohorts || []);
      renderTrend(data.weekly);
      renderPart(report.dataset.tab);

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
            // The link is rendered before the author opens Comments. Its return always belongs to that tab.
            var returnView = new URLSearchParams(qs);
            if (openCourse) returnView.set('van', 'resultaten');
            returnView.set('tab', 'comments');
            qJump.set('filters', returnView.toString());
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
      displayedQuery = qs;
      exportFilteredBtn.disabled = exportXlsxBtn.disabled = false;
    } catch (err) {
      if (sequence !== requestId || err.code === 'auth/session-changed' || err.name === 'AbortError') return;
      report.classList.remove('el-resp-updating');
      report.setAttribute('aria-busy', 'false');
      report.hidden = !displayedQuery;
      status.textContent = '';
      settle();
      if (err.unavailable) showUnavailable(err.message, err.unavailable === 404 ? 'warning' : 'error');
      else showNotice(displayedQuery ? uiText('report.loadFailedKept', { reason: err.message }) : err.message, { retry: true });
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

  async function downloadResults(extension) {
    // A pending or failed refresh leaves the previous report on screen.
    var qs = displayedQuery;
    if (!qs) return;
    try {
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
      var suffix = qs.size ? ('-' + Array.from(qs.values()).join('-')) : '';
      await platformDownload.downloadResponseBlob(resp, 'xped-responses-' + expeditionId + suffix + '.' + extension);
    } catch (err) {
      if (err.code !== 'auth/session-changed') platformUx.toast(err.message, { type: 'error' });
    }
  }

  if (exportFilteredBtn) exportFilteredBtn.addEventListener('click', function () {
    var menu = exportFilteredBtn.closest('details');
    if (menu) menu.open = false;
    downloadResults('csv');
  });
  exportXlsxBtn.addEventListener('click', function () {
    var menu = exportXlsxBtn.closest('details');
    if (menu) menu.open = false;
    downloadResults('xlsx');
  });

  function clearReport() {
    displayedQuery = null;
    exportFilteredBtn.disabled = exportXlsxBtn.disabled = true;
    if (openCourse) {
      show(openCourse, false);
    } else {
      clearHero();
      show(document.getElementById('academy-report-actions'), false);
      show(document.getElementById('academy-report-tabs'), false);
      document.getElementById('academy-report-settings').hidden = true;
      document.getElementById('academy-report-versions').hidden = true;
    }
    report.setAttribute('aria-busy', 'false');
    report.hidden = true;
    report.classList.remove('el-resp-updating');
    closeMetricTip();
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
