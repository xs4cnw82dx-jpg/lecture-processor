const { test, expect } = require('@playwright/test');
const { installAccountFixture } = require('./helpers/batch-fixture');
const { doubleClickWord, dragSelect } = require('./helpers/text-selection');

test.use({ serviceWorkers: 'block' });

// Line breaks, an empty line and an emoji. Offsets count UTF-16 units of this text, as in the iOS app.
const TRANSCRIPT = 'First the warming up.\nThen three sets of squats.\n\nRest well 😴 and drink water.\nStretch at the end.';

async function openVoiceNote(page, highlights = null) {
  const fixture = await installAccountFixture(page);
  const note = {
    study_pack_id: 'note-1', title: 'Training', mode: 'voice-note', transcript: TRANSCRIPT, notes_markdown: TRANSCRIPT,
    notes_highlights: highlights, tags: [], created_at: 1, updated_at: 1,
  };
  const saved = [];
  await page.route(/\/api\/voice-notes\?/, route => route.fulfill({ json: { voice_notes: [note], has_more: false, next_cursor: '' } }));
  await page.route('**/api/study-packs/note-1', route => {
    if (route.request().method() === 'PATCH') {
      note.notes_highlights = route.request().postDataJSON().notes_highlights;
      saved.push(note.notes_highlights.ranges);
    }
    return route.fulfill({ json: route.request().method() === 'PATCH' ? { ok: true } : note });
  });
  await page.goto('/voice-notes');
  const openLibrary = async () => {
    await page.locator('[data-voice-view="library"]').click();
    await page.getByRole('button', { name: 'Open voice note "Training"' }).click();
    await expect(page.locator('#voice-notes-surface')).toContainText('Then three sets of squats.');
  };
  await openLibrary();
  return { saved, openLibrary, errors: fixture.browserErrors };
}

test('a highlight covers the selected word on every line of a transcript', async ({ page }) => {
  const { saved, openLibrary, errors } = await openVoiceNote(page);
  const surface = page.locator('#voice-notes-surface');
  const words = ['warming', 'squats', 'drink', 'Stretch'];
  for (const [index, word] of words.entries()) {
    await doubleClickWord(page, surface, word);
    await expect(surface.locator('mark')).toHaveText(words.slice(0, index + 1));
    await expect.poll(() => saved.length).toBe(index + 1);
  }
  expect(saved.at(-1)).toEqual(words.map(word => {
    const start = TRANSCRIPT.indexOf(word);
    return { start, end: start + word.length, color: 'yellow' };
  }));
  await page.reload();
  await openLibrary();
  await expect(surface.locator('mark')).toHaveText(words);
  expect(errors).toEqual([]);
});

test('a highlight over several lines includes the line breaks', async ({ page }) => {
  const { saved, errors } = await openVoiceNote(page);
  const surface = page.locator('#voice-notes-surface');
  await dragSelect(page, surface, 'squats', 'drink');
  await expect(surface.locator('mark')).toHaveCount(1);
  await expect.poll(() => saved.length).toBe(1);
  const [range] = saved[0];
  expect(TRANSCRIPT.slice(range.start, range.end)).toBe('squats.\n\nRest well 😴 and drink');
  expect(errors).toEqual([]);
});

test('a new highlight keeps the one from the iOS app in the word before it', async ({ page }) => {
  const start = TRANSCRIPT.indexOf('and drink');
  const fromApp = { start, end: start + 'and'.length, color: 'blue' };
  const { saved, errors } = await openVoiceNote(page, { base_key: `note-1:${TRANSCRIPT.length}`, updated_at: 1, ranges: [fromApp] });
  const surface = page.locator('#voice-notes-surface');
  await expect(surface.locator('mark')).toHaveText('and');
  await doubleClickWord(page, surface, 'drink');
  await expect(surface.locator('mark')).toHaveText(['and', 'drink']);
  await expect.poll(() => saved.length).toBe(1);
  expect(saved[0]).toEqual([fromApp, { start: start + 4, end: start + 9, color: 'yellow' }]);
  expect(errors).toEqual([]);
});
