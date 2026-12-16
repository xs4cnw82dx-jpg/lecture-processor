const { test, expect, signIn } = require('./helpers/academy-service');

const AUTH = { Authorization: 'Bearer academy-preview-token' };
const EDITING = { ...AUTH, 'X-Elearning-Session': 'version-history' };

async function createCourse(request, origin, title) {
  const { expedition: starter } = await (await request.get(origin + '/api/academy/starters/wij-teams-live', { headers: AUTH })).json();
  const made = await request.post(origin + '/api/elearning/expeditions', { headers: AUTH, data: { ...starter, title } });
  expect(made.ok()).toBe(true);
  return (await made.json()).expedition.id;
}

// Saves the course the way the editor does: with an editing turn and the revision it started from.
async function save(request, origin, id, change) {
  const api = origin + '/api/elearning/expeditions/' + id;
  const lease = await (await request.post(api + '/lease', { headers: EDITING, data: { action: 'acquire' } })).json();
  const { expedition } = await (await request.get(api, { headers: AUTH })).json();
  change(expedition);
  const saved = await request.put(api, { headers: EDITING, data: { ...expedition, lease_token: lease.lease_token, base_revision: expedition.revision } });
  expect(saved.ok()).toBe(true);
  await request.post(api + '/lease', { headers: EDITING, data: { action: 'release' } });
}

// The isolated preview moves the course's last edit back, so the next save starts a new edit day.
async function daysBack(request, origin, id, days) {
  expect((await request.post(origin + '/api/preview/courses/' + id + '/days-back', { data: { days } })).ok()).toBe(true);
}

const step = (course, stepId) => course.modules.flatMap(module => module.steps).find(item => item.id === stepId);

// Created three days ago, edited yesterday, and edited again today.
async function courseWithHistory(request, origin, title) {
  const id = await createCourse(request, origin, title);
  await daysBack(request, origin, id, 3);
  await save(request, origin, id, course => {
    const check = step(course, 'stp_9').blocks[0];
    check.data.question.nl = check.data.question.nl.replace(/\?$/, '') + ' volgens jou?';
    step(course, 'stp_3').title.nl = 'Feit of fabel?';
    step(course, 'stp_4b').blocks.pop();
  });
  await daysBack(request, origin, id, 1);
  await save(request, origin, id, course => {
    const moved = course.modules[0].steps.splice(1, 1)[0];
    course.modules[1].steps.unshift(moved);
  });
  return id;
}

for (const [language, added] of [['nl', 'Open vraag toegevoegd'], ['de', 'Offene Frage hinzugefügt']]) {
  test('the first feedback question has its own heading and visible wording in history · ' + language, async ({ academyPage: page, academyOrigin, request }) => {
    const id = await createCourse(request, academyOrigin, 'Onderweg');
    await daysBack(request, academyOrigin, id, 2);
    await save(request, academyOrigin, id, course => {
      course.startPage.feedback = { comment: { nl: 'Welk voorbeeld hielp je, <A> of <B>?' } };
    });
    await page.context().addCookies([{ name: 'xped-language', value: language, url: academyOrigin }]);
    await page.goto(academyOrigin + '/expedities/' + id + '#versies');
    const panel = page.getByRole('tabpanel');
    await expect(panel.getByRole('heading', { name: 'Feedback', exact: true })).toBeVisible();
    await expect(panel.getByText(added, { exact: true })).toBeVisible();
    await expect(panel.locator('ins')).toHaveText('Welk voorbeeld hielp je, <A> of <B>?');
  });
}

test('adding and clearing a step target never suggests a zero-minute target in history', async ({ academyPage: page, academyOrigin, request }) => {
  const made = await request.post(academyOrigin + '/api/elearning/expeditions', {
    headers: AUTH,
    data: { title: 'Tocht', modules: [{ id: 'm1', title: 'Begin', steps: [{ id: 's1', title: 'Vraag' }] }] },
  });
  expect(made.ok()).toBe(true);
  const { expedition: { id } } = await made.json();
  const url = academyOrigin + '/api/academy/courses/' + id + '/stations/m1/steps/s1/estimate';
  await daysBack(request, academyOrigin, id, 2);
  expect((await request.post(url, { headers: AUTH, data: { estimatedMinutes: 3 } })).ok()).toBe(true);
  await daysBack(request, academyOrigin, id, 1);
  expect((await request.post(url, { headers: AUTH, data: { estimatedMinutes: null } })).ok()).toBe(true);
  await page.goto(academyOrigin + '/expedities/' + id + '#versies');
  const panel = page.getByRole('tabpanel');
  await expect(panel).toContainText('Geschatte tijd: 3 → — min.');
  await page.getByRole('tablist', { name: 'Bewaarde dagen' }).getByRole('tab').nth(1).click();
  await expect(panel).toContainText('Geschatte tijd: — → 3 min.');
});

test('the course page opens each edited day on its last version, shows what changed per step and copies a version', async ({ academyPage: page, academyOrigin, request }) => {
  const id = await courseWithHistory(request, academyOrigin, 'Pijn in de wijk');
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(academyOrigin + '/expedities/' + id);
  const tabs = page.getByRole('navigation', { name: 'Expeditiepagina’s' }).getByRole('link');
  await expect(tabs).toHaveText(['Overzicht', 'Resultaten', 'Delen en toegang', 'Vertalingen', 'Versiegeschiedenis', 'Instellingen']);
  await tabs.filter({ hasText: 'Versiegeschiedenis' }).click();
  await expect(page).toHaveURL(/#versies$/);

  const days = page.getByRole('tablist', { name: 'Bewaarde dagen' }).getByRole('tab');
  await expect(days).toHaveCount(3);
  await expect(days.nth(0)).toContainText('Vandaag');
  await expect(days.nth(0)).toContainText('2 wijzigingen');
  await expect(days.nth(2)).toContainText('Oudste bewaarde versie');
  await expect(days.nth(0)).toHaveAttribute('aria-selected', 'true');

  // An edit on the course page itself shows up when the tab opens again.
  await tabs.filter({ hasText: 'Overzicht' }).click();
  await page.locator('#xc-kind-button').click();
  await page.getByRole('option', { name: 'E-learning én presentatie' }).click();
  await expect(page.getByText('Soort opgeslagen.')).toBeVisible();
  await tabs.filter({ hasText: 'Versiegeschiedenis' }).click();
  await expect(days.nth(0)).toContainText('3 wijzigingen');
  await expect(page.getByRole('tabpanel')).toContainText('Soort: Interactieve presentatie → E-learning én presentatie');
  const panel = page.getByRole('tabpanel');
  // Today: one step moved to the next station, named in both stations.
  await expect(panel.locator('.xc-change-step').filter({ hasText: 'Waarom denk je dat mensen pijn voelen?' }))
    .toContainText('Stap hierheen verplaatst uit station 1');
  await expect(panel.locator('.xc-change-group[data-place="station"]').first()).toContainText('Stap verplaatst naar station 2');

  // Arrow keys move between days; Enter shows the day.
  await days.nth(0).focus();
  await page.keyboard.press('ArrowDown');
  await expect(days.nth(1)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(days.nth(1)).toHaveAttribute('aria-selected', 'true');
  await expect(panel).toContainText('3 wijzigingen in 3 stappen');
  const question = panel.locator('.xc-change-step').filter({ hasText: 'Even checken met elkaar' }).locator('.xc-change');
  await expect(question.locator('.xc-change-title')).toHaveText('Meerkeuzevraag · Vraag gewijzigd');
  // The question mark belongs to the last word, so "bij?" became "bij volgens jou?".
  await expect(question.locator('del')).toHaveText('bij?');
  await expect(question.locator('ins')).toHaveText('bij volgens jou?');
  await expect(panel.locator('.xc-change-step').filter({ hasText: 'Feit of fabel?' }).locator('.xc-change-title')).toHaveText('Titel gewijzigd');
  await expect(panel.locator('.xc-change-step').filter({ hasText: 'Dezelfde klap, een ander gevoel' }).locator('.xc-change-title'))
    .toHaveText('Bronnen verwijderd');
  await expect(panel.locator('.xc-change-icon').first()).toHaveAttribute('aria-hidden', 'true');

  await panel.getByRole('button', { name: 'Kopie maken van deze versie' }).click();
  const dialog = page.getByRole('dialog', { name: 'Kopie maken van deze versie' });
  await expect(dialog).toContainText('In Expedities komt een nieuwe expeditie');
  await dialog.getByRole('button', { name: 'Kopie maken' }).click();
  await expect(dialog).toBeHidden();
  const copied = panel.locator('.xc-history-copied');
  await expect(copied).toContainText(/Kopie gemaakt: Pijn in de wijk \(\d{1,2} [a-z]{3}\.? \d{4}, \d{2}:\d{2}\)/);
  await copied.getByRole('link', { name: 'Kopie openen' }).click();
  await expect(page.locator('#xc-title')).toHaveText(/^Pijn in de wijk \(\d{1,2} [a-z]{3}\.? \d{4}, \d{2}:\d{2}\)$/);
  // The copy has yesterday's content: the step that moved today is still in the first station.
  await page.goto(academyOrigin + '/expedities');
  await expect(page.getByRole('row').filter({ hasText: /^.*Pijn in de wijk \(\d/ })).toHaveCount(1);
});

test('a course without kept versions says when they appear, also on a phone and in German', async ({ academyPage: page, academyOrigin, request }) => {
  const id = await createCourse(request, academyOrigin, 'Nog vers');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(academyOrigin + '/expedities/' + id + '#versies');
  await expect(page.locator('#xc-versies')).toBeVisible();
  await expect(page.locator('#xc-history .ac-empty')).toContainText('Nog geen versies');
  await expect(page.locator('#xc-history .ac-empty')).toContainText('in een volgend uur bewerkt');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  await page.context().addCookies([{ name: 'xped-language', value: 'de', url: academyOrigin }]);
  await page.reload();
  await expect(page.getByRole('navigation', { name: /Expedition/ }).getByRole('link', { name: 'Versionsverlauf' })).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('#xc-history .ac-empty')).toContainText('Noch keine Versionen');
});

test('on a phone the chosen day comes into view and the changes fit the screen', async ({ academyPage: page, academyOrigin, request }) => {
  const id = await courseWithHistory(request, academyOrigin, 'Op de telefoon');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(academyOrigin + '/expedities/' + id + '#versies');
  // The course tabs scroll sideways here; the open one is shown, and neither the page nor focus moved for it.
  const open = page.locator('.xc-tabs a[aria-current="page"]');
  await expect(open).toHaveText('Versiegeschiedenis');
  await expect(open).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => [window.scrollY, document.activeElement === document.body])).toEqual([0, true]);
  const days = page.getByRole('tab');
  await expect(days).toHaveCount(3);
  await days.nth(1).click();
  const panel = page.getByRole('tabpanel');
  await expect(panel).toContainText('Meerkeuzevraag · Vraag gewijzigd');
  await expect(panel.locator('h3')).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await days.nth(2).click();
  await expect(panel.getByRole('status')).toContainText('Dit is de oudste bewaarde versie');
});

// The Amsterdam moment of a wall-clock time, a number of days before today.
async function amsterdamMoment(page, daysAgo, hour, minute) {
  return page.evaluate(([back, h, m]) => {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en', { timeZone: 'Europe/Amsterdam', year: 'numeric', month: '2-digit', day: '2-digit' })
      .formatToParts(Date.now() - back * 86400000).map(part => [part.type, part.value]));
    const wall = Date.UTC(+parts.year, +parts.month - 1, +parts.day, h, m) / 1000;
    const shown = seconds => new Intl.DateTimeFormat('en', { timeZone: 'Europe/Amsterdam', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(seconds * 1000);
    // Amsterdam is one or two hours ahead of UTC.
    return [wall - 3600, wall - 7200].find(seconds => shown(seconds) === String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0'));
  }, [daysAgo, hour, minute]);
}

test('an edit after midnight counts for the evening before and shows its own date and time', async ({ academyPage: page, academyOrigin, request }) => {
  const id = await createCourse(request, academyOrigin, 'Nachtwerk');
  await page.goto(academyOrigin + '/expedities/' + id);
  const moment = await amsterdamMoment(page, 2, 1, 30);
  expect((await request.post(academyOrigin + '/api/preview/courses/' + id + '/edited-at', { data: { at: moment } })).ok()).toBe(true);
  await save(request, academyOrigin, id, course => { step(course, 'stp_3').title.nl = 'Feit of fabel?'; });
  await page.goto(academyOrigin + '/expedities/' + id + '#versies');
  const days = page.getByRole('tab');
  await expect(days).toHaveCount(2);
  const nightDate = await page.evaluate(seconds => new Intl.DateTimeFormat('nl-NL', { timeZone: 'Europe/Amsterdam', weekday: 'short', day: 'numeric', month: 'short' }).format(seconds * 1000), moment);
  await expect(days.nth(1).locator('.xc-history-meta')).toHaveText(nightDate + ' 01:30 · Oudste bewaarde versie');
  await days.nth(1).click();
  await page.getByRole('tabpanel').getByRole('button', { name: 'Kopie maken van deze versie' }).click();
  const longDate = await page.evaluate(seconds => new Intl.DateTimeFormat('nl-NL', { timeZone: 'Europe/Amsterdam', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(seconds * 1000), moment);
  await expect(page.getByRole('dialog')).toContainText('met de stand van ' + longDate + ', 01:30.');
  await page.getByRole('dialog').getByRole('button', { name: 'Kopie maken' }).click();
  const dayNumber = await page.evaluate(seconds => new Intl.DateTimeFormat('nl-NL', { timeZone: 'Europe/Amsterdam', day: 'numeric' }).format(seconds * 1000), moment);
  await expect(page.locator('.xc-history-copied')).toContainText(new RegExp('Nachtwerk \\(' + dayNumber + ' [a-z]{3}\\.? \\d{4}, 01:30\\)'));
});

async function placeLastSave(request, origin, id, at) {
  const response = await request.post(origin + '/api/preview/courses/' + id + '/edited-at', { data: { at } });
  expect(response.ok()).toBe(true);
}

test('editor autosaves survive as selectable hours, and only the confirmed version is removed', async ({ academyPage: page, academyOrigin: origin, request }) => {
  const id = await createCourse(request, origin, 'Onderweg');
  const courseUrl = origin + '/api/elearning/expeditions/' + id;
  const versionsUrl = origin + '/api/academy/courses/' + id + '/versions';
  const fetchVersions = async () => (await (await request.get(versionsUrl, { headers: AUTH })).json()).versions;
  const saved = async () => (await (await request.get(courseUrl, { headers: AUTH })).json()).expedition;
  const station = (await saved()).modules[0];
  const stepId = station.steps[0].id;
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(origin + '/expedities/' + id + '/bewerken?module=' + station.id + '&step=' + stepId);
  const title = page.locator('#el-canvas-card .xped-step-title[contenteditable]');
  await expect(title).toBeVisible();
  await expect(page.locator('#el-exp-title')).toBeEnabled();
  async function typeAndWait(value) {
    const stored = page.waitForResponse(r => r.url() === courseUrl && r.request().method() === 'PUT');
    await title.fill(value);
    expect((await stored).ok()).toBe(true);
    await expect(page.locator('#el-save-state')).toHaveText('Opgeslagen');
    expect(step(await saved(), stepId).title.nl).toBe(value);
  }
  // The preview moves only the stored edit time. The editor itself performs every autosave.
  await placeLastSave(request, origin, id, await amsterdamMoment(page, 40, 8, 15));
  await typeAndWait('Ochtend');
  await typeAndWait('Middag');
  await placeLastSave(request, origin, id, await amsterdamMoment(page, 40, 11, 15));
  await typeAndWait('Avond');
  await placeLastSave(request, origin, id, await amsterdamMoment(page, 40, 16, 15));
  await typeAndWait('Nu');
  const before = await fetchVersions();
  await page.goto(origin + '/expedities/' + id + '#versies');
  const days = page.getByRole('tablist', { name: 'Bewaarde dagen' });
  const panel = page.getByRole('tabpanel');
  await expect(panel.locator('h3')).toHaveText('Vandaag');
  await expect(panel.getByRole('button', { name: 'Versie verwijderen' })).toHaveCount(0);
  const day = days.getByRole('tab', { name: /3 versies/ });
  await expect(day).toHaveAccessibleDescription(/Week \d+ · \d{4}/);
  await day.click();
  const hours = panel.getByRole('group', { name: /Versies van/ });
  await expect(hours.getByRole('button')).toHaveText(['Laatste stand · 16:15', '11:15', '08:15']);
  await expect(panel.locator('ins')).toHaveText('Avond');
  await expect(panel.locator('del')).toHaveText('Middag');
  const midday = hours.getByRole('button', { name: '11:15' });
  await midday.press('Enter');
  await expect(midday).toHaveAttribute('aria-pressed', 'true');
  await expect(midday).toBeFocused();
  await expect(panel.locator('ins')).toHaveText('Middag');
  await panel.getByRole('button', { name: 'Kopie maken van deze versie' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('11:15');
  const copy = page.waitForResponse(r => r.url().endsWith('/copy') && r.request().method() === 'POST');
  await dialog.getByRole('button', { name: 'Kopie maken' }).click();
  expect(step((await (await copy).json()).expedition, stepId).title.nl).toBe('Middag');
  await expect(dialog).toBeHidden();

  const remove = panel.getByRole('button', { name: 'Versie verwijderen' });
  await remove.click();
  await expect(dialog).toContainText('11:15');
  await expect(dialog.getByRole('button', { name: 'Annuleren' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  expect((await fetchVersions()).map(v => v.id)).toEqual(before.map(v => v.id));
  await remove.click();
  await dialog.getByRole('button', { name: 'Versie verwijderen' }).click();
  await expect(dialog).toBeHidden();
  await expect(hours.getByRole('button')).toHaveText(['Laatste stand · 16:15', '08:15']);
  await expect(panel).toContainText('08:15');
  await expect(panel.locator('del')).not.toHaveText('Middag');
  expect(step(await saved(), stepId).title.nl).toBe('Nu');
  const after = await fetchVersions();
  expect(after.map(v => v.id)).toEqual(before.filter(v => v.id !== before.at(-2).id).map(v => v.id));
  await page.reload();
  await days.getByRole('tab', { name: /2 versies/ }).click();
  await expect(hours.getByRole('button')).toHaveCount(2);
  await expect(midday).toHaveCount(0);

  // The current draft can itself be weeks old. Its earlier hours remain on the same calendar day.
  await placeLastSave(request, origin, id, await amsterdamMoment(page, 40, 18, 30));
  await page.reload();
  await expect(days.getByRole('tab', { name: /Huidige versie/ })).toHaveAccessibleDescription(/Week \d+ · \d{4}/);
  await expect(hours.getByRole('button')).toHaveText(['Huidige versie · 18:30', '16:15', '08:15']);
  await expect(remove).toHaveCount(0);
});

test.describe('a phone with a long course history', () => {
  test.use({ viewport: { width: 375, height: 815 }, reducedMotion: 'reduce', colorScheme: 'dark', hasTouch: true });

  test('a German editor can browse earlier weeks by touch without owner controls', async ({ page, academyOrigin: origin, request }) => {
    const headers = AUTH;
    const made = await request.post(origin + '/api/elearning/expeditions', {
      headers, data: { title: 'Unterwegs', modules: [{ id: 'm1', title: 'Beginn', steps: [{ id: 's1', title: 'Frage' }] }] },
    });
    const { expedition: { id } } = await made.json();
    const sharing = await request.post(origin + '/api/elearning/expeditions/' + id + '/sharing', {
      headers, data: { action: 'add_member', email: 'editor@example.test', role: 'edit' },
    });
    expect(sharing.ok()).toBe(true);
    const last = await amsterdamMoment(page, 55, 9, 20);
    const dates = [last, last + 7200, ...Array.from({ length: 48 }, (_, index) => last + (index + 1) * 86400)];
    for (const [i, date] of dates.entries()) {
      await placeLastSave(request, origin, id, date);
      const change = await request.post(origin + '/api/academy/courses/' + id + '/title', { headers, data: { title: 'Abschnitt ' + (i + 1) } });
      expect(change.ok()).toBe(true);
    }
    await signIn(page, origin, { uid: 'preview-editor', email: 'editor@example.test', token: 'academy-preview-editor' });
    await page.context().addCookies([{ name: 'xped-language', value: 'de', url: origin }]);
    await page.goto(origin + '/expedities/' + id + '#versies');
    const more = page.getByRole('button', { name: 'Ältere Versionen laden' });
    await more.tap();
    await expect(more).toHaveCount(0);
    const day = page.getByRole('tab', { name: /2 Versionen/ });
    await expect(day).toHaveAccessibleDescription(/KW \d+ · \d{4}/);
    await day.tap();
    const panel = page.getByRole('tabpanel');
    await expect(panel).toContainText('Letzter Stand · 11:20');
    await expect(panel.getByRole('button', { name: /Version löschen|Kopie dieser Version erstellen/ })).toHaveCount(0);
    await panel.getByRole('button', { name: '09:20' }).tap();
    await expect(panel).toContainText('älteste gespeicherte Version');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  });
});

test('removing the only saved day leaves the live draft intact and the history empty', async ({ academyPage: page, academyOrigin: origin, request }) => {
  const id = await createCourse(request, origin, 'Onderweg');
  await daysBack(request, origin, id, 3);
  await save(request, origin, id, course => { step(course, 'stp_3').title.nl = 'Laatste stap'; });
  await page.goto(origin + '/expedities/' + id + '#versies');
  await page.getByRole('tab', { name: /Oudste bewaarde versie/ }).click();
  await page.getByRole('tabpanel').getByRole('button', { name: 'Versie verwijderen' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Versie verwijderen' }).click();
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(page.locator('#xc-history')).toContainText('Nog geen versies');
  const current = await (await request.get(origin + '/api/elearning/expeditions/' + id, { headers: AUTH })).json();
  expect(step(current.expedition, 'stp_3').title.nl).toBe('Laatste stap');
});
