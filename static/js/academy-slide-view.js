/* Slides for the beamer, the presenter's second screen and the editor's beamer preview.
   Every slide is laid out on one fixed canvas of 1280 × 720 and scaled as a whole, so it
   looks the same on every screen and never scrolls. */
(function (root) {
  'use strict';

  var doc = document;
  var WIDTH = 1280;
  var HEIGHT = 720;
  var POLLS = ['mcq', 'image_choice', 'myth_fact', 'scale', 'wordcloud', 'ranking', 'reflection', 'balance_scale', 'mini_plan', 'profile_form'];
  var MEDIA = ['image', 'custom_visual', 'video', 'hotspot'];
  // Text shrinks in these steps before a slide is shown in parts. The last steps are for one block that fills a slide.
  var ZOOMS = ['100', '94', '88'];
  var LAST_ZOOMS = ['80', '72', '64'];
  // Words in a drawing smaller than this, in canvas pixels, cannot be read from the back of a room.
  var READABLE = 15;

  function el(tag, className, text) {
    var node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  var mounts = 0;
  /* Scales one canvas to the largest size that fits its host. */
  function mount(host) {
    var box = el('div', 'xp-canvas-box');
    // The page's policy has no inline styles, so the scale lives in a small sheet of its own.
    var sheet = new CSSStyleSheet();
    var id = String(++mounts);
    box.dataset.canvas = id;
    doc.adoptedStyleSheets = doc.adoptedStyleSheets.concat(sheet);
    var canvas = el('div', 'xp-canvas');
    box.append(canvas);
    host.replaceChildren(box);
    function scale() {
      var style = getComputedStyle(host);
      var width = host.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      var height = host.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
      if (width <= 0) return;
      var factor = width / WIDTH;
      // A host without a height of its own takes the height of the scaled canvas.
      if (!host.hasAttribute('data-canvas-width') && height > 0) factor = Math.min(factor, height / HEIGHT);
      sheet.replaceSync('.xp-canvas-box[data-canvas="' + id + '"]{--canvas-scale:' + factor.toFixed(4) + '}');
    }
    var observer = new ResizeObserver(scale);
    observer.observe(host);
    scale();
    return {
      canvas: canvas,
      show: function (node) { canvas.replaceChildren(node); if (node.layoutSlide) node.layoutSlide(); },
      destroy: function () {
        observer.disconnect();
        doc.adoptedStyleSheets = doc.adoptedStyleSheets.filter(function (other) { return other !== sheet; });
      },
    };
  }

  var STOP = new Set(('de het een en of in op aan als je jij jou jouw u ik wij we zij er dat dit die der die das ein eine und oder im am ' +
    'bij van voor met om te is zijn wat welk welke waar hoe wie bei von für mit zu ist sind was welche wo wie wer du dein deine sie ' +
    'ook nu heb hebt heeft goed auch jetzt hast hat').split(' '));
  function contentWords(text) {
    return new Set(String(text || '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/)
      .filter(function (word) { return word && !STOP.has(word); }));
  }
  function sameMeaning(a, b) {
    var first = contentWords(a), second = contentWords(b);
    var small = first.size <= second.size ? first : second;
    var large = small === first ? second : first;
    if (small.size < 3) return false;
    var shared = Array.from(small).filter(function (word) { return large.has(word); }).length;
    return shared / small.size >= 0.75;
  }

  /* The size of the smallest words in a drawing, as it is placed now. */
  function smallestWords(svg) {
    var view = svg.viewBox && svg.viewBox.baseVal;
    if (!view || !view.width) return Infinity;
    var sizes = Array.from(svg.querySelectorAll('text')).map(function (text) { return parseFloat(getComputedStyle(text).fontSize); })
      .filter(function (size) { return size > 0; });
    if (!sizes.length) return Infinity;
    var scale = Math.min(svg.clientWidth / view.width, svg.clientHeight / view.height);
    return Math.min.apply(null, sizes) * scale;
  }

  /* One heading per slide. "Fabel of feit: meer pijn is meer schade?" above that same statement
     becomes "Fabel of feit"; a title that only repeats the question makes way for the question. */
  function headings(title, question) {
    if (!question) return { title: title, question: '' };
    var colon = title.indexOf(':');
    if (colon > 2 && sameMeaning(title.slice(colon + 1), question)) return { title: title.slice(0, colon).trim(), question: question };
    if (title && !sameMeaning(title, question)) return { title: title, question: question };
    return { title: question, question: '' };
  }

  function create(options) {
    var uiText = options.uiText;
    var Model = root.XpedElearningModel;
    var Blocks = root.XpedElearningBlocks;

    function loc(value) { return Model.getLocalized(value, options.lang(), options.courseLang()); }
    function questionOf(block) {
      return loc(block.data.question || block.data.statement || block.data.prompt || block.data.title);
    }

    /* Horizontal bars. The same rows show the choices before the results and the counts after. */
    function barRows(entries, className) {
      var list = el(className === 'xp-rank-list' ? 'ol' : 'div', className);
      // More than four choices fit on one line each.
      if (entries.length > 4) list.classList.add('is-dense');
      var rows = entries.map(function (entry, index) {
        var row = el(className === 'xp-rank-list' ? 'li' : 'div', 'xp-bar-row');
        row.dataset.tone = String(index % 4);
        row.dataset.option = entry.id;
        var meta = el('div', 'xp-bar-meta');
        var label = el('span', 'xp-bar-label', entry.label);
        var value = el('span', 'xp-bar-val');
        meta.append(label, value);
        var bar = el('progress', 'xp-bar-progress');
        bar.setAttribute('aria-hidden', 'true');
        row.append(meta, bar);
        list.append(row);
        return { entry: entry, row: row, label: label, value: value, bar: bar };
      });
      return {
        node: list,
        rows: rows,
        set: function (item, text, amount, max) {
          item.value.textContent = text;
          item.bar.max = max || 1;
          item.bar.value = amount;
        },
      };
    }

    function choicePoll(block) {
      var entries = block.type === 'myth_fact'
        ? [
          { id: 'myth', label: uiText('presenter.myth'), isCorrect: (block.data.correctAnswer || 'myth') === 'myth' },
          { id: 'fact', label: uiText('presenter.fact'), isCorrect: block.data.correctAnswer === 'fact' },
        ]
        : (block.data.options || []).map(function (option) {
          return { id: option.id, label: loc(option.label), isCorrect: !!option.isCorrect && block.data.graded !== false };
        });
      var bars = barRows(entries, 'xp-bars');
      var explanation = el('p', 'xp-live-explanation');
      explanation.textContent = loc(block.data.explanation);
      var body = el('div', 'xp-poll-body');
      body.append(bars.node, explanation);
      return {
        node: body,
        update: function (view, agg) {
          var counts = (agg && agg.counts) || {};
          var people = (agg && agg.count) || 0;
          bars.rows.forEach(function (item) {
            var n = counts[item.entry.id] || 0;
            // With several answers allowed, a share of the participants says more than a share of the clicks.
            var percent = people ? Math.round((n / people) * 100) : 0;
            bars.set(item, view.session.resultsVisible ? n + ' (' + percent + '%)' : '', view.session.resultsVisible ? percent : 0, 100);
            item.row.classList.toggle('is-correct', !!(view.session.resultsVisible && view.session.revealCorrect && item.entry.isCorrect));
          });
          explanation.hidden = !(view.session.resultsVisible && view.session.revealCorrect && explanation.textContent);
        },
      };
    }

    /* Pictures side by side. A check-up shows the answers of the start and of now under each other. */
    function picturePoll(block) {
      var body = el('div', 'xp-poll-body xp-picture-poll');
      if (block.settings && block.settings.allowMultiple) body.append(el('p', 'xp-picture-hint', Model.ui(options.lang(), 'multipleAnswers')));
      var grid = contentBlock(Object.assign({}, block, { type: 'image_cards', data: Object.assign({}, block.data, { title: null }) }));
      grid.querySelectorAll('.xped-picture-card').forEach(function (card) {
        var results = el('div', 'xp-picture-results');
        results.append(bar(block.data.checkupOf ? 'is-start' : ''));
        if (block.data.checkupOf) results.append(bar('is-now'));
        card.append(results);
      });
      function bar(kind) {
        var row = el('div', 'xp-picture-result ' + kind);
        var progress = el('progress', 'xp-bar-progress');
        progress.max = 100;
        progress.setAttribute('aria-hidden', 'true');
        row.append(el('span', 'xp-picture-value'), progress);
        return row;
      }
      var explanation = el('p', 'xp-live-explanation', loc(block.data.explanation));
      var note = el('p', 'xp-picture-hint');
      body.append(grid, note, explanation);
      return {
        node: body,
        update: function (view, agg) {
          var shown = view.session.resultsVisible;
          var sets = block.data.checkupOf ? { 'is-start': agg && agg.baseline, 'is-now': agg } : { '': agg };
          Object.keys(sets).forEach(function (kind) {
            var set = sets[kind];
            grid.querySelectorAll('.xp-picture-result' + (kind ? '.' + kind : '')).forEach(function (row) {
              var n = (set && set.counts && set.counts[row.closest('.xped-picture-card').dataset.option]) || 0;
              var percent = set && set.count ? Math.round(n / set.count * 100) : 0;
              var label = kind === 'is-start' ? uiText('presenter.checkupStart') + ': ' : kind === 'is-now' ? uiText('presenter.checkupNow') + ': ' : '';
              row.querySelector('.xp-picture-value').textContent = !shown ? '' : set && set.count ? label + percent + '% (' + n + ')' : label + '–';
              row.querySelector('progress').value = shown ? percent : 0;
            });
          });
          grid.querySelectorAll('.xped-picture-card').forEach(function (card) {
            var option = (block.data.options || []).find(function (entry) { return entry.id === card.dataset.option; });
            card.classList.toggle('is-correct', !!(shown && view.session.revealCorrect && block.data.graded && option && option.isCorrect));
          });
          note.textContent = !shown || !block.data.checkupOf ? '' : agg && agg.baseline
            ? uiText('presenter.checkupCounts', { start: agg.baseline.count, now: (agg && agg.count) || 0 }) : uiText('presenter.checkupNoStart');
          note.hidden = !note.textContent;
          explanation.hidden = !(shown && view.session.revealCorrect && explanation.textContent);
        },
      };
    }

    /* Background questions: only totals of the group, and only when the presenter asks for them. */
    function profilePoll(block) {
      var body = el('div', 'xp-poll-body xp-profile-poll');
      var lists = (block.data.questions || []).map(function (question) {
        var box = el('section', 'xp-profile-question');
        box.append(el('h3', '', loc(question.label)));
        var bars = barRows(Model.profileOptions(block.data, question.id).map(function (option) { return { id: option.id, label: loc(option.label) }; }), 'xp-bars');
        bars.node.classList.add('is-dense');
        box.append(bars.node);
        body.append(box);
        return { id: question.id, bars: bars };
      });
      var src = Model.resolveMediaUrl(block.data.media, null, options.lang(), options.assetUrl);
      if (src) {
        var picture = el('img', 'xp-profile-picture');
        picture.alt = '';
        options.setMediaSource(picture, src);
        body.append(picture);
        body.classList.add('has-picture');
      }
      return {
        node: body,
        update: function (view, agg) {
          lists.forEach(function (list) {
            var counts = (agg && agg.questions && agg.questions[list.id]) || {};
            var most = Math.max.apply(null, Object.values(counts).concat([1]));
            list.bars.rows.forEach(function (item) {
              var n = view.session.resultsVisible ? counts[item.entry.id] || 0 : 0;
              list.bars.set(item, view.session.resultsVisible ? String(n) : '', n, most);
            });
          });
        },
      };
    }

    function scalePoll(block) {
      var min = Number(block.data.min != null ? block.data.min : 0);
      var max = Number(block.data.max != null ? block.data.max : 10);
      var body = el('div', 'xp-poll-body');
      var average = el('div', 'xp-scale-avg');
      var grid = el('div', 'xp-scale-bars');
      var columns = [];
      for (var value = min; value <= max; value++) {
        var column = el('div', 'xp-scale-col');
        var count = el('span', 'xp-scale-count');
        var bar = el('progress', 'xp-scale-progress');
        bar.setAttribute('aria-hidden', 'true');
        column.append(count, bar, el('span', 'xp-scale-tick', String(value)));
        grid.append(column);
        columns.push({ value: value, count: count, bar: bar });
      }
      var ends = el('div', 'xp-scale-ends');
      ends.append(el('span', '', Model.scaleEndLabel(min, loc(block.data.minLabel))), el('span', '', Model.scaleEndLabel(max, loc(block.data.maxLabel))));
      body.append(average, grid, ends);
      return {
        node: body,
        update: function (view, agg) {
          var shown = view.session.resultsVisible;
          var buckets = (agg && agg.buckets) || {};
          var most = Math.max.apply(null, Object.values(buckets).concat([1]));
          average.textContent = shown && agg && agg.average != null
            ? uiText('presenter.groupAverage', { value: String(agg.average).replace('.', ',') }) : '';
          columns.forEach(function (item) {
            var n = shown ? buckets[String(item.value)] || 0 : 0;
            item.count.textContent = n ? String(n) : '';
            item.bar.max = most;
            item.bar.value = n;
          });
        },
      };
    }

    function rankingPoll(block) {
      var body = el('div', 'xp-poll-body');
      return {
        node: body,
        update: function (view, agg) {
          var scores = view.session.resultsVisible ? (agg && agg.scores) || {} : {};
          var items = (block.data.items || []).slice();
          if (view.session.resultsVisible) items.sort(function (a, b) { return (scores[b.id] || 0) - (scores[a.id] || 0); });
          var bars = barRows(items.map(function (item, index) {
            return { id: item.id, label: (view.session.resultsVisible ? (index + 1) + '. ' : '') + loc(item.label) };
          }), 'xp-rank-list');
          var top = Math.max(1, scores[items[0] && items[0].id] || 1);
          bars.rows.forEach(function (item) {
            var n = scores[item.entry.id] || 0;
            bars.set(item, view.session.resultsVisible ? String(n) : '', n, top);
          });
          body.replaceChildren(bars.node);
        },
      };
    }

    function planPoll(block) {
      var bars = barRows((block.data.suggestions || []).map(function (item) { return { id: item.id, label: loc(item.label) }; }), 'xp-bars');
      var own = el('div', 'xp-custom-goals');
      var body = el('div', 'xp-poll-body');
      body.append(bars.node, own);
      return {
        node: body,
        update: function (view, agg) {
          var counts = view.session.resultsVisible ? (agg && agg.counts) || {} : {};
          var most = Math.max.apply(null, Object.values(counts).concat([1]));
          bars.rows.forEach(function (item) {
            var n = counts[item.entry.id] || 0;
            bars.set(item, view.session.resultsVisible ? String(n) : '', n, most);
          });
          own.replaceChildren.apply(own, (view.session.resultsVisible && agg && agg.customGoals || []).map(function (text) {
            return el('span', 'xp-cloud-word', text);
          }));
          own.hidden = !own.childElementCount;
        },
      };
    }

    function wordPoll() {
      var cloud = el('div', 'xp-wordcloud');
      return {
        node: cloud,
        update: function (view, agg) {
          var words = view.session.resultsVisible ? (agg && agg.words) || [] : [];
          if (!words.length) {
            cloud.replaceChildren(el('p', 'xp-live-empty', view.session.resultsVisible ? uiText('presenter.waitingForWords') : uiText('presenter.votingOpen')));
            return;
          }
          var top = Math.max(1, words[0].count || 1);
          cloud.replaceChildren.apply(cloud, words.slice(0, 28).map(function (item, index) {
            var share = item.count / top;
            var chip = el('span', 'xp-cloud-word', item.word);
            chip.dataset.weight = share > 0.75 ? '4' : share > 0.45 ? '3' : share > 0.25 ? '2' : '1';
            chip.dataset.tone = String(index % 4);
            return chip;
          }));
        },
      };
    }

    function reflectionPoll() {
      var grid = el('div', 'xp-reflection-grid');
      return {
        node: grid,
        update: function (view, agg) {
          var items = view.session.resultsVisible ? (agg && agg.items) || [] : [];
          if (!items.length) {
            grid.replaceChildren(el('p', 'xp-live-empty', view.session.resultsVisible ? uiText('presenter.waitingForAnswers') : uiText('presenter.votingOpen')));
            return;
          }
          grid.replaceChildren.apply(grid, items.map(function (item) {
            var note = el('article', 'xp-reflection-card' + (item.hidden ? ' is-hidden' : ''));
            note.append(el('p', '', item.text));
            if (options.onHideReflection) {
              var hide = el('button', 'xp-hide-reflection', item.hidden ? uiText('presenter.showCard') : uiText('presenter.hideCard'));
              hide.type = 'button';
              hide.addEventListener('click', function () { options.onHideReflection(item.id); });
              note.append(hide);
            }
            return note;
          }));
        },
      };
    }

    function levelLabel(score) {
      if (score >= 3) return uiText('presenter.levelHigh');
      return score === 2 ? uiText('presenter.levelMed') : uiText('presenter.levelLow');
    }

    function balancePoll(block) {
      var box = el('div', 'xp-balance-stage');
      var previous = null;
      var loadLabel = loc(block.data.loadLabel) || uiText('presenter.load');
      var resourceLabel = loc(block.data.resourceLabel) || uiText('presenter.resources');

      function chosenFactors(value) {
        var weights = value._weights || {};
        var chosen = [];
        (block.data.factors || []).forEach(function (factor) {
          var score = Number(value[factor.id]) || 0;
          if (score) chosen.push({ key: 'f:' + factor.id, label: loc(factor.label), domain: factor.domain || 'general', score: score,
            points: score * Number(weights[factor.id] || factor.weight || 1), load: factor.category === 'load' });
        });
        (value._custom || []).forEach(function (factor, index) {
          var score = Number(factor.value) || 0;
          if (score) chosen.push({ key: 'c:' + (factor.id || index) + ':' + (factor.label || ''), label: factor.label || '',
            domain: factor.domain || 'general', score: score, points: score * (Number(factor.weight) || 1), load: factor.category !== 'resource' });
        });
        return chosen;
      }

      function column(title, items, kind) {
        var col = el('div', 'xp-balance-col is-' + kind);
        col.append(el('h3', 'xp-balance-col-title', title));
        var list = el('ul', 'xp-balance-list');
        items.forEach(function (item) {
          var li = el('li', 'xp-balance-item' + (item.changed ? ' is-just-changed' : ''));
          li.dataset.domain = item.domain;
          li.append(el('span', 'xp-balance-item-name', item.label), el('span', 'xp-balance-item-level', levelLabel(item.score)));
          list.append(li);
        });
        col.append(list);
        return col;
      }

      return {
        node: box,
        update: function (view, agg) {
          var shown = view.session.resultsVisible;
          var spotlight = !!view.session.spotlightSessionId;
          var answer = view.spotlightAnswer;
          var items = shown && spotlight && answer && answer.blockId === block.id && answer.value ? chosenFactors(answer.value) : [];
          var scores = {};
          items.forEach(function (item) {
            scores[item.key] = item.score;
            item.changed = !!(previous && previous.scores[item.key] !== item.score);
          });
          var loads = items.filter(function (item) { return item.load; });
          var resources = items.filter(function (item) { return !item.load; });
          var sum = function (list) { return list.reduce(function (total, item) { return total + item.points; }, 0); };
          var loadScore = spotlight ? sum(loads) : (shown && agg && Number(agg.avgLoad)) || 0;
          var resourceScore = spotlight ? sum(resources) : (shown && agg && Number(agg.avgResource)) || 0;
          var diff = Math.max(-18, Math.min(18, (resourceScore - loadScore) * 1.6));
          var parts = [];
          if (spotlight) {
            var banner = el('div', 'xp-spotlight-banner');
            banner.append(el('span', 'xp-live-dot'), el('strong', '', view.spotlightNum
              ? uiText('presenter.spotlightActiveNum', { n: view.spotlightNum }) : uiText('presenter.spotlightActive')));
            parts.push(banner);
          }
          var panel = el('div', 'xp-balance-visual-panel');
          var readout = el('div', 'xp-balance-status-row');
          readout.append(
            el('span', 'xp-balance-readout is-load', loadLabel + ' ' + Math.round(loadScore)),
            el('strong', 'xp-balance-state', loadScore > resourceScore ? uiText('presenter.balanceMoreLoad')
              : resourceScore > loadScore ? uiText('presenter.balanceMoreResources') : uiText('presenter.balanceEven')),
            el('span', 'xp-balance-readout is-resource', resourceLabel + ' ' + Math.round(resourceScore)));
          var drawing = el('div', 'xp-balance-svg-wrap');
          var token = function (item) { return { domain: item.domain, score: item.points, changed: item.changed }; };
          drawing.append(Blocks.renderBalanceSvg(loadScore, resourceScore, loads.map(token), resources.map(token),
            { prevDiff: previous ? previous.diff : diff, showPanLabels: true, loadLabel: loadLabel, resLabel: resourceLabel }));
          var legend = el('div', 'xp-balance-legend');
          [['bio', uiText('presenter.domainBio')], ['psycho', uiText('presenter.domainPsycho')], ['social', uiText('presenter.domainSocial')]].forEach(function (pair) {
            var item = el('span', 'xp-balance-legend-item');
            var dot = el('span', 'xp-balance-legend-dot');
            dot.dataset.domain = pair[0];
            item.append(dot, doc.createTextNode(pair[1]));
            legend.append(item);
          });
          panel.append(readout, drawing, legend);
          parts.push(panel);
          if (items.length) {
            var cols = el('div', 'xp-balance-cols');
            cols.append(column(loadLabel, loads, 'load'), column(resourceLabel, resources, 'resource'));
            parts.push(cols);
          }
          previous = { diff: diff, scores: scores };
          box.replaceChildren.apply(box, parts);
        },
      };
    }

    var RENDERERS = {
      image_choice: picturePoll, profile_form: profilePoll,
      mcq: choicePoll, myth_fact: choicePoll, scale: scalePoll, ranking: rankingPoll, mini_plan: planPoll,
      wordcloud: wordPoll, reflection: reflectionPoll, balance_scale: balancePoll,
    };

    function pollCard(block, question) {
      var card = el('section', 'xp-live-chart-card');
      card.dataset.blockId = block.id;
      card.dataset.poll = block.type;
      var head = el('div', 'xp-live-chart-head');
      if (question) head.append(el('h2', 'xp-live-question', question));
      if (block.type === 'profile_form' && loc(block.data.intro)) head.append(el('p', 'xp-profile-intro', loc(block.data.intro)));
      var count = el('span', 'xp-vote-pill');
      head.append(count);
      var poll = RENDERERS[block.type](block);
      var status = el('p', 'xp-poll-status');
      card.append(head, poll.node, status);
      return {
        id: block.id,
        node: card,
        update: function (view) {
          var agg = view.aggregates[block.id];
          card.classList.toggle('has-results', !!view.session.resultsVisible);
          count.textContent = uiText('presenter.answersReceived', { count: (agg && agg.count) || 0 });
          poll.update(view, agg);
          status.textContent = view.session.votingLocked ? uiText('presenter.votingClosed')
            : view.session.resultsVisible || block.type === 'wordcloud' || block.type === 'reflection' ? '' : uiText('presenter.votingOpen');
        },
      };
    }

    function statCard(block) {
      var data = block.data || {};
      var card = el('div', 'xp-stat-card');
      card.dataset.tone = data.tone || 'bio';
      var bar = el('progress', 'xp-stat-bar');
      bar.max = 100;
      bar.value = Number(data.percent) || 0;
      bar.setAttribute('aria-hidden', 'true');
      card.append(el('div', 'xp-stat-value', data.value || ''), bar);
      if (loc(data.headline)) card.append(el('h2', 'xp-stat-headline', loc(data.headline)));
      if (loc(data.caption)) card.append(el('p', 'xp-stat-caption', loc(data.caption)));
      return card;
    }

    function contentBlock(block) {
      var node = Blocks.renderBlock(block, {
        lang: options.lang(), defaultLang: options.courseLang(), interactive: false, editable: false,
        assetUrl: options.assetUrl, setMediaSource: options.setMediaSource, answers: {}, onAnswer: function () {},
        combineSources: true,
      });
      // Empty optional blocks and source lists render nothing here.
      if (!node.classList) return null;
      node.classList.add('xp-stage-block');
      return node;
    }

    /* Returns the slide with: parts (how many screens it needs), showPart(i), update(view). */
    function renderSlide(slide, view) {
      var frame = el('article', 'xp-slide');
      frame.dataset.domain = slide.domain || 'general';
      frame.dataset.layout = slide.slideLayout || 'standard';
      frame.dataset.align = slide.titleAlign || 'left';
      frame.dataset.ratio = slide.slideRatio || 'even';
      var blocks = slide.blocks || [];
      var polls = [];
      var firstPoll = blocks.find(function (block) { return POLLS.includes(block.type); });
      var texts = headings(loc(slide.title), firstPoll ? questionOf(firstPoll) : '');

      var header = el('header', 'xp-slide-header');
      if (texts.title) header.append(el('h1', 'xp-slide-title', texts.title));
      var partLabel = el('span', 'xp-slide-part');
      partLabel.hidden = true;
      header.append(partLabel);
      frame.append(header);

      var content = el('div', 'xp-slide-content');
      var items = [];
      blocks.forEach(function (block) {
        var node;
        if (POLLS.includes(block.type)) {
          var poll = pollCard(block, block === firstPoll ? texts.question : questionOf(block));
          polls.push(poll);
          node = poll.node;
        } else node = block.type === 'stat_highlight' ? statCard(block) : contentBlock(block);
        if (!node) return;
        node.dataset.kind = POLLS.includes(block.type) ? 'poll' : MEDIA.includes(block.type) ? 'media' : 'text';
        if (node.classList.contains('is-freeform-image')) node.dataset.kind = 'free';
        items.push({ id: block.id, node: node });
      });
      frame.append(content);

      var sources = el('div', 'xp-stage-sources');
      sources.append(Blocks.renderStepSources(blocks, { lang: options.lang(), defaultLang: options.courseLang() }));
      if (sources.childElementCount) frame.append(sources);

      var free = items.filter(function (item) { return item.node.dataset.kind === 'free'; });
      var flow = items.filter(function (item) { return item.node.dataset.kind !== 'free'; });
      free.forEach(function (item) { frame.append(item.node); });

      function place(shown) {
        var split = frame.dataset.layout === 'hero-split' && shown.length > 1;
        var media = shown.filter(function (item) { return item.node.dataset.kind === 'media'; });
        var other = shown.filter(function (item) { return item.node.dataset.kind !== 'media'; });
        // A picture beside the text. Without pictures the blocks are shared over both columns.
        if (split && (!media.length || !other.length)) {
          media = shown.slice(Math.ceil(shown.length / 2));
          other = shown.slice(0, Math.ceil(shown.length / 2));
        }
        var columns = split ? (shown[0] === media[0] ? [media, other] : [other, media]) : [shown];
        content.replaceChildren.apply(content, columns.map(function (list) {
          var column = el('div', 'xp-slide-column');
          if (split && list === media) column.classList.add('is-media');
          column.append.apply(column, list.map(function (item) { return item.node; }));
          return column;
        }));
        content.dataset.columns = String(columns.length);
      }
      // A drawing beside text can end up too small to read. Alone on the slide it gets all the room there is.
      function crowdsDrawing() {
        return Array.from(content.querySelectorAll('svg.xped-custom-svg-art')).some(function (svg) { return smallestWords(svg) < READABLE; });
      }
      function overflows() {
        return Array.from(content.querySelectorAll('.xp-slide-column, .xp-live-chart-card:not([data-poll="reflection"]), .xp-picture-poll, .xp-picture-poll > .xp-stage-block, .xped-picture-card'))
          .some(function (box) { return box.scrollHeight > box.clientHeight + 2; });
      }
      // Returns the zoom at which these blocks fit, or '' when they do not.
      function fits(shown, zooms) {
        place(shown);
        content.dataset.zoom = zooms[0];
        if (shown.length > 1 && crowdsDrawing()) return '';
        for (var i = 0; i < zooms.length; i++) {
          content.dataset.zoom = zooms[i];
          if (!overflows()) return zooms[i];
        }
        return '';
      }

      var parts = [];
      var part = 0;
      function showPart(index) {
        part = Math.max(0, Math.min(parts.length - 1, index));
        var current = parts[part];
        place(current.items);
        content.dataset.zoom = current.zoom;
        frame.dataset.parts = String(parts.length);
        partLabel.hidden = parts.length < 2;
        partLabel.textContent = parts.length > 1 ? uiText('presenter.partOf', { n: part + 1, total: parts.length }) : '';
      }
      /* Runs once the slide is on a canvas, because it measures. */
      function layoutSlide() {
        frame.dataset.measuring = '';
        var zoom = fits(flow, ZOOMS);
        if (zoom || flow.length < 2) parts = [{ items: flow, zoom: zoom || fits(flow, LAST_ZOOMS) || LAST_ZOOMS[LAST_ZOOMS.length - 1] }];
        else {
          parts = [];
          var current = [];
          flow.forEach(function (item) {
            if (current.length && !fits(current.concat(item), ZOOMS)) {
              parts.push(current);
              current = [];
            }
            current.push(item);
          });
          parts.push(current);
          parts = parts.map(function (list) {
            return { items: list, zoom: fits(list, ZOOMS.concat(LAST_ZOOMS)) || LAST_ZOOMS[LAST_ZOOMS.length - 1] };
          });
        }
        delete frame.dataset.measuring;
        showPart(part);
      }

      frame.layoutSlide = layoutSlide;
      frame.partCount = function () { return Math.max(1, parts.length); };
      frame.partIds = function () { return parts.map(function (entry) { return entry.items.map(function (item) { return item.id; }); }); };
      frame.currentPart = function () { return part; };
      frame.showPart = showPart;
      frame.updatePolls = function (next) {
        polls.forEach(function (poll) { poll.update(next); });
        // New answers can make a card taller; it still has to fit.
        if (frame.isConnected && parts.length) {
          var entry = parts[part];
          if (polls.some(function (poll) { return poll.node.isConnected; })) {
            var again = ZOOMS.concat(LAST_ZOOMS).find(function (zoom) { content.dataset.zoom = zoom; return !overflows(); });
            entry.zoom = again || LAST_ZOOMS[LAST_ZOOMS.length - 1];
            content.dataset.zoom = entry.zoom;
          }
        }
      };
      polls.forEach(function (poll) { poll.update(view); });
      return frame;
    }

    return { renderSlide: renderSlide, loc: loc };
  }

  root.XpedSlideView = { create: create, mount: mount, headings: headings, WIDTH: WIDTH, HEIGHT: HEIGHT };
})(window);
