/* The balance of one person or of a group: one drawing and one way to fill it in,
   shared by the slide, the live phone, the self-paced player and the take-home card.

   Every item has a side, Belasting (load) or Belastbaarheid (resource), and a group. A person
   gives an item a score from 1 to 5: how much it plays a role. Its points are its score. Answers from before
   scores (levels 0 to 3) are read as score 2 * level - 1. The server has the same rules in
   lecture_processor/domains/elearning/balance.py; both are checked against tests/fixtures/balance_v2_cases.json. */
(function (root) {
  'use strict';

  var NS = 'http://www.w3.org/2000/svg';
  var MAX_TILT = 13;
  var MAX_OWN = 6;
  var MAX_SCORE = 5;
  var GROUPS = ['bio', 'psycho', 'social', 'other'];
  var SIDES = ['load', 'resource'];
  // The colours an author can give the group Overige; coral when nothing (valid) was chosen.
  var TONES = ['bio', 'psycho', 'social', 'coral', 'general'];
  var BALL = { bio: ['#1fe4a9', '#12b587'], psycho: ['#2b9be8', '#1a78bd'], social: ['#ffd617', '#dcb400'], coral: ['#f27874', '#cf544f'], general: ['#8eb1cc', '#6b8fab'] };
  // The colour of each side, as on the take-home card: the dish and the name of a side share it.
  var SIDE_COLOURS = { loadText: '#b0453c', loadPan: '#b0453c', resourceText: '#0f7a5c', resourcePan: '#0f7a5c' };
  // The colours these parts had before. A scale that stored one of them shows today's colour.
  var OLD_COLOURS = { loadText: '#ffb3ab', loadPan: '#d97a74', resourceText: '#76f6cf', resourcePan: '#1fe4a9' };
  var NAVY = '#062940';
  var POST = /^[A-Za-z0-9_-]{5,64}$/;
  var RESERVED = ['_v', '_custom', '_weights'];
  var FONT = 'General Sans, Arial, sans-serif';
  var serial = 0;

  // Lecture Processor's words. The Academy reads its own from its catalogue (locales/academy, "balance."), below.
  var WORDS = {
    nl: {
      load: 'Belasting', resource: 'Belastbaarheid', heavier: 'Meer belasting', even: 'In balans', lighter: 'Sterke belastbaarheid',
      empty: 'Kies hieronder wat bij jou speelt', groupEmpty: 'Nog niemand heeft iets gekozen',
      bio: 'Lichaam', psycho: 'Gedachten en gevoel', social: 'Omgeving en werk', other: 'Overige', people: '{n}×',
      intro: 'Tik op wat bij jou speelt en geef aan hoeveel het meetelt.',
      tileScore: '{item}, {n} van 5', tileEmpty: '{item}, nog geen score', remove: 'Weghalen', done: 'Klaar',
      loadQuestion: 'Hoeveel speelt dit nu mee?', loadLow: 'Een beetje', loadHigh: 'Heel sterk',
      resourceQuestion: 'Hoeveel helpt dit je nu?', resourceLow: 'Een beetje', resourceHigh: 'Heel veel',
      addTile: '+ Zelf toevoegen', addTileAria: 'Zelf toevoegen bij {group}', addTitle: 'Nieuw bij {side} · {group}', addName: 'Wat wil je toevoegen?',
      addPlaceholder: 'Bijvoorbeeld: lange autoritten', addButton: 'Toevoegen',
      needName: 'Vul eerst in wat je wilt toevoegen.', needScore: 'Kies een score van 1 tot 5.',
      ownFull: 'Je hebt al 6 eigen items. Haal er een weg om iets nieuws toe te voegen.',
      tipsTitle: 'Tips bij wat voor jou veel meetelt', tipLine: '{title} · Bekijk op Instagram', tipLink: '{title}, opent Instagram',
      tipsCount: 'Tips bij wat voor jou veel meetelt ({count})',
      tipFallback: 'Meer over {item}', qrFooter: 'Scan de code of zoek @xpeditie.pijn op Instagram.', qrFallback: 'Kijk op instagram.com/p/{code}',
    },
    en: {
      load: 'Load', resource: 'Resources', heavier: 'More load', even: 'In balance', lighter: 'Strong resources',
      empty: 'Choose below what plays a part for you', groupEmpty: 'Nobody has chosen anything yet',
      bio: 'Body', psycho: 'Thoughts and feelings', social: 'Surroundings and work', other: 'Other', people: '{n}×',
      intro: 'Tap what plays a part for you and say how much it counts.',
      tileScore: '{item}, {n} of 5', tileEmpty: '{item}, no score yet', remove: 'Remove', done: 'Done',
      loadQuestion: 'How much does this play a part now?', loadLow: 'A little', loadHigh: 'Very strongly',
      resourceQuestion: 'How much does this help you now?', resourceLow: 'A little', resourceHigh: 'A lot',
      addTile: '+ Add your own', addTileAria: 'Add your own under {group}', addTitle: 'New under {side} · {group}', addName: 'What would you like to add?',
      addPlaceholder: 'For example: long drives', addButton: 'Add',
      needName: 'First fill in what you want to add.', needScore: 'Choose a score from 1 to 5.',
      ownFull: 'You already have 6 items of your own. Remove one to add something new.',
      tipsTitle: 'Tips on what counts a lot for you', tipLine: '{title} · View on Instagram', tipLink: '{title}, opens Instagram',
      tipsCount: 'Tips on what counts a lot for you ({count})',
      tipFallback: 'More about {item}', qrFooter: 'Scan the code or search for @xpeditie.pijn on Instagram.', qrFallback: 'See instagram.com/p/{code}',
    },
    de: {
      load: 'Belastung', resource: 'Belastbarkeit', heavier: 'Mehr Belastung', even: 'Im Gleichgewicht', lighter: 'Starke Belastbarkeit',
      empty: 'Wählen Sie unten, was bei Ihnen eine Rolle spielt', groupEmpty: 'Noch niemand hat etwas gewählt',
      bio: 'Körper', psycho: 'Gedanken und Gefühle', social: 'Umfeld und Arbeit', other: 'Sonstiges', people: '{n}×',
      intro: 'Tippen Sie an, was bei Ihnen eine Rolle spielt, und geben Sie an, wie stark es zählt.',
      tileScore: '{item}, {n} von 5', tileEmpty: '{item}, noch kein Wert', remove: 'Entfernen', done: 'Fertig',
      loadQuestion: 'Wie stark spielt das gerade mit?', loadLow: 'Ein wenig', loadHigh: 'Sehr stark',
      resourceQuestion: 'Wie sehr hilft Ihnen das gerade?', resourceLow: 'Ein wenig', resourceHigh: 'Sehr viel',
      addTile: '+ Selbst hinzufügen', addTileAria: 'Selbst hinzufügen bei {group}', addTitle: 'Neu bei {side} · {group}', addName: 'Was möchten Sie hinzufügen?',
      addPlaceholder: 'Zum Beispiel: lange Autofahrten', addButton: 'Hinzufügen',
      needName: 'Bitte geben Sie zuerst ein, was Sie hinzufügen möchten.', needScore: 'Bitte wählen Sie einen Wert von 1 bis 5.',
      ownFull: 'Sie haben bereits 6 eigene Punkte. Entfernen Sie einen, um etwas Neues hinzuzufügen.',
      tipsTitle: 'Tipps zu dem, was bei Ihnen stark zählt', tipLine: '{title} · Auf Instagram ansehen', tipLink: '{title}, öffnet Instagram',
      tipsCount: 'Tipps zu dem, was bei Ihnen stark zählt ({count})',
      tipFallback: 'Mehr zu {item}', qrFooter: 'Scannen Sie den Code oder suchen Sie @xpeditie.pijn auf Instagram.', qrFallback: 'Siehe instagram.com/p/{code}',
    },
  };
  var catalogue = {};
  // The Academy's catalogue holds these words in the page's language (learner pages, the live phone, the beamer)
  // and, in the editor, in every language a course can be previewed in.
  function academyWords() { return root.Xped && root.Xped.i18n && root.Xped.i18n.has ? root.Xped.i18n : null; }
  function catalogueWords(lang) {
    var i18n = academyWords();
    if (!i18n) return null;
    // A language the page has no words for shows the page's own.
    var code = i18n.has('balance.load', lang) ? lang : i18n.has('balance.load') ? i18n.language : null;
    if (!code) return null;
    if (catalogue[code]) return catalogue[code];
    var uiText = function (key) { return i18n.tIn(code, key); };
    catalogue[code] = {
      load: uiText('balance.load'), resource: uiText('balance.resource'), heavier: uiText('balance.heavier'),
      even: uiText('balance.even'), lighter: uiText('balance.lighter'), empty: uiText('balance.empty'),
      groupEmpty: uiText('balance.groupEmpty'), bio: uiText('balance.bio'), psycho: uiText('balance.psycho'),
      social: uiText('balance.social'), other: uiText('balance.other'), people: uiText('balance.people'),
      intro: uiText('balance.intro'), chooseScore: uiText('balance.chooseScore'),
      tileScore: uiText('balance.tileScore'), tileEmpty: uiText('balance.tileEmpty'),
      remove: uiText('balance.removeItem'), done: uiText('balance.done'),
      loadQuestion: uiText('balance.loadQuestion'), loadLow: uiText('balance.loadLow'), loadHigh: uiText('balance.loadHigh'),
      resourceQuestion: uiText('balance.resourceQuestion'), resourceLow: uiText('balance.resourceLow'), resourceHigh: uiText('balance.resourceHigh'),
      addTile: uiText('balance.addTile'), addTileAria: uiText('balance.addTileAria'), addTitle: uiText('balance.addTitle'), addName: uiText('balance.addName'),
      addPlaceholder: uiText('balance.addPlaceholder'), addButton: uiText('balance.addButton'),
      needName: uiText('balance.needName'), needScore: uiText('balance.needScore'), ownFull: uiText('balance.ownFull'),
      tipsTitle: uiText('balance.tipsTitle'), tipLine: uiText('balance.tipLine'), tipLink: uiText('balance.tipLink'),
      tipsCount: uiText('balance.tipsCount'),
      tipFallback: uiText('balance.tipFallback'), qrFooter: uiText('balance.qrFooter'), qrFallback: uiText('balance.qrFallback'),
      // The words that only the classic view uses.
      hint: uiText('balance.classicHint'),
      levels: [uiText('balance.classicLevel0'), uiText('balance.classicLevel1'), uiText('balance.classicLevel2'), uiText('balance.classicLevel3')],
      add: uiText('balance.classicAdd'), addLoad: uiText('balance.classicAddLoad'), addResource: uiText('balance.classicAddResource'),
      area: uiText('balance.classicArea'), removeOwn: uiText('balance.classicRemove'),
    };
    return catalogue[code];
  }
  function words(lang) {
    return catalogueWords(lang || 'nl') || WORDS[lang] || WORDS.nl;
  }

  /* The editor, participant and projector pages each show one expedition. Its optional palette is shared by
     stations, steps and the balance. Only validated IDs and hex colours go into the sheet, never authored text. */
  var palette = new Map();
  var paletteSheet = null;
  var paletteKey = '';
  function setCategories(entries) {
    if (!academyWords()) return;
    var key = JSON.stringify(entries || []);
    if (key === paletteKey) return;
    paletteKey = key;
    palette.clear();
    (Array.isArray(entries) ? entries : []).forEach(function (item) {
      if (!item || typeof item.id !== 'string' || (TONES.indexOf(item.id) < 0 && !/^cat_[a-z0-9]{1,32}$/.test(item.id))) return;
      if (typeof item.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(item.color) || typeof item.name !== 'string' || !item.name.trim()) return;
      palette.set(item.id, item);
    });
    if (!palette.size && !paletteSheet) return;
    if (typeof root.CSSStyleSheet !== 'function' || !document.adoptedStyleSheets) return;
    if (!paletteSheet) {
      paletteSheet = new root.CSSStyleSheet();
      document.adoptedStyleSheets = document.adoptedStyleSheets.concat(paletteSheet);
    }
    paletteSheet.replaceSync(Array.from(palette.values()).map(function (item) {
      var id = item.id, hex = item.color;
      return '.xped-domain-dot.domain-' + id + '{background:' + hex + '}'
        + '.xped-card.domain-accent-' + id + '{border-top:3px solid ' + hex + '}'
        + ':is(.xp-station-pill,.xp-slide)[data-domain="' + id + '"]{--xp-station-color:' + hex + '}'
        + ':is(.xb-dot,.xb-group,.xb-tile,.xb-sheet,.xb-chip):is([data-group="' + id + '"],[data-tone="' + id
        + '"]){--xb-group:' + hex + ';--xb-badge-ink:' + inkOn(hex) + '}';
    }).join('\n'));
  }
  function allGroups() {
    return GROUPS.slice(0, 3).concat(Array.from(palette.keys()).filter(function (id) { return id.startsWith('cat_'); }), 'other');
  }
  // Only offer extra groups used on this balance. A participant can still see their own items after an edit.
  function groupsFor(data, personal) {
    var used = (data.factors || []).concat(personal || []);
    return allGroups().filter(function (group) {
      return GROUPS.includes(group) || used.some(function (factor) { return factor && factor.domain === group; });
    });
  }
  function groupName(group, text) {
    return palette.has(group) ? palette.get(group).name : text[group];
  }
  // Lecture Processor's words that only the classic view uses, on top of the words above.
  var CLASSIC = {
    nl: {
      hint: 'Tik om te kiezen. Tik nog eens om het meer te laten meetellen.', levels: ['niet gekozen', 'een beetje', 'gemiddeld', 'veel'],
      add: 'Iets van jezelf toevoegen', addLoad: 'Wat wil je toevoegen bij {side}?', addResource: 'Wat wil je toevoegen bij {side}?', area: 'Bij welke categorie past het?', removeOwn: 'Weghalen: {name}',
    },
    en: {
      hint: 'Tap to choose. Tap again to make it count more.', levels: ['not chosen', 'a little', 'medium', 'a lot'],
      add: 'Add something of your own', addLoad: 'What do you want to add under {side}?', addResource: 'What do you want to add under {side}?', area: 'Which category does it fit?', removeOwn: 'Remove: {name}',
    },
    de: {
      hint: 'Tippen Sie zum Auswählen. Tippen Sie noch einmal, damit es mehr zählt.', levels: ['nicht gewählt', 'ein wenig', 'mittel', 'viel'],
      add: 'Etwas Eigenes hinzufügen', addLoad: 'Was möchten Sie bei {side} hinzufügen?', addResource: 'Was möchten Sie bei {side} hinzufügen?', area: 'Zu welcher Kategorie passt es?', removeOwn: 'Entfernen: {name}',
    },
  };
  function classicWords(lang) {
    return catalogueWords(lang || 'nl') || Object.assign({}, WORDS[lang] || WORDS.nl, CLASSIC[lang] || CLASSIC.nl);
  }
  /* The texts an Academy author can word for one balance: the field of the block, and the word it takes the place of.
     A block holds a field only once an author has written it; empty is the built-in text. As in model.py. */
  var TEXTS = {
    textChooseScore: 'chooseScore', textHint: 'hint', textEmpty: 'empty', textHeavier: 'heavier', textEven: 'even', textLighter: 'lighter',
    textLoadQuestion: 'loadQuestion', textLoadLow: 'loadLow', textLoadHigh: 'loadHigh',
    textResourceQuestion: 'resourceQuestion', textResourceLow: 'resourceLow', textResourceHigh: 'resourceHigh',
    textAddTile: 'addTile', textAdd: 'add', textAddName: 'addName', textAddPlaceholder: 'addPlaceholder', textArea: 'area', textAddButton: 'addButton',
    textNeedName: 'needName', textNeedScore: 'needScore', textOwnFull: 'ownFull',
    textDone: 'done', textRemove: 'remove', textOther: 'other', textTipsTitle: 'tipsTitle',
  };
  /* The words of one balance: the author's own, else the built-in ones in the shown language. */
  function wordsOf(data, lang, loc) {
    var text = Object.assign({}, styleOf(data) === 'classic' ? classicWords(lang) : words(lang));
    Object.keys(TEXTS).forEach(function (field) {
      var own = data && data[field] && String(loc(data[field]) || '').trim();
      if (!own) return;
      text[TEXTS[field]] = own;
      // The classic view asks for the name per side.
      if (field === 'textAddName') text.addLoad = text.addResource = own;
    });
    return text;
  }
  // Puts values in a text such as '{item}, {n} van 5'; a name with braces of its own stays as it is.
  function fill(text, values) {
    return String(text).replace(/\{(\w+)\}/g, function (all, key) { return Object.prototype.hasOwnProperty.call(values, key) ? String(values[key]) : all; });
  }

  /* ---- Scores: the same rules as the server (balance.py) ---- */

  function has(object, key) { return Object.prototype.hasOwnProperty.call(object, key); }
  function isObject(value) { return !!value && typeof value === 'object' && !Array.isArray(value); }
  // A whole number, also 3.0. Text, true and false are no number.
  function whole(value) { return typeof value === 'number' && Number.isInteger(value) ? value : null; }
  /* Coral, general and unknown colours of older items are Overige. */
  function groupOf(domain) {
    return domain === 'bio' || domain === 'psycho' || domain === 'social' || (palette.has(domain) && domain.startsWith('cat_')) ? domain : 'other';
  }
  /* The side of an item. Only `resource` is Belastbaarheid; an old category bio, psycho or social is Belasting. */
  function sideOf(category) { return category === 'resource' ? 'resource' : 'load'; }
  /* The colour of the group Overige, as the author chose it. */
  function toneOf(color) { return TONES.indexOf(color) >= 0 || palette.has(color) ? color : 'coral'; }
  function isV2(answer) { return isObject(answer) && whole(answer._v) === 2; }
  function scoreOf(value, v2) {
    var number = whole(value);
    if (number === null) return null;
    if (v2) return number >= 1 && number <= MAX_SCORE ? number : null;
    return number >= 1 && number <= 3 ? 2 * number - 1 : null;
  }

  /* The classic view counts in levels: 1 a little, 2 medium, 3 a lot, and 0 for not chosen. It keeps a level as the
     score 2 × level − 1 (1, 3 or 5) and shows a score as the nearest level: 1 → 1, 2 and 3 → 2, 4 and 5 → 3. */
  function levelOf(score) {
    var number = whole(score);
    return number === null || number < 1 ? 0 : Math.min(3, Math.round((number + 1) / 2));
  }
  function levelScore(level) { return level >= 1 && level <= 3 ? 2 * level - 1 : 0; }
  /* The view the author chose for a balance: scores from 1 to 5, unless it is the classic one. */
  function styleOf(data) { return data && data.scaleStyle === 'classic' ? 'classic' : 'scores'; }

  /* {factors: {id: score}, own: [{id, label, category, domain, score}]} of one answer, of either version. */
  function scoresOf(answer) {
    var found = { factors: {}, own: [] };
    if (!isObject(answer)) return found;
    var v2 = isV2(answer);
    Object.keys(answer).forEach(function (key) {
      if (RESERVED.indexOf(key) >= 0) return;
      var score = scoreOf(answer[key], v2);
      if (score !== null) found.factors[key] = score;
    });
    (Array.isArray(answer._custom) ? answer._custom : []).forEach(function (entry) {
      if (!isObject(entry)) return;
      var score = scoreOf(v2 ? entry.score : entry.value, v2);
      if (score === null) return;
      found.own.push({
        id: typeof entry.id === 'string' ? entry.id : '', label: typeof entry.label === 'string' ? entry.label : '',
        category: sideOf(entry.category), domain: groupOf(entry.domain), score: score,
      });
    });
    return found;
  }

  /* {load, resource}: the scores of the block's own factors and of the person's own items, added up per side. */
  function pointsOf(data, answer) {
    var found = scoresOf(answer);
    var totals = { load: 0, resource: 0 };
    ((data && data.factors) || []).forEach(function (factor) {
      if (factor && typeof factor.id === 'string' && has(found.factors, factor.id)) totals[sideOf(factor.category)] += found.factors[factor.id];
    });
    found.own.forEach(function (own) { totals[own.category] += own.score; });
    return totals;
  }

  /* What someone chose, per side, the highest score first. A hidden factor only counts when it already has a score. */
  function sidesOf(data, answer, loc) {
    var found = scoresOf(answer);
    var sides = { load: [], resource: [] };
    ((data && data.factors) || []).forEach(function (factor) {
      if (!factor || !has(found.factors, factor.id)) return;
      var score = found.factors[factor.id];
      sides[sideOf(factor.category)].push({ key: 'f:' + factor.id, id: factor.id, label: loc(factor.label) || '', group: groupOf(factor.domain), score: score, points: score });
    });
    found.own.forEach(function (own, index) {
      sides[own.category].push({ key: 'c:' + (own.id || index) + ':' + own.label, label: own.label, group: own.domain, score: own.score, points: own.score, own: true });
    });
    return finish(sides);
  }

  /* What a group put on the scale. A ball's size follows the points all people gave an item, the largest 5;
     the averages per person decide how the scale hangs. The names show how many people gave a score. */
  function groupSides(data, total, loc) {
    var chosen = (total && total.factors) || {};
    var sum = function (entry) { return Number(entry.total) || Number(entry.people) || 0; };
    var largest = Math.max.apply(null, Object.keys(chosen).map(function (id) { return sum(chosen[id] || {}); }).concat([1]));
    var sides = { load: [], resource: [] };
    ((data && data.factors) || []).forEach(function (factor) {
      var entry = factor && has(chosen, factor.id) ? chosen[factor.id] : null;
      if (!entry || !entry.people) return;
      sides[sideOf(factor.category)].push({
        key: 'f:' + factor.id, id: factor.id, label: loc(factor.label) || '', group: groupOf(factor.domain), people: entry.people,
        score: Math.max(1, Math.min(MAX_SCORE, Math.round(MAX_SCORE * sum(entry) / largest))), points: sum(entry),
      });
    });
    finish(sides);
    sides.loadPoints = Number(total && total.avgLoad) || 0;
    sides.resourcePoints = Number(total && total.avgResource) || 0;
    return sides;
  }

  function finish(sides) {
    SIDES.forEach(function (side) {
      sides[side].sort(function (a, b) { return b.points - a.points; });
      sides[side + 'Points'] = sides[side].reduce(function (sum, item) { return sum + item.points; }, 0);
    });
    return sides;
  }

  /* An item kept on a phone before scores existed has a level and a colour instead of a score and a group. */
  function scoreFor(item) {
    if (whole(item.score) !== null) return Math.max(1, Math.min(MAX_SCORE, item.score));
    return whole(item.level) !== null ? Math.max(1, Math.min(MAX_SCORE, 2 * item.level - 1)) : 1;
  }
  function groupFor(item) { return GROUPS.includes(item.group) || palette.has(item.group) ? groupOf(item.group) : groupOf(item.domain); }

  /* One name in a list of what someone chose: with its score ('Werkdruk, 4 van 5'), or in the classic view with its
     level as people chose it there ('Werkdruk (veel)'). */
  function listLine(item, lang, style) {
    var score = scoreFor(item);
    if (style === 'classic') return item.label + ' (' + classicWords(lang).levels[levelOf(score)] + ')';
    return fill(words(lang).tileScore, { item: item.label, n: score });
  }

  /* For a list of names: group by group, and within a group from the largest ball to the smallest. */
  function byColour(items) {
    var order = allGroups();
    return items.slice().sort(function (a, b) {
      return order.indexOf(groupFor(a)) - order.indexOf(groupFor(b)) || scoreFor(b) - scoreFor(a) || b.points - a.points;
    });
  }

  /* Degrees; below zero the heavy side hangs lower. The first scores move the beam only a little. */
  function tilt(sides) {
    var total = sides.loadPoints + sides.resourcePoints;
    if (!total) return 0;
    return (sides.resourcePoints - sides.loadPoints) / Math.max(total, 10) * MAX_TILT;
  }

  function sentence(sides, lang, group, own) {
    var text = own || words(lang);
    var total = sides.loadPoints + sides.resourcePoints;
    var difference = sides.resourcePoints - sides.loadPoints;
    if (!total) return group ? text.groupEmpty : text.empty;
    return text[Math.abs(difference) <= total * 0.05 ? 'even' : difference < 0 ? 'heavier' : 'lighter'];
  }

  /* Posts on Instagram for what counts a lot: visible factors with a score of 4 or 5 that have a post, the highest
     score first and every post once. The title travels with the factor. */
  function tips(block, answer, loc, lang) {
    var data = (block && block.data) || {};
    var found = scoresOf(answer).factors;
    var text = words(lang);
    var heading = data.textTipsTitle && String(loc(data.textTipsTitle) || '').trim();
    var seen = {};
    return (data.factors || []).map(function (factor, index) {
      return { factor: factor, index: index, score: factor && has(found, factor.id) ? found[factor.id] : 0 };
    }).filter(function (entry) {
      return entry.factor && !entry.factor.hidden && entry.score >= 4 && typeof entry.factor.post === 'string' && POST.test(entry.factor.post);
    }).sort(function (a, b) { return b.score - a.score || a.index - b.index; }).filter(function (entry) {
      if (seen[entry.factor.post]) return false;
      seen[entry.factor.post] = true;
      return true;
    }).map(function (entry) {
      var label = loc(entry.factor.label) || '';
      var title = String((entry.factor.postTitle && loc(entry.factor.postTitle)) || '').trim().slice(0, 80);
      var tip = { post: entry.factor.post, url: 'https://www.instagram.com/p/' + entry.factor.post + '/', title: title || fill(text.tipFallback, { item: label }), label: label, score: entry.score };
      // The author's own heading above the tips travels with them to the end card.
      if (heading) tip.heading = heading;
      return tip;
    });
  }

  /* The colours of the names and dishes of a scale: what the author chose, or the colour of the side. */
  function sideColours(chosen) {
    var out = {};
    Object.keys(SIDE_COLOURS).forEach(function (part) {
      var value = String((chosen && chosen[part]) || '').toLowerCase();
      out[part] = /^#[0-9a-f]{6}$/.test(value) && value !== OLD_COLOURS[part] ? value : SIDE_COLOURS[part];
    });
    return out;
  }
  /* What the editor stores for a colour an author picks: nothing for the colour of the side, and a colour one step
     away for a former default, which would otherwise be read as today's colour. */
  function storedColour(part, picked) {
    var value = String(picked || '').toLowerCase();
    if (!/^#[0-9a-f]{6}$/.test(value) || value === SIDE_COLOURS[part]) return null;
    if (value !== OLD_COLOURS[part]) return value;
    var blue = parseInt(value.slice(5), 16);
    return value.slice(0, 5) + ('0' + (blue < 255 ? blue + 1 : blue - 1).toString(16)).slice(-2);
  }
  function luminance(hex) {
    var channels = [1, 3, 5].map(function (at) {
      var c = parseInt(hex.slice(at, at + 2), 16) / 255;
      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
  }
  function contrast(a, b) {
    var one = luminance(a), two = luminance(b);
    return (Math.max(one, two) + 0.05) / (Math.min(one, two) + 0.05);
  }
  /* The letters on a tag of this colour: white, or dark blue when that reads better. */
  function inkOn(fill) { return contrast('#ffffff', fill) >= contrast(NAVY, fill) ? '#ffffff' : NAVY; }

  /* Overige in the colour of another group gets a white ring inside its dots and balls, so colour is not the only cue. */
  function ringed(group, otherColor) { return groupOf(group) === 'other' && groupOf(toneOf(otherColor)) !== 'other'; }

  /* The colour of a ball or a dot of this group, for a canvas. */
  function colour(group, otherColor) {
    var name = groupOf(group) === 'other' ? toneOf(otherColor) : groupOf(group);
    return palette.has(name) ? palette.get(name).color : BALL[name][0];
  }
  /* The attributes that give a dot its group colour in CSS. */
  function mark(node, group, otherColor) {
    node.dataset.group = groupOf(group);
    if (node.dataset.group === 'other') node.dataset.tone = toneOf(otherColor);
    else delete node.dataset.tone;
    return node;
  }

  function shape(name, attributes, children) {
    var node = document.createElementNS(NS, name);
    Object.keys(attributes || {}).forEach(function (key) { node.setAttribute(key, String(attributes[key])); });
    (children || []).forEach(function (child) { node.appendChild(child); });
    return node;
  }

  function round(value) { return Math.round(value * 10) / 10; }

  function move(node, attribute, from, to, extra) {
    node.appendChild(shape('animate' + (attribute === 'transform' ? 'Transform' : ''), Object.assign({
      attributeName: attribute, from: from, to: to, dur: '0.5s', calcMode: 'spline', keyTimes: '0;1', keySplines: '0.22 1 0.36 1', fill: 'freeze',
    }, extra)));
  }

  function label(x, y, value, size, extra) {
    var node = shape('text', Object.assign({ x: round(x), y: round(y), 'font-size': round(size), fill: '#ffffff', 'font-family': FONT, 'font-weight': 500 }, extra));
    node.textContent = value;
    return node;
  }

  /* The width of a side label at size 1, measured in the page's font where a canvas can, else estimated. */
  var measure = null;
  function tagWidth(value) {
    if (measure === null) {
      try { measure = typeof document !== 'undefined' ? document.createElement('canvas').getContext('2d') : false; } catch (_) { measure = false; }
    }
    if (!measure) return value.length * 0.6;
    measure.font = (academyWords() ? '500' : '700') + ' 100px "General Sans", Arial, sans-serif';
    return measure.measureText(value).width / 100;
  }
  /* The name of a side as a filled tag in the colour of that side, so it reads on the dark blue of the scale.
     x is its left edge, or its right edge with end; top is its upper edge. */
  function tag(side, value, x, top, size, fill, end) {
    var text = tagWidth(value) * size;
    var pad = size * 0.5;
    var width = text + 2 * pad, height = size * 1.5;
    var left = end ? x - width : x;
    // textLength keeps the word inside its tag when the font is not there yet and a fallback is wider.
    return shape('g', { class: 'xped-balance-tag', 'data-side': side }, [
      shape('rect', { x: round(left), y: round(top), width: round(width), height: round(height), rx: round(size * 0.3), fill: fill }),
      label(left + width / 2, top + size * 1.1, value, size, { fill: inkOn(fill), 'text-anchor': 'middle',
        'font-weight': academyWords() ? 500 : 700, textLength: round(text), lengthAdjust: 'spacingAndGlyphs' }),
    ]);
  }

  // From 64% for a score of one to the full radius for five.
  function ballSize(item) { return 0.55 + 0.09 * scoreFor(item); }

  /* Let the balls come to rest, like real ones: the first lie on the dish, the next ones each settle in the
     lowest hollow between two others. Nothing floats, and all balls fit because they shrink when needed. */
  function settle(items, half, drop, largest) {
    var wall = half - 12;
    for (var size = largest; size >= 6; size -= 0.5) {
      var rest = items.map(function (item) { return { item: item, r: size * ballSize(item) }; });
      var lying = [], end = 0;
      while (rest.length) {
        var next = lying.length ? end + 2 * Math.sqrt(lying[lying.length - 1].r * rest[0].r) : rest[0].r;
        if (next + rest[0].r > wall * 2) break;
        lying.push(Object.assign(rest.shift(), { x: next }));
        end = next;
      }
      var left = lying.reduce(function (edge, ball) { return Math.min(edge, ball.x - ball.r); }, Infinity);
      var right = lying.reduce(function (edge, ball) { return Math.max(edge, ball.x + ball.r); }, -Infinity);
      lying.forEach(function (ball) { ball.x -= (left + right) / 2; ball.y = drop - ball.r; });
      while (rest.length) {
        var spot = hollow(lying, rest[0].r, wall);
        if (!spot || spot.y - rest[0].r < drop * 0.2) break;
        lying.push(Object.assign(rest.shift(), spot));
      }
      if (!rest.length || size === 6) break;
    }
    return { positions: lying, scale: size / largest };
  }

  /* The lowest place where a ball rests on two others, with its weight between them. */
  function hollow(lying, r, wall) {
    var best = null;
    lying.forEach(function (a) {
      lying.forEach(function (b) {
        if (a === b || a.x >= b.x) return;
        var gap = Math.hypot(b.x - a.x, b.y - a.y), toA = a.r + r, toB = b.r + r;
        if (gap >= toA + toB) return;
        var along = (toA * toA - toB * toB + gap * gap) / (2 * gap);
        var height = Math.sqrt(Math.max(0, toA * toA - along * along));
        var ux = (b.x - a.x) / gap, uy = (b.y - a.y) / gap;
        var x = a.x + ux * along + uy * height, y = a.y + uy * along - ux * height;
        if (x <= a.x || x >= b.x || Math.abs(x) + r > wall) return;
        if (lying.some(function (other) { return Math.hypot(other.x - x, other.y - y) < other.r + r - 0.05; })) return;
        if (!best || y > best.y + 0.5 || (y > best.y - 0.5 && Math.abs(x) < Math.abs(best.x))) best = { x: x, y: y };
      });
    });
    return best;
  }

  function balls(items, box, paint, options, side) {
    var group = shape('g', {});
    var earlier = (options.earlier && options.earlier[side]) || null;
    var now = {};
    var stack = settle(items, box.half, box.drop, box.ball);
    group.ballScale = stack.scale;
    stack.positions.forEach(function (ball) {
      var was = earlier && earlier[ball.item.key];
      var from = was || { x: ball.x, y: Math.min(ball.y - 40, box.drop * 0.2), r: ball.r };
      now[ball.item.key] = { x: ball.x, y: ball.y, r: ball.r };
      var node = shape('g', { class: 'xped-balance-ball', transform: 'translate(' + round(ball.x) + ' ' + round(ball.y) + ') scale(' + round(ball.r) / 10 + ')' });
      node.append(shape('circle', { r: 10, fill: paint(groupFor(ball.item)) }));
      if (paint.ring(groupFor(ball.item))) node.append(shape('circle', { r: 5.6, fill: 'none', stroke: '#ffffff', 'stroke-width': 1.8 }));
      node.append(shape('ellipse', { cx: -3, cy: -4.2, rx: 2.8, ry: 1.6, fill: '#ffffff', opacity: 0.5, transform: 'rotate(-28 -3 -4.2)' }));
      var holder = shape('g', {}, [node]);
      var dx = from.x - ball.x, dy = from.y - ball.y;
      // A new ball drops on the others; balls that make room roll to their new place.
      if (earlier && !options.still && Math.abs(dx) + Math.abs(dy) > 0.5) {
        holder.appendChild(shape('animateTransform', { attributeName: 'transform', type: 'translate', dur: was ? '0.4s' : '0.55s', fill: 'freeze', calcMode: 'spline',
          values: was ? round(dx) + ' ' + round(dy) + ';0 0' : '0 ' + round(dy) + ';0 0;0 -7;0 0', keyTimes: was ? '0;1' : '0;0.55;0.78;1',
          keySplines: was ? '0.3 0 0.3 1' : '0.5 0 0.9 0.6;0.2 0.6 0.4 1;0.6 0 0.8 0.6' }));
      }
      group.append(holder);
    });
    group.places = now;
    return group;
  }

  /* All names of one side. Rows get closer together when there are many, and a long name takes two lines.
     Academy centres each title over its column. The original layout uses the two outer edges. */
  function list(items, title, color, box, paint, text) {
    var right = box.side === 'right';
    var from = right ? box.x + box.width : box.x;
    var to = right ? -1 : 1;
    var anchor = function (end) { return end === right ? {} : { 'text-anchor': 'end' }; };
    // The title is a tag in the corner; a long title gets smaller so its tag stays within the column.
    var titleSize = Math.min(box.font * 1.05, box.width / (tagWidth(title) + 1));
    var tagTop = box.y + box.font * 0.3;
    var centered = !!academyWords();
    var tagEdge = centered ? box.x + (box.width - (tagWidth(title) + 1) * titleSize) / 2 : from;
    var group = shape('g', {}, [tag(right || box.resource ? 'resource' : 'load', title, tagEdge, tagTop, titleSize, color, right && !centered)]);
    var indent = box.font * 1.4;
    // In a group the number of people stands in a column of its own.
    var width = box.width - indent - (items.some(function (item) { return item.people; }) ? box.font * 2.2 : 0);
    var room = Math.floor(width / (box.font * 0.49));
    var entries = byColour(items).map(function (item) {
      var name = item.label;
      // A long name becomes two lines of about the same length, the first one the longer, so both keep their size.
      var cut = -1;
      if (name.length > room * 1.12) {
        cut = name.indexOf(' ', Math.ceil((name.length - 1) / 2));
        if (cut < 0) cut = name.lastIndexOf(' ');
      }
      return { item: item, lines: cut > 0 ? [name.slice(0, cut), name.slice(cut + 1)] : [name] };
    });
    var top = tagTop + titleSize * 1.5 + box.font * 0.4;
    var units = entries.reduce(function (sum, entry) { return sum + (entry.lines.length > 1 ? 1.7 : 1); }, 0);
    var row = Math.min(box.font * 1.6, (box.height - (top - box.y)) / Math.max(1, units));
    var size = Math.min(box.font, row * 0.7);
    entries.forEach(function (entry) {
      var height = row * (entry.lines.length > 1 ? 1.7 : 1);
      var dot = { cx: round(from + to * size * 0.5), cy: round(top + height / 2), r: round(size * (0.2 + scoreFor(entry.item) * 0.048)) };
      group.append(shape('circle', Object.assign({ fill: paint(groupFor(entry.item)) }, dot)));
      if (paint.ring(groupFor(entry.item))) group.append(shape('circle', { cx: dot.cx, cy: dot.cy, r: round(dot.r * 0.55), fill: 'none', stroke: '#ffffff', 'stroke-width': round(Math.max(1.5, dot.r * 0.22)) }));
      // Both lines of a name have one size.
      var fitted = Math.min(size, width / (Math.max.apply(null, entry.lines.map(function (line) { return line.length; })) * 0.49));
      entry.lines.forEach(function (line, index) {
        group.append(label(from + to * indent, top + height / 2 + fitted * 0.35 + (index - (entry.lines.length - 1) / 2) * size * 1.1, line, fitted, anchor(false)));
      });
      if (entry.item.people) group.append(label(from + to * box.width, top + height / 2 + size * 0.35, text.people.replace('{n}', entry.item.people), size, Object.assign({ 'font-weight': 700, 'fill-opacity': 0.85 }, anchor(true))));
      top += height;
    });
    return group;
  }

  /* One drawing for the slide, the phone, the take-home card and print. The names stand next to the
     scale on a slide and below it on a card; a phone shows them as the buttons people tap. */
  var STAGE_HEIGHT = 422;
  function layout(variant, sides, width) {
    if (variant === 'phone') return { width: 720, height: 300, center: 360, beam: 46, arm: 190, half: 128, drop: 172, foot: 284, ball: 24, base: 0.82, lists: null };
    if (variant === 'scale') return { width: 1000, height: 460, center: 500, beam: 62, arm: 232, half: 180, drop: 258, foot: 436, ball: 38, base: 1.1, lists: null };
    if (variant !== 'card' && variant !== 'pdf') {
      // A wider slide gives the names more room; the scale itself stays in the middle.
      var across = Math.max(1168, width || 0);
      var names = 284 + (across - 1168) / 2;
      return { width: across, height: STAGE_HEIGHT, center: across / 2, beam: 50, arm: 138, half: 120, drop: 212, foot: 405, ball: 27, base: 1,
        lists: [{ x: 28, y: 14, width: names, height: 397, font: 22 }, { x: across - 28 - names, y: 14, width: names, height: 397, font: 22, side: 'right' }] };
    }
    var rows = Math.max(1, sides.load.length, sides.resource.length);
    var below = 56 + Math.min(rows, 14) * 46;
    return { width: 1000, height: 486 + below, center: 500, beam: 66, arm: 230, half: 170, drop: 272, foot: 446, ball: 38, base: 1.15,
      lists: [{ x: 44, y: 478, width: 436, height: below - 12, font: 29 }, { x: 524, y: 478, width: 436, height: below - 12, font: 29, resource: true }] };
  }

  function figure(sides, options) {
    options = options || {};
    var text = options.words || words(options.lang);
    var box = layout(options.variant, sides, options.width);
    var id = 'xbf' + (serial += 1) + '-';
    var now = tilt(sides);
    var before = typeof options.from === 'number' ? options.from : now;
    var calm = !!(root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches);
    var still = calm || Math.abs(before - now) < 0.1;
    var titles = { load: options.loadLabel || text.load, resource: options.resourceLabel || text.resource };
    // Colours the author chose for this scale, else the colours of the sides; every other part keeps the xPED colour.
    var tint = sideColours(options.colors);
    var center = box.center, k = box.base, foot = box.foot, y = box.beam, arm = box.arm;
    var svg = shape('svg', { xmlns: NS, viewBox: '0 0 ' + box.width + ' ' + box.height, class: 'xped-balance-figure', preserveAspectRatio: 'xMidYMax meet', role: 'img', 'data-tilt': round(now), 'data-side': now < -0.5 ? 'load' : now > 0.5 ? 'resource' : 'even' });
    svg.setAttribute('aria-label', [sentence(sides, options.lang, options.group, text)].concat(['load', 'resource'].filter(function (side) { return sides[side].length; }).map(function (side) {
      return titles[side] + ': ' + sides[side].map(function (item) { return item.label; }).join(', ') + '.';
    })).join(' '));

    svg.places = {};
    // Older saved cards have no item IDs. The shrink factor belongs to the whole dish.
    var scales = {};
    svg.ballSize = function (side, item) { return scales[side] * ballSize(item); };
    // Overige has the colour the author chose for it.
    var paint = function (group) { return 'url(#' + id + groupOf(group) + ')'; };
    paint.ring = function (group) { return ringed(group, options.otherColor); };
    var defs = shape('defs', {}, [
      shape('linearGradient', { id: id + 'ground', x1: 0, y1: 0, x2: 0, y2: 1 }, [shape('stop', { offset: 0, 'stop-color': '#062940' }), shape('stop', { offset: 1, 'stop-color': '#0b3a59' })]),
      shape('linearGradient', { id: id + 'beam', x1: 0, y1: 0, x2: 0, y2: 1 }, [shape('stop', { offset: 0, 'stop-color': '#ffffff' }), shape('stop', { offset: 1, 'stop-color': '#cfdde6' })]),
      shape('linearGradient', { id: id + 'post', x1: 0, y1: 0, x2: 1, y2: 0 }, [shape('stop', { offset: 0, 'stop-color': '#7d93a3' }), shape('stop', { offset: 0.45, 'stop-color': '#b4c3cd' }), shape('stop', { offset: 1, 'stop-color': '#5d7687' })]),
    ]);
    allGroups().forEach(function (group) {
      var tone = group === 'other' ? toneOf(options.otherColor) : group;
      var fill = colour(group, options.otherColor);
      var shade = palette.has(tone) ? NAVY : BALL[tone][1];
      defs.append(shape('radialGradient', { id: id + group, cx: '36%', cy: '30%', r: '75%' }, [
        shape('stop', { offset: 0, 'stop-color': fill }), shape('stop', { offset: palette.has(tone) ? 0.82 : 0.62, 'stop-color': fill }), shape('stop', { offset: 1, 'stop-color': shade })]));
    });
    svg.append(defs, shape('rect', { width: box.width, height: box.height, rx: options.variant === 'scale' ? 0 : 18, fill: options.variant === 'scale' ? '#082f4a' : 'url(#' + id + 'ground)' }),
      // Foot and column
      shape('ellipse', { cx: center, cy: foot + 3, rx: round(150 * k), ry: round(9 * k), fill: '#000000', opacity: 0.22 }),
      shape('path', { d: 'M' + (center - 7 * k) + ' ' + y + ' H' + (center + 7 * k) + ' L' + (center + 10 * k) + ' ' + (foot - 30 * k) + ' H' + (center - 10 * k) + ' Z', fill: 'url(#' + id + 'post)' }),
      shape('rect', { x: center - 26 * k, y: foot - 40 * k, width: 52 * k, height: 11 * k, rx: 5.5 * k, fill: '#8da1ae' }),
      shape('path', { d: 'M' + (center - 40 * k) + ' ' + (foot - 29 * k) + ' H' + (center + 40 * k) + ' L' + (center + 92 * k) + ' ' + (foot - 4 * k) + ' Q' + (center + 94 * k) + ' ' + foot + ' ' + (center + 88 * k) + ' ' + foot + ' H' + (center - 88 * k) + ' Q' + (center - 94 * k) + ' ' + foot + ' ' + (center - 92 * k) + ' ' + (foot - 4 * k) + ' Z', fill: '#48606f' }),
      shape('path', { d: 'M' + (center - 40 * k) + ' ' + (foot - 29 * k) + ' H' + (center + 40 * k) + ' L' + (center + 50 * k) + ' ' + (foot - 24 * k) + ' H' + (center - 50 * k) + ' Z', fill: '#6d8494' }));

    var pivot = ' ' + center + ' ' + y;
    var beam = shape('g', { class: 'xped-balance-beam', transform: 'rotate(' + round(now) + pivot + ')' });
    if (!still) move(beam, 'transform', round(before) + pivot, round(now) + pivot, { type: 'rotate' });
    beam.append(shape('path', { d: 'M' + (center - arm) + ' ' + (y - 5) + ' Q' + (center - arm - 9) + ' ' + y + ' ' + (center - arm) + ' ' + (y + 5) + ' L' + (center - 30) + ' ' + (y + 9) + ' H' + (center + 30) + ' L' + (center + arm) + ' ' + (y + 5) + ' Q' + (center + arm + 9) + ' ' + y + ' ' + (center + arm) + ' ' + (y - 5) + ' L' + (center + 30) + ' ' + (y - 9) + ' H' + (center - 30) + ' Z', fill: 'url(#' + id + 'beam)' }));
    [-0.75, -0.5, -0.25, 0.25, 0.5, 0.75].forEach(function (part) { beam.append(shape('path', { d: 'M' + round(center + arm * part) + ' ' + (y - 3) + ' V' + (y + 3), stroke: '#9fb4c1', 'stroke-width': 2, 'stroke-linecap': 'round' })); });
    beam.append(shape('circle', { cx: center - arm, cy: y, r: 5, fill: '#062940' }), shape('circle', { cx: center + arm, cy: y, r: 5, fill: '#062940' }));

    function dish(side, direction, color) {
      // The dishes hang straight down, whatever the beam does.
      var place = function (angle) { return round(center + direction * arm * Math.cos(angle * Math.PI / 180)) + ' ' + round(y + direction * arm * Math.sin(angle * Math.PI / 180)); };
      var half = box.half, drop = box.drop;
      var stack = balls(sides[side], box, paint, { earlier: options.earlier, still: calm }, side);
      scales[side] = stack.ballScale;
      svg.places[side] = stack.places;
      var group = shape('g', { class: 'xped-balance-dish is-' + side, transform: 'translate(' + place(now) + ')' });
      if (!still) move(group, 'transform', place(before), place(now), { type: 'translate' });
      group.append(
        shape('path', { d: 'M' + (8 - half) + ' ' + drop + ' L0 4 L' + (half - 8) + ' ' + drop + ' M0 4 V' + drop, fill: 'none', stroke: '#ffffff', 'stroke-opacity': 0.38, 'stroke-width': 2 }),
        stack,
        shape('path', { d: 'M' + -half + ' ' + drop + ' H' + half + ' C' + (half - 6) + ' ' + (drop + 22) + ' ' + round(half * 0.55) + ' ' + (drop + 28) + ' 0 ' + (drop + 28) + ' C' + round(-half * 0.55) + ' ' + (drop + 28) + ' ' + (6 - half) + ' ' + (drop + 22) + ' ' + -half + ' ' + drop + ' Z', fill: color }),
        shape('path', { d: 'M' + (3 - half) + ' ' + (drop + 3) + ' H' + (half - 3), stroke: '#ffffff', 'stroke-opacity': 0.45, 'stroke-width': 3, 'stroke-linecap': 'round' }));
      return group;
    }
    svg.append(beam, dish('load', -1, tint.loadPan), dish('resource', 1, tint.resourcePan),
      shape('circle', { cx: center, cy: y, r: 15 * k, fill: '#062940', stroke: '#ffffff', 'stroke-width': 4 * k }), shape('circle', { cx: center, cy: y, r: 5 * k, fill: '#ffffff' }));
    // Without the names beside it, the drawing still says which side is which.
    if (options.named) {
      // In the lower corners, under the lowest place a dish reaches (about 400 at the largest tilt).
      var size = Math.min(30, (box.width / 2 - 60) / (Math.max(tagWidth(titles.load), tagWidth(titles.resource)) + 1));
      var top = box.height - 12 - size * 1.5;
      var left = academyWords() ? box.width / 4 - (tagWidth(titles.load) + 1) * size / 2 : 24;
      var right = academyWords() ? box.width * 3 / 4 + (tagWidth(titles.resource) + 1) * size / 2 : box.width - 24;
      svg.append(tag('load', titles.load, left, top, size, tint.loadText), tag('resource', titles.resource, right, top, size, tint.resourceText, true));
    }
    if (box.lists) svg.append(list(sides.load, titles.load, tint.loadText, box.lists[0], paint, text), list(sides.resource, titles.resource, tint.resourceText, box.lists[1], paint, text));
    return svg;
  }

  /* The height of each picker's sticky head, so a focused tile keeps clear of it (scroll-margin in xped-theme.css),
     and the colours of its tabs when the author chose other colours for the names of the sides.
     They go into a stylesheet of its own: the page's policy allows no style attributes. */
  var heads = {};
  var tabColours = {};
  var headSheet = null;
  function sideLabels(node, colors) {
    var tint = sideColours(colors);
    if (tint.loadText === SIDE_COLOURS.loadText && tint.resourceText === SIDE_COLOURS.resourceText) return;
    if (!node.id) node.id = 'xb-' + Math.random().toString(36).slice(2, 8);
    tabColours[node.id] = SIDES.map(function (side) {
      var colour = tint[side + 'Text'];
      return ';--xb-' + side + ':' + colour + ';--xb-' + side + '-ink:' + inkOn(colour);
    }).join('');
    if (!node.classList.contains('xb-picker')) root.requestAnimationFrame(function () { keepHead(node.id, null); });
  }
  function keepHead(id, height) {
    if (!headSheet) {
      if (typeof root.CSSStyleSheet !== 'function' || !document.adoptedStyleSheets) return;
      try {
        headSheet = new root.CSSStyleSheet();
        document.adoptedStyleSheets = document.adoptedStyleSheets.concat(headSheet);
      } catch (_) { headSheet = null; return; }
    }
    heads[id] = height;
    headSheet.replaceSync(Object.keys(heads).filter(function (key) {
      if (document.getElementById(key)) return true;
      delete heads[key];
      delete tabColours[key];
      return false;
    }).map(function (key) { return '#' + key + '{' + (heads[key] === null ? '' : '--xb-head-h:' + heads[key] + 'px') + (tabColours[key] || '') + '}'; }).join(''));
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function newId() { return 'c_' + Math.random().toString(36).slice(2, 10); }
  function calm() { return !!(root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches); }
  // A message under a field, or none; the field is marked invalid while it has one.
  function problem(node, field, message) {
    node.textContent = message;
    node.hidden = !message;
    if (message) field.setAttribute('aria-invalid', 'true');
    else field.removeAttribute('aria-invalid');
  }

  /* What a picker starts from: the scores of an answer and the person's own items. A factor the author hid takes no
     score, as on the server: an earlier score of it is not shown or sent again. */
  function startOf(options) {
    var found = scoresOf(options.value);
    var value = Object.assign({}, found.factors);
    ((options.data && options.data.factors) || []).forEach(function (factor) { if (factor && factor.hidden && !options.editable) delete value[factor.id]; });
    return { value: value, own: found.own.map(function (item) { return Object.assign({}, item, { id: item.id || newId() }); }) };
  }
  /* What a picker sends, in either view: scores for the factors of the block and for the person's own items. */
  function answerOf(data, value, own) {
    var out = { _v: 2 };
    (data.factors || []).forEach(function (factor) { if (factor && has(value, factor.id)) out[factor.id] = value[factor.id]; });
    if (own.length) out._custom = own.map(function (item) { return { id: item.id, label: item.label, category: item.category, domain: item.domain, score: item.score }; });
    return out;
  }

  /* What both views share: at the top the scale with its sentence and a tab per side, which stay in view while the
     items under them scroll, and a panel per side under them. In the editor both sides show, with their titles.
     onSelect(side) runs before a tab is shown. */
  function shell(options, text, intro, onSelect) {
    var data = options.data || {};
    var editing = !!options.editable;
    var id = 'xb-' + Math.random().toString(36).slice(2, 8);
    var labels = { load: options.loc(data.loadLabel) || text.load, resource: options.loc(data.resourceLabel) || text.resource };
    var view = { id: id, labels: labels, parts: {}, active: null, participant: !editing && !!academyWords() };

    var box = view.box = el('div', 'xb-picker' + (styleOf(data) === 'classic' ? ' is-classic' : '') + (editing ? ' is-editing' : ''));
    box.id = id;
    // A chosen tab and a side's title in the editor have the colour of the name of that side (xped-theme.css); colours
    // the author chose come with the head.
    sideLabels(box, options.colors || data.colors);
    var edge = el('div', 'xb-edge');
    var head = el('div', 'xb-head');
    var scale = el('div', 'xb-scale');
    var drawing = el('div', 'xb-drawing');
    var status = el('p', 'xb-status');
    status.setAttribute('role', 'status');
    scale.append(drawing, status);
    var tabs = el('div', 'xb-tabs');
    tabs.setAttribute('role', 'tablist');
    head.append(scale, tabs);
    var panels = el('div', 'xb-panels');
    var advice, tipKey = '', shownTip = '';
    var hint = el('p', 'xb-intro', intro);
    var choices = box;
    if (view.participant) {
      // End the sticky area at the last choice so a long reflection can use the whole screen.
      choices = el('div', 'xb-choices');
      advice = el('div', 'xb-advice xped-feedback-box');
      box.advice = advice;
      advice.setAttribute('role', 'status');
      advice.setAttribute('aria-atomic', 'true');
      advice.hidden = true;
      box.append(choices, advice);
      if (styleOf(data) === 'scores') {
        hint.textContent = text.chooseScore;
        hint.classList.add('xb-tap-hint');
      }
    }
    if (view.participant) root.XpedInline?.paint(hint, data[styleOf(data) === 'classic' ? 'textHint' : 'textChooseScore'], options.lang, options.defaultLang);
    choices.append(edge, head, hint, panels);
    view.updateAdvice = function () {
      if (!advice) return;
      // A score still moves the scale immediately. Wait to announce the advice until editing is done.
      var key = tipKey && !panels.querySelector('.xb-sheet, .xb-panel.is-active .xb-add[open]') ? tipKey : '';
      if (key === shownTip) return;
      shownTip = key;
      var message = key ? options.loc(data[key]) : '';
      advice.hidden = !message;
      advice.classList.toggle('is-gentle', key === 'overloadTip');
      advice.classList.toggle('is-correct', key === 'balancedTip');
      advice.textContent = message;
      if (message) root.XpedInline?.paint(advice, data[key], options.lang, options.defaultLang);
    };
    // The scale and the tabs stay at the top while the items scroll; a shadow shows that they stick.
    if (root.IntersectionObserver) {
      new root.IntersectionObserver(function (entries) {
        head.classList.toggle('is-stuck', !entries[0].isIntersecting && entries[0].boundingClientRect.top < 0);
      }).observe(edge);
    }
    // In the editor the head does not stick; only the colours of the side titles may need the stylesheet.
    if (root.ResizeObserver && (!editing || tabColours[id])) {
      new root.ResizeObserver(function () { keepHead(id, editing ? null : Math.ceil(head.getBoundingClientRect().height)); }).observe(head);
    }
    // A browser does not scroll to a focused item that is on the screen but under the scale; this does, for the
    // keyboard. A mouse or a finger gives the focus before its click lands: moving the page then would let the
    // click miss the item, so nothing would happen.
    panels.addEventListener('focusin', function (event) {
      if (event.target !== view.returningFocus && keyboardFocus(event.target)) clearOfHead(event.target);
    });
    function keyboardFocus(node) {
      try { return node.matches(':focus-visible'); } catch (_) { return true; }
    }
    function clearOfHead(node, closing) {
      if (editing || getComputedStyle(head).position !== 'sticky') return;
      var cover = head.getBoundingClientRect().bottom + 12;
      var top = node.getBoundingClientRect().top;
      // The pressed button is below this tile, so it is already visible.
      if (top >= cover) return !!closing;
      var height = closing && closing.getBoundingClientRect().height;
      if (!height || !root.ResizeObserver) {
        root.scrollBy(0, top - cover);
        return true;
      }
      // On a short phone the tile may be behind the scale. Reveal it at the same pace
      // as the panel shrinks so the row below never moves down and then up. Stop
      // immediately if the participant scrolls or focuses something else.
      var from = root.scrollY, expected = from;
      var to = Math.max(0, from + top - cover);
      var observer = new root.ResizeObserver(function (entries) {
        if (document.activeElement !== node || Math.abs(root.scrollY - expected) > 1) {
          observer.disconnect();
          return;
        }
        var left = Math.min(1, entries[0].contentRect.height / height);
        expected = Math.round(to + (from - to) * left);
        root.scrollTo(root.scrollX, expected);
        if (!left) observer.disconnect();
      });
      observer.observe(closing);
      return true;
    }
    view.clearOfHead = clearOfHead;

    SIDES.forEach(function (side) {
      var tab = el('button', 'xb-tab');
      tab.type = 'button';
      tab.id = id + '-tab-' + side;
      tab.dataset.side = side;
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-controls', id + '-' + side);
      var counter = el('span', 'xb-count');
      // The space lets a screen reader say 'Belasting 2'; the layout ignores it.
      var tabName = el('span', 'xb-tab-name', labels[side]);
      root.XpedInline?.paint(tabName, data[side + 'Label'], options.lang, options.defaultLang);
      tab.append(tabName, ' ', counter);
      tab.addEventListener('click', function () { view.select(side); });
      tab.addEventListener('keydown', function (event) {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        event.preventDefault();
        view.select(side === 'load' ? 'resource' : 'load');
        view.parts[view.active].tab.focus();
      });
      tabs.append(tab);
      var panel = el('section', 'xb-panel');
      panel.id = id + '-' + side;
      panel.setAttribute('role', 'tabpanel');
      panel.setAttribute('aria-labelledby', tab.id);
      var heading = el('h4', 'xb-panel-title', labels[side]);
      heading.dataset.side = side;
      panel.append(heading);
      panels.append(panel);
      view.parts[side] = { tab: tab, count: counter, panel: panel, heading: heading };
    });

    // Measure both tabs: custom names can give them unequal widths or place them on separate rows.
    function tabFrame(node) {
      var track = tabs.getBoundingClientRect(), rect = node.getBoundingClientRect();
      var style = getComputedStyle(node);
      return {
        transform: 'translate(' + (rect.left - track.left) + 'px, ' + (rect.top - track.top) + 'px)',
        width: rect.width + 'px', height: rect.height + 'px', backgroundColor: style.backgroundColor, opacity: style.opacity,
      };
    }
    view.select = function (side) {
      if (side === view.active) return;
      var moving = tabs.querySelector('.xb-highlight');
      var animate = view.active && view.participant && tabs.isConnected && tabs.animate && !calm();
      // A second tap can reverse the slide partway through.
      var from = animate && tabFrame(moving || view.parts[view.active].tab);
      if (moving) moving.remove();
      if (onSelect) onSelect(side);
      view.active = side;
      SIDES.forEach(function (other) {
        var on = other === side;
        view.parts[other].tab.setAttribute('aria-selected', String(on));
        view.parts[other].tab.tabIndex = on ? 0 : -1;
        view.parts[other].panel.classList.toggle('is-active', on);
      });
      view.updateAdvice();
      if (animate) {
        var target = view.parts[side];
        var to = tabFrame(target.tab);
        var highlight = el('span', 'xb-highlight');
        highlight.setAttribute('aria-hidden', 'true');
        tabs.prepend(highlight);
        var timing = { duration: 280, easing: 'cubic-bezier(.36, 0, .2, 1)' };
        // Soften the fill while it crosses the two labels, which both use the normal ink mid-slide.
        var slide = highlight.animate([from, { offset: .22, opacity: .32 }, { offset: .78, opacity: .32 }, to],
          Object.assign({ fill: 'both' }, timing));
        slide.onfinish = slide.oncancel = function () { highlight.remove(); };
        target.panel.animate([
          { opacity: 0, transform: side === 'resource' ? 'translateX(20px)' : 'translateX(-20px)' },
          { opacity: 1, transform: 'none' },
        ], timing);
      }
    };

    // The scale of an answer; it moves from how it hung before.
    var angle = null, places = null;
    view.draw = function (answer) {
      var sides = sidesOf(data, answer, options.loc);
      var next = tilt(sides);
      var picture = figure(sides, { variant: 'phone', lang: options.lang, words: text, loadLabel: labels.load, resourceLabel: labels.resource, otherColor: data.otherColor,
        colors: options.colors || data.colors, from: angle === null ? next : angle, earlier: places });
      places = picture.places;
      drawing.replaceChildren(picture);
      angle = next;
      status.textContent = sentence(sides, options.lang, false, text);
      if (!sides.loadPoints && !sides.resourcePoints) root.XpedInline?.paint(status, data.textEmpty, options.lang, options.defaultLang);
      if (advice) {
        var both = sides.loadPoints && sides.resourcePoints;
        tipKey = both ? (sides.loadPoints > sides.resourcePoints ? 'overloadTip' : 'balancedTip') : '';
        view.updateAdvice();
      }
      view.parts.load.count.textContent = String(sides.load.length);
      view.parts.resource.count.textContent = String(sides.resource.length);
    };
    box.headings = { load: view.parts.load.heading, resource: view.parts.resource.heading };
    box.status = status;
    box.hint = hint;
    return view;
  }

  /* Filling it in: a tab per side, the items as tiles in their groups, and under the row of a tapped tile a
     panel with a score from 1 to 5. The scale above shows what every score does.
     options: data, value, lang, loc, disabled, editable, own (people may add their own), colors, onChange,
     decorate(nameNode, factor, dotNode, tileNode) for the editor. A score never rebuilds the tiles, so the
     focus stays where it is. A balance in the classic view gets that view instead (classicPicker). */
  function picker(options) {
    if (styleOf(options.data) === 'classic') return classicPicker(options);
    var data = options.data || {};
    var loc = options.loc;
    var text = wordsOf(data, options.lang, loc);
    var editing = !!options.editable;
    var adding = !!options.own && !options.disabled && !editing;
    var tone = toneOf(data.otherColor);
    var start = startOf(options);
    var value = start.value;
    var own = start.own;
    var sheet = null;
    var count = 0;
    var view = shell(options, text, text.intro, function (side) { if (side !== view.active && sheet) close(false); });
    var id = view.id, labels = view.labels, parts = view.parts, box = view.box, clearOfHead = view.clearOfHead;

    SIDES.forEach(function (side) {
      var panel = parts[side].panel;
      var groups = {};
      groupsFor(data, own).forEach(function (group) {
        var part = mark(el('div', 'xb-group'), group, tone);
        var title = el('h5', 'xb-group-title');
        var dot = mark(el('span', 'xb-dot'), group, tone);
        dot.setAttribute('aria-hidden', 'true');
        title.append(dot, el('span', '', groupName(group, text)));
        var list = el('div', 'xb-tiles');
        part.append(title, list);
        (data.factors || []).forEach(function (factor) {
          if (!factor || sideOf(factor.category) !== side || groupOf(factor.domain) !== group || (factor.hidden && !editing)) return;
          list.append(tile({ kind: 'factor', factor: factor, side: side, group: group, name: loc(factor.label) || '' }).node);
        });
        own.forEach(function (item) {
          if (item.category === side && item.domain === group) list.append(tile({ kind: 'own', item: item, side: side, group: group, name: item.label }).node);
        });
        if (adding) list.append(tile({ kind: 'add', side: side, group: group, name: text.addTile }).node);
        // A group without items is left out, unless people can add to it.
        part.hidden = !list.children.length;
        groups[group] = list;
        panel.append(part);
      });
      parts[side].groups = groups;
    });

    /* One tile: a colour dot and the name. With a score the dot becomes a badge with the score, in the colour
       of the group, so the name keeps the whole width of the tile. In the editor the name is typed on it. */
    function tile(entry) {
      var add = entry.kind === 'add';
      var node = el(editing ? 'div' : 'button', 'xb-tile' + (add ? ' is-add' : '') + (entry.kind === 'own' ? ' is-own' : ''));
      var made = { node: node, entry: entry };
      mark(node, entry.group, tone);
      made.name = el('span', 'xb-tile-name', entry.name);
      root.XpedInline?.paint(made.name, entry.factor?.label, options.lang, options.defaultLang);
      if (add) node.append(made.name);
      else {
        made.dot = mark(el('span', 'xb-dot xb-badge'), entry.group, tone);
        made.dot.setAttribute('aria-hidden', 'true');
        node.append(made.dot, made.name);
      }
      if (editing) {
        if (entry.kind === 'factor' && options.decorate) options.decorate(made.name, entry.factor, made.dot, node);
        // The editor shows the panel learners get; its texts are changed in the item table.
        node.addEventListener('click', function () { toggle(made); });
      } else {
        node.type = 'button';
        node.disabled = !!options.disabled;
        node.setAttribute('aria-expanded', 'false');
        node.setAttribute('aria-controls', id + '-sheet');
        if (add) node.setAttribute('aria-label', fill(text.addTileAria, { group: groupName(entry.group, text) }));
        node.addEventListener('click', function () { toggle(made); });
        // Escape on a tile closes its own panel too.
        node.addEventListener('keydown', function (event) {
          if (event.key !== 'Escape' || !sheet || sheet.tile !== made) return;
          event.preventDefault();
          close(true);
        });
      }
      node.xbTile = made;
      paintTile(made);
      return made;
    }

    function scoreOfTile(made) {
      var entry = made.entry;
      if (entry.kind === 'factor') return has(value, entry.factor.id) ? value[entry.factor.id] : 0;
      return entry.kind === 'own' ? entry.item.score : 0;
    }
    function paintTile(made) {
      if (made.entry.kind === 'add') return;
      var score = scoreOfTile(made);
      if (score) made.node.dataset.score = String(score);
      else delete made.node.dataset.score;
      made.dot.textContent = score ? String(score) : '';
      if (!editing) made.node.setAttribute('aria-label', fill(score ? text.tileScore : text.tileEmpty, { item: made.entry.name, n: score }));
    }

    /* ---- The panel under a row ---- */

    function toggle(made) {
      if (sheet && sheet.tile === made) close(false);
      else open(made);
    }
    // The last tile in the row of this tile: the panel goes right after it.
    function rowEnd(node) {
      var last = node;
      Array.from(node.parentNode.children).forEach(function (other) {
        if (other.classList.contains('xb-tile') && Math.abs(other.offsetTop - node.offsetTop) < 4) last = other;
      });
      return last;
    }
    function open(made) {
      var previous = sheet;
      var after = rowEnd(made.node);
      // Another tile in the same row keeps the panel where it is and only changes what it holds.
      var keep = !!previous && previous.node.previousSibling === after;
      if (previous) expanded(previous.tile, false);
      var node = keep ? previous.node : el('div', 'xb-sheet');
      if (keep) node.replaceChildren();
      else {
        if (previous) dismiss(previous);
        node.id = id + '-sheet';
        after.after(node);
      }
      sheet = { node: node, tile: made, after: after };
      view.updateAdvice();
      fillSheet(sheet);
      pointAt(sheet);
      expanded(made, true);
      if (!keep) {
        // The panel opens from no height to its own height; without motion it is there at once.
        void node.offsetWidth;
        node.classList.add('is-open');
      }
      var target = sheet.focus;
      if (target) target.focus({ preventScroll: true });
      var shown = sheet;
      setTimeout(function () { reveal(shown); }, calm() || keep ? 0 : 240);
    }
    // A browser can consider the whole panel visible even when the sticky scale or the
    // live status covers a button. Leave room for both and keep the tile in view if it fits.
    function reveal(state) {
      var node = state.node;
      if (sheet !== state || !node.isConnected) return;
      var behavior = calm() ? 'instant' : 'smooth';
      if (!view.participant) {
        if (node.scrollIntoView) node.scrollIntoView({ block: 'nearest', behavior: behavior });
        return;
      }
      var style = getComputedStyle(node);
      var top = parseFloat(style.scrollMarginTop);
      var bottom = root.innerHeight - parseFloat(style.scrollMarginBottom);
      var panel = node.getBoundingClientRect();
      var tile = state.tile.node.getBoundingClientRect();
      var start = panel.bottom - tile.top <= bottom - top ? tile.top : panel.top;
      var distance = Math.min(start - top, Math.max(0, panel.bottom - bottom));
      if (Math.abs(distance) > 1) root.scrollBy({ top: distance, behavior: behavior });
    }
    function expanded(made, on) {
      made.node.classList.toggle('is-open', on);
      if (!editing) made.node.setAttribute('aria-expanded', String(on));
    }
    function dismiss(old) {
      old.node.removeAttribute('id');
      old.node.inert = true;
      old.node.classList.remove('is-open');
      var gone = function () {
        if (!old.node.parentNode) return;
        old.node.remove();
        if (!sheet) view.updateAdvice();
      };
      if (calm()) { gone(); return; }
      old.node.addEventListener('transitionend', function (event) {
        if (event.target === old.node && event.propertyName === 'grid-template-rows') gone();
      });
      setTimeout(gone, 320);
    }
    function close(giveBack, byPointer) {
      if (!sheet) return;
      var was = sheet;
      sheet = null;
      expanded(was.tile, false);
      dismiss(was);
      if (giveBack && was.tile.node.isConnected) giveFocus(was.tile.node, byPointer && was.node.isConnected ? was.node : null);
    }
    // Keyboard activation (including Escape) must expose the focus immediately, even
    // in browsers that do not apply :focus-visible after switching input methods.
    function done(event) { close(true, event.detail > 0); }
    // The focus goes back to a tile, which then comes out from under the scale if it was hidden there.
    function giveFocus(node, closing) {
      // Focus can still look keyboard-driven after a tap. Handle this return here only,
      // so focusin cannot jump ahead of the closing animation.
      view.returningFocus = node;
      try { node.focus({ preventScroll: true }); } finally { view.returningFocus = null; }
      if (!clearOfHead(node, closing) && node.scrollIntoView) {
        node.scrollIntoView({ block: 'nearest', behavior: closing ? 'smooth' : 'auto' });
      }
    }
    // The small point of the panel stands under the middle of the tapped tile, in twelfths of the row.
    function pointAt(state) {
      var row = state.node.parentNode.getBoundingClientRect();
      var place = state.tile.node.getBoundingClientRect();
      var share = row.width ? (place.left + place.width / 2 - row.left) / row.width : 0.5;
      state.node.dataset.point = String(Math.max(1, Math.min(11, Math.round(share * 12))));
    }

    function button(className, label, onClick) {
      var node = el('button', 'xped-btn ' + className, label);
      node.type = 'button';
      node.addEventListener('click', onClick);
      return node;
    }

    function fillSheet(state) {
      var entry = state.tile.entry;
      var side = entry.side;
      var adder = entry.kind === 'add';
      var key = id + '-' + (count += 1);
      var node = state.node;
      mark(node, entry.group, tone);
      var clip = el('div', 'xb-sheet-clip');
      var body = el(adder ? 'form' : 'div', 'xb-sheet-body');
      clip.append(body);
      node.append(clip);
      node.onkeydown = function (event) {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        close(true);
      };
      var top = el('div', 'xb-sheet-head');
      var dot = mark(el('span', 'xb-dot'), entry.group, tone);
      dot.setAttribute('aria-hidden', 'true');
      var heading = el('p', adder ? 'xb-sheet-title' : 'xb-question', adder
        ? fill(text.addTitle, { side: labels[side], group: groupName(entry.group, text) })
        : (entry.kind === 'factor' && loc(entry.factor.question)) || text[side + 'Question']);
      heading.id = key + '-title';
      root.XpedInline?.paint(heading, entry.factor?.question, options.lang, options.defaultLang);
      top.append(dot, heading);
      body.setAttribute('role', 'group');
      body.setAttribute('aria-labelledby', heading.id);
      body.append(top);
      var actions = el('div', 'xb-sheet-actions');

      if (adder && own.length >= MAX_OWN) {
        var full = el('div', 'ac-notice');
        full.dataset.tone = 'info';
        full.setAttribute('role', 'status');
        full.append(el('p', 'ac-notice-text', text.ownFull));
        var ready = button('xped-btn-primary xb-done', text.done, done);
        actions.append(ready);
        body.append(full, actions);
        state.focus = ready;
        return;
      }

      var input, nameError, chosen = 0;
      if (adder) {
        var field = el('div', 'xb-field');
        input = el('input', 'xb-input');
        input.type = 'text';
        input.maxLength = 80;
        input.id = key + '-name';
        input.autocomplete = 'off';
        input.placeholder = text.addPlaceholder;
        var label = el('label', 'xb-field-label', text.addName);
        label.htmlFor = input.id;
        nameError = el('p', 'ac-notice ac-notice-inline');
        nameError.dataset.tone = 'error';
        nameError.id = key + '-name-error';
        nameError.hidden = true;
        input.setAttribute('aria-describedby', nameError.id);
        input.addEventListener('input', function () { if (input.value.trim()) problem(nameError, input, ''); });
        field.append(label, input, nameError);
        body.append(field, el('p', 'xb-ask', text[side + 'Question']));
        body.lastChild.id = key + '-ask';
      }

      var scores = el('div', 'xb-scores');
      scores.setAttribute('role', 'radiogroup');
      scores.setAttribute('aria-labelledby', adder ? key + '-ask' : heading.id);
      var ends = el('div', 'xb-ends');
      ends.id = key + '-ends';
      var low = (entry.kind === 'factor' && loc(entry.factor.lowLabel)) || text[side + 'Low'];
      var high = (entry.kind === 'factor' && loc(entry.factor.highLabel)) || text[side + 'High'];
      function endpoint(n, value, map) {
        var label = el('span', '', value);
        root.XpedInline?.paint(label, map, options.lang, options.defaultLang);
        label.prepend(n + ' · ');
        return label;
      }
      ends.append(endpoint(1, low, entry.factor?.lowLabel), endpoint(MAX_SCORE, high, entry.factor?.highLabel));
      var scoreError = el('p', 'ac-notice ac-notice-inline');
      scoreError.dataset.tone = 'error';
      scoreError.id = key + '-score-error';
      scoreError.hidden = true;
      scores.setAttribute('aria-describedby', ends.id + (adder ? ' ' + scoreError.id : ''));
      var now = scoreOfTile(state.tile);
      var radios = [];
      for (var n = 1; n <= MAX_SCORE; n++) {
        var option = el('label', 'xb-score');
        var radio = el('input', 'xb-score-input');
        radio.type = 'radio';
        radio.name = key + '-score';
        radio.value = String(n);
        radio.checked = n === now;
        radio.disabled = editing || !!options.disabled;
        radio.addEventListener('change', function (event) {
          var score = Number(event.target.value);
          // WebKit can leave the focus on the first score after a tap. Continue from the chosen one.
          if (academyWords()) event.target.focus({ preventScroll: true });
          if (adder) { chosen = score; problem(scoreError, scores, ''); return; }
          if (entry.kind === 'factor') value[entry.factor.id] = score;
          else entry.item.score = score;
          paintTile(state.tile);
          remove.hidden = false;
          changed();
          if (view.participant) root.requestAnimationFrame(function () { reveal(state); });
        });
        option.append(radio, el('span', 'xb-score-number', String(n)));
        scores.append(option);
        radios.push(radio);
      }
      body.append(scores, ends);
      state.focus = adder ? input : radios[now - 1] || radios[0];

      if (adder) {
        body.append(scoreError);
        body.noValidate = true;
        var create = el('button', 'xped-btn xped-btn-primary xb-done', text.addButton);
        create.type = 'submit';
        actions.append(create);
        body.addEventListener('submit', function (event) {
          event.preventDefault();
          var name = input.value.trim().slice(0, 80);
          problem(nameError, input, name ? '' : text.needName);
          problem(scoreError, scores, chosen ? '' : text.needScore);
          if (!name) { input.focus(); return; }
          if (!chosen) { radios[0].focus(); return; }
          var item = { id: newId(), label: name, category: side, domain: entry.group, score: chosen };
          own.push(item);
          var made = tile({ kind: 'own', item: item, side: side, group: entry.group, name: name });
          state.tile.node.before(made.node);
          close(false);
          changed();
          giveFocus(made.node);
        });
        body.append(actions);
        return;
      }

      var remove = button('xped-btn-secondary xb-remove', text.remove, function (event) {
        if (entry.kind === 'factor') {
          delete value[entry.factor.id];
          paintTile(state.tile);
          changed();
          done(event);
        } else {
          own.splice(own.indexOf(entry.item), 1);
          var next = parts[side].groups[entry.group].querySelector('.xb-tile.is-add');
          close(false);
          state.tile.node.remove();
          changed();
          if (next) giveFocus(next);
        }
      });
      // Only something with a score, or an item of one's own, can be taken away.
      remove.hidden = editing || !now && entry.kind !== 'own';
      actions.append(remove, button('xped-btn-primary xb-done', text.done, done));
      body.append(actions);
    }

    function current() { return answerOf(data, value, own); }

    function changed() {
      view.draw(current());
      if (options.onChange) options.onChange(current());
    }

    view.select('load');
    view.draw(current());
    return box;
  }

  /* The classic view: per side a chip for every item, in the order the author gave them. A tap goes from not chosen
     to a little, medium and a lot, and back to not chosen; three bars under the name show the level. A score from
     the other view shows as its level and stays as it is until its chip is tapped, so switching views loses nothing.
     Items of one's own get a name and a group, start at medium and go round from a little to a lot; the cross next
     to them takes them away. Takes the same options as picker. */
  function classicPicker(options) {
    var data = options.data || {};
    var loc = options.loc;
    var text = wordsOf(data, options.lang, loc);
    var editing = !!options.editable;
    var adding = !!options.own && !options.disabled && !editing;
    var tone = toneOf(data.otherColor);
    var start = startOf(options);
    var value = start.value;
    var own = start.own;
    var forms = {};
    var view = shell(options, text, text.hint);
    var parts = view.parts;
    SIDES.forEach(function (side) {
      parts[side].chips = el('div', 'xb-chips');
      parts[side].panel.append(parts[side].chips);
      if (adding) parts[side].panel.append(ownForm(side));
    });

    /* One chip: a colour dot, the name and three bars. get() and set(score) read and change its score. */
    function chip(name, group, get, set, factor, mine) {
      var node = el(editing ? 'div' : 'button', 'xb-chip' + (mine ? ' is-own' : ''));
      mark(node, group, tone);
      var dot = mark(el('span', 'xb-dot'), group, tone);
      dot.setAttribute('aria-hidden', 'true');
      var label = el('span', 'xb-chip-name', name);
      root.XpedInline?.paint(label, factor?.label, options.lang, options.defaultLang);
      var bars = el('span', 'xb-bars');
      bars.setAttribute('aria-hidden', 'true');
      bars.append(el('i'), el('i'), el('i'));
      node.append(dot, label, bars);
      function paint() {
        var level = levelOf(get());
        node.dataset.level = String(level);
        if (editing) return;
        node.setAttribute('aria-pressed', String(level > 0));
        node.setAttribute('aria-label', name + ', ' + text.levels[level]);
      }
      paint();
      if (editing) {
        if (factor && options.decorate) options.decorate(label, factor, dot, node);
        return node;
      }
      node.type = 'button';
      node.disabled = !!options.disabled;
      node.addEventListener('click', function () {
        var level = (levelOf(get()) + 1) % 4;
        // An item of one's own is never 'not chosen': the cross next to it takes it away.
        if (mine && !level) level = 1;
        set(levelScore(level));
        paint();
        changed();
      });
      return node;
    }

    function drawChips() {
      SIDES.forEach(function (side) {
        var list = parts[side].chips;
        list.replaceChildren();
        (data.factors || []).forEach(function (factor) {
          if (!factor || sideOf(factor.category) !== side || (factor.hidden && !editing)) return;
          list.append(chip(loc(factor.label) || '', groupOf(factor.domain), function () { return value[factor.id]; }, function (score) {
            if (score) value[factor.id] = score;
            else delete value[factor.id];
          }, factor));
        });
        own.forEach(function (item) {
          if (item.category !== side) return;
          var row = el('div', 'xb-own');
          row.append(chip(item.label, item.domain, function () { return item.score; }, function (score) { item.score = score; }, null, true));
          if (!options.disabled && !editing) {
            var remove = el('button', 'xb-own-remove', '×');
            remove.type = 'button';
            remove.setAttribute('aria-label', fill(text.removeOwn, { name: item.label }));
            remove.addEventListener('click', function () {
              own.splice(own.indexOf(item), 1);
              drawChips();
              changed();
              var form = forms[side];
              (form && !form.details.hidden ? form.summary : parts[side].tab).focus();
            });
            row.append(remove);
          }
          list.append(row);
        });
      });
    }

    /* Adding an item of one's own: a name and its group. It starts at medium, as it always did. */
    function ownForm(side) {
      var key = view.id + '-own-' + side;
      var wrap = el('div', 'xb-add-wrap');
      var details = el('details', 'xb-add');
      var summary = el('summary', 'xb-add-summary', text.add);
      var form = el('form', 'xb-add-form');
      form.noValidate = true;
      var field = el('div', 'xb-field');
      var input = el('input', 'xb-input');
      input.type = 'text';
      input.maxLength = 80;
      input.id = key;
      input.autocomplete = 'off';
      // The question names the side by the name the balance gives it.
      var label = el('label', 'xb-field-label', fill(side === 'load' ? text.addLoad : text.addResource, { side: view.labels[side] }));
      label.htmlFor = input.id;
      var error = el('p', 'ac-notice ac-notice-inline');
      error.dataset.tone = 'error';
      error.id = key + '-error';
      error.hidden = true;
      input.setAttribute('aria-describedby', error.id);
      input.addEventListener('input', function () { if (input.value.trim()) problem(error, input, ''); });
      field.append(label, input, error);
      var ask = el('p', 'xb-field-label', text.area);
      ask.id = key + '-area';
      var areas = el('div', 'xb-areas');
      areas.setAttribute('role', 'group');
      areas.setAttribute('aria-labelledby', ask.id);
      var chosen = 'psycho';
      groupsFor(data, own).forEach(function (group) {
        var area = el('button', 'xb-area');
        if (palette.has(group)) area.classList.add('is-custom');
        area.type = 'button';
        area.setAttribute('aria-pressed', String(group === chosen));
        var dot = mark(el('span', 'xb-dot'), group, tone);
        dot.setAttribute('aria-hidden', 'true');
        area.append(dot, el('span', '', groupName(group, text)));
        area.addEventListener('click', function () {
          chosen = group;
          areas.querySelectorAll('.xb-area').forEach(function (other) { other.setAttribute('aria-pressed', String(other === area)); });
        });
        areas.append(area);
      });
      var actions = el('div', 'xb-add-actions');
      var add = el('button', 'xped-btn xped-btn-primary xb-add-button', text.addButton);
      add.type = 'submit';
      actions.append(add);
      form.append(field, ask, areas, actions);
      form.addEventListener('submit', function (event) {
        event.preventDefault();
        var name = input.value.trim().slice(0, 80);
        problem(error, input, name ? '' : text.needName);
        if (!name) { input.focus(); return; }
        if (own.length >= MAX_OWN) return;
        own.push({ id: newId(), label: name, category: side, domain: chosen, score: levelScore(2) });
        input.value = '';
        details.open = false;
        drawChips();
        changed();
        summary.focus();
      });
      // A tap on the line opens the form and puts the cursor in the name within that same tap, so a phone shows its
      // keyboard. The form opens without an animation (xped-theme.css), so the field can take the focus at once.
      summary.addEventListener('click', function (event) {
        event.preventDefault();
        details.open = !details.open;
        if (details.open) input.focus();
      });
      details.append(summary, form);
      details.addEventListener('toggle', view.updateAdvice);
      // With six items of one's own the form makes way for a note.
      var full = el('div', 'ac-notice xb-own-full');
      full.dataset.tone = 'info';
      full.setAttribute('role', 'status');
      full.append(el('p', 'ac-notice-text', text.ownFull));
      wrap.append(details, full);
      forms[side] = { details: details, summary: summary, full: full };
      return wrap;
    }

    function current() { return answerOf(data, value, own); }

    function draw() {
      view.draw(current());
      SIDES.forEach(function (side) {
        if (!forms[side]) return;
        forms[side].details.hidden = own.length >= MAX_OWN;
        forms[side].full.hidden = own.length < MAX_OWN;
      });
    }

    function changed() {
      draw();
      if (options.onChange) options.onChange(current());
    }

    drawChips();
    view.select('load');
    draw();
    return view.box;
  }

  root.XpedBalance = {
    categories: function () { return Array.from(palette.values()); },
    setCategories: setCategories, allGroups: allGroups, groupsFor: groupsFor, groupName: groupName,
    STAGE_HEIGHT: STAGE_HEIGHT, MAX_OWN: MAX_OWN, MAX_SCORE: MAX_SCORE, GROUPS: GROUPS, TONES: TONES,
    picker: picker, words: words, wordsOf: wordsOf, TEXTS: TEXTS, fill: fill, scoresOf: scoresOf, pointsOf: pointsOf, groupOf: groupOf, sideOf: sideOf, toneOf: toneOf,
    sidesOf: sidesOf, groupSides: groupSides, tilt: tilt, sentence: sentence, byColour: byColour, tips: tips,
    colour: colour, ringed: ringed, mark: mark, scoreFor: scoreFor, groupFor: groupFor, figure: figure,
    SIDE_COLOURS: SIDE_COLOURS, sideColours: sideColours, sideLabels: sideLabels, storedColour: storedColour, inkOn: inkOn,
    levelOf: levelOf, levelScore: levelScore, styleOf: styleOf, classicWords: classicWords, listLine: listLine,
  };
  if (typeof module === 'object' && module.exports) module.exports = root.XpedBalance;
})(typeof window === 'undefined' ? globalThis : window);
