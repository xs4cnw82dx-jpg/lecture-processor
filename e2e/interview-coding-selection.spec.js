const { test, expect } = require('@playwright/test');
const { installAccountFixture } = require('./helpers/batch-fixture');
const { doubleClickWord, dragSelect } = require('./helpers/text-selection');

test.use({ serviceWorkers: 'block' });

// The server counts characters (Unicode code points). A browser counts an emoji as two.
const LINES = ['The start felt hard 😅 but my group helped me.', 'Later I felt at home 🎉 and studied every day.'];
const TRANSCRIPT = LINES.join('\n');
const characters = text => Array.from(text);
const passage = (start, end) => characters(TRANSCRIPT).slice(start, end).join('');

async function openCoding(page) {
  const fixture = await installAccountFixture(page);
  let offset = 0;
  const segments = LINES.map((text, index) => {
    const start = offset;
    offset += characters(text).length + 1;
    return { segment_id: `seg-${index + 1}`, timestamp: '', speaker: '', text, start_offset: start, end_offset: offset - 1 };
  });
  const state = {
    pack_id: 'interview', transcript: TRANSCRIPT, transcript_base_key: 'synthetic', segments,
    codes: [{ code_id: 'support', name: 'Peer support', color: 'teal', description: '' }], quotations: [],
    palette: [{ key: 'teal', hex: '#CCFBF1', label: 'Teal' }], ai_estimate: { credit_cost: 1 }, latest_run: null, runs: [],
  };
  const pack = { study_pack_id: 'interview', title: 'Student interview', mode: 'interview', notes_markdown: TRANSCRIPT, flashcards: [], test_questions: [], flashcards_count: 0 };
  const quotations = [];
  await page.route('**/api/**', async route => {
    const request = route.request(), path = new URL(request.url()).pathname;
    let body = {};
    if (path === '/api/interview-coding/packs/interview') body = state;
    else if (path.endsWith('/quotations') && request.method() === 'POST') {
      const sent = request.postDataJSON();
      quotations.push(sent);
      // As sanitize_quotation_payload does: the text always comes from the offsets.
      const quotation = { quotation_id: `quote-${quotations.length}`, ...sent, text: passage(sent.start_offset, sent.end_offset).trim() };
      state.quotations.push(quotation);
      body = { ok: true, quotation };
    } else if (path.endsWith('/codes') && request.method() === 'POST') {
      const code = { code_id: `code-${state.codes.length}`, description: '', ...request.postDataJSON() };
      state.codes.push(code);
      body = { ok: true, code };
    } else if (path === '/api/study-packs') body = { study_packs: [pack], has_more: false };
    else if (path.startsWith('/api/study-packs/')) body = pack;
    else if (path === '/api/study-folders') body = { folders: [] };
    else if (path === '/api/auth/user') body = { uid: 'a', email_verified: true, onboarding_completed: true, allowed: true };
    else if (path === '/api/study-plan/membership') body = { pack_ids: [] };
    else if (path.includes('progress')) body = { card_states: {}, daily_progress: {} };
    return route.fulfill({ json: body });
  });
  await page.goto('/study?pack_id=interview');
  await expect(page.locator('#pack-summary-title')).toHaveText('Student interview');
  await page.locator('#open-learn-btn').click();
  await expect(page.locator('#coding-transcript .coding-segment-text')).toHaveText(LINES);
  return { quotations, codes: state.codes, errors: fixture.browserErrors };
}

test('a quotation covers the selected words after an emoji', async ({ page }) => {
  const { quotations, errors } = await openCoding(page);
  const transcript = page.locator('#coding-transcript');
  await page.locator('#coding-code-list [data-code-id="support"]').click();
  for (const [index, word] of ['hard', 'helped', 'studied'].entries()) {
    await doubleClickWord(page, transcript, word);
    await expect.poll(() => quotations.length).toBe(index + 1);
    const sent = quotations[index];
    expect([passage(sent.start_offset, sent.end_offset), sent.text]).toEqual([word, word]);
    await expect(page.locator('#coding-quote-list .coding-quote-text').nth(index)).toHaveText(word);
  }
  await dragSelect(page, transcript, 'group', 'home');
  await expect.poll(() => quotations.length).toBe(4);
  expect(passage(quotations[3].start_offset, quotations[3].end_offset)).toBe('group helped me.\nLater I felt at home');
  expect(quotations[3].text).toBe('group helped me.\nLater I felt at home');
  expect(errors).toEqual([]);
});

test('an in vivo code after an emoji is named after the selected word', async ({ page }) => {
  const { quotations, codes, errors } = await openCoding(page);
  await doubleClickWord(page, page.locator('#coding-transcript'), 'studied');
  await expect(page.locator('#coding-selection-summary')).toHaveText('Selected: "studied"');
  await page.locator('#coding-invivo-btn').click();
  await expect.poll(() => quotations.length).toBe(1);
  expect(codes.at(-1).name).toBe('studied');
  await expect(page.locator('#coding-quote-list .coding-quote-text')).toHaveText('studied');
  expect(errors).toEqual([]);
});
