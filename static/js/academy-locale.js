(function (root) {
  'use strict';
  const language = document.documentElement.lang === 'de' ? 'de' : 'nl';
  const locale = language === 'de' ? 'de-DE' : 'nl-NL';
  const messages = root.XpedMessages || {};
  // The words of a course's own cards in its other languages, for a page that shows them (the editor's preview).
  const otherMessages = root.XpedMessagesIn || {};
  const cardinals = new Intl.PluralRules(locale);
  const storageKey = 'xped-preferences';

  function readPreferences() {
    try {
      const saved = localStorage.getItem(storageKey);
      if (saved) return JSON.parse(saved) || {};
      // Only migrate a valid appearance choice. The old Studio defaulted to English.
      const legacy = JSON.parse(localStorage.getItem('lp-preferences') || '{}');
      const value = legacy && ['light', 'dark'].includes(legacy.theme) ? { theme: legacy.theme } : {};
      localStorage.setItem(storageKey, JSON.stringify(value));
      return value;
    } catch (_) { return {}; }
  }

  function writePreference(key, value) {
    try { localStorage.setItem(storageKey, JSON.stringify({ ...readPreferences(), [key]: value })); }
    catch (_) { /* The current document can still apply the preference. */ }
  }

  function copy(nl, de) { return language === 'de' ? de : nl; }
  // Only a participant can change this document's language without navigating away.
  const participant = document.documentElement?.dataset?.academyPlayer !== undefined;
  function t(key, values) {
    const active = participant ? document.documentElement.lang : language;
    return format(messageIn(active, key) ?? messages[key] ?? key, values);
  }
  function messageIn(lang, key) { return lang === language ? messages[key] : otherMessages[lang]?.[key]; }
  // A message in the page's language or, where the page has it, in another one.
  function tIn(lang, key, values) { return format(messageIn(lang, key) ?? key, values); }
  function has(key, lang = language) { return messageIn(lang, key) !== undefined; }
  function format(message, values) {
    if (typeof message === 'string') {
      return values ? message.replace(/\{(\w+)\}/g, (field, name) => values[name] ?? field) : message;
    }
    const count = values?.[message.plural];
    if (!Number.isInteger(count)) throw new TypeError('Academy plural counts must be integers');
    const choices = message.choices;
    const text = choices['=' + count] ?? choices[cardinals.select(count)] ?? choices.other;
    return text.replace(/#|\{(\w+)\}/g, (field, name) => field === '#' ? number(count) : values[name] ?? field);
  }
  const uiText = t;
  // The phone doesn't load the course model. Keep the two answer IDs, display order and language fallback
  // identical here for the editor, both kinds of participation, the room and the report.
  function statementChoices(data, lang = language, courseLang = 'nl') {
    const truth = data.answerPair === 'truth';
    const roomText = tIn.bind(null, has('statement.fact', lang) ? lang : language);
    const defaults = truth
      ? [['fact', roomText('statement.true')], ['myth', roomText('statement.false')]]
      : [['myth', roomText('statement.myth')], ['fact', roomText('statement.fact')]];
    return defaults.map(([id, fallback]) => {
      const field = data.answerPair === 'custom' && data[id + 'Label'];
      const custom = field && [lang, courseLang, 'nl', 'de', 'en'].map(code => field[code]?.trim()).find(Boolean);
      return { id, label: custom || fallback, ...(custom && { localizedMap: field }), isCorrect: id === (data.correctAnswer || 'myth') };
    });
  }
  function selectLabels() {
    return { hint:uiText('select.searchHint'), search:uiText('select.searchLabel'), empty:uiText('select.noMatches') };
  }
  // Field messages in the Academy's own words, used by the shared form checks in ux-utils.js.
  function validationMessage(kind, values) {
    switch (kind) {
      case 'required': return uiText('validation.required');
      case 'tick': return uiText('validation.tick');
      case 'choose': return uiText('validation.choose');
      case 'email': return uiText('validation.email');
      case 'url': return uiText('validation.url');
      case 'format': return uiText('validation.format');
      case 'tooLong': return uiText('validation.tooLong', values);
      case 'tooShort': return uiText('validation.tooShort', values);
      case 'rangeUnderflow': return uiText('validation.rangeUnderflow', values);
      case 'rangeOverflow': return uiText('validation.rangeOverflow', values);
      case 'dateMin': return uiText('validation.dateMin', values);
      case 'dateMax': return uiText('validation.dateMax', values);
      default: return uiText('validation.check');
    }
  }
  function courseStatus(course) {
    if (course.shareEnabled && course.collectResponses) return ['collecting', uiText('status.collecting')];
    if (course.shareEnabled) return ['live', uiText('status.live')];
    if (course.hasPublished) return ['paused', uiText('status.paused')];
    return ['draft', uiText('status.draft')];
  }
  function number(value, options) { return new Intl.NumberFormat(locale, options).format(value); }
  // One date that cannot be read must not take the rest of the page with it.
  function date(value, options) { return Number.isNaN(new Date(value).getTime()) ? '—' : new Intl.DateTimeFormat(locale, { hourCycle: 'h23', ...options }).format(value); }
  // A rounded 100% should never conceal a remaining translation.
  function translationPercent(done, total) {
    if (!Number.isFinite(done) || !Number.isFinite(total) || total <= 0 || done <= 0) return 0;
    return done >= total ? 100 : Math.min(99, Math.round(100 * done / total));
  }

  function percent(value) {
    return Number.isFinite(value) ? number(value / 100, { style: 'percent', maximumFractionDigits: Math.abs(value) < 10 ? 1 : 0 }) : '—';
  }
  // Live responses have hour-level precision. Label ties within a course and
  // group without displaying a join code or implying a more precise time.
  let meetingMinute;
  function meetingLabels(meetings) {
    const labels = new Map();
    if (meetings.length < 2) return labels;
    meetingMinute ??= new Intl.DateTimeFormat(locale, { timeZone:'Europe/Amsterdam', dateStyle:'short', timeStyle:'short' });
    const groups = new Map();
    for (const { id, group, at } of meetings) {
      const stamp = at ? meetingMinute.format(at * 1000) : id.slice(5, 13);
      const key = stamp + '/' + (group || 'default');
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(id);
    }
    for (const ids of groups.values()) {
      if (ids.length < 2) continue;
      // Input order and participant counts can change on each refresh.
      ids.sort().forEach((id, index) => {
        let letter = '';
        for (let i = index; i >= 0; i = Math.floor(i / 26) - 1) letter = String.fromCharCode(65 + i % 26) + letter;
        labels.set(id, uiText('report.sessionLetter', { letter }));
      });
    }
    return labels;
  }
  function duration(seconds, style = 'minutes') {
    if (!Number.isFinite(seconds) || seconds < 0) return '—';
    const unit = (value, name, digits = 0) => number(value, {
      style: 'unit', unit: name, unitDisplay: 'short', maximumFractionDigits: digits,
    });
    if (style === 'minutes') return unit(seconds / 60, 'minute', 1);
    const total = Math.round(seconds);
    const clock = number(Math.floor(total / 60)) + ':' + number(total % 60, { minimumIntegerDigits: 2 });
    if (style === 'clock') return clock;
    if (total < 3600) return clock + ' ' + copy('min', 'Min.');
    const minutes = Math.floor(total / 60);
    return number(Math.floor(minutes / 60)) + ':' + number(minutes % 60, { minimumIntegerDigits: 2 }) + ' ' + copy('uur', 'Std.');
  }
  function relative(epochSeconds, now = Date.now()) {
    const seconds = Math.trunc((epochSeconds * 1000 - now) / 1000);
    const days = Math.abs(seconds) >= 86400;
    const hours = Math.abs(seconds) >= 3600;
    const minutes = Math.abs(seconds) >= 60;
    const unit = days ? 'day' : hours ? 'hour' : minutes ? 'minute' : 'second';
    const amount = Math.trunc(seconds / (days ? 86400 : hours ? 3600 : minutes ? 60 : 1));
    return new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(amount, unit);
  }
  // Search ignores case and accents, so "uberblick" finds "Überblick".
  function searchKey(value) {
    return String(value ?? '').trim().toLocaleLowerCase(language).normalize('NFD').replace(/[̀-ͯ]/g, '');
  }
  // Every Academy page makes its elements this way: an optional class, and text unless it is null or undefined.
  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  // Use the phone's exact reveal for the sample on the author's slide. The sample never submits a choice.
  function answerFeedback({ lang, courseLang, explanation, text, choiceLabels, exact }) {
    const roomText = tIn.bind(null, has('statement.explanationLead', lang) ? lang : language);
    const tone = !choiceLabels.length ? 'is-neutral' : exact ? 'is-correct' : 'is-gentle';
    const box = el('div', 'xped-feedback-box ' + tone);
    box.append(el('strong', 'xped-feedback-lead', choiceLabels.length && exact ? roomText('statement.rightLead') : roomText('statement.explanationLead')));
    if (text) {
      const body = el('p', 'xped-feedback-text', text);
      root.XpedInline?.paint(body, explanation, lang, courseLang);
      box.append(body);
    }
    // A picture choice can have no written label.
    const named = choiceLabels.filter(choice => choice.label);
    if (named.length) {
      const [before, after] = roomText('statement.yourChoice').split('{choice}');
      const caption = el('p', 'xped-caption xl-your-choice', before);
      named.forEach(({ label, localizedMap }, index) => {
        const answer = el('span', '', label);
        root.XpedInline?.paint(answer, localizedMap, lang, courseLang);
        if (index) caption.append(', ');
        caption.append(answer);
      });
      if (after) caption.append(after);
      box.append(caption);
    }
    return box;
  }
  // Match the layered folder in the study library. A folder keeps its tint across filters and renames.
  function folderIcon(id, color) {
    const shape = tag => document.createElementNS('http://www.w3.org/2000/svg', tag);
    const icon = shape('svg');
    icon.setAttribute('viewBox', '0 0 32 28');
    icon.setAttribute('aria-hidden', 'true');
    icon.classList.add('ac-folder-mark');
    if (id && !color) {
      const tint = Array.from(id).reduce((sum, ch) => (sum * 31 + ch.codePointAt(0)) >>> 0, 0);
      icon.dataset.tint = ['pine', 'sea', 'sun', 'coral'][tint % 4];
    }
    const outline = shape('path');
    if (/^#[0-9a-f]{6}$/i.test(color || '')) {
      // Paint inside the outline so light tints remain legible on a white page.
      outline.setAttribute('fill', color);
      outline.setAttribute('fill-opacity', '1');
      outline.setAttribute('stroke', 'currentColor');
      outline.setAttribute('stroke-opacity', '.8');
    }
    outline.setAttribute('d', 'M3 7a3 3 0 0 1 3-3h7l3 3h10a3 3 0 0 1 3 3v13a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3Z M3 11h26');
    icon.append(outline);
    return icon;
  }
  function localizeCalendars(scope = document) {
    const inputs = scope.querySelectorAll('input[type=date]');
    if (!inputs.length || !root.Xped?.ux?.enhanceDateInput) return;
    const labels = {
      choose: uiText('calendar.choose'), date: uiText('calendar.date'),
      previous: uiText('calendar.previous'), next: uiText('calendar.next'),
      today: uiText('calendar.today'), clear: uiText('calendar.clear'), close: uiText('calendar.close'),
    };
    // 1 January 2024 was Monday. UTC keeps headings in order in every timezone.
    const weekdays = Array.from({ length: 7 }, (_, i) => date(Date.UTC(2024, 0, i + 1), { weekday: 'short', timeZone: 'UTC' }));
    for (const input of inputs) root.Xped.ux.enhanceDateInput(input, { date, weekdays, labels });
  }
  document.addEventListener('DOMContentLoaded', () => localizeCalendars(), { once: true });
  const systemAppearance = root.matchMedia ? root.matchMedia('(prefers-color-scheme: dark)') : null;
  const themes = ['system', 'light', 'dark'];
  let selectedTheme = readPreferences().theme;
  if (!themes.includes(selectedTheme)) selectedTheme = 'system';
  function applyAppearance() {
    const appearance = selectedTheme === 'system' ? (systemAppearance?.matches ? 'dark' : 'light') : selectedTheme;
    document.documentElement.dataset.theme = appearance;
  }
  function setTheme(next) {
    if (!themes.includes(next)) return;
    selectedTheme = next;
    writePreference('theme', next);
    applyAppearance();
  }
  function setLanguage(next) {
    if (!['nl', 'de'].includes(next)) return;
    document.cookie = 'xped-language=' + next + '; Path=/; Max-Age=31536000; SameSite=Lax' +
      (location.protocol === 'https:' ? '; Secure' : '');
    if (next !== language) location.reload();
  }
  applyAppearance();
  systemAppearance?.addEventListener('change', applyAppearance);
  root.Xped = root.Xped || {};
  root.ElearningHost = root.Xped;
  root.Xped.siteTitle = 'xPED Academy';
  // Restore the sidebar at first paint. Its Team row stays inert until the
  // new document confirms access, even if an old hint is stale or incorrect.
  if (document.documentElement.dataset.product === 'academy') {
    const frame = document.documentElement;
    // The head script runs before the optional Studio stylesheet, even on a
    // cache hit. Neither the parser nor Firebase should wait for a font service.
    if (document.querySelector('meta[name="academy-signin"]')) {
      document.addEventListener('load', function enableWeights(event) {
        if (event.target.id !== 'ac-studio-weights') return;
        event.target.media = 'all';
        document.removeEventListener('load', enableWeights, true);
      }, true);
    }
    try { frame.toggleAttribute('data-ac-folded', localStorage.getItem('xped.sidebar.compact') === '1'); }
    catch (_) { /* Keep the expanded sidebar. */ }
    const key = 'xped.sidebar.transition';
    const lifetime = 10000;
    let preview;
    function prepare(uid, expires = Date.now() + lifetime) {
      if (root !== root.top || !uid || expires <= Date.now()) return;
      try { sessionStorage.setItem(key, JSON.stringify({uid, expires})); }
      catch (_) { /* Wait for the next page to load. */ }
    }
    function clearPreview() {
      preview = null;
      frame.removeAttribute('data-ac-team-pending');
      root.removeEventListener('beforeunload', forwardPreview);
      root.removeEventListener('pagehide', forwardPreview);
    }
    function checkMember(user) {
      if (!user?.emailVerified || user.uid !== preview?.uid) clearPreview();
    }
    function forwardPreview(event) {
      if (event.defaultPrevented || !preview) return;
      const link = document.querySelector('#ac-rail a[href="/team"]');
      if (link?.inert && !link.hidden) prepare(preview.uid, preview.expires);
    }
    try {
      const transfer = root === root.top && JSON.parse(sessionStorage.getItem(key));
      if (transfer) sessionStorage.removeItem(key);
      const remaining = transfer?.expires - Date.now();
      // Privacy settings can suppress the referrer even on a sidebar click.
      // Reject known external referrals. History and reload reuse old referrers.
      const navigation = root.performance.getEntriesByType('navigation')[0]?.type;
      const internal = !document.referrer || new URL(document.referrer).origin === location.origin;
      if (transfer?.uid && remaining > 0 && remaining <= lifetime &&
          (internal || navigation === 'back_forward' || navigation === 'reload')) {
        preview = transfer;
        frame.setAttribute('data-ac-team-pending', '');
        // A second navigation can start before the deferred sidebar scripts load.
        // WebKit can cancel the lookup or skip pagehide on a partial load.
        // Forward only the original, expiring paint hint in that case too.
        root.addEventListener('beforeunload', forwardPreview);
        root.addEventListener('pagehide', forwardPreview);
        root.setTimeout(clearPreview, remaining);
      }
    } catch (_) { /* The sidebar works without session storage. */ }
    root.Xped.sidebar = { clearPreview, checkMember, prepare };
  }
  root.Xped.coursePaths = function (id) {
    const base = '/expedities/' + encodeURIComponent(id);
    return { overview: base, edit: base + '/bewerken', report: base + '/resultaten' };
  };
  root.Xped.learnerPath = token => '/start/' + encodeURIComponent(token);
  root.Xped.translatorPath = token => '/vertalen/' + encodeURIComponent(token);
  root.Xped.i18n = Object.freeze({ language, locale, copy, t, tIn, has, statementChoices, courseStatus, number, date, relative, percent, translationPercent, meetingLabels, duration, searchKey, localizeCalendars, selectLabels, validationMessage, theme: () => selectedTheme, setLanguage, setTheme });
  root.Xped.dom = Object.freeze({ el, folderIcon, answerFeedback });
})(window);
