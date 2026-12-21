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
    createFolder: function (name, lang, color) { return request('drawing-folders', 'POST', { name: name, language: lang || 'nl', color: color }); },
    renameFolder: function (id, name, color) { return request('drawing-folders/' + encodeURIComponent(id), 'PATCH', { name: name, color: color }); },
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
    // Let phone-only animations be visible in the gallery, too.
    var phone = drawing.isAnimated && drawing.svgMarkupMobile && !Colors.hasMotion(drawing.svgMarkup);
    var svg = render(phone ? drawing.svgMarkupMobile : drawing.svgMarkup, '');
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
    if (current.place) {
      root.removeEventListener('resize', current.place);
      doc.removeEventListener('scroll', current.place, true);
      xped.ux.clearLayoutStyles(current.node);
    }
    current.node.remove();
    current.anchor.setAttribute('aria-expanded', 'false');
    doc.removeEventListener('pointerdown', current.outside, true);
    if (current.anchor.isConnected) current.anchor.focus();
  }
  function palette(current, onPick) {
    var grid = el('div', 'xd-palette');
    Colors.PALETTE.forEach(function (entry) {
      var option = el('button', 'xd-swatch');
      option.type = 'button';
      option.setAttribute('aria-label', entry[language()]);
      option.title = entry[language()];
      option.setAttribute('aria-pressed', String(entry.hex === current));
      option.append(swatchDot(entry.hex));
      option.addEventListener('click', function () { onPick(entry.hex); });
      grid.append(option);
    });
    return grid;
  }
  function choose(anchor, current, onPick) {
    closePopover();
    var pop = el('div', 'xd-popover');
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', anchor.getAttribute('aria-label') || uiText('drawing.colours'));
    var grid = palette(current, function (hex) { closePopover(); onPick(hex); });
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
      event.stopPropagation();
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
    // Keep the palette available when the dialog is scrolled or nearly full.
    if (anchor.closest('.xd-editor, .ec-point') && pop.showPopover) {
      pop.setAttribute('popover', 'manual');
      pop.showPopover();
      openPopover.place = function () {
        var box = anchor.getBoundingClientRect();
        var width = Math.min(300, root.innerWidth - 24);
        var height = Math.min(pop.offsetHeight, root.innerHeight - 24);
        var top = box.bottom + height + 12 < root.innerHeight ? box.bottom + 5 : box.top - height - 5;
        xped.ux.setLayoutStyles(pop, {
          left: Math.max(12, Math.min(box.left, root.innerWidth - width - 12)) + 'px', width: width + 'px',
          top: Math.max(12, Math.min(top, root.innerHeight - height - 12)) + 'px',
        });
      };
      openPopover.place();
      root.addEventListener('resize', openPopover.place);
      doc.addEventListener('scroll', openPopover.place, true);
    }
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
  /* The most characters a drawing keeps, counted as the server stores it after cleaning. */
  function maxLength() { return root.XpedElearningModel.LIMITS.drawing; }
  function tooLong(markup) { return !!markup && blocks().drawingLength(markup) > maxLength(); }
  function number(value) { return xped.i18n ? xped.i18n.number(value) : String(value); }

  // Inspect a pasted answer once. Never keep the surrounding conversation.
  function notes(markup, shape, raw, styled) {
    var list = [];
    if (!markup) return list;
    var found = blocks().inspectDrawing(raw || markup, SHAPES[shape].width);
    if (!found.valid) return [uiText('drawing.invalid')];
    if (tooLong(markup)) list.push(uiText('drawing.tooLong', { count: number(blocks().drawingLength(markup)), max: number(maxLength()) }));
    var removed = found.removed.concat(styled && found.removed.indexOf('style') === -1 ? ['style'] : []);
    if (removed.length) list.push(uiText('drawing.codeRemoved', { parts: removed.join(', ') }));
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

  // Each editable word group is a real text node. The same order is used in the clean
  // source and on screen, also for the words on either side of a styled tspan.
  function textRuns(svg) {
    var runs = [];
    function read(part) {
      if (!part.firstChild) part.append(part.ownerDocument.createTextNode(''));
      part.childNodes.forEach(function (child) {
        if (child.nodeType === 3 && (child.data.trim() || part.childNodes.length === 1)) runs.push(child);
        else if (child.localName === 'tspan') read(child);
      });
    }
    svg.querySelectorAll('text').forEach(function (part) {
      if (!part.closest('defs, clipPath, mask, animate, animateTransform')) read(part);
    });
    return runs;
  }
  function wrapRun(run) {
    var host = run.parentNode;
    var span = host.ownerDocument.createElementNS(host.namespaceURI, 'tspan');
    host.insertBefore(span, run);
    span.append(run);
    return span;
  }
  function textStyle(run, name, value) {
    var host = run.parentNode;
    if (name === 'text-anchor') {
      // Anchoring works on a line, starting at an absolute position.
      host = host.closest('text, tspan[x], tspan[y]');
    } else if (host.querySelector('tspan')) {
      // Styling the parent would also restyle its other words, including relative sizes.
      host = wrapRun(run);
    }
    host.setAttribute(name, value);
  }
  // An underline on a mixed line also draws through its children. Before turning it off
  // for one word group, give the other groups their own underline in the same position.
  function separateUnderline(words, index) {
    var shared;
    for (var host = words[index].parentElement; host && host.matches('text, tspan'); host = host.parentElement) {
      if (host.getAttribute('text-decoration') === 'underline' && host.querySelector('tspan')) {
        host.removeAttribute('text-decoration');
        shared = host;
      }
    }
    if (shared) words.forEach(function (word, other) {
      if (other !== index && shared.contains(word)) textStyle(word, 'text-decoration', 'underline');
    });
  }
  function textBox(run) {
    // On SVG text a DOM Range can be measured against the baseline, even when
    // the glyphs have been scaled. Prefer the actual transformed text/tspan.
    // Mixed lines still need a range for words on either side of another tspan.
    if (run.parentNode.childNodes.length === 1) return run.parentNode.getBoundingClientRect();
    var range = doc.createRange();
    range.selectNodeContents(run);
    return range.getBoundingClientRect();
  }
  function clickedRun(runs, event) {
    var target = event.target;
    // The text before and after a tspan have the same event target.
    var index = runs.findIndex(function (run) {
      if (run.parentNode !== target) return false;
      var box = textBox(run);
      return event.clientX >= box.left && event.clientX <= box.right && event.clientY >= box.top && event.clientY <= box.bottom;
    });
    if (index < 0) index = runs.findIndex(function (run) { return target.contains(run); });
    return index;
  }
  // An author can start on the slide itself. The inspector remains available
  // for keyboard access and for very small words.
  function editOnCanvas(stage, svg, open) {
    if (!svg) {
      stage.classList.add('xd-new-art');
      var create = button(uiText('drawing.studio.add'), 'primary', function (event) {
        event.stopPropagation();
        open({});
      });
      create.prepend(root.XpedElearningIcons.icon('image', 20));
      stage.append(create, el('p', '', uiText('drawing.studio.editorHelp')));
      return;
    }
    svg.classList.add('xd-editable-words');
    svg.addEventListener('click', function (event) {
      if (!event.target.closest('text')) return;
      var index = clickedRun(textRuns(svg), event);
      if (index < 0) return;
      event.stopPropagation();
      open({ textIndex: index });
    });
  }
  function measureText(svg, runs, shape) {
    // Convert back out of the editor's zoom. A group can be rotated or scaled
    // independently and each tspan can inherit its font size or use em.
    var matrix = svg.getScreenCTM();
    var box = svg.viewBox.baseVal;
    var width = box.width || parseFloat(svg.getAttribute('width')) || SHAPES[shape].width;
    var factor = SHAPES[shape].width / width;
    if (!matrix || !(matrix.a * matrix.d - matrix.b * matrix.c)) return [];
    var inverse = matrix.inverse();
    return runs.map(function (run, index) {
      var host = run.parentNode;
      var relative = inverse.multiply(host.getScreenCTM());
      var scale = Math.hypot(relative.c, relative.d) * factor;
      var style = getComputedStyle(host);
      var size = parseFloat(style.fontSize) * scale;
      return { index: index, run: run, box: textBox(run), size: size, scale: scale, italic: style.fontStyle === 'italic' };
    });
  }
  function layoutRisks(svg, sizes) {
    var clipped = new Set(), overlaps = new Set();
    var frame = svg.getBoundingClientRect();
    var visible = sizes.filter(function (item) { return item.box.width && item.run.data.trim(); });
    visible.sort(function (a, b) { return a.box.left - b.box.left; });
    visible.forEach(function (item, i) {
      var rect = item.box;
      if (rect.left < frame.left - 0.5 || rect.right > frame.right + 0.5 ||
          rect.top < frame.top - 0.5 || rect.bottom > frame.bottom + 0.5) clipped.add(item.run);
      // Avoid noisy warnings about adjacent letters that share a baseline.
      for (var j = i + 1; j < visible.length && visible[j].box.left < rect.right - 0.5; j++) {
        var next = visible[j], other = next.box;
        if (Math.min(rect.bottom, other.bottom) - Math.max(rect.top, other.top) < 0.12 * Math.min(rect.height, other.height)) continue;
        var line = item.run.parentNode.closest('text');
        if (line === next.run.parentNode.closest('text')) {
          if (Math.abs(rect.bottom - other.bottom) < 1 && rect.right - other.left < 2) continue;
          // Italic glyph boxes can overhang the next word even on an automatically laid-out line.
          if ((item.italic || next.italic) && !line.querySelector('tspan:is([x],[y],[dx],[dy],[transform],[letter-spacing])')) continue;
        }
        overlaps.add(item.run);
        overlaps.add(next.run);
        if (overlaps.size >= 4) break;
      }
    });
    var warnings = [];
    function warn(set, format) {
      if (!set.size) return;
      var words = Array.from(set).slice(0, 4).map(function (node) { return node.data.trim().slice(0, 32); });
      warnings.push(format({ text: words.join(' · ') }));
    }
    warn(clipped, values => uiText('drawing.studio.clipRisk', values));
    warn(overlaps, values => uiText('drawing.studio.overlapRisk', values));
    return warnings;
  }
  function serialise(svg) { return new XMLSerializer().serializeToString(svg); }

  // Only ids are remembered on this device. The library supplies recent folders to
  // start with, and also the current names and colours when another author edits one.
  function recentFolders(options, lang, folder) {
    var key, personal = [];
    try {
      var user = xped.bootstrap.getAuth().currentUser;
      if (user) {
        key = 'xped.recent-drawing-folders.' + user.uid + '.' + lang;
        var stored = JSON.parse(root.localStorage.getItem(key));
        if (Array.isArray(stored)) personal = stored;
      }
    } catch (_) { /* Quota or storage disabled. */ }
    var folders = options.folders || [];
    var order = Array.from(new Set([folder.value, ...personal, ...(options.recentFolders || []), ...folders.map(item => item.id)]));
    var sorted = order.map(id => folders.find(item => item.id === id)).filter(Boolean);
    var wrap = el('div', 'xd-folder-choice');
    var group = el('div', 'xd-folder-list');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', uiText('drawing.fieldFolder'));
    var buttons = [];
    function showSelection() {
      buttons.forEach(function (item, index) {
        var chosen = item.dataset.id === folder.value;
        item.setAttribute('aria-pressed', String(chosen));
        item.hidden = !expanded && !chosen && index >= 3 && !!item.dataset.id;
      });
    }
    var expanded = false;
    var fallback = options.automatic || { name: uiText('drawing.noFolder') };
    var entries = options.automatic ? [fallback].concat(sorted) : sorted.concat(fallback);
    entries.forEach(function (item) {
      var pick = button(item.name, 'small', function () {
        folder.value = item.id || '';
        showSelection();
      });
      if (item.id || options.automatic) pick.prepend(root.Xped.dom.folderIcon(item.id || item.autoId, item.color));
      pick.dataset.id = item.id || '';
      buttons.push(pick);
      group.append(pick);
    });
    var head = el('div', 'xd-preview-head');
    head.append(el('h4', '', uiText('drawing.fieldFolder')));
    if (options.automatic ? entries.length > 3 : sorted.length > 3) {
      var toggle = button('', 'small xd-more-folders', function () {
        expanded = !expanded;
        updateToggle();
        showSelection();
      });
      function updateToggle() {
        toggle.textContent = expanded ? uiText('drawing.flow.fewer') : uiText('drawing.flow.allFolders');
        toggle.append(root.XpedElearningIcons.icon(expanded ? 'chevronUp' : 'chevronDown', 15));
        toggle.setAttribute('aria-expanded', String(expanded));
      }
      updateToggle();
      head.append(toggle);
    }
    showSelection();
    wrap.append(head, group);
    wrap.hidden = !sorted.length && !options.automatic;
    return {
      node: wrap,
      remember: function () {
        if (!key || !folder.value) return;
        try {
          root.localStorage.setItem(key, JSON.stringify(Array.from(new Set([folder.value, ...personal])).slice(0, 3)));
        } catch (_) { /* The drawing is already safe. */ }
      },
    };
  }

  function slideSaveProblem(code) {
    if (code === 'drawing_copy_full') return uiText('drawing.retentionFull');
    if (code === 'drawing_copy_failed') return uiText('drawing.auto.copyFailed');
    return uiText('drawing.auto.slideFailed');
  }
  // Only existing artwork is saved while editing. A new drawing is still a draft
  // until the author finishes the creation flow. One write at a time keeps the
  // optimistic version check meaningful even on a slow connection.
  function watchArtwork(options, fields, valid, conflict) {
    var slide = options.mode === 'block';
    var line = el('div', 'xd-autosave');
    var label = el('span', 'xd-save-status');
    label.setAttribute('role', 'status');
    var retry = button(uiText('drawing.retry'), 'small xd-save-retry', flush);
    var saved = JSON.stringify(fields());
    var observed = saved;
    var timer, writing, stopped = false;
    var publishing = false;
    var baseUpdatedAt = options.originalUpdatedAt;
    var readingOriginal;
    line.append(label, retry);

    function status(message, tone, repeat) {
      label.textContent = message;
      line.dataset.tone = tone;
      retry.hidden = !repeat;
    }
    function idle() {
      status(slide ? uiText('drawing.auto.slide') : uiText('drawing.auto.library'), 'idle');
    }
    function changed() {
      var current = valid() ? JSON.stringify(fields()) : null;
      if (stopped || observed === current) return;
      observed = current;
      clearTimeout(timer);
      if (!current) status(uiText('drawing.auto.incomplete'), 'warning');
      else if (!writing && saved === current) idle();
      else if (conflict.hidden) {
        status(uiText('drawing.auto.saving'), 'busy');
        timer = setTimeout(flush, 650);
      }
    }
    async function flush() {
      clearTimeout(timer);
      while (writing) if (!await writing) return false;
      if (stopped || !valid() || !conflict.hidden) return false;
      var data = fields();
      var snapshot = JSON.stringify(data);
      if (saved === snapshot) return true;
      status(uiText('drawing.auto.saving'), 'busy');
      // Older slides predate the original's revision. Capture their first
      // verified baseline with the first edit, even if the lookup was slow.
      writing = Promise.resolve(Number.isFinite(baseUpdatedAt) ? null : readingOriginal).then(function () {
        return options.onAutoSave(data, baseUpdatedAt);
      }).then(function () {
        saved = snapshot;
        // A newer change or incomplete draft is still on screen.
        if (observed === snapshot) status(slide ? uiText('drawing.auto.slideSaved') : uiText('drawing.auto.librarySaved'), 'saved');
        return true;
      }).catch(function (failure) {
        // One destination may have succeeded. Even a change back to the
        // previous value needs a write in that case.
        saved = null;
        if (failure.code === 'drawing_changed') {
          conflict.hidden = false;
          status(uiText('drawing.auto.conflict'), 'warning');
        } else {
          status(slide ? slideSaveProblem(failure.code) : uiText('drawing.auto.libraryFailed'), 'warning', true);
        }
        return false;
      }).finally(function () { writing = null; });
      return writing;
    }

    if (options.originalId) {
      var update = button(uiText('drawing.auto.update'), 'small xd-update-original', publish);
      line.append(update);
      var original;
      function readOriginal() {
        update.disabled = true;
        readingOriginal = library.get(options.originalId).then(function (entry) {
          if (entry.deletedAt || languageOf(entry) !== options.language) {
            update.hidden = true;
            status(uiText('drawing.auto.unavailable'), 'warning');
            return;
          }
          // Reopening, or recovering from a failed lookup, must never silently
          // rebase the slide onto a colleague's newer artwork. A legacy slide
          // can establish its baseline only from an exact, unmodified match.
          var source = options.drawing;
          if (!Number.isFinite(baseUpdatedAt) && source.svgMarkup === entry.svgMarkup &&
              (source.svgMarkupMobile || '') === (entry.svgMarkupMobile || '') &&
              ['trigger', 'loop', 'delay', 'duration'].every(key => source.motion?.[key] === entry.motion?.[key])) {
            baseUpdatedAt = entry.updatedAt || 0;
          }
          original = entry;
        }).catch(function () { status(uiText('drawing.auto.unavailable'), 'warning'); })
          .finally(function () { update.disabled = false; });
      }
      readOriginal();
      async function publish() {
        if (!original) { readOriginal(); return; }
        if (publishing || !valid()) return;
        var title = uiText('drawing.auto.update');
        if (!await ask(title, uiText('drawing.auto.confirm', { title: original.title }), title)) return;
        publishing = update.disabled = true;
        try {
          if (!await flush() || saved !== JSON.stringify(fields())) return;
          if (!Number.isFinite(baseUpdatedAt) || baseUpdatedAt !== (original.updatedAt || 0)) {
            status(uiText('drawing.auto.originalChanged'), 'warning');
            update.hidden = true;
            return;
          }
          status(uiText('drawing.auto.updating'), 'busy');
          var result = await library.update(original.id, Object.assign({}, fields(), {
            replaceOriginal: true, baseUpdatedAt: baseUpdatedAt, language: options.language,
          }));
          original = result.drawing;
          baseUpdatedAt = original.updatedAt;
          if (options.onOriginalUpdated && !await options.onOriginalUpdated(baseUpdatedAt)) {
            status(uiText('drawing.auto.revisionFailed'), 'warning');
            return;
          }
          status(uiText('drawing.auto.updated'), 'saved');
        } catch (failure) {
          var unavailable = failure.status === 404 || failure.status === 409;
          status(unavailable ? uiText('drawing.auto.originalChanged') : uiText('drawing.auto.updateFailed'), 'warning');
          if (unavailable) update.hidden = true;
        } finally { publishing = update.disabled = false; }
      }
    }
    function beforeLeave(event) {
      if (writing || publishing || observed !== saved) {
        event.preventDefault();
        event.returnValue = true;
      }
    }
    idle();
    root.addEventListener('beforeunload', beforeLeave);
    return {
      node: line, changed: changed, flush: flush,
      dirty: function () { return observed !== saved; },
      busy: function () { return !!writing || publishing; },
      destroy: function () {
        stopped = true;
        clearTimeout(timer);
        root.removeEventListener('beforeunload', beforeLeave);
      },
    };
  }

  /* ---- The editor ----
     options: drawing (title, folder, alt, svgMarkup, svgMarkupMobile), folders, mode ('library' or 'block'),
     onSave(fields) returning a promise, onRemove, onCopy, onCancel. */
  function editor(options) {
    var drawing = Object.assign({ title: '', folder: '', alt: '', svgMarkup: '', svgMarkupMobile: '' }, options.drawing || {});
    var block = options.mode === 'block';
    var state = { wide: drawing.svgMarkup || '', upright: drawing.svgMarkupMobile || '', preview: 'wide' };
    var tracks = {};
    function plays(shape) {
      if (tracks[shape]?.source !== state[shape]) {
        tracks[shape] = { source: state[shape], playable: Colors.hasMotion(state[shape]) };
      }
      return tracks[shape].playable;
    }
    var creating = !state.wide;
    var lang = options.versionLanguage || options.language || drawing.language || language();
    var icon = root.XpedElearningIcons.icon;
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
    var folder = el(creating ? 'input' : 'select');
    if (!creating) {
      folder.append(new Option(uiText('drawing.noFolder'), ''));
      (options.folders || []).forEach(item => folder.append(new Option(item.name, item.id)));
    }
    folder.value = (options.folders || []).some(function (item) { return item.id === drawing.folder; }) ? drawing.folder : '';
    var alt = el('textarea');
    alt.rows = 2;
    alt.maxLength = 400;
    alt.value = drawing.alt;
    var recent;
    if (!block || creating) {
      var naming = el('div', 'xd-naming');
      naming.append(field(uiText('drawing.fieldTitle'), title));
      if (block) {
        title.placeholder = uiText('drawing.flow.autoTitle');
        var savingPlace = el('p', 'xd-help', uiText('drawing.flow.storage'));
        naming.append(savingPlace);
        library.list().then(function (result) {
          if (!form.isConnected) return;
          var autoId = lang === 'de' ? 'map_uit-cursussen-de' : 'map_uit-cursussen';
          var auto = result.folders.find(item => item.id === autoId);
          recent = recentFolders({
            automatic: { name: auto?.name || uiText('drawing.flow.fromCourses'), autoId: autoId, color: auto?.color },
            folders: result.folders.filter(item => languageOf(item) === lang && item.id !== autoId),
            recentFolders: result.drawings.filter(item => item.folder && languageOf(item) === lang)
              .sort((a, b) => b.updatedAt - a.updatedAt).map(item => item.folder),
          }, lang, folder);
          naming.insertBefore(recent.node, savingPlace);
        }).catch(function (failure) {
          // A course collaborator may not have library access. The automatic folder still works.
          if (failure.status !== 403) savingPlace.textContent = uiText('drawing.flow.folderFallback');
        });
      } else if (creating) {
        recent = recentFolders(options, lang, folder);
        naming.append(recent.node);
      } else {
        naming.append(field(uiText('drawing.fieldFolder'), folder));
        left.append(naming);
      }
    }

    // Both entrances start in the same composer. Existing artwork opens directly on the preview.
    var starting = el('div', 'xd-start');
    function route(label, symbol, handler) {
      var entry = button(label, 'small', handler);
      entry.prepend(icon(symbol, 16));
      starting.append(entry);
    }
    if (options.onPick) route(uiText('drawing.pick'), 'image', async function () {
      if (await options.onPick()) options.onCancel();
    });
    if (!block) route(uiText('drawing.studio.startWithCopy'), 'copy', async function () {
      var item = await pick({ language: lang });
      if (!item || !form.isConnected) return;
      title.value = uiText('drawing.copyName', { title: item.title }).slice(0, 80);
      alt.value = item.alt || '';
      raw.wide = raw.upright = problems.wide = problems.upright = '';
      warnings.wide = warnings.upright = [];
      drawing.motion = item.motion;
      state.wide = item.svgMarkup;
      state.upright = item.svgMarkupMobile || '';
      chooseKind(plays('wide') || plays('upright'));
      setPreview('wide');
      showStep(2);
      title.focus();
    });

    var step1 = el(creating ? 'section' : 'details', 'xd-step xd-compose');
    var step2 = el(creating ? 'section' : 'details', 'xd-step xd-paste');
    var subject = el('textarea');
    subject.rows = creating ? 4 : 2;
    subject.value = options.subject || '';
    var instruction = el('pre', 'xd-prompt');
    instruction.tabIndex = 0;
    instruction.setAttribute('role', 'region');
    instruction.setAttribute('aria-label', uiText('drawing.showPrompt'));
    // Choosing another prompt does not consent to overwriting an animated original.
    var protectMotion = plays('wide') || plays('upright');
    var animation = options.start === 'animation' || protectMotion;
    var templates = {};
    var promptVersion = 0;
    var copied = el('p', 'xd-help');
    copied.setAttribute('role', 'status');
    function promptText(repair) {
      return Colors.prompt({ subject: subject.value, upright: active() === 'upright', lang: lang,
        animation: animation || (repair && motionMissing()), prompts: templates, repair: repair });
    }
    function refreshPrompt() {
      instruction.textContent = promptText(false);
    }
    // Read through on copy so an administrator's change reaches an already open editor.
    // The global API only receives a GET. The topic and reply stay in this dialog.
    async function loadPrompts() {
      var version = ++promptVersion;
      var response = await request('drawing-prompts');
      if (version === promptVersion) {
        templates = response.prompts;
        refreshPrompt();
      }
    }
    subject.addEventListener('input', function () { copied.textContent = ''; refreshPrompt(); });
    var kind = segments(uiText('drawing.studio.whatToMake'), [['drawing', uiText('drawing.studio.image')],
      ['animation', uiText('drawing.studio.animation')]], animation ? 'animation' : 'drawing', function (value) {
      chooseKind(value === 'animation');
      showStatus();
      showLength();
      measure();
    });
    kind.classList.add('xd-kind');
    kind.querySelector('[data-value=drawing]').prepend(icon('image', 20));
    kind.querySelector('[data-value=animation]').prepend(icon('play', 20));
    var topic = field('', subject);
    function chooseKind(animated) {
      animation = animated;
      kind.querySelectorAll('button').forEach(function (item) {
        item.setAttribute('aria-pressed', String((item.dataset.value === 'animation') === animated));
      });
      topic.querySelector('label').textContent = animated ? uiText('drawing.flow.subjectMotion') : uiText('drawing.subject');
      subject.placeholder = animated ? uiText('drawing.flow.motionHint') : uiText('drawing.subjectHint');
      copied.textContent = '';
      refreshPrompt();
    }

    var copyPrompt = button(uiText('drawing.copyPrompt'), 'primary', function () { copyInstruction(false); });
    copyPrompt.prepend(icon('copy', 17));
    var promptBox = el('details', 'xd-prompt-box');
    promptBox.append(el('summary', '', uiText('drawing.showPrompt')), instruction);
    var format = el('span', 'xd-help');
    format.setAttribute('aria-label', uiText('drawing.shape'));
    var promptType = el('div', 'xd-prompt-type');
    promptType.append(el('h3', '', uiText('drawing.studio.whatToMake')), kind);
    var promptBody = el('div', 'xd-step-body');
    var promptActions = el('div', 'xd-row');
    promptActions.append(copyPrompt, format);
    promptBody.append(promptType, topic, promptActions, copied);
    var instructions = el('aside', 'xd-hand-off');
    var tip = el('p', 'xd-example-tip');
    tip.append(el('strong', '', uiText('drawing.flow.tipLabel')), ' ', uiText('drawing.flow.tip'));
    if (creating) {
      instructions.append(el('h3', '', uiText('drawing.flow.ai')));
      var directions = el('ol');
      directions.append(el('li', '', uiText('drawing.flow.copy')),
        el('li', '', uiText('drawing.flow.ask')), el('li', '', uiText('drawing.flow.answer')));
      instructions.append(directions, tip, promptBox);
      step1.append(promptBody, instructions);
    } else {
      promptBody.append(el('p', 'xd-help', uiText('drawing.step1Help')), tip, promptBox);
      step1.append(el('summary', '', uiText('drawing.step1')), promptBody);
    }

    var pasteBody = el('div', 'xd-step-body');
    var code = el('textarea', 'xd-code');
    code.rows = 4;
    code.placeholder = uiText('drawing.studio.pasteHint');
    code.spellcheck = false;
    code.setAttribute('autocomplete', 'off');
    var codeStatus = el('p', 'xd-code-status');
    codeStatus.setAttribute('role', 'status');
    var check = button(uiText('drawing.studio.checkPaste'), 'small', function () {
      if (!creating) step1.open = step2.open = false;
      stage.focus();
      stage.scrollIntoView({ block: 'center' });
    });
    var statusRow = el('div', 'xd-row');
    statusRow.append(codeStatus, check);
    var repair = el('div', 'xd-repair');
    var recovery = el('p', 'xd-help');
    recovery.setAttribute('role', 'status');
    var manual = el('pre', 'xd-manual');
    manual.hidden = true;
    var correct = button(uiText('drawing.flow.fix'), 'small', function () { copyInstruction(true); });
    correct.prepend(icon('copy', 15));
    var keepStill = button(uiText('drawing.flow.keep'), 'small', function () {
      // The author accepts the still. Remove inert tracks so there is no misleading replay button.
      ['wide', 'upright'].forEach(function (shape) {
        if (!state[shape]) return;
        var doc = parse(state[shape]);
        doc.querySelectorAll('animate, animateTransform').forEach(node => node.remove());
        state[shape] = serialise(doc.documentElement);
      });
      protectMotion = false;
      chooseKind(false);
      setPreview(active());
      code.focus();
    });
    var repairActions = el('div', 'xd-row');
    repairActions.append(correct, keepStill);
    repair.append(recovery, repairActions, manual);
    var codeField = field(uiText('drawing.codeLabel'), code);
    var pasteHint = el('p', 'xd-help', uiText('drawing.step2Help'));
    pasteHint.setAttribute('role', 'status');
    pasteBody.append(pasteHint, codeField, statusRow, repair);
    if (!creating) step2.append(el('summary', '', uiText('drawing.step2')));
    step2.append(pasteBody);
    if (creating) {
      left.append(step2);
      if (naming) left.append(naming);
    } else left.append(step1, step2);
    left.append(field(uiText('drawing.fieldAlt'), alt, uiText('drawing.fieldAltHelp')));

    var flow = el('div', 'xd-flow');
    var first = button(uiText('drawing.flow.first'), '', function () { showStep(1); });
    var second = button(uiText('drawing.flow.second'), '', function () { showStep(2); });
    flow.append(first, second);
    var next = button(uiText('drawing.flow.skip'), '', function () { showStep(2); });
    next.append(icon('arrowRight', 16));
    var back = button(uiText('drawing.flow.back'), 'xd-back', function () { showStep(1); });
    back.prepend(icon('arrowLeft', 16));
    function showStep(number, initial) {
      var intro = number === 1;
      form.dataset.step = String(number);
      first.setAttribute('aria-current', intro ? 'step' : 'false');
      second.setAttribute('aria-current', intro ? 'false' : 'step');
      step1.hidden = next.hidden = !intro;
      columns.hidden = back.hidden = save.hidden = intro;
      error.hidden = true;
      if (initial) return;
      var body = form.closest('.el-dialog-body');
      if (body) body.scrollTop = 0;
      (intro ? subject : code).focus({ preventScroll: true });
    }

    async function copyInstruction(repairing) {
      var action = repairing ? correct : copyPrompt;
      var info = repairing ? recovery : copied;
      if (creating && !repairing && !subject.value.trim()) {
        copied.textContent = uiText('drawing.flow.topicNeeded');
        subject.focus();
        return;
      }
      action.disabled = true;
      var text;
      var ready = loadPrompts().then(function () { text = promptText(repairing); return text; });
      try {
        // WebKit requires a clipboard operation in the original click, before a network round trip.
        if (root.ClipboardItem && navigator.clipboard?.write) {
          var blob = ready.then(value => new Blob([value], { type: 'text/plain' }));
          await Promise.all([blob, navigator.clipboard.write([new root.ClipboardItem({ 'text/plain': blob })])]);
        } else {
          await ready;
          await navigator.clipboard.writeText(text);
        }
        if (!form.isConnected) return;
        if (repairing) {
          recovery.textContent = uiText('drawing.flow.repairCopied');
          manual.hidden = true;
          return;
        }
        pasteHint.textContent = uiText('drawing.studio.nextStep');
        if (creating) showStep(2);
        else {
          step1.open = false;
          step2.open = true;
          code.focus();
        }
      } catch (_) {
        await ready.catch(function () {});
        if (!form.isConnected) return;
        if (!text) {
          info.textContent = uiText('drawing.flow.unavailable');
          return;
        }
        if (repairing) {
          manual.textContent = text;
          manual.hidden = false;
        } else {
          promptBox.open = true;
          next.replaceChildren(uiText('drawing.flow.continue'), icon('arrowRight', 16));
        }
        info.textContent = uiText('drawing.studio.copyByHand');
        var range = doc.createRange();
        range.selectNodeContents(repairing ? manual : instruction);
        root.getSelection().removeAllRanges();
        root.getSelection().addRange(range);
        (repairing ? manual : instruction).scrollIntoView({ block: 'nearest' });
      } finally { action.disabled = false; }
    }

    // Keep an invalid draft on its own tab until corrected, including a phone version.
    var problems = { wide: '', upright: '' };
    var raw = { wide: '', upright: '' };
    var warnings = { wide: [], upright: [] };
    function motionMissing() {
      return (creating ? animation : protectMotion) && !!state.wide && !plays('wide') && !plays('upright');
    }
    function showStatus() {
      var current = state[active()];
      var problem = problems[active()];
      var inert = motionMissing();
      check.textContent = plays(active()) ? uiText('drawing.flow.view') : uiText('drawing.studio.checkPaste');
      check.hidden = !current || tooLong(current) || inert;
      codeStatus.dataset.state = problem || inert ? 'bad' : (current ? 'ok' : '');
      code.setAttribute('aria-invalid', String(!!problem));
      repair.hidden = !problem && !inert && !warnings[active()].length;
      keepStill.hidden = !inert || !!problem;
      recovery.textContent = '';
      manual.hidden = true;
      if (inert && !problem) codeStatus.textContent = uiText('drawing.studio.missingMotion');
      else if (current) codeStatus.textContent = plays(active()) ? uiText('drawing.flow.animated') : uiText('drawing.codeFound');
      else if (!problem) codeStatus.textContent = '';
      else if (problem === 'empty') codeStatus.textContent = uiText('drawing.studio.nothingVisible');
      else if (problem === 'cut') codeStatus.textContent = uiText('drawing.codeCut');
      else if (problem === 'several') codeStatus.textContent = uiText('drawing.flow.multiple');
      else if (typeof problem === 'number') codeStatus.textContent = uiText('drawing.codeBroken', { line: problem });
      else codeStatus.textContent = uiText('drawing.codeMissing');
    }
    function brokenLine(markup) {
      var parsed = new DOMParser().parseFromString(markup, 'image/svg+xml');
      var error = parsed.getElementsByTagName('parsererror')[0];
      var line = error && /line\s+(\d+)/i.exec(error.textContent || '');
      return line ? Number(line[1]) : 0;
    }
    function readCode(tidy) {
      error.hidden = true;
      var pasted = code.value;
      var answer = Colors.extractSvg(pasted);
      var extracted = answer.replace(STYLE, '');
      var clean = extracted ? blocks().cleanDrawing(extracted) : '';
      var parsed = clean && parse(clean);
      var empty = parsed && !shapesOf(parsed.documentElement).some(function (node) { return !/^(g|svg)$/.test(node.localName); });
      state[active()] = empty ? '' : clean;
      // Remember both a requested animation and any playable replacement across edits
      // and tab changes. Autosave may resume after a repair or an explicit still choice.
      if (!creating && (animation || plays(active()))) protectMotion = true;
      raw[active()] = !state[active()] && pasted.trim() ? pasted : '';
      problems[active()] = !raw[active()] ? '' : empty ? 'empty' : extracted ? (brokenLine(extracted) || 'missing') : Colors.pasteProblem(pasted);
      warnings[active()] = notes(state[active()], active(), extracted, answer !== extracted);
      if (tidy && state[active()]) code.value = clean;
      if (active() === 'wide' && state.wide && parsed) {
        var heading = parsed.querySelector('title');
        if (!block && heading && !title.value.trim()) title.value = heading.textContent.trim().slice(0, 80);
        var described = parsed.querySelector('desc');
        if (described && !alt.value.trim()) alt.value = described.textContent.trim().slice(0, 400);
      }
      undo[active()] = null;
      draw();
    }
    code.addEventListener('input', function (event) { readCode(/^insertFrom(Paste|Drop)$/.test(event.inputType || '')); });
    // Do not replace the preview on blur. The author may be clicking a word in it.
    code.addEventListener('change', function () { if (state[active()]) code.value = state[active()]; });

    // One output switch controls the prompt, paste field, preview and minimum together.
    var previewTabs = segments(uiText('drawing.preview'), [['wide', uiText('drawing.previewWide')], ['upright', uiText('drawing.previewUpright')]], 'wide', setPreview);
    previewTabs.querySelector('[data-value=wide]').prepend(icon('monitor', 16));
    previewTabs.querySelector('[data-value=upright]').prepend(icon('phone', 16));
    var previewHead = el('div', 'xd-preview-head');
    previewHead.append(el('h3', '', state.wide ? uiText('drawing.studio.viewDrawing') : uiText('drawing.flow.preview')), previewTabs);
    var stage = el('div', 'xd-stage');
    stage.tabIndex = -1;
    stage.setAttribute('aria-label', uiText('drawing.preview'));
    var pickBox = el('div', 'xd-pick-box');
    var inline = el('input', 'xd-inline-text');
    inline.type = 'text';
    inline.setAttribute('aria-label', uiText('drawing.studio.editWord'));
    var noteList = el('ul', 'xd-notes');
    noteList.setAttribute('role', 'status');
    var palette = el('section', 'xd-palette-panel');
    var picked = el('section', 'xd-picked');
    picked.setAttribute('aria-label', uiText('drawing.picked'));
    var texts = el('details', 'xd-texts');
    texts.open = !!options.openTexts;
    var help = el('p', 'xd-help');
    var guide = el('p', 'xd-help xd-ready', uiText('drawing.studio.checkHelp', { action: block ? uiText('drawing.apply') : uiText('drawing.save') }));
    var ownPhone = button(uiText('drawing.studio.ownPhone'), 'small', function () {
      change(state.wide);
      help.textContent = uiText('drawing.studio.phoneCopy');
      stage.focus();
    });
    var playback;
    var replay = button(uiText('drawing.studio.playAgain'), 'small', function () {
      if (playback) playback.replay();
      else if (svg) svg.setCurrentTime(0);
    });
    replay.prepend(icon('play', 16));
    var hints = el('div', 'xd-row');
    hints.append(help, replay, ownPhone);
    var minimums = { wide: SHAPES.wide.needed, upright: SHAPES.upright.needed };
    var undo = { wide: null, upright: null };
    var pending = null;
    var source, svg, runs, rendered, inputs, edges;
    var readability = el('section', 'xd-readability');
    var min = el('input');
    min.type = 'number';
    min.min = '1';
    min.step = '1';
    min.required = true;
    min.addEventListener('input', function () {
      if (min.validity.valid) minimums[active()] = min.valueAsNumber;
      measure();
    });
    min.addEventListener('change', function () {
      if (!min.validity.valid) { min.value = minimums[active()]; measure(); }
    });
    var minField = field('', min, ' ');
    var smallest = el('div', 'xd-smallest');
    smallest.setAttribute('role', 'status');
    var enlarge = button(uiText('drawing.studio.enlarge'), 'small', function () {
      var draft = source.cloneNode(true);
      var draftRuns = textRuns(draft);
      var targetSize = minimums[active()];
      measureText(svg, rendered, active()).forEach(function (item) {
        if (item.scale > 0 && item.size < targetSize - 0.001 && item.run.data.trim()) {
          textStyle(draftRuns[item.index], 'font-size', Number((targetSize / item.scale).toFixed(4)));
        }
      });
      pending = serialise(draft);
      draw();
      (apply.disabled ? cancelResize : apply).focus();
    });
    var apply = button(uiText('drawing.studio.resizeApply'), 'primary small xd-resize-apply', function () {
      undo[active()] = state[active()];
      var resized = pending;
      pending = null;
      change(resized, true);
      revert.focus();
    });
    var cancelResize = button(uiText('drawing.studio.resizeCancel'), 'small xd-resize-cancel', function () {
      pending = null;
      draw();
      enlarge.focus();
    });
    var revert = button(uiText('drawing.studio.resizeUndo'), 'small xd-resize-undo', function () {
      change(undo[active()]);
      min.focus();
    });
    revert.prepend(icon('undo', 16));
    enlarge.classList.add('xd-enlarge');
    var resizing = el('div', 'xd-row');
    resizing.append(enlarge, apply, cancelResize, revert);
    readability.append(minField, smallest, resizing);
    right.append(previewHead, stage, hints, picked, readability, noteList, texts, palette, guide);
    columns.append(left, right);

    function active() { return state.preview; }
    function output(shape) { return shape === 'upright' ? uiText('drawing.studio.outputUpright') : uiText('drawing.studio.outputWide'); }
    function setPreview(shape) {
      state.preview = shape;
      previewTabs.querySelectorAll('button').forEach(function (choice) { choice.setAttribute('aria-pressed', String(choice.dataset.value === shape)); });
      pending = null;
      code.value = state[shape] || raw[shape];
      format.textContent = (shape === 'wide' ? uiText('drawing.shapeWide') : uiText('drawing.shapeUpright')) + ' · ' + SECTION_NAMES[lang];
      codeField.querySelector('label').textContent = uiText('drawing.codeLabel') + ' · ' +
        (shape === 'wide' ? uiText('drawing.codeWide') : uiText('drawing.codeUpright'));
      minField.querySelector('label').textContent = shape === 'wide' ? uiText('drawing.studio.minimumWide') : uiText('drawing.studio.minimumUpright');
      minField.querySelector('.xd-help').textContent = uiText('drawing.studio.minimumHelp', { width: number(SHAPES[shape].width) });
      min.value = minimums[shape];
      refreshPrompt();
      draw();
    }
    function change(markup, resizing) {
      if (!resizing) undo[active()] = null;
      state[active()] = code.value = markup;
      raw[active()] = problems[active()] = '';
      warnings[active()] = [];
      draw();
    }
    function update() {
      state[active()] = code.value = serialise(source);
      undo[active()] = null;
      showLength();
      measure();
    }
    function draw() {
      closePopover();
      clearSelection();
      var fallback = active() === 'upright' && !state.upright && !problems.upright && !!state.wide;
      var markup = pending || (fallback ? state.wide : state[active()]);
      svg = render(markup, alt.value);
      var editable = !!svg && !pending && !fallback;
      form.classList.toggle('is-resizing', !!pending);
      stage.replaceChildren();
      stage.dataset.shape = active();
      stage.classList.toggle('is-editable', editable);
      code.readOnly = !!pending;
      starting.hidden = !!state.wide || !!state.upright || !!pending;
      source = svg && parse(markup).documentElement;
      runs = source ? textRuns(source) : [];
      guide.hidden = !!drawing.svgMarkup || !state.wide || !runs.length || !!pending || motionMissing();
      rendered = svg ? textRuns(svg) : [];
      edges = runs.map(function (run) { return [run.data.match(/^\s*/)[0], run.data.match(/\s*$/)[0]]; });
      var animated = !!source && plays(fallback ? 'wide' : active());
      if (svg) {
        stage.append(svg, pickBox, inline);
        if (editable) svg.addEventListener('click', selectPart);
      } else {
        var empty = el('div', 'xd-empty');
        empty.append(icon('image', 32), el('p', '', step1.open ? uiText('drawing.studio.emptyHelp') : uiText('drawing.previewEmpty')));
        stage.append(empty);
      }
      playback = animated && blocks().drawingMotion ? blocks().drawingMotion(svg) : null;
      replay.hidden = !animated || !svg.querySelector('animate, animateTransform');
      ownPhone.hidden = !fallback;
      help.textContent = !svg || pending ? '' : fallback ? uiText('drawing.noUpright')
        : runs.length ? uiText('drawing.studio.tapText') : uiText('drawing.studio.noEditable');
      if (animated && replay.hidden && !pending) help.textContent += ' ' + uiText('drawing.studio.stillPreview');
      hints.hidden = !help.textContent && ownPhone.hidden && replay.hidden;
      palette.hidden = texts.hidden = !editable;
      drawPalette();
      drawTexts();
      showStatus();
      showLength();
      measure();
    }
    function measure() {
      var actual = state[active()];
      var messages = warnings[active()].slice();
      if (!creating && motionMissing() && !step2.open) messages.push(uiText('drawing.studio.missingMotion'));
      readability.hidden = !actual || !runs.length;
      if (!readability.hidden && svg && svg.isConnected) {
        var sizes = measureText(svg, rendered, active());
        var values = sizes.filter(function (item) { return item.run.data.trim() && item.scale > 0; }).map(function (item) { return item.size; });
        var size = Math.min.apply(null, values);
        readability.hidden = !Number.isFinite(size);
        var target = minimums[active()];
        var needs = size < target - 0.001;
        smallest.replaceChildren();
        if (pending) smallest.append(el('strong', '', uiText('drawing.studio.resizePreview', { size: target })));
        else {
          var shown = xped.i18n.number(size, { maximumFractionDigits: 1 }) + (needs ? ' → ' + target : '') + ' px';
          smallest.append(el('span', 'xd-help', uiText('drawing.studio.smallest')), el('strong', '', shown));
          if (needs) {
            var sizesText = { size: xped.i18n.number(size, { maximumFractionDigits: 1 }), needed: target };
            enlarge.title = active() === 'wide' ? uiText('drawing.smallWide', sizesText) : uiText('drawing.smallUpright', sizesText);
          } else smallest.append(el('span', 'xd-help', uiText('drawing.studio.enough')));
        }
        min.disabled = !!pending;
        enlarge.hidden = !!pending || !needs;
        enlarge.disabled = !min.validity.valid;
        apply.hidden = cancelResize.hidden = !pending;
        apply.disabled = tooLong(pending);
        revert.hidden = !!pending || undo[active()] === null;
        messages = messages.concat(layoutRisks(svg, sizes));
      }
      noteList.replaceChildren.apply(noteList, messages.map(function (line) { return el('li', '', line); }));
      placePickBox();
    }
    function drawPalette() {
      var markup = state[active()];
      palette.replaceChildren();
      if (!markup || palette.hidden) return;
      palette.append(el('h4', '', uiText('drawing.colours')), el('p', 'xd-help', uiText('drawing.coloursHelp')));
      var row = el('div', 'xd-colour-row');
      var found = Colors.colours(markup);
      if (!found.length) { palette.replaceChildren(); return; }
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
    // Selection always refers to a part in the current output. Input edits update
    // both text nodes in place so the cursor and the remaining runs stay put.
    var selected, original, label;
    function clearSelection() {
      selected = null;
      picked.hidden = inline.hidden = pickBox.hidden = true;
      picked.replaceChildren();
    }
    function selectPart(event) {
      var target = event.target;
      if (target.closest('text')) {
        var index = clickedRun(rendered, event);
        if (index >= 0) selectText(index, 'inline');
        return;
      }
      clearSelection();
      var node = shapesOf(source)[shapesOf(svg).indexOf(target)];
      if (!node) return;
      selected = { target: target };
      picked.append(el('h4', '', uiText('drawing.pickedShape')));
      var row = el('div', 'xd-colour-row');
      function paint(attribute, name) {
        var current = Colors.normalise(getComputedStyle(target).getPropertyValue(attribute)) || '#062940';
        row.append(swatchButton(name, current, function (value) {
          node.setAttribute(attribute, value);
          target.setAttribute(attribute, value);
          update();
          drawPalette();
        }));
      }
      paint('fill', uiText('drawing.fill'));
      if (target.getAttribute('stroke') && target.getAttribute('stroke') !== 'none') paint('stroke', uiText('drawing.stroke'));
      row.append(doneButton());
      picked.append(row);
      picked.hidden = false;
      placePickBox();
    }
    function doneButton() {
      return button(uiText('drawing.donePicking'), 'small', function () { clearSelection(); stage.focus(); });
    }
    function openText() {
      original = runs[selected.index].data.trim();
      inline.value = original;
      inline.hidden = false;
      placePickBox();
      inline.focus();
      inline.select();
    }
    function selectText(index, focus) {
      clearSelection();
      selected = { index: index, shortcuts: new Map() };
      var target = rendered[index].parentNode;
      var style = getComputedStyle(target);
      function set(name, value) {
        if (name === 'text-decoration' && value === 'none') {
          separateUnderline(runs, index);
          separateUnderline(rendered, index);
        }
        textStyle(runs[index], name, value);
        textStyle(rendered[index], name, value);
        update();
      }
      label = el('h4', 'xd-picked-name', uiText('drawing.pickedText', { text: targetText(index) }));
      var head = el('div', 'xd-preview-head');
      var edit = button(uiText('drawing.studio.editWord'), 'small', openText);
      head.append(label, edit);
      var family = el('select');
      var initial = style.fontFamily.split(',')[0].replace(/['"]/g, '').trim();
      var fonts = { 'General Sans': 'General Sans, Arial, sans-serif', Arial: 'Arial, sans-serif',
        Georgia: 'Georgia, serif', Verdana: 'Verdana, sans-serif', 'Courier New': 'Courier New, monospace' };
      if (!Object.hasOwn(fonts, initial)) fonts[initial] = style.fontFamily;
      Object.keys(fonts).forEach(function (name) { family.append(new Option(name, fonts[name], false, name === initial)); });
      family.addEventListener('change', function () { set('font-family', family.value); });
      var size = el('input');
      size.type = 'number';
      size.min = '0.1';
      size.step = 'any';
      size.value = parseFloat(style.fontSize);
      size.addEventListener('input', function () { if (size.value && size.validity.valid) set('font-size', size.value); });
      size.addEventListener('change', function () { size.value = parseFloat(getComputedStyle(rendered[index].parentNode).fontSize); });
      var marks = el('div', 'xd-marks');
      marks.setAttribute('role', 'group');
      marks.setAttribute('aria-label', uiText('Text formatting'));
      function mark(key, title, name, on, off, pressed) {
        var toggle = button(key.toUpperCase(), 'small xd-mark-' + key, function () {
          var next = toggle.getAttribute('aria-pressed') !== 'true';
          set(name, next ? on : off);
          toggle.setAttribute('aria-pressed', String(next));
        });
        toggle.title = title + ' (' + (/Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl+') + key.toUpperCase() + ')';
        toggle.setAttribute('aria-label', title);
        toggle.setAttribute('aria-keyshortcuts', 'Control+' + key + ' Meta+' + key);
        toggle.setAttribute('aria-pressed', String(pressed));
        selected.shortcuts.set(key, toggle);
        marks.append(toggle);
      }
      mark('b', uiText('drawing.studio.fontWeight'), 'font-weight', '700', '400', parseFloat(style.fontWeight) >= 600);
      mark('i', uiText('Italic text'), 'font-style', 'italic', 'normal', style.fontStyle === 'italic');
      // Hovering over an editable word also underlines it, so read the author’s setting from the drawing.
      mark('u', uiText('Underline text'), 'text-decoration', 'underline', 'none', !!target.closest('[text-decoration="underline"]'));
      marks.addEventListener('keydown', markShortcut);
      edit.addEventListener('keydown', markShortcut);
      var formatting = el('div', 'xd-format');
      formatting.append(field(uiText('drawing.studio.font'), family), field(uiText('drawing.studio.fontSize'), size), marks);
      var align = segments(uiText('drawing.studio.alignment'), [['start', uiText('drawing.studio.start')],
        ['middle', uiText('drawing.studio.middle')], ['end', uiText('drawing.studio.end')]], style.textAnchor,
      function (value) { set('text-anchor', value); });
      var fill = swatchButton(uiText('drawing.textColour'), Colors.normalise(style.fill) || '#062940', function (value) {
        set('fill', value);
        drawPalette();
      });
      var row = el('div', 'xd-row');
      row.append(align, fill, doneButton());
      picked.append(head, formatting, row);
      picked.hidden = false;
      placePickBox();
      if (focus === 'inline') openText();
      else if (focus === 'edit') edit.focus();
    }
    // Keep shortcuts local to the selected words, including their input in the list of drawing texts.
    function markShortcut(event, index) {
      if (event.isComposing || event.shiftKey || event.altKey || !(event.metaKey || event.ctrlKey)) return;
      var key = event.key.toLowerCase();
      if (!['b', 'i', 'u'].includes(key)) return;
      if (index !== undefined && selected?.index !== index) selectText(index);
      var toggle = selected?.shortcuts?.get(key);
      if (!toggle) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) toggle.click();
      // Opening the inspector above the list can move the input below the dialog's sticky buttons.
      if (index !== undefined) event.currentTarget.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    }
    inline.addEventListener('keydown', markShortcut);
    function targetText(index) { return runs[index].data.trim().slice(0, 40); }
    function write(index, value) {
      var run = runs[index];
      // An emptied text node between two differently styled words must keep
      // its place in subsequent redraws, including enlargement previews.
      if (!value.trim() && run.parentNode.querySelector('tspan')) {
        [run, rendered[index]].forEach(wrapRun);
      }
      // Keep boundary spaces between differently styled words.
      run.data = rendered[index].data = edges[index][0] + value + edges[index][1];
      if (selected && selected.index === index) label.textContent = uiText('drawing.pickedText', { text: targetText(index) });
      update();
    }
    inline.addEventListener('input', function () {
      inputs[selected.index].value = inline.value;
      write(selected.index, inline.value);
    });
    inline.addEventListener('keydown', function (event) {
      if (event.isComposing || (event.key !== 'Enter' && event.key !== 'Escape')) return;
      event.stopPropagation();
      event.preventDefault();
      if (event.key === 'Escape') {
        inputs[selected.index].value = original;
        write(selected.index, original);
      }
      picked.querySelector('button').focus();
    });
    inline.addEventListener('blur', function () { inline.hidden = true; });

    // A single stylesheet positions the frame and input without inline styles.
    var boxSheet = frameSheet();
    var boxId = 'xd' + Math.random().toString(36).slice(2, 8);
    stage.dataset.frame = boxId;
    function placePickBox() {
      if (!selected || !svg || !svg.isConnected) return;
      var box = selected.target ? selected.target.getBoundingClientRect() : textBox(rendered[selected.index]);
      var frame = stage.getBoundingClientRect();
      if (!box.width && !inline.hidden && !pickBox.hidden) return;
      // The absolutely positioned frame starts at the padding edge, in local
      // CSS pixels. The two DOMRects are viewport coordinates, including zoom.
      var sx = stage.offsetWidth / frame.width || 1;
      var sy = stage.offsetHeight / frame.height || 1;
      var left = Math.max(0, (box.left - frame.left) * sx - stage.clientLeft - 4);
      var top = Math.max(0, (box.top - frame.top) * sy - stage.clientTop - 4);
      var width = Math.min(box.width * sx + 8, stage.clientWidth - left);
      var height = Math.min(box.height * sy + 8, stage.clientHeight - top);
      pickBox.hidden = !box.width || width < 0 || height < 0;
      var controlWidth = Math.min(stage.clientWidth - 16, Math.max(190, width + 40));
      var x = Math.max(8, Math.min(left, stage.clientWidth - controlWidth - 8));
      var y = Math.max(8, Math.min(top + height + 6 < stage.clientHeight - 52 ? top + height + 6 : top - 52, stage.clientHeight - 52));
      var selector = '[data-frame="' + boxId + '"]';
      boxSheet.replaceSync(selector + ' .xd-pick-box{left:' + left + 'px;top:' + top + 'px;width:' + width + 'px;height:' + height + 'px}' +
        selector + ' .xd-inline-text{left:' + x + 'px;top:' + y + 'px;width:' + controlWidth + 'px}');
    }
    function drawTexts() {
      texts.replaceChildren();
      inputs = [];
      if (texts.hidden || !runs.length) { texts.hidden = true; return; }
      texts.append(el('summary', '', uiText('drawing.texts') + ' (' + runs.length + ')'));
      runs.forEach(function (node, index) {
        var input = el('input');
        input.type = 'text';
        input.value = node.data.trim();
        input.addEventListener('input', function () { write(index, input.value); });
        input.addEventListener('keydown', function (event) { markShortcut(event, index); });
        inputs.push(input);
        var row = el('div', 'xd-text-line');
        var style = button('', 'small', function () { selectText(index, 'edit'); });
        style.append(icon('type', 18));
        style.setAttribute('aria-label', uiText('drawing.studio.editItem', { number: index + 1 }));
        style.title = style.getAttribute('aria-label');
        row.append(field(uiText('drawing.textLine', { number: index + 1 }), input), style);
        texts.append(row);
      });
    }
    var movement = root.matchMedia('(prefers-reduced-motion: reduce)');
    movement.addEventListener('change', draw);
    var resize = new ResizeObserver(measure);
    resize.observe(stage);
    doc.fonts.ready.then(function () { if (stage.isConnected) measure(); });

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
    var autosave;
    if (creating) {
      form.append(flow, step1);
      actions.append(starting, back);
    }
    if (options.onRemove) actions.append(button(uiText('drawing.remove'), 'danger xd-remove', options.onRemove));
    if (options.onCopy) actions.append(button(uiText('drawing.copy'), 'xd-copy', function () { options.onCopy(fields()); }));
    if (options.onVersion) {
      actions.append(button(options.version.label, 'xd-version', function () { options.onVersion(fields(), autosave ? autosave.dirty() : JSON.stringify(fields()) !== opened); }));
    }
    actions.append(error, button(uiText('drawing.cancel'), '', function () { if (options.onCancel) options.onCancel(); }), save);
    if (creating) actions.append(next);
    form.append(columns, conflict, exists, actions);

    // A drawing that is too long cannot be kept: saving stays off, with the reason next to it, until it is shorter.
    function showLength() {
      var over = tooLong(state.wide) || tooLong(state.upright) || tooLong(pending);
      var reason = uiText('drawing.tooLongApply', { max: number(maxLength()) });
      save.disabled = over || !!pending || motionMissing();
      back.disabled = first.disabled = !!pending;
      actions.querySelectorAll('.xd-version, .xd-copy').forEach(function (node) { node.disabled = save.disabled || !!problems.wide || !!problems.upright; });
      if (over) {
        error.textContent = reason;
        error.hidden = false;
      } else if (error.textContent === reason) error.hidden = true;
      if (autosave) autosave.changed();
    }
    function fields() {
      return { title: title.value.trim(), folder: folder.value, alt: alt.value.trim(), svgMarkup: state.wide, svgMarkupMobile: state.upright,
        ...(drawing.motion && { motion: drawing.motion }) };
    }
    form.addEventListener('submit', async function (event) {
      event.preventDefault();
      if (creating && columns.hidden) return;
      if (motionMissing()) {
        if (!creating) step2.open = true;
        code.focus();
        return;
      }
      error.hidden = true;
      if (pending) { apply.focus(); return; }
      var invalid = problems.wide ? 'wide' : problems.upright ? 'upright' : '';
      var problem = invalid ? [uiText('drawing.studio.invalidDraft', { output: output(invalid) }), code] : !block && !title.value.trim() ? [uiText('drawing.needTitle'), title] : !state.wide ? [uiText('drawing.needCode'), code]
        : tooLong(state.wide) || tooLong(state.upright) ? [uiText('drawing.tooLongApply', { max: number(maxLength()) }), code] : null;
      if (problem) {
        error.textContent = problem[0];
        error.hidden = false;
        if (problem[1] === code) {
          step2.open = true;
          setPreview(invalid || 'wide');
        }
        problem[1].focus();
        return;
      }
      save.disabled = true;
      if (!autosave) conflict.hidden = true;
      exists.hidden = true;
      try {
        if (autosave) {
          if (!await autosave.flush() || autosave.dirty() || autosave.busy()) return;
          options.onCancel();
        } else await options.onSave(fields());
        if (recent) recent.remember();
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
          error.textContent = block ? slideSaveProblem(failure.code) : uiText('drawing.saveFailed');
          error.hidden = false;
        }
      } finally {
        save.disabled = false;
        showLength();
      }
    });
    chooseKind(animation);
    if (creating) showStep(options.start === 'svg' ? 2 : 1, true);
    setPreview('wide');
    loadPrompts().catch(function () { copied.textContent = uiText('drawing.flow.unavailable'); });
    // The drawing as it opened: a change since then is not saved yet.
    var opened = JSON.stringify(fields());
    if (options.autosave && options.onAutoSave) {
      autosave = watchArtwork(options, fields, function () {
        return (block || title.value.trim()) && state.wide && !pending && !problems.wide && !problems.upright
          && !tooLong(state.wide) && !tooLong(state.upright) && !motionMissing();
      }, conflict);
      actions.prepend(autosave.node);
      title.addEventListener('input', autosave.changed);
      alt.addEventListener('input', autosave.changed);
      folder.addEventListener('change', autosave.changed);
    }
    return {
      node: form,
      close: function (event) {
        if (!autosave || event.defaultPrevented) return;
        // The title-bar close button and Escape finish any pending valid change.
        // Cancel remains available to discard a broken or unsaved draft.
        event.preventDefault();
        if (!autosave.busy() && !autosave.dirty()) options.onCancel();
        else form.requestSubmit();
      },
      focus: function () {
        if (rendered[options.textIndex]) selectText(options.textIndex, 'inline');
        else (!state.wide ? (options.start === 'svg' ? code : subject) : block ? stage : title).focus({ preventScroll: true });
      },
      destroy: function () {
        if (autosave) autosave.destroy();
        resize.disconnect();
        movement.removeEventListener('change', draw);
      },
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
        onAutoSave: async function (fields, baseUpdatedAt) { done = await options.onSave(fields, baseUpdatedAt); },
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
      view.box.addEventListener('cancel', made.close);
      view.box.querySelector('.el-dialog-header form').addEventListener('submit', made.close);
      view.box.addEventListener('close', function () { made.destroy(); resolve(done); });
      view.box.showModal();
      made.focus();
    });
  }

  function card(drawing, folderName, onOpen, note, folderColor) {
    var item = el('li', 'xd-card');
    var open = el('button', 'xd-card-open');
    open.type = 'button';
    var art = el('span', 'xd-card-art');
    if (typeof drawing.svgMarkup === 'string') paintCard(art, drawing);
    else if (drawing.id) showWhenSeen(art, drawing);
    var text = el('span', 'xd-card-text');
    var folder = el('small', 'xd-card-folder', folderName || uiText('drawing.noFolder'));
    folder.prepend(root.Xped.dom.folderIcon(folderName ? drawing.folder : '', folderName && folderColor));
    text.append(el('strong', '', drawing.title));
    if (drawing.isAnimated) {
      // The label belongs in the caption, away from text inside the artwork.
      var details = el('span', 'xd-card-meta');
      var badge = el('span', 'xd-motion-label', uiText('drawing.studio.animation'));
      badge.prepend(root.XpedElearningIcons.icon('play', 12));
      details.append(folder, badge);
      text.append(details);
    } else text.append(folder);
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
          .map(function (item) { return [item.id, item.name, item.color]; }));
        folders.replaceChildren.apply(folders, entries.map(function (entry) {
          var tab = el('button', '', entry[1]);
          if (entry[0] !== '*') tab.prepend(root.Xped.dom.folderIcon(entry[0], entry[2]));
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
        data.folders.forEach(function (item) { names[item.id] = item; });
        var linked = data.drawings.find(function (item) { return item.id === options.linkedTo; });
        var version = linked && (linked.linked || {})[section];
        var list = data.drawings.filter(function (item) {
          return languageOf(item) === section && (folder === '*' || item.folder === folder || (folder === '' && !names[item.folder]))
            && (!words || item.title.toLowerCase().indexOf(words) !== -1);
        });
        // The version of the step's own drawing in this language leads.
        list.sort(function (a, b) { return (b.id === version) - (a.id === version); });
        grid.replaceChildren.apply(grid, list.map(function (item) {
          var shelf = names[item.folder] || {};
          return card(item, shelf.name, choose, item.id === version ? uiText('drawing.versionOfStep') : '', shelf.color);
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
        drawing: { title: source.title, alt: source.alt, motion: source.motion, svgMarkup: source.svgMarkup, svgMarkupMobile: source.svgMarkupMobile || '',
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
      return openEditor({ heading: uiText('drawing.keepTitle'), language: language, drawing: drawing, folders: folders, onSave: function (fields) {
        var sent = Object.assign({}, fields, { language: language }, origin ? { fromSlide: origin } : {});
        return library.create(sent).then(function (saved) { return saved.drawing; });
      } });
    });
  }

  root.XpedDrawingStudio = { editor: editor, editOnCanvas: editOnCanvas, openEditor: openEditor, pick: pick, keep: keep, card: card, swatchButton: swatchButton,
    chooseColour: choose, closePopover: closePopover, library: library, full: full, colourName: colourName, palette: palette, render: render,
    LANGUAGES: LANGUAGES, SECTION_NAMES: SECTION_NAMES, languageOf: languageOf, sections: sections, watchVersions: watchVersions,
    versionPending: versionPending, makeLinkedVersion: makeLinkedVersion, compareTranslations: compareTranslations };
})(window);
