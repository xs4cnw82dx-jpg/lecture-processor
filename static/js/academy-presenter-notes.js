/* The presenter's own screen: notes, what is on the beamer now, what comes next, a clock and the
   same buttons. In the same browser it talks to the beamer directly; on another device, such as
   a phone, everything goes through the server. */
(function () {
  'use strict';

  const doc = document;
  const $ = id => doc.getElementById(id);
  const { language, t: uiText } = window.Xped.i18n;
  const View = window.XpedSlideView;
  const Model = window.XpedElearningModel;
  const Icons = window.XpedElearningIcons;
  const expeditionId = doc.body.dataset.expeditionId;
  const courseApi = '/api/elearning/expeditions/' + encodeURIComponent(expeditionId);
  const SIZES = ['18', '20', '22', '24', '28', '32'];
  // Without a session, this screen looks for one at most this often, unless the beamer here starts one.
  const SEARCH_EVERY = 15000;
  // A beamer in this browser that was heard from this recently keeps this screen up to date, so it does not ask
  // the server itself.
  const BEAMER_HEARD = 4000;

  let client;
  let presenterUid = '';
  let contextLoaded = false;
  let session;
  let generation = 0;
  let expedition = {};
  let slides = [];
  let live = {};
  let etag = '';
  let clockOffset = 0;
  let beamerAt = 0;
  let polling = 0;
  let reading = false;
  let retryAt = 0;
  let lastSearch = 0;
  // While the beamer here starts the next session: the moment this screen stops waiting for it.
  let restarting = 0;
  let nowKey = '';
  let nowNode;
  let nextKey = '';
  // Which copy of the course the slides come from; another means somebody edited the course meanwhile.
  let courseVersion = '';
  let refetching = null;
  // Questions to the server in a row without an answer, and whether a click failed for want of a connection.
  let misses = 0;
  let offlineToast = false;

  const view = View.create({
    slides: () => slides,
    uiText,
    lang: slideLanguage,
    courseLang: courseLanguage,
    course: () => expedition,
    assetUrl: id => courseApi + '/assets/' + encodeURIComponent(id),
    setMediaSource: View.mediaSource(() => client),
    onHideReflection: () => {},
  });
  const nowCanvas = View.mount($('xpn-now'));
  const nextCanvas = View.mount($('xpn-upcoming'));
  const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('xped-presenter-' + expeditionId) : null;

  function courseLanguage() { return expedition.defaultLanguage || 'nl'; }
  /* The language the slides are drawn in, as the room sees them: the language the session is presented in (the
     beamer chose it), else the presenter's when the course offers it, else the course's own. */
  function slideLanguage() {
    const shown = expedition.enabledLanguages || [courseLanguage()];
    if (session?.language && shown.includes(session.language)) return session.language;
    const wanted = language || courseLanguage();
    return shown.includes(wanted) ? wanted : courseLanguage();
  }
  function slideAt(index) { return slides[index - 1] || null; }
  function titleOf(slide) { return view.loc(slide.title) || uiText('presenter.slideFallback', { n: slide.slideIndex }); }
  function courseTitle() { return view.loc(expedition.startPage?.title) || expedition.title || uiText('presenter.brandTitle'); }
  function pollView() {
    return { session, aggregates: live.aggregates || {}, spotlightAnswer: live.spotlightAnswer, spotlightNum: live.spotlightParticipantNum };
  }
  // A slide is divided by measuring its text, so the letters it is drawn in have to be there first.
  function fontsReady() {
    if (!doc.fonts?.ready) return Promise.resolve();
    return Promise.race([doc.fonts.ready, new Promise(resolve => setTimeout(resolve, 3000))]);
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

  // How the beamer divided the slide, once it has told; until then this screen measures the slide itself.
  function partsOf(index) {
    const parts = session.slideParts;
    return parts && parts.slide === index && Array.isArray(parts.starts) ? parts.starts : null;
  }
  // The same for the pages of written answers in the part shown now.
  function pagesOf(index, part) {
    const pages = session.cardPages;
    return pages && pages.slide === index && pages.part === part && Array.isArray(pages.starts) ? pages.starts : null;
  }

  function showSlides(index) {
    const starts = partsOf(index);
    const key = [session.code, index, slideLanguage()].join('|');
    if (key !== nowKey) {
      nowKey = key;
      const slide = slideAt(index);
      nowNode = slide ? view.renderSlide(slide, pollView()) : null;
      nowCanvas.show(nowNode || view.renderLobby(expedition, session, live.participantCount || 0));
    }
    if (nowNode && starts) nowNode.useParts(starts);
    const part = nowNode ? Math.min(nowNode.partCount() - 1, Number(session.slidePart) || 0) : 0;
    if (nowNode) {
      nowNode.useCardPages(pagesOf(index, part));
      if (part !== nowNode.currentPart()) nowNode.showPart(part);
      nowNode.updatePolls(pollView());
    } else if (live.participantCount !== undefined) $('xpn-now').querySelector('.xp-lobby')?.updateCount(live.participantCount);

    // Next come the following written answers of this slide, the rest of the slide, or the next slide.
    const page = nowNode ? nowNode.currentPage() : 0;
    const nextStep = View.step(session, slides.length, nowNode, 1, true);
    if (nowNode && live.turned) nowNode.showTurned(live.turned);
    view.nextControl($('xpn-next'), nextStep, live.waiting, $('xpn-end-dialog'));
    const morePages = nextStep && 'cardPage' in nextStep;
    // Keep the following slide in view while the presenter discusses the votes on this one.
    const more = nextStep && !nextStep.resultsVisible && !('currentSlideIndex' in nextStep);
    const upcoming = more ? slideAt(index) : slideAt(index + 1);
    $('xpn-next-title').textContent = !upcoming ? uiText('presenter.lastSlide') : more ? uiText('presenter.restOfSlide') : titleOf(upcoming);
    if (upcoming && !more) window.XpedInline.paint($('xpn-next-title'), upcoming.title, slideLanguage(), courseLanguage());
    $('xpn-upcoming').hidden = !upcoming;
    const wanted = !upcoming ? '' : morePages
      ? [session.code, upcoming.slideIndex, part, 'page', page + 1, nowNode.pageStarts().join(','), JSON.stringify(live.aggregates || {})].join('|')
      : [session.code, upcoming.slideIndex, more ? part + 1 : 0, more ? nowNode.partStarts().join(',') : '', slideLanguage()].join('|');
    if (wanted === nextKey) return;
    nextKey = wanted;
    if (!upcoming) return;
    if (morePages) {
      const next = { ...pollView(), session: { ...session, cardPage: page + 1 } };
      const node = view.renderSlide(upcoming, next);
      nextCanvas.show(node);
      node.useParts(nowNode.partStarts());
      node.useCardPages(nowNode.pageStarts());
      node.showPart(part);
      node.updatePolls(next);
      return;
    }
    const node = view.renderSlide(upcoming, { session: { status: 'active' }, aggregates: {} });
    nextCanvas.show(node);
    if (more) {
      node.useParts(nowNode.partStarts());
      node.showPart(part + 1);
    }
  }

  function press(button, pressed) { button.setAttribute('aria-pressed', String(pressed)); }
  // The balance and reveal buttons change width with the language and what the room sees.
  const dock = $('xpn-dock');
  function fitDock() {
    const style = getComputedStyle(dock);
    if (style.display !== 'grid') return;
    const space = dock.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const groups = [...dock.children].reduce((sum, group) => sum + group.getBoundingClientRect().width, 0);
    dock.classList.toggle('has-live-row', groups + 2 * parseFloat(style.columnGap) > space);
  }
  window.addEventListener('resize', fitDock);

  function showButtons(slide, index) {
    const people = live.participantCount || 0;
    const can = View.controls(slide, session, people);
    $('xpn-prev').disabled = index <= 0;
    view.motionControl($('xpn-motion'), beamerAt && live.motion);
    $('xpn-results').hidden = !can.results;
    press($('xpn-results'), !!session.resultsVisible);
    // The same words and count as on the beamer.
    $('xpn-results').querySelector('span').textContent = session.resultsVisible
      ? uiText('presenter.hideResults') : uiText('presenter.showResultsCount', { count: live.answeredCount || 0 });
    $('xpn-reveal').hidden = !can.reveal;
    press($('xpn-reveal'), !!session.revealCorrect);
    $('xpn-reveal').querySelector('span').textContent = session.revealCorrect ? uiText('presenter.hideAnswer') : uiText('presenter.revealAnswer');
    const one = !!session.spotlightSessionId;
    $('xpn-balance').hidden = !can.balance;
    press($('xpn-group'), !one && !!session.resultsVisible);
    press($('xpn-spotlight'), one);
    $('xpn-spotlight').disabled = !can.pick;
    $('xpn-spotlight').title = can.pick ? '' : uiText('presenter.nobodyYet');
    $('xpn-another').hidden = !can.another;
    $('xpn-another').disabled = people < 2;
    $('xpn-lock').hidden = !can.lock;
    press($('xpn-lock'), can.closed);
    $('xpn-lock').querySelector('span').textContent = can.closed ? uiText('presenter.unlockVoting') : uiText('presenter.lockVoting');
    $('xpn-lock').title = can.closed && !session.votingLocked ? uiText('presenter.closedByAnswer') : '';
    // The QR code opens on the beamer, so a beamer in this browser is needed.
    $('xpn-qr').hidden = !beamerAt;
    fitDock();
  }

  /* After the end: the course, and the two ways on. Notes, clock and slide buttons are gone. */
  function showEnded() {
    const stored = !!(live.storesAnswers ?? expedition.storesAnswers);
    $('xpn-ended-text').textContent = stored ? uiText('presenter.endedNextResults') : uiText('presenter.endedNext');
    const results = $('xpn-results-link');
    results.hidden = !stored;
    results.href = '/expedities/' + encodeURIComponent(expeditionId) + '/resultaten?meeting=' + encodeURIComponent(session.meeting || '');
  }

  function render() {
    const ended = session.status === 'ended';
    const index = Number(session.currentSlideIndex) || 0;
    const slide = ended ? null : slideAt(index);
    const wasEnded = !$('xpn-ended').hidden;
    const focusLeftWaitingScreen = !$('xpn-wait').hidden && $('xpn-wait').contains(doc.activeElement);
    $('xpn-wait').hidden = true;
    $('xpn-shell').hidden = false;
    $('xpn-ended').hidden = !ended;
    $('xpn-shell').classList.toggle('is-ended', ended);
    for (const id of ['xpn-main', 'xpn-dock', 'xpn-clock', 'xpn-counts', 'xpn-size']) $(id).hidden = ended;
    if (ended) {
      misses = 0;
      $('xpn-connection').hidden = true;
      if ($('xpn-end-dialog').open) $('xpn-end-dialog').close();
      if (!wasEnded) {
        $('xpn-start-problem').hidden = true;
        $('xpn-restart').disabled = false;
      }
      showEnded();
      if (!wasEnded) $('xpn-restart').focus({ preventScroll: true });
      return;
    }
    if (focusLeftWaitingScreen) $('xpn-active-heading').focus({ preventScroll: true });
    clearTimeout(restarting);
    restarting = 0;
    $('xpn-slide-number').textContent = slide ? uiText('presenter.slideNumber', { n: index, total: slides.length }) : uiText('presenter.lobbyLabel');
    $('xpn-slide-title').textContent = slide ? titleOf(slide) : courseTitle();
    window.XpedInline.paint($('xpn-slide-title'), slide ? slide.title : expedition.startPage?.title, slideLanguage(), courseLanguage());
    // The notes in the language of the slides. Until they are translated they are in the course's language, and a tag
    // above them says so; it also says when they are to be checked after the notes they come from changed. Slides in
    // the course's own language wait for no translation, whatever language their notes are in.
    const slideLang = slideLanguage();
    const shown = slide ? Model.notesIn(slide.presenterNotes, slideLang, courseLanguage()) : { text: '' };
    const notes = shown.text || (slide ? uiText('presenter.noNotesForSlide') : uiText('presenter.lobbyNotes'));
    const state = !shown.text || slideLang === courseLanguage() ? '' : shown.lang !== slideLang ? 'missing' : shown.review ? 'review' : '';
    const stateTag = $('xpn-notes-state');
    stateTag.hidden = !state;
    stateTag.dataset.tone = state;
    stateTag.textContent = state === 'missing' ? uiText('notes.notTranslated', { language: shown.lang.toUpperCase() })
      : state === 'review' ? (courseLanguage() === 'de' ? uiText('notes.sourceChanged.de') : uiText('notes.sourceChanged.nl')) : '';
    if (shown.text) $('xpn-notes').lang = shown.lang;
    else $('xpn-notes').removeAttribute('lang');
    // On a phone the whole main column scrolls, on a laptop just its notes.
    View.showNotes($('xpn-notes'), notes, session, $('xpn-main'), slide?.presenterNotes?._format?.[shown.lang]);
    $('xpn-counts').textContent = uiText('presenter.participantsShort', { count: live.participantCount || 0 })
      + (slide?.hasInteractive ? ' · ' + uiText('presenter.answersCount', { count: live.answeredCount || 0 }) : '');
    showButtons(slide, index);
    showClock();
    showSlides(index);
  }

  // Neither a delayed reply nor its error belongs to the next meeting, even for the same signed-in presenter.
  function resetMeeting() {
    generation++;
    pendingNext = lastStep = null;
    if ($('xpn-end-dialog').open) $('xpn-end-dialog').close();
    refetching = null;
    beamerAt = 0;
    clearTimeout(restarting);
    restarting = 0;
    etag = nowKey = nextKey = '';
  }
  function checkMeeting(started) {
    if (!presenterUid || started !== generation) throw Object.assign(new Error(), { obsolete: true });
  }
  function showWait(text) {
    resetMeeting();
    session = undefined;
    $('xpn-wait').hidden = false;
    $('xpn-shell').hidden = true;
    $('xpn-wait-label').hidden = !!text;
    const message = text || uiText('presenter.waitingForStage');
    if ($('xpn-wait-text').textContent !== message) $('xpn-wait-text').textContent = message;
  }

  function setCourseContext(allowed, title) {
    contextLoaded = allowed;
    const name = typeof title === 'string' ? title.trim() : '';
    $('xpn-course-title').textContent = name;
    $('xpn-wait-course').hidden = !name;
    const back = $('xpn-back');
    back.href = allowed ? back.dataset.courseUrl : back.dataset.libraryUrl;
    back.querySelector('span').textContent = allowed ? uiText('presenter.backToCourse') : uiText('presenter.backToLibrary');
  }

  function signInAgain(status) {
    clearTimeout(polling);
    polling = 0;
    presenterUid = '';
    setCourseContext(false);
    showWait(status === 403 ? uiText('presenter.notesNoAccess') : uiText('presenter.signInAgain'));
    $('xpn-signin').hidden = false;
  }

  /* --- Where it comes from --- */

  async function request(url, options, onResponse) {
    const started = generation;
    let response;
    try {
      response = await client.authFetch(url, { cache: 'no-store', ...options });
    } catch (_) {
      // A browser says a lost connection in its own words ("Failed to fetch", "Load failed"); this screen says it
      // in the presenter's.
      checkMeeting(started);
      noteConnection(false);
      throw Object.assign(new Error(uiText('shared.offline')), { offline: true });
    }
    const data = response.status === 304 ? null : await response.json().catch(() => ({}));
    checkMeeting(started);
    if (response.status === 429 && url.endsWith('/presenter-state')) {
      retryAt = Date.now() + (Number(response.headers.get('Retry-After')) || 3) * 1000;
    }
    onResponse?.(response);
    // A server that answers, also with a refusal, is reachable; one that fails is not of use either.
    noteConnection(response.status < 500);
    if (response.status === 304) return null;
    if (!response.ok) {
      // A busy or unreachable server says so in English; this screen says it in the presenter's words.
      const said = data.error && response.status < 500 && response.status !== 429;
      throw Object.assign(new Error(said ? uiText(data.error) : uiText('presenter.updateFailed')), { status: response.status });
    }
    return { data, etag: response.headers.get('ETag') || '' };
  }
  /* After two questions in a row without an answer this screen says that the connection is poor, as its counts may
     be behind. The first answer takes that away, and with it the message about a click that got no answer. */
  function noteConnection(answered) {
    misses = answered ? 0 : misses + 1;
    if (answered && offlineToast) {
      offlineToast = false;
      window.Xped.ux.clearToasts('presenter-save');
    }
    $('xpn-connection').hidden = misses < 2;
  }
  function apply(data) {
    // A reply to an earlier click can reach this device after the next step already appeared.
    if (session?.code === data.session.code && data.session.stateVersion < session.stateVersion) return;
    if (!data.slides && data.courseVersion && courseVersion && data.courseVersion !== courseVersion) {
      etag = '';
      refetch(data);
      data = View.duringRefresh(data, session, slideAt(session.currentSlideIndex));
    }
    if (data.slides) {
      slides = data.slides;
      expedition = data.expedition || expedition;
      window.XpedBalance.setCategories(expedition.theme?.categories);
      courseVersion = data.courseVersion || '';
      nowKey = nextKey = '';
    }
    if (data.serverNow) clockOffset = data.serverNow - Date.now() / 1000;
    live = data;
    session = data.session;
    render();
  }
  // The slides of this session, with its state; the server keeps the session on the step it showed.
  async function refetch(data) {
    if (refetching) {
      refetching.latest = data;
      return;
    }
    const pending = { latest: data };
    refetching = pending;
    try {
      const result = await request('/api/elearning/live-sessions/' + session.code + '/presenter-state?slides=1');
      if (refetching !== pending || !result?.data.slides) return;
      if (pending.latest !== data) {
        if (pending.latest.courseVersion === result.data.courseVersion) apply({ ...result.data, ...pending.latest });
      } else {
        etag = result.etag;
        apply(result.data);
      }
    } catch (_) {
      /* The next answer of the server tells again that the course changed. */
    } finally {
      if (refetching === pending) refetching = null;
    }
  }
  async function adopt(data) {
    const started = generation;
    await fontsReady();
    checkMeeting(started);
    resetMeeting();
    slides = data.slides || [];
    expedition = data.expedition || {};
    window.XpedBalance.setCategories(expedition.theme?.categories);
    courseVersion = data.courseVersion || '';
    session = data.session;
    live = {};
  }
  async function findSession(expectedCode) {
    lastSearch = Date.now();
    const { data } = await request(courseApi + '/live-sessions' + (contextLoaded ? '' : '?context=1'));
    if (expectedCode && data.session?.code !== expectedCode) return false;
    if (data.expedition) setCourseContext(true, data.expedition.title);
    if (!data.session) { showWait(); return false; }
    await adopt(data);
    return true;
  }
  function schedule(wait) {
    clearTimeout(polling);
    polling = setTimeout(poll, Math.max(wait, retryAt - Date.now()));
  }
  async function poll() {
    clearTimeout(polling);
    polling = 0;
    if (Date.now() < retryAt) return schedule(0);
    let wait = doc.hidden ? 10000 : 2000;
    try {
      if (!session) {
        // Waiting for a session costs the server a question only every quarter of a minute.
        if (Date.now() - lastSearch >= SEARCH_EVERY && await findSession()) render();
        if (!session) {
          schedule(SEARCH_EVERY - (Date.now() - lastSearch) + Math.random() * 3000);
          return;
        }
      }
      // A session that is over does not change any more; the presenter starts the next one.
      if (session.status === 'ended') return;
      // The beamer in this browser passes on every answer of the server; asking as well would ask twice.
      if (channel && Date.now() - beamerAt < BEAMER_HEARD) {
        schedule(wait);
        return;
      }
      if (reading) return schedule(wait);
      const read = ++voteRead;
      const headers = etag ? { 'If-None-Match': etag } : {};
      if (!doc.hidden) headers.Prefer = 'wait=2';
      reading = true;
      let result;
      try {
        result = await request('/api/elearning/live-sessions/' + session.code + '/presenter-state', { headers }, response => {
          if (!doc.hidden) wait = Math.max(100, Number(response.headers.get('X-Poll-After')) * 1000 || 2000);
        });
      } finally {
        reading = false;
      }
      // The beamer in this browser is ahead of the server for a moment after every click.
      if (result && read > appliedRead && Date.now() - beamerAt > 1000) {
        appliedRead = read;
        etag = result.etag;
        apply(result.data);
      }
      if (session.status === 'ended') return;
    } catch (error) {
      if (error.obsolete) return;
      if (error.status === 401 || error.status === 403) return signInAgain(error.status);
      if (error.status === 404) {
        const wasPresenting = !!session;
        setCourseContext(false);
        showWait(wasPresenting ? uiText('presenter.checkingStage') : uiText('presenter.notesUnavailable'));
        if (!wasPresenting) return;
        lastSearch = 0;
      } else if (!session) {
        showWait(uiText('presenter.notesRetry'));
        lastSearch = 0;
      }
      wait = 4000;
    }
    schedule(wait);
  }
  doc.addEventListener('visibilitychange', () => {
    if (doc.hidden || !client || !presenterUid) return;
    if (!session || session.status !== 'ended') poll();
  });

  const waiting = new Map();
  let lastStep = null;
  if (channel) {
    channel.addEventListener('message', async event => {
      const msg = event.data || {};
      if (msg.type === 'ack' && session && msg.code === session.code) waiting.get(msg.id)?.(msg);
      if (msg.type === 'confirmEnd' && msg.id === lastStep && session?.code === msg.code
          && msg.position === position() && !View.step(session, slides.length, nowNode, 1, true)) askEnd(true);
      // The beamer here heard from the server, also when nothing changed.
      if (msg.type === 'heartbeat' && session && msg.code === session.code) beamerAt = Date.now();
      if (msg.type !== 'state' || !client || !presenterUid) return;
      if (!session || session.code !== msg.session.code) {
        // An older closing screen can still answer our greeting. Only follow a new, running meeting.
        if (msg.session.status === 'ended') return;
        try {
          if (!await findSession(msg.session.code)) return;
        } catch (_) { return; }
      }
      beamerAt = Date.now();
      etag = '';
      apply({ ...msg, serverNow: msg.serverNow || 0 });
      if (msg.session.status !== 'ended' && !polling) schedule(2000);
    });
  }

  /* The beamer in this browser answers at once. Without an answer the server makes the change. */
  function askBeamer(change) {
    if (!channel || !beamerAt) return Promise.resolve(false);
    const code = session.code;
    const id = String(Math.random());
    if (change.step) lastStep = id;
    return new Promise(resolve => {
      // Only fall back to the server if the command still belongs to the current meeting.
      const giveUp = setTimeout(() => {
        if (lastStep === id) lastStep = null;
        waiting.delete(id);
        resolve(session?.code !== code);
      }, 400);
      waiting.set(id, () => {
        clearTimeout(giveUp);
        waiting.delete(id);
        resolve(true);
      });
      channel.postMessage({ type: 'change', id, code, ...change });
    });
  }
  async function change(patch) {
    if (!patch || !session) return;
    pendingNext = lastStep = null;
    const started = generation;
    patch = View.targetControls(patch, session, slideAt(session.currentSlideIndex));
    if (await askBeamer({ patch }) || started !== generation) return;
    send(patch);
  }
  async function send(patch) {
    beamerAt = 0;
    // A slide is named by its step as well: when a colleague moved slides meanwhile, the server finds the one meant.
    if ('currentSlideIndex' in patch) patch = { ...patch, currentStepId: slideAt(patch.currentSlideIndex)?.stepId || '' };
    try {
      const result = await request('/api/elearning/live-sessions/' + session.code, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch),
      });
      etag = result.etag;
      apply(result.data);
    } catch (error) {
      if (error.obsolete) return;
      if (error.status === 401 || error.status === 403) return signInAgain(error.status);
      window.Xped.ux.toast(error.message, { type: 'error', scope: 'presenter-save' });
      if (error.offline) offlineToast = true;
    }
  }
  // The beamer knows how its slide is divided, so a beamer in this browser takes the step itself.
  function position() {
    return View.stepPosition(session, slideAt(session.currentSlideIndex), live.waiting, live.turned);
  }
  // Only a notes screen on its own device checks the count here. An earlier poll can still
  // be in flight, with the same slide version but without a vote that has just been accepted.
  let voteRead = 0;
  let appliedRead = 0;
  let pendingNext = null;
  async function refreshForNext(press) {
    const read = ++voteRead;
    const tag = live.aggregates && etag;
    beamerAt = 0;
    try {
      if (Date.now() < retryAt) throw new Error(uiText('presenter.updateFailed'));
      const result = await request('/api/elearning/live-sessions/' + session.code + '/presenter-state', {
        headers: tag ? { 'If-None-Match': tag } : {},
      });
      if (pendingNext !== press || beamerAt || press.position !== position()) return false;
      if (read > appliedRead) {
        if (result ? result.data.session?.code !== session.code || !result.data.aggregates : !tag) throw new Error(uiText('presenter.updateFailed'));
        appliedRead = read;
        if (result) {
          etag = result.etag;
          apply(result.data);
        }
      }
      return !refetching && session.status === 'active' && press.position === position();
    } catch (error) {
      if (error.obsolete || pendingNext !== press) return false;
      if (error.status === 401 || error.status === 403) return signInAgain(error.status);
      window.Xped.ux.toast(error.message, { type: 'error', scope: 'presenter-save' });
      if (error.offline) offlineToast = true;
      return false;
    }
  }
  async function step(delta) {
    if (!session || session.status === 'ended' || $('xpn-end-dialog').open) return;
    const started = generation;
    const here = position();
    if (delta > 0 && pendingNext?.position === here) return;
    pendingNext = null;
    if (await askBeamer({ step: delta, position: here }) || started !== generation || here !== position()) return;
    const press = delta > 0 && nowNode?.needsVoteCheck() ? { position: here } : null;
    pendingNext = press;
    try {
      if (press && !await refreshForNext(press)) return;
      if ($('xpn-end-dialog').open) return;
      const patch = View.step(session, slides.length, nowNode, delta, true);
      if (patch) await send(View.targetControls(patch, session, slideAt(session.currentSlideIndex)));
      else if (delta > 0 && nowNode) askEnd(true);
    } finally {
      if (pendingNext === press) pendingNext = null;
    }
  }
  function startFailed(text) {
    clearTimeout(restarting);
    restarting = 0;
    $('xpn-restart').disabled = false;
    $('xpn-start-problem').querySelector('.ac-notice-text').textContent = text || uiText('presenter.startFailed');
    $('xpn-start-problem').hidden = false;
  }
  async function startAgain() {
    if (session?.status !== 'ended' || $('xpn-restart').disabled) return;
    const started = generation;
    $('xpn-restart').disabled = true;
    $('xpn-start-problem').hidden = true;
    const accepted = await askBeamer({ restart: true });
    if (started !== generation) return;
    if (accepted) {
      // The beamer starts it and this screen follows. Without a new session in ten seconds the button comes back.
      clearTimeout(restarting);
      restarting = setTimeout(() => {
        restarting = 0;
        if (started === generation) startFailed();
      }, 10000);
      return;
    }
    // Without a beamer here this screen starts it, and the beamer takes it over when it starts again.
    try {
      const { data } = await request(courseApi + '/live-sessions', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ initialLanguage: slideLanguage() }),
      });
      await adopt(data);
      render();
      poll();
    } catch (error) {
      if (error.obsolete) return;
      if (error.status === 401 || error.status === 403) return signInAgain(error.status);
      startFailed(error.status >= 400 && error.status < 500 && error.status !== 429 ? error.message : '');
    }
  }

  function askEnd(fromNext) {
    const dialog = $('xpn-end-dialog');
    if (!session || session.status === 'ended' || dialog.open) return;
    dialog.toggleAttribute('data-from-next', fromNext);
    dialog.showModal();
  }
  const actions = {
    'xpn-prev': () => step(-1),
    'xpn-next': () => step(1),
    'xpn-motion': () => askBeamer({ motion: true }),
    'xpn-results': () => change({ resultsVisible: !session.resultsVisible }),
    'xpn-reveal': () => change({ revealCorrect: !session.revealCorrect }),
    'xpn-lock': () => change(View.lockChange(slideAt(Number(session.currentSlideIndex) || 0), session)),
    'xpn-group': () => change({ spotlightSessionId: '', resultsVisible: true }),
    'xpn-spotlight': () => { if (!session.spotlightSessionId) change({ pickRandomSpotlight: true }); },
    'xpn-another': () => change({ pickRandomSpotlight: true }),
    'xpn-qr': () => askBeamer({ showQR: true }),
    'xpn-timer-toggle': () => change({ timer: session.timer?.running ? 'pause' : 'start' }),
    'xpn-timer-restart': () => change({ timer: 'restart' }),
    'xpn-restart': startAgain,
    // Ending stops the session for everyone in the room, so it asks first, as on the beamer.
    'xpn-end': () => askEnd(false),
    'xpn-end-confirm': () => {
      if (!$('xpn-end-dialog').open || $('xpn-end-dialog').hasAttribute('data-closing')) return;
      Icons.closeDialogAnimated($('xpn-end-dialog'));
      change({ status: 'ended' });
    },
  };
  Object.entries(actions).forEach(([id, action]) => $(id).addEventListener('click', action));
  $('xpn-target').addEventListener('change', event => change({ timerTarget: Number(event.target.value) }));
  doc.querySelectorAll('[data-icon]').forEach(button => button.prepend(Icons.icon(button.dataset.icon, 18)));
  doc.querySelectorAll('[data-icon-end]').forEach(button => button.append(Icons.icon(button.dataset.iconEnd, 18)));
  doc.querySelectorAll('[data-close-dialog]').forEach(button => button.addEventListener('click', () => Icons.closeDialogAnimated(button.closest('dialog'))));
  Icons.wireAnimatedDialogs();
  /* Home goes to the first slide and End to the last, from their start, as on the beamer. */
  function jump(target) {
    if (!session || session.status === 'ended' || target < 1) return;
    if (target === (Number(session.currentSlideIndex) || 0) && !(Number(session.slidePart) || 0)) return;
    change({ currentSlideIndex: target, slidePart: 0 });
  }
  // The keys of the beamer, also those of a clicker. Space on a button presses that button.
  doc.addEventListener('keydown', event => {
    if (!session || event.target.closest('#xpn-notes') || !View.presenterShortcut(event)) return;
    if (event.key === 'ArrowRight' || event.key === 'PageDown' || event.key === ' ') { event.preventDefault(); step(1); }
    if (event.key === 'ArrowLeft' || event.key === 'PageUp') { event.preventDefault(); step(-1); }
    if (event.key === 'Home') { event.preventDefault(); jump(1); }
    if (event.key === 'End') { event.preventDefault(); jump(slides.length); }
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

  try {
    const auth = window.Xped.bootstrap.getAuth();
    client = window.Xped.auth.createAuthClient(auth);
    window.Xped.bootstrap.onAuthStateReady(auth, user => {
      const uid = user?.emailVerified ? user.uid : '';
      if (uid !== presenterUid) {
        clearTimeout(polling);
        polling = lastSearch = 0;
        presenterUid = uid;
        setCourseContext(false);
        showWait(uiText('presenter.checkingStage'));
      }
      $('xpn-signin').hidden = !!uid;
      if (!uid) { showWait(uiText('presenter.signInPrompt')); return; }
      poll().then(() => channel?.postMessage({ type: 'hello' }));
    });
  } catch (_) {
    showWait(uiText('presenter.authUnavailable'));
  }
})();
