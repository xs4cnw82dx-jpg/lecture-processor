(function (root) {
  'use strict';

  const i18n = root.Xped.i18n;
  const uiText = i18n.t;
  const num = value => Number.isFinite(value) ? i18n.number(value) : '—';
  const pct = (count, total) => Number.isFinite(count) && total ? i18n.percent(100 * count / total) : '—';
  const duration = seconds => i18n.duration(seconds, 'compact');
  const el = (tag, text) => {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const local = value => root.XpedElearningModel.getLocalized(value, i18n.language, state.expedition.defaultLanguage);
  const host = document.getElementById('academy-station-report');
  const dialog = document.getElementById('academy-step-details');
  const columns = [
    ['name', uiText('report.stationOrStep')],
    ['reached', uiText('report.reached')],
    ['continued', uiText('report.continued')],
    ['lost', uiText('report.stopped')],
    ['time', uiText('report.medianTime')],
    ['estimatedMinutes', uiText('report.estimate')],
    ['delta', uiText('report.difference')],
    ['score', uiText('report.correct')],
    ['comments', uiText('report.comments')],
  ];
  // The table sort is kept in the address (sort=…&desc=1), so a reload keeps the same view.
  const startView = new URLSearchParams(root.location.search);
  let state, selected = -1, callbacks = {};
  let sort = columns.some(entry => entry[0] === startView.get('sort')) ? startView.get('sort') : null;
  let descending = sort ? startView.get('desc') === '1' : false;
  function rememberSort() {
    const url = new URL(root.location.href);
    if (sort) url.searchParams.set('sort', sort); else url.searchParams.delete('sort');
    if (sort && descending) url.searchParams.set('desc', '1'); else url.searchParams.delete('desc');
    root.history.replaceState(root.history.state, '', url);
  }
  const expanded = new Set();

  function button(text, action) {
    const node = el('button', text);
    node.type = 'button';
    node.addEventListener('click', action);
    return node;
  }

  function table(headers) {
    const node = el('table');
    const tr = node.createTHead().insertRow();
    for (const title of headers) {
      const th = el('th', title);
      th.scope = 'col';
      tr.append(th);
    }
    node.createTBody();
    return node;
  }

  function tableToggle(caption, headers, rows) {
    const details = el('details');
    details.className = 'academy-chart-table';
    const data = table(headers);
    data.createCaption().textContent = caption;
    rows.forEach(row => {
      const tr = data.tBodies[0].insertRow();
      row.forEach(value => { tr.insertCell().textContent = value; });
    });
    details.append(el('summary', uiText('report.viewTable')), data);
    return details;
  }

  const dropLabel = uiText('report.stepDrop');
  const withShare = (count, total) => num(count) + ' (' + pct(count, total) + ')';
  const drop = step => step.previousReached ? withShare(step.lostFromPrevious, step.previousReached) : '—';

  function timeDistribution(step) {
    const bins = step.timeHistogram || [];
    const title = uiText('report.timeDistribution');
    const section = el('section');
    section.className = 'academy-time-histogram';
    section.append(el('h3', title));
    if (!bins.length) {
      section.append(el('p', uiText('report.noStepTime')));
      return section;
    }
    const interval = bin => i18n.duration(bin.fromSeconds, 'clock') + '–' + i18n.duration(bin.fromSeconds + 29, 'clock');
    if (bins.length === 1) {
      const bin = bins[0];
      const noun = bin.sessionCount === 1 ? uiText('report.session') : uiText('report.sessions');
      section.append(el('p', num(bin.sessionCount) + ' ' + noun + ' · ' + interval(bin) + ' (min:s)'));
      return section;
    }
    const figure = el('figure');
    const caption = uiText('report.histogram');
    figure.append(el('figcaption', caption));
    const list = el('ul');
    list.setAttribute('aria-hidden', 'true');
    const max = Math.max(...bins.map(bin => bin.sessionCount));
    for (const bin of bins) {
      const bar = el('progress');
      bar.className = 'el-chart-bar';
      bar.max = max;
      bar.value = bin.sessionCount;
      const item = el('li');
      item.append(el('span', interval(bin)), bar, el('strong', num(bin.sessionCount)));
      list.append(item);
    }
    figure.append(list);
    section.append(figure, tableToggle(caption, [uiText('report.clockUnit'), uiText('report.sessionsHeading')],
      bins.map(bin => [interval(bin), num(bin.sessionCount)])));
    return section;
  }

  function openStep(id) {
    selected = state.funnel.findIndex(row => row.stepId === id);
    if (selected < 0) return;
    const current = state.funnel[selected];
    const module = state.expedition.modules.find(m => m.id === current.moduleId);
    const step = module.steps.find(s => s.id === id);
    const body = dialog.querySelector('[data-detail-body]');
    body.replaceChildren();
    dialog.querySelector('h2').textContent = local(current.stepTitle);
    dialog.querySelector('[data-detail-parent]').textContent = local(current.moduleTitle);
    const metrics = el('dl');
    const add = (k, v) => { metrics.append(el('dt', k), el('dd', v)); };
    add(uiText('report.reached'), num(current.reached) + ' / ' + num(state.summary.totalSessions) + ' (' + pct(current.reached, state.summary.totalSessions) + ')');
    if (current.previousReached != null) add(dropLabel, drop(current));
    add(uiText('report.continued'), num(current.continued) + ' / ' + num(current.ownReached ?? current.reached));
    add(uiText('Median active time'), current.time ? duration(current.time.median) + ' · P25–P75 ' + duration(current.time.p25) + '–' + duration(current.time.p75) + ' · n = ' + num(current.time.count) : '—');
    add(uiText('report.correct'), num(current.correctAnswers) + ' / ' + num(current.gradedAnswers));
    body.append(metrics, timeDistribution(current));
    const results = Array.from(document.querySelectorAll('#el-resp-blocks > [data-step]')).filter(card => card.dataset.step === id);
    if (results.length) {
      body.append(el('h3', uiText('Responses')));
      results.forEach(card => {
        const clone = card.cloneNode(true);
        clone.removeAttribute('id');
        clone.querySelectorAll('[id]').forEach(child => child.removeAttribute('id'));
        clone.querySelectorAll('button, details').forEach(child => child.remove());
        body.append(clone);
      });
    } else if (step.blocks.length) {
      body.append(el('p', uiText('report.noSharedAnswers')));
    }
    const notes = (state.stepComments || []).filter(n => n.stepId === id);
    if (notes.length) {
      body.append(el('h3', uiText('report.comments')));
      notes.forEach(note => body.append(el('blockquote', note.comment)));
    }
    const params = new URLSearchParams({ step: id, module: module.id, from: 'responses' });
    if (location.search) params.set('filters',location.search.slice(1));
    dialog.querySelector('[data-detail-edit]').href = root.XpedElearningModel.coursePaths(state.expedition.id).edit + '?' + params;
    dialog.querySelector('[data-detail-prev]').disabled = selected === 0;
    dialog.querySelector('[data-detail-next]').disabled = selected === state.funnel.length - 1;
    if (!dialog.open) dialog.showModal();
    dialog.querySelector('h2').focus();
  }

  dialog.querySelector('[data-detail-prev]').onclick = () => openStep(state.funnel[selected - 1].stepId);
  dialog.querySelector('[data-detail-next]').onclick = () => openStep(state.funnel[selected + 1].stepId);

  function sortValue(row, key) {
    if (key === 'name') return local(row.moduleTitle);
    if (key === 'time') return row.time?.median;
    if (key === 'score') return row.gradedAnswers ? row.correctAnswers / row.gradedAnswers : null;
    if (key === 'delta') return row.time && row.estimatedMinutes ? row.time.median - row.estimatedMinutes * 60 : null;
    return row[key];
  }

  function cells(tr, row, name, isStation) {
    tr.insertCell().append(name);
    const diff = sortValue(row, 'delta');
    const values = [
      num(row.reached),
      num(row.continued),
      num(row.lost ?? (row.reached - row.continued)),
      duration(row.time?.median),
      row.estimatedMinutes ? num(row.estimatedMinutes) + ' min' : '—',
      diff == null ? '—' : (diff < 0 ? '−' : '+') + duration(Math.abs(diff)),
      pct(row.correctAnswers, row.gradedAnswers),
      num(row.comments),
    ];
    values.forEach((value, idx) => {
      const td = tr.insertCell();
      if (idx === 4 && isStation && typeof callbacks.onUpdateEstimate === 'function') {
        const btn = el('button');
        btn.type = 'button';
        btn.className = 'ac-estimate-btn';
        btn.dataset.focusKey = 'est-' + row.moduleId;
        btn.title = uiText('report.editEstimate');
        btn.setAttribute('aria-label', uiText('report.editEstimate') + ' · ' + local(row.moduleTitle));
        btn.append(el('span', value));
        const svgNS = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS(svgNS, 'svg');
        svg.setAttribute('viewBox', '0 0 16 16');
        svg.setAttribute('width', '12');
        svg.setAttribute('height', '12');
        svg.setAttribute('aria-hidden', 'true');
        svg.setAttribute('fill', 'none');
        svg.setAttribute('stroke', 'currentColor');
        svg.setAttribute('stroke-width', '1.6');
        svg.setAttribute('stroke-linecap', 'round');
        svg.setAttribute('stroke-linejoin', 'round');
        const p1 = document.createElementNS(svgNS, 'path');
        p1.setAttribute('d', 'M11.3 2.7a1.5 1.5 0 0 1 2.1 2.1L5.6 12.6l-3 .8.8-3 7.9-7.7Z');
        svg.append(p1);
        btn.append(svg);
        btn.addEventListener('click', () => startEstimateEdit(td, row));
        td.append(btn);
      } else {
        td.textContent = value;
      }
    });
  }

  function startEstimateEdit(td, row) {
    const form = el('form');
    form.className = 'ac-inline-estimate';
    const input = el('input');
    input.type = 'number';
    input.min = '1';
    input.max = '120';
    input.step = '1';
    input.required = true;
    input.value = String(row.estimatedMinutes || 5);
    input.setAttribute('aria-label', uiText('report.estimateMinutes'));
    const save = el('button', uiText('report.save'));
    save.type = 'submit';
    save.className = 'btn small primary';
    const cancel = button('×', () => stations('est-' + row.moduleId));
    cancel.className = 'btn small';
    cancel.setAttribute('aria-label', uiText('Cancel'));
    form.append(input, save, cancel);
    form.addEventListener('keydown', event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        stations('est-' + row.moduleId);
      }
    });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const minutes = parseInt(input.value, 10);
      if (!Number.isInteger(minutes) || minutes < 1 || minutes > 120) {
        input.focus();
        return;
      }
      input.disabled = save.disabled = cancel.disabled = true;
      try {
        const saved = await callbacks.onUpdateEstimate(row.moduleId, minutes);
        row.estimatedMinutes = saved;
        stations('est-' + row.moduleId);
      } catch (err) {
        input.disabled = save.disabled = cancel.disabled = false;
        if (root.Xped?.ux?.toast) root.Xped.ux.toast(err.message, { type: 'error' });
        input.focus();
      }
    });
    td.replaceChildren(form);
    input.focus();
    input.select();
  }

  function stations(focusKey) {
    const title = el('h2', uiText('report.compareStations'));
    const data = table(columns.map(entry => entry[1]));
    data.createCaption().textContent = uiText('report.stationResults');
    columns.forEach(([key, label], index) => {
      const th = data.tHead.rows[0].cells[index];
      const trigger = button(label, () => {
        descending = sort === key ? !descending : !['name', 'time','estimatedMinutes'].includes(key);
        sort = key;
        rememberSort();
        stations('sort-' + key);
      });
      trigger.setAttribute('aria-label',label);
      trigger.dataset.focusKey = 'sort-' + key;
      th.replaceChildren(trigger);
      if (sort === key) th.setAttribute('aria-sort', descending ? 'descending' : 'ascending');
    });
    const items = [...state.stations];
    if (sort) items.sort((a, b) => {
      const x = sortValue(a, sort), y = sortValue(b, sort);
      if (x == null || y == null) return x == null ? (y == null ? 0 : 1) : -1;
      return (typeof x === 'string' ? x.localeCompare(y, i18n.language) : x - y) * (descending ? -1 : 1);
    });
    for (const row of items) {
      const trigger = button(local(row.moduleTitle), () => {
        if (expanded.has(row.moduleId)) expanded.delete(row.moduleId); else expanded.add(row.moduleId);
        stations(row.moduleId);
      });
      trigger.setAttribute('aria-label', local(row.moduleTitle));
      trigger.dataset.focusKey = row.moduleId;
      trigger.setAttribute('aria-expanded', String(expanded.has(row.moduleId)));
      cells(data.tBodies[0].insertRow(), row, trigger, true);
      if (expanded.has(row.moduleId)) {
        state.funnel.filter(step => step.moduleId === row.moduleId).forEach(step => {
          const tr = data.tBodies[0].insertRow();
          tr.className = 'academy-step-line';
          cells(tr, step, button(local(step.stepTitle), () => openStep(step.stepId)), false);
        });
      }
    }
    const scroller = el('div');
    scroller.className = 'academy-report-scroll';
    scroller.tabIndex = 0;
    scroller.setAttribute('role','region');
    scroller.setAttribute('aria-label',title.textContent);
    scroller.append(data);
    const definitions = el('details');
    definitions.append(el('summary',uiText('report.definitionTitle')),
      el('p',uiText('report.reachDefinition')));
    host.replaceChildren(title, scroller, definitions);
    host.hidden = !items.length;
    if (focusKey) Array.from(host.querySelectorAll('[data-focus-key]')).find(n=>n.dataset.focusKey===focusKey)?.focus();
  }

  function render(data, opts) {
    state = data;
    callbacks = opts || {};
    stations();
    const funnel = document.getElementById('el-resp-funnel');
    const reachTable = tableToggle(uiText('report.stepReach'),
      [uiText('Step'), uiText('report.allSessionsShare'), uiText('report.previousReached'), dropLabel],
      data.funnel.map(step => [local(step.stepTitle), withShare(step.reached, data.summary.totalSessions),
        step.previousReached == null ? '—' : num(step.previousReached), drop(step)]));
    funnel.append(reachTable);
    for (const card of document.querySelectorAll('#el-resp-blocks > [data-step]')) {
      const rows = Array.from(card.querySelectorAll('.el-chart-row'), r => [r.querySelector('.el-chart-label')?.textContent || '',r.querySelector('.el-chart-value')?.textContent || '']);
      if (rows.length) card.append(tableToggle(card.querySelector('h2, h3')?.textContent || '',[uiText('report.answer'),uiText('report.answerShare')],rows));
      card.append(button(uiText('report.viewStep'), () => openStep(card.dataset.step)));
    }
  }
  function reset() {
    if (dialog.open) dialog.close();
    host.hidden = true;
    host.replaceChildren();
    dialog.querySelector('[data-detail-body]').replaceChildren();
    expanded.clear();
    state = null;
  }
  root.Xped.reportDetails = { render, openStep, reset };
})(window);
