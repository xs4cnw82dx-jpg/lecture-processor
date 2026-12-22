/* What people take home: short picture cards of one fixed size for the photo album, and a complete page for paper or PDF.
   Shared by the self-paced player and the live phone. */
(function (root) {
  'use strict';

  var el = root.Xped.dom.el;
  // Keep the A4 layout out of the participant's initial join request.
  const printStyle = root.document?.body?.dataset?.printStyles;
  if (printStyle && !document.getElementById('xs-print-styles')) {
    const sheet = el('link');
    sheet.id = 'xs-print-styles';
    sheet.rel = 'stylesheet';
    sheet.media = 'print';
    sheet.href = printStyle;
    document.head.append(sheet);
  }

  var WIDTH = 1080;
  var HEIGHT = 1350;
  var LEFT = 64;
  var ROOM = WIDTH - LEFT * 2;
  var TOP = 342;
  var BOTTOM = 1236;
  var INK = '#1e3342', NAVY = '#062940', LINE = '#e5e1d8';
  var CARD_GROUND = '#faf8f4';
  var HANDLE = '@xpeditie.pijn';
  // The drawing of a card or the paper page when the start page has none of its own.
  var DRAWING = '/static/images/xped/xped-jan.png';
  // Instagram's own glyph, used as Meta's brand guidelines allow: as it is, square, with room around it, next to the account name.
  var GLYPH = { link: '/static/images/social/instagram-glyph-128.png', card: '/static/images/social/instagram-glyph-256.png' };
  // A code to scan is at least this many pixels across on the 1080 pixel card.
  var QR_SIZE = 176;
  // Only the short code of a post: it can never lead anywhere but to that post.
  var POST = /^[A-Za-z0-9_-]{5,64}$/;
  // A picture card holds this many posts; more continue on the next card.
  var TIPS_PER_CARD = 3;
  function postsOf(balance) {
    return ((balance && balance.tips) || []).filter(function (tip) { return tip && POST.test(String(tip.post || '')); });
  }

  var catalogue = {};
  // The words come from the Academy's catalogue (locales/academy, "takeHome."): in the page's language on the
  // player and the live phone, and in every course language in the editor's preview.
  function words(lang) {
    var i18n = root.Xped.i18n;
    var wanted = String(lang || 'nl').slice(0, 2);
    // A language the page has no words for shows the page's own.
    var code = i18n.has('takeHome.points', wanted) ? wanted : i18n.language;
    if (catalogue[code]) return catalogue[code];
    var uiText = function (key) { return i18n.tIn(code, key); };
    catalogue[code] = {
      points: uiText('takeHome.points'), balance: uiText('takeHome.balance'), plan: uiText('takeHome.plan'), plans: uiText('takeHome.plans'),
      help: uiText('takeHome.help'), answers: uiText('takeHome.answers'), sources: uiText('takeHome.sources'),
      save: uiText('takeHome.save'), more: uiText('takeHome.more'), pdf: uiText('takeHome.pdf'), making: uiText('takeHome.making'),
      downloadZip: uiText('takeHome.downloadZip'), makingZip: uiText('takeHome.makingZip'),
      zipStarted: uiText('takeHome.zipStarted'), downloadFailed: uiText('takeHome.downloadFailed'),
      pick: uiText('takeHome.pick'), failed: uiText('takeHome.failed'), saved: uiText('takeHome.saved'), downloaded: uiText('takeHome.downloaded'),
      cardOf: uiText('takeHome.cardOf'), keep: uiText('takeHome.keep'), swipe: uiText('takeHome.swipe'), how: uiText('takeHome.how'),
      steps: [uiText('takeHome.step1'), uiText('takeHome.step2'), uiText('takeHome.step3')],
      hold: uiText('takeHome.hold'), inApp: uiText('takeHome.inApp'), pdfHow: uiText('takeHome.pdfHow'),
    };
    return catalogue[code];
  }
  function fill(text, values) { return text.replace(/\{(\w+)\}/g, function (_, key) { return values[key]; }); }
  // The author's own title for a card, or the standard one.
  function titleOf(content, key) { return (content.titles && content.titles[key]) || words(content.lang)[key]; }
  function today(lang) {
    return new Date().toLocaleDateString(lang === 'de' ? 'de-DE' : lang === 'en' ? 'en-GB' : 'nl-NL', { day: 'numeric', month: 'long', year: 'numeric' });
  }
  function bold(size) { return '700 ' + size + 'px Nohemi, "General Sans", system-ui, sans-serif'; }
  function plain(size) { return '400 ' + size + 'px "General Sans", system-ui, sans-serif'; }
  function sideHeading(size) { return '700 ' + size + 'px "General Sans", system-ui, sans-serif'; }

  function clippedRuns(spans, start, length) {
    return spans?.filter(run => run.end > start && run.start < start + length)
      .map(run => ({ start: Math.max(run.start - start, 0), end: Math.min(run.end - start, length), style: run.style }));
  }

  // Measure the exact runs we will draw. Offsets stay in the original text so
  // emphasis can cross both a line break and a split inside a long word.
  function layoutLines(ctx, text, width, font, spans) {
    const source = String(text || '');
    const lines = [];
    if (!spans?.length) ctx.font = font;
    function measure(from, to, hyphen = false) {
      const label = source.slice(from, to).replace(/\s+/g, ' ');
      const line = { label, hyphen, font, width: 0 };
      if (!spans?.length) {
        line.width = ctx.measureText(label + (hyphen ? '-' : '')).width;
        return line;
      }
      const runs = line.runs = [];
      let at = from;
      function part(end, style = 0) {
        if (end <= at) return;
        const face = (style & 2 && !font.includes('italic') ? 'italic ' : '') + (style & 1 ? font.replace('400 ', '700 ') : font);
        const value = source.slice(at, end).replace(/\s+/g, ' ') + (end === to && hyphen ? '-' : '');
        ctx.font = face;
        const advance = ctx.measureText(value).width;
        runs.push({ value, face, x: line.width, advance, underline: style & 4, extraBold: (style & 1) && font.includes('700 ') });
        line.width += advance;
        at = end;
      }
      for (const { start, end, style } of spans) {
        if (start >= to) break;
        if (end <= at) continue;
        part(start);
        part(Math.min(end, to), style);
      }
      part(to);
      return line;
    }
    let line, start;
    for (const word of source.matchAll(/\S+/g)) {
      const end = word.index + word[0].length;
      if (line) {
        const next = measure(start, end);
        if (next.width <= width) { line = next; continue; }
        lines.push(line);
      }
      start = word.index;
      line = measure(start, end);
      while (line.width > width) {
        // Find each break without measuring every prefix or splitting a character in half.
        const chars = Array.from(source.slice(start, end));
        if (chars.length === 1) break;
        const cut = count => start + chars.slice(0, count).join('').length;
        let fits = 1, high = chars.length - 1;
        while (fits < high) {
          const mid = Math.ceil((fits + high) / 2);
          if (measure(start, cut(mid), true).width <= width) fits = mid;
          else high = mid - 1;
        }
        const stop = cut(fits);
        lines.push(measure(start, stop, true));
        start = stop;
        line = measure(start, end);
      }
    }
    if (line) lines.push(line);
    return lines;
  }
  function wrap(ctx, text, width) {
    return layoutLines(ctx, text, width, ctx.font).map(line => line.label + (line.hyphen ? '-' : ''));
  }
  function drawLine(ctx, line, x, baseline) {
    if (!line.runs) {
      ctx.font = line.font;
      ctx.fillText(line.label + (line.hyphen ? '-' : ''), x, baseline);
      return;
    }
    for (const run of line.runs) {
      ctx.font = run.face;
      ctx.fillText(run.value, x + run.x, baseline);
      if (run.extraBold) {
        // A help name or question is bold already. Match the extra weight on paper.
        ctx.strokeStyle = ctx.fillStyle;
        ctx.lineWidth = 1;
        ctx.strokeText(run.value, x + run.x, baseline);
      }
      if (run.underline) ctx.fillRect(x + run.x, baseline + 5, run.advance, 3);
    }
  }

  // Measure before drawing. Keep a step together where possible, then break
  // between complete question/answer pairs. A very long pair may fill several cards.
  function planLayout(items) {
    const pen = document.createElement('canvas').getContext('2d');
    const sheets = [];
    const padding = 26, leading = 52;
    const limit = BOTTOM - TOP - 2 * padding;
    const styles = {
      action: { font: bold(42), indent: 98, color: NAVY },
      prompt: { font: 'italic ' + plain(40), indent: 36, color: '#365369', gap: 26 },
      answer: { font: plain(40), indent: 92, color: INK, gap: 2 },
      plain: { font: plain(38), indent: 92, color: INK },
    };
    function lines(text, typography, spans) {
      let offset = 0;
      return String(text || '').split('\n').flatMap(paragraph => {
        const runs = clippedRuns(spans, offset, paragraph.length);
        offset += paragraph.length + 1;
        const rows = layoutLines(pen, paragraph, ROOM - typography.indent - 36, typography.font, runs);
        return rows.map((row, i) => ({ ...row, typography, start: i === 0 }));
      });
    }
    const height = rows => rows.reduce((h, row) => h + leading + (h && row.start ? row.typography.gap || 0 : 0), 0);
    let y = TOP;
    function place(rows) {
      if (!rows.length) return;
      const high = Math.max(112, height(rows) + padding * 2);
      if (!sheets.length || y + high > BOTTOM) {
        sheets.push([]);
        y = TOP;
      }
      let top = y + (high - height(rows)) / 2;
      const block = { y, high, rows: [] };
      for (const [i, row] of rows.entries()) {
        if (i && row.start) top += row.typography.gap || 0;
        block.rows.push({ ...row, baseline: top + leading * .76 });
        top += leading;
      }
      sheets.at(-1).push(block);
      y += high + 20;
    }

    for (const item of items) {
      // Older live sessions stored whole lines with no question boundaries.
      const legacy = typeof item === 'string';
      const [action, ...other] = legacy ? item.split('\n') : [item.action];
      const header = lines(action, legacy && !other.length ? styles.plain : styles.action, item.actionRuns);
      const pairs = legacy ? other.map(text => lines(text, styles.plain)) : item.details.map(detail => {
        const reply = lines(detail.answer, styles.answer);
        if (reply.length) reply[0].bullet = true;
        return lines(detail.prompt, styles.prompt, detail.promptRuns).concat(reply);
      });
      if (!pairs.length) pairs.push([]);
      pairs[0] = header.concat(pairs[0]);
      if (pairs[0].length) pairs[0][0].check = true;
      let rows = [];
      for (const pair of pairs) {
        if (height(rows.concat(pair)) > limit && rows.length) {
          place(rows);
          // Repeat a short action for context without adding another checkbox.
          rows = !legacy && header.length <= 2 && height(header.concat(pair)) <= limit
            ? header.map(row => ({ ...row, check: false })) : [];
        }
        while (height(pair) > limit) {
          let end = Math.floor(limit / leading);
          while (height(pair.slice(0, end)) > limit) end--;
          // Carry the end of the question over with the start of its answer.
          const answerAt = pair.findIndex(row => row.bullet);
          if (answerAt >= end - 1) end = Math.min(end, answerAt - 2);
          if (pair.length === end + 1 && end > 2) end--;
          place(pair.splice(0, end));
        }
        rows.push(...pair);
      }
      place(rows);
    }
    return sheets;
  }

  // Fit the names to the space beneath the scale, allowing a little extra air between
  // items on the shorter side without spreading a short list across the whole card.
  function balanceLayout(ctx, columns, titles, width, available) {
    for (var size = 38; size >= 30; size -= 2) {
      var space = 42 - (38 - size) * 3;
      var heading = size + 10;
      var height;
      do {
        ctx.font = sideHeading(heading);
        columns.forEach(function (col) { col.title = wrap(ctx, titles[col.side], width); });
        height = Math.max(columns[0].title.length, columns[1].title.length);
        if (height <= 2 || heading <= 26) break;
        heading -= 2;
      } while (true);
      var header = space + height * (heading + 6) + Math.round(size * 1.4);
      var leading = size + 6, indent = Math.round(size * 1.4);
      var minGap = size - 24;
      ctx.font = plain(size);
      columns.forEach(function (col) {
        col.lines = 0;
        col.rows = col.items.map(function (item) {
          var lines = wrap(ctx, item.label, width - indent);
          col.lines += lines.length;
          return { item: item, lines: lines };
        });
      });
      var room = available - header;
      function longest(gap) {
        return Math.max.apply(null, columns.map(function (col) {
          return col.lines * leading + Math.max(0, col.rows.length - 1) * gap;
        }));
      }
      if (longest(minGap) > room && size > 30) continue;
      var target = Math.min(room, longest(24));
      columns.forEach(function (col) {
        var gap = Math.floor((target - col.lines * leading) / Math.max(1, col.rows.length - 1));
        col.gap = Math.max(minGap, Math.min(44, gap));
      });
      return { size: size, heading: heading, leading: leading, indent: indent, space: space, header: header };
    }
  }

  function panel(ctx, x, y, w, h, color) {
    ctx.beginPath();
    ctx.moveTo(x + 24, y);
    ctx.arcTo(x + w, y, x + w, y + h, 24);
    ctx.arcTo(x + w, y + h, x, y + h, 24);
    ctx.arcTo(x, y + h, x, y, 24);
    ctx.arcTo(x, y, x + w, y, 24);
    ctx.closePath();
    ctx.fillStyle = color || '#ffffff';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = LINE;
    ctx.stroke();
  }

  function image(src) {
    if (!src) return Promise.resolve(null);
    return new Promise(function (resolve) {
      var picture = new Image();
      // The text and answers are useful even when an illustration never loads.
      var timeout = setTimeout(function () {
        picture.removeAttribute('src');
        finish(null);
      }, 3000);
      function finish(result) {
        clearTimeout(timeout);
        picture.onload = picture.onerror = null;
        resolve(result);
      }
      picture.onload = function () { finish(picture); };
      picture.onerror = function () { finish(null); };
      picture.src = src;
    });
  }

  function loadScript(src, timeout) {
    return new Promise(function (resolve, reject) {
      var script = document.createElement('script');
      var timer = timeout && setTimeout(fail, timeout);
      function fail() {
        clearTimeout(timer);
        script.remove();
        reject(new Error('Script unavailable'));
      }
      script.onload = function () { clearTimeout(timer); resolve(); };
      script.onerror = fail;
      if (!src) { fail(); return; }
      script.src = src;
      document.head.append(script);
    });
  }

  /* The QR maker is only fetched when a card has tips. A blocked or slow script never stops the cards:
     after five seconds they are made with the address instead of a code. */
  var qrScripts = null;
  function qrMaker() {
    var ready = function () { return root.qrcode && root.XpedElearningQR && root.XpedElearningQR.matrix ? root.XpedElearningQR : null; };
    if (ready()) return Promise.resolve(ready());
    // The scripts are asked for once; a card made after a slow start waits for the same request.
    if (!qrScripts) {
      var paths = document.body.dataset;
      qrScripts = (root.qrcode ? Promise.resolve() : loadScript(paths.qrSrc || '/static/js/vendor/qrcode-generator-2.0.4/qrcode.min.js'))
        .then(function () { return ready() || loadScript(paths.qrHelperSrc || '/static/js/elearning-qr.js'); }).then(ready)
        // A script that could not load may be asked for again by the next card.
        .catch(function () { qrScripts = null; return null; });
    }
    return Promise.race([qrScripts, new Promise(function (resolve) { setTimeout(resolve, 5000, null); })]);
  }

  // The editor displays just the first picture of each kind. Only reuse a picture when its
  // content, language, date and position in the complete set of pages are still the same.
  function previewKeys(content, date) {
    function key(heading, value) { return JSON.stringify([content.lang, date, content.title, heading, value]); }
    return {
      points: key(titleOf(content, 'points'), [content.points, content.pointRuns, content.pointColors, content.picture]),
      balance: key(titleOf(content, 'balance'), [content.balances, root.XpedBalance?.categories?.()]),
      plan: key([titleOf(content, 'plan'), titleOf(content, 'plans')], content.plan),
      help: key(titleOf(content, 'help'), [content.help, content.note, content.noteRuns]),
      answers: key(titleOf(content, 'answers'), content.answers),
    };
  }

  async function makeCards(given, preview) {
    var content = complete(given);
    var date = 'xped.academy · ' + today(content.lang);
    var keys = preview && previewKeys(content, date);
    var previous = preview && preview.previous;
    if (previous && previous.length === Object.keys(keys).length &&
        previous.every(function (card) { return card.key === keys[card.kind]; })) return previous;

    // Reuse the editor's static artwork, including requests already in progress. Never retain
    // participant pictures, generated scales or a failed load.
    var reusable = true;
    function artwork(src) {
      if (!preview || !src || src === content.picture) return image(src);
      if (!preview.art.has(src)) {
        preview.art.set(src, image(src).then(function (picture) {
          if (!picture) preview.art.delete(src);
          return picture;
        }));
      }
      return preview.art.get(src).then(function (picture) {
        if (!picture) reusable = false;
        return picture;
      });
    }
    // The logo with light letters for the navy bar at the top of each card.
    var [logo, pointsArt, helpArt, answersArt] = await Promise.all([
      artwork(String(content.lang || '').slice(0, 2) === 'de' ? '/static/images/xped/logo_de.svg' : '/static/images/xped/logo_nl.svg'),
      artwork(content.points.length && (content.picture || DRAWING)),
      artwork((content.help.length || content.note) && '/static/images/xped/gesprek.png'),
      artwork(content.answers.length && '/static/images/xped/xped-esther.png'),
      document.fonts && document.fonts.load && Promise.all([
        document.fonts.load('700 40px Nohemi'), document.fonts.load('400 38px "General Sans"'),
        document.fonts.load('700 36px "General Sans"'),
      ]).catch(function () { reusable = false; }),
    ]);
    var pages = [];
    var ctx;
    var title = function (key) { return titleOf(content, key); };

    function page(heading, kind, queued = false) {
      var canvas = document.createElement('canvas');
      canvas.width = WIDTH;
      canvas.height = HEIGHT;
      ctx = canvas.getContext('2d');
      ctx.textBaseline = 'alphabetic';
      ctx.fillStyle = CARD_GROUND;
      ctx.fillRect(0, 0, WIDTH, HEIGHT);
      ctx.fillStyle = NAVY;
      ctx.fillRect(0, 0, WIDTH, 168);
      ctx.fillStyle = '#1fe4a9';
      ctx.fillRect(0, 168, WIDTH, 10);
      var logoWidth = logo ? 68 * logo.naturalWidth / logo.naturalHeight : 0;
      if (logo) ctx.drawImage(logo, LEFT, 50, logoWidth, 68);
      var size = 40, room = ROOM - logoWidth - 48, lines;
      do {
        ctx.font = bold(size);
        lines = wrap(ctx, content.title, room);
        size -= 2;
      } while (lines.length > 3 && size > 22);
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'right';
      lines.forEach(function (line, index) { ctx.fillText(line, WIDTH - LEFT, 84 + size * 0.38 + (index - (lines.length - 1) / 2) * (size + 6)); });
      ctx.textAlign = 'left';
      ctx.fillStyle = NAVY;
      ctx.font = bold(58);
      for (var large = 56; ctx.measureText(heading).width > ROOM && large > 30; large -= 2) ctx.font = bold(large);
      ctx.fillText(heading, LEFT, 278);
      ctx.fillStyle = '#007acc';
      ctx.fillRect(LEFT, 302, 96, 8);
      var made = { heading: heading, kind: kind, canvas: canvas, ctx: ctx, y: TOP, text: [] };
      if (!queued) pages.push(made);
      return made;
    }

    // Keep an entry together when it fits a card. Longer answers continue in measured lines on the next one.
    function flow(kind, heading, entries, art) {
      var current = page(heading, kind);
      var lineHeight = 50, padding = 28;
      var capacity = Math.floor((BOTTOM - TOP - 2 * padding) / lineHeight);
      entries.forEach(function (entry) {
        var indent = entry.mark ? 92 : 36;
        var lines = [];
        function add(text, font, color, spans) {
          if (!text) return;
          const rows = layoutLines(ctx, text, ROOM - indent - 36, font, spans);
          for (const row of rows) lines.push({ ...row, color });
        }
        add(entry.title, bold(40), NAVY, entry.titleRuns);
        add(entry.text, plain(38), INK, entry.textRuns);
        add(entry.strong, bold(38), '#005b99');
        for (var start = 0; start < lines.length; start += capacity) {
          var piece = lines.slice(start, start + capacity);
          var height = Math.max(piece.length * lineHeight + 2 * padding, entry.mark ? 112 : 0);
          if (current.y + height > BOTTOM) current = page(heading, kind);
          panel(ctx, LEFT, current.y, ROOM, height);
          if (!start && entry.mark) entry.mark(LEFT + 46, current.y + height / 2);
          var at = current.y + (height - piece.length * lineHeight) / 2;
          piece.forEach(function (line) {
            ctx.fillStyle = line.color;
            drawLine(ctx, line, LEFT + indent, at + lineHeight * 0.76);
            at += lineHeight;
          });
          current.y += height + 20;
          var words = lines.length > capacity ? [piece.map((line, i) => (i && !piece[i - 1].hyphen ? ' ' : '') + line.label).join('')]
            : [entry.title, entry.text, entry.strong].filter(Boolean).map(function (text) { return /[.!?]$/.test(text) ? text : text + '.'; });
          current.text.push(words.join(' '));
        }
      });
      decorate(current, art);
    }

    // One picture fills the room that is left, never cut off.
    function decorate(made, art) {
      var space = BOTTOM - made.y - 10;
      if (!art || space < 220) return;
      var scale = Math.min(ROOM / art.naturalWidth, Math.min(space, 470) / art.naturalHeight);
      made.ctx.drawImage(art, (WIDTH - art.naturalWidth * scale) / 2, BOTTOM - art.naturalHeight * scale, art.naturalWidth * scale, art.naturalHeight * scale);
    }

    function badge(color, number) {
      return function (x, y) {
        ctx.beginPath();
        ctx.arc(x, y, 26, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.fill();
        if (luminance(channels(color)) > 0.8) {
          ctx.strokeStyle = LINE;
          ctx.lineWidth = 2;
          ctx.stroke();
        }
        ctx.fillStyle = pointInk(color);
        ctx.font = bold(30);
        ctx.textAlign = 'center';
        ctx.fillText(number, x, y + 11);
        ctx.textAlign = 'left';
      };
    }
    function drawSteps(heading, blocks) {
      const current = page(heading, 'plan', true);
      for (const { y, high, rows } of blocks) {
        panel(ctx, LEFT, y, ROOM, high);
        let text = '';
        for (const [index, row] of rows.entries()) {
          const { label, typography, baseline, start, check, bullet } = row;
          if (check) {
            ctx.lineWidth = 5;
            ctx.strokeStyle = NAVY;
            ctx.strokeRect(LEFT + 32, baseline - 36, 42, 42);
          }
          if (bullet) {
            ctx.beginPath();
            ctx.arc(LEFT + 60, baseline - 13, 7, 0, Math.PI * 2);
            ctx.fillStyle = '#007acc';
            ctx.fill();
          }
          ctx.fillStyle = typography.color;
          drawLine(ctx, row, LEFT + typography.indent, baseline);
          if (text) text += start ? '\n' : rows[index - 1].hyphen ? '' : ' ';
          text += (bullet ? '  • ' : '') + label;
        }
        current.text.push(text);
      }
      return current;
    }

    if (content.points.length) {
      flow('points', title('points'), content.points.map(function (point, index) {
        return { text: point, textRuns: content.pointRuns?.[index], mark: badge(pointColor(content.pointColors?.[index]), String(index + 1)) };
      }), pointsArt);
    }
    for (var balance of content.balances) await balancePages(balance);
    if (content.plan) {
      const heading = content.plan.heading || title(content.plan.items.length > 1 ? 'plans' : 'plan');
      for (const steps of planLayout(content.plan.items)) pages.push({ kind: 'plan', heading, steps });
    }
    if (content.help.length || content.note) {
      var contacts = content.help.map(item => ({
        title: item.name, titleRuns: item.nameRuns, text: item.detail, textRuns: item.detailRuns, strong: item.contact,
      }));
      if (content.note) contacts.push({ text: content.note, textRuns: content.noteRuns });
      flow('help', title('help'), contacts, helpArt);
    }
    if (content.answers.length) {
      flow('answers', title('answers'), content.answers.map(function (entry) {
        return { title: entry.heading, titleRuns: entry.headingRuns, text: entry.items.join(' · ') };
      }), answersArt);
    }

    // The scale with all names below it; names that do not fit any more get a card of their own.
    async function balancePages(balance) {
      var Balance = root.XpedBalance;
      var sides = balance.sides;
      var titles = balance.titles;
      var figure = Balance.figure(sides, { variant: 'scale', lang: content.lang, colors: balance.colors, otherColor: balance.otherColor });
      var drawing = await image('data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(figure)));
      if (!drawing) reusable = false;
      var column = ROOM / 2 - 28;
      var tint = Balance.sideColours(balance.colors);
      var current = page(title('balance'), 'balance');
      var top = TOP;
      if (drawing) {
        var high = 326;
        var across = high * drawing.naturalWidth / drawing.naturalHeight;
        panel(ctx, LEFT, top, ROOM, high, '#082f4a');
        ctx.drawImage(drawing, (WIDTH - across) / 2, top, across, high);
        top += high;
      }

      // Choose one type size for both columns. At the smallest readable size, continue on
      // another card. The same headings and line breaks carry over to the next picture.
      var columns = ['load', 'resource'].map(function (side, index) {
        return { side: side, x: LEFT + index * (ROOM - column), items: Balance.byColour(sides[side]) };
      });
      var layout = balanceLayout(ctx, columns, titles, column, BOTTOM - top);
      var capacity = Math.floor((BOTTOM - TOP - layout.header) / layout.leading);
      do {
        var firstLine = top + layout.header;
        var rule = firstLine - layout.size;
        var end = rule;
        columns.forEach(function (col) {
          ctx.font = sideHeading(layout.heading);
          ctx.fillStyle = NAVY;
          col.title.forEach(function (line, i) {
            ctx.fillText(line, col.x, rule - layout.size * 0.72 - (col.title.length - 1 - i) * (layout.heading + 6));
          });
          ctx.fillStyle = tint[col.side + 'Text'];
          ctx.fillRect(col.x, rule, 120, 4);

          var labels = [], at = firstLine;
          ctx.font = plain(layout.size);
          while (col.rows.length) {
            var row = col.rows[0];
            var room = Math.floor((BOTTOM - at) / layout.leading);
            // Start the first item under the scale even when it needs another page.
            // Keep later items together if they fit in a fresh column.
            if (room <= 0 || (labels.length && row.lines.length > room && row.lines.length <= capacity)) break;
            var baseline = at + layout.size * 0.88;
            if (!row.continued) {
              var radius = layout.size * 0.42 * figure.ballSize(col.side, row.item);
              var group = Balance.groupFor(row.item);
              var cx = col.x + layout.size * 0.44, cy = baseline - layout.size * 0.33;
              ctx.beginPath();
              ctx.arc(cx, cy, radius, 0, Math.PI * 2);
              ctx.fillStyle = Balance.colour(group, balance.otherColor);
              ctx.fill();
              if (Balance.ringed(group, balance.otherColor)) {
                ctx.beginPath();
                ctx.arc(cx, cy, radius * 0.55, 0, Math.PI * 2);
                ctx.lineWidth = Math.min(3, radius * 0.3);
                ctx.strokeStyle = '#ffffff';
                ctx.stroke();
              }
            }
            var piece = row.lines.splice(0, room);
            ctx.fillStyle = NAVY;
            piece.forEach(function (line, i) {
              ctx.fillText(line, col.x + layout.indent, baseline + i * layout.leading);
            });
            labels.push(!row.continued && !row.lines.length ? row.item.label : piece.join(' '));
            at += piece.length * layout.leading;
            end = Math.max(end, at);
            if (row.lines.length) { row.continued = true; break; }
            col.rows.shift();
            at += col.gap;
          }
          if (labels.length) current.text.push(titles[col.side] + ': ' + labels.join(', '));
        });
        ctx.fillStyle = LINE;
        ctx.fillRect(WIDTH / 2 - 1, top + layout.space + 8, 2, end - top - layout.space);
        if (!columns.some(function (col) { return col.rows.length; })) break;
        current = page(title('balance'), 'balance');
        top = TOP;
      } while (true);
      await tipPage(postsOf(balance));
    }

    /* Posts on Instagram for what counts a lot, on cards of their own with at most three each: the glyph, the
       account, the title of the post and a code to scan. Without a code the address of the post stands there instead. */
    async function tipPage(all) {
      if (!all.length) return;
      // These follow the scale and are never the preview. Keep their dots without requesting QR codes.
      if (preview) {
        for (var i = 0; i < all.length; i += TIPS_PER_CARD) pages.push(null);
        return;
      }
      var text = root.XpedBalance.words(content.lang);
      var maker = await qrMaker();
      var glyph = await image(GLYPH.card);
      for (var first = 0; first < all.length; first += TIPS_PER_CARD) tipCard(all.slice(first, first + TIPS_PER_CARD), text, maker, glyph);
    }
    function tipCard(tips, text, maker, glyph) {
      var current = page(tips[0].heading || text.tipsTitle, 'balance');
      var codes = tips.map(function (tip) {
        try { return maker ? maker.matrix('https://www.instagram.com/p/' + tip.post + '/') : null; } catch (_) { return null; }
      });
      ctx.font = plain(30);
      var footer = codes.some(Boolean) ? wrap(ctx, text.qrFooter, ROOM) : [];
      var footerHeight = footer.length * 42 + (footer.length ? 20 : 0);
      // Each row may use its share of the card. Its code is as large as that allows, at most 320 pixels and at
      // least QR_SIZE, always in whole pixels per module so every square is sharp.
      var share = Math.floor((BOTTOM - TOP - footerHeight) / tips.length);
      var rows = tips.map(function (tip, index) {
        var cells = codes[index];
        var count = cells ? cells.length : 0;
        var unit = count ? Math.max(Math.ceil(QR_SIZE / count), Math.min(Math.floor(320 / count), Math.floor(share / (count + 8)))) : 0;
        var quiet = unit * 4;
        var box = count ? count * unit + quiet * 2 : 0;
        var textX = LEFT + 32 + 64 + 24;
        var room = ROOM - (textX - LEFT) - (box || 32);
        ctx.font = plain(32);
        var lines = wrap(ctx, tip.title, room).slice(0, 3);
        ctx.font = bold(28);
        var fallback = cells ? [] : wrap(ctx, root.XpedBalance.fill(text.qrFallback, { code: tip.post }), room);
        var height = Math.max(box, 48 + 46 + lines.length * 42 + fallback.length * 38 + 40);
        return { tip: tip, cells: cells, unit: unit, quiet: quiet, box: box, textX: textX, lines: lines, fallback: fallback, height: height };
      });
      var total = rows.reduce(function (sum, row) { return sum + row.height; }, 0);
      // The panel and the line under it stand in the middle of the room on the card.
      var y = TOP + Math.max(0, Math.round((BOTTOM - TOP - total - footerHeight) / 2));
      panel(ctx, LEFT, y, ROOM, total, '#ffffff');
      rows.forEach(function (row, index) {
        if (index) {
          ctx.fillStyle = LINE;
          ctx.fillRect(LEFT + 32, y, ROOM - 64 - row.box, 2);
        }
        if (glyph) ctx.drawImage(glyph, LEFT + 32, y + Math.round(row.height / 2) - 32, 64, 64);
        var lettering = 46 + row.lines.length * 42 + row.fallback.length * 38;
        var at = y + Math.round((row.height - lettering) / 2);
        ctx.font = bold(34);
        ctx.fillStyle = NAVY;
        ctx.fillText(HANDLE, row.textX, at + 34);
        at += 46;
        ctx.font = plain(32);
        ctx.fillStyle = INK;
        row.lines.forEach(function (line) { ctx.fillText(line, row.textX, at + 32); at += 42; });
        ctx.font = bold(28);
        ctx.fillStyle = '#005b99';
        row.fallback.forEach(function (line) { ctx.fillText(line, row.textX, at + 30); at += 38; });
        if (row.cells) {
          var left = LEFT + ROOM - row.box + row.quiet, top = y + Math.round((row.height - row.box) / 2) + row.quiet;
          ctx.fillStyle = NAVY;
          row.cells.forEach(function (cells, r) {
            cells.forEach(function (dark, c) { if (dark) ctx.fillRect(left + c * row.unit, top + r * row.unit, row.unit, row.unit); });
          });
        }
        current.text.push(row.tip.title + ', ' + HANDLE + ', instagram.com/p/' + row.tip.post);
        y += row.height;
      });
      ctx.font = plain(30);
      ctx.fillStyle = '#536878';
      footer.forEach(function (line) { y += 42; ctx.fillText(line, LEFT, y + 10); });
    }

    var selected = pages;
    if (preview) {
      selected = pages.filter(function (made, index) {
        if (!made || pages[index - 1]?.kind === made.kind) return false;
        made.index = index;
        return true;
      });
    }
    // A long plan may need dozens of JPEGs. Use only one full-size step canvas
    // at a time, and never allocate the later ones in an editor preview.
    let drawing = Promise.resolve();
    return Promise.all(selected.map((made, index) => {
      if (!made.steps) return encode(made, index);
      drawing = drawing.then(() => encode(made, index));
      return drawing;
    }));
    async function encode(made, index) {
      if (preview) {
        index = made.index;
        var cached = previous && previous.find(function (card) { return card.kind === made.kind; });
        if (reusable && cached && cached.key === keys[made.kind] && cached.index === index && cached.total === pages.length) return cached;
      }
      if (made.steps) made = drawSteps(made.heading, made.steps);
      var pen = made.ctx;
      pen.font = plain(34);
      pen.fillStyle = '#536878';
      pen.fillText(date, LEFT, HEIGHT - 48);
      if (pen.measureText(date).width + 36 + pages.length * 30 > ROOM) {
        pen.textAlign = 'right';
        pen.fillText((index + 1) + ' / ' + pages.length, WIDTH - LEFT, HEIGHT - 48);
      } else pages.forEach(function (_, dot) {
        pen.beginPath();
        pen.arc(WIDTH - LEFT - (pages.length - 1 - dot) * 30, HEIGHT - 60, dot === index ? 10 : 7, 0, Math.PI * 2);
        pen.fillStyle = dot === index ? '#007acc' : '#c9d3da';
        pen.fill();
      });
      var blob = await new Promise(function (resolve) { made.canvas.toBlob(resolve, 'image/jpeg', 0.92); });
      if (made.kind === 'plan') made.canvas.width = 0;
      if (!blob) throw new Error('empty');
      if (preview) return { kind: made.kind, key: reusable && keys[made.kind], index: index, total: pages.length, blob: blob };
      return { heading: made.heading, kind: made.kind, text: made.text.filter(Boolean).join(made.kind === 'plan' ? '\n\n' : ' '), blob: blob, file: new File([blob], 'xped-' + (index + 1) + '.jpg', { type: 'image/jpeg' }), width: WIDTH, height: HEIGHT };
    }
  }

  /* Missing parts are simply left out. */
  function complete(given) {
    var content = Object.assign({ points: [], answers: [], help: [], plan: null, balance: null, note: '', sources: [], titles: {} }, given);
    // Live sessions and the author's example pass a single balance.
    content.balances = content.balances || (content.balance ? [content.balance] : []);
    // The name of the expedition, unless the author wrote another one above the cards.
    content.title = (content.titles && content.titles.course) || content.title;
    return content;
  }


  /* ---- The page for paper and PDF ---- */

  // The logo with the name of the expedition in dark letters, for white paper.
  var PAPER_LOGO = {
    nl: { src: '/static/images/xped/logo_nl_light.svg', name: 'xPEDitie Pijn' },
    de: { src: '/static/images/xped/logo_de_light.svg', name: 'xPEDition Schmerz' },
  };
  var SVG = 'http://www.w3.org/2000/svg';

  function shape(name, attributes) {
    var node = document.createElementNS(SVG, name);
    Object.keys(attributes).forEach(function (key) { node.setAttribute(key, attributes[key]); });
    return node;
  }

  function pointColor(value) {
    return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : '#1fe4a9';
  }
  // Keep the author's exact colour. Use navy where possible and keep the number at 4.5:1 or above.
  function pointInk(color) {
    const light = luminance(channels(color)) + 0.05;
    if (light / (luminance(channels(NAVY)) + 0.05) >= 4.5) return NAVY;
    return 1.05 / light >= 4.5 ? '#ffffff' : '#000000';
  }
  // A real graphic also prints in colour with background printing switched off.
  function pointMarker(value, number) {
    const color = pointColor(value);
    const marker = shape('svg', { viewBox: '0 0 52 52', 'aria-hidden': 'true' });
    const digit = shape('text', { x: 26, y: 36, 'text-anchor': 'middle', 'font-size': 29, 'font-weight': 700, fill: pointInk(color) });
    digit.textContent = String(number);
    marker.append(shape('circle', { cx: 26, cy: 26, r: 25, fill: color, stroke: NAVY, 'stroke-opacity': 0.16 }), digit);
    return marker;
  }

  /* The white labels on paper need a contrast of 4.5 to 1. Keep the hue of a light tag. */
  function luminance(rgb) {
    return rgb.map(function (c) { c /= 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); })
      .reduce(function (sum, c, index) { return sum + c * [0.2126, 0.7152, 0.0722][index]; }, 0);
  }
  function channels(hex) { return [1, 3, 5].map(function (at) { return parseInt(hex.slice(at, at + 2), 16); }); }
  function readable(hex) {
    var enough = function (rgb) { return 1.05 / (luminance(rgb) + 0.05) >= 4.5; };
    var rgb = channels(hex);
    if (enough(rgb)) return hex;
    var high = Math.max.apply(null, rgb), low = Math.min.apply(null, rgb);
    // Hue and saturation stay; only the lightness goes down.
    var light = (high + low) / 510;
    var chroma = (high - low) / 255;
    var saturation = chroma ? chroma / (1 - Math.abs(2 * light - 1)) : 0;
    var hue = !chroma ? 0 : high === rgb[0] ? ((rgb[1] - rgb[2]) / 255 / chroma + 6) % 6 : high === rgb[1] ? (rgb[2] - rgb[0]) / 255 / chroma + 2 : (rgb[0] - rgb[1]) / 255 / chroma + 4;
    for (; light > 0; light -= 0.01) {
      var c = (1 - Math.abs(2 * light - 1)) * saturation, x = c * (1 - Math.abs(hue % 2 - 1)), m = light - c / 2;
      var parts = [[c, x, 0], [x, c, 0], [0, c, x], [0, x, c], [x, 0, c], [c, 0, x]][Math.floor(hue) % 6];
      var colour = parts.map(function (part) { return Math.round((part + m) * 255); });
      if (enough(colour)) return '#' + colour.map(function (part) { return ('0' + part.toString(16)).slice(-2); }).join('');
    }
    return NAVY;
  }
  /* The side colours go into a stylesheet of their own: the page's policy allows no style attributes. */
  var paperSheet = null;
  function paperColours(id, balances) {
    if (!paperSheet) {
      if (typeof root.CSSStyleSheet !== 'function' || !document.adoptedStyleSheets) return;
      try {
        paperSheet = new root.CSSStyleSheet();
        document.adoptedStyleSheets = document.adoptedStyleSheets.concat(paperSheet);
      } catch (_) { paperSheet = null; return; }
    }
    paperSheet.replaceSync(balances.map(function (balance, index) {
      var tint = root.XpedBalance.sideColours(balance.colors);
      return '#' + id + '-balance-' + index + '{--xs-print-load:' + readable(tint.loadText)
        + ';--xs-print-resource:' + readable(tint.resourceText) + '}';
    }).join('\n'));
  }

  /* A code to scan for the address, or null when the QR maker is not there. */
  function scanCode(address, label) {
    var maker = root.XpedElearningQR;
    if (!root.qrcode || !maker || !maker.matrix) return null;
    var cells;
    try { cells = maker.matrix(address); } catch (_) { return null; }
    if (!cells || !cells.length) return null;
    var size = cells.length + 8;
    var squares = '';
    cells.forEach(function (row, y) { row.forEach(function (dark, x) { if (dark) squares += 'M' + (x + 4) + ' ' + (y + 4) + 'h1v1h-1z'; }); });
    var code = shape('svg', { viewBox: '0 0 ' + size + ' ' + size, class: 'xs-print-qr', role: 'img', 'aria-label': label, 'shape-rendering': 'crispEdges' });
    code.append(shape('rect', { width: size, height: size, fill: '#ffffff' }), shape('path', { d: squares, fill: 'currentColor' }));
    return code;
  }

  /* A complete page with text that can be selected, only visible on paper and in a PDF. It is made of blocks
     that never break across two sheets: a heading always stands with the first row under it. */
  function printPage(given) {
    var content = complete(given);
    var lang = String(content.lang || 'nl').slice(0, 2);
    var text = words(lang);
    var page = el('article', 'xs-print');
    page.id = 'xs-print-' + Math.random().toString(36).slice(2, 8);
    page.lang = lang;

    // The logo, the name of the course with the date under it, and the drawing of the start page or of Jan.
    var brand = PAPER_LOGO[lang] || PAPER_LOGO.nl;
    var masthead = el('header', 'xs-print-masthead xs-print-block');
    var named = el('div', 'xs-print-masthead-text');
    var logo = el('img', 'xs-print-logo');
    logo.src = brand.src;
    logo.alt = brand.name;
    logo.width = 353;
    logo.height = 46;
    named.append(logo, el('h1', 'xs-print-title', content.title), el('p', 'xs-print-date', today(lang)));
    var drawing = el('img', 'xs-print-drawing');
    drawing.src = content.picture || DRAWING;
    drawing.alt = '';
    masthead.append(named, drawing);
    page.append(masthead);

    function heading(title) { return el('h2', 'xs-print-heading', title); }
    function authored(tag, cls, text, spans) {
      const node = el(tag, cls, text);
      if (spans?.length) root.XpedInline.draw(node, text, spans);
      return node;
    }
    // A section that is short enough to stay whole.
    function block(kind, title, nodes, canSplit = false) {
      var part = el('section', 'xs-print-section');
      if (!canSplit) part.classList.add('xs-print-block');
      part.dataset.part = kind;
      part.append.apply(part, [heading(title)].concat(nodes));
      page.append(part);
    }
    /* A section of cards in rows: every row stays whole, the heading stays with the first row and a closing line
       (after) with the last row. */
    function rows(kind, title, cards, across, after) {
      var part = el('section', 'xs-print-section');
      part.dataset.part = kind;
      var lines = [];
      for (var first = 0; first < cards.length; first += across) {
        var line = el('div', 'xs-print-row xs-print-block');
        line.dataset.columns = String(across);
        line.append.apply(line, cards.slice(first, first + across));
        lines.push(line);
      }
      var lead = el('div', 'xs-print-lead xs-print-block');
      lead.append(heading(title), lines.shift());
      if (after && !lines.length) lead.append(after);
      else if (after) {
        var tail = el('div', 'xs-print-tail xs-print-block');
        tail.append(lines.pop(), after);
        lines.push(tail);
      }
      part.append.apply(part, [lead].concat(lines));
      page.append(part);
    }
    // Three cards side by side, or two when there are four.
    function across(count) { return count === 4 ? 2 : Math.max(1, Math.min(3, count)); }
    // Short answers three by three, longer ones two by two.
    function answersAcross(answers) {
      if (answers.length < 2) return 1;
      var short = answers.every(function (entry) { return String(entry.heading || '').length <= 70 && entry.items.join(' ').length <= 60; });
      return short ? across(answers.length) : 2;
    }
    function items(list, className) {
      var box = el(list.length > 1 ? 'ul' : 'p', className);
      if (list.length > 1) list.forEach(function (item) { box.append(el('li', '', item)); });
      else box.textContent = list[0] || '';
      return box;
    }

    if (content.points.length) {
      var points = el('ol', 'xs-print-points');
      content.points.forEach(function (point, index) {
        const row = authored('li', '', point, content.pointRuns?.[index]);
        row.prepend(pointMarker(content.pointColors?.[index], index + 1));
        points.append(row);
      });
      block('points', titleOf(content, 'points'), [points]);
    }

    if (content.balances.length) paperColours(page.id, content.balances);
    content.balances.forEach(function (balance, index) {
      var Balance = root.XpedBalance;
      var figure = Balance.figure(balance.sides, { variant: 'scale', lang: lang, colors: balance.colors, otherColor: balance.otherColor });
      var picture = el('div', 'xs-print-figure');
      picture.append(figure);
      var sides = el('div', 'xs-print-sides');
      ['load', 'resource'].forEach(function (side) {
        var column = el('div', 'xs-print-side');
        column.dataset.side = side;
        column.append(el('h3', 'xs-print-side-title', balance.titles[side]));
        var chosen = Balance.byColour(balance.sides[side]);
        if (!chosen.length) column.append(el('p', 'xs-print-none', '–'));
        else {
          var list = el('ul', 'xs-print-side-list');
          chosen.forEach(function (item) {
            var line = el('li');
            var dot = Balance.mark(el('span', 'xb-dot'), Balance.groupFor(item), balance.otherColor);
            dot.setAttribute('aria-hidden', 'true');
            line.append(dot, el('span', '', Balance.listLine(item, lang, balance.style)));
            list.append(line);
          });
          column.append(list);
        }
        sides.append(column);
      });
      // The drawing and the two sides make one sand block. With long lists the sides may start on the next sheet;
      // the heading always stays with the drawing, and the sides never split.
      var part = el('section', 'xs-print-section xs-print-balance');
      part.id = page.id + '-balance-' + index;
      part.dataset.part = 'balance';
      var top = el('div', 'xs-print-lead xs-print-block');
      top.append(heading(titleOf(content, 'balance')), picture);
      sides.classList.add('xs-print-block');
      part.append(top, sides);
      if (Math.max(balance.sides.load.length, balance.sides.resource.length) <= 8) part.classList.add('xs-print-block');
      page.append(part);

      var tips = postsOf(balance);
      if (tips.length) {
        var tipText = Balance.words(lang);
        var scanned = false;
        var cards = tips.map(function (tip) {
          var address = 'https://www.instagram.com/p/' + tip.post + '/';
          var card = el('div', 'xs-print-card xs-print-tip');
          var code = scanCode(address, Balance.fill(tipText.tipLink, { title: tip.title }));
          var copy = el('div', 'xs-print-tip-text');
          var account = el('p', 'xs-print-tip-account');
          var glyph = el('img', 'xs-print-tip-glyph');
          glyph.src = GLYPH.link;
          glyph.alt = '';
          glyph.width = 128;
          glyph.height = 128;
          account.append(glyph, el('span', '', HANDLE));
          // In a PDF the title can be tapped; on paper the code is scanned.
          var title = el('a', 'xs-print-tip-title', tip.title);
          title.href = address;
          title.rel = 'noopener noreferrer';
          copy.append(account, title);
          // Paper cannot be clicked: without a code to scan, the address stands there to type.
          if (code) {
            // A drawing that is a box of its own can lose its place at a page break in Chrome; one in a box keeps it.
            var frame = el('div', 'xs-print-qr-frame');
            frame.append(code);
            card.append(frame);
            scanned = true;
          } else copy.append(el('p', 'xs-print-tip-address', Balance.fill(tipText.qrFallback, { code: tip.post })));
          card.append(copy);
          return card;
        });
        // Three fit one row, with the code above the words on an upright sheet; more are two by two.
        rows('tips', tips[0].heading || tipText.tipsTitle, cards, cards.length === 3 ? 3 : Math.min(2, cards.length), scanned ? el('p', 'xs-print-footnote', tipText.qrFooter) : null);
      }
    });

    if (content.plan) {
      var steps = el('ul', 'xs-print-steps');
      content.plan.items.forEach(function (item) {
        var entry = el('li');
        if (typeof item === 'string') {
          entry.className = 'xs-print-block';
          var lines = item.split('\n');
          if (lines.length === 1) entry.textContent = item;
          else {
            entry.append(el('strong', '', lines.shift()));
            lines.forEach(line => entry.append(el('br'), line));
          }
        } else root.XpedMiniPlan.appendItem(entry, item);
        steps.append(entry);
      });
      block('plan', content.plan.heading || titleOf(content, content.plan.items.length > 1 ? 'plans' : 'plan'),
        [steps], !!steps.querySelector('.xp-mini-detail'));
    }

    if (content.answers.length) {
      rows('answers', titleOf(content, 'answers'), content.answers.map(function (entry) {
        var card = el('div', 'xs-print-card xs-print-answer');
        if (entry.heading) card.append(authored('h3', 'xs-print-card-title', entry.heading, entry.headingRuns));
        card.append(items(entry.items, 'xs-print-card-text'));
        return card;
      }), answersAcross(content.answers));
    }

    if (content.help.length || content.note) {
      var note = content.note ? authored('p', 'xs-print-note xs-print-block', content.note, content.noteRuns) : null;
      var helpCards = content.help.map(function (entry) {
        var card = el('div', 'xs-print-card xs-print-help');
        if (entry.name) card.append(authored('h3', 'xs-print-card-title', entry.name, entry.nameRuns));
        if (entry.detail) card.append(authored('p', 'xs-print-card-text', entry.detail, entry.detailRuns));
        if (entry.contact) card.append(el('p', 'xs-print-contact', entry.contact));
        return card;
      });
      if (helpCards.length) rows('help', titleOf(content, 'help'), helpCards, across(helpCards.length), note);
      else block('help', titleOf(content, 'help'), [note]);
    }

    if (content.sources && content.sources.length) {
      var sources = el('ul', 'xs-print-sources');
      content.sources.forEach(function (source) { sources.append(el('li', '', source)); });
      block('sources', text.sources, [sources]);
    }
    return page;
  }

  /* The author's points to remember and places to find help. An empty line is never shown. */
  function takeaway(startPage, loc, lang, fallback) {
    var given = (startPage && startPage.takeaway) || {};
    var text = function (value) { return String(loc(value) || '').trim(); };
    // Filter the localized rows together before numbering. Clipboard callers still receive plain strings.
    const runs = value => {
      if (!value?._format) return;
      const raw = loc(value) || '';
      const skip = raw.length - raw.trimStart().length;
      return clippedRuns(root.XpedInline.runs(value, lang, fallback), skip, raw.trim().length);
    };
    const rows = (given.points || []).map(point => ({ label: text(point.label), spans: runs(point.label), color: pointColor(point.color) }));
    const points = rows.filter(point => point.label);
    return {
      points: points.map(point => point.label),
      pointRuns: points.map(point => point.spans),
      // The editor and live player add their own single example or default when all rows are empty.
      pointColors: (points.length ? points : rows.slice(0, 1)).map(point => point.color),
      help: (given.help || []).map(entry => ({
        name: text(entry.label), nameRuns: runs(entry.label), detail: text(entry.detail), detailRuns: runs(entry.detail), contact: String(entry.contact || '').trim(),
      }))
        .filter(function (entry) { return entry.name || entry.detail || entry.contact; }),
      note: text(given.note),
      noteRuns: runs(given.note),
      titles: Object.keys(given.titles || {}).reduce(function (all, key) { all[key] = text(given.titles[key]); return all; }, {}),
    };
  }

  function download(file) {
    var url = URL.createObjectURL(file);
    var link = el('a');
    link.href = url;
    link.download = file.name;
    document.body.append(link);
    try { link.click(); }
    finally {
      link.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
    }
  }

  function directDownloadLimit() {
    var agent = navigator.userAgent || '';
    // WebKit keeps only the last download from a tap or click. Chromium also reports AppleWebKit
    // in its user agent but accepts up to ten separate downloads.
    return /AppleWebKit/.test(agent) && !/(Chrome|Chromium)\//.test(agent) ? 1 : 10;
  }
  function canShare(files) {
    try {
      return root.matchMedia?.('(pointer: coarse)').matches && navigator.share &&
        (!navigator.canShare || navigator.canShare({ files: files }));
    } catch (_) { return false; }
  }
  function needsZip(files) { return files.length > directDownloadLimit() && !canShare(files); }

  // Share the prepared files directly on the tap. Only ZIP creation disables the button,
  // since an iPhone doesn't always report that its share sheet closed.
  async function saveFiles(files, lang, say, save) {
    var text = words(lang);
    say(files.length ? '' : text.pick, 'warning');
    if (!files.length) return;
    if (canShare(files)) {
      try {
        await navigator.share({ files: files });
        say(text.saved, 'success');
        return;
      } catch (error) {
        if (error && error.name === 'AbortError') return;
      }
    }
    try {
      if (files.length <= directDownloadLimit()) {
        files.forEach(download);
        say(text.downloaded, 'success');
        return;
      }
      save.disabled = true;
      say(text.makingZip);
      if (!root.XpedCardZip) await loadScript(document.body.dataset.cardZipSrc, 5000);
      download(await root.XpedCardZip(files));
      say(fill(text.zipStarted, { n: files.length }), 'success');
    } catch (_) {
      say(text.downloadFailed, 'warning');
    } finally {
      save.disabled = false;
    }
  }

  /* Links to posts on Instagram for what counts a lot. Only a link: no script, frame or picture from Instagram.
     One post stands under its heading; more posts are in a box that opens like the sources do, closed at first,
     with their number in its line. */
  function tipLinks(tips, lang) {
    var text = root.XpedBalance.words(lang);
    var list = tipList(tips, text);
    var own = tips[0].heading;
    if (tips.length > 1) {
      var shell = el('section', 'xped-sources-shell xs-tips');
      // The same heading as with one tip, for screen readers; the line of the box says it on the screen.
      var hidden = el('h2', 'sr-only', own || text.tipsTitle);
      hidden.id = 'xs-tips-' + Math.random().toString(36).slice(2, 8);
      shell.setAttribute('aria-labelledby', hidden.id);
      shell.append(hidden);
      var box = el('details', 'xped-details xped-sources-box xs-tips-box');
      // Its own look and animation, as the sources have; the shared disclosure script leaves it alone.
      box._appDisclosure = true;
      var summary = el('summary', 'xped-sources-summary');
      var tri = el('span', 'xped-sources-tri');
      tri.setAttribute('aria-hidden', 'true');
      summary.append(tri, el('span', 'xped-sources-label', own ? own + ' (' + tips.length + ')' : root.XpedBalance.fill(text.tipsCount, { count: tips.length })));
      var body = el('div', 'xped-details-body xped-sources-body xs-tips-body');
      body.append(list);
      box.append(summary, body);
      shell.append(box);
      return shell;
    }
    var part = el('section', 'xs-tips');
    var heading = el('h2', 'xs-tips-title', own || text.tipsTitle);
    heading.id = 'xs-tips-' + Math.random().toString(36).slice(2, 8);
    part.setAttribute('aria-labelledby', heading.id);
    part.append(heading, list);
    return part;
  }
  function tipList(tips, text) {
    var list = el('ul', 'xs-tips-list');
    tips.forEach(function (tip) {
      var link = el('a', 'xs-tip');
      link.href = 'https://www.instagram.com/p/' + tip.post + '/';
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.referrerPolicy = 'no-referrer';
      link.setAttribute('aria-label', root.XpedBalance.fill(text.tipLink, { title: tip.title }));
      var glyph = el('img', 'xs-tip-glyph');
      glyph.src = GLYPH.link;
      glyph.alt = '';
      glyph.width = 28;
      glyph.height = 28;
      var copy = el('span', 'xs-tip-text');
      copy.append(el('span', 'xs-tip-handle', HANDLE), el('span', 'xs-tip-line', root.XpedBalance.fill(text.tipLine, { title: tip.title })));
      link.append(glyph, copy);
      var item = el('li');
      item.append(link);
      list.append(item);
    });
    return list;
  }

  /* Paper always gets the page made for it, also from the browser's own print command, while cards are on the
     screen. Only that page prints; a page of cards that are no longer shown is taken away again. */
  function paperFor(panel) {
    document.querySelectorAll('.xs-print').forEach(function (old) {
      if (old._panel !== panel || old._content !== panel._takeHome) old.remove();
    });
    if (document.querySelector('.xs-print')) return;
    var paper = printPage(panel._takeHome);
    paper._panel = panel;
    paper._content = panel._takeHome;
    document.body.append(paper);
  }
  root.addEventListener('beforeprint', function () {
    var shown = Array.prototype.filter.call(document.querySelectorAll('.xs-panel'), function (panel) {
      return panel._takeHome && panel.getClientRects().length;
    })[0];
    if (shown) paperFor(shown);
    else document.querySelectorAll('.xs-print').forEach(function (old) { old.remove(); });
  });

  // The live phone can prepare another set of pictures during a press on the current set.
  // Both panels share the press until the browser has delivered the click.
  var presses = new WeakMap();

  // Prepare pictures ahead of time. An iPhone only opens its share screen directly after a tap.
  function cardsPanel(given, actions, copyArea, live) {
    // Keep the full editable copy out of the picture, paper and text exports.
    var { privateBalances, ...publicContent } = given;
    var content = complete(publicContent);
    var text = words(content.lang);
    var agent = navigator.userAgent || '';
    var apple = /iP(hone|ad|od)/.test(agent) || (/Macintosh/.test(agent) && navigator.maxTouchPoints > 1);
    var inApp = /FBAN|FBAV|Instagram|LinkedInApp|Snapchat|TikTok/i.test(agent);
    var box = el('section', 'xs-panel');
    var strip = el('div', 'xs-strip');
    strip.tabIndex = 0;
    var swipe = el('p', 'xs-swipe', text.swipe);
    var save = el('button', 'xped-btn xped-btn-secondary xs-save', text.save);
    save.type = 'button';
    save.disabled = true;
    var pdf = el('button', 'xped-btn xped-btn-secondary xs-pdf', text.pdf);
    pdf.type = 'button';
    // The shared notice (academy-base.css): working, done, or what to do instead.
    var status = el('p', 'ac-notice xs-status');
    status.setAttribute('role', 'status');
    function say(words, tone) {
      status.textContent = words || '';
      status.dataset.tone = tone || 'info';
    }
    say(text.making);
    var buttons = el('div', 'xs-buttons');
    buttons.append(save, pdf);
    if (privateBalances?.length) root.XpedPrivateBalance?.attach(buttons, { lang: given.lang, balances: privateBalances });
    var tools = el('div', 'xs-tools');
    tools.append(swipe);
    if (actions?.length) {
      var more = root.XpedElearningIcons.createDropdown({
        className: 'xs-more', triggerClass: 'xs-more-toggle', ariaLabel: text.more,
        align: 'right', showChevron: false, leadingIcon: 'more',
        items: actions.map(function (action) {
          return { label: action.label, onClick: function () { action.run(say, more.trigger); } };
        }),
      });
      // On an iPhone the compatibility mousedown follows pointerup. Let the menu keep
      // focus until click, otherwise Safari moves it to <main> and closes the menu mid-tap.
      more.el.addEventListener('mousedown', function (event) {
        if (event.button === 0) event.preventDefault();
      });
      tools.append(more.el);
    }
    var zipHint = el('p', 'xs-zip-hint');
    zipHint.hidden = true;
    box.append(strip, tools, buttons, zipHint, status);
    var tips = content.balances.flatMap(postsOf);
    if (tips.length) box.append(tipLinks(tips, content.lang));
    var cards = [];
    var previews = [];
    swipe.hidden = true;

    // Inserting pictures above a pressed button can send the phone's click to a picture instead.
    // Keep the text and PDF actions available while the pictures are being made.
    var scope = live ? live.card : box;
    function holdButtons(event) {
      if (box.hidden || !event.isPrimary || event.button !== 0) return;
      if (!scope.contains(event.target.closest?.('button, summary, label, input'))) return;
      presses.get(scope)?.finish();
      var listeners = new AbortController();
      var options = { signal: listeners.signal, capture: true };
      var timer, resume;
      function finish() {
        clearTimeout(timer);
        listeners.abort();
        presses.delete(scope);
        resume();
      }
      presses.set(scope, { finish: finish, ready: new Promise(function (resolve) { resume = resolve; }) });
      root.addEventListener('pointercancel', function (e) {
        if (e.pointerId === event.pointerId) finish();
      }, options);
      root.addEventListener('pointerup', function (e) {
        // A release outside the button can have no click. Allow for a delayed mobile click.
        if (e.pointerId === event.pointerId) timer = setTimeout(finish, 400);
      }, options);
      root.addEventListener('click', finish, { signal: listeners.signal });
      root.addEventListener('blur', finish, { signal: listeners.signal });
    }
    function stopHolding() {
      root.removeEventListener('pointerdown', holdButtons, true);
      if (!scope.isConnected) presses.get(scope)?.finish();
    }

    function selectedFiles() {
      return cards.filter(function (card) { return !card.tick || card.tick.checked; }).map(function (card) { return card.file; });
    }
    function updateHint() {
      var files = selectedFiles();
      var zip = needsZip(files);
      zipHint.hidden = !zip;
      if (zip) zipHint.textContent = fill(text.downloadZip, { n: files.length });
      if (how) how.hidden = zip;
    }
    strip.addEventListener('change', updateHint);
    save.addEventListener('focus', updateHint);
    save.addEventListener('pointerenter', updateHint);

    if (inApp) box.append(el('p', 'xs-how', text.inApp));
    else if (apple) {
      var how = el('details', 'xs-how');
      how.append(el('summary', '', text.how));
      var steps = el('ol');
      how.append(steps, el('p', '', text.hold));
      box.append(how);
    }

    // The player, live phone and editor all mount the panel synchronously. A panel owns its preview URLs,
    // while active downloads use separate URLs with their own lifetime.
    queueMicrotask(function () {
      if (!box.isConnected) return;
      root.addEventListener('pointerdown', holdButtons, true);
      var removal = new MutationObserver(function () {
        if (box.isConnected) return;
        removal.disconnect();
        more?.setOpen(false);
        stopHolding();
        previews.forEach(function (url) { URL.revokeObjectURL(url); });
        var paper = document.querySelector('.xs-print');
        if (paper && paper._panel === box) paper.remove();
      });
      removal.observe(document.body, { childList: true, subtree: true });
    });

    makeCards(content).finally(async function () {
      while (presses.has(scope)) await presses.get(scope).ready;
    }).then(function (made) {
      if (!box.isConnected) return;
      if (live) live.beforePictures();
      cards = made;
      save.disabled = !cards.length;
      // Only the note that the cards are being made goes; what a tap said stays.
      if (status.textContent === text.making) say('');
      swipe.hidden = made.length < 2;
      if (steps) text.steps.forEach(function (step) { steps.append(el('li', '', fill(step, { n: made.length }))); });
      made.forEach(function (card, index) {
        var figure = el('figure', 'xs-card');
        var picture = el('img');
        picture.width = card.width;
        picture.height = card.height;
        picture.src = URL.createObjectURL(card.blob);
        previews.push(picture.src);
        picture.alt = fill(text.cardOf, { n: index + 1, total: made.length }) + '. ' + card.heading + ': ' + card.text;
        figure.append(picture);
        if (made.length > 1) {
          var label = el('label', 'xs-keep');
          var tick = el('input');
          tick.type = 'checkbox';
          tick.checked = true;
          tick.setAttribute('aria-label', fill(text.keep, { n: index + 1 }));
          label.append(tick, el('span', '', card.heading));
          figure.append(label);
          card.tick = tick;
        }
        strip.append(figure);
      });
      updateHint();
      // The pictures appear above the manual copy field. Wait for any live panel swap,
      // then keep the selection in view only if the reader is still copying.
      var manual = copyArea && copyArea.querySelector('textarea');
      if (manual && document.activeElement === manual) {
        requestAnimationFrame(function () {
          if (box.isConnected && !box.hidden && document.activeElement === manual) {
            manual.scrollIntoView({ block: 'center', behavior: 'instant' });
          }
        });
      }
    }).catch(function () { say(text.failed, 'warning'); }).then(function () {
      // On the live phone a late reply can still replace the panel.
      if (!live) stopHolding();
      // The paper page is ready before anybody prints, with its pictures loaded.
      if (box.isConnected) paperFor(box);
    });

    save.addEventListener('click', function () {
      if (cards.length) saveFiles(selectedFiles(), content.lang, say, save);
    });
    box._takeHome = content;
    pdf.addEventListener('click', function () {
      paperFor(box);
      if (apple) say(text.pdfHow);
      root.print();
    });
    return box;
  }

  root.XpedSummaryCard = { makeCards: makeCards, panel: cardsPanel, printPage: printPage, takeaway: takeaway, words: words,
    pointColor: pointColor, pointMarker: pointMarker, saveFiles: saveFiles, needsZip: needsZip };
})(window);
