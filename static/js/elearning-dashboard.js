(function () {
  'use strict';
  var uiText = typeof window !== 'undefined' && window.Xped && window.Xped.i18n ? window.Xped.i18n.t : function (message) { return message; };
  var academyLocale = window.Xped && window.Xped.i18n;
  var platformUx = window.ElearningHost.ux;
  var platformBootstrap = window.ElearningHost.bootstrap;
  var platformAuth = window.ElearningHost.auth;

  var Model = window.XpedElearningModel;
  var Icons = window.XpedElearningIcons;
  var grid = document.getElementById('el-dash-grid');
  var statusEl = document.getElementById('el-dash-status');
  var createDialog = document.getElementById('el-create-dialog');
  var titleInput = document.getElementById('el-new-title');
  var templateSelect = document.getElementById('el-new-template');
  var templatePreviewEl = document.getElementById('el-template-preview');
  var deleteDialog = document.getElementById('el-delete-dialog');
  var renameDialog = document.getElementById('el-rename-dialog');
  var renameForm = document.getElementById('el-rename-form');
  var renameInput = document.getElementById('el-rename-input');
  var importDialog = document.getElementById('el-import-dialog');
  var searchInput = document.getElementById('el-dash-search');
  var pendingDeleteExp = null;
  var deleteAttempt = 0;
  var pendingRenameExp = null;
  var pendingImportPayload = null;
  var allExpeditions = [];
  var justDuplicatedId = '';
  var pendingCopies = new Map();
  var actionsEl = document.getElementById('el-author-actions');
  var academy = !!document.querySelector('meta[name="academy-signin"]');
  var library = window.XpedAcademyLibrary;
  var canCreate = !academy;
  var requestedAction = academy ? new URLSearchParams(location.search).get('actie') : '';
  var retry = document.getElementById('el-retry');
  var signIn = document.getElementById('el-signin');
  var auth;
  try { auth = platformBootstrap.getAuth(); } catch (_) { /* SDK unavailable */ }
  if (!auth && academy) {
    statusEl.textContent = uiText('Sign-in is temporarily unavailable. Reload this page to try again.');
    return;
  }
  var client = platformAuth.createAuthClient(auth);
  var admin = academy ? null : window.XpedStudioAdmin.create(api, loadList);
  var teamLink = document.getElementById('el-team-link');
  var folders = academy && window.XpedAcademyFolders(api, loadList, function () { renderExpeditions(allExpeditions); });
  // The server creates default folders only once per author. Remember a
  // successful setup in this tab, never folder contents or access rights.
  var seededFor;
  var seedKey = 'xped.folders.seeded';
  if (academy) {
    try { seededFor = sessionStorage.getItem(seedKey); } catch (_) { /* This page only. */ }
  }
  var listRequest = 0;
  var importAttempt = 0;
  var coverCache = new Map();
  var coverObserver = new IntersectionObserver(function (entries) {
    entries.forEach(function (entry) {
      if (!entry.isIntersecting) return;
      coverObserver.unobserve(entry.target);
      loadCover(entry.target);
    });
  });

  async function loadCover(thumb) {
    var url = thumb.dataset.cover;
    if (!coverCache.has(url)) {
      var session = client.captureSession();
      var pending = client.authFetch(url).then(async function (response) {
        if (!response.ok) throw new Error('Cover unavailable');
        var blob = await response.blob();
        session.assertCurrent();
        return URL.createObjectURL(blob);
      });
      coverCache.set(url, pending);
    }
    var cover = coverCache.get(url);
    try {
      var objectUrl = await cover;
      if (!thumb.isConnected || coverCache.get(url) !== cover) return;
      var image = new Image();
      image.alt = '';
      image.src = objectUrl;
      thumb.replaceChildren(image);
    } catch (_) {
      if (coverCache.get(url) === cover) coverCache.delete(url);
    }
  }

  function toast(message, type) {
    platformUx.toast(message, { type: type });
  }

  function formatRelativeTime(epochSec) {
    if (!epochSec) return { rel: '', exact: '' };
    var d = new Date(epochSec * 1000);
    const i18n = window.Xped && window.Xped.i18n;
    if (i18n) {
      return { rel: i18n.relative(epochSec), exact: i18n.date(d, { dateStyle: 'medium', timeStyle: 'short' }) };
    }
    var exact = d.toLocaleString(document.documentElement.lang || undefined, {
      year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
    });
    var diffSec = Math.max(0, Math.floor(Date.now() / 1000 - epochSec));
    var rel;
    if (diffSec < 60) rel = uiText('Updated just now');
    else if (diffSec < 3600) rel = uiText('Updated ') + Math.floor(diffSec / 60) + uiText('m ago');
    else if (diffSec < 86400) rel = uiText('Updated ') + Math.floor(diffSec / 3600) + uiText('h ago');
    else if (diffSec < 86400 * 7) rel = uiText('Updated ') + Math.floor(diffSec / 86400) + uiText('d ago');
    else rel = uiText('Updated ') + d.toLocaleDateString(document.documentElement.lang || undefined, { month: 'short', day: 'numeric' });
    return { rel: rel, exact: exact };
  }

  function courseStructure(stations, steps) {
    if (academyLocale) {
      return uiText('count.stations', { count: stations }) + ' · ' + uiText('count.steps', { count: steps });
    }
    return stations + (stations === 1 ? uiText(' station') : uiText(' stations')) + ' · ' +
      steps + (steps === 1 ? uiText(' step') : uiText(' steps'));
  }

  function renderTemplatePreview() {
    if (!templatePreviewEl || !templateSelect) return;
    var tpl = (Model.EXPEDITION_TEMPLATES && Model.EXPEDITION_TEMPLATES[templateSelect.value]) || null;
    templatePreviewEl.textContent = '';
    if (!tpl) return;
    var top = document.createElement('strong');
    top.textContent = courseStructure(tpl.stations, tpl.steps) + ' · ~' +
      (academyLocale ? academyLocale.duration(tpl.minutes * 60) : tpl.minutes + uiText(' min'));
    var sum = document.createElement('p');
    sum.className = 'el-exp-meta';
    sum.textContent = tpl.summary;
    var ul = document.createElement('ul');
    (tpl.outline || []).forEach(function (line) {
      var li = document.createElement('li');
      li.textContent = line;
      ul.appendChild(li);
    });
    templatePreviewEl.append(top, sum, ul);
  }
  if (templateSelect) {
    templateSelect.addEventListener('change', renderTemplatePreview);
    // A live template is meant for presenting; the author can still choose differently.
    templateSelect.addEventListener('change', function () {
      var kind = document.querySelector('#el-new-kind input[value="' + ({ 'wij-teams-live': 'presentation', 'bedrijven-fysiek': 'hybrid' }[templateSelect.value] || 'elearning') + '"]');
      if (kind) kind.checked = true;
    });
    renderTemplatePreview();
  }

  function openCreateDialog() {
    if (!canCreate) return;
    document.getElementById('el-create-error').hidden = true;
    titleInput.value = '';
    document.getElementById('el-create-progress').textContent = '';
    renderTemplatePreview();
    platformUx.showNativeDialog(createDialog);
    titleInput.focus();
  }

  async function api(url, options) {
    var response;
    try { response = await client.authFetch(url, options, { ensureJsonContentType: true }); }
    catch (err) { throw library ? library.requestError(err) : err; }
    // A gateway can answer with an HTML page; only a JSON body is read.
    var data = null;
    try { data = await response.json(); } catch (_) { /* The fallback message below applies. */ }
    if (!response.ok || !data) {
      var message = data && typeof data.error === 'string' && data.error ? uiText(data.error) : '';
      var error = new Error(message || uiText('Could not complete this request.'));
      error.status = response.status;
      throw error;
    }
    return data;
  }

  function actionLink(label, url, primary) {
    var link = document.createElement('a');
    link.className = primary ? 'btn small' : 'el-action-link';
    link.href = url;
    link.textContent = label;
    return link;
  }

  function pendingCopyRow(expedition) {
    var row = document.createElement('tr');
    row.className = 'el-exp-row xc-copy-pending';
    row.dataset.pendingCopy = expedition.id;
    row.tabIndex = -1;
    row.setAttribute('aria-busy', 'true');
    var title = document.createElement('h2');
    title.textContent = uiText('library.copyOf', { title: expedition.title });
    title.translate = false;
    var message = document.createElement('span');
    message.textContent = uiText('library.copying');
    var cell = row.insertCell();
    cell.colSpan = 7;
    cell.append(title, message);
    return row;
  }

  async function duplicateAcademyCourse(expedition) {
    if (pendingCopies.has(expedition.id)) return;
    var session = client.captureSession();
    pendingCopies.set(expedition.id, session);
    renderExpeditions(allExpeditions);
    grid.querySelector('[data-pending-copy="' + CSS.escape(expedition.id) + '"]')?.focus();
    try {
      var result = await api('/api/elearning/expeditions/' + encodeURIComponent(expedition.id) + '/duplicate', {
        method: 'POST', body: JSON.stringify({ interfaceLanguage: document.documentElement.lang }),
      });
      session.assertCurrent();
      if (pendingCopies.get(expedition.id) !== session) return;
      pendingCopies.delete(expedition.id);
      justDuplicatedId = result.expedition.id;
      if (result.summary) {
        // A previously started library fetch can contain the list from before this copy existed.
        listRequest++;
        allExpeditions = [result.summary].concat(allExpeditions.filter(function (item) { return item.id !== result.summary.id; }));
        if (folders) folders.reveal(result.summary);
        renderExpeditions(allExpeditions);
      } else await loadList();
      var copied = Model.coursePaths(result.expedition.id).overview;
      platformUx.toast(uiText('Expedition duplicated.'), {
        type: 'success', action: { label: uiText('Open'), href: copied },
      });
    } catch (error) {
      if (pendingCopies.get(expedition.id) !== session) return;
      pendingCopies.delete(expedition.id);
      if (error.code === 'auth/session-changed') return;
      renderExpeditions(allExpeditions);
      grid.querySelector('[data-expedition-row="' + CSS.escape(expedition.id) + '"] .el-exp-card-actions [aria-haspopup="menu"]')?.focus();
      toast(error.message, 'error');
    }
  }

  function renderExpeditions(items) {
    if (folders && folders.selected()) items = items.filter(folders.matches);
    if (library) {
      var everything = items;
      items = library.filtered(items);
      if ((everything.length || library.otherView()) && !items.length) {
        library.table(function () { renderExpeditions(allExpeditions); });
        grid.replaceChildren();
        library.showHelp(false);
        statusEl.textContent = '';
        var viewEmpty = library.emptyState();
        if (viewEmpty) grid.appendChild(viewEmpty);
        return;
      }
    }
    var q = searchInput ? searchInput.value.trim().toLowerCase() : '';
    if (searchInput) searchInput.hidden = items.length < 2 && !q;
    coverObserver.disconnect();
    var visible = q
      ? items.filter(function (exp) { return String(exp.title || '').toLowerCase().indexOf(q) >= 0; })
      : items;

    grid.textContent = '';
    if (library) library.showHelp(visible.length > 0);
    if (!items.length) {
      statusEl.textContent = '';
      var empty = document.createElement('div');
      empty.className = 'el-dash-empty';
      var body = document.createElement('div');
      var h2 = document.createElement('h2');
      if (folders && folders.selected()) {
        h2.textContent = uiText('No expeditions in this folder');
        body.appendChild(h2);
        if (library) {
          // An empty folder says how expeditions get there and offers the way back to all of them.
          var folderHelp = document.createElement('p');
          folderHelp.textContent = uiText('library.emptyFolderHelp');
          var showAll = document.createElement('button');
          showAll.type = 'button';
          showAll.className = 'btn small';
          showAll.textContent = uiText('library.showAll');
          showAll.addEventListener('click', function () { folders.showAll(); });
          body.append(folderHelp, showAll);
        }
        empty.appendChild(body);
        grid.appendChild(empty);
        return;
      }
      h2.textContent = canCreate ? uiText('Create your first expedition') : uiText('Author access is by invitation');
      var p = document.createElement('p');
      p.textContent = canCreate
        ? uiText('Start with a blank station, a three-station BPS skeleton, or explore an interactive example.')
        : uiText('To create expeditions, ask the Studio administrator to add your verified email address. To take an expedition, open the learner link you received.');
      body.append(h2, p);
      if (canCreate) {
        var cta = document.createElement('button');
        cta.type = 'button';
        cta.className = 'btn primary';
        cta.textContent = uiText('Create expedition');
        cta.addEventListener('click', openCreateDialog);
        body.appendChild(cta);
      }
      empty.appendChild(body);
      grid.appendChild(empty);
      return;
    }
    if (!visible.length) {
      statusEl.textContent = uiText('0 matching expeditions');
      if (library) {
        grid.appendChild(library.noMatchState(searchInput.value.trim(), function () {
          searchInput.value = '';
          searchInput.dispatchEvent(new Event('input'));
          searchInput.focus();
        }));
        return;
      }
      var noMatch = document.createElement('div');
      noMatch.className = 'el-dash-empty';
      var nh = document.createElement('h2');
      nh.textContent = academy ? uiText('library.noMatch', { query: searchInput.value.trim() }) : uiText('No expeditions match "') + searchInput.value.trim() + '"';
      var clr = document.createElement('button');
      clr.type = 'button';
      clr.className = 'btn small';
      clr.textContent = uiText('Clear search');
      clr.addEventListener('click', function () {
        searchInput.value = '';
        searchInput.dispatchEvent(new Event('input'));
        searchInput.focus();
      });
      noMatch.append(nh, clr);
      grid.appendChild(noMatch);
      return;
    }
    if (academyLocale) {
      statusEl.textContent = q
        ? uiText('library.filteredCount', { count: items.length, visible: academyLocale.number(visible.length) })
        : uiText('count.courses', { count: items.length });
    } else {
      statusEl.textContent = q
        ? (uiText('Showing ') + visible.length + uiText(' of ') + items.length + uiText(' expeditions'))
        : (items.length + (items.length === 1 ? uiText(' expedition') : uiText(' expeditions')));
    }

    var focusDuplicateLink = null;
    var list = grid;
    if (library) {
      list = library.table(function () { renderExpeditions(allExpeditions); });
      visible = library.sorted(visible);
    }
    visible.forEach(function (exp) {
      var card = document.createElement(library ? 'tr' : 'article');
      card.className = 'el-exp-row' + (justDuplicatedId && exp.id === justDuplicatedId ? ' is-just-duplicated' : '');
      card.dataset.expeditionRow = exp.id;
      var editUrl = Model.coursePaths(exp.id).edit;

      var mainWrap = document.createElement('div');
      mainWrap.className = 'el-exp-row-main';

      // UX-002: Reserved cover thumbnail slot per expedition row
      var thumb = document.createElement('div');
      thumb.className = 'el-exp-thumb';
      thumb.setAttribute('aria-hidden', 'true');
      var cm = exp.coverMedia;
      if (cm && cm.kind === 'xped' && cm.staticPath) {
        var tImg = document.createElement('img');
        // The row thumbnail is a 40 px box; a small WebP replaces the full-size illustration.
        if (!(Model && Model.applyXpedImage && Model.applyXpedImage(tImg, cm.staticPath, { width: 40, height: 40 }))) {
          tImg.src = cm.staticPath;
        }
        tImg.alt = '';
        tImg.loading = 'lazy';
        tImg.className = 'is-xped-art';
        thumb.appendChild(tImg);
      } else if (library) {
        thumb.appendChild(library.fallbackCover(exp));
      } else if (Icons) {
        thumb.appendChild(Icons.icon('compass', 22));
      }
      if (cm && cm.kind === 'asset' && cm.assetId && !exp.deletionPending) {
        thumb.dataset.cover = '/api/elearning/expeditions/' + encodeURIComponent(exp.id) + '/assets/' + encodeURIComponent(cm.assetId);
        coverObserver.observe(thumb);
      }
      mainWrap.appendChild(thumb);

      var detail = document.createElement('div');
      detail.className = 'el-exp-row-copy';
      var top = document.createElement('div');
      top.className = 'el-exp-card-top';
      var h2 = document.createElement('h2');
      var title = document.createElement(exp.deletionPending ? 'span' : 'a');
      if (!exp.deletionPending) title.href = Model.coursePaths(exp.id).overview;
      title.textContent = exp.title || uiText('Untitled Expedition');
      title.setAttribute('translate', 'no');
      h2.appendChild(title);
      top.appendChild(h2);
      if (library && !exp.deletionPending) top.appendChild(library.kindBadge(exp));
      detail.appendChild(top);
      // The library shows the folder of a course while all folders are listed.
      var folderName = library && folders && !folders.selected() && exp.role === 'owner' ? folders.name(exp.folderId) : '';
      if (folderName) {
        var inFolder = document.createElement('p');
        inFolder.className = 'el-exp-meta ac-row-folder';
        inFolder.append(window.Xped.dom.folderIcon(exp.folderId), uiText('library.inFolder', { folder: folderName }));
        inFolder.translate = false;
        detail.appendChild(inFolder);
      }
      var meta = document.createElement('p');
      meta.className = 'el-exp-meta';
      if (!library) {
        var badge = document.createElement('span');
        badge.className = 'el-status-inline ' + (exp.shareEnabled ? 'is-live' : '');
        badge.textContent = exp.deletionPending ? uiText('Removal pending') : (exp.shareEnabled ? (exp.collectResponses ? uiText('Pilot link active') : uiText('Learner link active')) : uiText('Private draft'));
        top.appendChild(badge);
        var role = exp.role === 'owner' ? uiText('Owner') : (exp.role === 'translate' ? uiText('Translator') : uiText('Co-Editor'));
        var metaParts = [
          role,
          exp.moduleCount + (exp.moduleCount === 1 ? uiText(' station') : uiText(' stations')),
          exp.stepCount + (exp.stepCount === 1 ? uiText(' step') : uiText(' steps')),
        ];
        metaParts.forEach(function (value, i) {
          if (i) meta.append(' · ');
          var item = document.createElement('span');
          item.textContent = value;
          meta.appendChild(item);
        });
        detail.appendChild(meta);
      }
      var rec = formatRelativeTime(exp.updatedAt);
      var timeNode = null;
      if (rec.rel) {
        timeNode = document.createElement('time');
        timeNode.dateTime = new Date(exp.updatedAt * 1000).toISOString();
        timeNode.title = rec.exact;
        timeNode.tabIndex = 0;
        timeNode.setAttribute('aria-label', rec.rel + ', ' + rec.exact);
        timeNode.textContent = rec.rel;
        if (!library) meta.append(' · ', timeNode);
      }

      // UX-010: Per-locale translation coverage readiness badges
      var cov = exp.languageCoverage || null;
      var langs = (exp.enabledLanguages || ['nl']).filter(code => !academy || code === 'nl' || code === 'de');
      var covRow = document.createElement('div');
      covRow.className = 'el-lang-cov-row';
      var coverageDetail = document.createElement('p');
      coverageDetail.className = 'el-exp-meta el-coverage-detail';
      coverageDetail.hidden = true;
      coverageDetail.id = 'coverage-' + exp.id;
      langs.forEach(function (code) {
        var stat = cov && cov[code];
        var pill = document.createElement(stat && stat.total > 0 ? 'button' : 'span');
        if (stat && stat.total > 0 && Number.isFinite(Number(stat.translated))) {
          var ready = academy ? Math.max(0, stat.translated - (stat.needsReview || 0)) : stat.translated;
          var pct = academy ? academyLocale.translationPercent(ready, stat.total) : Math.round((ready / Number(stat.total)) * 100);
          pill.type = 'button';
          pill.setAttribute('aria-controls', coverageDetail.id);
          pill.setAttribute('aria-expanded', 'false');
          pill.addEventListener('click', function () {
            var open = pill.getAttribute('aria-expanded') !== 'true';
            covRow.querySelectorAll('button').forEach(function (other) { other.setAttribute('aria-expanded', 'false'); });
            pill.setAttribute('aria-expanded', String(open));
            const counts = academyLocale
              ? (stat.drawingTotal ? uiText('count.translatedItems', { ready: academyLocale.number(ready), count: stat.total })
                : uiText('count.translated', { ready: academyLocale.number(ready), count: stat.total }))
              : stat.translated + uiText(' of ') + stat.total + uiText(' fields translated') + (stat.needsReview ? ' · ' + stat.needsReview + uiText(' need review') : '');
            coverageDetail.textContent = code.toUpperCase() + ' · ' + counts;
            coverageDetail.hidden = !open;
          });
          var review = !academy && stat.needsReview;
          pill.className = 'el-lang-cov' + (pct === 100 && !review ? ' is-done' : (review ? ' is-warn' : ''));
          pill.textContent = code.toUpperCase() + ' ' + (academyLocale ? academyLocale.percent(pct) : pct + '%') + (review ? uiText(' · review') : '');
          if (library) {
            pill.setAttribute('aria-label', pill.textContent);
            var progress = document.createElement('progress');
            progress.max = stat.total;
            progress.value = ready;
            progress.setAttribute('aria-hidden','true');
            pill.replaceChildren(document.createTextNode(code.toUpperCase()), progress);
            pill.title = academyLocale.percent(pct);
          }
        } else {
          pill.className = 'el-lang-cov';
          pill.textContent = code.toUpperCase();
        }
        covRow.appendChild(pill);
      });
      if (!library) detail.append(covRow, coverageDetail);
      mainWrap.appendChild(detail);

      var actions = document.createElement('div');
      actions.className = 'el-exp-card-actions';
      var menuItems = [];
      if (!exp.deletionPending) {
        var isCopy = justDuplicatedId === exp.id;
        var open = actionLink(isCopy ? uiText('Open copy') : exp.role === 'translate' ? uiText('Open Translator') : uiText('Open Builder'), editUrl, true);
        if (isCopy) focusDuplicateLink = open;
        actions.appendChild(open);
      }
      if (!exp.deletionPending && exp.role !== 'translate') {
        // The Academy row has one button and the menu; the results are a menu item like the rest.
        if (library) menuItems.push({ label: uiText('library.viewResults'), icon: 'chart', onClick: function () { window.location.assign(Model.coursePaths(exp.id).report); } });
        else actions.appendChild(actionLink(uiText('Responses'), Model.coursePaths(exp.id).report));
        if (academy) {
          menuItems.push({
            label: uiText('library.renameTitle'),
            icon: 'pencil',
            onClick: function () { openRenameDialog(exp); },
          });
          // A course that people only follow on their own is not presented; a presentation of it that still runs
          // is continued from its course page.
          if (academy && (exp.role === 'owner' || exp.role === 'edit') && ['presentation', 'hybrid'].includes(exp.deliveryMode)) {
            menuItems.push({
              label: uiText('workspace.present'),
              icon: 'external',
              href: '/expedities/' + encodeURIComponent(exp.id) + '/presenteren',
            });
          }
          menuItems.push({ label: uiText('library.sharing'), icon: 'share', onClick: function () { window.location.assign(Model.coursePaths(exp.id).overview + '#delen'); } });
        }
        if (exp.shareEnabled && exp.shareToken) {
          menuItems.push({ label: uiText('Open learner link'), icon: 'external', href: Model.learnerPath(exp.shareToken) });
        }
      }
      if (canCreate && !exp.deletionPending && exp.role !== 'translate') {
        menuItems.push({ label: uiText('Duplicate'), icon: 'copy', onClick: async function () {
          if (academy) { await duplicateAcademyCourse(exp); return; }
          try {
            var dupRes = await api('/api/elearning/expeditions/' + encodeURIComponent(exp.id) + '/duplicate', { method: 'POST', body: '{}' });
            justDuplicatedId = (dupRes && dupRes.expedition && dupRes.expedition.id) || '';
            toast(uiText('Expedition duplicated. Highlighted in list.'), 'success');
            await loadList();
          } catch (err) { if (err.code !== 'auth/session-changed') toast(err.message, 'error'); }
        } });
      }
      if (library && !exp.deletionPending && exp.role !== 'translate') menuItems.push({ divider: true }, ...library.menuActions(exp, api, loadList));
      if (exp.role !== 'translate') {
        if (exp.role === 'owner') {
          if (folders && canCreate && !exp.deletionPending) {
            menuItems.push({ label: uiText('Move to folder'), icon: 'folder', onClick: function () { folders.move(exp); } });
          }
          if (menuItems.length) menuItems.push({ divider: true });
          menuItems.push({ label: library ? uiText('trash.move') : uiText('Delete'), icon: 'trash', danger: true, onClick: function () {
            // A removal that was interrupted simply continues; its course can no longer come back.
            if (library && exp.deletionPending) { void finishRemoval(exp); return; }
            pendingDeleteExp = exp;
            document.getElementById('el-delete-dialog-msg').textContent = exp.title;
            document.getElementById('el-delete-error').hidden = true;
            platformUx.showNativeDialog(deleteDialog);
            document.getElementById('el-delete-cancel').focus();
          } });
        }
        if (menuItems.length) {
          var menu = Icons.createDropdown({ ariaLabel: academy ? uiText('library.moreActions', { title: exp.title }) : uiText('More actions for ') + exp.title, leadingIcon: 'more', align: 'right', fixedLabel: '', showChevron: false, items: menuItems });
          if (library) library.placeMenu(menu);
          actions.appendChild(menu.el);
        }
      }
      if (library) library.finishRow(card, exp, mainWrap, covRow, coverageDetail, timeNode, actions, {
        onStatusChange: async function (course, choice) {
          try {
            var res = await api('/api/elearning/expeditions/' + encodeURIComponent(course.id) + '/sharing', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ action: 'update_public', enabled: choice.enabled, collectResponses: choice.collectResponses }),
            });
            course.shareEnabled = !!(res.share && res.share.enabled);
            course.collectResponses = !!(res.share && res.share.collectResponses);
            if (course.shareEnabled) course.hasPublished = true;
            renderExpeditions(allExpeditions);
            platformUx.toast(uiText('Status updated.'), { type: 'success' });
          } catch (err) {
            platformUx.toast(err.message || uiText('Could not save.'), { type: 'error' });
          }
        },
      });
      else card.append(mainWrap, actions);
      list.appendChild(card);
      if (pendingCopies.has(exp.id)) list.appendChild(pendingCopyRow(exp));
    });

    // UX-005: Focus newly duplicated copy row
    if (focusDuplicateLink) {
      justDuplicatedId = '';
      focusDuplicateLink.focus();
    }
  }

  async function loadList(folderSelection) {
    var request = ++listRequest;
    var member = academy && auth.currentUser?.uid;
    if (library && !grid.childElementCount) {
      grid.setAttribute('aria-busy', 'true');
      statusEl.textContent = uiText('Loading your expeditions…');
    }
    retry.hidden = true;
    try {
      var data = await api('/api/elearning/expeditions');
      if (request !== listRequest || (academy && member !== auth.currentUser?.uid)) return;
      allExpeditions = data.expeditions || [];
      canCreate = !academy || data.canCreate === true;
      var folderList = data.folders;
      if (member && canCreate && folders && seededFor !== member) {
        var seeded;
        try {
          seeded = await api('/api/academy/folders/ensure-defaults', { method: 'POST', body: '{}' });
        } catch (_) { /* Retry setup on the next visit. */ }
        if (request !== listRequest || member !== auth.currentUser?.uid) return;
        if (Array.isArray(seeded?.created)) {
          seededFor = member;
          try { sessionStorage.setItem(seedKey, member); } catch (_) { /* This page only. */ }
          // Add only the folders this call created; the library listing stays the source of truth.
          var created = seeded.created;
          if (created.length) {
            var known = {};
            (folderList || []).forEach(function (f) { known[f.id] = true; });
            folderList = (folderList || []).concat(created.filter(function (f) { return !known[f.id]; }))
              .sort(function (a, b) { return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }); });
          }
        }
      }
      if (folders) folders.update(folderList, canCreate, typeof folderSelection === 'string' ? folderSelection : undefined);
      actionsEl.hidden = !canCreate && !data.studioAdmin;
      document.getElementById('el-new-expedition-btn').hidden = !canCreate;
      document.getElementById('el-import-json-btn').hidden = !canCreate;
      if (admin) admin.setCourses(data.studioAdmin === true, allExpeditions);
      if (teamLink) teamLink.hidden = !data.studioAdmin;
      // The list can finish refreshing after the dialog already returned focus to the old row.
      var previousRow = document.activeElement?.closest('[data-expedition-row]');
      var removed = previousRow && grid.contains(previousRow) &&
        !allExpeditions.some(function (item) { return item.id === previousRow.dataset.expeditionRow; });
      renderExpeditions(allExpeditions);
      if (removed && document.activeElement === document.body) {
        var nextMenu = grid.querySelector('[data-expedition-row] .el-exp-card-actions [aria-haspopup="menu"]');
        (nextMenu || document.getElementById('el-new-expedition-btn')).focus();
      }
      if (library) library.showTrash(data.trash || [], api, loadList);
      if (library) announceTrashed();
      if (canCreate && ['nieuw', 'importeren'].includes(requestedAction)) {
        var action = requestedAction;
        requestedAction = '';
        var url = new URL(location.href);
        url.searchParams.delete('actie');
        history.replaceState(history.state, '', url);
        if (action === 'nieuw') openCreateDialog();
        else document.getElementById('el-import-json-btn').focus();
      }
    } catch (err) {
      if (request !== listRequest || err.code === 'auth/session-changed') return;
      retry.hidden = false;
      statusEl.textContent = err.message;
    } finally {
      if (library && request === listRequest) grid.setAttribute('aria-busy', 'false');
    }
  }

  async function finishRemoval(exp) {
    try {
      await api('/api/elearning/expeditions/' + encodeURIComponent(exp.id), { method: 'DELETE' });
      toast(uiText('Expedition deleted.'), 'success');
      loadList();
    } catch (err) { if (err.code !== 'auth/session-changed') toast(err.message, 'error'); }
  }

  // The course page moves a course to the trash and then sends its owner here.
  function announceTrashed() {
    var moved;
    try {
      moved = JSON.parse(sessionStorage.getItem('xped-trashed') || 'null');
      sessionStorage.removeItem('xped-trashed');
    } catch (_) { return; }
    if (!moved || !moved.id) return;
    platformUx.toast(uiText('trash.moved', { title: moved.title }), { type: 'success', scope: 'trash', action: {
      label: uiText('trash.undo'), onClick: function () { library.putBack(moved, api, loadList); },
    } });
  }

  if (searchInput) {
    searchInput.addEventListener('input', function () { renderExpeditions(allExpeditions); });
  }

  document.getElementById('el-new-expedition-btn').addEventListener('click', openCreateDialog);
  document.getElementById('el-create-cancel').addEventListener('click', function () {
    if (Icons) Icons.closeDialogAnimated(createDialog);
    else createDialog.close();
  });
  createDialog.addEventListener('close', function () { createDialog.returnValue = ''; });

  function openRenameDialog(exp) {
    if (!renameDialog || !renameInput) return;
    pendingRenameExp = exp;
    renameInput.value = exp.title || '';
    var errEl = document.getElementById('el-rename-error');
    if (errEl) { errEl.textContent = ''; errEl.hidden = true; }
    platformUx.showNativeDialog(renameDialog);
    renameInput.focus();
    renameInput.select();
  }

  if (renameDialog && renameForm) {
    document.getElementById('el-rename-cancel').addEventListener('click', function () {
      if (Icons) Icons.closeDialogAnimated(renameDialog);
      else renameDialog.close();
    });
    renameForm.addEventListener('submit', async function (event) {
      event.preventDefault();
      var confirmBtn = document.getElementById('el-rename-confirm');
      if (!pendingRenameExp || confirmBtn.disabled) return;
      renameInput.value = renameInput.value.trim();
      if (!renameInput.reportValidity()) return;
      var target = pendingRenameExp;
      var errEl = document.getElementById('el-rename-error');
      if (errEl) { errEl.textContent = ''; errEl.hidden = true; }
      setBusy(confirmBtn, true);
      lockDialog(renameDialog, true);
      try {
        await api('/api/academy/courses/' + encodeURIComponent(target.id) + '/title', {
          method: 'POST',
          body: JSON.stringify({ title: renameInput.value, previousTitle: target.title }),
        });
        if (pendingRenameExp !== target) return;
        renameDialog.close();
        toast(uiText('library.renamed'), 'success');
        loadList();
      } catch (err) {
        if (pendingRenameExp !== target || err.code === 'auth/session-changed') return;
        if (err.status === 409) {
          renameDialog.close();
          toast(err.message, 'error');
          loadList();
        } else {
          dialogError('rename', err);
        }
      } finally {
        if (pendingRenameExp === target) {
          lockDialog(renameDialog, false);
          setBusy(confirmBtn, false);
        }
      }
    });
    renameDialog.addEventListener('close', function () { pendingRenameExp = null; renameDialog.returnValue = ''; });
  }

  if (deleteDialog) {
    document.getElementById('el-delete-cancel').addEventListener('click', function () {
      if (Icons) Icons.closeDialogAnimated(deleteDialog);
      else deleteDialog.close();
    });
    document.getElementById('el-delete-confirm').addEventListener('click', async function () {
      var confirm = document.getElementById('el-delete-confirm');
      if (!pendingDeleteExp || deleteDialog.hasAttribute('data-saving')) return;
      var target = pendingDeleteExp;
      var attempt = ++deleteAttempt;
      document.getElementById('el-delete-error').hidden = true;
      setBusy(confirm, true);
      // The dialog stays open until the server answers, so a failure is shown where it happened.
      lockDialog(deleteDialog, true);
      try {
        // The Academy keeps a course for 30 days first.
        if (library) await library.moveToTrash(target, api, loadList);
        else await api('/api/elearning/expeditions/' + encodeURIComponent(target.id), { method: 'DELETE' });
        if (attempt !== deleteAttempt) return;
        lockDialog(deleteDialog, false);
        if (Icons) Icons.closeDialogAnimated(deleteDialog);
        else deleteDialog.close();
        if (!library) toast(uiText('Expedition deleted.'), 'success');
        loadList();
      } catch (err) {
        if (attempt === deleteAttempt) dialogError('delete', err);
      } finally {
        if (attempt === deleteAttempt) {
          lockDialog(deleteDialog, false);
          setBusy(confirm, false);
        }
      }
    });
    deleteDialog.addEventListener('close', function () {
      deleteDialog.returnValue = '';
      if (!deleteDialog.hasAttribute('data-saving')) pendingDeleteExp = null;
    });
  }
  if (Icons) Icons.wireAnimatedDialogs();

  // Long-running dialog actions use the Academy busy state when it is available (item 39).
  function setBusy(button, on, label) {
    if (window.XpedAcademyControls && window.XpedAcademyControls.busy) window.XpedAcademyControls.busy(button, on, label);
    else button.disabled = !!on;
  }

  function lockDialog(dialog, saving) {
    dialog.setAttribute('closedby', saving ? 'none' : 'any');
    dialog.querySelector('form[method="dialog"] button.el-icon-btn').disabled = saving;
    dialog.querySelector('[id$="-cancel"]').disabled = saving;
    dialog.toggleAttribute('data-saving', saving);
  }
  [createDialog, importDialog, renameDialog, deleteDialog].filter(Boolean).forEach(function (dialog) {
    dialog.addEventListener('cancel', function (event) {
      if (dialog.hasAttribute('data-saving')) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    }, true);
  });

  function dialogError(name, err) {
    if (err.code === 'auth/session-changed') return;
    var error = document.getElementById('el-' + name + '-error');
    error.textContent = err.message;
    error.hidden = false;
  }

  document.getElementById('el-create-form').addEventListener('submit', async function (event) {
    event.preventDefault();
    var confirm = document.getElementById('el-create-confirm');
    if (confirm.disabled) return;
    titleInput.value = titleInput.value.trim();
    if (!titleInput.reportValidity()) return;
    var lang = document.getElementById('el-new-lang').value;
    var preset = document.getElementById('el-new-template').value;
    var origText = confirm.textContent;
    var progress = document.getElementById('el-create-progress');
    progress.textContent = uiText('Creating expedition…');
    // The busy state hides the label behind the spinner, so the button keeps its width.
    setBusy(confirm, true, origText);
    lockDialog(createDialog, true);
    var payload;
    try {
      if (academy && (preset === 'wij-teams-live' || preset === 'bedrijven-fysiek')) {
        var starterRes = await api('/api/academy/starters/' + encodeURIComponent(preset));
        payload = starterRes.expedition;
        if (titleInput.value) {
          payload.title = titleInput.value;
          if (payload.localizedTitle) payload.localizedTitle[payload.defaultLanguage || 'nl'] = titleInput.value;
        }
      } else {
        payload = Model.createExpeditionPreset(preset, titleInput.value, lang, { academy: academy });
        if (academy) payload.enabledLanguages = ['nl', 'de'];
      }
      var kind = document.querySelector('#el-new-kind input:checked');
      if (kind) payload.deliveryMode = kind.value;
      var res = await api('/api/elearning/expeditions', { method: 'POST', body: JSON.stringify(payload) });
      createDialog.close();
      window.location.href = Model.coursePaths(res.expedition.id).edit;
    } catch (err) {
      if (err.code === 'auth/session-changed') return;
      lockDialog(createDialog, false);
      dialogError('create', err);
      progress.textContent = '';
      confirm.textContent = origText;
      setBusy(confirm, false);
    }
  });

  var importInput = document.getElementById('el-import-json-input');
  document.getElementById('el-import-json-btn').addEventListener('click', function () { importInput.click(); });
  if (importDialog) {
    document.getElementById('el-import-cancel').addEventListener('click', function () {
      pendingImportPayload = null;
      if (Icons) Icons.closeDialogAnimated(importDialog);
      else importDialog.close();
    });
    document.getElementById('el-import-confirm').addEventListener('click', async function () {
      if (!pendingImportPayload) return;
      var btn = document.getElementById('el-import-confirm');
      if (btn.disabled) return;
      setBusy(btn, true, uiText('Importing…'));
      lockDialog(importDialog, true);
      try {
        var res = await api('/api/elearning/expeditions', { method: 'POST', body: JSON.stringify(pendingImportPayload) });
        pendingImportPayload = null;
        importDialog.close();
        toast(uiText('Imported expedition!'), 'success');
        window.location.href = Model.coursePaths(res.expedition.id).edit;
      } catch (err) {
        if (err.code === 'auth/session-changed') return;
        lockDialog(importDialog, false);
        dialogError('import', err);
        setBusy(btn, false);
        btn.textContent = uiText('Import & Open Builder');
      }
    });
    importDialog.addEventListener('close', function () {
      // A file chosen after close() but before its event already owns this dialog.
      if (importDialog.open) return;
      ++importAttempt;
      pendingImportPayload = null;
      importDialog.returnValue = '';
    });
  }
  importInput.addEventListener('change', async function () {
    var file = importInput.files && importInput.files[0];
    if (!file) return;
    var session = client.captureSession();
    var attempt = ++importAttempt;
    var summary = document.getElementById('el-import-summary');
    var confirm = document.getElementById('el-import-confirm');
    pendingImportPayload = null;
    confirm.disabled = true;
    confirm.textContent = uiText('Import & Open Builder');
    summary.textContent = uiText('Checking expedition…');
    document.getElementById('el-import-error').hidden = true;
    // A second file can arrive while the first preview is still fading out.
    importDialog.removeAttribute('data-closing');
    platformUx.showNativeDialog(importDialog, document.getElementById('el-import-json-btn'));
    try {
      var parsed = JSON.parse(await file.text());
      session.assertCurrent();
      if (attempt !== importAttempt) return;
      var checked = await api('/api/elearning/import-preview', { method: 'POST', body: JSON.stringify(parsed) });
      session.assertCurrent();
      if (attempt !== importAttempt) return;
      pendingImportPayload = parsed;
      var title = document.createElement('strong');
      title.textContent = checked.title;
      title.setAttribute('translate', 'no');
      var info = document.createElement('p');
      info.className = 'el-exp-meta';
      info.textContent = courseStructure(checked.stationCount, checked.stepCount) + ' · ' +
        checked.enabledLanguages.join(', ').toUpperCase() + uiText(' · Private draft');
      summary.replaceChildren(title, info);
      confirm.disabled = false;
    } catch (err) {
      if (attempt === importAttempt && err.code !== 'auth/session-changed') {
        summary.textContent = file.name;
        dialogError('import', err instanceof SyntaxError ? new Error(academy ? uiText('library.invalidJson') : 'This file is not valid JSON.') : err);
      }
    } finally {
      importInput.value = '';
    }
  });

  Model.enableDialogLightDismissFallback();

  retry.addEventListener('click', loadList);

  function accountChanged(user) {
    if (admin) admin.reset();
    if (teamLink) teamLink.hidden = true;
    if (folders) folders.reset();
    ++listRequest;
    ++importAttempt;
    pendingImportPayload = null;
    pendingRenameExp = null;
    if (renameDialog) {
      if (renameDialog.open) renameDialog.close();
      lockDialog(renameDialog, false);
      setBusy(document.getElementById('el-rename-confirm'), false);
      renameInput.value = '';
    }
    lockDialog(createDialog, false);
    lockDialog(importDialog, false);
    if (importDialog.open) importDialog.close();
    allExpeditions = [];
    pendingCopies.clear();
    justDuplicatedId = '';
    searchInput.value = '';
    searchInput.hidden = true;
    coverObserver.disconnect();
    coverCache.forEach(function (pending) { pending.then(URL.revokeObjectURL).catch(function () {}); });
    coverCache.clear();
    document.getElementById('el-create-progress').textContent = '';
    var createButton = document.getElementById('el-create-confirm');
    createButton.disabled = false;
    createButton.textContent = uiText('Create & Open Builder');
    pendingDeleteExp = null;
    deleteAttempt++;
    lockDialog(deleteDialog, false);
    setBusy(document.getElementById('el-delete-confirm'), false);
    if (deleteDialog.open) deleteDialog.close();
    if (createDialog.open) createDialog.close();
    grid.replaceChildren();
    if (library) grid.setAttribute('aria-busy', 'false');
    if (library) library.showHelp(false);
    if (library) library.showTrash([], api, loadList);
    document.getElementById('el-delete-dialog-msg').textContent = '';
    titleInput.value = '';
    canCreate = !academy;
    actionsEl.hidden = !user || !canCreate;
    signIn.hidden = !!user;
    retry.hidden = true;
    statusEl.textContent = user ? uiText('Loading your expeditions…') : uiText('Sign in to view your expeditions.');
    if (user) loadList();
  }
  if (auth) auth.onAuthStateChanged(accountChanged);
  else accountChanged(null);
})();
