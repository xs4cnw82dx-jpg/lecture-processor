/* The drawing editor of the Academy: ask an AI model, paste the code, see it, change colours and texts, keep it.
   The library page and the slide editor share it. Needs XpedDrawingColors and XpedElearningBlocks. */
(function (root) {
  'use strict';

  var doc = document;
  var Colors = root.XpedDrawingColors;
  var xped = root.Xped || {};
  var el = root.Xped.dom.el;
  var uiText = xped.i18n ? xped.i18n.t : function (key) { return key; };
  var language = function () { return xped.i18n && xped.i18n.language === 'de' ? 'de' : 'nl'; };
  var SHAPES = Colors.SHAPES;
  var ANIMATIONS = { animate: true, animateTransform: true };
  var client = null;

  function button(text, className, onClick) {
    var node = el('button', 'btn' + (className ? ' ' + className : ''), text);
    node.type = 'button';
    if (onClick) node.addEventListener('click', onClick);
    return node;
  }
  function field(label, control, help) {
    var wrap = el('div', 'el-field');
    var caption = el('label', '', label);
    control.id = control.id || 'xd-' + Math.random().toString(36).slice(2, 9);
    caption.htmlFor = control.id;
    wrap.append(caption, control);
    if (help) {
      var hint = el('p', 'xd-help', help);
      hint.id = control.id + '-help';
      control.setAttribute('aria-describedby', hint.id);
      wrap.append(hint);
    }
    return wrap;
  }
  /* Buttons in a row of which one is on, in the Academy look. */
  function segments(label, entries, current, onPick) {
    var group = el('div', 'ac-segments xd-segments');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', label);
    entries.forEach(function (entry) {
      var choice = button(entry[1], '', function () {
        group.querySelectorAll('button').forEach(function (other) { other.setAttribute('aria-pressed', String(other === choice)); });
        onPick(entry[0]);
      });
      choice.className = '';
      choice.dataset.value = entry[0];
      choice.setAttribute('aria-pressed', String(entry[0] === current));
      group.append(choice);
    });
    return group;
  }

  function api() {
    if (!client) client = xped.auth.createAuthClient(xped.bootstrap.getAuth());
    return client;
  }
  async function request(path, method, body) {
    var response = await api().authFetch('/api/academy/' + path, {
      method: method || 'GET', headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    var data = await response.json().catch(function () { return {}; });
    if (!response.ok) {
      var error = new Error(data.error || 'request failed');
      error.status = response.status;
      error.code = data.code || '';
      error.data = data;
      throw error;
    }
    return data;
  }
  var library = {
    // The list leaves out the code of each drawing; a picture loads its code when it is shown, a drawing when it is opened.
    list: function () { return request('drawings?light=1'); },
    get: function (id) { return request('drawings/' + encodeURIComponent(id)).then(function (data) { return data.drawing; }); },
    codes: function (ids) { return request('drawings?ids=' + ids.map(encodeURIComponent).join(',')).then(function (data) { return data.drawings; }); },
    create: function (fields) { return request('drawings', 'POST', fields); },
    // A linked copy in another language. Resolves with { drawing, existing }: a version that exists comes back.
    makeVersion: function (id, lang, fields) {
      return request('drawings/' + encodeURIComponent(id) + '/versions', 'POST', Object.assign({}, fields || {}, { language: lang }));
    },
    update: function (id, fields) { return request('drawings/' + encodeURIComponent(id), 'PUT', fields); },
    remove: function (id) { return request('drawings/' + encodeURIComponent(id), 'DELETE'); },
    purge: function (id, version) { return request('drawings/' + encodeURIComponent(id) + '/purge', 'DELETE', { trashVersion: version }); },
    restore: function (id) { return request('drawings/' + encodeURIComponent(id) + '/restore', 'POST'); },
    createFolder: function (name, lang) { return request('drawing-folders', 'POST', { name: name, language: lang || 'nl' }); },
    renameFolder: function (id, name) { return request('drawing-folders/' + encodeURIComponent(id), 'PATCH', { name: name }); },
    removeFolder: function (id) { return request('drawing-folders/' + encodeURIComponent(id), 'DELETE'); },
  };

  /* ---- The code of a drawing, loaded once per version ---- */
  var codes = {};
  function versionOf(item) { return item.id + '@' + item.updatedAt; }
  // Resolves with the drawing and its code. A drawing that already holds its code needs no request.
  function full(item) {
    if (typeof item.svgMarkup === 'string') return Promise.resolve(item);
    var key = versionOf(item);
    if (!codes[key]) {
      codes[key] = library.get(item.id).catch(function (failure) { delete codes[key]; throw failure; });
    }
    return codes[key];
  }
  // Pictures of cards that scroll into view ask for their code together, at most 24 at a time.
  var waiting = [];
  var waitTimer = 0;
  var watcher = null;
  function paintCard(art, drawing) {
    var svg = render(drawing.svgMarkup, '');
    if (!svg) return;
    svg.setAttribute('aria-hidden', 'true');
    art.replaceChildren(svg);
  }
  function fetchWaiting() {
    waitTimer = 0;
    var batch = waiting.splice(0, 24);
    if (waiting.length) waitTimer = setTimeout(fetchWaiting, 0);
    if (!batch.length) return;
    var asked = {};
    batch.forEach(function (entry) {
      var key = versionOf(entry.item);
      if (!codes[key]) {
        asked[entry.item.id] = asked[entry.item.id] || [];
        asked[entry.item.id].push(entry);
        return;
      }
      codes[key].then(function (drawing) { paintCard(entry.art, drawing); }, function () {});
    });
    var ids = Object.keys(asked);
    if (!ids.length) return;
    var answer = library.codes(ids);
    ids.forEach(function (id) {
      var item = asked[id][0].item;
      codes[versionOf(item)] = answer.then(function (list) {
        var found = list.find(function (drawing) { return drawing.id === id; });
        if (!found) throw new Error('gone');
        return found;
      }).catch(function (failure) { delete codes[versionOf(item)]; throw failure; });
      codes[versionOf(item)].then(function (drawing) {
        asked[id].forEach(function (entry) { paintCard(entry.art, drawing); });
      }, function () {});
    });
  }
  function showWhenSeen(art, item) {
    var queue = function () {
      waiting.push({ art: art, item: item });
      if (!waitTimer) waitTimer = setTimeout(fetchWaiting, 30);
    };
    if (typeof root.IntersectionObserver !== 'function') { queue(); return; }
    if (!watcher) {
      watcher = new root.IntersectionObserver(function (entries) {
        entries.forEach(function (entry) {
          if (!entry.isIntersecting) return;
          watcher.unobserve(entry.target);
          var found = entry.target.xdItem;
          delete entry.target.xdItem;
          if (found && entry.target.isConnected) {
            waiting.push({ art: entry.target, item: found });
            if (!waitTimer) waitTimer = setTimeout(fetchWaiting, 30);
          }
        });
      }, { rootMargin: '200px' });
    }
    art.xdItem = item;
    watcher.observe(art);
  }

  /* ---- Languages ----
     The library has a section per language, named in its own language as in the editor's language menu. */
  var LANGUAGES = ['nl', 'de'];
  var SECTION_NAMES = { nl: 'Nederlands', de: 'Deutsch' };
  function languageOf(item) { return item && LANGUAGES.indexOf(item.language) !== -1 ? item.language : 'nl'; }
  /* The languages in the order a page shows them: `first` leads. */
  function sections(first) {
    var lead = LANGUAGES.indexOf(first) !== -1 ? first : 'nl';
    return [lead].concat(LANGUAGES.filter(function (lang) { return lang !== lead; }));
  }

  /* ---- Versions in other languages of the drawings that come with the Academy ----
     A step with such a drawing shows its version in each language by itself. The editor asks the server for those
     versions by the fingerprint of the step's code, and the model shows them where a step has no drawing of its own. */
  var found = {};
  var asked = {};
  var answered = {};
  var prints = {};
  function versionKey(data) { return (data.svgMarkup || '') + '\u0000' + (data.svgMarkupMobile || ''); }
  function digest(markup) {
    if (!markup) return Promise.resolve('');
    if (prints[markup]) return prints[markup];
    prints[markup] = root.crypto.subtle.digest('SHA-256', new TextEncoder().encode(markup)).then(function (buffer) {
      return Array.from(new Uint8Array(buffer)).map(function (byte) { return byte.toString(16).padStart(2, '0'); }).join('').slice(0, 32);
    });
    return prints[markup];
  }
  function lookupVersion(data, lang) {
    var versions = found[versionKey(data)];
    return versions && versions[lang] || null;
  }
  /* True while the server is asked whether a step's drawing comes with the Academy in this language. */
  function versionPending(data, lang) {
    var key = versionKey(data) + '\u0000' + lang;
    return !!asked[key] && !answered[key];
  }
  /* Looks up the versions for the drawing steps of `course` that were not looked up yet. Calls onFound when some
     arrived. Without a secure page the steps show their own drawings. */
  function watchVersions(course, onFound) {
    var model = root.XpedElearningModel;
    if (!course || !model || !root.crypto || !root.crypto.subtle || typeof TextEncoder !== 'function') return;
    model.setDrawingVersions(lookupVersion);
    var langs = (course.enabledLanguages || []).filter(function (lang) { return LANGUAGES.indexOf(lang) !== -1; });
    var waiting = [];
    (course.modules || []).forEach(function (mod) {
      (mod.steps || []).forEach(function (step) {
        (step.blocks || []).forEach(function (blk) {
          var data = blk.data || {};
          if (blk.type !== 'custom_visual' || data.preset !== 'custom-svg' || !data.svgMarkup) return;
          langs.forEach(function (lang) {
            var key = versionKey(data) + '\u0000' + lang;
            if (asked[key]) return;
            asked[key] = true;
            waiting.push({ data: { svgMarkup: data.svgMarkup, svgMarkupMobile: data.svgMarkupMobile || '' }, lang: lang });
          });
        });
      });
    });
    if (!waiting.length) return;
    // What the page needs to know: the languages it asked about, and those that have a drawing to show now.
    var change = { asked: [], found: [] };
    waiting.forEach(function (entry) { if (change.asked.indexOf(entry.lang) === -1) change.asked.push(entry.lang); });
    Promise.all(waiting.map(function (entry) {
      return Promise.all([digest(entry.data.svgMarkup), digest(entry.data.svgMarkupMobile)]).then(function (pair) {
        entry.print = pair[0] + '.' + pair[1];
      });
    })).then(function () {
      var byLanguage = {};
      waiting.forEach(function (entry) { (byLanguage[entry.lang] = byLanguage[entry.lang] || []).push(entry); });
      return Promise.all(Object.keys(byLanguage).map(function (lang) {
        var entries = byLanguage[lang];
        var unique = Array.from(new Set(entries.map(function (entry) { return entry.print; })));
        var pages = [];
        for (var start = 0; start < unique.length; start += 40) pages.push(unique.slice(start, start + 40));
        return Promise.all(pages.map(function (page) {
          return fetch('/api/academy/drawing-versions?language=' + lang + '&prints=' + page.join(','), { credentials: 'same-origin' })
            .then(function (response) { return response.ok ? response.json() : { versions: {} }; });
        })).then(function (answers) {
          var versions = Object.assign.apply(null, [{}].concat(answers.map(function (answer) { return answer.versions || {}; })));
          entries.forEach(function (entry) {
            answered[versionKey(entry.data) + '\u0000' + entry.lang] = true;
            var version = versions[entry.print];
            if (!version) return;
            var key = versionKey(entry.data);
            found[key] = found[key] || {};
            found[key][entry.lang] = version;
            if (change.found.indexOf(entry.lang) === -1) change.found.push(entry.lang);
          });
        });
      }));
    }).then(function () { return true; }, function () {
      // The steps show their own drawings; a later render asks again.
      waiting.forEach(function (entry) { delete asked[versionKey(entry.data) + '\u0000' + entry.lang]; });
      return false;
    }).then(function () {
      // Once, also when none came with the Academy: a page that waited for the answer shows it.
      if (onFound) onFound(change);
    });
  }

  function blocks() { return root.XpedElearningBlocks; }
  function render(markup, alt) {
    return markup ? blocks().renderSafeInlineSvg(markup, alt || '') : null;
  }
  // A colour by name, also one outside the xPED colours: the code itself only shows as a tip.
  function colourName(hex) {
    return Colors.nameOf(hex, language()) || String(hex || '').toUpperCase();
  }
  function swatchDot(hex) {
    var dot = el('span', 'xd-dot');
    dot.setAttribute('aria-hidden', 'true');
    // The page's policy has no inline styles: each colour gets a rule of its own.
    dot.dataset.colour = hex.slice(1);
    paintRule(hex);
    return dot;
  }
  var painted = {};
  var sheet = null;
  function paintRule(hex) {
    var key = hex.slice(1);
    if (painted[key] || !/^[0-9a-f]{6}$/.test(key)) return;
    if (!sheet) {
      sheet = new CSSStyleSheet();
      doc.adoptedStyleSheets = doc.adoptedStyleSheets.concat(sheet);
    }
    sheet.insertRule('.xd-dot[data-colour="' + key + '"]{background:#' + key + '}', sheet.cssRules.length);
    painted[key] = true;
  }

  /* ---- Choosing a colour: the xPED colours, or a code of your own ---- */
  var openPopover = null;
  function closePopover() {
    if (!openPopover) return;
    var current = openPopover;
    openPopover = null;
    current.node.remove();
    current.anchor.setAttribute('aria-expanded', 'false');
    doc.removeEventListener('pointerdown', current.outside, true);
    if (current.anchor.isConnected) current.anchor.focus();
  }
  function choose(anchor, current, onPick) {
    closePopover();
    var pop = el('div', 'xd-popover');
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', anchor.getAttribute('aria-label') || uiText('drawing.colours'));
    var grid = el('div', 'xd-palette');
    Colors.PALETTE.forEach(function (entry) {
      var option = el('button', 'xd-swatch');
      option.type = 'button';
      option.setAttribute('aria-label', entry[language()]);
      option.title = entry[language()];
      option.setAttribute('aria-pressed', String(entry.hex === current));
      option.append(swatchDot(entry.hex));
      option.addEventListener('click', function () { closePopover(); onPick(entry.hex); });
      grid.append(option);
    });
    var own = el('form', 'xd-own');
    var input = el('input');
    input.type = 'text';
    input.value = current || '';
    input.placeholder = '#1fe4a9';
    input.setAttribute('spellcheck', 'false');
    input.setAttribute('autocomplete', 'off');
    var error = el('p', 'field-error', uiText('drawing.badColour'));
    error.hidden = true;
    error.setAttribute('role', 'alert');
    var use = button(uiText('drawing.useColour'), 'small');
    use.type = 'submit';
    own.append(field(uiText('drawing.ownColour'), input), use, error);
    own.addEventListener('submit', function (event) {
      event.preventDefault();
      var hex = Colors.normalise(input.value);
      if (!hex) { error.hidden = false; input.focus(); return; }
      closePopover();
      onPick(hex);
    });
    pop.append(grid, own);
    pop.addEventListener('keydown', function (event) { if (event.key === 'Escape') { event.stopPropagation(); closePopover(); } });
    anchor.after(pop);
    var outside = function (event) { if (!pop.contains(event.target) && event.target !== anchor) closePopover(); };
    doc.addEventListener('pointerdown', outside, true);
    openPopover = { node: pop, anchor: anchor, outside: outside };
    anchor.setAttribute('aria-expanded', 'true');
    (grid.querySelector('[aria-pressed="true"]') || grid.firstChild).focus();
  }
  /* A button that shows a colour and opens the choice. With a detail it names the colour itself. */
  function swatchButton(label, hex, onPick, detail) {
    // The choice opens right under its own button.
    var wrap = el('span', 'xd-colour-wrap');
    var node = el('button', 'xd-colour');
    node.type = 'button';
    node.setAttribute('aria-haspopup', 'dialog');
    node.setAttribute('aria-expanded', 'false');
    wrap.append(node);
    function show(value) {
      var name = detail ? colourName(value) : label;
      node.replaceChildren(swatchDot(value), el('span', 'xd-colour-name', name), el('span', 'xd-colour-code', detail || colourName(value)));
      node.setAttribute('aria-label', detail ? name + ', ' + detail : uiText('drawing.colourOf', { part: label }) + ': ' + colourName(value));
      node.title = value.toUpperCase();
      node.dataset.value = value;
    }
    show(hex);
    node.addEventListener('click', function () {
      if (openPopover && openPopover.anchor === node) { closePopover(); return; }
      choose(node, node.dataset.value, function (picked) { show(picked); onPick(picked); });
    });
    return wrap;
  }

  /* Style attributes are never kept. Taking them out before the code is read keeps the page's style policy quiet. */
  var STYLE = /\sstyle\s*=\s*("[^"]*"|'[^']*')/g;
  function withoutStyles(text) {
    var source = String(text || '');
    var bare = source.replace(STYLE, '');
    styled[bare] = bare !== source;
    return bare;
  }
  var styled = {};

  /* The most characters a drawing keeps, counted as the server stores it after cleaning. */
  function maxLength() { return root.XpedElearningModel.LIMITS.drawing; }
  function tooLong(markup) { return !!markup && blocks().drawingLength(markup) > maxLength(); }
  function number(value) { return xped.i18n ? xped.i18n.number(value) : String(value); }

  /* ---- Notes about the code: not a drawing, too long, parts removed, letters too small ---- */
  function notes(markup, shape, raw) {
    var list = [];
    if (!markup) return list;
    var found = blocks().inspectDrawing(raw || markup, SHAPES[shape].width);
    if (!found.valid) return [uiText('drawing.invalid')];
    if (tooLong(markup)) list.push(uiText('drawing.tooLong', { count: number(blocks().drawingLength(markup)), max: number(maxLength()) }));
    var removed = found.removed.concat(raw && styled[raw] && found.removed.indexOf('style') === -1 ? ['style'] : []);
    if (removed.length) list.push(uiText('drawing.codeRemoved', { parts: removed.join(', ') }));
    if (found.letters !== null && found.letters < SHAPES[shape].needed) {
      var sizes = { size: found.letters, needed: SHAPES[shape].needed };
      list.push(shape === 'wide' ? uiText('drawing.smallWide', sizes) : uiText('drawing.smallUpright', sizes));
    }
    return list;
  }

  /* Elements in the order of the code, without animations: the same list in the code and in the preview. */
  function shapesOf(svg) {
    return Array.prototype.filter.call(svg.querySelectorAll('*'), function (node) {
      for (var up = node; up && up !== svg; up = up.parentNode) if (ANIMATIONS[up.localName]) return false;
      return !/^(title|desc|defs|linearGradient|radialGradient|stop|clipPath|mask)$/.test(node.localName) && !node.closest('defs');
    });
  }
  function parse(markup) {
    var parsed = new DOMParser().parseFromString(markup, 'image/svg+xml');
    return parsed.getElementsByTagName('parsererror').length ? null : parsed;
  }

  /* ---- The editor ----
     options: drawing (title, folder, alt, svgMarkup, svgMarkupMobile), folders, mode ('library' or 'block'),
     onSave(fields) returning a promise, onRemove, onCopy, onCancel. */
  function editor(options) {
    var drawing = Object.assign({ title: '', folder: '', alt: '', svgMarkup: '', svgMarkupMobile: '' }, options.drawing || {});
    var block = options.mode === 'block';
    var state = { wide: drawing.svgMarkup || '', upright: drawing.svgMarkupMobile || '', rawWide: '', rawUpright: '', shape: 'wide', preview: 'wide', picked: null };
    var form = el('form', 'xd-editor');
    form.noValidate = true;
    var columns = el('div', 'xd-columns');
    var left = el('div', 'xd-steps');
    var right = el('div', 'xd-look');

    // Name and place.
    var title = el('input');
    title.type = 'text';
    title.maxLength = 80;
    title.value = drawing.title;
    var folder = el('select');
    [['', uiText('drawing.noFolder')]].concat((options.folders || []).map(function (item) { return [item.id, item.name]; })).forEach(function (entry) {
      var option = el('option', '', entry[1]);
      option.value = entry[0];
      folder.append(option);
    });
    folder.value = (options.folders || []).some(function (item) { return item.id === drawing.folder; }) ? drawing.folder : '';
    var alt = el('textarea');
    alt.rows = 2;
    alt.maxLength = 400;
    alt.value = drawing.alt;
    if (!block) {
      var naming = el('div', 'xd-naming');
      naming.append(field(uiText('drawing.fieldTitle'), title), field(uiText('drawing.fieldFolder'), folder));
      left.append(naming);
    }

    // Step 1: the instruction for an AI model.
    var step1 = el('details', 'xd-step');
    step1.open = !state.wide;
    var step1Title = el('summary', '', uiText('drawing.step1'));
    var subject = el('textarea');
    subject.rows = 2;
    subject.placeholder = uiText('drawing.subjectHint');
    var instruction = el('pre', 'xd-prompt');
    function refreshPrompt() { instruction.textContent = Colors.prompt({ subject: subject.value, upright: state.shape === 'upright', lang: language() }); }
    subject.addEventListener('input', refreshPrompt);
    var shapeChoice = segments(uiText('drawing.shape'), [['wide', uiText('drawing.shapeWide')], ['upright', uiText('drawing.shapeUpright')]], 'wide',
      function (value) { state.shape = value; refreshPrompt(); });
    var copyPrompt = button(uiText('drawing.copyPrompt'), 'primary', async function () {
      refreshPrompt();
      try {
        await navigator.clipboard.writeText(instruction.textContent);
        copyPrompt.textContent = uiText('drawing.copied');
      } catch (_) {
        promptBox.open = true;
        var range = doc.createRange();
        range.selectNodeContents(instruction);
        root.getSelection().removeAllRanges();
        root.getSelection().addRange(range);
      }
      setTimeout(function () { copyPrompt.textContent = uiText('drawing.copyPrompt'); }, 1800);
    });
    var promptBox = el('details', 'xd-prompt-box');
    promptBox.append(el('summary', '', uiText('drawing.showPrompt')), instruction);
    refreshPrompt();
    step1.append(step1Title, el('p', 'xd-help', uiText('drawing.step1Help')), field(uiText('drawing.subject'), subject), shapeChoice,
      el('div', 'xd-row', null), promptBox);
    step1.querySelector('.xd-row').append(copyPrompt);

    // Step 2: the code, for the slide and for the phone. A drawing that has code opens with its look, not its code.
    var step2 = el('details', 'xd-step');
    step2.open = !state.wide;
    var step2Title = el('summary', '', uiText('drawing.step2'));
    step2.append(step2Title, el('p', 'xd-help', uiText('drawing.step2Help')));
    var codeShape = 'wide';
    var code = el('textarea', 'xd-code');
    code.rows = 7;
    code.spellcheck = false;
    code.setAttribute('autocomplete', 'off');
    var codeStatus = el('p', 'xd-code-status');
    codeStatus.setAttribute('role', 'status');
    var codeTabs = segments(uiText('drawing.codeLabel'), [['wide', uiText('drawing.codeWide')], ['upright', uiText('drawing.codeUpright')]], 'wide', function (value) {
      codeShape = value;
      code.value = state[value];
      showStatus();
      setPreview(value);
    });
    var problems = { wide: '', upright: '' };
    function showStatus() {
      var raw = codeShape === 'wide' ? state.rawWide : state.rawUpright;
      var current = state[codeShape];
      var problem = problems[codeShape];
      codeStatus.dataset.state = current ? 'ok' : (raw ? 'bad' : '');
      if (current) codeStatus.textContent = uiText('drawing.codeFound');
      else if (!raw) codeStatus.textContent = '';
      else if (problem === 'cut') codeStatus.textContent = uiText('drawing.codeCut');
      else if (typeof problem === 'number') codeStatus.textContent = uiText('drawing.codeBroken', { line: problem });
      else codeStatus.textContent = uiText('drawing.codeMissing');
    }
    /* The line of the first mistake in code that looks like a drawing but cannot be read, or 0. */
    function brokenLine(markup) {
      var parsed = new DOMParser().parseFromString(markup, 'image/svg+xml');
      var error = parsed.getElementsByTagName('parsererror')[0];
      var line = error && /line\s+(\d+)/i.exec(error.textContent || '');
      return line ? Number(line[1]) : 0;
    }
    function readCode(tidy) {
      var pasted = code.value;
      var extracted = withoutStyles(Colors.extractSvg(pasted));
      var clean = extracted ? blocks().cleanDrawing(extracted) : '';
      state[codeShape === 'wide' ? 'rawWide' : 'rawUpright'] = pasted.trim() ? (extracted || pasted) : '';
      state[codeShape] = clean;
      problems[codeShape] = clean ? '' : extracted ? (brokenLine(extracted) || 'missing') : Colors.pasteProblem(pasted);
      // After pasting, the field shows the drawing as it will be kept: what someone sees is what is saved.
      if (tidy && clean && clean !== pasted) code.value = clean;
      if (codeShape === 'wide' && clean && !title.value.trim()) {
        var named = parse(clean);
        var heading = named && named.querySelector('title');
        if (heading && heading.textContent.trim()) title.value = heading.textContent.trim().slice(0, 80);
        var described = named && named.querySelector('desc');
        if (described && !alt.value.trim()) alt.value = described.textContent.trim().slice(0, 400);
      }
      showStatus();
      setPreview(codeShape);
    }
    code.addEventListener('input', function (event) { readCode(/^insertFrom(Paste|Drop)$/.test(event.inputType || '')); });
    code.addEventListener('change', function () { readCode(true); });
    code.value = state.wide;
    step2.append(codeTabs, field(uiText('drawing.codeLabel'), code), codeStatus);
    left.append(step1, step2, field(uiText('drawing.fieldAlt'), alt, uiText('drawing.fieldAltHelp')));

    // Step 3: look, colours and texts.
    right.append(el('h3', '', uiText('drawing.step3')));
    var previewTabs = segments(uiText('drawing.preview'), [['wide', uiText('drawing.previewWide')], ['upright', uiText('drawing.previewUpright')]], 'wide',
      function (value) { setPreview(value, true); });
    var stage = el('div', 'xd-stage');
    var pickBox = el('div', 'xd-pick-box');
    pickBox.hidden = true;
    var noteList = el('ul', 'xd-notes');
    noteList.setAttribute('role', 'status');
    var palette = el('section', 'xd-palette-panel');
    var picked = el('section', 'xd-picked');
    picked.hidden = true;
    var texts = el('details', 'xd-texts');
    // A new version in another language opens with its words, which are what changes.
    texts.open = !!options.openTexts;
    right.append(previewTabs, stage, noteList, palette, picked, texts);
    columns.append(left, right);

    function active() { return state.preview === 'upright' ? 'upright' : 'wide'; }
    function setPreview(shape, fromTabs) {
      state.preview = shape;
      if (!fromTabs) previewTabs.querySelectorAll('button').forEach(function (choice) { choice.setAttribute('aria-pressed', String(choice.dataset.value === shape)); });
      state.picked = null;
      draw();
    }
    function change(markup) {
      state[active()] = markup;
      if (codeShape === active()) code.value = markup;
      draw();
    }
    function shown() {
      // Without an upright version the phone shows the wide drawing.
      return state[active()] || (active() === 'upright' ? state.wide : '');
    }
    function draw() {
      var markup = shown();
      stage.replaceChildren();
      stage.dataset.shape = active();
      var svg = render(markup, alt.value);
      if (svg) {
        stage.append(svg, pickBox);
        svg.addEventListener('click', function (event) { pick(svg, event.target); });
      } else stage.append(el('p', 'xd-empty', uiText('drawing.previewEmpty')));
      if (active() === 'upright' && !state.upright && state.wide) stage.append(el('p', 'xd-help', uiText('drawing.noUpright')));
      noteList.replaceChildren.apply(noteList, notes(state[active()], active(), active() === 'wide' ? state.rawWide : state.rawUpright).map(function (line) { return el('li', '', line); }));
      showLength();
      drawPalette();
      drawPicked(svg);
      drawTexts();
    }
    function drawPalette() {
      var markup = state[active()];
      palette.replaceChildren();
      if (!markup) return;
      palette.append(el('h4', '', uiText('drawing.colours')), el('p', 'xd-help', uiText('drawing.coloursHelp')));
      var row = el('div', 'xd-colour-row');
      var found = Colors.colours(markup);
      // A detailed drawing has many shades: the most used come first, the rest on request.
      var shown = state.allColours ? found : found.slice(0, 8);
      shown.forEach(function (entry) {
        row.append(swatchButton('', entry.colour, function (picked) {
          change(Colors.replaceColour(state[active()], entry.colour, picked));
        }, uiText('drawing.colourCount', { count: entry.count })));
      });
      palette.append(row);
      if (found.length > 8) {
        palette.append(button(state.allColours ? uiText('drawing.fewerColours') : uiText('drawing.allColours', { count: found.length }), 'small', function () {
          state.allColours = !state.allColours;
          drawPalette();
        }));
      }
    }
    /* One part of the drawing: clicked in the preview, coloured on its own. */
    function pick(svg, target) {
      if (!state[active()]) return;
      var list = shapesOf(svg);
      var index = list.indexOf(target);
      if (index === -1) return;
      state.picked = index;
      drawPicked(svg);
    }
    function drawPicked(svg) {
      picked.replaceChildren();
      pickBox.hidden = true;
      if (state.picked === null || !svg) { picked.hidden = true; return; }
      var target = shapesOf(svg)[state.picked];
      var source = parse(state[active()]);
      var node = source && shapesOf(source.documentElement)[state.picked];
      if (!target || !node) { picked.hidden = true; return; }
      var box = target.getBoundingClientRect();
      var frame = stage.getBoundingClientRect();
      pickBox.hidden = false;
      pickBox.dataset.box = [box.left - frame.left, box.top - frame.top, box.width, box.height].map(Math.round).join(' ');
      placePickBox();
      var isText = /^(text|tspan)$/.test(node.localName);
      var label = isText ? uiText('drawing.pickedText', { text: (node.textContent || '').trim().slice(0, 40) }) : uiText('drawing.pickedShape');
      picked.hidden = false;
      picked.append(el('h4', '', uiText('drawing.picked')), el('p', 'xd-picked-name', label));
      var row = el('div', 'xd-colour-row');
      var paint = function (attribute) {
        var current = Colors.normalise(getComputedStyle(target).getPropertyValue(attribute)) || '#062940';
        var name = isText ? uiText('drawing.textColour') : attribute === 'fill' ? uiText('drawing.fill') : uiText('drawing.stroke');
        row.append(swatchButton(name, current, function (value) {
          var again = parse(state[active()]);
          var part = again && shapesOf(again.documentElement)[state.picked];
          if (!part) return;
          part.setAttribute(attribute, value);
          var keep = state.picked;
          change(new XMLSerializer().serializeToString(again.documentElement));
          state.picked = keep;
          drawPicked(stage.querySelector('svg'));
        }));
      };
      paint('fill');
      if (!isText && target.getAttribute('stroke') && target.getAttribute('stroke') !== 'none') paint('stroke');
      var done = button(uiText('drawing.donePicking'), 'small', function () { state.picked = null; drawPicked(svg); });
      picked.append(row, done);
    }
    // The frame around the chosen part, without inline styles.
    var boxSheet = frameSheet();
    var boxId = 'xd' + Math.random().toString(36).slice(2, 8);
    pickBox.dataset.frame = boxId;
    function placePickBox() {
      var parts = (pickBox.dataset.box || '0 0 0 0').split(' ');
      boxSheet.replaceSync('.xd-pick-box[data-frame="' + boxId + '"]{left:' + (parts[0] - 4) + 'px;top:' + (parts[1] - 4) + 'px;width:' + (+parts[2] + 8) + 'px;height:' + (+parts[3] + 8) + 'px}');
    }
    // Every line of text in the drawing, in the order of the code. A line that was emptied keeps its place,
    // so the next change still lands in the right line.
    function textLines(source) {
      return Array.prototype.filter.call(source.querySelectorAll('text, tspan'), function (node) { return !node.querySelector('tspan'); });
    }
    function drawTexts() {
      texts.replaceChildren();
      var source = state[active()] && parse(state[active()]);
      var lines = source ? textLines(source) : [];
      if (!lines.some(function (node) { return (node.textContent || '').trim(); })) lines = [];
      texts.hidden = !lines.length;
      if (!lines.length) return;
      texts.append(el('summary', '', uiText('drawing.texts') + ' (' + lines.length + ')'));
      lines.forEach(function (node, index) {
        var input = el('input');
        input.type = 'text';
        input.value = node.textContent.trim();
        input.addEventListener('change', function () {
          var again = parse(state[active()]);
          var all = again ? textLines(again) : [];
          if (!all[index]) return;
          all[index].textContent = input.value;
          var open = texts.open;
          change(new XMLSerializer().serializeToString(again.documentElement));
          texts.open = open;
        });
        texts.append(field(uiText('drawing.textLine', { number: index + 1 }), input));
      });
    }
    function onResize() { if (state.picked !== null) drawPicked(stage.querySelector('svg')); }
    root.addEventListener('resize', onResize);

    // Buttons.
    var error = el('p', 'ac-notice ac-notice-inline xd-error');
    error.dataset.tone = 'error';
    error.setAttribute('role', 'alert');
    error.hidden = true;
    // Someone else saved this drawing after it was opened: their version stays, and the author can open it.
    var conflict = el('div', 'ac-notice xd-conflict');
    conflict.dataset.tone = 'warning';
    conflict.setAttribute('role', 'alert');
    conflict.hidden = true;
    conflict.append(el('p', 'ac-notice-text', uiText('drawing.changedElsewhere')));
    if (options.onReload) {
      var conflictActions = el('div', 'ac-notice-actions');
      conflictActions.append(button(uiText('drawing.openLatest'), 'small', function () { options.onReload(); }));
      conflict.append(conflictActions);
    }
    // Someone made the version in this language while the author was making it: theirs stays, and the author can open it.
    var exists = el('div', 'ac-notice xd-exists');
    exists.dataset.tone = 'warning';
    exists.setAttribute('role', 'alert');
    exists.hidden = true;
    if (options.onExisting) {
      var german = options.versionLanguage !== 'nl';
      exists.append(el('p', 'ac-notice-text', german ? uiText('drawing.versionExists.de') : uiText('drawing.versionExists.nl')));
      var existsActions = el('div', 'ac-notice-actions');
      existsActions.append(button(german ? uiText('drawing.openVersion.de') : uiText('drawing.openVersion.nl'), 'small', function () { options.onExisting(); }));
      exists.append(existsActions);
    }
    var actions = el('div', 'el-dash-actions xd-actions');
    var save = button(block ? uiText('drawing.apply') : uiText('drawing.save'), 'primary');
    save.type = 'submit';
    if (options.onRemove) actions.append(button(uiText('drawing.remove'), 'danger xd-remove', options.onRemove));
    if (options.onCopy) actions.append(button(uiText('drawing.copy'), '', function () { options.onCopy(fields()); }));
    if (options.onVersion) {
      actions.append(button(options.version.label, 'xd-version', function () { options.onVersion(fields(), JSON.stringify(fields()) !== opened); }));
    }
    actions.append(error, button(uiText('drawing.cancel'), '', function () { if (options.onCancel) options.onCancel(); }), save);
    form.append(columns, conflict, exists, actions);

    // A drawing that is too long cannot be kept: saving stays off, with the reason next to it, until it is shorter.
    function showLength() {
      var over = tooLong(state.wide) || tooLong(state.upright);
      var reason = uiText('drawing.tooLongApply', { max: number(maxLength()) });
      save.disabled = over;
      if (over) {
        error.textContent = reason;
        error.hidden = false;
      } else if (error.textContent === reason) error.hidden = true;
    }
    function fields() {
      return { title: title.value.trim(), folder: folder.value, alt: alt.value.trim(), svgMarkup: state.wide, svgMarkupMobile: state.upright };
    }
    form.addEventListener('submit', async function (event) {
      event.preventDefault();
      error.hidden = true;
      var problem = !block && !title.value.trim() ? [uiText('drawing.needTitle'), title] : !state.wide ? [uiText('drawing.needCode'), code]
        : tooLong(state.wide) || tooLong(state.upright) ? [uiText('drawing.tooLongApply', { max: number(maxLength()) }), code] : null;
      if (problem) {
        error.textContent = problem[0];
        error.hidden = false;
        if (problem[1] === code) {
          step2.open = true;
          if (codeShape !== 'wide') codeTabs.querySelector('[data-value="wide"]').click();
        }
        problem[1].focus();
        return;
      }
      save.disabled = true;
      conflict.hidden = true;
      exists.hidden = true;
      try {
        await options.onSave(fields());
      } catch (failure) {
        if (failure && failure.code === 'drawing_changed') {
          conflict.hidden = false;
          conflict.querySelector('button')?.focus();
        } else if (failure && failure.code === 'version_exists' && options.onExisting) {
          exists.hidden = false;
          exists.querySelector('button').focus();
        } else if (failure && failure.code === 'library_full') {
          error.textContent = uiText('drawing.fullSave');
          error.hidden = false;
        } else {
          error.textContent = uiText('drawing.saveFailed');
          error.hidden = false;
        }
      } finally {
        save.disabled = false;
        showLength();
      }
    });
    draw();
    showStatus();
    // The drawing as it opened: a change since then is not saved yet.
    var opened = JSON.stringify(fields());
    return {
      node: form,
      // A new drawing starts with its code; one that exists starts with its name, or with the step that holds its code.
      focus: function () { (!state.wide ? (block || title.value ? code : title) : block ? step2Title : title).focus(); },
      destroy: function () { root.removeEventListener('resize', onResize); },
    };
  }
  var sharedFrameSheet = null;
  function frameSheet() {
    if (!sharedFrameSheet) {
      sharedFrameSheet = new CSSStyleSheet();
      doc.adoptedStyleSheets = doc.adoptedStyleSheets.concat(sharedFrameSheet);
    }
    return sharedFrameSheet;
  }

  /* ---- Dialogs ---- */
  function dialog(titleText, wide) {
    var box = el('dialog', 'el-dialog xd-dialog' + (wide ? ' is-wide' : ''));
    var head = el('div', 'el-dialog-header');
    var heading = el('h2', '', titleText);
    heading.id = 'xd-dialog-' + Math.random().toString(36).slice(2, 8);
    box.setAttribute('aria-labelledby', heading.id);
    var closer = el('form');
    closer.method = 'dialog';
    var close = el('button', 'el-icon-btn', '×');
    close.type = 'submit';
    close.setAttribute('aria-label', uiText('drawing.close'));
    closer.append(close);
    head.append(heading, closer);
    var body = el('div', 'el-dialog-body');
    box.append(head, body);
    box.addEventListener('close', function () { closePopover(); box.remove(); });
    box.addEventListener('cancel', function (event) { if (openPopover) { event.preventDefault(); closePopover(); } });
    doc.body.append(box);
    return { box: box, body: body };
  }

  /* A question with two answers, over the dialog that asks it. Resolves true when confirmed. */
  function ask(heading, text, yes) {
    return new Promise(function (resolve) {
      var view = dialog(heading, false);
      view.box.classList.add('xd-confirm');
      var message = el('p', '', text);
      message.id = view.box.getAttribute('aria-labelledby') + '-text';
      view.box.setAttribute('aria-describedby', message.id);
      var answer = false;
      var no = button(uiText('drawing.cancel'), '', function () { view.box.close(); });
      var ok = button(yes, 'primary', function () { answer = true; view.box.close(); });
      var actions = el('div', 'el-dash-actions');
      actions.append(no, ok);
      view.body.append(message, actions);
      view.box.addEventListener('close', function () { resolve(answer); });
      view.box.showModal();
      no.focus();
    });
  }

  // The comparison is read-only. Closing it leaves both versions available.
  function compareTranslations(options) {
    return new Promise(function (resolve) {
      var saved = options.saved, mine = options.mine;
      var view = dialog(saved ? uiText('drawing.changed') : uiText('drawing.removedFromStep'));
      view.box.classList.add('xd-compare');
      var pair = el('div', 'xd-compare-pair');
      pair.id = view.box.getAttribute('aria-labelledby') + '-pictures';
      view.box.setAttribute('aria-describedby', pair.id);
      function picture(label, version, shape) {
        var column = el('div');
        var card = el('figure');
        if (version) {
          var markup = shape === 'upright' && version.svgMarkupMobile || version.svgMarkup;
          var svg = render(markup);
          if (svg) {
            var words = Array.from(svg.querySelectorAll('text'), text => text.textContent.trim()).filter(Boolean);
            svg.setAttribute('aria-hidden', 'true');
            card.append(svg);
            if (words.length) {
              var caption = el('figcaption', 'sr-only', words.join(' · '));
              caption.lang = version === options.source ? options.sourceLanguage : options.language;
              card.append(caption);
            }
          } else card.append(el('span', '', uiText('drawing.loadFailed')));
          if (version === options.source) card.append(el('span', '', uiText('drawing.sourceVersion')));
        } else card.append(el('span', '', uiText('drawing.removedView')));
        column.append(el('strong', '', label), card);
        return column;
      }
      function draw(shape) {
        pair.replaceChildren(picture(uiText('Saved'), saved, shape), picture(uiText('drawing.yours'), mine, shape));
        texts.hidden = !pair.querySelector('figcaption');
        texts.setAttribute('aria-expanded', 'false');
      }
      // Full-size captions are useful when a drawing contains small labels, particularly on a phone.
      var texts = button(uiText('drawing.texts'), 'small', function () {
        var show = texts.getAttribute('aria-expanded') !== 'true';
        texts.setAttribute('aria-expanded', String(show));
        pair.querySelectorAll('figcaption').forEach(node => node.classList.toggle('sr-only', !show));
      });
      texts.setAttribute('aria-controls', pair.id);
      texts.append(root.XpedElearningIcons.icon('chevronDown', 15));
      var initial = saved && saved.svgMarkup === mine.svgMarkup && saved.svgMarkupMobile !== mine.svgMarkupMobile ? 'upright' : 'wide';
      if (saved?.svgMarkupMobile || mine.svgMarkupMobile) {
        view.body.append(segments(uiText('drawing.preview'), [
          ['wide', uiText('drawing.previewWide')], ['upright', uiText('drawing.previewUpright')],
        ], initial, draw));
      }
      draw(initial);
      var keep = button(saved ? uiText('drawing.keepSaved') : uiText('drawing.acceptRemoval'), 'primary', function () { view.box.close('saved'); });
      view.body.append(pair, texts, keep);
      if (saved) view.body.append(button(uiText('drawing.useMine'), '', function () { view.box.close('mine'); }));
      view.box.addEventListener('close', function () { resolve(view.box.returnValue); });
      view.box.showModal();
    });
  }

  /* Opens the editor in a dialog. Resolves with what onSave returned, or null when closed.
     options.onExisting (with versionLanguage): a new version in that language whose save finds one made in the
     meantime offers to open that one; the editor then resolves with { existing: true }. */
  function openEditor(options) {
    return new Promise(function (resolve) {
      var view = dialog(options.heading || uiText('drawing.edit'), true);
      var done = null;
      var made = editor(Object.assign({}, options, {
        onSave: async function (fields) { done = await options.onSave(fields); view.box.close(); },
        onCancel: function () { view.box.close(); },
        onRemove: options.onRemove ? async function () { if (await options.onRemove()) view.box.close(); } : null,
        onCopy: options.onCopy ? async function (fields) { done = await options.onCopy(fields); view.box.close(); } : null,
        onVersion: options.version ? async function (fields, changed) {
          // Opening another drawing closes this one: changes that are not saved yet go only after the author agrees.
          if (changed && options.version.confirm && !await options.version.confirm()) return;
          done = options.version.run(fields);
          view.box.close();
        } : null,
        // Closes the editor; the page opens the newest version of the drawing.
        onReload: options.reloadable ? function () { done = { reload: true }; view.box.close(); } : null,
        // The version made in the meantime opens instead; what the author made here is lost, so they agree first.
        onExisting: options.onExisting ? async function () {
          var label = options.versionLanguage === 'nl' ? uiText('drawing.openVersion.nl') : uiText('drawing.openVersion.de');
          if (!await ask(uiText('drawing.unsavedTitle'), uiText('drawing.unsavedOpenVersion'), label)) return;
          done = { existing: true };
          view.box.close();
        } : null,
      }));
      view.body.append(made.node);
      view.box.addEventListener('close', function () { made.destroy(); resolve(done); });
      view.box.showModal();
      made.focus();
    });
  }

  function card(drawing, folderName, onOpen, note) {
    var item = el('li', 'xd-card');
    var open = el('button', 'xd-card-open');
    open.type = 'button';
    var art = el('span', 'xd-card-art');
    if (typeof drawing.svgMarkup === 'string') paintCard(art, drawing);
    else if (drawing.id) showWhenSeen(art, drawing);
    var text = el('span', 'xd-card-text');
    text.append(el('strong', '', drawing.title), el('small', '', folderName || uiText('drawing.noFolder')));
    // A drawing that came from a course by itself names that course.
    if (drawing.fromCourse && drawing.fromCourse.title) {
      var source = el('small', 'xd-card-source', uiText('drawing.fromCourse', { title: drawing.fromCourse.title }));
      // A long course name is cut on the card; the whole name shows under the pointer.
      source.title = drawing.fromCourse.title;
      text.append(source);
    }
    // For example: the German version of the drawing on this step.
    if (note) text.append(el('small', 'xd-card-note', note));
    open.append(art, text);
    open.addEventListener('click', function () { onOpen(drawing); });
    item.append(open);
    return item;
  }

  /* Choosing a drawing from the library for a slide. Resolves with the drawing, or null.
     options.language: the section shown first, the course's language or the language a step gets a drawing for.
     options.linkedTo: the library drawing on the step; its version in that language comes first.
     options.withVersions: the chosen drawing also carries the code of its versions in other languages (`versions`). */
  function pick(options) {
    options = options || {};
    return new Promise(function (resolve) {
      var view = dialog(uiText('drawing.pickTitle'), true);
      var chosen = null;
      var status = el('p', 'xd-help', uiText('drawing.loading'));
      status.setAttribute('role', 'status');
      var search = el('input');
      search.type = 'search';
      search.placeholder = uiText('drawing.search');
      search.setAttribute('aria-label', uiText('drawing.search'));
      var searchBox = el('span', 'xd-search xd-pick-search');
      searchBox.append(search);
      var order = sections(options.language);
      var languageTabs = el('div', 'ac-segments xd-language-tabs');
      languageTabs.setAttribute('role', 'group');
      languageTabs.setAttribute('aria-label', uiText('drawing.languages'));
      var folders = el('div', 'ac-segments xd-folder-tabs');
      folders.setAttribute('role', 'group');
      folders.setAttribute('aria-label', uiText('drawing.fieldFolder'));
      var grid = el('ul', 'xd-grid');
      var head = el('div', 'xd-pick-head');
      head.append(languageTabs, searchBox);
      view.body.append(head, folders, status, grid);
      view.box.addEventListener('close', function () { resolve(chosen); });
      view.box.showModal();
      var data = null;
      var section = order[0];
      var folder = '*';
      function choose(picked) {
        grid.setAttribute('aria-busy', 'true');
        var linked = picked.linked || {};
        var others = options.withVersions ? Object.keys(linked).filter(function (lang) {
          return lang !== languageOf(picked) && data.drawings.some(function (item) { return item.id === linked[lang]; });
        }) : [];
        Promise.all([full(picked)].concat(others.map(function (lang) {
          var item = data.drawings.find(function (entry) { return entry.id === linked[lang]; });
          return full(item).then(function (drawing) { return [lang, drawing]; });
        }))).then(function (list) {
          chosen = Object.assign({}, list[0], { versions: {} });
          list.slice(1).forEach(function (pair) { chosen.versions[pair[0]] = pair[1]; });
          view.box.close();
        }, function () {
          grid.removeAttribute('aria-busy');
          status.hidden = false;
          status.textContent = uiText('drawing.loadFailed');
        });
      }
      function drawFolders() {
        var entries = [['*', uiText('drawing.all')]].concat(data.folders.filter(function (item) { return languageOf(item) === section; })
          .map(function (item) { return [item.id, item.name]; }));
        folders.replaceChildren.apply(folders, entries.map(function (entry) {
          var tab = el('button', '', entry[1]);
          tab.type = 'button';
          tab.setAttribute('aria-pressed', String(entry[0] === folder));
          tab.addEventListener('click', function () {
            folder = entry[0];
            folders.querySelectorAll('button').forEach(function (other) { other.setAttribute('aria-pressed', String(other === tab)); });
            show();
          });
          return tab;
        }));
      }
      function show() {
        var words = search.value.trim().toLowerCase();
        var names = {};
        data.folders.forEach(function (item) { names[item.id] = item.name; });
        var linked = data.drawings.find(function (item) { return item.id === options.linkedTo; });
        var version = linked && (linked.linked || {})[section];
        var list = data.drawings.filter(function (item) {
          return languageOf(item) === section && (folder === '*' || item.folder === folder || (folder === '' && !names[item.folder]))
            && (!words || item.title.toLowerCase().indexOf(words) !== -1);
        });
        // The version of the step's own drawing in this language leads.
        list.sort(function (a, b) { return (b.id === version) - (a.id === version); });
        grid.replaceChildren.apply(grid, list.map(function (item) {
          return card(item, names[item.folder], choose, item.id === version ? uiText('drawing.versionOfStep') : '');
        }));
        status.hidden = Boolean(list.length);
        status.textContent = uiText('drawing.emptySearch');
      }
      search.addEventListener('input', show);
      library.list().then(function (result) {
        data = result;
        order.forEach(function (lang) {
          var count = data.drawings.filter(function (item) { return languageOf(item) === lang; }).length;
          var tab = el('button', '');
          tab.type = 'button';
          tab.lang = lang;
          tab.dataset.language = lang;
          tab.setAttribute('aria-pressed', String(lang === section));
          tab.append(el('span', '', SECTION_NAMES[lang]), el('span', 'xd-tab-count', xped.i18n ? xped.i18n.number(count) : String(count)));
          tab.addEventListener('click', function () {
            section = lang;
            folder = '*';
            languageTabs.querySelectorAll('button').forEach(function (other) { other.setAttribute('aria-pressed', String(other === tab)); });
            drawFolders();
            show();
          });
          languageTabs.append(tab);
        });
        drawFolders();
        show();
        search.focus();
      }, function () { status.textContent = uiText('drawing.loadFailed'); });
      if (options.signal) options.signal.addEventListener('abort', function () { view.box.close(); });
    });
  }

  /* The version in `lang` of a library drawing, linked to it, to change its words. It opens as a copy of the drawing
     and is made when the author saves it; closing it makes nothing. A version that exists opens instead.
     Resolves with the saved version, or null. */
  function makeLinkedVersion(id, lang, heading) {
    return Promise.all([library.get(id), library.list()]).then(function (answers) {
      var source = answers[0];
      var folders = answers[1].folders.filter(function (item) { return languageOf(item) === lang; });
      var linkedId = (source.linked || {})[lang];
      var existing = linkedId && answers[1].drawings.find(function (item) { return item.id === linkedId; });
      if (existing) {
        return full(existing).then(function (drawing) {
          return openEditor({ heading: heading, drawing: drawing, folders: folders, onSave: function (fields) {
            return library.update(drawing.id, Object.assign({}, fields, { baseUpdatedAt: drawing.updatedAt })).then(function (saved) { return saved.drawing; });
          } });
        });
      }
      if (languageOf(source) === lang) {
        var same = new Error('same language');
        same.status = 400;
        throw same;
      }
      // The folder of the same name in that language, as the Academy's own folders have.
      var counterpart = source.folder ? source.folder + '-' + lang : '';
      return openEditor({
        heading: heading, openTexts: true, folders: folders, versionLanguage: lang, onExisting: true,
        drawing: { title: source.title, alt: source.alt, svgMarkup: source.svgMarkup, svgMarkupMobile: source.svgMarkupMobile || '',
          folder: folders.some(function (item) { return item.id === counterpart; }) ? counterpart : '' },
        onSave: function (fields) { return library.makeVersion(id, lang, fields).then(function (made) { return made.drawing; }); },
      }).then(function (saved) {
        // Someone made it in the meantime: that version opens.
        return saved && saved.existing ? makeLinkedVersion(id, lang, heading) : saved;
      });
    });
  }

  /* Keeping the drawing of a slide in the library. Resolves with the saved drawing, or null.
     origin ({ course, block }) names the slide, so the entry its drawing already got by itself becomes this one. */
  function keep(drawing, origin, lang) {
    var language = LANGUAGES.indexOf(lang) !== -1 ? lang : 'nl';
    return library.list().then(function (result) {
      var folders = result.folders.filter(function (item) { return languageOf(item) === language; });
      return openEditor({ heading: uiText('drawing.keepTitle'), drawing: drawing, folders: folders, onSave: function (fields) {
        var sent = Object.assign({}, fields, { language: language }, origin ? { fromSlide: origin } : {});
        return library.create(sent).then(function (saved) { return saved.drawing; });
      } });
    });
  }

  root.XpedDrawingStudio = { editor: editor, openEditor: openEditor, pick: pick, keep: keep, card: card, swatchButton: swatchButton,
    closePopover: closePopover, library: library, full: full, colourName: colourName, render: render,
    LANGUAGES: LANGUAGES, SECTION_NAMES: SECTION_NAMES, languageOf: languageOf, sections: sections, watchVersions: watchVersions,
    versionPending: versionPending, makeLinkedVersion: makeLinkedVersion, compareTranslations: compareTranslations };
})(window);
