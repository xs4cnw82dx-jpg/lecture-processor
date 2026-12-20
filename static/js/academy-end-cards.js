/* The editor for the cards people take home: every card as they will get it, with its own texts next to it. */
(function (root) {
  'use strict';

  var TITLES = ['course', 'points', 'balance', 'plan', 'plans', 'help', 'answers'];
  var POINTS = 3;
  // One set of example pictures per open course. No participant data or persistent storage.
  var previews = new WeakMap();

  var el = root.Xped.dom.el;
  /* The preview shows a card in the language of its texts, also when the editor speaks another language. Lines that
     stand in for texts not written yet follow that language; the editor page carries them in both languages
     (templates/academy/builder.html). */
  function samples(lang, uiText) {
    var all = {};
    try { all = JSON.parse(document.body.dataset.endCardSamples || '{}'); } catch (_error) { /* The editor's own words follow. */ }
    var own = all[lang] || {};
    var pick = function (key) { return own[key] || uiText(key); };
    return { point: pick('endCards.pointPlaceholder'), help: pick('endCards.helpPlaceholder'), question: pick('endCards.exampleQuestion'), answer: pick('endCards.exampleAnswer') };
  }

  // Example answers from this course, so the preview shows what a participant could get.
  function example(exp, lang, data, one, sample) {
    var Model = root.XpedElearningModel;
    var loc = function (value) { return Model.getLocalized(value, lang, exp.defaultLanguage); };
    var start = exp.startPage;
    var blocks = [];
    (exp.modules || []).filter(mod => mod.visibleToLearners !== false).forEach(function (mod) { (mod.steps || []).forEach(function (step) { blocks = blocks.concat(step.blocks || []); }); });
    var balance = blocks.find(function (block) { return block.type === 'balance_scale'; }) || Model.createBlock('balance_scale');
    // Scores from 1 to 5 for two of every three items, so the card shows balls of every size and the tips of this course.
    var value = { _v: 2 };
    (balance.data.factors || []).filter(function (factor) { return !factor.hidden; }).forEach(function (factor, index) { if (index % 3 !== 1) value[factor.id] = [5, 2, 4, 3, 1][index % 5]; });
    var plan = blocks.find(function (block) { return block.type === 'mini_plan'; }) || Model.createBlock('mini_plan');
    var actions = plan.data.suggestions.slice(0, one ? 1 : 2);
    var examples = actions.map(item => loc(item.label)).filter(Boolean);
    if (plan.data.planVersion === 2) {
      const ids = actions.map(action => action.id);
      const details = ids.flatMap(actionId => (plan.data.followUps || []).map(question => ({
        actionId, questionId: question.id, text: sample.answer,
      })));
      examples = root.XpedMiniPlan.items(plan.data, { ids, details }, loc, lang, exp.defaultLanguage);
    }
    var question = blocks.find(function (block) { return block.type === 'reflection' || block.type === 'wordcloud'; });
    var balanceWords = root.XpedBalance.words(lang);
    const prompt = question && (question.data.prompt || question.data.question);
    const content = Object.assign(root.XpedSummaryCard.takeaway(start.takeaway === data ? start : { takeaway: data }, loc, lang, exp.defaultLanguage), {
      title: Model.courseName(exp, lang), lang: lang,
      balance: { sides: root.XpedBalance.sidesOf(balance.data, value, loc), colors: balance.data.colors, otherColor: balance.data.otherColor, style: root.XpedBalance.styleOf(balance.data),
        tips: root.XpedBalance.tips(balance, value, loc, lang), titles: { load: loc(balance.data.loadLabel) || balanceWords.load, resource: loc(balance.data.resourceLabel) || balanceWords.resource } },
      plan: { items: examples },
      answers: [{ heading: loc(prompt) || sample.question, headingRuns: root.XpedInline.runs(prompt, lang, exp.defaultLanguage), items: [sample.answer] }],
    });
    if (!content.points.length) content.points = [sample.point];
    return content;
  }

  // Show the very same take-home picture as the editor, with sample answers only.
  async function translate(host, exp, lang, key, uiText) {
    const start = exp.startPage;
    const Model = root.XpedElearningModel;
    const loc = value => Model.getLocalized(value, lang, exp.defaultLanguage);
    const sample = samples(lang, uiText);
    const stage = el('div', 'ec-tr-preview');
    host.replaceChildren(stage);
    if (key.startsWith('startPage.feedback.')) {
      stage.append(root.XpedParticipantFeedback.form({ startPage: start, lang, loc }));
      if (key.endsWith('.thanks')) stage.append(root.XpedInline.paint(el('p', 'xped-caption', loc(start.feedback.thanks)), start.feedback.thanks, lang, exp.defaultLanguage));
      return;
    }
    if (key.startsWith('startPage.summary')) {
      const summary = el('article', 'xped-card');
      const line = (tag, cls, value, fallback) => root.XpedInline.paint(el(tag, cls, loc(value) || fallback), value, lang, exp.defaultLanguage);
      summary.append(line('h1', 'xped-step-title', start.summaryTitle, Model.ui(lang, 'summaryTitle')),
        line('p', 'xped-caption', start.summaryIntro, Model.ui(lang, 'summarySubtitle')),
        line('h2', '', start.summaryPlanHeading, Model.ui(lang, 'myMiniPlan')),
        el('p', '', sample.answer), line('p', '', start.summaryClosing));
      stage.append(summary);
      return;
    }
    const data = start.takeaway || {};
    const [, , item, field] = key.split('.');
    const title = item === 'titles' ? field : '';
    let kind = (data.points || []).some(point => point.id === item) ? 'points' : 'help';
    if (item === 'titles') kind = title === 'plans' ? 'plan' : title === 'course' ? 'points' : title;
    const content = example(exp, lang, data, title === 'plan', sample);
    if (!content.help.length && !content.note) content.help = [{ name: sample.help, detail: '', contact: '' }];
    if (title === 'plans') {
      if (!content.plan.items.length) content.plan.items.push(sample.point);
      if (content.plan.items.length < 2) content.plan.items.push(sample.answer);
    }
    if (title === 'plan' && !content.plan.items.length) content.plan.items.push(sample.answer);
    const words = root.XpedSummaryCard.words(lang);
    const heading = title === 'course' ? content.titles.course || content.title
      : content.titles[title || kind] || words[title || kind];
    stage.append(el('h2', 'xped-step-title', heading));
    const previous = previews.get(exp) || { art: new Map(), previous: [] };
    previews.set(exp, previous);
    const cards = await root.XpedSummaryCard.makeCards(content, previous).catch(() => []);
    if (!stage.isConnected) return;
    previous.previous = cards;
    const card = cards.find(entry => entry.kind === kind);
    if (!card) {
      stage.append(el('p', 'xped-caption', uiText('endCards.previewFailed')));
      return;
    }
    const image = el('img');
    image.alt = heading;
    image.width = 1080;
    image.height = 1350;
    const url = URL.createObjectURL(card.blob);
    image.onload = image.onerror = () => URL.revokeObjectURL(url);
    image.src = url;
    stage.append(image);
  }

  /* options: exp, lang, editable, uiText, textField(label, value, onInput, multiline, key, limit, localized), change(edit, label) */
  function render(host, options) {
    var Model = root.XpedElearningModel;
    var uiText = options.uiText;
    var lang = options.lang;
    var start = options.exp.startPage;
    // The page works on a copy with empty lines to fill in. The course changes only when the author edits.
    var data = start.takeaway ? JSON.parse(JSON.stringify(start.takeaway)) : { points: [], help: [], note: Model.loc('', '', ''), titles: {} };
    if (!data.titles) data.titles = {};
    var loc = function (value) { return Model.getLocalized(value, lang, options.exp.defaultLanguage); };
    var words = root.XpedSummaryCard.words(lang);
    var sample = samples(lang, uiText);
    var one = false;
    var timer = 0;
    var round = 0;
    var pictures = {};
    var preview = previews.get(options.exp);
    if (!preview) {
      preview = { art: new Map(), previous: [] };
      previews.set(options.exp, preview);
    }

    function change(edit, label) {
      options.change(function () { start.takeaway = data; edit(); }, label);
      refresh();
    }
    function field(label, entry, key, multiline, placeholder) {
      var box = options.textField(label, (entry[key] && entry[key][lang]) || '', function (value) {
        change(function () { entry[key] = Model.setLocalized(entry[key], lang, value); });
      }, multiline, '', Model.textLimit('takeaway', key), entry[key]);
      var input = box.querySelector('input, textarea');
      input.disabled = !options.editable;
      if (placeholder) input.placeholder = placeholder;
      return box;
    }
    /* The title of a card is written where it stands. Leaving it as it is, or empty, keeps the standard title. */
    function titleField(key, label, standard) {
      var box = el('label', 'ec-title');
      var input = el('input');
      input.type = 'text';
      input.maxLength = key === 'course' ? 80 : 60;
      input.disabled = !options.editable;
      input.setAttribute('aria-label', label);
      var given = function () { return standard || words[key]; };
      input.value = loc(data.titles[key]) || given();
      input.placeholder = given();
      input.addEventListener('input', function () {
        var text = input.value.trim() === given() ? '' : input.value;
        change(function () { data.titles[key] = Model.setLocalized(data.titles[key], lang, text); });
      });
      input.addEventListener('focus', function () {
        // The step card shows its title for one step or for several.
        if (key !== 'plan' && key !== 'plans') return;
        one = key === 'plan';
        refresh();
      });
      input.addEventListener('blur', function () { if (!input.value.trim()) input.value = given(); });
      box.append(input);
      if (options.editable) box.append(root.XpedElearningIcons.icon('pencil', 16));
      return box;
    }
    function listTools(list, entry, index) {
      const fixed = list === data.points;
      const name = fixed ? uiText('endCards.pointNumber', { n: index + 1 }) : uiText('builder.optionNumber', { n: index + 1 });
      const remove = () => change(() => { list.splice(index, 1); }, uiText('builder.removeOption'));
      var tools = options.listRow(index, list.length, function (delta) {
        change(function () { list.splice(index, 1); list.splice(index + delta, 0, entry); }, uiText('builder.moveOption'));
        if (fixed) host.querySelectorAll('.ec-point textarea')[index + delta]?.focus({ preventScroll: true });
      }, fixed ? null : remove, name);
      // Clearing one of the three fixed lines already removes its point from the card.
      if (fixed) tools.querySelector('.is-danger')?.remove();
      tools.classList.add('ec-tools');
      return tools;
    }
    function pointField(point, index) {
      const n = index + 1;
      const name = uiText('endCards.point', { n });
      const input = field(name, point, 'label', true, name);
      if (!options.editable) return input;
      input.querySelector('label').classList.add('sr-only');
      const row = el('div', 'ec-point');
      const studio = root.XpedDrawingStudio;
      const color = root.XpedSummaryCard.pointColor(point.color);
      const button = el('button', 'ec-number');
      button.type = 'button';
      button.title = uiText('endCards.pointColor', { n });
      button.setAttribute('aria-label', button.title + ', ' + studio.colourName(color));
      button.setAttribute('aria-haspopup', 'dialog');
      button.setAttribute('aria-expanded', 'false');
      button.append(root.XpedSummaryCard.pointMarker(color, n));
      button.addEventListener('click', function () {
        if (button.getAttribute('aria-expanded') === 'true') return studio.closePopover();
        studio.chooseColour(button, color, picked => {
          if (picked === color) return;
          change(() => { point.color = picked; }, button.title);
          host.querySelectorAll('.ec-number')[index]?.focus({ preventScroll: true });
        });
      });
      row.append(button, input, listTools(data.points, point, index));
      return row;
    }
    function addButton(label, disabled, make) {
      var button = el('button', 'el-btn el-btn-sm', label);
      button.type = 'button';
      button.disabled = disabled || !options.editable;
      button.addEventListener('click', function () { change(make, label); });
      return button;
    }

    function section(kind, name, when, titles, fields) {
      var box = el('section', 'ec-card');
      box.setAttribute('aria-label', name);
      var figure = el('div', 'ec-preview');
      var picture = el('img');
      picture.alt = name;
      picture.width = 1080;
      picture.height = 1350;
      figure.append(picture);
      pictures[kind] = picture;
      var copy = el('div', 'ec-fields');
      titles.forEach(function (node) { copy.append(node); });
      copy.append(el('p', 'xped-caption', when));
      fields.forEach(function (node) { copy.append(node); });
      // Clicking a text on the card goes to the place where it is written.
      if (options.editable) {
        picture.addEventListener('click', function (event) {
          var place = picture.getBoundingClientRect();
          var at = (event.clientY - place.top) / place.height;
          var target = at < 0.13 ? page.querySelector('.ec-course input') : at < 0.27 ? copy.querySelector('.ec-title input') : copy.querySelector('textarea, .el-field input');
          (target || copy.querySelector('.ec-title input')).focus();
        });
        figure.classList.add('is-editable');
      }
      box.append(figure, copy);
      return box;
    }

    var name = Model.courseName(options.exp, lang);
    var page = el('div', 'ec-page');
    var intro = el('div', 'ec-intro');
    // Without the means to change them (someone else edits), the page only says what the cards are.
    intro.append(el('h2', 'xped-step-title', uiText('endCards.title')), el('p', 'xped-caption', options.editable ? uiText('endCards.intro') : uiText('endCards.introRead')));
    var course = el('div', 'ec-course');
    course.append(el('span', 'el-choice-label', uiText('endCards.courseName')), titleField('course', uiText('endCards.courseName'), name));
    page.append(intro, course);

    // All fields are there at once; an empty line never reaches a card.
    while (options.editable && data.points.length < POINTS) data.points.push({ id: Model.uid('opt'), label: Model.loc('', '', '') });
    if (options.editable && !data.help.length) data.help.push({ id: Model.uid('opt'), label: Model.loc('', '', ''), detail: Model.loc('', '', ''), contact: '' });
    const instructions = uiText('endCards.pointsWhen') + (options.editable ? ' ' + uiText('endCards.pointColorHint') : '');
    page.append(section('points', uiText('endCards.pointsCard'), instructions, [titleField('points', uiText('endCards.cardTitle'))],
      data.points.map(pointField)));
    page.append(section('balance', uiText('endCards.balanceCard'), uiText('endCards.balanceWhen'), [titleField('balance', uiText('endCards.cardTitle'))], []));
    page.append(section('plan', uiText('endCards.planCard'), uiText('endCards.planWhen'), [
      titleField('plan', uiText('endCards.titleOne')), titleField('plans', uiText('endCards.titleMany')),
    ], []));
    var help = data.help.map(function (entry, index) {
      var row = el('div', 'ec-row ec-help');
      row.append(field(uiText('endCards.helpName'), entry, 'label'), field(uiText('endCards.helpDetail'), entry, 'detail', true),
        options.textField(uiText('endCards.helpContact'), entry.contact || '', function (value) { change(function () { entry.contact = value; }); },
          false, '', Model.LIMITS.takeaway.contact));
      if (options.editable) row.append(listTools(data.help, entry, index));
      return row;
    });
    page.append(section('help', uiText('endCards.helpCard'), uiText('endCards.helpWhen'), [titleField('help', uiText('endCards.cardTitle'))], help.concat([
      addButton(uiText('endCards.addHelp'), data.help.length >= 4, function () { data.help.push({ id: Model.uid('opt'), label: Model.loc('', '', ''), detail: Model.loc('', '', ''), contact: '' }); }),
      field(uiText('endCards.note'), data, 'note', true),
    ])));
    page.append(section('answers', uiText('endCards.answersCard'), uiText('endCards.answersWhen'), [titleField('answers', uiText('endCards.cardTitle'))], []));
    host.replaceChildren(page);

    // Replacing the canvas (including undo, changing language or leaving the cards) releases
    // its object URLs. A later visit can use the same JPEGs with fresh URLs.
    var removal = new MutationObserver(function () {
      if (page.parentNode === host) return;
      removal.disconnect();
      if (page.querySelector('.ec-point .xd-popover')) root.XpedDrawingStudio.closePopover();
      clearTimeout(timer);
      Object.values(pictures).forEach(function (picture) { if (picture.src) URL.revokeObjectURL(picture.src); });
    });
    removal.observe(host, { childList: true });

    async function draw(mine) {
      if (!page.isConnected) return;
      var content = example(options.exp, lang, data, one, sample);
      if (!content.help.length && !content.note) content.help = [{ name: sample.help, detail: '', contact: '' }];
      var cards = await root.XpedSummaryCard.makeCards(content, preview).catch(function () { return []; });
      if (mine !== round || !page.isConnected || !cards.length) return;
      cards.forEach(function (card) {
        var picture = pictures[card.kind];
        if (picture.src && preview.previous.includes(card)) return;
        if (picture.src) URL.revokeObjectURL(picture.src);
        picture.src = URL.createObjectURL(card.blob);
      });
      preview.previous = cards;
    }
    function refresh() {
      clearTimeout(timer);
      timer = setTimeout(draw, 80, ++round);
    }
    draw(++round);
  }

  // On phones the outline and cards share the same page scroll. Reset only on this navigation
  // action, never when editing a card, undoing or jumping straight to a field.
  document.getElementById('el-nav-end-cards')?.addEventListener('click', function () {
    if (this.closest('[data-pane="outline"]')) root.scrollTo({ top: 0, behavior: 'instant' });
  });

  // A blank original restores the template. A custom original still needs its own translation.
  function feedbackValue(exp, key, lang, text) {
    if (text?.trim()) return text;
    const word = 'takeHome.feedback' + key[0].toUpperCase() + key.slice(1);
    const source = exp.defaultLanguage;
    const original = exp.startPage.feedback?.[key]?.[source];
    if (lang !== source && original?.trim() && original !== root.Xped.i18n.tIn(source, word)) return '';
    return root.Xped.i18n.tIn(lang, word);
  }

  // The participant form is a sandbox here. Opening it never opts a course into data collection.
  function renderFeedback(host, { exp, lang, uiText, textField, editable, change }) {
    const Model = root.XpedElearningModel;
    const start = exp.startPage;
    const labels = root.XpedTranslation.feedbackLabels();
    const page = el('div', 'ec-page ec-feedback');
    const header = el('div', 'ec-feedback-heading');
    const intro = el('div', 'ec-intro');
    const enabled = exp.share?.collectPilotFeedback && exp.share.collectResponses;
    intro.append(el('h2', 'xped-step-title', uiText('feedbackEditor.title')), el('p', 'xped-caption', enabled ? uiText('feedbackEditor.enabled') : uiText('feedbackEditor.disabled')));
    const toggle = el('button', 'el-btn el-btn-sm', uiText('feedbackEditor.preview'));
    toggle.type = 'button';
    header.append(intro, toggle);
    const fields = el('div', 'ec-feedback-fields');
    const preview = el('div', 'ec-feedback-preview');
    preview.hidden = true;

    function group(title, keys, wrapQuestions = false) {
      const area = el('section', 'ec-course');
      area.append(el('h3', '', title));
      keys.forEach(key => {
        const value = () => feedbackValue(exp, key, lang, start.feedback?.[key]?.[lang]);
        const field = textField(labels[key], value(), next => change(() => {
          if (!start.feedback) start.feedback = {};
          start.feedback[key] = Model.setLocalized(start.feedback[key], lang, feedbackValue(exp, key, lang, next));
        }), key === 'intro' || wrapQuestions, 'startPage.feedback.' + key, 300, start.feedback?.[key]);
        const input = field.querySelector('input, textarea');
        if (wrapQuestions) input.rows = 2;
        input.readOnly = !editable;
        input.addEventListener('blur', () => {
          if (!input.value.trim()) input.value = value();
        });
        area.append(field);
      });
      fields.append(area);
    }
    group(uiText('feedbackEditor.opening'), ['title', 'intro']);
    group(uiText('feedbackEditor.questions'), ['clarity', 'engagement', 'comment'], root.matchMedia('(max-width: 600px)').matches);
    group(uiText('feedbackEditor.after'), ['thanks']);
    fields.prepend(el('p', 'xped-caption', uiText('feedbackEditor.default')));
    toggle.addEventListener('click', () => {
      const show = preview.hidden;
      fields.hidden = show;
      preview.hidden = !show;
      toggle.textContent = show ? uiText('feedbackEditor.edit') : uiText('feedbackEditor.preview');
      if (show) {
        const form = root.XpedParticipantFeedback.form({
          startPage: start, lang, loc: value => Model.getLocalized(value, lang, exp.defaultLanguage),
        });
        preview.replaceChildren(el('p', 'xped-caption', uiText('feedbackEditor.demo')), form);
      }
    });
    page.append(header, fields, preview);
    host.replaceChildren(page);
  }

  root.XpedEndCards = { render, renderFeedback, feedbackValue, translate, TITLES };
})(window);
