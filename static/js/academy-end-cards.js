/* The editor for the cards people take home: every card as they will get it, with its own texts next to it. */
(function (root) {
  'use strict';

  var TITLES = ['points', 'balance', 'plan', 'plans', 'help', 'answers'];

  function el(tag, className, value) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (value !== undefined) node.textContent = value;
    return node;
  }

  /* options: exp, lang, editable, uiText, textField(label, value, onInput, multiline), change(edit, label) */
  function render(host, options) {
    var Model = root.XpedElearningModel;
    var uiText = options.uiText;
    var lang = options.lang;
    var start = options.exp.startPage;
    var data = start.takeaway || { points: [], help: [], note: Model.loc('', '', ''), titles: {} };
    if (!data.titles) data.titles = {};
    var loc = function (value) { return Model.getLocalized(value, lang, options.exp.defaultLanguage); };
    var words = root.XpedSummaryCard.words(lang);
    var one = false;
    var timer = 0;
    var round = 0;
    var pictures = {};

    function change(edit, label) {
      options.change(function () { start.takeaway = data; edit(); }, label);
      refresh();
    }
    function field(label, entry, key, multiline, placeholder) {
      var box = options.textField(label, (entry[key] && entry[key][lang]) || '', function (value) {
        change(function () { entry[key] = Model.setLocalized(entry[key], lang, value); });
      }, multiline);
      var input = box.querySelector('input, textarea');
      input.disabled = !options.editable;
      if (placeholder) input.placeholder = placeholder;
      return box;
    }
    function titleField(key, label) {
      var box = field(label, data.titles, key, false, words[key]);
      box.querySelector('input').addEventListener('focus', function () {
        // The step card shows its title for one step or for several.
        if (key !== 'plan' && key !== 'plans') return;
        one = key === 'plan';
        refresh();
      });
      return box;
    }
    function listTools(list, entry, index) {
      var tools = options.listRow(index, list.length, function (delta) {
        change(function () { list.splice(index, 1); list.splice(index + delta, 0, entry); }, uiText('builder.moveOption'));
      }, function () { change(function () { list.splice(index, 1); }, uiText('builder.removeOption')); }, uiText('builder.optionNumber', { n: index + 1 }));
      tools.classList.add('ec-tools');
      return tools;
    }
    function addButton(label, disabled, make) {
      var button = el('button', 'el-btn el-btn-sm', label);
      button.type = 'button';
      button.disabled = disabled || !options.editable;
      button.addEventListener('click', function () { change(make, label); });
      return button;
    }

    function section(kind, name, when, fields) {
      var box = el('section', 'ec-card');
      var figure = el('div', 'ec-preview');
      var picture = el('img');
      picture.alt = name;
      picture.width = 1080;
      picture.height = 1350;
      figure.append(picture);
      pictures[kind] = picture;
      var copy = el('div', 'ec-fields');
      copy.append(el('h3', '', name), el('p', 'xped-caption', when));
      fields.forEach(function (node) { copy.append(node); });
      box.append(figure, copy);
      return box;
    }

    var page = el('div', 'ec-page');
    page.append(el('h2', 'xped-step-title', uiText('endCards.title')), el('p', 'ec-intro', uiText('endCards.intro')));

    var points = data.points.map(function (point, index) {
      var row = el('div', 'ec-row');
      row.append(field(uiText('endCards.point', { n: index + 1 }), point, 'label', true));
      if (options.editable) row.append(listTools(data.points, point, index));
      return row;
    });
    page.append(section('points', uiText('endCards.pointsCard'), uiText('endCards.pointsWhen'), [titleField('points', uiText('endCards.cardTitle'))].concat(points, [
      addButton(uiText('endCards.addPoint'), data.points.length >= 3, function () { data.points.push({ id: Model.uid('opt'), label: Model.loc('', '', '') }); }),
    ])));
    page.append(section('balance', uiText('endCards.balanceCard'), uiText('endCards.balanceWhen'), [titleField('balance', uiText('endCards.cardTitle'))]));
    page.append(section('plan', uiText('endCards.planCard'), uiText('endCards.planWhen'), [
      titleField('plan', uiText('endCards.titleOne')), titleField('plans', uiText('endCards.titleMany')),
    ]));
    var help = data.help.map(function (entry, index) {
      var row = el('div', 'ec-row ec-help');
      row.append(field(uiText('endCards.helpName'), entry, 'label'), field(uiText('endCards.helpDetail'), entry, 'detail', true),
        options.textField(uiText('endCards.helpContact'), entry.contact || '', function (value) { change(function () { entry.contact = value; }); }));
      if (options.editable) row.append(listTools(data.help, entry, index));
      return row;
    });
    page.append(section('help', uiText('endCards.helpCard'), uiText('endCards.helpWhen'), [titleField('help', uiText('endCards.cardTitle'))].concat(help, [
      addButton(uiText('endCards.addHelp'), data.help.length >= 4, function () { data.help.push({ id: Model.uid('opt'), label: Model.loc('', '', ''), detail: Model.loc('', '', ''), contact: '' }); }),
      field(uiText('endCards.note'), data, 'note', true),
    ])));
    page.append(section('answers', uiText('endCards.answersCard'), uiText('endCards.answersWhen'), [titleField('answers', uiText('endCards.cardTitle'))]));
    host.replaceChildren(page);

    // Example answers from this course, so the preview shows what a participant could get.
    function example() {
      var blocks = [];
      (options.exp.modules || []).forEach(function (mod) { (mod.steps || []).forEach(function (step) { blocks = blocks.concat(step.blocks || []); }); });
      var balance = blocks.find(function (block) { return block.type === 'balance_scale'; }) || Model.createBlock('balance_scale');
      var value = {};
      (balance.data.factors || []).filter(function (factor) { return !factor.hidden; }).forEach(function (factor, index) { if (index % 3 !== 1) value[factor.id] = 1 + index % 3; });
      var plan = blocks.find(function (block) { return block.type === 'mini_plan'; }) || Model.createBlock('mini_plan');
      var question = blocks.find(function (block) { return block.type === 'reflection' || block.type === 'wordcloud'; });
      var balanceWords = root.XpedBalance.words(lang);
      return Object.assign(root.XpedSummaryCard.takeaway(start.takeaway === data ? start : { takeaway: data }, loc), {
        title: Model.expeditionTitle(options.exp, lang), lang: lang,
        balance: { sides: root.XpedBalance.sidesOf(balance.data, value, loc), titles: { load: loc(balance.data.loadLabel) || balanceWords.load, resource: loc(balance.data.resourceLabel) || balanceWords.resource } },
        plan: { items: plan.data.suggestions.slice(0, one ? 1 : 2).map(function (item) { return loc(item.label); }).filter(Boolean) },
        answers: [{ heading: (question && loc(question.data.prompt || question.data.question)) || uiText('endCards.exampleQuestion'), items: [uiText('endCards.exampleAnswer')] }],
      });
    }
    function refresh() {
      clearTimeout(timer);
      timer = setTimeout(async function () {
        var mine = ++round;
        var content = example();
        if (!content.points.length) content.points = [uiText('endCards.pointPlaceholder')];
        if (!content.help.length && !content.note) content.help = [{ name: uiText('endCards.helpPlaceholder'), detail: '', contact: '' }];
        var cards = await root.XpedSummaryCard.makeCards(content).catch(function () { return []; });
        if (mine !== round || !page.isConnected) return;
        Object.keys(pictures).forEach(function (kind) {
          var card = cards.find(function (item) { return item.kind === kind; });
          if (!card) return;
          URL.revokeObjectURL(pictures[kind].src);
          pictures[kind].src = URL.createObjectURL(card.blob);
        });
      }, 350);
    }
    refresh();
  }

  root.XpedEndCards = { render: render, TITLES: TITLES };
})(window);
