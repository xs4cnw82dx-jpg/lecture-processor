(function () {
  'use strict';
  const { language, t: uiText, courseStatus: state } = window.Xped.i18n;
  const headings = [
    ['title', uiText('library.course')], ['state', 'Status'],
    ['role', uiText('library.role')], ['stepCount', uiText('library.structure')],
    ['languages', uiText('library.languages')], ['updatedAt', uiText('library.updated')],
    ['actions', uiText('library.actions')],
  ];
  const help = document.getElementById('ac-library-help');
  const helpTrigger = document.getElementById('ac-library-keys');
  const grid = document.getElementById('el-dash-grid');
  const collator = new Intl.Collator(language, { numeric: true, sensitivity: 'base' });
  let sortKey = 'updatedAt', direction = -1;
  let renderLibrary;
  const narrow = window.matchMedia('(max-width: 1200px)');
  narrow.addEventListener('change', () => {
    grid.querySelectorAll('th button').forEach(button => { button.tabIndex = narrow.matches ? -1 : 0; });
  });
  const compactOrder = document.getElementById('ac-library-order');
  const compactSort = document.getElementById('ac-library-sort');
  const compactDirection = document.getElementById('ac-library-direction');
  for (const [key, label] of headings) {
    if (key !== 'actions') compactSort.add(new Option(label, key, false, key === sortKey));
  }
  compactSort.addEventListener('change', () => {
    sortKey = compactSort.value;
    direction = sortKey === 'updatedAt' ? -1 : 1;
    renderLibrary?.();
  });
  compactDirection.addEventListener('click', () => { direction *= -1; renderLibrary?.(); });


  // Which kind of course, and whether archived ones are shown. Remembered for this visit only.
  const filters = document.getElementById('ac-library-filters');
  const kindFilter = document.getElementById('ac-library-kind');
  const archivedFilter = document.getElementById('ac-library-archived');
  // The account menu links to the archive and the trash, so the choice stands in the address.
  const views = { archief: '1', prullenbak: 'trash' };
  archivedFilter.value = views[new URLSearchParams(location.search).get('toon')] || '';
  function showView() {
    const url = new URL(location.href);
    const name = Object.keys(views).find(key => views[key] === archivedFilter.value);
    if (name) url.searchParams.set('toon', name);
    else url.searchParams.delete('toon');
    history.replaceState(history.state, '', url);
    drawTrash();
  }
  archivedFilter.addEventListener('change', showView);
  [kindFilter, archivedFilter].forEach(select => select.addEventListener('change', () => renderLibrary?.()));
  const kindOf = course => ['presentation', 'hybrid'].includes(course.deliveryMode) ? course.deliveryMode : 'elearning';
  const kindNames = { elearning: uiText('kind.elearning'), presentation: uiText('kind.presentation'), hybrid: uiText('kind.hybrid') };
  function filtered(courses) {
    filters.hidden = !courses.length && !archivedFilter.value;
    if (archivedFilter.value === 'trash') return [];
    return courses.filter(course => Boolean(course.archived) === Boolean(archivedFilter.value)
      && (!kindFilter.value || kindOf(course) === kindFilter.value || kindOf(course) === 'hybrid'));
  }
  function emptyText() { return archivedFilter.value === 'trash' ? '' : archivedFilter.value ? uiText('library.noneArchived') : uiText('library.noneOfKind'); }
  // A view without courses is an empty state with the way back, not a grey line.
  function emptyState() {
    if (archivedFilter.value === 'trash') return null;
    const box = node('div', undefined, 'ac-empty');
    box.append(node('p', emptyText(), 'ac-empty-title'),
      node('p', archivedFilter.value ? uiText('library.noneArchivedHelp') : uiText('library.noneOfKindHelp'), 'ac-empty-text'));
    const row = node('div', undefined, 'ac-empty-actions');
    const reset = node('button', uiText('library.clearFilters'), 'btn small');
    reset.type = 'button';
    reset.addEventListener('click', () => {
      kindFilter.value = '';
      archivedFilter.value = '';
      [kindFilter, archivedFilter].forEach(select => window.Xped.ux.refreshEnhancedSelect(select));
      showView();
      renderLibrary?.();
      (kindFilter._appSelectInstance?.button || kindFilter).focus();
    });
    row.append(reset);
    box.append(row);
    return box;
  }
  // A search without results is the same empty state as the other views, with the way back.
  function noMatchState(query, clear) {
    const box = node('div', undefined, 'ac-empty');
    const text = node('p', uiText('library.noMatchHelp', { query }), 'ac-empty-text');
    text.translate = false;
    box.append(node('p', uiText('0 matching expeditions'), 'ac-empty-title'), text);
    const row = node('div', undefined, 'ac-empty-actions');
    const reset = node('button', uiText('Clear search'), 'btn small');
    reset.type = 'button';
    reset.addEventListener('click', clear);
    row.append(reset);
    box.append(row);
    return box;
  }
  // A row menu opens upwards when there is no room below; on a phone it is a sheet at the bottom.
  function placeMenu(menu) {
    const sheet = window.matchMedia('(max-width: 600px)');
    menu.trigger.addEventListener('click', () => {
      const list = menu.el.querySelector('.el-dd-menu');
      list.classList.toggle('is-sheet', sheet.matches);
      if (sheet.matches) { list.classList.remove('is-up'); return; }
      const below = window.innerHeight - menu.trigger.getBoundingClientRect().bottom;
      list.classList.toggle('is-up', below < Math.min(list.scrollHeight + 16, 360) && menu.trigger.getBoundingClientRect().top > below);
    }, true);
  }
  const otherView = () => Boolean(archivedFilter.value);
  function kindBadge(course) {
    const badge = node('span', kindNames[kindOf(course)], 'ac-kind-badge');
    badge.dataset.kind = kindOf(course);
    return badge;
  }
  const kindDialog = document.getElementById('ac-kind-dialog');
  const kindError = document.getElementById('ac-kind-error');
  let saveKind;
  function askKind(course, send, reload) {
    document.getElementById('ac-kind-name').textContent = course.title;
    kindDialog.querySelector('input[value="' + kindOf(course) + '"]').checked = true;
    kindError.hidden = true;
    saveKind = async kind => {
      if (kind !== kindOf(course)) await send(kind);
      kindDialog.close();
      window.Xped.ux.toast(uiText('library.kindSaved'), { type: 'success' });
      await reload();
    };
    kindDialog.showModal();
  }
  document.getElementById('ac-kind-cancel').addEventListener('click', () => kindDialog.close());
  document.getElementById('ac-kind-form').addEventListener('submit', async event => {
    event.preventDefault();
    const button = event.target.querySelector('[type=submit]');
    button.disabled = true;
    try { await saveKind(event.target.elements.deliveryMode.value); }
    catch (error) { kindError.textContent = error.message; kindError.hidden = false; }
    finally { button.disabled = false; }
  });

  /* The extra menu actions of a course: its kind, and archiving for the owner. */
  function menuActions(course, api, reload) {
    const post = (path, body) => api('/api/academy/courses/' + encodeURIComponent(course.id) + path, { method: 'POST', body: JSON.stringify(body) });
    const run = (task, done) => async () => {
      try { await task(); window.Xped.ux.toast(done, { type: 'success' }); await reload(); }
      catch (error) { if (error.code !== 'auth/session-changed') window.Xped.ux.toast(error.message, { type: 'error' }); }
    };
    const items = [{ label: uiText('kind.change') + '…', icon: 'sliders', onClick: () => askKind(course, kind => post('/kind', { deliveryMode: kind }), reload) }];
    if (course.role === 'owner') {
      items.push({ label: course.archived ? uiText('library.unarchive') : uiText('library.archive'), icon: 'archive',
        onClick: run(() => post('/archive', { archived: !course.archived }), course.archived ? uiText('library.unarchivedToast') : uiText('library.archivedToast')) });
    }
    return items;
  }

  // A request that never reached the server says so in the page's language, not in the browser's English.
  function requestError(error) {
    if (!(error instanceof TypeError) && error?.code !== 'auth/network-request-failed') return error;
    const offline = new Error(uiText('shared.offline'));
    offline.offline = true;
    return offline;
  }

  function node(name, text, className) {
    const element = document.createElement(name);
    if (text !== undefined) element.textContent = text;
    if (className) element.className = className;
    return element;
  }

  function role(course) {
    if (course.role === 'owner') return uiText('library.owner');
    if (course.role === 'translate') return uiText('library.translator');
    return uiText('library.coauthor');
  }

  function sortedValue(course) {
    if (sortKey === 'state') return state(course)[1];
    if (sortKey === 'role') return role(course);
    if (sortKey === 'languages') return (course.enabledLanguages || ['nl']).filter(code => code === 'nl' || code === 'de').join(' ');
    return course[sortKey] ?? '';
  }

  function sorted(courses) {
    return courses.slice().sort((a,b) => {
      const first = sortedValue(a), second = sortedValue(b);
      return direction * (typeof first === 'number' && typeof second === 'number' ? first - second : collator.compare(first,second));
    });
  }

  function table(render) {
    renderLibrary = render;
    if (compactSort.value !== sortKey) {
      compactSort.value = sortKey;
      window.Xped.ux.refreshEnhancedSelect(compactSort);
    }
    compactDirection.textContent = direction === 1 ? '↑' : '↓';
    compactDirection.setAttribute('aria-label', direction === 1
      ? uiText('library.sortDesc') : uiText('library.sortAsc'));
    const table = node('table', undefined, 'ac-library-table');
    table.setAttribute('aria-label', uiText('library.courses'));
    const labels = table.createTHead().insertRow();
    for (const [key, label] of headings) {
      const th = node('th');
      th.scope = 'col'; th.dataset.column = key;
      if (key === 'actions') th.append(node('span', label, 'sr-only'));
      else {
        const button = node('button',label);
        button.type = 'button';
        button.tabIndex = narrow.matches ? -1 : 0;
        if (sortKey === key) {
          th.setAttribute('aria-sort',direction === 1 ? 'ascending' : 'descending');
          const caret = node('span', direction === 1 ? ' ↑' : ' ↓');
          caret.setAttribute('aria-hidden','true'); button.append(caret);
        }
        button.addEventListener('click', () => {
          direction = sortKey === key ? -direction : key === 'updatedAt' ? -1 : 1;
          sortKey = key;
          render(); grid.querySelector('th[aria-sort] button')?.focus();
        });
        th.append(button);
      }
      labels.append(th);
    }
    grid.append(table);
    return table.createTBody();
  }

  function fallbackCover(course) {
    const originals = ['library','detour','choices','finish','steps','rest'];
    const seed = Array.from(course.id).reduce((n,c) => (n * 31 + c.codePointAt(0)) >>> 0, 0);
    const img = new Image();
    img.alt = ''; img.loading = 'lazy'; img.className = 'is-xped-art';
    img.src = '/static/images/xped/academy-' + originals[seed % originals.length] + '.webp';
    return img;
  }

  function closeStatusMenus(except) {
    grid.querySelectorAll('.ac-status-menu:not([hidden], [inert])').forEach(menu => {
      if (menu === except) return;
      window.XpedAcademyControls.setPopover(menu, false);
      menu.previousElementSibling?.setAttribute('aria-expanded', 'false');
    });
  }
  document.addEventListener('click', event => {
    if (!event.target.closest('.ac-status-wrap')) closeStatusMenus();
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    const open = grid.querySelector('.ac-status-menu:not([hidden], [inert])');
    const returnFocus = open?.contains(document.activeElement);
    closeStatusMenus();
    if (returnFocus) open.previousElementSibling?.focus();
  });

  function buildStatusControl(course, options) {
    const [kind, text] = state(course);
    const canToggle = course.role === 'owner' && kind !== 'removing' && typeof options?.onStatusChange === 'function';
    if (!canToggle) {
      const status = node('span', text, 'ac-course-state');
      status.dataset.state = kind;
      return status;
    }
    const wrap = node('div', undefined, 'ac-status-wrap');
    const trigger = node('button', text, 'ac-course-state is-interactive');
    trigger.type = 'button';
    trigger.dataset.state = kind;
    trigger.setAttribute('aria-haspopup', 'menu');
    trigger.setAttribute('aria-expanded', 'false');
    trigger.setAttribute('aria-label', text + ' · ' + uiText('library.changeStatus'));
    const menu = node('div', undefined, 'ac-status-menu');
    menu.setAttribute('role', 'menu');
    menu.hidden = true;
    // The same status words as the table; a presentation is not offered as self-study.
    const choices = [
      { key: 'draft', label: uiText('status.draft'), desc: uiText('library.statusDraftHelp'), enabled: false, collectResponses: false },
      { key: 'live', label: uiText('status.live'), desc: kindOf(course) === 'presentation' ? uiText('library.statusLivePresentationHelp') : uiText('library.statusLiveHelp'), enabled: true, collectResponses: false },
      { key: 'collecting', label: uiText('library.statusCollecting'), desc: uiText('library.statusCollectingHelp'), enabled: true, collectResponses: true },
    ];
    choices.forEach(choice => {
      const btn = node('button', undefined, 'ac-status-option');
      btn.type = 'button';
      btn.tabIndex = -1;
      btn.setAttribute('role', 'menuitemradio');
      const current = (choice.key === 'draft' && (kind === 'draft' || kind === 'paused')) || choice.key === kind;
      btn.setAttribute('aria-checked', String(current));
      btn.append(node('span', choice.label), node('small', choice.desc));
      btn.addEventListener('click', async () => {
        closeStatusMenus();
        trigger.focus();
        trigger.disabled = true;
        try {
          await options.onStatusChange(course, choice);
        } finally {
          trigger.disabled = false;
          // The list is usually drawn again with the new status. Keep focus on this course's status.
          const current = trigger.isConnected ? trigger : grid.querySelector('[data-expedition-row="' + CSS.escape(course.id) + '"] .ac-course-state.is-interactive');
          if (current && (!document.activeElement || document.activeElement === document.body || document.activeElement === trigger)) current.focus();
        }
      });
      menu.append(btn);
    });
    const items = () => [...menu.querySelectorAll('[role="menuitemradio"]')];
    function openMenu(focusLast) {
      closeStatusMenus(menu);
      window.XpedAcademyControls.setPopover(menu, true);
      // Near the bottom of the screen the menu opens upwards, as the row menu does.
      const box = trigger.getBoundingClientRect();
      const below = window.innerHeight - box.bottom;
      menu.classList.toggle('is-up', below < menu.offsetHeight + 16 && box.top > below);
      trigger.setAttribute('aria-expanded', 'true');
      const list = items();
      list[focusLast ? list.length - 1 : 0]?.focus();
    }
    trigger.addEventListener('click', event => {
      event.stopPropagation();
      if (menu.hidden || menu.inert) openMenu(false);
      else closeStatusMenus();
    });
    trigger.addEventListener('keydown', event => {
      if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
      event.preventDefault();
      openMenu(event.key === 'ArrowUp');
    });
    menu.addEventListener('keydown', event => {
      const list = items();
      const index = list.indexOf(document.activeElement);
      let next;
      if (event.key === 'ArrowDown') next = list[(index + 1) % list.length];
      else if (event.key === 'ArrowUp') next = list[(index - 1 + list.length) % list.length];
      else if (event.key === 'Home') next = list[0];
      else if (event.key === 'End') next = list[list.length - 1];
      else if (event.key === 'Tab') { closeStatusMenus(); return; }
      if (!next) return;
      event.preventDefault();
      next.focus();
    });
    wrap.append(trigger, menu);
    return wrap;
  }

  function finishRow(row, course, main, languages, detail, time, actions, options) {
    const courseLink = main.querySelector('h2 a');
    if (courseLink) row.addEventListener('click', event => {
      if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey ||
        event.target.closest('a, button, input, time, [role="menu"]') || window.getSelection()?.toString()) return;
      courseLink.click();
    });
    const status = buildStatusControl(course, options);
    const structure = node('span', uiText('count.stations', { count: course.moduleCount ?? 0 }));
    structure.append(node('small',uiText('count.steps', { count: course.stepCount ?? 0 })));
    const coverage = node('div'); coverage.append(languages,detail);
    const values = [main,status,node('span',role(course)),structure,coverage,time || node('span','—'),actions];
    values.forEach((value,i) => {
      const cell = row.insertCell();
      cell.dataset.column = headings[i][0];
      cell.dataset.label = headings[i][1];
      cell.append(value);
    });
  }

  if (helpTrigger) helpTrigger.addEventListener('click', () => help?.showModal());
  grid.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey ||
      event.target.closest('input,textarea,select,[contenteditable="true"],[role="menu"],thead')) return;
    const active = event.target.closest('[data-expedition-row]');
    if (!active) return;
    const key = event.key;
    if (key === '?') { event.preventDefault(); help.showModal(); return; }
    if (key === '.') {
      const menu = active.querySelector('.el-exp-card-actions [aria-haspopup="menu"]');
      if (menu) { event.preventDefault(); if (menu.getAttribute('aria-expanded') !== 'true') menu.click(); }
      return;
    }
    if (!['j','k'].includes(key)) return;
    const links = [...grid.querySelectorAll('.el-exp-card-top h2 a')];
    const current = active.querySelector('.el-exp-card-top h2 a');
    const index = links.indexOf(current);
    if (index < 0) return;
    event.preventDefault();
    links[Math.max(0,Math.min(links.length-1,index+(key === 'j' ? 1 : -1)))].focus();
  });

  // Courses in the trash, with the way back and the final removal.
  const trash = document.getElementById('ac-trash');
  const eraseDialog = document.getElementById('ac-erase-dialog');
  const eraseForm = document.getElementById('ac-erase-form');
  const eraseConfirm = document.getElementById('ac-erase-confirm');
  const eraseError = document.getElementById('ac-erase-error');
  const eraseAgree = document.getElementById('ac-erase-agree');
  eraseAgree.addEventListener('change', () => { if (erasing && !eraseConfirm.hasAttribute('aria-busy')) eraseConfirm.disabled = !eraseAgree.checked; });
  const toast = (message, type, action) => window.Xped.ux.toast(message, { type, action, scope: 'trash' });
  let erasing, trashApi, reloadLibrary;

  const trashUrl = id => '/api/academy/courses/' + encodeURIComponent(id) + '/trash';
  async function moveToTrash(course, api, reload) {
    await api(trashUrl(course.id), { method: 'POST', body: '{}' });
    toast(uiText('trash.moved', { title: course.title }), 'success', {
      label: uiText('trash.undo'),
      onClick: () => putBack(course, api, reload),
    });
  }
  async function putBack(course, api, reload) {
    try {
      await api(trashUrl(course.id), { method: 'DELETE' });
      toast(uiText('trash.restored', { title: course.title }), 'success');
      await reload();
    } catch (error) { toast(error.message, 'error'); }
  }

  async function askErase(course) {
    erasing = course;
    eraseForm.reset();
    eraseError.hidden = true;
    document.getElementById('ac-erase-name').textContent = course.title;
    const effect = document.getElementById('ac-erase-effect');
    effect.textContent = uiText('library.loadingImpact');
    eraseConfirm.disabled = true;
    eraseAgree.disabled = true;
    // An undo message would otherwise move on top of the question's buttons.
    window.Xped.ux.clearToasts('trash');
    eraseDialog.showModal();
    let text = uiText('trash.eraseUnknown');
    try {
      const found = await trashApi(trashUrl(course.id), { signal: AbortSignal.timeout(5000) });
      text = uiText('library.deletionImpact', { count: found.results }) + ' ' +
        uiText('trash.eraseEffect', { steps: course.stepCount, files: found.files }) +
        (found.results ? ' ' + uiText('trash.eraseKeep') : '');
    } catch { /* The owner can still decide with the general warning. */ }
    if (erasing !== course || !eraseDialog.open) return;
    effect.textContent = text;
    // The final button stays off until the owner ticks that this cannot be undone.
    eraseAgree.disabled = false;
    eraseConfirm.disabled = !eraseAgree.checked;
  }

  let trashed = [];
  const search = document.getElementById('el-dash-search');
  search.addEventListener('input', drawTrash);
  document.getElementById('ac-trash-clear').addEventListener('click', () => {
    search.value = '';
    search.dispatchEvent(new Event('input'));
    search.focus();
  });
  // Below the list when there is something in it, and a view of its own from the account menu.
  function drawTrash() {
    const alone = archivedFilter.value === 'trash';
    const query = search.value.trim();
    const term = query.toLocaleLowerCase(language);
    const courses = query ? trashed.filter(course => (course.title || '').toLocaleLowerCase(language)
      .includes(term)) : trashed;
    trash.classList.toggle('is-alone', alone);
    trash.hidden = !alone && !trashed.length;
    if (alone) trash.open = true;
    else if (!trashed.length) trash.open = false;
    if (alone) search.hidden = !trashed.length && !query;
    document.getElementById('ac-trash-empty').hidden = courses.length > 0;
    document.getElementById('ac-trash-empty-title').textContent = query ? uiText('library.noMatch', { query }) : uiText('library.trashEmptyTitle');
    document.getElementById('ac-trash-empty-help').hidden = Boolean(query);
    document.getElementById('ac-trash-clear').hidden = !query;
    trash.querySelector('.ac-trash-help').hidden = !trashed.length;
    // Folders and kinds say nothing about what is in the trash.
    document.body.classList.toggle('is-trash-view', alone);
    const title = document.getElementById('ac-trash-title');
    if (query) {
      const counts = { count: trashed.length, visible: window.Xped.i18n.number(courses.length) };
      title.textContent = alone ? uiText('library.filteredCount', counts) : uiText('trash.filteredTitle', counts);
    } else {
      title.textContent = uiText('trash.title', { count: courses.length });
    }
    // The trash is the same table as the library, with its own two actions per row.
    const host = document.getElementById('ac-trash-list');
    if (!courses.length) { host.replaceChildren(); return; }
    const table = node('table', undefined, 'ac-library-table ac-trash-table');
    table.setAttribute('aria-label', uiText('library.trash'));
    const head = table.createTHead().insertRow();
    const columns = [['title', uiText('library.course')], ['daysLeft', uiText('trash.remaining')], ['actions', uiText('library.actions')]];
    for (const [key, label] of columns) {
      const th = node('th', key === 'actions' ? undefined : label);
      th.scope = 'col';
      th.dataset.column = key;
      if (key === 'actions') th.append(node('span', label, 'sr-only'));
      head.append(th);
    }
    const body = table.createTBody();
    for (const course of courses) {
      const row = body.insertRow();
      row.className = 'el-exp-row';
      const name = node('strong', course.title || uiText('Untitled Expedition'));
      name.translate = false;
      // A course whose removal has started cannot come back.
      const restore = course.erasing ? node('small', uiText('trash.erasing')) : node('button', uiText('trash.restore'), 'btn small');
      if (!course.erasing) {
        restore.type = 'button';
        restore.setAttribute('aria-label', uiText('trash.restore') + ' · ' + course.title);
        restore.addEventListener('click', async () => { restore.disabled = true; await putBack(course, trashApi, reloadLibrary); restore.disabled = false; });
      }
      const erase = node('button', uiText('trash.erase'), 'btn small danger');
      erase.type = 'button';
      erase.setAttribute('aria-label', uiText('trash.erase') + ' · ' + course.title);
      erase.addEventListener('click', () => { void askErase(course); });
      const tools = node('div', undefined, 'el-exp-card-actions');
      tools.append(restore, erase);
      [name, node('span', uiText('trash.daysLeft', { count: course.daysLeft })), tools].forEach((value, index) => {
        const cell = row.insertCell();
        cell.dataset.column = columns[index][0];
        cell.dataset.label = columns[index][1];
        cell.append(value);
      });
    }
    host.replaceChildren(table);
  }
  function showTrash(courses, api, reload) {
    trashApi = api;
    reloadLibrary = reload;
    trashed = courses;
    drawTrash();
  }
  document.getElementById('ac-erase-cancel').addEventListener('click', () => window.XpedElearningIcons.closeDialogAnimated(eraseDialog));
  eraseForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (!erasing || eraseConfirm.disabled || !eraseAgree.checked) return;
    const course = erasing;
    eraseConfirm.disabled = true;
    eraseConfirm.setAttribute('aria-busy', 'true');
    eraseAgree.disabled = true;
    eraseError.hidden = true;
    try {
      await trashApi('/api/elearning/expeditions/' + encodeURIComponent(course.id), {
        method: 'DELETE', body: JSON.stringify({ trashedAt: course.trashedAt }),
      });
      window.XpedElearningIcons.closeDialogAnimated(eraseDialog);
      toast(uiText('trash.erased', { title: course.title }), 'success');
      await reloadLibrary();
    } catch (error) {
      eraseError.textContent = error.message;
      eraseError.hidden = false;
      eraseAgree.disabled = false;
      eraseConfirm.disabled = !eraseAgree.checked;
    } finally {
      eraseConfirm.removeAttribute('aria-busy');
    }
  });
  eraseDialog.addEventListener('close', () => { erasing = null; });

  window.XpedAcademyLibrary = {filtered, emptyText, emptyState, placeMenu, otherView, kindBadge, menuActions, sorted, table, fallbackCover, finishRow, moveToTrash, putBack, showTrash, requestError, noMatchState,
    showHelp(show) { compactOrder.hidden = !show; if (helpTrigger) helpTrigger.hidden = !show; if (!show && help?.open) help.close(); }};
})();
