(function (root) {
  'use strict';
  var uiText = typeof window !== 'undefined' && window.Xped && window.Xped.i18n ? window.Xped.i18n.t : function (message) { return message; };

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  var renderInstance = 0;
  var svgNs = 'http://www.w3.org/2000/svg';
  // The Academy names text styles in words: Tekst, Kop, Kleine kop.
  function academyLook() { return typeof document !== 'undefined' && document.documentElement.dataset.product === 'academy'; }
  /* The Academy's learner controls (xped-theme.css): the same rows, numbers and buttons as on the live phone.
     The editor shows them too; Lecture Processor keeps its own. */
  function academyPlayer() { return typeof document !== 'undefined' && document.documentElement.hasAttribute('data-academy-player'); }
  function learnerControls() { return academyLook() || academyPlayer(); }
  /* A picture or sound of the course itself. In the Academy, one that storage could not give yet (503) is asked for
     again a few times, two seconds apart, instead of staying broken until the page opens again. A short question
     without the file first tells a file that is gone or closed (404, 403) apart: that one is not asked for again.
     Lecture Processor only sets the source. */
  var MEDIA_TRIES = 4;
  function defaultMediaSource(element, url) {
    element.src = url;
    if (!learnerControls() || String(url).indexOf('/api/elearning/') !== 0) return;
    var shown = url;
    var tries = 0;
    element.addEventListener('error', function again() {
      if (element.getAttribute('src') !== shown || tries >= MEDIA_TRIES) {
        element.removeEventListener('error', again);
        return;
      }
      tries += 1;
      function later() {
        setTimeout(function () {
          if (element.getAttribute('src') !== shown) return;
          // Another address, so the browser asks the server again instead of repeating its failed answer.
          shown = url + (url.indexOf('?') < 0 ? '?' : '&') + 'retry=' + tries;
          element.src = shown;
        }, 2000);
      }
      fetch(url, { method: 'HEAD', credentials: 'same-origin' }).then(function (response) {
        if (response.ok) later();
        else element.removeEventListener('error', again);
      }, later);
    });
  }
  // A ring, or a box when more can be chosen, at the end of a row to choose; CSS draws its check or cross.
  function choiceMark(multiple) {
    var mark = el('span', 'xped-option-mark' + (multiple ? ' is-box' : ''));
    mark.setAttribute('aria-hidden', 'true');
    return mark;
  }
  function styleName(tag) {
    if (tag === 'h2') return uiText('builder.styleHeading');
    if (tag === 'h3') return uiText('builder.styleSmallHeading');
    return uiText('builder.styleText');
  }

  function pinMarker(pin, ordinal) {
    var point = document.createElementNS(svgNs, 'svg');
    point.setAttribute('x', (pin.x ?? 50) + '%');
    point.setAttribute('y', (pin.y ?? 50) + '%');
    point.setAttribute('width', '1');
    point.setAttribute('height', '1');
    point.setAttribute('overflow', 'visible');
    point.classList.add('xped-hotspot-pin');
    var color = /^#[0-9a-f]{6}$/i.test(pin.color || '') ? pin.color : '#0072ce';
    var circle = document.createElementNS(svgNs, 'circle');
    circle.setAttribute('r', '16');
    circle.setAttribute('fill', color);
    var number = document.createElementNS(svgNs, 'text');
    number.setAttribute('text-anchor', 'middle');
    number.setAttribute('dy', '.35em');
    number.setAttribute('fill', root.XpedElearningModel.pinTextColor(color));
    number.textContent = String(ordinal);
    point.append(circle, number);
    return point;
  }

  function colorSwatch(hex) {
    var svg = document.createElementNS(svgNs, 'svg');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('viewBox', '0 0 20 20');
    svg.setAttribute('width', '20');
    svg.setAttribute('height', '20');
    var dot = document.createElementNS(svgNs, 'circle');
    dot.setAttribute('cx', '10');
    dot.setAttribute('cy', '10');
    dot.setAttribute('r', '10');
    dot.setAttribute('fill', /^#[0-9a-f]{6}$/i.test(hex || '') ? hex : '#0072ce');
    svg.appendChild(dot);
    return svg;
  }

  // Reuse bounded numeric rules on the course stylesheet for image positioning.
  var imageRules = new WeakMap();
  function findStyleSheet() {
    var preferred = document.querySelector('link[data-elearning-styles]')?.sheet;
    if (preferred) return preferred;
    for (var i = 0; i < document.styleSheets.length; i += 1) {
      try {
        if (document.styleSheets[i].cssRules) return document.styleSheets[i];
      } catch (_err) { /* ignore cross-origin sheets */ }
    }
    return null;
  }
  function imageProperty(image, property, value, unit) {
    var sheet = findStyleSheet();
    if (!sheet) return;
    var rules = imageRules.get(sheet) || new Set();
    imageRules.set(sheet, rules);
    var prefix = property + '-';
    Array.from(image.classList).forEach(function (cls) {
      if (cls.indexOf(prefix) === 0) image.classList.remove(cls);
    });
    var name = prefix + value;
    if (!rules.has(name)) {
      sheet.insertRule('.' + name + '{--' + property + ':' + value + unit + '}', sheet.cssRules.length);
      rules.add(name);
    }
    image.classList.add(name);
  }

  function integer(value, min, max, fallback) {
    return Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback;
  }

  /* The coloured part of an author's slider, up to the handle. */
  function fillRange(input) {
    function show() { imageProperty(input, 'xped-range-fill', integer((input.value - input.min) / (input.max - input.min) * 100, 0, 100, 0), '%'); }
    input.addEventListener('input', show);
    show();
    return show;
  }

  function setImageFocal(image, x, y) {
    imageProperty(image, 'xped-focal-x', integer(x, 0, 100, 50), '%');
    imageProperty(image, 'xped-focal-y', integer(y, 0, 100, 50), '%');
  }

  /* A crop the author set by hand: the frame keeps its shape, the picture moves and grows inside it.
     A phone shows the whole picture when the crop would hide more than a fifth of it. */
  function cropFrame(image, data) {
    var frame = el('span', 'xped-crop');
    frame.append(image);
    frame.update = function (next) {
      frame.dataset.ratio = String(next.cropRatio || '16:9').replace(':', '-');
      setImageFocal(image, next.focalX, next.focalY);
      imageProperty(image, 'xped-crop-zoom', integer(next.cropZoom, 100, 300, 100), '');
      measure(next);
    };
    function measure(next) {
      if (!image.naturalWidth) return;
      var parts = String(next.cropRatio || '16:9').split(':');
      var shape = parts[0] / parts[1];
      var picture = image.naturalWidth / image.naturalHeight;
      var zoom = integer(next.cropZoom, 100, 300, 100) / 100;
      frame.classList.toggle('is-whole-on-phone', Math.min(shape / picture, picture / shape) / (zoom * zoom) < 0.8);
    }
    image.addEventListener('load', function () { measure(data); });
    frame.update(data);
    return frame;
  }

  function setImageFreeform(node, x, y, w) {
    imageProperty(node, 'xped-free-x', integer(Number(x), 4, 96, 50), '%');
    imageProperty(node, 'xped-free-y', integer(Number(y), 6, 94, 50), '%');
    imageProperty(node, 'xped-free-w', integer(Number(w), 15, 95, 38), '%');
  }

  function framePortrait(image, data) {
    imageProperty(image, 'portrait-zoom', integer(data.portraitZoom, 50, 250, 100), '%');
    imageProperty(image, 'portrait-x', integer(data.portraitX, -75, 75, 0), '%');
    imageProperty(image, 'portrait-y', integer(data.portraitY, -75, 75, 0), '%');
  }

  // A text written on the slide is a text field with a name for screen readers.
  function nameEditable(node, name) {
    node.setAttribute('role', 'textbox');
    node.setAttribute('aria-label', name);
    return node;
  }

  /* The text of an entry in a list, typed on the slide only. The editor finds it by the field the slide reports
     (data-slide-text) to put the keyboard there; in the Academy a screen reader hears its name. */
  function slideText(node, field, name) {
    node.dataset.slideText = field;
    if (academyLook()) nameEditable(node, name);
    return node;
  }

  function makeEditable(node, placeholder, editable, onCommit, onFocus) {
    if (!editable) return node;
    root.XpedElearningModel.bindEditableText(node, placeholder, true, onCommit);
    node.addEventListener('click', function (e) { e.stopPropagation(); });
    if (typeof onFocus === 'function') {
      node.addEventListener('focus', function () { onFocus(); });
      node.addEventListener('pointerdown', function () { onFocus(); });
    }
    return node;
  }

  function createDropzone(label, sublabel, accept, onFile) {
    var Icons = root.XpedElearningIcons;
    var control = el('div', 'el-upload-control');
    var dz = el('button', 'el-dropzone');
    dz.type = 'button';
    dz.setAttribute('aria-label', label + (sublabel ? ' — ' + sublabel : ''));
    // A compact tile in a small picture box shows only its icon; the tip still names it.
    dz.title = label;
    if (Icons) dz.appendChild(Icons.icon('upload', 22));
    dz.appendChild(el('strong', '', label));
    dz.appendChild(el('span', '', sublabel));
    var inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = accept;
    inp.hidden = true;
    control.append(dz, inp);

    function triggerChoose() {
      if (typeof onFile === 'function') inp.click();
    }
    dz.addEventListener('click', function (e) {
      e.stopPropagation();
      triggerChoose();
    });
    inp.addEventListener('change', function () {
      if (inp.files && inp.files[0] && typeof onFile === 'function') onFile(inp.files[0]);
      inp.value = '';
    });
    dz.addEventListener('dragover', function (e) {
      e.preventDefault();
      dz.classList.add('is-dragover');
    });
    dz.addEventListener('dragleave', function () { dz.classList.remove('is-dragover'); });
    dz.addEventListener('drop', function (e) {
      e.preventDefault();
      e.stopPropagation();
      dz.classList.remove('is-dragover');
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0] && typeof onFile === 'function') {
        onFile(e.dataTransfer.files[0]);
      }
    });
    return control;
  }

  function renderPeerBars(parent, block, agg, lang, defaultLang) {
    var Model = root.XpedElearningModel;
    if (!agg || !agg.count) return;
    var box = el('div', 'xped-peer-box');
    box.appendChild(el('p', 'xped-peer-title', Model.ui(lang, 'peerResults') + ' · ' + Model.ui(lang, 'responsesCount', { n: agg.count })));
    if (block.type === 'mcq') {
      var counts = agg.counts || {};
      (block.data.options || []).forEach(function (opt) {
        var c = counts[opt.id] || 0;
        var pct = Math.round((c / Math.max(1, agg.count)) * 100);
        var row = el('div', 'xped-bar-row');
        row.appendChild(el('span', '', Model.getLocalized(opt.label, lang, defaultLang) + ' — ' + pct + '%'));
        var meter = el('progress', 'xped-peer-progress');
        meter.max = 100;
        meter.value = pct;
        meter.setAttribute('aria-hidden', 'true');
        row.appendChild(meter);
        box.appendChild(row);
      });
    } else if (block.type === 'scale') {
      var range = learnerControls() ? ' (' + Model.scaleRange(block.data) + ')' : '';
      box.appendChild(el('p', 'xped-caption', uiText('Average: ') + (agg.average !== null ? agg.average : '—') + range));
    } else if (block.type === 'wordcloud' && Array.isArray(agg.words)) {
      var tags = el('div', 'xped-word-tags');
      agg.words.slice(0, 20).forEach(function (entry) {
        tags.appendChild(el('span', 'xped-word-chip', entry.word + ' (' + entry.count + ')'));
      });
      box.appendChild(tags);
    }
    parent.appendChild(box);
  }

  function linkDestination(line, start) {
    var depth = 0;
    var url = '';
    for (var i = start; i < line.length; i++) {
      var ch = line[i];
      // Older stored links can contain unescaped spaces in the URL path.
      if (ch === '\\' && /[\\()]/.test(line[i + 1] || '')) {
        url += line[++i];
        continue;
      }
      if (ch === '(') depth++;
      if (ch === ')' && depth-- === 0) {
        var valid = root.XpedElearningModel.normalizeCitationLink(url);
        return valid.url ? {url: valid.url, end: i + 1} : null;
      }
      url += ch;
    }
    return null;
  }

  function appendInlineTokens(parent, line) {
    // Markup is interpreted only as text, emphasis or an HTTP(S) link.
    // Escaped editor punctuation stays literal, including inside link labels.
    var tokens = /\\([\\*[\]#.•()\-])|\*\*((?:\\.|[^*\\]|\*(?!\*))+?)\*\*|\[((?:\\.|[^\]\\])+)\]\((?=https?:\/\/)|\[([iu])\]([\s\S]+?)\[\/\4\]/gi;
    var last = 0;
    var m;
    while ((m = tokens.exec(line)) !== null) {
      if (m.index > last) parent.append(document.createTextNode(line.slice(last, m.index)));
      if (m[1]) {
        parent.append(document.createTextNode(m[1]));
      } else if (m[2]) {
        var strong = document.createElement('strong');
        appendInlineTokens(strong, m[2]);
        parent.appendChild(strong);
      } else {
        if (m[4]) {
          var emphasis = document.createElement(m[4].toLowerCase() === 'u' ? 'u' : 'em');
          appendInlineTokens(emphasis, m[5]);
          parent.appendChild(emphasis);
          last = tokens.lastIndex;
          continue;
        }
        var destination = linkDestination(line, tokens.lastIndex);
        if (destination && !parent.closest('a')) {
          var link = document.createElement('a');
          link.href = destination.url;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          parent.appendChild(link);
          appendInlineTokens(link, m[3]);
          tokens.lastIndex = destination.end;
        } else {
          parent.append(document.createTextNode(m[0]));
        }
      }
      last = tokens.lastIndex;
    }
    if (last < line.length) parent.append(document.createTextNode(line.slice(last)));
  }

  function renderFormattedBody(text) {
    var box = el('div', 'xped-richtext-body');
    var lines = String(text || '').split('\n');
    var listEl = null;
    var listKind = '';
    lines.forEach(function (raw) {
      var trimmed = raw.trim();
      if (!trimmed) {
        listEl = null;
        listKind = '';
        return;
      }
      var h3m = trimmed.match(/^##\s+(.+)$/);
      var h4m = trimmed.match(/^###\s+(.+)$/);
      var ulm = trimmed.match(/^(?:[-•*])\s+(.+)$/);
      var olm = trimmed.match(/^\d+[.)]\s+(.+)$/);
      if (h4m || h3m) {
        listEl = null;
        listKind = '';
        var hx = el(h4m ? 'h3' : 'h2', 'xped-richtext-subhead');
        appendInlineTokens(hx, (h4m || h3m)[1]);
        box.appendChild(hx);
      } else if (ulm) {
        if (!listEl || listKind !== 'ul') {
          listEl = el('ul', 'xped-richtext-list');
          listKind = 'ul';
          box.appendChild(listEl);
        }
        var uli = document.createElement('li');
        appendInlineTokens(uli, ulm[1]);
        listEl.appendChild(uli);
      } else if (olm) {
        if (!listEl || listKind !== 'ol') {
          listEl = el('ol', 'xped-richtext-list is-ordered');
          listKind = 'ol';
          box.appendChild(listEl);
        }
        var oli = document.createElement('li');
        appendInlineTokens(oli, olm[1]);
        listEl.appendChild(oli);
      } else {
        listEl = null;
        listKind = '';
        var p = document.createElement('p');
        appendInlineTokens(p, raw);
        box.appendChild(p);
      }
    });
    return box;
  }

  // The editor and the learner share the same portable Markdown subset.
  function richTextMarkdown(editor) {
    function serialize(node) {
      if (node.nodeType === Node.TEXT_NODE) {
        return node.textContent.replace(/\u00a0/g, ' ').replace(/[\\*[\]]/g, '\\$&')
          .replace(/^([ \t]*)(#{2,3}|[-•]|\d+[.)])(?=\s|$)/gm, function (_, indent, marker) {
            return indent + marker.slice(0, -1) + '\\' + marker.slice(-1);
          });
      }
      var text = Array.from(node.childNodes, serialize).join('');
      switch (node.nodeName) {
        case 'BR': return '\n';
        case 'STRONG': case 'B': return text ? '**' + text + '**' : '';
        case 'I': case 'EM': return text ? '[i]' + text + '[/i]' : '';
        case 'U': return text ? '[u]' + text + '[/u]' : '';
        case 'A': {
          var url = root.XpedElearningModel.normalizeCitationLink(node.getAttribute('href')).url;
          return url ? '[' + text + '](' + url.replace(/[\\()]/g, '\\$&') + ')' : text;
        }
        case 'H2': return '## ' + text.trimEnd() + '\n';
        case 'H3': return '### ' + text.trimEnd() + '\n';
        case 'OL': case 'UL':
          return Array.from(node.children, function (li, index) {
            return (node.nodeName === 'OL' ? (index + 1) + '. ' : '- ') + serialize(li).trimEnd() + '\n';
          }).join('');
        case 'DIV': case 'P': return text.replace(/\n$/, '') + '\n';
        default: return text;
      }
    }
    // Chromium may produce a plain text node followed by one or more divs.
    var result = '';
    Array.from(editor.childNodes).forEach(function (child) {
      if (/^(DIV|P|H2|H3|OL|UL)$/.test(child.nodeName) && result && !result.endsWith('\n')) result += '\n';
      result += serialize(child);
    });
    return result.trimEnd();
  }

  function drawProfile(row, questionId) {
    var picked = row.profilePicked ? row.profilePicked(questionId) : [];
    row.querySelectorAll('.xped-profile-option').forEach(function (choice) {
      var on = picked.includes(choice.dataset.option);
      choice.classList.toggle('is-selected', on);
      if (choice.tagName === 'BUTTON') choice.setAttribute('aria-checked', String(on));
    });
  }

  function openDrawing(markup, alt, lang, opener) {
    var viewer = el('dialog', 'xped-drawing-viewer');
    viewer.setAttribute('aria-label', alt);
    var close = el('button', '', root.XpedElearningModel.ui(lang, 'closeDrawing'));
    close.type = 'button';
    close.addEventListener('click', function () { viewer.close(); });
    var body = el('div');
    body.tabIndex = 0;
    body.appendChild(renderSafeInlineSvg(markup, alt));
    viewer.append(close, body);
    viewer.addEventListener('close', function () { viewer.remove(); opener.focus(); });
    document.body.appendChild(viewer);
    viewer.showModal();
  }

  // One look and one animation (in CSS) for every source list, in each view.
  function renderSourcesBox(items, opts) {
    var Model = root.XpedElearningModel;
    var field = opts.field || function (node) { return node; };
    var shell = el('div', 'xped-sources-shell');
    var box = el('details', 'xped-details xped-sources-box');
    box._appDisclosure = true;
    // In the Academy the citations are typed in the box, so it is open while the author edits.
    if (opts.editCitation && academyLook()) box.open = true;
    var summary = el('summary', 'xped-sources-summary');
    var tri = el('span', 'xped-sources-tri');
    tri.setAttribute('aria-hidden', 'true');
    summary.append(tri, field(el('span', 'xped-sources-label', opts.title), opts.titleField));
    box.appendChild(summary);
    var body = el('div', 'xped-details-body xped-sources-body');
    var list = el('ul', 'xped-sources-list');
    items.forEach(function (item, index) {
      var li = el('li');
      var citation = field(el('span', '', item.text), item.citation);
      if (opts.editCitation) opts.editCitation(citation, item, index);
      li.appendChild(citation);
      var linkMeta = Model.normalizeCitationLink(item.url);
      if (linkMeta.url) {
        var link = el('a', 'xped-source-link', linkMeta.host === 'doi.org'
          ? linkMeta.label
          : Model.ui(opts.lang, 'openSource', { host: linkMeta.host }));
        link.href = linkMeta.url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        li.append(document.createTextNode(' '), link);
      }
      list.appendChild(li);
    });
    body.appendChild(list);
    box.appendChild(body);
    shell.appendChild(box);
    return shell;
  }

  // Every source named on a step, once, in a closed box at the end of that step.
  // Sources behind "reveal after answering" get their own box so they stay locked until then.
  function renderStepSources(blocks, ctx) {
    var Model = root.XpedElearningModel;
    var lang = ctx.lang || 'nl';
    var defLang = ctx.defaultLang || 'nl';
    var out = document.createDocumentFragment();
    [false, true].forEach(function (locked) {
      var group = (blocks || []).filter(function (block) {
        return !!(ctx.interactive && block.settings && block.settings.revealAfterAnswer) === locked;
      });
      var items = Model.collectStepSources(group, lang, defLang);
      if (!items.length) return;
      var wrap = el('div', 'xped-block xped-block-sources');
      if (locked) {
        wrap.classList.add(ctx.stepHasAnswered ? 'xped-reveal-unlocked' : 'xped-reveal-locked');
        wrap.setAttribute('data-reveal-after', '1');
      }
      wrap.appendChild(renderSourcesBox(items, {
        lang: lang,
        title: Model.sourcesTitle(group, items.length, lang, defLang),
      }));
      out.appendChild(wrap);
    });
    return out;
  }

  function renderBlock(block, ctx) {
    var scope = blockScope(block, ctx);
    var renderer = Object.prototype.hasOwnProperty.call(RENDERERS, block.type) ? RENDERERS[block.type] : null;
    var node = renderer ? renderer(scope) : scope.wrap;
    if (scope.interactive && learnerControls()) {
      var playback = visualMotion(node, block);
      if (playback) {
        node.append(motionButton(playback));
        // The learner can start a clicker's animation with the same button on a phone.
        requestAnimationFrame(function () { if (node.isConnected) playback.enter(); });
      }
    }
    return node;
  }

  /* What the renderers of all block types share: the context and language, the editing helpers, and the
     wrapper with its reveal cue. */
  function blockScope(block, ctx) {
    var Model = root.XpedElearningModel;
    var Icons = root.XpedElearningIcons;
    var lang = ctx.lang || 'nl';
    var defLang = ctx.defaultLang || 'nl';
    var interactive = !!ctx.interactive;
    var setMediaSource = ctx.setMediaSource || defaultMediaSource;
    var editable = !!ctx.editable;
    var answers = ctx.answers || {};
    var onAnswer = ctx.onAnswer || function () {};
    var onEdit = ctx.onEdit || function () {};
    var onFocusBlock = typeof ctx.onFocusBlock === 'function' ? ctx.onFocusBlock : function () {};
    var onUploadFile = ctx.onUploadFile || null;
    var fetchAggregate = ctx.fetchAggregate || null;
    var assetUrl = ctx.assetUrl || function () { return ''; };
    var stepTitle = String(ctx.stepTitle || '').trim();
    var stepTitleLower = stepTitle.toLowerCase();
    var instanceId = block.id + '-' + (++renderInstance);
    function labelControl(control, heading) {
      if (heading.textContent.trim()) {
        heading.id = 'question-' + instanceId;
        control.setAttribute('aria-labelledby', heading.id);
      } else {
        control.setAttribute('aria-label', stepTitle || Model.ui(lang, 'yourAnswer'));
      }
    }
    var stepHasAnswered = !!ctx.stepHasAnswered;
    var highlightBlockId = ctx.highlightBlockId || '';
    var data = block.data || {};
    function field(node, localized) {
      root.XpedInline?.paint(node, localized, lang, defLang);
      if (ctx.onLocalizedField) ctx.onLocalizedField(node, localized);
      return node;
    }
    // Each editable copy field uses its chosen semantic element in all three views.
    var styleToolbar;
    function styledField(key, defaultTag, className, text) {
      var style = block.settings?.textStyles?.[key];
      var tag = ['p', 'h2', 'h3'].includes(style) ? style : defaultTag;
      var node = el(tag, className, text);
      if (style === tag) node.dataset.textStyle = tag;
      if (!editable) return node;
      node.dataset.formatField = key;
      node.addEventListener('focus', function () {
        styleToolbar?.remove();
        styleToolbar = el('div', 'el-fmt-bar el-field-style');
        styleToolbar.setAttribute('role', 'group');
        styleToolbar.setAttribute('aria-label', root.ElearningHost?.i18n?.t('Text style') || uiText('Text style'));
        var words = academyLook();
        [['p', 'Paragraph'], ['h2', 'Heading 2'], ['h3', 'Heading 3']].forEach(function (option) {
          var button = el('button', 'el-fmt-btn' + (words ? ' el-fmt-word' : ''), words ? styleName(option[0]) : option[0].toUpperCase());
          button.type = 'button';
          button.title = words ? styleName(option[0]) : root.ElearningHost?.i18n?.t(option[1]) || option[1];
          button.setAttribute('aria-label', button.title);
          button.setAttribute('aria-pressed', String(option[0] === tag));
          button.addEventListener('mousedown', function (ev) { ev.preventDefault(); });
          button.addEventListener('click', function (ev) {
            ev.stopPropagation();
            onEdit(block, 'style:' + key, option[0]);
          });
          styleToolbar.appendChild(button);
        });
        node.after(styleToolbar);
      });
      return node;
    }
    function appendCopy(parent, key, className, placeholder) {
      var value = Model.getLocalized(data[key], lang, defLang);
      if (!editable && !value) return;
      var node = styledField(key, 'p', className, value);
      field(node, data[key]);
      parent.appendChild(makeEditable(node, placeholder, editable, function (v) { onEdit(block, key, v); }, notifyFocus));
    }
    var revealAfter = !!(block.settings && block.settings.revealAfterAnswer);

    function notifyFocus() {
      if (editable && block && block.id) onFocusBlock(block.id);
    }

    var wrap = el('div', 'xped-block xped-block-' + block.type);
    wrap.setAttribute('data-block-id', block.id || '');
    if (editable) {
      wrap.addEventListener('focusin', notifyFocus);
    }
    if (highlightBlockId && highlightBlockId === block.id) {
      wrap.classList.add('is-tr-highlighted');
    }
    if (revealAfter && interactive) {
      wrap.classList.add(stepHasAnswered ? 'xped-reveal-unlocked' : 'xped-reveal-locked');
      wrap.setAttribute('data-reveal-after', '1');

    }
    if (revealAfter && editable) {
      var rTag = el('div', 'xped-author-cue');
      if (Icons) rTag.appendChild(Icons.icon('eye', 13));
      rTag.appendChild(document.createTextNode(uiText('Reveals after learner answers')));
      wrap.appendChild(rTag);
    }

    function appendTranscript(host) {
      var tr = Model.getLocalized(data.transcript, lang, defLang);
      if (tr) {
        var det = el('details', 'xped-details is-transcript');
        var sum = document.createElement('summary');
        sum.appendChild(el('span', '', Model.ui(lang, 'transcriptDefault')));
        if (Icons) {
          var ch = Icons.icon('chevronDown', 16);
          ch.classList.add('xped-details-chev');
          sum.appendChild(ch);
        }
        det.appendChild(sum);
        det.appendChild(field(el('div', 'xped-details-body', tr), data.transcript));
        host.appendChild(det);
      }
    }
    return {
      block: block, ctx: ctx, Model: Model, Icons: Icons, lang: lang, defLang: defLang, interactive: interactive,
      setMediaSource: setMediaSource, editable: editable, answers: answers, onAnswer: onAnswer, onEdit: onEdit,
      onUploadFile: onUploadFile, fetchAggregate: fetchAggregate, assetUrl: assetUrl, stepTitleLower: stepTitleLower,
      instanceId: instanceId, labelControl: labelControl, data: data, field: field, styledField: styledField,
      appendCopy: appendCopy, notifyFocus: notifyFocus, wrap: wrap, appendTranscript: appendTranscript
    };
  }

  /* How each type of block is drawn. A renderer gets the scope renderBlock shares (the block, the context,
     the language, the editing helpers and the wrapper with its reveal cue) and returns the wrapper. */
  var RENDERERS = {
    richtext: renderRichtextBlock,
    video: renderVideoBlock,
    image: renderImageBlock,
    audio: renderAudioBlock,
    callout: renderCalloutBlock,
    story: renderStoryBlock,
    sources: renderSourcesBlock,
    stat_highlight: renderStatBlock,
    custom_visual: renderCustomVisualBlock,
    mcq: renderMcqBlock,
    myth_fact: renderMythFactBlock,
    scale: renderScaleBlock,
    reflection: renderReflectionBlock,
    wordcloud: renderWordcloudBlock,
    ranking: renderRankingBlock,
    hotspot: renderHotspotBlock,
    balance_scale: renderBalanceBlock,
    bps_triad: renderTriadBlock,
    mini_plan: renderMiniPlanBlock,
    image_choice: renderPicturesBlock,
    image_cards: renderPicturesBlock,
    profile_form: renderProfileBlock,
    data_table: renderTableBlock,
    statement_flip: renderStatementsBlock,
  };

  /* Text with an optional heading; editable with its own formatting bar. */
  function renderRichtextBlock(scope) {
    var block = scope.block, Model = scope.Model, Icons = scope.Icons, lang = scope.lang, defLang = scope.defLang,
      editable = scope.editable, onEdit = scope.onEdit, data = scope.data, field = scope.field,
      styledField = scope.styledField, notifyFocus = scope.notifyFocus, wrap = scope.wrap;
    var h = Model.getLocalized(data.heading, lang, defLang);
    var b = Model.getLocalized(data.body, lang, defLang);
    if (h || editable) {
      var hEl = styledField('heading', 'h2', 'xped-question-text', h);
      field(hEl, data.heading);
      makeEditable(hEl, uiText('Optional section heading…'), editable, function (v) { onEdit(block, 'heading', v); }, notifyFocus);
      wrap.appendChild(hEl);
    }
    if (editable) {
      var fmtBar = el('div', 'el-fmt-bar');
      fmtBar.setAttribute('role', 'toolbar');
      fmtBar.setAttribute('aria-label', uiText('Text formatting'));
      var linkBox = el('div', 'el-fmt-link-popover');
      linkBox.hidden = true;
      var editor = renderFormattedBody(b);
      editor.classList.add('xped-richtext-editor');
      editor.contentEditable = 'true';
      editor.spellcheck = true;
      editor.setAttribute('role', 'textbox');
      editor.setAttribute('aria-label', uiText('Paragraph text'));
      editor.setAttribute('aria-multiline', 'true');
      editor.setAttribute('data-placeholder', academyLook() ? uiText('builder.writeParagraph') : 'Write a paragraph…');
      // A text shown from the course's other language is marked as such and stays untranslated until it changes.
      field(editor, data.body);
      var shownBody = richTextMarkdown(editor);
      var selectionRange;
      function rememberSelection() {
        var selection = window.getSelection();
        if (selection.rangeCount && editor.contains(selection.getRangeAt(0).commonAncestorContainer)) {
          selectionRange = selection.getRangeAt(0).cloneRange();
        }
      }
      function restoreSelection() {
        editor.focus();
        var selection = window.getSelection();
        if (!selectionRange || !editor.contains(selectionRange.commonAncestorContainer)) {
          selectionRange = document.createRange();
          selectionRange.selectNodeContents(editor);
          selectionRange.collapse(false);
        }
        selection.removeAllRanges();
        selection.addRange(selectionRange);
      }
      function persistBody() {
        onEdit(block, 'body', Model.typedTranslation(editor, richTextMarkdown(editor), shownBody));
        rememberSelection();
      }
      function format(command, value) {
        restoreSelection();
        if (command === 'formatBlock' && value === 'p') {
          if (document.queryCommandState('insertUnorderedList')) document.execCommand('insertUnorderedList');
          if (document.queryCommandState('insertOrderedList')) document.execCommand('insertOrderedList');
        }
        document.execCommand(command, false, value);
        rememberSelection();
      }
      editor.addEventListener('input', persistBody);
      editor.addEventListener('keydown', function (ev) {
        if (ev.altKey || ev.shiftKey || ev.isComposing || !(ev.metaKey || ev.ctrlKey)) return;
        var command = { b: 'bold', i: 'italic', u: 'underline' }[ev.key.toLowerCase()];
        if (!command) return;
        ev.preventDefault();
        ev.stopPropagation();
        rememberSelection();
        format(command);
      });
      editor.addEventListener('focusout', rememberSelection);
      editor.addEventListener('pointerup', rememberSelection);
      editor.addEventListener('keyup', rememberSelection);
      editor.addEventListener('click', function (ev) { ev.stopPropagation(); notifyFocus(); });
      editor.addEventListener('paste', function (ev) {
        ev.preventDefault();
        document.execCommand('insertText', false, ev.clipboardData.getData('text/plain'));
      });
      editor.addEventListener('drop', function (ev) { ev.preventDefault(); });

      var linkTextInp = el('input', 'xped-input el-fmt-link-inp');
      linkTextInp.type = 'text';
      linkTextInp.placeholder = uiText('Link text (e.g. Read guideline)');
      linkTextInp.setAttribute('aria-label', uiText('Link text'));
      var linkUrlInp = el('input', 'xped-input el-fmt-link-inp');
      linkUrlInp.type = 'url';
      linkUrlInp.placeholder = 'https://… or DOI 10.xxxx/…';
      linkUrlInp.setAttribute('aria-label', uiText('Link URL'));
      var linkErr = el('span', 'el-fmt-link-err');
      linkErr.setAttribute('role', 'alert');
      var linkApply = el('button', 'el-btn el-btn-primary el-btn-sm', uiText('Insert link'));
      linkApply.type = 'button';
      var linkCancel = el('button', 'el-btn el-btn-sm', uiText('Cancel'));
      linkCancel.type = 'button';

      function closeLinkBox(restoreFocus) {
        linkBox.hidden = true;
        linkErr.textContent = '';
        if (restoreFocus) restoreSelection();
      }
      linkApply.addEventListener('click', function (ev) {
        ev.stopPropagation();
        var norm = Model.normalizeCitationLink(linkUrlInp.value);
        if (!norm.url) {
          linkErr.textContent = uiText('Enter a valid https:// URL or DOI.');
          linkUrlInp.focus();
          return;
        }
        var label = linkTextInp.value.trim() || norm.label || norm.host;
        var link = document.createElement('a');
        link.href = norm.url;
        link.textContent = label;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        closeLinkBox(true);
        // Keep formatting on a selected label, including bold within the link.
        if (window.getSelection().toString() === label) {
          document.execCommand('createLink', false, norm.url);
        } else {
          document.execCommand('insertHTML', false, link.outerHTML);
        }
      });
      linkCancel.addEventListener('click', function (ev) {
        ev.stopPropagation();
        closeLinkBox(true);
      });
      [linkTextInp, linkUrlInp].forEach(function (inpEl) {
        inpEl.addEventListener('click', function (ev) { ev.stopPropagation(); });
        inpEl.addEventListener('keydown', function (ev) {
          if (ev.key === 'Enter') { ev.preventDefault(); linkApply.click(); }
          if (ev.key === 'Escape') { ev.preventDefault(); closeLinkBox(true); }
        });
      });
      var linkRow = el('div', 'el-fmt-link-row');
      linkRow.append(linkTextInp, linkUrlInp, linkApply, linkCancel);
      linkBox.append(linkRow, linkErr);

      [
        { label: academyLook() ? styleName('p') : 'P', title: uiText('Paragraph (clear heading/list)'), fn: function () { format('formatBlock', 'p'); } },
        { label: academyLook() ? styleName('h2') : 'H2', title: uiText('Section heading'), fn: function () { format('formatBlock', 'h2'); } },
        { label: academyLook() ? styleName('h3') : 'H3', title: uiText('Subheading'), fn: function () { format('formatBlock', 'h3'); } },
        { ico: 'bold', title: uiText('Bold text'), fn: function () { format('bold'); } },
        { label: 'I', mark: 'i', title: uiText('Italic text'), fn: function () { format('italic'); } },
        { label: 'U', mark: 'u', title: uiText('Underline text'), fn: function () { format('underline'); } },
        { ico: 'list', title: uiText('Bullet list (toggle selected lines)'), fn: function () { format('insertUnorderedList'); } },
        { label: '1.', title: uiText('Numbered list (toggle selected lines)'), fn: function () { format('insertOrderedList'); } },
        { ico: 'link', title: uiText('Insert link'), fn: function () {
          restoreSelection();
          linkTextInp.value = window.getSelection().toString().trim();
          linkUrlInp.value = '';
          linkErr.textContent = '';
          linkBox.hidden = false;
          (linkTextInp.value ? linkUrlInp : linkTextInp).focus();
        } },
      ].forEach(function (tool) {
        var tb = el('button', 'el-fmt-btn' + (tool.label && tool.label.length > 2 ? ' el-fmt-word' : ''));
        tb.type = 'button';
        if (tool.mark) tb.classList.add('ac-mark-' + tool.mark);
        tb.title = tool.title;
        tb.setAttribute('aria-label', tool.title);
        if (tool.ico && Icons) tb.appendChild(Icons.icon(tool.ico, 14));
        else tb.textContent = tool.label;
        tb.addEventListener('mousedown', function (ev) { rememberSelection(); ev.preventDefault(); });
        tb.addEventListener('click', function (ev) { ev.stopPropagation(); notifyFocus(); tool.fn(); });
        fmtBar.appendChild(tb);
      });
      wrap.appendChild(fmtBar);
      wrap.appendChild(linkBox);
      wrap.appendChild(editor);
    } else {
      wrap.appendChild(field(renderFormattedBody(b), data.body));
    }
    return wrap;
  }

  /* A video with its title, link field (while editing), caption and transcript. */
  function renderVideoBlock(scope) {
    var block = scope.block, Model = scope.Model, Icons = scope.Icons, lang = scope.lang, defLang = scope.defLang,
      editable = scope.editable, onEdit = scope.onEdit, data = scope.data, field = scope.field,
      styledField = scope.styledField, notifyFocus = scope.notifyFocus, wrap = scope.wrap,
      appendTranscript = scope.appendTranscript;
    var embedSrc = Model.buildEmbedSrc(data, lang);
    // UX-032: Omit empty optional video blocks in learner/preview mode
    if (!editable && !embedSrc) {
      return document.createDocumentFragment();
    }
    var vt = Model.getLocalized(data.title, lang, defLang);
    if (vt || editable) {
      var vth = styledField('title', 'h3', 'xped-question-text', vt);
      field(vth, data.title);
      makeEditable(vth, uiText('Optional video title…'), editable, function (v) { onEdit(block, 'title', v); }, notifyFocus);
      wrap.appendChild(vth);
    }
    if (embedSrc) {
      var frame = el('div', 'xped-video-frame');
      var iframe = document.createElement('iframe');
      iframe.src = embedSrc;
      iframe.title = vt || uiText('Educational video');
      iframe.allow = 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture';
      iframe.allowFullscreen = true;
      iframe.loading = 'lazy';
      frame.appendChild(iframe);
      wrap.appendChild(frame);
    } else {
      var ph = el('div', 'el-dropzone el-video-dropzone');
      if (Icons) ph.appendChild(Icons.icon('video', 24));
      ph.appendChild(el('strong', '', uiText('Add a YouTube or Vimeo Video')));
      // The example of a time stays on one line.
      var linkHint = uiText('Paste any video link below (timestamps like ?t=1m20s are detected automatically).');
      var timeAt = linkHint.indexOf('?t=1m20s');
      var linkHintNode = el('span');
      if (timeAt >= 0) linkHintNode.append(linkHint.slice(0, timeAt), el('span', 'el-nowrap', '?t=1m20s'), linkHint.slice(timeAt + 8));
      else linkHintNode.textContent = linkHint;
      ph.appendChild(linkHintNode);
      var vRow = el('div', 'el-video-inline-row');
      var vInp = document.createElement('input');
      vInp.type = 'url';
      vInp.className = 'xped-input';
      vInp.placeholder = 'https://www.youtube.com/watch?v=…';
      vInp.setAttribute('aria-label', uiText('Video URL'));
      vInp.addEventListener('click', function (e) { e.stopPropagation(); notifyFocus(); });
      var vBtn = el('button', 'el-btn el-btn-primary el-btn-sm', uiText('Embed Video'));
      vBtn.type = 'button';
      vBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        if (vInp.value.trim()) onEdit(block, 'videoUrl', vInp.value.trim());
      });
      vInp.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') {
          e.preventDefault();
          if (vInp.value.trim()) onEdit(block, 'videoUrl', vInp.value.trim());
        }
      });
      vRow.appendChild(vInp);
      vRow.appendChild(vBtn);
      ph.appendChild(vRow);
      wrap.appendChild(ph);
    }
    var cap = Model.getLocalized(data.caption, lang, defLang);
    if (cap || editable) {
      var capEl = styledField('caption', 'p', 'xped-caption', cap);
      field(capEl, data.caption);
      makeEditable(capEl, uiText('Optional caption…'), editable, function (v) { onEdit(block, 'caption', v); }, notifyFocus);
      wrap.appendChild(capEl);
    }
    appendTranscript(wrap);
    return wrap;
  }

  /* A picture in its layout, with side text, caption and free placement while editing. */
  function renderImageBlock(scope) {
    var block = scope.block, Model = scope.Model, lang = scope.lang, defLang = scope.defLang,
      setMediaSource = scope.setMediaSource, editable = scope.editable, onEdit = scope.onEdit,
      onUploadFile = scope.onUploadFile, assetUrl = scope.assetUrl, data = scope.data, field = scope.field,
      styledField = scope.styledField, appendCopy = scope.appendCopy, notifyFocus = scope.notifyFocus,
      wrap = scope.wrap;
    var layout = data.layout || 'full';
    var align = data.align || 'center';
    var imgWrap = el('div', 'xped-image-block layout-' + layout + ' align-' + align);
    var url = Model.resolveMediaUrl(data.media, data.mediaOverrides, lang, assetUrl);
    var fig = el('figure', 'xped-image-figure');
    if (url) {
      var img = document.createElement('img');
      setMediaSource(img, url);
      field(img, data.alt);
      img.alt = Model.getLocalized(data.alt, lang, defLang) || '';
      img.loading = 'lazy';
      if (data.decorative) img.alt = '';
      if (data.crop && data.cropRatio) fig.appendChild(cropFrame(img, data));
      else {
        if (data.crop) img.classList.add('is-cropped');
        if (data.crop) setImageFocal(img, data.focalX, data.focalY);
        fig.appendChild(img);
      }
    } else if (editable) {
      fig.appendChild(createDropzone(
        uiText('Drop an image here or click to upload'),
        uiText('PNG, JPG or WebP — or pick an official xPED illustration on the right'),
        'image/png,image/jpeg,image/webp',
        onUploadFile ? function (file) { onUploadFile(block, file); } : null
      ));
    } else {
      return document.createDocumentFragment();
    }
    var icap = Model.getLocalized(data.caption, lang, defLang);
    if (icap || editable) {
      var fcap = el('figcaption');
      appendCopy(fcap, 'caption', 'xped-caption', uiText('Optional image caption…'));
      fig.appendChild(fcap);
    }
    imgWrap.appendChild(fig);
    if (layout === 'split-left' || layout === 'split-right' || data.sideTextBelow) {
      var side = el('div');
      var sh = Model.getLocalized(data.sideHeading, lang, defLang);
      var sb = Model.getLocalized(data.sideBody, lang, defLang);
      if (sh || editable) {
        var shEl = styledField('sideHeading', 'h3', 'xped-question-text', sh);
        field(shEl, data.sideHeading);
        makeEditable(shEl, uiText('Heading…'), editable, function (v) { onEdit(block, 'sideHeading', v); }, notifyFocus);
        side.appendChild(shEl);
      }
      var sbEl = styledField('sideBody', 'p', 'xped-richtext-body', sb);
      field(sbEl, data.sideBody);
      makeEditable(sbEl, uiText('Supporting explanation beside this visual…'), editable, function (v) { onEdit(block, 'sideBody', v); }, notifyFocus);
      side.appendChild(sbEl);
      imgWrap.appendChild(side);
    }
    wrap.appendChild(imgWrap);
    if (layout === 'freeform') {
      wrap.classList.add('is-freeform-image');
      var fx = Number.isFinite(Number(data.posX)) ? Number(data.posX) : 50;
      var fy = Number.isFinite(Number(data.posY)) ? Number(data.posY) : 50;
      var fw = Number.isFinite(Number(data.widthPct)) ? Number(data.widthPct) : 38;
      setImageFreeform(wrap, fx, fy, fw);
      if (editable) {
        var dragSurface = fig;
        dragSurface.classList.add('is-freeform-draggable');
        dragSurface.title = uiText('Drag to place freely on slide');
        var resizeHandle = el('button', 'xped-freeform-resize');
        resizeHandle.type = 'button';
        resizeHandle.setAttribute('aria-label', uiText('Drag to resize image'));
        fig.appendChild(resizeHandle);

        dragSurface.addEventListener('pointerdown', function (ev) {
          if (ev.target.closest('[contenteditable="true"], button, input, .xped-freeform-resize')) return;
          var host = wrap.closest('.el-canvas-card, .xped-step-card, .xp-slide-card') || wrap.parentElement;
          if (!host) return;
          ev.preventDefault();
          ev.stopPropagation();
          notifyFocus();
          var rect = host.getBoundingClientRect();
          if (!rect.width || !rect.height) return;
          var startX = ev.clientX;
          var startY = ev.clientY;
          var curX = fx;
          var curY = fy;
          wrap.classList.add('is-dragging-freeform');
          function onMove(mv) {
            curX = Math.max(4, Math.min(96, Math.round(fx + ((mv.clientX - startX) / rect.width) * 100)));
            curY = Math.max(6, Math.min(94, Math.round(fy + ((mv.clientY - startY) / rect.height) * 100)));
            setImageFreeform(wrap, curX, curY, fw);
          }
          function onUp() {
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', onUp);
            wrap.classList.remove('is-dragging-freeform');
            if (curX !== fx || curY !== fy) {
              fx = curX;
              fy = curY;
              onEdit(block, 'freeform', { posX: fx, posY: fy, widthPct: fw });
            }
          }
          window.addEventListener('pointermove', onMove);
          window.addEventListener('pointerup', onUp);
        });

        resizeHandle.addEventListener('pointerdown', function (ev) {
          var host = wrap.closest('.el-canvas-card, .xped-step-card, .xp-slide-card') || wrap.parentElement;
          if (!host) return;
          ev.preventDefault();
          ev.stopPropagation();
          notifyFocus();
          var rect = host.getBoundingClientRect();
          if (!rect.width) return;
          var startX = ev.clientX;
          var curW = fw;
          wrap.classList.add('is-dragging-freeform');
          function onMove(mv) {
            curW = Math.max(15, Math.min(95, Math.round(fw + ((mv.clientX - startX) / rect.width) * 180)));
            setImageFreeform(wrap, fx, fy, curW);
          }
          function onUp() {
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', onUp);
            wrap.classList.remove('is-dragging-freeform');
            if (curW !== fw) {
              fw = curW;
              onEdit(block, 'freeform', { posX: fx, posY: fy, widthPct: fw });
            }
          }
          window.addEventListener('pointermove', onMove);
          window.addEventListener('pointerup', onUp);
        });
      }
    }
    return wrap;
  }

  /* A sound file with its title, instruction and transcript. */
  function renderAudioBlock(scope) {
    var block = scope.block, Model = scope.Model, lang = scope.lang, defLang = scope.defLang,
      setMediaSource = scope.setMediaSource, editable = scope.editable, onEdit = scope.onEdit,
      onUploadFile = scope.onUploadFile, assetUrl = scope.assetUrl, data = scope.data, field = scope.field,
      styledField = scope.styledField, wrap = scope.wrap, appendTranscript = scope.appendTranscript;
    var aUrl = Model.resolveMediaUrl(data.media, data.mediaOverrides, lang, assetUrl);
    if (!editable && !aUrl && !Model.getLocalized(data.transcript, lang, defLang)) return document.createDocumentFragment();
    var card = el('div', 'xped-audio-card');
    var at = styledField('title', 'h3', 'xped-question-text', Model.getLocalized(data.title, lang, defLang));
    field(at, data.title);
    makeEditable(at, uiText('Audio exercise title…'), editable, function (v) { onEdit(block, 'title', v); });
    if (editable || at.textContent.trim()) card.appendChild(at);
    var desc = Model.getLocalized(data.description, lang, defLang);
    if (desc || editable) {
      var ad = styledField('description', 'p', 'xped-caption', desc);
      field(ad, data.description);
      makeEditable(ad, uiText('Short instruction for the learner…'), editable, function (v) { onEdit(block, 'description', v); });
      card.appendChild(ad);
    }
    if (aUrl) {
      var audio = document.createElement('audio');
      audio.controls = true;
      setMediaSource(audio, aUrl);
      card.appendChild(audio);
    } else if (editable) {
      card.appendChild(createDropzone(
        uiText('Drop an audio clip here or click to upload'),
        uiText('MP3, M4A or OGG (up to 15 MB)'),
        'audio/*',
        editable && onUploadFile ? function (file) { onUploadFile(block, file); } : null
      ));
    }
    appendTranscript(card);
    wrap.appendChild(card);
    return wrap;
  }

  /* A callout with a title and a message. Its coloured left edge marks it; it has no icon. */
  function renderCalloutBlock(scope) {
    var block = scope.block, Model = scope.Model, lang = scope.lang, defLang = scope.defLang,
      editable = scope.editable, onEdit = scope.onEdit, data = scope.data, field = scope.field,
      styledField = scope.styledField, wrap = scope.wrap;
    var box = el('div', 'xped-callout tone-' + (data.tone || 'tip'));
    var contentCol = el('div');
    var ct = styledField('title', 'h3', 'xped-callout-title', Model.getLocalized(data.title, lang, defLang));
    field(ct, data.title);
    makeEditable(ct, uiText('Key takeaway title…'), editable, function (v) { onEdit(block, 'title', v); });
    var cb = styledField('body', 'p', '', Model.getLocalized(data.body, lang, defLang));
    field(cb, data.body);
    makeEditable(cb, uiText('Write a concise takeaway message…'), editable, function (v) { onEdit(block, 'body', v); });
    if (editable || ct.textContent.trim()) contentCol.appendChild(ct);
    contentCol.appendChild(cb);
    box.appendChild(contentCol);
    wrap.appendChild(box);
    return wrap;
  }

  /* A story: a quote with the speaker's portrait, name and role. */
  function renderStoryBlock(scope) {
    var block = scope.block, Model = scope.Model, lang = scope.lang, defLang = scope.defLang,
      setMediaSource = scope.setMediaSource, editable = scope.editable, onEdit = scope.onEdit,
      assetUrl = scope.assetUrl, data = scope.data, field = scope.field, appendCopy = scope.appendCopy,
      wrap = scope.wrap;
    var sc = el('div', 'xped-story-card');
    var sUrl = Model.resolveMediaUrl(data.media, null, lang, assetUrl);
    if (sUrl) {
      var portrait = el('span', 'xped-story-avatar');
      var av = document.createElement('img');
      framePortrait(av, data);
      setMediaSource(av, sUrl);
      av.alt = data.speakerName || uiText('Speaker');
      portrait.appendChild(av);
      sc.appendChild(portrait);
    }
    var bodyCol = el('div');
    var bq = el('blockquote', 'xped-story-quote');
    appendCopy(bq, 'quote', '', uiText('Write a patient or clinician quote…'));
    bodyCol.appendChild(bq);
    var meta = el('div', 'xped-story-meta');
    var spName = el('strong', '', data.speakerName || (editable ? '' : uiText('Naam')));
    root.XpedInline?.shared(spName, data, 'speakerName');
    if (editable) root.XpedInlineEditor?.bindShared(spName, data, 'speakerName');
    makeEditable(spName, uiText('Speaker name'), editable, function (v) { onEdit(block, 'speakerName', v); });
    meta.appendChild(spName);
    var role = Model.getLocalized(data.speakerRole, lang, defLang);
    if (role || editable) {
      meta.appendChild(document.createTextNode(' · '));
      var roleEl = el('span', '', role);
      field(roleEl, data.speakerRole);
      makeEditable(roleEl, uiText('Role (e.g. Ervaringsverhaal)'), editable, function (v) { onEdit(block, 'speakerRole', v); });
      meta.appendChild(roleEl);
    }
    bodyCol.appendChild(meta);
    sc.appendChild(bodyCol);
    wrap.appendChild(sc);
    return wrap;
  }

  /* A list of sources; on the slide while editing, in the step's source box otherwise. */
  function renderSourcesBlock(scope) {
    var block = scope.block, ctx = scope.ctx, Model = scope.Model, lang = scope.lang, defLang = scope.defLang,
      editable = scope.editable, onEdit = scope.onEdit, data = scope.data, field = scope.field,
      notifyFocus = scope.notifyFocus, wrap = scope.wrap;
    // The player, preview and stage show every source of a step in one box, see renderStepSources.
    if (ctx.combineSources) return document.createDocumentFragment();
    var validSources = (data.items || []).filter(function (item) {
      return editable || Model.getLocalized(item.citation, lang, defLang).trim() || String(item.url || '').trim();
    });
    if (!editable && !validSources.length) {
      return document.createDocumentFragment();
    }
    wrap.appendChild(renderSourcesBox(validSources.map(function (item) {
      return { id: item.id, citation: item.citation, text: Model.getLocalized(item.citation, lang, defLang), url: item.url };
    }), {
      lang: lang,
      title: Model.getLocalized(data.title, lang, defLang) || Model.ui(lang, 'sourcesBar'),
      titleField: data.title,
      field: field,
      editCitation: !editable ? null : function (node, item, index) {
        makeEditable(node, uiText('Add a scientific reference…'), true, function (v) { onEdit(block, 'citation:' + item.id, v); }, notifyFocus);
        slideText(node, 'citation:' + item.id, uiText('Reference ') + (index + 1));
      },
    }));
    return wrap;
  }

  /* A figure card: the number, its bar, the headline, the explanation and the source. */
  // Percentages are linked. Other labels (for instance "7 van 10") keep their independent bar.
  function percentageOf(label) {
    var match = /^\s*(\d+(?:[.,]\d+)?)\s*%\s*$/.exec(label);
    if (!match) return null;
    var value = Number(match[1].replace(',', '.'));
    return value <= 100 ? value : null;
  }

  function barGraphic(name, value) {
    var bar = document.createElementNS(svgNs, 'svg');
    bar.setAttribute('class', name);
    bar.setAttribute('width', '100%');
    bar.setAttribute('aria-hidden', 'true');
    var fill = document.createElementNS(svgNs, 'rect');
    fill.setAttribute('width', Math.min(100, Math.max(0, value || 0)) + '%');
    fill.setAttribute('height', '100%');
    fill.setAttribute('fill', 'currentColor');
    bar.append(fill);
    return bar;
  }

  var motionPreference = learnerControls() && root.matchMedia?.('(prefers-reduced-motion: reduce)');
  function reducedMotion() { return motionPreference?.matches; }

  // The drawing editor can rewind the same, already cleaned SVG without rebuilding it or its text.
  function drawingMotion(svg) {
    if (!svg?.pauseAnimations || !svg.querySelector('animate, animateTransform') || reducedMotion()) return null;
    function pause() { svg.pauseAnimations(); }
    function stop() { pause(); svg.setCurrentTime(0); }
    return {
      pause: pause,
      stop: stop,
      replay: function () { stop(); if (!reducedMotion()) svg.unpauseAnimations(); },
    };
  }

  function seconds(track) {
    // SMIL clock values include "1.5s", "1500ms" and "00:01.5".
    var clock = (track.getAttribute('dur') || '').trim();
    var unit = /ms$/.test(clock) ? .001 : /min$/.test(clock) ? 60 : /h$/.test(clock) ? 3600 : 1;
    var value = clock.split(':').reduce(function (sum, chunk) { return sum * 60 + parseFloat(chunk); }, 0) * unit;
    return Number.isFinite(value) && value > 0 ? value : 0;
  }

  function motionOptions(node, block) {
    var data = block.data || {};
    if (block.type !== 'stat_highlight' && (block.type !== 'custom_visual' || !data.preset || data.preset === 'placeholder')) return null;
    var drawing = data.preset === 'custom-svg';
    // The accessible still has no tracks. Read their original timing off-screen for the author.
    if (drawing && reducedMotion() && node.querySelector('[contenteditable]')) {
      node = renderSafeInlineSvg(data.svgMarkup, '', { motion: true }) || node;
    }
    var tracks = drawing ? Array.from(node.querySelectorAll('animate, animateTransform')) : [];
    var nativeDuration = Math.max(0, ...tracks.map(seconds));
    var preset = { 'alarm-dial': 5.5, 'breathing-circle': 8 }[data.preset];
    var original = nativeDuration || preset || 1.6;
    var authored = data.motion || {};
    return {
      duration: authored.duration ?? original,
      delay: authored.delay || 0,
      loop: authored.loop ?? (!!preset || tracks.some(function (track) { return track.getAttribute('repeatCount') === 'indefinite'; })),
      trigger: authored.trigger || (drawing && !tracks.length ? 'off' : 'entry'),
      original: original,
    };
  }

  // Timing belongs to this copy on the slide. The library's code, including every track's own timing,
  // is never edited. An explicit duration stretches the tracks together, preserving their proportions.
  function visualMotion(node, block) {
    var settings = motionOptions(node, block);
    if (!settings || !node.classList) return null;
    node.motionOptions = settings;
    var data = block.data;
    var drawings = Array.from(node.querySelectorAll('svg.xped-custom-svg-art'));
    var animations = drawings.map(drawingMotion).filter(Boolean);
    var presets = Array.from(node.querySelectorAll('.xped-alarm-needle, .xped-breath-outer, .xped-breath-inner'));
    var label = node.querySelector('.xped-stat-value, .xp-stat-value, .xped-chart-number');
    var fill = node.querySelector('svg:is(.xped-stat-bar, .xp-stat-bar, .xped-summary-bar) rect');
    if (!animations.length && !presets.length && !drawings.length && !fill) return null;
    node.dataset.xpMotion = settings.trigger;
    node.querySelectorAll('animate, animateTransform').forEach(function (track) {
      if (settings.trigger === 'off') return track.remove();
      if (data.motion?.duration && seconds(track)) track.setAttribute('dur', seconds(track) * settings.duration / settings.original + 's');
      if (data.motion?.loop !== undefined) {
        track.setAttribute('repeatCount', settings.loop ? 'indefinite' : '1');
        track.setAttribute('fill', 'freeze');
      }
    });
    if (settings.trigger === 'off' || reducedMotion()) return null;
    var frame = 0;
    var delay = 0;
    var effects = [];
    var text;
    var total;
    var target;
    var playback = { enter: enter, play: play, stop: stop, pending: false, settings: settings, running: false };
    function paint(fraction) {
      var current = total * fraction;
      fill.setAttribute('width', current + '%');
      if (target !== null) {
        var digits = text.match(/[.,](\d+)/)?.[1].length || 0;
        var shown = (Math.floor(current * 10 ** digits) / 10 ** digits).toFixed(digits);
        label.textContent = fraction === 1 ? text : text.replace(/\d+(?:[.,]\d+)?/, text.includes(',') ? shown.replace('.', ',') : shown);
        if (fraction === 1) root.XpedInline?.shared(label, data, 'value');
      }
    }
    function stop() {
      clearTimeout(delay);
      cancelAnimationFrame(frame);
      playback.pending = false;
      animations.forEach(function (animation) { animation.stop(); });
      effects.forEach(function (effect) { effect.cancel(); });
      effects = [];
      if (fill && text !== undefined) { paint(1); text = undefined; }
      playback.running = false;
      playback.onChange?.();
    }
    function prepare() {
      stop();
      if (fill) {
        text = label.textContent;
        target = percentageOf(text);
        total = target ?? Math.min(100, Math.max(0, Number(data.percent) || 0));
        paint(0);
      }
    }
    function run() {
      if (!node.isConnected || reducedMotion()) return stop();
      var ms = settings.duration * 1000;
      var timing = { duration: ms, iterations: settings.loop ? Infinity : 1, easing: 'ease-in-out' };
      animations.forEach(function (animation) { animation.replay(); });
      if (!animations.length) drawings.forEach(function (drawing) {
        effects.push(drawing.animate([{ opacity: 0 }, { opacity: 1 }], timing));
      });
      presets.forEach(function (part) {
        var calm = { transform: 'scale(.84)', opacity: .75 };
        var low = { transform: 'rotate(-42deg)' };
        var frames = part.classList.contains('xped-alarm-needle') ? [low, { transform: 'rotate(36deg)' }, low]
          : [calm, { transform: 'scale(1.16)', opacity: 1 }, calm];
        effects.push(part.animate(frames, timing));
      });
      if (!fill) return;
      var started = performance.now();
      function tick(now) {
        if (!node.isConnected || reducedMotion()) return stop();
        var time = Math.max(0, (now - started) / ms);
        var fraction = Math.min(1, time);
        paint(1 - (1 - fraction) ** 2);
        if (time >= 1 && !settings.loop) return stop();
        // Leave the result readable for a moment before counting up again.
        if (time >= 1 && now - started >= ms + 1000) started = now;
        frame = requestAnimationFrame(tick);
      }
      frame = requestAnimationFrame(tick);
    }
    function play() {
      if (reducedMotion()) return stop();
      prepare();
      playback.started = playback.running = true;
      playback.onChange?.();
      if (settings.delay) delay = setTimeout(run, settings.delay * 1000);
      else run();
    }
    function enter() {
      if (settings.trigger === 'click' && !reducedMotion()) {
        prepare();
        playback.pending = true;
      } else play();
    }
    // Editing a percentage always starts at its final value, even in the middle of a replay.
    if (label?.isContentEditable || label?.hasAttribute('contenteditable')) label.addEventListener('focus', stop);
    animations.forEach(function (animation) { animation.stop(); });
    node.playback = playback;
    return playback;
  }

  function motionButton(playback) {
    var button = el('button', 'xped-motion-play');
    button.type = 'button';
    function update() {
      var looping = playback.settings.loop && playback.running;
      var name = looping ? uiText('motion.stop') : playback.started ? uiText('motion.replay') : uiText('motion.play');
      button.replaceChildren(root.XpedElearningIcons.icon(looping ? 'pause' : playback.started ? 'refresh' : 'play', 16), name);
    }
    button.addEventListener('click', function () {
      if (playback.settings.loop && playback.running) playback.stop();
      else playback.play();
    });
    playback.onChange = update;
    update();
    return button;
  }

  motionPreference?.addEventListener?.('change', function (event) {
    if (event.matches) document.querySelectorAll('[data-xp-motion]').forEach(function (node) { node.playback?.stop(); });
  });

  function renderStatBlock(scope) {
    var block = scope.block, ctx = scope.ctx, Model = scope.Model, lang = scope.lang, defLang = scope.defLang,
      editable = scope.editable, onEdit = scope.onEdit, data = scope.data, field = scope.field,
      styledField = scope.styledField, wrap = scope.wrap;
    var statTone = data.tone || 'bio';
    var statBox = el('div', 'xped-stat-highlight tone-' + statTone);
    // The number is plain text in every language; an earlier editor could leave a language bundle here.
    var statText = typeof data.value === 'string' ? data.value : Model.getLocalized(data.value, lang, defLang);
    var statVal = el('div', 'xped-stat-value', statText || '37%');
    root.XpedInline?.shared(statVal, data, 'value');
    if (editable) {
      root.XpedInlineEditor?.bindShared(statVal, data, 'value');
      makeEditable(statVal, '37%', true, function (v) { onEdit(block, 'value', v); });
    }
    var statBar;
    if (learnerControls()) {
      statBar = barGraphic('xped-stat-bar', percentageOf(statText) ?? data.percent);
    } else {
      statBar = el('progress', 'xped-stat-bar');
      statBar.max = 100;
      statBar.value = Math.max(0, Math.min(100, Number(data.percent) || 0));
      statBar.setAttribute('aria-hidden', 'true');
    }
    var statHead = styledField('headline', 'h3', 'xped-stat-headline', Model.getLocalized(data.headline, lang, defLang));
    field(statHead, data.headline);
    makeEditable(statHead, uiText('Kernboodschap bij dit cijfer…'), editable, function (v) { onEdit(block, 'headline', v); });
    var statCap = styledField('caption', 'p', 'xped-stat-caption', Model.getLocalized(data.caption, lang, defLang));
    field(statCap, data.caption);
    makeEditable(statCap, uiText('Korte toelichting…'), editable, function (v) { onEdit(block, 'caption', v); });
    statBox.append(statVal, statBar, statHead, statCap);
    var srcText = Model.getLocalized(data.sourceLabel, lang, defLang);
    var srcLink = Model.normalizeCitationLink(data.sourceUrl);
    if ((srcText || srcLink.url || editable) && !ctx.combineSources) {
      var srcNode = el(srcLink.url && !editable ? 'a' : 'small', 'xped-stat-source', srcText || srcLink.label);
      if (srcLink.url && !editable) {
        srcNode.href = srcLink.url;
        srcNode.target = '_blank';
        srcNode.rel = 'noopener noreferrer';
      }
      if (editable) {
        field(srcNode, data.sourceLabel);
        makeEditable(srcNode, uiText('Bronvermelding…'), true, function (v) { onEdit(block, 'sourceLabel', v); });
      }
      statBox.append(srcNode);
    }
    wrap.append(statBox);
    return wrap;
  }

  /* A drawing, a built-in animation, a percentage chart or a slot for a coding agent. */
  function renderCustomVisualBlock(scope) {
    var block = scope.block, ctx = scope.ctx, Model = scope.Model, Icons = scope.Icons, lang = scope.lang,
      defLang = scope.defLang, interactive = scope.interactive, editable = scope.editable, onEdit = scope.onEdit,
      data = scope.data, field = scope.field, styledField = scope.styledField, wrap = scope.wrap;
    // Placeholder briefs belong to the authoring canvas.
    if (!editable && !['alarm-dial', 'breathing-circle', 'percentage'].includes(data.preset)
        && !(data.preset === 'custom-svg' && data.svgMarkup)) {
      return document.createDocumentFragment();
    }
    var cvt = Model.getLocalized(data.title, lang, defLang);
    if (cvt || editable) {
      var cvh = styledField('title', 'h3', 'xped-question-text', cvt);
      field(cvh, data.title);
      makeEditable(cvh, uiText('Visual / animation title…'), editable, function (v) { onEdit(block, 'title', v); });
      wrap.appendChild(cvh);
    }

    var preset = data.preset || 'placeholder';
    var heightCls = 'height-' + (data.height || 'medium');
    var cvStage = el('div', 'xped-visual-stage ' + heightCls);

    if (preset === 'percentage') {
      var value = Math.min(100, Math.max(0, Number(data.percentage ?? 50)));
      cvStage.className = 'xped-chart';
      var format = new Intl.NumberFormat(lang, { style: 'percent', maximumFractionDigits: 2 });
      var label = el('strong', 'xped-chart-number', format.format(value / 100));
      var bar;
      if (learnerControls()) {
        bar = barGraphic('xped-summary-bar', value);
        bar.removeAttribute('aria-hidden');
        bar.setAttribute('role', 'progressbar');
        bar.setAttribute('aria-valuenow', value);
      } else {
        bar = el('progress', 'xped-summary-bar');
        bar.max = 100;
        bar.value = value;
      }
      bar.setAttribute('aria-label', Model.getLocalized(data.alt, lang, defLang) || cvt);
      cvStage.append(label, bar);
      if (editable && learnerControls()) {
        var problem = el('span', 'el-chart-problem', uiText('diagram.percentRange'));
        problem.hidden = true;
        problem.setAttribute('role', 'status');
        cvStage.append(problem);
        label.setAttribute('inputmode', 'decimal');
        makeEditable(label, '0%', true, function (text) {
          // Accept a typed number or a pasted percentage, including Dutch/German decimal commas.
          var next = percentageOf(text.trim().replace(/%?$/, '%'));
          var valid = next !== null && !/[.,]\d{3}/.test(text);
          problem.hidden = valid;
          label.setAttribute('aria-invalid', String(!valid));
          if (!valid) return;
          value = next;
          bar.setAttribute('aria-valuenow', next);
          bar.querySelector('rect').setAttribute('width', next + '%');
          onEdit(block, 'percentage', next);
        }, scope.notifyFocus);
        label.spellcheck = false;
        slideText(label, 'percentage', uiText('Percentage (0–100)'));
        label.addEventListener('keydown', function (event) {
          if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); label.blur(); }
        });
        label.addEventListener('blur', function () {
          label.textContent = format.format(value / 100);
          label.removeAttribute('aria-invalid');
          problem.hidden = true;
        });
      }
    } else if (preset === 'alarm-dial') {
      var nsA = 'http://www.w3.org/2000/svg';
      var sA = function (tag, attrs) {
        var n = document.createElementNS(nsA, tag);
        Object.keys(attrs || {}).forEach(function (k) { n.setAttribute(k, String(attrs[k])); });
        return n;
      };
      var svgA = sA('svg', { viewBox: '0 0 360 180', class: 'xped-preset-svg', role: 'img', 'aria-label': Model.getLocalized(data.alt, lang, defLang) || uiText('Alarm sensitivity dial') });
      svgA.appendChild(sA('path', { d: 'M 70 148 A 110 110 0 0 1 290 148', fill: 'none', stroke: 'rgba(255,255,255,0.16)', 'stroke-width': 18, 'stroke-linecap': 'round' }));
      svgA.appendChild(sA('path', { d: 'M 70 148 A 110 110 0 0 1 180 38', fill: 'none', stroke: '#1fe4a9', 'stroke-width': 18, 'stroke-linecap': 'round' }));
      svgA.appendChild(sA('path', { d: 'M 180 38 A 110 110 0 0 1 258 70', fill: 'none', stroke: '#ffd617', 'stroke-width': 18, 'stroke-linecap': 'round' }));
      svgA.appendChild(sA('path', { d: 'M 258 70 A 110 110 0 0 1 290 148', fill: 'none', stroke: '#f27874', 'stroke-width': 18, 'stroke-linecap': 'round' }));
      var needle = sA('g', { class: 'xped-alarm-needle' });
      needle.appendChild(sA('line', { x1: 180, y1: 148, x2: 180, y2: 60, stroke: '#ffffff', 'stroke-width': 5, 'stroke-linecap': 'round' }));
      needle.appendChild(sA('circle', { cx: 180, cy: 148, r: 11, fill: '#ffd617', stroke: '#062940', 'stroke-width': 3 }));
      svgA.appendChild(needle);
      cvStage.classList.add('is-navy');
      cvStage.appendChild(svgA);
    } else if (preset === 'breathing-circle') {
      var nsB = 'http://www.w3.org/2000/svg';
      var sB = function (tag, attrs) {
        var n = document.createElementNS(nsB, tag);
        Object.keys(attrs || {}).forEach(function (k) { n.setAttribute(k, String(attrs[k])); });
        return n;
      };
      var svgB = sB('svg', { viewBox: '0 0 220 220', class: 'xped-preset-svg', role: 'img', 'aria-label': Model.getLocalized(data.alt, lang, defLang) || uiText('Guided calm breathing circle') });
      svgB.appendChild(sB('circle', { cx: 110, cy: 110, r: 86, fill: 'none', stroke: 'rgba(255,255,255,0.16)', 'stroke-width': 2 }));
      svgB.appendChild(sB('circle', { cx: 110, cy: 110, r: 58, fill: 'rgba(31,228,169,0.22)', class: 'xped-breath-outer' }));
      svgB.appendChild(sB('circle', { cx: 110, cy: 110, r: 34, fill: '#1fe4a9', class: 'xped-breath-inner' }));
      cvStage.classList.add('is-navy');
      cvStage.appendChild(svgB);
    } else if (preset === 'custom-svg' && data.svgMarkup) {
      var altText = Model.getLocalized(data.alt, lang, defLang) || cvt || '';
      // A step can show another drawing in this language, for example one with German words.
      var art = Model.drawingFor ? Model.drawingFor(data, lang) : data;
      var inlineArt = renderSafeInlineSvg(art.svgMarkup, altText);
      if (inlineArt) {
        cvStage.appendChild(inlineArt);
        if (editable && ctx.editDrawing) ctx.editDrawing(cvStage, inlineArt);
        // The upright version takes over on a phone. Only the visible one is announced.
        var uprightArt = !editable && art.svgMarkupMobile && renderSafeInlineSvg(art.svgMarkupMobile, altText);
        if (uprightArt) {
          inlineArt.classList.add('is-wide');
          uprightArt.classList.add('is-upright');
          cvStage.appendChild(uprightArt);
        }
        if (interactive && !editable && !uprightArt) {
          var enlarge = el('button', 'xped-enlarge', Model.ui(lang, 'enlargeDrawing'));
          enlarge.type = 'button';
          enlarge.addEventListener('click', function () { openDrawing(art.svgMarkup, altText, lang, enlarge); });
        }
      } else {
        var illustration = el('img', 'xped-custom-svg-art');
        illustration.alt = altText;
        illustration.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(art.svgMarkup);
        cvStage.appendChild(illustration);
      }
    } else if (editable && ctx.editDrawing) {
      ctx.editDrawing(cvStage);
    } else {
      cvStage.classList.add('is-blueprint');
      var bpTop = el('div', 'xped-bp-head');
      var tag = el('span', 'xped-bp-tag');
      if (Icons) tag.appendChild(Icons.icon('wand', 14));
      tag.appendChild(document.createTextNode(uiText('Custom SVG / Animation Slot · #') + (data.slotId || block.id)));
      bpTop.appendChild(tag);
      if (editable) {
        var cpWrap = el('span', 'el-copy-wrap');
        var cpBtn = el('button', 'el-btn el-btn-sm el-copy-btn');
        cpBtn.type = 'button';
        if (Icons) cpBtn.appendChild(Icons.icon('copy', 13));
        cpBtn.appendChild(document.createTextNode(uiText('Copy Agent Brief')));
        var cpStatus = el('span', 'el-copy-tip');
        cpStatus.setAttribute('role', 'status');
        var fallbackWrap = el('div', 'xped-bp-copy-fallback');
        fallbackWrap.hidden = true;
        cpBtn.addEventListener('click', function (e) {
          e.stopPropagation();
          var promptText = 'Build an accessible, prefers-reduced-motion-safe SVG animation for xPEDitie Pijn slot #'
            + (data.slotId || block.id) + ' (height: ' + (data.height || 'medium') + ').\n'
            + 'Brand colors: Navy #062940, Blue #007ACC, Mint #1FE4A9, Yellow #FFD617, Warm Sand #F6F1E9.\n'
            + 'Brief: ' + (data.agentBrief || 'Calm pain education visual.');
          function showFallback() {
            cpBtn.removeAttribute('data-copied');
            cpBtn.setAttribute('data-failed', '');
            cpStatus.textContent = uiText('Clipboard blocked — copy manually below');
            fallbackWrap.textContent = '';
            var fbTa = el('textarea', 'xped-textarea');
            fbTa.rows = 4;
            fbTa.readOnly = true;
            fbTa.value = promptText;
            fbTa.setAttribute('aria-label', uiText('Agent brief text to copy'));
            fbTa.addEventListener('click', function (ev) { ev.stopPropagation(); fbTa.select(); });
            var closeFb = el('button', 'el-btn el-btn-sm', 'Hide');
            closeFb.type = 'button';
            closeFb.addEventListener('click', function (ev) { ev.stopPropagation(); fallbackWrap.hidden = true; });
            fallbackWrap.append(el('p', 'xped-caption', 'Select and press Cmd/Ctrl+C to copy this brief:'), fbTa, closeFb);
            fallbackWrap.hidden = false;
            fbTa.focus();
            fbTa.select();
          }
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(promptText).then(function () {
              fallbackWrap.hidden = true;
              cpBtn.removeAttribute('data-failed');
              cpBtn.setAttribute('data-copied', '');
              cpStatus.textContent = uiText('Brief copied');
              setTimeout(function () {
                cpBtn.removeAttribute('data-copied');
                cpStatus.textContent = '';
              }, 2200);
            }).catch(showFallback);
          } else {
            showFallback();
          }
        });
        cpWrap.append(cpBtn, cpStatus);
        bpTop.appendChild(cpWrap);
      }
      cvStage.appendChild(bpTop);
      if (editable && fallbackWrap) cvStage.appendChild(fallbackWrap);
      var briefP = el('p', 'xped-bp-brief', data.agentBrief || uiText('Describe the SVG or animation you want a coding agent to create here later…'));
      if (editable) {
        field(briefP, data.agentBrief);
        makeEditable(briefP, uiText('Describe the SVG or animation for a coding agent…'), true, function (v) { onEdit(block, 'agentBrief', v); });
      }
      cvStage.appendChild(briefP);
      if (editable) {
        cvStage.appendChild(el('span', 'xped-bp-foot', uiText('Pick a built-in animation preset or paste finished SVG code in Settings →')));
      }
    }

    wrap.appendChild(cvStage);
    if (enlarge) wrap.appendChild(enlarge);
    var cvCap = Model.getLocalized(data.caption, lang, defLang);
    if (cvCap || editable) {
      var cvCapEl = styledField('caption', 'p', 'xped-caption', cvCap);
      field(cvCapEl, data.caption);
      makeEditable(cvCapEl, uiText('Optional visual caption…'), editable, function (v) { onEdit(block, 'caption', v); });
      wrap.appendChild(cvCapEl);
    }
    if (preset === 'percentage' && editable && learnerControls()) {
      // These are the diagram's own source fields. In the player the step's source list groups them.
      var sources = el('div', 'el-chart-source');
      var cite = field(el('span', '', Model.getLocalized(data.citation, lang, defLang)), data.citation);
      var url = el('span', '', data.sourceUrl || '');
      makeEditable(cite, uiText('diagram.citationHint'), true, function (v) { onEdit(block, 'citation', v); }, scope.notifyFocus);
      makeEditable(url, uiText('Source URL or DOI'), true, function (v) { onEdit(block, 'sourceUrl', v); }, scope.notifyFocus);
      url.spellcheck = false;
      sources.append(el('strong', '', uiText('Source citation')),
        slideText(cite, 'citation', uiText('Source citation')), slideText(url, 'sourceUrl', uiText('Source URL or DOI')));
      wrap.append(sources);
    } else if (preset === 'percentage' && !ctx.combineSources) {
      var citationText = Model.getLocalized(data.citation, lang, defLang);
      var source = Model.normalizeCitationLink(data.sourceUrl);
      if (citationText || source.url) {
        var credit = el(source.url ? 'a' : 'p', 'xped-caption', citationText || source.label);
        if (source.url) { credit.href = source.url; credit.target = '_blank'; credit.rel = 'noopener noreferrer'; }
        wrap.appendChild(credit);
      }
    }
    return wrap;
  }

  // Show the explanation for a sample choice without selecting or submitting anything. Live courses use
  // the phone's reveal. In self-paced courses an option may have its own feedback instead.
  function answerPreview(scope, choices, grid, host, showSelfPaced) {
    if (!scope.ctx.answerPreview || !choices.length) return;
    var example = choices.find(function (option) { return !option.isCorrect; }) || choices[0];
    function show() {
      if (scope.ctx.answerPreview.live) {
        var correct = choices.filter(function (option) { return option.isCorrect; });
        host.replaceChildren(root.Xped.dom.answerFeedback({
          lang: scope.lang, courseLang: scope.defLang, explanation: scope.data.explanation,
          text: scope.Model.getLocalized(scope.data.explanation, scope.lang, scope.defLang),
          choiceLabels: [{ label: scope.Model.getLocalized(example.label, scope.lang, scope.defLang),
            localizedMap: example.localizedMap || example.label }],
          exact: example.isCorrect && correct.length === 1,
        }));
      } else {
        showSelfPaced(example.id);
      }
      if (!host.childElementCount) return;
      var label = el('div', 'el-answer-example', scope.ctx.answerPreview.label);
      if (scope.Icons) label.prepend(scope.Icons.icon('phone', 15));
      host.prepend(label);
    }
    show();
    // Typing the option itself on the slide updates the sample without rebuilding the focused field.
    if (scope.editable) grid.addEventListener('input', show);
  }

  /* A question with options: a poll or a knowledge check, with feedback and the group's answers. */
  function renderMcqBlock(scope) {
    var block = scope.block, Model = scope.Model, Icons = scope.Icons, lang = scope.lang, defLang = scope.defLang,
      interactive = scope.interactive, editable = scope.editable, answers = scope.answers, onAnswer = scope.onAnswer,
      onEdit = scope.onEdit, fetchAggregate = scope.fetchAggregate, labelControl = scope.labelControl,
      data = scope.data, field = scope.field, styledField = scope.styledField, notifyFocus = scope.notifyFocus,
      wrap = scope.wrap;
    var qh = styledField('question', 'h3', 'xped-question-text', Model.getLocalized(data.question, lang, defLang));
    field(qh, data.question);
    makeEditable(qh, uiText('Click to write your question…'), editable, function (v) { onEdit(block, 'question', v); }, notifyFocus);
    if (editable || qh.textContent.trim()) wrap.appendChild(qh);
    var sub = Model.getLocalized(data.subtitle, lang, defLang);
    if (sub || editable) {
      var subEl = styledField('subtitle', 'p', 'xped-caption', sub);
      field(subEl, data.subtitle);
      makeEditable(subEl, uiText('Optional helper subtitle…'), editable, function (v) { onEdit(block, 'subtitle', v); }, notifyFocus);
      wrap.appendChild(subEl);
    }
    var current = answers[block.id];
    var allowMulti = !!(block.settings && block.settings.allowMultiple);
    var selectedList = Array.isArray(current) ? current.slice() : (current ? [current] : []);
    var hasGradedKey = (data.graded !== false) && (data.options || []).some(function (o) { return !!o.isCorrect; });
    var needsSubmit = interactive && allowMulti && hasGradedKey && data.checkMode !== 'immediate';
    var isChecked = !needsSubmit ? selectedList.length > 0 : (Array.isArray(current) && current.length > 0);
    var grid = el('div', 'xped-options-grid');
    grid.setAttribute('role', allowMulti || editable ? 'group' : 'radiogroup');
    labelControl(grid, qh);
    var checkRow = el('div', 'xped-mcq-check-row');
    var feedbackHost = el('div');
    feedbackHost.setAttribute('aria-live', 'polite');
    var peerHost = el('div');
    var letters = 'ABCDEFGHIJKLMNOPQRST';
    // A learner chooses by the words and the mark at the end; the editor names the options by their letter.
    var learner = learnerControls() && !editable;

    function evaluateMultiSet(sel) {
      var correctIds = (data.options || []).filter(function (o) { return !!o.isCorrect; }).map(function (o) { return o.id; });
      var selSet = Object.create(null);
      sel.forEach(function (id) { selSet[id] = true; });
      var rightSelected = correctIds.filter(function (id) { return !!selSet[id]; }).length;
      var wrongSelected = sel.filter(function (id) { return correctIds.indexOf(id) < 0; }).length;
      if (rightSelected === correctIds.length && wrongSelected === 0 && correctIds.length > 0) return 'exact';
      if (rightSelected > 0) return 'partial';
      return 'wrong';
    }

    function applyMcqClasses(sel, revealed) {
      var showGrade = revealed && sel.length > 0 && hasGradedKey;
      Array.prototype.forEach.call(grid.children, function (child, i) {
        var o = data.options[i];
        var s = sel.indexOf(o.id) >= 0;
        var cls = 'xped-option-btn';
        if (showGrade) {
          if (o.isCorrect) cls += ' is-correct';
          else if (s) cls += ' is-incorrect';
          else cls += ' is-muted';
          if (s) cls += ' is-chosen';
        } else if (s) {
          cls += ' is-selected is-chosen';
        }
        child.className = cls;
        if (!editable) child.setAttribute('aria-checked', s ? 'true' : 'false');
        if (interactive && !allowMulti) child.tabIndex = s || (!sel.length && i === 0) ? 0 : -1;
        var oldKey = child.querySelector('.xped-option-key');
        if (oldKey) oldKey.remove();
        var badge = child.querySelector('.xped-option-state');
        if (learner) {
          // The mark at the end shows the check or the cross; the words say it under the answer.
          var words = child.querySelector('.xped-option-label');
          if (showGrade && o.isCorrect) words.appendChild(el('span', 'xped-option-key', Model.ui(lang, 'correctChoice')));
          else if (showGrade && s) words.appendChild(el('span', 'xped-option-key sr-only', Model.ui(lang, 'incorrectChoice')));
        } else if (badge) {
          badge.textContent = '';
          if (s) {
            var incorrect = showGrade && !o.isCorrect;
            if (Icons) badge.appendChild(Icons.icon(incorrect ? 'x' : 'check', 16));
            else badge.textContent = incorrect ? '×' : '✓';
          }
          if (showGrade && o.isCorrect) {
            child.appendChild(el('span', 'xped-option-key', Model.ui(lang, 'correctChoice')));
          } else if (showGrade && s) {
            child.appendChild(el('span', 'xped-option-key sr-only', Model.ui(lang, 'incorrectChoice')));
          }
        }
      });
    }

    function showMcqFeedback(sel, revealed) {
      feedbackHost.textContent = '';
      peerHost.textContent = '';
      if (!sel.length || !revealed) return;
      var fbTexts = new Map();
      sel.forEach(function (sid) {
        var opt = (data.options || []).find(function (o) { return o.id === sid; });
        var txt = opt && Model.getLocalized(opt.feedback, lang, defLang);
        if (txt && !fbTexts.has(txt)) fbTexts.set(txt, opt.feedback);
      });
      var expTxt = Model.getLocalized(data.explanation, lang, defLang);
      if (!fbTexts.size && expTxt) fbTexts.set(expTxt, data.explanation);
      var outcome = null;
      if (hasGradedKey) {
        if (allowMulti) {
          outcome = evaluateMultiSet(sel);
        } else {
          var chosenOpt = (data.options || []).find(function (o) { return o.id === sel[0]; });
          outcome = (chosenOpt && chosenOpt.isCorrect) ? 'exact' : 'wrong';
        }
      }
      if (fbTexts.size || hasGradedKey) {
        var boxCls = outcome === 'exact' ? 'is-correct' : (outcome === 'partial' || outcome === 'wrong' ? 'is-gentle' : 'is-neutral');
        var box = el('div', 'xped-feedback-box ' + boxCls);
        if (outcome === 'exact') {
          box.appendChild(el('strong', 'xped-feedback-lead', allowMulti ? Model.ui(lang, 'allCorrect') : Model.ui(lang, 'rightLead')));
        } else if (outcome === 'partial') {
          box.appendChild(el('strong', 'xped-feedback-lead', Model.ui(lang, 'partialCorrect')));
        } else if (outcome === 'wrong') {
          box.appendChild(el('strong', 'xped-feedback-lead', Model.ui(lang, 'wrongMythLead')));
        }
        fbTexts.forEach(function (localized, txt) {
          box.appendChild(field(el('p', 'xped-feedback-text', txt), localized));
        });
        feedbackHost.appendChild(box);
      }
      if (interactive && block.settings && block.settings.showPeerResults && fetchAggregate) {
        fetchAggregate(block.id).then(function (agg) {
          peerHost.textContent = '';
          renderPeerBars(peerHost, block, agg, lang, defLang);
        });
      }
    }

    var checkBtn = null;
    if (needsSubmit) {
      checkBtn = el('button', 'xped-btn xped-btn-primary', Model.ui(lang, 'checkAnswers'));
      checkBtn.type = 'button';
      checkBtn.disabled = selectedList.length === 0;
      checkBtn.addEventListener('click', function () {
        isChecked = true;
        onAnswer(block.id, selectedList.slice());
        applyMcqClasses(selectedList, true);
        showMcqFeedback(selectedList, true);
      });
      checkRow.appendChild(checkBtn);
    }

    (data.options || []).forEach(function (opt, idx) {
      // While editing, the option is no button: its text is a field of its own that the keyboard reaches.
      var btn = el(editable ? 'div' : 'button', 'xped-option-btn');
      var letter = letters[idx] || String(idx + 1);
      if (!editable) {
        btn.type = 'button';
        btn.setAttribute('role', allowMulti ? 'checkbox' : 'radio');
        btn.setAttribute('aria-checked', selectedList.indexOf(opt.id) >= 0 ? 'true' : 'false');
      }
      if (!learner) btn.appendChild(el('span', 'xped-option-letter', letter));
      var lblSpan = field(el('span', 'xped-option-label', Model.getLocalized(opt.label, lang, defLang)), opt.label);
      if (editable) {
        makeEditable(lblSpan, uiText('Option ') + (idx + 1), true, function (v) { onEdit(block, 'option:' + opt.id, v); }, notifyFocus);
        nameEditable(lblSpan, academyLook() ? uiText('builder.optionLetter', { letter: letter }) : uiText('Option ') + letter);
      }
      btn.appendChild(lblSpan);
      if (learner) btn.appendChild(choiceMark(allowMulti));
      else {
        var stateMark = el('span', 'xped-option-state');
        stateMark.setAttribute('aria-hidden', 'true');
        btn.appendChild(stateMark);
      }
      if (interactive) {
        btn.addEventListener('click', function () {
          var nextSel = allowMulti
            ? (selectedList.indexOf(opt.id) >= 0 ? selectedList.filter(function (x) { return x !== opt.id; }) : selectedList.concat([opt.id]))
            : [opt.id];
          selectedList = nextSel;
          if (needsSubmit) {
            if (isChecked) onAnswer(block.id, []);
            isChecked = false;
            if (checkBtn) checkBtn.disabled = selectedList.length === 0;
            applyMcqClasses(nextSel, false);
            showMcqFeedback(nextSel, false);
          } else {
            onAnswer(block.id, allowMulti ? nextSel : nextSel[0]);
            applyMcqClasses(nextSel, true);
            showMcqFeedback(nextSel, true);
          }
        });
      }
      if (interactive && !allowMulti) {
        btn.addEventListener('keydown', function (ev) {
          var delta = ['ArrowRight', 'ArrowDown'].includes(ev.key) ? 1 : (['ArrowLeft', 'ArrowUp'].includes(ev.key) ? -1 : 0);
          if (!delta) return;
          ev.preventDefault();
          var options = grid.children;
          var next = options[(idx + delta + options.length) % options.length];
          next.focus();
          next.click();
        });
      }
      grid.appendChild(btn);
    });
    applyMcqClasses(selectedList, isChecked);
    wrap.appendChild(grid);
    if (needsSubmit) wrap.appendChild(checkRow);

    if (editable) {
      var addOptBtn = el('button', 'el-quiet-add-step', uiText('+ Add option'));
      addOptBtn.type = 'button';
      addOptBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        onEdit(block, 'addOption', '');
      });
      wrap.appendChild(addOptBtn);
    }

    wrap.appendChild(feedbackHost);
    wrap.appendChild(peerHost);
    if (selectedList.length && isChecked) showMcqFeedback(selectedList, true);
    else if (data.graded !== false) answerPreview(scope, data.options || [], grid, feedbackHost, function (id) {
      showMcqFeedback([id], true);
    });
    return wrap;
  }

  /* Myth or fact: a statement, two buttons and the explanation. */
  function renderMythFactBlock(scope) {
    var block = scope.block, ctx = scope.ctx, Model = scope.Model, Icons = scope.Icons, lang = scope.lang,
      defLang = scope.defLang, interactive = scope.interactive, editable = scope.editable, answers = scope.answers,
      onAnswer = scope.onAnswer, onEdit = scope.onEdit, labelControl = scope.labelControl, data = scope.data,
      field = scope.field, styledField = scope.styledField, notifyFocus = scope.notifyFocus, wrap = scope.wrap;
    // ZERO redundant "FABEL / FEIT" eyebrow above the statement!
    var choices = learnerControls()
      ? root.Xped.i18n.statementChoices(data, lang, defLang)
      : ['myth', 'fact'].map(function (id) { return { id: id, label: Model.ui(lang, id) }; });
    function answerLabel(id, className) {
      var option = choices.find(item => item.id === id);
      var label = el('span', className, option?.label || '');
      if (option?.localizedMap) field(label, option.localizedMap);
      return label;
    }
    var stEl = styledField('statement', 'h3', 'xped-question-text', Model.getLocalized(data.statement, lang, defLang));
    field(stEl, data.statement);
    makeEditable(stEl, uiText('Click to write a common pain belief statement…'), editable, function (v) { onEdit(block, 'statement', v); }, notifyFocus);
    if (editable || stEl.textContent.trim()) wrap.appendChild(stEl);

    var picked = answers[block.id] || '';
    var row = el('div', 'xped-myth-row');
    row.setAttribute('role', 'group');
    labelControl(row, stEl);
    var fb = el('div');

    function applyMythClasses(choice) {
      var rightVal = data.correctAnswer || 'myth';
      Array.prototype.forEach.call(row.children, function (c, i) {
        var v = choices[i].id;
        var cls = 'xped-option-btn xped-myth-btn';
        var icoSlot = c.querySelector('.xped-myth-status-ico');
        if (icoSlot) icoSlot.textContent = '';
        c.setAttribute('aria-pressed', choice === v ? 'true' : 'false');
        if (choice) {
          if (v === rightVal) {
            cls += ' is-correct';
            if (icoSlot && Icons) icoSlot.appendChild(Icons.icon('checkCircle', 18));
          } else if (choice === v) {
            cls += ' is-incorrect';
            if (icoSlot && Icons) icoSlot.appendChild(Icons.icon('x', 18));
          } else {
            cls += ' is-muted';
          }
        }
        c.className = cls;
      });
    }

    function drawMythFeedback(choice) {
      fb.textContent = '';
      if (!choice) return;
      var rightVal = data.correctAnswer || 'myth';
      var isRight = choice === rightVal;
      var box = el('div', 'xped-feedback-box ' + (isRight ? 'is-correct' : 'is-gentle'));
      var leadText = isRight ? Model.ui(lang, 'rightLead') : Model.ui(lang, 'wrongMythLead');
      box.appendChild(el('strong', 'xped-feedback-lead', leadText));
      var ansLabel = answerLabel(rightVal);
      var expText = Model.getLocalized(data.explanation, lang, defLang) || '';
      var p = el('p', 'xped-feedback-text');
      if (expText && expText.toLowerCase().indexOf(ansLabel.textContent.toLowerCase()) !== 0) {
        var prefix = el('strong');
        prefix.append(ansLabel, ': ');
        p.appendChild(prefix);
      }
      if (expText) p.appendChild(field(el('span', '', expText), data.explanation));
      var srcMeta = Model.normalizeCitationLink(data.sourceUrl);
      if (srcMeta.url && !ctx.combineSources && !ctx.answerPreview) {
        var a = document.createElement('a');
        a.href = srcMeta.url;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.textContent = ' ' + (Model.getLocalized(data.sourceLabel, lang, defLang) || srcMeta.label || Model.ui(lang, 'sourcesBar'));
        p.appendChild(a);
      }
      if (p.childNodes.length) box.appendChild(p);
      var caption = el('p', 'xped-caption', Model.ui(lang, 'yourAnswer') + ': ');
      caption.appendChild(answerLabel(choice));
      box.appendChild(caption);
      fb.appendChild(box);
    }

    // UX-105: Neutral before answering — zero pre-answer X/Check cues!
    var learner = learnerControls() && !editable;
    choices.forEach(function (option) {
      var val = option.id;
      var btn = el('button', 'xped-option-btn xped-myth-btn');
      btn.type = 'button';
      btn.setAttribute('aria-pressed', picked === val ? 'true' : 'false');
      var name = answerLabel(val, learner ? 'xped-option-label' : '');
      // A learner sees two rows like any other choice, with the mark at the end.
      if (learner) {
        btn.append(name, choiceMark(false));
      } else {
        var icoSlot = el('span', 'xped-myth-status-ico');
        icoSlot.setAttribute('aria-hidden', 'true');
        btn.appendChild(icoSlot);
        btn.appendChild(name);
      }
      if (interactive) {
        btn.addEventListener('click', function () {
          picked = val;
          onAnswer(block.id, val);
          applyMythClasses(val);
          drawMythFeedback(val);
        });
      }
      row.appendChild(btn);
    });
    if (picked) applyMythClasses(picked);
    wrap.appendChild(row);
    wrap.appendChild(fb);
    if (picked) drawMythFeedback(picked);
    else answerPreview(scope, choices, row, fb, drawMythFeedback);
    return wrap;
  }

  /* A scale from its lowest to its highest number, with the group's average. */
  function renderScaleBlock(scope) {
    var block = scope.block, Model = scope.Model, lang = scope.lang, defLang = scope.defLang,
      interactive = scope.interactive, editable = scope.editable, answers = scope.answers, onAnswer = scope.onAnswer,
      onEdit = scope.onEdit, fetchAggregate = scope.fetchAggregate, instanceId = scope.instanceId,
      labelControl = scope.labelControl, data = scope.data, field = scope.field, styledField = scope.styledField,
      notifyFocus = scope.notifyFocus, wrap = scope.wrap;
    var sq = styledField('question', 'h3', 'xped-question-text', Model.getLocalized(data.question, lang, defLang));
    field(sq, data.question);
    makeEditable(sq, uiText('Click to write your scale prompt…'), editable, function (v) { onEdit(block, 'question', v); }, notifyFocus);
    if (editable || sq.textContent.trim()) wrap.appendChild(sq);
    var minV = Number.isFinite(data.min) ? data.min : 0;
    var maxV = Number.isFinite(data.max) ? data.max : 10;
    var midV = Math.round((minV + maxV) / 2);
    var hasValue = answers[block.id] !== undefined && answers[block.id] !== null && answers[block.id] !== '';
    var curVal = hasValue ? Number(answers[block.id]) : midV;
    var feedbackText = Model.getLocalized(data.feedback, lang, defLang);
    function scaleEnds(id) {
      var ends = el('div', 'xped-scale-labels');
      ends.id = id;
      ends.appendChild(field(el('span', '', Model.scaleEndLabel(minV, Model.getLocalized(data.minLabel, lang, defLang))), data.minLabel));
      ends.appendChild(field(el('span', '', Model.scaleEndLabel(maxV, Model.getLocalized(data.maxLabel, lang, defLang))), data.maxLabel));
      return ends;
    }
    if (learnerControls() && maxV > minV && maxV - minV <= 10) {
      // Numbers to tap, as on the live phone and as the scores of the balance: nobody has to aim with a slider.
      // More than six numbers stand in two even rows.
      var count = maxV - minV + 1;
      var numbers = el('div', 'xped-number-grid');
      numbers.dataset.columns = String(count <= 6 ? count : Math.ceil(count / 2));
      numbers.setAttribute('role', 'radiogroup');
      labelControl(numbers, sq);
      var endsId = 'scale-end-' + instanceId;
      numbers.setAttribute('aria-describedby', endsId);
      var chosenNumber = hasValue ? curVal : null;
      var peerNumbers = el('div');
      var drawNumbers = function () {
        Array.prototype.forEach.call(numbers.children, function (number) {
          var on = Number(number.dataset.value) === chosenNumber;
          number.classList.toggle('is-selected', on);
          number.setAttribute('aria-checked', String(on));
          number.tabIndex = on || (chosenNumber === null && Number(number.dataset.value) === minV) ? 0 : -1;
        });
      };
      var chooseNumber = function (value) {
        chosenNumber = value;
        drawNumbers();
        onAnswer(block.id, value);
        if (block.settings && block.settings.showPeerResults && fetchAggregate) {
          fetchAggregate(block.id).then(function (agg) {
            peerNumbers.textContent = '';
            renderPeerBars(peerNumbers, block, agg, lang, defLang);
          });
        }
      };
      for (var value = minV; value <= maxV; value += 1) {
        var number = el('button', 'xped-number', String(value));
        number.type = 'button';
        number.dataset.value = String(value);
        number.setAttribute('role', 'radio');
        number.disabled = !interactive;
        numbers.appendChild(number);
      }
      if (interactive) {
        numbers.addEventListener('click', function (event) {
          var number = event.target.closest('.xped-number');
          if (number) chooseNumber(Number(number.dataset.value));
        });
        // Arrow keys move along the numbers, as in any group of radio buttons.
        numbers.addEventListener('keydown', function (event) {
          var delta = ['ArrowRight', 'ArrowDown'].includes(event.key) ? 1 : (['ArrowLeft', 'ArrowUp'].includes(event.key) ? -1 : 0);
          var from = event.target.closest('.xped-number');
          if (!delta || !from) return;
          event.preventDefault();
          var next = Math.min(maxV, Math.max(minV, Number(from.dataset.value) + delta));
          chooseNumber(next);
          numbers.querySelector('[data-value="' + next + '"]').focus();
        });
      }
      drawNumbers();
      wrap.append(numbers, scaleEnds(endsId));
      if (feedbackText) wrap.appendChild(el('p', 'xped-caption', feedbackText));
      wrap.appendChild(peerNumbers);
      return wrap;
    }
    var sw = el('div', 'xped-scale-wrap' + (!hasValue && interactive ? ' is-untouched' : ''));
    var topRow = el('div', 'xped-step-kicker-row');
    topRow.appendChild(el('span', '', Model.ui(lang, 'yourAnswer')));
    var pillWrap = el('div', 'el-btn-row');
    var pill = el('span', 'xped-scale-value-pill' + (!hasValue && interactive ? ' is-untouched' : ''), hasValue || !interactive ? String(curVal) : Model.ui(lang, 'notChosenYet'));
    pillWrap.appendChild(pill);
    var midBtn = null;
    if (interactive && !hasValue) {
      midBtn = el('button', 'xped-btn xped-btn-ghost xped-scale-mid-btn', Model.ui(lang, 'chooseMidpoint', { n: midV }));
      midBtn.type = 'button';
      pillWrap.appendChild(midBtn);
    }
    topRow.appendChild(pillWrap);
    sw.appendChild(topRow);

    var slider = document.createElement('input');
    slider.type = 'range';
    slider.className = 'xped-range';
    slider.min = String(minV);
    slider.max = String(maxV);
    slider.value = String(curVal);
    labelControl(slider, sq);
    var lblsId = 'scale-end-' + instanceId;
    slider.setAttribute('aria-describedby', lblsId);
    slider.setAttribute('aria-valuetext', hasValue ? String(curVal) : Model.ui(lang, 'notChosenYet'));

    var peerHostS = el('div');
    function commitScaleVal(valNum, loadPeers) {
      hasValue = true;
      sw.classList.remove('is-untouched');
      pill.classList.remove('is-untouched');
      pill.textContent = String(valNum);
      slider.value = String(valNum);
      slider.setAttribute('aria-valuetext', String(valNum));
      if (midBtn && midBtn.parentNode) midBtn.remove();
      onAnswer(block.id, valNum);
      if (loadPeers && block.settings && block.settings.showPeerResults && fetchAggregate) {
        fetchAggregate(block.id).then(function (agg) {
          peerHostS.textContent = '';
          renderPeerBars(peerHostS, block, agg, lang, defLang);
        });
      }
    }
    if (interactive) {
      if (midBtn) midBtn.addEventListener('click', function () { commitScaleVal(midV, true); });
      slider.addEventListener('input', function () { commitScaleVal(Number(slider.value), false); });
      slider.addEventListener('change', function () { commitScaleVal(Number(slider.value), true); });
      slider.addEventListener('pointerup', function () {
        if (!hasValue) commitScaleVal(Number(slider.value), true);
      });
    }
    sw.appendChild(slider);
    sw.appendChild(scaleEnds(lblsId));
    wrap.appendChild(sw);
    if (feedbackText) wrap.appendChild(el('p', 'xped-caption', feedbackText));
    wrap.appendChild(peerHostS);
    return wrap;
  }

  /* A reflection: a prompt and a text field. */
  function renderReflectionBlock(scope) {
    var block = scope.block, ctx = scope.ctx, Model = scope.Model, lang = scope.lang, defLang = scope.defLang,
      interactive = scope.interactive, editable = scope.editable, answers = scope.answers, onAnswer = scope.onAnswer,
      onEdit = scope.onEdit, instanceId = scope.instanceId, labelControl = scope.labelControl, data = scope.data,
      field = scope.field, styledField = scope.styledField, wrap = scope.wrap;
    var rp = styledField('prompt', 'h3', 'xped-question-text', Model.getLocalized(data.prompt, lang, defLang));
    field(rp, data.prompt);
    makeEditable(rp, uiText('Click to write your reflection prompt…'), editable, function (v) { onEdit(block, 'prompt', v); });
    if (editable || rp.textContent.trim()) wrap.appendChild(rp);
    var ta = document.createElement('textarea');
    ta.className = 'xped-textarea';
    ta.rows = 4;
    labelControl(ta, rp);
    if (ctx.collectResponses) {
      var reflectionNote = el('p', 'xped-caption', Model.ui(lang, 'reflectionAccess'));
      reflectionNote.id = 'reflection-access-' + instanceId;
      wrap.appendChild(reflectionNote);
      ta.setAttribute('aria-describedby', reflectionNote.id);
    }
    field(ta, data.placeholder);
    ta.placeholder = Model.getLocalized(data.placeholder, lang, defLang);
    ta.value = String(answers[block.id] || '');
    ta.readOnly = !interactive;
    if (interactive) ta.addEventListener('input', function () { onAnswer(block.id, ta.value); });
    wrap.appendChild(ta);
    return wrap;
  }

  /* A word cloud: a question, a word field and the group's words. */
  function renderWordcloudBlock(scope) {
    var block = scope.block, ctx = scope.ctx, Model = scope.Model, lang = scope.lang, defLang = scope.defLang,
      interactive = scope.interactive, editable = scope.editable, answers = scope.answers, onAnswer = scope.onAnswer,
      onEdit = scope.onEdit, fetchAggregate = scope.fetchAggregate, instanceId = scope.instanceId,
      labelControl = scope.labelControl, data = scope.data, field = scope.field, styledField = scope.styledField,
      notifyFocus = scope.notifyFocus, wrap = scope.wrap;
    var wq = styledField('question', 'h3', 'xped-question-text', Model.getLocalized(data.question, lang, defLang));
    field(wq, data.question);
    makeEditable(wq, uiText('Click to write your word cloud question…'), editable, function (v) { onEdit(block, 'question', v); }, notifyFocus);
    if (editable || wq.textContent.trim()) wrap.appendChild(wq);
    var maxW = data.maxWords || 3;
    var words = Array.isArray(answers[block.id]) ? answers[block.id].slice() : [];
    var rowW = el('div', 'xped-input-actions');
    var inp = document.createElement('input');
    inp.type = 'text';
    inp.className = 'xped-input';
    field(inp, data.placeholder);
    inp.placeholder = Model.getLocalized(data.placeholder, lang, defLang) || Model.ui(lang, 'addWordPlaceholder');
    labelControl(inp, wq);
    if (ctx.sharedAnswer) {
      var wordNotice = el('p', 'xped-caption', Model.ui(lang, 'sharedWords'));
      wordNotice.id = 'wordcloud-access-' + instanceId;
      wrap.appendChild(wordNotice);
      inp.setAttribute('aria-describedby', wordNotice.id);
    }
    inp.disabled = !interactive;
    // Adding what was typed is the main action of the field: the same navy pill as on the live phone and in the balance.
    var addBtn = el('button', 'xped-btn ' + (learnerControls() ? 'xped-btn-primary' : 'xped-btn-secondary'), Model.ui(lang, 'addWordBtn'));
    addBtn.type = 'button';
    addBtn.disabled = !interactive;
    var countLine = el('p', 'xped-caption xped-limit-meta');
    countLine.setAttribute('aria-live', 'polite');
    var maxCharacters = 40;
    var lengthHelp = interactive && academyPlayer() ? uiText('validation.wordLength', { count: maxCharacters }) : '';
    if (lengthHelp) {
      countLine.id = 'wordcloud-limit-' + instanceId;
      inp.setAttribute('aria-describedby', [inp.getAttribute('aria-describedby'), countLine.id].filter(Boolean).join(' '));
      inp.addEventListener('input', function () {
        if (tooLong() !== (inp.getAttribute('aria-invalid') === 'true')) updateWordCount(false);
      });
    }
    // Room for a row of words is kept from the start, so adding one does not push the next question down.
    var tagsBox = el('div', 'xped-word-tags' + (interactive ? ' has-room' : ''));
    var peerBoxW = el('div');

    // The service counts Unicode code points after trimming. Leave a long paste intact for correction.
    function tooLong() {
      if (!lengthHelp) return false;
      var value = inp.value.trim();
      return value.length > maxCharacters * 2 || Array.from(value).length > maxCharacters;
    }
    function updateWordCount(limitHit) {
      var invalid = tooLong();
      if (lengthHelp) inp.setAttribute('aria-invalid', String(invalid));
      countLine.classList.toggle('is-warn', limitHit || invalid);
      if (invalid) countLine.textContent = lengthHelp;
      else if (limitHit) countLine.textContent = Model.ui(lang, 'wordsLimitReached', { max: maxW });
      else {
        countLine.textContent = Model.ui(lang, 'wordsRemaining', { n: words.length, max: maxW });
        if (lengthHelp) countLine.append('. ', el('span', 'xped-word-limit', lengthHelp));
      }
    }

    function drawTags(focusIndex) {
      tagsBox.textContent = '';
      var rmButtons = [];
      words.forEach(function (w, idx) {
        var chip = el('span', 'xped-word-chip');
        chip.appendChild(el('span', '', w));
        if (interactive) {
          var rm = el('button', 'xped-word-rm', '×');
          rm.type = 'button';
          rm.setAttribute('aria-label', Model.ui(lang, 'removeWord', { word: w }));
          rm.addEventListener('click', function () {
            words.splice(idx, 1);
            onAnswer(block.id, words.slice());
            drawTags(Math.min(idx, words.length - 1));
          });
          rmButtons.push(rm);
          chip.appendChild(rm);
        }
        tagsBox.appendChild(chip);
      });
      updateWordCount(false);
      if (typeof focusIndex === 'number') {
        if (rmButtons[focusIndex]) rmButtons[focusIndex].focus();
        else if (interactive) inp.focus();
      }
    }

    function addWord() {
      var val = inp.value.trim();
      if (!val) return;
      if (tooLong()) {
        updateWordCount(false);
        inp.focus();
        return;
      }
      if (words.length >= maxW) {
        updateWordCount(true);
        return;
      }
      words.push(val);
      inp.value = '';
      onAnswer(block.id, words.slice());
      drawTags();
      if (block.settings && block.settings.showPeerResults && fetchAggregate) {
        fetchAggregate(block.id).then(function (agg) {
          peerBoxW.textContent = '';
          renderPeerBars(peerBoxW, block, agg, lang, defLang);
        });
      }
    }
    if (interactive) {
      addBtn.addEventListener('click', addWord);
      inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); addWord(); } });
    }
    rowW.appendChild(inp);
    rowW.appendChild(addBtn);
    wrap.appendChild(rowW);
    wrap.appendChild(countLine);
    wrap.appendChild(tagsBox);
    wrap.appendChild(peerBoxW);
    drawTags();
    return wrap;
  }

  /* A ranking: items to put in order by dragging or with the arrow buttons. */
  function renderRankingBlock(scope) {
    var block = scope.block, Model = scope.Model, Icons = scope.Icons, lang = scope.lang, defLang = scope.defLang,
      interactive = scope.interactive, editable = scope.editable, answers = scope.answers, onAnswer = scope.onAnswer,
      onEdit = scope.onEdit, data = scope.data, field = scope.field, styledField = scope.styledField,
      notifyFocus = scope.notifyFocus, wrap = scope.wrap;
    var rq = styledField('question', 'h3', 'xped-question-text', Model.getLocalized(data.question, lang, defLang));
    field(rq, data.question);
    makeEditable(rq, uiText('Click to write your ranking prompt…'), editable, function (v) { onEdit(block, 'question', v); }, notifyFocus);
    if (editable || rq.textContent.trim()) wrap.appendChild(rq);
    var items = data.items || [];
    var saved = answers[block.id];
    var order = items.map(function (item) { return item.id; });
    if (Array.isArray(saved)) {
      if (academyPlayer()) {
        // Keep each surviving item once. New items follow in course order until the learner moves one.
        var remaining = new Set(order);
        order = saved.filter(function (id) { return remaining.delete(id); }).concat(Array.from(remaining));
      } else if (saved.length === items.length) order = saved.slice();
    }
    var liveRank = el('span', 'sr-only');
    liveRank.setAttribute('aria-live', 'polite');
    var listEl = el('div', 'xped-options-grid');

    function drawRank(focusTarget) {
      listEl.textContent = '';
      order.forEach(function (id, idx) {
        var item = items.find(function (it) { return it.id === id; });
        if (!item) return;
        var itemLabel = Model.getLocalized(item.label, lang, defLang);
        var r = el('div', 'xped-rank-item');
        var left = el('div', 'el-btn-row');
        left.appendChild(el('span', 'xped-rank-pos', String(idx + 1)));
        left.appendChild(field(el('span', '', itemLabel), item.label));
        r.appendChild(left);
        if (interactive) {
          var acts = el('div', 'el-btn-row');
          var up = el('button', 'el-icon-btn');
          up.type = 'button';
          up.setAttribute('aria-label', Model.ui(lang, 'up') + ' - ' + itemLabel);
          up.setAttribute('data-rank-id', id);
          up.setAttribute('data-rank-dir', 'up');
          up.disabled = idx === 0;
          if (Icons) up.appendChild(Icons.icon('chevronUp', 16));
          up.addEventListener('click', function () {
            var tmp = order[idx - 1];
            order[idx - 1] = order[idx];
            order[idx] = tmp;
            onAnswer(block.id, order.slice());
            liveRank.textContent = Model.ui(lang, 'movedItem', { label: itemLabel, pos: idx, total: order.length });
            drawRank({ id: id, dir: idx - 1 === 0 ? 'down' : 'up' });
          });
          var dn = el('button', 'el-icon-btn');
          dn.type = 'button';
          dn.setAttribute('aria-label', Model.ui(lang, 'down') + ' - ' + itemLabel);
          dn.setAttribute('data-rank-id', id);
          dn.setAttribute('data-rank-dir', 'down');
          dn.disabled = idx === order.length - 1;
          if (Icons) dn.appendChild(Icons.icon('chevronDown', 16));
          dn.addEventListener('click', function () {
            var tmp = order[idx + 1];
            order[idx + 1] = order[idx];
            order[idx] = tmp;
            onAnswer(block.id, order.slice());
            liveRank.textContent = Model.ui(lang, 'movedItem', { label: itemLabel, pos: idx + 2, total: order.length });
            drawRank({ id: id, dir: idx + 1 === order.length - 1 ? 'up' : 'down' });
          });
          acts.appendChild(up);
          acts.appendChild(dn);
          r.appendChild(acts);
        }
        listEl.appendChild(r);
      });
      if (focusTarget) {
        var nextFocus = listEl.querySelector('button[data-rank-id="' + CSS.escape(focusTarget.id) + '"][data-rank-dir="' + focusTarget.dir + '"]');
        if (nextFocus && !nextFocus.disabled) nextFocus.focus();
      }
    }
    drawRank();
    wrap.appendChild(liveRank);
    wrap.appendChild(listEl);
    return wrap;
  }

  /* A picture with points to open; while editing, points are placed and moved on it. */
  function renderHotspotBlock(scope) {
    var block = scope.block, ctx = scope.ctx, Model = scope.Model, lang = scope.lang, defLang = scope.defLang,
      interactive = scope.interactive, setMediaSource = scope.setMediaSource, editable = scope.editable,
      answers = scope.answers, onAnswer = scope.onAnswer, onEdit = scope.onEdit, assetUrl = scope.assetUrl,
      data = scope.data, field = scope.field, styledField = scope.styledField, notifyFocus = scope.notifyFocus,
      wrap = scope.wrap;
    var ht = styledField('title', 'h3', 'xped-question-text', Model.getLocalized(data.title, lang, defLang));
    field(ht, data.title);
    makeEditable(ht, uiText('Interactive visual title…'), editable, function (v) { onEdit(block, 'title', v); }, notifyFocus);
    if (editable || ht.textContent.trim()) wrap.appendChild(ht);
    var inst = Model.getLocalized(data.instruction, lang, defLang);
    if (inst || editable) {
      wrap.appendChild(field(el('p', 'xped-caption', editable ? uiText('Tip: click the image to add a pin, or drag any pin to reposition it.') : inst), data.instruction));
    }
    var hUrl = Model.resolveMediaUrl(data.media, null, lang, assetUrl);
    var rawPins = data.pins || [];
    // UX-043: Omit blank/unlabelled pins in learner/preview mode
    var pins = editable ? rawPins : rawPins.filter(function (p) {
      return Model.getLocalized(p.label, lang, defLang).trim() && Model.getLocalized(p.detail, lang, defLang).trim();
    });
    if (!editable && !pins.length) return document.createDocumentFragment();
    // UX-044: Start unanswered hotspots in neutral state (restore saved choice on return)
    var savedPinId = answers[block.id] || '';
    var activePinId = pins.some(function (p) { return p.id === savedPinId; })
      ? savedPinId
      : (editable ? ((ctx.selectedPinId && pins.some(function (p) { return p.id === ctx.selectedPinId; }) ? ctx.selectedPinId : (pins[0] && pins[0].id)) || '') : '');
    var detailBox = el('div');

    function drawPinDetail(pid) {
      detailBox.textContent = '';
      var pin = pins.find(function (p) { return p.id === pid; });
      if (!pin) {
        if (pins.length) {
          detailBox.appendChild(el('p', 'xped-caption xped-hotspot-prompt', Model.ui(lang, 'hotspotUnselected')));
        }
        return;
      }
      var box = el('div', 'xped-feedback-box is-neutral');
      var lblTxt = Model.getLocalized(pin.label, lang, defLang);
      var pinTitle = field(el('strong', 'xped-pin-title', lblTxt), pin.label);
      var pinBody = field(el('p', 'xped-pin-detail', Model.getLocalized(pin.detail, lang, defLang)), pin.detail);
      // The point's button carries its name. The editor may update it when the typing pauses (ctx.afterTyping), so that
      // undo takes back what was typed; a name still shown from the other language stays on the button.
      var chipName = '';
      var showChipName = function () {
        var chipLabel = fbBar.querySelector('[data-pin-id="' + CSS.escape(pin.id) + '"] .xped-pin-label');
        if (chipLabel) chipLabel.textContent = chipName;
      };
      makeEditable(pinTitle, uiText('Name this point…'), editable, function (v) {
        onEdit(block, 'pinLabel:' + pin.id, v);
        chipName = v || (pinTitle.classList.contains('el-untranslated') ? pinTitle.textContent : v);
        if (ctx.afterTyping) ctx.afterTyping(showChipName);
        else showChipName();
      }, notifyFocus);
      makeEditable(pinBody, uiText('Explain this point…'), editable, function (v) { onEdit(block, 'pinDetail:' + pin.id, v); }, notifyFocus);
      if (editable) {
        // The texts of the chosen point are typed here; its number is the one in the settings and on its button.
        var number = pins.indexOf(pin) + 1;
        slideText(pinTitle, 'pinLabel:' + pin.id, uiText('builder.pointTitle', { n: number }));
        slideText(pinBody, 'pinDetail:' + pin.id, uiText('builder.pointDetail', { n: number }));
      }
      box.append(pinTitle, pinBody);
      detailBox.appendChild(box);
    }

    function selectPin(pin) {
      activePinId = pin.id;
      if (interactive) onAnswer(block.id, pin.id);
      if (editable) onEdit(block, 'selectPin', pin.id);
      wrap.querySelectorAll('.xped-hotspot-pin').forEach(function (point, index) {
        point.classList.toggle('is-active', pins[index] && pins[index].id === pin.id);
      });
      fbBar.querySelectorAll('button').forEach(function (button, index) {
        button.setAttribute('aria-pressed', String(pins[index] && pins[index].id === pin.id));
      });
      drawPinDetail(pin.id);
    }

    if (hUrl) {
      var stage = el('div', 'xped-hotspot-stage' + (editable ? ' is-placeable' : ''));
      var himg = document.createElement('img');
      setMediaSource(himg, hUrl);
      field(himg, data.alt);
      himg.alt = Model.getLocalized(data.alt, lang, defLang) || '';
      stage.appendChild(himg);
      var draggedPin = false;
      if (editable) {
        stage.addEventListener('click', function (e) {
          if (draggedPin) { draggedPin = false; return; }
          if (e.target.closest('.xped-hotspot-pin')) return;
          e.stopPropagation();
          notifyFocus();
          var rect = stage.getBoundingClientRect();
          var x = Math.max(2, Math.min(98, Math.round(((e.clientX - rect.left) / rect.width) * 100)));
          var y = Math.max(2, Math.min(98, Math.round(((e.clientY - rect.top) / rect.height) * 100)));
          onEdit(block, 'addPin', { x: x, y: y });
        });
      }
      var ns = 'http://www.w3.org/2000/svg';
      var overlay = document.createElementNS(ns, 'svg');
      overlay.classList.add('xped-hotspot-overlay');
      overlay.setAttribute('aria-hidden', 'true');
      pins.forEach(function (pin, idx) {
        var point = pinMarker(pin, idx + 1);
        point.classList.toggle('is-active', pin.id === activePinId);
        var circle = point.querySelector('circle');

        if (editable) {
          var dragging = false;
          var moved = false;
          var curX = pin.x ?? 50;
          var curY = pin.y ?? 50;
          circle.addEventListener('pointerdown', function (ev) {
            ev.stopPropagation();
            notifyFocus();
            dragging = true;
            moved = false;
            if (circle.setPointerCapture) {
              try { circle.setPointerCapture(ev.pointerId); } catch (_e) {}
            }
          });
          circle.addEventListener('pointermove', function (ev) {
            if (!dragging) return;
            var rect = stage.getBoundingClientRect();
            if (!rect.width || !rect.height) return;
            curX = Math.max(2, Math.min(98, Math.round(((ev.clientX - rect.left) / rect.width) * 100)));
            curY = Math.max(2, Math.min(98, Math.round(((ev.clientY - rect.top) / rect.height) * 100)));
            point.setAttribute('x', curX + '%');
            point.setAttribute('y', curY + '%');
            moved = true;
          });
          circle.addEventListener('pointerup', function (ev) {
            if (!dragging) return;
            dragging = false;
            ev.stopPropagation();
            if (moved) {
              draggedPin = true;
              onEdit(block, 'movePin', { id: pin.id, x: curX, y: curY });
            } else {
              selectPin(pin);
            }
          });
          circle.addEventListener('pointercancel', function () {
            dragging = false;
            point.setAttribute('x', (pin.x ?? 50) + '%');
            point.setAttribute('y', (pin.y ?? 50) + '%');
          });
        } else {
          point.addEventListener('click', function (event) {
            event.stopPropagation();
            selectPin(pin);
          });
        }
        overlay.appendChild(point);
      });
      stage.appendChild(overlay);
      wrap.appendChild(stage);
    }
    var fbBar = el('div', 'xped-hotspot-fallback');
    pins.forEach(function (pin, idx) {
      var chip = el('button', 'xped-btn xped-btn-secondary');
      chip.type = 'button';
      if (pin.color) {
        var swatch = colorSwatch(pin.color);
        swatch.classList.add('xped-pin-chip-dot');
        chip.appendChild(swatch);
      }
      chip.append(document.createTextNode((idx + 1) + '. '), field(el('span', 'xped-pin-label', Model.getLocalized(pin.label, lang, defLang) || uiText('Point')), pin.label));
      chip.dataset.pinId = pin.id;
      chip.setAttribute('aria-pressed', String(pin.id === activePinId));
      chip.addEventListener('click', function (e) { e.stopPropagation(); selectPin(pin); });
      if (editable) {
        chip.addEventListener('keydown', function (e) {
          var step = e.shiftKey ? 5 : 1;
          var dx = e.key === 'ArrowRight' ? step : (e.key === 'ArrowLeft' ? -step : 0);
          var dy = e.key === 'ArrowDown' ? step : (e.key === 'ArrowUp' ? -step : 0);
          if (!dx && !dy) return;
          e.preventDefault();
          e.stopPropagation();
          var nx = Math.max(2, Math.min(98, Math.round((pin.x ?? 50) + dx)));
          var ny = Math.max(2, Math.min(98, Math.round((pin.y ?? 50) + dy)));
          onEdit(block, 'movePin', { id: pin.id, x: nx, y: ny, keyboard: true });
        });
      }
      fbBar.appendChild(chip);
    });
    wrap.appendChild(fbBar);
    wrap.appendChild(detailBox);
    drawPinDetail(activePinId);
    return wrap;
  }

  /* A balance of Belasting and Belastbaarheid: learners give the items that play a role a score from 1 to 5. */
  function renderBalanceBlock(scope) {
    var block = scope.block, Model = scope.Model, lang = scope.lang, defLang = scope.defLang,
      interactive = scope.interactive, editable = scope.editable, answers = scope.answers, onAnswer = scope.onAnswer,
      onEdit = scope.onEdit, stepTitleLower = scope.stepTitleLower, data = scope.data, field = scope.field,
      styledField = scope.styledField, wrap = scope.wrap;
    // Avoid unnatural title doubling if Step Title already names the scale
    var bTitle = Model.getLocalized(data.title, lang, defLang);
    if ((bTitle && bTitle.toLowerCase() !== stepTitleLower && !stepTitleLower.includes('weegschaal') && !stepTitleLower.includes('balance') && !stepTitleLower.includes('waage')) || editable) {
      var bth = styledField('title', 'h3', 'xped-question-text', bTitle);
      field(bth, data.title);
      makeEditable(bth, uiText('Optional balance scale subtitle…'), editable, function (v) { onEdit(block, 'title', v); });
      wrap.appendChild(bth);
    }
    var bintro = Model.getLocalized(data.intro, lang, defLang);
    if (bintro || editable) {
      var bi = styledField('intro', 'p', 'xped-caption', bintro);
      field(bi, data.intro);
      makeEditable(bi, uiText('Short friendly instruction…'), editable, function (v) { onEdit(block, 'intro', v); });
      wrap.appendChild(bi);
    }
    var balanceLoc = function (value) { return Model.getLocalized(value, lang, defLang); };
    var Balance = window.XpedBalance;
    var tipWrap = el('div', 'xped-balance-tip-wrap');
    function drawTip(value) {
      // The Academy picker owns the feedback below its options, also during live sessions.
      if (balance.advice) return;
      var sides = Balance.sidesOf(data, value, balanceLoc);
      var heavier = sides.loadPoints > sides.resourcePoints;
      var tipKey = heavier ? 'overloadTip' : 'balancedTip';
      tipWrap.textContent = '';
      if (!editable && !(sides.loadPoints + sides.resourcePoints && balanceLoc(data[tipKey]))) return;
      (editable ? ['overloadTip', 'balancedTip'] : [tipKey]).forEach(function (key) {
        var tip = field(el('div', 'xped-feedback-box ' + (key === 'overloadTip' ? 'is-gentle' : 'is-correct'), balanceLoc(data[key])), data[key]);
        tipWrap.appendChild(makeEditable(tip, uiText('Balance feedback'), editable, function (v) { onEdit(block, key, v); }));
      });
    }
    var balance = Balance.picker({
      data: data, value: answers[block.id], lang: lang, defaultLang: defLang, loc: balanceLoc, disabled: !interactive, editable: editable,
      own: data.allowLearnerPersonalize !== false,
      onChange: function (value) {
        onAnswer(block.id, value);
        drawTip(value);
      },
      decorate: function (label, factor, mark, chip) {
        chip.classList.toggle('is-hidden', !!factor.hidden);
        field(label, factor.label);
        makeEditable(label, uiText('Factor name'), true, function (v) { onEdit(block, 'factorLabel:' + factor.id, v); });
        slideText(label, 'factorLabel:' + factor.id, uiText('Factor ') + (data.factors.indexOf(factor) + 1));
        if (scope.ctx.balanceEditor) {
          chip.dataset.factorId = factor.id;
          return;
        }
        // Lecture Processor retains its own colour shortcut.
        var balanceGroups = Balance.GROUPS;
        mark.addEventListener('click', function (event) {
          event.stopPropagation();
          onEdit(block, 'factorDomain:' + factor.id, balanceGroups[(balanceGroups.indexOf(Balance.groupOf(factor.domain)) + 1) % balanceGroups.length]);
        });
      },
    });
    ['load', 'resource'].forEach(function (side) {
      var key = side + 'Label';
      field(balance.headings[side], data[key]);
      makeEditable(balance.headings[side], uiText('Column title'), editable, function (v) { onEdit(block, key, v); });
    });
    if (editable && scope.ctx.balanceEditor) scope.ctx.balanceEditor(balance, block);
    wrap.append(balance, tipWrap);
    drawTip(answers[block.id]);
    return wrap;
  }

  /* The biopsychosocial tabs, one explanation per domain. */
  function renderTriadBlock(scope) {
    var block = scope.block, Model = scope.Model, lang = scope.lang, defLang = scope.defLang,
      editable = scope.editable, onEdit = scope.onEdit, data = scope.data, field = scope.field,
      styledField = scope.styledField, appendCopy = scope.appendCopy, wrap = scope.wrap;
    var bpt = styledField('title', 'h3', 'xped-question-text', Model.getLocalized(data.title, lang, defLang));
    field(bpt, data.title);
    makeEditable(bpt, uiText('Biopsychosocial heading…'), editable, function (v) { onEdit(block, 'title', v); });
    if (editable || bpt.textContent.trim()) wrap.appendChild(bpt);
    appendCopy(wrap, 'intro', 'xped-caption', uiText('Short friendly instruction…'));
    // The Academy beamer shows one side per screen; its tabs then only say which side that is.
    var shown = scope.ctx.triadDomain || '';
    var tabs = el('div', 'xped-bps-tabs');
    if (!shown) tabs.setAttribute('role', 'tablist');
    var panel = el('div', 'xped-bps-panel');
    var activeKey = 'bio';
    var defs = [
      { key: 'bio', title: Model.getLocalized(data.bioTitle, lang, defLang) || Model.ui(lang, 'bio'), body: Model.getLocalized(data.bioBody, lang, defLang) },
      { key: 'psycho', title: Model.getLocalized(data.psychoTitle, lang, defLang) || Model.ui(lang, 'psycho'), body: Model.getLocalized(data.psychoBody, lang, defLang) },
      { key: 'social', title: Model.getLocalized(data.socialTitle, lang, defLang) || Model.ui(lang, 'social'), body: Model.getLocalized(data.socialBody, lang, defLang) },
    ];
    function showTab(key) {
      activeKey = key;
      Array.prototype.forEach.call(tabs.children, function (btn, i) {
        var on = defs[i].key === activeKey;
        btn.classList.toggle('is-active', on);
        if (!shown) btn.setAttribute('aria-selected', on ? 'true' : 'false');
        else if (on) btn.setAttribute('aria-current', 'true');
      });
      var item = defs.find(function (d) { return d.key === activeKey; });
      panel.textContent = (item && item.body) || (editable ? uiText('Add an explanation in properties.') : '');
      field(panel, data[key + 'Body']);
    }
    defs.forEach(function (d) {
      var tb = field(el(shown ? 'span' : 'button', 'xped-bps-tab', d.title), data[d.key + 'Title']);
      tb.setAttribute('data-bps', d.key);
      if (!shown) {
        tb.type = 'button';
        tb.setAttribute('role', 'tab');
        tb.addEventListener('click', function () { showTab(d.key); });
      }
      tabs.appendChild(tb);
    });
    wrap.appendChild(tabs);
    wrap.appendChild(panel);
    showTab(shown || 'bio');
    return wrap;
  }

  /* A mini plan: suggested steps to choose and an own step. */
  function renderMiniPlanBlock(scope) {
    var block = scope.block, Model = scope.Model, Icons = scope.Icons, lang = scope.lang, defLang = scope.defLang,
      interactive = scope.interactive, editable = scope.editable, answers = scope.answers, onAnswer = scope.onAnswer,
      onEdit = scope.onEdit, data = scope.data, field = scope.field, styledField = scope.styledField,
      appendCopy = scope.appendCopy, notifyFocus = scope.notifyFocus, wrap = scope.wrap;
    var mpt = styledField('title', 'h3', 'xped-question-text', Model.getLocalized(data.title, lang, defLang));
    field(mpt, data.title);
    makeEditable(mpt, uiText('Mini-plan heading…'), editable, function (v) { onEdit(block, 'title', v); }, notifyFocus);
    if (editable || mpt.textContent.trim()) wrap.appendChild(mpt);
    appendCopy(wrap, 'intro', 'xped-caption', uiText('Short friendly instruction…'));
    if (editable && scope.ctx.planEditor) {
      scope.ctx.planEditor(wrap, block, function (item, key, placeholder, name) {
        var node = el('span', 'el-plan-text', Model.getLocalized(item.label, lang, defLang));
        field(node, item.label);
        makeEditable(node, placeholder, true, function (text) { onEdit(block, key, text); }, notifyFocus);
        return slideText(node, key, name);
      });
      return wrap;
    }
    if (scope.ctx.previewQuestion && data.planVersion === 2 && root.XpedMiniPlan) {
      const prompt = data.followUps?.find(item => item.id === scope.ctx.previewQuestion);
      if (prompt) {
        const id = prompt.actionId || data.suggestions[0]?.id;
        wrap.append(root.XpedMiniPlan.render({
          data, lang, defaultLang: defLang, previewField: field,
          existing: { screen: 'questions', ids: id ? [id] : [], custom: id ? [] : [Model.getLocalized(data.title, lang, defLang)] },
          loc: value => Model.getLocalized(value, lang, defLang),
        }));
        return wrap;
      }
    }
    if (interactive && !editable && data.planVersion === 2 && root.XpedMiniPlan) {
      wrap.append(root.XpedMiniPlan.render({
        data, lang, defaultLang: defLang, existing: answers[block.id] || {}, collecting: scope.ctx.collectResponses,
        intro: wrap.querySelector('.xped-caption'),
        loc: value => Model.getLocalized(value, lang, defLang),
        onChange: value => onAnswer(block.id, value),
        registerNavigation: scope.ctx.registerPlanNavigation,
      }));
      return wrap;
    }
    var maxSel = data.maxSelect || 3;
    var planState = Model.normalizeMiniPlanAnswer(answers[block.id], data.suggestions, lang, defLang);
    var planCount = el('p', 'xped-caption xped-limit-meta');
    planCount.setAttribute('aria-live', 'polite');
    var chips = el('div', 'xped-plan-chips');
    // A learner ticks steps as rows with a box, as on the live phone.
    var learner = learnerControls() && !editable;
    // Own steps stay on the screen when they are unticked, so they can be ticked again; only ticked ones are kept.
    var ownSteps = planState.custom.slice();

    function totalSelected() {
      return planState.ids.length + planState.custom.length;
    }

    function updatePlanMeta(limitHit) {
      if (limitHit) {
        planCount.textContent = Model.ui(lang, 'goalsLimitReached', { max: maxSel });
        planCount.classList.add('is-warn');
      } else {
        planCount.textContent = Model.ui(lang, 'goalsSelectedCount', { n: totalSelected(), max: maxSel });
        planCount.classList.remove('is-warn');
      }
    }

    function commitPlan() {
      onAnswer(block.id, { ids: planState.ids.slice(), custom: planState.custom.slice() });
    }

    function drawChips() {
      chips.textContent = '';
      (data.suggestions || []).forEach(function (sug) {
        var txt = Model.getLocalized(sug.label, lang, defLang);
        var isOn = planState.ids.indexOf(sug.id) >= 0;
        var btn = el('button', 'xped-plan-chip' + (learner ? ' xped-option-btn' : '') + (isOn ? ' is-selected' : ''));
        btn.type = 'button';
        btn.setAttribute('aria-pressed', isOn ? 'true' : 'false');
        if (learner) btn.append(field(el('span', 'xped-option-label', txt), sug.label), choiceMark(true));
        else {
          if (Icons) btn.appendChild(Icons.icon(isOn ? 'check' : 'plus', 14));
          btn.appendChild(field(el('span', '', txt), sug.label));
        }
        if (interactive) {
          btn.addEventListener('click', function () {
            if (planState.ids.indexOf(sug.id) >= 0) {
              planState.ids = planState.ids.filter(function (c) { return c !== sug.id; });
              commitPlan();
              drawChips();
            } else if (totalSelected() < maxSel) {
              planState.ids.push(sug.id);
              commitPlan();
              drawChips();
            } else {
              updatePlanMeta(true);
            }
          });
        }
        chips.appendChild(btn);
      });
      ownSteps.forEach(function (customItem) {
        var ownOn = planState.custom.indexOf(customItem) >= 0;
        var cbtn = el('button', 'xped-plan-chip' + (learner ? ' xped-option-btn' : '') + (ownOn ? ' is-selected' : ''));
        cbtn.type = 'button';
        cbtn.setAttribute('aria-pressed', ownOn ? 'true' : 'false');
        if (learner) cbtn.append(el('span', 'xped-option-label', customItem), choiceMark(true));
        else {
          if (Icons) cbtn.appendChild(Icons.icon(ownOn ? 'check' : 'plus', 14));
          cbtn.appendChild(document.createTextNode(customItem));
        }
        if (interactive) {
          cbtn.addEventListener('click', function () {
            if (planState.custom.indexOf(customItem) >= 0) {
              planState.custom = planState.custom.filter(function (c) { return c !== customItem; });
            } else if (totalSelected() < maxSel) {
              planState.custom.push(customItem);
            } else {
              updatePlanMeta(true);
              return;
            }
            commitPlan();
            drawChips();
          });
        }
        chips.appendChild(cbtn);
      });
      updatePlanMeta(false);
    }
    drawChips();
    wrap.appendChild(planCount);
    wrap.appendChild(chips);
    if (data.allowCustom !== false) {
      var customRow = el('div', 'xped-input-actions');
      var cinp = document.createElement('input');
      cinp.type = 'text';
      cinp.className = 'xped-input';
      // As long as the server keeps an own step.
      cinp.maxLength = 300;
      cinp.placeholder = Model.ui(lang, 'customGoalPlaceholder');
      cinp.setAttribute('aria-label', cinp.placeholder);
      var cadd = el('button', 'xped-btn ' + (learnerControls() ? 'xped-btn-primary' : 'xped-btn-secondary'), Model.ui(lang, 'addGoal'));
      cadd.type = 'button';
      cinp.disabled = cadd.disabled = !interactive;
      function addCustomGoal() {
        var v = cinp.value.trim();
        if (!v) return;
        // The same text again ticks the step that is already there.
        var known = ownSteps.filter(function (c) { return c.toLocaleLowerCase() === v.toLocaleLowerCase(); })[0];
        if (known) v = known;
        var already = planState.custom.indexOf(v) >= 0;
        if (!already && totalSelected() >= maxSel) {
          updatePlanMeta(true);
          return;
        }
        if (!known) ownSteps.push(v);
        if (!already) planState.custom.push(v);
        cinp.value = '';
        commitPlan();
        drawChips();
      }
      cadd.addEventListener('click', addCustomGoal);
      cinp.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); addCustomGoal(); } });
      customRow.appendChild(cinp);
      customRow.appendChild(cadd);
      wrap.appendChild(customRow);
    }
    return wrap;
  }

  /* Picture cards, or a question answered by choosing pictures. */
  function renderPicturesBlock(scope) {
    var block = scope.block, Model = scope.Model, lang = scope.lang, defLang = scope.defLang,
      interactive = scope.interactive, setMediaSource = scope.setMediaSource, editable = scope.editable,
      answers = scope.answers, onAnswer = scope.onAnswer, onEdit = scope.onEdit, onUploadFile = scope.onUploadFile,
      assetUrl = scope.assetUrl, labelControl = scope.labelControl, data = scope.data, field = scope.field,
      styledField = scope.styledField, notifyFocus = scope.notifyFocus, wrap = scope.wrap;
    // Cards with one picture each. As a question each card is a button, with a small box at the top.
    var isQuestion = block.type === 'image_choice';
    var pictureTitle = styledField(isQuestion ? 'question' : 'title', 'h3', 'xped-question-text', Model.getLocalized(isQuestion ? data.question : data.title, lang, defLang));
    field(pictureTitle, isQuestion ? data.question : data.title);
    makeEditable(pictureTitle, isQuestion ? uiText('Click to write your question…') : uiText('Optional section heading…'), editable,
      function (v) { onEdit(block, isQuestion ? 'question' : 'title', v); }, notifyFocus);
    if (editable || pictureTitle.textContent.trim()) wrap.appendChild(pictureTitle);
    var manyPictures = isQuestion && !!(block.settings && block.settings.allowMultiple);
    if (manyPictures) wrap.appendChild(el('p', 'xped-caption', Model.ui(lang, 'multipleAnswers')));
    var chosenPictures = [].concat(answers[block.id] || []);
    var pictureGrid = el('div', 'xped-picture-grid');
    pictureGrid.dataset.count = String((data.options || []).length);
    if (isQuestion) {
      pictureGrid.setAttribute('role', manyPictures || editable ? 'group' : 'radiogroup');
      labelControl(pictureGrid, pictureTitle);
    }
    var pictureFeedback = el('div');
    pictureFeedback.setAttribute('aria-live', 'polite');
    // A check-up repeats an earlier question, so its cards are edited there.
    var ownCards = editable && !data.checkupOf;
    (data.options || []).forEach(function (option, index) {
      var card = el(isQuestion && !editable ? 'button' : 'article', 'xped-picture-card');
      card.dataset.option = option.id;
      if (isQuestion && !editable) {
        card.type = 'button';
        card.setAttribute('role', manyPictures ? 'checkbox' : 'radio');
      }
      if (isQuestion) {
        var mark = el('span', 'xped-picture-mark' + (manyPictures ? ' is-box' : ''));
        mark.setAttribute('aria-hidden', 'true');
        card.appendChild(mark);
      }
      var art = el('span', 'xped-picture-art');
      var optionUrl = Model.resolveMediaUrl(option.media, null, lang, assetUrl);
      var drawing = option.svgMarkup && renderSafeInlineSvg(option.svgMarkup, Model.getLocalized(option.alt, lang, defLang));
      if (drawing) art.appendChild(drawing);
      else if (optionUrl) {
        var optionImage = document.createElement('img');
        optionImage.alt = Model.getLocalized(option.alt, lang, defLang);
        optionImage.loading = 'lazy';
        setMediaSource(optionImage, optionUrl);
        field(optionImage, option.alt);
        art.appendChild(optionImage);
      } else if (ownCards) {
        art.appendChild(createDropzone(uiText('builder.addPicture'), uiText('builder.addPictureHint'), 'image/png,image/jpeg,image/webp',
          onUploadFile ? function (file) { onUploadFile({ id: block.id, optionId: option.id }, file); } : null));
      }
      card.appendChild(art);
      var copy = el('span', 'xped-picture-copy');
      var label = el('strong', 'xped-picture-label', Model.getLocalized(option.label, lang, defLang));
      field(label, option.label);
      makeEditable(label, uiText('Label'), ownCards, function (v) { onEdit(block, 'option:' + option.id, v); }, notifyFocus);
      if (ownCards) nameEditable(label, uiText('builder.pictureNumber', { n: index + 1 }));
      copy.appendChild(label);
      var detail = Model.getLocalized(option.detail, lang, defLang);
      if (detail || ownCards) {
        var detailNode = el('span', 'xped-picture-detail', detail);
        field(detailNode, option.detail);
        makeEditable(detailNode, uiText('builder.pictureDetail'), ownCards, function (v) { onEdit(block, 'optionDetail:' + option.id, v); }, notifyFocus);
        if (ownCards) nameEditable(detailNode, uiText('builder.pictureDetailOf', { n: index + 1 }));
        copy.appendChild(detailNode);
      }
      card.appendChild(copy);
      if (isQuestion && interactive) {
        card.addEventListener('click', function () {
          if (!manyPictures) chosenPictures = [option.id];
          else chosenPictures = chosenPictures.includes(option.id) ? chosenPictures.filter(function (id) { return id !== option.id; }) : chosenPictures.concat(option.id);
          drawPictures();
          onAnswer(block.id, manyPictures ? chosenPictures.slice() : option.id);
        });
      }
      pictureGrid.appendChild(card);
    });
    var drawPictures = function () {
      pictureGrid.querySelectorAll('.xped-picture-card').forEach(function (card) {
        var on = chosenPictures.includes(card.dataset.option);
        card.classList.toggle('is-selected', on);
        if (isQuestion && !editable) card.setAttribute('aria-checked', String(on));
      });
      pictureFeedback.textContent = '';
      if (interactive && data.graded && chosenPictures.length) showPictureFeedback();
    };
    function showPictureFeedback() {
      var explanation = Model.getLocalized(data.explanation, lang, defLang);
      pictureFeedback.replaceChildren();
      if (explanation) pictureFeedback.appendChild(field(el('p', 'xped-feedback-box is-gentle', explanation), data.explanation));
    }
    drawPictures();
    wrap.append(pictureGrid, pictureFeedback);
    if (isQuestion && data.graded) answerPreview(scope, data.options || [], pictureGrid, pictureFeedback, showPictureFeedback);
    return wrap;
  }

  /* Background questions answered with buttons. */
  function renderProfileBlock(scope) {
    var block = scope.block, Model = scope.Model, lang = scope.lang, defLang = scope.defLang,
      interactive = scope.interactive, setMediaSource = scope.setMediaSource, editable = scope.editable,
      answers = scope.answers, onAnswer = scope.onAnswer, onEdit = scope.onEdit, assetUrl = scope.assetUrl,
      instanceId = scope.instanceId, data = scope.data, field = scope.field, styledField = scope.styledField,
      appendCopy = scope.appendCopy, notifyFocus = scope.notifyFocus, wrap = scope.wrap;
    var profileTitle = styledField('title', 'h3', 'xped-question-text', Model.getLocalized(data.title, lang, defLang));
    field(profileTitle, data.title);
    makeEditable(profileTitle, uiText('Click to write your question…'), editable, function (v) { onEdit(block, 'title', v); }, notifyFocus);
    var profileHead = el('div', 'xped-profile-head');
    var profileCopy = el('div');
    if (editable || profileTitle.textContent.trim()) profileCopy.appendChild(profileTitle);
    appendCopy(profileCopy, 'intro', 'xped-profile-intro', uiText('Optional helper subtitle…'));
    profileHead.appendChild(profileCopy);
    var profileUrl = Model.resolveMediaUrl(data.media, null, lang, assetUrl);
    if (profileUrl) {
      var profileImage = el('img', 'xped-profile-art');
      profileImage.alt = Model.getLocalized(data.alt, lang, defLang);
      setMediaSource(profileImage, profileUrl);
      profileHead.appendChild(profileImage);
    }
    wrap.appendChild(profileHead);
    var profileAnswers = answers[block.id] && typeof answers[block.id] === 'object' ? Object.assign({}, answers[block.id]) : {};
    (data.questions || []).forEach(function (question, number) {
      var group = el('div', 'xped-profile-question');
      var heading = el('strong', '', Model.getLocalized(question.label, lang, defLang));
      heading.id = 'profile-' + instanceId + '-' + question.id;
      field(heading, question.label);
      makeEditable(heading, uiText('Click to write your question…'), editable, function (v) { onEdit(block, 'profileQuestion:' + question.id, v); }, notifyFocus);
      // Its choices stay named by the question's own words: a text field lends its text, not its name, to a group.
      if (editable) slideText(heading, 'profileQuestion:' + question.id, uiText('builder.profileQuestion', { n: number + 1 }));
      group.appendChild(heading);
      if (question.multiple) group.appendChild(el('span', 'xped-caption', Model.ui(lang, 'multipleAnswers')));
      var row = el('div', 'xped-profile-options');
      row.setAttribute('role', question.multiple || editable ? 'group' : 'radiogroup');
      row.setAttribute('aria-labelledby', heading.id);
      row.profilePicked = function (id) { return profileAnswers[id] || []; };
      Model.profileOptions(data, question.id).forEach(function (option, at) {
        var choice = el(editable ? 'span' : 'button', 'xped-profile-option', Model.getLocalized(option.label, lang, defLang));
        choice.dataset.option = option.id;
        field(choice, option.label);
        if (editable) {
          makeEditable(choice, uiText('Label'), true, function (v) { onEdit(block, 'option:' + option.id, v); }, notifyFocus);
          nameEditable(choice, uiText('builder.optionNumber', { n: at + 1 }));
        } else {
          choice.type = 'button';
          choice.setAttribute('role', question.multiple ? 'checkbox' : 'radio');
        }
        if (interactive) {
          choice.addEventListener('click', function () {
            var picked = profileAnswers[question.id] || [];
            if (!question.multiple) profileAnswers[question.id] = [option.id];
            else profileAnswers[question.id] = picked.includes(option.id) ? picked.filter(function (id) { return id !== option.id; }) : picked.concat(option.id);
            drawProfile(row, question.id);
            onAnswer(block.id, Object.assign({}, profileAnswers));
          });
        }
        row.appendChild(choice);
      });
      group.appendChild(row);
      wrap.appendChild(group);
      drawProfile(row, question.id);
    });
    return wrap;
  }

  /* A table with optional bars. */
  function renderTableBlock(scope) {
    var block = scope.block, Model = scope.Model, lang = scope.lang, defLang = scope.defLang,
      editable = scope.editable, onEdit = scope.onEdit, instanceId = scope.instanceId, data = scope.data,
      field = scope.field, styledField = scope.styledField, appendCopy = scope.appendCopy,
      notifyFocus = scope.notifyFocus, wrap = scope.wrap;
    var tableTitle = styledField('title', 'h3', 'xped-question-text', Model.getLocalized(data.title, lang, defLang));
    field(tableTitle, data.title);
    makeEditable(tableTitle, uiText('builder.tableTitle'), editable, function (v) { onEdit(block, 'title', v); }, notifyFocus);
    if (editable || tableTitle.textContent.trim()) wrap.appendChild(tableTitle);
    var tableBox = el('div', 'xped-table-box');
    var table = el('table', 'xped-table');
    if (tableTitle.textContent.trim()) {
      tableTitle.id = 'table-' + instanceId;
      table.setAttribute('aria-labelledby', tableTitle.id);
    }
    var headRow = table.createTHead().insertRow();
    headRow.appendChild(el('td'));
    (data.columns || []).forEach(function (column) {
      var th = field(el('th', '', Model.getLocalized(column.label, lang, defLang)), column.label);
      th.scope = 'col';
      headRow.appendChild(th);
    });
    var tableBody = table.createTBody();
    (data.rows || []).forEach(function (row) {
      var tr = tableBody.insertRow();
      var th = field(el('th', '', Model.getLocalized(row.label, lang, defLang)), row.label);
      th.scope = 'row';
      tr.appendChild(th);
      (row.values || []).forEach(function (value, index) {
        var cell = tr.insertCell();
        cell.dataset.column = Model.getLocalized(((data.columns || [])[index] || {}).label, lang, defLang);
        var amount = el('span', 'xped-table-value', value);
        root.XpedInline?.shared(amount, row, 'cell-' + data.columns[index]?.id);
        cell.appendChild(amount);
        var percent = data.bars !== false && /^\s*(\d+(?:[.,]\d+)?)\s*%\s*$/.exec(value);
        if (percent) {
          var bar = el('progress', 'xped-table-bar');
          bar.max = 100;
          bar.value = Number(percent[1].replace(',', '.'));
          bar.setAttribute('aria-hidden', 'true');
          cell.appendChild(bar);
        }
      });
    });
    tableBox.appendChild(table);
    wrap.appendChild(tableBox);
    appendCopy(wrap, 'caption', 'xped-caption', uiText('Optional visual caption…'));
    return wrap;
  }

  var SAFE_SVG_TAGS = {
    svg: 1, g: 1, path: 1, circle: 1, ellipse: 1, rect: 1, line: 1, polyline: 1, polygon: 1,
    text: 1, tspan: 1, defs: 1, linearGradient: 1, radialGradient: 1, stop: 1, clipPath: 1,
    mask: 1, title: 1, desc: 1, animate: 1, animateTransform: 1,
  };
  var SAFE_SVG_ATTRS = {
    id: 1, viewBox: 1, preserveAspectRatio: 1, x: 1, y: 1, x1: 1, y1: 1, x2: 1, y2: 1,
    cx: 1, cy: 1, r: 1, rx: 1, ry: 1, d: 1, points: 1, width: 1, height: 1,
    fill: 1, 'fill-opacity': 1, 'fill-rule': 1, stroke: 1, 'stroke-width': 1,
    'stroke-linejoin': 1, 'stroke-linecap': 1, 'stroke-dasharray': 1, 'stroke-dashoffset': 1,
    'stroke-opacity': 1, opacity: 1, transform: 1, 'clip-path': 1, mask: 1,
    offset: 1, 'stop-color': 1, 'stop-opacity': 1, gradientUnits: 1, gradientTransform: 1,
    fx: 1, fy: 1, 'font-family': 1, 'font-size': 1, 'font-weight': 1, 'letter-spacing': 1,
    'text-anchor': 1, 'dominant-baseline': 1,
  };
  var SAFE_ANIM_ATTRS = {
    attributeName: 1, type: 1, from: 1, to: 1, values: 1, dur: 1, repeatCount: 1, keyTimes: 1,
    calcMode: 1, keySplines: 1,
  };
  var SAFE_ANIM_TARGETS = {
    opacity: 1, 'fill-opacity': 1, 'stroke-opacity': 1, 'stroke-dashoffset': 1, transform: 1,
    r: 1, rx: 1, ry: 1, cx: 1, cy: 1, x: 1, y: 1,
  };
  /* Negative statements that turn into their positive counterpart on a click, and back again on the next one. Each
     button keeps both texts in the same place, so turning one never moves the others. While editing, the two sides
     of every pair stand beside each other. */
  function renderStatementsBlock(scope) {
    var block = scope.block, Model = scope.Model, lang = scope.lang, defLang = scope.defLang, editable = scope.editable,
      onEdit = scope.onEdit, data = scope.data, field = scope.field, notifyFocus = scope.notifyFocus, wrap = scope.wrap;
    function text(tag, className, localized) {
      return field(el(tag, className, Model.getLocalized(localized, lang, defLang)), localized);
    }
    function mark(side) {
      var node = el('span', 'xped-flip-mark' + (side ? ' is-' + side : ''));
      node.setAttribute('aria-hidden', 'true');
      return node;
    }
    var pairs = (data.items || []).filter(function (pair) {
      return editable || (Model.getLocalized(pair.label, lang, defLang).trim() && Model.getLocalized(pair.detail, lang, defLang).trim());
    });
    if (!editable && !pairs.length) return document.createDocumentFragment();

    var instruction = text('p', 'xped-caption xped-flip-instruction', data.instruction);
    makeEditable(instruction, uiText('builder.statementInstruction'), editable, function (v) { onEdit(block, 'instruction', v); }, notifyFocus);
    if (editable || instruction.textContent.trim()) wrap.appendChild(instruction);

    var card = el('div', 'xped-flip-card' + (editable ? ' has-positive' : ''));
    var heads = el('div', 'xped-flip-heads');
    ['negative', 'positive'].forEach(function (side) {
      var words = text('span', '', data[side + 'Title']);
      if (editable) {
        var name = side === 'negative' ? uiText('Heading of the negative side') : uiText('Heading of the positive side');
        makeEditable(words, name, true, function (v) { onEdit(block, side + 'Title', v); }, notifyFocus);
        nameEditable(words, name);
      } else if (!words.textContent.trim()) return;
      else root.XpedInline?.breakAtSlash(words);
      var heading = el('h3', 'xped-flip-head is-' + side);
      heading.append(mark(side), words);
      heads.appendChild(heading);
    });
    if (heads.childElementCount) card.appendChild(heads);

    var list = el('ul', 'xped-flip-list');
    list.setAttribute('role', 'list');
    list.dataset.count = String(pairs.length);
    card.appendChild(list);
    wrap.appendChild(card);

    if (editable) {
      pairs.forEach(function (pair, index) {
        var row = el('li', 'xped-flip-pair');
        [['negative', 'statement:', pair.label, uiText('builder.statementNegative', { n: index + 1 })],
          ['positive', 'counterpart:', pair.detail, uiText('builder.statementPositive', { n: index + 1 })]].forEach(function (side) {
          var words = text('span', 'xped-flip-text', side[2]);
          makeEditable(words, side[3], true, function (v) { onEdit(block, side[1] + pair.id, v); }, notifyFocus);
          slideText(words, side[1] + pair.id, side[3]);
          var face = el('div', 'xped-flip-face is-' + side[0]);
          face.append(mark(side[0]), words);
          row.appendChild(face);
        });
        list.appendChild(row);
      });
      return wrap;
    }

    // Says the new text of the button that was just pressed; a changed name alone is not read out everywhere.
    var spoken = el('span', 'sr-only');
    spoken.setAttribute('aria-live', 'polite');
    wrap.appendChild(spoken);
    var turned = new Set();
    // What was turned once needs no turn of its own any more when the presenter goes on.
    var seen = new Set();
    var buttons = new Map();
    function draw() {
      buttons.forEach(function (button, id) { button.setAttribute('aria-pressed', String(turned.has(id))); });
      card.classList.toggle('has-positive', turned.size > 0);
      card.classList.toggle('is-positive', turned.size === pairs.length);
    }
    function turn(pair) {
      if (turned.has(pair.id)) turned.delete(pair.id);
      else turned.add(pair.id);
      seen.add(pair.id);
      draw();
      spoken.textContent = Model.getLocalized(turned.has(pair.id) ? pair.detail : pair.label, lang, defLang);
      if (statements.onTurn) statements.onTurn();
    }
    pairs.forEach(function (pair) {
      var button = el('button', 'xped-flip-btn');
      button.type = 'button';
      button.dataset.statement = pair.id;
      var sides = el('span', 'xped-flip-sides');
      sides.append(text('span', 'xped-flip-text is-negative', pair.label), text('span', 'xped-flip-text is-positive', pair.detail));
      button.append(mark(), sides);
      button.addEventListener('click', function () { turn(pair); });
      buttons.set(pair.id, button);
      var row = el('li');
      row.appendChild(button);
      list.appendChild(row);
    });
    /* For the beamer: whether a statement has not been turned yet, turning the next one, and which ones show their
       positive side, so the presenter's second screen shows the same. */
    var statements = {
      waiting: function () { return pairs.some(function (pair) { return !seen.has(pair.id); }); },
      next: function () {
        var pair = pairs.find(function (other) { return !seen.has(other.id); });
        if (pair) turn(pair);
      },
      turned: function () { return Array.from(turned); },
      show: function (ids) {
        turned = new Set(pairs.map(function (pair) { return pair.id; }).filter(function (id) { return ids.includes(id); }));
        turned.forEach(function (id) { seen.add(id); });
        draw();
      },
    };
    wrap.statements = statements;
    // The translation screen shows the side whose text is being translated.
    statements.show([].concat(scope.ctx.previewStatement || []));
    return wrap;
  }

  function validKeySplines(value) {
    return value.trim().replace(/;$/, '').split(';').every(function (curve) {
      var parts = curve.trim().split(/\s*,\s*|\s+/);
      return parts.length === 4 && parts.every(function (part) {
        return /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(part) && Number(part) >= 0 && Number(part) <= 1;
      });
    });
  }
  var SAFE_SVG_FONT_RE = /^[A-Za-z0-9 ,'"-]+$/;
  var SVG_TEXT_EMPHASIS = { 'font-style': ['normal', 'italic'], 'text-decoration': ['none', 'underline'] };
  function allowedEmphasis(tag, name, value) {
    return learnerControls() && (tag === 'text' || tag === 'tspan') && SVG_TEXT_EMPHASIS[name].includes(value);
  }
  var SAFE_SVG_PAINT_RE = /^(?:url\(#[a-zA-Z_][\w.-]*\)|rgba?\([\d .,/%]+\))$/;

  /* What an author should know about a pasted drawing: what will be left out and how small its letters get. */
  function inspectDrawing(markup, shownWidth) {
    var parsed = new DOMParser().parseFromString(String(markup || '').trim(), 'image/svg+xml');
    var svg = parsed.documentElement;
    if (!svg || svg.localName !== 'svg' || parsed.getElementsByTagName('parsererror').length || markup.indexOf('<!') !== -1) return { valid: false };
    var removed = new Set();
    var smallest = Infinity;
    parsed.querySelectorAll('*').forEach(function (node) {
      if (!SAFE_SVG_TAGS[node.localName]) removed.add(node.localName);
      if (node.hasAttribute('style')) removed.add('style');
      if (node.hasAttribute('class')) removed.add('class');
      Object.keys(SVG_TEXT_EMPHASIS).forEach(function (name) {
        if (node.hasAttribute(name) && !allowedEmphasis(node.localName, name, node.getAttribute(name))) removed.add(name);
      });
      if (node.localName !== 'text' || !node.textContent.trim()) return;
      var size = 16, scale = 1, found = false;
      for (var up = node; up && up.getAttribute; up = up.parentNode) {
        if (!found && up.getAttribute('font-size')) { size = parseFloat(up.getAttribute('font-size')) || 16; found = true; }
        var zoom = /scale\(\s*([\d.]+)/.exec(up.getAttribute('transform') || '');
        if (zoom) scale *= parseFloat(zoom[1]) || 1;
      }
      smallest = Math.min(smallest, size * scale);
    });
    var box = (svg.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
    var width = box.length === 4 && box[2] > 0 ? box[2] : parseFloat(svg.getAttribute('width')) || shownWidth;
    return { valid: true, removed: Array.from(removed), letters: Number.isFinite(smallest) ? Math.round(smallest / width * shownWidth) : null };
  }

  /* Options: keepIds keeps the drawing's own names, motion keeps animations, bare leaves out the page's extras. */
  function renderSafeInlineSvg(markup, altText, options) {
    options = options || {};
    if (!markup || typeof markup !== 'string' || markup.indexOf('<!') !== -1 || typeof DOMParser === 'undefined') {
      return null;
    }
    var parsed;
    try {
      parsed = new DOMParser().parseFromString(markup.trim(), 'image/svg+xml');
    } catch (_err) {
      return null;
    }
    var srcRoot = parsed && parsed.documentElement;
    if (!srcRoot || srcRoot.localName !== 'svg' || parsed.getElementsByTagName('parsererror').length) {
      return null;
    }
    var svgNs = 'http://www.w3.org/2000/svg';
    // Without movement a drawing shows its first picture, which is complete by itself.
    var still = !options.motion && root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches;
    // Each copy gets names of its own: two drawings on a page may both define "a" for a gradient.
    var prefix = options.keepIds ? '' : 'd' + (++renderInstance) + '-';
    function rebuild(node, depth) {
      if (depth > 32) return null;
      if (node.nodeType === 3) {
        return document.createTextNode(node.nodeValue || '');
      }
      if (node.nodeType !== 1) return null;
      var tag = node.localName;
      if (!Object.hasOwn(SAFE_SVG_TAGS, tag)) return null;
      var isAnim = tag === 'animate' || tag === 'animateTransform';
      if (isAnim && still) return null;
      if (isAnim && !Object.hasOwn(SAFE_ANIM_TARGETS, node.getAttribute('attributeName'))) return null;
      var allowed = isAnim ? SAFE_ANIM_ATTRS : SAFE_SVG_ATTRS;
      var clean = document.createElementNS(svgNs, tag);
      for (var i = 0; i < node.attributes.length; i += 1) {
        var attr = node.attributes[i];
        var name = attr.name;
        var val = attr.value;
        if (Object.hasOwn(SVG_TEXT_EMPHASIS, name)) {
          if (!allowedEmphasis(tag, name, val)) continue;
        } else if (name === 'dx' || name === 'dy') {
          if (!learnerControls() || (tag !== 'text' && tag !== 'tspan')
              || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:em|px|%)?$/.test(val)) continue;
        } else if (!Object.hasOwn(allowed, name)) continue;
        if (name === 'calcMode' && !['linear', 'discrete', 'paced', 'spline'].includes(val)) continue;
        if (name === 'keySplines' && !validKeySplines(val)) continue;
        if (name === 'font-family' && !SAFE_SVG_FONT_RE.test(val)) continue;
        if ((name === 'fill' || name === 'stroke' || name === 'clip-path' || name === 'mask')
            && (val.indexOf('(') !== -1 || val.indexOf(')') !== -1)
            && !SAFE_SVG_PAINT_RE.test(val)) {
          continue;
        }
        if (name === 'id') val = prefix + val;
        else if (val.indexOf('url(#') === 0) val = 'url(#' + prefix + val.slice(5);
        clean.setAttribute(name, val);
      }
      for (var c = 0; c < node.childNodes.length; c += 1) {
        var child = rebuild(node.childNodes[c], depth + 1);
        if (child) clean.appendChild(child);
      }
      return clean;
    }
    var safeRoot = rebuild(srcRoot, 0);
    if (!safeRoot || options.bare) return safeRoot;
    safeRoot.setAttribute('class', 'xped-custom-svg-art');
    safeRoot.setAttribute('role', 'img');
    safeRoot.setAttribute('aria-label', altText || '');
    safeRoot.setAttribute('focusable', 'false');
    if (!safeRoot.getAttribute('font-family')) {
      safeRoot.setAttribute('font-family', 'General Sans, sans-serif');
    }
    return safeRoot;
  }

  /* The code of a drawing as it will be kept: only what the server keeps too, in the same order. */
  function cleanDrawing(markup) {
    var svg = renderSafeInlineSvg(markup, '', { keepIds: true, motion: true, bare: true });
    return svg ? new XMLSerializer().serializeToString(svg) : '';
  }

  /* How many characters the server stores for this drawing code. It writes an empty part as <x />
     where the browser writes <x/>; the limit counts what the server stores. 0 when it is no drawing. */
  function drawingLength(markup) {
    var clean = cleanDrawing(markup);
    return clean ? clean.length + (clean.match(/\/>/g) || []).length : 0;
  }

  /* The fields a slide reports through ctx.onEdit(block, field, value), by name or, for `prefix:id`, by prefix.
     An action is carried out by the editor; a checked text is checked by the editor before it keeps it.
     A text says whether it is kept per language. A text of an entry in a list names the list, the entry's key,
     its limit (a group and key of Model.LIMITS; else entry.label) and whether the settings panel shows it (sync):
     the panel follows once typing pauses. A field that is not here is a text of the block's own data, kept per language. */
  var INLINE_EDIT = {
    percentage: { action: true },
    sourceUrl: { perLanguage: false, own: true },
    addOption: { action: true },
    addPin: { action: true },
    freeform: { action: true },
    movePin: { action: true },
    selectPin: { action: true },
    'style:': { action: true },
    'factorDomain:': { action: true },
    'factorWeight:': { action: true },
    // The big number of a figure card is the same in every language.
    value: { perLanguage: false },
    speakerName: { perLanguage: false },
    agentBrief: { perLanguage: false },
    videoUrl: { perLanguage: false, checked: true, limitKey: 'url' },
    'statement:': { perLanguage: true, list: 'items', key: 'label', sync: true },
    'counterpart:': { perLanguage: true, list: 'items', key: 'detail', limit: ['entry', 'detail'], sync: true },
    'citation:': { perLanguage: true, list: 'items', key: 'citation', limit: ['entry', 'citation'], sync: true },
    'factorLabel:': { perLanguage: true, list: 'factors', key: 'label', sync: true },
    'suggestionLabel:': { perLanguage: true, list: 'suggestions', key: 'label', sync: true },
    'followUpLabel:': { perLanguage: true, list: 'followUps', key: 'label' },
    'pinLabel:': { perLanguage: true, list: 'pins', key: 'label', sync: true },
    'pinDetail:': { perLanguage: true, list: 'pins', key: 'detail', limit: ['entry', 'detail'], sync: true },
    'optionDetail:': { perLanguage: true, list: 'options', key: 'detail', limit: ['picture', 'detail'] },
    'profileQuestion:': { perLanguage: true, list: 'questions', key: 'label', sync: true },
    'option:': { perLanguage: true, list: 'options', key: 'label', sync: true },
  };
  var OWN_TEXT = { perLanguage: true, own: true };

  /* A reported field: its entry in INLINE_EDIT (OWN_TEXT when it has none), its name or prefix, and the id after a prefix. */
  function inlineField(field) {
    var text = String(field);
    var colon = text.indexOf(':');
    var name = colon < 0 ? text : text.slice(0, colon + 1);
    var entry = Object.prototype.hasOwnProperty.call(INLINE_EDIT, name) ? INLINE_EDIT[name] : OWN_TEXT;
    return { field: text, name: name, id: colon < 0 ? '' : text.slice(colon + 1), entry: entry };
  }

  /* The most characters a text typed on the slide keeps, as the server stores it. */
  function inlineLimit(blockType, field) {
    var Model = root.XpedElearningModel;
    var place = inlineField(field);
    if (place.entry.list) {
      var limit = place.entry.limit || ['entry', 'label'];
      return Model.LIMITS[limit[0]][limit[1]];
    }
    return Model.textLimit(blockType, place.entry.limitKey || place.field);
  }

  /* Where a text typed on the slide is kept: the object, its key, whether it is kept per language, whether it
     is the block's own text (own) and whether the settings show it too (sync). Null for an action or a checked
     text, and for an entry of a list that is no longer there. */
  function inlineTarget(block, field) {
    var place = inlineField(field);
    var entry = place.entry;
    if (entry.action || entry.checked) return null;
    if (entry.list) {
      var item = (block.data[entry.list] || []).find(function (other) { return other.id === place.id; });
      return item ? { owner: item, key: entry.key, perLanguage: entry.perLanguage, own: false, sync: !!entry.sync } : null;
    }
    return { owner: block.data, key: place.field, perLanguage: entry.perLanguage, own: !!entry.own, sync: false };
  }

  /* Keeps a text where inlineTarget says: in the language being edited, or as it is. */
  function writeInlineText(target, text, lang) {
    var Model = root.XpedElearningModel;
    if (!target.perLanguage) root.XpedInlineEditor?.writeShared(target.owner, target.key, text);
    target.owner[target.key] = target.perLanguage ? Model.setLocalized(target.owner[target.key], lang, text) : text;
  }

  root.XpedElearningBlocks = {
    drawingMotion: drawingMotion,
    visualMotion: visualMotion,
    motionButton: motionButton,
    barGraphic: barGraphic,
    percentageOf: percentageOf,
    renderBlock: renderBlock,
    renderFormattedBody: renderFormattedBody,
    setMediaSource: defaultMediaSource,
    cleanDrawing: cleanDrawing,
    drawingLength: drawingLength,
    renderStepSources: renderStepSources,
    renderSafeInlineSvg: renderSafeInlineSvg,
    inspectDrawing: inspectDrawing,
    pinMarker: pinMarker,
    colorSwatch: colorSwatch,
    createDropzone: createDropzone,
    cropFrame: cropFrame,
    fillRange: fillRange,
    INLINE_EDIT: INLINE_EDIT,
    inlineField: inlineField,
    inlineLimit: inlineLimit,
    inlineTarget: inlineTarget,
    writeInlineText: writeInlineText,
  };
})(typeof window !== 'undefined' ? window : globalThis);
