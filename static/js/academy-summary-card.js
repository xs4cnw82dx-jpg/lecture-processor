/* What people take home: short picture cards of one fixed size for the photo album, and a complete page for paper or PDF.
   Shared by the self-paced player and the live phone. */
(function (root) {
  'use strict';

  var el = root.Xped.dom.el;
  var WIDTH = 1080;
  var HEIGHT = 1350;
  var LEFT = 64;
  var ROOM = WIDTH - LEFT * 2;
  var TOP = 342;
  var BOTTOM = 1236;
  var INK = '#1e3342', NAVY = '#062940', LINE = '#e5e1d8';
  var HANDLE = '@xpeditie.pijn';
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

  var WORDS = {
    nl: {
      points: 'Om te onthouden', balance: 'Mijn balans', plan: 'Mijn stap', plans: 'Mijn stappen', help: 'Waar vind ik hulp?', answers: 'Mijn antwoorden', sources: 'Bronnen',
      save: 'Bewaar in je foto’s', download: 'Download de afbeeldingen', pdf: 'Bewaar als PDF', making: 'Je kaarten worden gemaakt…', pick: 'Kies minstens één kaart.',
      failed: 'De afbeeldingen konden niet worden gemaakt. Bewaar de PDF of kopieer de tekst.', saved: 'Klaar. Kijk in je foto’s.', downloaded: 'Gedownload.',
      cardOf: 'Kaart {n} van {total}', keep: 'Bewaar kaart {n}', swipe: 'Veeg om alle kaarten te zien.',
      how: 'Zo werkt het op je iPhone', steps: ['Tik op “Bewaar in je foto’s”.', 'Kies “Bewaar afbeelding” (of “Bewaar {n} afbeeldingen”).', 'Je vindt hem terug in de app Foto’s.'],
      hold: 'Werkt het niet? Houd een kaart ingedrukt en kies “Voeg toe aan Foto’s”.',
      inApp: 'Je kijkt nu in een andere app. Houd een kaart ingedrukt om hem te bewaren, of open deze pagina in Safari.',
      pdfHow: 'Tik in het printscherm op de deelknop en kies “Bewaar in Bestanden”.',
    },
    en: {
      points: 'To remember', balance: 'My balance', plan: 'My step', plans: 'My steps', help: 'Where can I find help?', answers: 'My answers', sources: 'Sources',
      save: 'Save to your photos', download: 'Download the pictures', pdf: 'Save as PDF', making: 'Your cards are being made…', pick: 'Choose at least one card.',
      failed: 'The pictures could not be made. Save the PDF or copy the text.', saved: 'Done. Look in your photos.', downloaded: 'Downloaded.',
      cardOf: 'Card {n} of {total}', keep: 'Keep card {n}', swipe: 'Swipe to see all cards.',
      how: 'How it works on your iPhone', steps: ['Tap “Save to your photos”.', 'Choose “Save Image” (or “Save {n} Images”).', 'You will find it in the Photos app.'],
      hold: 'Not working? Press and hold a card and choose “Add to Photos”.',
      inApp: 'You are looking inside another app. Press and hold a card to keep it, or open this page in Safari.',
      pdfHow: 'In the print screen, tap the share button and choose “Save to Files”.',
    },
    de: {
      points: 'Zum Merken', balance: 'Meine Balance', plan: 'Mein Schritt', plans: 'Meine Schritte', help: 'Wo finde ich Hilfe?', answers: 'Meine Antworten', sources: 'Quellen',
      save: 'In Ihren Fotos sichern', download: 'Bilder herunterladen', pdf: 'Als PDF sichern', making: 'Ihre Karten werden erstellt…', pick: 'Wählen Sie mindestens eine Karte.',
      failed: 'Die Bilder konnten nicht erstellt werden. Sichern Sie die PDF oder kopieren Sie den Text.', saved: 'Fertig. Schauen Sie in Ihre Fotos.', downloaded: 'Heruntergeladen.',
      cardOf: 'Karte {n} von {total}', keep: 'Karte {n} behalten', swipe: 'Wischen Sie, um alle Karten zu sehen.',
      how: 'So geht es auf Ihrem iPhone', steps: ['Tippen Sie auf „In Ihren Fotos sichern“.', 'Wählen Sie „Bild sichern“ (oder „{n} Bilder sichern“).', 'Sie finden es in der App Fotos.'],
      hold: 'Klappt es nicht? Halten Sie eine Karte gedrückt und wählen Sie „Zu Fotos hinzufügen“.',
      inApp: 'Sie sind gerade in einer anderen App. Halten Sie eine Karte gedrückt, um sie zu sichern, oder öffnen Sie diese Seite in Safari.',
      pdfHow: 'Tippen Sie im Druckfenster auf die Teilen-Taste und wählen Sie „In Dateien sichern“.',
    },
  };
  var catalogue;
  // The Academy's catalogue holds these words for the page's own language (the player and the live phone);
  // the built-in words cover another language, such as the editor's preview.
  function catalogueWords() {
    if (catalogue !== undefined) return catalogue;
    var i18n = root.Xped && root.Xped.i18n;
    catalogue = null;
    if (!i18n || i18n.t('takeHome.points') === 'takeHome.points') return catalogue;
    var uiText = i18n.t;
    catalogue = { lang: i18n.language, words: {
      points: uiText('takeHome.points'), balance: uiText('takeHome.balance'), plan: uiText('takeHome.plan'), plans: uiText('takeHome.plans'),
      help: uiText('takeHome.help'), answers: uiText('takeHome.answers'), sources: uiText('takeHome.sources'),
      save: uiText('takeHome.save'), download: uiText('takeHome.download'), pdf: uiText('takeHome.pdf'), making: uiText('takeHome.making'),
      pick: uiText('takeHome.pick'), failed: uiText('takeHome.failed'), saved: uiText('takeHome.saved'), downloaded: uiText('takeHome.downloaded'),
      cardOf: uiText('takeHome.cardOf'), keep: uiText('takeHome.keep'), swipe: uiText('takeHome.swipe'), how: uiText('takeHome.how'),
      steps: [uiText('takeHome.step1'), uiText('takeHome.step2'), uiText('takeHome.step3')],
      hold: uiText('takeHome.hold'), inApp: uiText('takeHome.inApp'), pdfHow: uiText('takeHome.pdfHow'),
    } };
    return catalogue;
  }
  function words(lang) {
    var code = String(lang || 'nl').slice(0, 2);
    var own = catalogueWords();
    if (own && own.lang === code) return own.words;
    return WORDS[code] || WORDS.nl;
  }
  function fill(text, values) { return text.replace(/\{(\w+)\}/g, function (_, key) { return values[key]; }); }
  // The author's own title for a card, or the standard one.
  function titleOf(content, key) { return (content.titles && content.titles[key]) || words(content.lang)[key]; }
  function today(lang) {
    return new Date().toLocaleDateString(lang === 'de' ? 'de-DE' : lang === 'en' ? 'en-GB' : 'nl-NL', { day: 'numeric', month: 'long', year: 'numeric' });
  }
  function bold(size) { return '700 ' + size + 'px Nohemi, "General Sans", system-ui, sans-serif'; }
  function plain(size) { return '400 ' + size + 'px "General Sans", system-ui, sans-serif'; }

  // Every word is kept: a line that is too long continues below, also inside a very long word.
  function wrap(ctx, text, width) {
    var lines = [], line = '';
    String(text || '').split(/\s+/).filter(Boolean).forEach(function (word) {
      var next = line ? line + ' ' + word : word;
      if (ctx.measureText(next).width <= width) { line = next; return; }
      if (line) lines.push(line);
      line = word;
      while (ctx.measureText(line).width > width) {
        var fits = line.length - 1;
        while (fits > 1 && ctx.measureText(line.slice(0, fits) + '-').width > width) fits -= 1;
        lines.push(line.slice(0, fits) + '-');
        line = line.slice(fits);
      }
    });
    if (line) lines.push(line);
    return lines;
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
    return new Promise(function (resolve) {
      var picture = new Image();
      picture.onload = function () { resolve(picture); };
      picture.onerror = function () { resolve(null); };
      picture.src = src;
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
      var load = function (src) {
        return new Promise(function (resolve, reject) {
          var script = document.createElement('script');
          script.onload = resolve;
          script.onerror = reject;
          script.src = src;
          document.head.append(script);
        });
      };
      qrScripts = (root.qrcode ? Promise.resolve() : load(paths.qrSrc || '/static/js/vendor/qrcode-generator-2.0.4/qrcode.min.js'))
        .then(function () { return ready() || load(paths.qrHelperSrc || '/static/js/elearning-qr.js'); }).then(ready)
        // A script that could not load may be asked for again by the next card.
        .catch(function () { qrScripts = null; return null; });
    }
    return Promise.race([qrScripts, new Promise(function (resolve) { setTimeout(resolve, 5000, null); })]);
  }

  /* Pieces of text with a height; they move to a next card when the card is full. */
  function row(ctx, options) {
    var indent = options.mark ? 92 : 36;
    var parts = [];
    [[options.title, bold(40), 50, NAVY], [options.text, plain(38), 50, INK], [options.strong, bold(38), 50, '#005b99']].forEach(function (part) {
      if (!part[0]) return;
      ctx.font = part[1];
      wrap(ctx, part[0], ROOM - indent - 36).forEach(function (line) { parts.push({ line: line, font: part[1], height: part[2], color: part[3] }); });
    });
    var height = parts.reduce(function (sum, part) { return sum + part.height; }, 0) + 56;
    return {
      text: [options.title, options.text, options.strong].filter(Boolean).map(function (part) { return /[.!?]$/.test(part) ? part : part + '.'; }).join(' '),
      height: Math.max(height, options.mark ? 112 : 0) + 20,
      draw: function (y) {
        var full = this.height - 20;
        panel(ctx, LEFT, y, ROOM, full);
        if (options.mark) options.mark(LEFT + 46, y + full / 2);
        var at = y + (full - (height - 56)) / 2;
        parts.forEach(function (part) {
          ctx.font = part.font;
          ctx.fillStyle = part.color;
          ctx.fillText(part.line, LEFT + indent, at + part.height * 0.76);
          at += part.height;
        });
      },
    };
  }

  async function makeCards(given) {
    var content = complete(given);
    if (document.fonts && document.fonts.load) {
      await Promise.all([document.fonts.load('700 40px Nohemi'), document.fonts.load('400 38px "General Sans"')]).catch(function () {});
    }
    var logo = await image('/static/images/xped/logo_nl_light.svg');
    var drawings = await Promise.all([content.picture || '/static/images/xped/xped-jan.png', '/static/images/xped/xped-wandelen.png',
      '/static/images/xped/gesprek.png', '/static/images/xped/xped-esther.png'].map(image));
    var pages = [];
    var ctx;
    var title = function (key) { return titleOf(content, key); };

    function page(heading, kind) {
      var canvas = document.createElement('canvas');
      canvas.width = WIDTH;
      canvas.height = HEIGHT;
      ctx = canvas.getContext('2d');
      ctx.textBaseline = 'alphabetic';
      ctx.fillStyle = '#faf8f4';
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
      pages.push(made);
      return made;
    }

    function flow(kind, heading, make) {
      var current = page(heading, kind);
      var pieces = make(ctx);
      for (var index = 0; index < pieces.length; index++) {
        if (current.y + pieces[index].height > BOTTOM + 20 && current.y > TOP) {
          current = page(heading, kind);
          // Pieces draw on the card that is open now.
          pieces = make(ctx);
        }
        pieces[index].draw(current.y);
        current.y += pieces[index].height;
        current.text.push(pieces[index].text);
      }
      return current;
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
        ctx.fillStyle = NAVY;
        ctx.font = bold(30);
        ctx.textAlign = 'center';
        ctx.fillText(number, x, y + 11);
        ctx.textAlign = 'left';
      };
    }
    function box(x, y) {
      ctx.lineWidth = 5;
      ctx.strokeStyle = NAVY;
      ctx.strokeRect(x - 21, y - 21, 42, 42);
    }

    if (content.points.length) {
      decorate(flow('points', title('points'), function (pen) {
        return content.points.map(function (point, index) { return row(pen, { text: point, mark: badge('#1fe4a9', String(index + 1)) }); });
      }), drawings[0]);
    }
    if (content.balance) await balancePages();
    if (content.plan) {
      decorate(flow('plan', content.plan.heading || title(content.plan.items.length > 1 ? 'plans' : 'plan'), function (pen) { return content.plan.items.map(function (item) { return row(pen, { text: item, mark: box }); }); }), drawings[1]);
    }
    if (content.help.length || content.note) {
      decorate(flow('help', title('help'), function (pen) {
        return content.help.map(function (item) { return row(pen, { title: item.name, text: item.detail, strong: item.contact }); })
          .concat(content.note ? [row(pen, { text: content.note })] : []);
      }), drawings[2]);
    }
    if (content.answers.length) {
      decorate(flow('answers', title('answers'), function (pen) {
        return content.answers.map(function (entry) { return row(pen, { title: entry.heading, text: entry.items.join(' · ') }); });
      }), drawings[3]);
    }

    // The scale with all names below it; names that do not fit any more get a card of their own.
    async function balancePages() {
      var Balance = root.XpedBalance;
      var sides = content.balance.sides;
      var titles = content.balance.titles;
      var figure = Balance.figure(sides, { variant: 'scale', lang: content.lang, colors: content.balance.colors, otherColor: content.balance.otherColor });
      var drawing = await image('data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(figure)));
      var rest = { load: Balance.byColour(sides.load), resource: Balance.byColour(sides.resource) };
      var column = (ROOM - 40) / 2;
      var start = true;
      while (start || rest.load.length || rest.resource.length) {
        var current = page(title('balance'), 'balance');
        var y = TOP;
        if (start && drawing) {
          var high = 326;
          var across = high * drawing.naturalWidth / drawing.naturalHeight;
          panel(ctx, LEFT, y, ROOM, high, '#082f4a');
          ctx.drawImage(drawing, (WIDTH - across) / 2, y, across, high);
          y += high + 12;
        }
        start = false;
        ['load', 'resource'].forEach(function (side, index) {
          var x = LEFT + index * (column + 40);
          var at = y + 40;
          ctx.font = bold(38);
          ctx.fillStyle = index ? '#0f7a5c' : '#b0453c';
          ctx.fillText(titles[side], x, at);
          current.text.push(titles[side] + ': ' + sides[side].map(function (item) { return item.label; }).join(', '));
          at += 16;
          while (rest[side].length) {
            ctx.font = plain(34);
            var lines = wrap(ctx, rest[side][0].label, column - 44);
            if (at + lines.length * 42 > BOTTOM + 22) break;
            ctx.beginPath();
            ctx.arc(x + 16, at + 30, 5 + Balance.scoreFor(rest[side][0]) * 2, 0, Math.PI * 2);
            ctx.fillStyle = Balance.colour(Balance.groupFor(rest[side][0]), content.balance.otherColor);
            ctx.fill();
            if (Balance.ringed(Balance.groupFor(rest[side][0]), content.balance.otherColor)) {
              ctx.beginPath();
              ctx.arc(x + 16, at + 30, (5 + Balance.scoreFor(rest[side][0]) * 2) * 0.55, 0, Math.PI * 2);
              ctx.lineWidth = 3;
              ctx.strokeStyle = '#ffffff';
              ctx.stroke();
            }
            ctx.fillStyle = INK;
            lines.forEach(function (line) { at += 42; ctx.fillText(line, x + 44, at); });
            rest[side].shift();
          }
        });
      }
      await tipPage();
    }

    /* Posts on Instagram for what counts a lot, on cards of their own with at most three each: the glyph, the
       account, the title of the post and a code to scan. Without a code the address of the post stands there instead. */
    async function tipPage() {
      var all = postsOf(content.balance);
      if (!all.length) return;
      var text = root.XpedBalance.words(content.lang);
      var maker = await qrMaker();
      var glyph = await image(GLYPH.card);
      for (var first = 0; first < all.length; first += TIPS_PER_CARD) tipCard(all.slice(first, first + TIPS_PER_CARD), text, maker, glyph);
    }
    function tipCard(tips, text, maker, glyph) {
      var current = page(text.tipsTitle, 'balance');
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

    pages.forEach(function (made, index) {
      var pen = made.ctx;
      pen.font = plain(34);
      pen.fillStyle = '#536878';
      pen.fillText('xped.academy · ' + today(content.lang), LEFT, HEIGHT - 48);
      pages.forEach(function (_, dot) {
        pen.beginPath();
        pen.arc(WIDTH - LEFT - (pages.length - 1 - dot) * 30, HEIGHT - 60, dot === index ? 10 : 7, 0, Math.PI * 2);
        pen.fillStyle = dot === index ? '#007acc' : '#c9d3da';
        pen.fill();
      });
    });
    return Promise.all(pages.map(async function (made, index) {
      var blob = await new Promise(function (resolve) { made.canvas.toBlob(resolve, 'image/jpeg', 0.92); });
      if (!blob) throw new Error('empty');
      return { heading: made.heading, kind: made.kind, text: made.text.filter(Boolean).join(' '), blob: blob, file: new File([blob], 'xped-' + (index + 1) + '.jpg', { type: 'image/jpeg' }), width: WIDTH, height: HEIGHT };
    }));
  }

  /* Missing parts are simply left out. */
  function complete(given) {
    var content = Object.assign({ points: [], answers: [], help: [], plan: null, balance: null, note: '', sources: [], titles: {} }, given);
    // The name of the expedition, unless the author wrote another one above the cards.
    content.title = (content.titles && content.titles.course) || content.title;
    return content;
  }


  /* A complete page with text that can be selected, only visible on paper and in a PDF. */
  function printPage(content) {
    var text = words(content.lang);
    var page = el('article', 'xs-print');
    var head = el('header');
    var logo = el('img');
    logo.src = '/static/images/xped/logo_nl.svg';
    logo.alt = 'xPED';
    head.append(logo, el('p', '', today(content.lang)));
    page.append(head, el('h1', '', content.title));
    function section(heading, nodes) {
      var part = el('section');
      part.append(el('h2', '', heading));
      nodes.forEach(function (node) { part.append(node); });
      page.append(part);
    }
    function bullets(items, ordered) {
      var list = el(ordered ? 'ol' : 'ul');
      items.forEach(function (item) { list.append(el('li', '', item)); });
      return list;
    }
    if (content.points.length) section(titleOf(content, 'points'), [bullets(content.points, true)]);
    if (content.balance) {
      var columns = el('div', 'xs-print-columns');
      ['load', 'resource'].forEach(function (side) {
        var column = el('div');
        column.append(el('h3', '', content.balance.titles[side]), bullets(root.XpedBalance.byColour(content.balance.sides[side]).map(function (item) {
          return root.XpedBalance.listLine(item, content.lang, content.balance.style);
        })));
        columns.append(column);
      });
      section(titleOf(content, 'balance'), [root.XpedBalance.figure(content.balance.sides, { variant: 'scale', lang: content.lang, colors: content.balance.colors, otherColor: content.balance.otherColor }), columns]);
      var tips = postsOf(content.balance);
      if (tips.length) {
        var list = el('ul');
        tips.forEach(function (tip) {
          var item = el('li', '', tip.title + ' · ');
          var link = el('a', '', 'instagram.com/p/' + tip.post);
          link.href = 'https://www.instagram.com/p/' + tip.post + '/';
          item.append(link);
          list.append(item);
        });
        section(root.XpedBalance.words(content.lang).tipsTitle, [list]);
      }
    }
    if (content.plan) section(content.plan.heading || titleOf(content, content.plan.items.length > 1 ? 'plans' : 'plan'), [bullets(content.plan.items)]);
    if (content.answers.length) {
      section(titleOf(content, 'answers'), content.answers.map(function (entry) {
        var part = el('div', 'xs-print-answer');
        part.append(el('h3', '', entry.heading), bullets(entry.items));
        return part;
      }));
    }
    if (content.help.length || content.note) {
      section(titleOf(content, 'help'), content.help.map(function (item) {
        var part = el('div', 'xs-print-answer');
        part.append(el('h3', '', item.name));
        if (item.detail) part.append(el('p', '', item.detail));
        if (item.contact) part.append(el('p', 'xs-print-contact', item.contact));
        return part;
      }).concat(content.note ? [el('p', '', content.note)] : []));
    }
    if (content.sources && content.sources.length) section(text.sources, [bullets(content.sources)]);
    return page;
  }

  /* The author's points to remember and places to find help. An empty line is never shown. */
  function takeaway(startPage, loc) {
    var given = (startPage && startPage.takeaway) || {};
    var text = function (value) { return String(loc(value) || '').trim(); };
    return {
      points: (given.points || []).map(function (point) { return text(point.label); }).filter(Boolean),
      help: (given.help || []).map(function (entry) { return { name: text(entry.label), detail: text(entry.detail), contact: String(entry.contact || '').trim() }; })
        .filter(function (entry) { return entry.name || entry.detail || entry.contact; }),
      note: text(given.note),
      titles: Object.keys(given.titles || {}).reduce(function (all, key) { all[key] = text(given.titles[key]); return all; }, {}),
    };
  }

  function download(file) {
    var url = URL.createObjectURL(file);
    var link = el('a');
    link.href = url;
    link.download = file.name;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
  }

  /* Links to posts on Instagram for what counts a lot. Only a link: no script, frame or picture from Instagram.
     One post stands under its heading; more posts are in a box that opens like the sources do, closed at first,
     with their number in its line. */
  function tipLinks(tips, lang) {
    var text = root.XpedBalance.words(lang);
    var list = tipList(tips, text);
    if (tips.length > 1) {
      var shell = el('section', 'xped-sources-shell xs-tips');
      // The same heading as with one tip, for screen readers; the line of the box says it on the screen.
      var hidden = el('h2', 'sr-only', text.tipsTitle);
      hidden.id = 'xs-tips-' + Math.random().toString(36).slice(2, 8);
      shell.setAttribute('aria-labelledby', hidden.id);
      shell.append(hidden);
      var box = el('details', 'xped-details xped-sources-box xs-tips-box');
      // Its own look and animation, as the sources have; the shared disclosure script leaves it alone.
      box._appDisclosure = true;
      var summary = el('summary', 'xped-sources-summary');
      var tri = el('span', 'xped-sources-tri');
      tri.setAttribute('aria-hidden', 'true');
      summary.append(tri, el('span', 'xped-sources-label', root.XpedBalance.fill(text.tipsCount, { count: tips.length })));
      var body = el('div', 'xped-details-body xped-sources-body xs-tips-body');
      body.append(list);
      box.append(summary, body);
      shell.append(box);
      return shell;
    }
    var part = el('section', 'xs-tips');
    var heading = el('h2', 'xs-tips-title', text.tipsTitle);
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

  /* The cards, with the buttons to keep them. The pictures are ready before anybody taps:
     an iPhone only opens its share screen directly after a tap. */
  function cardsPanel(given) {
    var content = complete(given);
    var text = words(content.lang);
    var agent = navigator.userAgent || '';
    var apple = /iP(hone|ad|od)/.test(agent) || (/Macintosh/.test(agent) && navigator.maxTouchPoints > 1);
    var inApp = /FBAN|FBAV|Instagram|LinkedInApp|Snapchat|TikTok/i.test(agent);
    var touch = !!(root.matchMedia && root.matchMedia('(pointer: coarse)').matches);
    var box = el('section', 'xs-panel');
    var strip = el('div', 'xs-strip');
    strip.tabIndex = 0;
    var swipe = el('p', 'xs-swipe', text.swipe);
    var save = el('button', 'xs-save', touch ? text.save : text.download);
    save.type = 'button';
    var pdf = el('button', 'xs-pdf', text.pdf);
    pdf.type = 'button';
    var status = el('p', 'xs-status', text.making);
    status.setAttribute('role', 'status');
    var buttons = el('div', 'xs-buttons');
    buttons.append(save, pdf);
    box.append(strip, swipe, buttons, status);
    if (postsOf(content.balance).length) box.append(tipLinks(postsOf(content.balance), content.lang));
    var cards = [];
    swipe.hidden = true;

    if (inApp) box.append(el('p', 'xs-how', text.inApp));
    else if (apple) {
      var how = el('details', 'xs-how');
      how.append(el('summary', '', text.how));
      var steps = el('ol');
      how.append(steps, el('p', '', text.hold));
      box.append(how);
    }

    makeCards(content).then(function (made) {
      cards = made;
      status.textContent = '';
      swipe.hidden = made.length < 2;
      if (steps) text.steps.forEach(function (step) { steps.append(el('li', '', fill(step, { n: made.length }))); });
      made.forEach(function (card, index) {
        var figure = el('figure', 'xs-card');
        var picture = el('img');
        picture.width = card.width;
        picture.height = card.height;
        picture.src = URL.createObjectURL(card.blob);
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
    }).catch(function () { status.textContent = text.failed; });

    // The button always works again at once: an iPhone does not always say when its share screen closed.
    save.addEventListener('click', function () {
      if (!cards.length) return;
      var files = cards.filter(function (card) { return !card.tick || card.tick.checked; }).map(function (card) { return card.file; });
      status.textContent = files.length ? '' : text.pick;
      if (!files.length) return;
      var keep = function () { files.forEach(download); status.textContent = text.downloaded; };
      if (!touch || !navigator.share || (navigator.canShare && !navigator.canShare({ files: files }))) { keep(); return; }
      navigator.share({ files: files }).then(function () { status.textContent = text.saved; }, function (error) {
        if (!error || error.name !== 'AbortError') keep();
      });
    });
    pdf.addEventListener('click', function () {
      document.querySelectorAll('.xs-print').forEach(function (old) { old.remove(); });
      document.body.append(printPage(content));
      if (apple) status.textContent = text.pdfHow;
      root.print();
    });
    return box;
  }

  root.XpedSummaryCard = { makeCards: makeCards, panel: cardsPanel, printPage: printPage, takeaway: takeaway, words: words };
})(window);
