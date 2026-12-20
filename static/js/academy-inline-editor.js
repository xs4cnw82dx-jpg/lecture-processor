/* One small toolbar follows the active copy field. Plain text editing stays native
   (including dictation, paste, and the existing character limits). */
(function (root) {
  'use strict';
  const fields = new WeakMap();
  const inline = root.XpedInline;
  const t = root.Xped.i18n.t;
  const tools = [['b', 1, t('Bold text')], ['i', 2, t('Italic text')], ['u', 4, t('Underline text')]];
  let current;
  const bar = document.createElement('div');
  bar.className = 'ac-inline-tools el-fmt-bar';
  bar.setAttribute('role', 'group');
  bar.setAttribute('aria-label', t('Text formatting'));
  for (const [key, bit, title] of tools) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'el-fmt-btn ac-mark-' + key;
    button.title = title + ' (' + (/Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl+') + key.toUpperCase() + ')';
    button.textContent = key.toUpperCase();
    button.setAttribute('aria-label', title);
    button.setAttribute('aria-keyshortcuts', 'Control+' + key + ' Meta+' + key);
    button.addEventListener('mousedown', event => event.preventDefault());
    button.addEventListener('click', event => {
      event.stopPropagation();
      if (current) toggle(current, bit);
    });
    bar.append(button);
  }

  function position() {
    if (!current) return;
    if (!current.node.isConnected) return hide();
    if (bar.parentElement.classList.contains('el-field-style')) return;
    const rect = current.node.getBoundingClientRect();
    bar.classList.toggle('is-offscreen', rect.bottom <= 0 || rect.top >= innerHeight);
    if (bar.hidden || bar.classList.contains('is-offscreen')) return;
    const height = bar.offsetHeight + 5;
    const actions = current.node.closest('[data-wrap-block-id]')?.querySelector('.el-block-toolbar')?.getBoundingClientRect();
    let above = rect.top - height;
    if (actions && actions.bottom > above && actions.top < rect.top && actions.left < rect.left + bar.offsetWidth) {
      above = actions.top - height;
    }
    const top = above >= 5 ? above : rect.bottom + 5;
    root.ElearningHost.ux.setLayoutStyles(bar, {
      top: Math.min(top, innerHeight - height) + 'px',
      left: Math.max(6, Math.min(rect.left, innerWidth - bar.offsetWidth - 6)) + 'px',
    });
  }
  function hide() {
    current = null;
    bar.remove();
  }
  function show(field) {
    current = field;
    const styles = field.node.nextElementSibling;
    const host = styles?.classList.contains('el-field-style') ? styles : field.node.closest('dialog') || document.body;
    bar.classList.remove('is-offscreen');
    if (bar.parentElement !== host) host.append(bar);
    indicate();
  }
  function selection(field) {
    const {node, input} = field;
    if (input) return [node.selectionStart, node.selectionEnd];
    const sel = document.getSelection();
    if (!sel.rangeCount || !node.contains(sel.anchorNode) || !node.contains(sel.focusNode)) return field.selection || [0, 0];
    const range = sel.getRangeAt(0);
    const prefix = range.cloneRange();
    prefix.selectNodeContents(node);
    prefix.setEnd(range.startContainer, range.startOffset);
    const start = prefix.toString().length;
    return [start, start + range.toString().length];
  }
  function restore(field, start, end) {
    const {node, input} = field;
    if (input) return node.setSelectionRange(start, end);
    const walk = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    let at = 0, text = walk.nextNode();
    function point(offset) {
      while (text && at + text.length < offset) {
        at += text.length;
        text = walk.nextNode();
      }
      return text ? [text, offset - at] : [node, node.childNodes.length];
    }
    document.getSelection().setBaseAndExtent(...point(start), ...point(end));
  }
  function spans(marks) {
    const out = [];
    for (let start = 0; start < marks.length;) {
      const style = marks[start];
      let end = start + 1;
      while (end < marks.length && marks[end] === style) end++;
      if (style) out.push({start, end, style});
      start = end;
    }
    return out;
  }
  function active(field, start, end) {
    if (start === end) return field.pending ?? field.marks[Math.max(0, start - 1)] ?? 0;
    let result = 7;
    for (let pos = start; pos < end; pos++) result &= field.marks[pos];
    return result;
  }
  function indicate() {
    if (!current || document.activeElement !== current.node) return;
    const range = selection(current);
    // Keep compact tables and adjacent fields clear while the caret is moving.
    if (current.selection && current.selection[0] !== range[0]) current.pending = null;
    bar.hidden = !bar.parentElement.classList.contains('el-field-style') && range[0] === range[1] && current.pending == null;
    if (!bar.hidden) position();
    current.selection = range;
    const mask = active(current, ...range);
    tools.forEach(([, bit], i) => bar.children[i].setAttribute('aria-pressed', String(!!(mask & bit))));
  }
  function repaint(field, range) {
    if (!field.input) {
      inline.draw(field.node, field.text, spans(field.marks));
      restore(field, ...range);
    }
    indicate();
  }
  function toggle(field, bit) {
    const range = document.activeElement === field.node ? selection(field) : field.selection;
    const [start, end] = range;
    if (document.activeElement !== field.node) {
      field.node.focus({preventScroll:true});
      restore(field, start, end);
    }
    const mask = active(field, start, end);
    if (start === end) {
      field.pending = mask ^ bit;
      field.selection = range;
      return indicate();
    }
    for (let i = start; i < end; i++) field.marks[i] = mask & bit ? field.marks[i] & ~bit : field.marks[i] | bit;
    repaint(field, range);
    field.node.dispatchEvent(new Event('input', {bubbles:true}));
  }

  // Map an insertion, replacement or deletion onto existing emphasis. The original
  // selection disambiguates edits in repeated words. Never interrupt an IME.
  function changed(field) {
    const {node, input, text, marks, before} = field;
    const next = input ? node.value : node.innerText;
    field.before = null;
    if (text === next) return;
    let a = 0, b = text.length, c = next.length;
    while (a < Math.min(b, c, before?.[0] ?? b) && text[a] === next[a]) a++;
    while (b > Math.max(a, before?.[1] ?? a) && c > a && text[b - 1] === next[c - 1]) { b--; c--; }
    const style = field.pending ?? (a === b ? marks[Math.max(0, a - 1)] : active(field, a, b)) ?? 0;
    field.text = next;
    field.marks = marks.slice(0, a).concat(Array(c - a).fill(style), marks.slice(b));
    if (!input && field === current && (marks.some(Boolean) || style)) repaint(field, [c, c]);
    if (field.pending != null) field.selection = [c, c];
  }

  function bind(node, map, lang, fallback, sides, shared = false) {
    if (node.classList.contains('xped-richtext-editor')) return;
    const input = node.matches('textarea,input');
    if (!input && !shared) inline.paint(node, map, lang, fallback);
    const text = input ? node.value : node.textContent;
    const marks = Array(text.length).fill(0);
    // The address in the join line is fixed. Each editable half has a local
    // selection, while translations and their offsets refer to the whole line.
    const line = sides && (map?.[lang] || map?.[fallback] || '');
    const offset = sides && node === sides[1] ? line.lastIndexOf(text) : 0;
    const runs = shared ? map._format?.[lang] || [] : inline.runs(map, lang, fallback);
    for (const run of runs) {
      marks.fill(run.style, Math.max(0, run.start - offset), Math.max(0, run.end - offset));
    }
    const field = {node, input, text, marks, map, lang, sides, shared};
    // The notes drawer reuses its textarea when the author changes step or language.
    const previous = fields.get(node);
    if (previous) {
      Object.assign(previous, field, {selection:null, pending:null, before:null});
      return;
    }
    fields.set(node, field);
    node.addEventListener('focus', () => {
      if ((input && !node.readOnly && !node.disabled) || node.isContentEditable) show(field);
    });
    node.addEventListener('keydown', event => {
      if (current !== field || event.isComposing || event.shiftKey || event.altKey || !(event.metaKey || event.ctrlKey)) return;
      const tool = tools.find(([k]) => k === event.key.toLowerCase());
      if (!tool) return;
      event.preventDefault();
      event.stopPropagation();
      toggle(field, tool[1]);
    });
    if (input) node.addEventListener('select', indicate);
    node.addEventListener('beforeinput', () => { field.before = selection(field); });
    node.addEventListener('input', event => {
      if (event.isComposing) return;
      changed(field);
      if (field === current) position();
    }, true);
    node.addEventListener('compositionend', () => changed(field));
    node.addEventListener('blur', () => {
      field.pending = null;
      if (current === field) field.selection = selection(field);
    });
  }

  // Called in the same edit transaction as the text. A separate command changing
  // another value (e.g. replacing an image) never copies the current selection.
  function write(out, map, lang) {
    const field = fields.get(document.activeElement);
    const same = field && !field.shared && field.map === map && field.lang === lang;
    if (!same && map?.[lang] === out[lang]) return;
    const formats = {...map?._format};
    delete formats[lang];
    if (same) {
      const line = out[lang];
      let marks = field.marks;
      if (field.sides) {
        marks = Array(line.length).fill(0);
        field.sides.forEach((side, index) => {
          const part = fields.get(side);
          if (!part) return;
          part.map = out;
          if (part.text !== side.textContent) changed(part);
          const text = part.text.trim();
          const start = index ? line.lastIndexOf(text) : line.indexOf(text);
          const skip = part.text.length - part.text.trimStart().length;
          if (start >= 0) marks.splice(start, text.length, ...part.marks.slice(skip, skip + text.length));
        });
      }
      const runs = spans(marks.slice(0, line.length));
      if (runs.length) formats[lang] = runs;
      field.map = out;
    }
    if (Object.keys(formats).length) out._format = formats;
    else delete out._format;
  }

  document.addEventListener('selectionchange', indicate);
  document.addEventListener('focusout', () => {
    queueMicrotask(() => {
      if (current && !bar.contains(document.activeElement) && document.activeElement !== current.node) hide();
    });
  });
  document.addEventListener('scroll', position, true);
  root.addEventListener('resize', position);
  // Figures, names and table values are shared across languages. Their text
  // stays a scalar, with the same offsets stored against the owning object.
  function bindShared(node, owner, key) {
    bind(node, owner, key, null, null, true);
  }
  function writeShared(owner, key, value) {
    const field = fields.get(document.activeElement);
    if (!field?.shared || field.map !== owner || field.lang !== key) return;
    // Figures and cells are trimmed on save. Story names preserve whitespace.
    const stored = key === 'speakerName' ? value : value.trim();
    const skip = Math.max(0, field.text.indexOf(stored));
    const runs = spans(field.marks.slice(skip, skip + stored.length));
    if (runs.length) (owner._format ??= {})[key] = runs;
    else if (owner._format) {
      delete owner._format[key];
      if (!Object.keys(owner._format).length) delete owner._format;
    }
  }
  root.XpedInlineEditor = {bind, write, bindShared, writeShared};
})(window);
