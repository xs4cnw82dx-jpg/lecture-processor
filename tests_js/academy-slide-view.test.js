'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

globalThis.window = globalThis;
// Pages load the Academy namespace (academy-locale.js) in their head, before the slide view.
globalThis.document = { documentElement: { lang: 'nl', dataset: {} }, addEventListener() {} };
require('../static/js/academy-locale.js');
globalThis.XpedElearningModel = require('../static/js/elearning-model.js');
require('../static/js/academy-slide-view.js');
const { headings, outlineOf, wordCards, sampleResults, averagePlace, noteParts } = globalThis.XpedSlideView;

test('a slide has one heading when its title repeats the question', () => {
  assert.deepEqual(headings('Fabel of feit: meer pijn betekent meer schade?', 'Meer pijn betekent altijd meer schade in je lichaam.'),
    { title: 'Fabel of feit', question: 'Meer pijn betekent altijd meer schade in je lichaam.' });
  assert.deepEqual(headings('Waar denk jij aan bij het woord pijn?', 'Aan welk woord denk je als je pijn hoort?'),
    { title: 'Aan welk woord denk je als je pijn hoort?', question: '' });
  assert.deepEqual(headings('Even checken met elkaar', 'Wat past hier het best bij?'),
    { title: 'Even checken met elkaar', question: 'Wat past hier het best bij?' });
  assert.deepEqual(headings('Jouw pijn is echt', ''), { title: 'Jouw pijn is echt', question: '' });
  assert.deepEqual(headings('', 'Hoe voel je je?'), { title: 'Hoe voel je je?', question: '' });
  // A short question with the title's own words is not shown twice.
  assert.deepEqual(headings('Wat is voor jou het belangrijkst?', 'Wat is voor jou het belangrijkst'),
    { title: 'Wat is voor jou het belangrijkst', question: '' });
});

test('a written card keeps one of the three logo colours, chosen by its id alone', () => {
  const ids = Array.from({ length: 300 }, (_, i) => 'blk_words:word:' + (i * 2654435761 >>> 0).toString(16).padStart(16, '0'));
  const colours = ids.map(outlineOf);
  // The same id always has the same colour, so a card never changes colour between two polls.
  assert.deepEqual(ids.map(outlineOf), colours);
  assert.deepEqual([...new Set(colours)].sort(), ['blue', 'mint', 'yellow']);
  // Each colour is used for roughly a third of the cards.
  for (const colour of ['blue', 'mint', 'yellow']) {
    const share = colours.filter(value => value === colour).length / colours.length;
    assert.ok(share > 0.25 && share < 0.42, colour + ' ' + share);
  }
});

test('word answers become cards, also from a server that sends only words and counts', () => {
  const items = [{ id: 'blk:word:a', text: 'Pijn', count: 3, hidden: true }];
  assert.equal(wordCards({ items, words: [{ word: 'pijn', count: 3 }] }), items);
  assert.deepEqual(wordCards({ words: [{ word: 'rust', count: 2 }, { word: 'pijn', count: 1 }] }), [
    { id: 'word:rust', text: 'rust', count: 2, hidden: false },
    { id: 'word:pijn', text: 'pijn', count: 1, hidden: false },
  ]);
  assert.deepEqual(wordCards(undefined), []);
});

test('the example results in the editor add up for every kind of question', () => {
  const ids = (count, prefix) => Array.from({ length: count }, (_, i) => ({ id: prefix + i }));
  const sum = counts => Object.values(counts).reduce((a, b) => a + b, 0);
  const text = key => key;
  // One answer per person: the counts are the people who answered.
  for (const count of [2, 3, 4, 5, 7]) {
    const mcq = sampleResults({ type: 'mcq', data: { options: ids(count, 'o') } }, text);
    assert.equal(sum(mcq.counts), mcq.count, count + ' choices');
    const picture = sampleResults({ type: 'image_choice', data: { options: ids(count, 'p'), checkupOf: 'blk_start' } }, text);
    assert.equal(sum(picture.counts), picture.count);
    assert.equal(sum(picture.baseline.counts), picture.baseline.count);
  }
  const fable = sampleResults({ type: 'myth_fact', data: {} }, text);
  assert.equal(fable.counts.myth + fable.counts.fact, fable.count);
  // The average of a scale is the average of its columns.
  const scale = sampleResults({ type: 'scale', data: { min: 1, max: 5 } }, text);
  const columns = Object.entries(scale.buckets);
  assert.equal(columns.reduce((total, [, n]) => total + n, 0), scale.count);
  assert.ok(columns.every(([value]) => value >= 1 && value <= 5));
  assert.equal(scale.average, Math.round(columns.reduce((total, [value, n]) => total + value * n, 0) / scale.count * 100) / 100);
  // A ranking has the points of people who each put every item in order.
  const ranking = sampleResults({ type: 'ranking', data: { items: ids(5, 'r') } }, text);
  assert.equal(sum(ranking.scores), ranking.count * (5 * 6 / 2));
  const places = Object.values(ranking.scores).map(points => averagePlace(points, ranking.count, 5));
  assert.ok(Math.abs(places.reduce((a, b) => a + b, 0) - 15) < 1e-9);
  // A mini-plan suggestion is never chosen by more people than there are, and no one chooses more than allowed.
  const plan = sampleResults({ type: 'mini_plan', data: { suggestions: ids(6, 's'), maxSelect: 2 } }, text);
  assert.ok(Object.values(plan.counts).every(n => n <= plan.count));
  assert.ok(sum(plan.counts) <= plan.count * 2);
  assert.equal(plan.goals.length, 2);
  // Background questions: one answer per person for each question.
  const profile = sampleResults({ type: 'profile_form', data: { questions: [{ id: 'q1' }, { id: 'q2' }],
    options: [...ids(3, 'a').map(o => ({ ...o, question: 'q1' })), ...ids(2, 'b').map(o => ({ ...o, question: 'q2' }))] } }, text);
  assert.deepEqual(Object.values(profile.questions).map(sum), [profile.count, profile.count]);
  // Written answers and a word cloud are filled too.
  const written = sampleResults({ type: 'reflection', data: {} }, text);
  assert.equal(written.items.length, written.count);
  assert.ok(written.count >= 6 && new Set(written.items.map(item => item.text)).size === written.count);
  const words = sampleResults({ type: 'wordcloud', data: {} }, text);
  assert.equal(words.words.reduce((total, word) => total + word.count, 0), words.count);
});

test('the average place of a ranked item follows from its points', () => {
  // Five people, three items: always first gives 3 points each, always last 1.
  assert.equal(averagePlace(15, 5, 3), 1);
  assert.equal(averagePlace(5, 5, 3), 3);
  assert.equal(averagePlace(10, 5, 3), 2);
  assert.equal(averagePlace(0, 0, 3), 0);
});

test('speaker notes are parts with the word in capitals before the colon as their lead', () => {
  assert.deepEqual(noteParts('DOEL: Het verhaal toepassen.\nWAT JE ZEGT: "Een korte vraag."\nStem op je telefoon.\n\nAFSLUITING STATION 2: Slaap telt mee.'), [
    { lead: 'DOEL', text: 'Het verhaal toepassen.' },
    { lead: 'WAT JE ZEGT', text: '"Een korte vraag."\nStem op je telefoon.' },
    { lead: 'AFSLUITING STATION 2', text: 'Slaap telt mee.' },
  ]);
  // Notes without leads stay one part, and a colon in an ordinary sentence starts nothing.
  assert.deepEqual(noteParts('Vraag de zaal: wat helpt jou?\nGeef twee minuten.'), [{ lead: '', text: 'Vraag de zaal: wat helpt jou?\nGeef twee minuten.' }]);
  assert.deepEqual(noteParts(''), []);
});

test('a picture that slow storage could not give yet is asked for again after the wait the server names', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const asked = [];
  const answers = [
    () => new Response(JSON.stringify({ error: 'busy' }), { status: 503, headers: { 'Retry-After': '2' } }),
    () => new Response(JSON.stringify({ error: 'busy' }), { status: 503, headers: { 'Retry-After': '3' } }),
    () => new Response(new Blob(['picture'], { type: 'image/webp' }), { status: 200 }),
  ];
  const client = { authFetch: url => { asked.push(url); return Promise.resolve(answers[asked.length - 1]()); } };
  const setSource = globalThis.XpedSlideView.mediaSource(() => client);
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const img = { src: '' };
  setSource(img, '/api/elearning/expeditions/c1/assets/a1');
  await settle();
  assert.equal(asked.length, 1);
  t.mock.timers.tick(1999);
  await settle();
  assert.equal(asked.length, 1);
  t.mock.timers.tick(1);
  await settle();
  assert.equal(asked.length, 2);
  t.mock.timers.tick(3000);
  await settle();
  await settle();
  assert.equal(asked.length, 3);
  assert.match(img.src, /^blob:/);
});

test('a picture that stays unavailable is left alone after a few tries and asked for again by the next slide', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let asked = 0;
  const client = { authFetch: () => { asked += 1; return Promise.resolve(new Response('', { status: 503 })); } };
  const setSource = globalThis.XpedSlideView.mediaSource(() => client);
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const img = { src: '' };
  setSource(img, '/api/elearning/expeditions/c1/assets/a2');
  for (let turn = 0; turn < 6; turn++) {
    await settle();
    t.mock.timers.tick(2000);
  }
  await settle();
  assert.equal(asked, 5);
  assert.equal(img.src, '');
  setSource(img, '/api/elearning/expeditions/c1/assets/a2');
  await settle();
  assert.equal(asked, 6);
});

test('one stalled background picture lets the next picture load after the timeout', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const Image = globalThis.Image;
  globalThis.Image = class extends EventTarget {};
  t.after(() => { globalThis.Image = Image; });
  const requests = [];
  const loader = globalThis.XpedSlideView.preloader((image, url) => { requests.push(url); });
  const advance = async ms => {
    t.mock.timers.tick(ms);
    await new Promise(resolve => setImmediate(resolve));
  };
  loader.browse(['first', 'next']);
  await advance(0);
  await advance(200);
  assert.deepEqual(requests, ['first']);
  await advance(10000);
  await advance(200);
  assert.deepEqual(requests, ['first', 'next']);
});

test('a course\'s join line is split around the place of the address, and stored with that place marked', () => {
  const { joinLineParts, joinLineText } = globalThis.XpedSlideView;
  assert.deepEqual(joinLineParts('Of ga naar {address} en vul deze code in.'), { before: 'Of ga naar', after: 'en vul deze code in.' });
  // Without the mark, as a translation could arrive, every word comes before the address, so it is still shown.
  assert.deepEqual(joinLineParts('Open de website en vul de code in:'), { before: 'Open de website en vul de code in:', after: '' });
  // A second mark is no second address.
  assert.deepEqual(joinLineParts('{address} of {address}.'), { before: '', after: 'of .' });
  assert.equal(joinLineText('Of ga naar', 'en vul deze code in.'), 'Of ga naar {address} en vul deze code in.');
  // No space after an opening bracket or quote, nor before a punctuation mark or a closing one.
  assert.equal(joinLineText('Ga naar (', ').'), 'Ga naar ({address}).');
  assert.equal(joinLineText('Öffnen Sie „', '“ und geben Sie den Code ein.'), 'Öffnen Sie „{address}“ und geben Sie den Code ein.');
  assert.equal(joinLineText('', 'is waar je meedoet.'), '{address} is waar je meedoet.');
  assert.equal(joinLineText('Ga naar', ''), 'Ga naar {address}');
  // Typed spaces at the sides are the line's own spaces; a typed mark is no second address.
  assert.equal(joinLineText(' Ga naar  ', '  {address}en doe mee '), 'Ga naar {address} en doe mee');
  // Without words the line is the room's own again.
  assert.equal(joinLineText(' ', ''), '');
  // What is stored reads back as the same two sides.
  const stored = joinLineText('Of open', 'en typ de code.');
  assert.deepEqual(joinLineParts(stored), { before: 'Of open', after: 'en typ de code.' });
});
