/* The Drawings page: every drawing of the Academy team, in folders, to make, change, remove and put back.
   Each language has its own section with its own folders; a drawing can have a linked version in the other language. */
(function () {
  'use strict';

  const main = document.querySelector('[data-drawings]');
  if (!main) return;
  const xped = window.Xped;
  const uiText = xped.i18n.t;
  const { el, folderIcon } = xped.dom;
  const Studio = window.XpedDrawingStudio;
  const status = document.getElementById('xd-status');
  const notice = document.getElementById('xd-library-notice');
  const noticeActions = notice.querySelector('.ac-notice-actions');
  const libraryBody = main.querySelector('.ac-drawings-body');
  const grid = document.getElementById('xd-grid');
  const empty = document.getElementById('xd-empty');
  const folderList = document.getElementById('xd-folder-list');
  const shelfTitle = document.getElementById('xd-shelf-title');
  const search = document.getElementById('xd-search');
  const rename = document.getElementById('xd-folder-rename');
  const removeFolder = document.getElementById('xd-folder-remove');
  const removedHelp = document.getElementById('xd-removed-help');
  const signIn = document.getElementById('xd-signin');
  const retry = document.getElementById('xd-retry');
  const capacity = document.getElementById('xd-capacity');
  const folderRecovery = document.getElementById('xd-folder-recovery');
  const sectionTabs = document.getElementById('xd-sections');
  const ALL = '*';
  const LOOSE = '';
  const REMOVED = '-';
  let data = null;
  // The editor links directly to the entry it has just stored, including the other language.
  let linkedDrawing = window.location.hash.slice(1);
  let view = ALL;
  // The section of the interface's language opens first.
  let section = Studio.sections(xped.i18n.language)[0];
  let auth;
  try { auth = xped.bootstrap.getAuth(); } catch (_) {
    status.textContent = uiText('drawing.loadFailed');
    return;
  }

  const folderName = id => (data.folders.find(folder => folder.id === id) || {}).name || '';
  const inSection = item => Studio.languageOf(item) === section;
  const sectionFolders = () => data.folders.filter(inSection);
  const sectionDrawings = () => data.drawings.filter(inSection);
  // A drawing without a folder of its own section stands under "Zonder map".
  const ownFolder = item => sectionFolders().some(folder => folder.id === item.folder);

  /* A dialog in the Academy look: a heading with a close button, then the content and the buttons. */
  function frame(heading) {
    const box = el('dialog', 'el-dialog xd-confirm');
    box.setAttribute('closedby', 'any');
    const head = el('div', 'el-dialog-header');
    const title = el('h2', '', heading);
    title.id = 'xd-dialog-title-' + Math.random().toString(36).slice(2, 8);
    box.setAttribute('aria-labelledby', title.id);
    const closer = el('form');
    closer.method = 'dialog';
    const close = el('button', 'el-icon-btn', '×');
    close.type = 'submit';
    close.setAttribute('aria-label', uiText('drawing.close'));
    closer.append(close);
    head.append(title, closer);
    const body = el('form', 'el-dialog-body');
    body.noValidate = true;
    const actions = el('div', 'el-dash-actions');
    const no = el('button', 'btn', uiText('drawing.cancel'));
    no.type = 'button';
    no.addEventListener('click', () => box.close());
    box.append(head, body);
    document.body.append(box);
    return { box, body, actions, no };
  }
  /* A question with two answers. Resolves true when confirmed. */
  function confirmChoice(heading, text, yes, danger) {
    return new Promise(resolve => {
      const view = frame(heading);
      const message = el('p', '', text);
      message.id = view.box.getAttribute('aria-labelledby') + '-text';
      view.box.setAttribute('aria-describedby', message.id);
      const ok = el('button', 'btn ' + (danger ? 'danger' : 'primary'), yes);
      ok.type = 'submit';
      let answer = false;
      view.body.addEventListener('submit', event => { event.preventDefault(); answer = true; view.box.close(); });
      view.actions.append(view.no, ok);
      view.body.append(message, view.actions);
      view.box.addEventListener('close', () => { view.box.remove(); resolve(answer); });
      view.box.showModal();
      view.no.focus();
    });
  }
  /* One line of text, such as the name of a folder. Resolves with the text, or null. */
  function askName(heading, current) {
    return new Promise(resolve => {
      const view = frame(heading);
      const input = el('input');
      input.type = 'text';
      input.maxLength = 60;
      input.value = current || '';
      input.id = 'xd-name-input';
      const label = el('label', '', uiText('drawing.folderName'));
      label.htmlFor = input.id;
      const wrap = el('div', 'el-field');
      wrap.append(label, input);
      const ok = el('button', 'btn primary', uiText('drawing.save'));
      ok.type = 'submit';
      let answer = null;
      view.body.addEventListener('submit', event => {
        event.preventDefault();
        if (!input.value.trim()) { input.focus(); return; }
        answer = input.value.trim();
        view.box.close();
      });
      view.actions.append(view.no, ok);
      view.body.append(wrap, view.actions);
      view.box.addEventListener('close', () => { view.box.remove(); resolve(answer); });
      view.box.showModal();
      input.select();
    });
  }
  function toast(text, type) {
    xped.ux.toast(text, { type: type || 'success', scope: 'drawings' });
  }
  /* One action on the page: its button waits while it runs, and a failure is said instead of passing silently. */
  async function run(button, action) {
    if (button && button.getAttribute('aria-busy') === 'true') return;
    const controls = window.XpedAcademyControls;
    if (controls && button) controls.busy(button, true);
    else if (button) button.disabled = true;
    try {
      await action();
    } catch (failure) {
      toast(failure && failure.status === 403 ? uiText('drawing.authorsOnly')
        : failure && failure.code === 'library_full' ? uiText('drawing.fullSave') : uiText('drawing.actionFailed'), 'error');
    } finally {
      if (controls && button) controls.busy(button, false);
      else if (button) button.disabled = false;
      if (button === newFolder && !data) button.disabled = true;
    }
  }

  /* The language sections, each with the number of its drawings. */
  function drawSections() {
    sectionTabs.replaceChildren(...Studio.sections(xped.i18n.language).map(lang => {
      const tab = el('button', '');
      tab.type = 'button';
      tab.lang = lang;
      tab.dataset.language = lang;
      tab.setAttribute('aria-pressed', String(lang === section));
      const count = data.drawings.filter(item => Studio.languageOf(item) === lang).length;
      tab.append(el('span', '', Studio.SECTION_NAMES[lang]), el('span', 'xd-tab-count', xped.i18n.number(count)));
      tab.addEventListener('click', () => {
        if (lang === section) return;
        selectSection(lang);
        tab.focus();
      });
      return tab;
    }));
  }
  function selectSection(lang) {
    section = lang;
    view = ALL;
    search.value = '';
    sectionTabs.querySelectorAll('button').forEach(tab => tab.setAttribute('aria-pressed', String(tab.dataset.language === lang)));
    drawFolders();
    drawShelf();
  }

  function drawFolders() {
    const kept = sectionDrawings();
    const loose = kept.filter(item => !ownFolder(item)).length;
    const removed = data.removed.filter(inSection);
    const entries = [[ALL, uiText('drawing.all'), kept.length]]
      .concat(sectionFolders().map(folder => [folder.id, folder.name, folder.count]))
      .concat(loose ? [[LOOSE, uiText('drawing.noFolder'), loose]] : [])
      .concat([[REMOVED, uiText('drawing.removedView'), removed.length]]);
    folderList.replaceChildren(...entries.map(([id, name, count]) => {
      const row = el('li');
      const choice = el('button', 'xd-folder' + (id === REMOVED ? ' is-removed' : ''));
      choice.type = 'button';
      choice.dataset.folder = id;
      if (view === id) choice.setAttribute('aria-current', 'true');
      if (id === REMOVED) choice.append(window.XpedElearningIcons.icon('trash', 18));
      else choice.append(folderIcon(id === ALL ? '' : id));
      choice.append(el('span', 'xd-folder-name', name), el('span', 'xd-folder-count', count));
      choice.addEventListener('click', () => selectFolder(id));
      row.append(choice);
      return row;
    }));
  }

  function selectFolder(id) {
    view = id;
    drawFolders();
    drawShelf();
    folderList.querySelector('[aria-current]').focus();
  }

  function drawShelf() {
    const removedView = view === REMOVED;
    const own = view !== ALL && view !== LOOSE && !removedView;
    shelfTitle.textContent = removedView ? uiText('drawing.removedView') : view === ALL ? uiText('drawing.all') : view === LOOSE ? uiText('drawing.noFolder') : folderName(view);
    rename.hidden = removeFolder.hidden = !own;
    const words = search.value.trim().toLowerCase();
    const source = (removedView ? data.removed : data.drawings).filter(inSection);
    const list = source.filter(item => (removedView || view === ALL || (view === LOOSE ? !ownFolder(item) : item.folder === view))
      && (!words || item.title.toLowerCase().includes(words)));
    removedHelp.hidden = !removedView || !list.length;
    grid.replaceChildren(...list.map(item => {
      const card = Studio.card(item, ownFolder(item) ? folderName(item.folder) : '', removedView ? () => {} : chosen => open(chosen, card.querySelector('.xd-card-open')));
      card.dataset.drawingId = item.id;
      if (!removedView) linkVersions(card, item);
      if (removedView) {
        const open = card.querySelector('.xd-card-open');
        open.disabled = true;
        const actions = el('div', 'xd-card-actions');
        const back = el('button', 'btn small', uiText('drawing.restore'));
        back.type = 'button';
        back.addEventListener('click', () => run(back, async () => { await Studio.library.restore(item.id); await load(); }));
        const gone = el('button', 'btn small danger', uiText('drawing.removeForGood'));
        gone.type = 'button';
        gone.addEventListener('click', async () => {
          if (!await confirmChoice(uiText('drawing.removeForGoodTitle'), uiText('drawing.removeForGoodConfirm'), uiText('drawing.removeForGood'), true)) return;
          await run(gone, async () => {
            try {
              await Studio.library.purge(item.id, item.trashVersion);
            } catch (failure) {
              if (failure.code !== 'drawing_trash_changed' && failure.status !== 404) throw failure;
              toast(uiText('drawing.trashChanged'), 'error');
            }
            await load();
          });
        });
        actions.append(back, gone);
        card.append(actions);
      }
      return card;
    }));
    grid.hidden = !list.length;
    notice.hidden = true;
    libraryBody.hidden = false;
    empty.hidden = Boolean(list.length);
    if (!list.length) showEmpty(search.value.trim(), own);
  }

  function showEmpty(query, inFolder) {
    const title = empty.querySelector('h3');
    const text = empty.querySelector('p');
    const action = empty.querySelector('button');
    const scope = shelfTitle.textContent;
    if (query) {
      title.textContent = uiText('drawing.emptySearch');
      text.textContent = uiText('drawing.emptySearchIn', { query, name: scope });
      action.textContent = uiText('drawing.clearSearch');
      action.onclick = () => { search.value = ''; drawShelf(); search.focus(); };
    } else if (view === REMOVED) {
      title.textContent = uiText('drawing.emptyTrash');
      text.textContent = uiText('drawing.removedHelp');
      action.textContent = uiText('drawing.all');
      action.onclick = () => selectFolder(ALL);
    } else {
      title.textContent = inFolder ? uiText('drawing.emptyFolderTitle') : uiText('drawing.empty');
      text.textContent = inFolder ? uiText('drawing.emptyFolderBody', { name: scope }) : uiText('drawing.emptyLibraryBody');
      const full = data.capacity && data.capacity.state === 'full';
      if (full) text.textContent = uiText('drawing.fullSave');
      action.textContent = full ? uiText('drawing.removedView') : inFolder ? uiText('drawing.createInFolder') : uiText('drawing.createFirst');
      action.onclick = full ? () => selectFolder(REMOVED) : () => open(null, action);
    }
  }

  /* The versions of a drawing in the other languages, each a link that opens it in its own section. */
  function liveVersions(item) {
    const linked = item.linked || {};
    return Object.keys(linked).filter(lang => lang !== Studio.languageOf(item))
      .map(lang => data.drawings.find(entry => entry.id === linked[lang])).filter(Boolean);
  }
  function linkVersions(card, item) {
    const versions = liveVersions(item);
    if (!versions.length) return;
    const row = el('div', 'xd-card-actions xd-card-versions');
    versions.forEach(version => {
      const lang = Studio.languageOf(version);
      const link = el('button', 'btn small xd-version-link');
      link.type = 'button';
      link.dataset.language = lang;
      link.textContent = lang === 'de' ? uiText('drawing.versionLink.de') : uiText('drawing.versionLink.nl');
      link.addEventListener('click', () => openVersion(version));
      row.append(link);
    });
    card.append(row);
  }
  function versionLabel(lang, exists) {
    if (lang === 'de') return exists ? uiText('drawing.openVersion.de') : uiText('drawing.makeVersion.de');
    return exists ? uiText('drawing.openVersion.nl') : uiText('drawing.makeVersion.nl');
  }
  /* Shows a version in its own section and opens it. Closing it puts the keyboard on its card there. */
  function openVersion(version) {
    selectSection(Studio.languageOf(version));
    return open(version, null, { trigger: null, id: version.id, index: 0 });
  }
  /* The version of a drawing in the other language, linked to it. It opens as a copy of the drawing as the author had it
     open, to change its words, and is made when the author saves it: closing it makes nothing. */
  async function makeVersion(item, lang, fields) {
    let source = fields;
    if (!source) await run(null, async () => { source = await Studio.full(item); });
    if (!source || !data) return;
    const folders = data.folders.filter(folder => Studio.languageOf(folder) === lang);
    const counterpart = item.folder ? item.folder + '-' + lang : '';
    const saved = await Studio.openEditor({
      heading: versionLabel(lang, false), openTexts: true, folders, versionLanguage: lang, onExisting: true,
      drawing: { title: source.title || item.title, alt: source.alt || '', svgMarkup: source.svgMarkup, svgMarkupMobile: source.svgMarkupMobile || '', motion: source.motion,
        folder: folders.some(folder => folder.id === counterpart) ? counterpart : '' },
      onSave: made => Studio.library.makeVersion(item.id, lang, made).then(result => result.drawing),
    });
    if (!saved) {
      focusAfterEditor({ trigger: null, id: item.id, index: 0 });
      return;
    }
    if (saved.existing) {
      // Someone made the version in the meantime: that one opens in its section.
      await load();
      if (!data) return;
      const fresh = data.drawings.find(entry => entry.id === item.id);
      const version = fresh && liveVersions(fresh).find(entry => Studio.languageOf(entry) === lang);
      if (version) openVersion(version);
      else focusAfterEditor({ trigger: null, id: item.id, index: 0 });
      return;
    }
    toast(lang === 'de' ? uiText('drawing.versionMade.de') : uiText('drawing.versionMade.nl'));
    await load();
    if (!data) return;
    selectSection(lang);
    focusAfterEditor({ trigger: null, id: saved.id, index: 0 }, saved.id);
  }

  /* When the editor closes, keyboard focus returns to where it came from: the card or button that opened it,
     the same drawing's card after the list was drawn again, or the card that took a removed drawing's place. */
  function focusAfterEditor(place, savedId) {
    // The button of an empty folder hides once the folder has a drawing; then the new drawing's card takes focus.
    const shown = node => node && node.isConnected && (node.checkVisibility ? node.checkVisibility() : node.getClientRects().length > 0);
    if (!data) { if (!retry.hidden) retry.focus(); return; }
    if (shown(place.trigger)) { place.trigger.focus(); return; }
    const cardOf = id => id && grid.querySelector('[data-drawing-id="' + CSS.escape(id) + '"] .xd-card-open');
    const cards = grid.hidden ? [] : [...grid.querySelectorAll('.xd-card-open')];
    const target = cardOf(savedId) || cardOf(place.id) || cards[Math.min(place.index, cards.length - 1)]
      || (!empty.hidden && empty.querySelector('button')) || document.getElementById('xd-new');
    target.focus();
  }

  /* Opens a drawing, with its code, in the editor. The card waits while the code loads.
     extra.texts: the texts in the drawing show open, for a new version whose words change. */
  async function open(item, trigger, returnTo, extra) {
    const card = trigger && trigger.closest('.xd-card');
    const place = returnTo || { trigger, id: item && item.id, index: card ? [...grid.children].indexOf(card) : 0 };
    let drawing = null;
    if (item) {
      await run(trigger, async () => { drawing = await Studio.full(item); });
      if (!drawing || !data) return;
    }
    const lang = item ? Studio.languageOf(item) : section;
    const other = Studio.LANGUAGES.find(code => code !== lang);
    const version = item && liveVersions(item).find(entry => Studio.languageOf(entry) === other);
    const saved = await Studio.openEditor({
      heading: item ? uiText('drawing.edit') : uiText('drawing.new'), language: lang,
      drawing: drawing || { folder: view !== ALL && view !== LOOSE && view !== REMOVED ? view : '' },
      folders: data.folders.filter(folder => Studio.languageOf(folder) === lang),
      openTexts: !!(extra && extra.texts),
      // The version the author started from: a change by someone else in the meantime is not overwritten.
      onSave: fields => (item ? Studio.library.update(item.id, Object.assign({}, fields, { baseUpdatedAt: drawing.updatedAt }))
        : Studio.library.create(Object.assign({}, fields, { language: lang }))).then(result => result.drawing),
      onCopy: item ? fields => Studio.library.create(Object.assign({}, fields, { language: lang, title: uiText('drawing.copyName', { title: fields.title || item.title }).slice(0, 80) }))
        .then(result => result.drawing) : null,
      // "Duitse versie maken", or opening the version that exists.
      version: item ? {
        label: versionLabel(other, !!version), run: fields => ({ version: other, fields }),
        // Opening the other version leaves this one: unsaved changes go only when the author agrees.
        confirm: version ? () => confirmChoice(uiText('drawing.unsavedTitle'), uiText('drawing.unsavedOpenVersion'), versionLabel(other, true)) : null,
      } : null,
      onRemove: item ? async () => {
        if (!await confirmChoice(uiText('drawing.removeTitle'), uiText('drawing.removeConfirm'), uiText('drawing.remove'), true)) return false;
        let removed = false;
        await run(null, async () => { await Studio.library.remove(item.id); removed = true; await load(); });
        return removed;
      } : null,
      reloadable: !!item,
    });
    if (saved && saved.reload) {
      await load();
      const latest = data && data.drawings.find(entry => entry.id === item.id);
      if (latest) open(latest, null, place);
      else focusAfterEditor(place);
      return;
    }
    if (saved && saved.version) {
      if (version) openVersion(version);
      else makeVersion(item, saved.version, saved.fields);
      return;
    }
    if (saved) {
      toast(uiText('drawing.saved'));
      await load();
    }
    focusAfterEditor(place, saved && saved.id);
  }

  /* A full library keeps no new drawing, also none from a course: the page says so before it happens. */
  function showCapacity(state) {
    const full = state && state.state === 'full';
    capacity.hidden = !state || !state.state;
    if (capacity.hidden) return;
    const numbers = { count: xped.i18n.number(state.count), max: xped.i18n.number(state.limit) };
    capacity.querySelector('.ac-notice-text').textContent = full ? uiText('drawing.full', numbers) : uiText('drawing.nearlyFull', numbers);
  }

  function showFolderRecovery(folders) {
    folderRecovery.hidden = !folders.length;
    const actions = folderRecovery.querySelector('.ac-notice-actions');
    actions.replaceChildren(...folders.map(folder => {
      const finish = el('button', 'btn small', uiText('drawing.finishFolderRemoval', { name: folder.name }));
      finish.type = 'button';
      finish.addEventListener('click', () => run(finish, async () => {
        await Studio.library.removeFolder(folder.id);
        await load();
        (actions.querySelector('button') || folderList.querySelector('[aria-current]') || retry).focus();
      }));
      return finish;
    }));
  }

  const newDrawing = document.getElementById('xd-new');
  const newFolder = document.getElementById('xd-new-folder');
  let loadVersion = 0;

  function clearLibrary(denied) {
    data = null;
    newDrawing.disabled = newFolder.disabled = true;
    newDrawing.hidden = newFolder.hidden = denied;
    empty.hidden = grid.hidden = capacity.hidden = folderRecovery.hidden = true;
    rename.hidden = removeFolder.hidden = removedHelp.hidden = true;
    sectionTabs.replaceChildren();
    folderList.replaceChildren();
    grid.replaceChildren();
    shelfTitle.textContent = uiText('drawing.all');
    libraryBody.hidden = true;
    notice.hidden = false;
  }

  async function load() {
    const version = ++loadVersion;
    if (!data) {
      status.textContent = uiText('drawing.loading');
      notice.dataset.tone = 'info';
      noticeActions.hidden = retry.hidden = true;
    }
    try {
      const library = await Studio.library.list();
      if (version !== loadVersion) return;
      if (!library || ![library.drawings, library.folders, library.removed].every(Array.isArray)) {
        throw new Error('Incomplete library');
      }
      data = library;
    } catch (failure) {
      if (version !== loadVersion) return;
      const denied = failure.status === 403;
      clearLibrary(denied);
      status.textContent = denied ? uiText('drawing.authorsOnly') : uiText('drawing.loadFailed');
      retry.hidden = denied;
      noticeActions.hidden = denied;
      notice.dataset.tone = denied ? 'info' : 'error';
      return;
    }
    newDrawing.hidden = newFolder.hidden = false;
    newDrawing.disabled = newFolder.disabled = false;
    const linked = linkedDrawing && data.drawings.find(item => item.id === linkedDrawing);
    linkedDrawing = '';
    if (linked) {
      section = Studio.languageOf(linked);
      view = ownFolder(linked) ? linked.folder : LOOSE;
    }
    if (view === LOOSE && !sectionDrawings().some(item => !ownFolder(item))) view = ALL;
    else if (view !== ALL && view !== LOOSE && view !== REMOVED && !sectionFolders().some(folder => folder.id === view)) view = ALL;
    showFolderRecovery(data.closingFolders || []);
    showCapacity(data.capacity);
    drawSections();
    drawFolders();
    drawShelf();
    if (linked) {
      const card = grid.querySelector('[data-drawing-id="' + CSS.escape(linked.id) + '"] .xd-card-open');
      if (card) {
        card.focus({ preventScroll: true });
        card.scrollIntoView({ block: 'center' });
      }
    }
  }

  newDrawing.addEventListener('click', () => {
    if (data) open(null, newDrawing);
  });
  newFolder.addEventListener('click', async () => {
    const user = auth.currentUser;
    const name = await askName(uiText('drawing.newFolder'));
    if (!name || !data || user !== auth.currentUser) return;
    await run(newFolder, async () => {
      const made = await Studio.library.createFolder(name, section);
      view = made.folder.id;
      await load();
    });
  });
  rename.addEventListener('click', async () => {
    const name = await askName(uiText('drawing.renameFolder'), folderName(view));
    if (!name) return;
    await run(rename, async () => { await Studio.library.renameFolder(view, name); await load(); });
  });
  removeFolder.addEventListener('click', async () => {
    if (!await confirmChoice(uiText('drawing.removeFolder'), uiText('drawing.removeFolderConfirm', { name: folderName(view) }), uiText('drawing.removeFolder'), true)) return;
    await run(removeFolder, async () => {
      await Studio.library.removeFolder(view);
      view = ALL;
      await load();
    });
  });
  search.addEventListener('input', () => { if (data) drawShelf(); });
  retry.addEventListener('click', () => run(retry, load));
  auth.onAuthStateChanged(user => {
    ++loadVersion;
    clearLibrary(!user);
    view = ALL;
    search.value = '';
    noticeActions.hidden = signIn.hidden = Boolean(user);
    notice.dataset.tone = 'info';
    retry.hidden = true;
    status.textContent = user ? uiText('drawing.loading') : uiText('drawing.signIn');
    if (user) load();
  });
})();
