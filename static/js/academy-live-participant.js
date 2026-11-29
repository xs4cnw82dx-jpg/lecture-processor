(function () {
  'use strict';

  var doc = document;
  var i18n = window.Xped && window.Xped.i18n ? window.Xped.i18n : { language: 'nl', t: function (k) { return k; } };
  var uiText = i18n.t;
  var Model = window.XpedElearningModel;

  var mainEl = doc.getElementById('xl-main');
  var codeBadge = doc.getElementById('xl-code-badge');
  var initialCode = (doc.body.dataset.liveCode || '').trim().toUpperCase();

  var sidKey = 'xped_live_sid';
  var sid = '';
  try {
    sid = localStorage.getItem(sidKey) || '';
    if (!/^[a-zA-Z0-9_-]{8,80}$/.test(sid)) {
      sid = 'lrn_' + crypto.randomUUID();
      localStorage.setItem(sidKey, sid);
    }
  } catch (_) {
    sid = 'lrn_' + Math.random().toString(36).slice(2) + Date.now().toString(36);
  }

  var state = {
    code: initialCode,
    joined: false,
    data: null,
    etag: '',
    pollTimer: null,
    savedTakeaways: [],
    lastRenderedKey: '',
    balanceDraft: {},
    selectedDomain: 'bio',
  };

  function el(tag, className, text) {
    var node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function loc(val) {
    var courseLang = (state.data && state.data.defaultLanguage) || 'nl';
    return Model.getLocalized(val, i18n.language || courseLang, courseLang);
  }

  function renderCodeEntry(errorText) {
    codeBadge.hidden = true;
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
    input.placeholder = 'K4M 8P2';
    input.value = state.code;
    input.setAttribute('aria-label', uiText('live.codeLabel'));
    var btn = el('button', 'xl-cta-btn', uiText('live.openSession'));
    btn.type = 'submit';
    form.append(input, btn);
    if (errorText) card.append(el('p', 'xl-error', errorText));
    form.addEventListener('submit', function (event) {
      event.preventDefault();
      var cleaned = input.value.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
      if (cleaned.length !== 6) {
        renderCodeEntry(uiText('live.invalidCode'));
        return;
      }
      state.code = cleaned;
      history.replaceState(null, '', '/doe-mee/' + encodeURIComponent(cleaned));
      fetchState(true);
    });
    card.append(form);
    mainEl.replaceChildren(card);
    input.focus();
  }

  function renderWelcomeCard() {
    var card = el('section', 'xl-card xl-welcome-card');
    var hero = state.data.startPage && state.data.startPage.heroMedia;
    if (hero && hero.kind === 'xped' && hero.staticPath) {
      var img = el('img', 'xl-welcome-art');
      img.src = hero.staticPath;
      img.alt = '';
      card.append(img);
    }
    card.append(
      el('h1', 'xl-title', state.data.title || uiText('live.pageTitle')),
      el('p', 'xl-privacy-line', uiText('live.noNameNotice')),
    );
    var joinBtn = el('button', 'xl-cta-btn', uiText('live.joinNow'));
    joinBtn.type = 'button';
    joinBtn.addEventListener('click', function () {
      state.joined = true;
      state.lastRenderedKey = '';
      renderLiveView();
      startPolling();
    });
    card.append(joinBtn);
    mainEl.replaceChildren(card);
  }

  async function submitAnswer(blockId, value, feedbackEl) {
    try {
      var resp = await fetch('/api/elearning/public/live/' + encodeURIComponent(state.code) + '/answer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: sid, blockId: blockId, value: value }),
      });
      var data = await resp.json();
      if (!resp.ok) throw new Error(uiText(data.error || 'Could not send answer.'));
      state.data.myAnswers = state.data.myAnswers || {};
      state.data.myAnswers[blockId] = data.value;
      if (feedbackEl) {
        feedbackEl.textContent = uiText('live.answerSent');
        feedbackEl.hidden = false;
      }
      return true;
    } catch (err) {
      if (feedbackEl) {
        feedbackEl.textContent = err.message;
        feedbackEl.hidden = false;
      }
      return false;
    }
  }

  function recordTakeaway(heading, text) {
    if (!text) return;
    var existing = state.savedTakeaways.find(function (t) { return t.heading === heading; });
    if (existing) existing.items = [text];
    else state.savedTakeaways.push({ heading: heading, tone: 'mint', items: [text] });
  }

  function renderBlockControl(blk) {
    var box = el('section', 'xl-card xl-question-card');
    var qText = loc(blk.data.question || blk.data.statement || blk.data.prompt || blk.data.title);
    if (qText) box.append(el('h2', 'xl-question-title', qText));

    var statusMsg = el('p', 'xl-sent-note');
    statusMsg.setAttribute('role', 'status');
    var existing = state.data.myAnswers && state.data.myAnswers[blk.id];
    statusMsg.hidden = existing === undefined;
    if (existing !== undefined) statusMsg.textContent = uiText('live.answerSent');

    var locked = !!state.data.votingLocked;
    var btype = blk.type;

    if (btype === 'mcq' || btype === 'myth_fact') {
      var choices = btype === 'myth_fact'
        ? [
          { id: 'myth', label: uiText('presenter.myth') },
          { id: 'fact', label: uiText('presenter.fact') },
        ]
        : (blk.data.options || []).map(function (o) { return { id: o.id, label: loc(o.label) }; });
      var list = el('div', 'xl-choice-list');
      choices.forEach(function (ch) {
        var btn = el('button', 'xl-choice-btn' + (existing === ch.id ? ' is-selected' : ''), ch.label);
        btn.type = 'button';
        btn.disabled = locked;
        btn.addEventListener('click', async function () {
          list.querySelectorAll('.xl-choice-btn').forEach(function (b) { b.classList.remove('is-selected'); });
          btn.classList.add('is-selected');
          await submitAnswer(blk.id, ch.id, statusMsg);
        });
        list.append(btn);
      });
      box.append(list);
    } else if (btype === 'scale') {
      var min = Number(blk.data.min != null ? blk.data.min : 0);
      var max = Number(blk.data.max != null ? blk.data.max : 10);
      var currentVal = existing != null ? Number(existing) : Math.round((min + max) / 2);
      var valDisplay = el('div', 'xl-scale-readout', String(currentVal));
      var slider = el('input', 'xl-scale-slider');
      slider.type = 'range';
      slider.min = String(min);
      slider.max = String(max);
      slider.value = String(currentVal);
      slider.disabled = locked;
      slider.addEventListener('input', function () { valDisplay.textContent = slider.value; });
      var ends = el('div', 'xl-scale-ends');
      ends.append(el('span', '', loc(blk.data.minLabel)), el('span', '', loc(blk.data.maxLabel)));
      var sendBtn = el('button', 'xl-cta-btn', uiText('live.sendAnswer'));
      sendBtn.type = 'button';
      sendBtn.disabled = locked;
      sendBtn.addEventListener('click', function () {
        submitAnswer(blk.id, Number(slider.value), statusMsg);
      });
      box.append(valDisplay, slider, ends, sendBtn);
    } else if (btype === 'wordcloud') {
      var words = Array.isArray(existing) ? existing.slice() : [];
      var form = el('form', 'xl-word-form');
      var input = el('input', 'xl-text-input');
      input.type = 'text';
      input.maxLength = 40;
      input.placeholder = uiText('live.wordPlaceholder');
      input.disabled = locked;
      var addBtn = el('button', 'xl-cta-btn', uiText('live.addWord'));
      addBtn.type = 'submit';
      addBtn.disabled = locked;
      form.append(input, addBtn);
      var chips = el('div', 'xl-word-chips');
      function drawChips() {
        chips.replaceChildren();
        words.forEach(function (w) { chips.append(el('span', 'xl-word-chip', w)); });
      }
      drawChips();
      form.addEventListener('submit', async function (event) {
        event.preventDefault();
        var w = input.value.trim();
        if (!w || words.length >= 3) return;
        words.push(w);
        input.value = '';
        drawChips();
        await submitAnswer(blk.id, words, statusMsg);
      });
      box.append(form, chips);
    } else if (btype === 'reflection') {
      var ta = el('textarea', 'xl-textarea');
      ta.rows = 3;
      ta.maxLength = 400;
      ta.placeholder = loc(blk.data.placeholder) || uiText('live.reflectionPlaceholder');
      ta.value = typeof existing === 'string' ? existing : '';
      ta.disabled = locked;
      var sendRef = el('button', 'xl-cta-btn', uiText('live.sendAnswer'));
      sendRef.type = 'button';
      sendRef.disabled = locked;
      sendRef.addEventListener('click', async function () {
        var txt = ta.value.trim();
        if (!txt) return;
        if (await submitAnswer(blk.id, txt, statusMsg)) {
          recordTakeaway(uiText('live.takeawayReflection'), txt);
        }
      });
      box.append(ta, sendRef);
    } else if (btype === 'balance_scale') {
      box.append(renderBalanceControl(blk, existing, locked, statusMsg));
    } else if (btype === 'mini_plan') {
      var suggestions = blk.data.suggestions || blk.data.goals || [];
      var maxSelect = Number(blk.data.maxSelect) || 3;
      var existingIds = existing && (Array.isArray(existing.ids) ? existing.ids : (Array.isArray(existing.selected) ? existing.selected : []));
      var selectedIds = new Set(existingIds || []);
      var goalsWrap = el('div', 'xl-choice-list');
      suggestions.forEach(function (g) {
        var gLabel = loc(g.label);
        var btn = el('button', 'xl-choice-btn' + (selectedIds.has(g.id) ? ' is-selected' : ''), gLabel);
        btn.type = 'button';
        btn.disabled = locked;
        btn.addEventListener('click', function () {
          if (selectedIds.has(g.id)) selectedIds.delete(g.id);
          else if (selectedIds.size < maxSelect) selectedIds.add(g.id);
          btn.classList.toggle('is-selected', selectedIds.has(g.id));
        });
        goalsWrap.append(btn);
      });
      var customInput = el('input', 'xl-text-input');
      customInput.type = 'text';
      customInput.maxLength = 160;
      customInput.placeholder = uiText('live.customStepPlaceholder');
      var existingCustom = existing && (Array.isArray(existing.custom) ? existing.custom[0] : existing.customGoal);
      customInput.value = existingCustom || '';
      customInput.disabled = locked;
      var savePlan = el('button', 'xl-cta-btn', uiText('live.saveMyStep'));
      savePlan.type = 'button';
      savePlan.disabled = locked;
      savePlan.addEventListener('click', async function () {
        var customText = customInput.value.trim();
        var payload = { ids: Array.from(selectedIds), custom: customText ? [customText] : [] };
        if (!payload.ids.length && !payload.custom.length) return;
        if (await submitAnswer(blk.id, payload, statusMsg)) {
          var chosenTexts = suggestions
            .filter(function (g) { return selectedIds.has(g.id); })
            .map(function (g) { return loc(g.label); });
          if (customText) chosenTexts.push(customText);
          state.savedTakeaways = state.savedTakeaways.filter(function (t) { return t.heading !== uiText('live.takeawayStep'); });
          state.savedTakeaways.push({ heading: uiText('live.takeawayStep'), tone: 'mint', items: chosenTexts });
        }
      });
      box.append(goalsWrap, customInput, savePlan);
    } else if (btype === 'ranking') {
      var ordered = Array.isArray(existing) && existing.length
        ? existing.slice()
        : (blk.data.items || []).map(function (i) { return i.id; });
      var byId = {};
      (blk.data.items || []).forEach(function (i) { byId[i.id] = loc(i.label); });
      var rWrap = el('div', 'xl-rank-list');
      function drawRank() {
        rWrap.replaceChildren();
        ordered.forEach(function (id, idx) {
          var row = el('div', 'xl-rank-item');
          row.append(el('span', 'xl-rank-num', String(idx + 1)), el('span', 'xl-rank-text', byId[id] || id));
          var up = el('button', 'xl-rank-move', '↑');
          up.type = 'button';
          up.disabled = locked || idx === 0;
          up.addEventListener('click', function () {
            var tmp = ordered[idx - 1]; ordered[idx - 1] = ordered[idx]; ordered[idx] = tmp;
            drawRank();
          });
          var down = el('button', 'xl-rank-move', '↓');
          down.type = 'button';
          down.disabled = locked || idx === ordered.length - 1;
          down.addEventListener('click', function () {
            var tmp = ordered[idx + 1]; ordered[idx + 1] = ordered[idx]; ordered[idx] = tmp;
            drawRank();
          });
          row.append(up, down);
          rWrap.append(row);
        });
      }
      drawRank();
      var sendRank = el('button', 'xl-cta-btn', uiText('live.sendAnswer'));
      sendRank.type = 'button';
      sendRank.disabled = locked;
      sendRank.addEventListener('click', function () { submitAnswer(blk.id, ordered, statusMsg); });
      box.append(rWrap, sendRank);
    }

    box.append(statusMsg);
    return box;
  }

  function renderBalanceControl(blk, existing, locked, statusMsg) {
    var wrap = el('div', 'xl-balance-picker');
    var draft = existing && typeof existing === 'object' ? Object.assign({}, existing) : {};
    draft._weights = Object.assign({}, draft._weights || {});
    draft._custom = Array.isArray(draft._custom) ? draft._custom.slice() : [];

    // Step 1: Choose Bio / Psycho / Social color category to highlight factors
    var domBar = el('div', 'xl-domain-bar');
    domBar.setAttribute('role', 'group');
    domBar.setAttribute('aria-label', uiText('live.chooseArea'));
    [
      ['all', uiText('live.domainAll')],
      ['bio', uiText('live.domainBio')],
      ['psycho', uiText('live.domainPsycho')],
      ['social', uiText('live.domainSocial')],
    ].forEach(function (pair) {
      var pill = el('button', 'xl-domain-pill' + (state.selectedDomain === pair[0] ? ' is-active' : ''), pair[1]);
      pill.type = 'button';
      pill.dataset.domain = pair[0];
      pill.addEventListener('click', function () {
        state.selectedDomain = pair[0];
        domBar.querySelectorAll('.xl-domain-pill').forEach(function (p) {
          p.classList.toggle('is-active', p.dataset.domain === pair[0]);
        });
        drawFactors();
      });
      domBar.append(pill);
    });
    wrap.append(domBar);

    var factorsList = el('div', 'xl-factors-list');
    function pushUpdate() {
      submitAnswer(blk.id, draft, statusMsg);
    }
    function drawFactors() {
      factorsList.replaceChildren();
      (blk.data.factors || []).forEach(function (f) {
        var dom = f.domain || 'general';
        if (state.selectedDomain !== 'all' && dom !== state.selectedDomain) return;
        var row = el('div', 'xl-factor-row');
        row.dataset.domain = dom;
        var top = el('div', 'xl-factor-top');
        var dot = el('span', 'xl-domain-dot');
        dot.dataset.domain = dom;
        var badge = el('span', 'xl-cat-badge ' + (f.category === 'load' ? 'is-load' : 'is-resource'),
          f.category === 'load' ? uiText('live.load') : uiText('live.resources'));
        top.append(dot, el('strong', '', loc(f.label)), badge);
        var val = Number(draft[f.id]) || 0;
        var range = el('input', 'xl-scale-slider');
        range.type = 'range';
        range.min = '0';
        range.max = '3';
        range.value = String(val);
        range.disabled = locked;
        var num = el('span', 'xl-factor-num', String(val));
        range.addEventListener('input', function () {
          num.textContent = range.value;
          draft[f.id] = Number(range.value);
        });
        range.addEventListener('change', pushUpdate);
        var sliderRow = el('div', 'xl-factor-slider-row');
        sliderRow.append(range, num);
        row.append(top, sliderRow);
        factorsList.append(row);
      });
    }
    state.selectedDomain = 'all';
    domBar.querySelector('[data-domain="all"]').classList.add('is-active');
    drawFactors();
    wrap.append(factorsList);

    // Quick add own factor with Bio/Psycho/Social color + Load/Resource choice
    var customForm = el('form', 'xl-custom-factor-form');
    var cName = el('input', 'xl-text-input');
    cName.type = 'text';
    cName.maxLength = 60;
    cName.placeholder = uiText('live.addOwnFactorPlaceholder');
    cName.disabled = locked;
    var cDom = el('select', 'xl-select');
    [['bio', uiText('live.domainBio')], ['psycho', uiText('live.domainPsycho')], ['social', uiText('live.domainSocial')]].forEach(function (p) {
      cDom.add(new Option(p[1], p[0]));
    });
    var cCat = el('select', 'xl-select');
    [['load', uiText('live.load')], ['resource', uiText('live.resources')]].forEach(function (p) {
      cCat.add(new Option(p[1], p[0]));
    });
    var cAdd = el('button', 'btn', uiText('live.addWord'));
    cAdd.type = 'submit';
    cAdd.disabled = locked;
    customForm.append(cName, cDom, cCat, cAdd);
    customForm.addEventListener('submit', function (event) {
      event.preventDefault();
      var txt = cName.value.trim();
      if (!txt) return;
      draft._custom.push({ label: txt, domain: cDom.value, category: cCat.value, value: 3, weight: 2 });
      cName.value = '';
      pushUpdate();
    });
    wrap.append(customForm);
    return wrap;
  }

  function renderEndedView() {
    var card = el('section', 'xl-card xl-ended-card');
    card.append(
      el('h1', 'xl-title', uiText('live.endedTitle')),
      el('p', 'xl-sub', uiText('live.endedHelp')),
    );

    var sections = state.savedTakeaways.length
      ? state.savedTakeaways
      : [{ heading: state.data.title || 'xPEDitie Pijn', tone: 'mint', items: [uiText('live.defaultTakeaway')] }];

    var actions = el('div', 'xl-ended-actions');
    var saveImgBtn = el('button', 'xl-cta-btn', uiText('live.saveAsImage'));
    saveImgBtn.type = 'button';
    saveImgBtn.addEventListener('click', async function () {
      saveImgBtn.disabled = true;
      try {
        await window.XpedSummaryCard.saveAsImage({
          title: state.data.title || 'xPEDitie Pijn',
          subtitle: uiText('live.cardSubtitle'),
          sections: sections,
          lang: i18n.language,
        });
      } finally {
        saveImgBtn.disabled = false;
      }
    });
    actions.append(saveImgBtn);

    var copyBtn = el('button', 'btn', uiText('live.copySummary'));
    copyBtn.type = 'button';
    copyBtn.addEventListener('click', async function () {
      var plain = (state.data.title || 'xPEDitie Pijn') + '\n\n' + sections.map(function (s) {
        return s.heading + ':\n' + s.items.map(function (it) { return '- ' + it; }).join('\n');
      }).join('\n\n');
      try {
        await navigator.clipboard.writeText(plain);
        copyBtn.textContent = uiText('live.copied');
        setTimeout(function () { copyBtn.textContent = uiText('live.copySummary'); }, 1800);
      } catch (_) { /* ignore */ }
    });
    actions.append(copyBtn);

    if (state.data.shareToken) {
      var fullLink = el('a', 'btn', uiText('live.openFullCourse'));
      fullLink.href = '/start/' + encodeURIComponent(state.data.shareToken);
      actions.append(fullLink);
    }

    card.append(actions);
    mainEl.replaceChildren(card);
  }

  function renderLiveView() {
    if (!state.data) return;
    codeBadge.hidden = false;
    codeBadge.textContent = state.code.slice(0, 3) + ' ' + state.code.slice(3);

    if (!state.joined) {
      renderWelcomeCard();
      return;
    }

    var key = [
      state.data.status,
      state.data.slideIndex,
      state.data.votingLocked ? '1' : '0',
      state.data.spotlightActive ? '1' : '0',
      state.data.isSpotlightHost ? '1' : '0',
    ].join('|');
    if (key === state.lastRenderedKey) return;
    state.lastRenderedKey = key;

    if (state.data.status === 'ended') {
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
      mainEl.replaceChildren(waitCard);
      return;
    }

    if (state.data.spotlightActive && !state.data.isSpotlightHost) {
      var pauseCard = el('section', 'xl-card xl-wait-card');
      pauseCard.append(
        el('h1', 'xl-title', uiText('live.spotlightWatchTitle')),
        el('p', 'xl-sub', uiText('live.spotlightWatchHelp')),
      );
      mainEl.replaceChildren(pauseCard);
      return;
    }

    var interactiveBlocks = (slide.blocks || []).filter(function (b) {
      return ['mcq', 'myth_fact', 'scale', 'wordcloud', 'ranking', 'reflection', 'balance_scale', 'mini_plan'].includes(b.type);
    });

    if (!interactiveBlocks.length) {
      var lookCard = el('section', 'xl-card xl-wait-card');
      lookCard.append(
        el('span', 'xl-step-tag', loc(slide.moduleTitle) || state.data.title),
        el('h1', 'xl-title', loc(slide.title) || uiText('live.lookAtScreenTitle')),
        el('p', 'xl-sub', uiText('live.lookAtScreenHelp')),
      );
      mainEl.replaceChildren(lookCard);
      return;
    }

    var container = el('div', 'xl-slide-wrap');
    if (state.data.isSpotlightHost) {
      container.append(el('div', 'xl-spotlight-host-banner', uiText('live.youAreOnScreen')));
    }
    interactiveBlocks.forEach(function (blk) {
      container.append(renderBlockControl(blk));
    });
    mainEl.replaceChildren(container);
  }

  async function fetchState(initial) {
    if (!state.code) {
      renderCodeEntry();
      return;
    }
    try {
      var headers = {};
      if (!initial && state.etag) headers['If-None-Match'] = state.etag;
      var resp = await fetch('/api/elearning/public/live/' + encodeURIComponent(state.code) + '?sid=' + encodeURIComponent(sid), {
        headers: headers,
        cache: 'no-store',
      });
      if (resp.status === 304) return;
      var data = await resp.json();
      if (!resp.ok) {
        if (initial) renderCodeEntry(data.error ? uiText(data.error) : uiText('live.sessionNotFound'));
        return;
      }
      state.etag = resp.headers.get('ETag') || '';
      state.data = data;
      renderLiveView();
    } catch (_) {
      if (initial) renderCodeEntry(uiText('live.connectionError'));
    }
  }

  function startPolling() {
    if (state.pollTimer) clearInterval(state.pollTimer);
    state.pollTimer = setInterval(function () { fetchState(false); }, 1500);
  }

  if (state.code) fetchState(true);
  else renderCodeEntry();
})();
