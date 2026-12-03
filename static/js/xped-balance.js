/* The balance of one person or of a group: one drawing and one way to fill it in,
   shared by the slide, the live phone, the self-paced player and the take-home card. */
(function (root) {
  'use strict';

  var NS = 'http://www.w3.org/2000/svg';
  var MAX_TILT = 13;
  var MAX_OWN = 6;
  var DOMAINS = ['bio', 'psycho', 'social'];
  var BALL = { bio: ['#1fe4a9', '#12b587'], psycho: ['#2b9be8', '#1a78bd'], social: ['#ffd617', '#dcb400'], coral: ['#f27874', '#cf544f'], general: ['#8eb1cc', '#6b8fab'] };
  var FONT = 'General Sans, Arial, sans-serif';
  var serial = 0;

  var WORDS = {
    nl: {
      load: 'Belasting', resource: 'Belastbaarheid', heavier: 'Meer belasting', even: 'In balans', lighter: 'Sterke belastbaarheid',
      empty: 'Kies hieronder wat bij jou speelt', groupEmpty: 'Nog niemand heeft iets gekozen',
      hint: 'Tik om te kiezen. Tik nog eens om het meer te laten meetellen.', levels: ['niet gekozen', 'een beetje', 'gemiddeld', 'veel'],
      bio: 'Lichaam', psycho: 'Gedachten en gevoel', social: 'Omgeving en werk', people: '{n}×',
      add: 'Iets van jezelf toevoegen', addLoad: 'Wat belast jou?', addResource: 'Waar haal je energie uit?',
      addButton: 'Toevoegen', remove: 'Weghalen: {name}', area: 'Waar hoort het bij?',
    },
    en: {
      load: 'Load', resource: 'Resources', heavier: 'More load', even: 'In balance', lighter: 'Strong resources',
      empty: 'Choose below what plays a part for you', groupEmpty: 'Nobody has chosen anything yet',
      hint: 'Tap to choose. Tap again to make it weigh more.', levels: ['not chosen', 'a little', 'medium', 'a lot'],
      bio: 'Body', psycho: 'Thoughts and feelings', social: 'Surroundings and work', people: '{n}×',
      add: 'Add something of your own', addLoad: 'What is a load for you?', addResource: 'What gives you energy?',
      addButton: 'Add', remove: 'Remove: {name}', area: 'Where does it belong?',
    },
    de: {
      load: 'Belastung', resource: 'Belastbarkeit', heavier: 'Mehr Belastung', even: 'Im Gleichgewicht', lighter: 'Starke Belastbarkeit',
      empty: 'Wählen Sie unten, was bei Ihnen eine Rolle spielt', groupEmpty: 'Noch niemand hat etwas gewählt',
      hint: 'Tippen Sie zum Auswählen. Tippen Sie noch einmal, damit es mehr zählt.', levels: ['nicht gewählt', 'ein wenig', 'mittel', 'viel'],
      bio: 'Körper', psycho: 'Gedanken und Gefühl', social: 'Umgebung und Arbeit', people: '{n}×',
      add: 'Etwas Eigenes hinzufügen', addLoad: 'Was belastet Sie?', addResource: 'Woraus schöpfen Sie Energie?',
      addButton: 'Hinzufügen', remove: 'Entfernen: {name}', area: 'Wozu gehört es?',
    },
  };
  var catalogue;
  // The Academy's catalogue holds these words for the page's own language: always on learner pages
  // and on the beamer. The built-in words cover another language, such as the editor's preview.
  function catalogueWords() {
    if (catalogue !== undefined) return catalogue;
    var i18n = root.Xped && root.Xped.i18n;
    catalogue = null;
    if (!i18n || i18n.t('balance.load') === 'balance.load') return catalogue;
    var uiText = i18n.t;
    catalogue = { lang: i18n.language, words: {
      load: uiText('balance.load'), resource: uiText('balance.resource'), heavier: uiText('balance.heavier'),
      even: uiText('balance.even'), lighter: uiText('balance.lighter'), empty: uiText('balance.empty'),
      groupEmpty: uiText('balance.groupEmpty'), hint: uiText('balance.hint'),
      levels: [uiText('balance.level0'), uiText('balance.level1'), uiText('balance.level2'), uiText('balance.level3')],
      bio: uiText('balance.bio'), psycho: uiText('balance.psycho'), social: uiText('balance.social'), people: uiText('balance.people'),
      add: uiText('balance.add'), addLoad: uiText('balance.addLoad'), addResource: uiText('balance.addResource'),
      addButton: uiText('balance.addButton'), remove: uiText('balance.remove'), area: uiText('balance.area'),
    } };
    return catalogue;
  }
  function words(lang) {
    var own = catalogueWords();
    if (own && own.lang === (lang || 'nl')) return own.words;
    return WORDS[lang] || WORDS.nl;
  }

  function level(raw) {
    var score = Number(raw);
    return Number.isFinite(score) ? Math.max(0, Math.min(3, Math.round(score))) : 0;
  }

  /* What someone chose, per side, heaviest first. A hidden factor only counts when it was already chosen. */
  function sidesOf(data, answer, loc) {
    var value = answer && typeof answer === 'object' ? answer : {};
    var weights = value._weights || {};
    var sides = { load: [], resource: [] };
    (data.factors || []).forEach(function (factor) {
      var score = level(value[factor.id]);
      if (!score) return;
      sides[factor.category === 'resource' ? 'resource' : 'load'].push({
        key: 'f:' + factor.id, label: loc(factor.label), domain: factor.domain || 'general', level: score,
        points: score * (Number(weights[factor.id] || factor.weight) || 1),
      });
    });
    (Array.isArray(value._custom) ? value._custom : []).forEach(function (own, index) {
      var score = level(own.value);
      if (!score) return;
      sides[own.category === 'resource' ? 'resource' : 'load'].push({
        key: 'c:' + (own.id || index) + ':' + own.label, label: own.label || '', domain: own.domain || 'general', level: score,
        points: score * (Number(own.weight) || 1),
      });
    });
    return finish(sides);
  }

  /* What a group chose most. The average weight per person decides how the scale hangs. */
  function groupSides(data, total, loc) {
    var chosen = (total && total.factors) || {};
    var sides = { load: [], resource: [] };
    var most = Math.max.apply(null, Object.values(chosen).map(function (entry) { return entry.people; }).concat([1]));
    (data.factors || []).forEach(function (factor) {
      var entry = chosen[factor.id];
      if (!entry || !entry.people) return;
      sides[factor.category === 'resource' ? 'resource' : 'load'].push({
        key: 'f:' + factor.id, label: loc(factor.label), domain: factor.domain || 'general', people: entry.people,
        level: Math.max(1, Math.round(entry.people / most * 3)), points: entry.people,
      });
    });
    finish(sides);
    sides.loadPoints = Number(total && total.avgLoad) || 0;
    sides.resourcePoints = Number(total && total.avgResource) || 0;
    return sides;
  }

  function finish(sides) {
    ['load', 'resource'].forEach(function (side) {
      sides[side].sort(function (a, b) { return b.points - a.points; });
      sides[side + 'Points'] = sides[side].reduce(function (sum, item) { return sum + item.points; }, 0);
    });
    return sides;
  }

  /* For a list of names: colour by colour, and within a colour from the largest ball to the smallest. */
  function byColour(items) {
    var order = Object.keys(BALL);
    return items.slice().sort(function (a, b) {
      return order.indexOf(a.domain) - order.indexOf(b.domain) || b.level - a.level || b.points - a.points;
    });
  }

  /* Degrees; below zero the heavy side hangs lower. The first choices move the beam only a little. */
  function tilt(sides) {
    var total = sides.loadPoints + sides.resourcePoints;
    if (!total) return 0;
    return (sides.resourcePoints - sides.loadPoints) / Math.max(total, 6) * MAX_TILT;
  }

  function sentence(sides, lang, group) {
    var text = words(lang);
    var total = sides.loadPoints + sides.resourcePoints;
    var difference = sides.resourcePoints - sides.loadPoints;
    if (!total) return group ? text.groupEmpty : text.empty;
    return text[Math.abs(difference) <= total * 0.05 ? 'even' : difference < 0 ? 'heavier' : 'lighter'];
  }

  function shape(name, attributes, children) {
    var node = document.createElementNS(NS, name);
    Object.keys(attributes || {}).forEach(function (key) { node.setAttribute(key, String(attributes[key])); });
    (children || []).forEach(function (child) { node.appendChild(child); });
    return node;
  }

  function round(value) { return Math.round(value * 10) / 10; }

  function move(node, attribute, from, to, extra) {
    node.appendChild(shape('animate' + (attribute === 'transform' ? 'Transform' : ''), Object.assign({
      attributeName: attribute, from: from, to: to, dur: '0.5s', calcMode: 'spline', keyTimes: '0;1', keySplines: '0.22 1 0.36 1', fill: 'freeze',
    }, extra)));
  }

  function label(x, y, value, size, extra) {
    var node = shape('text', Object.assign({ x: round(x), y: round(y), 'font-size': round(size), fill: '#ffffff', 'font-family': FONT, 'font-weight': 500 }, extra));
    node.textContent = value;
    return node;
  }

  /* Let the balls come to rest, like real ones: the first lie on the dish, the next ones each settle in the
     lowest hollow between two others. Nothing floats, and all balls fit because they shrink when needed. */
  function settle(items, half, drop, largest) {
    var wall = half - 12;
    for (var size = largest; size >= 6; size -= 0.5) {
      var rest = items.map(function (item) { return { item: item, r: size * (0.62 + item.level * 0.1266) }; });
      var lying = [], end = 0;
      while (rest.length) {
        var next = lying.length ? end + 2 * Math.sqrt(lying[lying.length - 1].r * rest[0].r) : rest[0].r;
        if (next + rest[0].r > wall * 2) break;
        lying.push(Object.assign(rest.shift(), { x: next }));
        end = next;
      }
      var left = lying.reduce(function (edge, ball) { return Math.min(edge, ball.x - ball.r); }, Infinity);
      var right = lying.reduce(function (edge, ball) { return Math.max(edge, ball.x + ball.r); }, -Infinity);
      lying.forEach(function (ball) { ball.x -= (left + right) / 2; ball.y = drop - ball.r; });
      while (rest.length) {
        var spot = hollow(lying, rest[0].r, wall);
        if (!spot || spot.y - rest[0].r < drop * 0.2) break;
        lying.push(Object.assign(rest.shift(), spot));
      }
      if (!rest.length) return lying;
    }
    return lying;
  }

  /* The lowest place where a ball rests on two others, with its weight between them. */
  function hollow(lying, r, wall) {
    var best = null;
    lying.forEach(function (a) {
      lying.forEach(function (b) {
        if (a === b || a.x >= b.x) return;
        var gap = Math.hypot(b.x - a.x, b.y - a.y), toA = a.r + r, toB = b.r + r;
        if (gap >= toA + toB) return;
        var along = (toA * toA - toB * toB + gap * gap) / (2 * gap);
        var height = Math.sqrt(Math.max(0, toA * toA - along * along));
        var ux = (b.x - a.x) / gap, uy = (b.y - a.y) / gap;
        var x = a.x + ux * along + uy * height, y = a.y + uy * along - ux * height;
        if (x <= a.x || x >= b.x || Math.abs(x) + r > wall) return;
        if (lying.some(function (other) { return Math.hypot(other.x - x, other.y - y) < other.r + r - 0.05; })) return;
        if (!best || y > best.y + 0.5 || (y > best.y - 0.5 && Math.abs(x) < Math.abs(best.x))) best = { x: x, y: y };
      });
    });
    return best;
  }

  function balls(items, box, paint, options, side) {
    var group = shape('g', {});
    var earlier = (options.earlier && options.earlier[side]) || null;
    var now = {};
    settle(items, box.half, box.drop, box.ball).forEach(function (ball) {
      var was = earlier && earlier[ball.item.key];
      var from = was || { x: ball.x, y: Math.min(ball.y - 40, box.drop * 0.2), r: ball.r };
      now[ball.item.key] = { x: ball.x, y: ball.y, r: ball.r };
      var node = shape('g', { class: 'xped-balance-ball', transform: 'translate(' + round(ball.x) + ' ' + round(ball.y) + ') scale(' + round(ball.r) / 10 + ')' });
      node.append(shape('circle', { r: 10, fill: paint(ball.item.domain) }), shape('ellipse', { cx: -3, cy: -4.2, rx: 2.8, ry: 1.6, fill: '#ffffff', opacity: 0.5, transform: 'rotate(-28 -3 -4.2)' }));
      var holder = shape('g', {}, [node]);
      var dx = from.x - ball.x, dy = from.y - ball.y;
      // A new ball drops on the others; balls that make room roll to their new place.
      if (earlier && !options.still && Math.abs(dx) + Math.abs(dy) > 0.5) {
        holder.appendChild(shape('animateTransform', { attributeName: 'transform', type: 'translate', dur: was ? '0.4s' : '0.55s', fill: 'freeze', calcMode: 'spline',
          values: was ? round(dx) + ' ' + round(dy) + ';0 0' : '0 ' + round(dy) + ';0 0;0 -7;0 0', keyTimes: was ? '0;1' : '0;0.55;0.78;1',
          keySplines: was ? '0.3 0 0.3 1' : '0.5 0 0.9 0.6;0.2 0.6 0.4 1;0.6 0 0.8 0.6' }));
      }
      group.append(holder);
    });
    group.places = now;
    return group;
  }

  /* All names of one side. Rows get closer together when there are many, and a long name takes two lines.
     On a slide the right side is the mirror of the left: its title stands in the corner too. */
  function list(items, title, color, box, paint, text) {
    var right = box.side === 'right';
    var from = right ? box.x + box.width : box.x;
    var to = right ? -1 : 1;
    var anchor = function (end) { return end === right ? {} : { 'text-anchor': 'end' }; };
    var group = shape('g', {}, [label(from, box.y + box.font * 0.9, title, Math.min(box.font * 1.14, box.width / (title.length * 0.54)), Object.assign({ fill: color, 'font-weight': 700 }, anchor(false)))]);
    var indent = box.font * 1.4;
    // In a group the number of people stands in a column of its own.
    var width = box.width - indent - (items.some(function (item) { return item.people; }) ? box.font * 2.2 : 0);
    var room = Math.floor(width / (box.font * 0.49));
    var entries = byColour(items).map(function (item) {
      var name = item.label;
      // A long name becomes two lines of about the same length, the first one the longer, so both keep their size.
      var cut = -1;
      if (name.length > room * 1.12) {
        cut = name.indexOf(' ', Math.ceil((name.length - 1) / 2));
        if (cut < 0) cut = name.lastIndexOf(' ');
      }
      return { item: item, lines: cut > 0 ? [name.slice(0, cut), name.slice(cut + 1)] : [name] };
    });
    var top = box.y + box.font * 1.75;
    var units = entries.reduce(function (sum, entry) { return sum + (entry.lines.length > 1 ? 1.7 : 1); }, 0);
    var row = Math.min(box.font * 1.6, (box.height - (top - box.y)) / Math.max(1, units));
    var size = Math.min(box.font, row * 0.7);
    entries.forEach(function (entry) {
      var height = row * (entry.lines.length > 1 ? 1.7 : 1);
      group.append(shape('circle', { cx: round(from + to * size * 0.5), cy: round(top + height / 2), r: round(size * (0.17 + entry.item.level * 0.09)), fill: paint(entry.item.domain) }));
      // Both lines of a name have one size.
      var fitted = Math.min(size, width / (Math.max.apply(null, entry.lines.map(function (line) { return line.length; })) * 0.49));
      entry.lines.forEach(function (line, index) {
        group.append(label(from + to * indent, top + height / 2 + fitted * 0.35 + (index - (entry.lines.length - 1) / 2) * size * 1.1, line, fitted, anchor(false)));
      });
      if (entry.item.people) group.append(label(from + to * box.width, top + height / 2 + size * 0.35, text.people.replace('{n}', entry.item.people), size, Object.assign({ 'font-weight': 700, 'fill-opacity': 0.85 }, anchor(true))));
      top += height;
    });
    return group;
  }

  /* One drawing for the slide, the phone, the take-home card and print. The names stand next to the
     scale on a slide and below it on a card; a phone shows them as the buttons people tap. */
  var STAGE_HEIGHT = 422;
  function layout(variant, sides, width) {
    if (variant === 'phone') return { width: 720, height: 300, center: 360, beam: 46, arm: 190, half: 128, drop: 172, foot: 284, ball: 24, base: 0.82, lists: null };
    if (variant === 'scale') return { width: 1000, height: 460, center: 500, beam: 62, arm: 232, half: 180, drop: 258, foot: 436, ball: 38, base: 1.1, lists: null };
    if (variant !== 'card' && variant !== 'pdf') {
      // A wider slide gives the names more room; the scale itself stays in the middle.
      var across = Math.max(1168, width || 0);
      var names = 284 + (across - 1168) / 2;
      return { width: across, height: STAGE_HEIGHT, center: across / 2, beam: 50, arm: 138, half: 120, drop: 212, foot: 405, ball: 27, base: 1,
        lists: [{ x: 28, y: 14, width: names, height: 397, font: 22 }, { x: across - 28 - names, y: 14, width: names, height: 397, font: 22, side: 'right' }] };
    }
    var rows = Math.max(1, sides.load.length, sides.resource.length);
    var below = 56 + Math.min(rows, 14) * 46;
    return { width: 1000, height: 486 + below, center: 500, beam: 66, arm: 230, half: 170, drop: 272, foot: 446, ball: 38, base: 1.15,
      lists: [{ x: 44, y: 478, width: 436, height: below - 12, font: 29 }, { x: 524, y: 478, width: 436, height: below - 12, font: 29 }] };
  }

  function figure(sides, options) {
    options = options || {};
    var text = words(options.lang);
    var box = layout(options.variant, sides, options.width);
    var id = 'xbf' + (serial += 1) + '-';
    var now = tilt(sides);
    var before = typeof options.from === 'number' ? options.from : now;
    var calm = !!(root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches);
    var still = calm || Math.abs(before - now) < 0.1;
    var titles = { load: options.loadLabel || text.load, resource: options.resourceLabel || text.resource };
    // Colours the author chose for this scale; every other part keeps the xPED colour.
    var chosen = options.colors || {};
    var tint = function (part, fallback) { return /^#[0-9a-f]{6}$/i.test(chosen[part] || '') ? chosen[part] : fallback; };
    var center = box.center, k = box.base, foot = box.foot, y = box.beam, arm = box.arm;
    var svg = shape('svg', { xmlns: NS, viewBox: '0 0 ' + box.width + ' ' + box.height, class: 'xped-balance-figure', preserveAspectRatio: 'xMidYMax meet', role: 'img', 'data-tilt': round(now), 'data-side': now < -0.5 ? 'load' : now > 0.5 ? 'resource' : 'even' });
    svg.setAttribute('aria-label', [sentence(sides, options.lang, options.group)].concat(['load', 'resource'].filter(function (side) { return sides[side].length; }).map(function (side) {
      return titles[side] + ': ' + sides[side].map(function (item) { return item.label; }).join(', ') + '.';
    })).join(' '));

    svg.places = {};
    var paint = function (domain) { return 'url(#' + id + (BALL[domain] ? domain : 'general') + ')'; };
    var defs = shape('defs', {}, [
      shape('linearGradient', { id: id + 'ground', x1: 0, y1: 0, x2: 0, y2: 1 }, [shape('stop', { offset: 0, 'stop-color': '#062940' }), shape('stop', { offset: 1, 'stop-color': '#0b3a59' })]),
      shape('linearGradient', { id: id + 'beam', x1: 0, y1: 0, x2: 0, y2: 1 }, [shape('stop', { offset: 0, 'stop-color': '#ffffff' }), shape('stop', { offset: 1, 'stop-color': '#cfdde6' })]),
      shape('linearGradient', { id: id + 'post', x1: 0, y1: 0, x2: 1, y2: 0 }, [shape('stop', { offset: 0, 'stop-color': '#7d93a3' }), shape('stop', { offset: 0.45, 'stop-color': '#b4c3cd' }), shape('stop', { offset: 1, 'stop-color': '#5d7687' })]),
    ]);
    Object.keys(BALL).forEach(function (domain) {
      defs.append(shape('radialGradient', { id: id + domain, cx: '36%', cy: '30%', r: '75%' }, [
        shape('stop', { offset: 0, 'stop-color': BALL[domain][0] }), shape('stop', { offset: 0.62, 'stop-color': BALL[domain][0] }), shape('stop', { offset: 1, 'stop-color': BALL[domain][1] })]));
    });
    svg.append(defs, shape('rect', { width: box.width, height: box.height, rx: options.variant === 'scale' ? 0 : 18, fill: options.variant === 'scale' ? '#082f4a' : 'url(#' + id + 'ground)' }),
      // Foot and column
      shape('ellipse', { cx: center, cy: foot + 3, rx: round(150 * k), ry: round(9 * k), fill: '#000000', opacity: 0.22 }),
      shape('path', { d: 'M' + (center - 7 * k) + ' ' + y + ' H' + (center + 7 * k) + ' L' + (center + 10 * k) + ' ' + (foot - 30 * k) + ' H' + (center - 10 * k) + ' Z', fill: 'url(#' + id + 'post)' }),
      shape('rect', { x: center - 26 * k, y: foot - 40 * k, width: 52 * k, height: 11 * k, rx: 5.5 * k, fill: '#8da1ae' }),
      shape('path', { d: 'M' + (center - 40 * k) + ' ' + (foot - 29 * k) + ' H' + (center + 40 * k) + ' L' + (center + 92 * k) + ' ' + (foot - 4 * k) + ' Q' + (center + 94 * k) + ' ' + foot + ' ' + (center + 88 * k) + ' ' + foot + ' H' + (center - 88 * k) + ' Q' + (center - 94 * k) + ' ' + foot + ' ' + (center - 92 * k) + ' ' + (foot - 4 * k) + ' Z', fill: '#48606f' }),
      shape('path', { d: 'M' + (center - 40 * k) + ' ' + (foot - 29 * k) + ' H' + (center + 40 * k) + ' L' + (center + 50 * k) + ' ' + (foot - 24 * k) + ' H' + (center - 50 * k) + ' Z', fill: '#6d8494' }));

    var pivot = ' ' + center + ' ' + y;
    var beam = shape('g', { class: 'xped-balance-beam', transform: 'rotate(' + round(now) + pivot + ')' });
    if (!still) move(beam, 'transform', round(before) + pivot, round(now) + pivot, { type: 'rotate' });
    beam.append(shape('path', { d: 'M' + (center - arm) + ' ' + (y - 5) + ' Q' + (center - arm - 9) + ' ' + y + ' ' + (center - arm) + ' ' + (y + 5) + ' L' + (center - 30) + ' ' + (y + 9) + ' H' + (center + 30) + ' L' + (center + arm) + ' ' + (y + 5) + ' Q' + (center + arm + 9) + ' ' + y + ' ' + (center + arm) + ' ' + (y - 5) + ' L' + (center + 30) + ' ' + (y - 9) + ' H' + (center - 30) + ' Z', fill: 'url(#' + id + 'beam)' }));
    [-0.75, -0.5, -0.25, 0.25, 0.5, 0.75].forEach(function (part) { beam.append(shape('path', { d: 'M' + round(center + arm * part) + ' ' + (y - 3) + ' V' + (y + 3), stroke: '#9fb4c1', 'stroke-width': 2, 'stroke-linecap': 'round' })); });
    beam.append(shape('circle', { cx: center - arm, cy: y, r: 5, fill: '#062940' }), shape('circle', { cx: center + arm, cy: y, r: 5, fill: '#062940' }));

    function dish(side, direction, color) {
      // The dishes hang straight down, whatever the beam does.
      var place = function (angle) { return round(center + direction * arm * Math.cos(angle * Math.PI / 180)) + ' ' + round(y + direction * arm * Math.sin(angle * Math.PI / 180)); };
      var half = box.half, drop = box.drop;
      var stack = balls(sides[side], box, paint, { earlier: options.earlier, still: calm }, side);
      svg.places[side] = stack.places;
      var group = shape('g', { class: 'xped-balance-dish is-' + side, transform: 'translate(' + place(now) + ')' });
      if (!still) move(group, 'transform', place(before), place(now), { type: 'translate' });
      group.append(
        shape('path', { d: 'M' + (8 - half) + ' ' + drop + ' L0 4 L' + (half - 8) + ' ' + drop + ' M0 4 V' + drop, fill: 'none', stroke: '#ffffff', 'stroke-opacity': 0.38, 'stroke-width': 2 }),
        stack,
        shape('path', { d: 'M' + -half + ' ' + drop + ' H' + half + ' C' + (half - 6) + ' ' + (drop + 22) + ' ' + round(half * 0.55) + ' ' + (drop + 28) + ' 0 ' + (drop + 28) + ' C' + round(-half * 0.55) + ' ' + (drop + 28) + ' ' + (6 - half) + ' ' + (drop + 22) + ' ' + -half + ' ' + drop + ' Z', fill: color }),
        shape('path', { d: 'M' + (3 - half) + ' ' + (drop + 3) + ' H' + (half - 3), stroke: '#ffffff', 'stroke-opacity': 0.45, 'stroke-width': 3, 'stroke-linecap': 'round' }));
      return group;
    }
    svg.append(beam, dish('load', -1, tint('loadPan', '#d97a74')), dish('resource', 1, tint('resourcePan', '#1fe4a9')),
      shape('circle', { cx: center, cy: y, r: 15 * k, fill: '#062940', stroke: '#ffffff', 'stroke-width': 4 * k }), shape('circle', { cx: center, cy: y, r: 5 * k, fill: '#ffffff' }));
    // Without the names beside it, the drawing still says which side is which.
    if (options.named) {
      // In the lower corners, where the beam never comes.
      svg.append(label(36, box.height - 18, titles.load, 32, { fill: tint('loadText', '#ffb3ab'), 'font-weight': 700 }), label(box.width - 36, box.height - 18, titles.resource, 32, { fill: tint('resourceText', '#76f6cf'), 'font-weight': 700, 'text-anchor': 'end' }));
    }
    if (box.lists) svg.append(list(sides.load, titles.load, tint('loadText', '#ffb3ab'), box.lists[0], paint, text), list(sides.resource, titles.resource, tint('resourceText', '#76f6cf'), box.lists[1], paint, text));
    return svg;
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  /* Filling it in: two sides with buttons, and the scale above them shows what each tap does.
     options: data, value, lang, loc, disabled, own (people may add their own), onChange, decorate(node, factor). */
  function picker(options) {
    var text = words(options.lang);
    var data = options.data;
    var stored = options.value && typeof options.value === 'object' ? options.value : {};
    var value = Object.assign({}, stored);
    var own = Array.isArray(stored._custom) ? stored._custom.map(function (item) { return Object.assign({}, item); }) : [];
    var angle = null, places = null;
    var labels = { load: options.loc(data.loadLabel) || text.load, resource: options.loc(data.resourceLabel) || text.resource };
    var id = 'xb-' + Math.random().toString(36).slice(2, 8);
    var active = 'load';

    var box = el('div', 'xb-picker' + (options.editable ? ' is-editing' : ''));
    var top = el('div', 'xb-scale');
    var drawing = el('div', 'xb-drawing');
    var status = el('p', 'xb-status');
    status.setAttribute('role', 'status');
    top.append(drawing, status);
    var tabs = el('div', 'xb-tabs');
    tabs.setAttribute('role', 'tablist');
    var panels = el('div', 'xb-panels');
    var parts = {};
    box.append(top, tabs, el('p', 'xb-hint', text.hint), panels);

    ['load', 'resource'].forEach(function (side) {
      var tab = el('button', 'xb-tab');
      tab.type = 'button';
      tab.id = id + '-tab-' + side;
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-controls', id + '-' + side);
      var count = el('span', 'xb-count');
      tab.append(el('span', '', labels[side]), count);
      tab.addEventListener('click', function () { active = side; showSide(); });
      tab.addEventListener('keydown', function (event) {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        event.preventDefault();
        active = side === 'load' ? 'resource' : 'load';
        showSide();
        parts[active].tab.focus();
      });
      tabs.append(tab);
      var panel = el('section', 'xb-panel');
      panel.id = id + '-' + side;
      panel.setAttribute('role', 'tabpanel');
      panel.setAttribute('aria-labelledby', tab.id);
      var heading = el('h4', 'xb-panel-title', labels[side]);
      var chips = el('div', 'xb-chips');
      panel.append(heading, chips);
      panels.append(panel);
      parts[side] = { tab: tab, count: count, panel: panel, chips: chips, heading: heading };
      if (options.own && !options.disabled) panel.append(ownForm(side));
    });

    function showSide() {
      ['load', 'resource'].forEach(function (side) {
        var on = side === active;
        parts[side].tab.setAttribute('aria-selected', String(on));
        parts[side].tab.tabIndex = on ? 0 : -1;
        parts[side].panel.classList.toggle('is-active', on);
      });
    }

    function chip(name, domain, get, set, factor) {
      var button = el(options.editable ? 'div' : 'button', 'xb-chip');
      button.dataset.domain = domain;
      var mark = el('span', 'xb-dot');
      mark.dataset.domain = domain;
      var label = el('span', 'xb-chip-name', name);
      var dots = el('span', 'xb-dots');
      dots.append(el('i'), el('i'), el('i'));
      button.append(mark, label, dots);
      // A phone shows two names in a row. One very long word gets the whole row, so no word is ever cut.
      button.classList.toggle('is-long', String(name || '').split(/[\s/-]+/).some(function (word) { return word.length > 12; }));
      function draw() {
        var score = get();
        button.dataset.level = String(score);
        button.setAttribute('aria-pressed', String(score > 0));
        button.setAttribute('aria-label', name + ', ' + text.levels[score]);
      }
      if (options.editable) {
        button.dataset.level = '0';
        options.decorate(label, factor, mark, button);
        return button;
      }
      button.type = 'button';
      button.disabled = !!options.disabled;
      button.addEventListener('click', function () {
        set((get() + 1) % 4);
        draw();
        changed();
      });
      draw();
      return button;
    }

    function drawChips() {
      ['load', 'resource'].forEach(function (side) {
        var list = parts[side].chips;
        list.replaceChildren();
        (data.factors || []).forEach(function (factor) {
          if ((factor.category === 'resource' ? 'resource' : 'load') !== side) return;
          if (factor.hidden && !options.editable) return;
          list.append(chip(options.loc(factor.label), factor.domain || 'general', function () { return level(value[factor.id]); },
            function (score) { value[factor.id] = score; }, factor));
        });
        own.forEach(function (item) {
          if ((item.category === 'resource' ? 'resource' : 'load') !== side) return;
          var row = el('div', 'xb-own');
          row.append(chip(item.label, item.domain || 'general', function () { return level(item.value); }, function (score) { item.value = score; }));
          if (!options.disabled) {
            var remove = el('button', 'xb-remove', '×');
            remove.type = 'button';
            remove.setAttribute('aria-label', text.remove.replace('{name}', item.label));
            remove.addEventListener('click', function () {
              own.splice(own.indexOf(item), 1);
              drawChips();
              changed();
              parts[side].tab.focus();
            });
            row.append(remove);
          }
          list.append(row);
        });
      });
    }

    function ownForm(side) {
      var details = el('details', 'xb-add');
      var summary = el('summary', '', text.add);
      var form = el('form', 'xb-add-form');
      var input = el('input', 'xb-input');
      input.type = 'text';
      input.maxLength = 80;
      input.id = id + '-own-' + side;
      input.autocomplete = 'off';
      var label = el('label', '', side === 'load' ? text.addLoad : text.addResource);
      label.htmlFor = input.id;
      var chosen = 'psycho';
      var areas = el('div', 'xb-areas');
      areas.setAttribute('role', 'group');
      areas.setAttribute('aria-label', text.area);
      DOMAINS.forEach(function (domain) {
        var area = el('button', 'xb-area');
        area.type = 'button';
        area.dataset.domain = domain;
        area.setAttribute('aria-pressed', String(domain === chosen));
        var dot = el('span', 'xb-dot');
        dot.dataset.domain = domain;
        area.append(dot, el('span', '', text[domain]));
        area.addEventListener('click', function () {
          chosen = domain;
          areas.querySelectorAll('button').forEach(function (other) { other.setAttribute('aria-pressed', String(other.dataset.domain === domain)); });
        });
        areas.append(area);
      });
      var add = el('button', 'xb-add-button', text.addButton);
      add.type = 'submit';
      form.append(label, input, areas, add);
      form.addEventListener('submit', function (event) {
        event.preventDefault();
        var name = input.value.trim();
        if (!name || own.length >= MAX_OWN) return;
        own.push({ id: 'c_' + Math.random().toString(36).slice(2, 10), label: name, category: side, domain: chosen, value: 2, weight: 1 });
        input.value = '';
        details.open = false;
        drawChips();
        changed();
        summary.focus();
      });
      details.append(summary, form);
      return details;
    }

    function current() {
      var out = {};
      (data.factors || []).forEach(function (factor) { if (value[factor.id] !== undefined) out[factor.id] = level(value[factor.id]); });
      if (stored._weights) out._weights = stored._weights;
      if (own.length) out._custom = own.map(function (item) { return Object.assign({}, item); });
      return out;
    }

    function draw() {
      var sides = sidesOf(data, current(), options.loc);
      var next = tilt(sides);
      var picture = figure(sides, { variant: 'phone', lang: options.lang, loadLabel: labels.load, resourceLabel: labels.resource, colors: options.colors || (options.data || {}).colors, from: angle === null ? next : angle, earlier: places });
      places = picture.places;
      drawing.replaceChildren(picture);
      angle = next;
      status.textContent = sentence(sides, options.lang);
      parts.load.count.textContent = String(sides.load.length);
      parts.resource.count.textContent = String(sides.resource.length);
      box.querySelectorAll('.xb-add').forEach(function (details) { details.hidden = own.length >= MAX_OWN; });
    }

    function changed() {
      draw();
      if (options.onChange) options.onChange(current());
    }

    drawChips();
    showSide();
    draw();
    box.headings = { load: parts.load.heading, resource: parts.resource.heading };
    return box;
  }

  root.XpedBalance = { STAGE_HEIGHT: STAGE_HEIGHT, picker: picker, MAX_OWN: MAX_OWN, DOMAINS: DOMAINS, words: words, level: level, sidesOf: sidesOf, groupSides: groupSides, tilt: tilt, sentence: sentence, byColour: byColour, colour: function (domain) { return (BALL[domain] || BALL.general)[0]; }, figure: figure };
  if (typeof module === 'object' && module.exports) module.exports = root.XpedBalance;
})(typeof window === 'undefined' ? globalThis : window);
