// WebKit on a Mac needs other input for the same result. Every other engine and system keeps the input it had.
const isMacWebkit = browserName => browserName === 'webkit' && process.platform === 'darwin';

/* Home and End scroll the page in Safari on a Mac. People there move the text cursor with Cmd and an arrow key. */
function lineKeys(browserName) {
  return isMacWebkit(browserName) ? { start: 'Meta+ArrowLeft', end: 'Meta+ArrowRight' } : { start: 'Home', end: 'End' };
}

/* macOS ends an undo step after every real click or key press. Playwright's input does not reach that part of the system,
   so there one undo would reverse everything since the page opened. Opening a page is a system event and does end the step. */
async function endUndoStep(page, browserName) {
  if (!isMacWebkit(browserName)) return;
  const blank = await page.context().newPage();
  await blank.close();
}

module.exports = { lineKeys, endUndoStep };
