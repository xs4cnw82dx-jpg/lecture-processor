/* The presenter's own screen: notes, what is on the beamer now, what comes next, a clock and the
   same buttons. In the same browser it talks to the beamer directly; on another device, such as
   a phone, everything goes through the server. */
(function () {
  'use strict';

  const doc = document;
  const $ = id => doc.getElementById(id);
  const { language, t: uiText } = window.Xped.i18n;
  const View = window.XpedSlideView;
  const Icons = window.XpedElearningIcons;
  const expeditionId = doc.body.dataset.expeditionId;
  const courseApi = '/api/elearning/expeditions/' + encodeURIComponent(expeditionId);
  const SIZES = ['18', '20', '22', '24', '28', '32'];

  let client;
  let session;
  let expedition = {};
  let slides = [];
  let live = {};
  let etag = '';
  let clockOffset = 0;
  let beamerAt = 0;
  let polling = 0;
  let nowKey = '';
  let nowNode;
  let nextKey = '';

  const view = View.create({
    uiText,
    lang: () => language || courseLanguage(),
    courseLang: courseLanguage,
    assetUrl: id => courseApi + '/assets/' + encodeURIComponent(id),
    setMediaSource: View.mediaSource(() => client),
    onHideReflection: () => {},
  });
  const nowCanvas = View.mount($('xpn-now'));
  const nextCanvas = View.mount($('xpn-upcoming'));
  const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('xped-presenter-' + expeditionId) : null;

  function courseLanguage() { return expedition.defaultLanguage || 'nl'; }
  function slideAt(index) { return slides[index - 1] || null; }
  function titleOf(slide) { return view.loc(slide.title) || uiText('presenter.slideFallback', { n: slide.slideIndex }); }
  function pollView() {
    return { session, aggregates: live.aggregates || {}, spotlightAnswer: live.spotlightAnswer, spotlightNum: live.spotlightParticipantNum };
  }

  /* --- Clock. The session knows when it started; each screen counts on from there. --- */

  function clockText(seconds) {
    const whole = Math.max(0, Math.floor(seconds));
    const parts = [Math.floor(whole / 60) % 60, whole % 60].map(part => String(part).padStart(2, '0'));
    return (whole >= 3600 ? Math.floor(whole / 3600) + ':' : '') + parts.join(':');
  }
  function showClock() {
    if (!session) return;
    const timer = session.timer || { running: false, startedAt: 0, elapsed: 0, target: 0 };
    const elapsed = timer.elapsed + (timer.running ? Math.max(0, Date.now() / 1000 + clockOffset - timer.startedAt) : 0);
    const left = timer.target * 60 - elapsed;
    $('xpn-timer').textContent = clockText(elapsed);
    $('xpn-left').textContent = !timer.target ? '' : left >= 0 ? uiText('presenter.timeLeft', { time: clockText(Math.ceil(left)) }) : uiText('presenter.timeOver', { time: clockText(-left) });
    $('xpn-clock').dataset.tone = !timer.target || left > 300 ? '' : left >= 0 ? 'soon' : 'over';
    const toggle = $('xpn-timer-toggle');
    if (toggle.dataset.running !== String(timer.running)) {
      toggle.dataset.running = String(timer.running);
      toggle.replaceChildren(Icons.icon(timer.running ? 'pause' : 'play', 18), timer.running ? uiText('presenter.timerPause') : uiText('presenter.timerStart'));
    }
    $('xpn-timer-restart').disabled = !timer.running && !timer.elapsed;
    toggle.disabled = session.status === 'ended';
    const target = $('xpn-target');
    if (target.value !== String(timer.target)) {
      // Another screen may have chosen a time that is not in the list.
      if (![...target.options].some(option => option.value === String(timer.target))) {
        target.append(new Option(uiText('presenter.targetMinutes', { minutes: timer.target }), timer.target));
      }
      target.value = String(timer.target);
      window.Xped.ux.refreshEnhancedSelect(target);
    }
  }

  /* --- What is shown --- */

  function showSlides(index) {
    const ended = session.status === 'ended';
    const key = [session.code, index, ended].join('|');
    if (key !== nowKey) {
      nowKey = key;
      const slide = slideAt(index);
      nowNode = slide && !ended ? view.renderSlide(slide, pollView()) : null;
      nowCanvas.show(nowNode || (ended ? message(uiText('presenter.sessionEndedTitle')) : view.renderLobby(expedition, session, live.participantCount || 0)));
    }
    const part = nowNode ? Math.min(nowNode.partCount() - 1, Number(session.slidePart) || 0) : 0;
    if (nowNode) {
      if (part !== nowNode.currentPart()) nowNode.showPart(part);
      nowNode.updatePolls(pollView());
    } else if (!ended && live.participantCount !== undefined) $('xpn-now').querySelector('.xp-lobby')?.updateCount(live.participantCount);

    const more = !!nowNode && part + 1 < nowNode.partCount();
    const upcoming = ended ? null : more ? slideAt(index) : slideAt(index + 1);
    $('xpn-next-title').textContent = !upcoming ? uiText('presenter.lastSlide') : more ? uiText('presenter.restOfSlide') : titleOf(upcoming);
    $('xpn-upcoming').hidden = !upcoming;
    const wanted = upcoming ? [session.code, upcoming.slideIndex, more ? part + 1 : 0].join('|') : '';
    if (wanted === nextKey) return;
    nextKey = wanted;
    if (!upcoming) return;
    const node = view.renderSlide(upcoming, { session: { status: 'active' }, aggregates: {} });
    nextCanvas.show(node);
    if (more) node.showPart(part + 1);
  }
  function message(text) {
    const box = doc.createElement('section');
    box.className = 'xp-ended';
    const title = doc.createElement('h1');
    title.className = 'xp-ended-title';
    title.textContent = text;
    box.append(title);
    return box;
  }

  function press(button, pressed) { button.setAttribute('aria-pressed', String(pressed)); }
  function showButtons(slide, index) {
    const people = live.participantCount || 0;
    const can = View.controls(slide, session, people);
    const ended = session.status === 'ended';
    $('xpn-prev').disabled = ended || index <= 0;
    $('xpn-next').disabled = ended || index >= slides.length;
    $('xpn-results').hidden = !can.results;
    press($('xpn-results'), !!session.resultsVisible);
    $('xpn-results').querySelector('span').textContent = session.resultsVisible ? uiText('presenter.hideResults') : uiText('presenter.showResults');
    $('xpn-reveal').hidden = !can.reveal;
    press($('xpn-reveal'), !!session.revealCorrect);
    const one = !!session.spotlightSessionId;
    $('xpn-balance').hidden = !can.balance;
    press($('xpn-group'), !one && !!session.resultsVisible);
    press($('xpn-spotlight'), one);
    $('xpn-spotlight').disabled = !can.pick;
    $('xpn-spotlight').title = can.pick ? '' : uiText('presenter.nobodyYet');
    $('xpn-another').hidden = !can.another;
    $('xpn-another').disabled = people < 2;
    $('xpn-lock').hidden = !can.lock;
    press($('xpn-lock'), !!session.votingLocked);
    $('xpn-lock').querySelector('span').textContent = session.votingLocked ? uiText('presenter.unlockVoting') : uiText('presenter.lockVoting');
    // The QR code opens on the beamer, so a beamer in this browser is needed.
    $('xpn-qr').hidden = ended || !beamerAt;
  }

  function render() {
    const index = Number(session.currentSlideIndex) || 0;
    const slide = slideAt(index);
    $('xpn-wait').hidden = true;
    $('xpn-shell').hidden = false;
    $('xpn-slide-number').textContent = slide ? uiText('presenter.slideNumber', { n: index, total: slides.length }) : uiText('presenter.lobbyLabel');
    $('xpn-slide-title').textContent = slide ? titleOf(slide) : view.loc(expedition.startPage?.title) || expedition.title;
    const notes = slide ? slide.presenterNotes || uiText('presenter.noNotesForSlide') : uiText('presenter.lobbyNotes');
    if ($('xpn-notes').textContent !== notes) {
      $('xpn-notes').textContent = notes;
      $('xpn-notes').scrollTop = 0;
    }
    $('xpn-counts').textContent = uiText('presenter.participantsShort', { count: live.participantCount || 0 })
      + (slide?.hasInteractive ? ' · ' + uiText('presenter.answersCount', { count: live.answeredCount || 0 }) : '');
    showButtons(slide, index);
    showClock();
    showSlides(index);
  }

  /* --- Where it comes from --- */

  async function request(url, options) {
    const response = await client.authFetch(url, { cache: 'no-store', ...options });
    if (response.status === 304) return null;
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(data.error ? uiText(data.error) : uiText('presenter.updateFailed')), { status: response.status });
    return { data, etag: response.headers.get('ETag') || '' };
  }
  function apply(data) {
    if (data.serverNow) clockOffset = data.serverNow - Date.now() / 1000;
    live = data;
    session = data.session;
    render();
  }
  async function findSession() {
    const { data } = await request(courseApi + '/live-sessions');
    if (!data.session) return false;
    slides = data.slides || [];
    expedition = data.expedition || {};
    session = data.session;
    live = {};
    etag = nowKey = nextKey = '';
    return true;
  }
  async function poll() {
    clearTimeout(polling);
    let wait = 2000;
    try {
      if ((!session || session.status === 'ended') && !await findSession() && !session) {
        polling = setTimeout(poll, doc.hidden ? 10000 : wait);
        return;
      }
      const result = await request('/api/elearning/live-sessions/' + session.code + '/presenter-state', { headers: etag ? { 'If-None-Match': etag } : {} });
      // The beamer in this browser is ahead of the server for a moment after every click.
      if (result && Date.now() - beamerAt > 1000) {
        etag = result.etag;
        apply(result.data);
      }
    } catch (error) {
      if (error.status === 404) {
        session = undefined;
        $('xpn-wait').hidden = false;
        $('xpn-shell').hidden = true;
      }
      wait = 4000;
    }
    polling = setTimeout(poll, doc.hidden ? 10000 : wait);
  }
  doc.addEventListener('visibilitychange', () => { if (!doc.hidden && client) poll(); });

  const waiting = new Map();
  if (channel) {
    channel.addEventListener('message', async event => {
      const msg = event.data || {};
      if (msg.type === 'ack') waiting.get(msg.id)?.();
      if (msg.type !== 'state' || !client) return;
      beamerAt = Date.now();
      if (!session || session.code !== msg.session.code) {
        try { await findSession(); } catch (_) { return; }
      }
      etag = '';
      apply({ ...msg, serverNow: 0 });
    });
  }

  /* The beamer in this browser answers at once. Without an answer the server makes the change. */
  function askBeamer(change) {
    if (!channel || !beamerAt) return Promise.resolve(false);
    const id = String(Math.random());
    return new Promise(resolve => {
      const giveUp = setTimeout(() => { waiting.delete(id); resolve(false); }, 400);
      waiting.set(id, () => { clearTimeout(giveUp); waiting.delete(id); resolve(true); });
      channel.postMessage({ type: 'change', id, ...change });
    });
  }
  async function change(patch) {
    if (!patch || await askBeamer({ patch })) return;
    beamerAt = 0;
    try {
      const result = await request('/api/elearning/live-sessions/' + session.code, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch),
      });
      etag = result.etag;
      apply(result.data);
    } catch (error) {
      window.Xped.ux.toast(error.message, { type: 'error' });
    }
  }
  const step = delta => change(session && View.step(session, slides.length, nowNode, delta));

  const actions = {
    'xpn-prev': () => step(-1),
    'xpn-next': () => step(1),
    'xpn-results': () => change({ resultsVisible: !session.resultsVisible }),
    'xpn-reveal': () => change({ revealCorrect: !session.revealCorrect }),
    'xpn-lock': () => change({ votingLocked: !session.votingLocked }),
    'xpn-group': () => change({ spotlightSessionId: '', resultsVisible: true }),
    'xpn-spotlight': () => { if (!session.spotlightSessionId) change({ pickRandomSpotlight: true }); },
    'xpn-another': () => change({ pickRandomSpotlight: true }),
    'xpn-qr': () => askBeamer({ showQR: true }),
    'xpn-timer-toggle': () => change({ timer: session.timer?.running ? 'pause' : 'start' }),
    'xpn-timer-restart': () => change({ timer: 'restart' }),
  };
  Object.entries(actions).forEach(([id, action]) => $(id).addEventListener('click', action));
  $('xpn-target').addEventListener('change', event => change({ timerTarget: Number(event.target.value) }));
  doc.querySelectorAll('[data-icon]').forEach(button => button.prepend(Icons.icon(button.dataset.icon, 18)));
  doc.querySelectorAll('[data-icon-end]').forEach(button => button.append(Icons.icon(button.dataset.iconEnd, 18)));
  doc.addEventListener('keydown', event => {
    if (!session || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.target.closest('#xpn-notes') || doc.querySelector('.app-select-menu.visible')) return;
    if (event.key === 'ArrowRight' || event.key === 'PageDown') { event.preventDefault(); step(1); }
    if (event.key === 'ArrowLeft' || event.key === 'PageUp') { event.preventDefault(); step(-1); }
  });

  /* --- Letters of the notes: remembered in this browser --- */

  let size = 1;
  try { size = Math.max(0, SIZES.indexOf(localStorage.getItem('xped-notes-size') || '20')); } catch (_) { /* private window */ }
  function showSize(next) {
    size = Math.max(0, Math.min(SIZES.length - 1, next));
    $('xpn-notes').dataset.size = SIZES[size];
    $('xpn-smaller').disabled = size === 0;
    $('xpn-larger').disabled = size === SIZES.length - 1;
    try { localStorage.setItem('xped-notes-size', SIZES[size]); } catch (_) { /* private window */ }
  }
  $('xpn-smaller').addEventListener('click', () => showSize(size - 1));
  $('xpn-larger').addEventListener('click', () => showSize(size + 1));
  showSize(size);
  setInterval(showClock, 500);

  const waitText = $('xpn-wait').querySelector('p');
  try {
    const auth = window.Xped.bootstrap.getAuth();
    client = window.Xped.auth.createAuthClient(auth);
    window.Xped.bootstrap.onAuthStateReady(auth, user => {
      const known = !!(user && user.emailVerified);
      $('xpn-signin').hidden = known;
      if (!known) { waitText.textContent = uiText('presenter.signInPrompt'); return; }
      poll().then(() => channel?.postMessage({ type: 'hello' }));
    });
  } catch (_) {
    waitText.textContent = uiText('presenter.authUnavailable');
  }
})();
