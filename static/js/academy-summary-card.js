(function (root) {
  'use strict';

  function wrapLines(ctx, text, maxWidth) {
    var words = String(text || '').split(/\s+/).filter(Boolean);
    if (!words.length) return [];
    var lines = [];
    var current = words[0];
    for (var i = 1; i < words.length; i++) {
      var next = current + ' ' + words[i];
      if (ctx.measureText(next).width <= maxWidth) {
        current = next;
      } else {
        lines.push(current);
        current = words[i];
      }
    }
    lines.push(current);
    return lines;
  }

  // Keeps at most `maxLines` lines and ends a shortened last line with an ellipsis.
  function clampLines(ctx, lines, maxLines, maxWidth) {
    if (lines.length <= maxLines) return lines;
    var kept = lines.slice(0, maxLines);
    var last = kept[maxLines - 1];
    while (last && ctx.measureText(last + '…').width > maxWidth) last = last.slice(0, -1).trimEnd();
    kept[maxLines - 1] = last + '…';
    return kept;
  }

  var DEFAULTS = {
    nl: { title: 'Mijn xPEDitie', filename: 'xped-samenvatting.png', shareTitle: 'xPED samenvatting' },
    de: { title: 'Meine xPEDitie', filename: 'xped-zusammenfassung.png', shareTitle: 'xPED Zusammenfassung' },
  };

  function defaultsFor(options) {
    var lang = String((options && options.lang) || document.documentElement.lang || 'nl').slice(0, 2);
    return DEFAULTS[lang] || DEFAULTS.nl;
  }

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function loadLogo(src) {
    return new Promise(function (resolve) {
      var img = new Image();
      img.onload = function () { resolve(img); };
      img.onerror = function () { resolve(null); };
      img.src = src;
    });
  }

  async function renderSummaryCanvas(options) {
    var title = String(options.title || defaultsFor(options).title).trim();
    var subtitle = String(options.subtitle || '').trim();
    var sections = Array.isArray(options.sections) ? options.sections : [];
    var footer = String(options.footer || 'xped.academy').trim();

    var width = 1080;
    var pad = 64;
    var innerW = width - pad * 2;
    var measureCanvas = document.createElement('canvas');
    measureCanvas.width = width;
    measureCanvas.height = 100;
    var mctx = measureCanvas.getContext('2d');

    // Compute dynamic height so cards never clip
    var y = 260;
    var layoutCards = [];
    sections.forEach(function (sec) {
      var items = (sec.items || []).filter(Boolean);
      if (!items.length) return;
      var cardTop = y;
      var cursor = cardTop + 34;
      cursor += 38; // section heading
      var renderedItems = [];
      mctx.font = '500 28px "General Sans", system-ui, -apple-system, sans-serif';
      items.slice(0, 8).forEach(function (item) {
        var lines = wrapLines(mctx, item, innerW - 96);
        renderedItems.push({ lines: lines, startY: cursor });
        cursor += lines.length * 38 + 18;
      });
      var cardHeight = Math.max(120, cursor - cardTop + 20);
      layoutCards.push({
        heading: sec.heading || '',
        tone: sec.tone || 'mint',
        y: cardTop,
        h: cardHeight,
        items: renderedItems,
      });
      y = cardTop + cardHeight + 28;
    });

    var height = Math.max(1200, y + 120);
    var canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    var ctx = canvas.getContext('2d');

    // Warm Sand background
    ctx.fillStyle = '#FAF8F4';
    ctx.fillRect(0, 0, width, height);

    // Top Deep Navy header band
    ctx.fillStyle = '#062940';
    ctx.fillRect(0, 0, width, 212);

    // Emerald Mint accent strip
    ctx.fillStyle = '#12B37E';
    ctx.fillRect(0, 212, width, 10);

    // xPED logo mark
    var logo = await loadLogo('/static/images/xped/xped-beeldmerk-kleur.png');
    if (logo) {
      ctx.drawImage(logo, pad, 42, 68, 68);
    }

    ctx.fillStyle = '#B7EEDB';
    ctx.font = '600 24px "General Sans", system-ui, -apple-system, sans-serif';
    ctx.fillText('xPEDitie Pijn', pad + (logo ? 86 : 0), 70);

    ctx.fillStyle = '#FFFFFF';
    ctx.font = '700 40px "Nohemi", "General Sans", system-ui, -apple-system, sans-serif';
    var titleWidth = innerW - (logo ? 96 : 0);
    var titleLines = clampLines(ctx, wrapLines(ctx, title, titleWidth), 2, titleWidth);
    titleLines.forEach(function (line, index) {
      ctx.fillText(line, pad + (logo ? 86 : 0), (titleLines.length > 1 ? 116 : 124) + index * 44);
    });

    if (subtitle) {
      ctx.fillStyle = '#D6E8F0';
      ctx.font = '400 24px "General Sans", system-ui, -apple-system, sans-serif';
      var subLines = clampLines(ctx, wrapLines(ctx, subtitle, innerW), 1, innerW);
      ctx.fillText(subLines[0] || '', pad, titleLines.length > 1 ? 196 : 178);
    }

    var toneColors = {
      mint: '#116C59',
      blue: '#0C4D7A',
      amber: '#B47409',
      coral: '#C64038',
    };

    layoutCards.forEach(function (card) {
      // Card container
      ctx.fillStyle = '#FFFFFF';
      roundRect(ctx, pad, card.y, innerW, card.h, 24);
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#E5E1D8';
      ctx.stroke();

      // Small colored pill dot beside heading
      var accent = toneColors[card.tone] || toneColors.mint;
      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.arc(pad + 34, card.y + 44, 8, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#062940';
      ctx.font = '700 28px "General Sans", system-ui, -apple-system, sans-serif';
      ctx.fillText(card.heading, pad + 56, card.y + 54);

      ctx.fillStyle = '#1E3342';
      ctx.font = '500 28px "General Sans", system-ui, -apple-system, sans-serif';
      card.items.forEach(function (item) {
        item.lines.forEach(function (line, lineIdx) {
          var prefix = lineIdx === 0 ? '•  ' : '    ';
          ctx.fillText(prefix + line, pad + 32, item.startY + 26 + lineIdx * 38);
        });
      });
    });

    // Footer
    ctx.fillStyle = '#536878';
    ctx.font = '500 22px "General Sans", system-ui, -apple-system, sans-serif';
    var dateStr = new Date().toLocaleDateString(options.lang === 'de' ? 'de-DE' : 'nl-NL', {
      day: 'numeric', month: 'long', year: 'numeric',
    });
    ctx.fillText(footer + '  |  ' + dateStr, pad, height - 44);

    return canvas;
  }

  async function saveAsImage(options) {
    var canvas = await renderSummaryCanvas(options || {});
    var blob = await new Promise(function (resolve) {
      canvas.toBlob(resolve, 'image/png');
    });
    if (!blob) throw new Error('Could not generate image.');
    var filename = (options && options.filename) || defaultsFor(options).filename;
    var file = typeof File === 'function' ? new File([blob], filename, { type: 'image/png' }) : null;

    // On iOS/Android, Web Share API lets the user save straight into Photos/Gallery in one tap.
    if (file && navigator.share && (!navigator.canShare || navigator.canShare({ files: [file] }))) {
      try {
        await navigator.share({
          files: [file],
          title: (options && options.title) || defaultsFor(options).shareTitle,
        });
        return 'shared';
      } catch (err) {
        if (err && err.name === 'AbortError') return 'cancelled';
      }
    }

    var url = URL.createObjectURL(blob);
    var anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
    return 'downloaded';
  }

  root.XpedSummaryCard = {
    renderSummaryCanvas: renderSummaryCanvas,
    saveAsImage: saveAsImage,
  };
})(window);
