/* Results by group and meeting: the tabs, the meetings table, managing groups and comparing. */
(function () {
  'use strict';

  var Xped = window.Xped;
  var i18n = Xped.i18n;
  var uiText = i18n.t;
  var el = Xped.dom.el;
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
  // The comparison and its columns are kept in the address (compare=…, pick=…).
  var startView = new URLSearchParams(window.location.search);
  var compare = { by: startView.get('compare') || 'group', chosen: startView.has('pick') ? startView.getAll('pick') : null, ask: 0, colours: {} };
  // Results per column while the page is open; a new report load starts afresh.
  var columnCache = new Map();
  function rememberCompare() {
    var url = new URL(window.location.href);
    url.searchParams.delete('pick');
    if (compare.by === 'group') url.searchParams.delete('compare'); else url.searchParams.set('compare', compare.by);
    (compare.chosen || []).forEach(function (key) { url.searchParams.append('pick', key); });
    window.history.replaceState(window.history.state, '', url);
  }
  function columnStats(query) {
    var key = query.toString();
    if (!columnCache.has(key)) {
      var request = options.client.authFetch('/api/elearning/expeditions/' + encodeURIComponent(options.id) + '/responses?' + query, { cache: 'no-store' })
        .then(function (response) { if (!response.ok) throw new Error(); return response.json(); });
      // A failed column is asked again next time.
      request.catch(function () { if (columnCache.get(key) === request) columnCache.delete(key); });
      columnCache.set(key, request);
    }
    return columnCache.get(key);
  }

  function own(node) { node.setAttribute('translate', 'no'); return node; }
  // Selects use the Academy's own control, like every other select on the page.
  function appSelect(select) {
    select.dataset.appSelect = '';
    if (Xped.ux && Xped.ux.enhanceNativeSelect) Xped.ux.enhanceNativeSelect(select);
    return select;
  }
  function refreshSelect(select) {
    if (Xped.ux && Xped.ux.refreshEnhancedSelect) Xped.ux.refreshEnhancedSelect(select);
  }
  function loc(value) { return Model.getLocalized(value, options.language(), data.expedition.defaultLanguage || 'nl'); }
  function percent(value) { return i18n.number(value / 100, { style: 'percent', maximumFractionDigits: 0 }); }

  /* ---- Tabs ---- */
  Array.from(report.children).forEach(function (section) { section.dataset.panel = PANELS[section.id] || 'overview'; });
  function showTab(name, focus) {
    var tab = TABS.includes(name) ? name : 'overview';
    // The tab row stays where it is on screen, so the next click lands on the intended tab.
    var before = tabsEl.getBoundingClientRect().top;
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
    if (options) options.showPart(tab);
    if (tab === 'compare') renderCompare();
    var moved = tabsEl.getBoundingClientRect().top - before;
    if (Math.abs(moved) > 1) window.scrollBy({ top: moved, behavior: 'instant' });
  }
  tabsEl.addEventListener('click', function (event) {
    var button = event.target.closest('[role=tab]');
    if (button) showTab(button.dataset.tab, false);
  });
  tabsEl.addEventListener('keydown', function (event) {
    var step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    showTab(TABS[(TABS.indexOf(report.dataset.tab) + step + TABS.length) % TABS.length], true);
  });
  showTab(new URLSearchParams(window.location.search).get('tab'));

  /* ---- Names ---- */
  // Format each date once per response. Formatting every other meeting for
  // every row made the first paint quadratic on courses run frequently.
  const meetingNames = new Map();
  function indexMeetings(meetings) {
    meetingNames.clear();
    const labels = i18n.meetingLabels(meetings);
    const byDate = new Map();
    for (const meeting of meetings) {
      const base = meetingBase(meeting);
      if (!byDate.has(base)) byDate.set(base, []);
      byDate.get(base).push(meeting);
    }
    for (const [base, sameMinute] of byDate) {
      for (const meeting of sameMinute) {
        const name = meeting.group && meeting.group !== 'default' ? options.groupName(meeting.group) : '';
        const parts = name ? [name] : [];
        if (labels.has(meeting.id)) parts.push(labels.get(meeting.id));
        if (!parts.length) parts.push(uiText('report.countPeople', { count: Number(meeting.participants) || 0 }));
        const label = sameMinute.length > 1 ? uiText('report.meetingWith', { name: base, detail: parts.join(' · ') }) : base;
        meetingNames.set(meeting.id, label);
      }
    }
  }
  function meetingName(given) {
    const meeting = typeof given === 'string' ? { id: given } : given;
    return meetingNames.get(meeting.id) || meetingBase(meeting);
  }
  function meetingBase(meeting) {
    var day = /^live-(\d{4})(\d{2})(\d{2})-/.exec(meeting.id);
    var at = meeting.at ? new Date(meeting.at * 1000) : day && new Date(day[1] + '-' + day[2] + '-' + day[3] + 'T12:00:00');
    if (!at) return String(meeting.id);
    var format = { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Amsterdam' };
    if (meeting.at) Object.assign(format, { hour: '2-digit', minute: '2-digit' });
    return uiText('report.meetingOn', { date: i18n.date(at, format) });
  }
  function activeGroups() { return (data.groups || []).filter(function (group) { return !group.archived && !group.mergedInto; }); }

  async function save(change) {
    var response = await options.client.authFetch('/api/elearning/expeditions/' + encodeURIComponent(options.id) + '/groups', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(change),
    });
    var body = await Xped.auth.readJson(response);
    if (!response.ok || !body) throw new Error(Xped.auth.serverError(body, uiText('report.groupsFailed'), uiText));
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
        if (node.matches('h2, button, .el-chart-note')) { side.append(node); return; }
        if (node.matches('details')) { main.append(node); return; }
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
        var linked = {}, previous = {};
        linked[meeting.id] = select.value;
        previous[meeting.id] = (data.linkedMeetings || {})[meeting.id] || '';
        select.disabled = true;
        save({ meetings: linked, previousMeetings: previous, resultsVersion: data.resultsVersion }).catch(function (error) {
          select.disabled = false;
          select.value = meeting.group;
          refreshSelect(select);
          Xped.ux.toast(error.message, { type: 'error' });
        });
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
        erase.addEventListener('click', function () { askErase(meeting, erase); });
        tools.append(erase);
      }
      return [meetingName(meeting), select, String(meeting.participants), String(meeting.answered), tools];
    })), el('p', 'el-chart-note', uiText('report.meetingsNote')));
    meetingsEl.querySelectorAll('select').forEach(appSelect);
  }

  // Removing answers cannot be undone, so it always asks first and says how many people it is about.
  var eraseDialog = document.getElementById('ac-erase-meeting');
  var eraseAgree = document.getElementById('ac-erase-meeting-agree');
  var eraseConfirm = eraseDialog.querySelector('[type=submit]');
  var eraseTarget = null;
  // Like erasing a course, the answers only go after a deliberate tick.
  eraseAgree.addEventListener('change', function () { eraseConfirm.disabled = !eraseAgree.checked; });
  var eraseRequest = 0;
  async function askErase(meeting, button) {
    var request = ++eraseRequest;
    window.XpedAcademyControls.busy(button, true);
    try {
      var url = '/api/elearning/expeditions/' + encodeURIComponent(options.id) + '/meetings/' + encodeURIComponent(meeting.id) + '/participants';
      var response = await options.client.authFetch(url, { cache: 'no-store' });
      var body = await Xped.auth.readJson(response);
      if (!response.ok || !body || body.id !== meeting.id || !Number.isInteger(body.participants) || body.participants < 1) {
        throw new Error(Xped.auth.serverError(body, uiText('Could not load responses.'), uiText));
      }
      if (body.version !== data.resultsVersion) throw new Error(uiText('The statistics have changed. Open the report again.'));
    } catch (error) {
      if (request === eraseRequest && button.isConnected) {
        Xped.ux.toast(response ? error.message : uiText('Could not load responses.'), { type: 'error' });
      }
      return;
    } finally { window.XpedAcademyControls.busy(button, false); }
    if (request !== eraseRequest || !button.isConnected || report.dataset.tab !== 'overview' || document.querySelector('dialog[open]')) return;
    eraseTarget = Object.assign({}, meeting, body);
    var people = uiText('report.countPeople', { count: eraseTarget.participants }).replace(' ', '\u00a0');
    document.getElementById('ac-erase-meeting-text').textContent = uiText('report.eraseMeetingSummary', { name: meetingName(eraseTarget), people: people }) + ' ' + uiText('report.eraseMeetingText');
    document.getElementById('ac-erase-meeting-error').hidden = true;
    eraseAgree.checked = false;
    eraseAgree.disabled = false;
    eraseConfirm.disabled = true;
    button.focus({ preventScroll: true });
    eraseDialog.showModal();
  }
  eraseDialog.querySelectorAll('[data-close-erase]').forEach(function (button) { button.addEventListener('click', function () { eraseDialog.close(); }); });
  eraseDialog.querySelector('form').addEventListener('submit', async function (event) {
    event.preventDefault();
    var button = eraseConfirm;
    if (!eraseAgree.checked || button.disabled) return;
    button.disabled = true;
    eraseAgree.disabled = true;
    try {
      var response = await options.client.authFetch('/api/elearning/expeditions/' + encodeURIComponent(options.id) + '/meetings/erase', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ meeting: eraseTarget.id, participants: eraseTarget.participants, version: eraseTarget.version }),
      });
      var body = await Xped.auth.readJson(response);
      if (!response.ok) throw new Error(Xped.auth.serverError(body, uiText('report.groupsFailed'), uiText));
      eraseDialog.close();
      Xped.ux.toast(uiText('report.meetingErased'), { type: 'success' });
      await options.reload();
    } catch (error) {
      var message = document.getElementById('ac-erase-meeting-error');
      message.textContent = error.message;
      message.hidden = false;
    } finally { eraseAgree.disabled = false; button.disabled = !eraseAgree.checked; }
  });

  /* ---- Managing groups ---- */
  function renderGroups() {
    var summary = {};
    (data.cohortSummary || []).forEach(function (row) { summary[row.slug] = row; });
    var all = data.groups || [];
    var run = function (change, button) {
      dialogError.hidden = true;
      if (button) button.disabled = true;
      save(change).catch(function (error) {
        if (button) button.disabled = false;
        dialogError.textContent = error.message;
        dialogError.hidden = false;
      });
    };
    dialogList.replaceChildren();
    all.forEach(function (group) {
      var update = function (field, value, button) {
        var previous = group[field] ?? (field === 'archived' ? false : '');
        run({ update: { slug: group.slug, field: field, previous: previous, value: value } }, button);
      };
      var row = el('li', 'ac-group-row' + (group.archived || group.mergedInto ? ' is-archived' : ''));
      var numbers = summary[group.slug] || {};
      var name = own(el('input'));
      name.type = 'text';
      name.value = group.name;
      name.maxLength = 48;
      name.setAttribute('aria-label', uiText('report.groupNameOf', { name: group.name }));
      name.addEventListener('change', function () { if (name.value.trim() && name.value.trim() !== group.name) update('name', name.value.trim()); });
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
      if (group.mergedInto) button(uiText('report.splitGroup'), function (node) { update('mergedInto', '', node); });
      else {
        button(group.archived ? uiText('report.restoreGroup') : uiText('report.archiveGroup'), function (node) { update('archived', !group.archived, node); });
        var others = activeGroups().filter(function (other) { return other.slug !== group.slug; });
        if (others.length) {
          var merge = el('select');
          merge.setAttribute('aria-label', uiText('report.mergeGroup') + ' · ' + group.name);
          merge.append(new Option(uiText('report.mergeGroup'), ''));
          others.forEach(function (other) { merge.append(new Option(other.name, other.slug)); });
          merge.addEventListener('change', function () { if (merge.value) update('mergedInto', merge.value); });
          tools.append(merge);
          appSelect(merge);
        }
        if (!numbers.sessions) button(uiText('report.deleteGroup'), function (node) {
          node.hidden = true;
          var confirm = el('button', 'btn small danger', uiText('Confirm removal'));
          var cancel = el('button', 'btn small', uiText('Cancel'));
          confirm.type = cancel.type = 'button';
          confirm.addEventListener('click', function () { run({ remove: group.slug, previous: group }, confirm); });
          cancel.addEventListener('click', function () { confirm.remove(); cancel.remove(); node.hidden = false; node.focus(); });
          tools.append(confirm, cancel);
          cancel.focus();
        });
      }
      row.append(name, el('small', '', facts), tools);
      dialogList.append(row);
    });
    if (!all.length) {
      var empty = el('li', 'ac-empty');
      empty.append(el('p', 'ac-empty-title', uiText('report.noGroupsTitle')), el('p', 'ac-empty-text', uiText('report.noGroupsText')));
      dialogList.append(empty);
    }
  }
  document.getElementById('ac-groups-open').addEventListener('click', function () { renderGroups(); dialogError.hidden = true; dialog.showModal(); });
  dialog.querySelector('[data-close-groups]').addEventListener('click', function () { dialog.close(); });
  dialog.querySelector('form').addEventListener('submit', function (event) {
    event.preventDefault();
    var name = newName.value.trim();
    if (!name) return;
    dialogError.hidden = true;
    save({ add: name }).then(function () { newName.value = ''; newName.focus(); }, function (error) {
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
    var choices = block.type === 'myth_fact'
      ? i18n.statementChoices(block.data, i18n.language, data.expedition.defaultLanguage)
      : block.data.options || [];
    return choices.map(function (option) {
      var key = option.id;
      return [loc(option.label)].concat(columns.map(function (column) {
        var total = column.stats[block.id];
        return total && total.count ? { share: 100 * ((total.counts || {})[key] || 0) / total.count, count: (total.counts || {})[key] || 0 } : null;
      }));
    });
  }
  function questionRows(block, columns, question) {
    var each = function (read) { return columns.map(function (column) { return column.stats[block.id] && column.stats[block.id].count ? read(column.stats[block.id]) : null; }); };
    if (['mcq', 'image_choice', 'myth_fact'].includes(block.type)) return choiceRows(block, columns);
    if (block.type === 'scale') return [[uiText('report.average') + ' (' + Model.scaleRange(block.data) + ')'].concat(each(function (total) { return total.average === null || total.average === undefined ? null : i18n.number(total.average, { maximumFractionDigits: 1 }); }))];
    if (block.type === 'balance_scale') {
      var words = [['load', 'avgLoad'], ['resource', 'avgResource']];
      var rows = words.map(function (side) {
        return [loc(block.data[side[0] + 'Label']) || Model.ui(options.language(), side[0])].concat(each(function (total) {
          return Number.isFinite(total[side[1]]) ? Xped.reportDetails.pointsPerRespondent(total[side[1]]) : null;
        }));
      });
      // Per factor the average score from 1 to 5 of the people who gave it one, and how many they are.
      (block.data.factors || []).forEach(function (factor) {
        var cells = each(function (total) {
          var entry = (total.factors || {})[factor.id] || {};
          var score = entry.people ? entry.total / entry.people : 0;
          var shown = score ? i18n.number(score, { maximumFractionDigits: 1 }) : '';
          return { share: 20 * (score || 0), count: entry.people || 0, respondents: total.count, text: shown ? uiText('{value} / 5', { value: shown }) : '—',
            spoken: shown ? uiText('report.averageScoreOfFive', { score: shown }) : '' };
        });
        if (cells.some(function (cell) { return cell && cell.count; })) rows.push([loc(factor.label)].concat(cells));
      });
      return rows;
    }
    if (block.type === 'wordcloud') {
      return [[uiText('report.topWords')].concat(each(function (total) {
        return (total.words || []).slice(0, 5).map(function (word) { return uiText('report.wordMentions', word); }).join(', ') || null;
      }))];
    }
    if (block.type === 'profile_form') {
      return (block.data.options || []).filter(function (option) { return option.question === question.id && !option.retired; }).map(function (option) {
        return [loc(option.label)].concat(each(function (total) { var people = ((total.questions || {})[question.id] || {})[option.id] || 0; return { share: 100 * people / total.count, count: people }; }));
      });
    }
    if (block.type === 'mini_plan') {
      return (block.data.suggestions || []).map(function (item) {
        return [loc(item.label)].concat(each(function (total) {
          var people = (total.counts || {})[item.id] || 0;
          return { share: 100 * people / total.count, count: people, respondents: total.count };
        }));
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
              var amount = el('strong', '', cell.text === undefined ? percent(cell.share) : cell.text);
              line.append(bar);
              if (!cell.respondents || cell.text) line.append(amount);
              // A screen reader hears the whole score, "Gemiddelde score 3,5 van 5", instead of "3,5 / 5".
              if (cell.spoken) {
                amount.setAttribute('aria-hidden', 'true');
                line.append(own(el('span', 'ac-sr', cell.spoken)));
              }
              if (cell.respondents) {
                line.classList.add('has-respondents');
                line.append(el('small', '', Xped.reportDetails.chosenShare(cell.count, cell.respondents)));
              } else line.append(el('small', '', String(cell.count)));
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
    if (!/^(group|meeting|month|q:\d+)$/.test(compare.by) || (compare.by.startsWith('q:') && !profileQuestions()[Number(compare.by.slice(2))])) compare.by = 'group';
    var all = columnsFor(compare.by);
    if (compare.chosen) compare.chosen = compare.chosen.filter(function (key) { return all.some(function (column) { return column.key === key; }); }).slice(0, MAX_COLUMNS);
    if (!compare.chosen || !compare.chosen.length) {
      var people = {};
      (data.cohortSummary || []).forEach(function (group) { people[group.slug] = group.sessions; });
      compare.chosen = all.slice().sort(function (a, b) { return (people[b.key] || 0) - (people[a.key] || 0); }).slice(0, compare.by.startsWith('q:') ? MAX_COLUMNS : 2).map(function (column) { return column.key; });
    }
    rememberCompare();
    var by = el('select');
    by.id = 'ac-compare-by';
    by.dataset.appSelect = '';
    [['group', uiText('report.compareGroups')], ['meeting', uiText('report.compareMeetings')], ['month', uiText('report.compareMonths')]].concat(profileQuestions().map(function (entry, index) {
      return ['q:' + index, uiText('report.compareAnswer', { question: loc(entry.question.label) })];
    })).forEach(function (choice) { by.append(new Option(choice[1], choice[0])); });
    by.value = compare.by;
    by.addEventListener('change', function () {
      compare = { by: by.value, chosen: null, ask: compare.ask, colours: {} };
      renderCompare();
      var again = document.getElementById('ac-compare-by');
      (again._appSelectInstance ? again._appSelectInstance.button : again).focus();
    });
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
        rememberCompare();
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
    Xped.ux.enhanceNativeSelect(by);
    // Comparing needs at least two columns; with fewer, the page says what to do.
    if (all.length < 2) {
      picks.hidden = true;
      result.replaceChildren(compareNeedsMore(compare.by));
      return;
    }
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
      var body = await columnStats(query);
      return { name: column.name, series: compare.colours[column.key], total: (body.summary || {}).totalSessions || 0, stats: body.blockStats || {} };
    })).then(function (columns) {
        if (mine !== compare.ask) return;
        picks.querySelectorAll('label[data-series]').forEach(function (pick) {
          var column = columns.find(function (item) { return String(item.series) === pick.dataset.series; });
          if (column) pick.append(el('small', '', uiText('report.countPeople', { count: column.total })));
        });
        drawComparison(result, columns);
      },
      function () {
        if (mine !== compare.ask) return;
        var again = el('button', 'btn small', uiText('Try again'));
        again.type = 'button';
        again.addEventListener('click', renderCompare);
        var box = el('div', 'ac-notice');
        box.dataset.tone = 'error';
        box.setAttribute('role', 'alert');
        var row = el('div', 'ac-notice-actions');
        row.append(again);
        box.append(el('p', 'ac-notice-text', uiText('Could not load responses.')), row);
        result.replaceChildren(box);
      });
  }
  function compareNeedsMore(by) {
    var box = el('div', 'ac-empty');
    var groups = by === 'group';
    box.append(el('p', 'ac-empty-title', groups ? uiText('report.compareNeedsGroups') : uiText('report.compareNeedsMore')),
      el('p', 'ac-empty-text', groups ? uiText('report.compareNeedsGroupsText') : uiText('report.compareNeedsMoreText')));
    if (groups) {
      var row = el('div', 'ac-empty-actions');
      var manage = el('button', 'btn small primary', uiText('report.manageGroups'));
      manage.type = 'button';
      manage.setAttribute('aria-haspopup', 'dialog');
      manage.addEventListener('click', function () { document.getElementById('ac-groups-open').click(); });
      row.append(manage);
      box.append(row);
    }
    return box;
  }

  Xped.reportGroups = {
    meetingName: meetingName,
    init: function (given) { options = given; },
    questions: layoutQuestions,
    render: function (fresh) {
      data = fresh;
      indexMeetings(data.meetings || []);
      columnCache.clear();
      renderMeetings();
      if (dialog.open) renderGroups();
      if (report.dataset.tab === 'compare') renderCompare();
    },
    reset: function () {
      data = null;
      meetingNames.clear();
      compare = { by: 'group', chosen: null, ask: compare.ask + 1, colours: {} };
      columnCache.clear();
      meetingsEl.hidden = true;
      meetingsEl.replaceChildren();
      compareEl.replaceChildren();
      if (dialog.open) dialog.close();
    },
  };
})();
