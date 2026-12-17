/* Colours in drawing code, and the instruction an AI model gets to draw one.
   Works on the text of the code, so it runs in the browser and in unit tests alike. */
(function (root) {
  'use strict';

  // The xPED colours an author picks from. The names are shown next to the swatches.
  var PALETTE = [
    { hex: '#062940', nl: 'Donkerblauw', de: 'Dunkelblau' },
    { hex: '#007acc', nl: 'Blauw', de: 'Blau' },
    { hex: '#e0f0fb', nl: 'Lichtblauw', de: 'Hellblau' },
    { hex: '#116c59', nl: 'Donkergroen', de: 'Dunkelgrün' },
    { hex: '#1fe4a9', nl: 'Mint', de: 'Mint' },
    { hex: '#76f6cf', nl: 'Lichtmint', de: 'Hellmint' },
    { hex: '#ffd617', nl: 'Geel', de: 'Gelb' },
    { hex: '#f5b700', nl: 'Oker', de: 'Ocker' },
    { hex: '#f27874', nl: 'Koraal', de: 'Koralle' },
    { hex: '#c64038', nl: 'Rood', de: 'Rot' },
    { hex: '#f9d9d4', nl: 'Zachtroze', de: 'Zartrosa' },
    { hex: '#faf8f4', nl: 'Zand', de: 'Sand' },
    { hex: '#ffffff', nl: 'Wit', de: 'Weiß' },
    { hex: '#526776', nl: 'Grijs', de: 'Grau' },
  ];
  // Everyday names for colours outside the palette, so an author reads "Huidskleur" instead of a code.
  var NAMES = [
    { hex: '#000000', nl: 'Zwart', de: 'Schwarz' },
    { hex: '#3c3c3c', nl: 'Donkergrijs', de: 'Dunkelgrau' },
    { hex: '#8a8a8a', nl: 'Grijs', de: 'Grau' },
    { hex: '#d4d4d4', nl: 'Lichtgrijs', de: 'Hellgrau' },
    { hex: '#f1c7a5', nl: 'Huidskleur', de: 'Hautfarbe' },
    { hex: '#e9dcc3', nl: 'Beige', de: 'Beige' },
    { hex: '#b98a62', nl: 'Lichtbruin', de: 'Hellbraun' },
    { hex: '#6f4528', nl: 'Bruin', de: 'Braun' },
    { hex: '#f28c28', nl: 'Oranje', de: 'Orange' },
    { hex: '#8b1e1e', nl: 'Donkerrood', de: 'Dunkelrot' },
    { hex: '#f4a6c1', nl: 'Roze', de: 'Rosa' },
    { hex: '#7b4fa0', nl: 'Paars', de: 'Lila' },
    { hex: '#c9b3e6', nl: 'Lila', de: 'Flieder' },
    { hex: '#1b2f5c', nl: 'Marineblauw', de: 'Marineblau' },
    { hex: '#2bb5b0', nl: 'Turquoise', de: 'Türkis' },
    { hex: '#3c9a4b', nl: 'Groen', de: 'Grün' },
    { hex: '#a8dca0', nl: 'Lichtgroen', de: 'Hellgrün' },
    { hex: '#7a8b3a', nl: 'Olijfgroen', de: 'Olivgrün' },
  ];
  var NAMED = { white: '#ffffff', black: '#000000', red: '#ff0000', blue: '#0000ff', green: '#008000', yellow: '#ffff00',
    orange: '#ffa500', gray: '#808080', grey: '#808080', navy: '#000080', silver: '#c0c0c0', gold: '#ffd700', pink: '#ffc0cb' };
  var PAINT = /(\s)(fill|stroke|stop-color)\s*=\s*(["'])([^"']*)\3/g;
  var TAG = /<([a-zA-Z][\w:-]*)(\s[^<>]*?)?(\/?)>/g;

  /* One way of writing a colour: #rrggbb in small letters. Anything that is not a plain colour gives ''. */
  function normalise(value) {
    var text = String(value || '').trim().toLowerCase();
    if (NAMED[text]) return NAMED[text];
    var short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(text);
    if (short) return '#' + short[1] + short[1] + short[2] + short[2] + short[3] + short[3];
    if (/^#[0-9a-f]{6}$/.test(text)) return text;
    var rgb = /^rgba?\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})/.exec(text);
    if (rgb) {
      return '#' + [rgb[1], rgb[2], rgb[3]].map(function (part) {
        return ('0' + Math.min(255, Number(part)).toString(16)).slice(-2);
      }).join('');
    }
    return '';
  }

  // The start tag of a drawing, with only attributes in it: "begin met <svg en ..." in a pasted chat is not one.
  var START = /<svg(?=[\s>\/])(?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*\s*\/?>/i;
  var XML_ENTITIES = { amp: 1, lt: 1, gt: 1, quot: 1, apos: 1 };
  // Named characters that AI models write as in HTML, which a drawing only knows by number.
  var ENTITIES = { nbsp: 160, eacute: 233, euml: 235, iuml: 239, ouml: 246, uuml: 252, auml: 228, egrave: 232,
    agrave: 224, ccedil: 231, ndash: 8211, mdash: 8212, hellip: 8230, lsquo: 8216, rsquo: 8217, ldquo: 8220,
    rdquo: 8221, middot: 183, deg: 176, times: 215, euro: 8364 };

  /* What a chat app's copy button does to code that is not in a code block: a backslash before every
     punctuation mark and at the end of each line, and indents written as &#x20;. This undoes it. */
  function unescapeMarkdown(text) {
    if (!/\\</.test(text)) return text;
    return text.replace(/\\\r?\n/g, '\n').replace(/\\([!-\/:-@[-`{-~])/g, '$1').replace(/&#x20;|&#32;/g, ' ');
  }

  // Two standalone answers are ambiguous. A nested SVG inside a single answer is fine.
  function severalDrawings(source) {
    var depth = 0, roots = 0;
    var tags = new RegExp(START.source + '|<\\/svg\\s*>', 'ig'), tag;
    while ((tag = tags.exec(source))) {
      if (tag[0][1] === '/') depth = Math.max(0, depth - 1);
      else {
        if (!depth && ++roots > 1) return true;
        if (!tag[0].endsWith('/>')) depth++;
      }
    }
    return false;
  }

  /* Only the drawing out of what someone pasted: AI models add ``` and sentences around it, notes inside it
     (<!-- -->) and characters such as & and &nbsp; that a drawing cannot hold as they are. */
  function extractSvg(text) {
    var source = unescapeMarkdown(String(text || '')).replace(/<!--[\s\S]*?-->/g, '');
    var found = START.exec(source);
    var end = source.toLowerCase().lastIndexOf('</svg>');
    if (!found || end < found.index || severalDrawings(source)) return '';
    return source.slice(found.index, end + 6)
      .replace(/&([a-zA-Z][a-zA-Z0-9]*);/g, function (all, name) {
        return XML_ENTITIES[name] ? all : ENTITIES[name] ? '&#' + ENTITIES[name] + ';' : '&amp;' + name + ';';
      })
      .replace(/&(?!(?:#\d+|#x[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);)/g, '&amp;')
      .trim();
  }

  /* Keep the whole reply intact if we cannot extract a single drawing. */
  function pasteProblem(text) {
    var source = unescapeMarkdown(String(text || '')).replace(/<!--[\s\S]*?-->/g, '');
    var found = START.exec(source);
    if (!found) return 'missing';
    if (severalDrawings(source)) return 'several';
    return source.toLowerCase().lastIndexOf('</svg>') < found.index ? 'cut' : '';
  }

  /* Every colour in the drawing, the most used first, with what it colours. */
  function colours(markup) {
    var found = {};
    String(markup || '').replace(TAG, function (tag, name, attributes) {
      var isText = /^(text|tspan)$/i.test(name);
      String(attributes || '').replace(PAINT, function (_all, _space, attribute, _quote, value) {
        var hex = normalise(value);
        if (!hex) return '';
        var entry = found[hex] || (found[hex] = { colour: hex, count: 0, text: 0, fill: 0, stroke: 0 });
        entry.count += 1;
        if (isText && attribute === 'fill') entry.text += 1;
        else if (attribute === 'stroke') entry.stroke += 1;
        else entry.fill += 1;
        return '';
      });
      return tag;
    });
    return Object.keys(found).map(function (key) { return found[key]; })
      .sort(function (a, b) { return b.count - a.count || (a.colour < b.colour ? -1 : 1); });
  }

  /* The same drawing with one colour changed everywhere it is used. */
  function replaceColour(markup, from, to) {
    var source = normalise(from);
    var target = normalise(to);
    if (!source || !target) return String(markup || '');
    return String(markup || '').replace(PAINT, function (all, space, attribute, quote, value) {
      return normalise(value) === source ? space + attribute + '=' + quote + target + quote : all;
    });
  }

  function luminance(hex) {
    var value = normalise(hex);
    if (!value) return 0;
    return [1, 3, 5].map(function (at) {
      var channel = parseInt(value.slice(at, at + 2), 16) / 255;
      return channel <= 0.03928 ? channel / 12.92 : Math.pow((channel + 0.055) / 1.055, 2.4);
    }).reduce(function (sum, channel, index) { return sum + channel * [0.2126, 0.7152, 0.0722][index]; }, 0);
  }

  /* A colour as the eye sees it (CIE Lab), to find the name that comes closest. */
  function lab(hex) {
    var value = normalise(hex);
    var linear = [1, 3, 5].map(function (at) {
      var channel = parseInt(value.slice(at, at + 2), 16) / 255;
      return channel <= 0.04045 ? channel / 12.92 : Math.pow((channel + 0.055) / 1.055, 2.4);
    });
    var xyz = [
      (linear[0] * 0.4124 + linear[1] * 0.3576 + linear[2] * 0.1805) / 0.95047,
      linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722,
      (linear[0] * 0.0193 + linear[1] * 0.1192 + linear[2] * 0.9505) / 1.08883,
    ].map(function (part) { return part > 0.008856 ? Math.cbrt(part) : 7.787 * part + 16 / 116; });
    return [116 * xyz[1] - 16, 500 * (xyz[0] - xyz[1]), 200 * (xyz[1] - xyz[2])];
  }

  /* The name of a colour in Dutch or German: its own name in the palette, otherwise the closest everyday name. */
  function nameOf(hex, lang) {
    var value = normalise(hex);
    var key = lang === 'de' ? 'de' : 'nl';
    if (!value) return '';
    var exact = PALETTE.find(function (entry) { return entry.hex === value; });
    if (exact) return exact[key];
    var target = lab(value);
    var best = null;
    PALETTE.concat(NAMES).forEach(function (entry) {
      var other = lab(entry.hex);
      var distance = Math.pow(target[0] - other[0], 2) + Math.pow(target[1] - other[1], 2) + Math.pow(target[2] - other[2], 2);
      if (!best || distance < best.distance) best = { distance: distance, name: entry[key] };
    });
    return best.name;
  }

  /* How well two colours stand apart; text needs at least 4.5. */
  function contrast(a, b) {
    var light = Math.max(luminance(a), luminance(b));
    var dark = Math.min(luminance(a), luminance(b));
    return Math.round((light + 0.05) / (dark + 0.05) * 100) / 100;
  }

  var PROMPTS = {
    nl: {
      intro: 'Maak een SVG-tekening voor een presentatie over pijneducatie (xPED).',
      animation: 'Maak een SVG-animatie met één rustige beweging. Laat een zichtbaar onderdeel bewegen en zorg dat het eindbeeld ook zonder beweging begrijpelijk is.',
      movement: 'Gebruik een echt <animate> of <animateTransform> binnen de vorm. Gebruik verschillende begin- en eindwaarden. Bijvoorbeeld <animate attributeName="opacity" from="0.3" to="1" dur="2s" repeatCount="1"/>. Geen CSS of JavaScript.',
      language: 'Schrijf alle woorden, de titel en de beschrijving in het Nederlands.',
      repair: 'Herstel je vorige antwoord. Geef één volledige SVG van <svg> tot </svg> met zichtbare vormen, zonder externe bestanden. Controleer of alle tags gesloten zijn.',
      still: 'Maak een stilstaande tekening zonder animatie.',
      subject: 'Wat de tekening laat zien: ',
      wide: 'Formaat: liggend, viewBox="0 0 1120 500". Letters minstens 20 groot.',
      upright: 'Formaat: staand voor een telefoon, viewBox="0 0 720 900". Letters minstens 40 groot.',
      rules: [
        'Gebruik alleen deze kleuren: #062940 (donkerblauw), #007ACC (blauw), #1FE4A9 (mint), #76F6CF (lichtmint), #FFD617 (geel), #F27874 (koraal), #F9D9D4 (zachtroze), #FAF8F4 (zand) en #FFFFFF (wit). Hoogstens vijf per tekening.',
        'Schrijf kleuren als fill="..." en stroke="...", nooit met style of class.',
        'Gebruik alleen svg, g, path, circle, ellipse, rect, line, polyline, polygon, text, tspan, defs, linearGradient, radialGradient, stop, clipPath, mask, title, desc, animate en animateTransform.',
        'Geen script, style, class, image, use, filter, foreignObject, koppelingen of afbeeldingen van buiten.',
        'Zet woorden als bewerkbare tekst in <text> en <tspan>. Houd ruimte vrij rond de woorden en langs de randen.',
        'Lettertype: font-family="General Sans, Arial, sans-serif". Hoogstens 12 woorden in de tekening.',
        'Zachte vormen, ronde hoeken en lichte schaduw met doorzichtige vormen. Vriendelijke figuren, niets engs.',
        'Zet een korte <title> en een <desc> van één zin bovenaan in de tekening.',
        'Hoogstens 40.000 tekens.',
      ],
      answer: 'Antwoord met alleen de SVG-code, in één codeblok (```svg ... ```). Geen uitleg en geen andere tekst.',
    },
    de: {
      intro: 'Erstelle eine SVG-Zeichnung für eine Präsentation zur Schmerzedukation (xPED).',
      animation: 'Erstelle eine SVG-Animation mit einer ruhigen Bewegung. Bewege ein sichtbares Element. Das Endbild muss auch ohne Bewegung verständlich sein.',
      movement: 'Setze ein echtes <animate> oder <animateTransform> mit verschiedenen Start- und Endwerten in die Form. Beispiel <animate attributeName="opacity" from="0.3" to="1" dur="2s" repeatCount="1"/>. Kein CSS oder JavaScript.',
      language: 'Schreibe alle Wörter, den Titel und die Beschreibung auf Deutsch.',
      repair: 'Korrigiere deine letzte Antwort. Gib genau eine vollständige SVG von <svg> bis </svg> mit sichtbaren Formen ohne externe Dateien zurück. Prüfe, ob alle Tags geschlossen sind.',
      still: 'Erstelle eine statische Zeichnung ohne Animation.',
      subject: 'Was die Zeichnung zeigt: ',
      wide: 'Format: quer, viewBox="0 0 1120 500". Schrift mindestens 20 groß.',
      upright: 'Format: hochkant für ein Smartphone, viewBox="0 0 720 900". Schrift mindestens 40 groß.',
      rules: [
        'Verwende nur diese Farben: #062940 (Dunkelblau), #007ACC (Blau), #1FE4A9 (Mint), #76F6CF (Hellmint), #FFD617 (Gelb), #F27874 (Koralle), #F9D9D4 (Zartrosa), #FAF8F4 (Sand) und #FFFFFF (Weiß). Höchstens fünf pro Zeichnung.',
        'Schreibe Farben als fill="..." und stroke="...", nie mit style oder class.',
        'Verwende nur svg, g, path, circle, ellipse, rect, line, polyline, polygon, text, tspan, defs, linearGradient, radialGradient, stop, clipPath, mask, title, desc, animate und animateTransform.',
        'Kein script, style, class, image, use, filter, foreignObject, keine Links und keine Bilder von außen.',
        'Setze Wörter als bearbeitbaren Text in <text> und <tspan>. Lasse Platz um die Wörter und an den Rändern.',
        'Schrift: font-family="General Sans, Arial, sans-serif". Höchstens 12 Wörter in der Zeichnung.',
        'Weiche Formen, runde Ecken und leichte Schatten mit durchsichtigen Formen. Freundliche Figuren, nichts Beängstigendes.',
        'Setze oben in die Zeichnung einen kurzen <title> und eine <desc> mit einem Satz.',
        'Höchstens 40.000 Zeichen.',
      ],
      answer: 'Antworte nur mit dem SVG-Code, in einem einzigen Codeblock (```svg ... ```). Keine Erklärung und kein anderer Text.',
    },
  };

  function basePrompt(lang, animation) {
    var words = PROMPTS[lang === 'de' ? 'de' : 'nl'];
    return [words.intro, animation ? words.animation : words.still]
      .concat(words.rules.map(function (rule) { return '- ' + rule; })).join('\n');
  }

  // The target language and dimensions always follow the output, including with a custom global prompt.
  function prompt(options) {
    options = options || {};
    var words = PROMPTS[options.lang === 'de' ? 'de' : 'nl'];
    var subject = String(options.subject || '').trim();
    var base = (options.prompts || {})[options.animation ? 'animation' : 'drawing'];
    return [base || basePrompt(options.lang, options.animation), subject && words.subject + subject,
      options.upright ? words.upright : words.wide, words.language, options.repair && words.repair,
      options.animation && words.movement, words.answer].filter(Boolean).join('\n');
  }

  // How wide a drawing is shown, on the beamer and upright on a phone, and the smallest letters that stay readable
  // there. The instruction above asks for letters of 20 in a width of 1120 and 40 in a width of 720.
  var SHAPES = { wide: { width: 1168, needed: 20 }, upright: { width: 358, needed: 19 } };

  // Test the cleaned drawing before offering playback. Keep these rules in sync with
  // academy_drawing_library.has_motion, which indexes the wide and phone versions.
  function plays(track) {
    var parent = track.parentElement;
    if (!parent || track.closest('defs, clipPath, mask, title, desc')) return false;
    var get = function (key) { return (track.getAttribute(key) || '').trim(); };
    var dur = /^(\d*\.?\d+)(?:ms|s)?$/.exec(get('dur'));
    var repeat = get('repeatCount');
    if (!dur || !(Number(dur[1]) > 0) || (repeat && repeat !== 'indefinite' && !(/^\d*\.?\d+$/.test(repeat) && Number(repeat) > 0))) return false;
    var transform = track.localName === 'animateTransform';
    var key = get('attributeName');
    var type = get('type') || 'translate';
    var sizes = { translate: [1, 2], scale: [1, 2], rotate: [1, 3], skewX: [1], skewY: [1] };
    var shapes = { x: ['rect', 'text', 'tspan', 'svg'], y: ['rect', 'text', 'tspan', 'svg'], r: ['circle'],
      cx: ['circle', 'ellipse'], cy: ['circle', 'ellipse'], rx: ['rect', 'ellipse'], ry: ['rect', 'ellipse'] };
    var opacity = ['opacity', 'fill-opacity', 'stroke-opacity'].includes(key);
    if (transform ? key !== 'transform' || !Object.hasOwn(sizes, type) :
      !opacity && !(Object.hasOwn(shapes, key) && shapes[key].includes(parent.localName))) return false;
    var initial = transform ? (type === 'scale' ? '1' : '0') : parent.getAttribute(key) || (opacity ? '1' : '0');
    var values = get('values') ? get('values').replace(/;$/, '').split(';') : [get('from') || initial, get('to')];
    var times = get('keyTimes').replace(/;$/, '').split(';').map(Number);
    if (get('keyTimes') && (times.length !== values.length || times[0] !== 0 || times[times.length - 1] !== 1 ||
        times.some(function (v, i) { return !Number.isFinite(v) || (i && v < times[i - 1]); }))) return false;
    var frames = new Set();
    return values.every(function (raw) {
      var parts = raw.trim().split(/\s*,\s*|\s+/);
      if (!(transform ? sizes[type] : [1]).includes(parts.length)) return false;
      if (!parts.every(function (v) { return /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(v) && Number.isFinite(Number(v)); })) return false;
      var frame = parts.map(Number);
      if (transform && parts.length === 1) {
        if (type === 'scale') frame.push(frame[0]);
        if (type === 'translate') frame.push(0);
        if (type === 'rotate') frame.push(0, 0);
      }
      frames.add(frame.join(' '));
      return true;
    }) && frames.size > 1;
  }

  function hasMotion(markup) {
    if (!markup || typeof DOMParser === 'undefined' || !markup.includes('<animate') || markup.includes('<!')) return false;
    var doc = new DOMParser().parseFromString(markup, 'image/svg+xml');
    return doc.documentElement.localName === 'svg' && !doc.querySelector('parsererror') &&
      Array.from(doc.querySelectorAll('animate, animateTransform')).some(plays);
  }

  var api = { PALETTE: PALETTE, SHAPES: SHAPES, normalise: normalise, extractSvg: extractSvg, pasteProblem: pasteProblem, colours: colours, hasMotion: hasMotion,
    replaceColour: replaceColour, contrast: contrast, nameOf: nameOf, prompt: prompt, basePrompt: basePrompt };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.XpedDrawingColors = api;
})(typeof window !== 'undefined' ? window : this);
