/* Search the current member's Academy destinations when the finder opens. */
(function () {
  'use strict';
  const dialog = document.getElementById('ac-search');
  if (!dialog) return;
  const query = document.getElementById('ac-jump');
  const list = document.getElementById('ac-finder-options');
  const extra = dialog.querySelector('[data-ac-matches]');
  const recentGroup = dialog.querySelector('[data-ac-recent]');
  const noResults = dialog.querySelector('[data-ac-no-results]');
  const loadError = dialog.querySelector('[data-ac-directory-error]');
  const errorText = loadError.querySelector('.ac-notice-text');
  const pages = Array.from(dialog.querySelectorAll('[data-ac-pages] > a'));
  const { t: uiText, language } = window.Xped.i18n;
  const normalize = value => String(value || '').trim().toLocaleLowerCase(language)
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const historyKey = 'xped.finder.history';
  const sidebar = window.Xped.sidebar;
  const team = document.querySelector('#ac-rail a[href="/team"]');
  let optionSerial = 0;
  let account, client, uid, workspaceAccess, salt = '', history = [], entries = [], pending, ready = false, failed = false;
  let directoryAccessKnown = false;
  let highlighted = '';  // The destination to mark again when a refresh rebuilds the options.
  let recoveryScroll = 0;

  // Observe after page handlers so cancelled navigations do not leave a hint.
  window.addEventListener('click', event => {
    const link = event.target.closest('#ac-rail a');
    if (!team || !link || link.origin !== location.origin || event.defaultPrevented || event.button ||
        event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const user = account?.currentUser;
    if (team.inert && uid === undefined) {
      // Before the first auth callback, only forward an existing, unexpired preview.
      if (!user || (user.emailVerified && sidebar.continuing(user.uid))) sidebar.prepare(link.pathname);
    } else if (user?.emailVerified && user.uid === uid && (!team.inert || sidebar.continuing(uid))) {
      sidebar.prepare(link.pathname, uid);
    }
  });

  function writeHistory() {
    try {
      if (uid && history.length) sessionStorage.setItem(historyKey, JSON.stringify({uid, salt, history}));
      else sessionStorage.removeItem(historyKey);
    } catch (_) { /* Recent destinations still work until the page closes. */ }
  }

  function readHistory() {
    try {
      const stored = JSON.parse(sessionStorage.getItem(historyKey));
      if (uid && stored?.uid === uid && typeof stored.salt === 'string' && Array.isArray(stored.history)) {
        salt = stored.salt;
        history = stored.history.filter(ref => typeof ref === 'string').slice(0, 4);
      } else {
        history = [];
        salt = '';
        sessionStorage.removeItem(historyKey);
      }
    } catch (_) { /* Keep the current member's in-memory history when storage is unavailable. */ }
    if (uid && !salt) salt = window.crypto.randomUUID();
  }

  function changeMember(nextUid) {
    const previousUid = uid;
    uid = nextUid;
    if (!sidebar.continuing(uid) || !account.currentUser?.emailVerified) sidebar.clearPreview();
    clearResults(!previousUid);
    workspaceAccess = null;
    directoryAccessKnown = false;
    history = [];
    salt = '';
    readHistory();
    if (previousUid || !uid) roleNav(false, false, []);
    applyAccountAccess();
  }

  function remember(ref) {
    if (!ref || !uid || uid !== account?.currentUser?.uid) return;
    history = [ref, ...history.filter(existing => existing !== ref)].slice(0, 4);
    writeHistory();
  }

  function setRoleLinks(allowed) {
    document.querySelectorAll('#ac-rail .ac-route, #ac-search [data-ac-pages] > a').forEach(link => {
      if (Object.hasOwn(allowed, link.pathname)) {
        link.toggleAttribute('data-ac-unavailable', !allowed[link.pathname]);
        if (link === team) {
          sidebar.clearPreview();
          link.inert = !allowed[link.pathname];
        }
        if (!link.closest('dialog')) link.hidden = !allowed[link.pathname];
      }
    });
  }

  function roleNav(canCreate, admin, roles) {
    setRoleLinks({ '/team':admin, '/resultaten':canCreate || roles.some(r => r === 'owner' || r === 'edit'), '/vertalingen':canCreate || roles.length > 0 });
  }

  function applyAccountAccess() {
    const access = window.Xped.accountAccess;
    // The full workspace or directory may already have answered while the account check was pending.
    if (workspaceAccess != null || directoryAccessKnown || !uid || access?.uid !== uid || account.currentUser?.uid !== uid) return;
    if (access.studioAdmin) roleNav(true, true, []); else setRoleLinks({'/team': false});
    if (dialog.open) render();
  }

  const destination = option => option.href || option.textContent;

  function rememberHighlight() {
    const option = document.getElementById(query.getAttribute('aria-activedescendant'));
    if (option) highlighted = destination(option);
  }

  function restoreHighlight(confirmed) {
    const option = highlighted && Array.from(dialog.querySelectorAll('[role="option"]'))
      .find(item => !item.closest('[hidden]') && destination(item) === highlighted);
    if (!option) {
      if (confirmed) highlighted = '';
      return;
    }
    option.setAttribute('aria-selected', 'true');
    query.setAttribute('aria-activedescendant', option.id);
  }

  function showLoadError(show) {
    if (loadError.hidden === !show) return;
    loadError.hidden = !show;
    errorText.textContent = show ? uiText('finder.directoryFailed') : '';
  }

  function clearResults(keepHighlight) {
    if (keepHighlight) rememberHighlight(); else highlighted = '';
    recoveryScroll = 0;
    entries = [];
    ready = false;
    failed = false;
    showLoadError(false);
    pending?.abort();
    pending = null;
    query.removeAttribute('aria-activedescendant');
    extra.replaceChildren();
    recentGroup.replaceChildren();
    recentGroup.hidden = true;
  }

  // Course/outline IDs are opaque. A member email can only be identified from
  // a fresh authorized roster. Persist a tab-salted digest for those links.
  async function personRef(email, memberSalt) {
    if (!window.crypto.subtle) return null;
    const data = new TextEncoder().encode(memberSalt + '\0' + email.toLowerCase());
    const digest = await window.crypto.subtle.digest('SHA-256', data);
    return 'person:' + Array.from(new Uint8Array(digest).slice(0, 16), value => value.toString(16).padStart(2, '0')).join('');
  }

  function chooseTheme(theme) {
    // Use the preference controls when available. The course editor has no Studio header.
    const control = document.querySelector('[data-academy-theme="' + theme + '"]');
    if (control) control.click();
    else window.Xped.i18n.setTheme(theme);
  }

  async function destinations(payload, memberSalt) {
    const actions = uiText('finder.actions');
    const result = [];
    const add = (group, title, href, ref, context = '', words = [], action = null) => {
      result.push({group, title, href, ref, context, action, words:[title, ...words].map(normalize)});
    };
    if (payload.canCreate) add(actions, uiText('finder.create'), '/expedities?actie=nieuw', 'new');
    [
      [uiText('finder.german'), () => document.querySelector('[data-academy-language="de"]')?.click()],
      [uiText('finder.dutch'), () => document.querySelector('[data-academy-language="nl"]')?.click()],
      [uiText('finder.dark'), () => chooseTheme('dark')],
      [uiText('finder.light'), () => chooseTheme('light')],
    ].forEach(([title, action]) => add(actions, title, null, null, '', [], action));

    const kinds = {course:uiText('finder.courses'), station:uiText('finder.stations'), step:uiText('finder.steps')};
    for (const item of payload.items) {
      if (!Object.hasOwn(kinds, item.type)) continue;
      const base = '/expedities/' + encodeURIComponent(item.course);
      const title = item.title || item.labels?.[language] || item.labels?.nl || item.labels?.de || '';
      if (item.type === 'course' && item.role !== 'translate') {
        add(actions, uiText('finder.courseResults', { title }), base + '/resultaten', 'results:' + item.course);
      }
      const params = new URLSearchParams();
      if (item.role === 'translate') params.set('modus', 'vertalen');
      if (item.station) params.set('module', item.station);
      if (item.step) params.set('step', item.step);
      const path = item.type === 'course' ? base : base + '/bewerken?' + params;
      const id = item.type === 'course' ? item.course : item.course + ':' + (item.type === 'station' ? item.station : item.step);
      add(kinds[item.type], title, path, item.type + ':' + id, item.parent, Object.values(item.labels || {}));
    }
    if (payload.studioAdmin) {
      const people = await Promise.all((payload.people || []).map(async email => [email, await personRef(email, memberSalt)]));
      for (const [email, ref] of people) add(uiText('finder.people'), email, '/team?persoon=' + encodeURIComponent(email), ref);
    }
    return result;
  }

  function addItem(group, entry) {
    const button = document.createElement(entry.href ? 'a' : 'button');
    if (entry.href) button.href = entry.href; else button.type = 'button';
    button.className = 'ac-finder-item';
    button.id = 'ac-finder-choice-' + (++optionSerial);
    button.setAttribute('role', 'option');
    button.setAttribute('aria-selected', 'false');
    button.tabIndex = -1;
    const title = document.createElement('span');
    title.textContent = entry.title;
    button.append(title);
    if (entry.context) {
      const detail = document.createElement('small');
      detail.textContent = entry.context;
      button.append(detail);
    }
    button.addEventListener('click', () => {
      remember(entry.ref);
      if (entry.action) { dialog.close(); entry.action(); }
    });
    group.append(button);
  }

  function group(label) {
    const block = document.createElement('div');
    block.className = 'ac-finder-group';
    block.setAttribute('role', 'group');
    block.setAttribute('aria-label', label);
    const caption = document.createElement('p');
    caption.textContent = label;
    block.append(caption);
    return block;
  }

  function pageEntry(link) {
    return {title:link.querySelector('span').textContent, href:link.pathname, ref:'page:' + link.pathname};
  }
  pages.forEach(link => link.addEventListener('click', () => {
    if (!link.hasAttribute('data-ac-unavailable')) remember(pageEntry(link).ref);
  }));

  function authorizedRecents() {
    const authorized = new Map(entries.filter(entry => entry.ref).map(entry => [entry.ref, entry]));
    pages.filter(page => !page.hasAttribute('data-ac-unavailable')).forEach(page => {
      const entry = pageEntry(page);
      authorized.set(entry.ref, entry);
    });
    return history.map(ref => authorized.get(ref)).filter(Boolean);
  }

  function render(confirmed = false) {
    const scrollTop = confirmed && recoveryScroll ? recoveryScroll : list.scrollTop;
    if (confirmed) recoveryScroll = 0;
    rememberHighlight();
    query.removeAttribute('aria-activedescendant');
    pages.forEach(page => page.setAttribute('aria-selected', 'false'));
    extra.replaceChildren();
    recentGroup.replaceChildren();
    const term = normalize(query.value);
    const recent = !term && ready ? authorizedRecents() : [];
    recentGroup.hidden = !recent.length;
    if (recent.length) {
      const block = group(uiText('finder.recent'));
      recent.forEach(entry => addItem(block, entry));
      recentGroup.append(block);
    }
    const recentRefs = new Set(recent.map(entry => entry.ref));
    pages.forEach(page => {
      page.hidden = page.hasAttribute('data-ac-unavailable') || !normalize(page.textContent).includes(term) || recentRefs.has(pageEntry(page).ref);
    });
    if (term.length >= 2) {
      const groups = new Map();
      for (const entry of entries.filter(item => item.words.some(word => word.includes(term))).slice(0, 24)) {
        if (!groups.has(entry.group)) {
          const block = group(entry.group);
          groups.set(entry.group, block);
          extra.append(block);
        }
        addItem(groups.get(entry.group), entry);
      }
    }
    showLoadError(failed);
    noResults.hidden = failed || pages.some(page => !page.hidden) || !!extra.childElementCount || !!recent.length || !!pending;
    restoreHighlight(confirmed);
    list.scrollTop = scrollTop;
  }

  async function load() {
    if (!dialog.open) return;
    const currentUid = account?.currentUser?.uid || null;
    if (uid !== currentUid) changeMember(currentUid);
    if (!uid) { render(); return; }
    if (pending) return;
    const request = new AbortController();
    pending = request;
    const member = uid;
    failed = false;
    // Keep this member's visible list and reading position during a routine refresh.
    // A changed identity or workspace scope clears it before starting a new request.
    if (ready) noResults.hidden = true; else render();
    try {
      client ||= window.Xped.auth.createAuthClient(account);
      const response = await client.authFetch('/api/academy/navigation', {signal:request.signal});
      if (pending !== request || account.currentUser?.uid !== member) return;
      if (!response.ok) {
        if (response.status === 401 || response.status === 403) {
          directoryAccessKnown = true;
          roleNav(false, false, []); history = []; writeHistory();
          ready = false; recoveryScroll = 0;
          highlighted = ''; query.removeAttribute('aria-activedescendant');
        }
        throw new Error('Directory unavailable');
      }
      const payload = await response.json();
      const found = await destinations(payload, salt);
      if (pending !== request || account.currentUser?.uid !== member) return;
      directoryAccessKnown = true;
      roleNav(payload.canCreate, payload.studioAdmin, payload.items.filter(item => item.type === 'course').map(item => item.role));
      entries = found;
      ready = true;
      history = authorizedRecents().map(entry => entry.ref);
      writeHistory();
    } catch (_) {
      if (pending === request) {
        if (ready) recoveryScroll = list.scrollTop;
        entries = []; ready = false; failed = true;
      }
    } finally {
      if (pending === request) {
        pending = null;
        if (account.currentUser?.uid !== member) load(); else render(ready);
      }
    }
  }

  try {
    account = window.Xped.bootstrap.getAuth();
    account.onAuthStateChanged(user => {
      if (uid === (user?.uid || null)) return;
      changeMember(user?.uid || null);
      if (dialog.open) load();
    });
  } catch (_) { sidebar.clearPreview(); }

  new MutationObserver(() => {
    if (dialog.open) load(); else clearResults();
  }).observe(dialog, {attributes:true, attributeFilter:['open']});
  window.addEventListener('academy:account-access', applyAccountAccess);
  window.addEventListener('academy:workspace-access', event => {
    const {canCreate, studioAdmin, courses} = event.detail;
    const scope = JSON.stringify([canCreate, studioAdmin, courses.map(course => [course.id, course.role]).sort()]);
    const changed = workspaceAccess == null ? ready : workspaceAccess !== scope;
    workspaceAccess = scope;
    roleNav(canCreate, studioAdmin, courses.map(course => course.role));
    if (dialog.open) {
      if (changed) clearResults(true);
      if (pending) render(); else load();
    }
  });
  loadError.querySelector('button').addEventListener('click', () => { query.focus(); void load(); });
  const forgetScroll = () => { recoveryScroll = 0; };
  list.addEventListener('pointerdown', forgetScroll);
  list.addEventListener('wheel', forgetScroll, {passive:true});
  query.addEventListener('keydown', event => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') forgetScroll();
  });
  query.addEventListener('input', () => {
    highlighted = '';
    forgetScroll();
    query.removeAttribute('aria-activedescendant');
    render();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && dialog.open) load();
  });
  window.addEventListener('pagehide', () => clearResults());
  window.addEventListener('pageshow', event => {
    if (!event.persisted) return;
    if (uid) readHistory();
    if (dialog.open) load();
  });
})();
