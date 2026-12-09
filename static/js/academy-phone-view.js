/* The editor's phone preview: the participant's own page in a frame with the size of a real phone,
   during the presentation or on their own, with notes about what does not work on a phone. */
(function (root) {
  'use strict';

  const { el } = root.Xped.dom;
  // The part of the screen a page gets in the phone's browser, below and above its bars.
  const PHONES = [
    ['iphone', 'iPhone 13, 14, 15, 16', 390, 664],
    ['iphone-max', 'iPhone Pro Max', 430, 739],
    ['iphone-se', 'iPhone SE', 375, 553],
    ['android', 'Android 360 px', 360, 640],
  ];
  const CODE = 'ABC234';
  // Letters in a drawing smaller than this are hard to read on a phone.
  const SMALLEST = 12;

  const json = (body, status = 200, headers = {}) => Promise.resolve(new Response(JSON.stringify(body), {
    status, headers: { 'Content-Type': 'application/json', ...headers },
  }));

  function create(options) {
    const { uiText, container } = options;
    let phone = 'iphone';
    try { phone = localStorage.getItem('xped-preview-phone') || phone; } catch (_) { /* private window */ }
    let side = '';
    let data;
    let at = { view: 'step', slide: 1 };
    let answers = {};
    let version = 0;
    let frame;
    let notes;
    let watching;

    /* --- What the page in the frame asks for --- */

    function liveState() {
      const slide = data.slides[at.slide - 1] || null;
      return {
        code: CODE, status: at.view === 'summary' ? 'ended' : 'active', title: data.expedition.title, defaultLanguage: data.expedition.defaultLanguage,
        enabledLanguages: data.expedition.enabledLanguages, startPage: data.expedition.startPage || {},
        slideIndex: at.view === 'start' ? 0 : at.slide, totalSlides: data.slides.length,
        currentSlide: at.view === 'start' ? null : slide, votingLocked: false, resultsVisible: false, revealCorrect: false,
        spotlightActive: false, isSpotlightHost: false, participantNum: 1, myAnswers: answers, storesAnswers: false, collectionVersion: '',
      };
    }
    const host = {
      assetUrl: options.assetUrl,
      setMediaSource: options.setMediaSource,
      // A key the page in the frame leaves alone, such as an arrow key that turns the preview's pages.
      keydown(event) { options.onKey?.(event); },
      storage() {
        return side === 'presentatie' && at.view !== 'start'
          ? { ['xped-live:' + CODE]: JSON.stringify({ expiresAt: Date.now() + 86400000, sid: 'preview_phone', kept: {}, drafts: {} }) } : {};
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
      // The player opens where the author is working, as a participant who shares answers.
      open(state) {
        const slide = data.slides[at.slide - 1];
        // The consent belongs to this session, as a real participant's does; otherwise group results stay hidden.
        state.consent = { choice: 'share', version: state.exp.shareOptions?.collectionVersion, cohort: 'default', sessionId: state.sessionId, measuresTime: true };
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
      const screens = page.documentElement.scrollHeight / frame.clientHeight;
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
      let waiting;
      watching = new MutationObserver(() => { clearTimeout(waiting); waiting = setTimeout(check, 300); });
      watching.observe(frame.contentDocument.body, { childList: true, subtree: true });
      setTimeout(check, 600);
    }

    /* --- The panel --- */

    function openPage() {
      const [, , width, height] = PHONES.find(entry => entry[0] === phone) || PHONES[0];
      frame.width = width;
      frame.height = height;
      frame.src = '/telefoonvoorbeeld/' + side + '?lang=' + options.language();
    }
    function showSlide(next) {
      at = { view: 'step', slide: Math.max(1, Math.min(data.slides.length, next)) };
      version += 1;
      updateSteps();
      options.onStep(data.slides[at.slide - 1]);
      // The participant's page looks for changes when it becomes visible, as on a real phone.
      frame.contentDocument.dispatchEvent(new Event('visibilitychange'));
    }
    let previous;
    let next;
    function updateSteps() {
      previous.parentNode.hidden = side !== 'presentatie' || at.view === 'summary';
      previous.disabled = at.view === 'start' || at.slide <= 1;
      next.disabled = at.view !== 'start' && at.slide >= data.slides.length;
    }
    function sideButton(key, label) {
      const button = el('button', '', label);
      button.type = 'button';
      button.setAttribute('aria-pressed', String(side === key));
      button.addEventListener('click', () => {
        if (side === key) return;
        side = key;
        [...button.parentNode.children].forEach(other => other.setAttribute('aria-pressed', String(other === button)));
        answers = {};
        updateSteps();
        openPage();
      });
      return button;
    }
    function build() {
      const layout = el('div', 'ac-phone-preview');
      const device = el('div', 'ac-phone-device');
      frame = el('iframe');
      frame.title = uiText('phonePreview.frame');
      frame.addEventListener('load', watch);
      device.append(frame);

      const panel = el('div', 'ac-phone-panel');
      const model = el('div', 'el-field');
      const label = el('label', '', uiText('phonePreview.model'));
      const select = el('select');
      select.id = label.htmlFor = 'ac-phone-model';
      PHONES.forEach(entry => select.add(new Option(entry[1], entry[0])));
      select.value = PHONES.some(entry => entry[0] === phone) ? phone : PHONES[0][0];
      select.dataset.appSelect = '';
      select.addEventListener('change', () => {
        phone = select.value;
        try { localStorage.setItem('xped-preview-phone', phone); } catch (_) { /* private window */ }
        openPage();
      });
      model.append(label, select);

      const sides = el('div', 'ac-segments');
      sides.setAttribute('role', 'group');
      sides.setAttribute('aria-label', uiText('phonePreview.side'));
      sides.append(sideButton('presentatie', uiText('phonePreview.live')), sideButton('zelf', uiText('phonePreview.alone')));

      const steps = el('div', 'ac-phone-steps');
      previous = el('button', 'el-btn', uiText('phonePreview.previous'));
      next = el('button', 'el-btn', uiText('phonePreview.next'));
      previous.type = next.type = 'button';
      previous.addEventListener('click', () => showSlide(at.slide - 1));
      next.addEventListener('click', () => showSlide(at.view === 'start' ? 1 : at.slide + 1));
      steps.append(previous, next);

      const heading = el('h3', '', uiText('phonePreview.notes'));
      notes = el('ul', 'ac-phone-notes');
      notes.setAttribute('role', 'status');
      panel.append(model, sides, steps, heading, notes);
      layout.append(device, panel);
      container.replaceChildren(layout);
      root.Xped?.ux?.enhanceNativeSelect?.(select);
      updateSteps();
    }

    let asked = 0;
    return {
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
        answers = {};
        side = side || (data.expedition.deliveryMode === 'presentation' ? 'presentatie' : 'zelf');
        const found = data.slides.findIndex(slide => slide.stepId === position.stepId) + 1;
        at = { view: position.view, slide: found || 1 };
        build();
        openPage();
      },
      // The editor's arrow keys: the steps of the presentation here, or the participant's own pages in the frame.
      turn(delta) {
        if (!frame || !data) return;
        if (side !== 'presentatie') {
          frame.contentWindow?.XpedPhonePreview?.turn?.(delta);
          return;
        }
        if (at.view === 'summary') {
          if (delta < 0) showSlide(data.slides.length);
          return;
        }
        const button = delta < 0 ? previous : next;
        if (!button.disabled) button.click();
      },
      hide() {
        asked += 1;
        watching?.disconnect();
        frame = notes = undefined;
      },
    };
  }

  root.XpedPhoneView = { create };
})(window);
