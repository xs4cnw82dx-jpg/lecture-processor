const test = require('node:test');
const assert = require('node:assert/strict');

const studySessionUtils = require('../static/js/study-session-utils.js');

test('orderCardsByAlgo prioritizes due retry cards before deferred cards', () => {
  const queue = studySessionUtils.orderCardsByAlgo(
    [{ front: 'One' }, { front: 'Two' }, { front: 'Three' }],
    {
      sessionAlgo: ['retry', 'new', 'familiar', 'remaster', 'hard'],
      cardState: {
        fc_0: { seen: 1, level: 'familiar', next_review_date: '2099-01-01', correct: 1, wrong: 0 },
        fc_1: { seen: 3, level: 'familiar', next_review_date: '2020-01-01', correct: 1, wrong: 3, last_action: 'retry' },
      },
      isDueDate: (value) => value <= '2024-01-01',
      randomFn: () => 0,
    }
  );

  assert.deepEqual(queue.map((entry) => entry.idx), [1, 2, 0]);
});

test('orderCardsByAlgo repeats the lane across the whole session queue', () => {
  const queue = studySessionUtils.orderCardsByAlgo(
    [{ front: 'One' }, { front: 'Two' }, { front: 'Three' }, { front: 'Four' }, { front: 'Five' }, { front: 'Six' }],
    {
      sessionAlgo: ['new', 'familiar'],
      cardState: {
        fc_3: { seen: 1, level: 'familiar', next_review_date: '2024-01-01' },
        fc_4: { seen: 1, level: 'familiar', next_review_date: '2024-01-01' },
        fc_5: { seen: 1, level: 'familiar', next_review_date: '2024-01-01' },
      },
      isDueDate: (value) => value <= '2024-01-01',
      randomFn: () => 0.99,
    }
  );

  assert.deepEqual(queue.map((entry) => entry.idx), [0, 3, 1, 4, 2, 5]);
});

test('orderCardsByAlgo shuffles the full queue for all-random sessions', () => {
  const queue = studySessionUtils.orderCardsByAlgo(
    [{ front: 'One' }, { front: 'Two' }, { front: 'Three' }, { front: 'Four' }],
    {
      sessionAlgo: ['random', 'random', 'random', 'random', 'random'],
      cardState: {},
      randomFn: () => 0,
    }
  );

  assert.deepEqual(queue.map((entry) => entry.idx), [1, 2, 3, 0]);
});

test('getFlashcardQueue falls back to the selected pack cards when no ordered queue exists', () => {
  const queue = studySessionUtils.getFlashcardQueue([], {
    flashcards: [{ front: 'Front 1' }, { front: 'Front 2' }],
  });

  assert.deepEqual(queue, [
    { card: { front: 'Front 1' }, idx: 0 },
    { card: { front: 'Front 2' }, idx: 1 },
  ]);
});

test('gradeAnswer respects study-session normalization settings', () => {
  const settings = {
    caseSensitive: false,
    ignoreBrackets: true,
    ignoreArticles: true,
    ignoreDeterminers: true,
  };

  assert.equal(
    studySessionUtils.gradeAnswer('The Krebs cycle (citric acid cycle)', 'krebs cycle', settings),
    true
  );
});

function matchBoard(cards) {
  return cards.flatMap(([front, back], index) => [
    { side: 'front', text: front, pairId: index, cardIdx: index },
    { side: 'back', text: back, pairId: index, cardIdx: index },
  ]);
}

// Chooses two tiles by their place on the board. Returns the card that was matched, or null for a wrong pair.
function chooseTiles(tiles, first, second) {
  if (!studySessionUtils.pairMatchTiles(tiles, tiles[first], tiles[second])) return null;
  assert.equal(tiles[first].cardIdx, tiles[second].cardIdx);
  tiles[first].matched = tiles[second].matched = true;
  return tiles[first].cardIdx;
}

test('a match pair is right with either tile of two equal answers and counts for the card that was asked', () => {
  const cards = [['Quadriceps', 'Extends the knee'], ['Rectus femoris', 'Extends  the knee '], ['Hamstrings', 'Bends the knee']];
  for (const [first, second] of [[1, 3], [3, 1]]) {
    const tiles = matchBoard(cards);
    assert.equal(chooseTiles(tiles, 0, 5), null);
    assert.equal(chooseTiles(tiles, 0, first), 0);
    assert.equal(chooseTiles(tiles, second, 2), 1);
    assert.equal(chooseTiles(tiles, 4, 5), 2);
  }
});

test('a match pair is wrong when no open card has both texts', () => {
  const tiles = matchBoard([['Knee', 'Hinge'], ['Knee', 'Extends'], ['Elbow', 'Hinge'], ['Sodium', 'Na'], ['Noradrenaline', 'NA']]);
  assert.equal(chooseTiles(tiles, 0, 2), null, 'two questions');
  assert.equal(chooseTiles(tiles, 4, 3), null);
  assert.equal(chooseTiles(tiles, 6, 9), null, 'capitals matter');
  assert.equal(chooseTiles(tiles, 0, 1), 0);
  assert.equal(chooseTiles(tiles, 2, 5), null, 'this pair was on one card only, and Elbow still needs its answer');
  assert.equal(chooseTiles(tiles, 2, 3), 1);
  assert.equal(chooseTiles(tiles, 4, 5), 2);
});

test('a match pair is right for a term and its translation on two reversed cards', () => {
  const tiles = matchBoard([['Heart', 'Hart'], ['Hart', 'Heart']]);
  assert.equal(chooseTiles(tiles, 0, 2), 0);
  assert.equal(chooseTiles(tiles, 1, 3), 1);
});

test('every match board can be finished and counts each card once, however its equal texts are paired', () => {
  let seed = 7;
  const random = limit => { seed = (seed * 48271) % 2147483647; return seed % limit; };
  const text = count => 'abcd'[random(count)];
  for (let round = 0; round < 400; round += 1) {
    const texts = 1 + random(4);
    const cards = Array.from({ length: 1 + random(6) }, () => [text(texts), text(texts)]);
    const tiles = matchBoard(cards);
    const counted = [];
    for (let left = cards.length; left > 0; left -= 1) {
      const open = tiles.flatMap((tile, index) => (tile.matched ? [] : [index]));
      const right = open.flatMap(first => open.filter(second => second !== first).map(second => [first, second])).filter(([first, second]) => {
        const copy = structuredClone(tiles);
        return studySessionUtils.pairMatchTiles(copy, copy[first], copy[second]);
      });
      assert.ok(right.length, `no right pair left: ${JSON.stringify(cards)}`);
      const [first, second] = right[random(right.length)];
      const card = chooseTiles(tiles, first, second);
      assert.deepEqual([tiles[first].text, tiles[second].text].sort(), cards[card].slice().sort());
      counted.push(card);
    }
    assert.deepEqual(counted.sort(), cards.map((_card, index) => index));
  }
});

test('getEnabledModes returns only the enabled learn modes', () => {
  assert.deepEqual(
    studySessionUtils.getEnabledModes({ flashcards: true, test: false, write: true, match: false }),
    ['flashcards', 'write']
  );
});

test('getCardStatusInfo uses real interaction history for viewed, familiar, and remaster cards', () => {
  assert.deepEqual(
    studySessionUtils.getCardStatusInfo({ flip_count: 1 }, { isDueDate: () => true }),
    {
      bucket: 'familiar',
      due: true,
      engaged: true,
      hard: false,
      key: 'viewed',
      label: 'Viewed',
      remaster: false,
      retry: false,
      viewedOnly: true,
    }
  );

  assert.equal(
    studySessionUtils.getCardStatusInfo({ write_count: 1 }, { isDueDate: () => true }).key,
    'familiar'
  );

  assert.equal(
    studySessionUtils.getCardStatusInfo(
      { seen: 3, interval_days: 2, max_interval_days: 21, difficulty: 'hard', next_review_date: '2099-01-01' },
      { isDueDate: (value) => value <= '2024-01-01' }
    ).key,
    'remaster'
  );
});

test('getAnswerDisplay formats the matching option label and fallback text', () => {
  assert.equal(
    studySessionUtils.getAnswerDisplay({
      options: ['Aorta', 'Atrium', 'Artery', 'Ventricle'],
      answer: 'Artery',
    }),
    'C: Artery'
  );

  assert.equal(studySessionUtils.getAnswerDisplay({ options: [], answer: 'Missing' }), 'A: (empty)');
});

test('updateQuestionOption preserves the selected correct option while its text changes', () => {
  const original = {
    question: 'Which vessel?',
    options: ['Aorta', 'Atrium', 'Artery', 'Ventricle'],
    answer: 'Artery',
  };

  const updated = studySessionUtils.updateQuestionOption(original, 2, 'Pulmonary artery');

  assert.deepEqual(updated.options, ['Aorta', 'Atrium', 'Pulmonary artery', 'Ventricle']);
  assert.equal(updated.answer, 'Pulmonary artery');
  assert.equal(original.answer, 'Artery');
});


test('every priority preset fills all-new and missing-category packs without losing or duplicating cards', () => {
  const presets = [
    ['new', 'familiar', 'retry', 'hard', 'remaster'],
    ['random', 'random', 'random', 'random', 'random'],
    ['remaster', 'hard', 'familiar', 'retry', 'familiar'],
    ['retry', 'hard', 'retry', 'remaster', 'familiar'],
    ['hard', 'retry', 'hard', 'remaster', 'familiar'],
  ];
  const cards = Array.from({length: 12}, (_, index) => ({front: `Card ${index}`}));
  for (const sessionAlgo of presets) for (const cardState of [{}, {fc_2: {seen: 1, correct: 1, next_review_date:'2099-01-01'}}]) {
    const queue = studySessionUtils.orderCardsByAlgo(cards, {sessionAlgo, cardState, isDueDate: value => !value || value <= '2026-10-03', randomFn: () => .5});
    assert.equal(queue.length, cards.length);
    assert.equal(new Set(queue.map(item => item.idx)).size, cards.length);
    assert.deepEqual(queue.map(item => item.idx).sort((a,b)=>a-b), cards.map((_,index)=>index));
  }
});
