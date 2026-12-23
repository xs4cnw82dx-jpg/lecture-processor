import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Model = require('../static/js/elearning-model.js');

test('detectBrowserLanguage honors query param, browser locales, and enabled fallback', () => {
  assert.equal(Model.detectBrowserLanguage(['nl', 'en', 'de'], 'nl', 'de', ['en-US']), 'de');
  assert.equal(Model.detectBrowserLanguage(['nl', 'en', 'de'], 'nl', '', ['de-DE', 'en-US']), 'de');
  assert.equal(Model.detectBrowserLanguage(['nl', 'en', 'de'], 'nl', '', ['nl-BE']), 'nl');
  assert.equal(Model.detectBrowserLanguage(['nl', 'en'], 'nl', '', ['de-DE', 'fr-FR']), 'nl');
  assert.equal(Model.detectBrowserLanguage(['nl', 'en'], 'nl', '', ['en-GB']), 'en');
});

test('parseVideoUrl handles YouTube watch, short, youtu.be, timestamps, Vimeo, and rejects unsafe URLs', () => {
  const yt1 = Model.parseVideoUrl('https://youtu.be/dQw4w9WgXcQ?t=1m15s');
  assert.equal(yt1.embedUrl, 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ');
  assert.equal(yt1.startSeconds, 75);

  const yt2 = Model.parseVideoUrl('https://www.youtube.com/shorts/dQw4w9WgXcQ');
  assert.equal(yt2.embedUrl, 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ');

  const vm = Model.parseVideoUrl('https://vimeo.com/987654321');
  assert.equal(vm.embedUrl, 'https://player.vimeo.com/video/987654321');

  const bad = Model.parseVideoUrl('javascript:alert(1)');
  assert.equal(bad.embedUrl, '');
  assert.ok(bad.error);
});

test('buildEmbedSrc respects localized video overrides and timestamps', () => {
  const video = {
    embedUrl: 'https://www.youtube-nocookie.com/embed/aaaaaaaaaaa',
    startSeconds: 10,
    endSeconds: 95,
    mediaOverrides: {
      de: { embedUrl: 'https://www.youtube-nocookie.com/embed/bbbbbbbbbbb' },
    },
  };
  assert.equal(
    Model.buildEmbedSrc(video, 'nl'),
    'https://www.youtube-nocookie.com/embed/aaaaaaaaaaa?rel=0&modestbranding=1&start=10&end=95'
  );
  assert.equal(
    Model.buildEmbedSrc(video, 'de'),
    'https://www.youtube-nocookie.com/embed/bbbbbbbbbbb?rel=0&modestbranding=1&start=10&end=95'
  );
});

test('extractTranslationRows and stats report untranslated, translated, and needs_review accurately', () => {
  const exp = Model.createExpeditionPreset('showcase', 'xPED Pilot', 'nl');
  exp.startPage.title.de = 'xPED Pilot DE';
  exp.startPage.title._review = { de: true };
  const rows = Model.extractTranslationRows(exp, 'nl', 'de');
  const stats = Model.getTranslationStats(rows);
  assert.ok(stats.total > 5);
  assert.equal(stats.review, 1);
  assert.ok(stats.untranslated >= 1);
});

test('speaker notes are translation rows of their own and are counted apart from what participants read', () => {
  const exp = Model.createExpeditionPreset('blank', 'Notities', 'nl');
  const step = exp.modules[0].steps[0];
  step.title = Model.loc('Welkom', '', 'Willkommen');
  step.presenterNotes = { nl: 'Vertel het verhaal.', en: '', de: '', _review: {} };
  const before = Model.getTranslationStats(Model.extractTranslationRows(exp, 'nl', 'de'));
  const notes = Model.extractTranslationRows(exp, 'nl', 'de').find((row) => row.notes);
  assert.equal(notes.key, 'mod.' + exp.modules[0].id + '.stp.' + step.id + '.presenterNotes');
  assert.ok(notes.location.endsWith('Speaker notes'));
  assert.equal(notes.status, 'untranslated');
  assert.deepEqual(before.notes, { total: 1, translated: 0, review: 0, untranslated: 1 });

  notes.locObj.de = 'Erzählen Sie die Geschichte.';
  const after = Model.getTranslationStats(Model.extractTranslationRows(exp, 'nl', 'de'));
  assert.deepEqual(after.notes, { total: 1, translated: 1, review: 0, untranslated: 0 });
  // What participants read is counted as before.
  assert.deepEqual({ ...after, notes: null }, { ...before, notes: null });
  assert.equal(step.presenterNotes.nl, 'Vertel het verhaal.');
});

test('speaker notes show in the language asked for, else in the course language, and say which and whether to check', () => {
  const notes = { nl: 'Vertel.', en: '', de: 'Erzählen.', _review: { de: true } };
  assert.deepEqual(Model.notesIn(notes, 'de', 'nl'), { text: 'Erzählen.', lang: 'de', review: true });
  assert.deepEqual(Model.notesIn(notes, 'nl', 'nl'), { text: 'Vertel.', lang: 'nl', review: false });
  assert.deepEqual(Model.notesIn({ nl: 'Vertel.', de: '  ' }, 'de', 'nl'), { text: 'Vertel.', lang: 'nl', review: false });
  // Older courses keep one plain text, in the course's language.
  assert.deepEqual(Model.notesIn('Oude notitie.', 'de', 'nl'), { text: 'Oude notitie.', lang: 'nl', review: false });
  assert.deepEqual(Model.notesIn({ de: 'Nur Deutsch.' }, 'nl', 'nl'), { text: 'Nur Deutsch.', lang: 'de', review: false });
  assert.deepEqual(Model.notesIn(undefined, 'de', 'nl'), { text: '', lang: 'de', review: false });
});


test('balance items offer their question and end labels for translation, never the title of their post', () => {
  const exp = Model.createExpeditionPreset('blank', 'Weegschaal', 'nl');
  exp.modules[0].steps[0].blocks = [{
    id: 'blk_bal',
    type: 'balance_scale',
    data: {
      factors: [{
        id: 'opt_walk', label: Model.loc('Wandelen', '', ''), category: 'resource', domain: 'bio',
        question: Model.loc('Hoeveel helpt wandelen je?', '', ''), lowLabel: Model.loc('Een beetje', '', ''),
        highLabel: Model.loc('Heel veel', '', ''), post: 'CxAbc123', postTitle: Model.loc('Bewegen', 'Bewegen', 'Bewegung'),
      }],
    },
  }];
  const rows = Model.extractTranslationRows(exp, 'nl', 'de').filter((row) => row.key.includes('.factors.opt_walk.'));
  assert.deepEqual(rows.map((row) => row.key.split('.').pop()).sort(), ['highLabel', 'label', 'lowLabel', 'question']);
  assert.ok(rows.find((row) => row.key.endsWith('.lowLabel')).location.endsWith('Low end label'));
  assert.ok(rows.find((row) => row.key.endsWith('.highLabel')).location.endsWith('High end label'));
});

test('Academy station text is scoped to the requested recipe and leaves shared course defaults intact', () => {
  const german = Model.createModule('myth-buster', 0, () => Model.loc('', '', 'Beispiel'));
  const shared = Model.createModule('myth-buster', 0);
  assert.equal(german.steps[0].title.de, 'Beispiel');
  assert.equal(german.steps[0].blocks[1].data.title.de, 'Beispiel');
  assert.deepEqual(shared.steps[0].title, Model.loc('Feit of Fabel?', 'Myth or Fact?', ''));
  assert.deepEqual(shared.steps[0].blocks[1].data.title, Model.loc('Belangrijk inzicht', 'Key takeaway', ''));
});

test('v3 station recipes, B1 readability coach, glossary, and media translation rows work cleanly', () => {
  const mod = Model.createModule('myth-buster', 0);
  assert.equal(mod.steps.length, 2);
  assert.equal(mod.steps[0].blocks[1].settings.revealAfterAnswer, true);

  const report = Model.analyzeStepReadability({
    title: Model.loc('Test stap', 'Test step', ''),
    blocks: [
      {
        type: 'richtext',
        data: {
          body: Model.loc(
            'Dit is een ontzettend lange zin met veel te veel woorden achter elkaar zodat de B1 leesbaarheidscoach direct een nuttige waarschuwing laat zien voor patiënten met vermoeidheid.',
            '',
            ''
          ),
        },
      },
    ],
  }, 'nl', 'nl');
  assert.equal(report.level, 'warn');
  assert.ok(report.tips.some((t) => t.kind === 'warn'));

  const exp = Model.createExpeditionPreset('showcase', 'xPEDitie Test', 'nl');
  assert.ok(Array.isArray(exp.glossary) && exp.glossary.length >= 4);
  assert.equal(exp.startPage.ctaLabel.nl, 'Start de xPEDitie');
  const rows = Model.extractTranslationRows(exp, 'nl', 'de');
  assert.ok(rows.some((r) => r.altSource && r.altLang === 'en'));
});

test('UX review model helpers: presets, DOI links, readable labels, nested checks, and answers', () => {
  const nlExp = Model.createExpeditionPreset('blank', 'Alleen Nederlands', 'nl');
  assert.equal(nlExp.startPage.title.nl, 'Alleen Nederlands');
  assert.equal(nlExp.startPage.title.en, '');
  assert.equal(nlExp.modules[0].domain, 'general');

  const mod = Model.createModule('ask-teach-reflect', 0);
  assert.equal(mod.steps[0].title.nl.startsWith('1.'), false);
  assert.equal(mod.steps[0].status, 'draft');

  const doi = Model.normalizeCitationLink('10.3174/ajnr.A4173');
  assert.equal(doi.url, 'https://doi.org/10.3174/ajnr.A4173');
  assert.equal(doi.host, 'doi.org');
  assert.equal(Model.normalizeCitationLink('https://example.org/handouts/session one.pdf').url,
    'https://example.org/handouts/session%20one.pdf');

  assert.equal(Model.hasMeaningfulAnswer(0), true);
  assert.equal(Model.hasMeaningfulAnswer(''), false);
  assert.equal(Model.hasMeaningfulAnswer({ ids: [], custom: [] }), false);
  assert.equal(Model.hasMeaningfulAnswer({ ids: ['s1'], custom: [] }), true);

  const showcase = Model.createExpeditionPreset('showcase', 'Demo', 'nl');
  const rows = Model.extractTranslationRows(showcase, 'nl', 'de');
  assert.equal(rows.some((r) => r.location.includes('balance_scale')), false);
  assert.equal(rows.some((r) => r.location.includes('overloadTip')), false);
  assert.ok(rows.some((r) => r.location.includes('Overload guidance')));

  const check = Model.analyzeStepReadability({
    title: Model.loc('Stap', 'Step', ''),
    blocks: [
      {
        id: 'blk_mcq',
        type: 'mcq',
        data: {
          question: Model.loc('Kies er een', '', ''),
          options: [
            { id: 'o1', label: Model.loc('Een heel lange antwoordoptie die veel meer dan tweeentwintig woorden bevat zodat de schrijfhulp ook geneste antwoordopties controleert voor patienten met weinig energie vandaag', '', '') },
          ],
        },
      },
      {
        id: 'blk_src',
        type: 'sources',
        data: {
          items: [{ id: 's1', citation: Model.loc('Brinjikji W et al. Systematic literature review of imaging features of spinal degeneration in asymptomatic populations AJNR 2015', '', '') }],
        },
      },
    ],
  }, 'nl', 'nl');
  assert.ok(check.writingChecks.some((c) => c.blockId === 'blk_mcq'));
  assert.ok(check.optionalWords > 0);
  assert.equal(check.tips.some((t) => /B1/.test(t.text)), false);
});

test('legacy plans keep ambiguous learner wording and discard missing suggestion IDs', () => {
  const choices = [
    { id: 'easy', label: Model.loc('Wandelen', 'Walk slowly', 'Langsam gehen') },
    { id: 'fast', label: Model.loc('Wandelen', 'Walk quickly', 'Schnell gehen') },
  ];
  assert.deepEqual(Model.normalizeMiniPlanAnswer(['Wandelen', 'Walk quickly', 'Wandelen'], choices, 'de', 'nl'), {
    ids: ['fast'], custom: ['Wandelen'],
  });
  assert.deepEqual(Model.normalizeMiniPlanAnswer({ ids: ['gone', 'fast', 'fast'], custom: ['Stretch'] }, choices, 'de', 'nl'), {
    ids: ['fast'], custom: ['Stretch'],
  });
});

test('an editing takeover merges separate translation changes by stable ID and detects edits to deleted blocks', () => {
  const before = { revision: 1, blocks: [{ id: 'a', title: { nl: 'Bron', de: 'Quelle' } }, { id: 'b' }] };
  const ours = structuredClone(before);
  ours.blocks[0].title.nl = 'Nieuwe bron';
  const latest = structuredClone(before);
  latest.revision = 2;
  latest.blocks.reverse();
  latest.blocks[1].title.de = 'Neue Quelle';
  const result = Model.mergeCourseEdits(before, ours, latest);
  assert.deepEqual(result.conflicts, []);
  assert.deepEqual(result.expedition, { revision: 2, blocks: [{ id: 'b' }, { id: 'a', title: { nl: 'Nieuwe bron', de: 'Neue Quelle' } }] });
  latest.blocks.pop();
  assert.deepEqual(Model.mergeCourseEdits(before, ours, latest).conflicts, ['blocks.a']);
});

test('fields the server writes take the latest value in a merge and are never a conflict', () => {
  const before = { revision: 3, updated_at: 200, editor: { name: 'A' }, steps: [{ id: 'a', title: 'Een' }, { id: 'b', title: 'Twee' }] };
  const ours = structuredClone(before);
  Object.assign(ours, { updated_at: 100, editor: null });
  ours.steps[0].title = 'Een, aangepast';
  const latest = structuredClone(before);
  Object.assign(latest, { revision: 4, updated_at: 300, editor: { name: 'B' } });
  latest.steps[1].title = 'Twee, vertaald';
  const serverFields = ['revision', 'updated_at', 'created_at', 'editor', 'role'];
  const result = Model.mergeCourseEdits(before, ours, latest, { serverFields });
  assert.deepEqual(result.conflicts, []);
  assert.deepEqual(result.expedition, {
    revision: 4, updated_at: 300, editor: { name: 'B' }, steps: [{ id: 'a', title: 'Een, aangepast' }, { id: 'b', title: 'Twee, vertaald' }],
  });
  // Without the option, as Lecture Processor merges, the stale time still counts as a change on both sides.
  assert.deepEqual(Model.mergeCourseEdits(before, ours, latest).conflicts, ['updated_at', 'editor']);
});

test('a check-up takes over the choices of the earlier picture question, and only of an earlier one', () => {
  const start = Model.createBlock('image_choice');
  const check = Model.createBlock('image_choice');
  check.data.checkupOf = start.id;
  check.settings.allowMultiple = !start.settings.allowMultiple;
  const course = order => ({ modules: [{ steps: order.map(block => ({ blocks: [structuredClone(block)] })) }] });
  const inOrder = course([start, check]);
  Model.syncCheckups(inOrder);
  const later = inOrder.modules[0].steps[1].blocks[0];
  assert.deepEqual(later.data.options, inOrder.modules[0].steps[0].blocks[0].data.options);
  assert.equal(later.settings.allowMultiple, start.settings.allowMultiple);
  const reversed = course([check, start]);
  Model.syncCheckups(reversed);
  assert.equal(reversed.modules[0].steps[0].blocks[0].data.checkupOf, '');
});

test('text limits name the most characters each field keeps, and nothing for a field without one', () => {
  assert.equal(Model.textLimit('stat_highlight', 'value'), 24);
  assert.equal(Model.textLimit('richtext', 'body'), 8000);
  assert.equal(Model.textLimit('startPage', 'subtitle'), 1000);
  assert.equal(Model.textLimit('entry', 'label'), 400);
  assert.equal(Model.textLimit('richtext', 'colour'), 0);
  assert.equal(Model.textLimit('no_such_block', 'title'), 0);
  assert.equal(Model.textLimit('tableCell', 'value'), 0);
});

test('a course\'s own words for a built-in text come from the shown language or the course\'s own, never a third', () => {
  assert.equal(Model.ownLocalized({ nl: 'Onze route', de: 'Unsere Route', en: '' }, 'de', 'nl'), 'Unsere Route');
  // A language without its own words shows those of the course's language, as other texts do.
  assert.equal(Model.ownLocalized({ nl: 'Onze route', de: '', en: '' }, 'de', 'nl'), 'Onze route');
  // Words written only for another language leave the built-in words of this one.
  assert.equal(Model.ownLocalized({ nl: '', de: 'Unsere Route', en: '' }, 'nl', 'nl'), '');
  assert.equal(Model.ownLocalized({ nl: '', de: 'Unsere Route', en: '' }, 'en', 'nl'), '');
  assert.equal(Model.ownLocalized({ nl: '  ', de: '' }, 'nl', 'nl'), '');
  assert.equal(Model.ownLocalized(undefined, 'nl', 'nl'), '');
  // The translation list names where these texts stand, and leaves out those without words.
  const exp = Model.createExpeditionPreset('blank', 'Pijn', 'nl');
  Object.assign(exp.startPage, { routeTitle: { nl: 'Onze route', en: '', de: '' }, joinLine: { nl: 'Of open {address}.', en: '', de: '' },
    scanToJoin: { nl: '', en: '', de: '' } });
  const rows = Object.fromEntries(Model.extractTranslationRows(exp, 'nl', 'de').map(row => [row.key, row.location]));
  assert.equal(rows['startPage.routeTitle'], 'Start Page · Route heading');
  assert.equal(rows['startPage.joinLine'], 'Waiting Screen · Join line');
  assert.equal(rows['startPage.scanToJoin'], undefined);
});

test('a video with its own link in every language is no text to translate', () => {
  const video = Model.createBlock('video');
  video.data.title.nl = 'Film';
  const course = { defaultLanguage: 'nl', startPage: {}, modules: [{ id: 'mod-a', steps: [{ id: 'stp-1', blocks: [video] }] }] };
  const listed = () => Model.extractTranslationRows(course, 'nl', 'de').map(row => row.key);
  const own = { url: 'https://youtu.be/dQw4w9WgXcQ', provider: 'youtube', videoId: 'dQw4w9WgXcQ' };
  video.data.mediaOverrides = { nl: own, en: own, de: own };
  assert.deepEqual(listed(), ['mod.mod-a.stp.stp-1.blk.' + video.id + '.title']);
});
