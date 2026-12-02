(function () {
  'use strict';

  var doc = document;
  var i18n = window.Xped && window.Xped.i18n ? window.Xped.i18n : { language: 'nl', t: function (k) { return k; } };
  var uiText = i18n.t;
  var SUPPORTED_LANGS = ['nl', 'de', 'en'];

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
    // Answers this phone sent, so a poll that crossed an answer cannot undo it on screen.
    localAnswers: {},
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
      img.decoding = 'async';
      img.width = 150;
      img.height = 150;
      // A room full of phones loads the light WebP; the original is only a fallback.
      img.onerror = function () {
        img.onerror = null;
        img.src = hero.staticPath;
      };
      img.src = hero.staticPath.replace(/\.png$/, '.webp');
      img.alt = '';
      card.append(img);
    }
    card.append(
      el('h1', 'xl-title', state.data.title || uiText('live.pageTitle')),
      el('p', 'xl-privacy-line', state.data.storesAnswers ? uiText('live.storedNotice') : uiText('live.noNameNotice')),
    );
    var joinBtn = el('button', 'xl-cta-btn', uiText('live.joinNow'));
    joinBtn.type = 'button';
    joinBtn.addEventListener('click', function () {
      state.joined = true;
      state.consentVersion = state.data.storesAnswers ? String(state.data.collectionVersion || '') : '';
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
        body: JSON.stringify({
          sessionId: sid,
          blockId: blockId,
          value: value,
          consent: Boolean(state.consentVersion),
          collectionVersion: state.consentVersion,
        }),
      });
      var data = {};
      try { data = await resp.json(); } catch (_) { data = {}; }
      if (!resp.ok) throw new Error(data.error ? uiText(data.error) : uiText('live.connectionError'));
      state.data.myAnswers = state.data.myAnswers || {};
      state.data.myAnswers[blockId] = data.value;
      state.localAnswers[blockId] = data.value;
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
          { id: 'myth', label: uiText('live.myth') },
          { id: 'fact', label: uiText('live.fact') },
        ]
        : (blk.data.options || []).map(function (o) { return { id: o.id, label: loc(o.label) }; });
      var list = el('div', 'xl-choice-list');
      choices.forEach(function (ch) {
        var btn = el('button', 'xl-choice-btn' + (existing === ch.id ? ' is-selected' : ''), ch.label);
        btn.type = 'button';
        btn.disabled = locked;
        btn.addEventListener('click', async function () {
          var previous = list.querySelector('.xl-choice-btn.is-selected');
          list.querySelectorAll('.xl-choice-btn').forEach(function (b) { b.classList.remove('is-selected'); });
          btn.classList.add('is-selected');
          if (!(await submitAnswer(blk.id, ch.id, statusMsg))) {
            btn.classList.remove('is-selected');
            if (previous) previous.classList.add('is-selected');
          }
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
        var next = words.concat([w]);
        if (await submitAnswer(blk.id, next, statusMsg)) {
          // A word counts only once it has been sent.
          words = next;
          input.value = '';
          drawChips();
        }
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
    var pushTimer = null;
    function pushUpdate() {
      // Several quick taps send one answer.
      clearTimeout(pushTimer);
      pushTimer = setTimeout(function () {
        submitAnswer(blk.id, Object.assign({}, draft), statusMsg);
      }, 350);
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
          opt.disabled = locked;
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
        rm.disabled = locked;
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
    cName.disabled = locked;
    var cAdd = el('button', 'xl-secondary-btn', uiText('live.addWord'));
    cAdd.type = 'submit';
    cAdd.disabled = locked;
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

    var sections = state.savedTakeaways.length
      ? state.savedTakeaways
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

    card.append(actions, saveStatus);
    mainEl.replaceChildren(card);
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
      stopPolling();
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
      if (state.data && data.slideIndex !== state.data.slideIndex) state.localAnswers = {};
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
      state.failures = ok ? 0 : Math.min(state.failures + 1, 4);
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
    if (!doc.hidden && state.polling) {
      clearTimeout(state.pollTimer);
      fetchState(false).then(scheduleNextPoll);
    }
  });

  if (state.code) fetchState(true);
  else renderCodeEntry();
})();
