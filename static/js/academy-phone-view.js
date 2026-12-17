/* The editor's phone preview: the participant's own page in a frame of a real phone's size, drawn in a phone with
   its browser, during the presentation or on their own, with notes about what does not work on a phone. */
(function (root) {
  'use strict';

  const { el } = root.Xped.dom;
  const NS = 'http://www.w3.org/2000/svg';
  // Screen sizes in CSS pixels. Safari floats above the page, so its space is reserved at the end of
  // the document. The Android drawing keeps its separate browser row and 360 × 640 page.
  const PHONES = [
    { id: 'iphone', name: 'iPhone 13, 14, 15, 16', width: 390, height: 844, status: 47, safari: 98 },
    { id: 'iphone-max', name: 'iPhone Pro Max', width: 430, height: 932, status: 59, safari: 98 },
    { id: 'iphone-se', name: 'iPhone SE', width: 375, height: 667, status: 20, safari: 74 },
    { id: 'android', name: 'Android 360 px', width: 360, height: 820, status: 50, bar: 130 },
  ];
  const EDGE = 12;
  // The drawing is never made smaller than this; below it the editor scrolls instead.
  const SMALLEST_SCALE = 0.6;
  const CODE = 'ABC234';
  const KEPT = 'xped-live:' + CODE;
  // Letters in a drawing smaller than this are hard to read on a phone.
  const SMALLEST = 12;

  const json = (body, status = 200, headers = {}) => Promise.resolve(new Response(JSON.stringify(body), {
    status, headers: { 'Content-Type': 'application/json', ...headers },
  }));

  /* The small drawings of the phone's own bars, in the shapes everyone knows. */
  function glyph(width, height, parts) {
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 ' + width + ' ' + height);
    svg.setAttribute('width', String(width));
    svg.setAttribute('height', String(height));
    svg.setAttribute('aria-hidden', 'true');
    parts.forEach(([name, attributes]) => {
      const part = document.createElementNS(NS, name);
      Object.entries(attributes).forEach(([key, value]) => part.setAttribute(key, String(value)));
      svg.append(part);
    });
    return svg;
  }
  const signal = () => glyph(18, 12, [[3, 4], [7, 6.5], [11, 9], [15, 11.5]].map(([x, h]) => ['rect', { x: x - 3, y: 12 - h, width: 3, height: h, rx: 1, fill: 'currentColor' }]));
  const wifi = () => glyph(16, 12, [
    ['path', { d: 'M1.2 4.4a10 10 0 0 1 13.6 0', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.7, 'stroke-linecap': 'round' }],
    ['path', { d: 'M3.7 7a6.4 6.4 0 0 1 8.6 0', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.7, 'stroke-linecap': 'round' }],
    ['circle', { cx: 8, cy: 10.2, r: 1.6, fill: 'currentColor' }],
  ]);
  const battery = () => glyph(27, 13, [
    ['rect', { x: 0.75, y: 0.75, width: 22.5, height: 11.5, rx: 3.4, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.2, opacity: 0.45 }],
    ['rect', { x: 2.6, y: 2.6, width: 18.8, height: 7.8, rx: 1.8, fill: 'currentColor' }],
    ['path', { d: 'M24.8 4.6v3.8a2 2 0 0 0 0-3.8z', fill: 'currentColor', opacity: 0.45 }],
  ]);
  function icon(name, size) {
    const Icons = root.XpedElearningIcons;
    return Icons ? Icons.icon(name, size) : el('span');
  }

  function androidBar(browser, address) {
    const bar = el('div', 'ac-phone-address');
    const where = el('span', 'ac-phone-where');
    where.append(icon('lock', 12), address);
    bar.append(el('span', 'ac-phone-aa', 'aA'), where, icon('refresh', 15));
    const tools = el('div', 'ac-phone-toolbar');
    const back = icon('chevronRight', 21);
    back.classList.add('is-back');
    const forward = icon('chevronRight', 21);
    forward.classList.add('is-off');
    tools.append(back, forward, icon('share', 20), icon('book', 20), icon('copy', 19));
    browser.append(bar, tools, el('span', 'ac-phone-home'));
  }

  function safariBar(browser, address) {
    const stroke = { fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' };
    const back = el('span', 'ac-safari-back');
    back.append(glyph(24, 24, [['path', { ...stroke, d: 'M15.5 3.5 7 12l8.5 8.5' }]]));
    const bar = el('div', 'ac-phone-address');
    bar.append(
      glyph(20, 20, [['path', { ...stroke, 'stroke-width': 1.7, d: 'M2.5 5h15m-15 5h15m-15 5h10' }]]),
      address,
      glyph(20, 20, [['path', { ...stroke, 'stroke-width': 1.7, d: 'M13.5 5H10a6.7 6.7 0 1 0 6.7 6.7M10 1.5 13.5 5 10 8.5' }]]),
    );
    const tabs = el('span', 'ac-safari-tabs');
    tabs.append(glyph(24, 24, [
      ['path', { ...stroke, d: 'M6.5 17.5H4A2.5 2.5 0 0 1 1.5 15V4A2.5 2.5 0 0 1 4 1.5h11A2.5 2.5 0 0 1 17.5 4v2.5' }],
      ['rect', { ...stroke, x: 6.5, y: 6.5, width: 16, height: 16, rx: 2.5 }],
    ]));
    browser.append(back, bar, tabs);
  }

  // Follow the document inside this phone only. Ignore small reversals and rubber-banding at either edge.
  function followScroll(view, browser) {
    const threshold = 12;
    let compact = false;
    let anchor = 0;
    const update = () => {
      const end = view.document.documentElement.scrollHeight - view.innerHeight;
      const y = Math.max(0, Math.min(view.scrollY, end));
      const next = y > 0 && (compact ? y > anchor - threshold : y >= anchor + threshold);
      if (next !== compact) {
        compact = next;
        browser.classList.toggle('is-compact', compact);
        anchor = y;
      }
      anchor = compact ? Math.max(anchor, y) : Math.min(anchor, y);
    };
    view.addEventListener('scroll', update, { passive: true });
    update();
  }

  function create(options) {
    const { uiText, container } = options;
    let phone = 'iphone';
    try { phone = localStorage.getItem('xped-preview-phone') || phone; } catch (_) { /* private window */ }
    // 'live' during the presentation, 'zelf' for a participant on their own (the editor's situations).
    let situation = 'zelf';
    let data;
    let at = { view: 'step', slide: 1 };
    // What the participant answered and kept during the presentation, until the preview starts again.
    let answers = {};
    let kept = null;
    let version = 0;
    let appearance = 'light';
    let schemes = new Set();
    let player = null;
    let frame;
    let device;
    let address;
    let notes;
    let watching;

    /* --- What the page in the frame asks for --- */

    function liveState() {
      const slide = at.view === 'step' ? data.slides[at.slide - 1] || null : null;
      const shares = data.expedition.shareOptions || {};
      return {
        code: CODE, status: at.view === 'summary' ? 'ended' : at.view === 'start' ? 'lobby' : 'active', title: data.expedition.title,
        language: options.language(), defaultLanguage: data.expedition.defaultLanguage,
        enabledLanguages: data.expedition.enabledLanguages, startPage: data.expedition.startPage || {},
        categories: data.expedition.theme?.categories,
        slideIndex: at.view === 'start' ? 0 : at.slide, totalSlides: data.slides.length,
        currentSlide: slide, votingLocked: false, resultsVisible: false, revealCorrect: false,
        spotlightActive: false, isSpotlightHost: false, participantNum: 1, myAnswers: answers,
        // As in a real session: the welcome card says whether answers are kept for the course.
        storesAnswers: !!shares.collectResponses, collectionVersion: shares.collectResponses ? String(shares.collectionVersion || '1') : '',
        hasDetailedPlan: data.slides.some(slide => slide.blocks?.some(block => block.type === 'mini_plan' && block.data?.planVersion === 2)),
        allowStepComments: !!shares.collectResponses && !!shares.allowStepComments,
        collectPilotFeedback: !!shares.collectResponses && !!shares.collectPilotFeedback,
      };
    }
    const host = {
      get safariInset() { return size().safari || 0; },
      assetUrl: options.assetUrl,
      setMediaSource: options.setMediaSource,
      // A key the page in the frame leaves alone, such as an arrow key that turns the preview's pages.
      keydown(event) { options.onKey?.(event); },
      // The phone joined the session once the participant did, in any size of the preview. Its closing card is
      // that of a participant who took part.
      storage() {
        if (situation !== 'live' || !(options.joined() || at.view === 'summary')) return {};
        return { [KEPT]: kept || JSON.stringify({ expiresAt: Date.now() + 86400000, sid: 'preview_phone',
          consentVersion: liveState().collectionVersion, kept: {}, drafts: {} }) };
      },
      // The page keeps the consent and the joined session in its storage; the editor's other sizes follow it.
      stored(key, value) {
        if (situation === 'live' && key === KEPT) {
          kept = value;
          // The closing card is shown as to a participant who took part; only joining makes the participant join.
          if (value && at.view !== 'summary') options.onJoin?.();
        } else if (situation === 'zelf' && /:consent$/.test(key)) {
          let choice = '';
          try { choice = (JSON.parse(value) || {}).choice || ''; } catch (_) { /* nothing chosen */ }
          options.onConsent?.(choice);
        }
      },
      // Light or dark as the editor's switch says, as a phone set to light or dark.
      scheme(query) {
        const list = new EventTarget();
        const dark = /dark/.test(query);
        Object.defineProperty(list, 'matches', { get: () => (appearance === 'dark') === dark });
        list.media = query;
        list.addListener = listener => list.addEventListener('change', listener);
        list.removeListener = listener => list.removeEventListener('change', listener);
        schemes.add(list);
        return list;
      },
      respond(url, request) {
        if (url.includes('/live/') && url.includes('/answer')) {
          const sent = JSON.parse(request.body);
          answers[sent.blockId] = sent.value;
          return json({ ok: true, value: sent.value, stored: false });
        }
        if (url.includes('/live/')) return json(liveState(), 200, { ETag: String(version) });
        if (url.includes('/aggregates/')) return json({ count: 0 });
        if (request && request.method === 'POST') return json({ ok: true });
        return json({ expedition: data.expedition });
      },
      // The player opens where the author is working, as a participant who already answered the consent
      // question in the editor, or who still has to.
      open(state) {
        player = state;
        const slide = data.slides[at.slide - 1];
        const choice = options.consent() || (at.view === 'summary' ? 'share' : '');
        if (choice) state.consent = { choice, version: state.exp.shareOptions?.collectionVersion, cohort: 'default', sessionId: state.sessionId, measuresTime: true };
        if (at.view === 'start' || !slide) return;
        state.view = at.view === 'summary' ? 'summary' : 'step';
        state.modIdx = slide.moduleIndex;
        state.stepIdx = slide.stepIndex;
        state.visitedStepIds = [slide.stepId];
      },
    };

    /* --- Notes: what an author cannot see on a large screen --- */

    function check() {
      const page = frame?.contentDocument;
      if (!page?.body || !notes?.isConnected) return;
      const found = [];
      const inset = host.safariInset;
      const screens = (page.documentElement.scrollHeight - inset) / (frame.clientHeight - inset);
      if (screens > 1.15) found.push(uiText('phonePreview.scrolls', { count: screens.toFixed(1).replace('.', ',') }));
      const small = [...page.querySelectorAll('svg')].map(smallestLetters).filter(size => size < SMALLEST);
      if (small.length) found.push(uiText('phonePreview.smallLetters', { size: Math.round(Math.min(...small)), needed: SMALLEST }));
      if ([...page.querySelectorAll('img')].some(img => img.naturalWidth && img.clientWidth > 40 && img.naturalWidth < img.clientWidth * 1.5 && !/svg/.test(img.currentSrc))) {
        found.push(uiText('phonePreview.blurry'));
      }
      if (page.documentElement.scrollWidth > frame.clientWidth + 1) found.push(uiText('phonePreview.tooWide'));
      notes.replaceChildren(...(found.length ? found : [uiText('phonePreview.allGood')]).map(text => el('li', found.length ? '' : 'is-good', text)));
    }
    function smallestLetters(svg) {
      const view = svg.viewBox?.baseVal;
      const texts = [...svg.querySelectorAll('text')].filter(text => text.textContent.trim());
      if (!view?.width || !texts.length || !svg.clientWidth) return Infinity;
      const sizes = texts.map(text => parseFloat(frame.contentWindow.getComputedStyle(text).fontSize)).filter(size => size > 0);
      return Math.min(...sizes) * Math.min(svg.clientWidth / view.width, svg.clientHeight / view.height);
    }
    function watch() {
      watching?.disconnect();
      if (!frame?.contentDocument?.body) return;
      if (size().safari) {
        followScroll(frame.contentWindow, device.querySelector('.ac-phone-browser'));
        tint();
      }
      let waiting;
      watching = new MutationObserver(() => { clearTimeout(waiting); waiting = setTimeout(() => { check(); tint(); }, 300); });
      watching.observe(frame.contentDocument.body, { childList: true, subtree: true });
      setTimeout(() => { check(); tint(); }, 600);
    }

    /* The status bar takes the colour of the top of the page, as a phone's browser does. */
    let tinted = '';
    function tint() {
      const page = frame?.contentDocument;
      if (!page?.body) return;
      let node = page.elementFromPoint(frame.clientWidth / 2, 1);
      let colour = '';
      while (node && !colour) {
        const fill = frame.contentWindow.getComputedStyle(node).backgroundColor;
        if (fill && !/^rgba\(.*,\s*0\)$|transparent/.test(fill)) colour = fill;
        node = node.parentElement;
      }
      const parts = (colour.match(/[\d.]+/g) || []).slice(0, 3).map(Number);
      const light = parts.length === 3 && (0.2126 * parts[0] + 0.7152 * parts[1] + 0.0722 * parts[2]) / 255 > 0.55;
      const next = colour ? '--page-tint:' + colour + ';--page-tint-ink:' + (light ? 'var(--phone-black)' : 'var(--phone-white)') : '';
      if (next === tinted) return;
      tinted = next;
      fit();
    }

    /* --- The size of the drawing: the page keeps the phone's own size, the drawing is scaled to the room --- */

    const sheet = new CSSStyleSheet();
    document.adoptedStyleSheets = document.adoptedStyleSheets.concat(sheet);
    function size() { return PHONES.find(entry => entry.id === phone) || PHONES[0]; }
    function fit() {
      const { width, height, status, safari } = size();
      const stage = device?.parentNode;
      let scale = 1;
      if (stage?.isConnected) {
        const scroller = stage.closest('.el-stage') || document.documentElement;
        // The stage follows the drawing's height. Measuring the previous drawing after a resize
        // would trap the iPhone at the size of the smallest window the author had used.
        const bottom = safari ? innerHeight : Math.min(innerHeight, scroller.getBoundingClientRect().bottom);
        const room = bottom - stage.getBoundingClientRect().top - 24;
        scale = Math.max(SMALLEST_SCALE, Math.min(1, room / (height + EDGE * 2)));
      }
      sheet.replaceSync('.ac-phone-preview{--page-w:' + width + 'px;--screen-h:' + height + 'px;--status-h:' + status + 'px;--phone-scale:' + scale.toFixed(4) + '}'
        + (tinted ? '.ac-phone-screen{' + tinted + '}' : ''));
    }
    root.addEventListener('resize', () => { if (device?.isConnected) fit(); });

    /* --- The panel --- */

    function openPage() {
      const model = size();
      device.dataset.phone = model.id;
      const browser = device.querySelector('.ac-phone-browser');
      browser.className = 'ac-phone-browser ' + (model.safari ? 'is-safari' : 'is-android');
      browser.replaceChildren();
      address.textContent = model.safari ? location.hostname : address.title;
      if (model.safari) safariBar(browser, address);
      else androidBar(browser, address);
      frame.width = model.width;
      frame.height = model.height - model.status - (model.bar || 0);
      schemes = new Set();
      player = null;
      frame.src = '/telefoonvoorbeeld/' + (situation === 'live' ? 'presentatie' : 'zelf') + '?lang=' + options.language();
      tinted = '';
      fit();
    }
    // Another page of the presentation: a step on the same page in the phone, Wachtscherm and Afsluiting anew.
    function showLive(view, slide) {
      const reopen = view !== 'step' || at.view !== 'step';
      at = { view, slide: Math.max(1, Math.min(data.slides.length, slide || at.slide)) };
      version += 1;
      updateSteps();
      const shown = data.slides[at.slide - 1];
      options.onPosition?.({ view, moduleIndex: shown ? shown.moduleIndex : 0, stepIndex: shown ? shown.stepIndex : 0 });
      if (reopen) openPage();
      // The participant's page looks for changes when it becomes visible, as on a real phone.
      else frame.contentDocument?.dispatchEvent(new Event('visibilitychange'));
    }
    function turnLive(delta) {
      const last = data.slides.length;
      if (delta > 0) {
        if (at.view === 'start') { if (last) showLive('step', 1); }
        else if (at.view === 'step') showLive(at.slide < last ? 'step' : 'summary', at.slide + (at.slide < last ? 1 : 0));
      } else if (at.view === 'summary') {
        if (last) showLive('step', last);
      } else if (at.view === 'step') showLive(at.slide > 1 ? 'step' : 'start', at.slide - 1);
    }
    let previous;
    let next;
    function updateSteps() {
      previous.parentNode.hidden = situation !== 'live';
      previous.disabled = at.view === 'start';
      next.disabled = at.view === 'summary' || !data.slides.length;
    }
    function drawPhone() {
      device = el('div', 'ac-phone-device');
      device.dataset.appearance = appearance;
      const screen = el('div', 'ac-phone-screen');
      const status = el('div', 'ac-phone-status');
      status.setAttribute('aria-hidden', 'true');
      const bars = el('span', 'ac-phone-signals');
      bars.append(signal(), wifi(), battery());
      status.append(el('span', 'ac-phone-time', '9:41'), el('span', 'ac-phone-island'), bars);
      frame = el('iframe');
      frame.title = uiText('phonePreview.frame');
      frame.addEventListener('load', watch);
      const browser = el('div', 'ac-phone-browser');
      browser.setAttribute('aria-hidden', 'true');
      address = el('span', 'ac-phone-url');
      address.translate = false;
      screen.append(status, frame, browser);
      device.append(screen, el('span', 'ac-phone-key is-silent'), el('span', 'ac-phone-key is-louder'), el('span', 'ac-phone-key is-softer'), el('span', 'ac-phone-key is-side'));
      const stage = el('div', 'ac-phone-stage');
      stage.append(device);
      return stage;
    }
    function build() {
      const layout = el('div', 'ac-phone-preview');
      const stage = drawPhone();

      const panel = el('div', 'ac-phone-panel');
      const model = el('div', 'el-field');
      const label = el('label', '', uiText('phonePreview.model'));
      const select = el('select');
      select.id = label.htmlFor = 'ac-phone-model';
      PHONES.forEach(entry => select.add(new Option(entry.name, entry.id)));
      select.value = size().id;
      select.dataset.appSelect = '';
      select.addEventListener('change', () => {
        phone = select.value;
        try { localStorage.setItem('xped-preview-phone', phone); } catch (_) { /* private window */ }
        openPage();
      });
      model.append(label, select);

      const steps = el('div', 'ac-phone-steps');
      previous = el('button', 'el-btn', uiText('phonePreview.previous'));
      next = el('button', 'el-btn', uiText('phonePreview.next'));
      previous.type = next.type = 'button';
      previous.addEventListener('click', () => turnLive(-1));
      next.addEventListener('click', () => turnLive(1));
      steps.append(previous, next);

      const heading = el('h3', '', uiText('phonePreview.notes'));
      notes = el('ul', 'ac-phone-notes');
      notes.setAttribute('role', 'status');
      panel.append(model, steps, heading, notes);
      layout.append(stage, panel);
      container.replaceChildren(layout);
      root.Xped?.ux?.enhanceNativeSelect?.(select);
      updateSteps();
    }

    let asked = 0;
    return {
      /* position: the situation ('live' or 'zelf'), the page ('start', 'step' or 'summary'), the step, the address
         the browser shows and light or dark. */
      async show(position) {
        const turn = ++asked;
        root.XpedPhoneHost = host;
        let loaded;
        try {
          loaded = await options.load();
        } catch (error) {
          if (turn === asked) throw error;
          return;
        }
        if (turn !== asked) return;
        data = loaded;
        situation = position.situation === 'live' ? 'live' : 'zelf';
        // Light or dark as chosen now, also when it was changed while the page was on its way.
        const chosen = options.appearance ? options.appearance() : position.appearance;
        appearance = chosen === 'dark' && situation === 'zelf' ? 'dark' : 'light';
        const found = data.slides.findIndex(slide => slide.stepId === position.stepId) + 1;
        at = { view: position.view, slide: found || 1 };
        build();
        address.title = position.address || '';
        openPage();
      },
      // The editor's arrow keys: the steps of the presentation here, or the participant's own pages in the frame.
      turn(delta) {
        if (!frame || !data) return;
        if (situation === 'live') turnLive(delta);
        else frame.contentWindow?.XpedPhonePreview?.turn?.(delta);
      },
      // Where the participant is now, so the editor's other sizes go on from there.
      position() {
        if (!frame || !data) return null;
        if (situation === 'live') {
          const slide = data.slides[at.slide - 1];
          return { view: at.view, moduleIndex: slide ? slide.moduleIndex : 0, stepIndex: slide ? slide.stepIndex : 0 };
        }
        if (!player || !player.exp) return null;
        return { view: player.view === 'consent' ? 'step' : player.view, moduleIndex: player.modIdx, stepIndex: player.stepIdx };
      },
      setAppearance(value) {
        appearance = value === 'dark' && situation === 'zelf' ? 'dark' : 'light';
        if (device) device.dataset.appearance = appearance;
        schemes.forEach(list => list.dispatchEvent(new Event('change')));
        if (device?.isConnected) requestAnimationFrame(tint);
      },
      // "Voorbeeld resetten": the participant has not answered or joined anything yet.
      reset() {
        answers = {};
        kept = null;
      },
      hide() {
        asked += 1;
        watching?.disconnect();
        frame = notes = device = address = undefined;
        player = null;
      },
    };
  }

  root.XpedPhoneView = { create };
})(window);
