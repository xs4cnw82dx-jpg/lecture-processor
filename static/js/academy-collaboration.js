(function () {
  'use strict';

  const doc = document;
  const ownScript = doc.currentScript;
  let popoverId = 0, qrLoading;
  const $ = id => doc.getElementById('xc-' + id);
  const { language: lang, t: uiText, number, date: formatDate } = window.Xped.i18n;
  const date = value => Number.isFinite(value) && value >= 86400 ? formatDate(value * 1000, { dateStyle: 'medium' }) : '—';
  const roles = {
    owner: uiText('workspace.role.owner'), admin: uiText('workspace.role.admin'),
    author: uiText('workspace.role.author'), edit: uiText('workspace.role.coauthor'), translate: uiText('workspace.role.translator'),
  };
  const courseId = doc.body.dataset.courseId;
  const teamPage = doc.body.dataset.academyWorkspace === 'team';
  const path = '/expedities/' + encodeURIComponent(courseId);
  let focusPerson = new URLSearchParams(location.search).get('persoon')?.trim().toLowerCase();
  const shareEndpoint = '/api/elearning/expeditions/' + encodeURIComponent(courseId) + '/sharing';
  const MAX_GROUPS = 50;
  let auth, client, workspace, sharing, identity, epoch = 0, task, loading, coverURL, teamFilter = 'all';
  // A running presentation is asked for again 30 seconds after each answer, and at most every 5 seconds on tab switches.
  const LIVE_EVERY = 30000, LIVE_AGAIN = 5000;
  let liveStatus = null, liveKey = '', liveTimer = 0, liveAsking = false, liveAskedAt = 0;
  // Every question about it has a number. An answer is drawn only when it is the newest one drawn, and
  // only when no presentation was stopped after the question was asked.
  let liveAsked = 0, liveDrawn = 0, liveStopped = 0;
  const content = $('content');

  function node(tag, value, className) {
    const item = doc.createElement(tag);
    if (value != null) item.textContent = value;
    if (className) item.className = className;
    return item;
  }
  // The shared notice and empty-state components; the icon comes from the stylesheet.
  function noticeBox(tone, text, actions = []) {
    const box = node('div', null, 'ac-notice');
    box.dataset.tone = tone;
    box.setAttribute('role', tone === 'error' ? 'alert' : 'status');
    box.append(node('p', text, 'ac-notice-text'));
    if (actions.length) {
      const row = node('div', null, 'ac-notice-actions');
      row.append(...actions);
      box.append(row);
    }
    return box;
  }
  function emptyState(title, text, actions = [], tag = 'div') {
    const box = node(tag, null, 'ac-empty');
    box.append(node('p', title, 'ac-empty-title'));
    if (text) box.append(node('p', text, 'ac-empty-text'));
    if (actions.length) {
      const row = node('div', null, 'ac-empty-actions');
      row.append(...actions);
      box.append(row);
    }
    return box;
  }
  function action(label, click, style = 'btn') {
    const button = node('button', label, style);
    button.type = 'button';
    button.addEventListener('click', click);
    return button;
  }
  function link(label, href, className) {
    const anchor = node('a', label, className);
    anchor.href = href;
    return anchor;
  }
  function userText(tag, value) {
    const item = node(tag, value);
    item.translate = false;
    return item;
  }
  function textOf(value) {
    return typeof value === 'string' ? value : value?.[lang] || value?.nl || value?.de || value?.en || '';
  }
  function isCurrent(version) { return version === epoch && identity && auth.currentUser?.uid === identity.uid; }

  // A gateway can answer with an HTML page; only a JSON body is read.
  async function readJson(response) {
    try { return await response.json(); } catch (_) { return null; }
  }
  function serverError(result) {
    return result && typeof result.error === 'string' && result.error ? uiText(result.error) : uiText('workspace.retryPrompt');
  }

  async function api(url, body, version = epoch, method = 'POST') {
    if (!isCurrent(version)) throw new Error(uiText('workspace.signInAgain'));
    const response = await client.authFetch(url, body === undefined ? {} : {
      method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const result = await readJson(response);
    if (!isCurrent(version)) throw new Error(uiText('workspace.accountChanged'));
    if (!response.ok || !result) {
      const error = new Error(serverError(result));
      error.status = response.status;
      throw error;
    }
    return result;
  }

  function state(message, options = {}) {
    $('state').hidden = false;
    const box = $('state-notice');
    box.querySelector('p').textContent = message;
    // Loading is a quiet line; everything else is a notice with its next step.
    box.className = options.busy ? 'xc-state-loading' : 'ac-notice';
    if (options.busy) delete box.dataset.tone;
    else box.dataset.tone = options.tone || 'info';
    box.setAttribute('role', options.tone === 'error' ? 'alert' : 'status');
    $('signin').hidden = !options.signin;
    $('retry').hidden = !options.retry;
    if ($('courses')) $('courses').hidden = !options.courses;
    if ($('contact')) $('contact').hidden = !options.contact;
    $('state-actions').hidden = !(options.signin || options.retry || options.courses || options.contact);
    content.setAttribute('aria-busy', String(!!options.busy));
  }
  function notice(message, undo, type = 'success') {
    const version = epoch;
    window.Xped.ux.toast(message, { type, scope: 'collaboration', action: undo ? {
      label: uiText('workspace.undo'),
      onClick: async () => {
        if (!isCurrent(version)) return;
        try {
          await undo();
          if (isCurrent(version)) notice(uiText('workspace.accessRestored'));
        } catch (error) {
          if (isCurrent(version)) notice(error.message, null, 'error');
        }
      },
    } : null });
  }
  function detail(dl, title, value) { dl.append(node('dt', title), node('dd', value)); }
  function field(label, name, type, values) {
    const group = node('label', null, 'xc-field');
    group.append(node('span', label));
    const input = node(values ? 'select' : 'input');
    input.name = name;
    if (values) values.forEach(([value, text]) => input.add(new Option(text, value)));
    else input.type = type || 'text';
    input.required = true;
    group.append(input);
    return group;
  }
  function clearDialog() {
    const frame = $('dialog');
    task = null;
    if (!frame?.open) return;
    if (frame.dataset.closing) return;
    const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced) {
      frame.close();
      return;
    }
    frame.dataset.closing = 'true';
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      delete frame.dataset.closing;
      if (frame.open) frame.close();
    };
    frame.addEventListener('transitionend', event => {
      if (event.target === frame) finish();
    }, { once: true });
    setTimeout(finish, 240);
  }
  function dialog(title, fields, submit, handle, options = {}) {
    const frame = $('dialog');
    delete frame.dataset.closing;
    $('dialog-title').textContent = title;
    showDialogError('');
    $('dialog-fields').replaceChildren(...fields);
    $('confirm').textContent = submit || '';
    $('confirm').hidden = !handle;
    $('confirm').disabled = false;
    $('confirm').className = options.danger ? 'btn danger' : 'btn primary';
    $('cancel').textContent = handle ? uiText('workspace.cancel') : uiText('workspace.close');
    task = handle;
    frame.classList.toggle('is-sheet', !!options.sheet);
    frame.classList.toggle('is-wide', !!options.wide);
    frame.showModal();
    frame.querySelectorAll('select').forEach(select => {
      select.dataset.appSelect = '';
      window.Xped.ux.enhanceNativeSelect(select);
    });
    const first = frame.querySelector('.xc-fields input:not([type=checkbox]):not([type=file]), .xc-fields .app-select-button, #xc-cancel');
    first?.focus();
  }
  function showDialogError(message) {
    const error = $('dialog-error');
    error.textContent = message;
    error.hidden = !message;
  }
  function confirmInline(button, message, run) {
    if (button.parentElement.querySelector('.xc-inline-confirm')) return;
    const pane = node('span', null, 'xc-inline-confirm');
    const original = doc.activeElement;
    pane.append(node('span', message));
    const cancel = action(uiText('workspace.cancel'), () => { pane.remove(); original?.focus(); }, 'xc-text-action');
    const confirm = action(uiText('workspace.confirm'), async () => {
      confirm.disabled = cancel.disabled = true;
      try { await run(); pane.remove(); }
      catch (error) { notice(error.message, null, 'error'); confirm.disabled = cancel.disabled = false; }
    }, 'xc-text-action is-danger');
    pane.append(cancel, confirm);
    button.after(pane);
    cancel.focus();
  }

  function safeURL(raw) {
    const url = new URL(raw, location.origin);
    if (url.origin !== location.origin || !/^\/(?:start|vertalen|expedities)\//.test(url.pathname)) throw new Error(uiText('workspace.invalidLink'));
    return url.href;
  }
  function copyField(raw, title) {
    const full = safeURL(raw);
    const group = node('div', null, 'xc-copy');
    const displayed = full.replace(/^https?:\/\//, '');
    const a = link('', full);
    a.append(node('span', displayed.slice(0,-4), 'xc-url-prefix'), node('span', displayed.slice(-4), 'xc-url-suffix'));
    a.setAttribute('aria-label', displayed);
    a.title = full;
    const copy = action(uiText('workspace.copy'), async () => {
      try {
        await navigator.clipboard.writeText(full);
        copy.textContent = '✓';
        notice(uiText('workspace.linkCopied'));
        setTimeout(() => { copy.textContent = uiText('workspace.copy'); }, 1500);
      } catch (_) {
        const input = field(uiText('workspace.copyableLink'), 'url');
        input.lastChild.value = full;
        input.lastChild.readOnly = true;
        dialog(title, [input], '', null);
        input.lastChild.select();
      }
    }, 'xc-text-action');
    copy.setAttribute('aria-label', uiText('workspace.copyLink'));
    const qr = action('QR', () => showQR(full, qr, group.classList.contains('is-inactive')), 'xc-text-action');
    qr.setAttribute('aria-haspopup', 'dialog');
    qr.setAttribute('aria-expanded', 'false');
    group.append(a, copy, qr);
    return group;
  }
  function download(blob, name) {
    const url = URL.createObjectURL(blob);
    const anchor = link('', url);
    anchor.download = name;
    doc.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  // The QR scripts are downloaded the first time someone asks for a code.
  function loadQR() {
    const load = src => new Promise((resolve, reject) => {
      const script = doc.createElement('script');
      script.onload = resolve;
      script.onerror = reject;
      script.src = src;
      doc.head.append(script);
    });
    qrLoading ||= load(ownScript.dataset.qrSrc).then(() => load(ownScript.dataset.qrHelperSrc))
      .catch(error => { qrLoading = undefined; throw error; });
    return qrLoading;
  }
  function showQR(url, trigger, inactive = false) {
    if (!window.XpedElearningQR) {
      loadQR().then(() => showQR(url, trigger, inactive), () => notice(uiText('workspace.imageFailed'), null, 'error'));
      return;
    }
    const svg = window.XpedElearningQR.createSvgElement(url);
    svg.setAttribute('aria-label', uiText('workspace.linkQRCode'));
    const image = node('div', null, 'xc-qr'); image.append(svg);
    const blob = new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml' });
    const svgButton = action(uiText('workspace.downloadSVG'), () => download(blob, 'xped-qr.svg'));
    const pngButton = action(uiText('workspace.downloadPNG'), async () => {
      const source = URL.createObjectURL(blob);
      try {
        const img = new Image(); img.src = source; await img.decode();
        const canvas = doc.createElement('canvas'); canvas.width = canvas.height = 1024;
        const ctx = canvas.getContext('2d'); ctx.imageSmoothingEnabled = false;
        ctx.drawImage(img, 0, 0, 1024, 1024);
        canvas.toBlob(file => { if (file) download(file, 'xped-qr.png'); }, 'image/png');
      } catch (_) { notice(uiText('workspace.imageFailed'), null, 'error'); }
      finally { URL.revokeObjectURL(source); }
    });
    const actions = node('div', null, 'xc-actions'); actions.append(svgButton, pngButton);
    const title = uiText('workspace.qrCode');
    const parts = inactive ? [noticeBox('warning', uiText('workspace.linkInactive')), image, actions] : [image, actions];
    if (inactive) image.classList.add('is-inactive');
    anchoredDetails(trigger, title, parts);
  }

  function anchoredDetails(trigger, title, children) {
    if (!('showPopover' in HTMLElement.prototype)) { dialog(title, children, '', null); return; }
    const previous = doc.querySelector('.xc-qr-popover:popover-open');
    if (previous) {
      const same = trigger.getAttribute('aria-controls') === previous.id;
      previous.hidePopover();
      if (same) return;
    }
    const panel = node('div', null, 'xc-qr-popover');
    panel.popover = 'auto';
    panel.id = 'xc-details-' + (++popoverId);
    panel.setAttribute('role','dialog');
    panel.setAttribute('aria-label',title);
    const close = action('×', () => panel.hidePopover(), 'xc-close');
    close.setAttribute('aria-label', uiText('workspace.close'));
    const header = node('header');
    header.append(node('strong', title), close);
    panel.append(header, ...children);
    trigger.parentElement.append(panel);
    trigger.classList.add('xc-qr-target');
    trigger.setAttribute('aria-controls', panel.id);
    trigger.setAttribute('aria-expanded', 'true');
    panel.addEventListener('beforetoggle', event => {
      if (event.newState !== 'closed') return;
      trigger.classList.remove('xc-qr-target');
      trigger.setAttribute('aria-expanded', 'false');
      trigger.removeAttribute('aria-controls');
      queueMicrotask(() => {
        if (panel.contains(doc.activeElement) || doc.activeElement === doc.body) trigger.focus();
        panel.remove();
      });
    });
    panel.showPopover();
    close.focus();
  }

  const coverIds = ['samen-op-route', 'rustmoment', 'eerste-stappen', 'wandelaar-kaart', 'brein-mascotte', 'wandelen', 'arts', 'jan', 'inge', 'esther'];
  // Names for the pictures whose shared library entry has no translation of its own.
  const coverNames = () => ({ 'wandelaar-kaart': uiText('workspace.coverMap'), 'brein-mascotte': uiText('workspace.coverBrain'),
    wandelen: uiText('workspace.coverWalking'), arts: uiText('workspace.coverDoctor') });

  async function showCover(cover) {
    const version = epoch;
    const image = $('cover-image'), figure = $('cover');
    if (!figure || !image) return;
    image.onload = null;
    image.removeAttribute('src');
    image.removeAttribute('srcset');
    image.removeAttribute('sizes');
    if (coverURL) { URL.revokeObjectURL(coverURL); coverURL = ''; }
    figure.classList.add('is-empty');
    figure.hidden = !$('cover-edit');
    if (!cover || cover.kind === 'none') return;

    const current = () => isCurrent(version) && workspace.cover === cover;
    let source;
    if (cover.kind === 'xped') {
      if (!/^\/static\/images\/xped\/[a-zA-Z0-9_.-]+$/.test(cover.staticPath || '')) return;
      // The cover box is at most 126 px tall; a size-matched WebP replaces the full illustration.
      const sources = window.XpedElearningModel?.xpedImageSources?.(cover.staticPath, { height: 126 });
      source = sources ? sources.src : cover.staticPath;
      if (sources?.srcset) {
        image.sizes = sources.sizes;
        image.srcset = sources.srcset;
      }
    } else if (cover.kind === 'asset' && cover.assetId) {
      const response = await client.authFetch('/api/elearning/expeditions/' + encodeURIComponent(courseId) + '/assets/' + encodeURIComponent(cover.assetId));
      if (!response.ok || !current()) return;
      const blob = await response.blob();
      if (!current() || !blob.type.startsWith('image/')) return;
      source = coverURL = URL.createObjectURL(blob);
    } else return;
    image.onload = () => {
      if (current()) {
        figure.classList.remove('is-empty');
        figure.hidden = false;
      }
    };
    image.src = source;
  }

  function coverDialog() {
    const courseEndpoint = '/api/academy/courses/' + encodeURIComponent(courseId);
    let previousCover = workspace.cover;
    let selected = previousCover;
    let file;
    const uploadRow = node('div', null, 'xc-cover-upload-row');
    const uploadCopy = node('div');
    const uploadTitle = node('strong', uiText('workspace.coverUpload'));
    const instructions = uiText('workspace.coverFormats');
    const uploadStatus = node('small', instructions);
    uploadStatus.setAttribute('role', 'status');
    uploadCopy.append(uploadTitle, uploadStatus);
    const fileInput = node('input', null, 'xc-cover-file-input');
    fileInput.type = 'file';
    fileInput.accept = 'image/png,image/jpeg,image/webp';
    fileInput.hidden = true;
    fileInput.id = 'xc-cover-file';
    const uploadBtn = action(uiText('workspace.coverChooseFile'), () => fileInput.click(), 'btn small');
    uploadRow.append(uploadCopy, fileInput, uploadBtn);

    const grid = node('div', null, 'xc-cover-grid');
    const choices = [];
    const updateSelection = () => {
      choices.forEach(({ btn, cover }) => {
        const active = !file && cover.kind === selected?.kind && cover.staticPath === selected.staticPath;
        btn.classList.toggle('is-selected', active);
        btn.setAttribute('aria-pressed', String(active));
      });
    };
    function addChoice(label, path) {
      const cover = { kind: path ? 'xped' : 'none', assetId: '', staticPath: path };
      const btn = action('', () => {
        file = null;
        fileInput.value = '';
        uploadStatus.textContent = instructions;
        selected = cover;
        updateSelection();
      }, 'xc-cover-choice');
      if (path) {
        const img = node('img');
        img.src = path;
        img.alt = '';
        btn.append(img);
      }
      btn.append(node('span', label));
      choices.push({ btn, cover });
      grid.append(btn);
    }
    addChoice(uiText('workspace.coverNone'), '');
    const names = coverNames();
    for (const id of coverIds) {
      const asset = window.XpedElearningModel.XPED_ASSETS.find(item => item.id === id);
      addChoice(asset.labels?.[lang] || names[id] || asset.label, asset.path);
    }
    updateSelection();

    fileInput.addEventListener('change', () => {
      const chosen = fileInput.files[0];
      if (!chosen) return;
      file = chosen;
      uploadStatus.textContent = chosen.name;
      showDialogError('');
      updateSelection();
    });

    dialog(
      uiText('workspace.coverChange'),
      [uploadRow, grid],
      uiText('workspace.save'),
      async () => {
        const version = epoch;
        if (file) {
          if (file.type && !fileInput.accept.split(',').includes(file.type)) throw new Error(instructions);
          const fd = new FormData();
          fd.append('file', file);
          const response = await client.authFetch('/api/elearning/expeditions/' + encodeURIComponent(courseId) + '/assets', { method: 'POST', body: fd });
          const data = await readJson(response);
          if (!isCurrent(version)) return;
          if (!response.ok || data?.asset?.kind !== 'image') throw new Error(serverError(data));
          selected = { kind: 'asset', assetId: data.asset.id, staticPath: '' };
          // Keep the uploaded reference for a retry if saving the cover fails.
          file = null;
        }
        let result;
        try {
          result = await api(courseEndpoint + '/cover', { cover: selected, previousCover });
        } catch (error) {
          if (error.status === 409 && isCurrent(version)) {
            const fresh = await api(courseEndpoint + '/workspace');
            workspace.cover = previousCover = fresh.cover;
            void showCover(fresh.cover).catch(() => {});
          }
          throw error;
        }
        workspace.cover = result.cover;
        void showCover(result.cover).catch(() => {});
        notice(uiText('workspace.coverSaved'));
      },
      { wide: true },
    );
  }

  // One quiet "Opgeslagen" beside a field that saves itself; an error becomes a notice with the reason.
  async function autosave(status, save) {
    const version = epoch;
    status.textContent = uiText('workspace.saving');
    status.className = 'xc-autosave';
    delete status.dataset.tone;
    status.setAttribute('role', 'status');
    try {
      await save();
      if (!isCurrent(version)) return;
      status.textContent = uiText('workspace.saved');
    } catch (error) {
      if (!isCurrent(version)) return;
      status.textContent = error.message;
      status.className = 'xc-autosave ac-notice ac-notice-inline';
      status.dataset.tone = 'error';
      status.setAttribute('role', 'alert');
    }
  }
  // One main button: a presentation is presented, anything else is edited first. The order follows the kind of
  // course only; your own presentation that runs takes the emphasis where its button stands, so nothing moves.
  function showPrimaryAction(course, arrange = false) {
    const edit = $('edit'), present = $('present');
    if (!present || course.role === 'translate') return;
    // A course that people follow on their own is not presented; your own presentation of it that still runs stays
    // reachable here until it ends.
    present.hidden = course.deliveryMode === 'elearning' && !liveStatus?.session;
    const presenting = course.deliveryMode === 'presentation';
    const main = presenting || !!liveStatus?.session;
    present.classList.toggle('is-secondary', !main);
    edit.classList.toggle('is-secondary', main);
    if (!arrange) return;
    if (presenting) edit.before(present); else present.before(edit);
  }
  function showCourseStatus(course) {
    const label = $('state-mark');
    const shareEnabled = !!course.share?.enabled;
    label.textContent = course.role === 'translate' ? roles.translate : window.Xped.i18n.courseStatus({
      shareEnabled, collectResponses: course.share?.collectResponses, hasPublished: course.hasPublished,
    })[1];
    label.classList.toggle('is-live',shareEnabled);
  }

  function showCourse() {
    const c = workspace.course, role = c.role;
    const title = c.title || uiText('workspace.course');
    $('title').textContent = title;
    doc.dispatchEvent(new CustomEvent('academy:course-title',{detail:title}));
    void showCover(workspace.cover).catch(() => { /* The course remains usable when its optional image is offline. */ });
    doc.title = title + ' · xPED Academy';
    showCourseStatus(c);
    const modules = c.modules || [], steps = modules.reduce((count, mod) => count + mod.steps, 0);
    $('count').textContent = uiText('count.stations', { count: modules.length }) + ' · ' + uiText('count.steps', { count: steps });
    if (window.XpedAcademyControls && modules.length) $('strip').append(window.XpedAcademyControls.routeStrip(modules, { size: 'regular' }));
    for (const mod of modules) {
      const item = node('li');
      const stationTitle = textOf(mod.title) || uiText('workspace.station');
      const firstStep = mod.firstStepId;
      const dest = path + '/bewerken?' + new URLSearchParams(role === 'translate' ? { modus: 'vertalen', taal: workspace.target } : firstStep ? { module: mod.id, step: firstStep } : {});
      const label = link(stationTitle, dest);
      label.translate = false;
      item.append(label, node('small', uiText('count.steps', { count: mod.steps })));
      $('stations').append(item);
    }
    if (!modules.length) $('stations').append(emptyState(uiText('workspace.emptyRoute'), uiText('workspace.emptyRouteHelp'),
      role === 'translate' ? [] : [link(uiText('workspace.edit'), path + '/bewerken', 'btn small')], 'li'));
    showPrimaryAction(c, true);
    const archive = $('archive');
    if (archive) {
      const label = () => { archive.textContent = c.archived ? uiText('library.unarchive') : uiText('library.archive'); };
      label();
      archive.addEventListener('click', async () => {
        archive.disabled = true;
        try {
          c.archived = (await api('/api/academy/courses/' + encodeURIComponent(courseId) + '/archive', { archived: !c.archived })).archived;
          label();
          notice(c.archived ? uiText('workspace.archived') : uiText('workspace.unarchived'));
        } catch (error) { notice(error.message, null, 'error'); }
        archive.disabled = false;
      });
    }
    const kinds = { elearning: uiText('kind.elearning'), presentation: uiText('kind.presentation'), hybrid: uiText('kind.hybrid') };
    const kind = kinds[c.deliveryMode] ? c.deliveryMode : 'elearning';
    const kindSelect = $('kind');
    if (!kindSelect) detail($('meta'), uiText('kind.label'), kinds[kind]);
    else {
      kindSelect.value = kind;
      window.Xped.ux.enhanceNativeSelect(kindSelect);
      kindSelect.addEventListener('change', async () => {
        const before = c.deliveryMode;
        try {
          c.deliveryMode = (await api('/api/academy/courses/' + encodeURIComponent(courseId) + '/kind', { deliveryMode: kindSelect.value })).deliveryMode;
          showPrimaryAction(c, true);
          notice(uiText('library.kindSaved'));
        } catch (error) {
          kindSelect.value = before || 'elearning';
          window.Xped.ux.refreshEnhancedSelect(kindSelect);
          notice(error.message, null, 'error');
        }
      });
    }
    detail($('meta'), uiText('workspace.yourRole'), roles[role]);
    detail($('meta'), uiText('workspace.contentLanguage'), (c.defaultLanguage || 'nl').toUpperCase());
    detail($('meta'), uiText('workspace.updated'), date(c.updated_at));
    const translationURL = path + '/bewerken?modus=vertalen&taal=' + encodeURIComponent(workspace.target);
    $('translate').href = translationURL;
    if (role === 'translate') $('edit').href = translationURL;
    $('translation-heading').textContent = uiText('workspace.translationInto', { language: workspace.target.toUpperCase() });
    const coverage = workspace.coverage[workspace.target] || { translated: 0, total: workspace.translations.length };
    $('coverage').textContent = uiText('count.translated', { count: coverage.total, ready: number(coverage.translated) });
    const deadline = $('deadline');
    if (deadline) {
      deadline.value = workspace.dueDate || '';
      // A target date lies ahead; an earlier saved date stays visible until it is changed.
      const today = new Date();
      const iso = [today.getFullYear(), String(today.getMonth() + 1).padStart(2, '0'), String(today.getDate()).padStart(2, '0')].join('-');
      deadline.min = workspace.dueDate && workspace.dueDate < iso ? workspace.dueDate : iso;
      window.Xped.i18n.localizeCalendars($('deadline-form'));
      $('deadline-form').addEventListener('submit', event => event.preventDefault());
      // The date saves itself, like the other settings on this page.
      deadline.addEventListener('change', () => autosave($('deadline-status'), async () => {
        if (deadline.value && deadline.value < iso) throw new Error(uiText('workspace.deadlinePast'));
        const result = await api('/api/academy/courses/' + encodeURIComponent(courseId) + '/translation-date',
          {language: workspace.target, date: deadline.value || null});
        workspace.dueDate = result.dueDate;
      }));
    } else if (workspace.dueDate) {
      const note = $('deadline-label');
      const time = node('time', window.Xped.i18n.date(new Date(workspace.dueDate + 'T12:00:00'), {dateStyle:'long'}));
      time.dateTime = workspace.dueDate;
      note.append(uiText('workspace.deadline') + ' · ', time);
      note.hidden = false;
    }
    $('review-only').addEventListener('change', showTranslations);
    showTranslations();
    if ($('pause')) {
      $('pause').addEventListener('submit', event => event.preventDefault());
      // The note saves itself when the field is left, like the other settings on this page.
      $('paused-message').addEventListener('change', () => autosave($('pause-status'), async () => {
        const result = await api(shareEndpoint, { action: 'update_public', pausedMessage: $('paused-message').value });
        if (sharing) sharing.share = result.share;
      }));
    }
    showView();
  }
  function showTranslations() {
    const rows = workspace.translations.filter(row => !$('review-only').checked || row.status !== 'translated');
    const list = $('translation-rows'); list.replaceChildren();
    if (!rows.length) { list.append(emptyState(uiText('workspace.translationsUpToDate'), uiText('workspace.translationsUpToDateHelp'))); return; }
    const sourceLang = (workspace.course.defaultLanguage || 'nl').toUpperCase();
    const targetLang = (workspace.target || 'de').toUpperCase();
    const card = node('div', null, 'xc-translation-card');
    const table = node('table', null, 'xc-translation-table');
    const headRow = table.createTHead().insertRow();
    const colLabels = [
      uiText('workspace.sourceLang', { language: sourceLang }),
      uiText('workspace.targetLang', { language: targetLang }),
      'Status',
      uiText('workspace.actions'),
    ];
    for (const label of colLabels) {
      const th = node('th', label);
      th.scope = 'col';
      headRow.append(th);
    }
    const tbody = table.createTBody();
    for (const row of rows) {
      const tr = tbody.insertRow();
      tr.className = 'xc-translation-row';
      const srcCell = tr.insertCell();
      srcCell.className = 'xc-tr-source';
      srcCell.dataset.column = colLabels[0];
      srcCell.append(userText('p', row.source || row.nl || '—'));

      const tgtCell = tr.insertCell();
      tgtCell.className = 'xc-tr-target';
      tgtCell.dataset.column = colLabels[1];
      if (row.target) {
        tgtCell.append(userText('p', row.target));
      } else {
        tgtCell.append(node('span', uiText('workspace.notTranslatedYet'), 'xc-tr-empty'));
      }

      const statusCell = tr.insertCell();
      statusCell.className = 'xc-tr-status';
      statusCell.dataset.column = colLabels[2];
      const statusText = row.status === 'needs_review'
        ? uiText('workspace.needsReview')
        : row.status === 'untranslated'
          ? uiText('workspace.missing')
          : uiText('workspace.translated');
      const statusClass = row.status === 'needs_review'
        ? 'is-review'
        : row.status === 'untranslated'
          ? 'is-missing'
          : 'is-done';
      statusCell.append(node('span', statusText, 'xc-tr-pill ' + statusClass));

      const actionCell = tr.insertCell();
      actionCell.className = 'xc-translation-action';
      actionCell.dataset.column = colLabels[3];
      const params = new URLSearchParams({ modus: 'vertalen', taal: workspace.target, filter: 'alle', veld: row.key, tab: 'vertalingen' });
      const edit = link(row.status === 'needs_review' ? uiText('workspace.review') : uiText('workspace.edit'), path + '/bewerken?' + params, 'btn small xc-tr-edit-btn');
      edit.setAttribute('aria-label', edit.textContent + ' · ' + (row.source || row.nl || row.target).slice(0, 70));
      actionCell.append(edit);
    }
    card.append(table);
    list.append(card);
  }
  function showView() {
    if (teamPage || !workspace) return;
    const anchors = [...content.querySelectorAll('[data-view]')];
    const selected = anchors.find(a => a.hash === location.hash) || anchors.find(a => a.dataset.view === (workspace.course.role === 'translate' ? 'vertalingen' : 'overzicht'));
    for (const a of anchors) {
      const active = a === selected;
      if (active) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
      $(a.dataset.view).hidden = !active;
    }
    // Keep the originating course tab on ordinary links, including open in a new tab.
    for (const link of content.querySelectorAll('a[href]')) {
      const destination = new URL(link.href);
      if (destination.origin !== location.origin || destination.pathname !== path + '/bewerken') continue;
      destination.searchParams.set('tab', selected.dataset.view);
      link.href = destination.href;
    }
    if (['delen', 'instellingen'].includes(selected.dataset.view)) void loadSharing();
  }
  async function loadSharing(refresh = false) {
    if (sharing && !refresh) return;
    if (loading) return loading;
    const version = epoch;
    loading = (async () => {
      try {
        const result = await api(shareEndpoint);
        if (!isCurrent(version)) return;
        sharing = result;
        showSharing();
      } catch (error) {
        if (isCurrent(version)) {
          window.Xped.ux.toast(error.message, { type: 'error', scope: 'collaboration',
            action: { label: uiText('workspace.retry'), onClick: () => { if (isCurrent(version)) loadSharing(true); } },
          });
        }
      } finally { if (isCurrent(version)) loading = null; }
    })();
    return loading;
  }
  function showSharing() {
    const data = sharing.share;
    const host = $('learner-link'); host.replaceChildren();
    if (data.token) {
      const copyEl = copyField('/start/' + encodeURIComponent(data.token), uiText('workspace.learnerLink'));
      copyEl.classList.toggle('is-inactive', !data.enabled);
      host.append(copyEl);
      // A switched-off link can still be copied, but it says plainly that it does not work yet.
      if (!data.enabled) host.append(noticeBox('warning', uiText('workspace.linkInactive')));
    }
    if (!$('sharing-settings')) return;
    $('paused-message').value = data.pausedMessage || '';
    $('response-dependency').hidden = !!data.collectResponses;
    for (const input of $('sharing-settings').querySelectorAll('[data-xc-setting]')) {
      input.checked = !!data[input.name];
      input.disabled = !data.collectResponses && !!input.closest('#xc-response-options');
      if (input.disabled) input.setAttribute('aria-describedby','xc-response-dependency');
      else input.removeAttribute('aria-describedby');
      input.onchange = async () => {
        // Switching the link on puts the expedition live; the first time, the author confirms that.
        if (input.name === 'enabled' && input.checked && !workspace.course.hasPublished && !input.dataset.confirmed) {
          input.checked = false;
          dialog(uiText('workspace.publishTitle'), [node('p', uiText('workspace.publishHelp'))], uiText('workspace.publishConfirm'), async () => {
            input.dataset.confirmed = 'true';
            input.checked = true;
            await input.onchange();
          });
          return;
        }
        delete input.dataset.confirmed;
        const controls = $('sharing-settings');
        controls.disabled = true;
        const version = epoch;
        try {
          const result = await api(shareEndpoint, { action: 'update_public', [input.name]: input.checked });
          if (!isCurrent(version)) return;
          sharing.share = result.share; workspace.course.share = result.share;
          if (result.share.enabled) workspace.course.hasPublished = true;
          showCourseStatus(workspace.course);
          $('sharing-status').textContent = uiText('workspace.saved');
        } catch (error) { if (isCurrent(version)) notice(error.message, null, 'error'); }
        finally { if (isCurrent(version)) { controls.disabled = false; showSharing(); } }
      };
    }
    const groupsHost = $('groups'), groupsCount = $('groups-count'), addGroupBtn = $('add-group');
    if (groupsHost) {
      const allGroups = Array.isArray(data.groups) ? data.groups : [];
      // Archived and merged groups stay in the results; the results page brings them back.
      const groups = allGroups.filter(group => !group.archived && !group.mergedInto);
      if (groupsCount) groupsCount.textContent = uiText('workspace.groupsCount', { count: groups.length, max: MAX_GROUPS });
      if (addGroupBtn) {
        addGroupBtn.disabled = groups.length >= MAX_GROUPS;
        addGroupBtn.title = groups.length >= MAX_GROUPS ? uiText('workspace.groupsLimitReached') : '';
      }
      groupsHost.replaceChildren();
      if (!groups.length) {
        groupsHost.append(emptyState(uiText('workspace.noGroupsTitle'), uiText('workspace.noGroupsYet'), [], 'li'));
      } else {
        groups.forEach((group, index) => {
          const row = node('li', null, 'xc-group-item');
          const info = node('div', null, 'xc-group-info');
          const dot = node('span', null, 'xc-group-dot');
          dot.dataset.groupTone = String(index % 4);
          dot.setAttribute('aria-hidden', 'true');
          const meta = node('span', null, 'xc-person-info');
          meta.append(userText('strong', group.name), node('small', '?cohort=' + group.slug));
          info.append(dot, meta);
          row.append(info);
          if (data.token) {
            const groupLink = copyField(
              '/start/' + encodeURIComponent(data.token) + '?cohort=' + encodeURIComponent(group.slug),
              group.name,
            );
            groupLink.classList.toggle('is-inactive', !data.enabled);
            row.append(groupLink);
          }
          const rowActions = node('div', null, 'xc-group-actions');
          const resultsLink = link(
            uiText('workspace.results'),
            path + '/resultaten?cohort=' + encodeURIComponent(group.slug),
            'xc-text-action',
          );
          const editBtn = action(uiText('workspace.edit'), () => groupDialog(group), 'xc-text-action');
          const removeBtn = action(
            uiText('workspace.remove'),
            () => confirmInline(removeBtn, uiText('workspace.confirmRemoveGroup'), () => saveGroups(
              { remove: group.slug, previous: group },
              uiText('workspace.groupRemoved'),
            )),
            'xc-text-action is-danger',
          );
          rowActions.append(resultsLink, editBtn, removeBtn);
          row.append(rowActions);
          groupsHost.append(row);
        });
      }
    }
    const members = $('members'), grants = $('grants');
    members.replaceChildren(); grants.replaceChildren();
    for (const member of sharing.members) {
      const row = node('li'), info = node('span', null, 'xc-person-info');
      info.append(userText('strong', member.email), node('small', roles[member.role]));
      row.append(info, action(uiText('workspace.changeRole'), () => memberDialog(member), 'xc-text-action'));
      const remove = action(uiText('workspace.remove'), () => confirmInline(remove, uiText('workspace.confirmRemoveAccess'), () => revoke('member', member)), 'xc-text-action is-danger');
      row.append(remove); members.append(row);
    }
    for (const grant of sharing.grants) {
      const row = node('li'), info = node('span', null, 'xc-person-info');
      info.append(userText('strong', grant.label || uiText('workspace.translatorLink')), node('small', grant.targetLanguage.toUpperCase() + ' · ' + uiText('workspace.createdAt', { date: date(grant.createdAt) }) + ' · ' + (grant.lastOpenedAt ? uiText('workspace.openedAt', { date: date(grant.lastOpenedAt) }) : uiText('workspace.neverOpened'))));
      row.append(info, copyField(grant.urlPath, uiText('workspace.translatorLink')));
      const remove = action(uiText('workspace.revoke'), () => confirmInline(remove, uiText('workspace.confirmRevokeLink'), () => revoke('grant', grant)), 'xc-text-action is-danger');
      row.append(remove); grants.append(row);
    }
    if (!members.children.length) members.append(emptyState(uiText('workspace.onlyYou'), uiText('workspace.onlyYouHelp'), [], 'li'));
    if (!grants.children.length) grants.append(emptyState(uiText('workspace.noTranslatorLinks'), uiText('workspace.noTranslatorLinksHelp'), [], 'li'));
  }
  async function revoke(kind, target) {
    const member = kind === 'member';
    const data = member ? { action: 'remove_member', email: target.email } : { action: 'revoke_grant', grantId: target.id };
    const result = await api(shareEndpoint, data);
    await loadSharing(true);
    notice(member ? uiText('workspace.memberRemoved') : uiText('workspace.linkRevoked'), result.undo ? async () => {
      await api(shareEndpoint, { ...data, action: member ? 'restore_member' : 'restore_grant', undo: result.undo });
      await loadSharing(true);
    } : null);
  }
  function memberDialog(member) {
    const email = field(uiText('workspace.email'), 'email', 'email');
    const role = field(uiText('workspace.role'), 'role', null, [['edit', roles.edit], ['translate', roles.translate]]);
    if (member) { email.lastChild.value = member.email; email.lastChild.readOnly = true; role.lastChild.value = member.role; }
    dialog(member ? uiText('workspace.changeRole') : uiText('workspace.addMember'), [email, role], uiText('workspace.save'), async data => {
      await api(shareEndpoint, { action: 'add_member', email: data.get('email'), role: data.get('role') });
      await loadSharing(true); notice(uiText('workspace.accessSaved'));
    });
  }
  function grantDialog() {
    const name = field(uiText('workspace.recipient'), 'name');
    const select = field(uiText('workspace.targetLanguage'), 'target', null, [['de','Deutsch'],['nl','Nederlands']]);
    dialog(uiText('workspace.createTranslatorLink'), [name, select], uiText('workspace.createLink'), async data => {
      await api(shareEndpoint, { action: 'create_grant', role: 'translate', targetLanguage: data.get('target'), label: data.get('name') });
      await loadSharing(true); notice(uiText('workspace.translatorLinkCreated'));
    });
  }
  async function saveGroups(change, successMessage, autoCollect = false) {
    const payload = { action: 'update_public', groupChange: change };
    if (autoCollect && !sharing?.share?.collectResponses) payload.collectResponses = true;
    const result = await api(shareEndpoint, payload);
    sharing.share = result.share;
    workspace.course.share = result.share;
    showCourseStatus(workspace.course);
    showSharing();
    notice(successMessage);
  }
  function groupDialog(existing) {
    const current = Array.isArray(sharing?.share?.groups) ? sharing.share.groups : [];
    if (!existing && current.length >= MAX_GROUPS) {
      notice(uiText('workspace.groupsLimitReached'), null, 'error');
      return;
    }
    const nameField = field(uiText('workspace.groupName'), 'name', 'text');
    const nameInput = nameField.lastChild;
    nameInput.maxLength = 40;
    nameInput.placeholder = uiText('workspace.groupNamePlaceholder');
    if (existing) nameInput.value = existing.name || '';
    const help = node('p', existing ? uiText('workspace.groupRenameHint') : uiText('workspace.groupCreateHint'), 'xc-dialog-hint');
    dialog(
      existing ? uiText('workspace.editGroup') : uiText('workspace.addGroup'),
      [nameField, help],
      uiText('workspace.save'),
      async data => {
        const cleaned = String(data.get('name') || '').trim();
        if (!cleaned) throw new Error(uiText('workspace.groupNameRequired'));
        const change = existing
          ? { update: { slug: existing.slug, field: 'name', previous: existing.name, value: cleaned } }
          : { add: cleaned };
        await saveGroups(change, existing ? uiText('workspace.groupUpdated') : uiText('workspace.groupAdded'), !existing);
      },
    );
  }
  function rotateDialog() {
    const title = workspace.course.title;
    const confirmation = field(uiText('workspace.typeCourseTitle'), 'title');
    dialog(uiText('workspace.renewLink'), [node('p', uiText('workspace.renewHelp')), userText('strong', title), confirmation], uiText('workspace.renewAction'), async data => {
      if (data.get('title') !== title) throw new Error(uiText('workspace.titleMismatch'));
      await api(shareEndpoint, { action: 'update_public', rotateToken: true, confirmTitle: title });
      await loadSharing(true); notice(uiText('workspace.learnerLinkCreated'));
    }, { danger: true });
  }

  function trashDialog() {
    const title = workspace.course.title || uiText('workspace.course');
    dialog(uiText('workspace.trashTitle'), [userText('strong', title), node('p', uiText('workspace.trashHelp'))], uiText('workspace.trashMove'), async () => {
      await api('/api/academy/courses/' + encodeURIComponent(courseId) + '/trash', {});
      // The library offers the way back.
      try { sessionStorage.setItem('xped-trashed', JSON.stringify({ id: courseId, title })); } catch { /* The trash list still shows it. */ }
      location.assign('/expedities');
    }, { danger: true });
  }

  function applyTeamSnapshot(result) {
    if (!result || !Array.isArray(result.people)) return false;
    workspace = {
      ...workspace,
      people: result.people,
      courses: Array.isArray(result.courses) ? result.courses : workspace.courses,
      profilesAvailable: result.profilesAvailable !== undefined ? result.profilesAvailable : workspace.profilesAvailable,
    };
    showTeam();
    return true;
  }

  function teamDialog() {
    const email = field(uiText('workspace.email'), 'email', 'email');
    const nameField = field(uiText('workspace.displayNameOptional'), 'name', 'text');
    nameField.lastChild.required = false;
    nameField.lastChild.maxLength = 80;
    nameField.lastChild.placeholder = uiText('workspace.displayNamePlaceholder');
    const role = field(uiText('workspace.role'), 'role', null, [['author',roles.author], ['edit',roles.edit], ['translate',roles.translate]]);
    const selection = node('fieldset', null, 'xc-course-checks');
    selection.append(node('legend', uiText('workspace.courses')));
    const note = node('p');
    selection.append(note);
    const update = () => {
      note.textContent = role.querySelector('select').value === 'author' ? uiText('workspace.authorHelp') : uiText('workspace.selectCourses');
    };
    role.lastChild.addEventListener('change', update); update();
    for (const course of workspace.courses) {
      const label = node('label', null, 'xc-check');
      const checkbox = node('input'); checkbox.type = 'checkbox'; checkbox.name = 'courses'; checkbox.value = course.id;
      label.append(checkbox, userText('span', course.title)); selection.append(label);
    }
    dialog(uiText('workspace.inviteMember'), [email, nameField, role, selection], uiText('workspace.grantAccess'), async data => {
      const courses = data.getAll('courses');
      if (!courses.length && data.get('role') !== 'author') throw new Error(uiText('workspace.chooseOneCourse'));
      const res = await api('/api/academy/team/invitations', {
        email: data.get('email'),
        name: String(data.get('name') || '').trim(),
        role: data.get('role'),
        courses,
        includeSnapshot: true,
      });
      if (!applyTeamSnapshot(res)) await refreshTeam();
      notice(uiText('workspace.accessGranted'));
    }, { sheet: true });
  }
  async function refreshTeam() {
    const updated = await api('/api/academy/team');
    workspace = updated; showTeam();
  }
  const AVATAR_TONES = ['mint', 'blue', 'amber', 'coral', 'navy'];
  function defaultInitials(name, email) {
    if (window.XpedAcademyControls?.initials) return window.XpedAcademyControls.initials(name, email);
    return (name || email || '?').split(/[\s.@_-]+/).filter(Boolean).slice(0, 2).map(w => w.charAt(0)).join('').toUpperCase() || '?';
  }
  function primaryRoleOf(person) {
    if (person.admin) return 'admin';
    if (person.author) return 'author';
    return person.courses[0]?.role === 'translate' ? 'translate' : 'edit';
  }

  function editTeamMemberDialog(person, presetRole) {
    const previewRow = node('div', null, 'xc-avatar-preview-row');
    const previewAvatar = node('span', person.avatarInitials || defaultInitials(person.name, person.email), 'xc-avatar is-lg');
    previewAvatar.dataset.avatarTone = person.avatarTone || 'mint';
    previewAvatar.setAttribute('aria-hidden', 'true');
    const previewInfo = node('div', null, 'xc-person-info');
    const previewName = userText('strong', person.name || person.email);
    const previewEmail = userText('small', person.email);
    previewInfo.append(previewName, previewEmail);
    previewRow.append(previewAvatar, previewInfo);

    const nameField = field(uiText('workspace.displayName'), 'name', 'text');
    const nameInput = nameField.lastChild;
    nameInput.required = false;
    nameInput.maxLength = 80;
    nameInput.value = person.name || '';
    nameInput.placeholder = person.email;

    const initialsField = field(uiText('workspace.avatarInitials'), 'avatarInitials', 'text');
    const initialsInput = initialsField.lastChild;
    initialsInput.required = false;
    initialsInput.maxLength = 2;
    initialsInput.value = person.avatarInitials || '';
    initialsInput.placeholder = defaultInitials(person.name, person.email);

    const toneFieldset = node('fieldset', null, 'xc-tone-picker');
    toneFieldset.append(node('legend', uiText('workspace.avatarColor')));
    const toneList = node('div', null, 'xc-tone-swatches');
    const currentTone = AVATAR_TONES.includes(person.avatarTone) ? person.avatarTone : 'mint';
    const toneLabels = {
      mint: uiText('workspace.tone.mint'),
      blue: uiText('workspace.tone.blue'),
      amber: uiText('workspace.tone.amber'),
      coral: uiText('workspace.tone.coral'),
      navy: uiText('workspace.tone.navy'),
    };
    AVATAR_TONES.forEach(tone => {
      const opt = node('label', null, 'xc-tone-option');
      const radio = node('input', null, 'sr-only');
      radio.type = 'radio';
      radio.name = 'avatarTone';
      radio.value = tone;
      radio.checked = tone === currentTone;
      const swatch = node('span', null, 'xc-tone-swatch');
      swatch.dataset.avatarTone = tone;
      swatch.title = toneLabels[tone];
      const sr = node('span', toneLabels[tone], 'sr-only');
      radio.addEventListener('change', () => {
        if (radio.checked) previewAvatar.dataset.avatarTone = tone;
      });
      opt.append(radio, swatch, sr);
      toneList.append(opt);
    });
    toneFieldset.append(toneList);

    const syncPreview = () => {
      const n = nameInput.value.trim();
      const ini = initialsInput.value.trim().toUpperCase().slice(0, 2);
      previewName.textContent = n || person.email;
      const fallbackIni = defaultInitials(n, person.email);
      initialsInput.placeholder = fallbackIni;
      previewAvatar.textContent = ini || fallbackIni;
    };
    nameInput.addEventListener('input', syncPreview);
    initialsInput.addEventListener('input', syncPreview);

    const fields = [previewRow, nameField, initialsField, toneFieldset];
    if (!person.admin) {
      const currentRole = presetRole || primaryRoleOf(person);
      const role = field(uiText('workspace.role'), 'role', null, [['author', roles.author], ['edit', roles.edit], ['translate', roles.translate]]);
      role.lastChild.value = currentRole;
      const selection = node('fieldset', null, 'xc-course-checks');
      selection.append(node('legend', uiText('workspace.courses')));
      const note = node('p');
      selection.append(note);
      const updateNote = () => {
        note.textContent = role.querySelector('select').value === 'author' ? uiText('workspace.authorHelp') : uiText('workspace.selectCourses');
      };
      role.lastChild.addEventListener('change', updateNote);
      updateNote();
      const assignedIds = new Set(person.courses.map(c => c.id));
      for (const course of workspace.courses) {
        const label = node('label', null, 'xc-check');
        const checkbox = node('input');
        checkbox.type = 'checkbox';
        checkbox.name = 'courses';
        checkbox.value = course.id;
        checkbox.checked = assignedIds.has(course.id);
        label.append(checkbox, userText('span', course.title));
        selection.append(label);
      }
      fields.push(role, selection);
    }

    dialog(uiText('workspace.editMember'), fields, uiText('workspace.save'), async data => {
      const payload = {
        email: person.email,
        name: String(data.get('name') || '').trim(),
        avatarInitials: String(data.get('avatarInitials') || '').trim().toUpperCase(),
        avatarTone: String(data.get('avatarTone') || currentTone),
      };
      if (!person.admin) {
        const chosenRole = String(data.get('role') || 'edit');
        const chosenCourses = data.getAll('courses');
        if (!chosenCourses.length && chosenRole !== 'author') {
          throw new Error(uiText('workspace.chooseOneCourse'));
        }
        payload.role = chosenRole;
        payload.courses = chosenCourses;
      }
      const res = await api('/api/academy/team/member/update', payload);
      if (!applyTeamSnapshot(res)) await refreshTeam();
      notice(uiText('workspace.memberUpdated'));
    }, { sheet: true });
  }

  function openRoleMenu(trigger, person) {
    const previous = doc.querySelector('.xc-role-menu:popover-open');
    if (previous) {
      const same = trigger.getAttribute('aria-controls') === previous.id;
      previous.hidePopover();
      if (same) return;
    }
    if (!('showPopover' in HTMLElement.prototype)) {
      editTeamMemberDialog(person);
      return;
    }
    const currentRole = primaryRoleOf(person);
    const menu = node('div', null, 'xc-role-menu');
    menu.popover = 'auto';
    menu.id = 'xc-role-menu-' + (++popoverId);
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', uiText('workspace.changeRole') + ' · ' + (person.name || person.email));

    const options = [
      ['author', roles.author, uiText('workspace.roleDesc.author')],
      ['edit', roles.edit, uiText('workspace.roleDesc.edit')],
      ['translate', roles.translate, uiText('workspace.roleDesc.translate')],
    ];
    for (const [value, label, desc] of options) {
      const item = node('button', null, 'xc-role-option' + (value === currentRole ? ' is-selected' : ''));
      item.type = 'button';
      item.setAttribute('role', 'menuitemradio');
      item.setAttribute('aria-checked', String(value === currentRole));
      const textWrap = node('span', null, 'xc-role-option-copy');
      textWrap.append(node('strong', label), node('small', desc));
      const mark = node('span', value === currentRole ? '✓' : '', 'xc-role-check');
      mark.setAttribute('aria-hidden', 'true');
      item.append(textWrap, mark);
      item.addEventListener('click', async () => {
        menu.hidePopover();
        if (value === currentRole) return;
        const courseIds = person.courses.map(c => c.id);
        if (value !== 'author' && !courseIds.length) {
          editTeamMemberDialog(person, value);
          return;
        }
        trigger.disabled = true;
        trigger.setAttribute('aria-busy', 'true');
        try {
          const res = await api('/api/academy/team/member/update', {
            email: person.email,
            role: value,
            courses: courseIds,
          });
          if (!applyTeamSnapshot(res)) await refreshTeam();
          notice(uiText('workspace.roleUpdated'));
        } catch (error) {
          notice(error.message, null, 'error');
          trigger.disabled = false;
          trigger.removeAttribute('aria-busy');
        }
      });
      menu.append(item);
    }

    trigger.parentElement.append(menu);
    trigger.classList.add('xc-role-anchor-active');
    trigger.setAttribute('aria-controls', menu.id);
    trigger.setAttribute('aria-expanded', 'true');
    menu.addEventListener('beforetoggle', event => {
      if (event.newState !== 'closed') return;
      trigger.classList.remove('xc-role-anchor-active');
      trigger.setAttribute('aria-expanded', 'false');
      trigger.removeAttribute('aria-controls');
      queueMicrotask(() => {
        if (menu.contains(doc.activeElement) || doc.activeElement === doc.body) trigger.focus();
        menu.remove();
      });
    });
    menu.showPopover();
    (menu.querySelector('.is-selected') || menu.querySelector('button'))?.focus();
  }

  function showTeam() {
    const people = workspace.people;
    const isActivePerson = person => !!(person.active || person.admin);
    const activeCount = people.filter(isActivePerson).length;
    const invitedCount = people.length - activeCount;
    $('team-count').textContent = uiText('workspace.people', { count: people.length });

    const filters = node('div', null, 'xc-team-filters');
    filters.setAttribute('role', 'group');
    filters.setAttribute('aria-label', uiText('workspace.filterByStatus'));
    [
      ['all', uiText('workspace.filterAll'), people.length],
      ['active', uiText('workspace.active'), activeCount],
      ['invited', uiText('workspace.invited'), invitedCount],
    ].forEach(([key, label, count]) => {
      const btn = action('', () => {
        teamFilter = key;
        showTeam();
      }, 'xc-filter-pill' + (teamFilter === key ? ' is-active' : ''));
      btn.setAttribute('aria-pressed', String(teamFilter === key));
      btn.append(node('span', label), node('span', number(count), 'xc-filter-count'));
      filters.append(btn);
    });

    const filteredPeople = people.filter(person => {
      if (teamFilter === 'active') return isActivePerson(person);
      if (teamFilter === 'invited') return !isActivePerson(person);
      return true;
    });

    const table = node('table', null, 'xc-team-table');
    const head = table.createTHead().insertRow();
    const labels = [uiText('workspace.person'), uiText('workspace.role'), uiText('workspace.courses'), uiText('workspace.lastSignIn'), 'Status', uiText('workspace.actions')];
    for (const label of labels) { const th = node('th', label); th.scope = 'col'; head.append(th); }
    const tbody = table.createTBody();
    const sorted = filteredPeople.slice().sort((a,b) => (b.admin || false) - (a.admin || false) || a.email.localeCompare(b.email,lang));
    if (!sorted.length) {
      const emptyRow = tbody.insertRow();
      const emptyCell = emptyRow.insertCell();
      emptyCell.colSpan = labels.length;
      emptyCell.className = 'xc-team-empty-cell';
      emptyCell.textContent = uiText('workspace.noPeopleInFilter');
    }
    for (const person of sorted) {
      const row = tbody.insertRow(), first = row.insertCell();
      if (focusPerson && [person.email, person.name].some(value => value && value.trim().toLowerCase() === focusPerson)) { row.classList.add('is-selected'); row.tabIndex = -1; }
      const idBtn = action('', () => editTeamMemberDialog(person), 'xc-identity-btn');
      idBtn.setAttribute('aria-label', uiText('workspace.edit') + ' · ' + (person.name || person.email));
      const avatarText = person.avatarInitials || defaultInitials(person.name, person.email);
      const avatar = node('span', avatarText, 'xc-avatar');
      avatar.dataset.avatarTone = AVATAR_TONES.includes(person.avatarTone) ? person.avatarTone : 'mint';
      avatar.setAttribute('aria-hidden','true'); const info = node('span', null, 'xc-person-info');
      if (person.name) info.append(userText('strong', person.name), userText('small', person.email)); else info.append(userText('strong', person.email));
      idBtn.append(avatar, info); first.append(idBtn);

      const roleCell = row.insertCell();
      if (person.admin) {
        roleCell.append(node('span', roles.admin, 'xc-role-static'));
      } else {
        const roleBtn = action('', event => openRoleMenu(event.currentTarget, person), 'xc-role-trigger');
        // The same role name as in the edit panel.
        roleBtn.append(node('span', roles[primaryRoleOf(person)]));
        roleBtn.setAttribute('aria-haspopup', 'menu');
        roleBtn.setAttribute('aria-expanded', 'false');
        roleBtn.setAttribute('aria-label', uiText('workspace.changeRole') + ' · ' + (person.name || person.email));
        roleCell.append(roleBtn);
      }

      const courses = row.insertCell();
      if (person.courses.length) {
        const courseCountLabel = uiText('count.courses', { count: person.courses.length });
        const showCourses = action(courseCountLabel, event => {
          const list = node('ul', null, 'xc-course-list'); person.courses.forEach(course => {
            const li = node('li'), anchor = link(course.title, '/expedities/' + encodeURIComponent(course.id));
            anchor.translate = false; li.append(anchor, node('small', roles[course.role])); list.append(li);
          });
          anchoredDetails(event.currentTarget, person.name || person.email, [list]);
        }, 'xc-courses-chip');
        showCourses.setAttribute('aria-haspopup','dialog');
        showCourses.setAttribute('aria-expanded','false');
        showCourses.setAttribute('aria-label',uiText('workspace.personCourses', { person: person.name || person.email, total: number(person.courses.length) }));
        courses.append(showCourses);
      } else courses.textContent = '0';

      row.insertCell().textContent = date(person.lastSignIn);

      let stateLabel, stateClass = 'xc-person-state';
      if (isActivePerson(person)) {
        stateLabel = uiText('workspace.active');
        stateClass += ' is-active';
      } else if (person.accountCreated) {
        stateLabel = uiText('workspace.awaitingVerification');
        stateClass += ' is-pending';
      } else if (workspace.profilesAvailable === false) {
        stateLabel = uiText('workspace.unknown');
      } else {
        stateLabel = uiText('workspace.invited');
      }
      row.insertCell().append(node('span', stateLabel, stateClass));

      const actions = row.insertCell();
      actions.className = 'xc-team-actions';
      const actionWrap = node('div', null, 'xc-team-actions-inner');
      const editBtn = action(uiText('workspace.edit'), () => editTeamMemberDialog(person), 'btn small');
      editBtn.setAttribute('aria-label', uiText('workspace.edit') + ' · ' + (person.name || person.email));
      actionWrap.append(editBtn);
      if (!person.admin) {
        const deleteBtn = action(uiText('workspace.remove'), () => confirmInline(deleteBtn, uiText('workspace.confirmDeleteMember'), async () => {
          const res = await api('/api/academy/team/member/delete', { email: person.email });
          if (!applyTeamSnapshot(res)) await refreshTeam();
          notice(uiText('workspace.memberDeleted'));
        }), 'btn small danger');
        deleteBtn.setAttribute('aria-label', uiText('workspace.remove') + ' · ' + (person.name || person.email));
        actionWrap.append(deleteBtn);
      }
      actions.append(actionWrap);
      [...row.cells].forEach((cell, i) => { cell.dataset.column = labels[i]; });
    }
    const card = node('div', null, 'xc-team-card');
    card.append(table);
    $('team-list').replaceChildren(filters, card);
    if (focusPerson) { table.querySelector('.is-selected')?.focus(); focusPerson = ''; }
  }
  // Whether a presentation of this course runs now, as the server knows it: on any device, and also when it
  // ended elsewhere. The first answer comes with the page; only who may present asks again.
  function canAskLive() { return !teamPage && !!workspace && !!$('present'); }
  async function askLive(version = epoch) {
    const asked = ++liveAsked;
    liveAskedAt = Date.now();
    const result = await api('/api/elearning/expeditions/' + encodeURIComponent(courseId) + '/live-status', undefined, version);
    if (isCurrent(version) && asked > liveDrawn && asked > liveStopped) {
      liveDrawn = asked;
      showLive(result);
    }
    return result;
  }
  function scheduleLive(wait) {
    clearTimeout(liveTimer);
    if (!doc.hidden && canAskLive()) liveTimer = setTimeout(checkLive, wait);
  }
  function checkLive() {
    clearTimeout(liveTimer);
    if (!canAskLive() || liveAsking) return;
    const version = epoch;
    liveAsking = true;
    askLive(version)
      .catch(() => { /* What the page shows stays until the next check. */ })
      .finally(() => {
        if (version !== epoch) return;
        liveAsking = false;
        scheduleLive(LIVE_EVERY);
      });
  }
  // Back in view: ask now, or as soon as five seconds have passed since the last question.
  function checkLiveSoon() {
    if (!liveAsking) scheduleLive(Math.max(0, liveAskedAt + LIVE_AGAIN - Date.now()));
  }
  function codeText(code) { return code.length === 6 ? code.slice(0, 3) + ' ' + code.slice(3) : code; }
  // Where focus goes when a presentation ends: the button that starts one, or, on a course that is not presented,
  // the main button.
  function startButton() {
    const present = $('present');
    return present && !present.hidden ? present : $('edit');
  }
  // Your own presentation is continued or stopped here; one of a colleague is only mentioned.
  function showLive(status) {
    const present = $('present');
    const own = status?.session || null, shown = own || status?.others?.[0] || null;
    const key = shown ? (own ? 'own:' : 'other:') + shown.code : '';
    liveStatus = status;
    if (!present || key === liveKey) return;
    liveKey = key;
    // Focus on the stop button or on the button that continues a presentation that ended meanwhile goes to the
    // button that starts one, also when the button that continued it is no longer there.
    const focused = $('live')?.contains(doc.activeElement);
    const onPresent = doc.activeElement === present;
    present.textContent = own ? uiText('workspace.presentResume') : uiText('workspace.present');
    showPrimaryAction(workspace.course);
    $('live')?.remove();
    if ((focused || onPresent) && !own) startButton()?.focus();
    if (!shown) return;
    const strip = node('div', null, 'xc-live');
    strip.id = 'xc-live';
    const badge = node('span', null, 'xc-live-badge');
    const dot = node('span', null, 'xc-live-dot');
    dot.setAttribute('aria-hidden', 'true');
    badge.append(dot, uiText('workspace.presentLive'));
    const mark = '\u2063';
    const message = own ? uiText('workspace.presentLiveOwn', { code: mark }) : uiText('workspace.presentLiveOther', { code: mark });
    const [before, after = ''] = message.split(mark);
    const text = node('p', null, 'xc-live-text');
    // The code stays on one line with the word before it.
    text.append(before.replace(/ $/, '\u00a0'), userText('strong', codeText(shown.code)), after);
    strip.append(badge, text);
    // Safari and Firefox do not focus a clicked button, so the button itself is where the dialog came from.
    const stop = own && action(uiText('workspace.presentStop'), () => stopDialog(own.code, stop), 'btn small danger xc-live-stop');
    if (stop) strip.append(stop);
    present.closest('.xc-hero-actions').after(strip);
    if (focused && stop) stop.focus();
  }
  // Stopping takes the same way as the end button of the presenter: phones get their closing card.
  function stopDialog(code, opener) {
    let target = code;
    const kept = workspace.course.share?.collectResponses;
    const help = node('p', uiText('workspace.presentStopHelp') + (kept ? ' ' + uiText('workspace.presentStopKept') : ''));
    // When another presentation started meanwhile, the dialog asks again about that one.
    const question = noticeBox('warning', '');
    question.hidden = true;
    dialog(uiText('workspace.presentStopTitle'), [help, question], uiText('workspace.presentStopConfirm'), async () => {
      const version = epoch;
      question.hidden = true;
      // Meanwhile the presentation may have ended, or another one started: only the one that runs now is stopped.
      const running = (await askLive(version))?.session?.code || '';
      if (!isCurrent(version)) return;
      if (running && running !== target) {
        target = running;
        question.querySelector('.ac-notice-text').textContent = uiText('workspace.presentStopOther', { code: codeText(running).replace(' ', '\u00a0') });
        question.hidden = false;
        return false;
      }
      if (running) {
        try {
          await api('/api/elearning/live-sessions/' + encodeURIComponent(target), { status: 'ended' }, version, 'PATCH');
        } catch (error) {
          // A session that is gone is over as well.
          if (error.status !== 404) throw error;
        }
        if (!isCurrent(version)) return;
        // An answer to a question asked before now may still say it runs; the next answer says what runs.
        liveStopped = liveAsked;
        try {
          await askLive(version);
        } catch (_) {
          if (isCurrent(version)) showLive({ session: null, others: (liveStatus?.others || []).filter(other => other.code !== target) });
        }
        if (!isCurrent(version)) return;
      }
      notice(running ? uiText('workspace.presentStopped') : uiText('workspace.presentAlreadyStopped'));
    }, { danger: true });
    // The button that opened the dialog may be gone by the time it closes: focus goes to the stop button
    // that stands there now, or to the button that starts a presentation.
    $('dialog').addEventListener('close', () => {
      if (!opener?.isConnected) ($('live')?.querySelector('.xc-live-stop') || startButton())?.focus();
    }, { once: true });
  }
  function bindControls() {
    const handlers = { member: () => memberDialog(), grant: grantDialog, group: () => groupDialog(), rotate: rotateDialog, team: teamDialog, trash: trashDialog };
    content.querySelectorAll('[data-xc-open]').forEach(button => button.addEventListener('click', handlers[button.dataset.xcOpen]));
    const coverEdit = $('cover-edit');
    if (coverEdit) coverEdit.addEventListener('click', coverDialog);
    const frame = $('dialog');
    $('cancel').addEventListener('click', clearDialog); $('close').addEventListener('click', clearDialog);
    frame.addEventListener('click', event => {
      if (event.target !== frame || $('confirm').disabled) return;
      const rect = frame.getBoundingClientRect();
      const inside = event.clientX >= rect.left && event.clientX <= rect.right
        && event.clientY >= rect.top && event.clientY <= rect.bottom;
      if (!inside) clearDialog();
    });
    frame.addEventListener('cancel', event => {
      event.preventDefault();
      if (!$('confirm').disabled) clearDialog();
    });
    $('dialog-form').addEventListener('submit', async event => {
      event.preventDefault(); const handler = task;
      if (!handler || $('confirm').disabled) return;
      const version = epoch;
      const confirm = $('confirm');
      const form = $('dialog-form');
      const data = new FormData(form);
      const fields = $('dialog-fields');
      fields.inert = true;
      confirm.disabled = $('cancel').disabled = $('close').disabled = true;
      confirm.setAttribute('aria-busy','true');
      // A task that returns false keeps the dialog open, for example to ask again.
      try { if (await handler(data) !== false && isCurrent(version)) clearDialog(); }
      catch (error) { if (isCurrent(version)) showDialogError(error.message); }
      finally { if (isCurrent(version)) { fields.inert = false; confirm.disabled = $('cancel').disabled = $('close').disabled = false; confirm.removeAttribute('aria-busy'); } }
    });
  }
  async function load(user) {
    const version = ++epoch;
    if ($('dialog')?.open) $('dialog').close();
    if (coverURL) { URL.revokeObjectURL(coverURL); coverURL = ''; }
    window.Xped.ux.clearToasts('collaboration');
    identity = user; task = workspace = sharing = loading = liveStatus = null;
    clearTimeout(liveTimer); liveAsking = false; liveKey = '';
    content.replaceChildren();
    doc.dispatchEvent(new CustomEvent('academy:course-title',{detail:''}));
    if (!user || !user.emailVerified) {
      window.dispatchEvent(new CustomEvent('academy:workspace-access', { detail: { canCreate: false, studioAdmin: false, courses: [] } }));
      state(user ? uiText('workspace.verifyEmail') : uiText('workspace.signInPrompt'), { signin:true, tone: user ? 'warning' : 'info' });
      return;
    }
    state(uiText('workspace.loading'), {busy:true});
    try {
      const result = await api(teamPage ? '/api/academy/team' : '/api/academy/courses/' + encodeURIComponent(courseId) + '/workspace', undefined, version);
      if (!isCurrent(version)) return;
      // The server includes only controls for the verified account and course role.
      const fragment = new DOMParser().parseFromString(result.html, 'text/html');
      content.replaceChildren(...fragment.body.childNodes);
      workspace = result;
      window.dispatchEvent(new CustomEvent('academy:workspace-access', { detail: {
        canCreate: teamPage || !!result.canCreate, studioAdmin: teamPage || !!result.studioAdmin,
        courses: result.course ? [{role: result.course.role}] : [],
      } }));
      bindControls();
      if (teamPage) showTeam();
      else {
        showCourse();
        // A running presentation is drawn with the rest of the page; later answers only change it.
        if (result.live) {
          showLive(result.live);
          liveDrawn = liveAsked;
          liveAskedAt = Date.now();
          scheduleLive(LIVE_EVERY);
        } else checkLive();
      }
      $('state').hidden = true; content.setAttribute('aria-busy','false');
    } catch (error) {
      if (!isCurrent(version)) return;
      // A course that no longer exists says so once and offers the way back, not a retry.
      if (error.status === 404 && !teamPage) state(uiText('workspace.courseGone'), { courses: true, tone: 'warning' });
      else state(error.status === 403 ? uiText('workspace.forbidden') : error.message,
        { contact: error.status === 403, retry: error.status !== 403, courses: error.status === 403 && !teamPage, tone: 'error' });
    }
  }
  $('retry').addEventListener('click', () => load(auth?.currentUser));
  window.addEventListener('hashchange', showView);
  doc.addEventListener('visibilitychange', () => { if (doc.hidden) clearTimeout(liveTimer); else checkLiveSoon(); });
  // Back from the presenter, the browser may show this page as it was left.
  window.addEventListener('pageshow', event => { if (event.persisted) checkLiveSoon(); });
  try {
    auth = window.Xped.bootstrap.getAuth();
    client = window.Xped.auth.createAuthClient(auth);
    auth.onAuthStateChanged(load);
  } catch (_) { state(uiText('workspace.authUnavailable'), { tone: 'warning' }); }
})();
