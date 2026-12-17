/* The learner and the live phone use the same local plan. Only submission() produces network data. */
(function (root) {
  'use strict';

  function questions(data, actionId) {
    if (data.followUpEnabled === false) return [];
    return (data.followUps || []).filter(question => !question.actionId || question.actionId === actionId);
  }

  function actions(data, value) {
    const ids = new Set(value.ids || []);
    const list = (data.suggestions || []).filter(item => ids.has(item.id));
    if (data.allowCustom !== false) {
      (value.custom || []).forEach((text, i) => list.push({ id: 'own:' + i, text }));
    }
    return list;
  }

  // An explicit choice and an active collection grant are both required, even for an own action.
  // Never clone a draft into the retry queue. It may also contain unfinished input and unticked actions.
  function submission(data, value, collecting) {
    const shareDetails = collecting === true && value.shareDetails === true;
    const result = { ids: [], custom: [], details: [], shareDetails };
    for (const action of actions(data, value)) {
      if (action.text === undefined) result.ids.push(action.id);
      else if (shareDetails) result.custom.push(action.text);
      if (!shareDetails) continue;
      for (const question of questions(data, action.id)) {
        const text = answer(value, action.id, question.id).trim();
        if (text) result.details.push({ actionId: action.id, questionId: question.id, text });
      }
    }
    return result;
  }

  function answer(value, actionId, questionId) {
    return (value.details || []).find(item => item.actionId === actionId && item.questionId === questionId)?.text || '';
  }

  // Personal cards are made only on the participant's device, from the complete plan.
  function items(data, value, loc) {
    return actions(data, value).map(action => {
      const lines = [action.text || loc(action.label)];
      for (const question of questions(data, action.id)) {
        const text = answer(value, action.id, question.id).trim();
        if (text) lines.push(loc(question.label) + ' ' + text);
      }
      return lines.join('\n');
    });
  }

  function words(lang) {
    const { i18n } = root.Xped;
    return (key, values) => i18n.has(key, lang) ? i18n.tIn(lang, key, values) : i18n.t(key, values);
  }

  function render({ data, existing = {}, collecting, loc, lang, intro, onChange, registerNavigation, previewField }) {
    const el = root.Xped.dom.el;
    const uiText = words(lang);
    const box = el('div', 'xp-mini');
    const max = data.maxSelect || 3;
    const draft = {
      ids: (existing.ids || []).filter(id => data.suggestions.some(action => action.id === id)),
      custom: data.allowCustom === false ? [] : [...(existing.custom || [])],
      details: data.followUpEnabled === false ? [] : [...(existing.details || [])],
      shareDetails: !!collecting && existing.shareDetails === true,
      screen: existing.screen || 'choose',
      input: existing.input || '',
    };
    const own = data.allowCustom === false ? [] : Array.from(new Set([...(existing.own || []), ...draft.custom]));
    const selected = () => actions(data, draft);
    const hasQuestions = () => selected().some(action => questions(data, action.id).length);
    const canAdvance = () => draft.screen === 'choose' && hasQuestions();
    const save = () => onChange({ ...draft, own: own.slice() });
    const btn = (label, style, click) => {
      const node = el('button', 'xped-btn xped-btn-' + style, label);
      node.type = 'button';
      node.addEventListener('click', click);
      return node;
    };
    function go(screen) {
      draft.screen = screen;
      save();
      draw();
      const heading = box.querySelector('[tabindex="-1"]');
      heading.focus({ preventScroll: true });
      heading.scrollIntoView({ block: 'start' });
    }
    const back = () => go('choose');
    const next = () => go('questions');
    if (registerNavigation) registerNavigation({ canAdvance, next, back, reviewing: () => draft.screen === 'questions' });

    function privacy() {
      const section = el('div', 'xp-mini-privacy');
      const hint = el('p', '', uiText('takeHome.mini.private'));
      section.append(hint);
      if (!collecting) return section;
      const label = el('label');
      const check = el('input');
      check.type = 'checkbox';
      check.name = 'shareDetails';
      check.checked = draft.shareDetails;
      const update = () => {
        const shared = registerNavigation ? uiText('takeHome.mini.shared') : uiText('takeHome.mini.sharedLive');
        hint.textContent = check.checked ? shared : uiText('takeHome.mini.private');
      };
      check.addEventListener('change', () => {
        draft.shareDetails = check.checked;
        update();
        save();
      });
      update();
      label.append(check, el('span', '', uiText('takeHome.mini.share')));
      section.prepend(label);
      return section;
    }

    function choose() {
      if (intro) box.append(intro);
      const count = el('p', 'xped-limit-meta');
      count.setAttribute('role', 'status');
      count.tabIndex = -1;
      const list = el('div', 'xped-plan-chips');
      const rows = [];
      const forward = btn(uiText('takeHome.mini.next'), 'primary', next);
      let notice = privacy();
      const size = () => draft.ids.length + draft.custom.length;
      function refresh(warn) {
        if (warn === 'full') count.textContent = uiText('takeHome.mini.full', { max });
        else if (warn === 'already') count.textContent = uiText('takeHome.mini.already');
        else count.textContent = uiText('takeHome.mini.count', { count: size(), max });
        count.classList.toggle('is-warn', warn === 'full');
        for (const { row, id, text } of rows) {
          const checked = id ? draft.ids.includes(id) : draft.custom.includes(text);
          row.setAttribute('aria-checked', String(checked));
          row.classList.toggle('is-selected', checked);
        }
        forward.hidden = !canAdvance();
        if (!size() && draft.shareDetails) {
          draft.shareDetails = false;
          const reset = privacy();
          notice.replaceWith(reset);
          notice = reset;
        }
        notice.hidden = !draft.custom.length && !draft.shareDetails;
      }
      function addRow(text, id) {
        const row = el('button', 'xped-plan-chip xped-option-btn');
        row.type = 'button';
        row.dataset.option = id || 'own:' + own.indexOf(text);
        row.setAttribute('role', 'checkbox');
        const mark = el('span', 'xped-option-mark is-box');
        mark.setAttribute('aria-hidden', 'true');
        row.append(el('span', 'xped-option-label', text), mark);
        row.addEventListener('click', () => {
          const checked = row.getAttribute('aria-checked') === 'true';
          if (!checked && size() >= max) return refresh('full');
          const old = draft.custom;
          if (id) draft.ids = checked ? draft.ids.filter(key => key !== id) : draft.ids.concat(id);
          else draft.custom = checked ? old.filter(key => key !== text) : old.concat(text);
          // Removing own:0 makes the previous own:1 the first custom action.
          if (checked) draft.details = draft.details.flatMap(item => {
            if (id) return item.actionId === id ? [] : [item];
            if (!item.actionId.startsWith('own:')) return [item];
            const index = draft.custom.indexOf(old[Number(item.actionId.slice(4))]);
            return index < 0 ? [] : [{ ...item, actionId: 'own:' + index }];
          });
          refresh();
          save();
        });
        rows.push({ row, id, text });
        list.append(row);
        return row;
      }
      data.suggestions.forEach(item => addRow(loc(item.label), item.id));
      own.forEach(text => addRow(text));
      box.append(count, list);
      if (data.allowCustom !== false) {
        const field = el('input', 'xped-input');
        field.type = 'text';
        field.maxLength = 300;
        field.placeholder = uiText('takeHome.mini.own');
        field.setAttribute('aria-label', field.placeholder);
        field.value = draft.input;
        field.addEventListener('input', () => { draft.input = field.value; save(); });
        function add() {
          const text = field.value.trim().replace(/\s+/g, ' ');
          if (!text) return field.focus();
          // A typed action remains private even if it matches the wording of a suggestion.
          let row = rows.find(item => !item.id && item.text.toLocaleLowerCase() === text.toLocaleLowerCase())?.row;
          const checked = row?.getAttribute('aria-checked') === 'true';
          if (!checked && size() >= max) return refresh('full');
          field.value = draft.input = '';
          if (!row) {
            own.push(text);
            row = addRow(text);
          }
          if (checked) { refresh('already'); save(); }
          else row.click();
          row.focus();
        }
        field.addEventListener('keydown', event => {
          if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); add(); }
        });
        const controls = el('div', 'xped-input-actions');
        controls.append(field, btn(uiText('takeHome.mini.add'), 'secondary', add));
        box.append(controls);
      }
      box.append(notice);
      if (!registerNavigation) box.append(forward);
      refresh();
    }

    function followUp() {
      const help = el('p', 'xp-mini-help', uiText('takeHome.mini.optional'));
      help.tabIndex = -1;
      box.append(help);
      for (const action of selected()) {
        const prompts = questions(data, action.id);
        if (!prompts.length) continue;
        const group = el('fieldset', 'xp-mini-group');
        group.append(el('legend', '', action.text || loc(action.label)));
        for (const question of prompts) {
          const label = el('label', 'xp-mini-question', loc(question.label));
          const field = el('textarea', 'xped-textarea');
          field.name = JSON.stringify([action.id, question.id]);
          field.value = answer(draft, action.id, question.id);
          field.maxLength = 300;
          field.rows = 2;
          if (previewField) {
            field.readOnly = true;
            previewField(label, question.label);
          } else field.addEventListener('input', () => {
            draft.details = draft.details.filter(item => item.actionId !== action.id || item.questionId !== question.id);
            if (field.value) draft.details.push({ actionId: action.id, questionId: question.id, text: field.value });
            save();
          });
          label.append(field);
          group.append(label);
        }
        box.append(group);
      }
      if (previewField) return;
      box.append(privacy());
      if (!registerNavigation) {
        const controls = el('div', 'xp-mini-nav');
        controls.append(btn(uiText('takeHome.mini.back'), 'secondary', back), btn(uiText('takeHome.mini.finish'), 'primary', () => go('done')));
        box.append(controls);
      }
    }

    function draw() {
      box.replaceChildren();
      if (!hasQuestions() && !previewField) draft.screen = 'choose';
      if (draft.screen === 'done') {
        const heading = el('strong', 'xp-mini-heading', uiText('takeHome.mini.done'));
        heading.tabIndex = -1;
        box.append(heading);
        items(data, draft, loc).forEach(item => box.append(el('p', 'xp-mini-item', item)));
        box.append(privacy(), btn(uiText('takeHome.mini.change'), 'secondary', back));
      } else if (draft.screen === 'questions') followUp();
      else choose();
    }
    draw();
    return box;
  }

  // An author may restore a different question with the same ID. Its answer
  // controls must never reinterpret an earlier private action as public text.
  function incompatible(block, value) {
    return typeof value?.shareDetails === 'boolean' && !(block.type === 'mini_plan' && block.data.planVersion === 2);
  }

  root.XpedMiniPlan = Object.freeze({ render, submission, items, incompatible });
})(window);
