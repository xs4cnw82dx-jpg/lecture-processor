/* Negative statements that turn into their positive counterpart: the card of the slide, the self-paced player and
   the phones in the room. The border of the card shows how far somebody is. It starts blue at the top in the
   middle and grows down along both sides with every statement; when all are turned, the two ends meet at the
   bottom and a check closes them. */
(function (root) {
  'use strict';

  var NS = 'http://www.w3.org/2000/svg';
  var uiText = root.Xped && root.Xped.i18n ? root.Xped.i18n.t : function (message) { return message; };

  function el(tag, className) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    return node;
  }

  // A minus or a plus: which side of a statement shows.
  function mark(side) {
    var node = el('span', 'xped-flip-mark' + (side ? ' is-' + side : ''));
    node.setAttribute('aria-hidden', 'true');
    return node;
  }

  function heading(tag, side, words) {
    var node = el(tag, 'xped-flip-head is-' + side);
    node.append(mark(side), words);
    return node;
  }

  /* The blue line over the border: one half per side, each from the top to the bottom in the middle. Its size
     comes from the card itself, so it also fits when the texts wrap differently or the beamer scales the slide. */
  function line(card) {
    var svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('class', 'xped-flip-line');
    svg.setAttribute('aria-hidden', 'true');
    var halves = [0, 1].map(function () {
      var path = document.createElementNS(NS, 'path');
      path.setAttribute('fill', 'none');
      path.setAttribute('pathLength', '100');
      path.setAttribute('stroke-dasharray', '100 120');
      svg.appendChild(path);
      return path;
    });
    card.appendChild(svg);
    function measure() {
      var style = getComputedStyle(card);
      var width = parseFloat(style.width), height = parseFloat(style.height), thick = parseFloat(style.borderTopWidth);
      if (!width || !height) return;
      var edge = thick / 2, middle = width / 2, r = Math.max(0, parseFloat(style.borderTopLeftRadius) - edge);
      svg.setAttribute('viewBox', '0 0 ' + width + ' ' + height);
      halves.forEach(function (path, left) {
        var x = left ? edge : width - edge, corner = left ? x + r : x - r;
        var arc = 'A' + [r, r, 0, 0, left ? 0 : 1, ''].join(' ');
        path.setAttribute('stroke-width', thick);
        path.setAttribute('d', 'M' + middle + ' ' + edge + 'H' + corner + arc + x + ' ' + (edge + r) + 'V' + (height - edge - r)
          + arc + corner + ' ' + (height - edge) + 'H' + middle);
      });
    }
    if (root.ResizeObserver) new root.ResizeObserver(measure).observe(card);
    return function (part) {
      // Just past the start when nothing is turned, so not even a dot shows.
      halves.forEach(function (path) { path.setAttribute('stroke-dashoffset', String(100.5 * (1 - part))); });
    };
  }

  /* options.headings: the headings of both sides. options.pairs: { id, negative, positive }, both sides as elements.
     options.say(text) reads out what a press changed; options.onTurn(id, on) follows it. */
  function card(options) {
    var node = el('div', 'xped-flip-card');
    var turned = new Set();
    var buttons = new Map();
    if (options.headings.length) {
      var heads = el('div', 'xped-flip-heads');
      heads.append.apply(heads, options.headings);
      node.appendChild(heads);
    }
    // Both texts of a button share one place, so turning one never moves the others.
    var list = el('ul', 'xped-flip-list');
    list.setAttribute('role', 'list');
    list.dataset.count = String(options.pairs.length);
    options.pairs.forEach(function (pair) {
      var button = el('button', 'xped-flip-btn');
      button.type = 'button';
      button.dataset.statement = pair.id;
      var sides = el('span', 'xped-flip-sides');
      pair.negative.classList.add('xped-flip-text', 'is-negative');
      pair.positive.classList.add('xped-flip-text', 'is-positive');
      sides.append(pair.negative, pair.positive);
      button.append(mark(), sides);
      button.addEventListener('click', function () { turn(pair.id); });
      buttons.set(pair.id, button);
      var row = el('li');
      row.appendChild(button);
      list.appendChild(row);
    });
    node.appendChild(list);
    var progress = line(node);
    var done = el('span', 'xped-flip-done');
    done.setAttribute('aria-hidden', 'true');
    done.appendChild(root.XpedElearningIcons.icon('check', 18));
    node.appendChild(done);

    function complete() { return turned.size === buttons.size; }
    function draw() {
      buttons.forEach(function (button, id) { button.setAttribute('aria-pressed', String(turned.has(id))); });
      node.classList.toggle('has-positive', turned.size > 0);
      node.classList.toggle('is-positive', complete());
      progress(turned.size / buttons.size);
      if (!complete()) node.classList.remove('is-closing');
    }
    function turn(id) {
      var on = !turned.has(id);
      if (on) turned.add(id);
      else turned.delete(id);
      draw();
      // Only the press that turns the last one closes the border; a card drawn again is simply blue.
      if (complete()) node.classList.add('is-closing');
      var pair = options.pairs.find(function (other) { return other.id === id; });
      options.say((on ? pair.positive : pair.negative).textContent + (complete() ? ' ' + uiText('statement.allTurned') : ''));
      if (options.onTurn) options.onTurn(id, on);
    }
    function show(ids) {
      turned = new Set(options.pairs.map(function (pair) { return pair.id; }).filter(function (id) { return ids.includes(id); }));
      draw();
    }
    show(options.turned || []);
    return { node: node, turn: turn, show: show, turned: function () { return Array.from(turned); } };
  }

  root.AcademyStatements = { card: card, heading: heading, mark: mark };
})(window);
