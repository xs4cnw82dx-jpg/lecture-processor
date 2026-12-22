(function (root) {
  'use strict';
  var uiText = typeof window !== 'undefined' && window.Xped && window.Xped.i18n ? window.Xped.i18n.t : function (message) { return message; };

  function makeEditable(node, placeholder, editable, onCommit) {
    if (!editable) return node;
    root.XpedElearningModel.bindEditableText(node, placeholder, true, onCommit);
    node.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey && node.tagName !== 'P') {
        e.preventDefault();
        node.blur();
      }
    });
    return node;
  }

  function isAcademyPage() {
    return document.documentElement.hasAttribute('data-academy-player') || document.documentElement.dataset.product === 'academy';
  }

  /* An Academy course can word the headings of its start page and the line about its route itself (startPage.routeTitle,
     routeCount, highlightsTitle): the course's text in `lang`, else in the course's own language, else ''. Lecture
     Processor keeps the built-in texts. */
  function ownStartText(exp, field, lang) {
    var Model = root.XpedElearningModel;
    var sp = (exp && exp.startPage) || {};
    return isAcademyPage() ? Model.ownLocalized(sp[field], lang, (exp && exp.defaultLanguage) || 'nl') : '';
  }

  // The heading of the route, on the start page and above the route in the player's dialog.
  function routeTitle(exp, lang) {
    return ownStartText(exp, 'routeTitle', lang) || root.XpedElearningModel.ui(lang, 'routeTitle');
  }

  function renderConsent(container, lang, modules, options, onChoose) {
    var Model = root.XpedElearningModel;
    var form = document.createElement('form');
    form.className = 'xped-card el-consent-card';
    var title = document.createElement('h1');
    title.className = 'xped-step-title';
    var academy = document.documentElement.hasAttribute('data-academy-player') || document.documentElement.dataset.product === 'academy';
    title.textContent = Model.ui(lang, academy ? 'consentHeading' : 'consentTitle');
    var intro = document.createElement('p');
    intro.textContent = Model.ui(lang, 'consentIntro');
    if (options.cohort && options.cohort !== 'default') intro.textContent += ' ' + Model.ui(lang, 'consentCohort', { group: options.cohort });
    if (options.changing) intro.textContent += ' ' + Model.ui(lang, 'consentChangeNote');
    var choices = document.createElement('fieldset');
    var question = document.createElement('legend');
    question.textContent = Model.ui(lang, 'consentQuestion');
    choices.appendChild(question);
    var next = document.createElement('button');
    next.type = 'submit';
    next.className = 'xped-btn xped-btn-sun';
    next.textContent = Model.ui(lang, 'next');
    var error = document.createElement('p');
    error.className = 'el-consent-error';
    if (academy) {
      form.noValidate = true;
      error.className = 'el-consent-error ac-notice ac-notice-inline';
      error.dataset.tone = 'error';
      error.hidden = true;
      error.id = Model.uid('sharing-choice');
      error.setAttribute('role', 'alert');
    } else {
      next.disabled = true;
    }
    var details = [];
    var description = Model.ui(lang, options.activeTimeDisclosure ? 'authorAccessWithTime' : 'authorAccess');
    if (academy && modules.some(module => module.steps.some(step =>
      step.blocks.some(block => block.type === 'mini_plan' && block.data.planVersion === 2)))) {
      description += ' ' + root.Xped.i18n.tIn(lang, 'takeHome.mini.consent');
    }
    if (options.showPeerResults) {
      var shared = modules.flatMap(function (module) {
        return module.steps.flatMap(function (step) { return step.blocks; });
      }).filter(function (block) { return block.settings && block.settings.showPeerResults; });
      if (shared.some(function (block) { return block.type !== 'wordcloud'; })) details.push(Model.ui(lang, 'sharedResults'));
      if (shared.some(function (block) { return block.type === 'wordcloud'; })) details.push(Model.ui(lang, 'sharedWords'));
    }
    if (options.allowStepComments || options.collectPilotFeedback) details.push(Model.ui(lang, 'consentFeedback'));
    [['share', 'consentShare', description], ['private', 'consentPrivate', Model.ui(lang, 'consentPrivateNote')]].forEach(function (item) {
      var label = document.createElement('label');
      var input = document.createElement('input');
      input.type = 'radio';
      input.name = 'sharing';
      input.value = item[0];
      input.required = true;
      var words = document.createElement('span');
      var heading = document.createElement('strong');
      heading.textContent = Model.ui(lang, item[1]);
      var detail = document.createElement('span');
      detail.textContent = item[2];
      words.append(heading, detail);
      label.append(input, words);
      choices.appendChild(label);
      input.addEventListener('change', function () {
        next.disabled = false;
        error.textContent = '';
        if (academy) error.hidden = true;
        choices.removeAttribute('aria-describedby');
        choices.querySelectorAll('[aria-invalid]').forEach(function (radio) { radio.removeAttribute('aria-invalid'); });
      });
    });
    form.addEventListener('submit', function (event) {
      event.preventDefault();
      var choice = new FormData(form).get('sharing');
      if (choice !== 'private' && choice !== 'share') {
        if (academy) {
          error.textContent = Model.ui(lang, 'consentChoiceRequired');
          error.hidden = false;
          choices.setAttribute('aria-describedby', error.id);
          choices.querySelectorAll('input').forEach(function (radio) { radio.setAttribute('aria-invalid', 'true'); });
          choices.querySelector('input').focus();
        }
        return;
      }
      onChoose(choice);
    });
    form.append(title, intro, choices);
    if (academy) form.appendChild(error);
    if (details.length) {
      var disclosure = document.createElement('details');
      var summary = document.createElement('summary');
      summary.textContent = Model.ui(lang, 'consentDetails');
      var note = document.createElement('p');
      note.textContent = details.join(' ');
      disclosure.append(summary, note);
      form.appendChild(disclosure);
    }
    form.appendChild(next);
    container.replaceChildren(form);
  }

  function renderStartPage(container, options) {
    var Model = root.XpedElearningModel;
    var Icons = root.XpedElearningIcons;
    var exp = options.exp;
    var sp = (exp && exp.startPage) || {};
    var lang = options.lang || 'nl';
    var defLang = (exp && exp.defaultLanguage) || 'nl';
    var editable = !!options.editable;
    var hasProgress = !!options.hasProgress;
    var completedModuleIds = options.completedModuleIds || [];
    var assetUrl = options.assetUrl || function () { return ''; };
    var onStart = options.onStart;
    var onSelectModule = options.onSelectModule;
    var onEditField = options.onEditField || function () {};
    var onDeleteHighlight = options.onDeleteHighlight;
    var onMoveHighlight = options.onMoveHighlight;

    container.textContent = '';
    var shell = document.createElement('div');
    shell.className = 'xped-start-shell';

    var band = document.createElement('section');
    band.className = 'xped-hero-band';

    var mediaUrl = Model.resolveMediaUrl(sp.heroMedia, sp.heroMediaOverrides, lang, assetUrl);
    var grid = document.createElement('div');
    grid.className = 'xped-hero-grid' + (mediaUrl ? '' : ' no-media');

    var col = document.createElement('div');
    col.className = 'xped-hero-copy';

    var eyText = Model.getLocalized(sp.eyebrow, lang, defLang);
    var isAcademy = isAcademyPage();
    /* The Academy's editor writes the headings and the route line on the page too. Empty, the page shows the built-in
       text, and the editor shows that text as the hint. */
    var writesOwnTexts = editable && isAcademy;
    function ownText(node, field, builtIn) {
      node.textContent = ownStartText(exp, field, lang) || (writesOwnTexts ? '' : builtIn);
      if (!isAcademy) return node;
      // What the node shows when the language has no text of its own: the course's text, or nothing.
      root.XpedInline?.paint(node, sp[field], lang, defLang);
      if (options.onLocalizedField) options.onLocalizedField(node, sp[field], node.textContent);
      // The built-in text is what learners see in its place, so the editor shows it as it will look.
      if (writesOwnTexts) node.dataset.builtIn = '';
      var name = writesOwnTexts && options.labels && options.labels[field];
      if (name) {
        node.setAttribute('role', 'textbox');
        node.setAttribute('aria-label', name);
      }
      return makeEditable(node, builtIn, writesOwnTexts, function (v) { onEditField(field, v); });
    }
    // The Academy has no small line above a title; Lecture Processor keeps its kicker.
    if ((eyText || editable) && !isAcademy) {
      var kicker = document.createElement('div');
      kicker.className = 'xped-hero-kicker';
      var eySpan = document.createElement('span');
      eySpan.textContent = eyText;
      if (options.onLocalizedField) options.onLocalizedField(eySpan, sp.eyebrow);
      makeEditable(eySpan, 'xPEDitie Pijn', editable, function (v) { onEditField('eyebrow', v); });
      kicker.appendChild(eySpan);
      col.appendChild(kicker);
    }

    var h1 = document.createElement('h1');
    h1.className = 'xped-hero-title';
    h1.textContent = Model.getLocalized(sp.title, lang, defLang) || (editable ? '' : (exp.title || ''));
    root.XpedInline?.paint(h1, sp.title, lang, defLang);
    if (options.onLocalizedField) options.onLocalizedField(h1, sp.title);
    makeEditable(h1, uiText('Click to write your xPEDitie title…'), editable, function (v) { onEditField('title', v); });
    col.appendChild(h1);

    var subText = Model.getLocalized(sp.subtitle, lang, defLang);
    if (subText || editable) {
      var p = document.createElement('p');
      p.className = 'xped-hero-subtitle';
      p.textContent = subText;
      root.XpedInline?.paint(p, sp.subtitle, lang, defLang);
      if (options.onLocalizedField) options.onLocalizedField(p, sp.subtitle);
      makeEditable(p, uiText('Click to add a calm welcome introduction…'), editable, function (v) { onEditField('subtitle', v); });
      col.appendChild(p);
    }

    var visibleMods = (exp.modules || []).filter(function (m) { return m.visibleToLearners !== false; });
    var totalMin = visibleMods.reduce(function (acc, m) { return acc + (m.estimatedMinutes || 5); }, 0);

    var details = document.createElement('div');
    details.className = 'xped-course-details';
    var highlights;
    if (sp.highlights && sp.highlights.length) {
      var ul = document.createElement('ul');
      ul.className = 'xped-hero-highlights';
      sp.highlights.forEach(function (hl, hlIdx) {
        var txt = Model.getLocalized(hl.text, lang, defLang);
        if (!txt && !editable) return;
        var li = document.createElement('li');
        if (Icons) li.appendChild(Icons.icon('check', 16));
        var spn = document.createElement('span');
        spn.className = 'xped-hl-text';
        spn.textContent = txt;
        root.XpedInline?.paint(spn, hl.text, lang, defLang);
        if (options.onLocalizedField) options.onLocalizedField(spn, hl.text);
        makeEditable(spn, uiText('Highlight bullet…'), editable, function (v) { onEditField('highlight:' + hl.id, v); });
        li.appendChild(spn);
        if (editable) {
          var tools = document.createElement('span');
          tools.className = 'xped-hl-tools';
          if (hlIdx > 0 && typeof onMoveHighlight === 'function') {
            var upB = document.createElement('button');
            upB.type = 'button';
            upB.className = 'xped-hl-btn';
            upB.title = uiText('Move up');
            if (Icons) upB.appendChild(Icons.icon('chevronUp', 13));
            upB.addEventListener('click', function () { onMoveHighlight(hlIdx, -1); });
            tools.appendChild(upB);
          }
          if (hlIdx < sp.highlights.length - 1 && typeof onMoveHighlight === 'function') {
            var dnB = document.createElement('button');
            dnB.type = 'button';
            dnB.className = 'xped-hl-btn';
            dnB.title = uiText('Move down');
            if (Icons) dnB.appendChild(Icons.icon('chevronDown', 13));
            dnB.addEventListener('click', function () { onMoveHighlight(hlIdx, 1); });
            tools.appendChild(dnB);
          }
          if (typeof onDeleteHighlight === 'function') {
            var rmB = document.createElement('button');
            rmB.type = 'button';
            rmB.className = 'xped-hl-btn';
            rmB.title = uiText('Remove highlight');
            if (Icons) rmB.appendChild(Icons.icon('x', 13));
            rmB.addEventListener('click', function () { onDeleteHighlight(hl.id); });
            tools.appendChild(rmB);
          }
          li.appendChild(tools);
        }
        ul.appendChild(li);
      });
      if (ul.children.length) {
        highlights = document.createElement('section');
        highlights.className = 'xped-highlights-section';
        var heading = ownText(document.createElement('h2'), 'highlightsTitle', Model.ui(lang, 'courseHighlights'));
        highlights.append(heading, ul);
      }
    }

    var ctaRow = document.createElement('div');
    ctaRow.className = 'xped-hero-cta-row';
    var cta = document.createElement('button');
    cta.type = 'button';
    cta.className = 'xped-btn xped-btn-sun';
    var ctaSpan = document.createElement('span');
    ctaSpan.textContent = hasProgress
      ? Model.ui(lang, 'continueExpedition')
      : (Model.getLocalized(sp.ctaLabel, lang, defLang) || Model.ui(lang, 'startExpedition'));
    root.XpedInline?.paint(ctaSpan, sp.ctaLabel, lang, defLang);
    if (options.onLocalizedField) options.onLocalizedField(ctaSpan, sp.ctaLabel);
    if (editable) {
      makeEditable(ctaSpan, uiText('Start button label'), true, function (v) { onEditField('ctaLabel', v); });
    }
    cta.appendChild(ctaSpan);
    if (Icons) cta.appendChild(Icons.icon('arrowRight', 18));
    cta.disabled = !visibleMods.length && !editable;
    if (!editable && typeof onStart === 'function') cta.addEventListener('click', function () { onStart(); });
    ctaRow.appendChild(cta);
    col.appendChild(ctaRow);

    grid.appendChild(col);

    if (mediaUrl) {
      var art = document.createElement('div');
      art.className = 'xped-hero-art';
      var img = document.createElement('img');
      img.alt = '';
      // The hero art is contained in a box of at most ~480 × 275 CSS pixels.
      if (!(Model.applyXpedImage && Model.applyXpedImage(img, mediaUrl, { width: 480, height: 275 }))) {
        if (options.setMediaSource) options.setMediaSource(img, mediaUrl);
        else img.src = mediaUrl;
      }
      art.appendChild(img);
      grid.appendChild(art);
    }
    band.appendChild(grid);

    shell.appendChild(band);
    if (options.disclosure) shell.appendChild(options.disclosure);

    if (sp.heroVideoEmbedUrl) {
      var vSec = document.createElement('div');
      vSec.className = 'xped-hero-video-wrap';
      var vf = document.createElement('div');
      vf.className = 'xped-video-frame';
      var ifr = document.createElement('iframe');
      ifr.src = sp.heroVideoEmbedUrl;
      ifr.title = uiText('Intro video');
      ifr.allowFullscreen = true;
      vf.appendChild(ifr);
      vSec.appendChild(vf);
      shell.appendChild(vSec);
    }

    if (visibleMods.length && (!exp.theme || exp.theme.showRouteMap !== false)) {
      var rSec = document.createElement('section');
      rSec.className = 'xped-route-section';

      var intro = document.createElement('div');
      intro.className = 'xped-route-intro';
      intro.appendChild(ownText(document.createElement('h2'), 'routeTitle', Model.ui(lang, 'routeTitle')));
      var rSub = document.createElement('span');
      rSub.className = 'xped-route-count';
      // Without a line of its own, the route says how many stations it has and how long they take.
      ownText(rSub, 'routeCount', visibleMods.length + ' ' + Model.ui(lang, visibleMods.length === 1 ? 'station' : 'stations') + ' · ~' + totalMin + ' ' + Model.ui(lang, 'minutes'));
      intro.appendChild(rSub);
      rSec.appendChild(intro);

      var host = document.createElement('div');
      renderRouteMap(host, {
        modules: visibleMods,
        lang: lang,
        defaultLang: defLang,
        completedModuleIds: completedModuleIds,
        activeModuleId: (visibleMods.find(function (m) { return completedModuleIds.indexOf(m.id) < 0; }) || visibleMods[0]).id,
        onSelect: onSelectModule,
        onLocalizedField: options.onLocalizedField,
        compact: false,
      });
      rSec.appendChild(host);
      details.appendChild(rSec);
    }

    if (highlights) details.appendChild(highlights);
    if (details.childElementCount) shell.appendChild(details);
    container.appendChild(shell);
  }

  /* Unified Connected Journey Path: each station owns ONE waypoint node directly on the connecting spine.
     Scales cleanly for 1, 2, 3, 5, 7, or 12 stations on desktop and mobile with zero desync or duplicated badges. */
  function renderRouteMap(container, options) {
    var Model = root.XpedElearningModel;
    var Icons = root.XpedElearningIcons;
    var modules = (options && options.modules) || [];
    var lang = (options && options.lang) || 'nl';
    var defaultLang = (options && options.defaultLang) || 'nl';
    var completedModuleIds = (options && options.completedModuleIds) || [];
    var activeModuleId = (options && options.activeModuleId) || '';
    var onSelect = options && options.onSelect;
    var compact = !!(options && options.compact);

    container.textContent = '';
    if (!modules.length) return;

    var track = document.createElement('ol');
    track.className = 'xped-journey-track' + (compact ? ' is-compact' : '') + (modules.length === 1 ? ' is-single' : '');

    modules.forEach(function (mod, idx) {
      var isDone = completedModuleIds.indexOf(mod.id) >= 0;
      var isActive = !isDone && mod.id === activeModuleId;
      var dom = mod.domain || 'general';

      var li = document.createElement('li');
      li.className = 'xped-journey-stop domain-' + dom + (isDone ? ' is-done' : '') + (isActive ? ' is-active' : '');
      if (isActive) li.setAttribute('aria-current', 'step');

        var markerCol = document.createElement('div');
      markerCol.className = 'xped-journey-marker-col';
      var node = document.createElement('span');
      node.className = 'xped-journey-node';
      if (isDone && Icons) {
        node.appendChild(Icons.icon('check', 16));
      } else {
        node.textContent = String(idx + 1);
      }
      markerCol.appendChild(node);
      if (idx < modules.length - 1) {
        var line = document.createElement('span');
        line.className = 'xped-journey-line' + (isDone ? ' is-done' : '');
        line.setAttribute('aria-hidden', 'true');
        markerCol.appendChild(line);
      }
      li.appendChild(markerCol);

      var btn = document.createElement(typeof onSelect === 'function' ? 'button' : 'div');
      if (typeof onSelect === 'function') btn.type = 'button';
      btn.className = 'xped-journey-card';

      var cardMain = document.createElement('div');
      cardMain.className = 'xped-journey-card-main';

      var title = document.createElement('strong');
      title.className = 'xped-journey-title';
      title.textContent = Model.getLocalized(mod.title, lang, defaultLang) || (uiText('Station ') + (idx + 1));
      root.XpedInline?.paint(title, mod.title, lang, defaultLang);
      if (options.onLocalizedField) options.onLocalizedField(title, mod.title);
      cardMain.appendChild(title);

      var topMeta = document.createElement('div');
      topMeta.className = 'xped-journey-card-meta';
      // The colour theme is an author's choice; learners see only its colour.
      var dot = document.createElement('span');
      dot.className = 'xped-domain-dot domain-' + dom;
      dot.setAttribute('aria-hidden', 'true');
      topMeta.appendChild(dot);
      var mins = document.createElement('span');
      mins.className = 'xped-journey-time';
      mins.textContent = '~' + (mod.estimatedMinutes || 5) + ' ' + Model.ui(lang, 'minutes');
      topMeta.appendChild(mins);
      cardMain.appendChild(topMeta);

      var subTxt = Model.getLocalized(mod.subtitle, lang, defaultLang);
      if (subTxt) {
        var sub = document.createElement('p');
        sub.className = 'xped-journey-sub';
        sub.textContent = subTxt;
        root.XpedInline?.paint(sub, mod.subtitle, lang, defaultLang);
        if (options.onLocalizedField) options.onLocalizedField(sub, mod.subtitle);
        cardMain.appendChild(sub);
      }
      btn.appendChild(cardMain);

      var arrowWrap = document.createElement('span');
      arrowWrap.className = 'xped-journey-arrow';
      if (Icons) arrowWrap.appendChild(Icons.icon('arrowRight', 17));
      if (typeof onSelect === 'function') btn.appendChild(arrowWrap);

      if (typeof onSelect === 'function') {
        btn.addEventListener('click', function () { onSelect(mod, idx); });
      }
      li.appendChild(btn);
      track.appendChild(li);
    });

    container.appendChild(track);
  }

  function renderSummaryCard(exp, answers, lang) {
    var Model = root.XpedElearningModel;
    var defLang = exp.defaultLanguage || 'nl';
    var card = document.createElement('article');
    card.className = 'xped-card xped-completion-card';
    var start = exp.startPage || {};
    function summaryText(key, fallback) {
      return Model.getLocalized(start[key], lang, defLang) || (fallback ? Model.ui(lang, fallback) : '');
    }
    var h1 = document.createElement('h1');
    h1.className = 'xped-step-title';
    h1.textContent = summaryText('summaryTitle', 'summaryTitle');
    root.XpedInline?.paint(h1, start.summaryTitle, lang, defLang);
    var sub = document.createElement('p');
    sub.className = 'xped-caption';
    var courseName = document.createElement('p');
    courseName.className = 'xped-print-course';
    courseName.textContent = Model.expeditionTitle(exp, lang);
    card.append(courseName, h1, sub);
    if (root.XpedAcademyControls) {
      var visibleStations = (exp.modules || []).filter(function (station) { return station.visibleToLearners !== false; });
      if (visibleStations.length > 1) card.appendChild(root.XpedAcademyControls.routeStrip(visibleStations, { size: 'large' }));
    }

    var reflections = [];
    var plans = [];
    var balances = [];
    var privateBalances = [];
    var insights = [];
    var choices = [];
    var maker = isAcademyPage() && root.XpedSummaryCard;
    function question(value, items) {
      return { heading: Model.getLocalized(value, lang, defLang), headingRuns: root.XpedInline?.runs(value, lang, defLang), items };
    }
    var sources = [];
    (exp.modules || []).forEach(function (m) {
      if (m.visibleToLearners === false) return;
      (m.steps || []).forEach(function (s) {
        (s.blocks || []).forEach(function (b) {
          var ans = answers[b.id];
          if (maker && b.type === 'scale' && Number.isFinite(ans)) {
            choices.push(question(b.data.question, [String(ans) + ' (' + Model.scaleRange(b.data) + ')']));
          }
          if (b.type !== 'myth_fact' && b.settings && b.settings.saveToSummary === false) return;
          if (b.type === 'reflection' && typeof ans === 'string' && ans.trim()) {
            reflections.push(question(b.data.prompt, [ans]));
          } else if (b.type === 'mini_plan' && Model.hasMeaningfulAnswer(ans)) {
            if (b.data.planVersion === 2 && root.XpedMiniPlan) {
              const loc = value => Model.getLocalized(value, lang, defLang);
              plans.push(...root.XpedMiniPlan.items(b.data, ans, loc, lang, defLang));
              return;
            }
            var normPlan = Model.normalizeMiniPlanAnswer(ans, (b.data && b.data.suggestions) || [], lang, defLang);
            normPlan.ids.forEach(function (sid) {
              var sug = ((b.data && b.data.suggestions) || []).find(function (item) { return item.id === sid; });
              if (sug) {
                var lbl = Model.getLocalized(sug.label, lang, defLang);
                if (lbl) plans.push(lbl);
              }
            });
            normPlan.custom.forEach(function (txt) {
              if (txt) plans.push(txt);
            });
          } else if (b.type === 'balance_scale' && ans && typeof ans === 'object') {
            var balanceLoc = function (value) { return Model.getLocalized(value, lang, defLang); };
            var sides = root.XpedBalance.sidesOf(b.data, ans, balanceLoc);
            if (!sides.load.length && !sides.resource.length) return;
            var snapshot = root.XpedPrivateBalance?.snapshot(b, ans, balanceLoc(s.title), balanceLoc);
            if (snapshot) privateBalances.push(snapshot);
            var balanceWords = root.XpedBalance.wordsOf(b.data, lang, balanceLoc);
            balances.push({ sides: sides, words: balanceWords, colors: b.data.colors, otherColor: b.data.otherColor, style: root.XpedBalance.styleOf(b.data), tips: root.XpedBalance.tips(b, ans, balanceLoc, lang), titles: {
              load: Model.getLocalized(b.data.loadLabel, lang, defLang) || balanceWords.load,
              resource: Model.getLocalized(b.data.resourceLabel, lang, defLang) || balanceWords.resource,
            } });
          } else if (b.type === 'image_choice' || b.type === 'mcq') {
            var picked = [].concat(ans || []);
            var chosen = (b.data.options || []).filter(function (option) { return picked.includes(option.id); }).map(function (option) {
              var label = Model.getLocalized(option.label, lang, defLang);
              if (!maker || b.type !== 'image_choice' || label.trim()) return label;
              return Model.getLocalized(option.detail, lang, defLang).trim() || Model.getLocalized(option.alt, lang, defLang).trim();
            }).filter(Boolean);
            if (chosen.length) choices.push(question(b.data.question, chosen));
          } else if (b.type === 'myth_fact' && ans) {
            if (maker) {
              var choice = root.Xped.i18n.statementChoices(b.data, lang, defLang).find(item => item.id === ans);
              if (choice) choices.push(question(b.data.statement, [choice.label]));
            }
            var expTxt = Model.getLocalized(b.data.explanation, lang, defLang);
            if (expTxt) insights.push(expTxt);
          }
        });
      });
    });

    if (balances.length) {
      var bSec = document.createElement('div');
      bSec.className = 'el-summary-section';
      var bh = document.createElement('h2');
      bh.textContent = Model.ui(lang, 'myBalance');
      bSec.appendChild(bh);
      balances.forEach(function (bal) {
        bSec.appendChild(root.XpedBalance.figure(bal.sides, { variant: 'scale', named: true, lang: lang, words: bal.words, loadLabel: bal.titles.load, resourceLabel: bal.titles.resource, colors: bal.colors, otherColor: bal.otherColor }));
        var bSentence = document.createElement('p');
        bSentence.className = 'el-summary-balance-sentence';
        bSentence.textContent = root.XpedBalance.sentence(bal.sides, lang, false, bal.words);
        bSec.appendChild(bSentence);
        var bGrid = document.createElement('div');
        bGrid.className = 'el-summary-balance-grid';
        if (isAcademyPage()) root.XpedBalance.sideLabels(bGrid, bal.colors);
        ['load', 'resource'].forEach(function (side) {
          if (!bal.sides[side].length) return;
          var column = document.createElement('div');
          column.className = 'el-summary-balance-col';
          var heading = document.createElement('strong');
          if (isAcademyPage()) heading.dataset.side = side;
          heading.textContent = bal.titles[side];
          var names = document.createElement('ul');
          root.XpedBalance.byColour(bal.sides[side]).forEach(function (item) {
            var line = document.createElement('li');
            line.textContent = root.XpedBalance.listLine(item, lang, bal.style);
            names.appendChild(line);
          });
          column.append(heading, names);
          bGrid.appendChild(column);
        });
        bSec.appendChild(bGrid);
      });
      card.appendChild(bSec);
    }

    if (plans.length) {
      var pSec = document.createElement('div');
      pSec.className = 'el-summary-section';
      var ph = document.createElement('h2');
      ph.textContent = summaryText('summaryPlanHeading', 'myMiniPlan');
      root.XpedInline?.paint(ph, start.summaryPlanHeading, lang, defLang);
      pSec.appendChild(ph);
      var ul = document.createElement('ul');
      ul.className = 'xped-sources-list';
      plans.forEach(function (item) {
        var li = document.createElement('li');
        if (typeof item === 'string') li.textContent = item;
        else root.XpedMiniPlan.appendItem(li, item);
        ul.appendChild(li);
      });
      pSec.appendChild(ul);
      card.appendChild(pSec);
    }

    if (insights.length) {
      var iSec = document.createElement('div');
      iSec.className = 'el-summary-section';
      var ih = document.createElement('h2');
      ih.textContent = Model.ui(lang, 'myInsights');
      iSec.appendChild(ih);
      var iul = document.createElement('ul');
      iul.className = 'xped-sources-list';
      insights.forEach(function (txt) {
        var li = document.createElement('li');
        li.textContent = txt;
        iul.appendChild(li);
      });
      iSec.appendChild(iul);
      card.appendChild(iSec);
    }

    if (reflections.length) {
      var rSec = document.createElement('div');
      rSec.className = 'el-summary-section';
      var rh = document.createElement('h2');
      rh.textContent = Model.ui(lang, 'myReflections');
      rSec.appendChild(rh);
      reflections.forEach(function (ref) {
        var q = document.createElement('strong');
        q.textContent = ref.heading;
        if (ref.headingRuns?.length) root.XpedInline.draw(q, ref.heading, ref.headingRuns);
        var a = document.createElement('p');
        a.textContent = ref.items[0];
        a.className = 'el-reflection-answer';
        rSec.appendChild(q);
        rSec.appendChild(a);
      });
      card.appendChild(rSec);
    }

    var takeaway = maker && maker.takeaway(start, function (value) { return Model.getLocalized(value, lang, defLang); }, lang, defLang);
    var hasAnswers = !!(plans.length || reflections.length || balances.length || insights.length || (maker && choices.length));
    // The author's text speaks about saving the answers, so it waits until there are any.
    sub.textContent = hasAnswers ? summaryText('summaryIntro', 'summarySubtitle') : Model.ui(lang, 'summaryEmpty');
    if (hasAnswers) root.XpedInline?.paint(sub, start.summaryIntro, lang, defLang);
    var closing = summaryText('summaryClosing');
    if (closing) {
      var note = document.createElement('p');
      note.textContent = closing;
      root.XpedInline?.paint(note, start.summaryClosing, lang, defLang);
      card.appendChild(note);
    }
    if (hasAnswers || (takeaway && (takeaway.points.length || takeaway.help.length || takeaway.note))) {
      var exportRow = document.createElement('div');
      exportRow.className = 'xped-summary-export el-no-print';
      var status = document.createElement('span');
      status.setAttribute('role', 'status');
      var manual = document.createElement('textarea');
      manual.className = 'xped-textarea';
      manual.hidden = true;
      manual.readOnly = true;
      manual.setAttribute('aria-label', Model.ui(lang, 'copySummary'));
      // Copies the card as text. `say` shows how it went: the take-home panel's notice, or the line beside the button.
      var copyText = async function (say) {
        var parts = Array.from(card.children).filter(function (part) {
          return !part.matches('.xped-summary-export, .el-player-nav, .xs-panel');
        });
        var sections = parts.map(function (part) {
          // A copied list needs its bullets even when the browser omits CSS markers.
          if (part === pSec && plans.some(item => typeof item !== 'string')) {
            return ph.textContent + '\n' + plans.map(root.XpedMiniPlan.itemText).join('\n\n');
          }
          return part.innerText.trim();
        });
        // The Academy's picture cards also contain material outside the visible text of the summary.
        if (takeaway) {
          if (takeaway.points.length) sections.push(takeaway.points.join('\n'));
          choices.forEach(function (entry) {
            sections.push([entry.heading].concat(entry.items).filter(Boolean).join('\n'));
          });
          takeaway.help.forEach(function (entry) {
            sections.push([entry.name, entry.detail, entry.contact].filter(Boolean).join('\n'));
          });
          if (takeaway.note) sections.push(takeaway.note);
        }
        var text = sections.join('\n\n');
        try {
          await navigator.clipboard.writeText(text);
          manual.hidden = true;
          say(Model.ui(lang, 'summaryCopied'), 'success');
        } catch (_err) {
          manual.value = text;
          manual.hidden = false;
          say(Model.ui(lang, 'summaryCopyManual'), 'info');
          if (manual.closest('[hidden]')) return;
          manual.focus();
          manual.select();
          if (maker) {
            manual.setSelectionRange(0, text.length);
            manual.scrollIntoView({ block: 'center', behavior: 'instant' });
          }
        }
      };
      if (maker) {
        // The text action shares the same menu as on the live phone.
        card.appendChild(maker.panel(Object.assign(takeaway, {
          title: Model.courseName(exp, lang), lang: lang,
          balances: balances, privateBalances: privateBalances,
          plan: plans.length ? { heading: takeaway.titles[plans.length > 1 ? 'plans' : 'plan'] || summaryText('summaryPlanHeading'), items: plans } : null,
          answers: choices.concat(reflections)
            .concat(insights.length ? [{ heading: Model.ui(lang, 'myInsights'), items: insights }] : []),
          sources: sources,
        }), [{ label: Model.ui(lang, 'copySummary'), run: copyText }], exportRow));
        exportRow.append(manual);
      } else {
        var copy = document.createElement('button');
        copy.type = 'button';
        copy.className = 'xped-btn xped-btn-secondary';
        copy.textContent = Model.ui(lang, 'copySummary');
        copy.addEventListener('click', function () { copyText(function (words) { status.textContent = words; }); });
        var print = document.createElement('button');
        print.type = 'button';
        print.className = 'xped-btn xped-btn-secondary';
        print.textContent = Model.ui(lang, 'printSummary');
        print.addEventListener('click', function () { window.print(); });
        exportRow.append(copy, print, status, manual);
      }
      card.appendChild(exportRow);
    }
    return card;
  }

  root.XpedElearningRouteMap = {
    renderConsent: renderConsent,
    renderSummaryCard: renderSummaryCard,
    renderRouteMap: renderRouteMap,
    renderStartPage: renderStartPage,
    routeTitle: routeTitle,
  };
})(typeof window !== 'undefined' ? window : globalThis);
