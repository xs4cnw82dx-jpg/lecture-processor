/* Each translation change belongs to one field and one direction. Restoring it should
   never restore a whole course or overwrite another contributor's work. */
(function (root) {
  'use strict';

  function original(row, primary, target) {
    const saved = {
      source: row.locObj[primary] || '', target: row.locObj[target] || '',
      needsReview: primary !== target && !!row.locObj._review?.[target],
    };
    if (primary === target) saved.reference = row.locObj[primary === 'nl' ? 'de' : 'nl'] || '';
    return saved;
  }

  function apply(row, target, text, review) {
    row.locObj[target] = text;
    if (review) (row.locObj._review ||= {})[target] = true;
    else if (row.locObj._review) delete row.locObj._review[target];
  }

  function create(state, hooks) {
    const history = new Map();
    const uiText = root.Xped.i18n.t;
    const valid = () => state.mode === 'translate' && state.exp && !state.trConflict
      && !document.getElementById('el-mode-translate').inert;
    function stacks() {
      if (!history.has(state.trTarget)) history.set(state.trTarget, { undo: [], redo: [] });
      return history.get(state.trTarget);
    }

    function syncButtons() {
      for (const action of ['undo', 'redo']) {
        const button = document.getElementById('el-' + action + '-btn');
        button.disabled = !valid() || !stacks()[action].length;
        button.title = button.getAttribute('aria-label');
      }
    }

    function field(row) {
      return {
        value: row.locObj[state.trTarget] || '',
        review: state.trTarget !== state.exp.defaultLanguage && !!row.locObj._review?.[state.trTarget],
      };
    }

    function store(row, value, review) {
      const key = row.key;
      state.trOriginals.text[key] ||= original(row, state.exp.defaultLanguage, state.trTarget);
      state.trPendingTexts[key] = value;
      if (state.trTarget !== state.exp.defaultLanguage) state.trPendingReviews[key] = review;
      apply(row, state.trTarget, value, review);
      syncButtons();
    }

    function same(a, b) { return a.value === b.value && a.review === b.review; }

    function edit(row, value, review = false, event) {
      const before = field(row);
      const after = { value, review };
      if (same(before, after)) return;
      const { undo, redo } = stacks();
      const last = undo.at(-1);
      const source = row.locObj[state.trSource] || '';
      const now = performance.now();
      // Group uninterrupted typing. A paste, a replacement, a new cursor position
      // or a review decision always starts a new undo step.
      const typing = event?.inputType === 'insertText' && event.data?.length === 1;
      const caret = typing ? event.target.selectionStart : null;
      if (typing && last?.key === row.key && last.caret === caret - 1 && last.source === source
          && before.value.length + 1 === value.length
          && !redo.length && now - last.time < 900 && same(last.after, before)) {
        Object.assign(last, { after, time: now, caret });
      } else {
        undo.push({ key: row.key, before, after, primary: state.exp.defaultLanguage, source, time: now, caret });
        if (undo.length > 100) undo.shift();
      }
      redo.length = 0;
      store(row, value, review);
    }

    function move(redo) {
      if (!valid()) return;
      const stack = stacks();
      const from = redo ? stack.redo : stack.undo;
      const entry = from.pop();
      if (!entry) return;
      const row = root.XpedElearningModel.extractTranslationRows(state.exp, state.trSource, state.trTarget, new Set([entry.key]))
        .find(item => item.key === entry.key);
      if (!row || row.source !== entry.source || entry.primary !== state.exp.defaultLanguage
          || !same(field(row), redo ? entry.before : entry.after)) {
        // A refresh, a CSV import or another author might have changed this field.
        for (const side of ['undo', 'redo']) stack[side] = stack[side].filter(item => item.key !== entry.key);
        syncButtons();
        hooks.notify(uiText('builder.translationHistoryChanged'));
        return;
      }
      (redo ? stack.undo : stack.redo).push(entry);
      entry.caret = null;
      const restored = redo ? entry.after : entry.before;
      store(row, restored.value, restored.review);
      hooks.restore(entry.key, restored.value);
    }

    function shortcut(event, action) {
      if (event.defaultPrevented || event.isComposing || document.querySelector('dialog[open]') || !valid()) return;
      // Other inputs, including the glossary, the title and media URLs, keep native history.
      if (event.target.closest('input, textarea, select, [contenteditable]') && !event.target.matches('.el-tr-row textarea')) return;
      event.preventDefault();
      if (action === 'save') document.getElementById('el-tr-save-btn').click();
      else if (action === 'next') document.getElementById('el-tr-next-missing').click();
      else move(action === 'redo');
    }

    document.addEventListener('keydown', event => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key === 'z' || key === 'y') shortcut(event, event.shiftKey || key === 'y' ? 'redo' : 'undo');
      if (key === 's' && !event.shiftKey) shortcut(event, 'save');
      if (key === 'enter' && !event.shiftKey) shortcut(event, 'next');
    });
    document.getElementById('el-translate-rows').addEventListener('beforeinput', event => {
      if (event.cancelable && ['historyUndo', 'historyRedo'].includes(event.inputType)) {
        shortcut(event, event.inputType === 'historyRedo' ? 'redo' : 'undo');
      }
    });
    return { edit, move, syncButtons, clear: () => history.clear() };
  }

  root.XpedTranslation = { create, original, apply };
})(window);
