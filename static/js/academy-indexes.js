(function () {
  'use strict';

  const main = document.querySelector('[data-index-kind]');
  if (!main) return;
  const xped = window.Xped;
  const { t: uiText, locale, number, percent, duration, date, courseStatus } = xped.i18n;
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
  let revision = 0;
  // Results of courses people follow on their own, or of live presentations. A course for both is in both.
  const kinds = document.getElementById('ac-index-kinds');
  kinds?.addEventListener('click', event => {
    const chosen = event.target.closest('button');
    if (!chosen) return;
    kinds.querySelectorAll('button').forEach(button => button.setAttribute('aria-pressed', String(button === chosen)));
    host.querySelectorAll('tbody tr').forEach(row => { row.hidden = Boolean(chosen.dataset.kind) && ![chosen.dataset.kind, 'hybrid'].includes(row.dataset.kind); });
  });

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
    rows.forEach(({ cells, kind, href }) => {
      const row = body.insertRow();
      if (kind) row.dataset.kind = kind;
      cells.forEach((value, index) => {
        const cell = index ? row.insertCell() : node('th');
        if (!index) { cell.scope = 'row'; row.append(cell); }
        cell.dataset.label = headings[index];
        cell.append(value);
      });
      // The whole row opens the course, as in the overview.
      row.addEventListener('click', event => {
        if (!event.target.closest('a, button') && !window.getSelection()?.toString()) location.assign(href);
      });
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

  // Per course and language: how far the translation is, what still needs checking and the target date.
  function translationRows(courses) {
    const rows = [];
    for (const course of courses) {
      const primary = course.defaultLanguage || 'nl';
      // A language a translator link works on before it is switched on is listed too, and says so.
      const pending = course.pendingLanguages || [];
      const languages = [...new Set([...(course.enabledLanguages || ['nl']), ...pending])].filter(code => ['nl', 'de'].includes(code) && code !== primary);
      for (const language of languages) {
        const coverage = (course.languageCoverage || {})[language] || {};
        const total = Number(coverage.total) || 0;
        const ready = Math.max(0, (Number(coverage.translated) || 0) - (Number(coverage.needsReview) || 0));
        const review = Number(coverage.needsReview) || 0;
        const href = courseUrl(course.id) + '/bewerken?modus=vertalen&taal=' + language + '&van=vertalingen';
        const reviewCell = review ? node('span', uiText('count.needsReview', { count: review }), 'ac-review-flag') : node('span', '—');
        let due = node('span', '—');
        if (course.dueDate) {
          due = node('time', date(new Date(course.dueDate + 'T12:00:00'), { dateStyle: 'medium' }));
          due.dateTime = course.dueDate;
        }
        const open = node('a', uiText('indexes.translate'), 'btn small');
        open.href = href;
        open.setAttribute('aria-label', uiText('indexes.translate') + ' · ' + (course.title || '') + ' · ' + languageNames[language]);
        const languageCell = node('span', languageNames[language], 'ac-index-language');
        if (pending.includes(language)) languageCell.append(node('small', uiText('indexes.notVisibleYet'), 'ac-index-pending'));
        rows.push({ href, cells: [titleLink(course, href), languageCell,
          progress(ready, total, total ? uiText('indexes.readyOf', { ready: number(ready), total: number(total) }) : '—'), reviewCell, due, open] });
      }
    }
    return rows;
  }

  async function load(user) {
    const request = ++revision;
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
        : [uiText('indexes.course'), uiText('indexes.language'), uiText('indexes.progress'), uiText('indexes.toReview'), uiText('indexes.dueDate'), uiText('indexes.translate')];
      if (rows.length) host.replaceChildren(table(headings, rows));
      if (kinds) kinds.hidden = new Set(rows.map(row => row.kind)).size < 2;
      if (period) period.hidden = !rows.length;
      host.hidden = rows.length === 0;
      empty.hidden = rows.length > 0;
      status.hidden = true;
    } catch (_) {
      if (revision !== request) return;
      show(uiText('indexes.loadFailed'), 'error', { retry: true });
    }
  }
  retry.addEventListener('click', () => load(auth.currentUser));
  xped.bootstrap.onAuthStateReady(auth, load);
})();
