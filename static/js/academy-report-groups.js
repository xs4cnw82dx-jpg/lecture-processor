/* Results by group and meeting: the tabs, the meetings table, managing groups and comparing. */
(function () {
  'use strict';

  var Xped = window.Xped;
  var i18n = Xped.i18n;
  var uiText = i18n.t;
  var Model = window.XpedElearningModel;
  var report = document.getElementById('el-response-report');
  var tabsEl = document.getElementById('ac-report-tabs');
  var meetingsEl = document.getElementById('ac-report-meetings');
  var compareEl = document.getElementById('ac-report-compare');
  var dialog = document.getElementById('ac-groups-dialog');
  var dialogList = document.getElementById('ac-groups-list');
  var dialogError = document.getElementById('ac-groups-error');
  var newName = document.getElementById('ac-groups-new');
  var PANELS = { 'el-resp-order': 'questions', 'el-resp-blocks': 'questions', 'el-resp-comments-card': 'comments', 'el-resp-feedback-card': 'comments', 'ac-report-compare': 'compare',
    'el-resp-time': 'progress', 'academy-station-report': 'progress', 'el-resp-funnel-card': 'progress' };
  var TABS = ['overview', 'questions', 'compare', 'progress', 'comments'];
  var MAX_COLUMNS = 4;
  var options = null;
  var data = null;
  // Each chosen column keeps its colour, also when another one is added or removed.
  var compare = { by: 'group', chosen: null, ask: 0, colours: {} };

  function el(tag, className, value) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (value !== undefined) node.textContent = value;
    return node;
  }
  function own(node) { node.setAttribute('translate', 'no'); return node; }
  function loc(value) { return Model.getLocalized(value, i18n.language, data.expedition.defaultLanguage || 'nl'); }
  function percent(value) { return i18n.number(value / 100, { style: 'percent', maximumFractionDigits: 0 }); }

  /* ---- Tabs ---- */
  Array.from(report.children).forEach(function (section) { section.dataset.panel = PANELS[section.id] || 'overview'; });
  function showTab(name, focus) {
    var tab = TABS.includes(name) ? name : 'overview';
    report.dataset.tab = tab;
    tabsEl.querySelectorAll('[role=tab]').forEach(function (button) {
      var on = button.dataset.tab === tab;
      button.setAttribute('aria-selected', String(on));
      button.tabIndex = on ? 0 : -1;
      if (on && focus) button.focus();
    });
    var url = new URL(window.location.href);
    if (tab === 'overview') url.searchParams.delete('tab'); else url.searchParams.set('tab', tab);
    window.history.replaceState(window.history.state, '', url);
    if (tab === 'compare') renderCompare();
  }
  tabsEl.addEventListener('click', function (event) {
    var button = event.target.closest('[role=tab]');
    if (button) showTab(button.dataset.tab);
  });
  tabsEl.addEventListener('keydown', function (event) {
    var step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    showTab(TABS[(TABS.indexOf(report.dataset.tab) + step + TABS.length) % TABS.length], true);
  });
  showTab(new URLSearchParams(window.location.search).get('tab'));

  /* ---- Names ---- */
  // Takes a meeting of the report, or only its id from an address. (Text has a built-in `at` of its own.)
  function meetingName(given) {
    var meeting = typeof given === 'string' ? ((data && data.meetings) || []).find(function (entry) { return entry.id === given; }) || { id: given } : given;
    var day = /^live-(\d{4})(\d{2})(\d{2})-/.exec(meeting.id);
    var at = meeting.at ? new Date(meeting.at * 1000) : day && new Date(day[1] + '-' + day[2] + '-' + day[3] + 'T12:00:00');
    if (!at) return String(meeting.id);
    var format = { day: 'numeric', month: 'long', year: 'numeric' };
    if (meeting.at) Object.assign(format, { hour: '2-digit', minute: '2-digit' });
    return uiText('report.meetingOn', { date: i18n.date(at, format) });
  }
  function activeGroups() { return (data.groups || []).filter(function (group) { return !group.archived && !group.mergedInto; }); }

  async function save(change) {
    var response = await options.client.authFetch('/api/elearning/expeditions/' + encodeURIComponent(options.id) + '/groups', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(change),
    });
    var body = await response.json().catch(function () { return null; });
    if (!response.ok || !body) throw new Error(body && body.error ? uiText(body.error) : uiText('report.groupsFailed'));
    await options.reload();
  }
  function table(headings, rows) {
    var wrap = el('div', 'ac-groups-table-wrap');
    wrap.tabIndex = 0;
    var node = el('table', 'ac-groups-table');
    var head = node.createTHead().insertRow();
    headings.forEach(function (heading) {
      var cell = el('th', '', heading);
      cell.scope = 'col';
      head.append(cell);
    });
    var body = node.createTBody();
    rows.forEach(function (cells) {
      var row = body.insertRow();
      cells.forEach(function (cell, index) {
        if (!index) {
          var name = own(el('th', '', cell));
          name.scope = 'row';
          row.append(name);
        } else {
          var box = row.insertCell();
          box.dataset.column = headings[index];
          box.append(cell);
        }
      });
    });
    wrap.append(node);
    return wrap;
  }

  /* ---- Questions: the question on the left, its answers on the right ---- */
  function layoutQuestions() {
    Array.from(document.querySelectorAll('#el-resp-blocks > [data-step]')).forEach(function (card) {
      var side = el('div', 'ac-q-side');
      var main = el('div', 'ac-q-main');
      var part = main;
      Array.from(card.children).forEach(function (node) {
        if (node.matches('button')) node.className = 'btn small';
        if (node.matches('h2, button, details') || node.matches('.el-chart-note')) { side.append(node); return; }
        // A question with parts, such as both sides of the balance, shows them next to each other.
        if (node.matches('h3')) { part = el('div', 'ac-q-part'); main.append(part); }
        part.append(node);
      });
      main.classList.toggle('has-parts', main.querySelectorAll('.ac-q-part').length > 1);
      card.classList.add('ac-question');
      card.classList.toggle('is-empty', !main.childElementCount || !((data.blockStats[card.dataset.block] || {}).count));
      card.append(side, main);
    });
    var cards = document.querySelectorAll('#el-resp-blocks > .ac-question');
    var empty = document.querySelectorAll('#el-resp-blocks > .ac-question.is-empty').length;
    var order = document.getElementById('el-resp-order');
    var toggle = order.querySelector('.ac-only-answered');
    if (toggle) toggle.remove();
    document.getElementById('el-resp-blocks').classList.toggle('hide-empty', empty > 0 && empty < cards.length && !showEmpty);
    if (!empty || empty === cards.length) return;
    order.hidden = false;
    toggle = el('label', 'ac-only-answered');
    var box = el('input');
    box.type = 'checkbox';
    box.checked = !showEmpty;
    box.addEventListener('change', function () { showEmpty = !box.checked; document.getElementById('el-resp-blocks').classList.toggle('hide-empty', !showEmpty); });
    toggle.append(box, el('span', '', uiText('report.onlyAnswered')));
    order.append(toggle);
  }
  var showEmpty = false;

  /* ---- Meetings: every live presentation, and the group it was for ---- */
  function renderMeetings() {
    var meetings = data.meetings || [];
    meetingsEl.hidden = !meetings.length;
    if (!meetings.length) { meetingsEl.replaceChildren(); return; }
    var title = el('h2', '', uiText('report.meetings'));
    var groups = activeGroups();
    meetingsEl.replaceChildren(title, table([uiText('report.meeting'), uiText('report.groupColumn'), uiText('report.participants'), uiText('report.answered'), ''], meetings.map(function (meeting) {
      var select = el('select');
      select.setAttribute('aria-label', uiText('report.linkMeeting') + ' · ' + meetingName(meeting));
      [['default', uiText('report.noGroup')]].concat(groups.map(function (group) { return [group.slug, group.name]; })).forEach(function (choice) { select.append(new Option(choice[1], choice[0])); });
      select.value = meeting.group;
      if (select.value !== meeting.group) { select.append(new Option(options.groupName(meeting.group), meeting.group)); select.value = meeting.group; }
      select.addEventListener('change', function () {
        var linked = Object.assign({}, data.linkedMeetings);
        if (select.value === 'default') delete linked[meeting.id]; else linked[meeting.id] = select.value;
        select.disabled = true;
        save({ meetings: linked }).catch(function (error) { select.disabled = false; select.value = meeting.group; Xped.ux.toast(error.message, { type: 'error' }); });
      });
      var view = el('button', 'btn small', uiText('report.viewMeeting'));
      view.type = 'button';
      view.addEventListener('click', function () { options.showMeeting(meeting.id); showTab('questions', true); });
      var tools = el('div', 'ac-meeting-tools');
      tools.append(view);
      if (data.statisticsReset) {
        var erase = el('button', 'btn small', uiText('report.eraseMeeting'));
        erase.type = 'button';
        erase.setAttribute('aria-haspopup', 'dialog');
        erase.addEventListener('click', function () { askErase(meeting); });
        tools.append(erase);
      }
      return [meetingName(meeting), select, String(meeting.participants), String(meeting.answered), tools];
    })), el('p', 'el-chart-note', uiText('report.meetingsNote')));
  }

  // Removing answers cannot be undone, so it always asks first and says how many people it is about.
  var eraseDialog = document.getElementById('ac-erase-meeting');
  var eraseTarget = null;
  function askErase(meeting) {
    eraseTarget = meeting;
    document.getElementById('ac-erase-meeting-text').textContent = meetingName(meeting) + ' · ' + uiText('report.countPeople', { count: meeting.participants }) + '. ' + uiText('report.eraseMeetingText');
    document.getElementById('ac-erase-meeting-error').hidden = true;
    eraseDialog.showModal();
  }
  eraseDialog.querySelectorAll('[data-close-erase]').forEach(function (button) { button.addEventListener('click', function () { eraseDialog.close(); }); });
  eraseDialog.querySelector('form').addEventListener('submit', async function (event) {
    event.preventDefault();
    var button = eraseDialog.querySelector('[type=submit]');
    button.disabled = true;
    try {
      var response = await options.client.authFetch('/api/elearning/expeditions/' + encodeURIComponent(options.id) + '/meetings/erase', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ meeting: eraseTarget.id, participants: eraseTarget.participants }),
      });
      var body = await response.json().catch(function () { return null; });
      if (!response.ok) throw new Error(body && body.error ? uiText(body.error) : uiText('report.groupsFailed'));
      eraseDialog.close();
      Xped.ux.toast(uiText('report.meetingErased'), { type: 'success' });
      await options.reload();
    } catch (error) {
      var message = document.getElementById('ac-erase-meeting-error');
      message.textContent = error.message;
      message.hidden = false;
    } finally { button.disabled = false; }
  });

  /* ---- Managing groups ---- */
  function renderGroups() {
    var summary = {};
    (data.cohortSummary || []).forEach(function (row) { summary[row.slug] = row; });
    var all = data.groups || [];
    var replace = function (slug, change) {
      return all.map(function (group) { return group.slug === slug ? Object.assign({}, group, change) : group; });
    };
    var run = function (change, button) {
      dialogError.hidden = true;
      if (button) button.disabled = true;
      save({ groups: change }).catch(function (error) {
        if (button) button.disabled = false;
        dialogError.textContent = error.message;
        dialogError.hidden = false;
      });
    };
    dialogList.replaceChildren();
    all.forEach(function (group) {
      var row = el('li', 'ac-group-row' + (group.archived || group.mergedInto ? ' is-archived' : ''));
      var numbers = summary[group.slug] || {};
      var name = own(el('input'));
      name.type = 'text';
      name.value = group.name;
      name.maxLength = 48;
      name.setAttribute('aria-label', uiText('report.groupNameOf', { name: group.name }));
      name.addEventListener('change', function () { if (name.value.trim() && name.value.trim() !== group.name) run(replace(group.slug, { name: name.value.trim() })); });
      var facts = group.mergedInto ? uiText('report.mergedWith', { name: options.groupName(group.mergedInto) })
        : uiText('report.countMeetings', { count: numbers.meetings || 0 }) + ' · ' + uiText('report.countPeople', { count: numbers.sessions || 0 })
          + (numbers.lastAt ? ' · ' + uiText('report.lastActivity', { date: i18n.date(new Date(numbers.lastAt * 1000), { day: 'numeric', month: 'short', year: 'numeric' }) }) : '');
      var tools = el('div', 'ac-group-tools');
      var button = function (label, onClick) {
        var node = el('button', 'btn small', label);
        node.type = 'button';
        node.addEventListener('click', function () { onClick(node); });
        tools.append(node);
      };
      if (group.mergedInto) button(uiText('report.splitGroup'), function (node) { run(replace(group.slug, { mergedInto: '' }), node); });
      else {
        button(group.archived ? uiText('report.restoreGroup') : uiText('report.archiveGroup'), function (node) { run(replace(group.slug, { archived: !group.archived }), node); });
        var others = activeGroups().filter(function (other) { return other.slug !== group.slug; });
        if (others.length) {
          var merge = el('select');
          merge.setAttribute('aria-label', uiText('report.mergeGroup') + ' · ' + group.name);
          merge.append(new Option(uiText('report.mergeGroup'), ''));
          others.forEach(function (other) { merge.append(new Option(other.name, other.slug)); });
          merge.addEventListener('change', function () { if (merge.value) run(replace(group.slug, { mergedInto: merge.value })); });
          tools.append(merge);
        }
        if (!numbers.sessions) button(uiText('report.deleteGroup'), function (node) { run(all.filter(function (other) { return other !== group; }), node); });
      }
      row.append(name, el('small', '', facts), tools);
      dialogList.append(row);
    });
    if (!all.length) dialogList.append(el('li', 'ac-group-empty', uiText('report.noGroups')));
  }
  document.getElementById('ac-groups-open').addEventListener('click', function () { renderGroups(); dialogError.hidden = true; dialog.showModal(); });
  dialog.querySelector('[data-close-groups]').addEventListener('click', function () { dialog.close(); });
  dialog.querySelector('form').addEventListener('submit', function (event) {
    event.preventDefault();
    var name = newName.value.trim();
    if (!name) return;
    dialogError.hidden = true;
    save({ groups: (data.groups || []).concat([{ name: name }]) }).then(function () { newName.value = ''; newName.focus(); }, function (error) {
      dialogError.textContent = error.message;
      dialogError.hidden = false;
    });
  });

  /* ---- Comparing: the same questions side by side, always with the numbers ---- */
  function profileQuestions() {
    var found = [];
    (data.expedition.modules || []).forEach(function (mod) { (mod.steps || []).forEach(function (step) { (step.blocks || []).forEach(function (block) {
      if (block.type === 'profile_form') (block.data.questions || []).forEach(function (question) { found.push({ block: block, question: question }); });
    }); }); });
    return found;
  }
  function columnsFor(by) {
    if (by === 'meeting') return (data.meetings || []).map(function (meeting) { return { key: meeting.id, name: meetingName(meeting), query: { meeting: meeting.id } }; });
    if (by === 'month') {
      var months = [], now = new Date();
      for (var back = 0; back < 12; back++) {
        var start = new Date(now.getFullYear(), now.getMonth() - back, 1);
        var end = new Date(now.getFullYear(), now.getMonth() - back + 1, 0);
        var iso = function (day) { return day.getFullYear() + '-' + String(day.getMonth() + 1).padStart(2, '0') + '-' + String(day.getDate()).padStart(2, '0'); };
        months.push({ key: iso(start), name: i18n.date(start, { month: 'long', year: 'numeric' }), query: { from: iso(start), to: iso(end), days: '' } });
      }
      return months;
    }
    if (by.startsWith('q:')) {
      var picked = profileQuestions()[Number(by.slice(2))];
      return !picked ? [] : (picked.block.data.options || []).filter(function (option) { return option.question === picked.question.id && !option.retired; }).map(function (option) {
        return { key: option.id, name: loc(option.label), query: { answer: picked.block.id + ':' + picked.question.id + ':' + option.id } };
      });
    }
    return (data.cohortSummary || []).map(function (group) { return { key: group.slug, name: group.name || options.groupName(group.slug), query: { cohort: group.slug } }; });
  }

  function choiceRows(block, columns) {
    var labelOf = function (key) {
      var option = (block.data.options || []).find(function (item) { return item.id === key; });
      return option ? loc(option.label) : block.type === 'myth_fact' ? Model.ui(i18n.language, key) : key;
    };
    var keys = block.type === 'myth_fact' ? ['fact', 'myth'] : (block.data.options || []).map(function (option) { return option.id; });
    return keys.map(function (key) {
      return [labelOf(key)].concat(columns.map(function (column) {
        var total = column.stats[block.id];
        return total && total.count ? { share: 100 * ((total.counts || {})[key] || 0) / total.count, count: (total.counts || {})[key] || 0 } : null;
      }));
    });
  }
  function questionRows(block, columns, question) {
    var each = function (read) { return columns.map(function (column) { return column.stats[block.id] && column.stats[block.id].count ? read(column.stats[block.id]) : null; }); };
    if (['mcq', 'image_choice', 'myth_fact'].includes(block.type)) return choiceRows(block, columns);
    if (block.type === 'scale') return [[uiText('report.average')].concat(each(function (total) { return total.average === null || total.average === undefined ? null : i18n.number(total.average, { maximumFractionDigits: 1 }); }))];
    if (block.type === 'balance_scale') {
      var words = [['load', 'avgLoad'], ['resource', 'avgResource']];
      var rows = words.map(function (side) {
        return [uiText('report.averageOf', { name: loc(block.data[side[0] + 'Label']) || Model.ui(i18n.language, side[0]) })].concat(each(function (total) { return total[side[1]] === null ? null : i18n.number(total[side[1]], { maximumFractionDigits: 1 }); }));
      });
      (block.data.factors || []).forEach(function (factor) {
        var cells = each(function (total) { var people = ((total.factors || {})[factor.id] || {}).people || 0; return { share: 100 * people / total.count, count: people }; });
        if (cells.some(function (cell) { return cell && cell.count; })) rows.push([loc(factor.label)].concat(cells));
      });
      return rows;
    }
    if (block.type === 'wordcloud') return [[uiText('report.topWords')].concat(each(function (total) { return (total.words || []).slice(0, 5).map(function (word) { return word.word + ' (' + word.count + ')'; }).join(', ') || null; }))];
    if (block.type === 'profile_form') {
      return (block.data.options || []).filter(function (option) { return option.question === question.id && !option.retired; }).map(function (option) {
        return [loc(option.label)].concat(each(function (total) { var people = ((total.questions || {})[question.id] || {})[option.id] || 0; return { share: 100 * people / total.count, count: people }; }));
      });
    }
    if (block.type === 'mini_plan') {
      return (block.data.suggestions || []).map(function (item) {
        return [loc(item.label)].concat(each(function (total) { var people = (total.counts || {})[item.id] || 0; return { share: 100 * people / total.count, count: people }; }));
      });
    }
    return [];
  }

  function drawComparison(host, columns) {
    host.replaceChildren();
    var any = false;
    (data.expedition.modules || []).forEach(function (mod) { (mod.steps || []).forEach(function (step) { (step.blocks || []).forEach(function (block) {
      if (!columns.some(function (column) { return column.stats[block.id] && column.stats[block.id].count; })) return;
      (block.type === 'profile_form' ? block.data.questions : [null]).forEach(function (question) {
        var rows = questionRows(block, columns, question);
        if (!rows.length) return;
        any = true;
        var card = el('section', 'el-exp-card ac-compare-card');
        card.append(own(el('h3', '', question ? loc(question.label) : loc(block.data.question || block.data.statement || block.data.prompt || block.data.title) || loc(step.title))));
        var chart = el('dl', 'ac-compare-chart');
        var unused = rows.filter(function (row) { return rows.length > 2 && row.slice(1).every(function (cell) { return cell && cell.count === 0; }); });
        rows.forEach(function (row) {
          if (unused.includes(row)) return;
          chart.append(own(el('dt', '', row[0])));
          columns.forEach(function (column, index) {
            var cell = row[index + 1];
            var line = el('dd', 'ac-compare-line');
            line.dataset.series = column.series;
            line.title = column.name;
            line.append(own(el('span', 'ac-sr', column.name + ': ')));
            if (cell && cell.share !== undefined) {
              var bar = el('progress');
              bar.max = 100;
              bar.value = cell.share;
              bar.setAttribute('aria-hidden', 'true');
              line.append(bar, el('strong', '', percent(cell.share)), el('small', '', String(cell.count)));
            } else {
              line.classList.add('is-text');
              line.append(el('i', 'ac-series-dot'), own(el('strong', '', cell === null ? '—' : cell)));
            }
            chart.append(line);
          });
        });
        if (unused.length) chart.append(own(el('dd', 'ac-compare-unused', uiText('report.notChosen', { names: unused.map(function (row) { return row[0]; }).join(', ') }))));
        card.append(chart);
        host.append(card);
      });
    }); }); });
    if (!any) host.append(el('p', 'el-chart-note', uiText('report.compareEmpty')));
  }

  function renderCompare() {
    if (!data) return;
    var all = columnsFor(compare.by);
    if (!compare.chosen) {
      var people = {};
      (data.cohortSummary || []).forEach(function (group) { people[group.slug] = group.sessions; });
      compare.chosen = all.slice().sort(function (a, b) { return (people[b.key] || 0) - (people[a.key] || 0); }).slice(0, compare.by.startsWith('q:') ? MAX_COLUMNS : 2).map(function (column) { return column.key; });
    }
    var by = el('select');
    by.id = 'ac-compare-by';
    [['group', uiText('report.compareGroups')], ['meeting', uiText('report.compareMeetings')], ['month', uiText('report.compareMonths')]].concat(profileQuestions().map(function (entry, index) {
      return ['q:' + index, uiText('report.compareAnswer', { question: loc(entry.question.label) })];
    })).forEach(function (choice) { by.append(new Option(choice[1], choice[0])); });
    by.value = compare.by;
    by.addEventListener('change', function () { compare = { by: by.value, chosen: null, ask: compare.ask, colours: {} }; renderCompare(); document.getElementById('ac-compare-by').focus(); });
    var label = el('label', '', uiText('report.compareBy'));
    label.htmlFor = by.id;
    var picks = el('fieldset', 'ac-compare-picks');
    picks.append(el('legend', '', uiText('report.comparePick', { max: MAX_COLUMNS })));
    all.forEach(function (column) {
      var pick = el('label');
      var box = el('input');
      box.type = 'checkbox';
      box.checked = compare.chosen.includes(column.key);
      box.disabled = !box.checked && compare.chosen.length >= MAX_COLUMNS;
      box.addEventListener('change', function () {
        compare.chosen = box.checked ? compare.chosen.concat(column.key) : compare.chosen.filter(function (key) { return key !== column.key; });
        renderCompare();
        Array.from(compareEl.querySelectorAll('.ac-compare-picks input'))[all.indexOf(column)].focus();
      });
      pick.append(box, el('i', 'ac-series-dot'), own(el('span', '', column.name)));
      picks.append(pick);
    });
    var head = el('div', 'ac-compare-head');
    head.append(label, by);
    var result = el('div', 'ac-compare-results');
    result.setAttribute('role', 'status');
    result.append(el('p', 'el-chart-note', uiText('report.updating')));
    var setup = el('div', 'ac-compare-setup');
    setup.append(head, picks);
    compareEl.replaceChildren(setup, result);
    var chosen = all.filter(function (column) { return compare.chosen.includes(column.key); });
    Object.keys(compare.colours).forEach(function (key) { if (!compare.chosen.includes(key)) delete compare.colours[key]; });
    chosen.forEach(function (column) {
      if (compare.colours[column.key]) return;
      var taken = Object.values(compare.colours);
      compare.colours[column.key] = [1, 2, 3, 4].find(function (series) { return !taken.includes(series); });
    });
    picks.querySelectorAll('label').forEach(function (pick, index) { if (compare.colours[all[index].key]) pick.dataset.series = compare.colours[all[index].key]; });
    var mine = ++compare.ask;
    if (!chosen.length) { result.replaceChildren(el('p', 'el-chart-note', uiText('report.compareEmpty'))); return; }
    Promise.all(chosen.map(async function (column) {
      // The filters above the page also count here; the column only adds its own.
      var query = options.query();
      Object.keys(column.query).forEach(function (key) { if (column.query[key]) query.set(key, column.query[key]); else query.delete(key); });
      var response = await options.client.authFetch('/api/elearning/expeditions/' + encodeURIComponent(options.id) + '/responses?' + query, { cache: 'no-store' });
      if (!response.ok) throw new Error();
      var body = await response.json();
      return { name: column.name, series: compare.colours[column.key], total: (body.summary || {}).totalSessions || 0, stats: body.blockStats || {} };
    })).then(function (columns) {
        if (mine !== compare.ask) return;
        picks.querySelectorAll('label[data-series]').forEach(function (pick) {
          var column = columns.find(function (item) { return String(item.series) === pick.dataset.series; });
          if (column) pick.append(el('small', '', uiText('report.countPeople', { count: column.total })));
        });
        drawComparison(result, columns);
      },
      function () { if (mine === compare.ask) result.replaceChildren(el('p', 'el-chart-note', uiText('Could not load responses.'))); });
  }

  Xped.reportGroups = {
    meetingName: meetingName,
    init: function (given) { options = given; },
    questions: layoutQuestions,
    render: function (fresh) {
      data = fresh;
      renderMeetings();
      if (dialog.open) renderGroups();
      if (report.dataset.tab === 'compare') renderCompare();
    },
    reset: function () {
      data = null;
      compare = { by: 'group', chosen: null, ask: compare.ask + 1, colours: {} };
      meetingsEl.hidden = true;
      meetingsEl.replaceChildren();
      compareEl.replaceChildren();
      if (dialog.open) dialog.close();
    },
  };
})();
