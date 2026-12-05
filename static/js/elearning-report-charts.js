/* Bars, labelled rows and notes of a course report. The Academy report and the Lecture Processor
   responses page draw their charts with these, each with its own way of writing a percentage. */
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

  root.XpedReportCharts = { bar: bar, barValue: barValue, row: row, note: note, score: score };
  if (typeof module === 'object' && module.exports) module.exports = root.XpedReportCharts;
})(typeof window === 'undefined' ? globalThis : window);
