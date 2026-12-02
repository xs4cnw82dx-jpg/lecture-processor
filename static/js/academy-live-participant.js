(function () {
  'use strict';

  var doc = document;
  var i18n = window.Xped && window.Xped.i18n ? window.Xped.i18n : { language: 'nl', t: function (k) { return k; } };
  var uiText = i18n.t;
  var SUPPORTED_LANGS = ['nl', 'de', 'en'];
  var QUESTIONS = ['mcq', 'image_choice', 'myth_fact', 'scale', 'wordcloud', 'ranking', 'reflection', 'balance_scale', 'mini_plan', 'profile_form'];
  // What this phone keeps of a session, so a reload loses nothing.
  var KEEP_DAYS = 7;

  var mainEl = doc.getElementById('xl-main');
  var codeBadge = doc.getElementById('xl-code-badge');
  var statusBar = doc.getElementById('xl-status');
  var statusText = doc.getElementById('xl-status-text');
  var statusRetry = doc.getElementById('xl-status-retry');
  var viewer = doc.getElementById('xl-viewer');
  var viewerBody = doc.getElementById('xl-viewer-body');
  var initialCode = (doc.body.dataset.liveCode || '').trim().toUpperCase();

  function read(key) {
    try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch (_) { return null; }
  }
  function write(key, value) {
    try {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, JSON.stringify(value));
    } catch (_) { /* A private window keeps nothing; the session itself still works. */ }
  }

  var sid = '';
  try {
    sid = localStorage.getItem('xped_live_sid') || '';
    if (!/^[a-zA-Z0-9_-]{8,80}$/.test(sid)) {
      sid = 'lrn_' + crypto.randomUUID();
      localStorage.setItem('xped_live_sid', sid);
    }
  } catch (_) {
    sid = sid || 'lrn_' + Math.random().toString(36).slice(2) + Date.now().toString(36);
  }

  var state = {
    code: initialCode,
    joined: false,
    data: null,
    etag: '',
    pollTimer: null,
    lastRenderedKey: '',
    // Answers this phone sent, so a poll that crossed an answer cannot undo it on screen.
    localAnswers: {},
    // Answers for the closing card, by question, in slide order.
    kept: {},
    // Text typed but not sent yet, by question.
    drafts: {},
    // Answers on their way or waiting for a connection, by question.
    pending: {},
    polling: false,
    inFlight: false,
    failures: 0,
    requestSeq: 0,
    appliedSeq: 0,
    // The collection version the phone was told about when it joined. Answers are only
    // added to the course results under that version.
    consentVersion: '',
  };

  function el(tag, className, text) {
    var node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }
  function button(className, text, onClick) {
    var node = el('button', className, text);
    node.type = 'button';
    node.addEventListener('click', onClick);
    return node;
  }

  function loc(val) {
    var courseLang = (state.data && state.data.defaultLanguage) || 'nl';
    if (typeof val === 'string') return val;
    if (!val || typeof val !== 'object') return '';
    var order = [i18n.language || courseLang, courseLang].concat(SUPPORTED_LANGS);
    for (var i = 0; i < order.length; i += 1) {
      if (String(val[order[i]] || '').trim()) return val[order[i]];
    }
    return '';
  }

  /* ---- What this phone remembers ---- */
  function keepKey() { return 'xped-live:' + state.code; }
  function forgetOld() {
    try {
      Object.keys(localStorage).filter(function (key) { return key.indexOf('xped-live:') === 0; }).forEach(function (key) {
        var saved = read(key);
        if (!saved || Date.now() - saved.at > KEEP_DAYS * 86400000) localStorage.removeItem(key);
      });
    } catch (_) { /* no storage */ }
  }
  function remember() {
    if (!state.joined) return;
    write(keepKey(), { at: Date.now(), consentVersion: state.consentVersion, kept: state.kept, drafts: state.drafts });
  }
  function restore() {
    var saved = read(keepKey());
    if (!saved || typeof saved !== 'object') return false;
    state.joined = true;
    state.consentVersion = String(saved.consentVersion || '');
    state.kept = saved.kept || {};
    state.drafts = saved.drafts || {};
    return true;
  }

  /* ---- One status line at the bottom, always in the same place ---- */
  function showStatus(kind, text) {
    statusBar.hidden = !text;
    statusBar.dataset.kind = kind || '';
    statusText.textContent = text || '';
    statusRetry.hidden = kind !== 'failed';
  }
  function showAnswerStatus() {
    var ids = state.questionIds || [];
    if (!ids.length) return showStatus('', '');
    if (state.data.votingLocked) return showStatus('locked', uiText('live.votingClosed'));
    if (ids.some(function (id) { return state.pending[id] && state.pending[id].failed; })) return undefined;
    if (ids.some(function (id) { return state.pending[id]; })) return showStatus('busy', uiText('live.sending'));
    var answers = state.data.myAnswers || {};
    if (ids.some(function (id) { return answers[id] !== undefined; })) return showStatus('sent', uiText('live.autoSaved'));
    return showStatus('', '');
  }
  statusRetry.addEventListener('click', function () { sendWaiting(); });

  /* ---- Sending ---- */
  var sendTimers = {};
  // Remembers the answer at once and sends it, after a short pause when more taps may follow.
  function answer(blk, value, options) {
    var wait = (options && options.wait) || 0;
    state.pending[blk.id] = { value: value, block: blk };
    showAnswerStatus();
    clearTimeout(sendTimers[blk.id]);
    return new Promise(function (resolve) {
      sendTimers[blk.id] = setTimeout(function () { deliver(blk.id).then(resolve); }, wait);
    });
  }

  async function deliver(blockId) {
    var item = state.pending[blockId];
    if (!item) return true;
    item.failed = false;
    showAnswerStatus();
    var data = {};
    try {
      var resp = await fetch('/api/elearning/public/live/' + encodeURIComponent(state.code) + '/answer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: sid,
          blockId: blockId,
          value: item.value,
          consent: Boolean(state.consentVersion),
          collectionVersion: state.consentVersion,
        }),
      });
      try { data = await resp.json(); } catch (_) { data = {}; }
      if (!resp.ok) {
        var refused = new Error(data.error ? uiText(data.error) : uiText('live.connectionError'));
        // A refusal is final for this answer; a busy or unreachable server is worth another try.
        refused.final = resp.status >= 400 && resp.status < 500 && resp.status !== 429;
        throw refused;
      }
    } catch (err) {
      if (state.pending[blockId] !== item) return false;
      if (err.final) {
        delete state.pending[blockId];
        showStatus('refused', err.message);
        return false;
      }
      item.failed = true;
      showStatus('failed', uiText('live.retry'));
      return false;
    }
    if (state.pending[blockId] === item) delete state.pending[blockId];
    state.data.myAnswers = state.data.myAnswers || {};
    state.data.myAnswers[blockId] = data.value;
    state.localAnswers[blockId] = data.value;
    var entry = cardEntry(item.block, data.value);
    if (entry) state.kept[blockId] = entry;
    else delete state.kept[blockId];
    remember();
    showAnswerStatus();
    return true;
  }
  function sendWaiting() {
    Object.keys(state.pending).forEach(function (id) { if (state.pending[id].failed) deliver(id); });
  }
  window.addEventListener('online', sendWaiting);

  // What an answer contributes to the card people take home.
  function cardEntry(blk, value) {
    var slide = Number(state.data.slideIndex) || 0;
    var heading = loc(blk.data.question || blk.data.statement || blk.data.prompt || blk.data.title);
    function labels(ids, list) {
      return (list || []).filter(function (item) { return ids.includes(item.id); }).map(function (item) { return loc(item.label); });
    }
    var items = [];
    if (blk.type === 'reflection') items = [String(value || '')];
    else if (blk.type === 'mini_plan') items = labels(value.ids || [], blk.data.suggestions).concat(value.custom || []);
    else if (blk.type === 'mcq' || blk.type === 'image_choice') items = labels([].concat(value), blk.data.options);
    else if (blk.type === 'scale') items = [String(value)];
    else if (blk.type === 'wordcloud') items = value;
    else return null;
    items = items.filter(Boolean);
    return items.length ? { slide: slide, kind: blk.type, heading: heading, items: items } : null;
  }

  /* ---- Screens before the first question ---- */
  function show() {
    var nodes = Array.from(arguments);
    mainEl.replaceChildren.apply(mainEl, nodes);
  }

  function renderCodeEntry(errorText) {
    codeBadge.hidden = true;
    showStatus('', '');
    var card = el('section', 'xl-card xl-join-card');
    card.append(
      el('h1', 'xl-title', uiText('live.enterCodeTitle')),
      el('p', 'xl-sub', uiText('live.enterCodeHelp')),
    );
    var form = el('form', 'xl-code-form');
    var input = el('input', 'xl-code-input');
    input.type = 'text';
    input.maxLength = 7;
    input.autocomplete = 'off';
    input.autocapitalize = 'characters';
    input.spellcheck = false;
    input.placeholder = 'K4M 8P2';
    input.value = state.code;
    input.setAttribute('aria-label', uiText('live.codeLabel'));
    var btn = el('button', 'xl-cta-btn', uiText('live.openSession'));
    btn.type = 'submit';
    form.append(input, btn);
    if (errorText) {
      var error = el('p', 'xl-error', errorText);
      error.setAttribute('role', 'alert');
      card.append(error);
    }
    form.addEventListener('submit', function (event) {
      event.preventDefault();
      var cleaned = input.value.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
      if (cleaned.length !== 6) {
        renderCodeEntry(uiText('live.invalidCode'));
        return;
      }
      state.code = cleaned;
      history.replaceState(null, '', '/doe-mee/' + encodeURIComponent(cleaned));
      start();
    });
    card.append(form);
    show(card);
    input.focus();
  }

  function picture(media, className) {
    if (!media || media.kind !== 'xped' || !media.staticPath) return null;
    var img = el('img', className);
    img.decoding = 'async';
    img.alt = '';
    // A room full of phones loads the light WebP; the original is only a fallback.
    img.onerror = function () {
      img.onerror = null;
      img.src = media.staticPath;
    };
    img.src = media.staticPath.replace(/\.png$/, '.webp');
    return img;
  }

  function renderWelcomeCard() {
    var card = el('section', 'xl-card xl-welcome-card');
    var art = picture(state.data.startPage && state.data.startPage.heroMedia, 'xl-welcome-art');
    if (art) {
      art.width = 150;
      art.height = 150;
      card.append(art);
    }
    card.append(
      el('h1', 'xl-title', state.data.title || uiText('live.pageTitle')),
      el('p', 'xl-anonymous', uiText('live.anonymous')),
      el('p', 'xl-privacy-line', state.data.storesAnswers ? uiText('live.storedNotice') : uiText('live.noNameNotice')),
      button('xl-cta-btn', uiText('live.joinNow'), function () {
        state.joined = true;
        state.consentVersion = state.data.storesAnswers ? String(state.data.collectionVersion || '') : '';
        state.lastRenderedKey = '';
        remember();
        keepAwake();
        renderLiveView();
        startPolling();
      }),
    );
    show(card);
  }

  // The screen stays on during the session where the phone allows it.
  var wakeLock = null;
  function keepAwake() {
    if (!navigator.wakeLock || doc.hidden || !state.joined || (state.data && state.data.status === 'ended')) return;
    navigator.wakeLock.request('screen').then(function (lock) { wakeLock = lock; }).catch(function () { /* low battery */ });
  }
  function letSleep() {
    if (wakeLock) wakeLock.release().catch(function () {});
    wakeLock = null;
  }

  /* ---- Questions ---- */
  function choiceList(choices, selected, multiple, onChange) {
    var list = el('div', 'xl-choice-list');
    list.setAttribute('role', multiple ? 'group' : 'radiogroup');
    choices.forEach(function (choice) {
      var btn = el('button', 'xl-choice-btn');
      btn.type = 'button';
      btn.dataset.option = choice.id;
      btn.setAttribute('role', multiple ? 'checkbox' : 'radio');
      var mark = el('span', 'xl-choice-mark' + (multiple ? ' is-box' : ''));
      mark.setAttribute('aria-hidden', 'true');
      var copy = el('span', 'xl-choice-text', choice.label);
      if (choice.detail) copy.append(el('small', '', choice.detail));
      if (choice.art) {
        btn.classList.add('has-picture');
        btn.append(choice.art);
      }
      btn.append(copy, mark);
      btn.addEventListener('click', function () { onChange(choice.id); });
      list.append(btn);
    });
    function draw(ids) {
      list.querySelectorAll('.xl-choice-btn').forEach(function (btn) {
        var on = ids.includes(btn.dataset.option);
        btn.classList.toggle('is-selected', on);
        btn.setAttribute('aria-checked', String(on));
      });
    }
    draw(selected);
    return { node: list, draw: draw };
  }

  function choiceControl(blk, existing) {
    var multiple = blk.type !== 'myth_fact' && !!(blk.settings && blk.settings.allowMultiple);
    var choices = blk.type === 'myth_fact'
      ? [{ id: 'myth', label: uiText('live.myth') }, { id: 'fact', label: uiText('live.fact') }]
      : (blk.data.options || []).map(function (option) {
        return { id: option.id, label: loc(option.label), detail: loc(option.detail), art: optionPicture(option) };
      });
    var selected = existing === undefined ? [] : [].concat(existing);
    var box = el('div', 'xl-control');
    var hint = multiple ? uiText('live.multiHint') : loc(blk.data.subtitle);
    if (hint) box.append(el('p', 'xl-hint', hint));
    var list = choiceList(choices, selected, multiple, async function (id) {
      var before = selected;
      if (!multiple) selected = [id];
      else selected = selected.includes(id) ? selected.filter(function (other) { return other !== id; }) : selected.concat(id);
      list.draw(selected);
      var sent = await answer(blk, multiple ? selected : id, { wait: multiple ? 450 : 0 });
      if (!sent && !state.pending[blk.id]) {
        selected = before;
        list.draw(selected);
      }
    });
    box.append(list.node);
    return box;
  }

  // A drawing is shown as a picture, so nothing inside it can run.
  function optionPicture(option) {
    var img = picture(option.media, 'xl-choice-picture');
    if (!img && option.svgMarkup) {
      img = el('img', 'xl-choice-picture');
      img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(option.svgMarkup);
    }
    if (img) img.alt = loc(option.alt);
    return img;
  }

  // Background questions: buttons only, and every tap is saved.
  function profileControl(blk, existing) {
    var given = existing && typeof existing === 'object' ? Object.assign({}, existing) : {};
    var box = el('div', 'xl-control');
    if (loc(blk.data.intro)) box.append(el('p', 'xl-info-text', loc(blk.data.intro)));
    var count = el('p', 'xl-hint');
    count.setAttribute('role', 'status');
    function draw() {
      count.textContent = uiText('live.profileCount', { count: Object.keys(given).length, total: (blk.data.questions || []).length });
    }
    (blk.data.questions || []).forEach(function (question) {
      var group = el('div', 'xl-profile-question');
      group.append(el('h3', '', loc(question.label)));
      if (question.multiple) group.append(el('p', 'xl-hint', uiText('live.multiHint')));
      var choices = (blk.data.options || []).filter(function (option) { return option.question === question.id && !option.retired; })
        .map(function (option) { return { id: option.id, label: loc(option.label) }; });
      var list = choiceList(choices, given[question.id] || [], question.multiple, function (id) {
        var now = given[question.id] || [];
        var next = !question.multiple ? [id] : now.includes(id) ? now.filter(function (other) { return other !== id; }) : now.concat(id);
        if (next.length) given[question.id] = next;
        else delete given[question.id];
        list.draw(next);
        draw();
        answer(blk, Object.assign({}, given), { wait: 450 });
      });
      list.node.setAttribute('aria-label', loc(question.label));
      group.append(list.node);
      box.append(group);
    });
    draw();
    box.append(count);
    return box;
  }

  function scaleControl(blk, existing) {
    var min = Number(blk.data.min != null ? blk.data.min : 0);
    var max = Number(blk.data.max != null ? blk.data.max : 10);
    var box = el('div', 'xl-control');
    var ends = el('div', 'xl-scale-ends');
    ends.append(el('span', '', loc(blk.data.minLabel)), el('span', '', loc(blk.data.maxLabel)));
    if (max - min <= 10) {
      // Numbers to tap: nobody has to aim with a small slider.
      var current = existing;
      var grid = el('div', 'xl-number-grid');
      grid.setAttribute('role', 'radiogroup');
      var draw = function () {
        grid.querySelectorAll('button').forEach(function (btn) {
          var on = Number(btn.dataset.value) === current;
          btn.classList.toggle('is-selected', on);
          btn.setAttribute('aria-checked', String(on));
        });
      };
      for (var value = min; value <= max; value++) {
        var btn = el('button', 'xl-number', String(value));
        btn.type = 'button';
        btn.dataset.value = String(value);
        btn.setAttribute('role', 'radio');
        btn.addEventListener('click', function (event) {
          current = Number(event.currentTarget.dataset.value);
          draw();
          answer(blk, current, { wait: 250 });
        });
        grid.append(btn);
      }
      draw();
      box.append(grid, ends);
      return box;
    }
    var readout = el('output', 'xl-scale-readout', existing != null ? String(existing) : '–');
    var slider = el('input', 'xl-scale-slider');
    slider.type = 'range';
    slider.min = String(min);
    slider.max = String(max);
    slider.value = String(existing != null ? existing : Math.round((min + max) / 2));
    slider.setAttribute('aria-label', loc(blk.data.question));
    slider.addEventListener('input', function () { readout.textContent = slider.value; });
    slider.addEventListener('change', function () { answer(blk, Number(slider.value), { wait: 250 }); });
    box.append(readout, slider, ends);
    return box;
  }

  function textHint() { return el('p', 'xl-hint', uiText('live.noPersonalData')); }
  function draftOf(blk, field, fallback) {
    field.value = state.drafts[blk.id] !== undefined ? state.drafts[blk.id] : fallback || '';
    field.addEventListener('input', function () {
      state.drafts[blk.id] = field.value;
      remember();
    });
  }
  function dropDraft(blk) {
    delete state.drafts[blk.id];
    remember();
  }

  function wordControl(blk, existing) {
    var words = Array.isArray(existing) ? existing.slice() : [];
    var most = Math.max(1, Number(blk.data.maxWords) || 3);
    var box = el('div', 'xl-control');
    var form = el('form', 'xl-word-form');
    var input = el('input', 'xl-text-input');
    input.type = 'text';
    input.maxLength = 40;
    input.placeholder = loc(blk.data.placeholder) || uiText('live.wordPlaceholder');
    input.setAttribute('aria-label', loc(blk.data.question) || uiText('live.wordPlaceholder'));
    input.enterKeyHint = 'send';
    draftOf(blk, input);
    var add = el('button', 'xl-cta-btn', uiText('live.sendAnswer'));
    add.type = 'submit';
    var chips = el('div', 'xl-word-chips');
    var left = el('p', 'xl-hint');
    function draw() {
      chips.replaceChildren.apply(chips, words.map(function (word, index) {
        var chip = el('span', 'xl-word-chip', word);
        var remove = button('xl-chip-remove', '×', function () { change(words.filter(function (_, i) { return i !== index; })); });
        remove.setAttribute('aria-label', uiText('live.removeWord', { word: word }));
        chip.append(remove);
        return chip;
      }));
      form.hidden = words.length >= most;
      left.textContent = uiText('live.wordsUsed', { count: words.length, max: most });
    }
    async function change(next) {
      var before = words;
      words = next;
      draw();
      if (!await answer(blk, next) && !state.pending[blk.id]) {
        words = before;
        draw();
        return false;
      }
      return true;
    }
    form.addEventListener('submit', async function (event) {
      event.preventDefault();
      var word = input.value.trim();
      if (!word) return;
      input.value = '';
      dropDraft(blk);
      if (!await change(words.concat(word)) && !state.pending[blk.id]) input.value = word;
      if (!form.hidden) input.focus({ preventScroll: true });
    });
    form.append(input, add);
    draw();
    box.append(form, chips, left, textHint());
    return box;
  }

  function reflectionControl(blk, existing) {
    var box = el('div', 'xl-control');
    var area = el('textarea', 'xl-textarea');
    area.rows = 4;
    area.maxLength = 400;
    area.placeholder = loc(blk.data.placeholder) || uiText('live.reflectionPlaceholder');
    area.setAttribute('aria-label', loc(blk.data.prompt));
    draftOf(blk, area, typeof existing === 'string' ? existing : '');
    var send = button('xl-cta-btn', uiText('live.sendAnswer'), async function () {
      var text = area.value.trim();
      if (text && await answer(blk, text)) dropDraft(blk);
    });
    box.append(area, send, textHint());
    return box;
  }

  function planControl(blk, existing) {
    var suggestions = blk.data.suggestions || [];
    var most = Number(blk.data.maxSelect) || 3;
    var ids = existing && Array.isArray(existing.ids) ? existing.ids.slice() : [];
    var own = existing && Array.isArray(existing.custom) ? existing.custom.slice() : [];
    var box = el('div', 'xl-control');
    var count = el('p', 'xl-hint');
    count.setAttribute('role', 'status');
    function total() { return ids.length + own.length; }
    var ownList = el('div', 'xl-word-chips');
    function draw(full) {
      list.draw(ids);
      count.textContent = full ? uiText('live.planFull', { max: most }) : uiText('live.planCount', { count: total(), max: most });
      ownList.replaceChildren.apply(ownList, own.map(function (text, index) {
        var chip = el('span', 'xl-word-chip', text);
        var remove = button('xl-chip-remove', '×', function () { own.splice(index, 1); draw(); save(); });
        remove.setAttribute('aria-label', uiText('live.removeWord', { word: text }));
        chip.append(remove);
        return chip;
      }));
    }
    function save() { return answer(blk, { ids: ids.slice(), custom: own.slice() }, { wait: 450 }); }
    var list = choiceList(suggestions.map(function (item) { return { id: item.id, label: loc(item.label) }; }), ids, true, function (id) {
      if (ids.includes(id)) ids = ids.filter(function (other) { return other !== id; });
      else if (total() >= most) return draw(true);
      else ids = ids.concat(id);
      draw();
      return save();
    });
    box.append(count, list.node);
    if (blk.data.allowCustom !== false) {
      var form = el('form', 'xl-word-form');
      var input = el('input', 'xl-text-input');
      input.type = 'text';
      input.maxLength = 160;
      input.placeholder = uiText('live.customStepPlaceholder');
      input.setAttribute('aria-label', uiText('live.customStepPlaceholder'));
      draftOf(blk, input);
      var add = el('button', 'xl-secondary-btn', uiText('live.addWord'));
      add.type = 'submit';
      form.append(input, add);
      form.addEventListener('submit', function (event) {
        event.preventDefault();
        var text = input.value.trim();
        if (!text) return;
        if (total() >= most) return draw(true);
        own.push(text);
        input.value = '';
        dropDraft(blk);
        draw();
        save();
      });
      box.append(ownList, form);
    }
    draw();
    return box;
  }

  function rankingControl(blk, existing) {
    var labels = {};
    (blk.data.items || []).forEach(function (item) { labels[item.id] = loc(item.label); });
    var order = Array.isArray(existing) && existing.length ? existing.slice() : Object.keys(labels);
    var box = el('div', 'xl-control');
    var list = el('div', 'xl-rank-list');
    function move(index, delta) {
      var moved = order.splice(index, 1)[0];
      order.splice(index + delta, 0, moved);
      draw();
      answer(blk, order.slice(), { wait: 600 });
      var target = list.children[index + delta].querySelector(delta < 0 ? '.is-up' : '.is-down');
      (target.disabled ? list.children[index + delta].querySelector('button:not(:disabled)') : target).focus();
    }
    function draw() {
      list.replaceChildren.apply(list, order.map(function (id, index) {
        var row = el('div', 'xl-rank-item');
        var up = button('xl-rank-move is-up', '↑', function () { move(index, -1); });
        var down = button('xl-rank-move is-down', '↓', function () { move(index, 1); });
        up.disabled = index === 0;
        down.disabled = index === order.length - 1;
        up.setAttribute('aria-label', uiText('live.moveUp', { item: labels[id] || '' }));
        down.setAttribute('aria-label', uiText('live.moveDown', { item: labels[id] || '' }));
        row.append(el('span', 'xl-rank-num', String(index + 1)), el('span', 'xl-rank-text', labels[id] || ''), up, down);
        return row;
      }));
    }
    draw();
    box.append(list);
    return box;
  }

  var CONTROLS = {
    mcq: choiceControl, image_choice: choiceControl, profile_form: profileControl, myth_fact: choiceControl, scale: scaleControl, wordcloud: wordControl,
    reflection: reflectionControl, mini_plan: planControl, ranking: rankingControl, balance_scale: renderBalanceControl,
  };

  function renderQuestion(blk) {
    var card = el('section', 'xl-card xl-question-card');
    card.dataset.blockId = blk.id;
    var text = loc(blk.data.question || blk.data.statement || blk.data.prompt || blk.data.title);
    if (text) card.append(el('h2', 'xl-question-title', text));
    // Closing the answers disables every control at once, without drawing the question again.
    var fields = el('fieldset', 'xl-fields');
    fields.append(CONTROLS[blk.type](blk, (state.data.myAnswers || {})[blk.id]));
    card.append(fields);
    return card;
  }

  // The right answer, once the presenter shows it in the room.
  function showReveal() {
    (state.data.currentSlide && state.data.currentSlide.blocks || []).forEach(function (blk) {
      if (blk.type !== 'myth_fact' && !(blk.type === 'mcq' && blk.data.graded !== false) && !(blk.type === 'image_choice' && blk.data.graded)) return;
      var card = mainEl.querySelector('[data-block-id="' + CSS.escape(blk.id) + '"]');
      if (!card) return;
      var on = !!(state.data.revealCorrect && state.data.resultsVisible);
      var right = blk.type === 'myth_fact' ? [blk.data.correctAnswer || 'myth']
        : (blk.data.options || []).filter(function (option) { return option.isCorrect; }).map(function (option) { return option.id; });
      card.querySelectorAll('.xl-choice-btn').forEach(function (btn) {
        btn.classList.toggle('is-correct', on && right.includes(btn.dataset.option));
      });
      var old = card.querySelector('.xl-explanation');
      if (old && !on) old.remove();
      if (on && !old && loc(blk.data.explanation)) card.append(el('p', 'xl-explanation', loc(blk.data.explanation)));
    });
  }

  /* ---- A slide without a question: its message in short, and its pictures ---- */
  function firstSentences(text, max) {
    var plain = String(text || '').replace(/[#*_>]+/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/\s+/g, ' ').trim();
    var sentences = plain.match(/[^.!?]+[.!?]+["”’)]*\s*|[^.!?]+$/g) || [];
    var out = '';
    for (var i = 0; i < sentences.length && i < 3; i++) {
      if (out && (out + sentences[i]).length > max) break;
      out += sentences[i];
    }
    return out.trim();
  }

  function openDrawing(source, alt) {
    var img = el('img', 'xl-viewer-image');
    img.alt = alt || '';
    img.src = source;
    viewerBody.replaceChildren(img);
    viewer.showModal();
    viewerBody.scrollLeft = 0;
  }
  doc.getElementById('xl-viewer-close').addEventListener('click', function () { viewer.close(); });

  function renderInfoSlide(slide) {
    var blocks = slide.blocks || [];
    var card = el('section', 'xl-card xl-info-card');
    card.append(el('p', 'xl-step-tag', loc(slide.moduleTitle) || state.data.title), el('h1', 'xl-title', loc(slide.title) || uiText('live.lookAtScreenTitle')));
    var text = blocks.map(function (blk) {
      if (blk.type === 'richtext' || blk.type === 'callout') return firstSentences(loc(blk.data.body), 260);
      if (blk.type === 'stat_highlight') return [blk.data.value, loc(blk.data.headline)].filter(Boolean).join(' · ');
      return '';
    }).find(Boolean);
    if (text) card.append(el('p', 'xl-info-text', text));
    blocks.forEach(function (blk) {
      if (blk.type === 'image') {
        var img = picture(blk.data.media, 'xl-info-image');
        if (!img) return;
        img.alt = loc(blk.data.alt);
        card.append(img);
      }
      if (blk.type === 'custom_visual' && blk.data.preset === 'custom-svg' && blk.data.svgMarkupMobile) {
        var upright = el('img', 'xl-info-drawing');
        upright.alt = loc(blk.data.alt);
        upright.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(blk.data.svgMarkupMobile);
        card.append(upright);
        return;
      }
      if (blk.type === 'image_cards') {
        (blk.data.options || []).forEach(function (option) {
          var row = el('div', 'xl-picture-row');
          var art = optionPicture(option);
          var copy = el('span', 'xl-choice-text', loc(option.label));
          if (loc(option.detail)) copy.append(el('small', '', loc(option.detail)));
          if (art) row.append(art);
          row.append(copy);
          card.append(row);
        });
      }
      if (blk.type === 'data_table') {
        (blk.data.rows || []).forEach(function (line) {
          var row = el('div', 'xl-table-row');
          row.append(el('strong', '', loc(line.label)));
          (blk.data.columns || []).forEach(function (column, index) {
            var cell = el('span', '', loc(column.label));
            cell.append(el('b', '', (line.values || [])[index] || ''));
            row.append(cell);
          });
          card.append(row);
        });
      }
      if (blk.type === 'custom_visual' && blk.data.preset === 'custom-svg' && blk.data.svgMarkup) {
        var source = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(blk.data.svgMarkup);
        card.append(button('xl-secondary-btn', uiText('live.showDrawing'), function () { openDrawing(source, loc(blk.data.alt)); }));
      }
    });
    card.append(el('p', 'xl-hint', uiText('live.lookAtScreenHelp')));
    return card;
  }

  function renderBalanceControl(blk, existing) {
    var wrap = el('div', 'xl-balance-picker');
    var draft = existing && typeof existing === 'object' ? Object.assign({}, existing) : {};
    draft._weights = Object.assign({}, draft._weights || {});
    draft._custom = Array.isArray(draft._custom) ? draft._custom.slice() : [];

    var activeCategory = 'load';
    var activeDomain = 'all';
    var domainLabels = {
      bio: uiText('live.domainBio'),
      psycho: uiText('live.domainPsycho'),
      social: uiText('live.domainSocial'),
      general: uiText('live.domainBio'),
    };
    var levels = [
      [0, uiText('live.levelNone')],
      [1, uiText('live.levelLow')],
      [2, uiText('live.levelMed')],
      [3, uiText('live.levelHigh')],
    ];

    // Step 1: Clear 2-tab switch (Belasting vs Belastbaarheid) — eliminates repeated pills on every row
    var catTabs = el('div', 'xl-balance-tabs');
    catTabs.setAttribute('role', 'tablist');
    [
      ['load', loc(blk.data.loadLabel) || uiText('live.load')],
      ['resource', loc(blk.data.resourceLabel) || uiText('live.resources')],
    ].forEach(function (pair) {
      var tab = el('button', 'xl-balance-tab' + (activeCategory === pair[0] ? ' is-active' : ''), pair[1]);
      tab.type = 'button';
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-selected', String(activeCategory === pair[0]));
      tab.dataset.cat = pair[0];
      tab.addEventListener('click', function () {
        activeCategory = pair[0];
        catTabs.querySelectorAll('.xl-balance-tab').forEach(function (btn) {
          var on = btn.dataset.cat === activeCategory;
          btn.classList.toggle('is-active', on);
          btn.setAttribute('aria-selected', String(on));
        });
        drawFactors();
      });
      catTabs.append(tab);
    });
    wrap.append(catTabs);

    // Step 2: Optional Bio / Psycho / Social color filter strip
    var domBar = el('div', 'xl-domain-bar');
    domBar.setAttribute('role', 'group');
    domBar.setAttribute('aria-label', uiText('live.chooseArea'));
    [
      ['all', uiText('live.domainAll')],
      ['bio', uiText('live.domainBio')],
      ['psycho', uiText('live.domainPsycho')],
      ['social', uiText('live.domainSocial')],
    ].forEach(function (pair) {
      var btn = el('button', 'xl-domain-filter' + (activeDomain === pair[0] ? ' is-active' : ''));
      btn.type = 'button';
      btn.dataset.domain = pair[0];
      if (pair[0] !== 'all') {
        var sw = el('span', 'xl-domain-dot');
        sw.dataset.domain = pair[0];
        btn.append(sw);
      }
      btn.append(document.createTextNode(pair[1]));
      btn.addEventListener('click', function () {
        activeDomain = pair[0];
        domBar.querySelectorAll('.xl-domain-filter').forEach(function (p) {
          p.classList.toggle('is-active', p.dataset.domain === activeDomain);
        });
        drawFactors();
      });
      domBar.append(btn);
    });
    wrap.append(domBar);

    var factorsList = el('div', 'xl-factors-list');
    function pushUpdate() {
      // Several quick taps send one answer.
      answer(blk, Object.assign({}, draft), { wait: 350 });
    }

    function drawFactors() {
      factorsList.replaceChildren();
      var allItems = (blk.data.factors || []).filter(function (f) {
        var cat = f.category === 'resource' ? 'resource' : 'load';
        var dom = f.domain || 'general';
        if (cat !== activeCategory) return false;
        if (activeDomain !== 'all' && dom !== activeDomain) return false;
        return true;
      });

      allItems.forEach(function (f) {
        var dom = f.domain || 'general';
        var row = el('div', 'xl-factor-row');
        row.dataset.domain = dom;
        var top = el('div', 'xl-factor-top');
        top.append(
          el('strong', 'xl-factor-name', loc(f.label)),
          el('span', 'xl-factor-domain-label', domainLabels[dom] || ''),
        );

        var curVal = Number(draft[f.id]) || 0;
        var seg = el('div', 'xl-level-group');
        seg.setAttribute('role', 'radiogroup');
        seg.setAttribute('aria-label', loc(f.label));
        seg.dataset.domain = dom;
        levels.forEach(function (lvl) {
          var opt = el('button', 'xl-level-btn' + (curVal === lvl[0] ? ' is-active' : ''), lvl[1]);
          opt.type = 'button';
          opt.setAttribute('role', 'radio');
          opt.setAttribute('aria-checked', String(curVal === lvl[0]));
          opt.dataset.val = String(lvl[0]);
          opt.addEventListener('click', function () {
            draft[f.id] = lvl[0];
            seg.querySelectorAll('.xl-level-btn').forEach(function (b) {
              var on = Number(b.dataset.val) === lvl[0];
              b.classList.toggle('is-active', on);
              b.setAttribute('aria-checked', String(on));
            });
            pushUpdate();
          });
          seg.append(opt);
        });
        row.append(top, seg);
        factorsList.append(row);
      });

      // Also display any custom factors added in this category
      draft._custom.forEach(function (cf, idx) {
        var cat = cf.category === 'resource' ? 'resource' : 'load';
        if (cat !== activeCategory) return;
        var dom = cf.domain || 'bio';
        var row = el('div', 'xl-factor-row');
        row.dataset.domain = dom;
        var top = el('div', 'xl-factor-top');
        top.append(
          el('strong', 'xl-factor-name', cf.label),
          el('span', 'xl-factor-domain-label', domainLabels[dom] || ''),
        );
        var rm = el('button', 'xl-factor-remove', '×');
        rm.type = 'button';
        rm.addEventListener('click', function () {
          draft._custom.splice(idx, 1);
          drawFactors();
          pushUpdate();
        });
        top.append(rm);
        row.append(top);
        factorsList.append(row);
      });
    }

    drawFactors();
    wrap.append(factorsList);

    // Clean disclosure to add own factor with Bio/Psycho/Social color choice
    var customDetails = el('details', 'xl-custom-disclosure');
    customDetails.append(el('summary', 'xl-custom-summary', uiText('live.addOwnFactorTitle')));
    var customForm = el('form', 'xl-custom-factor-form');
    var chosenDom = 'bio';
    var domPicker = el('div', 'xl-domain-bar');
    [['bio', uiText('live.domainBio')], ['psycho', uiText('live.domainPsycho')], ['social', uiText('live.domainSocial')]].forEach(function (pair) {
      var b = el('button', 'xl-domain-filter' + (chosenDom === pair[0] ? ' is-active' : ''));
      b.type = 'button';
      b.dataset.domain = pair[0];
      var sw = el('span', 'xl-domain-dot');
      sw.dataset.domain = pair[0];
      b.append(sw, document.createTextNode(pair[1]));
      b.addEventListener('click', function () {
        chosenDom = pair[0];
        domPicker.querySelectorAll('.xl-domain-filter').forEach(function (x) {
          x.classList.toggle('is-active', x.dataset.domain === chosenDom);
        });
      });
      domPicker.append(b);
    });
    var cName = el('input', 'xl-text-input');
    cName.type = 'text';
    cName.maxLength = 60;
    cName.placeholder = uiText('live.addOwnFactorPlaceholder');
    var cAdd = el('button', 'xl-secondary-btn', uiText('live.addWord'));
    cAdd.type = 'submit';
    customForm.append(domPicker, cName, cAdd);
    customForm.addEventListener('submit', function (event) {
      event.preventDefault();
      var txt = cName.value.trim();
      if (!txt) return;
      draft._custom.push({ label: txt, domain: chosenDom, category: activeCategory, value: 2, weight: 2 });
      cName.value = '';
      drawFactors();
      pushUpdate();
    });
    customDetails.append(customForm);
    wrap.append(customDetails);
    return wrap;
  }

  function renderEndedView() {
    var card = el('section', 'xl-card xl-ended-card');
    card.append(
      el('h1', 'xl-title', uiText('live.endedTitle')),
      el('p', 'xl-sub', uiText('live.endedHelp')),
    );

    var kept = Object.values(state.kept).sort(function (a, b) { return a.slide - b.slide; });
    var sections = kept.length
      ? kept.map(function (entry) { return { heading: entry.heading, tone: 'mint', items: entry.items }; })
      : [{ heading: state.data.title || 'xPEDitie Pijn', tone: 'mint', items: [uiText('live.defaultTakeaway')] }];

    var actions = el('div', 'xl-ended-actions');
    var saveImgBtn = el('button', 'xl-ended-option', '');
    saveImgBtn.type = 'button';
    saveImgBtn.append(
      el('strong', 'xl-ended-option-title', uiText('live.saveAsImage')),
      el('span', 'xl-ended-option-sub', uiText('live.saveAsImageSub')),
    );
    var saveStatus = el('p', 'xl-sent-note');
    saveStatus.setAttribute('role', 'status');
    saveStatus.hidden = true;
    saveImgBtn.addEventListener('click', async function () {
      saveImgBtn.disabled = true;
      saveStatus.hidden = true;
      try {
        var card = await loadSummaryCard();
        await card.saveAsImage({
          title: state.data.title || 'xPEDitie Pijn',
          subtitle: uiText('live.cardSubtitle'),
          sections: sections,
          lang: i18n.language,
        });
      } catch (_) {
        saveStatus.textContent = uiText('live.saveImageFailed');
        saveStatus.hidden = false;
      } finally {
        saveImgBtn.disabled = false;
      }
    });
    actions.append(saveImgBtn);

    var copyBtn = el('button', 'xl-ended-option', '');
    copyBtn.type = 'button';
    var copyTitle = el('strong', 'xl-ended-option-title', uiText('live.copySummary'));
    var copySub = el('span', 'xl-ended-option-sub', uiText('live.copySummarySub'));
    copyBtn.append(copyTitle, copySub);
    copyBtn.addEventListener('click', async function () {
      var plain = (state.data.title || 'xPEDitie Pijn') + '\n\n' + sections.map(function (s) {
        return s.heading + ':\n' + s.items.map(function (it) { return '- ' + it; }).join('\n');
      }).join('\n\n');
      try {
        await navigator.clipboard.writeText(plain);
        copyTitle.textContent = uiText('live.copied');
        setTimeout(function () { copyTitle.textContent = uiText('live.copySummary'); }, 1800);
      } catch (_) { /* ignore */ }
    });
    actions.append(copyBtn);

    card.append(actions, saveStatus, button('xl-text-btn', uiText('live.clearPhone'), function () {
      write(keepKey(), null);
      state.kept = {};
      state.drafts = {};
      show(el('p', 'xl-card xl-sub', uiText('live.phoneCleared')));
    }));
    show(card);
  }

  var summaryCardPromise = null;
  function loadSummaryCard() {
    // The image maker is only needed at the end of a session.
    if (window.XpedSummaryCard) return Promise.resolve(window.XpedSummaryCard);
    if (!summaryCardPromise) {
      summaryCardPromise = new Promise(function (resolve, reject) {
        var script = doc.createElement('script');
        script.src = doc.body.dataset.summaryCardSrc || '';
        script.onload = function () { if (window.XpedSummaryCard) resolve(window.XpedSummaryCard); else reject(new Error('missing')); };
        script.onerror = function () { summaryCardPromise = null; reject(new Error('unavailable')); };
        doc.head.append(script);
      });
    }
    return summaryCardPromise;
  }

  function renderLiveView() {
    if (!state.data) return;
    codeBadge.hidden = false;
    codeBadge.textContent = state.code.slice(0, 3) + ' ' + state.code.slice(3);

    if (!state.joined && state.data.status !== 'ended') {
      renderWelcomeCard();
      return;
    }

    var key = [
      state.data.status,
      state.data.slideIndex,
      state.data.spotlightActive ? '1' : '0',
      state.data.isSpotlightHost ? '1' : '0',
    ].join('|');
    if (key === state.lastRenderedKey) {
      // Only switches changed: the question stays as it is, with its focus and its text.
      mainEl.querySelectorAll('.xl-fields').forEach(function (fields) { fields.disabled = !!state.data.votingLocked; });
      showReveal();
      showAnswerStatus();
      return;
    }
    var unsent = (state.questionIds || []).some(function (id) { return String(state.drafts[id] || '').trim(); });
    state.lastRenderedKey = key;
    state.questionIds = [];
    showStatus('', '');

    if (state.data.status === 'ended') {
      stopPolling();
      letSleep();
      renderEndedView();
      return;
    }

    var slide = state.data.currentSlide;
    if (!slide || state.data.slideIndex === 0) {
      var waitCard = el('section', 'xl-card xl-wait-card');
      waitCard.append(
        el('div', 'xl-wait-pulse'),
        el('h1', 'xl-title', uiText('live.connectedTitle')),
        el('p', 'xl-sub', uiText('live.waitingForStart')),
      );
      show(waitCard);
      return;
    }

    if (state.data.spotlightActive && !state.data.isSpotlightHost) {
      var pauseCard = el('section', 'xl-card xl-wait-card');
      pauseCard.append(
        el('h1', 'xl-title', uiText('live.spotlightWatchTitle')),
        el('p', 'xl-sub', uiText('live.spotlightWatchHelp')),
      );
      show(pauseCard);
      return;
    }

    var questions = (slide.blocks || []).filter(function (b) { return QUESTIONS.includes(b.type); });
    if (questions.length) {
      state.questionIds = questions.map(function (b) { return b.id; });
      var container = el('div', 'xl-slide-wrap');
      container.append(el('p', 'xl-step-tag', loc(slide.moduleTitle) || state.data.title));
      if (state.data.isSpotlightHost) container.append(el('div', 'xl-spotlight-host-banner', uiText('live.youAreOnScreen')));
      container.append.apply(container, questions.map(renderQuestion));
      container.querySelectorAll('.xl-fields').forEach(function (fields) { fields.disabled = !!state.data.votingLocked; });
      show(container);
      showReveal();
      showAnswerStatus();
    } else show(renderInfoSlide(slide));
    window.scrollTo({ top: 0 });
    if (unsent && !questions.some(function (b) { return state.drafts[b.id]; })) {
      showStatus('note', uiText('live.draftKept'));
      setTimeout(function () { if (statusBar.dataset.kind === 'note') showAnswerStatus(); }, 4000);
    }
  }

  async function fetchState(initial) {
    if (!state.code) {
      renderCodeEntry();
      return true;
    }
    if (state.inFlight && !initial) return true;
    var seq = ++state.requestSeq;
    state.inFlight = true;
    try {
      var headers = {};
      if (!initial && state.etag) headers['If-None-Match'] = state.etag;
      var resp = await fetch('/api/elearning/public/live/' + encodeURIComponent(state.code) + '?sid=' + encodeURIComponent(sid), {
        headers: headers,
        cache: 'no-store',
      });
      if (resp.status === 304) return true;
      var data = {};
      try { data = await resp.json(); } catch (_) { data = {}; }
      if (!resp.ok) {
        if (initial) renderCodeEntry(data.error ? uiText(data.error) : uiText('live.sessionNotFound'));
        return resp.status < 500;
      }
      // A slower, older reply must not replace a newer one.
      if (seq < state.appliedSeq) return true;
      state.appliedSeq = seq;
      if (state.data && data.slideIndex !== state.data.slideIndex) {
        state.localAnswers = {};
        // An answer that could not be sent belongs to the slide that has passed.
        Object.keys(state.pending).forEach(function (id) { if (state.pending[id].failed) delete state.pending[id]; });
      }
      data.myAnswers = Object.assign({}, data.myAnswers || {}, state.localAnswers);
      state.etag = resp.headers.get('ETag') || '';
      state.data = data;
      renderLiveView();
      return true;
    } catch (_) {
      if (initial) renderCodeEntry(uiText('live.connectionError'));
      return false;
    } finally {
      state.inFlight = false;
    }
  }

  function stopPolling() {
    state.polling = false;
    clearTimeout(state.pollTimer);
    state.pollTimer = null;
  }

  function scheduleNextPoll() {
    clearTimeout(state.pollTimer);
    if (!state.polling) return;
    // A hidden phone checks in rarely but often enough to stay counted; errors back off.
    var delay = doc.hidden ? 15000 : Math.min(15000, 1500 * Math.pow(2, state.failures));
    state.pollTimer = setTimeout(async function () {
      var ok = await fetchState(false);
      var back = ok && state.failures > 1;
      state.failures = ok ? 0 : Math.min(state.failures + 1, 4);
      if (state.failures === 2) showStatus('offline', uiText('live.offline'));
      if (back) showAnswerStatus();
      if (ok) sendWaiting();
      scheduleNextPoll();
    }, delay + Math.floor(Math.random() * 250));
  }

  function startPolling() {
    stopPolling();
    state.polling = true;
    state.failures = 0;
    scheduleNextPoll();
  }

  doc.addEventListener('visibilitychange', function () {
    if (doc.hidden) return;
    if (state.polling) {
      clearTimeout(state.pollTimer);
      fetchState(false).then(scheduleNextPoll);
    }
    keepAwake();
  });

  // A phone that already joined goes straight back to its question or its closing card.
  function start() {
    var back = restore();
    fetchState(true).then(function () {
      if (!back || !state.data || state.data.status === 'ended') return;
      keepAwake();
      startPolling();
    });
  }

  forgetOld();
  if (state.code) start();
  else renderCodeEntry();
})();
