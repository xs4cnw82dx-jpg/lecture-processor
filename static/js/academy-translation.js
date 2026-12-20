/* Each translation change belongs to one field and one direction. Restoring it should
   never restore a whole course or overwrite another contributor's work. */
(function (root) {
  'use strict';

  function isCardField(key) {
    return key.startsWith('startPage.takeaway.') || key.startsWith('startPage.summary');
  }

  function feedbackLabels() {
    const uiText = root.Xped.i18n.t;
    return {
      title: uiText('feedbackEditor.field.title'), intro: uiText('feedbackEditor.field.intro'),
      clarity: uiText('feedbackEditor.field.clarity'), engagement: uiText('feedbackEditor.field.engagement'),
      comment: uiText('feedbackEditor.field.comment'), thanks: uiText('feedbackEditor.field.thanks'),
    };
  }

  // Give shared questions and action-specific questions the same names in both translation views.
  function translationCaption(row, byKey) {
    const uiText = root.Xped.i18n.t;
    var key = row.key;
    if (key.startsWith('startPage.feedback.')) return feedbackLabels()[key.split('.')[2]];
    if (key.includes('.followUps.')) {
      if (!row.actionId) return uiText('endCards.sharedQuestion');
      var action = byKey.get(key.split('.followUps.')[0] + '.suggestions.' + row.actionId + '.label');
      return uiText('endCards.actionQuestion', { action: action?.source || action?.target || row.actionId });
    }
    if (!isCardField(key)) return '';
    var parts = key.split('.');
    if (parts[1] !== 'takeaway') {
      const field = { summaryTitle: uiText('Title'), summaryIntro: uiText('Introduction'),
        summaryPlanHeading: uiText('Mini-plan heading'), summaryClosing: uiText('Closing text') };
      return uiText('Completion page') + ' · ' + field[parts[1]];
    }
    if (parts[2] === 'note') return uiText('endCards.helpCard') + ' · ' + uiText('endCards.note');
    if (parts[2] === 'titles') {
      switch (parts[3]) {
        case 'course': return uiText('endCards.courseName');
        case 'plan': return uiText('endCards.planCard') + ' · ' + uiText('endCards.titleOne');
        case 'plans': return uiText('endCards.planCard') + ' · ' + uiText('endCards.titleMany');
        case 'points': return uiText('endCards.pointsCard') + ' · ' + uiText('endCards.cardTitle');
        case 'balance': return uiText('endCards.balanceCard') + ' · ' + uiText('endCards.cardTitle');
        case 'answers': return uiText('endCards.answersCard') + ' · ' + uiText('endCards.cardTitle');
        case 'help': return uiText('endCards.helpCard') + ' · ' + uiText('endCards.cardTitle');
      }
    }
    if (row.cardKind === 'points') return uiText('endCards.point', { n: row.number });
    return uiText('endCards.helpCard') + ' ' + row.number + ' · ' + (parts[3] === 'detail'
      ? uiText('endCards.helpDetail') : uiText('endCards.helpName'));
  }

  function original(row, primary, target) {
    const saved = {
      source: row.locObj[primary] || '', target: row.locObj[target] || '',
      needsReview: primary !== target && !!row.locObj._review?.[target],
    };
    if (primary === target) saved.reference = row.locObj[primary === 'nl' ? 'de' : 'nl'] || '';
    return saved;
  }

  function apply(row, target, text, review) {
    root.XpedElearningModel.replaceTranslationText(row.locObj, target, text);
    if (review) (row.locObj._review ||= {})[target] = true;
    else if (row.locObj._review) delete row.locObj._review[target];
  }

  // The earlier wording belongs to an older original. Keep it in the document
  // (including history and conflict checks), but show it only as a suggestion.
  function fields(state, keepKey) {
    const rows = root.XpedElearningModel.extractTranslationRows(state.exp, state.trSource, state.trTarget,
      keepKey ? new Set([keepKey]) : undefined);
    for (const row of rows) {
      // An older translation is not a suitable reference in the reverse direction either.
      if (state.trTarget === state.exp.defaultLanguage && row.locObj._review?.[state.trSource]) row.source = '';
      if (row.status !== 'needs_review') continue;
      row.previous = row.target;
      row.target = '';
      row.status = 'untranslated';
    }
    return rows;
  }

  function previousText(row, language, use) {
    const uiText = root.Xped.i18n.t;
    const box = document.createElement('div');
    box.className = 'ac-tr-suggestion';
    const reason = document.createElement('strong');
    reason.textContent = uiText('builder.previousText');
    const text = document.createElement('p');
    text.translate = false;
    text.lang = language;
    text.textContent = row.previous;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'el-btn el-btn-sm';
    button.textContent = uiText('builder.reuseText');
    button.addEventListener('click', use);
    box.append(reason, text, button);
    return box;
  }

  // Never write a placeholder to the live course. Most courses have no stale
  // field and can be previewed as-is. On older courses copy only affected paths.
  function preview(exp) {
    const primary = exp.defaultLanguage || 'nl';
    function current(value) {
      if (!value || typeof value !== 'object') return value;
      let copy = value;
      for (const key of Object.keys(value)) {
        // The player can fall back to another language when the original is empty.
        const stale = key !== primary && value._review?.[key] && typeof value[key] === 'string';
        const child = stale ? '' : current(value[key]);
        if (value[key] === child) continue;
        if (copy === value) copy = Array.isArray(value) ? value.slice() : { ...value };
        copy[key] = child;
      }
      return copy;
    }
    return current(exp);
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

    function edit(row, value, event) {
      const before = field(row);
      const after = { value, review: false };
      if (same(before, after)) return;
      const { undo, redo } = stacks();
      const last = undo.at(-1);
      const source = row.locObj[state.trSource] || '';
      const now = performance.now();
      // Group uninterrupted typing. A paste, a replacement, a new cursor position
      // or reusing a previous translation always starts a new undo step.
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
      store(row, value, false);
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
      hooks.restore(entry.key);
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
    function hasHistory(language) {
      const entries = history.get(language);
      return !!(entries && (entries.undo.length || entries.redo.length));
    }
    return { edit, move, syncButtons, hasHistory, clear: () => history.clear() };
  }

  root.XpedTranslation = { isCardField, feedbackLabels, translationCaption, create, original, apply, fields, previousText, preview };
})(window);
