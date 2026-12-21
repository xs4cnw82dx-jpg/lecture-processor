import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Colors = require('../static/js/xped-drawing-colors.js');

const drawing = '<svg viewBox="0 0 1120 500"><rect width="1120" height="500" fill="#FAF8F4"/>'
  + '<g fill="#f27874"><circle r="40" stroke="#062940"/><circle r="20" fill="#F27874"/></g>'
  + "<text x='10' y='40' fill='#062940'>Belasting</text><stop stop-color=\"rgb(31, 228, 169)\"/>"
  + '<path d="M0 0" fill="none" stroke="url(#a)"/></svg>';

test('only the drawing is kept from what an AI model answered', () => {
  assert.equal(Colors.extractSvg('Hier is je tekening:\n```svg\n<svg viewBox="0 0 10 10"><rect/></svg>\n```\nVeel plezier!'),
    '<svg viewBox="0 0 10 10"><rect/></svg>');
  assert.equal(Colors.extractSvg('<SVG><text>a</text></SVG>'), '<SVG><text>a</text></SVG>');
  assert.equal(Colors.extractSvg('Sorry, ik kan geen tekening maken.'), '');
  assert.equal(Colors.extractSvg('</svg> <svg'), '');
});

test('every colour is found once however it is written, the most used first', () => {
  const found = Colors.colours(drawing);
  assert.deepEqual(found.map(entry => entry.colour), ['#062940', '#f27874', '#1fe4a9', '#faf8f4']);
  const navy = found[0];
  assert.deepEqual([navy.count, navy.text, navy.stroke, navy.fill], [2, 1, 1, 0]);
  assert.equal(Colors.colours('<svg></svg>').length, 0);
});

test('changing a colour changes it everywhere and leaves the rest of the drawing alone', () => {
  const coral = Colors.replaceColour(drawing, '#F27874', '#FFD617');
  assert.equal(Colors.colours(coral).find(entry => entry.colour === '#f27874'), undefined);
  assert.equal(Colors.colours(coral).find(entry => entry.colour === '#ffd617').count, 2);
  assert.ok(coral.includes("fill='#062940'"), 'other colours and their quotes stay as written');
  assert.ok(coral.includes('stroke="url(#a)"') && coral.includes('fill="none"'));
  assert.equal(Colors.replaceColour(drawing, '#f27874', 'geen kleur'), drawing);
  assert.equal(Colors.normalise('#ABC'), '#aabbcc');
  assert.equal(Colors.normalise('white'), '#ffffff');
  assert.equal(Colors.normalise('url(#a)'), '');
});

test('the contrast says when text is hard to read on the dark scale', () => {
  assert.ok(Colors.contrast('#ffb3ab', '#062940') >= 4.5);
  assert.ok(Colors.contrast('#c64038', '#062940') < 4.5);
  assert.equal(Colors.contrast('#ffffff', '#000000'), 21);
});

test('the instruction for an AI model asks for code only, in the shape that fits the slide or the phone', () => {
  const wide = Colors.prompt({ subject: 'een kat die langs een huis loopt' });
  assert.match(wide, /een kat die langs een huis loopt/);
  assert.match(wide, /viewBox="0 0 1120 500"/);
  // One code block: the copy buttons of chat apps then give the code exactly as it is.
  assert.match(wide.split('\n').pop(), /^Antwoord met alleen de SVG-code, in één codeblok/);
  assert.match(Colors.prompt({ upright: true }), /viewBox="0 0 720 900"/);
  assert.match(Colors.prompt({ lang: 'de' }), /Antworte nur mit dem SVG-Code, in einem einzigen Codeblock/);
  assert.doesNotMatch(Colors.prompt({}), /Wat de tekening laat zien/);
});

test('a drawing copied with the copy button of ChatGPT, outside a code block, comes through whole', () => {
  // What ChatGPT puts on the clipboard: a backslash before punctuation and at each line end, indents as &#x20;.
  const copied = '\\<svg xmlns="http\\://www\\.w3.org/2000/svg" viewBox="0 0 1120 500">\\\n'
    + '&#x20; \\<title>Pijn is een alarmsignaal\\</title>\\\n'
    + '&#x20; \\<rect width="1120" height="500" fill="\\#FAF8F4"/>\\\n'
    + '\\</svg>';
  const drawing = Colors.extractSvg(copied);
  assert.equal(drawing, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1120 500">\n  <title>Pijn is een alarmsignaal</title>\n  <rect width="1120" height="500" fill="#FAF8F4"/>\n</svg>');
  assert.equal(Colors.pasteProblem(copied), '');
});

test('notes, loose ampersands and named characters that AI models write become code a drawing can hold', () => {
  const answer = 'Jij zei: begin met <svg en eindig met </svg>.\nChatGPT zei:\n'
    + '<svg viewBox="0 0 10 10"><!-- achtergrond --><text>Pijn &amp; stress & rust&nbsp;nu&hellip; &copy;</text></svg>';
  // The instruction quoted in a pasted chat is not taken for the drawing.
  assert.equal(Colors.extractSvg(answer), '<svg viewBox="0 0 10 10"><text>Pijn &amp; stress &amp; rust&#160;nu&#8230; &amp;copy;</text></svg>');
});

test('the editor can say whether there is no drawing at all or an answer that stops too early', () => {
  assert.equal(Colors.pasteProblem('Sorry, dat kan ik niet tekenen.'), 'missing');
  assert.equal(Colors.pasteProblem('<svg viewBox="0 0 10 10"><rect width="10"'), 'cut');
  assert.equal(Colors.pasteProblem('<svg viewBox="0 0 10 10"></svg>'), '');
});

test('every colour has a name an author can read, also one outside the xPED colours', () => {
  assert.equal(Colors.nameOf('#F27874', 'nl'), 'Koraal');
  assert.equal(Colors.nameOf('#f27874', 'de'), 'Koralle');
  // Close to an xPED colour, or to an everyday colour, it takes that name.
  assert.equal(Colors.nameOf('#E06B50', 'nl'), 'Koraal');
  assert.equal(Colors.nameOf('#B98A62', 'nl'), 'Lichtbruin');
  assert.equal(Colors.nameOf('#ffcc99', 'nl'), 'Huidskleur');
  assert.equal(Colors.nameOf('rgb(0, 170, 0)', 'de'), 'Grün');
  assert.equal(Colors.nameOf('none', 'nl'), '');
});

test('one fenced drawing may contain nested SVGs, but distinct replies are ambiguous', () => {
  const single = '<svg><svg><rect width="6" height="2"/></svg></svg>';
  assert.equal(Colors.extractSvg('Hieronder.\n```svg\n' + single + '\n```'), single);
  const two = single + '\nOf deze illustratie.\n' + single;
  assert.equal(Colors.extractSvg(two), '');
  assert.equal(Colors.pasteProblem(two), 'several');
  assert.equal(Colors.extractSvg('<!-- <svg></svg> -->' + single), single);
});

test('each custom prompt keeps the subject, language and requested format, including on a second attempt', () => {
  const prompts = { drawing: 'Stilstaand beeld.', animation: 'Levende illustratie.' };
  const still = Colors.prompt({ lang: 'de', subject: 'Een groene fiets', upright: true, prompts });
  assert.match(still, /^Stilstaand beeld\./);
  assert.match(still, /Een groene fiets/);
  assert.match(still, /auf Deutsch/);
  assert.match(still, /720 900/);
  assert.doesNotMatch(still, /Levende illustratie/);
  const motion = Colors.prompt({ animation: true, prompts, repair: true, subject: 'Een groene fiets' });
  assert.match(motion, /^Levende illustratie\./);
  assert.match(motion, /Wat de animatie laat zien: Een groene fiets/);
  assert.match(motion, /<animate>.*<animateTransform>.*values.*keyTimes/);
  assert.match(motion, /Herstel je vorige antwoord/);
  assert.match(motion, /1120 500/);
  assert.match(motion, /in het Nederlands/);
  assert.doesNotMatch(motion, /Stilstaand beeld/);
  assert.equal(Colors.prompt({ prompts: { drawing: null } }), Colors.prompt({}));
});

test('repair adds one instruction to the same animation request, including the phone layout', () => {
  for (const lang of ['nl', 'de']) {
    const options = { lang, animation: true, upright: true, subject: 'xPED' };
    const original = Colors.prompt(options);
    const repair = Colors.prompt({ ...options, repair: true });
    const added = repair.split('\n').filter(line => !original.split('\n').includes(line));
    assert.equal(added.length, 1);
    assert.match(added[0], lang === 'nl' ? /^Herstel/ : /^Korrigiere/);
    assert.equal(repair.replace(added[0] + '\n', ''), original);
    assert.ok(original.startsWith(Colors.basePrompt(lang, true)));
    assert.match(original, /<clipPath\b/);
    assert.match(original, /keyTimes="0;0\.67;1"/);
    assert.match(original, /<animate attributeName="stroke-dashoffset"/);
    assert.match(original, lang === 'nl' ? /xPED verwijdert pathLength/ : /xPED entfernt pathLength/);
    assert.match(original, /calcMode="spline"/);
    assert.match(original, /keyTimes="0;0\.5;1" keySplines="[^";]+;[^";]+"/);
    assert.match(original, /viewBox="0 0 720 900"/);
    assert.doesNotMatch(Colors.basePrompt(lang, false), /<animate(?:Transform)?\b/);
  }
});
