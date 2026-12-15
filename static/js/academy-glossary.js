(function () {
  'use strict';

  const section = document.getElementById('el-tr-glossary');
  const dialog = document.getElementById('ac-term-dialog');
  if (!section || !dialog) return;
  const { t: uiText } = window.Xped.i18n;
  const { icon } = window.XpedElearningIcons;
  const { DEFAULT_GLOSSARY, uid } = window.XpedElearningModel;
  const search = section.querySelector('input[type="search"]');
  const add = document.getElementById('ac-term-add');
  const examples = document.getElementById('ac-use-examples');
  const showExamples = document.getElementById('ac-show-examples');
  const termsList = document.getElementById('ac-terms-list');
  const termsHelp = document.getElementById('ac-terms-help');
  const table = section.querySelector('table');
  const body = table.tBodies[0];
  const form = dialog.querySelector('form');
  const submit = form.querySelector('[type="submit"]');
  const error = document.getElementById('ac-term-error');
  const maxTerms = 30;
  let course;
  let draft;
  let busy = false;

  function normalize(value) {
    return (value || '').trim().normalize().toLowerCase();
  }

  function action(label, glyph, click) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'el-icon-btn';
    button.setAttribute('aria-label', label);
    button.dataset.academyTip = label;
    button.append(icon(glyph, 16));
    button.addEventListener('click', click);
    return button;
  }

  async function copy(cell) {
    try {
      await navigator.clipboard.writeText(cell.textContent);
      course.notify(uiText('glossary.copied', { term: cell.textContent }));
    } catch (_) {
      window.getSelection().selectAllChildren(cell);
      course.notify(uiText('glossary.copyFailed'));
    }
  }

  function list() {
    const { entries, source, target, editable } = course;
    const searchFor = normalize(search.value);
    const rows = entries.length ? entries : DEFAULT_GLOSSARY;
    body.replaceChildren();
    rows.forEach((entry, index) => {
      const englishOnly = !entry[source] && !entry[target] && entry.en;
      if (![englishOnly ? 'en' : source, target].some(lang => normalize(entry[lang]).includes(searchFor))) return;
      const row = body.insertRow();
      row.dataset.index = index;
      const translations = [source, target].map(lang => {
        const cell = row.insertCell();
        cell.translate = false;
        cell.dir = 'auto';
        if (englishOnly && lang === source) {
          cell.lang = 'en';
          cell.textContent = entry.en;
        } else if (entry[lang]) {
          cell.lang = lang;
          cell.textContent = entry[lang];
        } else {
          cell.className = 'ac-term-missing';
          cell.textContent = uiText('glossary.missing');
        }
        return cell;
      });
      const tools = document.createElement('div');
      if (entry[target]) tools.append(action(uiText('glossary.copy', { term: entry[target] }), 'copy', () => copy(translations[1])));
      if (editable && entries.length) {
        const term = entry[source] || entry[target] || entry.en;
        tools.append(
          action(uiText('glossary.editNamed', { term }), 'pencil', event => edit(index, false, event.currentTarget)),
          action(uiText('glossary.removeNamed', { term }), 'trash', event => edit(index, true, event.currentTarget))
        );
      }
      row.insertCell().append(tools);
    });
    table.hidden = !body.rows.length;
    document.getElementById('ac-terms-empty').hidden = !table.hidden;
  }

  // Offer only whole terms from the course's list. A default example is never an agreement.
  function suggestions() {
    const { entries, source, target } = course;
    const pairs = entries.map(entry => ({
      phrase: normalize(entry[source]), translated: entry[target],
    })).filter(pair => pair.phrase && pair.translated);
    document.querySelectorAll('#el-translate-rows .el-tr-row').forEach(row => {
      row.querySelector('.ac-term-suggestions')?.remove();
      if (!pairs.length) return;
      const text = normalize(row.querySelector('.el-tr-source').firstElementChild.textContent);
      const field = row.querySelector('textarea');
      const matches = pairs.filter(({ phrase }) => {
        let start = text.indexOf(phrase);
        while (start >= 0) {
          if (!/[\p{L}\p{N}]/u.test((text[start - 1] || '') + (text[start + phrase.length] || ''))) return true;
          start = text.indexOf(phrase, start + 1);
        }
        return false;
      });
      if (!matches.length) return;
      const strip = document.createElement('div');
      strip.className = 'ac-term-suggestions';
      strip.append(uiText('glossary.insertHeading'));
      matches.forEach(({ translated }) => {
        const button = action(uiText('glossary.insert', { term: translated }), 'plus', () => {
          if (field.disabled || field.readOnly) return;
          field.focus();
          field.setRangeText(translated, field.selectionStart, field.selectionEnd, 'end');
          field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertReplacementText', data: translated }));
        });
        button.className = 'btn small';
        const label = document.createElement('span');
        label.lang = target;
        label.translate = false;
        label.textContent = translated;
        button.append(label);
        strip.append(button);
      });
      row.append(strip);
    });
  }

  function revealExamples(show) {
    showExamples.setAttribute('aria-expanded', String(show));
    showExamples.textContent = show ? uiText('glossary.hideExamples')
      : uiText('glossary.showExamples', { count: DEFAULT_GLOSSARY.length });
    termsList.hidden = !course.entries.length && !show;
    document.getElementById('ac-terms-example-tools').hidden = !show;
    table.setAttribute('aria-label', show ? uiText('glossary.examplesTitle') : uiText('glossary.title'));
  }

  function render(options) {
    course = options;
    const { entries, source, target, editable } = course;
    const empty = entries.length === 0;
    document.getElementById('el-tr-glossary-summary').textContent = empty ? '' : uiText('glossary.count', { count: entries.length });
    document.getElementById('ac-terms-start').hidden = !empty;
    search.closest('.el-field').hidden = empty;
    if (empty) search.value = '';
    showExamples.hidden = !empty;
    revealExamples(empty && showExamples.getAttribute('aria-expanded') === 'true');
    add.hidden = !editable;
    add.disabled = entries.length >= maxTerms;
    examples.hidden = !editable || !!entries.length;
    termsHelp.hidden = empty;
    termsHelp.textContent = editable && add.disabled ? uiText('glossary.maximum') : uiText('glossary.listHelp');
    [source, target].forEach((lang, index) => {
      table.tHead.rows[0].cells[index].textContent = lang === 'nl' ? uiText('builder.trLanguage.nl') : uiText('builder.trLanguage.de');
    });
    list();
    suggestions();
  }

  function showError(message, field) {
    error.firstElementChild.textContent = message;
    error.hidden = !message;
    for (const input of form.querySelectorAll('input')) {
      if (input === field) {
        input.setAttribute('aria-invalid', 'true');
        input.setAttribute('aria-describedby', error.id);
        input.focus();
      } else {
        input.removeAttribute('aria-invalid');
        input.removeAttribute('aria-describedby');
      }
    }
  }

  function edit(index, remove, opener) {
    const entry = course.entries[index];
    draft = { before: course.entries, index, remove, opener };
    document.getElementById('ac-term-title').textContent = remove ? uiText('glossary.remove')
      : entry ? uiText('glossary.edit') : uiText('glossary.add');
    const fields = document.getElementById('ac-term-fields');
    fields.hidden = remove;
    document.getElementById('ac-term-remove').hidden = !remove;
    if (remove) {
      document.querySelector('#ac-term-remove strong').textContent = [entry[course.source], entry[course.target], entry.en].filter(Boolean).join(' · ');
    }
    for (const lang of [course.source, course.target]) {
      const field = form.elements[lang];
      field.value = entry?.[lang] || '';
      fields.append(field.parentElement);
    }
    submit.className = remove ? 'btn danger' : 'btn primary';
    submit.textContent = remove ? uiText('Remove') : uiText('glossary.save');
    showError('');
    dialog.showModal();
    (remove ? form.querySelector('[data-dismiss]') : form.elements[course.source]).focus();
  }

  async function save(before, next) {
    if (busy) return;
    busy = true;
    const trigger = dialog.open ? submit : examples;
    const original = trigger.textContent;
    trigger.textContent = uiText('Saving…');
    trigger.setAttribute('aria-busy', 'true');
    const container = dialog.open ? form : section;
    container.inert = true;
    dialog.querySelector('.el-dialog-header button').disabled = true;
    const problem = await course.save(before, next);
    trigger.textContent = original;
    trigger.removeAttribute('aria-busy');
    container.inert = false;
    dialog.querySelector('.el-dialog-header button').disabled = false;
    busy = false;
    if (problem) {
      if (dialog.open) showError(problem);
      else course.notify(problem, 'error');
      trigger.focus();
      return;
    }
    const index = dialog.open && draft.index >= 0 ? draft.index : next.length - 1;
    if (search.value && !body.querySelector('[data-index="' + index + '"]')) {
      search.value = '';
      list();
    }
    const updated = next.length && body.querySelector('[data-index="' + index + '"] button');
    const returnTo = updated || (add.hidden || add.disabled ? search : add);
    if (dialog.open) {
      draft.opener = returnTo;
      dialog.close();
    } else returnTo.focus();
  }

  add.prepend(icon('plus', 16));
  add.addEventListener('click', () => edit(-1, false, add));
  showExamples.addEventListener('click', () => revealExamples(termsList.hidden));
  examples.addEventListener('click', () => save(course.entries, DEFAULT_GLOSSARY));
  search.addEventListener('input', list);
  form.addEventListener('input', () => {
    if (form.querySelector('[aria-invalid="true"]')) showError('');
  });
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  // WebKit does not always focus a button opened by pointer. A refresh can also replace the whole list.
  dialog.addEventListener('close', () => {
    if (dialog.open || !draft) return;
    (draft.opener.isConnected ? draft.opener : search).focus();
    draft = null;
  });
  dialog.querySelectorAll('[data-dismiss]').forEach(button => button.addEventListener('click', () => {
    if (!busy) dialog.close();
  }));
  form.addEventListener('submit', event => {
    event.preventDefault();
    const { before, index, remove } = draft;
    const next = before.slice();
    if (remove) {
      next.splice(index, 1);
    } else {
      const nl = form.elements.nl.value.trim();
      const de = form.elements.de.value.trim();
      if (!nl || !de) return showError(uiText('glossary.required'), nl ? form.elements.de : form.elements.nl);
      if (next.some((item, i) => i !== index && normalize(item.nl) === normalize(nl) && normalize(item.de) === normalize(de))) {
        return showError(uiText('glossary.duplicate'), form.elements[course.source]);
      }
      if (index < 0) next.push({ id: uid('gls'), nl, de, en: '' });
      else next[index] = { ...before[index], nl, de };
    }
    if (index >= 0 && !remove && before[index].nl === next[index].nl && before[index].de === next[index].de) {
      dialog.close();
      return;
    }
    showError('');
    save(before, next);
  });

  window.XpedCourseGlossary = { render };
})();
