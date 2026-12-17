(function (root) {
  'use strict';

  const i18n = root.Xped.i18n;
  const uiText = i18n.t;
  const num = value => Number.isFinite(value) ? i18n.number(value) : '—';
  const pct = (count, total) => Number.isFinite(count) && total ? i18n.percent(100 * count / total) : '—';
  const duration = seconds => i18n.duration(seconds, 'compact');
  const { el } = root.Xped.dom;
  const local = value => root.XpedElearningModel.getLocalized(value, callbacks.reportLang || i18n.language, state.expedition.defaultLanguage);
  const host = document.getElementById('academy-station-report');
  const dialog = document.getElementById('academy-step-details');
  const target = document.getElementById('academy-time-target');
  const columns = [
    ['name', uiText('report.stationOrStep')],
    ['reached', uiText('report.reached')],
    ['continued', uiText('report.continued')],
    ['lost', uiText('report.stopped')],
    ['time', uiText('Median active time')],
    ['estimatedMinutes', uiText('report.estimate')],
    ['delta', uiText('report.difference')],
    ['presentationSeconds', uiText('report.roomTime')],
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
  let planning = false;
  const presentation = () => state.expedition.deliveryMode === 'presentation';
  const hasResults = () => state.summary.totalSessions > 0 || state.summary.timedMeetings > 0;
  const hints = {
    reached: uiText('report.helpReached'),
    continued: uiText('report.helpContinued'),
    lost: uiText('report.helpStopped'),
    time: uiText('report.helpMedian'),
    estimatedMinutes: uiText('report.helpEstimate'),
    delta: uiText('report.helpDifference'),
    presentationSeconds: uiText('report.helpPresented'),
    score: uiText('report.helpScore'),
    comments: uiText('report.helpComments'),
  };

  function explanation(key) {
    return key === 'estimatedMinutes' && presentation() ? uiText('report.helpPlan') : hints[key];
  }

  // On phones the labels move into each row. Create the tip only when that label is used.
  function prepareHint(event) {
    const label = event.target.closest('.ac-cell-label');
    if (!label || label.hasAttribute('aria-describedby')) return;
    const cell = label.parentElement;
    const { tip } = callbacks.metricHelp(cell.dataset.label, explanation(cell.dataset.column), 'span', label);
    host.append(tip);
  }
  for (const event of ['focus', 'pointerenter', 'click']) host.addEventListener(event, prepareHint, true);

  function button(text, action) {
    const node = el('button', '', text);
    node.type = 'button';
    node.addEventListener('click', action);
    return node;
  }

  function table(headers) {
    const node = el('table');
    const tr = node.createTHead().insertRow();
    for (const title of headers) {
      const th = el('th', '', title);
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
      row.forEach((value, index) => {
        const cell = tr.insertCell();
        cell.dataset.column = headers[index];
        cell.textContent = value;
      });
    });
    details.append(el('summary', '', uiText('report.viewTable')), data);
    return details;
  }

  const chosenShare = (count, total) => uiText('report.chosenShare', {
    chosen: num(count), total: num(total), share: pct(count, total),
  });
  const pointsPerRespondent = points => points === 1 ? uiText('report.pointPerRespondent') :
    uiText('report.pointsPerRespondent', { points: num(points) });

  // Counts, not percentages: one respondent who chose five items should see five distinct scores.
  function distribution(name, bins) {
    const scores = table(bins.map((_, index) => uiText('report.scoreNumber', { score: index + 1 })));
    scores.className = 'ac-score-distribution';
    scores.createCaption().className = 'ac-sr';
    scores.caption.textContent = uiText('report.distributionFor', { name });
    const row = scores.tBodies[0].insertRow();
    bins.forEach(count => {
      const cell = row.insertCell();
      cell.textContent = num(count);
      if (count) cell.className = 'is-rated';
    });
    return scores;
  }

  function balanceResult(host, data, stats, detail) {
    const sides = el('div', 'ac-balance-sides');
    const tableRows = [];
    for (const [side, points] of [['load', stats.avgLoad], ['resource', stats.avgResource]]) {
      const heading = local(data[side + 'Label']) || root.XpedElearningModel.ui(callbacks.reportLang, side);
      const factors = (data.factors || []).filter(factor =>
        (factor.category === 'resource') === (side === 'resource') && stats.factors?.[factor.id]?.people
      ).sort((a, b) => stats.factors[b.id].people - stats.factors[a.id].people || stats.factors[b.id].total - stats.factors[a.id].total);
      const section = el('section', 'ac-balance-side');
      section.dataset.side = side;
      const summary = el('header');
      summary.append(el(detail ? 'h5' : 'h3', '', heading));
      if (Number.isFinite(points)) summary.append(el('span', '', pointsPerRespondent(points)));
      section.append(summary);
      for (const factor of factors) {
        const entry = stats.factors[factor.id];
        const name = local(factor.label);
        const average = entry.total / entry.people;
        const score = i18n.number(average, { maximumFractionDigits: 1 });
        const share = chosenShare(entry.people, stats.count);
        const row = el('div', 'el-chart-row');
        const value = el('div', 'el-chart-value');
        value.append(el('span', 'el-chart-share', share), ' ',
          el('strong', 'el-chart-score', uiText('report.averageScoreOfFive', { score })));
        row.append(el('span', 'el-chart-label', name), value);
        // The overview encodes the average on a scale of five. The step shows the underlying votes.
        const bins = stats.scoreDistribution?.[factor.id];
        row.append(detail && bins ? distribution(name, bins) : root.XpedReportCharts.bar(average, '', 5));
        section.append(row);
        tableRows.push([name, heading, share, score]);
      }
      if (!factors.length) {
        sides.classList.add('has-empty-side');
        summary.append(el('p', 'ac-answer-note', uiText('report.noRatedItems')));
      }
      sides.append(section);
    }
    host.append(el('p', 'ac-answer-note', detail ? uiText('report.scoreDistribution') : uiText('report.scoreExplanation')), sides);
    if (stats.sideRespondents < stats.count) {
      host.append(el('p', 'ac-answer-note', uiText('report.incompleteSides', { count: stats.sideRespondents, total: stats.count })));
    }
    if (stats.ownFactors) host.append(el('p', 'ac-answer-note', uiText('report.ownFactors', { count: stats.ownFactors })));
    if (!detail && tableRows.length) host.append(tableToggle(uiText('report.activity.balance_scale'),
      [uiText('report.item'), uiText('report.side'), uiText('report.chosenBy'), uiText('report.itemAverage')], tableRows));
  }

  function planResult(host, data, stats, detail) {
    const suggestions = new Map((data.suggestions || []).map(item => [item.id, local(item.label)]));
    const questions = new Map((data.followUps || []).map(item => [item.id, local(item.label)]));
    for (const id of Object.keys(stats.counts || {})) {
      if (!suggestions.has(id)) suggestions.set(id, uiText('report.removedAction'));
    }
    const rows = el('div', 'el-chart-rows');
    const tableRows = [];
    for (const [id, name] of suggestions) {
      const count = stats.counts?.[id] || 0;
      const share = chosenShare(count, stats.count);
      const row = el('div', 'el-chart-row');
      row.append(el('span', 'el-chart-label', name), el('strong', 'el-chart-value', share),
        root.XpedReportCharts.bar(count, '', stats.count));
      rows.append(row);
      tableRows.push([name, share]);
    }
    if (rows.childElementCount) host.append(rows);
    if (!detail && tableRows.length) host.append(tableToggle(uiText('report.planV2'),
      [uiText('report.action'), uiText('report.chosenBy')], tableRows));
    if (!stats.sharedActions?.length) {
      host.append(el('p', 'ac-answer-note', uiText('report.noSharedDetails')));
      return;
    }
    const written = el('details', 'ac-shared-plans');
    written.open = detail;
    written.append(el('summary', '', uiText('report.sharedDetails', { count: stats.sharedActionCount })));
    if (stats.sharedActions.length < stats.sharedActionCount) {
      written.append(el('p', 'ac-answer-note', uiText('report.moreSharedDetails', { shown: stats.sharedActions.length })));
    }
    const actions = el('div', 'ac-action-responses');
    for (const action of stats.sharedActions) {
      const answer = el('section');
      answer.setAttribute('translate', 'no');
      answer.append(el(detail ? 'h5' : 'h3', '', action.custom || suggestions.get(action.actionId)));
      if (action.custom) answer.append(el('small', '', uiText('report.ownAction')));
      for (const entry of action.details) {
        answer.append(el('strong', '', questions.get(entry.questionId) || uiText('report.removedQuestion')), el('p', '', entry.text));
      }
      actions.append(answer);
    }
    written.append(actions);
    host.append(written);
  }

  function activity(block, stats, detail = false) {
    const host = el('div', 'ac-activity-results');
    host.setAttribute('translate', 'no');
    if (!stats.count) host.append(el('p', 'ac-answer-note', uiText('report.noSharedAnswers')));
    else if (block.type === 'balance_scale') balanceResult(host, block.data, stats, detail);
    else planResult(host, block.data, stats, detail);
    return host;
  }

  const dropLabel = uiText('report.stepDrop');
  const withShare = (count, total) => num(count) + ' (' + pct(count, total) + ')';
  const drop = step => step.previousReached ? withShare(step.lostFromPrevious, step.previousReached) : '—';

  function timeDistribution(step) {
    const bins = step.timeHistogram || [];
    const title = uiText('report.timeDistribution');
    const section = el('section');
    section.className = 'academy-time-histogram';
    section.append(el('h3', '', title));
    if (!bins.length) {
      section.append(el('p', '', uiText('report.noStepTime')));
      return section;
    }
    const interval = bin => i18n.duration(bin.fromSeconds, 'clock') + '–' + i18n.duration(bin.fromSeconds + 29, 'clock');
    if (bins.length === 1) {
      const bin = bins[0];
      const noun = bin.sessionCount === 1 ? uiText('report.session') : uiText('report.sessions');
      section.append(el('p', '', num(bin.sessionCount) + ' ' + noun + ' · ' + interval(bin) + ' (min:s)'));
      return section;
    }
    const figure = el('figure');
    const caption = uiText('report.histogram');
    figure.append(el('figcaption', '', caption));
    const list = el('ul');
    list.setAttribute('aria-hidden', 'true');
    const max = Math.max(...bins.map(bin => bin.sessionCount));
    for (const bin of bins) {
      const bar = el('progress');
      bar.className = 'el-chart-bar';
      bar.max = max;
      bar.value = bin.sessionCount;
      const item = el('li');
      item.append(el('span', '', interval(bin)), bar, el('strong', '', num(bin.sessionCount)));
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
    const add = (k, v) => { metrics.append(el('dt', '', k), el('dd', '', v)); };
    add(uiText('report.reached'), num(current.reached) + ' / ' + num(state.summary.totalSessions) + ' (' + pct(current.reached, state.summary.totalSessions) + ')');
    if (callbacks.mode.self && current.previousReached) add(dropLabel, drop(current));
    if (callbacks.mode.self) add(uiText('report.continued'), num(current.continued) + ' / ' + num(current.ownReached ?? current.reached));
    if (callbacks.mode.self) add(uiText('Median active time'), current.time ? duration(current.time.median) + ' · P25–P75 ' + duration(current.time.p25) + '–' + duration(current.time.p75) + ' · n = ' + num(current.time.count) : '—');
    if (current.gradedAnswers > 0) add(uiText('report.correct'), num(current.correctAnswers) + ' / ' + num(current.gradedAnswers));
    if (callbacks.mode.live) add(uiText('report.roomTime'), duration(current.presentationSeconds));
    body.append(metrics);
    if (callbacks.mode.self) body.append(timeDistribution(current));
    callbacks.ensureQuestions();
    const results = Array.from(document.querySelectorAll('#el-resp-blocks > [data-step]')).filter(card => card.dataset.step === id);
    if (results.length) {
      body.append(el('h3', '', uiText('Responses')));
      results.forEach(card => {
        if (card.querySelector('.ac-activity-results')) {
          const block = step.blocks.find(item => item.id === card.dataset.block);
          const stats = state.blockStats[block.id];
          const article = el('article', 'ac-activity-detail');
          article.append(el('h4', '', card.querySelector('h2').textContent),
            el('p', 'ac-answer-note', uiText('report.countPeople', { count: stats.count })),
            activity(block, stats, true));
          body.append(article);
          return;
        }
        const clone = card.cloneNode(true);
        clone.removeAttribute('id');
        clone.querySelectorAll('[id]').forEach(child => child.removeAttribute('id'));
        clone.querySelectorAll('button, details').forEach(child => child.remove());
        body.append(clone);
      });
    } else if (step.blocks.length) {
      body.append(el('p', '', uiText('report.noSharedAnswers')));
    }
    const notes = (state.stepComments || []).filter(n => n.stepId === id);
    if (notes.length) {
      body.append(el('h3', '', uiText('report.comments')));
      notes.forEach(note => body.append(el('blockquote', '', note.comment)));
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

  function cells(tr, row, name, visibleColumns, longest) {
    tr.insertCell().append(name);
    const diff = sortValue(row, 'delta');
    const values = {
      reached: num(row.reached),
      continued: num(row.continued),
      lost: num(row.lost ?? (row.reached - row.continued)),
      time: duration(row.time?.median),
      presentationSeconds: duration(row.presentationSeconds),
      estimatedMinutes: row.estimatedMinutes ? i18n.duration(row.estimatedMinutes * 60) : '—',
      delta: diff == null ? '—' : (diff < 0 ? '−' : diff > 0 ? '+' : '') + duration(Math.abs(diff)),
      score: pct(row.correctAnswers, row.gradedAnswers),
      comments: num(row.comments),
    };
    visibleColumns.slice(1).forEach(([key, label]) => {
      const td = tr.insertCell();
      td.dataset.label = label;
      td.dataset.column = key;
      if (key === 'estimatedMinutes') {
        const btn = el('button');
        btn.type = 'button';
        btn.className = 'ac-estimate-btn' + (row.estimatedMinutes ? '' : ' is-unset');
        btn.dataset.focusKey = row.stepId ? 'step-est-' + row.stepId : 'est-' + row.moduleId;
        const action = presentation()
          ? (row.estimatedMinutes ? uiText('report.editPlan') : uiText('report.addPlan'))
          : (row.estimatedMinutes ? uiText('report.editEstimate') : uiText('report.estimateAdd'));
        const title = action + ' · ' + local(row.stepTitle || row.moduleTitle);
        btn.setAttribute('aria-haspopup', 'dialog');
        btn.setAttribute('aria-label', title + (row.estimatedMinutes ? ' · ' + values[key] : ''));
        btn.append(el('span', '', row.estimatedMinutes ? values[key] : uiText('report.setMinutes')),
          root.XpedElearningIcons.icon(row.estimatedMinutes ? 'pencil' : 'plus', 14));
        btn.addEventListener('click', () => startEstimateEdit(row, title, btn.dataset.focusKey));
        if (planning) {
          const track = el('div', 'ac-plan-value');
          const bar = el('progress');
          bar.max = longest;
          bar.value = row.estimatedMinutes || 0;
          bar.setAttribute('aria-hidden', 'true');
          track.append(bar, btn);
          td.append(track);
        } else td.append(btn);
      } else {
        td.textContent = values[key];
      }
      if (!planning && hints[key]) {
        const help = el('button', 'ac-cell-label');
        help.type = 'button';
        help.dataset.label = label;
        help.setAttribute('aria-label', uiText('About {name}', { name: label }));
        td.prepend(help);
      }
    });
  }

  target.addEventListener('close', () => {
    if (target.open) return;
    target.querySelector('h2').textContent = '';
    target.querySelector('input').value = '';
    target.querySelector('[role=alert]').textContent = '';
    target.querySelector('form').onsubmit = null;
    target.querySelector('[data-target-remove]').onclick = null;
  });

  function startEstimateEdit(row, title, focusKey) {
    const form = target.querySelector('form');
    const input = form.querySelector('input');
    const clear = form.querySelector('[data-target-remove]');
    const error = form.querySelector('[role=alert]');
    const original = state;
    target.querySelector('h2').textContent = title;
    form.querySelector('label').textContent = presentation() ? uiText('report.planMinutes') : uiText('report.estimateMinutes');
    form.querySelector('#ac-target-description').textContent = presentation() ? uiText('report.planScope') : uiText('report.estimateScope');
    clear.textContent = presentation() ? uiText('report.removePlan') : uiText('report.estimateRemove');
    input.value = String(row.estimatedMinutes || '');
    clear.hidden = !row.stepId || !row.estimatedMinutes;
    error.hidden = true;
    const busy = saving => {
      target.querySelectorAll('input, button').forEach(control => { control.disabled = saving; });
      target.oncancel = saving ? event => event.preventDefault() : null;
    };
    busy(false);
    async function apply(minutes) {
      busy(true);
      try {
        await callbacks.onUpdateEstimate(row, minutes);
        if (state !== original) return;
        target.close();
        stations(focusKey);
      } catch (err) {
        if (state !== original) return;
        busy(false);
        error.textContent = err.message;
        error.hidden = false;
        input.focus();
      }
    }
    target.querySelectorAll('[data-target-cancel]').forEach(control => { control.onclick = () => target.close(); });
    clear.onclick = () => apply(null);
    form.onsubmit = event => {
      event.preventDefault();
      if (!input.disabled && form.reportValidity()) apply(input.valueAsNumber);
    };
    target.showModal();
    input.select();
  }

  function stations(focusKey) {
    callbacks.closeMetricTip();
    const header = el('div', 'ac-station-heading');
    const title = el('h2', '', planning ? uiText('report.planTime') : uiText('report.compareStations'));
    header.append(title);
    if (hasResults()) {
      const toggle = button(planning ? uiText('report.backToMetrics') : uiText('report.planTime'), () => {
        planning = !planning;
        if (planning) state.stations.forEach(row => expanded.add(row.moduleId));
        stations('plan');
      });
      toggle.dataset.focusKey = 'plan';
      toggle.className = 'btn small';
      toggle.prepend(root.XpedElearningIcons.icon(planning ? 'arrowLeft' : 'pencil', 15));
      header.append(toggle);
    }
    const { self, live, targets } = callbacks.mode;
    const visible = planning ? [columns[0], ['estimatedMinutes', presentation() ? uiText('report.plannedTime') : uiText('report.estimate')]] : columns.filter(([key]) => {
      if (key === 'presentationSeconds') return live;
      if (key === 'time' || key === 'continued' || key === 'lost') return self;
      if (key === 'delta' || key === 'estimatedMinutes') return targets;
      if (key === 'score') return state.stations.some(row => row.gradedAnswers > 0);
      if (key === 'comments') return state.stations.some(row => row.comments > 0);
      return true;
    });
    const data = table(visible.map(entry => entry[1]));
    const sorted = visible.find(([key]) => key === sort);
    const sortLabel = uiText('report.sortStations') + (sorted ? ' · ' + sorted[1] + (descending ? ' ↓' : ' ↑') : '');
    const mobileSort = button(sortLabel, () => {
      mobileSort.setAttribute('aria-expanded', String(mobileSort.getAttribute('aria-expanded') !== 'true'));
    });
    mobileSort.className = 'btn small ac-table-sort';
    mobileSort.setAttribute('aria-expanded', String(!!focusKey?.startsWith('sort-')));
    mobileSort.setAttribute('aria-controls', 'ac-station-headers');
    data.tHead.id = 'ac-station-headers';
    data.setAttribute('aria-label', uiText('report.stationResults'));
    // Keep descriptions separate from the sortable headings and copied table values.
    const tips = document.createDocumentFragment();
    visible.forEach(([key, label], index) => {
      const th = data.tHead.rows[0].cells[index];
      th.dataset.column = key;
      const trigger = button(label, () => {
        descending = sort === key ? !descending : !['name', 'time','estimatedMinutes'].includes(key);
        sort = key;
        rememberSort();
        stations('sort-' + key);
      });
      trigger.setAttribute('aria-label',label);
      trigger.dataset.focusKey = 'sort-' + key;
      th.replaceChildren(trigger);
      if (hints[key]) {
        const { tip } = callbacks.metricHelp(label, explanation(key), 'span', trigger);
        tips.append(tip);
      }
      if (sort === key) th.setAttribute('aria-sort', descending ? 'descending' : 'ascending');
    });
    const items = [...state.stations];
    if (visible.some(([key]) => key === sort)) items.sort((a, b) => {
      const x = sortValue(a, sort), y = sortValue(b, sort);
      if (x == null || y == null) return x == null ? (y == null ? 0 : 1) : -1;
      return (typeof x === 'string' ? x.localeCompare(y, i18n.language) : x - y) * (descending ? -1 : 1);
    });
    const byStation = new Map(items.map(row => [row.moduleId, []]));
    let longest = 1;
    state.funnel.forEach(step => {
      byStation.get(step.moduleId)?.push(step);
      longest = Math.max(longest, step.estimatedMinutes || 0);
    });
    items.forEach(row => { longest = Math.max(longest, row.estimatedMinutes || 0); });
    for (const row of items) {
      const trigger = button(local(row.moduleTitle), () => {
        if (expanded.has(row.moduleId)) expanded.delete(row.moduleId); else expanded.add(row.moduleId);
        stations(row.moduleId);
      });
      trigger.setAttribute('aria-label', local(row.moduleTitle));
      trigger.dataset.focusKey = row.moduleId;
      trigger.setAttribute('aria-expanded', String(expanded.has(row.moduleId)));
      cells(data.tBodies[0].insertRow(), row, trigger, visible, longest);
      if (expanded.has(row.moduleId)) {
        byStation.get(row.moduleId).forEach((step, index) => {
          const tr = data.tBodies[0].insertRow();
          tr.className = 'academy-step-line';
          const title = local(step.stepTitle);
          const open = button(title, () => openStep(step.stepId));
          open.setAttribute('aria-label', title);
          open.setAttribute('aria-haspopup', 'dialog');
          const number = el('span', 'ac-step-number', num(index + 1));
          number.setAttribute('aria-hidden', 'true');
          open.prepend(number);
          cells(tr, step, open, visible, longest);
        });
      }
    }
    const scroller = el('div');
    scroller.className = 'academy-report-scroll' + (planning ? ' ac-planning' : '');
    scroller.setAttribute('role','region');
    scroller.setAttribute('aria-label',title.textContent);
    scroller.append(mobileSort, data);
    const prior = host.querySelector('.academy-report-scroll')?.scrollLeft;
    host.replaceChildren(header);
    if (planning) {
      const intro = el('div', 'ac-plan-summary');
      const minutes = items.reduce((total, row) => total + (row.estimatedMinutes || 0), 0);
      intro.append(el('span', '', uiText('report.planNote')),
        el('strong', '', uiText('report.planTotal', { time: i18n.duration(minutes * 60) })));
      host.append(intro);
    } else if (targets) host.append(el('p', 'ac-target-note', uiText('report.targetNote')));
    host.append(scroller, tips);
    if (prior && focusKey) scroller.scrollLeft = prior;
    host.hidden = !items.length;
    if (focusKey) Array.from(host.querySelectorAll('[data-focus-key]')).find(n=>n.dataset.focusKey===focusKey)?.focus();
  }

  function setData(data, opts) {
    if (dialog.open) dialog.close();
    if (target.open) target.close();
    state = data;
    callbacks = opts;
    planning = !hasResults();
    if (planning) (state.stations || []).forEach(row => expanded.add(row.moduleId));
    host.replaceChildren();
  }
  function renderProgress() {
    stations();
    if (!state.summary.totalSessions) return;
    const funnel = document.getElementById('el-resp-funnel');
    const reachTable = tableToggle(uiText('report.stepReach'),
      [uiText('Step'), uiText('report.allSessionsShare'), uiText('report.previousReached'), dropLabel],
      state.funnel.map(step => [local(step.stepTitle), withShare(step.reached, state.summary.totalSessions),
        step.previousReached == null ? '—' : num(step.previousReached), drop(step)]));
    funnel.append(reachTable);
  }
  function decorateQuestions() {
    for (const card of document.querySelectorAll('#el-resp-blocks > [data-step]')) {
      const rows = card.querySelector('.ac-activity-results') ? [] :
        Array.from(card.querySelectorAll('.el-chart-row'), r => [r.querySelector('.el-chart-label')?.textContent || '',r.querySelector('.el-chart-value')?.textContent || '']);
      if (rows.length) card.append(tableToggle(card.querySelector('h2, h3')?.textContent || '',[uiText('report.answer'),uiText('report.answerShare')],rows));
      card.append(button(uiText('report.viewStep'), () => openStep(card.dataset.step)));
    }
  }
  function reset() {
    if (dialog.open) dialog.close();
    host.hidden = true;
    host.replaceChildren();
    dialog.querySelector('[data-detail-body]').replaceChildren();
    if (target.open) target.close();
    callbacks = {};
    expanded.clear();
    state = null;
  }
  root.Xped.reportDetails = { setData, renderProgress, decorateQuestions, openStep, activity, pointsPerRespondent, chosenShare, reset };
})(window);
