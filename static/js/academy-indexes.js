(function () {
  'use strict';

  const main = document.querySelector('[data-index-kind]');
  if (!main) return;
  const xped = window.Xped;
  const { t: uiText, locale, number, percent, duration, date, courseStatus, searchKey, localizeCalendars } = xped.i18n;
  const isResults = main.dataset.indexKind === 'results';
  const status = document.getElementById('ac-index-status');
  const host = document.getElementById('ac-index-table');
  const empty = document.getElementById('ac-index-empty');
  const notice = document.getElementById('ac-index-notice');
  const signIn = document.getElementById('ac-index-signin');
  const retry = document.getElementById('ac-index-retry');
  const period = document.getElementById('ac-index-period');
  const courseUrl = id => '/expedities/' + encodeURIComponent(id);
  const kindNames = { elearning: uiText('kind.elearning'), presentation: uiText('kind.presentation'), hybrid: uiText('kind.hybrid') };
  const languageNames = { nl: 'Nederlands', de: 'Deutsch' };

  function node(tag, text, className) {
    const element = document.createElement(tag);
    if (text != null) element.textContent = text;
    if (className) element.className = className;
    return element;
  }
  function show(message, tone, options = {}) {
    status.hidden = true;
    notice.dataset.tone = tone;
    notice.setAttribute('role', tone === 'error' ? 'alert' : 'status');
    document.getElementById('ac-index-notice-text').textContent = message;
    signIn.hidden = !options.signIn;
    retry.hidden = !options.retry;
    notice.hidden = false;
  }

  let auth;
  try { auth = xped.bootstrap.getAuth(); } catch (_) {
    show(uiText('indexes.authUnavailable'), 'warning');
    return;
  }
  const api = xped.auth.createAuthClient(auth);
  const covers = xped.courseCovers?.(api);
  let revision = 0;
  // Results of courses people follow on their own, or of live presentations. A course for both is in both.
  const kinds = document.getElementById('ac-index-kinds');
  kinds?.addEventListener('click', event => {
    const chosen = event.target.closest('button');
    if (!chosen) return;
    kinds.querySelectorAll('button').forEach(button => button.setAttribute('aria-pressed', String(button === chosen)));
    host.querySelectorAll('tbody tr').forEach(row => { row.hidden = Boolean(chosen.dataset.kind) && ![chosen.dataset.kind, 'hybrid'].includes(row.dataset.kind); });
  });

  // The whole row opens the translation, except for task links and date controls.
  function openOnClick(row, href) {
    row.addEventListener('click', event => {
      if (!event.target.closest('a, button, .ac-queue-date') && !window.getSelection()?.toString()) location.assign(href);
    });
  }

  function table(headings, rows) {
    const element = node('table', null, 'ac-index-table');
    const head = element.createTHead().insertRow();
    headings.forEach((heading, index) => {
      const th = node('th', index === headings.length - 1 ? null : heading);
      th.scope = 'col';
      if (index === headings.length - 1) th.append(node('span', heading, 'sr-only'));
      head.append(th);
    });
    const body = element.createTBody();
    rows.forEach(entry => {
      const { cells, kind, href } = entry;
      const row = body.insertRow();
      entry.element = row;
      if (kind) row.dataset.kind = kind;
      cells.forEach((value, index) => {
        const cell = index ? row.insertCell() : node('th');
        if (!index) { cell.scope = 'row'; row.append(cell); }
        cell.dataset.label = headings[index];
        cell.append(value);
      });
      openOnClick(row, href);
    });
    return element;
  }
  function titleLink(course, href) {
    const link = node('a', course.title || uiText('indexes.untitled'), 'ac-index-course');
    link.href = href;
    link.translate = false;
    return link;
  }
  function progress(value, max, label) {
    const wrap = node('span', null, 'ac-index-progress');
    const bar = node('progress');
    bar.max = Math.max(1, max);
    bar.value = value;
    bar.setAttribute('aria-hidden', 'true');
    wrap.append(bar, node('span', label));
    return wrap;
  }

  // Per course: status, participants, completion and time of the overview's period.
  function resultRows(courses) {
    return courses.filter(course => course.role !== 'translate').map(course => {
      const kind = ['presentation', 'hybrid'].includes(course.deliveryMode) ? course.deliveryMode : 'elearning';
      const href = courseUrl(course.id) + '/resultaten?van=resultaten';
      const badge = node('span', kindNames[kind], 'ac-kind-badge');
      badge.dataset.kind = kind;
      const [state, label] = courseStatus(course);
      const pill = node('span', label, 'ao-status-pill');
      pill.dataset.state = state;
      const metrics = course.metrics || {};
      const sessions = Number(metrics.sessions) || 0;
      const done = sessions && metrics.completion != null
        ? progress(Number(metrics.completed) || 0, metrics.ownPaceSessions, percent(metrics.completion)) : node('span', '—');
      const open = node('a', uiText('indexes.open'), 'btn small');
      open.href = href;
      open.setAttribute('aria-label', uiText('indexes.seeResults') + ' · ' + (course.title || ''));
      return { kind, href, cells: [titleLink(course, href), badge, pill, node('span', number(sessions)), done,
        node('span', metrics.medianSeconds != null ? duration(metrics.medianSeconds, 'compact') : '—'), open] };
    });
  }

  const queue = id => document.getElementById('ac-queue-' + id);
  const filters = queue('filters');
  const search = queue('search');
  const other = queue('other');
  const ownerHint = queue('owners');
  const list = queue('list');
  const toolbar = queue('toolbar');
  const none = queue('none');
  const storageKey = 'xped-translation-filters';
  let entries = [];
  let active = 'all';

  function courseName(course, href) {
    const cell = node('span', null, 'ac-queue-name');
    const text = node('span');
    const kind = ['presentation', 'hybrid'].includes(course.deliveryMode) ? course.deliveryMode : 'elearning';
    const badge = node('span', kindNames[kind], 'ac-kind-badge');
    badge.dataset.kind = kind;
    text.append(titleLink(course, href), badge);
    if (covers) cell.append(covers.create(course));
    cell.append(text);
    return cell;
  }

  function direction(language, pending) {
    const pair = node('span', null, 'ac-index-language');
    const codes = node('span', language === 'nl' ? 'DE → NL' : 'NL → DE');
    codes.setAttribute('aria-hidden', 'true');
    const description = language === 'nl' ? uiText('queue.deNl') : uiText('queue.nlDe');
    pair.append(codes, node('span', description, 'sr-only'));
    if (pending) pair.append(node('small', uiText('indexes.notVisibleYet'), 'ac-index-pending'));
    return pair;
  }

  function deadline(course, language) {
    if (course.role !== 'owner') {
      const time = course.dueDate ? node('time', date(new Date(course.dueDate + 'T12:00:00'), { dateStyle: 'medium' }))
        : node('span', uiText('queue.noDate'), 'ac-queue-quiet');
      time.setAttribute('aria-describedby', ownerHint.id);
      if (course.dueDate) time.dateTime = course.dueDate;
      return time;
    }

    const wrap = node('div', null, 'ac-queue-date');
    const input = node('input');
    input.type = 'date';
    input.setAttribute('aria-label', uiText('indexes.dueDate') + ' · ' + course.title);
    const now = new Date();
    input.min = [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-');
    input.value = course.dueDate || '';
    const error = node('span', uiText('queue.dateError'), 'ac-notice ac-notice-inline');
    error.setAttribute('role', 'alert');
    error.dataset.tone = 'error';
    error.hidden = true;
    wrap.append(input, error);

    // Keep the focus on the calendar trigger while the current choice is saved.
    wrap.addEventListener('click', event => {
      if (wrap.hasAttribute('aria-busy')) event.stopPropagation();
    }, true);
    input.addEventListener('change', async () => {
      const value = input.value || null;
      if (value === (course.dueDate || null) || wrap.hasAttribute('aria-busy')) return;
      error.hidden = true;
      const trigger = wrap.querySelector('.app-date-trigger');
      trigger?.setAttribute('aria-disabled', 'true');
      wrap.setAttribute('aria-busy', 'true');
      try {
        const response = await api.authFetch('/api/academy/courses/' + encodeURIComponent(course.id) + '/translation-date', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, keepalive: true,
          body: JSON.stringify({ language, date: value }),
        });
        if (!response.ok || (await response.json()).dueDate !== value) throw new Error('date');
        course.dueDate = value;
      } catch (_) {
        input.value = course.dueDate || '';
        error.hidden = false;
      } finally {
        trigger?.removeAttribute('aria-disabled');
        wrap.removeAttribute('aria-busy');
      }
    });
    return wrap;
  }

  function taskLink(count, filter, href, title) {
    if (!count) return node('span', number(0), 'ac-queue-quiet');
    const link = node('a', number(count), 'ac-queue-task');
    const label = filter === 'needs_review' ? uiText('count.needsReview', { count }) : uiText('queue.remaining', { count });
    link.setAttribute('aria-label', label + ' · ' + title);
    link.href = href + '&filter=' + filter;
    return link;
  }

  function translationRows(courses) {
    const rows = [];
    for (const course of courses) {
      const language = course.defaultLanguage === 'de' ? 'nl' : 'de';
      const pending = course.pendingLanguages?.includes(language);
      const href = courseUrl(course.id) + '/bewerken?modus=vertalen&taal=' + language + '&van=vertalingen';
      const open = node('a', uiText('indexes.translate'), 'btn small');
      open.href = href;
      open.setAttribute('aria-label', uiText('indexes.translate') + ' · ' + course.title + ' · ' + languageNames[language]);
      const name = courseName(course, href);
      const pair = direction(language, pending);
      const title = searchKey(course.title);
      if (!pending && !course.enabledLanguages?.includes(language)) {
        // Editors can also start work without publishing a language or creating a translator link.
        if (course.role === 'owner' || course.role === 'edit') {
          const element = node('li');
          element.append(name, pair, open);
          openOnClick(element, href);
          list.append(element);
          entries.push({ element, title, other: true });
        }
        continue;
      }

      // Coverage includes flagged translations, but excludes drawings and speaker notes.
      const coverage = course.languageCoverage?.[language] || {};
      const { total = 0, translated = 0, needsReview = 0 } = coverage;
      const ready = Math.max(0, translated - needsReview);
      const missing = Math.max(0, total - translated);
      const entry = {
        title, href, readOnly: course.role !== 'owner',
        ready: total > 0 && ready === total, untranslated: missing, needs_review: needsReview,
        cells: [
          name, pair, total ? progress(ready, total, uiText('indexes.readyOf', { ready: number(ready), count: total }))
            : node('span', uiText('queue.noText'), 'ac-queue-quiet'),
          taskLink(missing, 'untranslated', href, course.title), taskLink(needsReview, 'needs_review', href, course.title),
          deadline(course, language), open,
        ],
      };
      entries.push(entry);
      rows.push(entry);
    }
    return rows;
  }

  function applyFilters() {
    const term = searchKey(search.value);
    let primary = 0;
    let secondary = 0;
    let readOnly = false;
    for (const entry of entries) {
      entry.element.hidden = !entry.title.includes(term) || (active !== 'all' && !entry[active]);
      if (entry.element.hidden) continue;
      if (entry.readOnly) readOnly = true;
      if (entry.other) secondary += 1;
      else primary += 1;
    }
    for (const button of filters.querySelectorAll('button')) {
      button.setAttribute('aria-pressed', String(active === button.dataset.filter));
    }
    host.hidden = primary === 0;
    other.hidden = secondary === 0;
    none.hidden = primary + secondary > 0;
    ownerHint.hidden = !readOnly;
    const count = uiText('queue.count', { count: primary });
    status.textContent = secondary ? count + ' · ' + uiText('queue.additional', { count: secondary }) : count;
  }

  function restoreFilters(user) {
    active = 'all';
    search.value = '';
    try {
      const saved = JSON.parse(sessionStorage.getItem(storageKey));
      if (saved?.uid === user.uid && [...filters.querySelectorAll('button')].some(item => item.dataset.filter === saved.filter)) {
        if (!filters.hidden) active = saved.filter;
        search.value = typeof saved.query === 'string' ? saved.query.slice(0, search.maxLength) : '';
      } else sessionStorage.removeItem(storageKey);
    } catch (_) { /* Filters are optional if this tab cannot store them. */ }
    applyFilters();
  }

  function changeFilters() {
    applyFilters();
    try {
      if (active === 'all' && !search.value) sessionStorage.removeItem(storageKey);
      else sessionStorage.setItem(storageKey, JSON.stringify({ uid: auth.currentUser.uid, filter: active, query: search.value }));
    } catch (_) { /* They still work until the next navigation. */ }
  }

  if (!isResults) {
    filters.addEventListener('click', event => {
      const button = event.target.closest('button');
      if (!button) return;
      active = button.dataset.filter;
      changeFilters();
    });
    search.addEventListener('input', changeFilters);
    queue('clear').addEventListener('click', () => {
      active = 'all';
      search.value = '';
      changeFilters();
      search.focus();
    });
    window.addEventListener('pageshow', event => {
      if (event.persisted) load(auth.currentUser);
    });
  }

  async function load(user) {
    const request = ++revision;
    if (!isResults) {
      covers?.reset();
      entries = [];
      list.replaceChildren();
      toolbar.hidden = other.hidden = none.hidden = ownerHint.hidden = true;
      search.value = '';
      if (!user) {
        try { sessionStorage.removeItem(storageKey); } catch (_) { /* Optional. */ }
      }
    }
    host.replaceChildren();
    host.hidden = true;
    empty.hidden = true;
    notice.hidden = true;
    if (period) period.hidden = true;
    if (!user) {
      show(uiText('indexes.signInPrompt'), 'info', { signIn: true });
      return;
    }
    status.hidden = false;
    status.textContent = uiText('indexes.loading');
    try {
      const response = await api.authFetch(isResults ? '/api/academy/overview' : '/api/academy/translations');
      if (!response.ok) throw new Error('list');
      const data = await response.json();
      if (revision !== request || auth.currentUser?.uid !== user.uid) return;
      const available = (data.courses || []).filter(course => !course.deletionPending && !course.archived && course.id);
      available.sort((a, b) => String(a.title || '').localeCompare(String(b.title || ''), locale));
      const rows = isResults ? resultRows(available) : translationRows(available);
      const headings = isResults
        ? [uiText('indexes.course'), uiText('kind.label'), 'Status', uiText('indexes.participants'), uiText('indexes.completed'), uiText('indexes.medianTime'), uiText('indexes.seeResults')]
        : [uiText('indexes.course'), uiText('indexes.language'), uiText('indexes.progress'), uiText('queue.missing'), uiText('indexes.toReview'), uiText('indexes.dueDate'), uiText('indexes.translate')];
      if (rows.length) host.replaceChildren(table(headings, rows));
      if (kinds) kinds.hidden = new Set(rows.map(row => row.kind)).size < 2;
      if (period) period.hidden = !rows.length;
      host.hidden = rows.length === 0;
      empty.hidden = isResults ? rows.length > 0 : entries.length > 0;
      status.hidden = isResults || !entries.length;
      if (!isResults && entries.length) {
        filters.hidden = !rows.length;
        toolbar.hidden = false;
        localizeCalendars(host);
        restoreFilters(user);
      }
    } catch (_) {
      if (revision !== request) return;
      show(uiText('indexes.loadFailed'), 'error', { retry: true });
    }
  }
  retry.addEventListener('click', () => load(auth.currentUser));
  xped.bootstrap.onAuthStateReady(auth, load);
})();
