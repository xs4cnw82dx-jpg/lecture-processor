(function () {
  'use strict';

  if (!document.querySelector('.ac-queue')) return;
  const xped = window.Xped;
  const { t: uiText, locale, number, date, searchKey, localizeCalendars } = xped.i18n;
  const status = document.getElementById('ac-index-status');
  const host = document.getElementById('ac-index-table');
  const empty = document.getElementById('ac-index-empty');
  const notice = document.getElementById('ac-index-notice');
  const signIn = document.getElementById('ac-index-signin');
  const retry = document.getElementById('ac-index-retry');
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
  const covers = xped.courseCovers(api);
  let revision = 0;

  // The course opens all fields. Its action jumps straight to the remaining texts.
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
      const { cells, href } = entry;
      const row = body.insertRow();
      entry.element = row;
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
  function progress(value, max, label) {
    const wrap = node('span', null, 'ac-index-progress');
    const bar = node('progress');
    bar.max = Math.max(1, max);
    bar.value = value;
    bar.setAttribute('aria-hidden', 'true');
    wrap.append(bar, node('span', label));
    return wrap;
  }

  const queue = id => document.getElementById('ac-queue-' + id);
  const filters = queue('filters');
  const search = document.getElementById('ao-search');
  const other = queue('other');
  const ownerHint = queue('owners');
  const list = queue('list');
  const toolbar = queue('toolbar');
  const none = queue('none');
  const storageKey = 'xped-translation-filters';
  let entries = [];
  let active = 'all';

  function courseName(course, href) {
    const cell = node('span', null, 'ao-identity');
    const title = node('a', course.title || uiText('indexes.untitled'), 'ao-course-link');
    title.href = href;
    title.translate = false;
    title.prepend(covers.create(course));
    const kind = ['presentation', 'hybrid'].includes(course.deliveryMode) ? course.deliveryMode : 'elearning';
    const badge = node('span', kindNames[kind], 'ac-kind-badge');
    badge.dataset.kind = kind;
    cell.append(title, badge);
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

  function deadline(course, language, onUnscheduled) {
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
        return;
      } finally {
        trigger?.removeAttribute('aria-disabled');
        wrap.removeAttribute('aria-busy');
      }
      if (!value && course.deadlineOnly && wrap.isConnected) onUnscheduled();
    });
    return wrap;
  }

  function optionalCourse(title, name, language, open) {
    const element = node('li');
    element.append(name, direction(language, false), open);
    openOnClick(element, open.href);
    return {element, title, other: true};
  }

  function unschedule(entry, replacement) {
    // Keep the other calendars, in-flight saves and the original course order intact.
    const focused = entry.element.contains(document.activeElement);
    const index = entries.indexOf(entry);
    entry.element.remove();
    entries[index] = replacement;
    const next = entries.slice(index + 1).find(item => item.other);
    list.insertBefore(replacement.element, next?.element || null);
    if (entries.every(item => item.other)) {
      filters.hidden = true;
      active = 'all';
    }
    changeFilters();
    if (focused) {
      const target = replacement.element.hidden ? filters.querySelector('[aria-pressed="true"]') : replacement.element.querySelector('a');
      target.focus();
    }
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
      const title = searchKey(course.title);
      if (!pending && !course.enabledLanguages?.includes(language)) {
        // Editors can also start work without publishing a language or creating a translator link.
        if (course.role === 'owner' || course.role === 'edit') {
          const item = optionalCourse(title, name, language, open);
          list.append(item.element);
          entries.push(item);
        }
        continue;
      }

      // An older translation is preserved as a suggestion until the current text is translated.
      const { total = 0, translated = 0, needsReview = 0, drawingTotal = 0 } = course.languageCoverage?.[language] || {};
      const ready = Math.max(0, translated - needsReview);
      const missing = Math.max(0, total - ready);
      const unscheduledAction = course.deadlineOnly ? open.cloneNode(true) : null;
      if (missing) {
        open.href = href + '&filter=untranslated';
        const remaining = drawingTotal ? uiText('queue.remainingItems', { count: missing }) : uiText('queue.remaining', { count: missing });
        open.setAttribute('aria-label', [uiText('indexes.translate'), course.title, remaining].join(' · '));
      } else {
        open.textContent = uiText('indexes.open');
        open.setAttribute('aria-label', open.textContent + ' · ' + course.title + ' · ' + languageNames[language]);
      }
      const progressLabel = drawingTotal ? uiText('count.translatedItems', { ready: number(ready), count: total })
        : uiText('count.translated', { ready: number(ready), count: total });
      const entry = {
        title, href, readOnly: course.role !== 'owner',
        ready: total > 0 && !missing, untranslated: missing,
        cells: [
          name, direction(language, pending), total ? progress(ready, total, progressLabel)
            : node('span', uiText('queue.noText'), 'ac-queue-quiet'),
          deadline(course, language, () => unschedule(entry, optionalCourse(title, name, language, unscheduledAction))), open,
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

  async function load(user) {
    const request = ++revision;
    covers.reset();
    entries = [];
    list.replaceChildren();
    toolbar.hidden = other.hidden = none.hidden = ownerHint.hidden = true;
    search.value = '';
    host.replaceChildren();
    host.hidden = true;
    empty.hidden = true;
    notice.hidden = true;
    if (!user) {
      try { sessionStorage.removeItem(storageKey); } catch (_) { /* Optional. */ }
      show(uiText('indexes.signInPrompt'), 'info', { signIn: true });
      return;
    }
    status.hidden = false;
    status.textContent = uiText('indexes.loading');
    try {
      const response = await api.authFetch('/api/academy/translations');
      if (!response.ok) throw new Error('list');
      const data = await response.json();
      if (revision !== request || auth.currentUser?.uid !== user.uid) return;
      const available = (data.courses || []).filter(course => !course.deletionPending && !course.archived && course.id);
      available.sort((a, b) => String(a.title || '').localeCompare(String(b.title || ''), locale));
      const rows = translationRows(available);
      const headings = [uiText('indexes.course'), uiText('indexes.language'), uiText('indexes.progress'),
        uiText('indexes.dueDate'), uiText('indexes.translate')];
      if (rows.length) host.replaceChildren(table(headings, rows));
      empty.hidden = entries.length > 0;
      status.hidden = !entries.length;
      if (entries.length) {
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
