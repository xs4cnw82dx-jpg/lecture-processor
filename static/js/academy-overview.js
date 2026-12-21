(function () {
  'use strict';
  const xped = window.Xped;
  const { t: uiText, number, date, relative, language, percent, duration, searchKey } = xped.i18n;
  const el = id => document.getElementById('ao-' + id);
  const results = document.querySelector('.ao').dataset.view === 'results';
  const params = new URLSearchParams(location.search);
  const status = el('status');
  const courseUrl = id => '/expedities/' + encodeURIComponent(id);
  const presets = [...document.querySelectorAll('[data-preset]')];
  const lang = value => typeof value === 'string' ? value : value?.[language] || value?.nl || value?.de || '';
  const kinds = document.getElementById('ac-index-kinds');
  const body = el('rows');
  const text = { ...body.dataset, open: uiText('indexes.open'), report: uiText('indexes.seeResults') };
  const courseTypes = { elearning: uiText('kind.elearning'), presentation: uiText('kind.presentation'), hybrid: uiText('kind.hybrid') };
  const metrics = {
    sessions: [uiText('overview.metric.sessions'), uiText('overview.metric.sessionsHelp')],
    medianSeconds: [uiText('overview.metric.medianSeconds'), uiText('overview.metric.medianSecondsHelp')],
    active: [uiText('overview.metric.active'), uiText('overview.metric.activeHelp')],
    completion: [uiText('overview.metric.completion'), uiText('overview.metric.completionHelp')],
  };
  const headings = {
    title: uiText('overview.column.title'), shareEnabled: uiText('overview.column.shareEnabled'),
    languages: uiText('overview.column.languages'), sessions: uiText('overview.column.sessions'),
    completion: uiText('overview.column.completion'), medianSeconds: uiText('overview.column.medianSeconds'),
    drop: uiText('overview.column.drop'), updatedAt: uiText('overview.column.updatedAt'),
    owner: uiText('overview.column.owner'), dueDate: uiText('overview.column.dueDate'),
  };
  const defaultSort = results ? 'sessions' : 'updatedAt';
  let sorting = defaultSort;
  let ascending = false;
  let metricFilter = '';
  let customDatesOpen = false;
  const activityPage = 6;
  let activityRows = [];
  let activityLimit = activityPage;
  let filters = new URLSearchParams();
  let generation = 0;
  let data, user, api, auth, covers;
  let dismissedArchive = new Set();

  function readFilters(query) {
    const valid = new URLSearchParams();
    const [start, end] = [query.get('from'), query.get('to')];
    if (validDates(start, end)) {
      valid.set('from', start);
      valid.set('to', end);
    } else if (['7','30','90'].includes(query.get('days'))) valid.set('days', query.get('days'));
    if (['live', 'self'].includes(query.get('kind'))) valid.set('kind', query.get('kind'));
    if (/^[a-zA-Z0-9_.-]{1,48}$/.test(query.get('cohort') || '')) valid.set('cohort', query.get('cohort'));
    return valid;
  }

  function validDates(start, end) {
    const iso = /^\d{4}-\d{2}-\d{2}$/;
    const valid = value => iso.test(value) && Number.isFinite(Date.parse(value)) &&
      new Date(value).toISOString().slice(0, 10) === value;
    return valid(start) && valid(end) && start <= end && Date.parse(end) - Date.parse(start) < 365 * 86400000 &&
      end <= new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Amsterdam' }).format(new Date());
  }

  // Saved period links from the former dashboard still open the same figures.
  let bookmarked = readFilters(params);
  if (!results && bookmarked.size) {
    location.replace('/resultaten?' + bookmarked);
    return;
  }

  function remember() {
    if (!results || !user) return;
    try {
      sessionStorage.setItem('xped.results.' + user.uid, JSON.stringify({
        query: filters.toString(), sorting, ascending, metricFilter, search: el('search').value.slice(0,160),
        activityQuery: el('activity-search').value.slice(0,160), activityLimit,
      }));
    } catch (_) { /* The address still contains the period. */ }
  }

  function restore() {
    let saved;
    try { saved = JSON.parse(sessionStorage.getItem('xped.results.' + user.uid)); }
    catch (_) { /* A fresh view without storage. */ }
    const savedFilters = readFilters(new URLSearchParams(saved?.query));
    filters = bookmarked.size ? new URLSearchParams(bookmarked) : savedFilters;
    customDatesOpen = bookmarked.has('from');
    el('period').hidden = !(filters.has('from') || filters.has('days'));
    if (!bookmarked.size || filters.toString() === savedFilters.toString()) {
      if (typeof saved?.activityQuery === 'string') el('activity-search').value = saved.activityQuery.slice(0,160);
      if (Number.isSafeInteger(saved?.activityLimit) && saved.activityLimit >= activityPage) activityLimit = saved.activityLimit;
      if (typeof saved?.search === 'string') el('search').value = saved.search.slice(0,160);
      if (typeof saved?.metricFilter === 'string' && Object.hasOwn(metrics,saved.metricFilter)) metricFilter = saved.metricFilter;
    }
    if (typeof saved?.sorting === 'string') {
      sorting = saved.sorting;
      ascending = saved.ascending === true;
    }
  }

  function resultUrl(id, activity) {
    const query = new URLSearchParams({ van: 'resultaten' });
    filters.forEach((value, key) => query.set(key, value));
    if (activity) {
      query.set('cohort', activity.cohort);
      query.set('kind', activity.meeting ? 'live' : 'self');
      if (activity.meeting) query.set('meeting', activity.meeting);
    }
    return courseUrl(id) + '/resultaten?' + query;
  }

  function node(tag, text, cls) {
    const n = document.createElement(tag);
    if (text != null) n.textContent = text;
    if (cls) n.className = cls;
    return n;
  }
  function bar(value, max, label) {
    const p = node('progress', null, 'ao-track');
    p.max = Math.max(1, max); p.value = value || 0; p.setAttribute('aria-label', label);
    return p;
  }
  function link(title, href, cls) {
    const a = node('a', title, cls); a.href = href; return a;
  }
  // Messages are a styled notice (errors with their retry inside); loading stays a quiet line.
  function notice(text, tone) {
    el('status-text').textContent = text;
    status.hidden = !text;
    status.className = tone ? 'ac-notice' : 'ao-status-quiet';
    if (tone) status.dataset.tone = tone; else delete status.dataset.tone;
    status.setAttribute('role', tone === 'error' ? 'alert' : 'status');
    el('status-actions').hidden = el('retry').hidden;
  }
  function hideContent() {
    for (const id of ['new-course','welcome','start','stats','activity','filters','courses','feedback','archive','retry','signin','contact','no-results']) {
      if (el(id)) el(id).hidden = true;
    }
    activityRows = [];
    for (const id of ['rows','activity-list','feedback-list','archive-list','kpis','completion']) el(id)?.replaceChildren();
  }

  function welcome(title, body, action) {
    el('welcome-title').textContent = title; el('welcome-body').textContent = body;
    el('welcome').hidden = false;
    if (action && el(action)) el(action).hidden = false;
  }
  function drawTemplates() {
    if (!window.XpedAcademyControls) return;
    presets.forEach(btn => {
      const stations = btn.dataset.steps.split(',').map(step => ({steps:Number(step)}));
      const label = uiText('overview.routeStations', { count: stations.length });
      btn.querySelector('.ao-template-route').replaceChildren(window.XpedAcademyControls.routeStrip(stations, {size:'compact',label}));
    });
  }

  function figure(key, subtitle) {
    const current = data.current;
    const [label, help] = metrics[key];
    const button = node('button');
    button.type = 'button';
    button.title = help;
    button.setAttribute('aria-description', help);
    button.dataset.metric = key;
    button.setAttribute('aria-pressed', String(metricFilter === key));
    button.setAttribute('aria-controls', 'ao-rows');
    const value = metricValue(key, current[key]);
    button.append(node('span', label), node('strong',value,'ao-metric-big'));
    if (subtitle) button.append(node('span',subtitle,'ao-split-counts'));
    const change = comparison(key);
    if (change) button.append(change);
    if (key === 'completion') {
      button.setAttribute('aria-label', [label + ' ' + value, subtitle, change?.textContent].filter(Boolean).join(' · '));
    }
    return button;
  }

  function groupName(cohort, label) {
    return cohort === 'default' ? uiText('overview.defaultGroup') : label || cohort;
  }

  function activityLink({course, session, name, label}) {
    const live = !!session.meeting;
    const kind = live ? 'presentation' : 'elearning';
    const row = link(null, resultUrl(course.id,session), 'ao-session');
    const group = node('span',null,'ao-session-group');
    const heading = node('strong',name);
    heading.translate = false;
    group.append(heading);
    if (label) group.append(node('span',label));
    if (session.at) {
      const options = {timeZone:'Europe/Amsterdam',dateStyle:'medium',...(live ? {timeStyle:'short'} : {})};
      const stamp = date(session.at * 1000,options);
      const time = node('time',live ? stamp : uiText('overview.latestStart',{date:stamp}));
      time.dateTime = new Date(session.at * 1000).toISOString();
      group.append(time);
    }
    const route = node('span',null,'ao-session-course');
    const title = node('span',course.title);
    title.translate = false;
    const badge = node('span', courseTypes[kind], 'ac-kind-badge');
    badge.dataset.kind = kind;
    route.append(title,badge);
    const count = live ? uiText('overview.participants',{count:session.sessions})
      : uiText('overview.selfSessions',{count:session.sessions});
    const tally = node('span',null,'ao-session-count');
    tally.append(node('strong',count));
    if (!live) {
      const completed = uiText('overview.completedCount',{count:number(session.completed)});
      const progress = bar(session.completed,session.sessions,completed);
      progress.setAttribute('aria-hidden','true');
      tally.append(node('small',completed),progress);
    }
    const timing = node('span',null,'ao-session-time');
    const seconds = live ? session.presentationSeconds : session.medianSeconds;
    timing.append(node('small',live ? uiText('overview.presentationTime') : metrics.medianSeconds[0]),
      node(seconds == null ? 'span' : 'strong',seconds == null ? uiText('overview.unmeasured') : duration(seconds,'compact')));
    row.append(group,route,tally,timing,el('arrow').content.cloneNode(true));
    return row;
  }

  function drawActivity() {
    activityRows = data.courses.flatMap(course => {
      const activity = course.activity || [];
      const labels = xped.i18n.meetingLabels(activity.filter(s => s.meeting).map(s => ({id:s.meeting,group:s.cohort,at:s.at})));
      return activity.map(session => ({
        course,session,name:groupName(session.cohort,session.name),label:labels.get(session.meeting),
      }));
    }).sort((a,b) => b.session.at - a.session.at || a.name.localeCompare(b.name) || a.course.title.localeCompare(b.course.title)
      || (a.session.meeting || '').localeCompare(b.session.meeting || ''));
    el('activity').hidden = !activityRows.length;
    el('activity-find').hidden = activityRows.length <= activityPage;
    if (el('activity-find').hidden) el('activity-search').value = '';
    showActivity();
  }

  function showActivity(start = 0) {
    const query = searchKey(el('activity-search').value.trim());
    const all = query ? activityRows.filter(({name,course,label}) => searchKey([name,course.title,label].join(' ')).includes(query)) : activityRows;
    const list = el('activity-list');
    if (!start) list.replaceChildren();
    list.append(...all.slice(start,activityLimit).map(item => {
      const entry = node('li');
      entry.append(activityLink(item));
      return entry;
    }));
    list.hidden = !all.length;
    el('activity-empty').hidden = !!all.length;
    el('more').hidden = list.childElementCount >= all.length;
    el('more').textContent = uiText('overview.activityMore',{count:number(list.childElementCount),total:number(all.length)});
  }

  el('activity-search')?.addEventListener('input', () => {
    activityLimit = activityPage;
    showActivity();
    remember();
  });
  el('activity-clear')?.addEventListener('click', () => {
    el('activity-search').value = '';
    el('activity-search').focus();
    showActivity();
    remember();
  });
  el('more')?.addEventListener('click', () => {
    const firstNew = activityLimit;
    activityLimit += activityPage;
    showActivity(firstNew);
    el('activity-list').children[firstNew]?.firstElementChild.focus();
    remember();
  });

  function drawStats() {
    const { current, previous } = data;
    if (!current.sessions || (metricFilter === 'completion' && !current.ownPaceSessions)) metricFilter = '';
    const emptyPeriod = !current.sessions && !previous.sessions;
    el('comparison').hidden = el('figures').hidden = emptyPeriod;
    el('no-sessions').hidden = !!current.sessions;
    if (!current.sessions) {
      const filtered = filters.size > 0;
      const collecting = data.courses.some(course => course.shareEnabled && course.collectResponses);
      el('empty-heading').textContent = filtered ? uiText('overview.filteredEmpty') : uiText('overview.noSessions');
      el('empty-description').textContent = filtered ? uiText('overview.filteredHelp') :
        collecting ? uiText('overview.collectingEmpty') : uiText('overview.noSessionsHelp');
      el('reset-filters').hidden = !filtered;
    }
    el('kpis-note').hidden = data.period.all || !!previous.sessions || !current.sessions;
    if (emptyPeriod) return;
    const own = current.ownPaceSessions || 0;
    const live = current.sessions - own;
    const split = !current.sessions ? '' : own && live ? uiText('overview.sessionSplit', {self:number(own),live:number(live)}) :
      (live ? courseTypes.presentation : courseTypes.elearning);
    const measured = current.measured ? uiText('overview.measured',{count:current.measured}) : uiText('overview.noMeasurements');
    const available = data.courses.filter(matchesKind).length;
    const liveOnly = filters.get('kind') === 'live' ||
      (current.sessions > 0 && current.ownPaceSessions === 0 && !previous.ownPaceSessions);
    if (liveOnly && metricFilter === 'medianSeconds') metricFilter = '';
    const figures = [figure('sessions',split)];
    if (!liveOnly) figures.push(figure('medianSeconds',live ? measured + ' · ' + courseTypes.elearning : measured));
    figures.push(figure('active',uiText('overview.activeOf',{count:available})));
    el('kpis').replaceChildren(...figures);
    const done = el('completion');
    done.hidden = liveOnly;
    done.toggleAttribute('data-complete', own > 0 && current.completed === own);
    if (liveOnly) done.replaceChildren();
    else if (own) {
      const legend = [uiText('overview.completedCount',{ count:number(current.completed) }),
        uiText('overview.openCount',{ count:number(own - current.completed) })].join(', ');
      done.replaceChildren(figure('completion',legend));
    } else {
      const empty = node('div',null,'ao-no-completion');
      empty.append(node('span',uiText('overview.metric.completion')),node('span',uiText('overview.noSelf')));
      done.replaceChildren(empty);
    }
  }

  el('stats')?.addEventListener('click', event => {
    const button = event.target.closest('button[data-metric]');
    if (!button) return;
    metricFilter = metricFilter === button.dataset.metric ? '' : button.dataset.metric;
    el('stats').querySelectorAll('[data-metric]').forEach(option =>
      option.setAttribute('aria-pressed',String(option.dataset.metric === metricFilter)));
    drawTable();
  });

  function metricValue(key,value) {
    if (value == null) return '—';
    if (key === 'completion') return percent(value);
    if (key === 'medianSeconds') return duration(value, 'compact');
    return number(value);
  }
  function comparison(key) {
    const {current,previous} = data;
    const delta = !previous.sessions || current[key] == null || previous[key] == null ? null : current[key] - previous[key];
    if (delta == null) return null;
    const change = (delta > 0 ? '+' : delta < 0 ? '−' : '') +
      (key === 'completion' ? number(Math.abs(delta),{maximumFractionDigits:1}) + ' pp' : metricValue(key,Math.abs(delta)));
    const line = node('small',uiText('overview.comparedToPrevious', { difference: change }));
    if (key === 'completion' && delta) line.dataset.direction = delta > 0 ? 'up' : 'down';
    return line;
  }

  function filterControls() {
    el('filters').removeAttribute('data-needs-period');
    const cohort = el('cohort');
    const value = filters.get('cohort') || '';
    cohort.replaceChildren(new Option(uiText('overview.allGroups'),''));
    [...new Set([...data.cohorts, ...(value ? [value] : [])])].forEach(name => {
      cohort.add(new Option(groupName(name,data.cohortNames?.[name]),name));
    });
    cohort.value = value;
    xped.ux.refreshEnhancedSelect(cohort);
    if (!customDatesOpen || !el('from').value) syncDates();
    el('filters').hidden = false;
    updateSelection();
  }

  function syncDates() {
    for (const key of ['from','to']) {
      el(key).value = data.period[key];
      el(key)._appDateInstance?.sync();
    }
  }
  function updateSelection() {
    const days = filters.get('days');
    const selectedRange = filters.has('from')
      ? ['from','to'].map(key => shortDate(filters.get(key) + 'T12:00:00')).join(' – ')
      : days ? uiText('overview.days',{count:Number(days)}) : uiText('overview.allTime');
    el('range').textContent = selectedRange;
    el('period-toggle').setAttribute('aria-expanded', String(!el('period').hidden && !el('period').inert));
    const kind = filters.get('kind') || '';
    kinds.querySelectorAll('button').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.kind === kind)));
    window.XpedAcademyControls.setPopover(el('dates'), customDatesOpen);
    el('custom').setAttribute('aria-expanded', String(customDatesOpen));
    const selected = customDatesOpen || filters.has('from');
    el('custom').setAttribute('aria-pressed', String(selected));
    document.querySelectorAll('[data-days]').forEach(button => {
      button.setAttribute('aria-pressed', String(!selected && button.dataset.days === (days || '')));
    });
    window.XpedAcademyControls?.repositionSegments?.();
  }

  function drawFeedback() {
    const list = el('feedback-list');
    list.replaceChildren();
    data.feedback.forEach(item => {
      const entry = node('li');
      const label = [item.title,lang(item.step),relative(item.at)].filter(Boolean).join(' · ');
      entry.append(node('blockquote',item.comment),link(label,resultUrl(item.id)));
      list.append(entry);
    });
    list.hidden = !data.feedback.length;
    el('feedback-empty').hidden = !!data.feedback.length;
    el('feedback').hidden = !data.current.sessions && !data.feedback.length;
  }

  function kindOf(course) {
    return ['presentation','hybrid'].includes(course.deliveryMode) ? course.deliveryMode : 'elearning';
  }
  function titleCell(course, href) {
    const holder = node('span',null,'ao-identity');
    const title = link(null,href,'ao-course-link');
    const name = node('span',course.title);
    name.translate = false;
    const kind = kindOf(course);
    const badge = node('span',courseTypes[kind],'ac-kind-badge');
    badge.dataset.kind = kind;
    title.append(covers.create(course),name);
    holder.append(title,badge);
    return holder;
  }
  function statusPill(course) {
    const [state, label] = xped.i18n.courseStatus(course);
    const pill = node('span', label, 'ao-status-pill');
    pill.dataset.state = state;
    return pill;
  }

  function translationUrl(course) {
    const target = course.defaultLanguage === 'de' ? 'nl' : 'de';
    return courseUrl(course.id) + '/bewerken?modus=vertalen&taal=' + target;
  }
  function translationCell(course) {
    const group = node('span',null,'ao-languages');
    const languages = new Set(course.enabledLanguages);
    if (course.role === 'translate') languages.add(course.defaultLanguage === 'de' ? 'nl' : 'de');
    for (const code of languages) {
      if (!['de','nl'].includes(code)) continue;
      const coverage = course.languageCoverage?.[code];
      if (!coverage?.total) {
        group.append(node('span',code.toUpperCase()));
        continue;
      }
      const ready = Math.max(0,(coverage.translated || 0) - (coverage.needsReview || 0));
      const label = code.toUpperCase() + ' ' + number(ready) + '/' + number(coverage.total);
      const remaining = coverage.total - ready;
      const actionable = code !== course.defaultLanguage && remaining > 0;
      const wrap = actionable ? link('', translationUrl(course) + '&filter=untranslated', 'ao-cell')
        : node('span', null, 'ao-cell');
      if (actionable) {
        const pending = coverage.drawingTotal ? uiText('queue.remainingItems', {count: remaining}) : uiText('queue.remaining', {count: remaining});
        wrap.setAttribute('aria-label', [code.toUpperCase(), pending, course.title].join(' · '));
      }
      wrap.title = label;
      wrap.append(node('span',code.toUpperCase()),bar(ready,coverage.total,label));
      group.append(wrap);
    }
    return group;
  }
  function archivedCourses() {
    return data.courses.filter(course => course.enabledLanguages.includes('en') && course.languageCoverage.en?.translated > 0);
  }
  function showArchivedCourses() {
    if (!data.studioAdmin) return;
    const courses = archivedCourses().filter(course => !dismissedArchive.has(course.id));
    const list = el('archive-list');
    list.replaceChildren();
    for (const course of courses) {
      const item = node('li');
      item.append(link(course.title,courseUrl(course.id)));
      list.append(item);
    }
    el('archive').hidden = !courses.length;
  }
  el('archive-dismiss')?.addEventListener('click', () => {
    if (!data?.studioAdmin || !user) return;
    archivedCourses().forEach(course => dismissedArchive.add(course.id));
    try { localStorage.setItem('xped.archive.seen.' + user.uid, JSON.stringify([...dismissedArchive])); } catch (_) { /* In-memory dismissal still works. */ }
    el('archive').hidden = true;
    el('courses-title').setAttribute('tabindex','-1');
    el('courses-title').focus();
  });

  function owner(course) {
    const display = course.ownerName || course.owner?.split('@')[0];
    if (!display) return '—';
    const wrap = node('span',null,'ao-owner-cell');
    wrap.title = course.owner || display;
    const label = node('span',display);
    label.translate = false;
    if (window.XpedAcademyControls?.avatar) wrap.append(window.XpedAcademyControls.avatar(display,course.owner));
    wrap.append(label);
    return wrap;
  }

  function actions(course) {
    const group = node('span',null,'ao-actions');
    const page = courseUrl(course.id);
    function action(label, href, accessibleName = label, cls = 'btn small') {
      const open = link(label,href,cls);
      open.setAttribute('aria-label',accessibleName + ' · ' + course.title);
      group.append(open);
      return open;
    }
    if (results) action(text.open,resultUrl(course.id),text.report);
    else if (course.role === 'translate') action(text.translate,translationUrl(course));
    else {
      group.classList.add('ao-author-actions');
      const preview = action(text.preview, page + '/bewerken?modus=voorbeeld');
      preview.prepend(el('preview-icon').content.cloneNode(true));
      action(text.edit, page + '/bewerken', text.edit, 'btn small primary');
    }
    return group;
  }

  function matchesKind(course) {
    const kind = filters.get('kind');
    const type = kindOf(course);
    // Keep older shared responses available when an author has changed the type of the course.
    return !kind || type === 'hybrid' || (kind === 'live') === (type === 'presentation') || course.metrics?.sessions > 0;
  }
  function matchesMetric({ metrics }) {
    if (!metricFilter) return true;
    if (metricFilter === 'completion') return metrics?.completion != null;
    if (metricFilter === 'medianSeconds') return metrics?.measured > 0;
    return metrics?.sessions > 0;
  }
  function shortDate(value) {
    return date(new Date(value),{dateStyle:'medium'});
  }
  function deadline({ dueDate }) {
    if (!dueDate) return uiText('overview.noDeadline');
    const display = node('time',shortDate(dueDate + 'T12:00:00'));
    display.dateTime = dueDate;
    return display;
  }
  function updated({ updatedAt }) {
    if (!updatedAt) return '—';
    const recent = Date.now() / 1000 - updatedAt < 604800;
    const display = node('span',recent ? relative(updatedAt) : shortDate(updatedAt * 1000));
    display.title = shortDate(updatedAt * 1000);
    return display;
  }

  function participation({ metrics, title }) {
    const count = metrics?.sessions || 0;
    const holder = node('span',null,'ao-distribution');
    holder.append(number(count));
    if (data.current.sessions) holder.append(bar(count,data.current.sessions,title));
    return holder;
  }
  function completion({ metrics }) {
    if (metrics?.completion == null || !metrics.ownPaceSessions) return '—';
    const wrap = node('span',percent(metrics.completion),'ao-figure');
    wrap.append(node('small',number(metrics.completed) + ' / ' + number(metrics.ownPaceSessions)));
    return wrap;
  }
  function timing({ metrics, estimate, deliveryMode }) {
    if (!metrics?.ownPaceSessions && (deliveryMode === 'presentation' || metrics?.sessions)) return '—';
    const wrap = node('span',duration(metrics?.medianSeconds,'compact'),'ao-figure');
    if (estimate) wrap.append(node('small',uiText('overview.estimate',{time:duration(estimate * 60)})));
    return wrap;
  }
  function drop({ drop }) {
    if (!drop) return '—';
    const wrap = node('span',percent(drop.percent),'ao-figure');
    wrap.append(node('small',lang(drop.title)));
    return wrap;
  }

  function columnsForCourses() {
    const columns = [['title', course => titleCell(course,results ? resultUrl(course.id) : courseUrl(course.id))]];
    if (data.courses.some(course => course.role !== 'translate')) columns.push(['shareEnabled',statusPill]);
    if (results) {
      columns.push(['sessions',participation]);
      if (data.current.sessions) {
        if (!el('completion').hidden) columns.push(['completion',completion],['medianSeconds',timing]);
      } else columns.push(['updatedAt',updated]);
      if (data.courses.some(c => c.drop)) columns.push(['drop',drop]);
    } else {
      columns.push(['languages',translationCell]);
      if (data.courses.some(course => course.dueDate)) {
        columns.push(['dueDate',deadline]);
      }
      columns.push(['updatedAt',updated]);
      const me = user.email?.toLowerCase();
      if (data.courses.some(course => course.owner && course.owner.toLowerCase() !== me)) columns.push(['owner',owner]);
    }
    return columns;
  }

  function sortValue(course, key) {
    if (key === 'languages') return course.enabledLanguages.filter(v=>v!=='en').join(' ');
    if (key === 'drop') return course.drop?.percent;
    if (key === 'shareEnabled') return xped.i18n.courseStatus(course)[1];
    return course[key] ?? course.metrics?.[key];
  }
  function compare(a,b) {
    const x = sortValue(a,sorting), y = sortValue(b,sorting);
    if (x == null || y == null) return x == null ? (y == null ? 0 : 1) : -1;
    const difference = typeof x === 'string' ? x.localeCompare(String(y),language) : Number(x)-Number(y);
    return ascending ? difference : -difference;
  }

  function sortBy(key) {
    ascending = sorting === key ? !ascending : ['title','owner','languages','dueDate','shareEnabled'].includes(key);
    sorting = key;
    drawTable();
  }

  function drawHead(columns) {
    const select = el('sort');
    const row = node('tr');
    if (!columns.some(([key]) => key === sorting)) {
      sorting = defaultSort;
      ascending = false;
    }
    const options = [];
    for (const [key] of columns) {
      const label = headings[key];
      const th = node('th');
      th.scope = 'col';
      const sort = node('button',label);
      sort.type = 'button';
      if (sorting === key) {
        th.setAttribute('aria-sort',ascending ? 'ascending' : 'descending');
        const arrow = node('span',ascending ? ' ↑' : ' ↓');
        arrow.setAttribute('aria-hidden','true');
        sort.append(arrow);
      }
      sort.addEventListener('click',() => {
        sortBy(key);
        el('table-head').querySelector('[aria-sort] button').focus({preventScroll:true});
      });
      th.append(sort);
      row.append(th);
      options.push(new Option(label,key,false,key === sorting));
    }
    const last = node('th');
    last.scope = 'col';
    last.append(node('span',results ? text.report : text.edit,'sr-only'));
    row.append(last);
    el('table-head').replaceChildren(row);
    select.replaceChildren(...options);
    const direction = el('direction');
    direction.textContent = ascending ? '↑' : '↓';
    direction.setAttribute('aria-label',ascending ? direction.dataset.desc : direction.dataset.asc);
  }

  function drawTable() {
    const columns = columnsForCourses();
    const search = searchKey(el('search')?.value.trim());
    if (results) {
      const clear = el('clear-metric');
      clear.hidden = !metricFilter;
      if (metricFilter) {
        const label = metrics[metricFilter][0];
        clear.firstElementChild.textContent = label;
        clear.setAttribute('aria-label',uiText('overview.removeFilter') + ' · ' + label);
      }
    }
    const rows = data.courses.filter(course => matchesKind(course) && matchesMetric(course)
      && (!search || searchKey(course.title).includes(search)));
    drawHead(columns);
    remember();
    rows.sort(compare);
    covers.disconnect();
    const fragment = document.createDocumentFragment();
    for (const course of rows) {
      const row = node('tr');
      for (const [key,renderCell] of columns) {
        const cell = row.insertCell();
        cell.dataset.column = key;
        cell.dataset.label = headings[key];
        cell.append(renderCell(course));
      }
      row.insertCell().append(actions(course));
      fragment.append(row);
    }
    body.replaceChildren(fragment);
    el('table-empty').hidden = !!rows.length;
    body.closest('table').hidden = !rows.length;
    if (!rows.length) {
      el('empty-help').textContent = search ? uiText('overview.resultsNoMatch')
        : metricFilter ? uiText('overview.emptySelectionHelp') : uiText('overview.emptyKind');
    }
  }

  el('clear-metric')?.addEventListener('click',() => {
    const pressed = el('stats').querySelector('[aria-pressed=true]');
    metricFilter = '';
    pressed?.setAttribute('aria-pressed','false');
    drawTable();
    pressed?.focus();
  });
  el('sort').addEventListener('change',event => sortBy(event.target.value));
  el('direction').addEventListener('click',() => sortBy(sorting));
  el('search')?.addEventListener('input',drawTable);
  body.addEventListener('click',event => {
    if (!event.target.closest('a,button') && !window.getSelection()?.toString()) {
      event.target.closest('tr')?.querySelector('.ao-course-link').click();
    }
  });
  el('show-all').addEventListener('click', () => {
    if (el('search')?.value) {
      el('search').value = '';
      drawTable();
      el('search').focus();
    } else if (metricFilter) {
      metricFilter = '';
      drawStats();
      drawTable();
      el('courses-title').focus();
    } else {
      filters.delete('kind');
      changeFilter();
      kinds.querySelector('button').focus();
    }
  });

  function render() {
    notice('');
    el('loading').hidden = true;
    if (results) {
      el('no-results').hidden = !!data.courses.length;
      if (!data.courses.length) {
        el('filters').hidden = el('courses').hidden = el('stats').hidden = el('feedback').hidden = el('activity').hidden = true;
        return;
      }
      filterControls();
      drawActivity();
      drawStats();
      drawFeedback();
      el('stats').hidden = false;
    } else {
      window.dispatchEvent(new CustomEvent('academy:workspace-access',{detail:{canCreate:data.canCreate,studioAdmin:data.studioAdmin,courses:data.courses}}));
      const canEdit = data.canCreate || data.studioAdmin;
      const translationsOnly = !canEdit && data.courses.length && data.courses.every(c => c.role === 'translate');
      el('title').textContent = canEdit || !data.courses.length ? uiText('overview.title') : translationsOnly ? uiText('overview.myTranslations') : uiText('overview.sharedWithMe');
      if (!data.courses.length) {
        if (canEdit) {
          welcome(uiText('overview.noCourses'),uiText('overview.startHelp'));
          el('start').hidden = false;
          drawTemplates();
        } else welcome(uiText('overview.invitedOnly'),uiText('overview.invitationHelp'),'contact');
        return;
      }
      el('new-course').hidden = !canEdit;
      showArchivedCourses();
    }
    el('courses').hidden = false;
    drawTable();
  }

  function setBusy(busy) {
    for (const id of ['activity','stats','courses','feedback']) el(id)?.setAttribute('aria-busy',String(busy));
    if (results) {
      // A stale row would still lead to the old period. Keep the filters usable while it updates.
      for (const id of ['activity', 'figures', 'rows', 'feedback-list']) el(id).inert = busy;
      el('progress').textContent = busy ? uiText('overview.resultsLoading') : '';
    }
  }
  // Selection and keyboard focus never depend on the speed of a response.
  async function refresh(keepFilters = false) {
    const request = ++generation;
    if (keepFilters) setBusy(true);
    else hideContent();
    el('loading').hidden = true;
    notice('');
    const loadingTimer = setTimeout(() => {
      if (request !== generation || keepFilters) return;
      el('loading').hidden = false;
      notice(uiText('overview.loading'));
    }, 300);
    try {
      const query = new URLSearchParams(filters);
      query.set('view',results ? 'results' : 'work');
      const response = await api.authFetch('/api/academy/overview?' + query);
      if (results && response.status === 422) {
        if (request !== generation || user?.uid !== auth.currentUser?.uid) return;
        hideContent();
        el('loading').hidden = true;
        el('period').hidden = el('filters').hidden = false;
        el('filters').setAttribute('data-needs-period','');
        updateSelection();
        notice(uiText('overview.choosePeriod'),'warning');
        return;
      }
      if (!response.ok) throw new Error('overview');
      const result = await response.json();
      if (request !== generation || user?.uid !== auth.currentUser?.uid) return;
      result.courses = result.courses.filter(course => course.id && !course.deletionPending && !course.archived
        && (!results || course.role !== 'translate'));
      data = result;
      render();
    } catch (_) {
      if (request !== generation || user?.uid !== auth.currentUser?.uid) return;
      // A pointer press in Safari can leave focus on main instead of the selected button.
      const hadFocus = keepFilters && (document.activeElement === document.body || document.activeElement.closest('main.ao'));
      if (!results) xped.sidebar.clearPreview();
      hideContent();
      el('loading').hidden = true;
      el('retry').hidden = false;
      notice(results ? uiText('overview.resultsFailed') : uiText('overview.loadFailed'), 'error');
      if (hadFocus) el('retry').focus();
    } finally {
      clearTimeout(loadingTimer);
      if (request === generation) setBusy(false);
    }
  }
  function changeFilter() {
    const query = filters.toString();
    history.replaceState(history.state,'',location.pathname + (query ? '?' + query : ''));
    const fromDates = el('dates').contains(document.activeElement);
    customDatesOpen = false;
    updateSelection();
    if (fromDates) el('custom').focus();
    metricFilter = '';
    activityLimit = activityPage;
    el('activity-search').value = '';
    refresh(true);
  }

  function bindFilters() {
    el('reset-filters').addEventListener('click', () => {
      filters = new URLSearchParams();
      el('search').value = '';
      el('period-toggle').focus();
      changeFilter();
    });
    let motion;
    el('period-toggle').addEventListener('click',() => {
      const row = el('period');
      const open = row.hidden || row.inert;
      const style = getComputedStyle(row);
      const frame = () => ({
        height: row.getBoundingClientRect().height + 'px', opacity: style.opacity,
        marginTop: style.marginTop, paddingTop: style.paddingTop, borderTopWidth: style.borderTopWidth,
      });
      const current = motion && frame();
      motion?.cancel();
      row.hidden = false;
      row.inert = !open;
      customDatesOpen = false;
      updateSelection();
      const finish = () => {
        row.hidden = !open;
        row.inert = false;
        delete row.dataset.changing;
        motion = null;
        if (open) window.XpedAcademyControls?.repositionSegments?.();
      };
      if (!row.animate || matchMedia('(prefers-reduced-motion: reduce)').matches) return finish();
      const expanded = frame();
      const collapsed = {
        height: '0px', opacity: 0, marginTop: '0px', paddingTop: '0px', borderTopWidth: '0px',
      };
      row.dataset.changing = '';
      motion = row.animate([current || (open ? collapsed : expanded), open ? expanded : collapsed], {
        // Hold the final size until the row is hidden to avoid one frame at full height.
        duration: open ? 210 : 160, easing: 'cubic-bezier(.22,.7,.25,1)', fill: 'both',
      });
      motion.onfinish = event => {
        if (event.target !== motion) return;
        finish();
        event.target.cancel();
      };
    });
    el('cohort').addEventListener('change',event => {
      if (event.target.value) filters.set('cohort',event.target.value);
      else filters.delete('cohort');
      changeFilter();
    });
    kinds.addEventListener('click',event => {
      const chosen = event.target.closest('button');
      if (!chosen || chosen.dataset.kind === (filters.get('kind') || '')) return;
      if (chosen.dataset.kind) filters.set('kind',chosen.dataset.kind);
      else filters.delete('kind');
      changeFilter();
    });
    document.querySelectorAll('[data-days]').forEach(button => button.addEventListener('click',() => {
      if (!filters.has('from') && button.dataset.days === (filters.get('days') || '')) {
        toggleDates(false);
        return;
      }
      filters.delete('from');
      filters.delete('to');
      if (button.dataset.days) filters.set('days',button.dataset.days);
      else filters.delete('days');
      changeFilter();
    }));
    function toggleDates(open) {
      customDatesOpen = open;
      el('date-error').hidden = true;
      updateSelection();
      if (open) (el('from')._appDateInstance?.trigger || el('from')).focus();
    }
    el('custom').addEventListener('click',() => toggleDates(!customDatesOpen));
    document.addEventListener('pointerdown',event => {
      if (!customDatesOpen || event.target.closest('#ao-dates, #ao-custom, .app-date-panel, [data-days]')) return;
      toggleDates(false);
    });
    document.addEventListener('keydown',event => {
      if (event.key === 'Escape' && customDatesOpen) {
        toggleDates(false);
        el('custom').focus();
      }
    });
    el('filters').addEventListener('submit',event => {
      event.preventDefault();
      const start = el('from').value;
      const end = el('to').value;
      if (!validDates(start,end)) {
        el('date-error').hidden = false;
        return;
      }
      filters.delete('days');
      filters.set('from',start);
      filters.set('to',end);
      changeFilter();
    });
  }

  if (results) bindFilters();
  el('rows').addEventListener('keydown',event => {
    if (!['j','k','ArrowUp','ArrowDown'].includes(event.key) || event.altKey || event.ctrlKey || event.metaKey) return;
    const links = [...el('rows').querySelectorAll('.ao-course-link')], idx=links.indexOf(event.target);
    if (idx<0) return;
    event.preventDefault(); links[Math.max(0,Math.min(links.length-1,idx+(['j','ArrowDown'].includes(event.key)?1:-1)))].focus();
  });
  el('retry').addEventListener('click',() => refresh());
  presets.forEach(btn => btn.addEventListener('click', async () => {
    if (!user || btn.disabled) return;
    const creatingAs=user.uid;
    presets.forEach(other => {other.disabled=true;}); notice(uiText('overview.creating'));
    try {
      const title=btn.querySelector('strong').textContent;
      const payload=window.XpedElearningModel.createExpeditionPreset(btn.dataset.preset,title,'nl',{academy:true});
      payload.enabledLanguages=['nl','de'];
      const res=await api.authFetch('/api/elearning/expeditions',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
      if (!res.ok) throw new Error('create');
      const result=await res.json();
      if (auth.currentUser?.uid===creatingAs) location.assign(courseUrl(result.expedition.id) + '/bewerken');
    } catch (_) {
      if (auth.currentUser?.uid===creatingAs) notice(uiText('overview.createFailed'), 'error');
    } finally { presets.forEach(other => {other.disabled=false;}); }
  }));
  try {
    auth = xped.bootstrap.getAuth();
    api = xped.auth.createAuthClient(auth);
    covers = xped.courseCovers(api);
    xped.bootstrap.onAuthStateReady(auth, next => {
      covers.reset();
      if (results && user && next?.uid !== user.uid) {
        bookmarked = new URLSearchParams();
        history.replaceState(history.state,'',location.pathname);
        el('from').value = el('to').value = '';
        el('cohort').replaceChildren();
        el('date-error').hidden = true;
      }
      user = next;
      data = null;
      generation++;
      hideContent();
      sorting = defaultSort;
      ascending = false;
      metricFilter = '';
      if (results) {
        el('search').value = '';
        activityLimit = activityPage;
        el('activity-search').value = '';
        if (user) restore();
      } else {
        try { dismissedArchive = new Set(user && JSON.parse(localStorage.getItem('xped.archive.seen.' + user.uid)) || []); }
        catch (_) { dismissedArchive = new Set(); }
      }
      if (user) { refresh(); return; }
      notice('');
      el('loading').hidden = true;
      if (results) el('signin').hidden = false;
      else welcome(uiText('overview.welcome'),uiText('overview.welcomeHelp'),'signin');
    });
  } catch (_) {
    hideContent();
    el('loading').hidden = true;
    notice(uiText('overview.authUnavailable'),'warning');
  }
})();
