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
  assert.match(wide.split('\n').pop(), /^Antwoord alleen met de SVG-code/);
  assert.match(Colors.prompt({ upright: true }), /viewBox="0 0 720 900"/);
  assert.match(Colors.prompt({ lang: 'de' }), /Antworte nur mit dem SVG-Code/);
  assert.doesNotMatch(Colors.prompt({}), /Wat de tekening laat zien/);
});
