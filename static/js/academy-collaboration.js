(function () {
  'use strict';

  const doc = document;
  const ownScript = doc.currentScript;
  let popoverId = 0, qrLoading;
  const $ = id => doc.getElementById('xc-' + id);
  const { language: lang, t: uiText, number, date: formatDate } = window.Xped.i18n;
  const date = value => Number.isFinite(value) && value >= 86400 ? formatDate(value * 1000, { dateStyle: 'medium' }) : '—';
  const roles = {
    owner: uiText('workspace.role.owner'), admin: uiText('workspace.role.admin'), mixed: uiText('workspace.role.mixed'),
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
  function readJson(response) {
    return window.Xped.auth.readJson(response);
  }
  function serverError(result) {
    return window.Xped.auth.serverError(result, uiText('workspace.retryPrompt'), uiText);
  }

  // A request that never reached the server says so in the page's language, not in the browser's English.
  async function request(url, options) {
    try { return await client.authFetch(url, options); }
    catch (error) {
      if (!(error instanceof TypeError) && error?.code !== 'auth/network-request-failed') throw error;
      const offline = new Error(uiText('shared.offline'));
      offline.offline = true;
      throw offline;
    }
  }

  async function api(url, body, version = epoch, method = 'POST') {
    if (!isCurrent(version)) throw new Error(uiText('workspace.signInAgain'));
    const response = await request(url, body === undefined ? {} : {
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
  async function copyLink(full, title, button) {
    try {
      await navigator.clipboard.writeText(full);
      const label = button.lastChild;
      const previous = label.textContent;
      if (previous !== '✓') {
        label.textContent = '✓';
        setTimeout(() => { label.textContent = previous; }, 1500);
      }
      notice(uiText('workspace.linkCopied'));
    } catch (_) {
      const input = field(uiText('workspace.copyableLink'), 'url');
      input.lastChild.value = full;
      input.lastChild.readOnly = true;
      dialog(title, [input], '', null);
      input.lastChild.select();
    }
  }
  function copyField(raw, title) {
    const full = safeURL(raw);
    const group = node('div', null, 'xc-copy');
    const displayed = full.replace(/^https?:\/\//, '');
    const a = link('', full);
    a.append(node('span', displayed.slice(0,-4), 'xc-url-prefix'), node('span', displayed.slice(-4), 'xc-url-suffix'));
    a.setAttribute('aria-label', displayed);
    a.title = full;
    const copy = action(uiText('workspace.copy'), () => copyLink(full, title, copy), 'xc-text-action');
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
  // Only load the QR scripts when a code is requested or scrolled into view.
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
  function showQR(url, trigger, inactive = false, group = null) {
    if (!window.XpedElearningQR) {
      loadQR().then(() => showQR(url, trigger, inactive, group), () => notice(uiText('workspace.imageFailed'), null, 'error'));
      return;
    }
    const svg = window.XpedElearningQR.createSvgElement(url);
    svg.setAttribute('aria-label', uiText('workspace.linkQRCode'));
    const image = node('div', null, 'xc-qr'); image.append(svg);
    const blob = new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml' });
    const file = group ? 'xped-qr-' + group.slug : 'xped-qr';
    const svgButton = action(uiText('workspace.downloadSVG'), () => download(blob, file + '.svg'));
    const pngButton = action(uiText('workspace.downloadPNG'), async () => {
      const source = URL.createObjectURL(blob);
      try {
        const img = new Image(); img.src = source; await img.decode();
        const canvas = doc.createElement('canvas'); canvas.width = canvas.height = 1024;
        const ctx = canvas.getContext('2d'); ctx.imageSmoothingEnabled = false;
        ctx.drawImage(img, 0, 0, 1024, 1024);
        canvas.toBlob(imageFile => { if (imageFile) download(imageFile, file + '.png'); }, 'image/png');
      } catch (_) { notice(uiText('workspace.imageFailed'), null, 'error'); }
      finally { URL.revokeObjectURL(source); }
    });
    const actions = node('div', null, 'xc-actions'); actions.append(svgButton, pngButton);
    const title = uiText('workspace.qrCode') + (group ? ' · ' + group.name : '');
    const parts = [image, actions];
    if (inactive) parts.unshift(noticeBox('warning', uiText('workspace.linkInactive')));
    else if (group?.paused) parts.unshift(noticeBox('warning', uiText('workspace.groupPauseHelp')));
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
          const response = await request('/api/elearning/expeditions/' + encodeURIComponent(courseId) + '/assets', { method: 'POST', body: fd });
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

  function showRetry(host, error, retry, target) {
    const again = action(uiText('workspace.retry'), async event => {
      await retry();
      // Replacing a keyboard-activated retry removes the focused button.
      if (!event.detail && host.isConnected && doc.activeElement === doc.body) {
        (host.querySelector('[role=alert] button') || target())?.focus();
      }
    }, 'btn small');
    host.replaceChildren(noticeBox('error', error.message, [again]));
  }
  const autosaves = new Set();
  let navigation = 0;
  function hasEdits() {
    return [...autosaves].some(field => field.pending || field.changed());
  }
  // Same-tab links wait for the full queue. An edit or another click cancels the earlier navigation.
  doc.addEventListener('click', async event => {
    const attempt = ++navigation;
    if (!autosaves.size || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.target.closest('a[href]');
    if (!link || (link.target && link.target !== '_self') || link.hasAttribute('download')) return;
    const url = new URL(link.href, location.href);
    if (url.origin !== location.origin || (url.pathname === location.pathname && url.search === location.search && url.hash)) return;
    const pending = [...autosaves].map(field => field.pending).filter(Boolean);
    if (!pending.length) return;
    event.preventDefault();
    const version = epoch;
    await Promise.all(pending);
    if (isCurrent(version) && attempt === navigation && !hasEdits()) location.assign(url.href);
  });
  window.addEventListener('beforeunload', event => {
    if (!hasEdits()) return;
    event.preventDefault();
    event.returnValue = '';
  });
  // Each field submits one value at a time. While it saves, keep only the latest committed edit.
  function bindAutosave(input, status, save) {
    const version = epoch;
    let confirmed = input.value, typed = false, queued;
    const field = { pending: null, changed: () => input.value !== confirmed };
    autosaves.add(field);
    async function flush() {
      while (queued !== undefined && isCurrent(version)) {
        const value = queued;
        queued = undefined;
        let failure;
        try { await save(value); confirmed = value; }
        catch (error) {
          // A lost reply can follow a successful write. Only a new acknowledgement establishes the saved value.
          confirmed = null;
          failure = error;
        }
        if (!isCurrent(version) || queued !== undefined || input.value !== value) continue;
        if (failure) showRetry(status, failure, commit, () => input._appDateInstance?.trigger || input);
        else status.textContent = uiText('workspace.saved');
      }
    }
    function commit() {
      if (!isCurrent(version)) return;
      typed = false;
      queued = input.value;
      status.textContent = uiText('workspace.saving');
      if (!field.pending) field.pending = flush().finally(() => { field.pending = null; });
      return field.pending;
    }
    input.addEventListener('input', () => {
      navigation++;
      typed = true;
      status.replaceChildren();
    });
    input.addEventListener('change', commit);
    // Typing and undoing the last character after a failed save fires no native change.
    input.addEventListener('blur', () => {
      if (typed && !field.pending && field.changed()) commit();
    });
  }
  // One main button: a presentation is presented, anything else is edited first. The order follows the kind of
  // course only; your own presentation that runs takes the emphasis where its button stands, so nothing moves.
  function showPrimaryAction(course, arrange = false) {
    const edit = $('edit'), present = $('present');
    if (!present || course.role === 'translate') return;
    // A course that people follow on their own is not presented; your own presentation of it that still runs stays
    // reachable here until it ends.
    present.hidden = course.deliveryMode === 'elearning' && !liveStatus?.session;
    if (!liveStatus?.session && course.presentableLanguages?.length > 1) present.setAttribute('aria-haspopup', 'dialog');
    else present.removeAttribute('aria-haspopup');
    const presenting = course.deliveryMode === 'presentation';
    const main = presenting || !!liveStatus?.session;
    present.classList.toggle('is-secondary', !main);
    edit.classList.toggle('is-secondary', main);
    if (!arrange) return;
    if (presenting) edit.before(present); else present.before(edit);
  }

  function choosePresentationLanguage(event) {
    const present = event.currentTarget;
    if (!present.hasAttribute('aria-haspopup') || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    const course = workspace.course;
    const choices = node('div', null, 'xc-presentation-languages');
    for (const language of course.presentableLanguages) {
      const option = node('label');
      const input = node('input');
      input.type = 'radio';
      input.name = 'language';
      input.value = language;
      input.checked = language === course.defaultLanguage;
      const name = userText('span', language === 'nl' ? uiText('participation.nl') : uiText('participation.de'));
      name.lang = language;
      option.append(input, name);
      choices.append(option);
    }
    dialog(uiText('workspace.presentationLanguage'), [
      node('p', uiText('workspace.presentationLanguageHelp'), 'xc-dialog-hint'), choices,
    ], uiText('workspace.present'), data => {
      const destination = new URL(present.href);
      // Another screen may have started the meeting while this dialog was open.
      if (!liveStatus?.session) destination.searchParams.set('lang', data.get('language'));
      location.assign(destination);
    });
  }
  function showCourseStatus(course) {
    const label = $('state-mark');
    const shareEnabled = !!course.share?.enabled;
    label.textContent = course.role === 'translate' ? roles.translate : window.Xped.i18n.courseStatus({
      shareEnabled, collectResponses: course.share?.collectResponses, hasPublished: course.hasPublished,
    })[1];
    label.classList.toggle('is-live',shareEnabled);
  }

  function translationPath(field) {
    const params = new URLSearchParams({ modus: 'vertalen', taal: workspace.target });
    if (field) {
      params.set('filter', 'alle');
      params.set('veld', field);
    }
    return path + '/bewerken?' + params;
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
    // Translation rows follow course order, starting with the station title when it has text.
    const firstField = new Map();
    if (role === 'translate') {
      for (const { key } of workspace.translations) {
        const [type, id] = key.split('.', 2);
        if (type === 'mod' && !firstField.has(id)) firstField.set(id, key);
      }
    }
    for (const mod of modules) {
      const item = node('li');
      const stationTitle = textOf(mod.title) || uiText('workspace.station');
      const firstStep = mod.firstStepId;
      const dest = role === 'translate'
        ? firstField.has(mod.id) && translationPath(firstField.get(mod.id))
        : path + '/bewerken?' + new URLSearchParams(firstStep ? { module: mod.id, step: firstStep } : {});
      const label = dest ? link(stationTitle, dest) : node('span', stationTitle);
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
    const translationURL = translationPath();
    $('translate').href = translationURL;
    if (role === 'translate') $('edit').href = translationURL;
    $('translation-heading').textContent = uiText('workspace.translationInto', { language: workspace.target.toUpperCase() });
    // Speaker notes are translated too, but participants never see them: they have a count of their own.
    const notes = workspace.translations.filter(row => row.notes);
    const texts = workspace.translations.filter(row => !row.notes);
    // The same count as the translator view and the translations overview: texts done, without those to check again.
    const coverage = workspace.coverage[workspace.target] || {
      total: texts.length,
      translated: texts.filter(row => row.status !== 'untranslated').length,
      needsReview: texts.filter(row => row.status === 'needs_review').length,
    };
    $('coverage').textContent = uiText('count.translated', { count: coverage.total - (coverage.drawingTotal || 0),
      ready: number(coverage.translated - (coverage.needsReview || 0) - (coverage.drawingsTranslated || 0)) })
      + (coverage.drawingTotal ? ' · ' + uiText('builder.translationDrawings', {
        ready: number(coverage.drawingsTranslated), total: number(coverage.drawingTotal),
      }) : '')
      + (notes.length ? ' · ' + uiText('count.notesTranslated', { ready: number(notes.filter(row => row.status === 'translated').length), total: number(notes.length) }) : '');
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
      bindAutosave(deadline, $('deadline-status'), async value => {
        if (value && value < iso) throw new Error(uiText('workspace.deadlinePast'));
        const result = await api('/api/academy/courses/' + encodeURIComponent(courseId) + '/translation-date',
          {language: workspace.target, date: value || null});
        workspace.dueDate = result.dueDate;
      });
    } else if (workspace.dueDate) {
      const note = $('deadline-label');
      const time = node('time', window.Xped.i18n.date(new Date(workspace.dueDate + 'T12:00:00'), {dateStyle:'long'}));
      time.dateTime = workspace.dueDate;
      note.append(uiText('workspace.deadline') + ' · ', time);
      note.hidden = false;
    }
    $('review-only').addEventListener('change', showTranslations);
    showTranslations();
    $('pause')?.addEventListener('submit', event => event.preventDefault());
    showView();
    if (location.hash === '#omslag') {
      // Consume the report link once. Only authors receive the cover button from the server.
      window.history.replaceState(window.history.state, '', role === 'translate' ? '#vertalingen' : '#overzicht');
      const opener = $('cover-edit');
      if (opener) {
        opener.focus({ preventScroll: true });
        coverDialog();
      }
    }
  }
  function showTranslations() {
    const rows = workspace.translations.filter(row => !$('review-only').checked || row.status !== 'translated');
    const list = $('translation-rows'); list.replaceChildren();
    const coverage = workspace.coverage[workspace.target];
    if (coverage?.drawingTotal && (!$('review-only').checked || coverage.drawingsTranslated < coverage.drawingTotal)) {
      const filter = $('review-only').checked ? 'untranslated' : 'alle';
      list.append(link(uiText('builder.trDrawings') + ' · ' + number(coverage.drawingsTranslated) + ' / ' + number(coverage.drawingTotal),
        translationPath() + '&filter=' + filter + '#el-tr-drawings-title', 'btn small'));
    }
    if (!rows.length && !list.childElementCount) {
      list.append(emptyState(uiText('workspace.translationsUpToDate'), uiText('workspace.translationsUpToDateHelp')));
      return;
    }
    const { isCardField } = window.XpedTranslation;
    const byKey = new Map(workspace.translations.map(row => [row.key, row]));
    const cards = rows.filter(row => isCardField(row.key));
    const feedback = rows.filter(row => row.key.startsWith('startPage.feedback.'));
    const other = rows.filter(row => !isCardField(row.key) && !row.key.startsWith('startPage.feedback.'));
    if (other.length) translationTable(list, other, byKey);
    function sectionFor(group, title, id) {
      const section = node('section', null, 'xc-tr-cards');
      const heading = node('h3', uiText(title));
      heading.id = id;
      section.setAttribute('aria-labelledby', heading.id);
      section.append(heading);
      if (group.length) translationTable(section, group, byKey);
      else section.append(node('p', uiText('endCards.defaults')));
      list.append(section);
    }
    if (cards.length || !$('review-only').checked) sectionFor(cards, 'endCards.title', 'xc-tr-cards-title');
    if (feedback.length) sectionFor(feedback, 'feedbackEditor.title', 'xc-tr-feedback-title');
  }
  function translationTable(list, rows, byKey) {
    const sourceLang = (workspace.course.defaultLanguage || 'nl').toUpperCase();
    const targetLang = (workspace.target || 'de').toUpperCase();
    const card = node('div', null, 'xc-translation-card');
    const table = node('table', null, 'xc-translation-table');
    const headRow = table.createTHead().insertRow();
    const colLabels = [
      uiText('workspace.sourceLang', { language: sourceLang }),
      uiText('workspace.targetLang', { language: targetLang }),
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
      tr.className = 'xc-translation-row' + (row.notes ? ' is-notes' : '');
      const srcCell = tr.insertCell();
      srcCell.className = 'xc-tr-source';
      srcCell.dataset.column = colLabels[0];
      if (row.notes) srcCell.append(node('span', uiText('Speaker notes'), 'xc-tr-kind'));
      const caption = window.XpedTranslation.translationCaption(row, byKey);
      if (caption) srcCell.append(node('span', caption, 'xc-tr-kind'));
      const source = row.source || (sourceLang === 'NL' ? row.nl : '');
      if (source) srcCell.append(userText('p', source));
      else srcCell.append(node('span', uiText('workspace.emptySource'), 'xc-tr-empty'));

      const tgtCell = tr.insertCell();
      tgtCell.className = 'xc-tr-target';
      tgtCell.dataset.column = colLabels[1];
      const translated = row.status === 'translated';
      if (translated && row.target) {
        tgtCell.append(userText('p', row.target));
      } else {
        tgtCell.append(node('span', uiText('workspace.notTranslatedYet'), 'xc-tr-empty'));
      }

      const actionCell = tr.insertCell();
      actionCell.className = 'xc-translation-action';
      actionCell.dataset.column = colLabels[2];
      const edit = link(translated ? uiText('workspace.edit') : uiText('workspace.translate'), translationPath(row.key) + '&tab=vertalingen', 'btn small xc-tr-edit-btn');
      const label = source || (translated && row.target) || uiText('workspace.numberedText', { number: tbody.rows.length });
      edit.setAttribute('aria-label', edit.textContent + ' · ' + label.slice(0, 70));
      actionCell.append(edit);
    }
    card.append(table);
    list.append(card);
  }
  // A day opens on its last edit. Earlier hours are selectable within that day.
  const historyEndpoint = '/api/academy/courses/' + encodeURIComponent(courseId) + '/versions';
  const SVG = 'http://www.w3.org/2000/svg';
  const CHANGE_ICONS = {
    added: 'M12 5v14M5 12h14',
    removed: 'M5 12h14',
    changed: 'm4 20 1-4L16.5 4.5a2.1 2.1 0 0 1 3 3L8 19zM14.5 6.5l3 3',
    moved: 'M8 4v16m0 0-3-3m3 3 3-3M16 20V4m0 0-3 3m3-3 3 3',
    settings: 'M3 6h4m4 0h10M3 12h10m4 0h4M3 18h6m4 0h8M9 4v4m6 2v4m-4 2v4',
    translation: 'M3 5h12M9 3v2m4 0c-1.3 5.5-4.3 9-9 11m2-8c1 3.1 3.3 5.8 6.3 7.8M14 21l3.5-9 3.5 9m-6-3h5',
  };
  let history = null, historyLoading = null, historyShown = '', historyAsked = 0, historyNames = null;
  let historyBefore = null;
  const historyCache = new Map();

  function capital(text) { return text ? text.charAt(0).toLocaleUpperCase(window.Xped.i18n.locale) + text.slice(1) : text; }
  // A kept day is a calendar date; noon keeps it on that date in every time zone.
  function dayText(day, options = {}) {
    const value = new Date(day + 'T12:00:00');
    return formatDate(value, { weekday: 'long', day: 'numeric', month: 'long',
      ...(options.year || value.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) });
  }
  // Times are those of the day boundary and of a copy's title: Amsterdam time.
  const AMSTERDAM = 'Europe/Amsterdam';
  const isoParts = new Intl.DateTimeFormat('en', { timeZone: AMSTERDAM, year: 'numeric', month: '2-digit', day: '2-digit' });
  const wallTime = new Intl.DateTimeFormat('en', { timeZone: AMSTERDAM, hour: '2-digit', minute: '2-digit' });
  function clock(seconds) {
    // At the end of summer time two saved hours can show the same clock reading.
    const ms = seconds * 1000, time = wallTime.format(ms);
    const repeated = time === wallTime.format(ms - 3600000) || time === wallTime.format(ms + 3600000);
    return formatDate(ms, { hour: '2-digit', minute: '2-digit', timeZone: AMSTERDAM,
      ...(repeated ? { timeZoneName: 'shortOffset' } : {}) });
  }
  // The calendar date of a moment in Amsterdam, as YYYY-MM-DD.
  function savedOn(seconds) {
    const parts = Object.fromEntries(isoParts.formatToParts(seconds * 1000).map(part => [part.type, part.value]));
    return parts.year + '-' + parts.month + '-' + parts.day;
  }
  // "di 10 dec. 01:30": an edit after midnight still belongs to the evening before, so its own date is named.
  function shortStamp(seconds) {
    return formatDate(seconds * 1000, { weekday: 'short', day: 'numeric', month: 'short', timeZone: AMSTERDAM }) + ' ' + clock(seconds);
  }
  function longStamp(seconds) {
    return formatDate(seconds * 1000, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: AMSTERDAM }) + ', ' + clock(seconds);
  }
  function shortDay(seconds) { return formatDate(seconds * 1000, { day: 'numeric', month: 'long', timeZone: AMSTERDAM }); }
  // A version of a course from before version history may not know its time.
  function knownTime(entry) { return entry.savedAt !== null && entry.savedAt !== undefined; }
  function versionTitle(entry) {
    if (entry.current) return entry.today ? uiText('workspace.history.today') : uiText('workspace.history.currentVersion');
    return capital(dayText(entry.day));
  }
  function versionMeta(entry, count) {
    const parts = [];
    if (knownTime(entry)) {
      const ownDay = savedOn(entry.savedAt) === entry.day && !(entry.current && !entry.today);
      parts.push(ownDay ? clock(entry.savedAt) : shortStamp(entry.savedAt));
    }
    if (count > 1) parts.push(uiText('workspace.history.count', { count }));
    else if (entry.first) parts.push(uiText('workspace.history.oldest'));
    else if (entry.summary) parts.push(uiText('workspace.history.changes', { count: entry.summary.changes }));
    return parts.join(' · ');
  }

  // Every name a change can use, in the interface language.
  function names() {
    historyNames ||= {
      blocks: {
        richtext: uiText('workspace.history.block.richtext'), video: uiText('workspace.history.block.video'),
        image: uiText('workspace.history.block.image'), audio: uiText('workspace.history.block.audio'),
        callout: uiText('workspace.history.block.callout'), story: uiText('workspace.history.block.story'),
        sources: uiText('workspace.history.block.sources'), stat_highlight: uiText('workspace.history.block.stat_highlight'),
        mcq: uiText('workspace.history.block.mcq'), myth_fact: uiText('workspace.history.block.myth_fact'),
        scale: uiText('workspace.history.block.scale'), reflection: uiText('workspace.history.block.reflection'),
        wordcloud: uiText('workspace.history.block.wordcloud'), ranking: uiText('workspace.history.block.ranking'),
        hotspot: uiText('workspace.history.block.hotspot'), balance_scale: uiText('workspace.history.block.balance_scale'),
        bps_triad: uiText('workspace.history.block.bps_triad'), mini_plan: uiText('workspace.history.block.mini_plan'),
        image_choice: uiText('workspace.history.block.image_choice'), image_cards: uiText('workspace.history.block.image_cards'),
        profile_form: uiText('workspace.history.block.profile_form'), data_table: uiText('workspace.history.block.data_table'),
        statement_flip: uiText('workspace.history.block.statement_flip'), custom_visual: uiText('workspace.history.block.custom_visual'),
      },
      feedbackFields: window.XpedTranslation.feedbackLabels(),
      fields: {
        ...window.XpedElearningModel?.BALANCE_TEXTS,
        title: uiText('workspace.history.field.title'), heading: uiText('workspace.history.field.heading'),
        headline: uiText('workspace.history.field.heading'), body: uiText('workspace.history.field.body'),
        subtitle: uiText('workspace.history.field.subtitle'), caption: uiText('workspace.history.field.caption'),
        transcript: uiText('workspace.history.field.transcript'), alt: uiText('workspace.history.field.alt'),
        sideHeading: uiText('workspace.history.field.sideHeading'), sideBody: uiText('workspace.history.field.sideBody'),
        description: uiText('workspace.history.field.description'), speakerName: uiText('workspace.history.field.speakerName'),
        speakerRole: uiText('workspace.history.field.speakerRole'), quote: uiText('workspace.history.field.quote'),
        question: uiText('workspace.history.field.question'), explanation: uiText('workspace.history.field.explanation'),
        statement: uiText('workspace.history.field.statement'), sourceLabel: uiText('workspace.history.field.sourceLabel'),
        sourceUrl: uiText('workspace.history.field.sourceUrl'), url: uiText('workspace.history.field.url'),
        minLabel: uiText('workspace.history.field.minLabel'), lowLabel: uiText('workspace.history.field.minLabel'),
        maxLabel: uiText('workspace.history.field.maxLabel'), highLabel: uiText('workspace.history.field.maxLabel'),
        feedback: uiText('workspace.history.field.feedback'), prompt: uiText('workspace.history.field.prompt'),
        placeholder: uiText('workspace.history.field.placeholder'), helperNote: uiText('workspace.history.field.helperNote'),
        instruction: uiText('workspace.history.field.instruction'), intro: uiText('workspace.history.field.intro'),
        summaryIntro: uiText('workspace.history.field.intro'), summaryTitle: uiText('workspace.history.field.title'),
        loadLabel: uiText('workspace.history.field.loadLabel'), resourceLabel: uiText('workspace.history.field.resourceLabel'),
        overloadTip: uiText('workspace.history.field.overloadTip'), balancedTip: uiText('workspace.history.field.balancedTip'),
        bioTitle: uiText('workspace.history.field.bioTitle'), bioBody: uiText('workspace.history.field.bioBody'),
        psychoTitle: uiText('workspace.history.field.psychoTitle'), psychoBody: uiText('workspace.history.field.psychoBody'),
        socialTitle: uiText('workspace.history.field.socialTitle'), socialBody: uiText('workspace.history.field.socialBody'),
        negativeTitle: uiText('workspace.history.field.negativeTitle'), positiveTitle: uiText('workspace.history.field.positiveTitle'),
        value: uiText('workspace.history.field.value'), citation: uiText('workspace.history.field.citation'),
        detail: uiText('workspace.history.field.detail'), contact: uiText('workspace.history.field.contact'),
        note: uiText('workspace.history.field.note'), values: uiText('workspace.history.field.values'),
        eyebrow: uiText('workspace.history.field.eyebrow'), ctaLabel: uiText('workspace.history.field.ctaLabel'),
        heroVideoUrl: uiText('workspace.history.field.video'), summaryPlanHeading: uiText('workspace.history.field.summaryPlanHeading'),
        summaryClosing: uiText('workspace.history.field.summaryClosing'), phoneText: uiText('workspace.history.field.phoneText'),
        presenterNotes: uiText('workspace.history.field.presenterNotes'), authorNotes: uiText('workspace.history.field.authorNotes'),
        milestoneMessage: uiText('workspace.history.field.milestoneMessage'),
        routeTitle: uiText('workspace.history.field.routeTitle'), routeCount: uiText('workspace.history.field.routeCount'),
        highlightsTitle: uiText('workspace.history.field.highlightsTitle'), scanToJoin: uiText('workspace.history.field.scanToJoin'),
        anonymousNotice: uiText('workspace.history.field.anonymousNotice'), joinLine: uiText('workspace.history.field.joinLine'),
      },
      items: {
        options: uiText('workspace.history.item.options'), items: uiText('workspace.history.item.items'),
        pins: uiText('workspace.history.item.pins'), factors: uiText('workspace.history.item.factors'),
        suggestions: uiText('workspace.history.item.suggestions'), questions: uiText('workspace.history.item.questions'),
        columns: uiText('workspace.history.item.columns'), rows: uiText('workspace.history.item.rows'),
        highlights: uiText('workspace.history.item.highlights'), points: uiText('workspace.history.item.points'),
        help: uiText('workspace.history.item.help'),
      },
      text: uiText('workspace.history.field.text'), cardTitle: uiText('workspace.history.field.cardTitle'),
      item: uiText('workspace.history.item.other'), block: uiText('workspace.history.block.other'),
    };
    return historyNames;
  }
  function mediaName(row) {
    if (row.field === 'heroMedia') return uiText('workspace.history.media.cover');
    if (/MediaOverrides$|^mediaOverrides$/.test(row.field || '')) return uiText('workspace.history.media.language');
    if (row.block === 'audio') return uiText('workspace.history.media.audio');
    if (row.block === 'story') return uiText('workspace.history.media.portrait');
    return uiText('workspace.history.media.image');
  }
  // What a change is about, from the block to the field: "Meerkeuzevraag · Optie 2 · Terugkoppeling".
  function subject(row) {
    const all = names(), parts = [];
    if (row.target === 'station') return uiText('workspace.history.station');
    if (row.target === 'step') return uiText('workspace.history.step');
    if (row.block) parts.push(all.blocks[row.block] || all.block);
    if (row.list) parts.push((all.items[row.list] || all.item) + (row.item ? ' ' + number(row.item) : ''));
    if (row.type === 'media') parts.push(mediaName(row));
    else if (row.group === 'titles') parts.push(all.cardTitle);
    else if (row.group === 'feedback') parts.push(all.feedbackFields[row.field] || all.text);
    else if (row.field && !(row.list && ['label', 'text'].includes(row.field))) parts.push(all.fields[row.field] || all.text);
    return parts.join(' · ') || all.text;
  }
  function settingText(row) {
    const yesNo = value => value ? uiText('workspace.history.yes') : uiText('workspace.history.no');
    const kinds = { elearning: uiText('kind.elearning'), presentation: uiText('kind.presentation'), hybrid: uiText('kind.hybrid') };
    switch (row.setting) {
      case 'kind': return uiText('workspace.history.setting.kind', { before: kinds[row.before] || row.before, after: kinds[row.after] || row.after });
      case 'language': return uiText('workspace.history.setting.language', { before: String(row.before).toUpperCase(), after: String(row.after).toUpperCase() });
      case 'minutes': return uiText('workspace.history.setting.minutes', { before: row.before == null ? '—' : number(row.before), after: row.after == null ? '—' : number(row.after) });
      default: return uiText('workspace.history.setting.visible', { before: yesNo(row.before), after: yesNo(row.after) });
    }
  }
  function settingsText(row) {
    switch (row.field) {
      case 'theme': return uiText('workspace.history.settings.theme');
      case 'glossary': return uiText('workspace.history.settings.glossary');
      case 'slide': return uiText('workspace.history.settings.slide');
      case 'branching': return uiText('workspace.history.settings.branching');
      case 'domain': return uiText('workspace.history.settings.domain');
      default: return uiText('workspace.history.settingsChanged', { what: subject(row) });
    }
  }
  function movedText(row) {
    const what = subject(row);
    if (row.from) return uiText('workspace.history.movedPlace', { what, from: number(row.from), to: number(row.to) });
    if ('fromStation' in row) return uiText('workspace.history.movedFrom', { what, place: uiText('workspace.history.placeStation', { number: number(row.fromNumber) }) });
    if ('toStation' in row) return uiText('workspace.history.movedTo', { what, place: uiText('workspace.history.placeStation', { number: number(row.toNumber) }) });
    if ('fromStep' in row) return uiText('workspace.history.movedFrom', { what, place: uiText('workspace.history.placeStep', { number: number(row.fromNumber) }) });
    return uiText('workspace.history.movedTo', { what, place: uiText('workspace.history.placeStep', { number: number(row.toNumber) }) });
  }
  // Whether a text change filled an empty field, emptied one, or changed it.
  function textKind(parts) {
    const before = parts.some(([op]) => op !== '+'), after = parts.some(([op]) => op !== '-');
    return before && after ? 'changed' : after ? 'added' : 'removed';
  }
  function describe(row) {
    const what = subject(row);
    switch (row.type) {
      case 'added': return uiText('workspace.history.added', { what }) + countSuffix(row);
      case 'removed': return uiText('workspace.history.removed', { what }) + countSuffix(row);
      case 'moved': return movedText(row);
      case 'text': {
        const kind = textKind(row.words);
        if (kind === 'added') return uiText('workspace.history.added', { what });
        if (kind === 'removed') return uiText('workspace.history.removed', { what });
        return uiText('workspace.history.changed', { what });
      }
      case 'format': return uiText('workspace.history.formatChanged', { what });
      case 'media': return row.action === 'added' ? uiText('workspace.history.added', { what })
        : row.action === 'removed' ? uiText('workspace.history.removed', { what }) : uiText('workspace.history.replaced', { what });
      case 'drawing': return uiText('workspace.history.drawingChanged', { what });
      case 'answer': return uiText('workspace.history.answerChanged', { what });
      case 'order': return row.target === 'blocks' ? uiText('workspace.history.blocksOrder') : uiText('workspace.history.orderChanged', { what });
      case 'setting': return settingText(row);
      case 'settings': return settingsText(row);
      case 'translation': return row.language === 'de' ? uiText('workspace.history.translation.de', { count: row.count })
        : uiText('workspace.history.translation.nl', { count: row.count });
      default: return uiText('workspace.history.changed', { what });
    }
  }
  function countSuffix(row) {
    if (row.target === 'station') return ' · ' + uiText('count.steps', { count: row.steps || 0 });
    if (row.target === 'step') return ' · ' + uiText('workspace.history.blocks', { count: row.blocks || 0 });
    return '';
  }
  function tone(row) {
    if (row.type === 'text') return textKind(row.words);
    if (row.type === 'media' && row.action !== 'changed') return row.action;
    return { added: 'added', removed: 'removed', moved: 'moved', order: 'moved', setting: 'settings', settings: 'settings',
      translation: 'translation' }[row.type] || 'changed';
  }
  function changeIcon(kind) {
    const holder = node('span', null, 'xc-change-icon');
    holder.setAttribute('aria-hidden', 'true');
    const svg = doc.createElementNS(SVG, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('focusable', 'false');
    const shape = doc.createElementNS(SVG, 'path');
    shape.setAttribute('d', CHANGE_ICONS[kind]);
    svg.append(shape);
    holder.append(svg);
    return holder;
  }
  // The earlier and the later wording, with removed and added words marked.
  function diffBox(parts) {
    const box = node('div', null, 'xc-diff');
    const side = (label, mark, tag, name) => {
      const row = node('div', null, 'xc-diff-side');
      row.dataset.side = name;
      const text = node('p', null, 'xc-diff-text');
      text.translate = false;
      for (const [op, value] of parts) {
        if (op === '=') text.append(value);
        else if (op === mark) text.append(node(tag, value));
      }
      row.append(node('span', label, 'xc-diff-label'), text);
      return row;
    };
    const kind = textKind(parts);
    if (kind !== 'added') box.append(side(uiText('workspace.history.before'), '-', 'del', 'before'));
    if (kind !== 'removed') box.append(side(uiText('workspace.history.after'), '+', 'ins', 'after'));
    return box;
  }
  function changeRow(row) {
    const item = node('li', null, 'xc-change');
    item.dataset.change = tone(row);
    const body = node('div', null, 'xc-change-body');
    body.append(node('p', describe(row), 'xc-change-title'));
    // The words of the course itself: what was added, removed or moved, or which step moved away.
    const detail = row.preview || (row.type === 'moved' && row.target === 'step' ? row.title || row.fromStation : '');
    if (detail) {
      const quote = userText('p', detail);
      quote.className = 'xc-change-preview';
      body.append(quote);
    }
    if (row.type === 'text') body.append(diffBox(row.words));
    item.append(changeIcon(item.dataset.change), body);
    return item;
  }
  function changeList(rows) {
    const list = node('ul', null, 'xc-changes');
    list.append(...rows.map(changeRow));
    return list;
  }
  // "Station 2 · Pijn begrijpen"; a title that already starts with "Station 2" stands on its own.
  function placeHeading(tag, label, title, className) {
    const heading = node(tag, null, className);
    const text = node('span', null, 'xc-change-place-text');
    const numbered = title && window.Xped.i18n.searchKey(title).startsWith(window.Xped.i18n.searchKey(label));
    if (!numbered) text.append(label);
    if (title) text.append(...(numbered ? [] : [' · ']), userText('span', title));
    heading.append(text);
    return heading;
  }
  function changeGroup(group) {
    const section = node('section', null, 'xc-change-group');
    section.dataset.place = group.kind;
    if (group.state) section.dataset.state = group.state;
    let heading;
    if (group.kind === 'station') {
      heading = placeHeading('h4', uiText('workspace.history.stationHeading', { number: number(group.number) }), group.title, 'xc-change-place');
      const badge = node('span', number(group.number), 'xc-change-number');
      badge.setAttribute('aria-hidden', 'true');
      heading.prepend(badge);
    } else {
      const label = { course: uiText('workspace.course'), start: uiText('workspace.history.start'),
        completion: uiText('workspace.history.completion'), feedback: uiText('feedbackEditor.title') }[group.kind];
      heading = placeHeading('h4', label, '', 'xc-change-place');
    }
    section.append(heading);
    if (group.changes.length) section.append(changeList(group.changes));
    for (const step of group.steps || []) {
      const part = node('section', null, 'xc-change-step');
      if (step.state) part.dataset.state = step.state;
      part.append(placeHeading('h5', uiText('workspace.history.stepHeading', { number: number(step.number) }), step.title, 'xc-change-step-title'),
        changeList(step.changes));
      section.append(part);
    }
    return section;
  }
  function historyHours(entry, hours) {
    const group = node('div', null, 'xc-history-hours');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', uiText('workspace.history.hours', { day: dayText(entry.day) }));
    for (const [index, item] of hours.entries()) {
      const time = knownTime(item) ? (savedOn(item.savedAt) === item.day ? clock(item.savedAt) : shortStamp(item.savedAt)) : dayText(item.day);
      const label = item.current ? uiText('workspace.history.currentVersion') : uiText('workspace.history.dayEnd');
      const button = action(index ? time : label + ' · ' + time, () => showVersion(item.id, { hour: true }), 'xc-history-hour');
      button.setAttribute('aria-pressed', String(entry.id === item.id));
      group.append(button);
    }
    return group;
  }
  function versionDetail(entry, data) {
    const hours = history.filter(item => item.day === entry.day);
    const head = node('header', null, 'xc-history-head');
    const titles = node('div', null, 'xc-history-titles');
    const heading = capital(dayText(entry.day, { year: true }));
    titles.append(node('h3', entry.current ? versionTitle(entry) + (entry.today ? '' : ' · ' + heading) : heading));
    const saved = data.version.savedAt, meta = [];
    if (knownTime(data.version)) {
      meta.push(savedOn(saved) === entry.day ? uiText('workspace.history.lastEdit', { time: clock(saved) })
        : uiText('workspace.history.lastEditOn', { date: shortDay(saved), time: clock(saved) }));
    }
    if (data.previous) {
      const previous = data.previous;
      const stamp = previous.day.slice(0, 4) === entry.day.slice(0, 4) ? shortStamp : longStamp;
      const date = knownTime(previous) ? stamp(previous.savedAt) : dayText(previous.day, { year: true });
      meta.push(uiText('workspace.history.comparedWith', { date }));
    }
    if (meta.length) titles.append(node('p', meta.join(' · '), 'xc-history-when'));
    head.append(titles);
    if (hours.length > 1) head.append(historyHours(entry, hours));
    if (!entry.current) {
      const actions = node('div', null, 'xc-history-actions');
      if (workspace.canCreate) actions.append(action(uiText('workspace.history.copy'), () => copyDialog(entry)));
      if (workspace.course.role === 'owner') {
        actions.append(action(uiText('workspace.history.delete'), () => deleteVersionDialog(entry), 'btn xc-history-delete'));
      }
      if (actions.childElementCount) head.append(actions);
    }
    const parts = [head];
    if (data.version.first) {
      parts.push(noticeBox('info', uiText('workspace.history.oldestHelp', {
        stations: uiText('count.stations', { count: data.outline.stations }), steps: uiText('count.steps', { count: data.outline.steps }),
      })));
    } else if (!data.groups.length) {
      parts.push(emptyState(uiText('workspace.history.noVisibleChanges'), uiText('workspace.history.noVisibleChangesHelp')));
    } else {
      const totals = data.totals;
      parts.push(node('p', uiText('workspace.history.changes', { count: totals.changes })
        + (totals.steps ? ' ' + uiText('workspace.history.inSteps', { count: totals.steps }) : ''), 'xc-history-totals'));
      parts.push(...data.groups.map(changeGroup));
    }
    return parts;
  }
  function copyDialog(entry) {
    // The same date and time as the copy's title, also for an edit after midnight.
    const when = knownTime(entry) ? longStamp(entry.savedAt) : dayText(entry.day, { year: true });
    dialog(uiText('workspace.history.copy'), [node('p', uiText('workspace.history.copyHelp', { date: when }), 'xc-dialog-hint')],
      uiText('workspace.history.copyConfirm'), async () => {
        const version = epoch;
        const result = await api(historyEndpoint + '/' + encodeURIComponent(entry.id) + '/copy', { interfaceLanguage: lang });
        if (!isCurrent(version)) return;
        const href = '/expedities/' + encodeURIComponent(result.expedition.id);
        const title = result.expedition.title;
        let message = uiText('workspace.history.copied', { title });
        if (result.missingAudio) message = uiText('workspace.history.copiedMissingFiles', { count: result.missingMedia, title });
        else if (result.missingMedia) message = uiText('workspace.history.copiedMissing', { count: result.missingMedia, title });
        const done = noticeBox(result.missingMedia ? 'warning' : 'success', message, [link(uiText('workspace.history.openCopy'), href, 'btn small')]);
        done.classList.add('xc-history-copied');
        const panel = $('history-panel');
        panel?.querySelector('.xc-history-copied')?.remove();
        if (historyShown === entry.id) panel?.querySelector('.xc-history-head')?.after(done);
      });
  }
  function deleteVersionDialog(entry) {
    const date = knownTime(entry) ? longStamp(entry.savedAt) : dayText(entry.day, { year: true });
    const text = node('p', uiText('workspace.history.deleteHelp', { date }), 'xc-dialog-hint');
    dialog(uiText('workspace.history.deleteTitle'), [text], uiText('workspace.history.delete'), async () => {
      const version = epoch;
      await api(historyEndpoint + '/' + encodeURIComponent(entry.id), { versionId: entry.id }, version, 'DELETE');
      if (!isCurrent(version)) return;
      ++historyAsked;
      const index = history.findIndex(item => item.id === entry.id);
      historyCache.clear();
      if (index >= 0) history.splice(index, 1);
      const next = history.find(item => item.day === entry.day) || history[index] || history[index - 1];
      historyShown = next?.id || '';
      if (index <= 1) {
        // The comparison with the current course may have changed, or the history may now be empty.
        history = null;
        await loadHistory();
      } else {
        const newer = history[index - 1];
        delete newer.summary;
        newer.first = index === history.length && !historyBefore;
        showHistory();
      }
      if (!isCurrent(version)) return;
      notice(uiText('workspace.history.deleted'));
      $('dialog').addEventListener('close', () => {
        const host = $('history');
        const target = host?.querySelector('[aria-pressed=true]') || $('history-panel') || host;
        target?.focus({ preventScroll: true });
      }, { once: true });
    }, { danger: true });
  }
  function selectHistoryTab() {
    const day = history.find(item => item.id === historyShown)?.day;
    for (const tab of $('history').querySelectorAll('[role=tab]')) {
      const chosen = tab.dataset.day === day;
      tab.setAttribute('aria-selected', String(chosen));
      tab.tabIndex = chosen ? 0 : -1;
    }
  }
  async function showVersion(id, options = {}) {
    const entry = history.find(item => item.id === id);
    if (!entry) return;
    historyShown = id;
    selectHistoryTab();
    const asked = ++historyAsked, version = epoch, panel = $('history-panel');
    panel.setAttribute('aria-labelledby', 'xc-day-' + entry.day);
    let data = historyCache.get(id);
    if (!data) {
      panel.setAttribute('aria-busy', 'true');
      if (options.hour) {
        // Keep the time buttons in place while the comparison loads. No action may target the prior hour.
        panel.querySelector('.xc-history-actions')?.setAttribute('inert', '');
      } else {
        panel.replaceChildren(node('p', uiText('workspace.loading'), 'xc-state-loading'));
      }
      try {
        data = await api(historyEndpoint + '/' + encodeURIComponent(id), undefined, version);
      } catch (error) {
        if (asked !== historyAsked || !isCurrent(version)) return;
        panel.replaceChildren(noticeBox('error', error.message, [action(uiText('workspace.retry'), () => showVersion(id))]));
        panel.setAttribute('aria-busy', 'false');
        return;
      }
      if (asked !== historyAsked || !isCurrent(version)) return;
      if (historyCache.size >= 12) historyCache.delete(historyCache.keys().next().value);
      historyCache.set(id, data);
    }
    panel.replaceChildren(...versionDetail(entry, data));
    panel.setAttribute('aria-busy', 'false');
    // In one column the changes stand below the list: bring them into view.
    if (options.hour) panel.querySelector('[aria-pressed=true]')?.focus({ preventScroll: true });
    else if (!options.initial && window.matchMedia('(max-width: 900px)').matches) {
      const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      panel.scrollIntoView({ block: 'start', behavior: reduced ? 'auto' : 'smooth' });
    }
  }
  // Arrow keys move between days, Home and End jump to the newest and the oldest; Enter or Space shows a day.
  function moveBetweenDays(event) {
    const tabs = [...event.currentTarget.querySelectorAll('[role=tab]')];
    const index = tabs.indexOf(doc.activeElement);
    const next = { ArrowDown: index + 1, ArrowRight: index + 1, ArrowUp: index - 1, ArrowLeft: index - 1, Home: 0, End: tabs.length - 1 }[event.key];
    if (index < 0 || next === undefined) return;
    event.preventDefault();
    const target = tabs[Math.max(0, Math.min(tabs.length - 1, next))];
    for (const tab of tabs) tab.tabIndex = tab === target ? 0 : -1;
    target.focus();
  }
  function historyDays() {
    const rail = node('div', null, 'xc-history-days');
    const list = node('div');
    list.setAttribute('role', 'tablist');
    list.setAttribute('aria-orientation', 'vertical');
    list.setAttribute('aria-label', uiText('workspace.history.days'));
    const days = new Map();
    for (const entry of history) {
      if (!days.has(entry.day)) days.set(entry.day, []);
      days.get(entry.day).push(entry);
    }
    let previousWeek;
    for (const hours of days.values()) {
      const entry = hours[0];
      if (!entry.today && entry.week !== previousWeek) {
        const [year, week] = entry.week.split('-W');
        const label = node('div', uiText('workspace.history.week', { week: Number(week), year }), 'xc-history-week');
        label.id = 'xc-week-' + entry.week;
        label.setAttribute('role', 'presentation');
        list.append(label);
        previousWeek = entry.week;
      }
      const tab = node('button', null, 'xc-history-day');
      tab.type = 'button';
      tab.id = 'xc-day-' + entry.day;
      tab.dataset.day = entry.day;
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-controls', 'xc-history-panel');
      if (!entry.today) tab.setAttribute('aria-describedby', 'xc-week-' + entry.week);
      tab.append(node('span', versionTitle(entry), 'xc-history-date'), node('span', versionMeta(entry, hours.length), 'xc-history-meta'));
      tab.addEventListener('click', () => showVersion(entry.id));
      list.append(tab);
    }
    list.addEventListener('keydown', moveBetweenDays);
    list.addEventListener('focusout', event => {
      if (!list.contains(event.relatedTarget) && history) selectHistoryTab();
    });
    rail.append(list);
    if (historyBefore) rail.append(action(uiText('workspace.history.older'), loadEarlier, 'btn xc-history-older'));
    return rail;
  }
  async function loadEarlier(event) {
    const button = event.currentTarget, version = epoch, previous = history;
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    try {
      const result = await api(historyEndpoint + '?before=' + encodeURIComponent(historyBefore), undefined, version);
      if (!isCurrent(version) || history !== previous || !button.isConnected) return;
      history.push(...result.versions);
      historyBefore = result.before;
      const old = button.closest('.xc-history-days');
      const rail = historyDays();
      old.replaceWith(rail);
      selectHistoryTab();
      const next = result.versions[0];
      const focus = next ? $('day-' + next.day) : rail.querySelector('[aria-selected=true]');
      focus?.focus();
    } catch (error) {
      if (isCurrent(version)) notice(error.message, null, 'error');
    } finally {
      button.disabled = false;
      button.removeAttribute('aria-busy');
    }
  }
  function showHistory() {
    const host = $('history');
    host.tabIndex = -1;
    if (!history.length) {
      host.replaceChildren(emptyState(uiText('workspace.history.emptyTitle'), uiText('workspace.history.emptyText')));
      return;
    }
    const panel = node('section', null, 'xc-history-detail');
    panel.id = 'xc-history-panel';
    panel.setAttribute('role', 'tabpanel');
    panel.tabIndex = 0;
    const layout = node('div', null, 'xc-history-layout');
    layout.append(historyDays(), panel);
    host.replaceChildren(layout);
    void showVersion(history.some(entry => entry.id === historyShown) ? historyShown : history[0].id, { initial: true });
  }
  // Asked again each time the tab opens, so "Vandaag" includes edits made meanwhile, also on this page.
  async function loadHistory() {
    if (historyLoading) return historyLoading;
    const version = epoch, host = $('history');
    if (!history) host.replaceChildren(node('p', uiText('workspace.loading'), 'xc-state-loading'));
    host.setAttribute('aria-busy', 'true');
    host.inert = true;
    historyLoading = (async () => {
      try {
        const result = await api(historyEndpoint, undefined, version);
        if (!isCurrent(version)) return;
        history = Array.isArray(result.versions) ? result.versions : [];
        historyBefore = result.before;
        // A removed version changes the comparison for its neighbour.
        historyCache.clear();
        if (result.currentDetail) historyCache.set('current', result.currentDetail);
        showHistory();
      } catch (error) {
        if (!isCurrent(version)) return;
        // A list that is already shown stays; only a first load becomes the error.
        if (history) notice(error.message, null, 'error');
        else host.replaceChildren(noticeBox('error', error.message, [action(uiText('workspace.retry'), () => loadHistory())]));
      } finally {
        if (isCurrent(version)) {
          historyLoading = null;
          host.inert = false;
          host.setAttribute('aria-busy', 'false');
        }
      }
    })();
    return historyLoading;
  }
  // In a narrow window the course tabs scroll sideways: the chosen tab is brought into view there,
  // without moving the page or focus.
  function revealTab(tab, smooth) {
    const strip = tab.parentElement;
    if (!strip || strip.scrollWidth <= strip.clientWidth) return;
    const box = tab.getBoundingClientRect(), frame = strip.getBoundingClientRect();
    if (box.left >= frame.left && box.right <= frame.right) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    strip.scrollTo({ left: strip.scrollLeft + box.left - frame.left - (frame.width - box.width) / 2, behavior: smooth && !reduced ? 'smooth' : 'auto' });
  }
  let shownOnArrival = false;
  function showView(chosen = false) {
    if (teamPage || !workspace) return;
    const anchors = [...content.querySelectorAll('[data-view]')];
    const selected = anchors.find(a => a.hash === location.hash) || anchors.find(a => a.dataset.view === (workspace.course.role === 'translate' ? 'vertalingen' : 'overzicht'));
    for (const a of anchors) {
      const active = a === selected;
      if (active) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
      $(a.dataset.view).hidden = !active;
    }
    revealTab(selected, chosen === true);
    // Keep the originating course tab on ordinary links, including open in a new tab.
    for (const link of content.querySelectorAll('a[href]')) {
      const destination = new URL(link.href);
      if (destination.origin !== location.origin || destination.pathname !== path + '/bewerken') continue;
      destination.searchParams.set('tab', selected.dataset.view);
      link.href = destination.href;
    }
    if (['delen', 'instellingen'].includes(selected.dataset.view)) void loadSharing(selected.dataset.view === 'delen');
    if (selected.dataset.view === 'versies') void loadHistory();
    // Coming from Delen in the editor, the keyboard starts in the sharing panel, unless it already went somewhere
    // while the page loaded. Other addresses of a tab open it without moving the page or focus.
    let arrival = '';
    if (!shownOnArrival) {
      try {
        arrival = sessionStorage.getItem('xped-arrive-at') || '';
        sessionStorage.removeItem('xped-arrive-at');
      } catch { /* The page opens as usual. */ }
    }
    const untouched = !document.activeElement || document.activeElement === document.body;
    if (!chosen && untouched && arrival === selected.dataset.view) {
      const heading = $(selected.dataset.view).querySelector('h2');
      if (heading) {
        heading.tabIndex = -1;
        heading.focus({ preventScroll: true });
        heading.scrollIntoView({ block: 'nearest' });
      }
    }
    shownOnArrival = true;
  }
  async function loadSharing(refresh = false) {
    if (sharing && !refresh) return;
    if (loading) return loading;
    const version = epoch;
    const initial = !sharing;
    if (initial) {
      $('learner-link').replaceChildren();
      $('sharing-status').textContent = uiText('workspace.loading');
      if ($('pause-status')) $('pause-status').textContent = uiText('workspace.loading');
    }
    loading = (async () => {
      try {
        const result = await api(shareEndpoint);
        if (!isCurrent(version)) return;
        if (initial) {
          $('sharing-status').replaceChildren();
          // Later access and group responses may predate an edit in Settings.
          if ($('paused-message')) {
            $('pause-status').replaceChildren();
            $('paused-message').value = result.share.pausedMessage || '';
            bindAutosave($('paused-message'), $('pause-status'), async pausedMessage => {
              const saved = await api(shareEndpoint, { action: 'update_public', pausedMessage });
              sharing.share.pausedMessage = saved.share.pausedMessage;
            });
            $('paused-message').disabled = false;
            $('sharing-settings').disabled = false;
            for (const button of content.querySelectorAll('#xc-delen [data-xc-open], [data-xc-open="rotate"]')) button.disabled = false;
          }
        }
        sharing = result;
        showSharing();
      } catch (error) {
        if (!isCurrent(version)) return;
        const retry = () => isCurrent(version) && loadSharing(true);
        if (initial) {
          $('sharing-status').replaceChildren();
          showRetry($('learner-link'), error, retry, () => $('learner-link').querySelector('a'));
          if ($('pause-status')) showRetry($('pause-status'), error, retry, () => $('paused-message'));
        } else {
          window.Xped.ux.toast(error.message, { type: 'error', scope: 'collaboration',
            action: { label: uiText('workspace.retry'), onClick: retry },
          });
        }
      } finally { if (isCurrent(version)) loading = null; }
    })();
    return loading;
  }
  let groupPreviewObserver;
  function showGroupPreviews(host) {
    // Generate only visible codes. Opening Settings should never render 50 thumbnails.
    const render = element => {
      loadQR().then(() => {
        if (!element.isConnected) return;
        const svg = window.XpedElearningQR.createSvgElement(element.href);
        svg.setAttribute('aria-hidden', 'true');
        element.replaceChildren(svg);
      }).catch(() => { element.textContent = uiText('workspace.imageFailed'); });
    };
    if ('IntersectionObserver' in window) {
      groupPreviewObserver = new IntersectionObserver((entries, observer) => {
        for (const entry of entries) if (entry.isIntersecting) {
          observer.unobserve(entry.target);
          render(entry.target);
        }
      }, { rootMargin: '250px' });
    }
    for (const element of host.querySelectorAll('.xc-group-code[href]')) {
      if (groupPreviewObserver) groupPreviewObserver.observe(element);
      else render(element);
    }
  }
  async function loadGroupCounts(host) {
    const counts = host.querySelectorAll('.xc-group-count');
    if (!counts.length || $('delen').hidden) return;
    const snapshot = sharing;
    try {
      // One projection per tab visit. Renaming or toggling settings should not
      // make the server read the entire session history again.
      snapshot.counts ||= api(shareEndpoint + '?groupCounts=1');
      const { groupCounts } = await snapshot.counts;
      for (const count of counts) {
        const value = groupCounts[count.dataset.group];
        count.textContent = uiText('workspace.groupSharedSessions', { count: Number.isInteger(value) ? value : 0 });
      }
    } catch (_error) {
      snapshot.counts = null;
      // The report remains available even if its counts could not be loaded.
      for (const count of counts) count.textContent = uiText('workspace.results');
    }
  }
  function groupCard(group, data) {
    const card = $('group-card').content.firstElementChild.cloneNode(true);
    const menu = card.querySelector('details');
    const trigger = menu.querySelector('summary');
    const results = path + '/resultaten?cohort=' + encodeURIComponent(group.slug) + '&kind=self';
    const status = card.querySelector('.xc-group-status');
    const count = card.querySelector('.xc-group-count');
    card.querySelector('strong').textContent = group.name;
    count.dataset.group = group.slug;
    count.href = menu.querySelector('a').href = results;
    count.title = uiText('workspace.results') + ' · ' + group.name;
    count.textContent = uiText('workspace.loading');
    const state = group.paused ? 'paused' : data.enabled ? 'active' : 'off';
    card.dataset.state = state;
    status.textContent = group.paused ? uiText('workspace.groupPaused')
      : data.enabled ? uiText('workspace.groupActive') : uiText('workspace.groupOff');
    if (group.paused) status.title = uiText('workspace.groupPauseHelp');
    trigger.setAttribute('aria-label', uiText('workspace.groupOptions', { name: group.name }));
    menu.querySelector('[data-group-edit]').onclick = () => { trigger.focus(); groupDialog(group); };
    const toggle = menu.querySelector('[data-group-toggle]');
    toggle.textContent = group.paused ? uiText('workspace.groupResume') : uiText('workspace.groupPause');
    toggle.title = group.paused ? uiText('workspace.groupResumeHelp') : uiText('workspace.groupPauseHelp');
    toggle.onclick = async () => {
      toggle.disabled = true;
      try {
        await saveGroups({ update: { slug: group.slug, field: 'paused', previous: !!group.paused, value: !group.paused } },
          toggle.title);
        const updated = $('groups').querySelector('[data-group="' + CSS.escape(group.slug) + '"]');
        updated?.closest('li').querySelector('summary')?.focus({ preventScroll: true });
      } catch (error) { toggle.disabled = false; notice(error.message, null, 'error'); }
    };
    menu.querySelector('[data-group-remove]').onclick = () => {
      trigger.focus();
      dialog(uiText('workspace.remove'), [userText('strong', group.name), node('p', uiText('workspace.confirmRemoveGroup'))],
        uiText('workspace.confirm'), () => saveGroups({ remove: group.slug, previous: group }, uiText('workspace.groupRemoved')),
        { danger: true });
    };
    if (data.token) {
      const full = safeURL('/start/' + encodeURIComponent(data.token) + '?cohort=' + encodeURIComponent(group.slug));
      const preview = card.querySelector('.xc-group-code');
      preview.href = full;
      preview.title = full;
      preview.setAttribute('aria-label', uiText('workspace.learnerLink') + ' · ' + group.name);
      const qr = card.querySelector('[data-group-qr]');
      qr.onclick = () => showQR(full, qr, !data.enabled, group);
      const copy = card.querySelector('[data-group-copy]');
      copy.setAttribute('aria-label', uiText('workspace.copyLink'));
      copy.onclick = () => copyLink(full, group.name, copy);
    } else {
      card.querySelector('.xc-group-code').remove();
      card.querySelector('.xc-group-tools').remove();
    }
    return card;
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
      const cards = workspace.course.deliveryMode !== 'presentation';
      groupsHost.classList.toggle('xc-group-grid', cards && !!groups.length);
      $('groups-help').textContent = cards ? uiText('workspace.groupCardsHelp') : uiText('workspace.groupsHelp');
      if (groupsCount) groupsCount.textContent = uiText('workspace.groupsCount', { count: allGroups.length, max: MAX_GROUPS });
      if (addGroupBtn) {
        addGroupBtn.disabled = allGroups.length >= MAX_GROUPS;
        addGroupBtn.title = allGroups.length >= MAX_GROUPS ? uiText('workspace.groupsLimitReached') : '';
      }
      groupPreviewObserver?.disconnect();
      groupsHost.replaceChildren();
      if (!groups.length) {
        groupsHost.append(emptyState(uiText('workspace.noGroupsTitle'), uiText('workspace.noGroupsYet'), [], 'li'));
      } else if (cards) {
        for (const group of groups) groupsHost.append(groupCard(group, data));
        showGroupPreviews(groupsHost);
        void loadGroupCounts(groupsHost);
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
      info.title = member.email;
      row.append(info, action(uiText('workspace.changeRole'), () => memberDialog(member), 'xc-text-action'));
      const remove = action(uiText('workspace.remove'), () => confirmInline(remove, uiText('workspace.confirmRemoveAccess'), () => revoke('member', member)), 'xc-text-action is-danger');
      row.append(remove); members.append(row);
    }
    for (const grant of sharing.grants) {
      const row = node('li'), info = node('span', null, 'xc-person-info');
      info.title = grant.label || uiText('workspace.translatorLink');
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
    if (change.add) sharing.counts = null;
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
    nameInput.maxLength = 48;
    nameInput.placeholder = uiText('workspace.groupNamePlaceholder');
    if (existing) nameInput.value = existing.name || '';
    const newGroupHelp = workspace.course.deliveryMode === 'presentation' ? uiText('workspace.groupCreateHint') : uiText('workspace.groupNewHelp');
    const help = node('p', existing ? uiText('workspace.groupRenameHint') : newGroupHelp, 'xc-dialog-hint');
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
        await saveGroups(change, existing ? uiText('workspace.groupUpdated') : uiText('workspace.groupAdded'),
          !existing && workspace.course.deliveryMode === 'presentation');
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
    const role = person.courses[0]?.role || 'edit';
    return person.courses.some(course => course.role !== role) ? 'mixed' : role;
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
    const assignedIds = new Set(person.courses.map(course => course.id));
    // Applying a single author role would also turn any translation assignments into edits.
    const originalRole = person.author && person.courses.some(course => course.role === 'translate')
      ? 'mixed' : primaryRoleOf(person);
    if (!person.admin) {
      const choices = [['author', roles.author], ['edit', roles.edit], ['translate', roles.translate]];
      if (originalRole === 'mixed') choices.unshift(['mixed', roles.mixed]);
      const role = field(uiText('workspace.role'), 'role', null, choices);
      const select = role.lastChild;
      select.value = presetRole || originalRole;
      const selection = node('fieldset', null, 'xc-course-checks');
      selection.append(node('legend', uiText('workspace.courses')));
      const note = node('p');
      selection.append(note);
      const updateNote = () => {
        selection.disabled = select.value === 'mixed';
        if (selection.disabled) {
          for (const input of selection.elements) input.checked = assignedIds.has(input.value);
          note.textContent = uiText('workspace.mixedRolesHelp');
        } else {
          note.textContent = select.value === 'author' ? uiText('workspace.authorHelp') : uiText('workspace.selectCourses');
        }
      };
      select.addEventListener('change', updateNote);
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
      updateNote();
      fields.push(role, selection);
    }

    dialog(uiText('workspace.editMember'), fields, uiText('workspace.save'), async data => {
      const payload = {
        email: person.email,
        name: String(data.get('name') || '').trim(),
        avatarInitials: String(data.get('avatarInitials') || '').trim().toUpperCase(),
        avatarTone: String(data.get('avatarTone') || currentTone),
      };
      // A profile save must leave assignments, including any made in another tab, untouched.
      const chosenRole = data.get('role');
      const chosenCourses = data.getAll('courses');
      const changedCourses = chosenCourses.length !== assignedIds.size || chosenCourses.some(id => !assignedIds.has(id));
      if (!person.admin && chosenRole && chosenRole !== 'mixed' && (chosenRole !== originalRole || changedCourses)) {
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
        if (currentRole === 'mixed' || (value !== 'author' && !courseIds.length)) {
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

  function isActivePerson(person) { return !!(person.active || person.admin); }

  function showTeam() {
    const people = workspace.people;
    const activeCount = people.filter(isActivePerson).length;
    const invitedCount = people.length - activeCount;
    $('team-count').textContent = uiText('workspace.people', { count: people.length });

    const filters = node('div', null, 'ac-segments xc-team-filters');
    const card = node('div', null, 'xc-team-card');
    filters.setAttribute('role', 'group');
    filters.setAttribute('aria-label', uiText('workspace.filterByStatus'));
    [
      ['all', uiText('workspace.filterAll'), people.length],
      ['active', uiText('workspace.active'), activeCount],
      ['invited', uiText('workspace.invited'), invitedCount],
    ].forEach(([key, label, count]) => {
      const btn = action('', () => {
        if (teamFilter === key) return;
        teamFilter = key;
        filters.querySelectorAll('button').forEach(button => button.setAttribute('aria-pressed', String(button === btn)));
        showTeamMembers(card);
      }, 'xc-filter-pill');
      btn.setAttribute('aria-pressed', String(teamFilter === key));
      btn.append(node('span', label), node('span', number(count), 'xc-filter-count'));
      filters.append(btn);
    });

    $('team-list').replaceChildren(filters, card);
    showTeamMembers(card);
  }

  function showTeamMembers(card) {
    const filteredPeople = workspace.people.filter(person => {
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
      // The name says whom the button edits; the address is part of it, as a long one can end in an ellipsis.
      idBtn.setAttribute('aria-label', uiText('workspace.edit') + ' · ' + (person.name ? person.name + ', ' + person.email : person.email));
      idBtn.title = person.email;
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
    card.replaceChildren(table);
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
  // Only your own room is resumable. A Studio admin can stop each colleague's room separately.
  function showLive(status) {
    const present = $('present');
    const own = status?.session, others = status?.others || [];
    // Keep the buttons in place when a presenter advances to the next slide.
    const rooms = workspace.studioAdmin
      ? [own, ...others.slice().sort((a, b) => b.startedAt - a.startedAt || a.code.localeCompare(b.code))].filter(Boolean)
      : [own || others[0]].filter(Boolean);
    const key = rooms.map(room => [room === own, room.code, room.startedAt].join(':')).join('|');
    liveStatus = status;
    if (!present || key === liveKey) return;
    liveKey = key;
    // Focus on the stop button or on the button that continues a presentation that ended meanwhile goes to the
    // button that starts one, also when the button that continued it is no longer there.
    const focused = $('live')?.contains(doc.activeElement) && doc.activeElement.id;
    const onPresent = doc.activeElement === present;
    present.textContent = own ? uiText('workspace.presentResume') : uiText('workspace.present');
    showPrimaryAction(workspace.course);
    $('live')?.remove();
    if (rooms.length) {
      const list = node('div', null, 'xc-live-list');
      list.id = 'xc-live';
      for (const room of rooms) list.append(liveStrip(room, room === own));
      present.closest('.xc-hero-actions').after(list);
    }
    if (focused) (doc.getElementById(focused) || startButton())?.focus();
    else if (onPresent && !own) startButton()?.focus();
  }
  function liveStrip(shown, own) {
    const strip = node('div', null, 'xc-live');
    const badge = node('span', null, 'xc-live-badge');
    const dot = node('span', null, 'xc-live-dot');
    dot.setAttribute('aria-hidden', 'true');
    badge.append(dot, uiText('workspace.presentLive'));
    const mark = '\u2063';
    const message = own ? uiText('workspace.presentLiveOwn', { code: mark }) : uiText('workspace.presentLiveOther', { code: mark });
    const [before, after = ''] = message.split(mark);
    const text = node('p', null, 'xc-live-text');
    text.id = 'xc-live-text-' + shown.code;
    // The code stays on one line with the word before it.
    text.append(before.replace(/ $/, '\u00a0'), userText('strong', codeText(shown.code)), after);
    strip.append(badge, text);
    if (own || workspace.studioAdmin) {
      if (!own) text.append(node('span', uiText('workspace.presentStarted', { when: shortStamp(shown.startedAt) }), 'xc-live-time'));
      const stop = action(uiText('workspace.presentStop'), () => stopDialog(shown, own, stop), 'btn small danger xc-live-stop');
      stop.id = 'xc-live-stop-' + shown.code;
      stop.setAttribute('aria-describedby', text.id);
      strip.append(stop);
    }
    return strip;
  }
  // Stopping takes the same way as the end button of the presenter: phones get their closing card.
  function stopDialog(room, own, opener) {
    let target = room;
    const matches = session => session?.code === target.code && session.startedAt === target.startedAt;
    const details = node('div', null, 'xc-live-target');
    function showTarget() {
      details.replaceChildren(userText('strong', workspace.course.title), node('span', uiText('workspace.presentSession', {
        code: codeText(target.code).replace(' ', '\u00a0'), when: shortStamp(target.startedAt),
      })));
    }
    showTarget();
    const kept = workspace.course.share?.collectResponses;
    const help = node('p', (own ? '' : uiText('workspace.presentStopColleague') + ' ')
      + uiText('workspace.presentStopHelp') + (kept ? ' ' + uiText('workspace.presentStopKept') : ''));
    // When another presentation started meanwhile, the dialog asks again about that one.
    const question = noticeBox('warning', '');
    question.hidden = true;
    dialog(uiText('workspace.presentStopTitle'), [details, help, question], uiText('workspace.presentStopConfirm'), async () => {
      const version = epoch;
      question.hidden = true;
      // Never redirect a colleague's stop to another presentation, even one by the same person.
      const status = await askLive(version);
      if (!isCurrent(version)) return;
      if (own && status.session && !matches(status.session)) {
        target = status.session;
        showTarget();
        question.querySelector('.ac-notice-text').textContent = uiText('workspace.presentStopOther', { code: codeText(target.code).replace(' ', '\u00a0') });
        question.hidden = false;
        return false;
      }
      let running = own ? matches(status.session) : status.others.some(matches);
      if (running) {
        try {
          await api('/api/elearning/live-sessions/' + encodeURIComponent(target.code), {
            status: 'ended', stopTarget: { expeditionId: courseId, code: target.code, startedAt: target.startedAt },
          }, version, 'PATCH');
        } catch (error) {
          // A session that is gone is over as well.
          if (error.status !== 404) throw error;
          running = false;
        }
        if (!isCurrent(version)) return;
        // An answer to a question asked before now may still say it runs; the next answer says what runs.
        liveStopped = liveAsked;
        try {
          await askLive(version);
        } catch (_) {
          if (isCurrent(version)) showLive({
            session: matches(liveStatus?.session) ? null : liveStatus?.session,
            others: (liveStatus?.others || []).filter(other => !matches(other)),
          });
        }
        if (!isCurrent(version)) return;
      }
      notice(running ? uiText('workspace.presentStopped') : uiText('workspace.presentAlreadyStopped'));
    }, { danger: true });
    // Never leave focus on another room's stop button, including after a refresh while the dialog was open.
    $('dialog').addEventListener('close', () => {
      (doc.getElementById(opener.id) || startButton())?.focus();
    }, { once: true });
  }
  function bindControls() {
    $('present')?.addEventListener('click', choosePresentationLanguage);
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
    autosaves.clear();
    if ($('dialog')?.open) $('dialog').close();
    if (coverURL) { URL.revokeObjectURL(coverURL); coverURL = ''; }
    window.Xped.ux.clearToasts('collaboration');
    identity = user; task = workspace = sharing = loading = liveStatus = null;
    history = historyLoading = historyBefore = null; historyShown = ''; historyCache.clear();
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
      window.Xped.sidebar.clearPreview();
      // A course that no longer exists says so once and offers the way back, not a retry.
      if (error.status === 404 && !teamPage) state(uiText('workspace.courseGone'), { courses: true, tone: 'warning' });
      else state(error.status === 403 ? uiText('workspace.forbidden') : error.message,
        { contact: error.status === 403, retry: error.status !== 403, courses: error.status === 403 && !teamPage, tone: 'error' });
    }
  }
  $('retry').addEventListener('click', () => load(auth?.currentUser));
  window.addEventListener('hashchange', () => showView(true));
  doc.addEventListener('visibilitychange', () => { if (doc.hidden) clearTimeout(liveTimer); else checkLiveSoon(); });
  // Back from the presenter, the browser may show this page as it was left.
  window.addEventListener('pageshow', event => { if (event.persisted) checkLiveSoon(); });
  try {
    auth = window.Xped.bootstrap.getAuth();
    client = window.Xped.auth.createAuthClient(auth);
    auth.onAuthStateChanged(load);
  } catch (_) { state(uiText('workspace.authUnavailable'), { tone: 'warning' }); }
})();
