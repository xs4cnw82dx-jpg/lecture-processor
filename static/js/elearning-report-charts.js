/* Bars, labelled rows, notes, figures and written answers of a course report. The Academy report and the Lecture
   Processor responses page draw them with these, each with its own words and its own way of writing a percentage. */
(function (root) {
  'use strict';

  // A bar's fill, kept between 0 and its maximum; anything that is not a number counts as 0.
  function barValue(value, max) {
    return Math.max(0, Math.min(max, Number(value) || 0));
  }

  // Bars are <progress> elements: the page policy forbids inline styles.
  function bar(value, className, max) {
    var node = document.createElement('progress');
    node.className = 'el-chart-bar' + (className ? ' ' + className : '');
    node.max = max || 100;
    node.value = barValue(value, node.max);
    node.setAttribute('aria-hidden', 'true');
    return node;
  }

  // One labelled bar: the label left, the count and share right, the bar beneath.
  function row(name, count, percent, good, formatPercent) {
    var node = document.createElement('div');
    node.className = 'el-chart-row' + (good ? ' is-good' : '');
    var label = document.createElement('span');
    label.className = 'el-chart-label';
    label.setAttribute('translate', 'no');
    label.textContent = name;
    var value = document.createElement('span');
    value.className = 'el-chart-value';
    var amount = document.createElement('strong');
    amount.textContent = String(count);
    var share = document.createElement('span');
    share.className = 'el-chart-share';
    share.dataset.percent = String(percent);
    share.textContent = formatPercent(percent);
    value.append(amount, ' ', share);
    node.append(label, value, bar(percent, good ? 'is-good' : ''));
    return node;
  }

  function note(text) {
    var node = document.createElement('p');
    node.className = 'el-chart-note';
    node.textContent = text;
    return node;
  }

  // An average rating with one decimal in the page's locale, or a dash when there is none.
  function score(value, locale) {
    return value === null || value === undefined ? '—' : new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(value);
  }

  /* One figure of a figure list (<dl>): the label and the value. Options: `good` marks a good share, `own` keeps the
     browser from translating a label the page wrote itself, and `definition` adds an explanation behind an info
     button, which `about` names in the page's own words. The value is then described by that explanation.
     `valueClass`, `definitionClass` and `infoClass` let a page style the value, the explanation and the button;
     the explanation's id is its class (or el-figure-definition) followed by a number. */
  var definitionCount = 0;
  function figure(label, value, options) {
    var opts = options || {};
    var item = document.createElement('div');
    item.className = 'el-split-figure' + (opts.good ? ' is-good' : '') + (opts.definition ? ' has-definition' : '');
    var term = document.createElement('dt');
    term.textContent = label;
    if (opts.own) term.setAttribute('translate', 'no');
    var amount = document.createElement('dd');
    if (opts.valueClass) amount.className = opts.valueClass;
    amount.textContent = value;
    item.append(term, amount);
    if (!opts.definition) return item;
    var text = document.createElement('dd');
    if (opts.definitionClass) text.className = opts.definitionClass;
    text.id = (opts.definitionClass || 'el-figure-definition') + '-' + (++definitionCount);
    text.setAttribute('translate', 'no');
    text.hidden = true;
    text.textContent = opts.definition;
    var info = document.createElement('button');
    info.type = 'button';
    if (opts.infoClass) info.className = opts.infoClass;
    info.textContent = 'i';
    info.setAttribute('translate', 'no');
    info.setAttribute('aria-label', opts.about || label);
    info.setAttribute('aria-expanded', 'false');
    info.setAttribute('aria-controls', text.id);
    info.addEventListener('click', function () {
      text.hidden = !text.hidden;
      info.setAttribute('aria-expanded', String(!text.hidden));
    });
    term.append(' ', info);
    amount.setAttribute('aria-describedby', text.id);
    item.appendChild(text);
    return item;
  }

  /* Written answers: the first eight, with a button that shows all of them or fewer again and keeps the focus.
     `words` holds the page's own texts: summary(shown, total, partial), where `partial` says the report holds fewer
     answers than were given, more(count) and fewer. */
  var EXCERPT_LIMIT = 8;
  function excerpts(samples, total, words) {
    var box = document.createElement('div');
    var showingAll = false;
    function draw() {
      box.textContent = '';
      var shown = showingAll ? samples : samples.slice(0, EXCERPT_LIMIT);
      var meta = document.createElement('p');
      meta.className = 'el-exp-meta';
      meta.textContent = words.summary(shown.length, total, total > samples.length);
      box.appendChild(meta);
      shown.forEach(function (sample) {
        var quote = document.createElement('blockquote');
        quote.className = 'el-translate-source';
        quote.setAttribute('translate', 'no');
        quote.textContent = sample;
        box.appendChild(quote);
      });
      if (samples.length <= EXCERPT_LIMIT) return;
      var toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'btn small';
      toggle.textContent = showingAll ? words.fewer : words.more(samples.length);
      toggle.addEventListener('click', function () {
        showingAll = !showingAll;
        draw();
        box.querySelector('button').focus();
      });
      box.appendChild(toggle);
    }
    draw();
    return box;
  }

  root.XpedReportCharts = { bar: bar, barValue: barValue, row: row, note: note, score: score, figure: figure, excerpts: excerpts };
  if (typeof module === 'object' && module.exports) module.exports = root.XpedReportCharts;
})(typeof window === 'undefined' ? globalThis : window);
