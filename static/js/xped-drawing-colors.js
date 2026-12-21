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
      drawing: `Je bent illustrator voor xPED, een presentatie waarin mensen met langdurige pijn leren hoe pijn werkt. Maak één stilstaande tekening als SVG-code. Schrijf de code zelf en genereer geen plaatje.

JOUW VRIJHEID
Kies zelf het beeld dat dit idee het snelst duidelijk maakt: een scène, een metafoor, een doorsnede van het lichaam, een vergelijking, een stroomschema of iets wat je zelf bedenkt. Compositie, figuren, details en kleurgebruik zijn aan jou. Neem de ruimte voor een uitgewerkte illustratie met eigen vormen, lagen en kleine details die iets vertellen. Kies alleen voor vakjes met tekst als het idee echt een schema is.
Iemand achter in de zaal moet binnen vijf seconden zien waar het over gaat. Geef het beeld daarom één duidelijk middelpunt. Details eromheen mogen het verhaal verrijken, zolang ze kleiner en rustiger blijven dan dat middelpunt.
Is er een voorbeeld of schets meegestuurd? Volg bij een schets de opbouw en de bedoeling. Gebruik een voorbeeld als inspiratie voor stijl, sfeer en detailniveau, en maak daarna een eigen ontwerp.

STIJL VAN XPED
- Platte, vriendelijke illustratie: effen kleurvlakken, donkerblauwe contouren van ongeveer 3 dik met ronde uiteinden, ronde hoeken en een lichte zandkleurige achtergrond.
- Basiskleuren: #062940 donkerblauw (contouren en tekst), #007ACC blauw, #1FE4A9 mint, #76F6CF lichtmint, #FFD617 geel, #F27874 koraal, #F9D9D4 zachtroze, #FAF8F4 zand en #FFFFFF wit.
- Tinten hiervan mogen ook, en natuurlijke kleuren waar het beeld erom vraagt, zoals huid, haar, planten of hout. Houd het geheel rustig: een paar kleuren voeren de boventoon.
- Hebben kleuren een betekenis, gebruik dan koraal voor gevaar of alarm, blauw voor rust en veiligheid, mint voor herstel en geel voor een signaal of aandacht.
- Lettertype: font-family="General Sans, Arial, sans-serif". Voor een kop: font-family="Nohemi, General Sans, sans-serif" met font-weight="700".
- Houd tekst goed leesbaar: donkerblauw of blauw op een lichte ondergrond, wit op een donkere. Koraal, geel en mint zijn voor vlakken en lijnen, niet voor letters.
- Teken geen logo.

INHOUD
- Gebruik gewone woorden die iedereen kent en spreek de kijker aan met 'je'.
- Pijn is een alarm dat beschermt, geen bewijs van schade. Teken dus geen kapotte, bloedende of versleten lichaamsdelen en niets dat angst oproept.
- Verzin geen cijfers, onderzoeken of medische beweringen die niet in de opdracht staan.
- Gebruik zo weinig woorden als het beeld nodig heeft. Richtlijn: tot ongeveer 20 woorden voor een scène en tot ongeveer 45 voor een schema. Schrijf korte labels, geen alinea's.

TECHNIEK (xPED haalt alles weg wat hier niet staat)
- Elementen: svg, g, path, circle, ellipse, rect, line, polyline, polygon, text, tspan, defs, linearGradient, radialGradient, stop, clipPath, mask, title, desc.
- Dus geen style, class, script, filter, use, symbol, marker, pattern, image, textPath of links. Teken een pijlpunt als path en schrijf een herhaalde vorm opnieuw uit.
- Zet opmaak in losse attributen: fill, fill-opacity, stroke, stroke-width, stroke-linecap, stroke-linejoin, stroke-dasharray, stroke-opacity, opacity, transform, stop-color, stop-opacity, en voor tekst font-size, font-weight, font-style, text-anchor en letter-spacing. transform-origin werkt niet. Schrijf kleuren als hexcode.
- Verlopen, clip-path en mask werken via url(#id). Maak schaduw en gloed met doorzichtige vormen of een radialGradient.
- Zet woorden als echte tekst in <text> of <tspan>, nooit als getekende vorm. SVG breekt regels niet zelf af: geef elke regel een eigen <text> of <tspan>.
- Zet bovenaan een korte <title> en een <desc> van één zin.
- Hoogstens 40.000 tekens.

CONTROLEER VOORDAT JE ANTWOORDT
- Past elke tekst? Reken op ongeveer 0,55 × de lettergrootte per teken, en 0,6 bij vette letters. Houd 16 ruimte tot de rand van een vak en 24 tot de rand van het beeld.
- Overlapt niets per ongeluk? Wat later in de code staat, ligt bovenop.
- Beginnen en eindigen lijnen en pijlen precies bij de vorm waar ze bij horen, en sluiten lichaamsdelen op elkaar aan?
- Zijn alle tags gesloten?`,
      animation: `Je bent illustrator en animator voor xPED, een presentatie waarin mensen met langdurige pijn leren hoe pijn werkt. Maak één animatie als SVG-code. Schrijf de code zelf en genereer geen plaatje of video.

JOUW VRIJHEID
Kies zelf het beeld dat dit idee het snelst duidelijk maakt: een scène, een metafoor, een doorsnede van het lichaam, een vergelijking, een stroomschema of iets wat je zelf bedenkt. Compositie, figuren, details en kleurgebruik zijn aan jou. Neem de ruimte voor een uitgewerkte illustratie met eigen vormen, lagen en kleine details die iets vertellen. Kies alleen voor vakjes met tekst als het idee echt een schema is.
Iemand achter in de zaal moet binnen vijf seconden zien waar het over gaat. Geef het beeld daarom één duidelijk middelpunt. Details eromheen mogen het verhaal verrijken, zolang ze kleiner en rustiger blijven dan dat middelpunt.
Is er een voorbeeld of schets meegestuurd? Volg bij een schets de opbouw en de bedoeling. Gebruik een voorbeeld als inspiratie voor stijl, sfeer en detailniveau, en maak daarna een eigen ontwerp.

STIJL VAN XPED
- Platte, vriendelijke illustratie: effen kleurvlakken, donkerblauwe contouren van ongeveer 3 dik met ronde uiteinden, ronde hoeken en een lichte zandkleurige achtergrond.
- Basiskleuren: #062940 donkerblauw (contouren en tekst), #007ACC blauw, #1FE4A9 mint, #76F6CF lichtmint, #FFD617 geel, #F27874 koraal, #F9D9D4 zachtroze, #FAF8F4 zand en #FFFFFF wit.
- Tinten hiervan mogen ook, en natuurlijke kleuren waar het beeld erom vraagt, zoals huid, haar, planten of hout. Houd het geheel rustig: een paar kleuren voeren de boventoon.
- Hebben kleuren een betekenis, gebruik dan koraal voor gevaar of alarm, blauw voor rust en veiligheid, mint voor herstel en geel voor een signaal of aandacht.
- Lettertype: font-family="General Sans, Arial, sans-serif". Voor een kop: font-family="Nohemi, General Sans, sans-serif" met font-weight="700".
- Houd tekst goed leesbaar: donkerblauw of blauw op een lichte ondergrond, wit op een donkere. Koraal, geel en mint zijn voor vlakken en lijnen, niet voor letters.
- Teken geen logo.

INHOUD
- Gebruik gewone woorden die iedereen kent en spreek de kijker aan met 'je'.
- Pijn is een alarm dat beschermt, geen bewijs van schade. Teken dus geen kapotte, bloedende of versleten lichaamsdelen en niets dat angst oproept.
- Verzin geen cijfers, onderzoeken of medische beweringen die niet in de opdracht staan.
- Gebruik zo weinig woorden als het beeld nodig heeft. Richtlijn: tot ongeveer 20 woorden voor een scène en tot ongeveer 45 voor een schema. Schrijf korte labels, geen alinea's.

BEWEGING
Vertel een klein verhaal in de tijd: wat ziet de kijker eerst, wat gebeurt er dan en waar eindigt het? Er mogen meerdere onderdelen na elkaar of tegelijk bewegen, zolang de beweging iets uitlegt. Denk aan een signaal dat reist, een alarm dat rustiger wordt of een weg die zich opent. Houd het rustig en zonder geflits, met een totale duur van ongeveer 3 tot 10 seconden.

Zo werkt tijd in xPED:
- Alles start op 0 seconden. xPED haalt begin, end, fill="freeze" en additive weg.
- Na afloop springt elk onderdeel terug naar zijn gewone attributen. Teken daarom eerst het complete eindbeeld en laat de animatie daarnaartoe lopen. De laatste waarde is dus gelijk aan de gewone waarde. Zorg dat het eindbeeld het hele verhaal vertelt, want zo ziet de kijker het ook als de animatie uit staat.
- Laat iets later beginnen door de beginwaarde vast te houden met values en keyTimes. Dit verschijnt tussen seconde 2 en 3: <animate attributeName="opacity" values="0;0;1" keyTimes="0;0.67;1" dur="3s"/>
- values en keyTimes hebben evenveel waarden. keyTimes loopt van 0 tot en met 1.
- Geef alle onderdelen van het verhaal dezelfde dur en regel hun moment met keyTimes. Dan blijft alles gelijk lopen als de animatie wordt herhaald.
- Kies voor calcMode uit linear, discrete, paced of spline. Gebruik paced alleen als de snelheid gelijk moet blijven. Dan negeert de browser keyTimes.
- Laat een beweging rustig beginnen en eindigen met calcMode="spline". Geef in keySplines per interval tussen twee keyTimes vier getallen van 0 tot en met 1. Bij drie waarden past bijvoorbeeld keyTimes="0;0.5;1" keySplines="0.42 0 0.58 1;0.42 0 0.58 1".
- Met extra tussenwaarden maak je een beweging vloeiend, bijvoorbeeld snel beginnen en zacht landen.

Dit kun je animeren:
- <animate>: opacity, fill-opacity, stroke-opacity, stroke-dashoffset, x, y, cx, cy, r, rx en ry.
- <animateTransform attributeName="transform">: type translate, scale, rotate, skewX en skewY.
- Andere eigenschappen haalt xPED weg, ook width, height, d, fill, stroke en stroke-width.

Handige oplossingen:
- animateTransform vervangt de transform van hetzelfde element. Zet de plaats op een buitenste <g> en de beweging op een <g> daarbinnen.
- Draaien om een punt: zet het draaipunt in elke waarde, bijvoorbeeld values="0 200 150;12 200 150;0 200 150".
- Groeien vanuit een punt: buitenste <g transform="translate(x y)">, daarbinnen een <g> met de scale-animatie en de vorm getekend rond 0,0.
- Laat een lijn van 300 eenheden zichzelf tekenen. Zet stroke-dasharray="300" stroke-dashoffset="0" op de lijn en plaats daarin <animate attributeName="stroke-dashoffset" values="300;0" keyTimes="0;1" dur="3s"/>.
- xPED verwijdert pathLength. Weet je de lengte van een bocht niet precies? Rond de lengte naar boven af voor zowel de streep als de beginafstand. Zo voorkom je gaten in de lijn.
- Je kunt een lijn ook onthullen met een clipPath. Schuif een rechthoek in een clipPath over de lijn. Voorbeeld: <clipPath id="lijn1"><rect x="200" y="80" width="300" height="60"><animateTransform attributeName="transform" type="translate" values="-300 0;-300 0;0 0" keyTimes="0;0.4;1" dur="3s"/></rect></clipPath> en op de lijn clip-path="url(#lijn1)".
- Iets langs een bocht laten reizen: geef translate meerdere punten van de route achter elkaar in values, met bijpassende keyTimes. Iets dat aan het eind weg moet zijn, krijgt gewoon opacity="0" en is alleen tijdens de animatie zichtbaar.
- Van kleur veranderen: leg twee versies op elkaar en laat de bovenste verschijnen of verdwijnen.
- Blijven bewegen: repeatCount="indefinite" met een gelijke begin- en eindwaarde. Gebruik dit alleen voor iets kleins, zoals een zachte hartslag.
- Laat minstens één zichtbare vorm zelf bewegen. Alleen beweging in een clipPath of mask herkent xPED niet als animatie.

TECHNIEK (xPED haalt alles weg wat hier niet staat)
- Elementen: svg, g, path, circle, ellipse, rect, line, polyline, polygon, text, tspan, defs, linearGradient, radialGradient, stop, clipPath, mask, title, desc, animate en animateTransform.
- Dus geen style, class, script, filter, use, symbol, marker, pattern, image, textPath of links. Teken een pijlpunt als path en schrijf een herhaalde vorm opnieuw uit.
- Zet opmaak in losse attributen: fill, fill-opacity, stroke, stroke-width, stroke-linecap, stroke-linejoin, stroke-dasharray, stroke-dashoffset, stroke-opacity, opacity, transform, stop-color, stop-opacity, en voor tekst font-size, font-weight, font-style, text-anchor en letter-spacing. transform-origin werkt niet. Schrijf kleuren als hexcode.
- Verlopen, clip-path en mask werken via url(#id). Maak schaduw en gloed met doorzichtige vormen of een radialGradient.
- Zet woorden als echte tekst in <text> of <tspan>, nooit als getekende vorm. SVG breekt regels niet zelf af: geef elke regel een eigen <text> of <tspan>.
- Zet bovenaan een korte <title> en een <desc> van één zin.
- Hoogstens 40.000 tekens.

CONTROLEER VOORDAT JE ANTWOORDT
- Past elke tekst? Reken op ongeveer 0,55 × de lettergrootte per teken, en 0,6 bij vette letters. Houd 16 ruimte tot de rand van een vak en 24 tot de rand van het beeld.
- Overlapt niets per ongeluk? Wat later in de code staat, ligt bovenop.
- Beginnen en eindigen lijnen en pijlen precies bij de vorm waar ze bij horen, en sluiten lichaamsdelen op elkaar aan?
- Klopt het eindbeeld zonder animatie, en is elke laatste waarde gelijk aan de gewone waarde?
- Zijn alle tags gesloten?`,
      movement: 'Gebruik echte <animate>- of <animateTransform>-elementen met values en keyTimes, en laat minstens één zichtbare vorm zelf bewegen. Geen CSS of JavaScript.',
      language: 'Schrijf alle woorden, de titel en de beschrijving in het Nederlands.',
      repair: 'Herstel je vorige antwoord. Geef één volledige SVG van <svg> tot </svg> met zichtbare vormen, zonder externe bestanden. Controleer of alle tags gesloten zijn.',
      animatedSubject: 'Wat de animatie laat zien: ',
      subject: 'Wat de tekening laat zien: ',
      wide: 'Formaat: liggend, viewBox="0 0 1120 500". Letters minstens 20 groot.',
      upright: 'Formaat: staand voor een telefoon, viewBox="0 0 720 900". Letters minstens 40 groot.',
      answer: 'Antwoord met alleen de SVG-code, in één codeblok (```svg ... ```). Geen uitleg en geen andere tekst.',
    },
    de: {
      drawing: `Du illustrierst für xPED, eine Präsentation, in der Menschen mit anhaltenden Schmerzen lernen, wie Schmerz entsteht. Erstelle eine einzelne statische Zeichnung als SVG-Code. Schreibe den Code selbst und erzeuge kein Bild.

DEIN SPIELRAUM
Wähle selbst, welches Bild die Idee am schnellsten verständlich macht. Das kann eine Szene sein, eine Metapher, ein Querschnitt durch den Körper, ein Vergleich, ein Flussdiagramm oder etwas, das du selbst erfindest. Komposition, Figuren, Details und Farbgebung liegen bei dir. Nimm dir Raum für eine ausgearbeitete Illustration mit eigenen Formen, mehreren Ebenen und kleinen Details, die etwas erzählen. Verwende Kästchen mit Text nur, wenn die Idee wirklich ein Schaubild erfordert.
Auch in der letzten Reihe soll man innerhalb von fünf Sekunden erkennen, worum es geht. Gib dem Bild deshalb einen klaren Blickfang. Details rundherum dürfen die Geschichte bereichern, solange sie kleiner und dezenter bleiben als der Blickfang selbst.
Liegt ein Beispiel oder eine Skizze bei? Orientiere dich bei einer Skizze am Aufbau und an der beabsichtigten Aussage. Lass dich von Stil, Stimmung und Detailgrad eines Beispiels inspirieren und entwirf dann dein eigenes Bild.

STIL VON XPED
- Freundliche, flächige Illustration mit einfarbigen Flächen, dunkelblauen Konturen von etwa 3 Einheiten Stärke mit runden Enden, abgerundeten Ecken und einem hellen sandfarbenen Hintergrund.
- Grundfarben sind #062940 Dunkelblau (Konturen und Text), #007ACC Blau, #1FE4A9 Mint, #76F6CF Hellmint, #FFD617 Gelb, #F27874 Koralle, #F9D9D4 Zartrosa, #FAF8F4 Sand und #FFFFFF Weiß.
- Auch Abstufungen dieser Farben sind erlaubt, ebenso natürliche Farben, wo das Motiv sie verlangt, etwa bei Haut, Haaren, Pflanzen oder Holz. Lass für ein ruhiges Gesamtbild einige wenige Farben vorherrschen.
- Haben die Farben eine Bedeutung, verwende Koralle für Gefahr oder Alarm, Blau für Ruhe und Sicherheit, Mint für Erholung und Gelb für ein Signal oder Aufmerksamkeit.
- Verwende font-family="General Sans, Arial, sans-serif". Für eine Überschrift nimm font-family="Nohemi, General Sans, sans-serif" mit font-weight="700".
- Achte auf gute Lesbarkeit. Setze dunkelblaue oder blaue Schrift auf hellen Grund und weiße Schrift auf dunklen Grund. Verwende Koralle, Gelb und Mint nur für Flächen und Linien.
- Zeichne kein Logo.

INHALT
- Verwende geläufige Wörter und sprich die Betrachtenden mit „Sie“ an.
- Schmerz ist ein schützendes Alarmsignal und kein Beweis für einen Schaden. Zeige deshalb keine kaputten, blutenden oder abgenutzten Körperteile und nichts, was Angst macht.
- Erfinde keine Zahlen, Studien oder medizinischen Aussagen, die im Auftrag nicht vorkommen.
- Verwende nur so viele Wörter, wie das Bild braucht. Als Richtwert gelten bis zu etwa 20 Wörter für eine Szene und bis zu etwa 45 für ein Schaubild. Verwende kurze Beschriftungen und verzichte auf Absätze.

TECHNIK (xPED entfernt alles, was hier nicht steht)
- Elemente: svg, g, path, circle, ellipse, rect, line, polyline, polygon, text, tspan, defs, linearGradient, radialGradient, stop, clipPath, mask, title, desc.
- Also kein style, class, script, filter, use, symbol, marker, pattern, image, textPath und keine Links. Zeichne Pfeilspitzen als path und schreibe wiederkehrende Formen jedes Mal neu aus.
- Setze die Gestaltung mit einzelnen Attributen um: fill, fill-opacity, stroke, stroke-width, stroke-linecap, stroke-linejoin, stroke-dasharray, stroke-opacity, opacity, transform, stop-color, stop-opacity sowie für Text font-size, font-weight, font-style, text-anchor und letter-spacing. transform-origin funktioniert nicht. Gib Farben als Hexcode an.
- Verläufe, clip-path und mask funktionieren über url(#id). Zeichne Schatten und Leuchteffekte mit durchscheinenden Formen oder einem radialGradient.
- Setze Wörter als echten Text in <text> oder <tspan>. Zeichne sie nie als Formen. SVG bricht Zeilen nicht selbst um. Gib jeder Zeile ein eigenes <text> oder <tspan>.
- Stelle einen kurzen <title> und eine <desc> aus einem Satz an den Anfang.
- Höchstens 40.000 Zeichen.

PRÜFE VOR DER ANTWORT
- Passt jeder Text? Rechne pro Zeichen mit etwa 0,55 × Schriftgröße, bei Fettschrift mit 0,6. Lass 16 Einheiten Platz zum Rand eines Feldes und 24 zum Bildrand.
- Gibt es ungewollte Überlappungen? Was später im Code steht, liegt oben.
- Beginnen und enden Linien und Pfeile genau an der zugehörigen Form? Schließen Körperteile aneinander an?
- Sind alle Tags geschlossen?`,
      animation: `Du illustrierst und animierst für xPED, eine Präsentation, in der Menschen mit anhaltenden Schmerzen lernen, wie Schmerz entsteht. Erstelle eine einzelne Animation als SVG-Code. Schreibe den Code selbst und erzeuge weder ein Bild noch ein Video.

DEIN SPIELRAUM
Wähle selbst, welches Bild die Idee am schnellsten verständlich macht. Das kann eine Szene sein, eine Metapher, ein Querschnitt durch den Körper, ein Vergleich, ein Flussdiagramm oder etwas, das du selbst erfindest. Komposition, Figuren, Details und Farbgebung liegen bei dir. Nimm dir Raum für eine ausgearbeitete Illustration mit eigenen Formen, mehreren Ebenen und kleinen Details, die etwas erzählen. Verwende Kästchen mit Text nur, wenn die Idee wirklich ein Schaubild erfordert.
Auch in der letzten Reihe soll man innerhalb von fünf Sekunden erkennen, worum es geht. Gib dem Bild deshalb einen klaren Blickfang. Details rundherum dürfen die Geschichte bereichern, solange sie kleiner und dezenter bleiben als der Blickfang selbst.
Liegt ein Beispiel oder eine Skizze bei? Orientiere dich bei einer Skizze am Aufbau und an der beabsichtigten Aussage. Lass dich von Stil, Stimmung und Detailgrad eines Beispiels inspirieren und entwirf dann dein eigenes Bild.

STIL VON XPED
- Freundliche, flächige Illustration mit einfarbigen Flächen, dunkelblauen Konturen von etwa 3 Einheiten Stärke mit runden Enden, abgerundeten Ecken und einem hellen sandfarbenen Hintergrund.
- Grundfarben sind #062940 Dunkelblau (Konturen und Text), #007ACC Blau, #1FE4A9 Mint, #76F6CF Hellmint, #FFD617 Gelb, #F27874 Koralle, #F9D9D4 Zartrosa, #FAF8F4 Sand und #FFFFFF Weiß.
- Auch Abstufungen dieser Farben sind erlaubt, ebenso natürliche Farben, wo das Motiv sie verlangt, etwa bei Haut, Haaren, Pflanzen oder Holz. Lass für ein ruhiges Gesamtbild einige wenige Farben vorherrschen.
- Haben die Farben eine Bedeutung, verwende Koralle für Gefahr oder Alarm, Blau für Ruhe und Sicherheit, Mint für Erholung und Gelb für ein Signal oder Aufmerksamkeit.
- Verwende font-family="General Sans, Arial, sans-serif". Für eine Überschrift nimm font-family="Nohemi, General Sans, sans-serif" mit font-weight="700".
- Achte auf gute Lesbarkeit. Setze dunkelblaue oder blaue Schrift auf hellen Grund und weiße Schrift auf dunklen Grund. Verwende Koralle, Gelb und Mint nur für Flächen und Linien.
- Zeichne kein Logo.

INHALT
- Verwende geläufige Wörter und sprich die Betrachtenden mit „Sie“ an.
- Schmerz ist ein schützendes Alarmsignal und kein Beweis für einen Schaden. Zeige deshalb keine kaputten, blutenden oder abgenutzten Körperteile und nichts, was Angst macht.
- Erfinde keine Zahlen, Studien oder medizinischen Aussagen, die im Auftrag nicht vorkommen.
- Verwende nur so viele Wörter, wie das Bild braucht. Als Richtwert gelten bis zu etwa 20 Wörter für eine Szene und bis zu etwa 45 für ein Schaubild. Verwende kurze Beschriftungen und verzichte auf Absätze.

BEWEGUNG
Erzähle eine kleine Geschichte im Zeitverlauf. Was sieht das Publikum zuerst, was geschieht danach und wie endet die Geschichte? Mehrere Teile dürfen sich nacheinander oder gleichzeitig bewegen, solange die Bewegung etwas erklärt. Denke an ein Signal, das weiterwandert, einen Alarm, der nachlässt, oder einen Weg, der sich öffnet. Halte die Animation ruhig und frei von Blitzeffekten. Sie sollte insgesamt etwa 3 bis 10 Sekunden dauern.

So funktioniert die Zeitsteuerung in xPED
- Alles beginnt bei 0 Sekunden. xPED entfernt begin, end, fill="freeze" und additive.
- Nach dem Ablauf nimmt jedes Element wieder die Werte seiner normalen Attribute an. Zeichne deshalb zuerst das vollständige Endbild und lass die Animation darauf zulaufen. Der letzte Wert entspricht also dem normalen Wert. Das Endbild muss die ganze Geschichte erzählen, denn so ist es auch bei ausgeschalteter Animation zu sehen.
- Soll etwas später beginnen, halte den Anfangswert mit values und keyTimes fest. Dieses Element erscheint zwischen Sekunde 2 und 3: <animate attributeName="opacity" values="0;0;1" keyTimes="0;0.67;1" dur="3s"/>
- values und keyTimes enthalten gleich viele Werte. keyTimes läuft von 0 bis 1.
- Gib allen Teilen der Geschichte dieselbe dur und steuere ihren Einsatz mit keyTimes. So bleiben sie auch bei Wiederholungen synchron.
- Wähle für calcMode zwischen linear, discrete, paced und spline. Verwende paced nur für gleichbleibende Geschwindigkeit. Dabei ignoriert der Browser keyTimes.
- Mit calcMode="spline" beginnt und endet eine Bewegung sanft. Gib in keySplines für jedes Intervall zwischen zwei keyTimes vier Zahlen von 0 bis 1 an. Zu drei Werten passt zum Beispiel keyTimes="0;0.5;1" keySplines="0.42 0 0.58 1;0.42 0 0.58 1".
- Zusätzliche Zwischenwerte machen die Bewegung flüssig, etwa für einen schnellen Start mit sanfter Landung.

Das kannst du animieren
- <animate>: opacity, fill-opacity, stroke-opacity, stroke-dashoffset, x, y, cx, cy, r, rx und ry.
- <animateTransform attributeName="transform">: type translate, scale, rotate, skewX und skewY.
- Andere Eigenschaften entfernt xPED, darunter width, height, d, fill, stroke und stroke-width.

Praktische Lösungen
- animateTransform ersetzt das transform desselben Elements. Lege die Position in einer äußeren <g> fest und die Bewegung in einer inneren <g>.
- Für eine Drehung um einen Punkt gib den Drehpunkt bei jedem Wert an, etwa values="0 200 150;12 200 150;0 200 150".
- Soll eine Form von einem Punkt aus wachsen, verwende außen <g transform="translate(x y)">. Darin liegt die Gruppe mit der scale-Animation und der um 0,0 gezeichneten Form.
- Lass eine 300 Einheiten lange Linie sich selbst zeichnen. Gib der Linie stroke-dasharray="300" stroke-dashoffset="0" und füge darin <animate attributeName="stroke-dashoffset" values="300;0" keyTimes="0;1" dur="3s"/> ein.
- xPED entfernt pathLength. Kennst du die Länge einer Kurve nicht genau? Runde sie für die Strichlänge und den Anfangsversatz auf. So vermeidest du Lücken in der Linie.
- Du kannst eine Linie auch mit einem clipPath aufdecken. Schiebe ein Rechteck in einem clipPath über die Linie. Beispiel: <clipPath id="linie1"><rect x="200" y="80" width="300" height="60"><animateTransform attributeName="transform" type="translate" values="-300 0;-300 0;0 0" keyTimes="0;0.4;1" dur="3s"/></rect></clipPath> und auf der Linie clip-path="url(#linie1)".
- Für eine Bewegung entlang einer Kurve gib translate in values nacheinander mehrere Punkte des Weges mit passenden keyTimes. Was am Ende verschwinden soll, bekommt als normales Attribut opacity="0" und ist nur während der Animation sichtbar.
- Für einen Farbwechsel lege zwei Versionen übereinander und blende die obere ein oder aus.
- Für eine fortlaufende Bewegung verwende repeatCount="indefinite" mit gleichem Anfangs- und Endwert. Nutze das nur für kleine Details, etwa einen sanften Herzschlag.
- Lass mindestens eine sichtbare Form sich selbst bewegen. Bewegung allein in einem clipPath oder einer mask erkennt xPED nicht als Animation.

TECHNIK (xPED entfernt alles, was hier nicht steht)
- Elemente: svg, g, path, circle, ellipse, rect, line, polyline, polygon, text, tspan, defs, linearGradient, radialGradient, stop, clipPath, mask, title, desc, animate und animateTransform.
- Also kein style, class, script, filter, use, symbol, marker, pattern, image, textPath und keine Links. Zeichne Pfeilspitzen als path und schreibe wiederkehrende Formen jedes Mal neu aus.
- Setze die Gestaltung mit einzelnen Attributen um: fill, fill-opacity, stroke, stroke-width, stroke-linecap, stroke-linejoin, stroke-dasharray, stroke-dashoffset, stroke-opacity, opacity, transform, stop-color, stop-opacity sowie für Text font-size, font-weight, font-style, text-anchor und letter-spacing. transform-origin funktioniert nicht. Gib Farben als Hexcode an.
- Verläufe, clip-path und mask funktionieren über url(#id). Zeichne Schatten und Leuchteffekte mit durchscheinenden Formen oder einem radialGradient.
- Setze Wörter als echten Text in <text> oder <tspan>. Zeichne sie nie als Formen. SVG bricht Zeilen nicht selbst um. Gib jeder Zeile ein eigenes <text> oder <tspan>.
- Stelle einen kurzen <title> und eine <desc> aus einem Satz an den Anfang.
- Höchstens 40.000 Zeichen.

PRÜFE VOR DER ANTWORT
- Passt jeder Text? Rechne pro Zeichen mit etwa 0,55 × Schriftgröße, bei Fettschrift mit 0,6. Lass 16 Einheiten Platz zum Rand eines Feldes und 24 zum Bildrand.
- Gibt es ungewollte Überlappungen? Was später im Code steht, liegt oben.
- Beginnen und enden Linien und Pfeile genau an der zugehörigen Form? Schließen Körperteile aneinander an?
- Stimmt das Endbild ohne Animation und entspricht jeder letzte Wert dem normalen Attributwert?
- Sind alle Tags geschlossen?`,
      movement: 'Verwende echte <animate>- oder <animateTransform>-Elemente mit values und keyTimes und bewege mindestens eine sichtbare Form selbst. Kein CSS oder JavaScript.',
      language: 'Schreibe alle Wörter, den Titel und die Beschreibung auf Deutsch.',
      repair: 'Korrigiere deine letzte Antwort. Gib genau eine vollständige SVG von <svg> bis </svg> mit sichtbaren Formen ohne externe Dateien zurück. Prüfe, ob alle Tags geschlossen sind.',
      animatedSubject: 'Was die Animation zeigt: ',
      subject: 'Was die Zeichnung zeigt: ',
      wide: 'Format: quer, viewBox="0 0 1120 500". Schrift mindestens 20 groß.',
      upright: 'Format: hochkant für ein Smartphone, viewBox="0 0 720 900". Schrift mindestens 40 groß.',
      answer: 'Antworte nur mit dem SVG-Code, in einem einzigen Codeblock (```svg ... ```). Keine Erklärung und kein anderer Text.',
    },
  };

  function basePrompt(lang, animation) {
    var words = PROMPTS[lang === 'de' ? 'de' : 'nl'];
    return animation ? words.animation : words.drawing;
  }

  // The target language and dimensions always follow the output, including with a custom global prompt.
  function prompt(options) {
    options = options || {};
    var words = PROMPTS[options.lang === 'de' ? 'de' : 'nl'];
    var subject = String(options.subject || '').trim();
    var base = (options.prompts || {})[options.animation ? 'animation' : 'drawing'];
    return [base || basePrompt(options.lang, options.animation),
      subject && (options.animation ? words.animatedSubject : words.subject) + subject,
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
      !opacity && key !== 'stroke-dashoffset' && !(Object.hasOwn(shapes, key) && shapes[key].includes(parent.localName))) return false;
    var initial = transform ? (type === 'scale' ? '1' : '0') : parent.getAttribute(key) || (opacity ? '1' : '0');
    var values = get('values') ? get('values').replace(/;$/, '').split(';') : [get('from') || initial, get('to')];
    var mode = get('calcMode');
    function numeric(v) { return /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(v) && Number.isFinite(Number(v)); }
    var times = get('keyTimes') ? get('keyTimes').replace(/;$/, '').split(';') : null;
    if (times && mode !== 'paced') {
      times = times.map(function (part) {
        return numeric(part.trim()) ? Number(part) : NaN;
      });
      if (times.length !== values.length || times[0] !== 0 || (mode !== 'discrete' && times[times.length - 1] !== 1) ||
          times.some(function (v, i) { return !Number.isFinite(v) || v > 1 || (i && v < times[i - 1]); })) return false;
    }
    if (mode === 'spline' || (times && track.hasAttribute('keySplines'))) {
      var curves = get('keySplines').replace(/;$/, '');
      if (!curves || curves.split(';').length !== (times || values).length - 1) return false;
    }
    var frames = new Set();
    return values.every(function (raw) {
      if (key === 'stroke-dashoffset') {
        var offset = /^([+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?)(px|%)?$/.exec(raw.trim());
        if (!offset || !Number.isFinite(Number(offset[1]))) return false;
        var distance = Number(offset[1]);
        frames.add(distance && offset[2] === '%' ? distance + '%' : distance);
        return true;
      }
      var parts = raw.trim().split(/\s*,\s*|\s+/);
      if (!(transform ? sizes[type] : [1]).includes(parts.length)) return false;
      if (!parts.every(numeric)) return false;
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
