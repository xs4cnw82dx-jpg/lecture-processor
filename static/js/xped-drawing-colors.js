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

  /* Only the drawing out of what someone pasted: AI models often add ``` and a sentence before or after. */
  function extractSvg(text) {
    var source = String(text || '');
    var start = source.search(/<svg[\s>]/i);
    var end = source.toLowerCase().lastIndexOf('</svg>');
    if (start === -1 || end < start) return '';
    return source.slice(start, end + 6).trim();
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

  /* How well two colours stand apart; text needs at least 4.5. */
  function contrast(a, b) {
    var light = Math.max(luminance(a), luminance(b));
    var dark = Math.min(luminance(a), luminance(b));
    return Math.round((light + 0.05) / (dark + 0.05) * 100) / 100;
  }

  var PROMPTS = {
    nl: {
      intro: 'Maak een SVG-tekening voor een presentatie over pijneducatie (xPED).',
      subject: 'Wat de tekening laat zien: ',
      wide: 'Formaat: liggend, viewBox="0 0 1120 500". Letters minstens 20 groot.',
      upright: 'Formaat: staand voor een telefoon, viewBox="0 0 720 900". Letters minstens 40 groot.',
      rules: [
        'Gebruik alleen deze kleuren: #062940 (donkerblauw), #007ACC (blauw), #1FE4A9 (mint), #76F6CF (lichtmint), #FFD617 (geel), #F27874 (koraal), #F9D9D4 (zachtroze), #FAF8F4 (zand) en #FFFFFF (wit). Hoogstens vijf per tekening.',
        'Schrijf kleuren als fill="..." en stroke="...", nooit met style of class.',
        'Gebruik alleen svg, g, path, circle, ellipse, rect, line, polyline, polygon, text, tspan, defs, linearGradient, radialGradient, stop, clipPath, mask, title, desc, animate en animateTransform.',
        'Geen script, style, class, image, use, filter, foreignObject, koppelingen of afbeeldingen van buiten.',
        'Lettertype: font-family="General Sans, Arial, sans-serif". Hoogstens 12 woorden in de tekening, in het Nederlands.',
        'Zachte vormen, ronde hoeken en lichte schaduw met doorzichtige vormen. Vriendelijke figuren, niets engs.',
        'Zet een korte <title> en een <desc> van één zin bovenaan in de tekening.',
        'Hoogstens 40.000 tekens.',
      ],
      answer: 'Antwoord alleen met de SVG-code: begin met <svg en eindig met </svg>. Geen uitleg, geen ```, geen andere tekst.',
    },
    de: {
      intro: 'Erstelle eine SVG-Zeichnung für eine Präsentation zur Schmerzedukation (xPED).',
      subject: 'Was die Zeichnung zeigt: ',
      wide: 'Format: quer, viewBox="0 0 1120 500". Schrift mindestens 20 groß.',
      upright: 'Format: hochkant für ein Smartphone, viewBox="0 0 720 900". Schrift mindestens 40 groß.',
      rules: [
        'Verwende nur diese Farben: #062940 (Dunkelblau), #007ACC (Blau), #1FE4A9 (Mint), #76F6CF (Hellmint), #FFD617 (Gelb), #F27874 (Koralle), #F9D9D4 (Zartrosa), #FAF8F4 (Sand) und #FFFFFF (Weiß). Höchstens fünf pro Zeichnung.',
        'Schreibe Farben als fill="..." und stroke="...", nie mit style oder class.',
        'Verwende nur svg, g, path, circle, ellipse, rect, line, polyline, polygon, text, tspan, defs, linearGradient, radialGradient, stop, clipPath, mask, title, desc, animate und animateTransform.',
        'Kein script, style, class, image, use, filter, foreignObject, keine Links und keine Bilder von außen.',
        'Schrift: font-family="General Sans, Arial, sans-serif". Höchstens 12 Wörter in der Zeichnung, auf Deutsch.',
        'Weiche Formen, runde Ecken und leichte Schatten mit durchsichtigen Formen. Freundliche Figuren, nichts Beängstigendes.',
        'Setze oben in die Zeichnung einen kurzen <title> und eine <desc> mit einem Satz.',
        'Höchstens 40.000 Zeichen.',
      ],
      answer: 'Antworte nur mit dem SVG-Code: beginne mit <svg und ende mit </svg>. Keine Erklärung, keine ```, kein anderer Text.',
    },
  };

  /* The whole instruction, ready to paste into ChatGPT, Claude, Gemini or Copilot. */
  function prompt(options) {
    var words = PROMPTS[options && options.lang === 'de' ? 'de' : 'nl'];
    var subject = String((options && options.subject) || '').trim();
    return [words.intro, subject ? words.subject + subject : '', options && options.upright ? words.upright : words.wide]
      .concat(words.rules.map(function (rule) { return '- ' + rule; }), words.answer)
      .filter(Boolean).join('\n');
  }

  var api = { PALETTE: PALETTE, normalise: normalise, extractSvg: extractSvg, colours: colours,
    replaceColour: replaceColour, contrast: contrast, prompt: prompt };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.XpedDrawingColors = api;
})(typeof window !== 'undefined' ? window : this);
